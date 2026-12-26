"""Internal IoT credential lifecycle gateway. No generic MQTT/host operations."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import hmac
import json
import os
import queue
import re
import secrets
import socket
import ssl
import threading
import time

CONTROL = "$CONTROL/dynamic-security/v1"
RESPONSE = CONTROL + "/response"
MANAGER = "iot-provisioner"
BACKEND = "backend"
DEVICE_ROLE = "iot-device"
ROLES = {MANAGER: "iot-provisioner", BACKEND: "iot-backend"}
MAX_DEVICES = 16
ID = re.compile(r"[a-z0-9][a-z0-9-]{1,30}[a-z0-9]", re.ASCII)
HEX = re.compile(r"[0-9a-f]{64}", re.ASCII)


class Fault(Exception):
    def __init__(self, status, code):
        self.status, self.code = status, code
        super().__init__(code)


def unavailable():
    return Fault(503, "broker_unavailable")


def valid_id(value):
    return isinstance(value, str) and ID.fullmatch(value) and value not in ROLES


def strict_json(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError("duplicate JSON key")
            result[key] = value
        return result
    return json.loads(raw, object_pairs_hook=pairs)


class BrokerSession:
    """One short-lived authenticated TLS session. Never reconnect/retry writes."""
    def __init__(self, host, port, ca, password):
        import paho.mqtt.client as mqtt
        self.mqtt = mqtt
        self.host, self.port = host, port
        self.ready = threading.Event()
        self.failed = threading.Event()
        self.responses = queue.Queue(2)
        self.pending = None
        self.client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2,
                                  client_id=MANAGER, clean_session=True,
                                  protocol=mqtt.MQTTv311,
                                  reconnect_on_failure=False)
        self.client.connect_timeout = 3
        self.client.username_pw_set(MANAGER, password)
        context = ssl.create_default_context(cafile=ca)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        self.context = context
        self.client.tls_set_context(context)
        self.client.on_connect = self.on_connect
        self.client.on_subscribe = self.on_subscribe
        self.client.on_disconnect = self.on_disconnect
        self.client.on_message = self.on_message

    def on_connect(self, client, userdata, flags, reason, properties):
        if reason.is_failure:
            self.failed.set()
            self.ready.set()
            return
        rc, _ = client.subscribe(RESPONSE, qos=1)
        if rc != self.mqtt.MQTT_ERR_SUCCESS:
            self.failed.set()
            self.ready.set()

    def on_subscribe(self, client, userdata, mid, reasons, properties):
        if len(reasons) != 1 or reasons[0].is_failure:
            self.failed.set()
        self.ready.set()

    def on_disconnect(self, client, userdata, flags, reason, properties):
        self.failed.set()
        self.ready.set()
        try:
            self.responses.put_nowait(None)
        except queue.Full:
            pass

    def on_message(self, client, userdata, message):
        # Ignore unrelated/late/retained responses; no broker payload logging.
        if message.topic != RESPONSE or message.retain or len(message.payload) > 16384:
            return
        try:
            value = strict_json(message.payload)
            replies = value["responses"]
            if not isinstance(replies, list) or len(replies) != 1:
                return
            reply = replies[0]
            if not isinstance(reply, dict):
                return
            if self.pending != (reply.get("command"), reply.get("correlationData")):
                return
            self.responses.put_nowait(reply)
        except (ValueError, KeyError, TypeError, queue.Full):
            return

    def __enter__(self):
        try:
            rc = self.client.connect(self.host, self.port, keepalive=15)
            if rc != self.mqtt.MQTT_ERR_SUCCESS:
                raise unavailable()
            self.client.loop_start()
            if not self.ready.wait(4) or self.failed.is_set():
                raise unavailable()
            return self
        except Exception:
            self.__exit__(None, None, None)
            raise unavailable() from None

    def __exit__(self, *ignored):
        try:
            self.client.disconnect()
            self.client.loop_stop()
        except Exception:
            pass

    def verify_credential(self, identifier, password):
        """Confirm broker accepts the newly issued credential, without IO topics."""
        event = threading.Event()
        accepted = []
        probe = self.mqtt.Client(self.mqtt.CallbackAPIVersion.VERSION2,
                                 client_id=identifier, clean_session=True,
                                 protocol=self.mqtt.MQTTv311,
                                 reconnect_on_failure=False)
        probe.connect_timeout = 3
        probe.username_pw_set(identifier, password)
        probe.tls_set_context(self.context)

        def connected(client, userdata, flags, reason, properties):
            accepted.append(not reason.is_failure)
            event.set()

        probe.on_connect = connected
        try:
            if probe.connect(self.host, self.port, keepalive=10) != self.mqtt.MQTT_ERR_SUCCESS:
                raise unavailable()
            probe.loop_start()
            if not event.wait(4) or accepted != [True]:
                raise unavailable()
        except Exception:
            raise unavailable() from None
        finally:
            try:
                probe.disconnect()
                probe.loop_stop()
            except Exception:
                pass

    def request(self, command, **fields):
        if self.failed.is_set() or self.pending is not None:
            raise unavailable()
        correlation = secrets.token_hex(16)
        self.pending = (command, correlation)
        try:
            # Only call sites below construct fixed command+field combinations.
            payload = json.dumps({"commands": [{"command": command,
                                "correlationData": correlation, **fields}]}, separators=(",", ":"))
            sent = self.client.publish(CONTROL, payload, qos=1, retain=False)
            if sent.rc != self.mqtt.MQTT_ERR_SUCCESS:
                raise unavailable()
            deadline = time.monotonic() + 5
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise unavailable()
                reply = self.responses.get(timeout=remaining)
                if reply is None or self.failed.is_set():
                    raise unavailable()
                if (reply.get("command"), reply.get("correlationData")) != self.pending:
                    continue  # Late duplicate from a completed command.
                if "error" in reply:
                    raise unavailable()
                return reply.get("data")
        except (queue.Empty, ValueError, TypeError):
            raise unavailable() from None
        finally:
            self.pending = None


def parse_clients(data):
    """Fail closed when manager/backend/device role drift or unknown client exists."""
    if not isinstance(data, dict) or type(data.get("totalCount")) is not int:
        raise unavailable()
    rows = data.get("clients")
    if not isinstance(rows, list) or len(rows) != data["totalCount"] or not 2 <= len(rows) <= MAX_DEVICES + 2:
        raise unavailable()
    result = {}
    observed = set()
    for row in rows:
        if not isinstance(row, dict):
            raise unavailable()
        identifier = row.get("username")
        if not isinstance(identifier, str) or identifier in observed:
            raise unavailable()
        observed.add(identifier)
        expected = ROLES.get(identifier, DEVICE_ROLE)
        roles = row.get("roles")
        if not isinstance(roles, list) or len(roles) != 1 or not isinstance(roles[0], dict) or roles[0].get("rolename") != expected:
            raise unavailable()
        if row.get("groups", []) != [] or type(row.get("disabled", False)) is not bool:
            raise unavailable()
        enabled = not row.get("disabled", False)
        if identifier in ROLES:
            if not enabled:
                raise unavailable()
        elif valid_id(identifier):
            result[identifier] = enabled
        else:
            raise unavailable()
    if not set(ROLES).issubset(observed):
        raise unavailable()
    return result


class CredentialManager:
    def __init__(self, session_factory):
        self.session_factory = session_factory

    @staticmethod
    def list_in(session):
        return parse_clients(session.request("listClients", verbose=True, count=MAX_DEVICES+3, offset=0))

    def list(self):
        with self.session_factory() as session:
            return [{"id": identifier, "enabled": enabled}
                    for identifier, enabled in sorted(self.list_in(session).items())]

    def mutate(self, op, identifier):
        if op not in ("add", "rotate", "revoke") or not valid_id(identifier):
            raise Fault(400, "invalid_request")
        with self.session_factory() as session:
            before = self.list_in(session)
            if op == "add":
                if identifier in before:
                    raise Fault(409, "device_exists")
                if len(before) >= MAX_DEVICES:
                    raise Fault(409, "capacity_reached")
                password = secrets.token_hex(32)
                session.request("createClient", username=identifier, password=password,
                                roles=[{"rolename": DEVICE_ROLE, "priority": 0}])
                expected = {**before, identifier: True}
                status = 201
            elif identifier not in before:
                raise Fault(404, "device_not_found")
            elif op == "rotate":
                password = secrets.token_hex(32)
                session.request("setClientPassword", username=identifier, password=password)
                if not before[identifier]:
                    session.request("enableClient", username=identifier)
                expected = {**before, identifier: True}
                status = 200
            else:
                password = None
                if before[identifier]:
                    # Native dynsec disableClient disconnects this credential's
                    # sessions, not other devices; disabled slots remain bounded.
                    session.request("disableClient", username=identifier)
                expected = {**before, identifier: False}
                status = 200
            # Read back all roles/accounts and expected enabled state. On timeout,
            # return uncertainty; never retry or fabricate the one-time password.
            if self.list_in(session) != expected:
                raise unavailable()
            result = {"device": {"id": identifier, "enabled": expected[identifier]}}
            if password is not None:
                session.verify_credential(identifier, password)
                result["password"] = password
            return status, result


class QuietServer(HTTPServer):
    request_queue_size = 4

    def get_request(self):
        connection, address = super().get_request()
        connection.settimeout(5)
        return connection, address

    def handle_error(self, request, address):
        pass


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"
    server_version = "iot-provisioner"
    sys_version = ""

    def log_message(self, *ignored):
        pass

    def reply(self, status, data):
        raw = json.dumps(data, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(raw)

    def send_error(self, code, message=None, explain=None):
        self.reply(code, {"error": "invalid_request"})

    def authorize(self):
        values = self.headers.get_all("Authorization", [])
        if len(values) != 1 or not hmac.compare_digest(
                values[0].encode("utf-8"), ("Bearer " + self.server.token).encode("ascii")):
            raise Fault(401, "unauthorized")

    def do_GET(self):
        try:
            if self.path == "/health":
                self.server.manager.list()
                self.reply(200, {"ok": True})
                return
            self.authorize()
            if self.path != "/v1/devices":
                raise Fault(404, "not_found")
            self.reply(200, {"devices": self.server.manager.list()})
        except Fault as err:
            self.reply(err.status, {"error": err.code})
        except Exception:
            self.reply(503, {"error": "broker_unavailable"})

    def do_POST(self):
        try:
            self.authorize()
            if self.path != "/v1/devices":
                raise Fault(404, "not_found")
            lengths = self.headers.get_all("Content-Length", [])
            if (len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,3}", lengths[0])
                    or not 1 <= int(lengths[0]) <= 256 or self.headers.get("Transfer-Encoding")
                    or self.headers.get("Content-Type", "").split(";")[0].strip() != "application/json"):
                raise Fault(400, "invalid_request")
            try:
                body = strict_json(self.rfile.read(int(lengths[0])))
            except (ValueError, socket.timeout):
                raise Fault(400, "invalid_request") from None
            if not isinstance(body, dict) or set(body) != {"op", "id"}:
                raise Fault(400, "invalid_request")
            status, result = self.server.manager.mutate(body["op"], body["id"])
            self.reply(status, result)
        except Fault as err:
            self.reply(err.status, {"error": err.code})
        except Exception:
            self.reply(503, {"error": "broker_unavailable"})


def serve():
    token = os.environ.get("IOT_PROVISION_TOKEN", "")
    password = os.environ.get("IOT_DYNSEC_PASSWORD", "")
    host = os.environ.get("IOT_DYNSEC_HOST", "")
    port = int(os.environ.get("IOT_DYNSEC_PORT", "8883"))
    ca = os.environ.get("IOT_DYNSEC_CA", "/run/iot/ca.crt")
    if not HEX.fullmatch(token) or not HEX.fullmatch(password) or token == password:
        raise SystemExit("Invalid credential gateway configuration")
    if not re.fullmatch(r"[A-Za-z0-9.-]{1,253}", host) or not 1 <= port <= 65535:
        raise SystemExit("Invalid credential gateway broker endpoint")
    with QuietServer(("0.0.0.0", 8091), Handler) as server:
        server.token = token
        server.manager = CredentialManager(lambda: BrokerSession(host, port, ca, password))
        server.serve_forever()


if __name__ == "__main__":
    serve()

import json
import io
from contextlib import redirect_stderr
from unittest.mock import patch, Mock
import queue
from types import SimpleNamespace
from pathlib import Path
import threading
import unittest
import urllib.request
import urllib.error
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import service as s


class FakeBroker:
    def __init__(self):
        self.rows = {s.MANAGER: (s.ROLES[s.MANAGER], True), s.BACKEND: (s.ROLES[s.BACKEND], True)}
        self.calls = []
        self.fail_after = False
    def __enter__(self): return self
    def __exit__(self, *ignored): pass
    def verify_credential(self, identifier, password):
        assert self.rows[identifier][1] and s.HEX.fullmatch(password)
        self.calls.append("verify_credential")

    def request(self, command, **fields):
        self.calls.append(command)
        if command == "listClients":
            if self.fail_after and len(self.calls) > 1:
                raise s.unavailable()
            return {"totalCount": len(self.rows), "clients": [
                {"username": identifier, "roles": [{"rolename": role}], "groups": [], "disabled": not enabled}
                for identifier, (role, enabled) in self.rows.items()]}
        identifier = fields["username"]
        if command == "createClient":
            assert fields["roles"] == [{"rolename": s.DEVICE_ROLE, "priority": 0}]
            self.rows[identifier] = (s.DEVICE_ROLE, True)
        elif command == "disableClient":
            self.rows[identifier] = (s.DEVICE_ROLE, False)
        elif command == "enableClient":
            self.rows[identifier] = (s.DEVICE_ROLE, True)
        elif command == "setClientPassword":
            assert s.HEX.fullmatch(fields["password"])
        else:
            raise AssertionError("Unexpected command")


class CredentialTests(unittest.TestCase):
    def setUp(self):
        self.broker = FakeBroker()
        self.manager = s.CredentialManager(lambda: self.broker)

    def test_add_rotate_revoke_reenable(self):
        status, created = self.manager.mutate("add", "esp-01")
        self.assertEqual(status, 201)
        self.assertTrue(s.HEX.fullmatch(created["password"]))
        self.assertEqual(self.manager.list(), [{"id": "esp-01", "enabled": True}])
        self.assertEqual(self.manager.mutate("revoke", "esp-01"),
                         (200, {"device": {"id": "esp-01", "enabled": False}}))
        self.assertEqual(self.manager.list(), [{"id": "esp-01", "enabled": False}])
        status, rotated = self.manager.mutate("rotate", "esp-01")
        self.assertEqual(status, 200)
        self.assertNotEqual(rotated["password"], created["password"])
        self.assertTrue(rotated["device"]["enabled"])
        self.assertEqual(self.broker.calls.count("verify_credential"), 2)
        self.assertIn("enableClient", self.broker.calls)

    def test_reserved_and_unknown(self):
        for identifier in ("backend", "iot-provisioner", "ABC", "a/b", "-", "aaa#"):
            with self.assertRaises(s.Fault) as cm:
                self.manager.mutate("add", identifier)
            self.assertEqual(cm.exception.status, 400)
        self.assertEqual(self.broker.calls, [])
        with self.assertRaises(s.Fault) as cm:
            self.manager.mutate("rotate", "esp-99")
        self.assertEqual(cm.exception.status, 404)

    def test_capacity_includes_disabled(self):
        for i in range(16):
            self.broker.rows[f"esp-{i:02}"] = (s.DEVICE_ROLE, False)
        with self.assertRaises(s.Fault) as cm:
            self.manager.mutate("add", "esp-new")
        self.assertEqual(cm.exception.code, "capacity_reached")

    def test_drift_fails_closed(self):
        self.broker.rows["esp-01"] = ("unknown-role", True)
        with self.assertRaises(s.Fault) as cm:
            self.manager.mutate("revoke", "esp-01")
        self.assertEqual(cm.exception.status, 503)
        self.assertEqual(cm.exception.reason, "inventory_role")
        self.assertEqual(self.broker.calls, ["listClients"])

    def test_no_retry_or_password_on_uncertain(self):
        self.broker.fail_after = True
        with self.assertRaises(s.Fault) as cm:
            self.manager.mutate("add", "esp-01")
        self.assertEqual(cm.exception.status, 503)
        self.assertEqual(self.broker.calls.count("createClient"), 1)
        self.assertEqual(cm.exception.code, "broker_unavailable")


class CorrelationTests(unittest.TestCase):
    def test_only_current_nonretained_correlated_response(self):
        session = object.__new__(s.BrokerSession)
        session.pending = ("listClients", "actual")
        session.responses = queue.Queue(2)
        for corr, retained in (("wrong", False), ("actual", True)):
            msg = SimpleNamespace(topic=s.RESPONSE, retain=retained, payload=json.dumps(
                {"responses":[{"command":"listClients","correlationData":corr}]}).encode())
            session.on_message(None,None,msg)
        self.assertTrue(session.responses.empty())
        msg = SimpleNamespace(topic=s.RESPONSE, retain=False, payload=b'{"responses":[{"command":"listClients","correlationData":"actual","data":{}}]}')
        session.on_message(None,None,msg)
        self.assertEqual(session.responses.get_nowait()["correlationData"], "actual")


class DiagnosticTests(unittest.TestCase):
    def test_only_allowlisted_rate_limited_reason_codes(self):
        stderr = io.StringIO()
        with patch.dict(s.LAST_DIAGNOSTIC, clear=True), patch.object(s.time, "monotonic", side_effect=[0, 1, 11, 12]), redirect_stderr(stderr):
            s.diagnostic("response_timeout")
            s.diagnostic("response_timeout")
            s.diagnostic("response_timeout")
            s.diagnostic("raw secret from a hypothetical exception")
        self.assertEqual(stderr.getvalue().splitlines(), [
            "iot-provisioner phase=response_timeout",
            "iot-provisioner phase=response_timeout",
            "iot-provisioner phase=internal_failure",
        ])

    def test_response_timeout_distinct_no_retry(self):
        session = object.__new__(s.BrokerSession)
        session.failed = threading.Event()
        session.failure_reason = None
        session.pending = None
        session.mqtt = SimpleNamespace(MQTT_ERR_SUCCESS=0)
        session.client = Mock()
        session.client.publish.return_value = SimpleNamespace(rc=0)
        session.responses = Mock()
        session.responses.get.side_effect = queue.Empty
        with self.assertRaises(s.Fault) as cm:
            session.request("listClients", verbose=True)
        self.assertEqual(cm.exception.reason, "response_timeout")
        self.assertEqual(session.client.publish.call_count, 1)
        self.assertIsNone(session.pending)


class HttpTests(unittest.TestCase):
    def test_http_boundary(self):
        broker = FakeBroker()
        server = s.QuietServer(("127.0.0.1", 0), s.Handler)
        server.token = "a"*64
        server.manager = s.CredentialManager(lambda: broker)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 5)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        base = "http://127.0.0.1:" + str(server.server_port)
        def call(path, token=None, body=None, raw=False):
            headers = {}
            if token:
                headers["Authorization"] = "Bearer " + token
            if body is not None:
                headers["Content-Type"] = "application/json"
                body = body if raw else json.dumps(body).encode()
            req = urllib.request.Request(base + path, data=body, headers=headers)
            try:
                response = urllib.request.urlopen(req, timeout=5)
            except urllib.error.HTTPError as err:
                response = err
            with response:
                self.assertEqual(response.headers["Cache-Control"], "no-store")
                return response.status, json.load(response)
        self.assertEqual(call("/health"), (200, {"ok": True}))
        self.assertEqual(call("/v1/devices"), (401, {"error": "unauthorized"}))
        self.assertEqual(call("/v1/devices", "b"*64), (401, {"error": "unauthorized"}))
        self.assertEqual(call("/v1/devices", server.token), (200, {"devices": []}))
        self.assertEqual(call("/v1/devices", server.token, {"op":"add","id":"esp-01","topic":"#"} )[0], 400)
        self.assertEqual(call("/v1/devices", server.token, b'{"op":"add","op":"revoke","id":"esp-01"}', True)[0], 400)
        status, created = call("/v1/devices", server.token, {"op":"add","id":"esp-01"})
        self.assertEqual(status, 201)
        self.assertTrue(s.HEX.fullmatch(created["password"]))
        self.assertNotIn("password", json.dumps(call("/v1/devices", server.token)[1]))
        self.assertEqual(call("/v1/devices", server.token, {"op":"add","id":"esp-01"})[0], 409)
        self.assertEqual(call("/v1/devices", server.token, {"op":"revoke","id":"esp-01"}),
                         (200, {"device":{"id":"esp-01","enabled":False}}))



class InventoryPages(unittest.TestCase):
    def test_complete_paginated_inventory_and_changing_total(self):
        broker = FakeBroker()
        for i in range(62):
            broker.rows['node-%02d' % i] = (s.DEVICE_ROLE, True)
        def page(command, offset, count, **fields):
            data = broker.request(command)
            data["clients"] = data["clients"][offset:offset + count]
            return data
        with patch.object(s, 'MAX_DEVICES', 64):
            session = SimpleNamespace(request=Mock(side_effect=page))
            self.assertEqual(len(s.CredentialManager.list_in(session)), 62)
            self.assertEqual(session.request.call_count, 4)
            session.request = Mock(side_effect=[page('listClients', 0, 18), {'totalCount': 63, 'clients': []}])
            with self.assertRaises(s.Fault):
                s.CredentialManager.list_in(session)


if __name__ == "__main__": unittest.main()

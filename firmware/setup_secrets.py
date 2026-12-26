#!/usr/bin/env python3
"""Provision a local, ignored secrets.h; no credentials in argv or output."""
import argparse
import getpass
import os
import pathlib
import re
import ssl
import sys

ROOT = pathlib.Path(__file__).resolve().parent
ID = re.compile(r"[a-z0-9][a-z0-9-]{1,30}[a-z0-9]\Z")
HOST = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?\Z")


def c_string(value):
    if not isinstance(value, str) or "\0" in value:
        raise ValueError("Invalid text value")
    return '"' + ''.join(f"\\{byte:03o}" for byte in value.encode("utf-8")) + '"'


def read_ca(path):
    pem = path.read_text("ascii")
    if (len(pem) > 65536 or "PRIVATE KEY" in pem
            or not re.fullmatch(r"\s*(?:-----BEGIN CERTIFICATE-----\s+[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*)+", pem)):
        raise ValueError("Expected public PEM certificate(s), never a private key")
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_verify_locations(cadata=pem)
    return pem.strip() + "\n"


def render(host, port, device, ssid, wifi, password, pem):
    if not HOST.fullmatch(host) or not 1 <= port <= 65535:
        raise ValueError("Invalid MQTT host or port")
    if not ID.fullmatch(device) or device == "backend":
        raise ValueError("Invalid MQTT device ID")
    if not 1 <= len(ssid.encode("utf-8")) <= 32:
        raise ValueError("Invalid Wi-Fi SSID length")
    if not 8 <= len(wifi.encode("utf-8")) <= 63:
        raise ValueError("Wi-Fi WPA passphrase must have 8–63 UTF-8 bytes")
    if not 12 <= len(password.encode("utf-8")) <= 128 or password != password.strip() or ":" in password:
        raise ValueError("Invalid device credential length")
    return (
        "// Generated locally: do not share or commit. Monitor-only by default.\n"
        f"#define WIFI_SSID {c_string(ssid)}\n"
        f"#define WIFI_PASS {c_string(wifi)}\n"
        f"#define MQTT_HOST {c_string(host)}\n"
        f"#define MQTT_PORT {port}\n"
        f"#define DEVICE_ID {c_string(device)}\n"
        f"#define DEVICE_PASS {c_string(password)}\n"
        f"static const char CA_CERT[] = {c_string(pem)};\n"
        "// Optional hardware overrides: see firmware/README.md.\n"
    )


def write_new(path, data):
    # Exclusive create avoids overwriting existing configuration or following
    # a symlink. POSIX mode 0600; Windows inherits parent directory ACL.
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="ascii", newline="\n") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
    except Exception:
        # Leave an incomplete file private; require explicit manual recovery.
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ca", required=True, type=pathlib.Path, help="Public persisted broker trust-anchor PEM")
    parser.add_argument("--host", default="iot.techreview.io.vn")
    parser.add_argument("--port", default=8883, type=int)
    args = parser.parse_args()
    if not sys.stdin.isatty():
        parser.error("Run in an interactive terminal to enter credentials privately")
    try:
        output = ROOT / "include" / "secrets.h"
        if output.exists() or output.is_symlink():
            raise ValueError("secrets.h already exists; back it up privately before provisioning")
        pem = read_ca(args.ca)
        device = input("Device ID (already provisioned on broker): ").strip()
        ssid = input("Wi-Fi SSID: ")
        wifi = getpass.getpass("Wi-Fi password: ")
        password = getpass.getpass("Device MQTT password: ")
        write_new(output, render(args.host, args.port, device, ssid, wifi, password, pem))
    except (OSError, ValueError, ssl.SSLError):
        print("Provisioning failed; verify certificate, device ID, input lengths and existing secrets.h.", file=sys.stderr)
        return 1
    except (KeyboardInterrupt, EOFError):
        print("\nProvisioning canceled.", file=sys.stderr)
        return 1
    print("Created local include/secrets.h. No credentials printed. Default build is monitor-only.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

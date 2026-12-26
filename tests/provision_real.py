"""Pure host provisioning logic; privileged integration runs separately on CI."""
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("provision_real_iot", SOURCE / "scripts/provision_real_iot.py")
iot = importlib.util.module_from_spec(spec)
spec.loader.exec_module(iot)

class RealProvisionTests(unittest.TestCase):
    def runtime(self, **override):
        v = {key: str(i+1) * 64 for i, key in enumerate(iot.FIELDS[:4])}
        v.update(ADMIN_USER="iot-admin", ADMIN_PASSWORD="5"*64)
        v.update(override)
        return "".join(f"{key}={value}\n" for key, value in v.items()).encode()

    def test_valid_runtime(self):
        self.assertEqual(iot.parse_runtime(self.runtime())["ADMIN_USER"], "iot-admin")

    def test_invalid_runtime(self):
        for overrides in (
            {"ADMIN_USER":"admin"}, {"ADMIN_PASSWORD":"short"},
            {"ADMIN_PASSWORD":"1"*64}, {"MQTT_PASSWORD":"x"*64},
            {"MONGO_PASSWORD":"1"*64, "MONGO_APP_PASSWORD":"1"*64},
        ):
            with self.subTest(overrides=overrides), self.assertRaises(iot.ProvisionError):
                iot.parse_runtime(self.runtime(**overrides))
        with self.assertRaises(iot.ProvisionError):
            iot.parse_runtime(self.runtime()+b"OTHER=unexpected\n")

    def test_no_broker_no_reload(self):
        with patch.object(iot, "run", return_value=b""):
            self.assertIsNone(iot.running_broker())

    def test_wrong_broker_fails_closed(self):
        with patch.object(iot, "run", side_effect=[b"abcdeabcdeab\n", b'"wrong-image" []']):
            with self.assertRaises(iot.ProvisionError):
                iot.running_broker()

    def test_bounded_password_records(self):
        def row(identifier):
            return f"{identifier}:$7$101$abc=$def=\n".encode()
        backend = row("backend")
        valid = backend + b"".join(row(f"esp-{n:02}") for n in range(16))
        self.assertEqual(len(iot.password_records(valid)), 17)
        for bad in (backend + backend, valid + row("esp-99"), row("esp-01"), backend + b"other:plaintext\n"):
            with self.assertRaises(iot.ProvisionError):
                iot.password_records(bad)

    def test_static_config_matches_reviewed_local(self):
        self.assertEqual(iot.ACL, (SOURCE/"mosquitto/config/acl").read_bytes())
        self.assertIn(b"max_connections 24\n", iot.CONFIG)
        self.assertIn(b"max_packet_size 8192\n", iot.CONFIG)
        self.assertIn(b"use_username_as_clientid true\n", iot.CONFIG)
        self.assertIn(iot.IMAGE, (SOURCE/"docker-compose.yml").read_text())

if __name__ == "__main__":
    unittest.main()

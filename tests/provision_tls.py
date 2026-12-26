"""Host bootstrap regressions without Docker (real OpenSSL, temporary directories)."""
import hashlib
import importlib.util
from pathlib import Path
import stat
import subprocess
import tempfile
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("provision_mqtt", SOURCE / "scripts/provision_mqtt.py")
mqtt = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mqtt)


class ProvisionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        broker = root / "mosquitto"
        broker.mkdir()
        self.certs = broker / "certs"
        conf = broker / "config"
        conf.mkdir()
        self.patcher = patch.multiple(mqtt, ROOT=root, BROKER=broker, CERTS=self.certs, CONF=conf)
        self.patcher.start()
        self.addCleanup(self.patcher.stop)

    def digest_snapshot(self):
        return {
            path.name: hashlib.sha256(path.read_bytes()).hexdigest()
            for path in self.certs.iterdir()
        }

    def test_clean_init_idempotent_and_refuse_host_change(self):
        mqtt.prepare_certs(mqtt.mqtt_name("mqtt.example.test"))
        before = self.digest_snapshot()
        self.assertEqual(set(before), set(mqtt.CERT_FILES))
        self.assertEqual(stat.S_IMODE((self.certs / "ca.key").stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE((self.certs / "server.key").stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(self.certs.stat().st_mode), 0o700)
        mqtt.prepare_certs(mqtt.mqtt_name("mqtt.example.test"))
        self.assertEqual(self.digest_snapshot(), before)
        with self.assertRaises(mqtt.ProvisionError):
            mqtt.prepare_certs(mqtt.mqtt_name("wrong.example.test"))
        self.assertEqual(self.digest_snapshot(), before)

    def test_ip_certificate(self):
        mqtt.prepare_certs(mqtt.mqtt_name("127.0.0.1"))
        san = subprocess.check_output(
            ["openssl", "x509", "-in", str(self.certs / "server.crt"), "-noout", "-ext", "subjectAltName"]
        )
        self.assertIn(b"IP Address:127.0.0.1", san)

    def test_partial_set_is_not_replaced(self):
        self.certs.mkdir()
        (self.certs / "ca.key").write_bytes(b"existing-key")
        with self.assertRaisesRegex(mqtt.ProvisionError, "Partial TLS set"):
            mqtt.prepare_certs(mqtt.mqtt_name("localhost"))
        self.assertEqual((self.certs / "ca.key").read_bytes(), b"existing-key")
        self.assertEqual(len(list(self.certs.iterdir())), 1)

    def test_symlink_refused(self):
        other = self.certs.parent / "outside"
        other.mkdir()
        self.certs.symlink_to(other)
        with self.assertRaisesRegex(mqtt.ProvisionError, "regular directory"):
            mqtt.prepare_certs(mqtt.mqtt_name("localhost"))
        self.assertFalse(list(other.iterdir()))

    def test_host_password_validation_and_invalid_id(self):
        self.assertEqual(mqtt.mqtt_name("localhost"), ("DNS", "localhost"))
        self.assertEqual(mqtt.mqtt_name("::1"), ("IP", "::1"))
        for invalid in ("host:8883", "https://host", "-host", "a..b", "a\nDNS:b", "a_b", ""):
            with self.subTest(invalid=invalid), self.assertRaises(mqtt.ProvisionError):
                mqtt.mqtt_name(invalid)
        for invalid in ("short", "valid-length\n", "invalid-\x00-password", "x" * 129):
            with self.subTest(invalid=invalid), self.assertRaises(mqtt.ProvisionError):
                mqtt.check_password(invalid, "password")
        self.assertEqual(mqtt.check_password("a$pecial:strong pass", "password"), "a$pecial:strong pass")
        for invalid in ("ab", "-abc", "abc-", "abc+", "a/b", "#abc", "UPPER", "aaa:b", "x" * 33, "backend", "abc\n"):
            proc = subprocess.run(
                [str(SOURCE / "scripts/add-device.sh"), "--password-stdin", "--", invalid],
                text=True, input="a-good-password\n", capture_output=True,
            )
            self.assertNotEqual(proc.returncode, 0)
            self.assertIn("Device ID", proc.stderr)
            self.assertNotIn("a-good-password", proc.stderr)
        legacy = subprocess.run(
            [str(SOURCE / "scripts/add-device.sh"), "esp32-01", "old-cli-password"],
            text=True, capture_output=True,
        )
        self.assertNotEqual(legacy.returncode, 0)
        self.assertNotIn("old-cli-password", legacy.stderr + legacy.stdout)


if __name__ == "__main__":
    unittest.main()

import importlib.util
import pathlib
import tempfile
import unittest

module = pathlib.Path(__file__).resolve().parents[1] / "setup_secrets.py"
spec = importlib.util.spec_from_file_location("setup_secrets", module)
setup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(setup)


class ProvisioningTests(unittest.TestCase):
    def test_strings_are_byte_exact_safe_literals(self):
        self.assertEqual(setup.c_string('a"\\\n'), '"\\141\\042\\134\\012"')
        with self.assertRaises(ValueError):
            setup.c_string("x\0")
        result = setup.render("iot.techreview.io.vn", 8883, "esp-demo", "wifi", "demo-password", "synthetic-device-password", "pem\n")
        self.assertIn("#define MQTT_PORT 8883", result)
        self.assertNotIn("demo-password", result)
        self.assertNotIn("#define IOT_LED_PIN", result)

    def test_invalid_id_and_password(self):
        for device in ("backend", "../x", "ABC", "-esp", "esp-"):
            with self.assertRaises(ValueError):
                setup.render("iot.techreview.io.vn", 8883, device, "wifi", "demo-password", "synthetic-device-password", "pem\n")
        with self.assertRaises(ValueError):
            setup.render("iot.techreview.io.vn", 8883, "esp-demo", "wifi", "short", "synthetic-device-password", "pem\n")

    def test_no_overwrite_or_private_key(self):
        with tempfile.TemporaryDirectory() as directory:
            p = pathlib.Path(directory) / "secrets.h"
            setup.write_new(p, "synthetic")
            with self.assertRaises(FileExistsError):
                setup.write_new(p, "overwrite")
            self.assertEqual(p.read_text(), "synthetic")
            p2 = pathlib.Path(directory) / "bad.pem"
            p2.write_text("-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n")
            with self.assertRaises(ValueError):
                setup.read_ca(p2)
            p2.write_text("-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n")
            with self.assertRaises(Exception):
                setup.read_ca(p2)


if __name__ == "__main__":
    unittest.main()

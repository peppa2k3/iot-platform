import base64
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts import migrate_dynsec as m

def fixture_hash(password=b"source-device-secret", salt=b"twelve-bytes"):
    assert len(salt) in (12, 64)
    rounds = 101
    hashed = hashlib.pbkdf2_hmac("sha512", password, salt, rounds, 64)
    return b"$7$101$" + base64.b64encode(salt) + b"$" + base64.b64encode(hashed)

def legacy(*devices):
    return b"".join(n.encode("ascii") + b":" + fixture_hash(n.encode("ascii")) + b"\n"
                    for n in ("backend", *devices))

class MigrationTests(unittest.TestCase):
    def test_exact_legacy_hashes_and_independent_manager(self):
        raw = legacy("esp-kitchen", "esp-bedroom")
        cfg = m.build_config(raw, "a"*64, salt=b"m"*64)
        self.assertEqual(cfg["defaultACLAccess"],
                         {"publishClientSend":False,"publishClientReceive":False,"subscribe":False,"unsubscribe":True})
        self.assertEqual(cfg["groups"], [])
        clients={c["username"]:c for c in cfg["clients"]}
        self.assertEqual(set(clients), {"backend","esp-kitchen","esp-bedroom",m.MANAGER})
        for name, encoded in m.password_records(raw).items():
            self.assertEqual(clients[name]["encoded_password"], encoded)
            self.assertEqual(clients[name]["roles"], [{"rolename":m.ROLE_BACKEND if name=="backend" else m.ROLE_DEVICE,"priority":0}])
        record=clients[m.MANAGER]["encoded_password"].split("$")
        self.assertEqual(record[1],"7")
        self.assertEqual(base64.b64decode(record[4]),hashlib.pbkdf2_hmac("sha512",b"a"*64,
                         base64.b64decode(record[3]),int(record[2]),64))
        self.assertNotIn("a"*64,json.dumps(cfg))
        self.assertEqual(cfg,m.build_config(raw,"a"*64,salt=b"m"*64))

    def test_pinned_v214_hash_dimensions_and_old_compatibility(self):
        # v2.1.4 generates 64-byte salts and accepts historical 12-byte salts.
        a = fixture_hash(b"backend", b"n"*64)
        b = fixture_hash(b"old-device", b"old-salt-123")
        raw = b"backend:" + a + b"\nesp-old:" + b + b"\n"
        parsed = m.password_records(raw)
        self.assertEqual(parsed, {"backend":a.decode(), "esp-old":b.decode()})
        fresh = m.manager_hash("a"*64).split("$")
        self.assertEqual(len(base64.b64decode(fresh[3])),64)
        self.assertEqual(len(base64.b64decode(fresh[4])),64)
        for size in (0, 11, 13, 32, 63, 65):
            malformed = b"backend:$7$101$" + base64.b64encode(b"x"*size) + b"$" + base64.b64encode(b"y"*64) + b"\n"
            with self.assertRaises(m.MigrationError):
                m.password_records(malformed)

    def test_roles_no_general_privilege(self):
        r={role["rolename"]:role["acls"] for role in m.roles()}
        def pairs(name):return {(a["acltype"],a["topic"]) for a in r[name]}
        self.assertEqual(pairs(m.ROLE_MANAGER),{("publishClientSend",m.CONTROL),
            ("subscribeLiteral",m.RESPONSE),("publishClientReceive",m.RESPONSE)})
        self.assertEqual(pairs(m.ROLE_DEVICE),{("publishClientSend","iot/%u/"+n) for n in ("telemetry","status","ack")}
            | {("subscribePattern","iot/%u/cmd"),("publishClientReceive","iot/%u/cmd")})
        self.assertEqual(pairs(m.ROLE_BACKEND),{("publishClientSend","iot/+/cmd")} |
            {(kind,topic) for kind in ("subscribeLiteral","publishClientReceive")
             for topic in ("iot/+/telemetry","iot/+/status","iot/+/ack","$SYS/broker/uptime")})
        self.assertTrue(all(a["allow"] and "#" not in a["topic"] for rows in r.values() for a in rows))

    def test_malformed_or_dangerous_records_refused(self):
        valid=legacy("esp-01")
        bad=(b"",valid[:-1],legacy("esp-01","esp-01"),legacy(m.MANAGER),
             valid+b"esp-bad:clearpassword\n",valid.replace(b"$7$101$",b"$7$9999999$"),
             valid.replace(b"$7$101$",b"$6$101$"),legacy(*[f"esp-{i:02}" for i in range(17)]),
             valid.replace(b"esp-01",b"iot/#"),valid.replace(b"backend",b"other-account"))
        for raw in bad:
            with self.subTest(length=len(raw)):
                with self.assertRaises(m.MigrationError):m.build_config(raw,"a"*64)
        with self.assertRaises(m.MigrationError):m.build_config(valid,"insecure")

    def test_broker_boot_requires_existing_safe_dynamic_state(self):
        command=m.BROKER_ENTRYPOINT[2]
        self.assertIn("umask 077",command)
        self.assertIn("test ! -L /mosquitto/data/dynamic-security.json",command)
        self.assertIn("1883:1883:600",command)
        self.assertIn("exec /usr/sbin/mosquitto",command)
        cfg=Path("mosquitto/config/mosquitto-dynsec.conf").read_text()
        self.assertIn("allow_anonymous false",cfg)
        self.assertIn("per_listener_settings false",cfg)
        self.assertIn("plugin_opt_config_file /mosquitto/data/dynamic-security.json",cfg)
        self.assertNotIn("password_file",cfg)
        self.assertNotIn("acl_file",cfg)
        self.assertIn("listener 8883",cfg)

    def test_root_guard_and_no_overwrite(self):
        with tempfile.TemporaryDirectory() as d:
            base=Path(d); target=base/m.FILENAME
            target.write_bytes(b"existing-revocation-state")
            with patch.object(m.os,"geteuid",return_value=1000):
                with self.assertRaises(m.MigrationError):
                    m.install_initial_config(base/"passwd",base,"a"*64)
            with patch.object(m.os,"geteuid",return_value=0),patch.object(m,"safe_dir"),patch.object(m,"read_legacy",return_value=legacy("esp-01")):
                with self.assertRaises(m.MigrationError):
                    m.install_initial_config(base/"passwd",base,"a"*64)
            self.assertEqual(target.read_bytes(),b"existing-revocation-state")

if __name__=="__main__":
    unittest.main()

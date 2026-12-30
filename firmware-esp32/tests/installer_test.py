import configparser
import hashlib
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import installer as kit

ini = configparser.ConfigParser(interpolation=None)
ini.read(kit.ROOT / "platformio.ini")
assert {s[4:] for s in ini if s.startswith("env:")} == set(kit.TARGETS)
with TemporaryDirectory() as tmp, patch.object(kit, "ROOT", Path(tmp)), \
        patch.object(kit.flash_tools, "esptool_path", return_value="esptool.py"), \
        patch.object(kit.subprocess, "run") as run:
    folder = Path(tmp) / "images"
    folder.mkdir()
    hashes = {}
    for _, name in kit.flash_tools.IMAGES:
        (folder / name).write_bytes(name.encode())
        hashes[name] = hashlib.sha256(name.encode()).hexdigest()
    (folder / "sha256.json").write_text(json.dumps(hashes))
    for target, (board, _) in kit.TARGETS.items():
        kit.upload("COM5", target, True)
        cmd = run.call_args.args[0]
        assert "erase_flash" not in cmd and "COM5" in cmd
        assert cmd[-8] == ("0x1000" if board in ("esp32", "cam", "s2") else "0x0000")
        assert cmd[-6::2] == ["0x8000", "0xe000", "0x10000"]
        if board == "s3-n16r8":
            assert "16MB" in cmd and "esp32s3" in cmd
    assert run.call_count == len(kit.TARGETS)
print("PASS USB layout and selection")

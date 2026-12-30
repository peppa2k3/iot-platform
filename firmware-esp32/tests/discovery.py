"""Exercise real subprocess discovery without opening serial or using host packages."""
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import installer

flash = installer.flash_tools


def stub(path, version):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text('import sys\nassert sys.argv[1:] == ["version"]\n'
                    'print("esptool.py v' + version + '")\nprint("' + version + '")\n')
    return path


def check(tmp):
    home = tmp / "Test User"
    root = tmp / "USB kit"
    root.mkdir()
    override = tmp / "pio" / "pkg"
    override.mkdir(parents=True)
    core = tmp / "other" / "core"
    with patch.object(flash, "ROOT", root), patch.object(Path, "home", return_value=home), \
            patch.dict(os.environ, PLATFORMIO_PACKAGES_DIR=str(override), PLATFORMIO_CORE_DIR=str(core)):
        original = stub(home / ".platformio/packages/tool-esptoolpy@1.40501.0/esptool.py", "4.5.1")
        assert flash.esptool_path() == original
        newer = stub(core / "packages/tool-esptoolpy/esptool.py", "4.11.0")
        newer.with_name("package.json").write_text('{"name":"tool-esptoolpy","version":"2.41100.0"}')
        assert flash.esptool_path() == newer
        configured = stub(override / "tool-esptoolpy/esptool.py", "4.8.1")
        assert flash.esptool_path() == configured
        bundled = stub(root / "tools/esptool.py", "4.5.1")
        assert flash.esptool_path() == bundled
        bundled.write_text("raise SystemExit(2)")
        stub(configured, "5.0.0")
        assert flash.esptool_path() == newer
        original.unlink()
        newer.unlink()
        with patch.object(flash, "package_roots", return_value=[override]):
            try:
                flash.esptool_path()
            except RuntimeError as exc:
                assert "Chua ghi flash" in str(exc)
            else:
                raise AssertionError("Incompatible tool accepted")


with TemporaryDirectory() as tmp:
    check(Path(tmp))
print("PASS isolated USB kit, empty override, fallback directories and CLI version probes")

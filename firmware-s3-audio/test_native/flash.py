"""USB wizard and Windows path regression tests without touching a board."""
import hashlib
import json
import os
from pathlib import Path
import ssl
import subprocess
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import flash_tools as flash
import setup_device as wizard


def check_windows(root):
    pkgs = root / "PlatformIO Home" / "packages"
    pkgs.mkdir(parents=True)
    with patch.dict(os.environ, PLATFORMIO_PACKAGES_DIR=str(pkgs), SystemRoot=str(root)), \
         patch.object(sys, "platform", "win32"), patch.object(subprocess, "run") as run:
        run.side_effect = [SimpleNamespace(returncode=1), SimpleNamespace(returncode=0),
                           subprocess.CalledProcessError(1, "platformio"), SimpleNamespace(returncode=0)]
        try:
            flash.build_upload("COM5")
        except RuntimeError as exc:
            assert "BUILD FAILED" in str(exc)
        else:
            raise AssertionError("Failed build must stop upload")
        assert len(run.call_args_list) == 4
        busy, mapped, build, cleanup = run.call_args_list
        assert busy.args[0][1] == "Z:" and mapped.args[0][1] == "Y:"
        assert build.kwargs["env"]["PLATFORMIO_PACKAGES_DIR"] == r"Y:\packages"
        assert cleanup.args[0][1:] == ["Y:", "/D"]
        assert os.environ["PLATFORMIO_PACKAGES_DIR"] == str(pkgs)


def check_kit(root):
    folder = root / "images"
    folder.mkdir()
    hashes = {}
    for _, name in flash.IMAGES:
        (folder / name).write_bytes(name.encode())
        hashes[name] = hashlib.sha256(name.encode()).hexdigest()
    (folder / "sha256.json").write_text(json.dumps(hashes))
    der = ssl.create_default_context().get_ca_certs(binary_form=True)[0]
    cert = root / "iot-ca.crt"
    cert.write_text(ssl.DER_cert_to_PEM_cert(der))
    inputs = ["com5", "1", str(cert), hashlib.sha256(der).hexdigest(), "esp32-s3-01", "Test Wifi", ""]
    ports = [SimpleNamespace(device="COM5", description="mock CH343")]
    with patch.object(sys, "argv", ["setup_device.py", "--prebuilt"]), \
         patch.object(sys.stdin, "isatty", return_value=True), \
         patch("serial.tools.list_ports.comports", return_value=ports), \
         patch("builtins.input", side_effect=inputs), patch("builtins.print"), \
         patch("getpass.getpass", side_effect=["m" * 32, "test-wifi"]), \
         patch("serial.Serial"), patch("time.sleep"), patch.object(wizard, "transfer") as transfer, \
         patch.object(flash, "ROOT", root), patch.object(flash, "esptool_path", return_value="esptool.py"), \
         patch.object(subprocess, "run") as run:
        wizard.main()
        assert transfer.call_count == 1 and transfer.call_args.args[1].startswith(b"CFG3")
        write, monitor = [call.args[0] for call in run.call_args_list]
        assert write[1:8] == ["esptool.py", "--chip", "esp32s3", "--port", "COM5", "--baud", "57600"]
        assert "write_flash" in write and "erase_flash" not in write
        assert write[-8::2] == ["0x0000", "0x8000", "0xe000", "0x10000"]
        assert monitor[1:5] == ["-m", "platformio", "device", "monitor"]
        (folder / "firmware.bin").write_bytes(b"corrupt")
        try:
            flash.flash_prebuilt("COM5")
        except RuntimeError as exc:
            assert "SHA-256" in str(exc)
        else:
            raise AssertionError("Damaged file was accepted")
        assert run.call_count == 2


with TemporaryDirectory() as tmp:
    check_windows(Path(tmp))
    check_kit(Path(tmp))
print("PASS Windows build failure cleanup, prebuilt COM5 setup, image corruption rejection")

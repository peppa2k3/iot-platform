"""Use PlatformIO's installed tools. The binary kit never invokes GCC."""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
IMAGES = (
    ("0x0000", "bootloader.bin"),
    ("0x8000", "partitions.bin"),
    ("0xe000", "boot_app0.bin"),
    ("0x10000", "firmware.bin"),
)


def packages():
    core = Path(os.getenv("PLATFORMIO_CORE_DIR", Path.home() / ".platformio"))
    return Path(os.getenv("PLATFORMIO_PACKAGES_DIR", core / "packages"))


@contextmanager
def build_environment():
    """Avoid extremely long Windows SDK include paths without moving files."""
    env = os.environ.copy()
    pkgs = packages()
    if sys.platform != "win32" or not pkgs.is_dir() or len(str(pkgs)) < 16:
        yield env
        return
    # Map the parent, not the packages directory, so PlatformIO's packages.lock
    # remains next to the same packages directory. Never overwrite a mapping.
    subst = str(Path(os.environ["SystemRoot"]) / "System32" / "subst.exe")
    drive = None
    for letter in "ZYXWVUTSRQP":
        candidate = letter + ":"
        try:
            result = subprocess.run([subst, candidate, str(pkgs.absolute().parent)],
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except OSError:
            break
        if result.returncode == 0:
            drive = candidate
            break
    try:
        if drive:
            env["PLATFORMIO_PACKAGES_DIR"] = drive + "\\" + pkgs.name
            print("Temporary short SDK path:", env["PLATFORMIO_PACKAGES_DIR"], flush=True)
        else:
            print("Could not shorten SDK path. Trying original paths.", flush=True)
        yield env
    finally:
        if drive:
            if subprocess.run([subst, drive, "/D"]).returncode:
                print("Close programs using", drive, "then run: subst", drive, "/D")


def build_upload(port, target="iot", root=ROOT):
    with build_environment() as env:
        cmd = [sys.executable, "-m", "platformio", "run", "-e", target]
        try:
            subprocess.run(cmd, cwd=root, env=env, check=True)
        except subprocess.CalledProcessError as error:
            raise RuntimeError("BUILD FAILED before upload. For CreateProcess errors, use "
                               "a matching USB kit or check the board toolchain (cc1plus.exe).") from error
        subprocess.run(cmd + ["-t", "upload", "--upload-port", port],
                       cwd=root, env=env, check=True)


def esptool_path():
    base = packages()
    for folder in [base / "tool-esptoolpy@1.40501.0", base / "tool-esptoolpy",
                   *sorted(base.glob("tool-esptoolpy@*"))]:
        script = folder / "esptool.py"
        if script.is_file() and (folder / "package.json").is_file():
            info = json.loads((folder / "package.json").read_text(encoding="utf-8"))
            if info.get("name") == "tool-esptoolpy" and info.get("version","").startswith("1.4"):
                return script
    raise RuntimeError("Khong tim thay esptool 4.x cua PlatformIO. Kiem tra thu muc .platformio/packages.")


def flash_command(port, root, tool, chip="esp32s3", size="16MB", freq="80m"):
    folder = root / "images"
    expected = json.loads((folder / "sha256.json").read_text(encoding="ascii"))
    cmd = [sys.executable, str(tool), "--chip", chip, "--port", port,
           "--baud", "57600", "--before", "default_reset", "--after", "hard_reset",
           "write_flash", "-z", "--flash_mode", "dio", "--flash_freq", freq,
           "--flash_size", size]
    for offset, name in IMAGES:
        if name == "bootloader.bin" and chip in ("esp32", "esp32s2"):
            offset = "0x1000"
        path = folder / name
        if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != expected.get(name):
            raise RuntimeError("File thieu hoac sai SHA-256: " + name + ". Giai nen lai goi goc.")
        cmd.extend([offset, str(path)])
    return cmd


def flash_prebuilt(port):
    cmd = flash_command(port, ROOT, esptool_path())
    print("ESP32-S3 N16R8 | iot v0.3.0 | SHA-256 OK | USB 57600 | no build",flush=True)
    subprocess.run(cmd, cwd=ROOT, check=True)

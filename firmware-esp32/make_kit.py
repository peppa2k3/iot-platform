"""Build exactly one target, then package only its four images and USB tools."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

from installer import ROOT, TARGETS, describe, flash_tools


def include_uploader(z):
    """Ship the pinned standalone CLI, its Python sources, stub sources and licence."""
    folder = flash_tools.esptool_path().parent
    manifest = json.loads((folder / "package.json").read_text(encoding="utf-8"))
    if manifest.get("name") != "tool-esptoolpy" or manifest.get("version") != "1.40501.0":
        raise RuntimeError("Package kits with platformio/tool-esptoolpy@1.40501.0")
    for name in ("esptool.py", "LICENSE", "README.md", "package.json"):
        z.write(folder / name, "tools/" + name)
    for tree in ("esptool", "flasher_stub"):
        for path in sorted((folder / tree).rglob("*")):
            if path.is_file() and "__pycache__" not in path.parts and path.suffix != ".pyc":
                z.write(path, "tools/" + path.relative_to(folder).as_posix())


def check_kit(path):
    """Verify that the extracted kit uses its own CLI before publication."""
    with tempfile.TemporaryDirectory() as tmp, zipfile.ZipFile(path) as z:
        z.extractall(tmp)
        test = """
from pathlib import Path
import flash_tools
tool = flash_tools.esptool_path()
assert tool == Path.cwd() / 'tools' / 'esptool.py'
assert (tool.parent / 'esptool/targets/stub_flasher/stub_flasher_32s3.json').is_file()
"""
        subprocess.run([sys.executable, "-E", "-B", "-c", test], cwd=tmp, check=True)


def build(target, dest):
    with flash_tools.build_environment() as env:
        subprocess.run([sys.executable, "-m", "platformio", "run", "-e", target],
                       cwd=ROOT, env=env, check=True)
    sdk = next(p for p in flash_tools.packages().glob("framework-arduinoespressif32*")
               if (p / "package.json").is_file() and
               json.loads((p / "package.json").read_text())["version"].startswith("3.20017."))
    hashes = {}
    dest.mkdir(exist_ok=True, parents=True)
    version = "0.5.0" if target == "s3-n16r8-audio" else "0.4.0"
    archive = dest / f"{target}-v{version}-USB2.zip"
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
        include_uploader(z)
        for name in ("setup_device.py", "flash_tools.py"):
            z.write(ROOT.parent / "firmware-s3-audio" / name, name)
        for name in ("installer.py", "Monitor.cmd", "README.md"):
            z.write(ROOT / name, name)
        z.writestr("Setup-Device.cmd", (ROOT / "Setup-Device.cmd").read_bytes().replace(
            b"installer.py %*", b"installer.py --prebuilt %*"))
        z.writestr("target.txt", target)
        z.writestr("HUONG-DAN.txt", describe(target) + "\nGiai nen toan bo. Doc README.md. "
                   "Chay Setup-Device.cmd, chon 1 neu nap moi, 4 de giu dung cau hinh cu.\n")
        for _, name in flash_tools.IMAGES:
            src = sdk / "tools/partitions" if name == "boot_app0.bin" else ROOT / ".pio/build" / target
            data = (src / name).read_bytes()
            z.writestr("images/" + name, data)
            hashes[name] = hashlib.sha256(data).hexdigest()
        z.writestr("images/sha256.json", json.dumps(hashes, indent=2))
    check_kit(archive)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", choices=TARGETS)
    parser.add_argument("dest", type=Path)
    args = parser.parse_args()
    build(args.target, args.dest)

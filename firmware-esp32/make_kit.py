"""Build exactly one target, then package only its four images and USB tools."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import zipfile

from installer import ROOT, TARGETS, describe, flash_tools


def build(target, dest):
    with flash_tools.build_environment() as env:
        subprocess.run([sys.executable, "-m", "platformio", "run", "-e", target],
                       cwd=ROOT, env=env, check=True)
    sdk = next(p for p in flash_tools.packages().glob("framework-arduinoespressif32*")
               if (p / "package.json").is_file() and
               json.loads((p / "package.json").read_text())["version"].startswith("3.20017."))
    hashes = {}
    dest.mkdir(exist_ok=True, parents=True)
    with zipfile.ZipFile(dest / f"{target}-v0.4.0-USB.zip", "w", zipfile.ZIP_DEFLATED) as z:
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


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", choices=TARGETS)
    parser.add_argument("dest", type=Path)
    args = parser.parse_args()
    build(args.target, args.dest)

"""Build a Windows USB flash kit for this exact project and board layout."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import zipfile

from flash_tools import ROOT, IMAGES, packages


def build(dest):
    subprocess.run([sys.executable, "-m", "platformio", "run", "-e", "iot"],
                   cwd=ROOT,check=True)
    sdk = packages() / "framework-arduinoespressif32"
    if not (sdk / "tools" / "partitions" / "boot_app0.bin").is_file():
        sdk = next(packages().glob("framework-arduinoespressif32@3.20017*"))
    contents = {}
    for _, name in IMAGES:
        folder = sdk / "tools" / "partitions" if name == "boot_app0.bin" else ROOT / ".pio/build/iot"
        contents[name] = (folder / name).read_bytes()
    with zipfile.ZipFile(dest, "w", compression=zipfile.ZIP_DEFLATED) as z:
        for name in ("setup_device.py", "flash_tools.py", "Monitor.cmd",):
            z.write(ROOT / name, name)
        z.writestr("Setup-Device.cmd", (ROOT / "Setup-Device.cmd").read_bytes().replace(
            b"setup_device.py %*", b"setup_device.py --prebuilt %*"))
        z.writestr("Nap-S3.cmd", '@echo off\r\ncall "%~dp0Setup-Device.cmd"\r\n')
        z.writestr("HUONG-DAN.txt", """ESP32-S3 N16R8 | Audio + IoT 0.3.0 | USB-UART | Windows
1. Giai nen toan bo ZIP. Dong Serial Monitor. Chay Nap-S3.cmd.
2. Chon dung COM cua board. Chon 1 de nap va thay cau hinh.
3. Nhap duong dan iot-ca.crt va SHA-256 CA tu Web Owner.
4. Cho esptool ghi xong roi nhap ID thiet bi, mat khau MQTT, Wi-Fi 2.4 GHz.
5. Luu rieng ma AP. Nhan Enter, go n. Kiem tra Online tren Web.
Neu da nap thanh cong nhung cau hinh loi, chon 2. Monitor.cmd chi mo Monitor.
Muc 4 chi nap, khong thay cau hinh. Khong dung muc 4 neu can thiet lap lan dau.
Can PlatformIO IDE va esptool 4.x da cai. Khong can GCC hoac Internet de ghi flash.
Khong nap cho ESP32 classic, C3 hay S3 khac bo nho.
""")
        z.writestr("images/sha256.json",json.dumps(
            {n: hashlib.sha256(b).hexdigest() for n,b in contents.items()},indent=2))
        for name,data in contents.items():
            z.writestr("images/"+name,data)


if __name__ == "__main__":
    build(Path(sys.argv[1]))

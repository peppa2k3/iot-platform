"""ESP32-S3 v0.3.0 USB setup. No credentials in build flags, argv, or project files."""
import argparse
import getpass
import hashlib
from pathlib import Path
import re
import secrets
import ssl
import struct
import subprocess
import sys
import time
import warnings

from flash_tools import build_upload, flash_prebuilt

ROOT = Path(__file__).resolve().parent
PREFIX = struct.Struct("<33s129s25s33s64s194x")
HEADER = struct.Struct("<4sII")
HOST = "iot.techreview.io.vn"


def checked_ca(pem, expected):
    pem = pem.strip().replace("\r\n", "\n") + "\n"
    if len(pem) > 4096 or not re.fullmatch(
        r"-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n", pem
    ):
        raise ValueError("Can 1 chung chi CA cong khai PEM tu Web Owner, toi da 4096 bytes.")
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_verify_locations(cadata=pem)
    if context.cert_store_stats()["x509_ca"] != 1:
        raise ValueError("Chung chi khong phai CA.")
    # Match Node X509Certificate.fingerprint256 over DER, not the PEM file bytes.
    digest = hashlib.sha256(ssl.PEM_cert_to_DER_cert(pem)).hexdigest()
    if digest != re.sub(r"[:\s]", "", expected).lower():
        raise ValueError("SHA-256 CA khong khop voi Web Owner. Dung cau hinh.")
    return pem


def frame(device, password, key, ssid, wifi, ca):
    if not re.fullmatch("[a-z0-9][a-z0-9-]{1,30}[a-z0-9]", device) or device in (
        "backend", "iot-provisioner"
    ):
        raise ValueError("Device ID khong hop le.")
    if not re.fullmatch(r"[a-zA-Z0-9_-]{24}", key):
        raise ValueError("Setup key invalid.")
    if (not 12 <= len(password.encode()) <= 128 or password.strip() != password
            or ":" in password or "\0" in password):
        raise ValueError("Kiem tra lai mat khau MQTT cua thiet bi.")
    if not 1 <= len(ssid.encode()) <= 32 or "\0" in ssid:
        raise ValueError("SSID phai dai 1-32 bytes.")
    if not 8 <= len(wifi.encode()) <= 63 or "\0" in wifi:
        raise ValueError("Wi-Fi WPA2 ca nhan, mat khau 8-63 bytes.")
    body = PREFIX.pack(device.encode(), password.encode(), key.encode(),
                       ssid.encode(), wifi.encode()) + ca.encode("ascii") + b"\0"
    check = 2166136261
    for byte in body:
        check = ((check ^ byte) * 16777619) & 0xffffffff
    return HEADER.pack(b"CFG3", len(body), check) + body


def wait_line(port, wanted, seconds):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        line = port.readline().strip()
        if line == wanted:
            return True
        if line == b"S3CFG3 FAILED":
            break
    return False


def transfer(port, packet):
    port.reset_input_buffer()
    port.write(b"@")
    if not wait_line(port, b"S3CFG3 READY", 18):
        raise RuntimeError("Khong dung firmware USB CFG3, COM ban hoac USB loi. Chua gui mat khau.")
    if port.write(packet) != len(packet):
        raise RuntimeError("USB ghi thieu. Chay lai buoc cau hinh.")
    port.flush()
    if not wait_line(port, b"S3CFG3 SAVED", 10):
        raise RuntimeError("Chua xac nhan luu. Kiem tra USB, CA va NVS. Chay lai muc 2.")


def pio(*args, root=ROOT):
    subprocess.run([sys.executable, "-m", "platformio", *args], cwd=root, check=True)


def main(project=None):
    import serial
    from serial.tools import list_ports
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--monitor", action="store_true")
    parser.add_argument("--prebuilt", action="store_true", help="Use verified local images, no compilation")
    args = parser.parse_args()
    if args.prebuilt and not project:
        print("NAP SAN ESP32-S3 N16R8 | iot v0.3.0 | khong bien dich")
    if not sys.stdin.isatty():
        raise RuntimeError("Open an interactive terminal.")
    ports = list(list_ports.comports())
    for p in ports:
        print(p.device, p.description)
    port = input("Cong USB-UART (VD COM5): ").strip()
    port = next((p.device for p in ports if p.device.lower() == port.lower()), None)
    if not port:
        raise ValueError("Khong tim thay cong. Kiem tra cap USB data va dong Serial Monitor.")
    if args.monitor:
        action = "3"
    else:
        print("1. Nap iot + cau hinh moi (thay firmware, thay cau hinh cu)")
        print("2. Chi cau hinh lai qua USB (thay CA, MQTT, Wi-Fi va ma AP)")
        print("3. Mo Serial Monitor, giu nguyen")
        print("4. Chi nap iot, giu cau hinh cung loai trong NVS")
        action = input("Chon 1/2/3/4, Enter de huy: ").strip()
    if action not in ("1", "2", "3", "4"):
        return
    if project and action in ("1", "4"):
        target = project.choose(args.prebuilt)
    if action in ("1", "2"):
        print("Owner > Quan ly thiet bi. Dung CA va mat khau RIENG cua thiet bi.")
        print("MQTT TLS:", HOST, "8883")
        ca_path = Path(input("Keo file iot-ca.crt vao day hoac nhap duong dan: ").strip().strip('"'))
        if not ca_path.is_file() or ca_path.stat().st_size > 8192:
            raise ValueError("Kiem tra lai duong dan iot-ca.crt.")
        pem = checked_ca(ca_path.read_text(encoding="ascii"), input("SHA-256 CA tren Web Owner: "))
    if action in ("1", "4"):
        if project:
            project.upload(port, target, args.prebuilt)
        elif args.prebuilt:
            flash_prebuilt(port)
        else:
            build_upload(port)
    if action in ("1", "2"):
        warnings.simplefilter("error", getpass.GetPassWarning)
        device = input("Device ID da dang ky (VD esp32-s3-01): ").strip()
        password = getpass.getpass("Device MQTT password: ")
        ssid = input("Wi-Fi SSID (2.4 GHz): ")
        wifi = getpass.getpass("Wi-Fi password: ")
        key = secrets.token_hex(12)
        packet = frame(device, password, key, ssid, wifi, pem)
        print("Chi ket noi voi board cua ban. Cho ESP khoi dong...")
        with serial.Serial(port, 115200, timeout=0.4, write_timeout=5) as stream:
            time.sleep(3.5)
            transfer(stream, packet)
        print("Da luu NVS. Giu rieng ma Wi-Fi setup nay de doi mang ve sau.")
        print("Danisa-" + device[-25:] + "   AP password: " + key)
        print("Khong chia se ma hoac anh chup cua so nay.")
        input("Nhan Enter sau khi luu ma de mo Monitor...")
    print("Nhan RST neu can. n: trang thai, w: doi Wi-Fi, h: menu, Ctrl+C: thoat")
    pio("device", "monitor", "--port", port, "--baud", "115200",
        root=project.ROOT if project else ROOT)


def run(project=None):
    try:
        main(project)
    except (KeyboardInterrupt, EOFError):
        print("Cancelled.")
        sys.exit(1)
    except (UnicodeError, ssl.SSLError, getpass.GetPassWarning):
        sys.exit("Kiem tra file CA PEM va dung terminal rieng ho tro nhap mat khau an.")
    except (ValueError, RuntimeError) as exc:
        sys.exit(str(exc))
    except subprocess.CalledProcessError:
        sys.exit("Lenh nap hoac Monitor that bai. Xem thong bao ngay phia tren.")
    except (OSError, ImportError):
        sys.exit("Kiem tra PlatformIO, duong dan, COM va cap USB. Dong cac Monitor khac.")


if __name__ == "__main__":
    run()

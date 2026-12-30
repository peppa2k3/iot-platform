"""Windows USB-UART installer. Source tree or single-target distribution."""
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
if not (ROOT / "setup_device.py").is_file():
    sys.path.insert(0, str(ROOT.parent / "firmware-s3-audio"))
import flash_tools
import setup_device

# esptool chip, flash size, speed and Owner board
BOARDS = {
    "esp32": ("esp32", "4MB", "40m", "esp32"),
    "c3": ("esp32c3", "4MB", "80m", "esp32-c3"),
    "s2": ("esp32s2", "4MB", "80m", "esp32-s2"),
    "s3": ("esp32s3", "8MB", "80m", "esp32-s3"),
    "s3-n16r8": ("esp32s3", "16MB", "80m", "esp32-s3-n16r8"),
    "cam": ("esp32", "4MB", "40m", "esp32-cam"),
}
TARGETS = {"s3-n16r8-audio": ("s3-n16r8", "audio.v1")}
for board in BOARDS:
    if board != "cam":
        TARGETS[board + "-env"] = (board, "environment.v1")
        TARGETS[board + "-relay"] = (board, "relay.v1")
TARGETS["cam-ai-thinker"] = ("cam", "camera.v1")


def describe(target):
    board, profile = TARGETS[target]
    _, size, _, name = BOARDS[board]
    return f"{target:18} | {profile:15} | {name} {size}"


def choose(prebuilt):
    if prebuilt:
        target = (ROOT / "target.txt").read_text("ascii").strip()
        if target not in TARGETS:
            raise ValueError("Unknown kit.")
    else:
        for i, name in enumerate(TARGETS, 1):
            print(f"{i:2}.", describe(name))
        entry = input("Chon so firmware, Enter de huy: ").strip()
        if not entry.isdecimal() or not 1 <= int(entry) <= len(TARGETS):
            raise ValueError("Da huy.")
        target = list(TARGETS)[int(entry) - 1]
    print(describe(target))
    if target.endswith("-relay"):
        print("Relay ACTIVE HIGH, OFF khi mat ket noi. Thao tai truoc khi nap.")
    if input("Kiem tra dung board, flash va profile. Go NAP de tiep tuc: ").strip() != "NAP":
        raise ValueError("Da huy.")
    return target


def upload(port, target, prebuilt):
    if not prebuilt:
        flash_tools.build_upload(port, target, ROOT)
        return
    chip, size, freq, _ = BOARDS[TARGETS[target][0]]
    cmd = flash_tools.flash_command(port, ROOT, flash_tools.esptool_path(), chip, size, freq)
    print("SHA-256 OK | USB 57600 | no build", flush=True)
    subprocess.run(cmd, cwd=ROOT, check=True)


if __name__ == "__main__":
    print("IoT Platform | ESP32 | MQTT v3 | Audio v0.5.0 / other v0.4.0")
    setup_device.run(sys.modules[__name__])

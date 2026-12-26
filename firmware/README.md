# ESP32 DevKit real-device enrollment (v1.3)

This firmware targets **classic ESP32 DevKit / esp32dev** (not ESP32-C3/S3).
Default firmware is monitor-only. It reports link presence, RSSI and optional
DHT22 sensor health over authenticated TLS, with all output GPIOs unconfigured.
The software uses the MQTT v2 protocol; upgrade backend before flashing.

## 1. Prepare device credentials

Create one distinct device ID and MQTT password through the platform's device
enrollment workflow. Never use backend/admin credentials on a board. Obtain the
**public trust-anchor PEM** for the TLS listener from an authenticated admin
source; check its fingerprint against the enrollment instructions. A server
certificate/CA from the wrong deployment will not work. Do not copy CA private keys.

Install Python 3 and PlatformIO Core in your development environment (or the
PlatformIO IDE extension for VS Code). On Windows, a local PlatformIO Core install can use
`py -3 -m pip install platformio==6.1.18`. Use the PlatformIO terminal with
`pio` available. From repository root:

```powershell
cd firmware
py -3 setup_secrets.py --ca C:\path\to\trusted-ca.crt
```

Linux/macOS: `python3 setup_secrets.py --ca /path/to/trusted-ca.crt`.
The default host is `iot.techreview.io.vn`, TLS port 8883. Use `--host` and
`--port` only for another authenticated environment; never disable TLS
verification. The helper prompts for ID, Wi-Fi SSID/password and device MQTT
password with both passwords hidden. It refuses to replace an existing
`include/secrets.h`. The file is Git-ignored (POSIX mode 0600; Windows inherits
the local folder ACL, so use a private NTFS directory). The compiled firmware
also contains credentials; keep binaries private. If any credentials leak,
revoke that device's credentials and provision again with a new password.

**Migration:** Do not reuse an older header without review. Recreate it with
the persisted public CA and credential pair, leaving old output pin/WOL macros
out initially. Existing journal records remain safe; do not erase NVS as a
normal upgrade step. An old CA can only be used if it is the actual configured
trust anchor for this listener.

## 2. Monitor-only build and USB flash

Disconnect all actuators and external loads. Verify the correct board and USB
data cable. In PlatformIO terminal:

```text
pio device list
pio run -e esp32dev
pio run -e esp32dev -t upload --upload-port COM5
pio device monitor --port COM5 -b 115200
```

Replace COM5 with the detected serial port (/dev/ttyUSB0, etc., on Linux).
Check PlatformIO documentation and USB permissions if a serial driver is
missing; no network or secret credentials appear in serial messages. On boards
requiring BOOT/EN during upload, follow the board manufacturer's instructions.

Expected: Wi-Fi associates, NTP establishes trusted wall time, MQTT TLS and
device login succeed; dashboard shows online within a few seconds. No actuator
controls are advertised. A monitor-only board reports sensorState unknown.

## 3. Optional low-voltage lab verification

To test with a harmless external indicator, **only after monitor-only works**,
connect an LED with suitable current-limiting resistor to GPIO25 and GND.
Optional DHT22 data to GPIO27 at 3.3V with the recommended data pull-up; follow
the sensor/module datasheet. Ensure common ground and correct polarity.
Do not connect an actual relay, fan, mains or other load for this demonstration.

```text
pio run -e esp32dev-led-dht-demo
pio run -e esp32dev-led-dht-demo -t upload --upload-port COM5
pio device monitor --port COM5 -b 115200
```

This explicitly opts in to one LED and DHT22. DHT22 absent/faulted results in
sensorState error while heartbeat stays online and LED state remains available.
The regular build can instead use locally chosen GPIO macros in secrets.h:
`IOT_LED_PIN`, `IOT_BUZZER_PIN`, `IOT_RELAY_PIN`, `IOT_FAN_PIN`, `IOT_DHT_PIN`.
Each pin defaults to -1 (disabled). Polarity macros are 0 active-high, 1
active-low; relay defaults to active-low **only when separately enabled**.
Use the allowlisted GPIOs in hardware_config.h and avoid pin overlap; the
compiler rejects otherwise. Disable the dedicated demo profile when managing
custom GPIO configuration. No WoL is enabled in the normal/recommended build.

GPIOs cannot power coils, motors, or mains. A qualified hardware designer must
validate appropriate drivers, isolation, flyback protection, safe OFF pull
resistors and reset/brownout behavior before allowing any load. Software is
not a certified safety interlock. Do not rely on this service for life-critical
or hazardous systems.

## 4. Actual board acceptance checklist

- Monitor-only board displays fresh sessions, no controllable outputs.
- Remove Wi-Fi: dashboard becomes offline after expiry. Reconnect: fresh
  session nonce; never replay prior queued commands.
- DHT22 disconnected or failing: test with a de-energized board; after reboot
  heartbeat remains alive, sensor flags error, no bogus history sample.
- LED test: start with output OFF; only a fresh authorized command changes
  state. Check dashboard ACK and the actual indicator separately.
- Disconnect Wi-Fi with LED on: firmware forces configured outputs OFF after
  loss is detected. Reconnect keeps OFF until a fresh authorized command.
- Reboot with LED on: configured outputs start OFF. Verify safe physical
  reset behavior with an unloaded board before using any external device.
- Wrong credentials or incorrect CA: connection fails; never switch to
  insecure TLS to bypass it.

Connection-loss handling forces OFF when software detects Wi-Fi/MQTT
disconnect, failed publish or invalid clock/journal. TCP/MQTT detection can
take the keepalive and socket timeouts; it is **not** a guaranteed real-time
cutoff. Reconnection does not restore previous ON state. A physical fail-off
circuit is needed if the consequence of an undetected link loss is hazardous.
The journal is bounded; expired/duplicate/superseded requests never cause
automatic replay. ACK describes a software-commanded GPIO state, not actual
position or power on a physical load. Monitor and demo builds and simulator
tests do not establish real-board electrical safety.

# IoT Smart Control Platform – Giai đoạn đầy đủ 3 giai đoạn
ESP32 → Mosquitto (TLS 8883) → Node.js → MongoDB → React (SSE, qua Traefik)

## Yêu cầu
VPS Ubuntu 22.04 có Docker Compose v2, Traefik đang chạy (docker provider), openssl.
CPU cần AVX cho MongoDB 7 (`grep -c avx /proc/cpuinfo` > 0), nếu không dùng `mongo:4.4` và đổi healthcheck sang `mongo`.

## Triển khai
1. DNS: trỏ DOMAIN và MQTT_HOST về VPS. MQTT_HOST phải là DNS trực tiếp (không qua proxy Cloudflare).
2. `cp .env.example .env && chmod 600 .env`, sửa mọi giá trị. Xem tên network/resolver: `docker network ls` và cấu hình Traefik.
3. `./scripts/init-mqtt.sh` (dùng sudo nếu tài khoản cần).
4. `sudo ufw allow 8883/tcp`
5. `docker compose up -d --build && docker compose ps`
6. `./scripts/add-device.sh esp32-01 'MatKhauManh'`
7. Firmware: `cp include/secrets.example.h include/secrets.h`, điền thông tin và ca.crt, rồi `pio run -t upload && pio device monitor`.
8. Mở https://DOMAIN (đăng nhập bằng ADMIN_USER / ADMIN_PASSWORD).

## Kiểm tra / xử lý lỗi
- `docker compose logs -f api mosquitto`
- `docker compose exec api wget -qO- http://127.0.0.1:3000/api/health`
- ESP32 lỗi -2: sai DNS, cổng bị chặn hoặc sai CA; lỗi 5: sai tài khoản.
- Sao lưu `mosquitto/certs` (ca.key giữ bí mật). Chứng chỉ broker hết hạn sau 825 ngày.
- Không publish cổng 1883 và 27017 ra ngoài.

## MQTT
- `iot/{id}/telemetry`: {temperature, humidity, rssi}
- `iot/{id}/status`: {online} (retained, có LWT)
- `iot/{id}/cmd`: {id, target: led|buzzer|relay|fan|wake|lock|shutdown|app:tên, state}
- `iot/{id}/ack`: {id, ok, state, error}
- Chờ ACK 4 giây, gửi tối đa 3 lần rồi đánh dấu timeout.

## Nâng cấp từ giai đoạn 1
Giải nén đè lên thư mục cũ (.env, chứng chỉ, passwd, secrets.h được giữ), sau đó:
`docker compose up -d --build && docker compose restart mosquitto`
rồi nạp lại firmware. LED ở GPIO2, còi chủ động ở GPIO25 (còi ăn dòng lớn phải qua transistor).

## Nâng cấp lên 3A
Giải nén đè, thêm vào `.env`: `JWT_SECRET`, `ADMIN_USER`, `ADMIN_PASSWORD` (xóa BASIC_AUTH), rồi `docker compose up -d --build`. Firmware không đổi.
Sau khi đăng nhập được, có thể xóa ADMIN_PASSWORD khỏi `.env`.

Vai trò: viewer (xem), operator (xem, điều khiển), admin (thêm quản lý người dùng).
Đổi vai trò hoặc khóa tài khoản sẽ thu hồi token ngay.

## Nâng cấp lên 3B
Giải nén đè, `docker compose up -d --build`, nạp lại firmware. Relay: GPIO26 (mặc định kích mức thấp), quạt: GPIO27 qua MOSFET/transistor, không nối trực tiếp.
Kiểm tra mạch với tải điện áp thấp trước; điện lưới cần relay cách ly và hộp kín.
Ngưỡng cảnh báo đặt trên WebUI (admin). Telegram: điền TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID.

## 3C: Windows Agent và Wake-on-LAN
Nâng cấp server: giải nén đè rồi `docker compose up -d --build`.

Agent (PC cần Node.js 22 LTS):
1. Trên VPS: `./scripts/add-device.sh pc-01 'MatKhauManh'`.
2. Chép thư mục `agent` sang PC (vd. `C:\IoTAgent`), thêm `ca.crt` (KHÔNG chép ca.key).
3. Copy `config.example.json` thành `config.json`, sửa host, id, password, `allow`, `apps` (đường dẫn .exe đầy đủ).
4. PowerShell quyền admin: `powershell -ExecutionPolicy Bypass -File .\install.ps1`.
Đổi config xong: `Stop-ScheduledTask IoTAgent; Start-ScheduledTask IoTAgent`. Agent chỉ chạy khi user đã đăng nhập.

Wake-on-LAN: bật WoL trong BIOS và card mạng (Magic Packet), tắt Fast Startup, PC cắm dây cùng mạng LAN/subnet với ESP32.
Khai báo `WOL_MAC` trong secrets.h, nạp firmware; nút "Đánh thức PC" nằm trên thẻ ESP32. ACK chỉ xác nhận đã phát gói, không xác nhận PC đã bật.

Bảo mật: chỉ admin (`pc:control`) điều khiển PC; agent chỉ chạy tác vụ khai báo trong config, không qua shell.
Người chiếm được VPS vẫn kích hoạt được các tác vụ đã cho phép, nên chỉ khai báo thứ cần thiết.

# Chuẩn bị vận hành ESP32 thật (v1.3)

## Không nhầm với bản demo

Website demo đang chạy chỉ đọc trên `iot.techreview.io.vn`. Candidate này là phần mềm vận hành thật: Web/Express, MongoDB và Mosquitto. Image `Dockerfile.real` **không** chạy demo và không có người dùng mặc định. Không lấy image demo từ tag cũ để điều khiển ESP. Dùng commit/digest đã kiểm tra trong Actions **Real IoT candidate (publish only)**.

Phần hạ tầng riêng cần review từ repo infra-deploy. Không chạy `docker compose up` của repo này đè lên máy chủ hiện hữu: nó là cấu hình phát triển/kiểm thử, không phải quyền deploy đã phê duyệt trên VPS.

## Kiến trúc mạng và hạn mức

| Thành phần | RAM giới hạn | CPU giới hạn | Đường truy cập |
|---|---:|---:|---|
| Mongo riêng | 512 MiB | 150m | Mongo 27017 chỉ mạng nội bộ |
| App thật (UI + API) | 192 MiB | 200m | 8080 nội bộ, Traefik HTTPS |
| Mosquitto riêng | 64 MiB | 100m | 1883 nội bộ; TLS 8883 chuyên cho ESP |

Tổng 768 MiB/450m; cộng quota profile đang chạy 1280 MiB/1550m = 2048 MiB/2000m. Giữ reserve host 512 MiB: cần ít nhất **2560 MiB RAM khả dụng theo guard**, thêm dung lượng đĩa ≥6144 MiB (hoặc cao hơn theo policy thực). Nếu giữ demo chạy song song trong giai đoạn candidate riêng, preflight overlap còn yêu cầu ≥2752 MiB khả dụng và ≥3 CPU logic; 4 vCPU/6–8 GiB RAM là cấu hình thực tế có dư địa. Không giảm reserve, dừng app khác hoặc tái sử dụng Mongo của production khác để ép vượt guard. Kiểm tra thực bằng preflight hạ tầng trước khi hứa deploy.

## Trình tự admin, sau khi hạ tầng và bản phát hành đạt

1. Giữ demo hiện hành tới lúc có kế hoạch cutover/rollback đã phê duyệt. Chạy preflight hạ tầng từ commit chính xác do quản trị viên review. Nó phải từ chối nếu thiếu tài nguyên, port 8883 có listener, DNS/route khác chiếm hostname hoặc binding hiện hữu lệch.
2. Dùng riêng DNS `iot.techreview.io.vn` (đã dùng cho demo) và cổng MQTT TCP/TLS **8883**. Không thay entrypoint Traefik, không mở 1883/27017/8080 ra Internet. Chỉ quản trị viên phê duyệt rule ingress 8883; ưu tiên allowlist mạng nguồn thiết bị nếu có, cần kiểm tra cả firewall nhà cung cấp VPS lẫn Docker port publishing (UFW riêng không đảm bảo chặn port Docker). Đừng sửa firewall mù. ESP không dùng CA/key của TLS HTTPS Traefik; dùng CA riêng MQTT.
3. Sau khi đủ tài nguyên và đã review commit app/provisioning, quản trị viên có thể chuẩn bị secret và certificate:

   ```sh
   sudo /usr/bin/python3 -I -B scripts/provision_real_iot.py init
   # Review plan; chỉ áp dụng sau phê duyệt:
   sudo /usr/bin/python3 -I -B scripts/provision_real_iot.py init --apply
   ```

   Đây là **chuẩn bị** vật tư TLS/secret cục bộ, không deploy, không mở port. Công cụ lưu runtime tại `/etc/infra-control-v2/iot-real/`, không sửa runtime của demo. Tài khoản web `iot-admin` và mật khẩu ngẫu nhiên riêng do admin nhập kín theo prompt. Lưu mật khẩu trong password manager; không gửi qua chat, không dùng lại pass của VPS/GitHub. Không đọc hoặc copy runtime.env/CA signing key sang máy khác ngoài kênh backup bảo mật.
4. Chỉ áp dụng quy trình cutover đã được review riêng trong infra-deploy. Candidate phải healthy trước khi thay route demo; xác minh HTTPS trả backend Mongo/MQTT readiness, owner login, route marker và TLS SAN MQTT trước khi cấp credential thiết bị. Nếu lỗi thì khôi phục chính demo release trước đó, giữ volume IoT thật để điều tra, không xóa dữ liệu. Hệ điều phối hiện tại không nhận arbitrary Compose/host port/bind mount nên không gửi image thật nhầm vào template demo `web8080-v1`.
5. Khi broker thật đã chạy và admin được quyền, tạo mỗi ESP một credential MQTT riêng:

   ```sh
   sudo /usr/bin/python3 -I -B scripts/provision_real_iot.py add-device esp32-01
   sudo /usr/bin/python3 -I -B scripts/provision_real_iot.py add-device esp32-01 --apply
   sudo /usr/bin/python3 -I -B scripts/provision_real_iot.py export-ca > ~/iot-ca.crt
   openssl x509 -in ~/iot-ca.crt -noout -sha256 -fingerprint
   ```

   Giới hạn bước đầu 16 credential ESP. Prompt MQTT password nhập kín; tạo riêng mạnh cho thiết bị (không dùng lại credential service/admin). Lưu mật khẩu thiết bị an toàn. Chuyển **chỉ** public `iot-ca.crt` tới máy lập trình qua kênh tin cậy, xác minh SHA-256 fingerprint ngoài băng; không chuyển ca.key. TLS test trên máy có đúng CA: `openssl s_client -connect iot.techreview.io.vn:8883 -servername iot.techreview.io.vn -verify_hostname iot.techreview.io.vn -CAfile iot-ca.crt -verify_return_error`. Không dùng TLS insecure.
6. Trên Windows, từ thư mục firmware, làm theo [hướng dẫn ESP32](../firmware/README.md). Tạo secrets.h local rồi build **monitor-only** trước, upload qua USB đúng COM. Bản chuẩn dùng classic ESP32 DevKit (không tự giả định C3/S3). Khi thấy board online trong dashboard mới thử cảm biến/LED điện áp thấp. Các tải điện nguy hiểm cần interlock phần cứng; không điều khiển thật dựa chỉ vào ACK phần mềm.

## Dữ liệu và vận hành

- Web viewer/operator/admin phân quyền, cookie secure. PC và Wake-on-LAN bị cấm trong cấu hình thật mặc định. Broker xác thực user riêng, chỉ được publish status/telemetry/ack của chính ID, chỉ subscribe cmd của chính ID. Không đăng nhập broker bằng tài khoản web.
- Nguồn telemetry online yêu cầu phiên mới, timestamp, cảm biến lỗi vẫn gửi heartbeat. Lệnh có deadline và journal chống replay; kết quả timeout/interrupted không phải xác nhận thiết bị đã tắt. Firmware default monitor-only và không tự bật đầu ra lại sau reconnect.
- Mongo volume và MQTT volume thuộc project riêng. Ghi nhật ký có giới hạn; telemetry TTL mặc định 30 ngày, audit vòng giới hạn. Theo dõi disk thực và chỉnh retention có chủ đích. Không dùng `docker compose down -v`, không prune volume không rõ chủ.
- Sao lưu dữ liệu Mongo bằng mongodump/archive gzip qua kênh quản trị, bảo vệ mật khẩu DB trong file tạm 0600, không ghi mật khẩu lên command line hoặc lịch sử shell tại VPS; giữ bản mã hóa ngoài VPS và kiểm thử restore vào database/volume riêng. Với standalone Mongo, mongodump trong khi có ghi không đảm bảo ảnh chụp point-in-time; cần cửa sổ bảo trì/quiesce thiết bị và API nếu yêu cầu nhất quán. Sao lưu riêng CA/credentials/runtime và metadata cutover trong kho admin mã hóa; CA private key không xuất sang ESP. CI thử backup/restore Mongo trên fixture cô lập; không dùng CI để xuất dữ liệu production.
- Xem [runbook provisioning và revoke](real-iot-provisioning.md). Thu hồi credential + SIGHUP ngăn login tiếp theo; nếu cần loại phiên đã xác thực, quản trị viên phải chủ động chọn restart **chỉ** broker IoT trong cửa sổ bảo trì (các board sẽ mất link và đầu ra phải fail OFF). Thay cert server có kế hoạch trước hạn, giữ CA đã tin cậy. Nếu CA/key/device credential bị lộ phải thu hồi/rotate theo quy trình admin; không tái tạo CA tùy tiện vì tất cả ESP đã trust CA sẽ mất kết nối.
- Nếu link mất, phần mềm tắt output khi phát hiện; không có cam kết hard realtime. Những test CI không thay cho đo điện áp, kiểm tra relay/board/polarity/safety tại chỗ.

## Xác nhận trước release

Workflow kiểm tra build firmware monitor-only, profile LED/DHT, native command boundary, Node/React tests, Docker stack thật theo hạn mức, Chrome login có Secure+HttpOnly cookie, MQTT TLS bằng CA đúng, quyền của thiết bị, SSE, dữ liệu bền vững qua restart và backup/restore isolated. Workflow phát hành **chỉ** sau bài test runtime cap thực; hash và OCI Linux/amd64 UID/revision được xác minh qua anonymous GHCR. Tuy nhiên không nạp/jumper ESP hoặc áp dụng hạ tầng thật trong CI.

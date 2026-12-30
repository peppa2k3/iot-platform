# IoT Smart Control Platform

> **IoT Platform v1.6 · S3 Audio v0.5.0 · ESP32 khác v0.4.0** — [Chọn bản và nạp USB](firmware-esp32/README.md) · [Hồ sơ v3](docs/DEVICE-PROFILES.md). Các hướng dẫn v1.3 và v1.4 bên dưới dành cho thiết bị cũ.

> **v1.4 Owner Management (nhánh phát triển):** quản lý vòng đời thiết bị MQTT, người dùng, chứng chỉ và onboarding trực tiếp từ UI. Bản này là ứng viên đang được kiểm thử, chưa thay production v1.3. Xem [hướng dẫn quản lý và vận hành](docs/OWNER-MANAGEMENT.md) và [thiết kế migration/release](docs/v1.4-host-release-design.md). Các bước script bên dưới là môi trường phát triển/legacy v1.3, không phải quy trình quản lý thiết bị v1.4.

> **Nhánh vận hành thật v1.3:** xem [chuẩn bị server ESP32 thật](docs/REAL-DEVICE-DEPLOY.md) và [hướng dẫn tạo secrets, build/flash ESP32](firmware/README.md). Không gọi máy chủ demo là broker vận hành. CI phát hành image thật nhưng không tự mở cổng hoặc thay thế demo.

ESP32 / agent Windows → Mosquitto MQTT → API Node.js + MongoDB → giao diện React qua SSE. Mosquitto mở TLS ra thiết bị; API và MongoDB chỉ dùng mạng Compose nội bộ. Bản 1.1 ổn định giao thức; bản 1.2 bổ sung dashboard vận hành. Nguyên tắc: **kết nối, sức khỏe cảm biến và kết quả lệnh là ba tín hiệu riêng**.

## Dashboard 1.2

Bấm thẻ **Lỗi cảm biến** để chỉ xem các thiết bị vẫn online nhưng không đo được, thay vì nhầm thiết bị mất mạng. Có thể kết hợp bộ lọc khu vực và tìm tên tiếng Việt không dấu. Biểu đồ nhiệt độ/độ ẩm dùng timestamp của máy chủ, tách khoảng trống thay vì nối giả giữa các lần mất mẫu.

Sáu khung từ 15 phút đến 30 ngày. Mỗi biểu đồ dùng tối đa **500 mẫu mới nhất trong khung**: min/trung bình/max là của các mẫu hiển thị, không phải thống kê toàn bộ tháng. Khi SSE mất kết nối, giao diện tạm khóa điều khiển và tải bù khi kết nối lại.

Muốn xem demo không cần VPS hoặc tài khoản: trong thư mục `web/`, chạy `npm ci` rồi `npm run demo`, sau đó mở **http://127.0.0.1:4177**. Ba thiết bị và mọi số liệu là giả lập, có mẫu mới khoảng 5 giây/lần. Demo chỉ đọc, không có nút điều khiển và chỉ lắng nghe trên máy của bạn. Kiểm thử giao diện tự động: dừng demo, chạy `npx playwright install chromium && npm run test:e2e`; nếu đã có Chrome/Chromium có thể trỏ `CHROMIUM_PATH` tới binary.

## Dựng môi trường mới

Các image chính thức pin theo digest đa kiến trúc để môi trường test và lúc pull dùng cùng nội dung. Khi cập nhật bản vá, thay digest có chủ đích rồi chạy lại CI.

Cần Linux, Docker Engine và Docker Compose v2 có `config --format json`, Python ≥3.9, OpenSSL và CPU hỗ trợ MongoDB 7. Web qua mạng external của Traefik. Khi thử local không kết nối thiết bị thật, dùng môi trường kiểm thử cô lập ở cuối trang.

1. Chuẩn bị DNS độc lập cho `DOMAIN` (web HTTPS) và `MQTT_HOST` (kết nối trực tiếp, không qua HTTP proxy). Điền đúng mạng/entrypoint/resolver của Traefik.
2. `(umask 077; set -C; cat .env.example > .env)` **chỉ khi chưa có .env**. Đặt các mật khẩu riêng cho Mongo quản trị, Mongo ứng dụng, MQTT backend và admin đầu tiên. Tạo riêng từng giá trị, ví dụ `openssl rand -hex 24`; `JWT_SECRET` dùng `openssl rand -hex 32`. Không source hoặc commit .env.
3. Từ bản clone tin cậy: `./scripts/init-mqtt.sh`. Script tạo thư mục/chứng chỉ và credential backend, giữ nguyên file đã tồn tại; từ chối nếu cấu hình TLS dở dang hoặc sai hostname. Không cần cấp sudo cho người dùng ứng dụng. Tài khoản có quyền Docker có quyền mạnh trên máy chủ.
4. `docker compose up -d --build && docker compose ps`. Xác nhận `docker compose exec api wget -qO- http://127.0.0.1:3000/api/health` trả cả Mongo và MQTT `true`. Mở qua HTTPS. Không publish 1883/27017. Chỉ cho phép cổng MQTT (mặc định TLS 8883) từ các mạng thiết bị cần dùng.
5. `./scripts/add-device.sh esp32-01` và nhập mật khẩu riêng khi được hỏi. Nên dùng chuỗi hex ngẫu nhiên; mật khẩu MQTT mới không chứa dấu hai chấm hoặc khoảng trắng đầu/cuối. Không đặt mật khẩu lên command line. Tự động hóa dùng `--password-stdin` với secret manager. Trùng ID sẽ **từ chối** chứ không xoay mật khẩu ngầm. Broker nạp lại passwd bằng SIGHUP, không restart.
6. ESP32: trong `firmware/`, sao chép `include/secrets.example.h` thành `include/secrets.h`, cấu hình Wi-Fi, MQTT và **chứng chỉ CA công khai**; chạy `pio run -e esp32dev` để build. Chỉ flash trong phiên thử đã chuẩn bị; kiểm tra lúc mất mạng, reset và mất cảm biến với tải thấp an toàn trước khi gắn thiết bị thật. GPIO2/25/26/27 tương ứng LED, còi, relay, quạt; kiểm tra cực tính và mạch kích thực tế. NTP phải hoạt động. Không chép ca.key ra thiết bị.
7. Agent Windows: chép `agent/`, CA công khai vào `ca.crt`, tạo `config.json` từ ví dụ và `npm ci --omit=dev` bằng Node ≥22. Mặc định **chỉ giám sát**. Nếu cần điều khiển, quản trị viên cục bộ bật `enableActions:true` và tự khai báo danh sách cho phép; MQTT không truyền đường dẫn, lệnh shell hay tham số thực thi. Xem `agent/install.ps1` trước khi đăng ký Scheduled Task, agent chạy trong phiên người dùng đăng nhập. Không dùng danh sách dài hơn mức cần thiết; bảo vệ thư mục cấu hình và journal bằng quyền tài khoản Windows.

## Nâng từ 1.0, không xóa volume

- Sao lưu MongoDB, thư mục config/CA, mật khẩu và cấu hình thiết bị trước; dừng gửi lệnh, chờ hàng lệnh cũ hết hạn. Nâng trong cửa sổ bảo trì. Không dùng `down -v`, không thay CA/mật khẩu thiết bị khi nâng.
- Mongo tạo user ứng dụng tự động **chỉ với volume mới**. Với volume cũ, giữ mật khẩu root hiện tại trong `MONGO_PASSWORD`; tạo mật khẩu riêng `MONGO_APP_PASSWORD`. Đăng nhập bằng user quản trị hiện có: `docker compose exec mongo mongosh --quiet --username iot --authenticationDatabase admin --password`. Trong mongosh chạy:

  ```javascript
  db.getSiblingDB('iot').createUser({user:'iot_app',pwd:passwordPrompt(),roles:[{role:'readWrite',db:'iot'}]})
  ```

  Nhập đúng mật khẩu ứng dụng khi được hỏi. Nếu user đã tồn tại, kiểm tra role bằng `db.getSiblingDB('iot').getUser('iot_app')`; không tạo lại/reset mù. API không nhận mật khẩu root. `MONGO_URL` chỉ là tùy chọn khi chạy Node ngoài Compose, hãy dùng user ứng dụng.
- Kiểm tra `.env` mode 0600, bổ sung biến mới rồi chạy lại init; không tự tái sinh CA nếu có lỗi. Với cert sắp hết hạn/sai host hoặc bộ file thiếu, khôi phục bản sao/đổi cert theo kế hoạch thay vì xóa thư mục. Khởi động API, broker và web mới. Không vận hành hai phiên API điều khiển song song trên cùng DB/broker. Sau đó nâng firmware và agent từng thiết bị. Thiết bị v1 **xem được nhưng không điều khiển được** cho tới khi nâng v2; sau reconnect phải có heartbeat và trạng thái đầu ra mới.
- Rollback code: dừng gửi lệnh, đợi lệnh hết hạn, quay về source/ảnh đã lưu và cấu hình theo phiên bản. Giữ backup độc lập; không dùng firmware cũ để thử lại một lệnh có kết quả không rõ. Dữ liệu telemetry cũ vẫn đọc được. Thay `RETENTION_DAYS` trên DB cũ không tự sửa TTL index đã tồn tại; phải review và migrate index (rút thời gian giữ sẽ xóa dữ liệu cũ).

## Giao thức và ý nghĩa trạng thái

- Topic `iot/{id}/{status,telemetry,cmd,ack}`, ACL theo tên MQTT riêng của từng thiết bị. `status` v2 gồm `online,protocolVersion:2,bootId,sensorState`. Tên `bootId` ở đây **đổi mỗi lần kết nối MQTT**, không chỉ khi khởi động. Giữ LWT và heartbeat định kỳ. Bản tin retained khi subscribe lại không phải bằng chứng còn kết nối.
- ESP vẫn báo heartbeat và trạng thái đầu ra khi DHT22 hỏng; thiếu mẫu không được ghi thành 0 và không tự làm thiết bị offline. Chỉ cặp nhiệt độ/độ ẩm hợp lệ được ghi vào lịch sử và gửi sự kiện SSE `telemetry` cùng ID DB. Trạng thái GPIO được thiết bị báo lại, **không phải** cảm biến xác nhận tiếp điểm relay hoặc tải vật lý.
- Lệnh v2 dùng `id,target,state,protocolVersion,bootId,issuedAt,expiresAt`. Không retained, thời hạn 15 s, set-output có thể gửi lại cùng ID sau 4 s, tối đa ba lần; tác vụ tức thời như WoL/PC chỉ gửi một lần ở tầng ứng dụng. Thiết bị kiểm tra phiên, thời hạn và thứ tự phát lệnh theo từng đầu ra/tác vụ. Lệnh mới đến muộn hơn một lệnh đã ghi nhận nhưng có thời điểm phát cũ hơn (hoặc trùng mili-giây mà khác ID) bị từ chối. Ghi ý định bền vững trước tác động. ACK của phiên khác/đã quá hạn không thay đổi kết quả. ESP PubSubClient publish ACK **QoS 0**; QoS 1 trên chiều gửi từ backend không biến ACK thành QoS 1. Agent Windows gửi ACK QoS 1.
- Khi mất điện giữa ghi journal và tác động, kết quả có thể **không xác định**. Không tuyên bố exactly-once: timeout/expired/interrupted không chứng minh tải đang tắt hoặc chưa chạy. Kiểm tra báo cáo mới hoặc trạng thái thực tế trước khi gửi lệnh khác. Nếu journal lỗi/đầy hoặc thời gian không đáng tin, thiết bị từ chối thay vì thực thi lại. Journal có 32 slot NVS (ESP) hoặc 64 bản ghi trên đĩa cục bộ (Windows), giữ qua TTL + 60 s. Không dùng NVS cho tự động hóa tần suất cao; đánh giá độ bền flash với tần suất tác động thực tế. ESP khởi động với đầu ra OFF, không phát lại/khôi phục đầu ra cũ.
- Viewer xem; operator điều khiển đầu ra và xác nhận cảnh báo; admin quản lý người dùng/thiết bị và tác vụ PC. API `GET /api/audit?limit=50` chỉ dành cho admin: ghi thay đổi có thẩm quyền và vòng đời lệnh, không lưu mật khẩu/payload thô. Nhật ký cục bộ vòng tối đa 8.192 sự kiện/4 MiB, không thay cho kho log chống chỉnh sửa. Thiết bị/cảnh báo/đồ thị dùng SSE; history có `minutes` và `limit` (tối đa 500 mẫu gần nhất, không phải downsample toàn bộ khoảng).

## Kiểm thử không dùng thiết bị thật

Dùng Node 22.22.2+ (nhánh 22 LTS) hoặc 24.15+ cho toolchain web; CI kiểm tra trên Node 22.

```sh
(cd backend && npm ci && npm test)
(cd web && npm ci && npm test && npm run build)
(cd agent && npm ci && npm test)
python3 -m unittest discover -s tests -p 'provision*.py'
g++ -std=c++17 -Wall -Wextra -Werror -I firmware/include firmware/tests/protocol_test.cpp -o /tmp/iot-protocol-test && /tmp/iot-protocol-test
```

Workflow **IoT CI** biên dịch firmware với example header và chạy Docker Compose thật (MongoDB + Mosquitto TLS + API + Nginx) cùng thiết bị LED giả lập. Để chạy integration, dùng **bản clone sạch riêng** không có .env, cert hoặc volume vận hành: `npm ci --prefix backend && bash tests/integration/run.sh`. Script dùng network/volume riêng, cổng loopback 18080/18883; chỉ tháo stack thử của nó. Không cần secrets GitHub và không deploy lên VPS.

## Image staging demo công khai (chỉ đọc)

Nhánh `deploy/v1.2-readonly-demo` đóng gói UI và tiến trình demo độc lập trong `web/Dockerfile.demo`. Image không chứa API điều khiển, MQTT, MongoDB hay thiết bị thật. Chỉ có dữ liệu giả lập; HTTP 8080 nội bộ và `/health`, giữ nguyên chế độ desktop localhost ở trên. Container chạy UID1000, hỗ trợ filesystem read-only, không cần capability hoặc volume. CI kiểm thử image với giới hạn 192 MiB / 0,25 CPU và phát hành theo digest lên GHCR; chỉ triển khai digest đã kiểm thử qua policy staging, không mở trực tiếp cổng ra internet.

### DNS cô lập trong bản real staging

Nhánh `deploy/v1.3-isolated-dns` yêu cầu đúng endpoint nội bộ `MONGO_HOST=infra-iot-platform-real-v1-mongo-1` và `MQTT_URL=mqtt://infra-iot-platform-real-v1-mosquitto-1:1883` ở chế độ REAL_DEPLOYMENT. Tên service ngắn `mongo`, `mosquitto` vẫn dùng khi phát triển. Điều này tránh tên trùng của workload cũ trên mạng Traefik chia sẻ; các service dữ liệu vẫn chỉ ở mạng riêng. CI tạo hai alias trùng giả trên mạng proxy, xác minh DNS chính xác và toàn bộ luồng thực. Không đổi dữ liệu hoặc mật khẩu.

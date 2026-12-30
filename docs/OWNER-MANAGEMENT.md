# v1.4 — Quản lý nền tảng IoT từ giao diện chủ hệ thống

Hướng dẫn cho server v1.5 và firmware v3 nằm trong [Hồ sơ thiết bị](DEVICE-PROFILES.md). Các giới hạn bên dưới áp dụng cho v1.4.

Mục tiêu: đăng ký và duy trì ESP32 hàng ngày trong web, không phải SSH vào VPS
để thêm từng mật khẩu. Đây là nhánh ứng viên, **không phải một lệnh triển khai**.
Production v1.3 chỉ chuyển sang v1.4 sau kiểm thử, xác nhận và migration có sao lưu.

## Sử dụng sau khi môi trường managed được xác nhận sẵn sàng

1. Đăng nhập bằng tài khoản chủ hệ thống (owner được cấu hình từ lần tạo DB đầu tiên),
   chọn **Quản lý thiết bị**. Nếu dịch vụ đăng ký chưa sẵn sàng, UI khóa thao tác
   credential và hiển thị cảnh báo. Viewer/operator không truy cập mục này.
2. Đăng ký mã duy nhất 3–32 ký tự chữ thường/số, dấu gạch nối nằm giữa, không có
   khoảng trắng, tên đã dành riêng hay ký tự topic. Điền tên hiển thị, khu vực,
   nhóm. Mật khẩu MQTT ngẫu nhiên 256-bit chỉ xuất hiện một lần và không có API
   đọc lại. Lưu riêng bằng password manager; khi để mất phải cấp mật khẩu mới.
3. Mục onboarding cung cấp tên MQTT TLS chính xác, cổng 8883, fingerprint SHA-256
   và nút tải **CA công khai**. Đối chiếu fingerprint; không tắt xác minh TLS.
   Làm theo [hướng dẫn firmware](../firmware/README.md), dùng profile monitor-only
   `esp32dev` trước, không nối tải/relay khi chưa kiểm tra an toàn tại chỗ.
4. Danh sách tự đồng bộ trạng thái đăng ký, heartbeat và lần cuối kết nối. Thiết bị
   chưa có heartbeat hợp lệ nằm ở trạng thái pending; không có cảnh báo offline
   giả. Metadata/cài đặt hoàn tất là ghi chú onboarding, **không cấp quyền kích
   hoạt phần cứng**. Chức năng điều khiển chỉ theo khả năng thực sự được firmware
   báo, phiên mới, trạng thái tươi và vai trò cho phép. Managed mode yêu cầu
   giao thức v2; firmware v1 cũ phải được nâng cấp trước migration. Không có tác vụ shell/PC
   trong production.
5. **Đổi mật khẩu** ngắt phiên cũ và trả mật khẩu mới sau khi broker đã xác thực
   nó. **Thu hồi** vô hiệu credential và ngắt phiên; lưu metadata/lịch sử để audit.
   **Cấp lại quyền** là yêu cầu xác nhận riêng, sinh mật khẩu khác. Tổng tối đa
   16 định danh kể cả bị thu hồi, để giữ giới hạn tài nguyên.
6. Sau thao tác báo lỗi không rõ kết quả: đồng bộ danh sách, kiểm tra trạng thái,
   nếu mật khẩu bị mất trong quá trình truyền hãy chủ động đổi một lần. Hệ thống
   không tự lặp yêu cầu có thể đã thay đổi broker.
7. Owner có thể thêm viewer/operator, thay quyền, khóa/mở khóa và đặt lại mật khẩu.
   Người dùng bị thay đổi sẽ mất phiên hiện tại; owner không thể bị khóa hoặc
   tạo thêm admin qua API. Đổi mật khẩu owner yêu cầu mật khẩu hiện tại, lưu hash
   trong DB; khởi động lại không ghi đè bằng mật khẩu bootstrap cũ.
8. Audit hiển thị tác vụ, người thực hiện và đối tượng, không có mật khẩu. Nhật
   ký tuần hoàn giới hạn 8.192 bản ghi/4 MiB; không thay cho kho log độc lập.

## Ranh giới vận hành

- Owner có quyền trong ứng dụng, không có quyền VPS/Docker/sudo, truy cập CA
  private key, Mongo root, shell hay gửi topic/command MQTT tùy ý.
- Provisioner chỉ nhận HTTP nội bộ xác thực bằng token riêng, nói chuyện với
  Mosquitto Dynamic Security bằng credential độc lập qua TLS; không host port,
  Docker socket hoặc filesystem ghi. Backend không giữ mật khẩu quản trị MQTT.
- Registry quá hạn/không xác minh được: khóa thao tác credential, chặn message và
  command từ định danh không xác định/revoked, không tự tạo identity từ telemetry.
  Mỗi lần đổi/thu hồi credential làm vô hiệu trạng thái đầu ra/lệnh đang chờ
  trong DB; thiết bị cần một boot/session mới.
- Migration giữ nguyên CA, DB, dữ liệu broker và hash mật khẩu cũ; không được
  rollback về passwd tĩnh sau khi đã thay credential động. Việc nâng cấp app
  tự động sau này cần một lần enrollment được review đúng phạm vi. Xem
  [design](v1.4-host-release-design.md); chưa có grant mới trên VPS.

## Kiểm thử

`IoT CI` tiếp tục chạy bộ cũ (Node, Windows agent, browser demo, ESP32 firmware,
MQTT/Mongo thật). Workflow `Owner-managed IoT qualification` dùng Docker
cô lập có Mosquitto Dynamic Security, CA thật, Mongo, browser UI và MQTT
simulator, kiểm tra quyền, bảo toàn credential legacy, đăng ký, rotation,
revocation, lệnh chưa xác nhận, lỗi registry, phục hồi, đủ 16 định danh, restart,
backup/restore, DNS collision và giới hạn tài nguyên.
Không dùng ESP32 vật lý, không gửi lệnh lên VPS hoặc xuất secrets.

Chạy thử trên **checkout disposable** sạch, không có `.env`, cert, passwd hoặc
volume vận hành (Linux với Docker, Node 22, Python 3, openssl và Chrome):

```bash
npm --prefix backend ci
npm --prefix web ci
python3 -m unittest discover -s provisioner/tests -v
python3 -m unittest discover -s tests -p test_migrate_dynsec.py -v
bash tests/integration/run-managed.sh
```

Môi trường test dùng TLS loopback và tài khoản ngẫu nhiên, không phải cấu hình
production, không phát hành image hay kết nối máy chủ thật.

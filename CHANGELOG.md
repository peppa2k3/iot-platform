# Changelog

## 1.3.0 · Ứng viên vận hành ESP32 thật

- Image app duy nhất chứa Vite bundle + API Node, không có máy chủ demo. Đăng nhập tài khoản thật, phiên cookie HTTPS/Origin, PC/WoL không được bật trong chế độ vận hành.
- MongoDB riêng với tài khoản ứng dụng readWrite; TLS MQTT dùng CA riêng, credential từng thiết bị, provisioning admin cục bộ. Không publish Mongo/1883/API.
- Hồ sơ thiết bị mặc định chỉ giám sát; GPIO phải opt-in, pin và polarity được kiểm tra, tắt đầu ra khi nhận biết mất kết nối hoặc journal/clock lỗi. Không tự phục hồi ON.
- Kiểm thử stack giới hạn 768 MiB / 450m CPU với Mongo/MQTT thật, HTTPS, Playwright, ESP giả lập và bài kiểm tra sao lưu/phục hồi. Không tuyên bố đã flash phần cứng.
- Deployment thật cần hạ tầng đủ tài nguyên, admin migration khỏi demo và phê duyệt ingress MQTT; workflow build chỉ phát hành image digest, không tự deploy. Xem docs/REAL-DEVICE-DEPLOY.md và firmware/README.md.

## 1.2.0 · Dashboard vận hành

- Thẻ tổng quan cho phép lọc nhanh thiết bị online, offline và lỗi cảm biến; lọc theo khu vực hoặc tìm tiếng Việt không dấu.
- Đồ thị nhiệt độ/độ ẩm theo timestamp, khoảng cách lúc mất mẫu, trị nhỏ nhất/trung bình/lớn nhất; 6 khung 15 phút đến 30 ngày. Nêu rõ giới hạn 500 mẫu mới nhất.
- Giao diện responsive, thứ tự ưu tiên điều khiển và cảnh báo. Khi mất SSE, khóa điều khiển cho tới khi đồng bộ lại.
- Có chế độ demo động chỉ đọc, chạy bằng Node trên máy, không cần Docker hoặc phần cứng. Bổ sung Playwright chạy trình duyệt thật trên bundle production với MQTT/thiết bị không kết nối. Kiểm thử SSE, lọc, trống, reconnect và viewport 360 px.

## 1.1.0 · Độ ổn định và điều khiển an toàn

- Dựng từ clone sạch, cấp credential qua stdin/prompt, giữ CA/password đã có, nạp lại broker không restart; Mongo app user chỉ readWrite trên iot.
- Heartbeat/phiên thiết bị độc lập với DHT22; giữ phân biệt sensor/link và không dùng retained cũ để mở quyền điều khiển.
- Lệnh có hạn, giới hạn retry, session nonce và journal thiết bị bền vững. Không phát lại mù, không giả nhận trạng thái tải, PC action cần opt-in cục bộ.
- API audit quản trị có giới hạn, kiểm tra payload và phân quyền. SSE cho mẫu mới; web không fetch lại lịch sử khi chỉ có heartbeat; hiển thị trạng thái lệnh không xác định.
- Kiểm tra advisory cho cây dependency đã khóa; nâng Mongoose/MongoDB driver, Zod và công cụ test web. Có unit test, firmware compile và integration trên stack Docker cô lập. Xem README để migrate Mongo và thiết bị v1 (chỉ giám sát).

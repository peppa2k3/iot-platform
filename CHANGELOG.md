# Changelog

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

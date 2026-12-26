# Changelog

## 1.1.0 · Độ ổn định và điều khiển an toàn

- Dựng từ clone sạch, cấp credential qua stdin/prompt, giữ CA/password đã có, nạp lại broker không restart; Mongo app user chỉ readWrite trên iot.
- Heartbeat/phiên thiết bị độc lập với DHT22; giữ phân biệt sensor/link và không dùng retained cũ để mở quyền điều khiển.
- Lệnh có hạn, giới hạn retry, session nonce và journal thiết bị bền vững. Không phát lại mù, không giả nhận trạng thái tải, PC action cần opt-in cục bộ.
- API audit quản trị có giới hạn, kiểm tra payload và phân quyền. SSE cho mẫu mới; web không fetch lại lịch sử khi chỉ có heartbeat; hiển thị trạng thái lệnh không xác định.
- Kiểm tra advisory cho cây dependency đã khóa; nâng Mongoose/MongoDB driver, Zod và công cụ test web. Có unit test, firmware compile và integration trên stack Docker cô lập. Xem README để migrate Mongo và thiết bị v1 (chỉ giám sát).

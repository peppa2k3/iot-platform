# ESP32-S3 N16R8 • Audio + IoT Platform v1.4 • firmware v0.3.0

Bản này dùng USB-UART, Wi-Fi 2,4 GHz, MQTT qua TLS và âm thanh I2S 16 kHz. Giữ nguyên chân từ v0.2.0. Project PlatformIO cần mở là **firmware-s3-audio**. Thư mục `../firmware` và nhãn `esp32dev` ở Web Owner hiện dành cho ESP32 classic.

**Chức năng trên server:** hiển thị kết nối và RSSI. Server v1.4 chỉ chấp nhận các trường đã định nghĩa trong [protocol.js](../backend/src/protocol.js). Firmware không giả lập cảm biến DHT, relay hay tác vụ PC. Không có điều khiển âm thanh từ web, không truyền bản ghi lên server. Các lệnh âm thanh vẫn chạy qua USB, kể cả khi mạng lỗi.

## Nạp lần đầu trên Windows

1. Đăng nhập [Web Owner](https://iot.techreview.io.vn) → Quản lý thiết bị. Đăng ký một ID riêng, ví dụ `esp32-s3-01`. Lưu mật khẩu MQTT cấp riêng cho thiết bị (chỉ hiện một lần). Nếu thiết bị đã tồn tại, dùng mật khẩu đang có. Chỉ đổi mật khẩu khi cần vì đổi sẽ ngắt phiên cũ.
2. Trong **Hướng dẫn kết nối lần đầu**, kiểm tra máy chủ `iot.techreview.io.vn`, cổng `8883`. Tải chứng chỉ CA công khai `iot-ca.crt` và lấy giá trị **SHA-256 CA**. Trình cài kiểm tra fingerprint của chứng chỉ DER như Web Owner, không dùng hash file PEM. Nếu Web không có mục này, kiểm tra tài khoản Owner và dịch vụ đăng ký. Xem [hướng dẫn server](../docs/OWNER-MANAGEMENT.md).
3. Đóng Serial Monitor. Cắm board bằng USB-UART với cáp data ổn định. Mở thư mục này trong VS Code đã cài PlatformIO IDE. Chạy `Setup-Device.cmd` hoặc trong PowerShell:
   ```powershell
   .\Setup-Device.cmd
   ```
4. Nhập cổng đúng trong danh sách, ví dụ COM5, chọn **1**. Nhập đường dẫn file CA và dán fingerprint từ Web. Sau khi build và nạp thành công, nhập ID, mật khẩu MQTT, tên mạng và mật khẩu Wi-Fi WPA2 cá nhân. Khi nhập mật khẩu không có ký tự hiện ra. Không dùng mật khẩu đăng nhập Web. Không rút USB trong lúc ghi cấu hình.
5. Lưu mật khẩu **AP password** mà công cụ tạo để đổi mạng bằng điện thoại. Nhấn Enter mở Monitor. Nếu không có menu, nhấn RST rồi gõ `n`. Đợi đồng bộ giờ và tìm dòng `MQTT TLS connected`. Xác nhận đúng thiết bị hiện Online và thời gian liên lạc thay đổi trên Web.
6. Đóng Monitor bằng Ctrl+C. Lần sau chỉ chạy `Monitor.cmd`, nhập cổng COM, gõ `n` hoặc `h`. Không nạp lại.

| Mục trong Setup-Device.cmd | Kết quả |
|---|---|
| 1 | Nạp firmware iot và thay cấu hình bằng dữ liệu nhập qua USB |
| 2 | Chỉ thay cấu hình trên board đã nạp iot v0.3.0. Dùng khi mất mã AP, sai Wi-Fi hoặc đổi thông tin MQTT. Mục 1 và 2 đều thay danh sách mạng và cấp lại mã AP |
| 3 | Chỉ mở Monitor |
| 4 | Nạp lại iot, giữ cấu hình NVS cùng phiên bản và layout |

Mục 1 và 4 ghi đè firmware hiện tại. Nếu đã nạp xong nhưng bước nhập cấu hình lỗi, chọn mục 2. Khi dùng tài khoản Windows có PlatformIO ở vị trí khác, dùng Python trong môi trường PlatformIO để chạy `python setup_device.py`. Trên Linux/macOS cũng dùng cách này. Không chạy `Upload-Audio.cmd` khi cần kết nối mạng, file đó nạp bản audio offline.

### Khi Windows báo lỗi CreateProcess lúc biên dịch

Nếu lỗi nằm sau dòng Compiling và trước Uploading, board chưa nhận firmware mới. Không cần xóa Flash, đổi chứng chỉ hay cài lại cổng COM. Dùng Setup-Device.cmd để build với đường dẫn SDK rút gọn. Trên Windows, công cụ tạm ánh xạ thư mục chứa packages vào một ký tự ổ đĩa trống bằng subst trong thời gian build và upload rồi gỡ ánh xạ. Không thay đổi thiết lập PlatformIO toàn máy. Nếu vẫn lỗi, kiểm tra bộ toolchain-xtensa-esp32s3, nhất là cc1plus.exe. Đây cũng có thể là lỗi gói công cụ cục bộ.

Để nạp trên máy có PlatformIO và esptool 4.x nhưng không có trình biên dịch hoạt động, tạo gói trên máy build tốt bằng lệnh sau tại thư mục firmware-s3-audio.

```sh
python make_kit.py ../ESP32-S3-N16R8-IoT-v0.3.0-Windows.zip
```

Chép ZIP sang máy Windows, giải nén toàn bộ, chạy **Nap-S3.cmd** và chọn 1. Gói chỉ dùng USB-UART cho ESP32-S3 N16R8, kiểm tra SHA-256 của 4 tệp trước khi gọi esptool. Các vùng ghi là bootloader 0x0, partition table 0x8000, boot_app0 0xe000 và firmware 0x10000. Không ghi đè vùng NVS khi flash. Bước cấu hình USB của mục 1 vẫn thay cấu hình mạng sau khi nạp. Chỉ dùng gói từ nguồn tin cậy.

## Đổi Wi-Fi bằng điện thoại

Sau khi đã cấu hình qua USB, gõ `w` hoặc giữ BOOT (GPIO0) 5 giây **khi chương trình đang chạy**, không nhấn RST. ESP tạm ngắt MQTT và mở Wi-Fi `Danisa-<id>` trong tối đa 5 phút (ID dài lấy 25 ký tự cuối). Kết nối bằng mã AP riêng đã lưu, chọn giữ kết nối khi điện thoại báo không có Internet. Nếu trang không tự mở, truy cập [http://192.168.4.1/](http://192.168.4.1/). Nhập tên và mật khẩu mạng 2,4 GHz, chọn Thử kết nối. Mạng cấu hình biến mất khi ESP thử mạng mới.

ESP lưu tối đa 3 mạng. Chỉ đưa mạng mới lên đầu sau khi kết nối Wi-Fi và có IP. Nếu không kết nối được trong 20 giây ESP quay lại các mạng đã lưu. Việc có IP chưa đảm bảo mạng mới cho phép Internet, NTP hay MQTT. Nếu cần đổi lại hãy giữ BOOT lần nữa. Giao diện chỉ cập nhật mạng, không cung cấp thông tin MQTT.

## Kết nối và xử lý lỗi

- Phím `n` in trạng thái Wi-Fi, RSSI, đồng hồ, bộ nhớ và MQTT. Khi đang chạy kiểm tra âm thanh dài, chờ Ready để gõ phím mới. Tác vụ mạng riêng vẫn gửi dữ liệu.
- Khi có giờ hợp lệ, ESP dùng CA đã cấp để xác minh broker. Mỗi phiên tạo UUID mới, đăng nhập bằng ID và mật khẩu thiết bị. Gói trực tiếp trên `iot/<id>/status` rồi `iot/<id>/telemetry` mỗi 5 giây, giao thức v2, QoS 0, không retain. Có Last Will offline QoS 1 cùng bootId. Tự kết nối lại với thời gian chờ tăng dần đến khoảng 30 giây.
- `USB setup required` → chạy mục 2. `Wi-Fi timeout` → kiểm tra SSID, mật khẩu và mạng 2,4 GHz. `Waiting for NTP` → kiểm tra DNS và UDP 123. `MQTT transport error` → kiểm tra giờ, CA, DNS, TCP 8883. `MQTT refused` mã 4/5 → kiểm tra ID, mật khẩu và trạng thái đăng ký trên Web.
- Có log gửi heartbeat nhưng Web còn Pending → kiểm tra đúng host, ID, đăng ký và backend MQTT. Log gửi cục bộ chưa xác nhận MongoDB đã nhận. Không có lệnh `n` → kiểm tra đúng môi trường iot.
- Thông tin cấu hình truyền qua cáp USB tin cậy và lưu trong NVS. Không có mật khẩu trong source hoặc firmware build. Phiên bản này chưa bật mã hóa flash/NVS. Không để lộ thiết bị, bản dump, mật khẩu hoặc ảnh chụp mã AP. Nếu mất board hãy thu hồi credential trên Web. Nạp firmware khác không đảm bảo xóa NVS. Trang HTTP chỉ mở trong mạng Wi-Fi thiết lập có mật khẩu, chỉ dùng tại nơi tin cậy.

## Build và test

Trong PlatformIO Terminal, `pio run -e iot -e audio -e check` build ba cấu hình. Mặc định `iot` gồm mạng và âm thanh. `audio` chỉ âm thanh offline. `check` chỉ kiểm tra bộ nhớ. Nạp bằng `pio run -e iot -t upload --upload-port COM5` cần chạy mục 2 sau đó nếu board chưa có cấu hình. PlatformIO có thể hiện tên board N8 mặc định. Dự án cấu hình Flash 16 MB, OPI PSRAM và bảng phân vùng 16 MB trong platformio.ini.

Từ thư mục này trên Linux với g++, Node.js 22+, Python 3 có pyserial và các dependency trong backend (cài qua npm ci trong backend), chạy `sh test_native/run.sh`. Có mô phỏng lỗi I2S, kiểm tra firmware nhận đúng định dạng dữ liệu từ script qua cổng giả và đối chiếu gói v2 với parser backend. Kiểm tra thực tế cần board và một tài khoản thiết bị.

## Kiểm tra
- m • 8 giây, giữ yên 2 giây rồi nói đều. A là slot0, B là slot1. Xem rmsMax và dòng AC RMS từng 400 ms. So sánh lúc im và lúc nói. Peak đơn lẻ có thể là nhiễu. FLAT là 40 ms liên tục cùng một giá trị. Slot không dùng của mic mono thường im. Nếu cả hai im kiểm tra nguồn mic, L/R, SD và clock. clip là số mẫu gần bão hòa.
- t • Đặt mic cách loa khoảng 10–20 cm, giữ yên, không che lỗ thu. Nghe hai tiếng 500 rồi 1000 Hz. Đo nền trước khi phát. hits là số cửa sổ 40 ms khớp trên 25 ở đoạn ổn định. gapMax là thời gian dài nhất liên tiếp không nhận ra đúng âm. Mỗi tần số cần ít nhất 23/25 và không hụt 2 cửa sổ liên tiếp. Mỗi vòng cần cùng một slot đạt cả hai tần số. Tránh để loa sát tai.
- d • Lặp t 5 vòng, khoảng 20 giây. Nên thử lại nếu có tiếng ồn. Khi cần, dùng 0 hoặc 1 chọn đúng slot có tiếng nói để loại ảnh hưởng của slot trống. a bật tự chọn.
- r • Thu 3 giây vào PSRAM rồi phát lại. +/- điều chỉnh riêng giọng ghi từ x1 đến x16, mặc định x4, giới hạn mẫu ±6000. Dữ liệu không ghi ra Flash. Bản ghi tạm được xóa sau khi phát. h in menu.
- I2S OK chỉ cho biết việc chuyển dữ liệu trong phép thử. RX_OVF báo tràn hàng đợi nhận, DMA_ERR báo lỗi DMA, SLOW đếm lần chuyển khối 10 ms mất trên 30 ms. Nếu WARN/FAIL hãy kiểm tra lại trước khi kết luận về loa. RX/TX FAIL có số byte để so với 1280. Nếu lỗi lặp lại, reset và kiểm tra dây, nguồn.
- Có tiếng nhưng nhận diện kém → thử đổi khoảng cách, kiểm tra mic và kênh. Mic phản ứng tốt nhưng không nghe t → kiểm tra điện áp VIN/GND và SD/GND tại ampli, GPIO7 → DIN, hai clock chung và dây loa. Chưa thể kết luận đứt dây chỉ bằng phần mềm. Nhiễu cùng tần số, xuyên âm điện, âm nền, giới hạn 40 ms và thời gian bỏ qua đầu mỗi âm có thể ảnh hưởng kết quả. Không phải phép đo công suất.

## Chân nối
Ngắt USB và nguồn pin trước khi đổi dây. Theo cấu hình dùng MAX98357A I2S và một pin Li-ion 1S kèm module TP4056 có bảo vệ, rút USB sạc khi thử. ESP32 dùng USB máy tính. Không nối dương nguồn pin với nguồn ESP.
| ESP | INMP441 | MAX98357A | TP4056 |
|---|---|---|---|
| GND | GND và L/R | GND | OUT− |
| 3V3 | VDD | — | — |
| 4 | SCK | BCLK | — |
| 5 | WS | LRC | — |
| 6 | SD | — | — |
| 7 | — | DIN | — |
| — | — | VIN và SD_MODE | OUT+ |

GAIN để trống. Loa 4 Ω 2 W nối giữa SPK+ và SPK−, không nối cực loa với GND. Chữ BGA không xác nhận bản A hay B. MAX98357B dùng định dạng khác. Không đấu SD mic vào nguồn. Lệnh t dùng sóng sin biên độ thấp cố định. Không có phép đo dòng hay bảo vệ công suất bằng phần cứng.

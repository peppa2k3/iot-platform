# ESP32-S3 N16R8 • Audio diagnostics v0.2.0
Project PlatformIO cho DevKitC-1 N16R8 dùng USB-UART, Arduino ESP32 2.x, I2S 16 kHz / 32 bit stereo. Giữ riêng bản cũ. Mở thư mục chứa platformio.ini. Không cần Wi-Fi hoặc server. Mặc định audio. Nạp sẽ thay firmware cũ.

## Chạy trên Windows
Đóng Serial Monitor. Có thể chạy Upload-Audio.cmd và nhập đúng cổng COM để nạp rồi mở monitor. Hoặc mở PlatformIO Terminal trong thư mục này.
```
pio run -e audio -t upload
pio device monitor -b 115200
```
Nếu có nhiều cổng, dùng thêm --upload-port COM5 ở lệnh đầu và -p COM5 ở lệnh sau, thay COM5 theo máy. Có thể dùng Project Tasks → audio → Upload và Monitor. Bấm RST. Chờ menu. Mỗi lần gõ một ký tự thường rồi chờ Ready. Không cần Enter.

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

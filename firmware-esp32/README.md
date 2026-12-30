# ESP32 · IoT Platform v1.6 · MQTT v3

Chọn **một** ứng dụng cho mỗi board. Mỗi thiết bị dùng một ID và mật khẩu MQTT riêng. Không nạp cùng ID lên hai board. Giữ cả repo khi build từ source vì project dùng chung driver, trình cấu hình USB và bộ kiểm tra thời gian. ZIP USB đã build có thể dùng riêng.

## S3 Audio v0.5.0 · Web, mic và truyền tệp

**Cập nhật server và web của v1.6 trước khi nạp S3.** Server v1.5 chưa biết các capability mới. Nếu phải quay lại, nạp lại ZIP v0.4.0 với mục 4 trước khi hạ server. Các bản ESP32 khác vẫn dùng v0.4.0.

1. Với S3 N16R8 đang chạy v0.4.0 USB2, đóng Monitor, giải nén toàn bộ ZIP v0.5.0 vào thư mục mới. Mở Setup-Device.cmd, chọn cổng USB-UART, **4**, xác nhận đúng s3-n16r8-audio rồi gõ **NAP**. Giữ cấu hình cũ. Không cần nhập lại mật khẩu, Wi-Fi hoặc CA. Không chọn 1 hoặc 2 trừ khi cần cấu hình lại.
2. Vào **Quản lý thiết bị → Hồ sơ và quyền điều khiển**. Giữ audio.v1 và esp32-s3-n16r8. Bật riêng quyền cần dùng trong bảng dưới đây, lưu lại. Vào **Giám sát** để kiểm tra phiên bản, trạng thái online, mic và loa sẵn sàng, âm lượng khởi đầu 25%. Thử loa trước.
3. Vào **Âm thanh & tệp** bằng tài khoản Owner. Dùng HTTPS. Chỉ ghi âm khi người liên quan đã đồng ý.

| Tính năng | Quyền Owner cần bật | Thao tác |
|---|---|---|
| Web → loa S3 | audio.play | Ghi mic trình duyệt rồi dừng hoặc chọn tệp âm thanh. Nghe lại, chọn thiết bị đích rồi bấm Phát trên loa S3. |
| Mic S3 → web | audio.capture | Chọn thiết bị nguồn, yêu cầu thu 5 giây. Trong 15 giây nhấn nhanh rồi thả BOOT, không giữ lâu, không bấm RST. Nói sau tiếng bíp. Bản ghi hiện trong kho để nghe hoặc tải xuống. |
| S3 A → loa S3 B | audio.capture ở A, audio.play ở B | Thu từ A, chọn WAV trong kho, chọn B và bấm phát. Mỗi board cần ID riêng. |
| Tệp A → B | file.send ở A, file.receive ở B | Chọn A, lấy tệp từ S3, chọn tệp trong kho, chọn B và gửi vào bộ nhớ. Để thử lần đầu, dùng file.receive nạp một tệp từ web vào A. |
| Kiểm tra truyền tệp | file.send ở B | Lấy tệp từ B về web, tải xuống và so sánh SHA-256 với bản gốc bằng Get-FileHash. Tên tệp có thể khác, nội dung phải trùng. |

- Âm thanh web tối đa 10 giây. Trình duyệt giải mã định dạng được hỗ trợ, tệp đầu vào tối đa 8 MiB, chuyển sang WAV PCM 16 kHz mono 16-bit. Chọn đúng ô âm thanh nếu muốn phát. Tệp nhị phân bất kỳ từ 1 đến 320.044 byte được chuyển nguyên nội dung, không thực thi. Đây là chuyển từng đoạn qua server, chưa hỗ trợ gọi trực tiếp, TTS, ảnh camera hoặc OTA.
- Ghi âm S3 cần âm lượng lớn hơn 0 và thao tác xác nhận tại chỗ. Không bấm BOOT thì yêu cầu hết hạn. Mất phiên MQTT thì thiết bị dừng công việc. Kết quả phát xác nhận đã xuất dữ liệu I2S, cần nghe thực tế để xác nhận loa. Thu và phát lại tại thiết bị vẫn là phép thử cục bộ riêng.
- Kho tạm trên server giữ tối đa 32 mục, tổng 8 MiB trong RAM, hết hạn sau 15 phút hoặc mất khi khởi động lại. S3 chỉ giữ một tệp nhị phân trong PSRAM, bị thay khi nhận tệp mới thành công, tự xóa sau 15 phút, khi mất phiên MQTT hoặc reset. Xóa khỏi web không xóa bản đã chuyển hoặc tải xuống.
- Nếu báo https_connect, kiểm tra Internet, đồng hồ, HTTPS cổng 443 tại iot.techreview.io.vn và chuỗi chứng chỉ đến ISRG Root X1/X2. Kết nối MQTT cổng 8883 dùng CA riêng. Không bỏ kiểm tra TLS. Gõ n và s trong Monitor để kiểm tra. Khi chưa rõ kết quả, xem kho tạm và lịch sử trước khi gửi lại.

## Chọn bản

| Tên trong trình nạp | Board chọn trên Web Owner | Phần cứng và GPIO |
|---|---|---|
| s3-n16r8-audio | esp32-s3-n16r8 | DevKitC-1 N16R8, INMP441 và MAX98357. BCLK 4, WS/LRCLK 5, SD mic → 6, 7 → DIN ampli |
| esp32-env / esp32-relay | esp32 | ESP32 DevKit WROOM 4 MB. DHT22 DATA 27 hoặc relay IN 26 |
| c3-env / c3-relay | esp32-c3 | C3 DevKitM-1 4 MB. DATA 4 hoặc IN 5 |
| s2-env / s2-relay | esp32-s2 | S2 Saola-1 4 MB. DATA 4 hoặc IN 5 |
| s3-env / s3-relay | esp32-s3 | S3 DevKitC-1 N8 8 MB. DATA 15 hoặc IN 16 |
| s3-n16r8-env / s3-n16r8-relay | esp32-s3-n16r8 | S3 DevKitC-1 N16R8. DATA 15 hoặc IN 16 |
| cam-ai-thinker | esp32-cam | AI Thinker ESP32-CAM OV2640 4 MB, PSRAM, sơ đồ riêng trong src/Camera.h |

Bản **-env** dùng environment.v1 (chỉ đọc), **-relay** dùng relay.v1, **-audio** dùng audio.v1, **cam-ai-thinker** dùng camera.v1. Chọn theo đúng module và bộ nhớ, đặc biệt khi dùng S3. Công cụ không tự phân biệt mọi biến thể cùng chip. Dùng cổng USB-UART 115200 cho console. Với CAM dùng USB-UART thích hợp, GPIO0 xuống GND khi reset vào chế độ nạp, nhả GPIO0 và reset để chạy. Nếu cần reset thủ công, dùng mục 4 để ghi, sau đó mục 2 để cấu hình.

## Nâng cấp S3 N16R8 đang kết nối v0.3.0

1. Đăng nhập [Web Owner](https://iot.techreview.io.vn) → Quản lý thiết bị → Hồ sơ và quyền điều khiển. Chọn đúng ID cũ, **audio.v1**, **esp32-s3-n16r8**. Ban đầu chỉ cấp **audio.testTone** và **audio.volume**. Lưu. V3 khóa điều khiển v2 trên ID này.
2. Đóng Serial Monitor. Giữ sơ đồ đã chạy ở bản audio cũ. Dùng ZIP **s3-n16r8-audio-v0.5.0-USB2.zip** đã giải nén hoặc thư mục firmware-esp32 của source. Chạy **Setup-Device.cmd** → COM của USB-UART (ví dụ COM5) → **4** → chọn **s3-n16r8-audio** nếu dùng source → kiểm tra tên và gõ **NAP**. Không erase flash. Giữ NVS s3audio/cfg3, ba mạng, mã AP, CA và mật khẩu MQTT như trước.
3. Monitor → RST nếu cần → gõ **n** và **s**. Kiểm tra đúng board, phiên bản và MQTT TLS connected. Sau vài giây Web cần hiển thị online, matched, báo cáo mới và các lệnh được cấp. Thử âm lượng 25 và phát hai tiếng thử. Sau khi kiểm tra quyền riêng tư, Owner có thể cấp thêm **audio.measure** và **audio.loopback**.
4. Trên Web thử đo 3 giây khi nói gần mic rồi thu phát tại chỗ 3 giây. Xem peak, gaps và lịch sử lệnh. Nếu không thấy nút, kiểm tra ID, board, profile, danh sách quyền, tài khoản Owner, ready và busy. Không dùng lại ID v3 cho bản v2. Khi cần quay lại bản cũ, dùng ID v2 riêng.

## Nạp mới trên Windows

- Cài PlatformIO IDE trong VS Code. Với source, mở thư mục firmware-esp32 và chạy lệnh sau từ PowerShell. Trình nạp tạm rút ngắn đường dẫn SDK trên Windows. Nếu GCC lỗi CreateProcess, dùng ZIP đúng tên board được tạo bởi workflow **ESP32 firmware**. Giải nén từng gói ra thư mục riêng. Gói **USB2** kèm esptool 4.5.1 trong thư mục tools (mã nguồn và giấy phép ở tools/LICENSE). Giải nén cả thư mục tools cùng Setup-Device.cmd. Gói dùng Python và pyserial của PlatformIO. Không cần cài riêng esptool, GCC hoặc đổi biến môi trường. Trước khi ghi, trình nạp in phiên bản và đường dẫn công cụ đã chạy thử. Khi thiếu công cụ đi kèm, trình nạp tìm trong thư mục packages tùy chỉnh và mặc định. Nếu không tìm được, hãy giải nén lại ZIP USB2 vào thư mục trống. Chỉ dùng code và ZIP từ nguồn tin cậy.

  ```powershell
  .\Setup-Device.cmd
  ```
- Tạo ID, gán hồ sơ, board và lệnh trong Owner. Lưu mật khẩu MQTT một lần. Tải iot-ca.crt và sao chép SHA-256 CA từ Owner. Mục **1** nhập CA và fingerprint, ghi firmware, sau đó nhập ID, mật khẩu thiết bị và Wi-Fi WPA2 cá nhân 2,4 GHz. Lưu mã AP riêng. Nếu đã ghi firmware nhưng cấu hình lỗi, dùng **2**. Mục **3** hoặc Monitor.cmd chỉ mở monitor. Mục **4** dành cho cùng ứng dụng và layout. Khi chuyển ứng dụng dùng **1**. NVS có vùng riêng theo ứng dụng và có thể giữ thông tin cũ. Thu hồi ID cũ khi chuyển chủ.
- Gõ **w** hoặc giữ BOOT 5 giây khi đang chạy (C3 dùng GPIO9, CAM chỉ dùng **w**). Kết nối Danisa-<id> bằng mã AP đã lưu, mở http://192.168.4.1/ trong 5 phút. Thử sai mạng sẽ quay lại mạng cũ. Gõ **n** xem Wi-Fi, đồng hồ, RAM và broker. Kiểm tra DNS, UDP 123 và TLS iot.techreview.io.vn cổng 8883 nếu chưa kết nối. Không gửi mật khẩu vào chat, log hoặc repo. NVS không được mã hóa bởi project này.
- Ngắt tải khi nạp. Chỉ thử relay bằng mạch logic 3,3 V active HIGH có trạng thái OFF phần cứng khi reset. Bản relay khởi động OFF và trả OFF khi phát hiện mất phiên. Mất mạng có độ trễ phát hiện. GPIO chỉ cho biết tín hiệu điều khiển. Không dùng cho tải nguy hiểm hoặc hệ thống cần liên động an toàn.

## Phạm vi giai đoạn 1

- MQTT 3.1.1 TLS, CA từ Owner, phiên sạch, UUID mới mỗi lần kết nối, Last Will offline, chờ SUBACK, status và telemetry mỗi 5 giây. ACK QoS 1. Lệnh giới hạn 512 byte, hết hạn tối đa 15 giây, đúng phiên và đúng ứng dụng. Lưu 32 ID trong RAM cho phiên, ngăn lệnh cũ theo thời gian cấp. Không khôi phục lệnh sau reset. Không suy diễn timeout là chưa chạy.
- **Âm thanh** xử lý PCM 16 kHz trong RAM. Mức khởi động 25/100, 0 tắt phát. Đo 500–8000 ms, thu phát 500–3000 ms theo cửa sổ 40 ms. Gõ m, t, r để thử tại chỗ, +/− chỉnh âm lượng, a hoặc 0/1 chọn khe mic. Ready cho biết driver I2S và bộ đệm khởi tạo được. Played chỉ xác nhận đã ghi I2S. Xác nhận bằng tai. Gaps đếm cửa sổ phẳng và sự cố truyền, có thể tăng khi im lặng. Gõ **d** trong phòng yên để mic kiểm tra hai tần số thử qua 5 vòng. Xem Acoustic matches và gapMax.
- **Môi trường** đọc DHT22 mỗi 2,5 giây. Mất mẫu báo lỗi, không gửi nhiệt độ giả. **Relay** hỗ trợ relay.set. **Camera** thử khung JPEG QVGA tại chỗ khi khởi động, mỗi 10 giây và khi đổi chất lượng 10–63. Frames đếm số khung đã kiểm tra. Đặt camera ở nơi được phép thử.
- Các quyền truyền dữ liệu chỉ áp dụng cho S3 Audio v0.5.0. Xem docs/DEVICE-PROFILES.md trong repo.

## Build trên máy phát triển

Từ firmware-esp32 chạy `pio run -e s3-n16r8-audio` hoặc `python make_kit.py s3-n16r8-audio kits` trong Python của PlatformIO. Đổi tên theo bảng. Test từ gốc repo trên Linux sau khi cài libcjson-dev, pyserial, g++ và npm ci --prefix backend bằng `bash firmware-esp32/tests/run.sh`. Thử thiết bị thực sau build, gồm rút Wi-Fi, nối lại, kiểm tra trạng thái thiết bị và xác nhận không lặp lệnh cũ.

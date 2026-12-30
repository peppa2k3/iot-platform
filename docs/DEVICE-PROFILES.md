# IoT Platform v1.6 · kết nối thiết bị và dịch vụ

## Dùng với thiết bị đang có

Giữ ID, mật khẩu MQTT, CA và firmware v2 cũ. Thiết bị không gán hồ sơ tiếp tục hoạt động theo v2. S3 Audio v0.3.0 chỉ gửi RSSI nên dashboard hiển thị chưa phân loại. Để nhận diện thủ công trên bản server mới, vào **Quản lý thiết bị → Hồ sơ và quyền điều khiển**, chọn Âm thanh và `esp32-s3-n16r8`. Để trống lệnh. Web sẽ báo cần nâng cấp v3. Thử phần cứng qua `Monitor.cmd` với `m`, `t`, `r`.

**Chỉ gán hồ sơ v3 khi chấp nhận khóa điều khiển v2 của ID đó.** Nếu vẫn dùng DHT, relay hoặc PC v2, giữ thiết lập cũ. [Firmware ESP32](../firmware-esp32/README.md) phát v3. Đối chiếu bảng build trong hướng dẫn nạp vì server hỗ trợ nhiều board hơn firmware giai đoạn 1. S3 Audio v0.5.0 bổ sung chuyển đoạn âm thanh và tệp qua HTTPS. Cập nhật server và web trước firmware.

## Đăng ký v3

1. Owner chọn ID, hồ sơ và board. Chọn riêng từng lệnh cho phép. Danh sách trống chỉ giám sát. Chỉ Owner đổi hồ sơ. Trường đánh dấu hoàn tất cài đặt không cấp quyền vận hành.
2. Ghi lại mật khẩu MQTT chỉ hiển thị một lần. Kiểm tra CA và tên máy chủ trước khi cấu hình. Không lưu mật khẩu vào repo, log hay manifest.
3. Dùng MQTT 3.1.1 với TLS, username đúng ID, phiên sạch. Tạo UUID v4 mới mỗi lần kết nối, kể cả sau khi mất mạng. Gọi giá trị đó là `bootId`. Đặt Last Will trước khi kết nối. Đăng ký nhận `iot/{id}/cmd` QoS 1. Sau SUBACK gửi status và telemetry, lặp lại cả hai mỗi 5 giây để khôi phục sau khi server khởi động lại. Không retain.
4. Web nhận cùng dữ liệu qua REST và SSE. `online` là trạng thái kết nối. `reportReady` cho biết dữ liệu phiên còn mới. `availableActions` gồm các lệnh được cấp, firmware có hỗ trợ, phần cứng đang sẵn sàng và người dùng được phép thực hiện. Server kiểm tra lại trước khi phát lệnh.
5. Khi đổi quyền, server xóa dữ liệu trực tiếp và ngắt lệnh đang chờ. Thay hồ sơ sang loại không đo môi trường cũng xóa ngưỡng nhiệt độ, độ ẩm. Lệnh đã đến phần cứng có thể đã chạy. Muốn dừng quyền kết nối, dùng Thu hồi trên Owner.

### Danh mục

Đọc `GET /api/profiles` sau khi đăng nhập. Quy tắc chuẩn nằm tại [profiles.js](../backend/src/profiles.js). Mọi gói tin đều kiểm tra đúng schema và giới hạn kích thước 4096 byte. Thiết bị không thể cung cấp mã thực thi, đường dẫn tệp, URL hay tên giao diện.

| Hồ sơ | Board nhận diện | Chức năng bắt buộc | Dữ liệu |
|---|---|---|---|
| environment.v1 | esp8266, esp8285, esp32, esp32-c3, esp32-s2, esp32-s3, esp32-s3-n16r8 | environment.read | sensorState, cặp temperature và humidity khi ok, các đầu ra tùy chọn |
| relay.v1 | Như môi trường | Ít nhất một đầu ra | Một hoặc nhiều boolean relay, led, fan, buzzer |
| audio.v1 | esp32, esp32-s3, esp32-s3-n16r8 | audio.health | micReady, speakerReady, busy. Có thể thêm volume, peak, gaps, fileBytes |
| camera.v1 | esp32-cam, esp32-s3, esp32-s3-n16r8 | camera.health | cameraReady, busy. Có thể thêm quality, frames |

Hồ sơ môi trường có thể vừa đo vừa điều khiển nhiều đầu ra. Với mọi hồ sơ, `rssi` là số nguyên tùy chọn từ -150 đến 0. Chỉ mẫu môi trường hợp lệ tạo lịch sử, biểu đồ và cảnh báo ngưỡng. Các dịch vụ khác lưu trạng thái gần nhất và lịch sử lệnh.

### Ví dụ âm thanh

Owner đăng ký qua `POST /api/owner/devices`. Với ID đã đăng ký, gửi riêng nội dung `binding` vào `PATCH /api/owner/devices/{id}/profile`.

```json
{"deviceId":"audio-01","binding":{"profile":"audio.v1","board":"esp32-s3-n16r8","actions":["audio.measure","audio.testTone"]}}
```

Thiết bị gửi `iot/audio-01/status`. Danh tính lấy từ topic theo ACL tương ứng username. Manifest cho biết firmware tự khai báo gì, không chứng minh nguồn gốc phần cứng.

```json
{"protocolVersion":3,"bootId":"c9dbd6e5-05fe-42d9-827d-c39cf3b51806","online":true,"manifest":{"profile":"audio.v1","board":"esp32-s3-n16r8","fwVersion":"0.4.0","capabilities":["audio.health","audio.measure","audio.testTone"]}}
```

Last Will cùng topic, QoS 1.

```json
{"protocolVersion":3,"bootId":"c9dbd6e5-05fe-42d9-827d-c39cf3b51806","online":false}
```

Thiết bị gửi `iot/audio-01/telemetry`. Mỗi báo cáo thay toàn bộ trạng thái dịch vụ.

```json
{"protocolVersion":3,"bootId":"c9dbd6e5-05fe-42d9-827d-c39cf3b51806","profile":"audio.v1","rssi":-57,"micReady":true,"speakerReady":true,"busy":false,"volume":20}
```

Web đọc `GET /api/devices/audio-01` rồi gửi `POST /api/devices/audio-01/commands`. Mỗi thao tác dùng requestId UUID mới. Khi không chắc kết quả HTTP, kiểm tra lịch sử trước khi thao tác lại. Cặp deviceId và requestId không được trùng trong thời gian lưu lệnh.

```json
{"bootId":"c9dbd6e5-05fe-42d9-827d-c39cf3b51806","requestId":"58264571-9b0d-4e46-a602-cedff1d4ca21","action":"audio.measure","params":{"durationMs":3000}}
```

API trả HTTP 202 khi tạo lệnh. MQTT `iot/audio-01/cmd` mang `protocolVersion:3`, `id` do server cấp, `bootId`, `action`, `params`, `issuedAt` và `expiresAt` dạng ISO UTC. Hạn 15 giây cho lệnh cũ, 60 giây cho bốn lệnh truyền dữ liệu. Firmware phải kiểm tra thời gian đồng bộ, phiên, tham số và chống lặp theo ID trước khi thực thi. Không tự chạy lại khi nhận bản sao QoS 1. Không để tác vụ I2S chặn vòng mạng.

Thiết bị báo tiến độ trên `iot/audio-01/ack` với id của lệnh. `accepted` và `running` không có result. `failed` có mã error ngắn dạng snake_case. Chỉ `completed` có result.

```json
{"protocolVersion":3,"bootId":"c9dbd6e5-05fe-42d9-827d-c39cf3b51806","id":"cd4fa238-eb15-4b06-b133-01809c1a22de","action":"audio.measure","phase":"completed","result":{"peak":1424,"gaps":0}}
```

| Action | Params | Result |
|---|---|---|
| relay.set, led.set, fan.set, buzzer.set | state boolean | state trùng giá trị yêu cầu |
| audio.testTone | {} | played boolean |
| audio.volume | volume 0–100 | volume đã áp dụng |
| audio.measure | durationMs 500–8000 | peak 0–32768, gaps 0–1000 |
| audio.loopback | durationMs 500–3000 | peak, played |
| audio.play | mediaId UUID của WAV | played true |
| audio.capture | {} | bytes 160044 |
| file.receive | mediaId UUID | bytes 1–320044 |
| file.send | {} | bytes 1–320044 |
| camera.configure | quality 10–63 | quality đã áp dụng |

Các lệnh âm thanh chia sẻ một khóa I2S. Chỉ Owner được yêu cầu đo mic, thu phát tại chỗ, cấu hình camera và dùng cả bốn lệnh truyền dữ liệu. Operator có thể dùng các lệnh còn lại nếu được cấp. Viewer chỉ đọc. Web không phát lại lệnh v3 tự động. Một lệnh hết hạn không chứng minh thiết bị chưa chạy. Kiểm tra `GET /api/devices/{id}/commands` và trạng thái thiết bị.

## Kho tạm và chuyển dữ liệu v1.6

Xem [hướng dẫn sử dụng S3](../firmware-esp32/README.md). Dùng một tiến trình API cho MQTT, kho RAM và web. Không triển khai nhiều replica với kho tạm này. Proxy cần cho phép body ít nhất 320.044 byte, giữ Authorization, Content-Length và không nén hoặc cache đường dẫn truyền. Không ghi log header hoặc payload MQTT. Không cần thêm topic hoặc cấp quyền MQTT khác.

- Owner dùng GET /api/media để xem danh sách, POST /api/media?kind=wav hoặc kind=file để tải lên kèm name tùy chọn. Body là application/octet-stream có Content-Length, tối đa 320.044 byte. WAV có header PCM chuẩn 44 byte, 16 kHz mono signed 16-bit little endian. GET và DELETE /api/media/{id} tải về hoặc xóa. Tệp được phục vụ dưới dạng tải xuống. Web chỉ cho nghe WAV đã kiểm tra.
- Owner gửi lệnh như trên. Server thay params bằng một ticket UUID ngẫu nhiên dùng một lần khi publish lệnh MQTT. Không lưu ticket trong MongoDB, API lịch sử hoặc SSE. Thiết bị không nhận URL. Nó gọi trực tiếp HTTPS /api/media/transfer với Authorization Bearer, dùng GET cho audio.play và file.receive, PUT cho audio.capture và file.send. PUT dùng cùng loại body và bắt buộc Content-Length. Thành công lần lượt trả 200 và 201.
- Server đối chiếu lệnh đang chờ, phiên MQTT, bootId, revision và quyền, kiểm tra lại sau khi nhận PUT. Trạng thái thành công cần cả lượt truyền HTTPS và ACK phù hợp. Tối đa bốn lượt truyền đồng thời. Dữ liệu có thể đã đến kho khi ACK bị mất. Không tự gửi lại lệnh. Tải xuống hoặc chuyển tiếp bằng lệnh mới.
- Âm thanh được truyền theo đoạn có xác nhận tại chỗ khi gửi từ mic S3. Thu âm trên web dừng sau tối đa 10 giây. Không có chế độ nghe liên tục. Tệp trong kho mất sau 15 phút hoặc khi tiến trình khởi động lại. Metadata lệnh được giữ theo chính sách lịch sử hiện có.

## Xử lý khi chưa điều khiển được

| Trạng thái | Xử lý |
|---|---|
| unassigned | Gán hồ sơ đã kiểm tra trong Owner |
| profile_mismatch | Đối chiếu board và ứng dụng dự kiến với manifest thực tế |
| unsupported_profile, invalid_capabilities | Sửa manifest theo danh mục rồi tạo phiên mới |
| awaiting_manifest | Kiểm tra kết nối, UUID mới và status. Không thay manifest giữa phiên |
| upgrade_required | ID có hồ sơ v3 nhưng firmware vẫn dùng giao thức cũ |
| matched, không có lệnh | Kiểm tra telemetry, quyền, lệnh Owner cho phép, trạng thái busy và phần cứng |

Không hạ giao thức của ID đã chạy v3 bằng gói tin cũ. Nếu cần quay về firmware v2, tạo một ID riêng cho v2 rồi thu hồi ID v3 khi chuyển xong.

## Vận hành

- Mặc định giữ 16 định danh, tính cả định danh thu hồi. Provisioner nhận `IOT_MAX_DEVICES` từ 1 đến 64. Cập nhật cả API, provisioner và cấu hình broker trước khi tăng giới hạn. Thư mục legacy dùng file mật khẩu và công cụ migration v1.4 vẫn có giới hạn cũ. Không hạ hạn mức xuống dưới số ID đã tạo. Nếu inventory sai hoặc không đủ, server sẽ khóa điều khiển.
- Không đổi topic hoặc mở thêm quyền MQTT. Máy chủ xác thực manifest trong status, kết quả trong ACK. Không cho phép dữ liệu media trong các topic này.
- [Compose bổ sung](../docker-compose.managed.yml) dành cho stack riêng đã có volume DynSec 2.1 và chứng chỉ theo MQTT_HOST. Cần hai secret độc lập IOT_PROVISION_TOKEN và IOT_DYNSEC_PASSWORD, mỗi secret 32 byte ngẫu nhiên dạng hex. Broker sẽ từ chối khởi động nếu file dynamic-security.json không đúng quyền. Kiểm tra bằng `docker compose -f docker-compose.yml -f docker-compose.managed.yml config --quiet`. Không dùng overlay này thay cho quy trình phát hành VPS production. Không chạy lại migration trên volume đã được quản lý.
- Đưa API, web và provisioner lên môi trường thử trước. Kiểm tra `/api/health`, một thiết bị v2, một v3 và thu hồi. Không chạy hai backend phát lệnh trên cùng broker. Sao lưu MongoDB và DynSec trước khi nâng cấp. Bản cũ không hiểu hồ sơ v3, cần vô hiệu hóa thiết bị v3 và kiểm tra khả năng đọc inventory trước khi rollback.
- Kiểm thử với `npm test --prefix backend`, `npm test --prefix web`, `npm run build --prefix web` và `python3 -m unittest discover -s provisioner/tests` sau khi cài dependency. [Kiểm thử lệnh v3](../tests/integration/profile-roundtrip.mjs) được gọi bởi bộ kiểm thử managed trong môi trường CI riêng.

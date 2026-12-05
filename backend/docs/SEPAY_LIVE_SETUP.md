# Cấu hình SePay Live cho MB Bank

Tài liệu này mô tả cách chuẩn bị cấu hình webhook SePay Live cho đơn hàng bán sẵn chuyển khoản. Chưa cấu hình `.env`, chưa bật Live, chưa tạo webhook trên Dashboard và chưa mở Cloudflare Tunnel.

## 1. Biến môi trường SePay Live

Backend thường nạp cấu hình từ môi trường của tiến trình; `server.js` gọi `dotenv.config()` khi không chạy ở chế độ SePay Test. Dịch vụ webhook dùng ba biến sau:

| Tên biến | Cách source sử dụng | Điều kiện |
|---|---|---|
| `SEPAY_LIVE_MODE` | Route Live chỉ được mount nếu giá trị đúng là `1` và cấu hình Live hợp lệ tại lúc backend khởi động. | Để tắt: không đặt thành `1` (nên dùng `0` để thể hiện rõ). Chỉ bật sau một phê duyệt riêng. |
| `SEPAY_LIVE_PAYMENT_SCOPE` | Phạm vi xác nhận: `trial` (mặc định an toàn, cần mã allowlist) hoặc `ready_made` (mọi đơn bán sẵn đủ điều kiện). | Chỉ chuyển sang `ready_made` sau khi được phê duyệt; không có giá trị này thì source giữ `trial`. Handmade luôn bị từ chối tự động. |
| `SEPAY_LIVE_WEBHOOK_SECRET` | Khóa bí mật HMAC-SHA256 dùng để xác thực chữ ký SePay trên raw request body. | Ít nhất 16 ký tự theo kiểm tra source; nên tạo tối thiểu 32 byte ngẫu nhiên mật mã học. |
| `SEPAY_LIVE_BANK_ACCOUNT_NUMBER` | Tài khoản nhận kỳ vọng; phải khớp chính xác `accountNumber` trong giao dịch webhook. | Chỉ chữ số, dài 6–19 ký tự theo kiểm tra source. Không ghi số tài khoản vào tài liệu, log hoặc báo cáo. |
| `SEPAY_LIVE_TRIAL_ORDER_CODE` | Chỉ dùng ở scope `trial`: mã đơn duy nhất được phép tự động xác nhận. | Phải là mã đơn bán sẵn chính xác dạng `DH` + 6–30 chữ số. Thiếu hoặc sai định dạng sẽ khóa route Live ở scope trial. |

Source xác thực `X-SePay-Timestamp` và `X-SePay-Signature`, kiểm tra timestamp trong khoảng ±5 phút, rồi tính HMAC-SHA256 trên `{timestamp}.{raw_body}` bằng so sánh constant-time. Route nhận raw JSON trước parser JSON toàn cục. Các quy tắc này phù hợp với [tài liệu xác thực webhook chính thức của SePay](https://developer.sepay.vn/vi/sepay-webhooks/xac-thuc).

Live route chỉ được mount khi `SEPAY_LIVE_MODE=1` và secret/account hợp lệ. Scope mặc định là `trial`, cần `SEPAY_LIVE_TRIAL_ORDER_CODE`; mở rộng chỉ xảy ra với giá trị tường minh `SEPAY_LIVE_PAYMENT_SCOPE=ready_made`. Dù ở scope nào, source chỉ nhận đơn bán sẵn đang pending, bank transfer, không có yêu cầu hủy, đúng một payment full chưa trả và số tiền khớp tuyệt đối. Handmade, COD và đơn đã xử lý không được tự xác nhận. Thay biến môi trường sau khi tiến trình đã chạy không tự cập nhật route; backend cần được khởi động lại có kiểm soát để nạp cấu hình mới.

## 2. Tạo và lưu secret an toàn

1. Dùng password manager hoặc công cụ tạo số ngẫu nhiên mật mã học để tạo tối thiểu 32 byte ngẫu nhiên. Không tự đặt secret từ tên cửa hàng, ngày tháng, mật khẩu dùng lại hoặc chuỗi dễ đoán.
2. Lưu secret trong kho quản lý bí mật được bảo vệ hoặc biến môi trường chỉ cấp cho tài khoản chạy backend. Với máy phát triển Windows, nếu phải dùng file môi trường cục bộ thì hạn chế quyền đọc file cho tài khoản cần thiết và xác nhận file bị Git loại trừ.
3. Nhập cùng một secret vào cấu hình HMAC-SHA256 của SePay và `SEPAY_LIVE_WEBHOOK_SECRET` qua kênh bảo mật. SePay có thể chỉ hiển thị đầy đủ secret lúc tạo; lưu an toàn ngay thời điểm đó.
4. Không đưa secret vào mã nguồn, tham số dòng lệnh, ảnh chụp màn hình, ticket, console log hoặc báo cáo. Không gửi secret qua chat/email. Nếu nghi ngờ bị lộ, thay secret đồng bộ ở cả hai đầu theo quy trình được phê duyệt.

Không dùng webhook “không xác thực” hoặc chỉ dựa vào URL công khai cho Live.

## 3. Đồng bộ tài khoản nhận với VietQR và SePay

Webhook so sánh chính xác `payload.accountNumber` với `SEPAY_LIVE_BANK_ACCOUNT_NUMBER`. QR chuyển khoản của đơn bán sẵn lại lấy tài khoản từ `BANK_TRANSFER_ACCOUNT_NUMBER` trong `bankTransferQrConfig.js`. Vì vậy, trước khi cho khách thanh toán thật, chủ dự án cần tự đối chiếu an toàn rằng:

- `SEPAY_LIVE_BANK_ACCOUNT_NUMBER` trùng tuyệt đối với tài khoản MB Bank nhận tiền mà cửa hàng chọn.
- `BANK_TRANSFER_ACCOUNT_NUMBER` của VietQR cũng trùng chính tài khoản đó.
- Tài khoản đó đã được liên kết/đăng ký trong SePay và được chọn đúng trong webhook.
- Tên ngân hàng, BIN và tên chủ tài khoản của VietQR phù hợp với tài khoản MB Bank.

Không gửi số tài khoản vào báo cáo hoặc nơi công khai. Nếu webhook nhận tài khoản khác, event sẽ thành `needs_review`; payment và order không được tự cập nhật.

Lưu ý: QR thật có công tắc riêng là `BANK_TRANSFER_QR_MODE=live`, cùng các biến `BANK_TRANSFER_BANK_NAME`, `BANK_TRANSFER_BANK_BIN`, `BANK_TRANSFER_ACCOUNT_NUMBER` và `BANK_TRANSFER_ACCOUNT_NAME`. Cấu hình SePay Live **không tự bật QR thật**, và bật QR thật cũng **không tự bật webhook Live**. Cần phê duyệt riêng và đối chiếu cả hai bộ cấu hình để tránh hiển thị QR tới tài khoản khác với tài khoản được đối soát.

## 4. Quy tắc đối soát hiện có trong source

Webhook chỉ tự động xác nhận khi đồng thời thỏa mãn các điều kiện:

- Giao dịch là tiền vào (`transferType=in`) và tài khoản nhận khớp cấu hình Live.
- `code` khớp chính xác một `orders.order_code` có dạng `DH` theo sau bởi 6–30 chữ số. Nội dung VietQR hiện dùng `order.order_code`; SePay phải trích xuất ra đúng mã này, không thêm/bớt tiền tố, hậu tố hoặc ký tự.
- Đơn là sản phẩm bán sẵn, `payment_method=bank_transfer`, không bị hủy và không có yêu cầu hủy đang chờ.
- Chỉ có một payment phù hợp, payment là khoản `full` (hoặc payment legacy chưa có `payment_stage`), chưa được thanh toán và số tiền chuyển bằng chính xác cả `orders.total_amount` lẫn `payments.amount`.

Sai tài khoản, mã không khớp, số tiền sai, đơn không phù hợp hoặc payment đã trả được giữ lại để review, không tự xác nhận. Giao dịch trùng được nhận diện theo provider + environment + transaction ID. Luồng này không áp dụng cho COD hoặc đơn handmade.

## 5. Cấu hình webhook trên SePay Dashboard — chưa thực hiện

Sau khi được phê duyệt mở kết nối Live, cấu hình thủ công theo các bước sau:

1. Vào **Integrations → Webhooks → Add webhook**.
2. Đặt tên dễ nhận biết; URL phải là HTTPS công khai và trỏ đúng `POST /api/webhooks/sepay` trên backend. Không dùng URL localhost trong Dashboard.
3. Chọn sự kiện tiền vào (Money in), Content-Type `application/json`, bật tự động retry khi server trả lỗi và thiết lập cảnh báo lỗi.
4. Chỉ chọn đúng tài khoản MB Bank đã đối chiếu. Cấu hình nhận diện payment code để `code` được trích chính xác theo dạng `DH` + số đơn; chọn prefix `DH` và bỏ qua giao dịch không có mã nếu cấu hình Dashboard hỗ trợ.
5. Chọn **HMAC-SHA256** và nhập secret đã lưu an toàn. Không chọn “None” hoặc API Key vì source hiện xác thực HMAC.
6. Lưu thay đổi và kiểm tra lại URL, tài khoản, prefix và phương thức bảo mật trước khi bật giao dịch thực.

SePay hướng dẫn quy trình tạo webhook bốn bước, lọc tài khoản/mã thanh toán, HMAC và retry trong [tài liệu tạo webhook](https://developer.sepay.vn/en/sepay-webhooks/tao-webhook). Cấu trúc nhận diện mã thanh toán được cấu hình riêng tại **Company Settings → General Configuration → Payment code structure**; xem [tài liệu mã thanh toán](https://developer.sepay.vn/en/sepay-webhooks/cau-hinh-ma-thanh-toan).

**Không dùng “Test send” của Dashboard trỏ vào Live production endpoint nếu chưa được phê duyệt.** Payload thử có thể chứa ID giả; ứng dụng có thể lưu event để review và không phải bằng chứng đối soát giao dịch thật. SePay cũng cảnh báo payload Test send không phải payload giao dịch thật trong [hướng dẫn tạo webhook](https://developer.sepay.vn/en/sepay-webhooks/tao-webhook).

## 6. Tunnel và HTTPS

Khi được phê duyệt, dùng Cloudflare Tunnel có ingress chỉ khớp hostname cùng path `/api/webhooks/sepay`, và rule cuối trả `404` cho mọi path khác. Không dùng Quick Tunnel hoặc cấu hình chuyển tiếp toàn bộ backend port vì các API khác trên cùng server có thể bị công khai. Origin nên là loopback backend đã xác minh; HTTPS công khai kết thúc tại Cloudflare Tunnel.

Chưa tạo tunnel, DNS route hoặc URL Dashboard. Cần xác minh lại cổng backend đang chạy ngay trước khi cấu hình origin; source mặc định là `PORT=3000` nhưng biến môi trường có thể ghi đè.

## 7. Xác minh backend sau lần khởi động lại có kiểm soát

Không thể chứng minh PID cũ hoặc PID mới dùng cấu hình nào chỉ từ một script chẩn đoán tạo pool riêng. Để xác minh đúng tiến trình:

1. Phê duyệt riêng thời gian bảo trì ngắn và cách khởi động lại backend; giữ `SEPAY_LIVE_MODE` tắt trong giai đoạn xác minh database.
2. Khởi chạy backend thông thường trong một môi trường được kiểm soát, không phải launcher SePay Test. Ghi nhận PID và port mới; không in command line có thể chứa bí mật.
3. Trước khi backend bắt đầu nhận webhook, cần chạy preflight qua **pool hiện hữu của chính tiến trình đó** với `SELECT DATABASE(), @@port, @@hostname`; chỉ log danh tính DB không nhạy cảm và dừng khởi động nếu database/cổng không đúng. Source hiện chưa thực hiện production identity guard này; cần phê duyệt thay đổi nhỏ riêng nếu muốn xác minh bằng cách này.
4. Xác minh Live mode và cấu hình bằng trạng thái `ENABLED/DISABLED`, `READY/INCOMPLETE`; không xuất giá trị bí mật/tài khoản. Xác minh route chỉ được mount sau khi cấu hình đầy đủ.
5. Chỉ sau khi DB identity, HTTPS ingress giới hạn path, HMAC và đối chiếu code/tài khoản đã được kiểm tra, mới xin phê duyệt riêng để bật Live. Không chuyển khoản thật trong bước chuẩn bị.

Tài liệu hiện tại chỉ ghi nhận cách source vận hành; không bật cấu hình hoặc thực hiện bất kỳ bước nào ở trên.

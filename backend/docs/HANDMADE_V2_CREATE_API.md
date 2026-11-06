# Handmade V2 — 5D.2: tạo yêu cầu chỉ trên database thử nghiệm

## Phạm vi và điểm truy cập

Router factory: backend/src/routes/handmadeV2TestRoutes.js.
Khi được harness hoặc runtime thử nghiệm mount tại /api/custom-requests:
POST /api/custom-requests/v2
Authorization: Bearer <JWT của môi trường thử nghiệm>
Idempotency-Key: chuỗi 16–100 ký tự A–Z/a–z/0–9/:/_/-
JSON: {"title":"TEST/DEMO túi len","description":"TEST/DEMO mô tả sản phẩm cần thực hiện."}

Router CHƯA được mount trong server/customRequestRoutes của website thật. Không có server mới hoặc cổng HTTP được mở trong lần kiểm thử.
Test schema users chưa đủ authentication/password cho toàn website; JWT kiểm thử dùng khóa giả trong harness. Đây là kiểm thử API/service với SQL thật, chưa phải website end-to-end.

Chỉ chấp nhận title (3–180 ký tự sau trim), description (10–5000 ký tự).
Không nhận user_id, customer_id, role, trạng thái hoặc checkpoint từ client. Vai trò JWT phải là customer và được đối chiếu users trong transaction.
Trả 201 cho yêu cầu mới, 200 cho retry cùng khóa/nội dung; requestId, replayed, workflow và testDemo=true.
Mọi yêu cầu mới được đánh dấu TEST/DEMO trong tiêu đề và request_code bắt đầu TEST_5D2_.
Chưa upload ảnh, gọi AI, gửi báo giá, tạo order hoặc payment.

## Cách ly và transaction

Writer mặc định chỉ mở kết nối qua scripts/lib/handmadeTestDb.js, không dotenv/pool ứng dụng.
Trước mỗi START TRANSACTION/INSERT/COMMIT/ROLLBACK:
- guard đối chiếu host 127.0.0.1, remote port 13306, database handmade_shop_test;
- port/server ID/bind address/version/datadir/basedir/PID/log/tmp đúng instance;
- service đối chiếu lại identity bằng validateIdentity với root cố định.
Không fallback sang 3306/3309.

SELECT users ... FOR UPDATE tuần tự hóa tạo/retry của cùng khách. Sau khóa, đọc lại vai trò trong DB và event_key.
event_key là SHA-256 của cặp authenticated customer ID + idempotency key, có UNIQUE trong schema.
request_code được sinh xác định; không dựa vào thời gian hoặc chuỗi do client chọn.
Audit lưu fingerprint của title/description đã chuẩn hóa. Cùng khóa nhưng khác nội dung trả 409.
Cùng khóa/nội dung trả yêu cầu cũ và đọc trạng thái hiện tại, không reset checkpoint/event.
Các khóa khác nhau được coi là các yêu cầu khác nhau. Chưa kiểm thử tải cao hoặc race đồng thời trong giai đoạn này.

Một transaction tạo custom_requests + handmade_workflows + handmade_workflow_events.
State machine tạo SUBMIT_REQUEST, revision=1, phase=awaiting_samples.
read service kiểm lại loader/adapter/checkpoint/audit trước COMMIT.
Rollback lỗi ở sau request insert, sau workflow insert và trước commit được kiểm chứng.
AUTO_INCREMENT có thể có khoảng trống do rollback; không tự sửa sequence hoặc xóa dữ liệu.

Activation gate và API legacy giữ nguyên. Request có đăng ký V2 không được xử lý qua writer legacy.
featureEnabled/writesEnabled của GET vẫn false; API tạo test là năng lực tách biệt, chưa bật luồng V2 trên website thật.

## Chính sách timestamp

Chính sách mới: handmade_v2_utc_v1.
Service tự sinh Date.toISOString(), lưu DATETIME(3) dưới dạng chuỗi UTC và JSON ISO có Z.
Checkpoint workflow_json và audit event SUBMIT_REQUEST đều lưu timestamp_policy.
Không thay đổi timezone MariaDB/Windows, không dùng NOW() cho request V2 mới.

Read service chỉ tự chọn +00:00 khi:
- metadata đủ để đọc nguồn chứng cứ;
- đăng ký version=2, origin=new_ai_request, request/customer khớp;
- checkpoint và event đầu cùng chính sách, actor/customer/revision đúng;
- request.created_at, workflow.initialized_at và event.recorded_at khớp ISO UTC đã lưu;
- kiểm chứng adapter/checkpoint/audit tiếp theo vẫn đạt.
Chính sách lạ, thiếu chứng cứ, thời gian lệch hoặc backend truyền timezone xung đột đều không cấp tiến trình V2.
Dữ liệu cũ không có marker không tự được gán UTC: tiếp tục yêu cầu timezone do backend xác minh hoặc requiresReview.
Không sửa/backfill timestamp lịch sử.
Runtime test dùng dateStrings:true. Nếu driver trả Date theo múi giờ cục bộ, không tự diễn giải lại để làm dữ liệu đạt.

## Kết quả kiểm thử trong lần triển khai

Tất cả nhóm chạy tuần tự, heap V8 256 MiB, --test-concurrency=1. Không build/watch/npm install.
- handmadeCreateService.test.js: 29 đạt (24 test input/UTC và 5 test từ chối sai identity).
- handmadeReadService.test.js: 25 đạt.
- handmadeReadApiHarness.test.js: 17 đạt.
- handmadeCreateDatabase.test.js: 18 đạt, gồm 16 tình huống tạo/rollback/API + 1 wrapper nhóm + 1 GET controller UTC mặc định.
Tổng: 89 đạt, 0 thất bại. Không chạy toàn bộ regression suite.

SQL thật chỉ trên 127.0.0.1:13306 / handmade_shop_test.
Tạo hai yêu cầu TEST/DEMO ID 31 và 35, mỗi yêu cầu có một registration và một event.
Retry không thêm bản ghi. Lỗi transaction không để lại request/workflow/event.
Đối chiếu toàn bộ hàng có trước lần chạy ở 14 bảng nền/V2 không thay đổi. Không tạo order/payment hoặc sửa fixture 5C/legacy.
GET controller mặc định đọc request mới thành V2 mà không cần client gửi timezone.
Các fixture 5C chưa có marker vẫn requiresReview khi không truyền timezone đã xác minh.
Không kết nối database thật để kiểm thử hoặc đối chiếu; kết luận bảo vệ production dựa trên đường kết nối cố định và guard, không phải kiểm toán DB production.

Chạy riêng từng nhóm khi tài nguyên an toàn:
node --max-old-space-size=256 --test --test-concurrency=1 backend/tests/handmadeCreateService.test.js
node --max-old-space-size=256 --test --test-concurrency=1 backend/tests/handmadeReadService.test.js
node --max-old-space-size=256 --test --test-concurrency=1 backend/tests/handmadeReadApiHarness.test.js
Nhóm MariaDB chỉ chạy khi được duyệt ghi test, đặt RUN_HANDMADE_5D2_TESTS=yes riêng trong tiến trình shell.
Chạy lại nhóm MariaDB sẽ tạo dữ liệu TEST/DEMO mới; không tự xóa dữ liệu cũ.

## Điều kiện và các bước tiếp theo

Không có migration trong 5D.2. Bản read service trước sửa được giữ kèm SHA-256 tại .code-safety/phase5d2-6797e3e6.
Git không có trong thư mục dự án; không reset/rollback các thay đổi trước.
Trước khi tích hợp giao diện phải chuẩn bị runtime/auth test riêng đủ schema, giữ .env live nguyên trạng, và kiểm lại tài nguyên/identity.

Để demo ngày 03/11/2026, cần các bước được phê duyệt riêng:
1. 5D.3: batch đúng 3 mẫu TEST/DEMO, lựa chọn/chỉnh sửa có lịch sử.
2. Shop xác nhận/từ chối mẫu rồi mới gửi báo giá; khách chấp nhận đúng phiên bản.
3. Tạo duy nhất một đơn, kiểm thử cọc 50% tiền hàng và phần còn lại cộng vận chuyển trên schema thanh toán test phù hợp.
4. Xác nhận thực nhận bởi admin, sản xuất/giao hàng và thanh tiến trình.
5. Tích hợp giao diện/test end-to-end, dữ liệu demo; quyết định AI thật riêng nếu cần.
Không tự mở API ghi khác, AI thật hoặc production migration theo tài liệu này.

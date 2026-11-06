# Thiết kế lưu trữ Handmade V2 — Giai đoạn 4

Ngày kiểm tra: 2026-10-26 (Asia/Bangkok). Đây là đề xuất, không phải migration đã triển khai.
Chỉ bổ sung tài liệu và kiểm thử độc lập. Không thay đổi API, frontend, database hoặc gọi AI.

## 1. Hiện trạng và điều kiện chặn triển khai

- prepareHandmadeWorkflow.js đang tạo ba bảng AI/proposal, nhưng chưa lưu lịch sử chọn mẫu, quyết định shop, phiên bản báo giá và audit đủ cho V2.
- handmade_proposals hiện bắt buộc có quotation_id ngay lúc tạo; shop xác nhận khả năng sản xuất chưa có bản ghi độc lập.
- selected_at bị xóa/gán lại khi đổi lựa chọn; không thể dùng riêng cột này làm lịch sử.
- schemaReady() hiện chỉ đếm ba bảng. Tạo đủ ba bảng có thể tự mở giao diện/endpoint kết hợp hiện tại, dù chưa sẵn sàng V2.
- BẮT BUỘC có chốt kích hoạt rõ ràng ở server, kiểm tra phiên bản/schema/quyền theo từng yêu cầu TRƯỚC khi tạo bảng trên instance thật. Không sử dụng sự tồn tại của bảng để bật V2.
- Không tái chạy nguyên script cũ trên handmade_shop. Thiết kế mới cần migration riêng được duyệt, diễn tập trước.
- Hiện chưa có ba bảng AI/proposal hoặc nguồn audit V2 trong handmade_shop và các schema thử nghiệm được kiểm tra.
- Luồng thanh toán hai đợt là phần triển khai riêng: thiết kế AI này không tháo chốt thanh toán, không sửa payment lịch sử hoặc COD/CK đơn thường.

## 2. Nguyên tắc lưu trữ

- Chỉ yêu cầu được tạo rõ ràng bằng luồng mới có bản ghi đăng ký V2. Không backfill, không gán V2 cho trạng thái accepted/design_approved/quotation_confirmed/converted_to_order.
- Tái sử dụng custom_requests, custom_request_images, design_samples, quotations, orders, order_items, payments; giữ dữ liệu và ý nghĩa legacy.
- Đề xuất giữ ba bảng AI/proposal, bổ sung handmade_workflows và handmade_workflow_events cho đăng ký/checkpoint và audit.
- Không cần sửa ENUM trạng thái yêu cầu cũ để nhét trạng thái V2: phase V2 nằm trong bản ghi workflow riêng.
- Tất cả liên kết phải cùng request/customer; khách/admin được lấy từ xác thực backend và đối chiếu users, không tin actor/role từ frontend.
- Các khóa FK phải dùng đúng loại của cột hiện tại: users.id INT, custom_requests/quotations/orders/design_samples.id BIGINT. Không tự sửa kiểu cột hiện có.
- FK đơn cột không tự chứng minh cùng request/customer. Backend phải kiểm tra trong transaction; chỉ bổ sung FK composite khi có thiết kế index và phê duyệt riêng.

## 3. Ba bảng tái sử dụng

### handmade_ai_batches

Các cột hiện có: id, custom_request_id, prompt, status (generating/ready/failed), created_at.
Đề xuất bổ sung dữ liệu V2: workflow_version, attempt_no, provider, model, generation_key,
provider_request_id nếu dịch vụ cung cấp, started_at, finished_at, error_code có kiểm soát.
UNIQUE(custom_request_id, attempt_no), UNIQUE(generation_key); FK custom_request_id.
Không lưu khóa API, token, lỗi provider chứa dữ liệu nhạy cảm.
Chỉ đánh dấu ready khi có ĐÚNG 3 ảnh hợp lệ đã lưu và ghi nhận được metadata ảnh.
UNIQUE không đủ bảo đảm số ảnh tối thiểu; writer phải kiểm tra số lượng dưới khóa trước khi publish.
Lượt lỗi phải giữ lịch sử; chốt giới hạn/retry rõ ràng, không âm thầm đổi lỗi thành thành công.

### handmade_ai_options

Giữ id, batch_id, image_url, selected_at; thêm option_number (1..3) và metadata ảnh cần thiết.
UNIQUE(batch_id, option_number), FK batch_id. Giới hạn 1..3 và số lượng đủ 3 cần kiểm chứng trên DB thử.
Ảnh chỉ là phương án tham khảo, không tự tạo product trong danh mục và không tự báo giá.
selected_at là projection phục vụ đọc, không phải lịch sử duy nhất. Bản ghi lựa chọn nằm trong audit.
Không xóa ảnh/batch cũ khi chọn lại; URL và liên kết phải còn truy xuất được để đối soát phiên bản.

### handmade_proposals

Tái sử dụng liên kết mẫu thiết kế + báo giá; chỉ tạo proposal chính thức SAU shop chấp thuận mẫu khách chọn.
Giữ các cột đang được loader đọc; bổ sung workflow_version và quotation_version.
UNIQUE(custom_request_id, quotation_version), UNIQUE(quotation_id), UNIQUE(order_id) khi có giá trị.
V2 phải có ai_option_id và liên kết quyết định shop trong evidence.quote_versions.
Không biến confirmed_at của proposal cũ thành thời điểm shop chấp thuận: nó đang phục vụ khách xác nhận/đặt đơn.
Proposal cũ (nếu có ở môi trường khác) không được chuyển đổi/ghi đè để vừa V2.
UNIQUE orders.custom_request_id hiện có tiếp tục là chốt một yêu cầu chỉ có một đơn.

## 4. handmade_workflows — đăng ký và checkpoint V2

Đề xuất: custom_request_id PRIMARY KEY/FK, customer_id FK, workflow_version,
origin='new_ai_request', phase, revision, initialized_at, updated_at,
workflow_json, evidence_json, system_principals_json.
Payload JSON phải được validate trước khi ghi; khả năng CHECK/JSON và kiểu thời gian phải diễn tập đúng bản MariaDB trước khi chốt DDL.

workflow_json theo hợp đồng adapter:
- workflow_version, origin, custom_request_id, customer_id, initialized_at, phase, revision.
- current_batch_id, selection_id, shop_decision_id, quotation_id, order_id (NULL khi chưa có bằng chứng).
- production: started_at/by, finished_at/by; delivery: shipped_at/by, completed_at/by; terminal nếu hủy/từ chối.

Các cột phase/revision/customer phải khớp payload. Backend không đọc hai nguồn mâu thuẫn rồi tự chọn một nguồn.
Sửa checkpoint bằng khóa dòng hoặc CAS revision; mọi thay đổi liên quan và audit cùng transaction.
Không coi bản JSON do khách gửi lên là bằng chứng backend.

## 5. Evidence và audit

Dùng evidence_json làm projection có phiên bản của nhật ký append-only. Tránh thêm nhiều bảng giao diện không cần thiết ở giai đoạn này.
- ai_batches: batch_id, custom_request_id, kind=image_generation, status, recorded_by, recorded_at.
- selections: id, custom_request_id, batch_id, ai_option_id, customer_id, selected_at; chọn lại tạo bản ghi mới.
- shop_decisions: id, custom_request_id, selection_id, ai_option_id, decision (approved/rejected/revision_requested), confirmed_by/at, reason.
- quote_versions: quotation_id, version liên tục, custom_request_id, ai_option_id, shop_decision_id, sent_at.
- quote_acceptances: quotation_id, version, custom_request_id, customer_id, decision, decided_at, reason nếu từ chối.
- history: revision, type, actor_id, actor_role, at và các ID bằng chứng liên quan.

handmade_workflow_events đề xuất: id, custom_request_id, revision, event_type, actor_kind,
actor_user_id nullable (system không phải tài khoản khách), system_actor_id nullable,
recorded_at, evidence_json (payload whitelist), event_key.
UNIQUE(custom_request_id, revision), UNIQUE(event_key). Quyền append-only ở lớp ứng dụng;
không ghi đè hoặc xóa event khi tạo phiên bản mới. Không dùng trigger để tự chuyển trạng thái/ghi nhận tiền.
Revision không tự chống tranh chấp: writer phải khóa/CAS và commit transaction đúng cách.
Projection evidence_json và event log phải đồng nhất, kiểm tra trước/sau commit; sự cố lệch phải đưa về cần kiểm tra.
Đây là đề xuất lưu trữ, CHƯA chứng minh bằng DDL hoặc giao dịch MariaDB thực tế.

## 6. Nối với ba module hiện có, không tích hợp trong giai đoạn này

- State machine: tái sử dụng các sự kiện chọn mẫu, shop quyết định, báo giá/đồng ý và tạo đúng một đơn.
- Adapter: chỉ dựng V2 khi đăng ký và evidence hợp lệ; legacy giữ progress V2=null và quy trình cũ.
- Loader: cấu hình v2Source.table='handmade_workflows'; năm cột mặc định là custom_request_id,
  customer_id, workflow_json, evidence_json, system_principals_json. Không cần tự đổi loader thành writer.
- system_principals_json chỉ chứa danh tính dịch vụ backend, role=system. Role người dùng phải đọc từ users.
- Loader hiện chưa đọc phase/revision scalar và bảng event log riêng; kiểm tra chéo JSON với các cột/event log cần một lớp xác minh checkpoint được duyệt ở giai đoạn sau. Chưa được tuyên bố đã kiểm chứng phần này.
- Không dùng sự tồn tại của proposal để thay thế đăng ký V2, không sử dụng luồng CK một lần của đơn thường cho cọc Handmade.

## 7. Quy ước thời gian và tiền

- Payload audit dùng ISO có múi giờ. Timestamp SQL không có offset chỉ chuẩn hóa khi biết rõ databaseTimeZone.
- Chốt độ chính xác timestamp và cách dùng cùng thời điểm cho audit/paid_at trước khi viết writer; adapter hiện đối chiếu chính xác thời điểm xác nhận.
- Không tự coi timezone của máy Windows là timezone của phiên MariaDB; không thay đổi cấu hình trong giai đoạn này.
- Tiền lưu DECIMAL(12,2), tính bằng đơn vị nhỏ nguyên; cọc 50% tiền hàng theo quy tắc làm tròn VND hiện tại.
- Pending, chọn QR hoặc đồng ý báo giá không phải thu tiền. Không có AI tự xác nhận khả năng sản xuất, báo giá hoặc nhận tiền.

## 8. AI và UI hiện có

- Code gọi OpenAI POST /v1/images/generations, model OPENAI_IMAGE_MODEL hoặc mặc định gpt-image-1.
- Cần OPENAI_API_KEY; file .env kiểm tra chưa cấu hình khóa/model. Không đọc hoặc in giá trị bí mật.
- Request gửi n=3, size=1024x1024, timeout 180 giây. Code hiện nhận 2 hoặc 3 kết quả: cần đổi thành đúng 3 trước khi publish V2.
- Prompt dùng mô tả/loại/màu/kích thước; ảnh tham khảo hiện chưa gửi vào AI.
- Nhận b64_json, lưu PNG trong backend/uploads/design-samples, URL vào bảng options; UI dùng getImageSrc.
- Không có cấu hình: trả 503, UI thông báo AI chưa khả dụng. Lỗi provider: batch failed và dọn file mới sinh; cần kiểm thử retry và batch generating bị treo khi tiến trình chết.
- Chưa kiểm chứng provider thực tế hoặc chi phí/capability model. Giai đoạn này chỉ mock.
- Tái sử dụng layout nhiều ảnh, chọn mẫu, ảnh upload, refresh/busy/error; bổ sung bước shop xác nhận trước form báo giá.
- Hiện chọn mẫu gán request.accepted và admin gửi mẫu/báo giá cùng lúc: phải tách nghĩa ở V2 và giữ nguyên nhánh legacy.

## 9. Những file dự kiến thay đổi ở giai đoạn triển khai được duyệt

- backend/scripts/prepareHandmadeWorkflow.js: thay bằng kế hoạch migration V2 được kiểm tra, không chạy script cũ tự động.
- backend/src/controllers/handmadeWorkflowController.js và routes/customRequestRoutes.js: chốt kích hoạt, nhận diện V2, tách chọn/shop xác nhận/gửi giá, dùng module và adapter.
- backend/src/services: service lưu trạng thái/event log mới, bao quanh lõi quy tắc; tái sử dụng code gọi/lưu ảnh hiện tại, không viết lại toàn bộ.
- handmadeReadLoader.js: lớp kiểm tra chéo checkpoint/audit nếu được duyệt, giữ SELECT-only.
- frontend/src/components/HandmadeWorkflow.jsx, HandmadeWorkflow.css: giữ bộ chọn ảnh, thêm hành động shop xác nhận/từ chối/chỉnh sửa và chặn báo giá sớm.
- frontend/src/pages/CustomRequestDetail.jsx, AdminCustomRequestDetail.jsx và utils/handmadeMode.js: phân luồng bằng đăng ký rõ ràng, bảo vệ yêu cầu cũ.
- Component thanh tiến trình dùng getProgress; không cho frontend tự đặt phase.
- backend/src/config/database.js và cấu hình thử nghiệm: cần DB_PORT/đích được xác minh trước diễn tập trên instance riêng; chưa sửa trong giai đoạn này.
- Không thay đổi checkout COD/CK hoặc dịch vụ xác nhận tiền trong phạm vi AI/chọn mẫu này.

## 10. Môi trường diễn tập và phê duyệt

- Hiện thấy MariaDB 3306 PID 8620, datadir C:/xampp/mysql/data; 3309 PID 5020; không có listener 13306 khi kiểm tra.
- Có các schema handmade_*test* và handmade_payment_rehearsal_* trên chính instance 3306. Không coi là instance độc lập.
- Bản rehearsal ứng dụng cũ đã phục hồi nhưng chứa dữ liệu lịch sử; backup vật lý instance gần nhất có validated=false. Không dùng nó để dựng bản sao an toàn.
- Không chạy loader trên dữ liệu cá nhân trong các bản phục hồi cũ trong giai đoạn này; chỉ đọc metadata xác minh tên/schema/bảng.
- Đĩa lúc kiểm tra: C khoảng 4.52 GiB trống, D khoảng 90.73 GiB trống; cần đo lại trước khi tạo môi trường.
- Đề xuất khởi tạo MariaDB sạch trên D, cổng riêng (ví dụ 13306 sau khi kiểm tra trống), datadir/config/PID/log/tmp riêng,
  chỉ bind loopback, không đăng ký service, không dùng datadir hoặc thư mục cấu hình của 3306/3309.
- Dùng schema demo được duyệt và dữ liệu giả lập; không sao chép password hash/PII/payment thật.
- Kiểm tra binary, phiên bản, datadir, cổng, quyền người dùng và giới hạn ổ đĩa trước khi bootstrap. Nếu cần quyền Administrator phải dừng xin duyệt.
- Cần duyệt riêng: thiết kế bảng/constraints, sửa chốt kích hoạt và writer, tạo instance/database thử,
  chạy migration/seed trên DB thử, gọi AI có chi phí, và sau cùng triển khai DB thật (backup/restore được xác minh trước).
- Giai đoạn này không tạo instance, không migration/seed, không gọi AI, không sửa database nào.

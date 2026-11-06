# Giai đoạn 5D.1 — API đọc trạng thái Handmade V2 (CHƯA KIỂM THỬ)

Chỉ viết mã nguồn trong chế độ giới hạn tài nguyên theo phê duyệt. Không chạy test, node --check, lint, build, watch, server hoặc truy vấn database trong lượt này. Không thay đổi .env hoặc bật V2. Các chức năng ghi 5D.2 trở đi chưa được triển khai.

## Endpoint GET mới

- GET /api/custom-requests/:id/workflow-status: verifyToken hiện có; service đối chiếu ID/role với users và chỉ cho customer đọc request thuộc mình; admin phải khớp role trong database.
- GET /api/custom-requests/admin/:id/workflow-status: verifyToken + requireAdmin hiện có, sau đó cùng service đối chiếu quyền thực tế.

Không nhận customer_id, role, phase, revision, checkpoint, feature flag hoặc timezone từ body/query. Trả Cache-Control: no-store. Không đổi GET workflow hiện có và không sửa route POST/PATCH, legacyGuard hoặc inactiveWriteGuard.

## Service và hợp đồng response

handmadeReadService nhận query executor được truyền vào, không tự tạo pool/kết nối. Bọc executor chỉ cho phép SELECT, không có FOR UPDATE/INTO/statement chaining. Auth actor phải đến từ middleware JWT đã xác minh; service tiếp tục kiểm users và điều kiện sở hữu request. Không xuất raw snapshot, JSON evidence, system principals, liên hệ hoặc admin_note.

Tái sử dụng activation.resolveHandmadeAccess, handmadeReadLoader (đã dùng adapter), getProgress và transition thuần của state machine. Không sửa các module này.

- classification: legacy / v2 / requiresReview; mode tương ứng legacy / v2 / needs_review.
- request: chỉ id và legacyStatus; phase/revision/progress chỉ có khi đăng ký V2 và bằng chứng nhất quán.
- legacy có progress=null, không dựng tám bước từ accepted/design_approved/quotation_confirmed hoặc trạng thái cũ.
- dữ liệu thiếu/mâu thuẫn không tự rơi về legacy, không xuất progress giả.
- allowedActions hiện chỉ READ_STATUS. writesEnabled luôn false.
- workflowActionHints là các bước phù hợp trạng thái/vai trò theo reducer, TẤT CẢ enabled=false, blockedReason=READ_ONLY_STAGE. Không phải quyền ghi và không có endpoint ghi tương ứng. Những thao tác cần nội dung/giá/ID quote vẫn phải được writer tương lai xác thực đầy đủ; hint không thay thế việc đó.
- Không tạo quote, mẫu, order, receipt hoặc dữ liệu giả để tính hint. Chỉ gọi reducer thuần với ID mẫu/quote đang có; lỗi thiếu input được tách khỏi lỗi sai phase/role. Kết quả chuyển trạng thái thử không bao giờ được lưu.

## Kiểm tra dữ liệu V2 khi đọc

Chốt activation xác minh đăng ký V2. Loader/adapter kiểm snapshot thuộc đúng request/customer/order và xác minh bằng chứng theo hợp đồng cũ. Service bổ sung đối chiếu metadata audit, scalar workflow với JSON, event count/revision/type/actor/time, các liên kết lựa chọn và quyết định shop. Sau đó đọc lại phase/revision để phát hiện thay đổi trong lúc đọc.

Timestamps SQL không có timezone chỉ dùng khi backend truyền databaseTimeZone đã được xác minh qua factory; không lấy timezone từ client hoặc tự đoán. Controller mặc định không truyền timezone. Ngày SQL do driver trả Date giữ cách xử lý của loader/adapter hiện có.

Đây là nhiều SELECT được đối chiếu revision, KHÔNG tuyên bố snapshot transaction nguyên tử. Chưa xác minh tính tương thích hoặc tải truy vấn trên MariaDB thực tế trong lượt này. Cần kiểm thử nguồn JSON/event/timestamp thực trước khi tích hợp UI. Audit không được coi là bất biến chỉ nhờ endpoint đọc; quyền ghi và kiểm tra payload đầy đủ thuộc giai đoạn sau.

## Unit test đã viết, tuyệt đối chưa chạy

backend/tests/handmadeReadService.test.js có 25 test khai báo: auth, ID/role sai, quyền sở hữu và admin giả mạo, projection không lộ dữ liệu riêng, legacy không tự đổi phiên bản, needs_review, metadata audit thiếu, checkpoint/scalar lệch, audit sai, timezone chưa xác minh, revision thay đổi, lỗi SQL được che, chặn executor ghi/khóa, invalid executor, gợi ý đúng vai trò và thứ tự chọn/shop/quote, không mutate state, controller bỏ qua body/query giả mạo, cache no-store, GET middleware và chốt route ghi giữ nguyên.

Fake executor/VM được viết để không mở kết nối MySQL. Các test chưa được chạy, kiểm tra cú pháp hoặc xác nhận đạt. Không dùng kết quả test của 5C để chứng minh mã mới đúng.

## File và bản lưu

- Thêm src/services/handmadeReadService.js.
- Thêm src/controllers/handmadeReadController.js.
- Thêm tests/handmadeReadService.test.js.
- Sửa src/routes/customRequestRoutes.js: chỉ thêm import và hai GET route.
- Thêm tài liệu này.

Bản gốc routes và checksum tại D:/HandmadeShop/.code-safety/phase5d1-13d4889c. Không tìm thấy Git tại project/backend/frontend khi kiểm tra; không reset hoặc ghi đè thay đổi có sẵn.

## Trước 5D.2

Cần phê duyệt một lượt kiểm chứng 5D.1 riêng: kiểm tra cú pháp, chạy nhóm unit test tuần tự với heap 256 MiB, sau đó kiểm tra GET bằng harness; nếu cần SQL chỉ đọc phải xác minh 13306/datadir/database trước. Không tự chạy các bước đó trong ngoại lệ hiện tại. Chỉ khi phần đọc đã được kiểm chứng mới xem xét writer/idempotency/transaction ở 5D.2. Website thật tiếp tục giữ V2 tắt; không đổi COD/CK, legacy hoặc database.
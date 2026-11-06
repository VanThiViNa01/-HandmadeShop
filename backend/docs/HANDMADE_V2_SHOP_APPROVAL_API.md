# Handmade V2 — 5D.4: shop xác nhận mẫu

## Phạm vi

Chỉ router thử nghiệm handmadeV2TestRoutes.js, chưa mount trong server/customRequestRoutes production.
Không migration hoặc đổi schema, state machine, adapter, loader, activation, COD/CK, .env.
Không gọi AI, không tạo quotation, proposal, order hoặc payment. Chưa làm 5D.5.
Tái sử dụng transaction, guard, UTC, revision, audit và idempotency từ service 5D.3.
Ba file trước sửa được sao lưu kèm SHA-256 tại .code-safety/phase5d4-614dccdb.
Dự án không có Git; không reset hoặc rollback các thay đổi trước.

## API

POST /api/custom-requests/v2/admin/:id/options/:optionId/approve
Authorization: Bearer <JWT môi trường thử nghiệm>
Idempotency-Key: 16–100 ký tự A–Z/a–z/0–9/:/_/-
Body: {"expectedRevision":3,"batchId":"18","selectionId":"100"}

ID và revision phải lấy từ GET /api/custom-requests/v2/:id/options trên backend.
GET đã có cho admin trả selectedOptionId và selectionId để xác định đúng lượt khách chọn.
Body không nhận confirmed_by, confirmed_at, user_id, role hoặc checkpoint do client tự đặt.
optionId có thẩm quyền lấy từ route; vai trò/actor lấy từ JWT và được đối chiếu users trong DB.

Điều kiện:
- JWT và users.role hiện tại đều là admin;
- request đăng ký V2 hợp lệ và có bằng chứng UTC theo 5D.2;
- phase=shop_review, có lựa chọn khách, chưa có quyết định shop;
- expectedRevision, batchId, optionId và selectionId khớp checkpoint hiện hành;
- option thuộc đúng request/batch, selected_at hiện hành hợp lệ.
ID lượt chọn ngăn duyệt nhầm khi khách đổi mẫu rồi quay lại chọn cùng option.

Kết quả HTTP 200:
phase=shop_approved, revision tăng 1, shopConfirmed=true;
confirmedSample={id,batchId,selectionId,decisionId,confirmedBy,confirmedAt};
replayed đánh dấu retry, progress từ state machine.
options vẫn chứa thông tin ảnh và mô tả mẫu.
Không suy ra khách đã đồng ý báo giá, đã có đơn hoặc đã trả tiền.

## Lưu trữ và bảo vệ

Dùng sự kiện có sẵn SHOP_APPROVE_SAMPLE.
Event ghi actor_kind=admin, actor_user_id, recorded_at UTC, ai_option_id,
selection_event_id và selection_event_type=SELECT_SAMPLE.
FK composite fk_he_selection gắn đúng request/event lựa chọn/option; fk_he_actor_role kiểm tra vai trò.
Projection evidence.shop_decisions thêm decision=approved, confirmed_by/at, selection_id và event ID.
workflow.shop_decision_id trỏ event xác nhận; phase/revision cập nhật bằng CAS.
Mẫu/batch/lựa chọn cũ và audit được giữ nguyên, không ghi đè.

Khóa users để kiểm lại quyền, custom_requests và handmade_workflows trước quyết định.
Kiểm tra và khóa option hiện hành trong cùng transaction.
Guard xác minh cố định 127.0.0.1:13306, handmade_shop_test, datadir riêng, version/server ID/PID/log/tmp trước mỗi SQL ghi/transaction.
Không fallback kết nối 3306/3309.

Retry cùng khóa và payload trả trạng thái hiện tại, không tạo event hoặc đổi thời điểm xác nhận.
Khóa cũ với payload khác trả 409. Khóa mới cũng không được xác nhận lại request đã shop_approved.
Revision, batch, option hoặc selection cũ bị chặn. Lỗi giữa transaction rollback đầy đủ.
Không có API thu hồi quyền admin trong phạm vi này: kiểm thử thu hồi quyền dùng executor giả lập trả users.role=customer; kiểm thử JWT giả/stale dùng tài khoản TEST có vai trò customer thực tế. Không sửa role tài khoản cũ.

## Kiểm chứng

Mỗi nhóm chạy tuần tự, heap V8 256 MiB, --test-concurrency=1:
- handmadeApprovalService.test.js: 16 đạt.
- handmadeApprovalDatabase.test.js: 24 đạt (23 tình huống + 1 wrapper).
- Hồi quy handmadeDesignService.test.js: 20 đạt.
- Hồi quy handmadeDesignDatabase.test.js: 32 đạt (31 tình huống + 1 wrapper).
- Hồi quy handmadeCreateService.test.js: 29 đạt.
- Hồi quy handmadeStateMachine.test.js: 32 đạt.
Tổng 153 đạt, 0 thất bại. Không chạy toàn bộ regression suite hoặc frontend build.

Tích hợp Express -> JWT -> controller -> service -> MariaDB thật tại 13306, không mở HTTP listener.
Đã test mẫu chưa được chọn, customer/admin giả, revision cũ, batch bị thay thế, chọn lại cùng mẫu nhưng selection ID cũ,
retry và xung đột payload, xác nhận bằng khóa mới lần hai, event/checkpoint/audit và rollback ở ba vị trí.
Đã xác minh POST tạo/retry 5D.2 và publish/xem/chọn 5D.3 vẫn hoạt động qua router mở rộng.
Loader -> adapter -> read service xác minh shop_approved nhưng quotes/order/receipts vẫn rỗng.
Các test chạy tuần tự; chưa stress test request mạng thực sự đồng thời.

Chỉ dữ liệu TEST/DEMO phát sinh:
- Nhóm mới: request 38,39,40; thêm 4 batch,12 options,15 event, trong đó 2 event SHOP_APPROVE_SAMPLE.
- Hồi quy 5D.3: request 41,42; thêm 4 batch,12 options,11 event.
- Tổng 5 request,8 batch,24 options,26 event; không quotation/proposal/order/payment.
Mọi hàng có trước từng nhóm chạy ở 14 bảng nghiệp vụ/V2 được đối chiếu không đổi.
Không xóa dữ liệu thử nghiệm, không sửa timestamp/role hoặc yêu cầu lịch sử.
Không kết nối production để đối chiếu; không có thao tác đọc/ghi production trong lượt này.
AUTO_INCREMENT có khoảng trống do rollback, không sửa sequence.

## Chạy kiểm thử có kiểm soát

Unit:
node --max-old-space-size=256 --test --test-concurrency=1 backend/tests/handmadeApprovalService.test.js

Integration chỉ chạy khi được phê duyệt ghi test và tài nguyên đạt ngưỡng:
đặt RUN_HANDMADE_5D4_TESTS=yes riêng trong tiến trình shell,
node --max-old-space-size=256 --test --test-concurrency=1 backend/tests/handmadeApprovalDatabase.test.js
Chạy lại sẽ tạo dữ liệu DEMO mới, không dùng như kiểm tra chỉ đọc.

## Giới hạn

Chưa tích hợp giao diện hoặc chạy website end-to-end.
Ba mẫu vẫn là DEMO, không phải AI thật. Chưa mở shop từ chối/yêu cầu sửa qua API mới.
Quy trình báo giá chính thức phải được phê duyệt riêng; cần gắn đúng decisionId/selection/sample đã xác nhận.
Không tự bật activation hoặc endpoint production.

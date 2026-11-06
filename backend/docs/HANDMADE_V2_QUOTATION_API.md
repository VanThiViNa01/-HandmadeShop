# Handmade V2 — 5D.5: báo giá chính thức và quyết định khách hàng

## Phạm vi

Chỉ router thử nghiệm handmadeV2TestRoutes.js, chưa mount vào website production.
Chỉ ghi handmade_shop_test tại 127.0.0.1:13306, datadir riêng qua handmadeTestDb guard trước mỗi SQL ghi/transaction.
Không thay đổi schema, migration, .env, legacy, checkout COD/CK, activation hoặc timezone hệ thống.
Không AI thật, không order/payment, không 5D.6.
Bản an toàn ba file trước sửa: .code-safety/phase5d5-09c238a9 kèm SHA-256.
Dự án không có Git, không reset/rollback các thay đổi đã có.

## API thử nghiệm

Prefix /api/custom-requests:
- POST /v2/admin/:id/quotations — JWT admin và users.role hiện tại; gửi báo giá.
- GET /v2/:id/quotations — khách chỉ đọc request của mình, admin đọc theo quyền hiện có.
- POST /v2/:id/quotations/:quoteId/accept — JWT customer và ownership; chấp nhận.
- POST /v2/:id/quotations/:quoteId/reject — JWT customer và ownership; từ chối, bắt buộc reason.

Mọi POST cần Idempotency-Key 16–100 ký tự A–Z/a–z/0–9/:/_/-.
Gửi báo giá cần expectedRevision, batchId, optionId, selectionId, approvalId đúng GET backend.
Dữ liệu thương mại:
{
 "baseUnitPrice":"100000.10",
 "additionalUnitCost":"5000.20",
 "additionalCostNote":"TEST/DEMO trang trí mỗi sản phẩm",
 "quantity":2,
 "shippingFee":"30000.40",
 "completionDays":7,
 "note":"TEST/DEMO báo giá",
 "expiresAt":null
}
Body chấp nhận: {"expectedRevision":5,"quoteVersion":1}.
Body từ chối thêm reason. quoteId có thẩm quyền lấy từ route.
Không nhận role, user_id, confirmed_by, tổng tiền tự đặt hoặc checkpoint từ client.

## Cấu trúc tiền

Giá và phí nhận dạng chuỗi số thập phân, tối đa 2 số sau dấu chấm; không nhận Number float, số âm, số mũ, dấu phân cách hàng nghìn.
Tất cả phép tính dùng BigInt theo đơn vị 1/100, trả lại chuỗi hai chữ số thập phân.
Giới hạn DECIMAL(12,2), quantity 1–10000.
- unitPrice = baseUnitPrice + additionalUnitCost;
- additionalCostTotal = additionalUnitCost * quantity;
- subtotal = unitPrice * quantity;
- total = subtotal + shippingFee.
Ví dụ trên: unitPrice=105000.30, subtotal=210000.60, shippingFee=30000.40, total=240001.00.

Phụ phí ở đây là PHỤ PHÍ MỖI SẢN PHẨM; admin phải nhập ghi chú khi phụ phí >0.
Không tự phân bổ phụ phí một lần vào nhiều sản phẩm. Chưa có mô hình phí một lần riêng.
Không tự đoán phí vận chuyển/phụ phí: phải nhập rõ "0" nếu không thu.
Giữ quy tắc tiền sản phẩm/cọc hiện tại của state machine, chưa thu tiền trong bước này.

DB quotations.unit_price lưu đơn giá gộp để tương thích CHECK total=unit_price*quantity+shipping_fee.
Breakdown gốc lưu trong evidence.quote_versions.commercial và proof của event SEND_QUOTATION.
Bảng quotations, design_samples và handmade_proposals hiện có đủ để lưu; không thêm bảng/cột.
Không nhận total do client gửi lên. Thời gian sản xuất completionDays phải do admin nhập 1–365.

## Trạng thái và lưu trữ

Chỉ gửi khi shop_approved, đúng mẫu/batch/lượt chọn/decision được shop chấp thuận.
Tạo quotations sent, design_samples projection approved, handmade_proposals sent gắn approval_event_id.
Số phiên bản liên tục từ 1, UNIQUE theo request/version và quotation.
Event SEND_QUOTATION, actor admin, thời gian UTC; workflow -> quote_sent.

Chấp nhận:
- đúng request/customer, quote ID và phiên bản hiện hành, phase=quote_sent, chưa hết hạn;
- quotations.status=confirmed, confirmed_at UTC;
- proposal.status=confirmed nhưng order_id vẫn NULL: xác nhận báo giá, chưa tạo đơn;
- thêm proof quyết định accepted và event ACCEPT_QUOTATION;
- workflow -> quote_accepted.

Từ chối:
- thêm reason, quyết định rejected và event REJECT_QUOTATION;
- quotations.status=rejected;
- schema proposal chưa có giá trị rejected: dùng superseded để ngừng hiệu lực, revision_note lưu lý do; API/workflow thể hiện rejected;
- workflow -> rejected với terminal evidence theo state machine đã chốt.
Không đổi enum hoặc suy ra từ chối là yêu cầu sửa báo giá.

Không API chỉnh sửa giá hoặc tạo lại báo giá sau từ chối/hết hạn ở 5D.5.
Một lượt shop chấp thuận chỉ được phát hành một báo giá trong writer hiện tại.
Báo giá đã chấp nhận giữ nguyên giá, lượng, phí vận chuyển và tổng; không tự tạo đơn.

## Thời hạn

expiresAt là ISO UTC có Z hoặc null/không gửi để không đặt thời hạn.
Nếu đặt, phải sau thời điểm gửi. Không suy đoán timezone của chuỗi SQL hoặc client.
Backend kiểm hạn khi chấp nhận; GET trả expired và canAccept.
Hết hạn không tự cập nhật/xóa dữ liệu hoặc tạo báo giá mới.
Retry một quyết định đã commit trả kết quả cũ, không tính là lần xác nhận mới.

## Tính nhất quán và bảo vệ

Tái sử dụng khóa users/request/workflow và CAS revision.
Kiểm tra lại quyền, ownership, checkpoint/adapter/audit và liên kết mẫu trong transaction.
Không cho API legacy xử lý đăng ký V2; không thay đổi guard cũ.
Idempotency key gắn actor/request/operation; fingerprint bao gồm breakdown, ghi chú và thời hạn.
Retry cùng khóa/nội dung không tạo lại quote/design/proposal/event.
Khóa cũ khác payload, quote cũ/version cũ, hoặc xác nhận lại bằng khóa mới đều bị chặn.
Các thay đổi status, quyết định, event và checkpoint commit cùng transaction.

readOfficialQuotation đối chiếu:
- số tiền/giá/quantity trong DB với commercial snapshot và event gửi gốc;
- admin, created_at UTC, note, phiên bản, mẫu và approval;
- proposal status và order_id NULL, thời gian chấp nhận;
- quyết định khách với audit, phiên bản và terminal reason.
Giá DB bị đổi mà không khớp chứng cứ sẽ không được trả như một báo giá hợp lệ.
Không dùng việc hiển thị QR hoặc trạng thái báo giá làm bằng chứng đã nhận tiền.

## Kiểm thử thực tế

Mỗi nhóm tuần tự, heap V8 256 MiB, --test-concurrency=1:
- handmadeQuotationService.test.js: 26 đạt.
- handmadeQuotationDatabase.test.js: 26 đạt, gồm 25 tình huống + 1 wrapper.
- Hồi quy create service 5D.2: 29 đạt.
- Hồi quy design service 5D.3: 20 đạt.
- Hồi quy approval service 5D.4: 16 đạt.
- Hồi quy state machine: 32 đạt.
- Hồi quy design MariaDB: 32 đạt.
- Hồi quy approval MariaDB: 24 đạt.
Tổng 205 đạt, 0 thất bại; không chạy toàn bộ regression suite, frontend build hoặc server mới.

Đã test gửi/chấp nhận/từ chối, quyền, sai mẫu/approval, noncurrent quote/version, tiền/phí/tổng, nhiều điểm rollback, retry, giá bất biến và legacy.
Expiry test dùng clock được truyền vào service: không đổi đồng hồ/timezone Windows hoặc MariaDB.
Test giá bị sửa dùng executor giả lập thay giá và tổng trong kết quả SELECT, KHÔNG UPDATE giá thật.
Test tuần tự; chưa stress test các request mạng thật đồng thời.
Chưa có API revision báo giá, nên test noncurrent quote ID/version không phải một diễn tập phát hành nhiều phiên bản trên cùng request.

Dữ liệu mới chỉ trên test:
- 5D.5: request 43,44,45; 3 quote,3 proposal,3 design,3 batch,9 options,17 event.
- Hồi quy 5D.3: request 46,47; 4 batch,12 options,11 event.
- Hồi quy 5D.4: request 48,49,50; 4 batch,12 options,15 event.
Tổng 8 request,3 báo giá/proposal/design,11 batch,33 options,43 event.
Không tạo order/payment. Tất cả hàng có trước từng nhóm ở 14 bảng nghiệp vụ/V2 được đối chiếu không đổi.
Không kết nối production; không xóa dữ liệu test/backup cũ, không chỉnh AUTO_INCREMENT sau rollback.

Unit:
node --max-old-space-size=256 --test --test-concurrency=1 backend/tests/handmadeQuotationService.test.js
Integration cần phê duyệt ghi test và tài nguyên an toàn, đặt RUN_HANDMADE_5D5_TESTS=yes riêng trong tiến trình shell:
node --max-old-space-size=256 --test --test-concurrency=1 backend/tests/handmadeQuotationDatabase.test.js
Chạy lại nhóm integration sẽ tạo dữ liệu DEMO mới.

## Còn thiếu để demo website hoàn chỉnh

5D.6 cần phê duyệt riêng: tạo một đơn từ quote_accepted, thanh toán cọc/phần còn lại và xác nhận thực nhận của admin; schema payment test cần được kiểm tra riêng.
Chưa tích hợp giao diện tạo/chọn/duyệt/báo giá và thanh tiến trình trên runtime web/auth thử nghiệm đầy đủ.
Chưa chạy website end-to-end, chưa AI thật hoặc production migration.
Ảnh hiện vẫn DEMO cố định và được ghi nhãn rõ.
Dừng sau 5D.5.

# Handmade V2 — 5D.3: mẫu DEMO, chọn và chỉnh sửa

## Phạm vi

Chỉ runtime/harness thử nghiệm với handmade_shop_test tại 127.0.0.1:13306.
Router handmadeV2TestRoutes.js vẫn CHƯA được mount vào website thật.
Không đổi customRequestRoutes/server, activation, legacy, COD/CK, .env hoặc schema.
Không gọi AI, không tạo báo giá/đơn/payment, không triển khai shop xác nhận ở bước này.
Không tạo bảng mới hoặc migration. Ba ảnh là SVG vector tự viết, có nhãn DEMO, không phải ảnh AI hoặc ảnh sản phẩm thật.

Bản router trước sửa và SHA-256 nằm tại .code-safety/phase5d3-3766e4b1.
Thư mục dự án không có Git; không reset/rollback thay đổi cũ.

## API khi router thử nghiệm được mount tại /api/custom-requests

- GET /v2/demo-assets/:name: ba ảnh DEMO chung, không chứa dữ liệu request, không cần JWT. Chỉ tên cố định trong catalog được đọc, không nhận đường dẫn tùy ý.
- POST /v2/admin/:id/demo-batches: JWT admin và users.role trong DB; body {"expectedRevision":1}. Chỉ đăng ký batch khi awaiting_samples. Dùng Idempotency-Key.
- GET /v2/:id/options: khách đọc request của mình; admin được đọc theo quyền hiện có. Trả requestId, revision, phase, progress, batch hiện hành, đúng ba options nếu có batch, selectedOptionId, feedback history.
- POST /v2/:id/options/:optionId/select: JWT customer; body {"expectedRevision":2,"batchId":"14"}. optionId lấy từ route; không nhận nhiều ID. Dùng Idempotency-Key.
- POST /v2/:id/adjustments: JWT customer; body {"expectedRevision":3,"reason":"TEST/DEMO muốn đổi sang màu xanh"}. Dùng Idempotency-Key.

Idempotency-Key: 16–100 ký tự A–Z/a–z/0–9/:/_/-.
Không chấp nhận user_id, role, workflow/checkpoint hoặc ảnh do client gửi vào thao tác ghi.
Vai trò/ownership được đối chiếu database; JWT chỉ là bước xác thực đầu tiên.
Mỗi option có id, batchId, ảnh, tiêu đề, mô tả, source=DEMO, trạng thái available/selected/not_selected.
shopConfirmed không trở thành true chỉ vì khách đã chọn mẫu.

## Lưu trữ và tái sử dụng

Tái sử dụng năm bảng V2 hiện có, state machine, read service, loader, adapter, UTC policy và guard.
handmade_proposals được kiểm tra nhưng KHÔNG ghi trong 5D.3.
handmade_ai_options chưa có cột mô tả/trạng thái: mô tả và tiêu đề bất biến được lưu trong proof.options của audit event batch; trạng thái hiển thị tính từ checkpoint hiện hành.
Không thêm cột trùng hoặc suy diễn selected_at thành lịch sử.

Batch mới:
- provider=TEST_DEMO, model=SELF_AUTHORED_SVG, is_demo=1;
- đúng 3 options, MIME image/svg+xml, URL nội bộ trong catalog;
- event AI_SAMPLES_READY theo hợp đồng state machine hiện có;
- audit/proof đánh dấu source=DEMO, ai_called=false, is_demo=true;
- actor hệ thống DEMO_5D3_WORKER do backend định nghĩa; admin kích hoạt được ghi trong requested_by.
Tên sự kiện AI_SAMPLES_READY/kind=image_generation/origin=ai là hợp đồng nội bộ cũ dùng để diễn tập. Chúng KHÔNG phải chứng nhận đã gọi AI; API và metadata luôn công khai DEMO/aiCalled=false.

Lựa chọn:
- khóa request và workflow, kiểm lại currentBatchId và option cùng request/batch;
- SELECT_SAMPLE tạo event mới và proof selection gắn event ID;
- chỉ một selected_at hiện hành; chọn lại xóa projection cũ rồi gán lựa chọn mới trong cùng transaction;
- giữ nguyên các selection/audit cũ.

Chỉnh sửa:
- ghi REQUEST_ADJUSTMENT và lý do trong audit + projection evidence.adjustments;
- kiểm chứng feedback projection khớp event trước khi trả API;
- bỏ liên kết batch/lựa chọn hiện hành, trở về awaiting_samples;
- giữ batch, ảnh, lựa chọn và event cũ trong DB;
- chặn chọn lại batch cũ; cần đăng ký batch mới.
Ở 5D.3 chỉ cho chỉnh sửa trong choosing_sample/shop_review/sample_rejected/shop_revision_requested; không tự xử lý báo giá/đơn ở giai đoạn sau.

## Transaction, retry và an toàn

Mỗi SQL ghi và lệnh transaction đều qua guard cố định host/port/database/datadir/server ID/binary version/PID/log/tmp.
Không fallback 3306/3309.
Khóa users để kiểm lại vai trò, khóa custom_requests và handmade_workflows trước quyết định.
State machine quyết định transition; UPDATE checkpoint có CAS revision.
Audit, projection lựa chọn/feedback, options và checkpoint commit cùng transaction.
event_key SHA-256 gắn actor/request/operation/idempotency key, có UNIQUE DB.
Retry cùng khóa/nội dung trả trạng thái hiện tại, không ghi lại event hoặc reset checkpoint.
Cùng khóa khác payload trả 409; revision cũ trả 409; chọn lại đúng mẫu hiện hành bằng khóa mới bị chặn no-op.
GET là các SELECT kiểm revision trước/sau, không phải transaction snapshot nguyên tử.
UTC có bằng chứng từ 5D.2 được giữ nguyên; không tự gán timezone cho yêu cầu lịch sử/fixture cũ.
Dữ liệu thiếu hoặc legacy không có đăng ký V2 bị từ chối ghi; không được tự chuyển luồng.

## Kiểm chứng thực tế

Chạy từng nhóm tuần tự, node heap 256 MiB, --test-concurrency=1:
- handmadeDesignService.test.js: 20 đạt.
- handmadeDesignDatabase.test.js: 32 đạt (31 tình huống và 1 wrapper nhóm).
- handmadeStateMachine.test.js: 32 đạt.
Tổng 84 đạt, 0 thất bại; không chạy toàn bộ regression suite hoặc frontend build.

Ba SVG được phân tích XML hợp lệ, kích thước 600x450; API phục vụ SVG trả 200 và đúng MIME.
Harness Express/JWT -> controller -> service -> SQL thật không mở HTTP listener.
Có test khách lạ/khách khác/admin giả, mẫu khác request, batch cũ, một lựa chọn hiện hành, đổi lựa chọn và feedback, retry/payload conflict, CAS revision cũ, legacy và rollback.
Hai lựa chọn dùng cùng revision được kiểm thử TUẦN TỰ: lần sau bị từ chối và DB chỉ có một lựa chọn. Chưa stress test các request mạng thực sự đồng thời.

Chỉ dữ liệu mới trong DB thử nghiệm:
- request 36 và 37 (tạo qua service 5D.2, tiêu đề/mô tả TEST/DEMO);
- thêm 4 batch, 12 options và tổng 11 event (bao gồm 2 SUBMIT_REQUEST);
- không tạo quotation/order/payment/proposal.
Mọi hàng có trước lần chạy ở 14 bảng nghiệp vụ/V2 được đối chiếu không đổi.
Khoảng trống AUTO_INCREMENT do kiểm thử rollback là bình thường, không tự sửa sequence.
Không xóa dữ liệu cũ hoặc dữ liệu thử nghiệm sau khi chạy.
Không kết nối production để đối chiếu: kết luận không tác động production dựa trên đường kết nối cố định và guard, không phải một cuộc kiểm toán DB thật.

Chạy unit riêng:
node --max-old-space-size=256 --test --test-concurrency=1 backend/tests/handmadeDesignService.test.js

Nhóm MariaDB chỉ chạy khi được phê duyệt ghi dữ liệu test, đặt RUN_HANDMADE_5D3_TESTS=yes riêng trong tiến trình shell:
node --max-old-space-size=256 --test --test-concurrency=1 backend/tests/handmadeDesignDatabase.test.js
Chạy lại sẽ tạo request/batch DEMO mới; không dùng làm smoke test chỉ đọc.

## Chưa tích hợp / AI thật

- Chưa gắn giao diện hoặc mở runtime web thử nghiệm đầy đủ; chưa có kiểm thử website end-to-end.
- Ba mẫu là bộ minh họa cố định, không thay đổi theo mô tả khách.
- Chưa có shop xác nhận, báo giá, đơn hàng hoặc thanh toán mới trong writer này.
- Handler generateAiOptions cũ có phần gọi dịch vụ/lưu ảnh có thể tham khảo, nhưng đang dùng luồng kết hợp cũ, nhận 2–3 ảnh và chưa ghi đầy đủ checkpoint/audit V2. Không bật lại nguyên handler đó.
- Khi được duyệt AI thật: cần adapter provider/worker backend, cấu hình riêng và giới hạn chi phí, lifecycle generating/failed/ready, đúng ba ảnh được xác minh và lưu thành công, metadata provider/model/source thật, retry/idempotency/revision và xử lý kết quả về muộn.
- Không giữ khóa request/database transaction trong lúc chờ API AI; kết quả cần khóa và kiểm revision lại trước publish.
- Cần kiểm chứng hình ảnh thật, timeout/thất bại/thiếu ảnh và ảnh tham khảo trong môi trường test trước khi cân nhắc kích hoạt.

Dừng sau 5D.3, chưa triển khai 5D.4.

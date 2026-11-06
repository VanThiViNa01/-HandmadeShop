# Giai đoạn 5C — schema Handmade V2 trên MariaDB thử nghiệm

Hoàn thành ngày 27/10/2026. Đích ghi duy nhất: 127.0.0.1:13306 / handmade_shop_test; datadir D:/HandmadeShop_TestMariaDB/instance_20261027_93f745bb/data. Không thay đổi 3306/3309, .env thật, controller, route, frontend, COD/CK hoặc cờ kích hoạt V2.

## Schema đã tạo

Chín bảng nền tối thiểu phục vụ loader/fixture: users, custom_requests, custom_request_images, design_samples, design_revisions, quotations, orders, order_items, payments. Đây KHÔNG phải schema đủ để trỏ toàn bộ website sang test DB: không có authentication/password, sản phẩm/giỏ hàng hoặc đủ mọi cột controller. users.id INT, các ID nghiệp vụ BIGINT, tiền DECIMAL(12,2), storage engine InnoDB. order_items.product_id NULL trong phạm vi Handmade; không tạo products. payments vẫn giữ cấu trúc legacy một payment/order, không chạy migration nhiều đợt trong 5C.

Năm bảng V2:

- handmade_workflows: đăng ký rõ version 2/origin mới, liên kết composite đúng request/customer, phase/revision và JSON checkpoint/evidence/system principals. CHECK JSON hợp lệ và các trường scalar khớp checkpoint.
- handmade_ai_batches: attempt_no, generation_key ascii_bin duy nhất, provider/model/status/thời gian/is_demo; liên kết đăng ký workflow.
- handmade_ai_options: liên kết composite đúng batch/request; số thứ tự 1..3 và UNIQUE(batch_id,option_number); URL/MIME/is_demo. selected_at chỉ là projection hiện tại.
- handmade_workflow_events: revision và event_key duy nhất; actor customer/admin được FK đối chiếu role ở users; system dùng định danh dịch vụ riêng; liên kết lựa chọn/shop quyết định theo đúng request và option; payload audit JSON.
- handmade_proposals: phiên bản báo giá, quote/design/option/order đúng request, UNIQUE quote/version/token/order; FK bắt buộc tham chiếu sự kiện SHOP_APPROVE_SAMPLE, không dùng sự kiện từ chối làm bằng chứng chấp thuận.

Các composite index bổ sung nằm trong schema nền TEST. Không suy ra rằng database thật đã có chúng hoặc cùng kiểu cột/collation, đặc biệt users.role. SQL này chỉ là migration test; runner khóa cứng môi trường test. Chưa được dùng cho production.

## File triển khai và an toàn

- migrations/test/005c_handmade_base.sql: chín bảng nền.
- migrations/test/005c_handmade_v2.sql: năm bảng V2.
- scripts/prepareHandmadeV2Test.js: backup / restore / verify-restore / base / v2; không dùng dotenv hay pool ứng dụng. Migration không dùng IF NOT EXISTS để che schema khác biệt; từ chối schema đã tồn tại hoặc dở dang. DDL không rollback nguyên tử: nếu lỗi giữ nguyên để kiểm tra, không tự DROP/repair.
- scripts/lib/handmadeTestDb.js: kết nối app test theo manifest; kiểm host, remote port, port server, database, datadir/basedir, server ID, PID/log/tmp, phiên bản trước mỗi SQL ghi/transaction. Không cho USE/DROP/TRUNCATE/repair hoặc ghi mysql.*. Không có fallback 3306/3309.
- scripts/lib/handmadeV2TestStore.js: writer fixture độc lập dùng state machine -> ghi checkpoint/audit/projection trong transaction có khóa request/workflow và CAS revision -> loader/adapter kiểm lại -> commit. Không được live API import hoặc coi đây là writer production đã sẵn sàng.
- scripts/verifyHandmadeTestInstance.js: giữ nguyên cơ chế xác minh 5B; chế độ --verify chấp nhận bảng được bổ sung, không đòi database chỉ có probe. Bản gốc được lưu có checksum tại .code-safety/phase5c-c5952a46.

## Backup và phục hồi đã kiểm chứng

Mỗi backup gồm JSON chứa SHOW CREATE TABLE và toàn bộ hàng, file SQL DDL/INSERT, SHA256 riêng. Định dạng HANDMADE_TEST_LOGICAL_BACKUP_V1; thực thi phục hồi đã kiểm chứng bằng runner với JSON, không tuyên bố file SQL đã được import bằng client riêng. Runner từ chối nếu có view/trigger/routine/event chưa được hỗ trợ; đây là backup database ứng dụng test, không phải backup tài khoản/quyền toàn instance.

Tất cả artifact tại D:/HandmadeShop_TestMariaDB/instance_20261027_93f745bb/backups/:

1. before_5c_0334678af70f.json: trước schema nền, 1 bảng/1 dòng; restore prefix r5c_666fa9_ đạt.
2. before_5c_7ecdffe51038.json: trước migration V2, đủ 11 bảng/2 dòng (9 bảng nền rỗng + probe và bản probe phục hồi); restore prefix r5c_22fa80_ đạt. SHA256: 43067ffa84fc4d0740fc0aa9baa594659a3b704b3362f145d999fe162094584d.
3. before_5c_e22fe8e593e6.json: sau kiểm thử có JSON/audit, 34 bảng/220 dòng gồm cả các bảng phục hồi giữ lại; restore prefix r5c_0c3fdc_ đạt. SHA256: 8e416c2fb5b3b64ae35a4caf466317477c947e7a616c045f84653ea7702af2a0.

Có .sha256, .sql, .sql.sha256 và .restore.json tương ứng. Mỗi lần restore dùng tên bảng/constraint tiền tố mới trong CHÍNH handmade_shop_test, FK trỏ sang đúng các bảng phục hồi. Đối chiếu checksum toàn bộ hàng, cột và liên kết FK, đồng thời xác nhận dữ liệu bảng gốc vẫn khớp backup. Không tạo database khác, không ghi đè hoặc xóa bảng gốc.

Những vấn đề công cụ phát hiện và đã sửa: CHECK constraint tự sinh có chữ hoa; mysql2 trả JSON thành object; so sánh FK phải độc lập thứ tự metadata khi một cột có nhiều FK. Đã thêm kiểm thử hồi quy cho các lỗi này. Prefix r5c_ad0450_ của lần restore dở giữ lại 7 bảng, không được tự xóa. Lần restore sau dữ liệu V2 bị dừng ở bước so sánh thứ tự FK; sau sửa được xác minh lại chỉ đọc trên chính prefix đã phục hồi, không chạy lại import.

## Fixture và kết quả

Mọi tên bắt đầu TEST_5C_, ảnh chỉ có URL /TEST_DEMO/NOT_REAL_AI/..., provider TEST_DEMO, model NOT_REAL_AI, is_demo=1. Không có file ảnh AI thật, không gọi mạng/provider; không trình bày các URL giả là hình AI thực tế. Reference cũng là URL TEST_DEMO giả lập. Actor hệ thống TEST_DEMO_WORKER là fixture dịch vụ, không phải người dùng.

Tình huống đã lưu: gửi yêu cầu, đang tạo mẫu với batch generating nhưng chưa có ảnh, đủ 3 lựa chọn giả, chọn mẫu, shop duyệt/từ chối, chọn lại giữ lịch sử, gửi báo giá chính thức và khách chấp nhận; legacy riêng không có đăng ký V2. Các lần chạy kiểm thử cũ được giữ nguyên, không tái phân loại hoặc dọn dữ liệu.

- tests/handmadeV2Database.test.js: 31 tình huống con + 1 test nhóm = 32 đạt, 0 thất bại trên MariaDB 11.5.2 thật tại cổng thử nghiệm. Có FK sai chủ/request/option, CHECK/UNIQUE, báo giá sớm, xác nhận trùng, audit giữ nguyên, lỗi trước checkpoint rollback cả event/projection, CAS cũ không ghi, loader -> adapter -> 8 bước, legacy độc lập, cờ V2 vẫn tắt và chặn migration lặp trước ghi.
- tests/handmadeV2TestTools.test.js: kiểm thử hồi quy định danh, JSON object/string, JSON tham số restore và so sánh thứ tự FK.
- Toàn bộ kiểm thử không ghi DB sau sửa cuối: 235 đạt, 0 thất bại, 3 skip. Trong đó bộ V2 được chạy riêng 32 đạt; hai bộ payment/cancellation DB cũ vẫn không bật. Các kiểm thử COD/CK và Handmade logic/UI hiện có đều đạt.
- Một lần chạy toàn bộ bao gồm V2 trước khi thêm kiểm thử thứ tự FK: 266 đạt/0 thất bại/2 skip.
- Kiểm tra cú pháp các script đã đạt. Không thay đổi frontend nên không build lại.
- Đối chiếu cuối instance 3306 PID 3528, 3309 PID 5020 và test 13306 PID 22984 vẫn chạy. Website V2 vẫn tắt; orders/payments trong DB test đều 0.
- Báo cáo cuối: evidence/phase5c-final-1793070218764.json trong root instance. Bộ fixture đạt gần nhất: evidence/handmade_v2_5c_TEST_5C_d8210e5587.json. Các báo cáo thử lỗi trước đó được giữ để truy vết, không dùng chúng thay cho kết quả đạt cuối.

## Cách kiểm tra lại và giới hạn trước 5D

Không chạy lại migration đã áp dụng. Không bật hai biến RUN_PAYMENT_DB_TESTS/RUN_CANCELLATION_DB_TESTS: các bộ cũ chưa có chốt instance/port đủ an toàn.

Chạy test không ghi DB:

    $env:RUN_HANDMADE_V2_TESTS='no'
    $env:RUN_PAYMENT_DB_TESTS='no'
    $env:RUN_CANCELLATION_DB_TESTS='no'
    node --test backend/tests/*.test.js

Chỉ khi được phép tạo thêm fixture trên DB test đã xác minh:

    $env:RUN_HANDMADE_V2_TESTS='yes'
    node --test backend/tests/handmadeV2Database.test.js

1. Writer API thực phải kiểm tra quyền backend, idempotency key, trạng thái/revision và nguồn đăng ký trong cùng transaction; helper fixture chưa phải HTTP API.
2. DB CHECK/UNIQUE không tự bảo đảm một batch ready có tối thiểu 3 ảnh, hoặc approval là quyết định HIỆN TẠI sau chọn lại; writer/state machine phải kiểm dưới khóa trước commit. Chưa kiểm thử provider thật, timeout/retry/giới hạn chi phí hoặc lưu file ảnh thật.
3. Append-only event được chặn ở helper ghi, không phải cơ chế bất biến tuyệt đối tại DB: tài khoản test vẫn có UPDATE/DELETE trên database test. Cần thiết kế quyền writer/kiểm toán riêng khi tích hợp, không tuyên bố root không thể sửa.
4. Loader gốc không tự đối chiếu event table; helper fixture kiểm audit và cột scalar riêng. Lớp đọc/ghi thực phải kiểm tra toàn bộ checkpoint/evidence/event trước công bố trạng thái.
5. Tạo đơn, migration thanh toán nhiều đợt, cọc/thu tiền và UI mới chưa nằm trong 5C. Không bật V2 ở website thật.
6. Sau schema/fixture, muốn quay về snapshot phải có kế hoạch được duyệt, không tự xóa để restore tại chỗ. Rollback transaction chỉ áp dụng DML; không thay thế khôi phục DDL. Các bảng phục hồi tiền tố hiện chỉ để diễn tập/đối soát.
7. Kiểm tra cuối ổ C chỉ còn khoảng 1.06 GiB (đầu giai đoạn 6.14 GiB), D còn 90.47 GiB. Chưa xác định nguyên nhân giảm trên C và không tự dọn hay bảo trì ngoài phạm vi. Dữ liệu/log/tmp của instance test vẫn ở D.

Đề xuất 5D: triển khai service/API V2 có chốt backend và kiểm thử trên test DB trước; tái sử dụng giao diện 3 mẫu hiện có với ảnh mock có nhãn DEMO; tách shop xác nhận mẫu trước báo giá. Việc gọi AI thật hoặc triển khai database thật phải được phê duyệt riêng. Không tự chuyển legacy, không bật V2 bằng cách chỉ tạo bảng hoặc sửa frontend.

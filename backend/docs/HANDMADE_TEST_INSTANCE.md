# Giai đoạn 5B — MariaDB thử nghiệm độc lập

Đã chuẩn bị trên máy ngày 27/10/2026. Không thay đổi dữ liệu, cấu hình hoặc dịch vụ của instance 3306/3309. Không tạo bản sao website.

## Danh tính instance

- Root: D:/HandmadeShop_TestMariaDB/instance_20261027_93f745bb
- Binary: runtime/bin/mysqld.exe, MariaDB 11.5.2.
- Host/cổng: 127.0.0.1:13306, server_id 513306.
- Datadir: data/ trong root trên; PID: run/mariadb.pid; log: logs/mariadb-error.log; tmp: tmp/.
- Cấu hình: config/my.ini. Tiến trình chạy trực tiếp, cửa sổ ẩn, KHÔNG đăng ký Windows service và không tự chạy khi Windows khởi động.
- Database: handmade_shop_test. Tài khoản ứng dụng: handmade_test@127.0.0.1, chỉ có quyền trên database thử nghiệm; không có quyền quản trị toàn server.
- Chỉ sao chép 134 file binary/lib/share của bộ công cụ sẵn có, kiểm SHA256 đầy đủ; không sao chép bin/my.ini, log, data, data_old hoặc backup XAMPP. Hệ thống mysql của instance mới được mysql_install_db.exe khởi tạo mới. Không tải/cài phần mềm hệ thống.

## Cấu hình ứng dụng

backend/src/config/database.js hỗ trợ DB_PORT, mặc định 3306 khi không đặt hoặc để trống. Giá trị ngoài khoảng 1–65535 hoặc không phải số nguyên bị từ chối, không tự rơi về 3306 khi cấu hình sai.

- Không thay đổi backend/.env hiện tại.
- Template không có mật khẩu thật: backend/.env.test.example.
- File env thử nghiệm thực tế: D:/HandmadeShop_TestMariaDB/instance_20261027_93f745bb/config/backend.test.env. Chỉ chứa tài khoản/mật khẩu ngẫu nhiên của instance thử nghiệm và HANDMADE_V2_ENABLED=false.
- Thông tin quản trị thử nghiệm nằm tại config/test-credentials.private.json trong instance, không đưa lên Git hoặc chụp/chia sẻ nội dung.
- Đã dùng Node --env-file với đường dẫn tuyệt đối để thử pool backend thật bằng SELECT. Không khởi động backend/frontend thứ hai và không đổi website sang test DB.

## Xác minh và ghi thử an toàn

Script độc lập backend/scripts/verifyHandmadeTestInstance.js không đọc dotenv hoặc pool ứng dụng. Chỉ chấp nhận đường dẫn instance D riêng. Trước mỗi SQL ghi, kể cả START TRANSACTION/COMMIT/ROLLBACK, nó kiểm tra remote port, @@port, @@datadir, @@basedir, @@server_id, @@bind_address, @@pid_file, @@tmpdir, @@log_error, VERSION(), DATABASE() và PID đã lưu.

Khi tạo database/tài khoản, kết nối quản trị cố ý chưa chọn database (DATABASE() = NULL); tên đích đã khóa cứng handmade_shop_test và xác minh chưa tồn tại. Sau đó mọi ghi dữ liệu chỉ dùng kết nối ứng dụng đã chọn handmade_shop_test. Không bao giờ dùng handmade_shop làm fallback.

Chỉ khởi tạo một lần bằng --provision. Chế độ này từ chối database/tài khoản đã tồn tại; không ghi đè, không xóa, không tự sửa.

Kiểm tra lại chỉ đọc SQL, có tạo file bằng chứng mới riêng:

    node backend/scripts/verifyHandmadeTestInstance.js --verify --instance-root D:\HandmadeShop_TestMariaDB\instance_20261027_93f745bb

Bằng chứng trong evidence/: runtime-checksums.json, provision-result.json, verify-result.json và các kết quả kiểm tra về sau có hậu tố ngẫu nhiên, không ghi đè bản cũ.

Kết quả thực tế: tạo phase5b_probe ENGINE=InnoDB; commit một dòng giả lập 150000.00; transaction khác thêm dòng và sửa tiền, rồi rollback. Trong transaction đã đọc thấy thay đổi, sau rollback chỉ còn dòng đã commit, giá trị trở về 150000.00. Kết nối mới đọc lại đúng kết quả. Đây không phải đơn hàng hoặc payment.

## Tình trạng và giới hạn

- Đang để instance thử nghiệm chạy tại 13306 để phục vụ bước tiếp theo. Nếu Windows khởi động lại, instance này không tự chạy; trước khi khởi chạy lại phải kiểm tra port/PID và dùng đúng runtime + --defaults-file tuyệt đối ở trên. Không dùng XAMPP Control Panel để điều khiển instance thử nghiệm.
- Bản kiểm tra cuối: instance nguồn 3306 PID 3528 và 3309 PID 5020 vẫn chạy; test PID 22984. PID có thể đổi sau lần khởi động khác, cần xác minh lại.
- Instance mới khoảng 258.5 MiB; C còn 6.17 GiB, D còn 90.48 GiB lúc kiểm tra.
- Error log mới: 0 dòng ERROR, 2 cảnh báo skip-name-resolve đối với tài khoản hostname/proxy mặc định do bootstrap tạo. Đăng nhập root và tài khoản ứng dụng thử nghiệm đều thành công; chưa sửa/xóa tài khoản mặc định.
- Chưa có bảng nghiệp vụ users/custom_requests/orders/payments hay schema V2; chỉ có bảng probe. Chưa kiểm thử migration Handmade V2 hoặc luồng nghiệp vụ trên MariaDB này.
- Hai bộ integration test database cũ chưa được bật: chúng chưa có chốt port/datadir tương đương và có đường kết nối mặc định 3306. KHÔNG bật RUN_PAYMENT_DB_TESTS/RUN_CANCELLATION_DB_TESTS trước khi sửa chốt và kiểm tra lại trong giai đoạn được phê duyệt.

## Điều kiện trước migration V2

1. Phê duyệt riêng việc khởi tạo schema nền + migration V2 trên handmade_shop_test: danh mục bảng/cột/FK/unique index, đăng ký workflow và lịch sử sự kiện.
2. Chuẩn bị fixture hoàn toàn giả lập, bao gồm legacy và V2, không sao chép dữ liệu khách hàng/đơn/payment thật.
3. Bổ sung chốt danh tính instance/database cho script migration và integration tests; không chỉ dựa vào .env hoặc DB_PORT.
4. Kiểm tra các thao tác DDL có thể implicit commit; rollback transaction không thay thế backup/khôi phục schema.
5. Sao lưu database test trước migration và định nghĩa cách đối chiếu/khôi phục; không xóa dữ liệu/bản sao cũ.
6. Handmade V2 trên website thật tiếp tục tắt. Không chạy migration hoặc bảo trì instance nguồn.

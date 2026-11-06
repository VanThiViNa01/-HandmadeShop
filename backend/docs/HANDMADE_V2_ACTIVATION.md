# Giai đoạn 5A: chốt kích hoạt Handmade V2

- Mặc định tắt. Chỉ backend đọc HANDMADE_V2_ENABLED với giá trị chính xác true. Không thêm hoặc bật cờ trong .env.
- Việc có ba bảng AI/proposal không kích hoạt workflow. Yêu cầu mới qua API hiện tại vẫn là legacy.
- Nguồn đăng ký được kiểm tra là handmade_workflows (thiết kế giai đoạn 4), chỉ đọc nếu metadata có bảng/cột phù hợp. Không tạo bảng, không backfill.
- Đăng ký phải khớp request/customer/version=2/origin=new_ai_request, phase/revision phải khớp checkpoint. Loader và adapter xác minh liên kết và chứng cứ đầy đủ trước khi trả mode=v2. Không xuất snapshot nội bộ qua API.
- Đọc đăng ký ngay cả khi cờ tắt. Yêu cầu thuộc V2 không được rơi về API ghi legacy. Dữ liệu mâu thuẫn, thiếu nguồn hoặc dấu workflow_version không được chứng minh trả needs_review và khóa ghi.
- Không dùng accepted/design_approved/quotation_confirmed/converted_to_order để gán V2. Thiết kế, báo giá, đơn hàng cũ không có đăng ký V2 vẫn theo legacy.
- Bản ghi AI/proposal kết hợp trước đây nhưng không có đăng ký chuẩn: cần kiểm tra, không tự chuyển đổi. API đọc lịch sử hiện có không bị xóa; cần đối soát để quyết định đường tiếp tục phù hợp.

## Chưa phát hành API ghi V2

Cờ bật là điều kiện cần, chưa đủ. Năm handler kết hợp cũ không có bước shop xác nhận độc lập và chưa cập nhật checkpoint/event đúng hợp đồng V2. Chúng luôn trả 503, có chốt trước upload và bên trong controller. Không mở lại chúng chỉ bằng cờ. Kể cả đăng ký hợp lệ và cờ true, ready/writes_enabled/ai_enabled vẫn false cho đến khi được phê duyệt và triển khai writer V2 đúng quy tắc.

GET workflow trả mode/legacy_allowed/message. Frontend chỉ hiện điều khiển legacy khi backend cho phép rõ ràng; không suy luận từ trạng thái hoặc bảng. Backend vẫn kiểm tra riêng mọi API ghi.

## Giới hạn và điều kiện cho 5B

- Không chạy thử trên MariaDB thật; chỉ fake executor và kiểm thử logic/route/build.
- Phân loại bằng nhiều SELECT chưa phải snapshot nguyên tử. Trong 5A không có API tạo đăng ký/chuyển phiên bản, không có thao tác chuyển đổi tự động. Trước khi mở writer/đăng ký ở 5B phải khóa request và đọc lại chốt trong cùng transaction với thao tác ghi, dùng revision/CAS và kiểm tra chủ thể từ backend. Không để tác vụ ngoài tự tạo đăng ký khi website đang ghi legacy.
- Không đoán múi giờ SQL. Nguồn có thời gian không đủ rõ hoặc bằng chứng không nhất quán bị khóa để kiểm tra.
- Các handler chat legacy cũng có thể đổi accepted thành discussing, nên POST chat bị chặn với V2/cần kiểm tra; GET lịch sử vẫn hoạt động. Yêu cầu legacy rõ ràng vẫn chat/hủy/cập nhật bình thường theo điều kiện cũ.
- Đơn thường COD/CK, thanh toán admin và dữ liệu lịch sử không thay đổi. Schema thanh toán Handmade vẫn cần giai đoạn riêng đã được phê duyệt.
- Kiểm thử thuật toán handler cũ có stub chốt để giữ kiểm chứng hồi quy; handmadeActivation.test.js dùng chốt thật để kiểm chứng các handler bị khóa trong vận hành.

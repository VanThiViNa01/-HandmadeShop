import axios from 'axios'
// Deliberately independent of production api.js/.env/localStorage tokens.
export const TOKEN_KEY = 'lnm.handmade.demo.token'
export const demoApi = axios.create({ baseURL: '/api', timeout: 15000, headers: { 'Content-Type': 'application/json' } })
demoApi.interceptors.request.use(config => {
  const token = sessionStorage.getItem(TOKEN_KEY)
  if (token) config.headers.Authorization = 'Bearer ' + token
  return config
})
export const money = value => {
  if (typeof value !== 'string' || !/^\d+(\.\d{1,2})?$/.test(value)) return '—'
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole).toLocaleString('vi-VN') + ',' + fraction.padEnd(2, '0') + ' đ'
}
const messages = {
  STALE_REVISION: 'Yêu cầu đã thay đổi. Hãy tải lại trước khi thao tác.',
  STALE_BATCH: 'Lượt mẫu này không còn hiện hành. Hãy tải lại.',
  STALE_SELECTION: 'Khách đã chọn lại mẫu. Hãy kiểm tra lượt chọn mới.',
  STALE_SAMPLE: 'Mẫu đang xem không còn là mẫu khách đã chọn.',
  STALE_APPROVAL: 'Mẫu hoặc xác nhận shop đã thay đổi. Hãy tải lại.',
  STALE_QUOTATION: 'Báo giá đã được xử lý hoặc không còn hiện hành.',
  QUOTATION_EXPIRED: 'Báo giá đã hết hiệu lực; không thể chấp nhận.',
  IDEMPOTENCY_CONFLICT: 'Nội dung không khớp lần gửi trước. Hãy đọc lại trạng thái.',
  INVALID_MONEY: 'Nhập tiền dạng số, tối đa hai chữ số thập phân; phải nhập cả phí bằng 0.',
  MONEY_OVERFLOW: 'Số tiền vượt giới hạn cho phép.',
  INVALID_PRICE: 'Đơn giá hoặc số lượng chưa hợp lệ.',
  ADDITIONAL_COST_NOTE_REQUIRED: 'Cần giải thích phụ phí mỗi sản phẩm.',
  FORBIDDEN: 'Tài khoản không có quyền thực hiện thao tác này.',
  DATA_REQUIRES_REVIEW: 'Dữ liệu cần kiểm tra. Các thao tác V2 đã khóa.',
}
export const errorText = error => messages[error.response?.data?.code] || error.response?.data?.message || 'Chưa nhận được phản hồi. Không tự gửi lại; hãy dùng nút thử lại cùng yêu cầu.'

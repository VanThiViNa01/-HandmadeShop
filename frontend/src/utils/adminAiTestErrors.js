export const ADMIN_AI_TEST_API = '/admin/ai-image-tests'

export function getAdminAiTestErrorMessage(error, stage = 'preparing') {
  const status = error?.response?.status
  const body = error?.response?.data
  const code = typeof body?.code === 'string' ? body.code : ''
  const message = typeof body?.message === 'string' ? body.message : ''

  if (code === 'AI_ADMIN_TEST_DISABLED') {
    return message || 'Chế độ thử nghiệm AI đang tắt trên backend.'
  }
  if (code.startsWith('AI_PROVIDER_')) {
    return message || 'Cloudflare Workers AI gặp lỗi khi tạo ảnh. Kiểm tra log backend trước khi thử lại.'
  }
  if (code === 'AI_TEST_IMAGE_NOT_FOUND') {
    return stage === 'loading-images'
      ? 'Backend đã nhận kết quả tạo ảnh nhưng không tìm thấy ảnh xem trước. Lượt gọi Cloudflare có thể đã phát sinh chi phí; hãy kiểm tra trạng thái lượt thử trước khi tạo lại.'
      : message || 'Không tìm thấy ảnh xem trước thử nghiệm.'
  }
  if (status === 404 && !code) {
    if (stage === 'submitting') {
      return 'API nội bộ trả HTTP 404 cho đường dẫn tạo ảnh. Request chưa tới controller thử nghiệm; chưa có bằng chứng Cloudflare đã nhận inference. Kiểm tra backend đang chạy bản mới và VITE_API_URL.'
    }
    if (stage === 'loading-images') {
      return 'API nội bộ trả HTTP 404 khi tải ảnh xem trước. Yêu cầu tạo có thể đã được Cloudflare xử lý và phát sinh chi phí; không gửi lại trước khi kiểm tra log hoặc sổ lượt thử.'
    }
    return 'Không tìm thấy API thử nghiệm trên backend (HTTP 404). Kiểm tra backend đã khởi động lại và VITE_API_URL trỏ đúng máy chủ.'
  }
  if (status === 401 || status === 403) {
    return message || 'Phiên đăng nhập không có quyền truy cập công cụ thử nghiệm admin.'
  }
  if (status === 429) {
    return message || 'Đã chạm giới hạn lượt thử hoặc giới hạn của dịch vụ. Kiểm tra trạng thái trước khi thử lại.'
  }
  if (!error?.isAxiosError && !error?.request) {
    return error?.message || 'Không xử lý được kết quả thử nghiệm.'
  }
  if (!error?.response) {
    return 'Không kết nối được backend thử nghiệm. Kiểm tra backend đang chạy và VITE_API_URL.'
  }
  return message || `Backend trả lỗi HTTP ${status || 'không xác định'} khi xử lý lượt thử.`
}

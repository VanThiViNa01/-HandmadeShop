const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OTP_RE = /^\d{6}$/;

function createPasswordResetController({ service, logger = console }) {
    const requestAcceptedMessage = 'Yêu cầu đã được tiếp nhận. Nếu email thuộc tài khoản khách hàng, mã xác minh sẽ được gửi; nếu chưa nhận được email sau ít phút, bạn có thể thử gửi lại.';
    const respondError = (res, error) => {
        const status = Number.isInteger(error?.status) ? error.status : 503;
        if (status >= 500) logger.error('Password reset operation failed:', error?.code || 'RESET_SERVICE_ERROR');
        const messages = {
            MAIL_NOT_CONFIGURED: 'Chức năng khôi phục mật khẩu chưa được cấu hình gửi email.',
            MAIL_DELIVERY_FAILED: 'Chưa gửi được email lúc này. Vui lòng thử lại sau.',
            RESET_SERVICE_UNAVAILABLE: 'Chức năng khôi phục mật khẩu hiện chưa sẵn sàng.',
            OTP_RESEND_TOO_SOON: 'Vui lòng chờ trước khi yêu cầu gửi mã mới.',
            OTP_RATE_LIMITED: 'Bạn đã yêu cầu mã quá nhiều lần. Vui lòng thử lại sau.',
            OTP_INVALID_OR_EXPIRED: 'Mã OTP không đúng, đã hết hạn hoặc đã được sử dụng.',
            RESET_PROOF_INVALID_OR_EXPIRED: 'Phiên đặt lại mật khẩu không hợp lệ hoặc đã hết hạn.',
        };
        return res.status(status).json({ success: false, code: error?.code || 'RESET_SERVICE_ERROR', message: messages[error?.code] || 'Không thể xử lý yêu cầu lúc này.' });
    };

    const requestOtp = async (req, res) => {
        const email = req.body?.email;
        if (typeof email !== 'string' || email.length > 150 || !EMAIL_RE.test(email.trim())) {
            return res.status(400).json({ success: false, message: 'Vui lòng nhập email hợp lệ.' });
        }
        try {
            await service.requestOtp(email);
            // Accepted means queued/processed; the response never claims that delivery succeeded.
            return res.status(202).json({ success: true, message: requestAcceptedMessage });
        } catch (error) {
            // A recipient-specific SMTP failure must not reveal whether an account exists.
            if (error?.code === 'MAIL_DELIVERY_FAILED') {
                logger.error('Password reset email delivery failed.');
                return res.status(202).json({ success: true, message: requestAcceptedMessage });
            }
            return respondError(res, error);
        }
    };

    const verifyOtp = async (req, res) => {
        const { email, otp } = req.body || {};
        if (typeof email !== 'string' || email.length > 150 || !EMAIL_RE.test(email.trim()) || typeof otp !== 'string' || !OTP_RE.test(otp)) {
            return res.status(400).json({ success: false, message: 'Email hoặc mã OTP không hợp lệ.' });
        }
        try {
            const { resetToken } = await service.verifyOtp(email, otp);
            return res.json({ success: true, resetToken, message: 'Email đã được xác minh. Bạn có thể đặt mật khẩu mới.' });
        } catch (error) {
            return respondError(res, error);
        }
    };

    const resetPassword = async (req, res) => {
        const { email, resetToken, newPassword } = req.body || {};
        if (typeof email !== 'string' || email.length > 150 || !EMAIL_RE.test(email.trim())) {
            return res.status(400).json({ success: false, message: 'Vui lòng nhập email hợp lệ.' });
        }
        if (typeof resetToken !== 'string' || resetToken.length < 32 || resetToken.length > 128) {
            return res.status(400).json({ success: false, message: 'Phiên xác minh không hợp lệ. Vui lòng xác minh OTP lại.' });
        }
        if (typeof newPassword !== 'string' || Buffer.byteLength(newPassword, 'utf8') < 8 || Buffer.byteLength(newPassword, 'utf8') > 72) {
            return res.status(400).json({ success: false, message: 'Mật khẩu mới cần có ít nhất 8 byte và không vượt quá giới hạn an toàn.' });
        }
        try {
            await service.resetPassword(email, resetToken, newPassword);
            return res.json({ success: true, message: 'Mật khẩu đã được đặt lại. Vui lòng đăng nhập bằng mật khẩu mới.' });
        } catch (error) {
            return respondError(res, error);
        }
    };

    return { requestOtp, verifyOtp, resetPassword };
}

module.exports = { createPasswordResetController };

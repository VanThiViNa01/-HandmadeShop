const crypto = require('node:crypto');

class PasswordResetError extends Error {
    constructor(code, status = 400) {
        super(code);
        this.name = 'PasswordResetError';
        this.code = code;
        this.status = status;
    }
}

const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const tokenHash = (secret, purpose, salt, value) => crypto
    .createHmac('sha256', secret)
    .update(`${purpose}:${salt}:${value}`)
    .digest('hex');
const equalHex = (left, right) => {
    if (typeof left !== 'string' || typeof right !== 'string' || !/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) return false;
    return crypto.timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
};

function createPasswordResetService({ db, mailer, env = process.env, randomInt = crypto.randomInt, randomBytes = crypto.randomBytes, hashPassword }) {
    if (!db || typeof db.getConnection !== 'function') throw new TypeError('db pool is required');

    const requireSecret = () => {
        if (typeof env.PASSWORD_RESET_SECRET !== 'string' || env.PASSWORD_RESET_SECRET.length < 32) {
            throw new PasswordResetError('RESET_SERVICE_UNAVAILABLE', 503);
        }
        return env.PASSWORD_RESET_SECRET;
    };

    const requestOtp = async (inputEmail) => {
        if (!mailer || typeof mailer.sendMail !== 'function') throw new PasswordResetError('MAIL_NOT_CONFIGURED', 503);
        const email = inputEmail.trim().toLowerCase();
        const emailDigest = digest(email);
        const secret = requireSecret();
        const otp = String(randomInt(0, 1_000_000)).padStart(6, '0');
        const salt = randomBytes(16).toString('hex');
        const otpDigest = tokenHash(secret, 'password-reset-otp', salt, otp);
        let connection;
        let destination = null;
        try {
            connection = await db.getConnection();
            await connection.beginTransaction();
            await connection.execute(
                'DELETE FROM password_reset_challenges WHERE updated_at < UTC_TIMESTAMP(3) - INTERVAL 24 HOUR'
            );
            const [users] = await connection.execute(
                "SELECT id, email FROM users WHERE email = ? AND role = 'customer' LIMIT 1",
                [email]
            );
            const customer = users[0] || null;

            // One challenge row per normalized email also applies the same cooldown to unknown addresses.
            await connection.execute(
                `INSERT INTO password_reset_challenges
                    (email_digest, user_id, otp_salt, otp_hash, failed_attempts, window_started_at,
                     requests_in_window, resend_after, expires_at, reset_token_hash,
                     reset_token_expires_at, verified_at, consumed_at, updated_at)
                 VALUES (?, NULL, ?, ?, 0, UTC_TIMESTAMP(3), 0, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3),
                         NULL, NULL, NULL, NULL, UTC_TIMESTAMP(3))
                 ON DUPLICATE KEY UPDATE email_digest = VALUES(email_digest)`,
                [emailDigest, salt, otpDigest]
            );
            const [rows] = await connection.execute(
                `SELECT user_id, otp_hash, otp_salt, failed_attempts, requests_in_window,
                        (window_started_at <= UTC_TIMESTAMP(3) - INTERVAL 1 HOUR) AS window_expired,
                        (resend_after > UTC_TIMESTAMP(3)) AS in_cooldown
                 FROM password_reset_challenges WHERE email_digest = ? FOR UPDATE`,
                [emailDigest]
            );
            const challenge = rows[0];
            if (!challenge) throw new PasswordResetError('RESET_SERVICE_UNAVAILABLE', 503);
            if (Number(challenge.requests_in_window) > 0 && Number(challenge.in_cooldown)) {
                throw new PasswordResetError('OTP_RESEND_TOO_SOON', 429);
            }
            if (!Number(challenge.window_expired) && Number(challenge.requests_in_window) >= 5) {
                throw new PasswordResetError('OTP_RATE_LIMITED', 429);
            }

            const nextRequestCount = Number(challenge.window_expired) ? 1 : Number(challenge.requests_in_window) + 1;
            await connection.execute(
                `UPDATE password_reset_challenges
                 SET user_id = ?, otp_salt = ?, otp_hash = ?, failed_attempts = 0,
                     window_started_at = IF(? = 1, UTC_TIMESTAMP(3), window_started_at),
                     requests_in_window = ?, resend_after = UTC_TIMESTAMP(3) + INTERVAL 60 SECOND,
                     expires_at = UTC_TIMESTAMP(3) + INTERVAL 5 MINUTE,
                     reset_token_hash = NULL, reset_token_expires_at = NULL,
                     verified_at = NULL, consumed_at = NULL, updated_at = UTC_TIMESTAMP(3)
                 WHERE email_digest = ?`,
                [customer?.id ?? null, salt, otpDigest, Number(challenge.window_expired), nextRequestCount, emailDigest]
            );
            await connection.commit();
            if (customer) destination = customer.email;
        } catch (error) {
            if (connection) await connection.rollback().catch(() => {});
            throw error;
        } finally {
            connection?.release();
        }

        if (!destination) return { accepted: true };
        try {
            await mailer.sendMail({
                to: destination,
                subject: 'Mã xác minh đặt lại mật khẩu – Len Nhà Mình',
                text: `Mã xác minh của bạn là ${otp}. Mã có hiệu lực trong 5 phút và chỉ dùng một lần. Nếu bạn không yêu cầu đặt lại mật khẩu, hãy bỏ qua email này.`,
            });
        } catch (error) {
            // Never log the address or code. Invalidate the challenge if delivery did not complete.
            await db.execute(
                'UPDATE password_reset_challenges SET consumed_at = UTC_TIMESTAMP(3), updated_at = UTC_TIMESTAMP(3) WHERE email_digest = ? AND otp_hash = ?',
                [emailDigest, otpDigest]
            ).catch(() => {});
            throw new PasswordResetError('MAIL_DELIVERY_FAILED', 503);
        }
        return { accepted: true };
    };

    const verifyOtp = async (inputEmail, inputOtp) => {
        const emailDigest = digest(inputEmail.trim().toLowerCase());
        const secret = requireSecret();
        const connection = await db.getConnection();
        try {
            await connection.beginTransaction();
            const [rows] = await connection.execute(
                `SELECT user_id, otp_salt, otp_hash, failed_attempts, consumed_at,
                        (expires_at <= UTC_TIMESTAMP(3)) AS is_expired
                 FROM password_reset_challenges WHERE email_digest = ? FOR UPDATE`,
                [emailDigest]
            );
            const challenge = rows[0];
            if (!challenge || !challenge.user_id || challenge.consumed_at || Number(challenge.is_expired)
                || Number(challenge.failed_attempts) >= 5) {
                throw new PasswordResetError('OTP_INVALID_OR_EXPIRED');
            }
            const providedHash = tokenHash(secret, 'password-reset-otp', challenge.otp_salt, inputOtp);
            if (!equalHex(providedHash, challenge.otp_hash)) {
                const nextFailedAttempts = Number(challenge.failed_attempts) + 1;
                await connection.execute(
                    `UPDATE password_reset_challenges
                     SET failed_attempts = ?,
                         consumed_at = CASE WHEN ? >= 5 THEN UTC_TIMESTAMP(3) ELSE consumed_at END,
                         updated_at = UTC_TIMESTAMP(3) WHERE email_digest = ?`,
                    [nextFailedAttempts, nextFailedAttempts, emailDigest]
                );
                await connection.commit();
                throw new PasswordResetError('OTP_INVALID_OR_EXPIRED');
            }
            const resetToken = randomBytes(32).toString('base64url');
            const resetSalt = randomBytes(16).toString('hex');
            const resetHash = tokenHash(secret, 'password-reset-ticket', resetSalt, resetToken);
            await connection.execute(
                `UPDATE password_reset_challenges
                 SET consumed_at = UTC_TIMESTAMP(3), verified_at = UTC_TIMESTAMP(3),
                     reset_token_salt = ?, reset_token_hash = ?,
                     reset_token_expires_at = UTC_TIMESTAMP(3) + INTERVAL 10 MINUTE,
                     updated_at = UTC_TIMESTAMP(3) WHERE email_digest = ?`,
                [resetSalt, resetHash, emailDigest]
            );
            await connection.commit();
            return { resetToken };
        } catch (error) {
            await connection.rollback().catch(() => {});
            throw error;
        } finally {
            connection.release();
        }
    };

    const resetPassword = async (inputEmail, resetToken, newPassword) => {
        if (typeof hashPassword !== 'function') throw new PasswordResetError('RESET_SERVICE_UNAVAILABLE', 503);
        const emailDigest = digest(inputEmail.trim().toLowerCase());
        const secret = requireSecret();
        const passwordHash = await hashPassword(newPassword);
        const connection = await db.getConnection();
        try {
            await connection.beginTransaction();
            const [rows] = await connection.execute(
                `SELECT user_id, reset_token_salt, reset_token_hash, consumed_at,
                        (reset_token_expires_at IS NULL OR reset_token_expires_at <= UTC_TIMESTAMP(3)) AS is_expired
                 FROM password_reset_challenges WHERE email_digest = ? FOR UPDATE`,
                [emailDigest]
            );
            const challenge = rows[0];
            const suppliedHash = challenge?.reset_token_salt
                ? tokenHash(secret, 'password-reset-ticket', challenge.reset_token_salt, resetToken)
                : null;
            if (!challenge || !challenge.user_id || !challenge.consumed_at || Number(challenge.is_expired)
                || !equalHex(suppliedHash, challenge.reset_token_hash)) {
                throw new PasswordResetError('RESET_PROOF_INVALID_OR_EXPIRED');
            }
            const [updated] = await connection.execute(
                "UPDATE users SET password = ? WHERE id = ? AND role = 'customer'",
                [passwordHash, challenge.user_id]
            );
            if (updated.affectedRows !== 1) throw new PasswordResetError('RESET_PROOF_INVALID_OR_EXPIRED');
            await connection.execute(
                `UPDATE password_reset_challenges
                 SET reset_token_hash = NULL, reset_token_salt = NULL, reset_token_expires_at = NULL,
                     updated_at = UTC_TIMESTAMP(3) WHERE email_digest = ?`,
                [emailDigest]
            );
            await connection.commit();
            return { reset: true };
        } catch (error) {
            await connection.rollback().catch(() => {});
            throw error;
        } finally {
            connection.release();
        }
    };

    return { requestOtp, verifyOtp, resetPassword };
}

module.exports = { createPasswordResetService, PasswordResetError };

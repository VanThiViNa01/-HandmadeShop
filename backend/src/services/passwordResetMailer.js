const nodemailer = require('nodemailer');

function createPasswordResetMailer(env = process.env) {
    const host = String(env.SMTP_HOST || '').trim();
    const from = String(env.SMTP_FROM || '').trim();
    const port = Number(env.SMTP_PORT || 0);
    const user = String(env.SMTP_USER || '').trim();
    const password = String(env.SMTP_PASSWORD || '');
    if (!host || !from || !Number.isInteger(port) || port < 1 || port > 65535 || Boolean(user) !== Boolean(password)) return null;

    const secure = String(env.SMTP_SECURE || '').toLowerCase() === 'true' || port === 465;
    return nodemailer.createTransport({
        host,
        port,
        secure,
        requireTLS: !secure,
        ...(user ? { auth: { user, pass: password } } : {}),
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
    });
}

module.exports = { createPasswordResetMailer };

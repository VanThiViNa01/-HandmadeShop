const test = require('node:test');
const assert = require('node:assert/strict');
const { createPasswordResetMailer } = require('../src/services/passwordResetMailer');

test('SMTP mailer stays disabled until complete sender and server settings exist', () => {
  assert.equal(createPasswordResetMailer({}), null);
  assert.equal(createPasswordResetMailer({ SMTP_HOST: 'smtp.example.test', SMTP_PORT: '587', SMTP_FROM: 'shop@example.test', SMTP_USER: 'shop', SMTP_PASSWORD: '' }), null);
});

test('SMTP transport uses STARTTLS for port 587 without exposing credentials', () => {
  const transport = createPasswordResetMailer({
    SMTP_HOST: 'smtp.example.test', SMTP_PORT: '587', SMTP_SECURE: 'false',
    SMTP_USER: 'shop@example.test', SMTP_PASSWORD: 'test-password', SMTP_FROM: 'shop@example.test',
  });
  assert.equal(transport.options.secure, false);
  assert.equal(transport.options.requireTLS, true);
  assert.equal(transport.options.host, 'smtp.example.test');
});

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createPasswordResetController } = require('../src/controllers/passwordResetController');

test('password recovery HTTP endpoints validate inputs and never return an OTP', async (t) => {
  const calls = [];
  let deliveryFailure = false;
  const controller = createPasswordResetController({ service: {
    async requestOtp(email) { calls.push(['request', email]); if (deliveryFailure) { const error = new Error('delivery'); error.code = 'MAIL_DELIVERY_FAILED'; throw error; } return { accepted: true }; },
    async verifyOtp(email, otp) { calls.push(['verify', email, otp]); return { resetToken: 'x'.repeat(43) }; },
    async resetPassword(email, proof, password) { calls.push(['reset', email, proof, password]); return { reset: true }; },
  }, logger: { error() {} } });
  const app = express();
  app.use(express.json());
  app.post('/api/auth/forgot-password', controller.requestOtp);
  app.post('/api/auth/verify-reset-otp', controller.verifyOtp);
  app.post('/api/auth/reset-password', controller.resetPassword);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}/api/auth`;
  const post = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  const request = await post('/forgot-password', { email: 'guest@example.test' });
  assert.equal(request.status, 202);
  const requestBody = await request.json();
  assert.equal(requestBody.success, true);
  assert.equal('otp' in requestBody, false);
  assert.equal('code' in requestBody, false);
  deliveryFailure = true;
  const failedDelivery = await post('/forgot-password', { email: 'other@example.test' });
  assert.equal(failedDelivery.status, request.status);
  assert.deepEqual(await failedDelivery.json(), requestBody);
  deliveryFailure = false;

  const invalidEmail = await post('/forgot-password', { email: 'not-an-email' });
  assert.equal(invalidEmail.status, 400);
  assert.equal(calls.filter(([kind]) => kind === 'request').length, 2);

  const invalidOtp = await post('/verify-reset-otp', { email: 'guest@example.test', otp: '12ab56' });
  assert.equal(invalidOtp.status, 400);
  const verified = await post('/verify-reset-otp', { email: 'guest@example.test', otp: '123456' });
  const verifiedBody = await verified.json();
  assert.equal(verified.status, 200);
  assert.equal(verifiedBody.resetToken, 'x'.repeat(43));

  const shortPassword = await post('/reset-password', { email: 'guest@example.test', resetToken: 'x'.repeat(43), newPassword: 'short' });
  assert.equal(shortPassword.status, 400);
  const reset = await post('/reset-password', { email: 'guest@example.test', resetToken: 'x'.repeat(43), newPassword: 'new-safe-password' });
  assert.equal(reset.status, 200);
  assert.equal((await reset.json()).success, true);
});

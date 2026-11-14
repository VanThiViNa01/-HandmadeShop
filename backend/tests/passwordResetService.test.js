const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createPasswordResetService, PasswordResetError } = require('../src/services/passwordResetService');

const hmac = (secret, purpose, salt, value) => crypto.createHmac('sha256', secret).update(`${purpose}:${salt}:${value}`).digest('hex');

function fakeDb({ customer = { id: 7, email: 'customer@example.test', role: 'customer' }, expired = false, cooldown = false, requestCount = 0 } = {}) {
  const state = { customer, challenge: null, expired, cooldown, password: 'old-hash', sent: [], queries: [] };
  if (cooldown || requestCount > 0) state.challenge = {
    email_digest: crypto.createHash('sha256').update('customer@example.test').digest('hex'),
    user_id: 7, otp_salt: '0'.repeat(32), otp_hash: '0'.repeat(64), failed_attempts: 0,
    requests_in_window: cooldown ? 1 : requestCount, consumed_at: null, reset_token_hash: null,
  };
  const conn = {
    async beginTransaction() {}, async commit() {}, async rollback() {}, release() {},
    async execute(sql, params = []) {
      state.queries.push(sql);
      if (sql.includes('SELECT id, email FROM users')) return [[state.customer && params[0] === state.customer.email ? state.customer : null].filter(Boolean)];
      if (sql.includes('INSERT INTO password_reset_challenges')) {
        if (!state.challenge) state.challenge = { email_digest: params[0], user_id: null, otp_salt: params[1], otp_hash: params[2], failed_attempts: 0, requests_in_window: 0, consumed_at: null, reset_token_hash: null };
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('SELECT user_id, otp_hash, otp_salt, failed_attempts, requests_in_window')) {
        if (!state.challenge) return [[]];
        return [[{ ...state.challenge, window_expired: 0, in_cooldown: state.cooldown ? 1 : 0 }]];
      }
      if (sql.includes('UPDATE password_reset_challenges') && sql.includes('requests_in_window = ?')) {
        Object.assign(state.challenge, { user_id: params[0], otp_salt: params[1], otp_hash: params[2], requests_in_window: params[4], consumed_at: null, reset_token_hash: null });
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('SELECT user_id, otp_salt, otp_hash, failed_attempts, consumed_at')) {
        if (!state.challenge) return [[]];
        return [[{ ...state.challenge, is_expired: state.expired ? 1 : 0 }]];
      }
      if (sql.includes('SET failed_attempts = ?')) {
        state.challenge.failed_attempts = params[0];
        if (params[1] >= 5) state.challenge.consumed_at = new Date();
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('SET consumed_at = UTC_TIMESTAMP(3), verified_at')) {
        state.challenge.consumed_at = new Date();
        state.challenge.reset_token_salt = params[0];
        state.challenge.reset_token_hash = params[1];
        state.challenge.is_expired = 0;
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('SELECT user_id, reset_token_salt')) {
        if (!state.challenge) return [[]];
        return [[{ ...state.challenge, consumed_at: state.challenge.consumed_at, is_expired: state.challenge.is_expired ?? 0 }]];
      }
      if (sql.includes('UPDATE users SET password')) {
        if (!state.challenge?.user_id || state.customer?.role !== 'customer') return [{ affectedRows: 0 }];
        state.password = params[0];
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('SET reset_token_hash = NULL, reset_token_salt = NULL')) {
        state.challenge.reset_token_hash = null;
        state.challenge.reset_token_salt = null;
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('SET consumed_at = UTC_TIMESTAMP(3), updated_at')) {
        state.challenge.consumed_at = new Date();
        return [{ affectedRows: 1 }];
      }
      return [{ affectedRows: 1 }];
    },
  };
  return { state, db: { getConnection: async () => conn, execute: conn.execute.bind(conn) } };
}

const options = (db, extra = {}) => ({
  db,
  env: { PASSWORD_RESET_SECRET: 'a-test-reset-secret-that-is-at-least-thirty-two-characters' },
  mailer: { sendMail: async (message) => { extra.sent?.push(message); } },
  randomInt: () => 123456,
  randomBytes: (size) => Buffer.alloc(size, 7),
  hashPassword: async (value) => `test-hash:${value}`,
});

test('requests OTP to a real customer, stores only a salted hash, and sends it by email', async () => {
  const { state, db } = fakeDb();
  const sent = [];
  const service = createPasswordResetService(options(db, { sent }));
  assert.deepEqual(await service.requestOtp(' CUSTOMER@example.test '), { accepted: true });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'customer@example.test');
  assert.match(sent[0].text, /123456/);
  assert.equal(state.challenge.otp_hash, hmac(options(db).env.PASSWORD_RESET_SECRET, 'password-reset-otp', state.challenge.otp_salt, '123456'));
  assert.equal(state.challenge.otp_hash.includes('123456'), false);
  assert.equal(state.challenge.user_id, 7);
});

test('unknown email receives the same accepted result without sending mail', async () => {
  const { state, db } = fakeDb({ customer: null });
  let sendCount = 0;
  const service = createPasswordResetService({ ...options(db), mailer: { sendMail: async () => { sendCount += 1; } } });
  assert.deepEqual(await service.requestOtp('nobody@example.test'), { accepted: true });
  assert.equal(sendCount, 0);
  assert.equal(state.challenge.user_id, null);
});

test('OTP resend cooldown blocks another send', async () => {
  const { db } = fakeDb({ cooldown: true });
  const service = createPasswordResetService(options(db));
  await assert.rejects(service.requestOtp('customer@example.test'), (error) => error instanceof PasswordResetError && error.code === 'OTP_RESEND_TOO_SOON');
});

test('the per-email hourly request limit blocks a sixth request', async () => {
  const { db } = fakeDb({ requestCount: 5 });
  const service = createPasswordResetService(options(db));
  await assert.rejects(service.requestOtp('customer@example.test'), (error) => error.code === 'OTP_RATE_LIMITED');
});

test('missing SMTP configuration does not create or claim a sent OTP', async () => {
  const { state, db } = fakeDb();
  const service = createPasswordResetService({ ...options(db), mailer: null });
  await assert.rejects(service.requestOtp('customer@example.test'), (error) => error.code === 'MAIL_NOT_CONFIGURED');
  assert.equal(state.challenge, null);
});

test('missing password-reset signing secret fails closed without database writes', async () => {
  const { state, db } = fakeDb();
  const service = createPasswordResetService({ ...options(db), env: {}, mailer: { sendMail: async () => {} } });
  await assert.rejects(service.requestOtp('customer@example.test'), (error) => error.code === 'RESET_SERVICE_UNAVAILABLE');
  assert.equal(state.challenge, null);
});

test('SMTP delivery failure invalidates the issued code and returns a delivery error', async () => {
  const { state, db } = fakeDb();
  const service = createPasswordResetService({ ...options(db), mailer: { sendMail: async () => { throw new Error('private SMTP detail'); } } });
  await assert.rejects(service.requestOtp('customer@example.test'), (error) => error.code === 'MAIL_DELIVERY_FAILED');
  assert.ok(state.challenge.consumed_at);
});

test('wrong OTP remains unlocked after attempt four and locks exactly on attempt five', async () => {
  const { state, db } = fakeDb();
  const service = createPasswordResetService(options(db));
  await service.requestOtp('customer@example.test');
  for (let i = 1; i <= 5; i += 1) {
    await assert.rejects(service.verifyOtp('customer@example.test', '999999'), (error) => error.code === 'OTP_INVALID_OR_EXPIRED');
    assert.equal(state.challenge.failed_attempts, i);
    assert.equal(Boolean(state.challenge.consumed_at), i === 5);
  }
  await assert.rejects(service.verifyOtp('customer@example.test', '123456'), (error) => error.code === 'OTP_INVALID_OR_EXPIRED');
  await assert.rejects(service.resetPassword('customer@example.test', 'unavailable-proof', 'new-safe-password'), (error) => error.code === 'RESET_PROOF_INVALID_OR_EXPIRED');
  assert.equal(state.password, 'old-hash');
});

test('expired OTP is rejected and cannot issue a reset proof', async () => {
  const { db } = fakeDb({ expired: true });
  const service = createPasswordResetService(options(db));
  await service.requestOtp('customer@example.test');
  await assert.rejects(service.verifyOtp('customer@example.test', '123456'), (error) => error.code === 'OTP_INVALID_OR_EXPIRED');
});

test('valid OTP yields a short-lived proof; password reset succeeds once and proof cannot be reused', async () => {
  const { state, db } = fakeDb();
  const service = createPasswordResetService(options(db));
  await service.requestOtp('customer@example.test');
  const { resetToken } = await service.verifyOtp('customer@example.test', '123456');
  assert.equal(typeof resetToken, 'string');
  await service.resetPassword('customer@example.test', resetToken, 'new-safe-password');
  assert.equal(state.password, 'test-hash:new-safe-password');
  await assert.rejects(service.resetPassword('customer@example.test', resetToken, 'another-safe-password'), (error) => error.code === 'RESET_PROOF_INVALID_OR_EXPIRED');
});

test('the reset password hash remains compatible with the existing bcrypt login check', async () => {
  const bcrypt = require('bcrypt');
  const { state, db } = fakeDb();
  const service = createPasswordResetService({ ...options(db), hashPassword: (value) => bcrypt.hash(value, 10) });
  await service.requestOtp('customer@example.test');
  const { resetToken } = await service.verifyOtp('customer@example.test', '123456');
  await service.resetPassword('customer@example.test', resetToken, 'compatible-password');
  assert.equal(await bcrypt.compare('compatible-password', state.password), true);
});

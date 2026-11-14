// Local-only OTP UI test server. It uses the isolated MariaDB credentials,
// never loads backend/.env, and replaces the reset mailer before authRoutes load.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Module = require('node:module');

const instanceRoot = 'D:/HandmadeShop_TestMariaDB/instance_20261027_93f745bb';
const expectedDatadir = `${instanceRoot}/data`;
const databaseName = 'handmade_shop_test';
const frontendOrigin = 'http://127.0.0.1:15173';
const fixtureRoute = '/__test/otp-fixture';

const fail = (step, code) => {
  const safeCode = /^[A-Z][A-Z0-9_]{1,63}$/.test(String(code || '')) ? code : 'ISOLATED_START_FAILED';
  console.error(`BLOCKED: step=${step} code=${safeCode}`);
  process.exitCode = 1;
};
const normalizePath = (value) => String(value).replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
const allowedGrant = (grant) => {
  const value = String(grant).replaceAll('`', '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (/^grant usage on \*\.\* to /.test(value)) return 'global-usage';
  if (/^grant .+ on handmade_shop_test\.\* to /.test(value)) return 'test-schema';
  return null;
};

function installModuleMock(modulePath, exports) {
  const id = require.resolve(modulePath);
  const mocked = new Module(id, module);
  mocked.filename = id;
  mocked.loaded = true;
  mocked.exports = exports;
  require.cache[id] = mocked;
}

function isLoopback(request) {
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress)
    || ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.ip);
}

function tokenMatches(provided, expected) {
  if (typeof provided !== 'string') return false;
  const actual = Buffer.from(provided);
  const target = Buffer.from(expected);
  return actual.length === target.length && crypto.timingSafeEqual(actual, target);
}

async function main() {
  let connection;
  let pool;
  let server;
  try {
    const credentialsPath = path.join(instanceRoot, 'config', 'test-credentials.private.json');
    const manifestPath = path.join(instanceRoot, 'instance.json');
    const credentials = JSON.parse(fs.readFileSync(credentialsPath, 'utf8').replace(/^\uFEFF/, ''));
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
    if (credentials.host !== '127.0.0.1' || Number(credentials.port) !== 13306 ||
        credentials.database !== databaseName || credentials.appUser !== 'handmade_test' ||
        typeof credentials.appPassword !== 'string' || !credentials.appPassword ||
        manifest.port !== 13306 || manifest.database !== databaseName || manifest.serviceRegistered !== false ||
        normalizePath(manifest.datadir) !== normalizePath(expectedDatadir)) {
      throw Object.assign(new Error(), { code: 'TEST_CONFIG_MISMATCH', step: 'read_test_config' });
    }

    // This process does not load dotenv or backend/.env. Every DB target is fixed here.
    process.env.DB_HOST = '127.0.0.1';
    process.env.DB_PORT = '13306';
    process.env.DB_NAME = databaseName;
    process.env.DB_USER = credentials.appUser;
    process.env.DB_PASSWORD = credentials.appPassword;
    process.env.PORT = '13000';
    process.env.HANDMADE_TEST_BIND_HOST = '127.0.0.1';
    process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
    process.env.PASSWORD_RESET_SECRET = crypto.randomBytes(32).toString('hex');
    process.env.SMTP_HOST = '';
    process.env.SMTP_PORT = '';
    process.env.SMTP_USER = '';
    process.env.SMTP_PASSWORD = '';
    process.env.SMTP_FROM = '';
    process.env.SMTP_SECURE = '';

    const mysql = require('mysql2/promise');
    pool = mysql.createPool({
      host: '127.0.0.1',
      port: 13306,
      database: databaseName,
      user: credentials.appUser,
      password: credentials.appPassword,
      waitForConnections: true,
      connectionLimit: 4,
      connectTimeout: 5000,
      multipleStatements: false,
    });

    // Read-only preflight on the exact pool the test API will use, before listening.
    connection = await pool.getConnection();
    const [[identity]] = await connection.query(
      'SELECT @@port AS port, @@datadir AS datadir, DATABASE() AS database_name, CURRENT_USER() AS authenticated_account, VERSION() AS version'
    );
    if (Number(identity.port) !== 13306 || normalizePath(identity.datadir) !== normalizePath(expectedDatadir) ||
        identity.database_name !== databaseName || identity.authenticated_account !== `${credentials.appUser}@127.0.0.1` ||
        !/^11\.5\.2-MariaDB/i.test(identity.version) || Number(connection.connection.stream.remotePort) !== 13306) {
      throw Object.assign(new Error(), { code: 'TEST_DB_IDENTITY_MISMATCH', step: 'verify_db_identity' });
    }
    const [grantRows] = await connection.query('SHOW GRANTS');
    const grantScopes = grantRows.map((row) => allowedGrant(Object.values(row)[0]));
    if (!grantRows.length || grantScopes.some((scope) => !scope) || !grantScopes.includes('test-schema')) {
      throw Object.assign(new Error(), { code: 'TEST_DB_GRANTS_NOT_SCOPED', step: 'verify_test_db_grants' });
    }
    const [tableRows] = await connection.execute(
      `SELECT TABLE_NAME FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME IN ('users', 'password_reset_challenges')
         AND TABLE_TYPE = 'BASE TABLE'`
    );
    const tables = new Set(tableRows.map((row) => row.TABLE_NAME));
    if (!tables.has('users') || !tables.has('password_reset_challenges')) {
      throw Object.assign(new Error(), { code: 'OTP_TEST_TABLE_MISSING', step: 'verify_test_tables' });
    }
    connection.release();
    connection = null;

    const databaseModulePath = require.resolve('../src/config/database');
    installModuleMock(databaseModulePath, pool);

    const fixtureKey = crypto.randomBytes(32).toString('hex');
    let latestOtp = null;
    const mockMailer = {
      async sendMail(message) {
        if (typeof message?.to !== 'string' || !/@example\.com$/i.test(message.to)) {
          throw Object.assign(new Error(), { code: 'TEST_EMAIL_DOMAIN_REQUIRED' });
        }
        const match = String(message.text || '').match(/\b(\d{6})\b/);
        if (!match) throw Object.assign(new Error(), { code: 'TEST_OTP_FIXTURE_PARSE_FAILED' });
        latestOtp = { value: match[1], expiresAt: Date.now() + 5 * 60 * 1000 };
        return { accepted: [message.to], mocked: true };
      },
    };
    installModuleMock('../src/services/passwordResetMailer', {
      createPasswordResetMailer: () => mockMailer,
    });

    const express = require('express');
    const cors = require('cors');
    const app = express();
    app.use(cors({
      origin(origin, callback) {
        callback(null, !origin || origin === frontendOrigin);
      },
      methods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-OTP-Test-Key'],
    }));
    app.use(express.json({ limit: '32kb' }));

    app.get('/', (_request, response) => response.json({ success: true, testOnly: true, api: '/api/auth' }));
    app.get(fixtureRoute, (request, response) => {
      if (!isLoopback(request) || !tokenMatches(request.get('X-OTP-Test-Key'), fixtureKey)) {
        return response.status(404).json({ success: false, message: 'Fixture không khả dụng.' });
      }
      if (!latestOtp || Date.now() >= latestOtp.expiresAt) {
        return response.status(404).json({ success: false, code: 'OTP_FIXTURE_NOT_AVAILABLE' });
      }
      response.set('Cache-Control', 'no-store, private');
      return response.json({ success: true, otp: latestOtp.value, expiresInSeconds: Math.ceil((latestOtp.expiresAt - Date.now()) / 1000) });
    });

    // Keep the real auth handlers, but expose only the routes needed for this UI test.
    app.use('/api/auth', (request, response, next) => {
      const route = `${request.method} ${request.path}`;
      const allowed = new Set([
        'POST /register', 'POST /login', 'POST /forgot-password',
        'POST /verify-reset-otp', 'POST /reset-password',
      ]);
      if (!allowed.has(route)) return response.status(404).json({ success: false, message: 'API không có trong máy chủ thử nghiệm.' });
      if (request.path === '/register' && !/@example\.com$/i.test(String(request.body?.email || ''))) {
        return response.status(400).json({ success: false, message: 'Máy chủ thử nghiệm chỉ cho phép email thuộc example.com.' });
      }
      return next();
    });
    app.use('/api/auth', require('../src/routes/authRoutes'));

    server = app.listen(13000, '127.0.0.1');
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    console.log('PASS: MariaDB thử nghiệm đã được xác minh; API auth chỉ bind 127.0.0.1:13000.');
    console.log(`API: http://127.0.0.1:13000/api/auth`);
    console.log(`OTP fixture: GET http://127.0.0.1:13000${fixtureRoute} (header X-OTP-Test-Key)`);
    console.log(`OTP fixture key (chỉ dùng cục bộ trong phiên này): ${fixtureKey}`);
    console.log('Mailer: mock trong bộ nhớ; không gửi SMTP; OTP không được ghi log hoặc lưu file.');

    const shutdown = () => {
      server.close(async () => {
        await pool.end().catch(() => {});
        process.exit(0);
      });
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  } catch (error) {
    if (connection) connection.release();
    if (server?.listening) server.close();
    if (pool) await pool.end().catch(() => {});
    fail(error.step || 'isolated_server_start', error.code || 'ISOLATED_START_FAILED');
  }
}

main();

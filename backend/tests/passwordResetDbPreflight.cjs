// Read-only preflight for the isolated password-reset test database.
// This script intentionally has no dotenv loading, writes, file output, retries,
// or fallback connection targets.
const fs = require('node:fs');
const path = require('node:path');

const instanceRoot = 'D:/HandmadeShop_TestMariaDB/instance_20261027_93f745bb';
const expectedDatadir = `${instanceRoot}/data`;
const credentialsPath = path.join(instanceRoot, 'config', 'test-credentials.private.json');
const expectedDatabase = 'handmade_shop_test';

const normalizePath = (value) => String(value)
  .replaceAll('\\', '/')
  .replace(/\/+$/, '')
  .toLowerCase();

function stop(kind, message, code = 1) {
  console.log(`${kind}: ${message}`);
  process.exitCode = code;
}

class PreflightError extends Error {
  constructor(code, kind = 'FAIL', step = null) {
    super(code);
    this.name = 'PreflightError';
    this.code = code;
    this.kind = kind;
    this.step = step;
  }
}

function safeErrorCode(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  return /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? code : 'UNCLASSIFIED_ERROR';
}

function allowedGrant(grant) {
  const normalized = String(grant).replaceAll('`', '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (/^grant usage on \*\.\* to /.test(normalized)) return 'global-usage';
  if (/^grant .+ on handmade_shop_test\.\* to /.test(normalized)) return 'test-schema';
  return null;
}

async function main() {
  let credentials;
  let mysql;
  try {
    let rawConfig;
    try {
      rawConfig = fs.readFileSync(credentialsPath, 'utf8').replace(/^\uFEFF/, '');
    } catch (error) {
      const code = safeErrorCode(error);
      throw new PreflightError(code === 'UNCLASSIFIED_ERROR' ? 'CONFIG_READ_FAILED' : code, 'BLOCKED');
    }
    try {
      credentials = JSON.parse(rawConfig);
    } catch {
      throw new PreflightError('CONFIG_JSON_INVALID', 'BLOCKED');
    }
    rawConfig = undefined;

    if (credentials.host !== '127.0.0.1' || Number(credentials.port) !== 13306 ||
        credentials.database !== expectedDatabase || credentials.appUser !== 'handmade_test' ||
        typeof credentials.appPassword !== 'string' || !credentials.appPassword) {
      throw new PreflightError('TEST_CONFIG_MISMATCH', 'BLOCKED');
    }

    try {
      mysql = require('mysql2/promise');
    } catch (error) {
      const code = safeErrorCode(error);
      throw new PreflightError(code === 'UNCLASSIFIED_ERROR' ? 'MYSQL2_LOAD_FAILED' : code, 'BLOCKED');
    }

    let connection;
    let step = 'connect_mysql';
    try {
      connection = await mysql.createConnection({
        host: '127.0.0.1',
        port: 13306,
        database: 'handmade_shop_test',
        user: credentials.appUser,
        password: credentials.appPassword,
        connectTimeout: 5000,
        multipleStatements: false,
      });

      step = 'verify_identity';
      const [[identity]] = await connection.query(
        'SELECT @@port AS port, @@datadir AS datadir, DATABASE() AS database_name, CURRENT_USER() AS authenticated_account'
      );
      if (Number(identity.port) !== 13306) throw new PreflightError('TARGET_PORT_MISMATCH', 'FAIL', step);
      if (normalizePath(identity.datadir) !== normalizePath(expectedDatadir)) throw new PreflightError('TARGET_DATADIR_MISMATCH', 'FAIL', step);
      if (identity.database_name !== expectedDatabase) throw new PreflightError('TARGET_DATABASE_MISMATCH', 'FAIL', step);
      if (identity.authenticated_account !== `${credentials.appUser}@127.0.0.1`) throw new PreflightError('TARGET_ACCOUNT_MISMATCH', 'FAIL', step);
      console.log('PASS: cổng, datadir, database và CURRENT_USER đúng môi trường thử nghiệm.');

      step = 'show_grants';
      const [grantRows] = await connection.query('SHOW GRANTS');
      const grants = grantRows.map((row) => Object.values(row)[0]);
      const scopes = grants.map(allowedGrant);
      if (!grants.length || scopes.some((scope) => !scope) || !scopes.includes('test-schema')) {
        throw new PreflightError('ACCOUNT_GRANTS_NOT_RESTRICTED_TO_TEST_DATABASE', 'FAIL', step);
      }
      console.log('PASS: SHOW GRANTS chỉ có quyền USAGE toàn cục và quyền trên handmade_shop_test.*.');

      step = 'verify_required_tables';
      const [tableRows] = await connection.execute(
        `SELECT TABLE_NAME
           FROM information_schema.TABLES
          WHERE TABLE_SCHEMA = DATABASE()
            AND TABLE_NAME IN ('users', 'password_reset_challenges')
            AND TABLE_TYPE = 'BASE TABLE'`
      );
      const tables = new Set(tableRows.map((row) => row.TABLE_NAME));
      if (!tables.has('users')) throw new PreflightError('USERS_TABLE_MISSING', 'FAIL', step);
      if (!tables.has('password_reset_challenges')) throw new PreflightError('PASSWORD_RESET_CHALLENGES_TABLE_MISSING', 'FAIL', step);
      console.log('PASS: bảng users và password_reset_challenges tồn tại.');
      console.log('PASS: PREFLIGHT chỉ đọc hoàn tất.');
    } catch (error) {
      if (error instanceof PreflightError) throw error;
      const code = safeErrorCode(error);
      const kind = ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ER_ACCESS_DENIED_ERROR', 'ER_BAD_DB_ERROR'].includes(code)
        ? 'BLOCKED'
        : 'FAIL';
      throw new PreflightError(code, kind, step);
    } finally {
      if (connection) await connection.end().catch(() => {});
    }
  } catch (error) {
    const code = safeErrorCode(error);
    const finalCode = error instanceof PreflightError ? error.code : code;
    const kind = error instanceof PreflightError ? error.kind : 'BLOCKED';
    const step = error instanceof PreflightError && error.step ? error.step :
      (finalCode === 'CONFIG_READ_FAILED' || finalCode === 'ENOENT' || finalCode === 'EACCES' ? 'read_credentials' :
        finalCode === 'CONFIG_JSON_INVALID' || finalCode === 'TEST_CONFIG_MISMATCH' ? 'validate_credentials' :
          finalCode === 'MODULE_NOT_FOUND' || finalCode === 'MYSQL2_LOAD_FAILED' ? 'load_mysql2' :
            ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ER_ACCESS_DENIED_ERROR', 'ER_BAD_DB_ERROR'].includes(finalCode) ? 'connect_mysql' : 'preflight');
    stop(kind, `step=${step} code=${finalCode}`);
  } finally {
    credentials = undefined;
  }
}

main();

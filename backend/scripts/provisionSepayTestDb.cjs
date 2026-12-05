'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const mysql = require('mysql2/promise');
const {
  assertTestGrants,
  configureSepayTestEnvironment,
  verifySepayTestPool,
  isAllowedGrant,
} = require('../src/config/sepayTestGuard');

const HOST = '127.0.0.1';
const PORT = 13308;
const DATABASE = 'handmade_sepay_test';
const BOOTSTRAP_IDENTITY_SQL = 'SELECT VERSION() AS version, @@basedir AS basedir, @@port AS port, @@datadir AS datadir, @@hostname AS hostname, @@skip_name_resolve AS skip_name_resolve, @@skip_grant_tables AS grant_checks_disabled, CURRENT_USER() AS authenticated_account';
const SHUTDOWN_IDENTITY_SQL = 'SELECT VERSION() AS version, @@basedir AS basedir, @@skip_name_resolve AS skip_name_resolve, @@skip_grant_tables AS grant_checks_disabled, @@port AS port, @@datadir AS datadir, CURRENT_USER() AS authenticated_account';
const DATADIR = 'd:/handmadeshop_sepaytest/instance_20261203_v2/data';
const BASEDIR = 'd:/handmadeshop_loyaltybackups/sepay_mariadb_lts_rehearsal_20261127/mariadb-11.8.10-winx64';
let activeStage = 'dispatch';

function setStage(stage) {
  activeStage = stage;
}

function safeErrorCode(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  return /^[A-Z0-9_]{1,64}$/.test(code) ? code : 'UNCLASSIFIED';
}

function safeTechnicalCause(error) {
  const code = safeErrorCode(error);
  const causes = {
    BOOTSTRAP_SECRET_INVALID: 'A required transient password was missing or did not match the accepted format.',
    BOOTSTRAP_PASSWORDS_MUST_DIFFER: 'The three newly entered passwords must be different.',
    ER_ACCESS_DENIED_ERROR: 'MariaDB rejected the supplied account authentication.',
    ECONNREFUSED: 'MariaDB did not accept a TCP connection at the expected local endpoint.',
    EACCES: 'The operating system denied access to the requested local connection or file.',
    ER_DBACCESS_DENIED_ERROR: 'The authenticated account lacks access to the target Test schema.',
    ER_CANT_CREATE_USER: 'MariaDB rejected creation of the dedicated Test account.',
    ER_CANNOT_USER: 'MariaDB rejected an account or grant operation.',
    ER_BAD_DB_ERROR: 'The selected Test schema does not exist.',
    INITIAL_ROOT_HOST_SCOPE_UNEXPECTED: 'The installer root hosts do not match the verified local/host-only scope.',
    ROOT_AUTH_SCOPE_UNEXPECTED: 'The active root login is not a local account or name resolution is enabled.',
    ROOT_ACTIVE_ACCOUNT_MISSING: 'The authenticated local root account was not found in MariaDB account metadata.',
    UNEXPECTED_SCHEMA_PRESENT: 'A forbidden or pre-existing schema was found; bootstrap made no further changes.',
    UNEXPECTED_TEST_ACCOUNT_PRESENT: 'A pre-existing Test account was found; bootstrap made no further changes.',
    TEST_INSTANCE_IDENTITY_MISMATCH: 'The live server port or datadir did not match the approved Test instance.',
    TEST_INSTANCE_RUNTIME_IDENTITY_MISMATCH: 'Server version, basedir, or authentication settings did not match the approved Test runtime.',
    ER_PARSE_ERROR: 'MariaDB rejected the named read query because of SQL syntax or an unsupported expression.',
  };
  return causes[code] || 'See the stage and MariaDB error code; detailed error text is intentionally suppressed.';
}

function safeFailureSummary(error, stage = activeStage) {
  const queryByStage = {
    bootstrap_check_instance_identity: 'bootstrap_identity_query',
    shutdown_authenticate_and_verify_identity: 'shutdown_identity_query',
  };
  const queryName = /^[a-z0-9_]{1,64}$/i.test(String(error?.safeQueryName || queryByStage[stage] || ''))
    ? String(error.safeQueryName || queryByStage[stage]) : 'unlabeled';
  const rawState = String(error?.sqlState || error?.sqlstate || '');
  const sqlState = /^[A-Z0-9]{5}$/i.test(rawState) ? rawState.toUpperCase() : 'unknown';
  return 'SEPAY_TEST_PROVISION: BLOCKED stage=' + stage
    + ' query=' + queryName
    + ' code=' + safeErrorCode(error)
    + ' sqlstate=' + sqlState
    + ' cause=' + safeTechnicalCause(error);
}

function validateRootHostScope(identity, rootAccounts) {
  const current = String(identity?.authenticated_account || identity?.current_user || '').replace(/[`']/g, '').toLowerCase().split('@');
  const activeHost = current[1] || '';
  const hostname = String(identity?.hostname || '').toLowerCase();
  const localHosts = new Set(['localhost', '127.0.0.1', '::1']);
  if (current[0] !== 'root' || !localHosts.has(activeHost)
    || Number(identity?.skip_name_resolve) !== 1) {
    throw Object.assign(new Error(''), { code: 'ROOT_AUTH_SCOPE_UNEXPECTED' });
  }
  const allowedHosts = new Set([...localHosts, hostname].filter(Boolean));
  if (!Array.isArray(rootAccounts) || !rootAccounts.some((row) => String(row.Host).toLowerCase() === activeHost)
    || rootAccounts.some((row) => !allowedHosts.has(String(row.Host).toLowerCase()))) {
    throw Object.assign(new Error(''), { code: 'INITIAL_ROOT_HOST_SCOPE_UNEXPECTED' });
  }
  return rootAccounts.filter((row) => localHosts.has(String(row.Host).toLowerCase()));
}

function sqlString(value) {
  return `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
}

function requiredSecret(name) {
  const value = process.env[name];
  if (typeof value !== 'string' || value.length < 24 || value.length > 128
    || !/^[A-Za-z0-9!@#$%^&*._+-]+$/.test(value)) {
    throw Object.assign(new Error(''), { code: 'BOOTSTRAP_SECRET_INVALID' });
  }
  return value;
}

function assertIdentity(row) {
  const actualDir = String(row?.datadir || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  if (Number(row?.port) !== PORT || actualDir !== DATADIR) throw new Error('TEST_INSTANCE_IDENTITY_MISMATCH');
}

function assertRuntimeIdentity(row) {
  assertIdentity(row);
  const actualBase = String(row?.basedir || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  if (actualBase !== BASEDIR || !String(row?.version || '').includes('11.8.10') || Number(row?.skip_name_resolve) !== 1 || Number(row?.grant_checks_disabled) !== 0) {
    throw Object.assign(new Error(''), { code: 'TEST_INSTANCE_RUNTIME_IDENTITY_MISMATCH' });
  }
}

function assertAccountIdentity(row, account, versionRequired = true) {
  assertIdentity(row);
  const actualUser = String(row?.authenticated_account || row?.current_user || '').replace(/[`']/g, '').toLowerCase();
  if (row?.database_name !== DATABASE || actualUser !== `${account}@${HOST}`
    || (versionRequired && !String(row?.version || '').includes('11.8.10'))) {
    throw new Error('TEST_ACCOUNT_IDENTITY_MISMATCH');
  }
}

function assertAdminGrants(rows) {
  const grants = rows.map((row) => String(Object.values(row || {})[0] || '')
    .replace(/`/g, '').replace(/\s+/g, ' ').trim().toUpperCase());
  if (grants.length !== 2) throw new Error('ADMIN_GRANTS_OUT_OF_SCOPE');
  const shutdown = grants.filter((grant) => /^GRANT SHUTDOWN ON \*\.\* TO '?SEPAY_TEST_ADMIN'?@'?127\.0\.0\.1'?(?: IDENTIFIED BY PASSWORD '\*[A-F0-9]{40}')?$/.test(grant));
  const schemaGrant = grants.filter((grant) => {
    const match = /^GRANT (.+) ON HANDMADE_SEPAY_TEST\.\* TO '?SEPAY_TEST_ADMIN'?@'?127\.0\.0\.1'?$/.exec(grant);
    if (!match) return false;
    const privileges = match[1].split(',').map((value) => value.trim());
    const allowed = new Set(['CREATE', 'ALTER', 'INDEX', 'REFERENCES', 'SELECT', 'INSERT', 'UPDATE', 'DELETE']);
    return privileges.length === allowed.size && privileges.every((privilege) => allowed.has(privilege));
  });
  if (shutdown.length !== 1 || schemaGrant.length !== 1) {
    throw new Error('ADMIN_GRANTS_OUT_OF_SCOPE');
  }
}

function safeGrantForReport(row) {
  const value = String(Object.values(row || {})[0] || '');
  return value
    .replace(/IDENTIFIED\s+BY\s+PASSWORD\s+'[^']*'/ig, "IDENTIFIED BY PASSWORD '[REDACTED]'")
    .replace(/IDENTIFIED\s+VIA\s+[^\s]+\s+USING\s+'[^']*'/ig, "IDENTIFIED VIA [PLUGIN] USING '[REDACTED]'")
    .replace(/\bUSING\s+'\*?[A-F0-9]{20,}'/ig, "USING '[REDACTED]'")
    .replace(/\bTO\s+(?:'[^']*'|`[^`]*`|[^\s]+)\s*@\s*(?:'[^']*'|`[^`]*`|[^\s]+)/ig, 'TO [ACCOUNT]')
    .replace(/\s+/g, ' ').trim().slice(0, 1000);
}

async function inspectAppGrants() {
  setStage('inspect_app_grants_validate_credential');
  const password = requiredSecret('SEPAY_TEST_DIAGNOSTIC_APP_PASSWORD');
  let connection;
  try {
    setStage('inspect_app_grants_connect');
    connection = await mysql.createConnection({ host: HOST, port: PORT, database: DATABASE,
      user: 'sepay_test_app', password, connectTimeout: 4000 });
    setStage('inspect_app_grants_verify_identity');
    const [identityRows] = await connection.query('SELECT DATABASE() AS database_name, @@port AS port, @@version AS version, @@datadir AS datadir, CURRENT_USER() AS authenticated_account');
    assertAccountIdentity(identityRows?.[0], 'sepay_test_app');
    setStage('inspect_app_grants_query');
    const [rows] = await connection.query('SHOW GRANTS');
    const grants = rows.map((row) => ({ allowedByGuard: isAllowedGrant(Object.values(row || {})[0]), statement: safeGrantForReport(row) }));
    process.stdout.write(JSON.stringify({
      result: grants.length > 0 && grants.every((grant) => grant.allowedByGuard) ? 'PASS' : 'GRANTS_REQUIRE_REVIEW',
      database: DATABASE, port: PORT, version: String(identityRows[0].version).split('-')[0],
      datadir: identityRows[0].datadir, account: 'sepay_test_app@127.0.0.1', grants,
    }) + '\n');
  } finally {
    if (connection) await connection.end();
  }
}

function pendingRootAccounts(identity, accounts) {
  const localAccounts = validateRootHostScope(identity, accounts);
  return localAccounts.filter((account) => {
    if (!['', 'mysql_native_password'].includes(account.plugin) || Number(account.alternative_auth)) {
      throw Object.assign(new Error(''), { code: 'UNEXPECTED_ROOT_AUTH_PLUGIN' });
    }
    return Number(account.password_set) === 0;
  });
}

async function connectBootstrapRoot(password) {
  const options = { host: HOST, port: PORT, user: 'root', connectTimeout: 4000 };
  try {
    return await mysql.createConnection({ ...options, password });
  } catch (error) {
    if (error?.code !== 'ER_ACCESS_DENIED_ERROR') throw error;
    return mysql.createConnection({ ...options, password: '' });
  }
}

async function bootstrap() {
  setStage('bootstrap_validate_credentials');
  const rootPassword = requiredSecret('SEPAY_BOOTSTRAP_ROOT_PASSWORD');
  const adminPassword = requiredSecret('SEPAY_BOOTSTRAP_ADMIN_PASSWORD');
  const appPassword = requiredSecret('SEPAY_BOOTSTRAP_APP_PASSWORD');
  const resumeExisting = process.env.SEPAY_BOOTSTRAP_RESUME === '1';
  if (new Set([rootPassword, adminPassword, appPassword]).size !== 3) {
    throw Object.assign(new Error(''), { code: 'BOOTSTRAP_PASSWORDS_MUST_DIFFER' });
  }

  let connection;
  try {
    setStage('bootstrap_connect_initial_root');
    connection = await connectBootstrapRoot(rootPassword);
    setStage('bootstrap_check_instance_identity');
    const [identityRows] = await connection.query(BOOTSTRAP_IDENTITY_SQL);
    assertRuntimeIdentity(identityRows?.[0]);
    setStage('bootstrap_inspect_existing_schemas');
    const [schemas] = await connection.execute(
      'SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME IN (?, ?)',
      ['handmade_shop', DATABASE],
    );
    if (schemas.some((row) => row.SCHEMA_NAME === 'handmade_shop')
      || (!resumeExisting && schemas.some((row) => row.SCHEMA_NAME === DATABASE))) {
      throw Object.assign(new Error(''), { code: 'UNEXPECTED_SCHEMA_PRESENT' });
    }
    setStage('bootstrap_inspect_existing_test_accounts');
    const [accounts] = await connection.execute(
      'SELECT User, Host FROM mysql.user WHERE User IN (?, ?)',
      ['sepay_test_admin', 'sepay_test_app'],
    );
    const knownAccounts = new Map();
    for (const account of accounts) {
      if (!['sepay_test_admin', 'sepay_test_app'].includes(account.User)
        || String(account.Host).toLowerCase() !== '127.0.0.1') {
        throw Object.assign(new Error(''), { code: 'UNEXPECTED_TEST_ACCOUNT_PRESENT' });
      }
      knownAccounts.set(account.User, account);
    }
    if (!resumeExisting && (schemas.some((row) => row.SCHEMA_NAME === DATABASE) || accounts.length !== 0)) {
      throw Object.assign(new Error(''), { code: 'UNEXPECTED_TEST_STATE_PRESENT' });
    }

    setStage('bootstrap_inspect_root_hosts');
    const [rootAccounts] = await connection.query(
      "SELECT User, Host, COALESCE(JSON_UNQUOTE(JSON_EXTRACT(Priv, '$.plugin')), '') AS plugin, "
      + "COALESCE(JSON_UNQUOTE(JSON_EXTRACT(Priv, '$.authentication_string')), '') <> '' AS password_set, "
      + "COALESCE(JSON_LENGTH(JSON_EXTRACT(Priv, '$.auth_or')), 0) > 1 AS alternative_auth "
      + "FROM mysql.global_priv WHERE User='root' ORDER BY Host",
    );
    const pendingAccounts = pendingRootAccounts(identityRows[0], rootAccounts);
    const activeRoot = identityRows[0].authenticated_account.toLowerCase();
    if (!pendingAccounts.some((account) => 'root@' + account.Host.toLowerCase() === activeRoot)) {
      setStage('bootstrap_verify_existing_root_password');
      const verifiedRoot = await mysql.createConnection({ host: HOST, port: PORT, user: 'root', password: rootPassword, connectTimeout: 4000 });
      try {
        const [rows] = await verifiedRoot.query(BOOTSTRAP_IDENTITY_SQL);
        assertRuntimeIdentity(rows[0]);
        if (rows[0].authenticated_account.toLowerCase() !== activeRoot) throw new Error('ROOT_AUTH_SCOPE_UNEXPECTED');
      } finally {
        await verifiedRoot.end();
      }
    }

    setStage('bootstrap_set_local_root_passwords');
    for (const account of pendingAccounts) {
      try {
        await connection.query(`ALTER USER 'root'@${sqlString(account.Host)} IDENTIFIED BY ${sqlString(rootPassword)}`);
      } catch (error) {
        const hostTag = { localhost: 'localhost', '127.0.0.1': 'ipv4', '::1': 'ipv6' }[account.Host.toLowerCase()];
        error.safeQueryName = 'alter_root_' + hostTag;
        throw error;
      }
    }
    setStage('bootstrap_create_test_schema');
    if (!schemas.some((row) => row.SCHEMA_NAME === DATABASE)) {
      await connection.query(`CREATE DATABASE ${DATABASE} CHARACTER SET utf8mb4 COLLATE utf8mb4_uca1400_ai_ci`);
    }
    setStage('bootstrap_reuse_or_create_admin_account');
    if (knownAccounts.has('sepay_test_admin')) {
      const adminCheck = await mysql.createConnection({ host: HOST, port: PORT, user: 'sepay_test_admin', password: adminPassword, database: DATABASE, connectTimeout: 4000 });
      try {
        const [rows] = await adminCheck.query(BOOTSTRAP_IDENTITY_SQL);
        const [dbRows] = await adminCheck.query('SELECT DATABASE() AS database_name');
        assertAccountIdentity({ ...rows[0], ...dbRows[0] }, 'sepay_test_admin');
        const [grants] = await adminCheck.query('SHOW GRANTS');
        assertAdminGrants(grants);
      } finally { await adminCheck.end(); }
    } else {
      await connection.query(`CREATE USER 'sepay_test_admin'@'127.0.0.1' IDENTIFIED BY ${sqlString(adminPassword)}`);
    }
    setStage('bootstrap_reuse_or_create_app_account');
    if (knownAccounts.has('sepay_test_app')) {
      const appCheck = await mysql.createConnection({ host: HOST, port: PORT, user: 'sepay_test_app', password: appPassword, database: DATABASE, connectTimeout: 4000 });
      try {
        const [rows] = await appCheck.query(BOOTSTRAP_IDENTITY_SQL);
        const [dbRows] = await appCheck.query('SELECT DATABASE() AS database_name');
        assertAccountIdentity({ ...rows[0], ...dbRows[0] }, 'sepay_test_app');
      } finally { await appCheck.end(); }
      const [appGrants] = await connection.query("SHOW GRANTS FOR 'sepay_test_app'@'127.0.0.1'");
      try { assertTestGrants(appGrants); }
      catch (error) {
        if (error?.code !== 'SEPAY_TEST_GRANTS_TOO_BROAD') throw error;
        // Explicitly approved least-privilege normalization. This preserves the
        // account and authentication secret while replacing only its grants.
        await connection.query("REVOKE ALL PRIVILEGES, GRANT OPTION FROM 'sepay_test_app'@'127.0.0.1'");
        await connection.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${DATABASE}.* TO 'sepay_test_app'@'127.0.0.1'`);
        const [verifiedGrants] = await connection.query("SHOW GRANTS FOR 'sepay_test_app'@'127.0.0.1'");
        assertTestGrants(verifiedGrants);
        process.stdout.write('SEPAY_TEST_APP_GRANTS: normalized to USAGE plus DML on Test schema only; password unchanged.\n');
      }
    } else {
      await connection.query(`CREATE USER 'sepay_test_app'@'127.0.0.1' IDENTIFIED BY ${sqlString(appPassword)}`);
    }
    setStage('bootstrap_grant_admin_schema');
    await connection.query(`GRANT CREATE, ALTER, INDEX, REFERENCES, SELECT, INSERT, UPDATE, DELETE ON ${DATABASE}.* TO 'sepay_test_admin'@'127.0.0.1'`);
    setStage('bootstrap_grant_admin_shutdown');
    await connection.query(`GRANT SHUTDOWN ON *.* TO 'sepay_test_admin'@'127.0.0.1'`);
    setStage('bootstrap_grant_app_dml');
    await connection.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${DATABASE}.* TO 'sepay_test_app'@'127.0.0.1'`);
    setStage('bootstrap_complete');
  } finally {
    if (connection) await connection.end();
  }
  process.stdout.write('SEPAY_TEST_CREDENTIALS: created on the new isolated instance.\n');
}

async function verify() {
  setStage('verify_validate_credentials');
  const rootPassword = requiredSecret('SEPAY_BOOTSTRAP_ROOT_PASSWORD');
  const adminPassword = requiredSecret('SEPAY_BOOTSTRAP_ADMIN_PASSWORD');
  const appPassword = requiredSecret('SEPAY_BOOTSTRAP_APP_PASSWORD');

  process.env.SEPAY_TEST_MODE = '1';
  process.env.SEPAY_TEST_DB_PASSWORD = appPassword;
  configureSepayTestEnvironment(process.env);

  const pool = mysql.createPool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    waitForConnections: true,
    connectionLimit: 2,
    connectTimeout: 4000,
  });
  let admin;
  try {
    setStage('verify_application_guard');
    await verifySepayTestPool(pool);
    const [identityRows] = await pool.query('SELECT DATABASE() AS database_name, @@port AS port, @@version AS version, @@datadir AS datadir, CURRENT_USER() AS authenticated_account');
    assertAccountIdentity(identityRows?.[0], 'sepay_test_app');
    const actual = identityRows[0];

    const [tables] = await pool.execute(
      `SELECT TABLE_NAME, ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME`,
      [DATABASE],
    );
    setStage('verify_schema_tables');
    if (tables.length !== 9 || tables.some((row) => row.ENGINE !== 'InnoDB')) throw new Error('EXPECTED_SCHEMA_TABLES_MISMATCH');
    const names = new Set(tables.map((row) => row.TABLE_NAME));
    for (const required of ['users', 'custom_requests', 'products', 'orders', 'order_items', 'product_images', 'reviews', 'payments', 'payment_provider_events']) {
      if (!names.has(required)) throw new Error('EXPECTED_SCHEMA_TABLE_MISSING');
    }

    setStage('verify_fixture_counts');
    const [counts] = await pool.query(`SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM custom_requests) AS custom_requests,
      (SELECT COUNT(*) FROM products) AS products,
      (SELECT COUNT(*) FROM orders) AS orders,
      (SELECT COUNT(*) FROM order_items) AS order_items,
      (SELECT COUNT(*) FROM product_images) AS product_images,
      (SELECT COUNT(*) FROM reviews) AS reviews,
      (SELECT COUNT(*) FROM payments) AS payments,
      (SELECT COUNT(*) FROM payment_provider_events) AS events`);
    const fixture = counts[0];
    if (Number(fixture.users) !== 2 || Number(fixture.custom_requests) !== 0 || Number(fixture.products) !== 4
      || Number(fixture.orders) !== 4 || Number(fixture.order_items) !== 4 || Number(fixture.product_images) !== 0
      || Number(fixture.reviews) !== 0 || Number(fixture.payments) !== 4 || Number(fixture.events) !== 3) {
      throw new Error('SYNTHETIC_FIXTURE_COUNTS_MISMATCH');
    }

    setStage('verify_no_production_schema');
    const [schemaRows] = await pool.query("SELECT COUNT(*) AS count FROM information_schema.SCHEMATA WHERE SCHEMA_NAME='handmade_shop'");
    if (Number(schemaRows[0].count) !== 0) throw new Error('PRODUCTION_SCHEMA_PRESENT_ON_TEST_INSTANCE');

    setStage('verify_application_scope');
    let crossSchemaDenied = false;
    try { await pool.query('SELECT User FROM mysql.global_priv LIMIT 1'); }
    catch (error) { crossSchemaDenied = error?.code === 'ER_TABLEACCESS_DENIED_ERROR' || error?.code === 'ER_DBACCESS_DENIED_ERROR'; }
    if (!crossSchemaDenied) throw new Error('APPLICATION_CROSS_SCHEMA_ACCESS_NOT_DENIED');

    let unauthenticatedDenied = false;
    try {
      const unauthenticated = await mysql.createConnection({ host: HOST, port: PORT, user: 'sepay_test_app', password: '', database: DATABASE, connectTimeout: 3000 });
      await unauthenticated.end();
    }
    catch (error) { unauthenticatedDenied = error?.code === 'ER_ACCESS_DENIED_ERROR'; }
    if (!unauthenticatedDenied) throw new Error('UNAUTHENTICATED_APPLICATION_LOGIN_NOT_DENIED');

    setStage('verify_admin_identity_and_grants');
    admin = await mysql.createConnection({ host: HOST, port: PORT, user: 'sepay_test_admin', password: adminPassword, database: DATABASE, connectTimeout: 4000 });
    const [adminIdentity] = await admin.query('SELECT DATABASE() AS database_name, @@port AS port, @@version AS version, @@datadir AS datadir, CURRENT_USER() AS authenticated_account');
    assertAccountIdentity(adminIdentity?.[0], 'sepay_test_admin');
    const [adminGrants] = await admin.query('SHOW GRANTS');
    assertAdminGrants(adminGrants);
    setStage('verify_webhook_unique_index');
    const [indexes] = await admin.query(
      `SELECT INDEX_NAME, NON_UNIQUE, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS columns_in_order
         FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=? AND TABLE_NAME='payment_provider_events'
        GROUP BY INDEX_NAME, NON_UNIQUE`,
      [DATABASE],
    );
    const unique = indexes.find((row) => row.INDEX_NAME === 'uq_provider_environment_transaction');
    if (!unique || Number(unique.NON_UNIQUE) !== 0 || unique.columns_in_order !== 'provider,environment,transaction_id') throw new Error('WEBHOOK_DEDUP_INDEX_MISMATCH');

    process.stdout.write(JSON.stringify({
      result: 'PASS',
      database: actual.database_name,
      port: Number(actual.port),
      version: String(actual.version).split('-')[0],
      datadir: actual.datadir,
      storage: tables.map((row) => `${row.TABLE_NAME}:${row.ENGINE}`),
      syntheticFixtureCounts: { users: Number(fixture.users), customRequests: Number(fixture.custom_requests), products: Number(fixture.products), orders: Number(fixture.orders), orderItems: Number(fixture.order_items), productImages: Number(fixture.product_images), reviews: Number(fixture.reviews), payments: Number(fixture.payments), events: Number(fixture.events) },
      appGrants: 'DML only on handmade_sepay_test; global USAGE only',
      appCrossSchemaDenied: true,
      unauthenticatedLoginDenied: true,
      webhookDedupIndex: 'PASS',
    }) + '\n');
  } finally {
    if (admin) await admin.end();
    await pool.end();
  }
}

async function verifyAuth() {
  setStage('verify_auth_validate_credentials');
  const adminPassword = requiredSecret('SEPAY_BOOTSTRAP_ADMIN_PASSWORD');
  const appPassword = requiredSecret('SEPAY_BOOTSTRAP_APP_PASSWORD');
  process.env.SEPAY_TEST_MODE = '1';
  process.env.SEPAY_TEST_DB_PASSWORD = appPassword;
  configureSepayTestEnvironment(process.env);
  const pool = mysql.createPool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    waitForConnections: true,
    connectionLimit: 1,
    connectTimeout: 4000,
  });
  let admin;
  try {
    setStage('verify_auth_application_guard');
    await verifySepayTestPool(pool);
    const [identity] = await pool.query('SELECT DATABASE() AS database_name, @@port AS port, @@version AS version, @@datadir AS datadir, CURRENT_USER() AS authenticated_account');
    assertAccountIdentity(identity?.[0], 'sepay_test_app');
    setStage('verify_auth_admin_login_and_grants');
    admin = await mysql.createConnection({ host: HOST, port: PORT, user: 'sepay_test_admin', password: adminPassword, database: DATABASE, connectTimeout: 4000 });
    const [adminIdentity] = await admin.query('SELECT DATABASE() AS database_name, @@port AS port, @@version AS version, @@datadir AS datadir, CURRENT_USER() AS authenticated_account');
    assertAccountIdentity(adminIdentity?.[0], 'sepay_test_admin');
    const [grants] = await admin.query('SHOW GRANTS');
    assertAdminGrants(grants);
    process.stdout.write('SEPAY_TEST_AUTH: PASS (app guard, Test identity, scoped grants, admin login).\n');
  } finally {
    if (admin) await admin.end();
    await pool.end();
  }
}

function compoundFixtureSql(source) {
  const match = /^DELIMITER \/\/\s*\r?\n(BEGIN NOT ATOMIC[\s\S]*?\r?\nEND)\/\/\s*\r?\nDELIMITER ;\s*$/m.exec(source);
  if (!match) throw new Error('UNEXPECTED_COMPOUND_FIXTURE_FORMAT');
  return match[1];
}

async function loadFixtures() {
  setStage('read_fixture_files');
  const fixtureDir = path.join(__dirname, '../tests/fixtures/sepay');
  const baseSql = compoundFixtureSql(await fs.readFile(path.join(fixtureDir, '001_base.sql'), 'utf8'));
  const scenariosSql = compoundFixtureSql(await fs.readFile(path.join(fixtureDir, '003_fake_scenarios.sql'), 'utf8'));
  const migrationSql = await fs.readFile(path.join(__dirname, '../migrations/prepared/008_payment_provider_events.sql'), 'utf8');
  if (!/^(?:--[^\r\n]*\r?\n)*CREATE TABLE payment_provider_events\s*\(/.test(migrationSql)) {
    throw new Error('UNEXPECTED_MIGRATION_FORMAT');
  }

  let admin;
  let app;
  try {
    setStage('fixture_verify_admin_connection');
    const options = { host: HOST, port: PORT, database: DATABASE, connectTimeout: 4000 };
    admin = await mysql.createConnection({ ...options, user: 'sepay_test_admin', password: requiredSecret('SEPAY_BOOTSTRAP_ADMIN_PASSWORD') });
    const [adminRows] = await admin.query(BOOTSTRAP_IDENTITY_SQL);
    assertRuntimeIdentity(adminRows[0]);
    const [databaseRows] = await admin.query('SELECT DATABASE() AS database_name');
    assertAccountIdentity({ ...adminRows[0], ...databaseRows[0] }, 'sepay_test_admin');
    const [grants] = await admin.query('SHOW GRANTS');
    assertAdminGrants(grants);

    setStage('fixture_verify_application_connection');
    app = await mysql.createConnection({ ...options, user: 'sepay_test_app', password: requiredSecret('SEPAY_BOOTSTRAP_APP_PASSWORD') });
    const [appRows] = await app.query(BOOTSTRAP_IDENTITY_SQL);
    assertRuntimeIdentity(appRows[0]);
    const [appDatabaseRows] = await app.query('SELECT DATABASE() AS database_name');
    assertAccountIdentity({ ...appRows[0], ...appDatabaseRows[0] }, 'sepay_test_app');

    setStage('source_base_fixture');
    await admin.query(baseSql);
    setStage('apply_migration_008');
    await admin.query(migrationSql);
    setStage('source_scenario_fixture');
    await app.query(scenariosSql);
  } finally {
    await Promise.allSettled([admin?.end(), app?.end()]);
  }
}

async function shutdownTestInstance(preferAdmin = false) {
  setStage('shutdown_validate_credentials');
  const rootPassword = requiredSecret('SEPAY_BOOTSTRAP_ROOT_PASSWORD');
  const adminPassword = requiredSecret('SEPAY_BOOTSTRAP_ADMIN_PASSWORD');
  const candidates = [
    { user: 'root', password: rootPassword },
    { user: 'root', password: '' },
    { user: 'sepay_test_admin', password: adminPassword },
  ];
  let connection;
  let lastError;
  for (const candidate of preferAdmin ? candidates.slice(-1) : candidates) {
    setStage('shutdown_authenticate_and_verify_identity');
    try {
      connection = await mysql.createConnection({ host: HOST, port: PORT, user: candidate.user,
        password: candidate.password, ...(candidate.user === 'sepay_test_admin' ? { database: DATABASE } : {}), connectTimeout: 2500 });
      break;
    } catch (error) {
      lastError = error;
      if (error?.code !== 'ER_ACCESS_DENIED_ERROR') throw error;
    }
  }
  if (!connection) throw lastError || Object.assign(new Error(''), { code: 'SHUTDOWN_AUTH_FAILED' });
  try {
    const [rows] = await connection.query(SHUTDOWN_IDENTITY_SQL);
    assertRuntimeIdentity(rows?.[0]);
    const activeAccount = String(rows?.[0]?.authenticated_account || rows?.[0]?.current_user || '').replace(/[`']/g, '').toLowerCase();
    if (!['root@localhost', 'root@127.0.0.1', 'root@::1', 'sepay_test_admin@127.0.0.1'].includes(activeAccount)) {
      throw Object.assign(new Error(''), { code: 'SHUTDOWN_ACCOUNT_SCOPE_UNEXPECTED' });
    }
    setStage('shutdown_request');
    try {
      await connection.query('SHUTDOWN');
    } catch (error) {
      if (!['PROTOCOL_CONNECTION_LOST', 'ECONNRESET', 'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR'].includes(error?.code)) throw error;
    }
    process.stdout.write('SEPAY_TEST_SHUTDOWN: request sent to the identity-verified Test instance.\n');
  } finally {
    try { await connection.end(); } catch { /* The server may have closed the session for SHUTDOWN. */ }
  }
}

async function main() {
  setStage('dispatch');
  const mode = process.argv[2];
  if (mode === 'bootstrap') return bootstrap();
  if (mode === 'verify-auth') return verifyAuth();
  if (mode === 'inspect-app-grants') return inspectAppGrants();
  if (mode === 'verify') return verify();
  if (mode === 'load-fixtures') return loadFixtures();
  if (mode === 'shutdown-admin') return shutdownTestInstance(true);
  if (mode === 'shutdown') return shutdownTestInstance();
  throw new Error('INVALID_MODE');
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(safeFailureSummary(error) + '\n');
    process.exitCode = 1;
  });
}

module.exports = { BOOTSTRAP_IDENTITY_SQL, SHUTDOWN_IDENTITY_SQL, safeErrorCode, safeFailureSummary, safeTechnicalCause, safeGrantForReport, validateRootHostScope, pendingRootAccounts, assertAdminGrants, compoundFixtureSql };

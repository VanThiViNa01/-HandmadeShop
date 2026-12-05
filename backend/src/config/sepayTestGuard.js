'use strict';

const EXPECTED = Object.freeze({
    host: '127.0.0.1',
    port: 13308,
    database: 'handmade_sepay_test',
    user: 'sepay_test_app',
    datadir: 'd:/handmadeshop_sepaytest/instance_20261203_v2/data',
    httpPort: 13000,
    bindHost: '127.0.0.1'
});

const SAFE_DML_PRIVILEGES = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE']);

function failure(code) {
    return Object.assign(new Error(code), { code });
}

function configureSepayTestEnvironment(env = process.env) {
    const password = env.SEPAY_TEST_DB_PASSWORD;
    if (typeof password !== 'string' || password.length === 0) {
        throw failure('SEPAY_TEST_PASSWORD_REQUIRED');
    }

    // Pin every connection/listener target. Never inherit DB_* values or dotenv values.
    env.SEPAY_TEST_MODE = '1';
    env.DB_HOST = EXPECTED.host;
    env.DB_PORT = String(EXPECTED.port);
    env.DB_NAME = EXPECTED.database;
    env.DB_USER = EXPECTED.user;
    env.DB_PASSWORD = password;
    env.PORT = String(EXPECTED.httpPort);
    env.HANDMADE_TEST_BIND_HOST = EXPECTED.bindHost;
    delete env.SEPAY_TEST_DB_PASSWORD;
    return env;
}

function assertSepayTestProcessEnvironment(env = process.env) {
    if (env.SEPAY_TEST_MODE !== '1'
        || env.DB_HOST !== EXPECTED.host
        || env.DB_PORT !== String(EXPECTED.port)
        || env.DB_NAME !== EXPECTED.database
        || env.DB_USER !== EXPECTED.user
        || typeof env.DB_PASSWORD !== 'string' || env.DB_PASSWORD.length === 0
        || env.PORT !== String(EXPECTED.httpPort)
        || env.HANDMADE_TEST_BIND_HOST !== EXPECTED.bindHost) {
        throw failure('SEPAY_TEST_CONFIG_REJECTED');
    }
}

function normalizeDatadir(value) {
    return String(value || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function readGrantText(row) {
    if (!row || typeof row !== 'object') return '';
    const value = Object.values(row)[0];
    return typeof value === 'string' ? value : '';
}

function isAllowedGrant(grantText) {
    const grant = String(grantText || '').replace(/`/g, '').replace(/\s+/g, ' ').trim();
    if (/^GRANT USAGE ON \*\.\* TO\b/i.test(grant) && !/WITH GRANT OPTION/i.test(grant)) return true;

    const match = /^GRANT\s+(.+?)\s+ON\s+([A-Za-z0-9_]+)\.\*\s+TO\b/i.exec(grant);
    if (!match || match[2].toLowerCase() !== EXPECTED.database || /WITH GRANT OPTION/i.test(grant)) return false;

    const privileges = match[1].split(',').map((privilege) => privilege.trim().toUpperCase());
    return privileges.length > 0 && privileges.every((privilege) => SAFE_DML_PRIVILEGES.has(privilege));
}

function assertIdentity(identity) {
    const currentUser = String(identity?.current_user || '');
    const actualAccount = currentUser.replace(/[`']/g, '').toLowerCase();
    const actualRole = String(identity?.current_role ?? 'NONE').toUpperCase();
    if (Number(identity?.port) !== EXPECTED.port
        || String(identity?.database_name || '') !== EXPECTED.database
        || normalizeDatadir(identity?.datadir) !== EXPECTED.datadir
        || actualAccount !== `${EXPECTED.user}@${EXPECTED.host}`
        || !['NONE', 'NULL', ''].includes(actualRole)) {
        throw failure('SEPAY_TEST_IDENTITY_MISMATCH');
    }
}

function assertTestGrants(grantRows) {
    const grants = Array.isArray(grantRows) ? grantRows.map(readGrantText) : [];
    if (grants.length === 0 || grants.some((grant) => !isAllowedGrant(grant))) {
        throw failure('SEPAY_TEST_GRANTS_TOO_BROAD');
    }
}

async function verifySepayTestConnection(connection) {
    try {
        const [rows] = await connection.query(`SELECT @@port AS port, @@datadir AS datadir,
            DATABASE() AS database_name, CURRENT_USER() AS \`current_user\`, CURRENT_ROLE() AS \`current_role\``);
        assertIdentity(rows?.[0]);
    } catch (error) {
        if (error?.code === 'SEPAY_TEST_IDENTITY_MISMATCH') throw error;
        throw failure('SEPAY_TEST_IDENTITY_QUERY_FAILED');
    }

    try {
        const [grants] = await connection.query('SHOW GRANTS');
        assertTestGrants(grants);
    } catch (error) {
        if (error?.code === 'SEPAY_TEST_GRANTS_TOO_BROAD') throw error;
        throw failure('SEPAY_TEST_GRANTS_QUERY_FAILED');
    }
}

async function verifySepayTestPool(pool) {
    assertSepayTestProcessEnvironment();
    let connection;
    try {
        connection = await pool.getConnection();
        await verifySepayTestConnection(connection);
    } catch (error) {
        if (String(error?.code || '').startsWith('SEPAY_TEST_')) throw error;
        throw failure('SEPAY_TEST_CONNECTION_FAILED');
    } finally {
        connection?.release();
    }
}

module.exports = {
    EXPECTED,
    assertSepayTestProcessEnvironment,
    assertIdentity,
    assertTestGrants,
    configureSepayTestEnvironment,
    isAllowedGrant,
    normalizeDatadir,
    verifySepayTestConnection,
    verifySepayTestPool
};

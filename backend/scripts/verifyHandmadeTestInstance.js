/** Phase 5B standalone probe. No dotenv, no application pool, no production credentials.
 * Explicit --instance-root and --provision or --verify are required.
 * All SQL mutations/transaction commands revalidate the exact isolated server.
 * --provision refuses any existing target database and never drops anything.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const crypto = require('node:crypto');
const normalize = value => String(value).replaceAll(String.fromCharCode(92), '/').replace(/[/]+$/, '').toLowerCase();
function validateIdentity(row, expected, database) {
    assert.equal(Number(row.port), 13306, 'Wrong port');
    assert.equal(Number(row.server_id), 513306, 'Wrong server ID');
    assert.equal(row.bind_address, '127.0.0.1', 'Wrong listener');
    assert.match(row.version, /^11\.5\.2-MariaDB/, 'Wrong version');
    for (const key of ['datadir','basedir','pid_file','tmpdir','log_error']) assert.equal(normalize(row[key]), normalize(expected[key]), 'Wrong ' + key);
    assert.equal(row.database_name, database, 'Wrong database');
}
async function main(args) {
    const mode = args[0], instanceRoot = args[2];
    assert.ok(['--provision','--verify'].includes(mode) && args[1] === '--instance-root' && args.length === 3, 'Explicit mode and instance root required');
    assert.ok(instanceRoot && normalize(instanceRoot).startsWith('d:/handmadeshop_testmariadb/instance_'), 'Refuse non-test instance path');
    const root = fs.realpathSync(instanceRoot);
    assert.equal(normalize(root), normalize(instanceRoot), 'Instance root must not redirect');
    const readJson = relative => JSON.parse(fs.readFileSync(path.join(root, relative), 'utf8').replace(/^\uFEFF/, ''));
    const manifest = readJson('instance.json'), credentials = readJson('config/test-credentials.private.json'), launcher = readJson('run/launcher.json');
    assert.equal(manifest.port, 13306); assert.equal(manifest.database, 'handmade_shop_test'); assert.equal(credentials.host, '127.0.0.1'); assert.equal(credentials.port, 13306); assert.equal(credentials.database, manifest.database);
    assert.equal(credentials.rootUser, 'root'); assert.equal(credentials.appUser, 'handmade_test');
    const expected = { datadir: path.join(root, 'data'), basedir: path.join(root, 'runtime'), pid_file: path.join(root, 'run/mariadb.pid'), tmpdir: path.join(root, 'tmp'), log_error: path.join(root, 'logs/mariadb-error.log') };
    assert.equal(normalize(manifest.datadir), normalize(expected.datadir));
    for (const key of ['datadir','basedir','tmpdir']) assert.equal(normalize(fs.realpathSync(expected[key])), normalize(expected[key]), 'Redirected path');
    const writes = [];
    async function identity(connection, database) {
        assert.equal(connection.config.host, '127.0.0.1'); assert.equal(connection.config.port, 13306);
        assert.equal(connection.connection.stream.remotePort, 13306);
        const [rows] = await connection.query('SELECT @@port AS port, @@server_id AS server_id, @@bind_address AS bind_address, VERSION() AS version, @@datadir AS datadir, @@basedir AS basedir, @@pid_file AS pid_file, @@tmpdir AS tmpdir, @@log_error AS log_error, DATABASE() AS database_name');
        validateIdentity(rows[0], expected, database);
        assert.equal(Number(fs.readFileSync(expected.pid_file, 'utf8').trim()), launcher.pid, 'PID mismatch');
        return rows[0];
    }
    async function write(connection, database, label, sql, params = []) {
        await identity(connection, database);
        await connection.query(sql, params);
        writes.push({ operation: label, database, targetDatabase: manifest.database, port: 13306, verified: true });
    }
    const base = { host: '127.0.0.1', port: 13306, connectTimeout: 5000, multipleStatements: false };
    let admin, app;
    try {
        admin = await mysql.createConnection({ ...base, user: credentials.rootUser, password: credentials.rootPassword });
        const server = await identity(admin, null);
        const [existing] = await admin.query('SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [manifest.database]);
        if (mode === '--provision') {
            assert.equal(existing.length, 0, 'Target database already exists; no overwrite or cleanup is allowed');
            const [users] = await admin.query("SELECT User, Host FROM mysql.user WHERE User = 'handmade_test'");
            assert.equal(users.length, 0, 'Test account already exists; refuse to overwrite');
            await write(admin, null, 'CREATE_TEST_DATABASE', 'CREATE DATABASE handmade_shop_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
            await write(admin, null, 'CREATE_TEST_ACCOUNT', "CREATE USER 'handmade_test'@'127.0.0.1' IDENTIFIED BY ?", [credentials.appPassword]);
            await write(admin, null, 'GRANT_TEST_DATABASE_ONLY', "GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES ON handmade_shop_test.* TO 'handmade_test'@'127.0.0.1'");
        } else assert.equal(existing.length, 1, 'Target test database is missing');
        app = await mysql.createConnection({ ...base, user: credentials.appUser, password: credentials.appPassword, database: manifest.database });
        await identity(app, manifest.database);
        const [account] = await app.query('SELECT CURRENT_USER() AS authenticated_user');
        assert.equal(account[0].authenticated_user, 'handmade_test@127.0.0.1');
        if (mode === '--provision') {
            await write(app, manifest.database, 'CREATE_PROBE_TABLE', 'CREATE TABLE phase5b_probe (id INT PRIMARY KEY, label VARCHAR(80) NOT NULL UNIQUE, amount DECIMAL(12,2) NOT NULL) ENGINE=InnoDB');
            await write(app, manifest.database, 'BEGIN_COMMIT_TEST', 'START TRANSACTION');
            await write(app, manifest.database, 'INSERT_SYNTHETIC_COMMITTED', 'INSERT INTO phase5b_probe (id, label, amount) VALUES (1, ?, ?)', ['SYNTHETIC_COMMITTED', '150000.00']);
            await write(app, manifest.database, 'COMMIT', 'COMMIT');
            await write(app, manifest.database, 'BEGIN_ROLLBACK_TEST', 'START TRANSACTION');
            await write(app, manifest.database, 'INSERT_SYNTHETIC_ROLLBACK', 'INSERT INTO phase5b_probe (id, label, amount) VALUES (2, ?, ?)', ['SYNTHETIC_ROLLED_BACK', '75000.00']);
            await write(app, manifest.database, 'UPDATE_SYNTHETIC_ROLLBACK', 'UPDATE phase5b_probe SET amount = ? WHERE id = 1', ['999999.00']);
            const [during] = await app.query('SELECT id, amount FROM phase5b_probe ORDER BY id');
            assert.equal(during.length, 2); assert.equal(during[0].amount, '999999.00');
            await write(app, manifest.database, 'ROLLBACK', 'ROLLBACK');
        }
        const [rows] = await app.query('SELECT id, label, amount FROM phase5b_probe ORDER BY id');
        assert.equal(rows.length, 1); assert.equal(rows[0].id, 1); assert.equal(rows[0].amount, '150000.00'); assert.equal(rows[0].label, 'SYNTHETIC_COMMITTED');
        const [tables] = await app.query('SELECT TABLE_NAME, ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME', [manifest.database]);
        if (mode === '--provision') assert.deepEqual(tables.map(t => t.TABLE_NAME), ['phase5b_probe']);
        const probe = tables.find(t => t.TABLE_NAME === 'phase5b_probe'); assert.ok(probe); assert.equal(probe.ENGINE, 'InnoDB');
        const [schemaPrivileges] = await admin.query("SELECT TABLE_SCHEMA, PRIVILEGE_TYPE FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE = ? ORDER BY TABLE_SCHEMA, PRIVILEGE_TYPE", ["'handmade_test'@'127.0.0.1'"]);
        assert.ok(schemaPrivileges.length > 0 && schemaPrivileges.every(row => row.TABLE_SCHEMA === manifest.database));
        const [globalPrivileges] = await admin.query('SELECT PRIVILEGE_TYPE FROM information_schema.USER_PRIVILEGES WHERE GRANTEE = ?', ["'handmade_test'@'127.0.0.1'"]);
        assert.ok(globalPrivileges.every(row => row.PRIVILEGE_TYPE === 'USAGE'), 'Unexpected global privileges');
        // Read metadata on the NEW instance only; do not inspect or repair source tables.
        await admin.query('SELECT COUNT(*) AS routines FROM information_schema.ROUTINES');
        await admin.query('SELECT COUNT(*) AS events FROM information_schema.EVENTS');
        const envText = 'DB_HOST=127.0.0.1\nDB_PORT=13306\nDB_NAME=handmade_shop_test\nDB_USER=handmade_test\nDB_PASSWORD=' + credentials.appPassword + '\nHANDMADE_V2_ENABLED=false\n';
        if (mode === '--provision') fs.writeFileSync(path.join(root, 'config/backend.test.env'), envText, { flag: 'wx' });
        const report = { mode, passed: true, version: server.version, host: '127.0.0.1', port: 13306, pid: launcher.pid, ...expected, database: manifest.database, authenticatedUser: account[0].authenticated_user, committedRows: rows.length, committedAmount: rows[0].amount, rollbackInsertedRowAbsent: true, rollbackUpdateRestored: true, tables, schemaPrivileges, globalPrivileges, sourceDataCopied: false, handmadeV2Enabled: false, writes };
        const output = path.join(root, 'evidence', (mode === '--provision' ? 'provision-result-' : 'verify-result-') + crypto.randomBytes(6).toString('hex') + '.json');
        fs.writeFileSync(output, JSON.stringify(report, null, 2), { flag: 'wx' });
        console.log(JSON.stringify(report, null, 2));
    } finally { if (app) await app.end(); if (admin) await admin.end(); }
}
module.exports = { validateIdentity };
if (require.main === module) main(process.argv.slice(2)).catch(error => {
    // Never print a driver error object: it may embed SQL or credentials.
    console.error(JSON.stringify({ passed: false, code: error.code || error.name, message: 'Isolated probe stopped. No automatic repair, retry, cleanup or production fallback was performed.' })); process.exitCode = 1;
});

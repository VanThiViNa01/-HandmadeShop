'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    assertIdentity,
    assertSepayTestProcessEnvironment,
    assertTestGrants,
    configureSepayTestEnvironment,
    normalizeDatadir,
    verifySepayTestConnection
} = require('../src/config/sepayTestGuard');

const baseIdentity = {
    port: 13308,
    datadir: 'D:\\HandmadeShop_SePayTest\\instance_20261203_v2\\data\\',
    database_name: 'handmade_sepay_test',
    current_user: 'sepay_test_app@127.0.0.1',
    current_role: 'NONE'
};

function validEnv() {
    return {
        SEPAY_TEST_DB_PASSWORD: 'test-only-fake-password',
        DB_HOST: 'some-other-host', DB_PORT: '3306', DB_NAME: 'handmade_shop',
        DB_USER: 'root', DB_PASSWORD: 'must-be-overwritten', PORT: '3000'
    };
}

test('pins all DB and HTTP targets to SePay Test and consumes the dedicated password variable', () => {
    const env = validEnv();
    configureSepayTestEnvironment(env);
    assert.equal(env.SEPAY_TEST_MODE, '1');
    assert.equal(env.DB_HOST, '127.0.0.1');
    assert.equal(env.DB_PORT, '13308');
    assert.equal(env.DB_NAME, 'handmade_sepay_test');
    assert.equal(env.DB_USER, 'sepay_test_app');
    assert.equal(env.DB_PASSWORD, 'test-only-fake-password');
    assert.equal(env.PORT, '13000');
    assert.equal(env.HANDMADE_TEST_BIND_HOST, '127.0.0.1');
    assert.equal(Object.hasOwn(env, 'SEPAY_TEST_DB_PASSWORD'), false);
    assert.doesNotThrow(() => assertSepayTestProcessEnvironment(env));
});

test('requires the dedicated test password and rejects incomplete/mismatched process config', () => {
    assert.throws(() => configureSepayTestEnvironment({}), { code: 'SEPAY_TEST_PASSWORD_REQUIRED' });
    assert.throws(() => assertSepayTestProcessEnvironment({ SEPAY_TEST_MODE: '1' }), { code: 'SEPAY_TEST_CONFIG_REJECTED' });
});

test('normalizes the expected Windows datadir without accepting another instance', () => {
    assert.equal(normalizeDatadir(baseIdentity.datadir), 'd:/handmadeshop_sepaytest/instance_20261203_v2/data');
    assert.doesNotThrow(() => assertIdentity(baseIdentity));
    for (const patch of [
        { port: 3306 },
        { database_name: 'handmade_shop' },
        { datadir: 'D:\\other\\data' },
        { current_user: 'root@localhost' },
        { current_user: 'sepay_test_app@localhost' },
        { current_user: 'sepay_test_app@%' },
        { current_role: 'admin_role' }
    ]) {
        assert.throws(() => assertIdentity({ ...baseIdentity, ...patch }), { code: 'SEPAY_TEST_IDENTITY_MISMATCH' });
    }
});

test('allows only USAGE globally and DML grants on the one test schema', () => {
    assert.doesNotThrow(() => assertTestGrants([
        { grant: "GRANT USAGE ON *.* TO 'sepay_test_app'@'localhost'" },
        { grant: "GRANT SELECT, INSERT, UPDATE, DELETE ON `handmade_sepay_test`.* TO 'sepay_test_app'@'localhost'" }
    ]));
    for (const grant of [
        "GRANT SELECT ON `handmade_shop`.* TO 'sepay_test_app'@'localhost'",
        "GRANT ALL PRIVILEGES ON `handmade_sepay_test`.* TO 'sepay_test_app'@'localhost'",
        "GRANT SELECT ON *.* TO 'sepay_test_app'@'localhost'",
        "GRANT `admin_role` TO 'sepay_test_app'@'localhost'",
        "GRANT SELECT ON `handmade_sepay_test`.* TO 'sepay_test_app'@'localhost' WITH GRANT OPTION"
    ]) {
        assert.throws(() => assertTestGrants([{ grant }]), { code: 'SEPAY_TEST_GRANTS_TOO_BROAD' });
    }
});

test('runs identity and grant preflight on the same connection before server listen', async () => {
    const queries = [];
    const connection = {
        async query(sql) {
            queries.push(sql);
            if (sql.startsWith('SELECT')) return [[baseIdentity], []];
            if (sql === 'SHOW GRANTS') return [[
                { grant: "GRANT USAGE ON *.* TO 'sepay_test_app'@'localhost'" },
                { grant: "GRANT SELECT, INSERT, UPDATE, DELETE ON `handmade_sepay_test`.* TO 'sepay_test_app'@'localhost'" }
            ], []];
            throw new Error('unexpected query');
        }
    };
    await verifySepayTestConnection(connection);
    assert.equal(queries.length, 2);
    assert.match(queries[0], /CURRENT_USER\(\)/);
    assert.equal(queries[1], 'SHOW GRANTS');
});

test('blocks before listen when identity query or grant inspection fails', async () => {
    const badIdentity = { query: async () => [[{ ...baseIdentity, port: 3306 }], []] };
    await assert.rejects(() => verifySepayTestConnection(badIdentity), { code: 'SEPAY_TEST_IDENTITY_MISMATCH' });
    const noGrants = {
        async query(sql) {
            return sql.startsWith('SELECT') ? [[baseIdentity], []] : [[], []];
        }
    };
    await assert.rejects(() => verifySepayTestConnection(noGrants), { code: 'SEPAY_TEST_GRANTS_TOO_BROAD' });
    const queryFailure = { query: async () => { throw new Error('must not leak details'); } };
    await assert.rejects(() => verifySepayTestConnection(queryFailure), { code: 'SEPAY_TEST_IDENTITY_QUERY_FAILED' });
});

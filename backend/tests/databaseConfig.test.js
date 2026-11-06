const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../src/config/database'), 'utf8');
function load(env) {
    let captured, dotenvCalls = 0;
    const sandbox = { module: { exports: {} }, process: { env }, require(name) {
        if (name === 'mysql2/promise') return { createPool(config) { captured = config; return { fake: true }; } };
        if (name === 'dotenv') return { config() { dotenvCalls++; } };
        throw Error('Unexpected dependency');
    } };
    vm.runInNewContext(source, sandbox);
    return { captured, dotenvCalls, exported: sandbox.module.exports };
}
test('database port defaults to 3306 and keeps production connection fields unchanged', () => {
    const env = { DB_HOST: 'localhost', DB_NAME: 'handmade_shop', DB_USER: 'test-placeholder', DB_PASSWORD: 'mock-only' };
    const { captured: c, dotenvCalls, exported } = load(env);
    assert.equal(c.port, 3306); assert.equal(c.host, env.DB_HOST); assert.equal(c.user, env.DB_USER); assert.equal(c.password, env.DB_PASSWORD); assert.equal(c.database, env.DB_NAME); assert.equal(c.connectionLimit, 10); assert.equal(c.waitForConnections, true); assert.equal(dotenvCalls, 1); assert.equal(exported.fake, true);
});
test('isolated configuration accepts 13306 and does not override host/name', () => {
    const env = { DB_PORT: '13306', DB_HOST: '127.0.0.1', DB_NAME: 'handmade_shop_test' };
    const { captured: c } = load(env); assert.equal(c.port, 13306); assert.equal(c.host, env.DB_HOST); assert.equal(c.database, env.DB_NAME);
});
test('empty DB_PORT keeps the original mysql2 default', () => { assert.equal(load({ DB_PORT: '' }).captured.port, 3306); });
test('invalid explicit ports cannot silently connect to 3306', () => {
    for (const DB_PORT of ['0','65536','-1','3306abc','13306.5',' 13306','Infinity','NaN']) assert.throws(() => load({ DB_PORT }), /DB_PORT/);
    assert.equal(load({ DB_PORT: '1' }).captured.port, 1); assert.equal(load({ DB_PORT: '65535' }).captured.port, 65535);
});

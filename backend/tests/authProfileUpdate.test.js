const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { createUpdateMe } = require('../src/controllers/authController');
const { verifyToken } = require('../src/middleware/authMiddleware');

function createHarness({ userId = 42 } = {}) {
    const state = {
        user: { id: userId, full_name: 'Tên cũ', email: 'readonly@example.test', phone: '0900000000', role: 'customer', status: 'active' },
        updates: [],
    };
    const columns = [
        { COLUMN_NAME: 'full_name', DATA_TYPE: 'varchar', CHARACTER_MAXIMUM_LENGTH: 120, IS_NULLABLE: 'NO' },
        { COLUMN_NAME: 'phone', DATA_TYPE: 'varchar', CHARACTER_MAXIMUM_LENGTH: 20, IS_NULLABLE: 'YES' },
    ];
    const db = {
        async execute(sql, params = []) {
            if (sql.includes('information_schema.COLUMNS')) return [columns];
            if (sql.startsWith('SELECT id, full_name')) return [state.user.id === Number(params[0]) ? [{ ...state.user }] : []];
            if (sql.startsWith('UPDATE users SET full_name')) {
                state.updates.push({ sql, params });
                if (state.user.id === Number(params[2])) {
                    state.user.full_name = params[0];
                    state.user.phone = params[1];
                }
                return [{ affectedRows: 1 }];
            }
            throw new Error(`Unexpected query: ${sql}`);
        },
    };
    const controller = createUpdateMe({ db });
    const call = async (body, user = { id: userId, role: 'customer' }) => {
        const req = { body, user };
        const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
        await controller(req, res);
        return res;
    };
    return { state, call };
}

test('customer can update name and phone using schema-derived limits and receives safe profile only', async () => {
    const h = createHarness();
    const response = await h.call({ full_name: '  Tên mới  ', phone: '0901234567' });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.user.full_name, 'Tên mới');
    assert.equal(response.body.user.phone, '0901234567');
    assert.equal(response.body.user.email, 'readonly@example.test');
    assert.equal(Object.hasOwn(response.body.user, 'password'), false);
    assert.equal(Object.hasOwn(response.body.user, 'password_hash'), false);
    assert.deepEqual(h.state.updates[0].params, ['Tên mới', '0901234567', 42]);
});

test('partial updates preserve the other editable field and empty phone clears only when schema allows NULL', async () => {
    const h = createHarness();
    const response = await h.call({ full_name: 'Tên mới' });
    assert.equal(response.body.user.phone, '0900000000');
    const cleared = await h.call({ phone: '' });
    assert.equal(cleared.statusCode, 200);
    assert.equal(cleared.body.user.phone, null);
});

test('empty or overlength name and invalid phone are rejected before UPDATE', async () => {
    for (const body of [{ full_name: '   ' }, { full_name: 'x'.repeat(121) }, { phone: 'abc' }, { phone: '1'.repeat(21) }]) {
        const h = createHarness();
        const response = await h.call(body);
        assert.equal(response.statusCode, 400);
        assert.equal(h.state.updates.length, 0);
        assert(Object.keys(response.body.fields).length > 0);
    }
});

test('another role or user cannot update the customer profile', async () => {
    const h = createHarness();
    assert.equal((await h.call({ full_name: 'Admin' }, { id: 42, role: 'admin' })).statusCode, 403);
    assert.equal(h.state.updates.length, 0);
    const other = createHarness({ userId: 42 });
    const response = await other.call({ full_name: 'Other' }, { id: 900, role: 'customer' });
    assert.equal(response.statusCode, 404);
    assert.equal(other.state.updates.length, 0);
});

test('email, role, password and status cannot be changed through profile API', async () => {
    for (const body of [
        { full_name: 'Name', email: 'attacker@example.test' },
        { role: 'admin' },
        { password: 'new-password' },
        { status: 'blocked' },
        { full_name: 'Name', user_id: 900 },
    ]) {
        const h = createHarness();
        const response = await h.call(body);
        assert.equal(response.statusCode, 400);
        assert.equal(h.state.updates.length, 0);
    }
});

test('invalid JWT is rejected by existing verifyToken middleware before endpoint execution', () => {
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'test-only-secret';
    try {
        const req = { headers: { authorization: 'Bearer invalid-token' } };
        const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
        let proceeded = false;
        verifyToken(req, res, () => { proceeded = true; });
        assert.equal(res.statusCode, 401);
        assert.equal(proceeded, false);
    } finally {
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
    }
});

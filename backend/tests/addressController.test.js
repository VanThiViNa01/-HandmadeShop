const test = require('node:test');
const assert = require('node:assert/strict');
const { createAddressController, validateAddress } = require('../src/controllers/addressController');

function createHarness({ engines = ['InnoDB', 'InnoDB'], coordinateReady = false } = {}) {
    const state = { users: new Set([1, 2]), addresses: [], nextId: 1, lock: Promise.resolve(), statements: [] };
    const coordinateMetadata = (table) => {
        if (!coordinateReady) return [];
        const names = table === 'addresses' ? ['latitude', 'longitude'] : ['shipping_latitude', 'shipping_longitude'];
        return names.map(COLUMN_NAME => ({ COLUMN_NAME, COLUMN_TYPE: 'decimal(10,7)', IS_NULLABLE: 'YES' }));
    };
    const db = {
        execute: async (sql, params = []) => {
            state.statements.push(sql);
            if (sql.includes('COLUMN_NAME IN (?, ?)')) return [coordinateMetadata(params[0])];
            if (sql.includes('information_schema.COLUMNS')) return [[]];
            return [state.addresses.filter((row) => row.user_id === Number(params[0]))];
        },
        async getConnection() {
            let releaseLock = null;
            return {
                async beginTransaction() {},
                async commit() {},
                async rollback() {},
                release() { releaseLock?.(); },
                async execute(sql, params = []) {
                    state.statements.push(sql);
                    if (sql.includes('information_schema.TABLES')) return [[{ TABLE_NAME: 'users', ENGINE: engines[0] }, { TABLE_NAME: 'addresses', ENGINE: engines[1] }]];
                    if (sql.includes('COLUMN_NAME IN (?, ?)')) return [coordinateMetadata(params[0])];
                    if (sql.includes('information_schema.COLUMNS')) return [[]];
                    if (/SELECT id FROM users WHERE id = \? FOR UPDATE/.test(sql)) {
                        const previous = state.lock;
                        let unlock;
                        state.lock = new Promise((resolve) => { unlock = resolve; });
                        await previous;
                        releaseLock = unlock;
                        return [state.users.has(Number(params[0])) ? [{ id: Number(params[0]) }] : []];
                    }
                    if (sql.includes('SELECT COUNT(*) AS total FROM addresses')) return [[{ total: state.addresses.filter((row) => row.user_id === Number(params[0])).length }]];
                    if (sql.startsWith('INSERT INTO addresses')) {
                        const [user_id, receiver_name, receiver_phone, address_line, ward, district, province, is_default, latitude, longitude] = params;
                        const row = { id: state.nextId++, user_id, receiver_name, receiver_phone, address_line, ward, district, province, is_default,
                            latitude: coordinateReady ? latitude : null, longitude: coordinateReady ? longitude : null, created_at: new Date() };
                        state.addresses.push(row);
                        return [{ insertId: row.id }];
                    }
                    if (sql.startsWith('SELECT id, user_id') || sql.startsWith('SELECT id, is_default') || sql.startsWith('SELECT id FROM addresses WHERE id = ? AND user_id = ? FOR UPDATE')) {
                        const row = state.addresses.find((item) => item.id === Number(params[0]) && item.user_id === Number(params[1]));
                        return [row ? [{ ...row }] : []];
                    }
                    if (sql.startsWith('SELECT id FROM addresses WHERE user_id = ? ORDER BY')) {
                        const rows = state.addresses.filter((row) => row.user_id === Number(params[0])).sort((a, b) => b.created_at - a.created_at || b.id - a.id);
                        return [rows.slice(0, 1).map(({ id }) => ({ id }))];
                    }
                    if (sql.startsWith('SELECT id, user_id')) return [[]];
                    if (sql.startsWith('SELECT')) {
                        let rows = state.addresses;
                        if (sql.includes('WHERE id = ? AND user_id = ?')) rows = rows.filter((row) => row.id === Number(params[0]) && row.user_id === Number(params[1]));
                        else if (sql.includes('WHERE user_id = ?')) rows = rows.filter((row) => row.user_id === Number(params[0]));
                        return [rows.map((row) => ({ ...row }))];
                    }
                    if (sql.startsWith('UPDATE addresses SET is_default = 0 WHERE user_id = ? AND id <> ?')) {
                        for (const row of state.addresses) if (row.user_id === Number(params[0]) && row.id !== Number(params[1])) row.is_default = 0;
                        return [{ affectedRows: 1 }];
                    }
                    if (sql.startsWith('UPDATE addresses SET is_default = 0 WHERE user_id = ?')) {
                        for (const row of state.addresses) if (row.user_id === Number(params[0])) row.is_default = 0;
                        return [{ affectedRows: 1 }];
                    }
                    if (sql.startsWith('UPDATE addresses SET is_default = 1 WHERE id = ? AND user_id = ?')) {
                        const row = state.addresses.find((item) => item.id === Number(params[0]) && item.user_id === Number(params[1]));
                        if (row) row.is_default = 1;
                        return [{ affectedRows: row ? 1 : 0 }];
                    }
                    if (sql.startsWith('UPDATE addresses SET receiver_name')) {
                        const [receiver_name, receiver_phone, address_line, ward, district, province, is_default, latitude, longitude, id, user_id] = coordinateReady
                            ? params : [...params.slice(0, 7), undefined, undefined, ...params.slice(7)];
                        const row = state.addresses.find((item) => item.id === Number(id) && item.user_id === Number(user_id));
                        if (row) Object.assign(row, { receiver_name, receiver_phone, address_line, ward, district, province, is_default,
                            ...(coordinateReady ? { latitude, longitude } : {}) });
                        return [{ affectedRows: row ? 1 : 0 }];
                    }
                    if (sql.startsWith('DELETE FROM addresses')) {
                        const before = state.addresses.length;
                        state.addresses = state.addresses.filter((row) => !(row.id === Number(params[0]) && row.user_id === Number(params[1])));
                        return [{ affectedRows: before - state.addresses.length }];
                    }
                    throw new Error(`Unexpected SQL in test: ${sql}`);
                },
            };
        },
    };
    const controller = createAddressController({ db });
    const call = async (method, { id = 1, role = 'customer' } = {}, body = {}, params = {}) => {
        const req = { user: { id, role }, body, params };
        const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
        await controller[method](req, res);
        return res;
    };
    return { state, call };
}

const valid = (extra = {}) => ({ receiver_name: 'Nguyen A', receiver_phone: '0900000000', address_line: '12 Nguyen Hue', ward: 'Ben Nghe', district: 'Quan 1', province: 'TP HCM', ...extra });

test('address validation enforces schema lengths, required fields and phone shape', () => {
    assert.equal(validateAddress(valid()).receiver_name, 'Nguyen A');
    for (const patch of [valid({ receiver_name: 'x'.repeat(101) }), valid({ receiver_phone: '1'.repeat(21) }), valid({ address_line: 'x'.repeat(256) }), valid({ province: 'x'.repeat(101) }), valid({ receiver_phone: 'abc' }), valid({ address_line: ' ' })]) {
        assert.throws(() => validateAddress(patch), { status: 400 });
    }
});

test('customer can add and update only their own address; first address becomes default', async () => {
    const h = createHarness();
    const created = await h.call('create', {}, valid());
    assert.equal(created.statusCode, 201);
    assert.equal(created.body.data.is_default, 1);
    const updated = await h.call('update', {}, valid({ receiver_name: 'Nguyen B', is_default: 1 }), { id: created.body.data.id });
    assert.equal(updated.body.data.receiver_name, 'Nguyen B');
    const stranger = await h.call('update', { id: 2 }, valid(), { id: created.body.data.id });
    assert.equal(stranger.statusCode, 404);
    assert.equal(h.state.addresses[0].receiver_name, 'Nguyen B');
});

test('new two-level addresses store no district, while updates preserve a legacy district when omitted', async () => {
    const h = createHarness();
    const created = await h.call('create', {}, valid({ district: 'Quận cũ' }));
    assert.equal(created.statusCode, 201);
    assert.equal(created.body.data.district, null);

    // Simulate an address written before the two-level form was introduced.
    h.state.addresses[0].district = 'Quận lịch sử';
    const updated = await h.call('update', {}, valid({ district: undefined, receiver_name: 'Nguyen Updated' }), { id: created.body.data.id });
    assert.equal(updated.statusCode, 200);
    assert.equal(updated.body.data.district, 'Quận lịch sử');

    const updatedWithBlankLegacyField = await h.call('update', {}, valid({ district: '', receiver_name: 'Nguyen Again' }), { id: created.body.data.id });
    assert.equal(updatedWithBlankLegacyField.body.data.district, 'Quận lịch sử');
});

test('list is scoped to the authenticated customer and invalid input does not write', async () => {
    const h = createHarness();
    await h.call('create', {}, valid());
    await h.call('create', { id: 2 }, valid({ receiver_name: 'Customer Two' }));
    const list = await h.call('list', { id: 2 });
    assert.deepEqual(list.body.data.map((row) => row.receiver_name), ['Customer Two']);
    const writeCount = h.state.statements.filter((sql) => /^(INSERT|UPDATE|DELETE)/i.test(sql.trim())).length;
    const invalid = await h.call('create', {}, valid({ address_line: 'x'.repeat(256) }));
    assert.equal(invalid.statusCode, 400);
    assert.equal(h.state.statements.filter((sql) => /^(INSERT|UPDATE|DELETE)/i.test(sql.trim())).length, writeCount);
});

test('write API fails closed when tables cannot support transactional locking', async () => {
    const h = createHarness({ engines: ['InnoDB', 'MyISAM'] });
    const response = await h.call('create', {}, valid());
    assert.equal(response.statusCode, 503);
    assert.equal(h.state.addresses.length, 0);
    assert.equal(h.state.statements.some((sql) => /^(INSERT|UPDATE|DELETE)/i.test(sql.trim())), false);
});

test('admin and unauthenticated contexts cannot use customer address controller', async () => {
    const h = createHarness();
    assert.equal((await h.call('create', { role: 'admin' }, valid())).statusCode, 403);
    const req = { user: null, params: {}, body: {} };
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    await h.call('list', { id: 0, role: 'customer' });
    const { createAddressController } = require('../src/controllers/addressController');
    await createAddressController({ db: { execute: async () => [[]] } }).list(req, res);
    assert.equal(res.statusCode, 401);
});

test('default changes are serialized by customer lock and deleting default promotes remaining address', async () => {
    const h = createHarness();
    const first = await h.call('create', {}, valid());
    const second = await h.call('create', {}, valid({ receiver_name: 'Nguyen B', is_default: 0 }));
    const [left, right] = await Promise.all([
        h.call('setDefault', {}, {}, { id: first.body.data.id }),
        h.call('setDefault', {}, {}, { id: second.body.data.id }),
    ]);
    assert.equal(left.statusCode, 200);
    assert.equal(right.statusCode, 200);
    assert.equal(h.state.addresses.filter((row) => row.is_default === 1).length, 1);
    const defaultAddress = h.state.addresses.find((row) => row.is_default === 1);
    const removed = await h.call('remove', {}, {}, { id: defaultAddress.id });
    assert.equal(removed.statusCode, 200);
    assert.equal(h.state.addresses.filter((row) => row.is_default === 1).length, 1);
});

test('another customer cannot delete or select a default address they do not own', async () => {
    const h = createHarness();
    const created = await h.call('create', {}, valid());
    const deleted = await h.call('remove', { id: 2 }, {}, { id: created.body.data.id });
    const selected = await h.call('setDefault', { id: 2 }, {}, { id: created.body.data.id });
    assert.equal(deleted.statusCode, 404);
    assert.equal(selected.statusCode, 404);
    assert.equal(h.state.addresses.length, 1);
});

test('address actions never write order or cart records; order address remains an independent snapshot', async () => {
    const h = createHarness();
    const created = await h.call('create', {}, valid());
    await h.call('update', {}, valid({ receiver_name: 'Updated recipient' }), { id: created.body.data.id });
    await h.call('remove', {}, {}, { id: created.body.data.id });
    assert.equal(h.state.statements.some((sql) => /\b(orders|order_items|cart_items)\b/i.test(sql)), false);
});

test('address pin persists only as a paired coordinate and clears when address text changes', async () => {
    const h = createHarness({ coordinateReady: true });
    const created = await h.call('create', {}, valid({ latitude: 16.02, longitude: 108.12 }));
    assert.equal(created.statusCode, 201);
    assert.equal(created.body.data.latitude, 16.02);
    assert.equal(created.body.data.longitude, 108.12);
    const partial = await h.call('create', {}, valid({ latitude: 16.02 }));
    assert.equal(partial.statusCode, 400);
    const edited = await h.call('update', {}, valid({ address_line: 'Nhà khác' }), { id: created.body.data.id });
    assert.equal(edited.body.data.latitude, null);
    assert.equal(edited.body.data.longitude, null);
});

test('zero coordinates are stored and editing recipient fields preserves the saved pin', async () => {
    const h = createHarness({ coordinateReady: true });
    const created = await h.call('create', {}, valid({ latitude: 0, longitude: 0 }));
    assert.equal(created.statusCode, 201);
    assert.equal(created.body.data.latitude, 0);
    assert.equal(created.body.data.longitude, 0);

    const edited = await h.call('update', {}, valid({ receiver_name: 'Nguyen Updated', receiver_phone: '0911111111', district: '' }), { id: created.body.data.id });
    assert.equal(edited.statusCode, 200);
    assert.equal(edited.body.data.latitude, 0);
    assert.equal(edited.body.data.longitude, 0);
    const reloaded = await h.call('list');
    assert.equal(reloaded.body.data[0].latitude, 0);
    assert.equal(reloaded.body.data[0].longitude, 0);
});

test('address coordinate write is rejected without columns, while text-only address remains supported', async () => {
    const h = createHarness();
    const oldFlow = await h.call('create', {}, valid());
    assert.equal(oldFlow.statusCode, 201);
    const pinFlow = await h.call('create', {}, valid({ latitude: 16.02, longitude: 108.12 }));
    assert.equal(pinFlow.statusCode, 503);
    assert.equal(h.state.addresses.length, 1);
});

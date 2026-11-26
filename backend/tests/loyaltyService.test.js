const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateEarnedPoints, environmentFromRuntime, createLoyaltyService } = require('../src/services/loyaltyService');
const { requireLoyaltyVoucherOwner } = require('../src/services/voucherService');

test('earn calculation floors eligible merchandise subtotal and excludes shipping', () => {
    assert.equal(calculateEarnedPoints('9999.99'), 0);
    assert.equal(calculateEarnedPoints('10000.00'), 1);
    assert.equal(calculateEarnedPoints('30999.99'), 3);
    assert.equal(calculateEarnedPoints('20000.00', '10000.00', 2), 4);
});

test('environment is resolved from backend runtime only', () => {
    assert.equal(environmentFromRuntime({ NODE_ENV: 'production' }), 'production');
    assert.equal(environmentFromRuntime({ NODE_ENV: 'development', LOYALTY_ENVIRONMENT: 'production' }), 'demo');
    assert.equal(environmentFromRuntime({}), 'demo');
});

test('completion award is transactional/idempotent at the locked order boundary', async () => {
    const ledger = new Map();
    let accountAvailable = 0;
    let accountTotal = 0;
    const calls = [];
    const connection = { execute: async (sql, params) => {
        calls.push(sql);
        if (sql.includes('FROM payments WHERE order_id=?')) return [[{ id: 10, amount: '100000.00', status: 'paid', confirmed_by: null, confirmation_key: null }]];
        if (sql.includes('FROM loyalty_settings')) return [[{ earning_step_amount: '10000.00', points_per_step: 1 }]];
        if (sql.includes('INSERT INTO loyalty_accounts')) return [{ affectedRows: 1 }];
        if (sql.includes('SELECT id FROM loyalty_accounts')) return [[{ id: 7 }]];
        if (sql.includes("transaction_type='earn'")) return [ledger.has(params[0]) ? [{ id: 30, points_delta: ledger.get(params[0]) }] : []];
        if (sql.includes('UPDATE loyalty_accounts SET available_points')) { accountAvailable += params[0]; accountTotal += params[1]; return [{ affectedRows: 1 }]; }
        if (sql.includes('INSERT INTO loyalty_point_transactions')) { ledger.set(params[4], params[3]); return [{ insertId: 30, affectedRows: 1 }]; }
        throw new Error(`Unexpected SQL in loyalty mock: ${sql}`);
    } };
    const service = createLoyaltyService({ pool: {}, env: { NODE_ENV: 'development' } });
    const order = { id: 41, user_id: 9, order_code: 'DH000041', custom_request_id: null,
        subtotal: '109000.00', discount_amount: '9000.00', total_amount: '100000.00' };
    const first = await service.awardForCompletedOrder(connection, order);
    const second = await service.awardForCompletedOrder(connection, order);
    assert.equal(first.awarded, true);
    assert.equal(first.points, 10);
    assert.equal(first.environment, 'demo');
    assert.equal(second.replayed, true);
    assert.equal(accountAvailable, 10);
    assert.equal(accountTotal, 10);
    assert.equal(calls.filter(sql => sql.includes('INSERT INTO loyalty_point_transactions')).length, 1);
});

test('simulation source forces Handmade award into demo environment', async () => {
    const seen = [];
    const connection = { execute: async (sql) => {
        if (sql.includes('FROM payments WHERE order_id=?')) return [[{ id: 1, amount: '100000.00', status: 'paid', confirmed_by: 32, confirmation_key: 'sim_confirm_abc' }]];
        if (sql.includes('FROM handmade_deposit_intents')) return [[{ confirmation_source: 'simulation' }]];
        if (sql.includes('FROM loyalty_settings')) { seen.push(sql); return [[{ earning_step_amount: '10000.00', points_per_step: 1 }]]; }
        if (sql.includes('INSERT INTO loyalty_accounts')) return [{ affectedRows: 1 }];
        if (sql.includes('SELECT id FROM loyalty_accounts')) return [[{ id: 7 }]];
        if (sql.includes("transaction_type='earn'")) return [[]];
        if (sql.includes('UPDATE loyalty_accounts')) return [{ affectedRows: 1 }];
        if (sql.includes('INSERT INTO loyalty_point_transactions')) { assert.equal(sql.includes("'simulation'"), false); assert.equal(sql.includes('origin'), true); assert.equal(sql.includes('confirmation_key'), false); return [{ affectedRows: 1 }]; }
        throw new Error(`Unexpected SQL in loyalty mock: ${sql}`);
    } };
    const service = createLoyaltyService({ pool: {}, env: { NODE_ENV: 'production', MANUAL_TRANSFER_SIMULATION_SYSTEM_USER_ID: '32' } });
    const result = await service.awardForCompletedOrder(connection, { id: 50,user_id: 9,order_code:'DH000050',custom_request_id:3,
        subtotal:'100000.00',discount_amount:'0.00',total_amount:'100000.00' });
    assert.equal(result.environment, 'demo');
    assert.equal(result.origin, 'simulation');
    assert.equal(seen.length, 1);
});

test('loyalty voucher is owner and environment scoped while admin vouchers stay shared', () => {
    assert.doesNotThrow(() => requireLoyaltyVoucherOwner({ issued_source: 'admin' }, 5, 'demo', true));
    assert.doesNotThrow(() => requireLoyaltyVoucherOwner({ issued_source: 'loyalty', owner_user_id: 5, issued_environment: 'demo' }, 5, 'demo', true));
    assert.throws(() => requireLoyaltyVoucherOwner({ issued_source: 'loyalty', owner_user_id: 6, issued_environment: 'demo' }, 5, 'demo', true), { status: 400 });
    assert.throws(() => requireLoyaltyVoucherOwner({ issued_source: 'loyalty', owner_user_id: 5, issued_environment: 'production' }, 5, 'production', true), { status: 400 });
});

test('redemption debits points and issues scoped voucher inside one transaction', async () => {
    const calls = [];
    let committed = false, rolledBack = false, voucherInsertParams;
    const connection = {
        beginTransaction: async () => {}, commit: async () => { committed = true }, rollback: async () => { rolledBack = true }, release: () => {},
        execute: async (sql, params) => {
            calls.push(sql);
            if (sql.includes('FROM users WHERE id=?')) return [[{ id: 9, role: 'customer', status: 'active' }]];
            if (sql.includes('FROM loyalty_accounts')) return [[{ id: 7, user_id: 9, environment: 'demo', available_points: 80 }]];
            if (sql.includes('FROM loyalty_redemptions r JOIN vouchers v')) return [[]];
            if (sql.includes('FROM loyalty_rewards')) return [[{ id: 3, reward_key: 'FIXED_50', name: 'Giảm 10.000đ', points_cost: 50,
                discount_type: 'fixed', discount_value: '10000.00', max_discount_amount: null, min_order_amount: '100000.00', voucher_validity_days: 30 }]];
            if (sql.includes('INSERT INTO vouchers')) { voucherInsertParams = params; return [{ insertId: 100 }]; }
            if (sql.includes('INSERT INTO loyalty_redemptions')) return [{ affectedRows: 1 }];
            if (sql.includes('SELECT id FROM loyalty_redemptions')) return [[{ id: 20 }]];
            if (sql.includes('UPDATE loyalty_accounts')) return [{ affectedRows: 1 }];
            if (sql.includes('INSERT INTO loyalty_point_transactions')) return [{ insertId: 30 }];
            if (sql.includes('SELECT r.id,r.points_spent')) return [[{ id: 20, points_spent: 50, code: 'LNFAKECODE' }]];
            throw new Error(`Unexpected SQL in redemption mock: ${sql}`);
        }
    };
    const service = createLoyaltyService({ pool: { getConnection: async () => connection }, env: { NODE_ENV: 'development' }, sendAdminNotice: () => {} });
    const result = await service.redeem({ customerId: 9, rewardId: 3, idempotencyKey: '0123456789abcdef0123456789abcdef' });
    assert.equal(result.replayed, false);
    assert.equal(result.available_points, 30);
    assert.equal(committed, true);
    assert.equal(rolledBack, false);
    assert.ok(calls.some(sql => sql.includes('FOR UPDATE')));
    assert.ok(calls.some(sql => sql.includes('UPDATE loyalty_accounts SET available_points=available_points-?')));
    assert.equal(voucherInsertParams[6], 9);
    assert.equal(voucherInsertParams[7], 'demo');
});

test('redemption with insufficient points rolls back before issuing a voucher', async () => {
    let committed = false, rolledBack = false, insertedVoucher = false;
    const connection = {
        beginTransaction: async () => {}, commit: async () => { committed = true }, rollback: async () => { rolledBack = true }, release: () => {},
        execute: async sql => {
            if (sql.includes('FROM users WHERE id=?')) return [[{ id: 9, role: 'customer', status: 'active' }]];
            if (sql.includes('FROM loyalty_accounts')) return [[{ id: 7, available_points: 10 }]];
            if (sql.includes('FROM loyalty_redemptions r JOIN vouchers v')) return [[]];
            if (sql.includes('FROM loyalty_rewards')) return [[{ id: 3, reward_key: 'FIXED_50', name: 'Reward', points_cost: 50,
                discount_type: 'fixed', discount_value: '10000.00', max_discount_amount: null, min_order_amount: '100000.00', voucher_validity_days: 30 }]];
            if (sql.includes('INSERT INTO vouchers')) insertedVoucher = true;
            throw new Error(`Unexpected SQL in insufficient points mock: ${sql}`);
        }
    };
    const service = createLoyaltyService({ pool: { getConnection: async () => connection }, env: { NODE_ENV: 'development' } });
    await assert.rejects(service.redeem({ customerId: 9, rewardId: 3, idempotencyKey: '0123456789abcdef0123456789abcdef' }), { status: 409 });
    assert.equal(committed, false);
    assert.equal(rolledBack, true);
    assert.equal(insertedVoucher, false);
});

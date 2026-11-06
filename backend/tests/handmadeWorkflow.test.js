// Activation is tested with the real gate in handmadeActivation.test.js; injected gates below isolate existing algorithms.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const workflowUtils = require('../src/utils/handmadeWorkflow');

test('deposit excludes shipping; balance includes shipping', () => {
    const result = workflowUtils.priceProposal({ unit_price: 200000, quantity: 5, shipping_fee: 30000 });
    assert.equal(result.deposit, 500000);
    assert.equal(result.total - result.deposit, 530000);
});

test('reject invalid quantities and prices', () => {
    for (const payload of [
        { unit_price: 0, quantity: 1 }, { unit_price: -1, quantity: 1 },
        { unit_price: Infinity, quantity: 1 }, { unit_price: 10, quantity: 1.5 },
        { unit_price: 10, quantity: 0 }, { unit_price: 10, quantity: 10001 },
        { unit_price: 10, quantity: 1, shipping_fee: -1 },
    ]) assert.throws(() => workflowUtils.priceProposal(payload));
});

// Controller tests inject an in-memory SQL adapter; they never connect to MySQL.
function harness({ owner = 1, proposalStatus = 'sent', latestId = 7, existingOrder = false, requestStatus = 'waiting_quotation' } = {}) {
    const calls = [];
    const proposal = { id: 7, custom_request_id: 3, status: proposalStatus, quotation_status: 'sent', confirmation_token: 'token', order_id: proposalStatus === 'confirmed' ? 42 : null,
        quotation_id: 5, design_sample_id: 9, quotation_code: 'BG000005', unit_price: 200000, quantity: 1, shipping_fee: 30000, total_amount: 230000, completion_days: 7 };
    const conn = {
        async beginTransaction() { calls.push(['begin']); }, async commit() { calls.push(['commit']); }, async rollback() { calls.push(['rollback']); }, release() {},
        async execute(sql, params) {
            calls.push([sql, params]);
            if (sql.includes('information_schema')) return [[{ total: 3 }]];
            if (sql.includes('SELECT * FROM custom_requests')) return [[{ id: 3, user_id: owner, status: requestStatus, title: 'Custom item', request_code: 'YC000003' }]];
            if (sql.includes('SELECT hp.*')) return [[proposal]];
            if (sql.startsWith('SELECT id FROM orders')) return [existingOrder ? [{ id: 99 }] : []];
            if (sql.startsWith('SELECT id FROM handmade_proposals')) return [[{ id: latestId }]];
            if (sql.startsWith('INSERT INTO orders')) return [{ insertId: 42 }];
            return [{ affectedRows: 1 }];
        },
    };
    const db = { getConnection: async () => conn, execute: conn.execute };
    const sandbox = { module: { exports: {} }, require: (name) => {
        if (name === '../services/handmadeActivation') return { assertCombinedWriteAllowed() {} };
        if (name === '../config/database') return db;
        if (name === '../utils/handmadeWorkflow') return workflowUtils;
        if (name === '../services/paymentService') return { requirePaymentSchema: async () => {} };
        if (name === '../config/uploadRoot') return path.join(__dirname, '../uploads');
        if (name === '../utils/imageValidation') return { validateImageContent: () => true };
        if (name === '../services/handmadeCloudflareImageService') return { MAX_PROMPT_LENGTH: 2048, createHandmadeCloudflareImageService: () => ({ generate: async () => { throw Error('unexpected provider call'); } }) };
        return require(name);
    },
        console: { error() {} }, process: { env: {} }, __dirname: path.join(__dirname, '../src/controllers') };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/controllers/handmadeWorkflowController.js'), 'utf8'), sandbox);
    const req = { params: { id: 3, proposalId: 7 }, user: { id: 1, role: 'customer' }, body: { receiver_name: 'Test', receiver_phone: '0901234567', shipping_address: 'Test address', accept_terms: true, confirmation_token: 'token' } };
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    return { controller: sandbox.module.exports, req, res, calls };
}

test('confirmation creates exactly one order and deposit with sample and quote locked together', async () => {
    const h = harness(); await h.controller.confirmAndOrder(h.req, h.res);
    assert.equal(h.res.statusCode, 201);
    assert.equal(h.calls.filter(([sql]) => sql.startsWith('INSERT INTO orders')).length, 1);
    const payment = h.calls.find(([sql]) => sql.startsWith('INSERT INTO payments'));
    assert.equal(payment[1][1], 100000);
    assert.ok(h.calls.some(([sql]) => sql.includes('FOR UPDATE')));
    assert.ok(h.calls.some(([sql]) => sql === 'commit'));
});

test('replayed confirmation returns original order without writing another', async () => {
    const h = harness({ proposalStatus: 'confirmed', requestStatus: 'converted_to_order' });
    await h.controller.confirmAndOrder(h.req, h.res);
    assert.equal(h.res.statusCode, 200); assert.equal(h.res.body.data.id, 42);
    assert.ok(!h.calls.some(([sql]) => sql.startsWith('INSERT')));
});

test('another customer cannot confirm or read the request', async () => {
    const h = harness({ owner: 2 }); await h.controller.confirmAndOrder(h.req, h.res);
    assert.equal(h.res.statusCode, 404);
    assert.ok(!h.calls.some(([sql]) => sql.startsWith('INSERT')));
});

test('stale proposal, missing consent, cancelled request, existing order and wrong token are rejected', async () => {
    for (const scenario of [
        { setup: { latestId: 8 }, code: 409 }, { setup: { existingOrder: true }, code: 409 },
        { setup: { requestStatus: 'cancelled' }, code: 409 },
        { body: { accept_terms: false }, code: 400 }, { body: { confirmation_token: 'old' }, code: 409 },
    ]) {
        const h = harness(scenario.setup); Object.assign(h.req.body, scenario.body);
        await h.controller.confirmAndOrder(h.req, h.res);
        assert.equal(h.res.statusCode, scenario.code);
        assert.ok(!h.calls.some(([sql]) => sql.startsWith('INSERT')));
    }
});

test('AI returns configuration error without calling an external provider', async () => {
    const h = harness(); await h.controller.generateAiOptions(h.req, h.res);
    assert.equal(h.res.statusCode, 403);
    assert.equal(h.res.body.code, 'AI_GENERATION_DISABLED');
    assert.ok(!h.calls.some(([sql]) => sql.startsWith('INSERT')));
});

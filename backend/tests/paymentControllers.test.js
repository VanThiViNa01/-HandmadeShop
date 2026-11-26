// Activation is tested with the real gate in handmadeActivation.test.js; injected gates below isolate existing algorithms.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const realService = require('../src/services/paymentService');

function loadController(filename, { incompatible = false } = {}) {
    let writes = 0, confirms = 0;
    const connection = { execute: async (sql) => { if (/^(INSERT|UPDATE|DELETE)/.test(sql)) writes++; return [[]]; }, rollback: async () => {}, release() {} };
    const service = { ...realService, requirePaymentSchema: async () => {
        if (incompatible) throw Object.assign(new Error('schema incompatible'), { status: 503 });
    }, confirmPayment: async () => { confirms++; } };
    const sandbox = { module: { exports: {} }, require: (name) => {
        if (name === '../services/handmadeActivation') return require('../src/services/handmadeActivation');
        if (name === '../services/ordinaryCheckoutService') return require('../src/services/ordinaryCheckoutService');
        if (name === '../config/database') return { getConnection: async () => connection };
        if (name === '../services/paymentService') return service;
        if (name === '../services/ordinaryTransferReportService') return require('../src/services/ordinaryTransferReportService');
        if (name === '../services/sepayProviderEventService') return { listSePayEventsForOrder: async () => ({ available: true, events: [] }) };
        if (name === '../services/voucherService') return require('../src/services/voucherService');
        if (name === '../services/notificationService') return { createForUser: async () => false, notifyAdmins: async () => false };
        if (name === '../services/loyaltyService') return { createLoyaltyService: () => ({ awardForCompletedOrder: async () => ({ awarded:false, points:0 }) }), calculateEarnedPoints: () => 0 };
        if (name === '../services/bankTransferQrConfig') return { getPublicBankTransferQrConfig: () => ({ mode: 'demo' }) };
        if (name === '../utils/handmadeOrderMoney') return require('../src/utils/handmadeOrderMoney');
        if (name === '../utils/deliveryCoordinates') return require('../src/utils/deliveryCoordinates');
        if (name === '../utils/handmadeWorkflow') return { activeStatuses: [], priceProposal() {}, receiptToken() {} };
        if (name === '../config/uploadRoot') return path.join(__dirname, 'tmp-uploads');
        if (name === '../utils/imageValidation') return require('../src/utils/imageValidation');
        if (name === '../services/handmadeCloudflareImageService') return { createHandmadeCloudflareImageService: () => ({}), MAX_PROMPT_LENGTH: 1000 };
        return require(name);
    }, console: { error() {} }, process: { env: {} }, __dirname: path.join(__dirname, '../src/controllers') };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/controllers', filename), 'utf8'), sandbox);
    return { controller: sandbox.module.exports, counters: () => ({ writes, confirms }) };
}
const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });

test('customer cannot call admin confirmation even if controller is invoked directly', async () => {
    const h = loadController('orderController.js'); const res = response();
    await h.controller.confirmOrderPayment({ user: { role: 'customer' } }, res);
    assert.equal(res.statusCode, 403); assert.equal(h.counters().confirms, 0);
});

test('unrecognized schema blocks ordinary checkout; Handmade and payment-method gates stay closed', async () => {
    const h = loadController('orderController.js', { incompatible: true });
    for (const name of ['createOrder', 'createOrderFromCustomRequest', 'selectPaymentMethodForMyOrder']) {
        const res = response(); await h.controller[name]({ body: {}, user: { id: 7, role: 'admin' } }, res);
        assert.equal(res.statusCode, 503, name);
    }
    const workflow = loadController('handmadeWorkflowController.js', { incompatible: true }); const res = response();
    await workflow.controller.confirmAndOrder({ body: {} }, res);
    assert.equal(res.statusCode, 503);
    assert.equal(h.counters().writes + workflow.counters().writes, 0);
});

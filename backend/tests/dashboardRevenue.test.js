const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateOrderCollection } = require('../src/services/dashboardRevenue');

test('active handmade orders sum deposit and balance receipts once', () => {
    const revenue = calculateOrderCollection([
        { order_status: 'processing', total_amount: '480000.00', paid_amount: '480000.00' },
        { order_status: 'processing', total_amount: '480000.00', paid_amount: '225000.00' }
    ]);
    assert.equal(revenue.expected, 960000);
    assert.equal(revenue.activeCollected, 705000);
    assert.equal(revenue.receivable, 255000);
    assert.equal(revenue.activeOrderCount, 2);
});

test('COD is outstanding until its payment is confirmed', () => {
    const unpaid = calculateOrderCollection([
        { order_status: 'pending', total_amount: '125000.00', paid_amount: '0.00' }
    ]);
    const confirmed = calculateOrderCollection([
        { order_status: 'completed', total_amount: '125000.00', paid_amount: '125000.00' }
    ]);
    assert.equal(unpaid.activeCollected, 0);
    assert.equal(unpaid.receivable, 125000);
    assert.equal(confirmed.activeCollected, 125000);
    assert.equal(confirmed.receivable, 0);
});

test('duplicate or anomalous confirmed payments surface as over-collection', () => {
    const revenue = calculateOrderCollection([
        { order_status: 'processing', total_amount: '200000.00', paid_amount: '400000.00' }
    ]);
    assert.equal(revenue.activeCollected, 400000);
    assert.equal(revenue.receivable, 0);
    assert.equal(revenue.overCollected, 200000);
});

test('cancelled order value is excluded while confirmed money remains visible for reconciliation', () => {
    const revenue = calculateOrderCollection([
        { order_status: 'cancelled', total_amount: '300000.00', paid_amount: '150000.00' },
        { order_status: 'completed', total_amount: '100000.00', paid_amount: '50000.00' }
    ]);
    assert.equal(revenue.expected, 100000);
    assert.equal(revenue.activeOrderCount, 1);
    assert.equal(revenue.activeCollected, 50000);
    assert.equal(revenue.receivable, 50000);
    assert.equal(revenue.cancelledCollected, 150000);
});

test('missing or malformed money/status fails instead of being reported as zero', () => {
    assert.throws(() => calculateOrderCollection([{ order_status: 'pending', paid_amount: '0.00' }]), /total_amount/);
    assert.throws(() => calculateOrderCollection([{ order_status: 'pending', total_amount: '100.00', paid_amount: 'unknown' }]), /payments.amount/);
    assert.throws(() => calculateOrderCollection([{ total_amount: '100.00', paid_amount: '0.00' }]), /order status/);
});

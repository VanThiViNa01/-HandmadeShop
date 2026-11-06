function moneyToCents(value, fieldName) {
    if (typeof value !== 'string' && typeof value !== 'number') {
        throw new Error(`Invalid dashboard money field: ${fieldName}`);
    }
    const text = String(value);
    if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(text)) {
        throw new Error(`Invalid dashboard money field: ${fieldName}`);
    }
    const [whole, fraction = ''] = text.split('.');
    return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

const asCurrency = (cents) => Number(cents) / 100;

function calculateOrderCollection(rows) {
    let expected = 0n;
    let activeCollected = 0n;
    let receivable = 0n;
    let cancelledCollected = 0n;
    let overCollected = 0n;
    let activeOrderCount = 0;

    for (const row of rows) {
        if (!row || typeof row.order_status !== 'string') {
            throw new Error('Invalid dashboard order status');
        }
        const total = moneyToCents(row.total_amount, 'orders.total_amount');
        const paid = row.paid_amount == null ? 0n : moneyToCents(row.paid_amount, 'payments.amount');

        if (row.order_status === 'cancelled') {
            cancelledCollected += paid;
            continue;
        }

        activeOrderCount += 1;
        expected += total;
        activeCollected += paid;
        receivable += paid >= total ? 0n : total - paid;
        overCollected += paid > total ? paid - total : 0n;
    }

    return {
        expected: asCurrency(expected),
        activeOrderCount,
        activeCollected: asCurrency(activeCollected),
        receivable: asCurrency(receivable),
        cancelledCollected: asCurrency(cancelledCollected),
        overCollected: asCurrency(overCollected)
    };
}

module.exports = { calculateOrderCollection };

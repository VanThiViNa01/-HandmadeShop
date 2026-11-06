const crypto = require('crypto');

const activeStatuses = ['pending', 'accepted', 'discussing', 'need_more_info', 'designing', 'waiting_design_approval', 'revision_requested', 'design_approved', 'waiting_quotation', 'quotation_adjustment_requested'];
const money = (value) => {
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount < 0 || amount > 9999999999) throw new Error('INVALID_MONEY');
    return Math.round(amount * 100) / 100;
};
const priceProposal = ({ unit_price, quantity, shipping_fee = 0 }) => {
    const unitPrice = money(unit_price);
    const count = Number(quantity);
    const shipping = money(shipping_fee);
    if (unitPrice <= 0 || !Number.isInteger(count) || count < 1 || count > 10000) throw new Error('INVALID_PRICE');
    const subtotal = money(unitPrice * count);
    return { unitPrice, quantity: count, shipping, subtotal, total: money(subtotal + shipping), deposit: Math.round(subtotal * 0.5) };
};
module.exports = { activeStatuses, priceProposal, receiptToken: () => crypto.randomUUID() };

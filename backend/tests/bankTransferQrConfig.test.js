const test = require('node:test');
const assert = require('node:assert/strict');
const { getPublicBankTransferQrConfig } = require('../src/services/bankTransferQrConfig');

const valid = {
    BANK_TRANSFER_QR_MODE: 'live',
    BANK_TRANSFER_BANK_NAME: 'TEST BANK',
    BANK_TRANSFER_BANK_BIN: '999999',
    BANK_TRANSFER_ACCOUNT_NUMBER: '0000000000',
    BANK_TRANSFER_ACCOUNT_NAME: 'TEST ONLY ACCOUNT',
};

test('VietQR configuration stays demo by default and never exposes account details in demo mode', () => {
    const result = getPublicBankTransferQrConfig({ ...valid, BANK_TRANSFER_QR_MODE: 'demo' });
    assert.deepEqual(result, { mode: 'demo', bankName: 'TEST BANK' });
    assert.equal(Object.hasOwn(result, 'accountNumber'), false);
    assert.equal(getPublicBankTransferQrConfig({}).mode, 'demo');
});

test('VietQR account data is public only when live is explicitly enabled and valid', () => {
    assert.deepEqual(getPublicBankTransferQrConfig(valid), {
        mode: 'live', bankName: 'TEST BANK', bankBin: '999999',
        accountNumber: '0000000000', accountName: 'TEST ONLY ACCOUNT',
    });
    for (const patch of [
        { BANK_TRANSFER_BANK_BIN: '97042' },
        { BANK_TRANSFER_ACCOUNT_NUMBER: '12x' },
        { BANK_TRANSFER_ACCOUNT_NAME: 'Vi Na' },
    ]) {
        const result = getPublicBankTransferQrConfig({ ...valid, ...patch });
        assert.equal(result.mode, 'demo');
        assert.equal(Object.hasOwn(result, 'accountNumber'), false);
    }
});

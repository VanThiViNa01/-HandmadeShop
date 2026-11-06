const isValidBankTransferConfig = (config) => Boolean(
    config
    && /^\d{6}$/.test(config.bankBin || '')
    && /^\d{6,19}$/.test(config.accountNumber || '')
    && /^[A-Z0-9 ]{5,50}$/.test(config.accountName || '')
    && typeof config.bankName === 'string'
    && config.bankName.trim().length >= 2
);

const getPublicBankTransferQrConfig = (env = process.env) => {
    const bankDetails = {
        bankName: String(env.BANK_TRANSFER_BANK_NAME || '').trim(),
        bankBin: String(env.BANK_TRANSFER_BANK_BIN || '').trim(),
        accountNumber: String(env.BANK_TRANSFER_ACCOUNT_NUMBER || '').trim(),
        accountName: String(env.BANK_TRANSFER_ACCOUNT_NAME || '').trim(),
    };
    const liveRequested = String(env.BANK_TRANSFER_QR_MODE || 'demo').trim().toLowerCase() === 'live';

    if (!liveRequested || !isValidBankTransferConfig(bankDetails)) {
        return {
            mode: 'demo',
            bankName: bankDetails.bankName || 'Chưa bật QR thật',
        };
    }

    return { mode: 'live', ...bankDetails };
};

module.exports = { getPublicBankTransferQrConfig, isValidBankTransferConfig };

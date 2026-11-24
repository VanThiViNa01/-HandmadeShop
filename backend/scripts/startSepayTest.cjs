'use strict';

const { configureSepayTestEnvironment } = require('../src/config/sepayTestGuard');

try {
    configureSepayTestEnvironment(process.env);
} catch (error) {
    console.error(`SEPAY_TEST_STARTUP_BLOCKED: ${error?.code || 'CONFIG_REJECTED'}`);
    process.exit(1);
}

const { startServer } = require('../src/server');
startServer().catch(async (error) => {
    console.error(`SEPAY_TEST_STARTUP_BLOCKED: ${error?.code || 'PREFLIGHT_FAILED'}`);
    try { await require('../src/config/database').end(); } catch { /* sanitized shutdown */ }
    process.exitCode = 1;
});

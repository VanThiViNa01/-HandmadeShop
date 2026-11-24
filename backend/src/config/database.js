// Cấu hình kết nối MySQL/MariaDB sẽ được bổ sung tại đây.
const mysql = require("mysql2/promise");
const sepayTestMode = process.env.SEPAY_TEST_MODE === '1';
if (!sepayTestMode) require("dotenv").config();

if (sepayTestMode) {
    require('./sepayTestGuard').assertSepayTestProcessEnvironment();
}

// Default remains 3306; fail closed on an invalid explicit port.
const rawPort = process.env.DB_PORT;
if (rawPort != null && rawPort !== '' && (!/^[0-9]+$/.test(rawPort) || Number(rawPort) < 1 || Number(rawPort) > 65535)) {
    throw new Error('DB_PORT must be an integer between 1 and 65535');
}
const dbPort = rawPort == null || rawPort === '' ? 3306 : Number(rawPort);
const db = mysql.createPool({
    host: process.env.DB_HOST,
    port: dbPort,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 10
});

module.exports = db;

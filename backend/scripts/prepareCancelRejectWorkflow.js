const db = require("../src/config/database");

const columnExists = async (tableName, columnName) => {
    const [rows] = await db.query(
        `SELECT COLUMN_NAME
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = ?
           AND COLUMN_NAME = ?`,
        [tableName, columnName]
    );
    return rows.length > 0;
};

const addColumnIfMissing = async (tableName, columnName, definition) => {
    if (!(await columnExists(tableName, columnName))) {
        await db.query(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
    }
};

const run = async () => {
    await db.query(
        "ALTER TABLE quotations MODIFY status ENUM('sent','adjustment_requested','confirmed','cancelled','rejected') NOT NULL DEFAULT 'sent'"
    );

    await db.query(
        "ALTER TABLE orders MODIFY payment_status ENUM('unpaid','pending','deposit_paid','paid','failed') NOT NULL DEFAULT 'unpaid'"
    );

    await addColumnIfMissing("custom_requests", "cancel_reason", "TEXT NULL AFTER admin_note");
    await addColumnIfMissing("custom_requests", "cancelled_at", "TIMESTAMP NULL AFTER cancel_reason");
    await addColumnIfMissing("custom_requests", "cancelled_by", "BIGINT NULL AFTER cancelled_at");
    await addColumnIfMissing("custom_requests", "reject_reason", "TEXT NULL AFTER cancelled_by");
    await addColumnIfMissing("custom_requests", "rejected_at", "TIMESTAMP NULL AFTER reject_reason");
    await addColumnIfMissing("custom_requests", "rejected_by", "BIGINT NULL AFTER rejected_at");

    await addColumnIfMissing("quotations", "rejection_reason", "TEXT NULL AFTER adjustment_requested_at");
    await addColumnIfMissing("quotations", "rejected_at", "TIMESTAMP NULL AFTER rejection_reason");

    await addColumnIfMissing(
        "orders",
        "cancel_request_status",
        "ENUM('none','pending','accepted','rejected') NOT NULL DEFAULT 'none' AFTER note"
    );
    await addColumnIfMissing("orders", "cancel_request_reason", "TEXT NULL AFTER cancel_request_status");
    await addColumnIfMissing("orders", "cancel_requested_at", "TIMESTAMP NULL AFTER cancel_request_reason");
    await addColumnIfMissing("orders", "cancel_request_decision_note", "TEXT NULL AFTER cancel_requested_at");
    await addColumnIfMissing("orders", "cancel_request_decided_at", "TIMESTAMP NULL AFTER cancel_request_decision_note");
    await addColumnIfMissing("orders", "cancel_request_decided_by", "BIGINT NULL AFTER cancel_request_decided_at");

    console.log("Cancel/reject workflow schema is ready.");
};

run()
    .catch((error) => {
        console.error("Prepare cancel/reject workflow schema error:", error);
        process.exitCode = 1;
    })
    .finally(async () => {
        await db.end();
    });

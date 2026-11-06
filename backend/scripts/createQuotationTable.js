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

const run = async () => {
    await db.query(`
        CREATE TABLE IF NOT EXISTS quotations (
            id BIGINT AUTO_INCREMENT PRIMARY KEY,
            custom_request_id BIGINT NOT NULL,
            quotation_code VARCHAR(50) NOT NULL UNIQUE,
            unit_price DECIMAL(12,2) NOT NULL,
            quantity INT NOT NULL,
            shipping_fee DECIMAL(12,2) NOT NULL DEFAULT 0.00,
            total_amount DECIMAL(12,2) NOT NULL,
            note TEXT NULL,
            status ENUM('sent','adjustment_requested','confirmed','cancelled') NOT NULL DEFAULT 'sent',
            adjustment_note TEXT NULL,
            adjustment_requested_at TIMESTAMP NULL,
            confirmed_at TIMESTAMP NULL,
            created_by INT NOT NULL,
            created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            CONSTRAINT fk_quotations_custom_request
                FOREIGN KEY (custom_request_id) REFERENCES custom_requests(id)
                ON DELETE CASCADE,
            CONSTRAINT fk_quotations_creator
                FOREIGN KEY (created_by) REFERENCES users(id)
                ON DELETE CASCADE,
            CONSTRAINT chk_quotations_unit_price CHECK (unit_price > 0),
            CONSTRAINT chk_quotations_quantity CHECK (quantity > 0),
            CONSTRAINT chk_quotations_shipping_fee CHECK (shipping_fee >= 0),
            CONSTRAINT chk_quotations_total_amount CHECK (total_amount >= 0)
        )
    `);

    await db.query(`
        ALTER TABLE quotations
        MODIFY status ENUM('sent','adjustment_requested','confirmed','cancelled') NOT NULL DEFAULT 'sent'
    `);

    if (!(await columnExists("quotations", "adjustment_note"))) {
        await db.query("ALTER TABLE quotations ADD COLUMN adjustment_note TEXT NULL AFTER status");
    }

    if (!(await columnExists("quotations", "adjustment_requested_at"))) {
        await db.query("ALTER TABLE quotations ADD COLUMN adjustment_requested_at TIMESTAMP NULL AFTER adjustment_note");
    }

    if (!(await columnExists("quotations", "confirmed_at"))) {
        await db.query("ALTER TABLE quotations ADD COLUMN confirmed_at TIMESTAMP NULL AFTER adjustment_requested_at");
    }

    await db.query(`
        ALTER TABLE custom_requests
        MODIFY status ENUM(
            'pending',
            'need_more_info',
            'accepted',
            'discussing',
            'designing',
            'waiting_design_approval',
            'revision_requested',
            'design_approved',
            'waiting_quotation',
            'quotation_adjustment_requested',
            'quotation_confirmed',
            'converted_to_order',
            'rejected',
            'cancelled'
        ) NOT NULL DEFAULT 'pending'
    `);

    console.log("Quotation table is ready.");
};

run()
    .catch((error) => {
        console.error(error);
        process.exitCode = 1;
    })
    .finally(async () => {
        await db.end();
    });

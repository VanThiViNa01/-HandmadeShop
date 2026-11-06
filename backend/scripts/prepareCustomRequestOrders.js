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

const indexExists = async (tableName, indexName) => {
    const [rows] = await db.query(
        `SELECT INDEX_NAME
         FROM INFORMATION_SCHEMA.STATISTICS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = ?
           AND INDEX_NAME = ?`,
        [tableName, indexName]
    );
    return rows.length > 0;
};

const constraintExists = async (tableName, constraintName) => {
    const [rows] = await db.query(
        `SELECT CONSTRAINT_NAME
         FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = ?
           AND CONSTRAINT_NAME = ?`,
        [tableName, constraintName]
    );
    return rows.length > 0;
};

const run = async () => {
    if (!(await columnExists("orders", "custom_request_id"))) {
        await db.query("ALTER TABLE orders ADD COLUMN custom_request_id BIGINT NULL AFTER user_id");
    }

    if (!(await indexExists("orders", "uq_orders_custom_request"))) {
        await db.query("ALTER TABLE orders ADD UNIQUE KEY uq_orders_custom_request (custom_request_id)");
    }

    if (!(await constraintExists("orders", "fk_orders_custom_request"))) {
        await db.query(`
            ALTER TABLE orders
            ADD CONSTRAINT fk_orders_custom_request
            FOREIGN KEY (custom_request_id) REFERENCES custom_requests(id)
            ON DELETE SET NULL
        `);
    }

    await db.query("ALTER TABLE order_items MODIFY product_id BIGINT NULL");

    console.log("Custom request order schema is ready.");
};

run()
    .catch((error) => {
        console.error(error);
        process.exitCode = 1;
    })
    .finally(async () => {
        await db.end();
    });

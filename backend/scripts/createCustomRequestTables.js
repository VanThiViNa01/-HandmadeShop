const db = require("../src/config/database");

const run = async () => {
    await db.query(`
        CREATE TABLE IF NOT EXISTS custom_requests (
            id BIGINT AUTO_INCREMENT PRIMARY KEY,
            request_code VARCHAR(50) NOT NULL UNIQUE,
            user_id INT NOT NULL,
            product_type VARCHAR(100) NOT NULL,
            title VARCHAR(255) NOT NULL,
            description TEXT NOT NULL,
            color VARCHAR(255) NOT NULL,
            size VARCHAR(100) NOT NULL,
            quantity INT NOT NULL DEFAULT 1,
            expected_budget DECIMAL(12,2) NULL,
            desired_date DATE NULL,
            status ENUM(
                'pending',
                'need_more_info',
                'accepted',
                'discussing',
                'designing',
                'waiting_design_approval',
                'revision_requested',
                'design_approved',
                'waiting_quotation',
                'quotation_confirmed',
                'converted_to_order',
                'rejected',
                'cancelled'
            ) NOT NULL DEFAULT 'pending',
            admin_note TEXT NULL,
            created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            CONSTRAINT fk_custom_requests_user
                FOREIGN KEY (user_id) REFERENCES users(id)
                ON DELETE CASCADE
        )
    `);

    await db.query(`
        CREATE TABLE IF NOT EXISTS custom_request_images (
            id BIGINT AUTO_INCREMENT PRIMARY KEY,
            custom_request_id BIGINT NOT NULL,
            image_url VARCHAR(500) NOT NULL,
            created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
            CONSTRAINT fk_custom_request_images_request
                FOREIGN KEY (custom_request_id) REFERENCES custom_requests(id)
                ON DELETE CASCADE
        )
    `);

    console.log("Custom request tables are ready.");
};

run()
    .catch((error) => {
        console.error(error);
        process.exitCode = 1;
    })
    .finally(async () => {
        await db.end();
    });

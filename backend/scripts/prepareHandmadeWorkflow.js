const fs = require('fs');
const db = require('../src/config/database');

async function main() {
    const backup = 'D:/HandmadeShop_Backups/handmade_shop_before_payment_fix.sql';
    if (!fs.existsSync(backup) || fs.statSync(backup).size === 0) {
        throw new Error('Backup is missing or empty. No schema changes were made.');
    }
    if (process.env.ALLOW_HANDMADE_SCHEMA !== 'yes') {
        throw new Error('Set ALLOW_HANDMADE_SCHEMA=yes only after verifying the backup and testing a restore.');
    }
    await db.query(`CREATE TABLE IF NOT EXISTS handmade_ai_batches (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        custom_request_id BIGINT NOT NULL,
        prompt TEXT NOT NULL,
        status ENUM('generating','ready','failed') NOT NULL DEFAULT 'generating',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT fk_ai_batch_request FOREIGN KEY (custom_request_id) REFERENCES custom_requests(id)
    ) ENGINE=InnoDB`);
    await db.query(`CREATE TABLE IF NOT EXISTS handmade_ai_options (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        batch_id BIGINT NOT NULL,
        image_url VARCHAR(500) NOT NULL,
        selected_at TIMESTAMP NULL,
        CONSTRAINT fk_ai_option_batch FOREIGN KEY (batch_id) REFERENCES handmade_ai_batches(id)
    ) ENGINE=InnoDB`);
    await db.query(`CREATE TABLE IF NOT EXISTS handmade_proposals (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        custom_request_id BIGINT NOT NULL,
        quotation_id BIGINT NOT NULL UNIQUE,
        design_sample_id BIGINT NOT NULL,
        ai_option_id BIGINT NULL,
        completion_days INT NOT NULL,
        status ENUM('sent','revision_requested','superseded','confirmed') NOT NULL DEFAULT 'sent',
        confirmation_token CHAR(36) NOT NULL UNIQUE,
        order_id BIGINT NULL UNIQUE,
        confirmed_at TIMESTAMP NULL,
        revision_note TEXT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT fk_proposal_request FOREIGN KEY (custom_request_id) REFERENCES custom_requests(id),
        CONSTRAINT fk_proposal_quote FOREIGN KEY (quotation_id) REFERENCES quotations(id),
        CONSTRAINT fk_proposal_sample FOREIGN KEY (design_sample_id) REFERENCES design_samples(id),
        CONSTRAINT fk_proposal_ai FOREIGN KEY (ai_option_id) REFERENCES handmade_ai_options(id),
        CONSTRAINT fk_proposal_order FOREIGN KEY (order_id) REFERENCES orders(id)
    ) ENGINE=InnoDB`);
    console.log('Additive Handmade workflow schema ready. Payment indexes were not changed.');
}

if (require.main === module) main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
}).finally(() => db.end());

module.exports = main;

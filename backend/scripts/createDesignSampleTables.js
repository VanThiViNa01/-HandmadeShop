const db = require("../src/config/database");

const run = async () => {
    await db.query(`
        CREATE TABLE IF NOT EXISTS design_samples (
            id BIGINT AUTO_INCREMENT PRIMARY KEY,
            custom_request_id BIGINT NOT NULL,
            version INT NOT NULL,
            image_url VARCHAR(500) NOT NULL,
            note TEXT NULL,
            status ENUM('pending','revision_requested','approved') NOT NULL DEFAULT 'pending',
            created_by INT NOT NULL,
            created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            CONSTRAINT fk_design_samples_custom_request
                FOREIGN KEY (custom_request_id) REFERENCES custom_requests(id)
                ON DELETE CASCADE,
            CONSTRAINT fk_design_samples_creator
                FOREIGN KEY (created_by) REFERENCES users(id)
                ON DELETE CASCADE,
            CONSTRAINT uq_design_samples_request_version
                UNIQUE (custom_request_id, version)
        )
    `);

    await db.query(`
        CREATE TABLE IF NOT EXISTS design_revisions (
            id BIGINT AUTO_INCREMENT PRIMARY KEY,
            design_sample_id BIGINT NOT NULL,
            customer_id INT NOT NULL,
            content TEXT NOT NULL,
            created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
            CONSTRAINT fk_design_revisions_sample
                FOREIGN KEY (design_sample_id) REFERENCES design_samples(id)
                ON DELETE CASCADE,
            CONSTRAINT fk_design_revisions_customer
                FOREIGN KEY (customer_id) REFERENCES users(id)
                ON DELETE CASCADE
        )
    `);

    console.log("Design sample tables are ready.");
};

run()
    .catch((error) => {
        console.error(error);
        process.exitCode = 1;
    })
    .finally(async () => {
        await db.end();
    });

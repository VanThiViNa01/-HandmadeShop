const db = require("../src/config/database");

const run = async () => {
    await db.query(`
        CREATE TABLE IF NOT EXISTS request_messages (
            id BIGINT AUTO_INCREMENT PRIMARY KEY,
            custom_request_id BIGINT NOT NULL,
            sender_id INT NOT NULL,
            message TEXT NOT NULL,
            created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
            CONSTRAINT fk_request_messages_custom_request
                FOREIGN KEY (custom_request_id) REFERENCES custom_requests(id)
                ON DELETE CASCADE,
            CONSTRAINT fk_request_messages_sender
                FOREIGN KEY (sender_id) REFERENCES users(id)
                ON DELETE CASCADE
        )
    `);

    console.log("Request messages table is ready.");
};

run()
    .catch((error) => {
        console.error(error);
        process.exitCode = 1;
    })
    .finally(async () => {
        await db.end();
    });

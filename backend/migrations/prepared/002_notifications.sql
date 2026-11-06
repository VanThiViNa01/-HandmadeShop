-- PREPARED ONLY: review and run manually after backup; this file is not executed by the application.
-- Recipient-scoped notifications. Existing orders/payments are untouched.
CREATE TABLE notifications (
    id BIGINT NOT NULL AUTO_INCREMENT,
    recipient_user_id INT NOT NULL,
    type VARCHAR(50) NOT NULL,
    title VARCHAR(160) NOT NULL,
    message VARCHAR(500) NOT NULL,
    target_url VARCHAR(500) NOT NULL,
    is_read TINYINT(1) NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    read_at DATETIME NULL,
    dedupe_key VARCHAR(160) NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_notifications_recipient_dedupe (recipient_user_id, dedupe_key),
    KEY idx_notifications_recipient_unread_created (recipient_user_id, is_read, created_at, id),
    CONSTRAINT fk_notifications_recipient FOREIGN KEY (recipient_user_id)
        REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

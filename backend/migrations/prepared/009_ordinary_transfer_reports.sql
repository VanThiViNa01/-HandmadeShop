-- PREPARED ONLY. Do not run until the production metadata preflight is reviewed.
-- Adds persistent customer-reported transfer state/history for ordinary bank transfers.
-- Does not alter orders, payments, COD, handmade payments, or existing notification data.
-- FK ID types match the supplied runtime metadata: orders/payments BIGINT signed; users INT signed.
-- The reviewer FK uses RESTRICT so a processed report always retains its Admin identity;
-- deleting that users row is blocked rather than nulling reviewed_by and violating the CHECK.
CREATE TABLE ordinary_transfer_reports (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    order_id BIGINT NULL,
    payment_id BIGINT NULL,
    customer_user_id INT NULL,
    order_code_snapshot VARCHAR(50) NOT NULL,
    amount_snapshot DECIMAL(12,2) NOT NULL,
    status ENUM('reported','not_received','confirmed') NOT NULL DEFAULT 'reported',
    reported_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    reviewed_by INT NULL,
    reviewed_at DATETIME(3) NULL,
    review_note VARCHAR(500) NULL,
    PRIMARY KEY (id),
    KEY idx_transfer_reports_status_time (status, reported_at, id),
    KEY idx_transfer_reports_order_time (order_id, id),
    KEY idx_transfer_reports_payment (payment_id),
    CONSTRAINT fk_transfer_report_order FOREIGN KEY (order_id)
        REFERENCES orders (id) ON UPDATE RESTRICT ON DELETE SET NULL,
    CONSTRAINT fk_transfer_report_payment FOREIGN KEY (payment_id)
        REFERENCES payments (id) ON UPDATE RESTRICT ON DELETE SET NULL,
    CONSTRAINT fk_transfer_report_customer FOREIGN KEY (customer_user_id)
        REFERENCES users (id) ON UPDATE RESTRICT ON DELETE SET NULL,
    CONSTRAINT fk_transfer_report_reviewer FOREIGN KEY (reviewed_by)
        REFERENCES users (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_transfer_report_review_fields CHECK (
        (status = 'reported' AND reviewed_by IS NULL AND reviewed_at IS NULL)
        OR (status IN ('not_received','confirmed') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

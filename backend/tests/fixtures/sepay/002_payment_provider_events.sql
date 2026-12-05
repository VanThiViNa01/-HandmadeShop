-- TEST-ONLY event/audit table. Requires 001_base.sql.
-- MariaDB mysql client only; connect explicitly to 127.0.0.1:13308, use --abort-source-on-error, never use --force.
-- Verify CURRENT_USER() and SHOW GRANTS in the same session before sourcing; schema admin needs CREATE and FK privileges.
USE `handmade_sepay_test`;
DELIMITER //
BEGIN NOT ATOMIC
    DECLARE v_base_tables INT DEFAULT 0;
    DECLARE v_event_tables INT DEFAULT 0;

    IF @@port <> 13308
       OR BINARY DATABASE() <> BINARY 'handmade_sepay_test'
       OR LOWER(TRIM(TRAILING '/' FROM REPLACE(@@datadir, CHAR(92), '/')))
          <> 'd:/handmadeshop_sepaytest/instance_20261203_v2/data' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SePay event fixture blocked: wrong port, database, or datadir.';
    END IF;

    SELECT COUNT(*) INTO v_base_tables
      FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = 'handmade_sepay_test'
       AND TABLE_NAME IN ('users','orders','payments') AND ENGINE = 'InnoDB';
    SELECT COUNT(*) INTO v_event_tables
      FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = 'handmade_sepay_test' AND TABLE_NAME = 'payment_provider_events';
    IF v_base_tables <> 3 OR v_event_tables <> 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SePay event fixture blocked: base schema missing or event table already exists.';
    END IF;

    CREATE TABLE payment_provider_events (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        provider VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        environment ENUM('sandbox','live') NOT NULL,
        transaction_id VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        payment_id BIGINT(20) NULL DEFAULT NULL,
        order_id_snapshot BIGINT(20) NULL DEFAULT NULL,
        order_code_snapshot VARCHAR(50) NULL DEFAULT NULL,
        payment_stage_snapshot ENUM('deposit','balance','full') NULL DEFAULT NULL,
        transfer_type ENUM('in','out') NULL DEFAULT NULL,
        transfer_amount DECIMAL(12,2) NULL DEFAULT NULL,
        payment_code VARCHAR(80) NULL DEFAULT NULL,
        provider_reference VARCHAR(100) NULL DEFAULT NULL,
        payload_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        processing_status ENUM('received','matched','needs_review','ignored','failed') NOT NULL DEFAULT 'received',
        review_status ENUM('not_required','open','resolved') NOT NULL DEFAULT 'not_required',
        review_reason VARCHAR(80) NULL DEFAULT NULL,
        reviewed_by INT(11) NULL DEFAULT NULL,
        reviewed_at DATETIME(3) NULL DEFAULT NULL,
        review_note TEXT NULL,
        received_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        processed_at DATETIME(3) NULL DEFAULT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_provider_environment_transaction (provider, environment, transaction_id),
        KEY idx_provider_event_review (review_status, received_at),
        KEY idx_provider_event_payment (payment_id),
        CONSTRAINT fk_provider_event_payment FOREIGN KEY (payment_id) REFERENCES payments(id)
            ON UPDATE RESTRICT ON DELETE SET NULL,
        CONSTRAINT fk_provider_event_reviewer FOREIGN KEY (reviewed_by) REFERENCES users(id)
            ON UPDATE RESTRICT ON DELETE RESTRICT,
        CONSTRAINT ck_provider_event_review_fields CHECK (
            (review_status IN ('not_required','open') AND reviewed_by IS NULL AND reviewed_at IS NULL)
            OR (review_status = 'resolved' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
        )
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;
END//
DELIMITER ;

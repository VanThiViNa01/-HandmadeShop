-- PREPARED ONLY. DO NOT RUN against any database until schema review,
-- backup/restore rehearsal, a maintenance window, and explicit approval.
-- This migration creates a new table only; it never alters existing tables,
-- writes business rows, or changes the current checkout/API flow.

DELIMITER //
CREATE PROCEDURE preflight_handmade_deposit_intents()
BEGIN
    DECLARE v_count INT DEFAULT 0;
    DECLARE v_major INT DEFAULT 0;
    DECLARE v_minor INT DEFAULT 0;

    IF DATABASE() IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Select the intended database before migration.';
    END IF;

    IF VERSION() NOT LIKE '%MariaDB%' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'This prepared migration requires MariaDB; server identity is not MariaDB.';
    END IF;
    SET v_major = CAST(SUBSTRING_INDEX(VERSION(), '.', 1) AS UNSIGNED);
    SET v_minor = CAST(SUBSTRING_INDEX(SUBSTRING_INDEX(VERSION(), '.', 2), '.', -1) AS UNSIGNED);
    IF v_major < 10 OR (v_major = 10 AND v_minor < 2) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'MariaDB 10.2 or newer is required for enforced CHECK/generated-column constraints.';
    END IF;

    SELECT COUNT(*) INTO v_count
      FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME IN ('users','custom_requests','design_samples','quotations','orders','order_items','payments')
       AND ENGINE = 'InnoDB';
    IF v_count <> 7 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Required tables must exist and use InnoDB; inspect live schema before proceeding.';
    END IF;

    -- Exact signedness/width/precision checks protect FK compatibility and money snapshots.
    SELECT COUNT(*) INTO v_count
      FROM (
        SELECT 'users' AS t, 'id' AS c, 'int(11)' AS ty UNION ALL
        SELECT 'custom_requests', 'id', 'bigint(20)' UNION ALL
        SELECT 'custom_requests', 'user_id', 'int(11)' UNION ALL
        SELECT 'design_samples', 'id', 'bigint(20)' UNION ALL
        SELECT 'quotations', 'id', 'bigint(20)' UNION ALL
        SELECT 'quotations', 'custom_request_id', 'bigint(20)' UNION ALL
        SELECT 'quotations', 'unit_price', 'decimal(12,2)' UNION ALL
        SELECT 'quotations', 'quantity', 'int(11)' UNION ALL
        SELECT 'quotations', 'shipping_fee', 'decimal(12,2)' UNION ALL
        SELECT 'quotations', 'total_amount', 'decimal(12,2)' UNION ALL
        SELECT 'orders', 'id', 'bigint(20)' UNION ALL
        SELECT 'orders', 'custom_request_id', 'bigint(20)' UNION ALL
        SELECT 'orders', 'user_id', 'int(11)' UNION ALL
        SELECT 'orders', 'subtotal', 'decimal(12,2)' UNION ALL
        SELECT 'orders', 'shipping_fee', 'decimal(12,2)' UNION ALL
        SELECT 'orders', 'total_amount', 'decimal(12,2)' UNION ALL
        SELECT 'payments', 'id', 'bigint(20)' UNION ALL
        SELECT 'payments', 'order_id', 'bigint(20)' UNION ALL
        SELECT 'payments', 'amount', 'decimal(12,2)' UNION ALL
        SELECT 'payments', 'payment_stage', 'enum(''deposit'',''balance'',''full'')'
      ) required_columns
      JOIN information_schema.COLUMNS actual
        ON actual.TABLE_SCHEMA = DATABASE()
       AND actual.TABLE_NAME = required_columns.t
       AND actual.COLUMN_NAME = required_columns.c
       AND LOWER(actual.COLUMN_TYPE) = required_columns.ty;
    IF v_count <> 20 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Required columns/types differ from source-level expectations; stop and review SHOW CREATE TABLE.';
    END IF;

    SELECT COUNT(*) INTO v_count
      FROM (
        SELECT 'users' AS t, 'role' AS c UNION ALL SELECT 'users', 'status' UNION ALL
        SELECT 'custom_requests', 'status' UNION ALL SELECT 'custom_requests', 'title' UNION ALL SELECT 'custom_requests', 'request_code' UNION ALL
        SELECT 'design_samples', 'custom_request_id' UNION ALL
        SELECT 'quotations', 'quotation_code' UNION ALL SELECT 'quotations', 'status' UNION ALL SELECT 'quotations', 'confirmed_at' UNION ALL
        SELECT 'orders', 'order_code' UNION ALL SELECT 'orders', 'receiver_name' UNION ALL SELECT 'orders', 'receiver_phone' UNION ALL
        SELECT 'orders', 'shipping_address' UNION ALL SELECT 'orders', 'payment_method' UNION ALL SELECT 'orders', 'payment_status' UNION ALL
        SELECT 'orders', 'order_status' UNION ALL SELECT 'orders', 'note' UNION ALL
        SELECT 'order_items', 'id' UNION ALL SELECT 'order_items', 'order_id' UNION ALL SELECT 'order_items', 'product_id' UNION ALL
        SELECT 'order_items', 'product_name' UNION ALL SELECT 'order_items', 'price' UNION ALL SELECT 'order_items', 'quantity' UNION ALL SELECT 'order_items', 'subtotal' UNION ALL
        SELECT 'payments', 'payment_method' UNION ALL SELECT 'payments', 'status' UNION ALL SELECT 'payments', 'paid_at' UNION ALL
        SELECT 'payments', 'confirmed_by' UNION ALL SELECT 'payments', 'confirmation_key' UNION ALL SELECT 'payments', 'confirmation_paid_before'
      ) required_runtime_columns
      JOIN information_schema.COLUMNS actual
        ON actual.TABLE_SCHEMA = DATABASE()
       AND actual.TABLE_NAME = required_runtime_columns.t
       AND actual.COLUMN_NAME = required_runtime_columns.c;
    IF v_count <> 30 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Required runtime columns are missing; stop and review source/database schema compatibility.';
    END IF;

    -- Preserve the existing one-handmade-order-per-request and multi-payment safeguards.
    SELECT COUNT(*) INTO v_count FROM (
        SELECT INDEX_NAME FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND NON_UNIQUE = 0
         GROUP BY INDEX_NAME
        HAVING INDEX_NAME = 'uq_orders_custom_request'
           AND GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX SEPARATOR ',') = 'custom_request_id'
    ) order_request_keys;
    IF v_count = 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Missing unique orders(custom_request_id); do not create pre-order deposits until duplicate-order protection is verified.';
    END IF;

    SELECT COUNT(*) INTO v_count FROM (
        SELECT INDEX_NAME FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payments' AND NON_UNIQUE = 0
         GROUP BY INDEX_NAME
        HAVING GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX SEPARATOR ',') = 'order_id,payment_stage'
    ) payment_stage_keys;
    IF v_count = 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Missing unique payments(order_id,payment_stage); payment schema is not ready.';
    END IF;

    SELECT COUNT(*) INTO v_count FROM (
        SELECT INDEX_NAME
          FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = 'payments'
           AND INDEX_NAME = 'uq_payments_confirmation_key'
           AND NON_UNIQUE = 0
         GROUP BY INDEX_NAME
        HAVING COUNT(*) = 1
           AND MIN(SEQ_IN_INDEX) = 1
           AND GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX SEPARATOR ',') = 'confirmation_key'
    ) confirmation_key_indexes;
    IF v_count = 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Missing UNIQUE payments.uq_payments_confirmation_key on exactly confirmation_key; payment replay protection is not ready.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'handmade_deposit_intents'
    ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'handmade_deposit_intents already exists; inspect it instead of replacing it.';
    END IF;
END//
DELIMITER ;

CALL preflight_handmade_deposit_intents();
DROP PROCEDURE preflight_handmade_deposit_intents;

CREATE TABLE handmade_deposit_intents (
    id BIGINT NOT NULL AUTO_INCREMENT,
    custom_request_id BIGINT NOT NULL,
    quotation_id BIGINT NOT NULL,
    customer_id INT NOT NULL,

    subtotal_snapshot DECIMAL(12,2) NOT NULL,
    shipping_fee_snapshot DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    total_snapshot DECIMAL(12,2) NOT NULL,
    deposit_amount DECIMAL(12,2) NOT NULL,

    recipient_name VARCHAR(120) NOT NULL,
    recipient_phone VARCHAR(30) NOT NULL,
    shipping_address VARCHAR(500) NOT NULL,
    delivery_note TEXT NULL,

    qr_reference VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    status ENUM('pending','confirmed','cancelled') NOT NULL DEFAULT 'pending',
    bank_transaction_code VARCHAR(120) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
    confirmation_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    confirmed_at DATETIME(3) NULL,
    confirmed_by INT NULL,

    order_id BIGINT NULL,
    payment_id BIGINT NULL,

    -- Canceled intents release the quote for a new intent. Pending/confirmed
    -- intents occupy it. This enforces at most one non-canceled intent per quote.
    active_quotation_id BIGINT
      GENERATED ALWAYS AS (CASE WHEN status = 'cancelled' THEN NULL ELSE quotation_id END) PERSISTENT,

    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),

    PRIMARY KEY (id),
    UNIQUE KEY uq_hdi_qr_reference (qr_reference),
    UNIQUE KEY uq_hdi_active_quotation (active_quotation_id),
    UNIQUE KEY uq_hdi_bank_transaction (bank_transaction_code),
    UNIQUE KEY uq_hdi_confirmation_key (confirmation_key),
    UNIQUE KEY uq_hdi_order (order_id),
    UNIQUE KEY uq_hdi_payment (payment_id),
    KEY idx_hdi_request_status (custom_request_id, status),
    KEY idx_hdi_customer_created (customer_id, created_at),

    CONSTRAINT fk_hdi_request FOREIGN KEY (custom_request_id)
      REFERENCES custom_requests (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_hdi_quotation FOREIGN KEY (quotation_id)
      REFERENCES quotations (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_hdi_customer FOREIGN KEY (customer_id)
      REFERENCES users (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_hdi_confirming_admin FOREIGN KEY (confirmed_by)
      REFERENCES users (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_hdi_order FOREIGN KEY (order_id)
      REFERENCES orders (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_hdi_payment FOREIGN KEY (payment_id)
      REFERENCES payments (id) ON UPDATE RESTRICT ON DELETE RESTRICT,

    CONSTRAINT chk_hdi_amounts CHECK (
      subtotal_snapshot >= 0 AND shipping_fee_snapshot >= 0 AND
      total_snapshot = subtotal_snapshot + shipping_fee_snapshot AND
      deposit_amount > 0 AND deposit_amount <= subtotal_snapshot
    ),
    CONSTRAINT chk_hdi_status_audit CHECK (
      (status = 'pending' AND bank_transaction_code IS NULL AND confirmation_key IS NULL
        AND confirmed_at IS NULL AND confirmed_by IS NULL AND order_id IS NULL AND payment_id IS NULL)
      OR
      (status = 'confirmed' AND bank_transaction_code IS NOT NULL AND confirmation_key IS NOT NULL
        AND confirmed_at IS NOT NULL AND confirmed_by IS NOT NULL AND order_id IS NOT NULL AND payment_id IS NOT NULL)
      OR
      (status = 'cancelled' AND bank_transaction_code IS NULL AND confirmation_key IS NULL
        AND confirmed_at IS NULL AND confirmed_by IS NULL AND order_id IS NULL AND payment_id IS NULL)
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

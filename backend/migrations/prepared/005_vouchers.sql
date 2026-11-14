-- Prepared for MariaDB 11.5.2. NOT RUN.
-- Applies only to ready-made orders. Handmade orders keep discount_amount = 0.
-- This file is intentionally not idempotent. Before execution, verify that
-- vouchers does not exist, orders has no voucher_id/voucher_code/discount_amount,
-- orders and vouchers are InnoDB, and all existing orders satisfy:
-- total_amount = subtotal + shipping_fee and all three amounts are non-negative.
-- DDL is not atomic as a whole: CREATE TABLE can succeed before ALTER TABLE fails.
-- Inspect each statement's result before any recovery; do not blindly rerun.

CREATE TABLE vouchers (
    id BIGINT(20) NOT NULL AUTO_INCREMENT,
    code VARCHAR(50) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    discount_type ENUM('percent','fixed') NOT NULL,
    discount_value DECIMAL(12,2) NOT NULL,
    max_discount_amount DECIMAL(12,2) NULL,
    min_order_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    starts_at DATETIME NOT NULL,
    expires_at DATETIME NOT NULL,
    usage_limit INT(11) NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_vouchers_code (code),
    CONSTRAINT ck_vouchers_discount_value CHECK (
        discount_value > 0 AND
        (discount_type <> 'percent' OR discount_value <= 100.00) AND
        (max_discount_amount IS NULL OR max_discount_amount > 0) AND
        min_order_amount >= 0 AND
        (usage_limit IS NULL OR usage_limit > 0) AND
        expires_at > starts_at
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE orders
    ADD COLUMN voucher_id BIGINT(20) NULL,
    ADD COLUMN voucher_code VARCHAR(50) NULL,
    ADD COLUMN discount_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    ADD KEY idx_orders_voucher_usage (voucher_id, order_status, custom_request_id),
    ADD CONSTRAINT fk_orders_voucher FOREIGN KEY (voucher_id) REFERENCES vouchers(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    ADD CONSTRAINT ck_orders_discount_total CHECK (
        discount_amount >= 0 AND discount_amount <= subtotal AND
        total_amount = subtotal - discount_amount + shipping_fee
    );

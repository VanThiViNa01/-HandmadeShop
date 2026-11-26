-- Prepared only. Do NOT run until live schema metadata and existing rows are checked.
-- MariaDB 11.5.2 target. This migration preserves existing voucher/order rows:
-- new columns are nullable or default to zero, and existing discount types remain valid.
-- It is intentionally not idempotent. DDL may commit statement by statement.
-- Required preflight:
--   1) Confirm migrations 005 and 006 are applied and names/types of the current
--      CHECK constraints match ck_vouchers_discount_value and ck_orders_discount_total.
--   2) Confirm vouchers and orders use InnoDB, with the expected columns from 005/006.
--   3) Confirm all current voucher rows satisfy the replacement voucher CHECK below.
--   4) Confirm every order satisfies:
--        discount_amount >= 0 AND discount_amount <= subtotal AND
--        total_amount = subtotal - discount_amount + shipping_fee
--      and that all amount columns are non-negative. Do not proceed if any row fails.
--   5) Take a verified backup. Run each ALTER separately and inspect the result.

ALTER TABLE vouchers
    DROP CONSTRAINT ck_vouchers_discount_value,
    MODIFY COLUMN discount_type ENUM('percent','fixed','free_shipping') NOT NULL,
    ADD COLUMN customer_usage_limit INT(11) NULL DEFAULT NULL AFTER usage_limit,
    ADD CONSTRAINT ck_vouchers_discount_value CHECK (
        ((discount_type = 'free_shipping' AND discount_value = 0)
            OR (discount_type = 'percent' AND discount_value > 0 AND discount_value <= 100.00)
            OR (discount_type = 'fixed' AND discount_value > 0))
        AND (max_discount_amount IS NULL OR max_discount_amount > 0)
        AND min_order_amount >= 0
        AND (usage_limit IS NULL OR usage_limit > 0)
        AND (customer_usage_limit IS NULL OR customer_usage_limit > 0)
        AND expires_at > starts_at
    );

ALTER TABLE orders
    ADD COLUMN shipping_discount_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER discount_amount,
    DROP CONSTRAINT ck_orders_discount_total,
    ADD KEY idx_orders_voucher_customer_usage (voucher_id, user_id, order_status, custom_request_id),
    ADD CONSTRAINT ck_orders_discount_total CHECK (
        discount_amount >= 0 AND discount_amount <= subtotal
        AND shipping_discount_amount >= 0 AND shipping_discount_amount <= shipping_fee
        AND total_amount = subtotal - discount_amount + shipping_fee - shipping_discount_amount
    );

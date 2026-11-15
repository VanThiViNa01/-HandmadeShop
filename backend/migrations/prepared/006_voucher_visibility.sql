-- Prepared for MariaDB 11.5.2. NOT RUN.
-- Public exposure is opt-in: all existing vouchers remain private (is_public = 0).
-- Preflight: vouchers exists as InnoDB and does not already have is_public,
-- idx_vouchers_public_period, or ck_vouchers_is_public.
-- This ALTER is not safely repeatable; inspect metadata before any retry.

ALTER TABLE vouchers
    ADD COLUMN is_public TINYINT(1) NOT NULL DEFAULT 0 AFTER is_active,
    ADD KEY idx_vouchers_public_period (is_public, is_active, starts_at, expires_at),
    ADD CONSTRAINT ck_vouchers_is_public CHECK (is_public IN (0, 1));

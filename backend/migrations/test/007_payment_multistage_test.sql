-- TEST-ONLY rehearsal for payment multi-stage schema.
-- This file is NOT authorized for handmade_shop:3306. Apply only to a restored clone on 127.0.0.1:13306.
-- No DML/backfill is performed; all existing payments retain payment_stage=NULL.
-- Preflight before each application: verify server-id 513306 and exact test datadir/database;
-- orders/payments are InnoDB; payments.amount is DECIMAL(12,2); orders.payment_status includes deposit_paid;
-- existing UNIQUE(order_id) is uq_payments_order and no conflicting index/column definitions exist.
-- users.id is INT(11) in production while paymentService currently requires confirmed_by BIGINT.
-- Therefore confirmed_by is BIGINT(20) NULL without an FK in this test migration; IDs fit, but DB referential enforcement is absent.
-- Ordering is intentional: metadata, idempotency index, staged-payment index, then drop old order-only UNIQUE last.

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS payment_stage ENUM('deposit','balance','full') NULL DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS confirmation_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS confirmed_by BIGINT(20) NULL DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS confirmation_paid_before DECIMAL(12,2) NULL DEFAULT NULL;

ALTER TABLE payments
  ADD UNIQUE INDEX IF NOT EXISTS uq_payments_confirmation_key (confirmation_key);

ALTER TABLE payments
  ADD UNIQUE INDEX IF NOT EXISTS uq_payments_order_stage (order_id, payment_stage);

ALTER TABLE payments
  DROP INDEX IF EXISTS uq_payments_order;
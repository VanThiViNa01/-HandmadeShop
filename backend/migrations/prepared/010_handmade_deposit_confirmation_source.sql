-- PREPARED ONLY. Review and back up before execution; this file has NOT been run.
-- Adds an explicit audit source for manual vs. localhost-demo deposit confirmation.
-- Existing rows receive the DEFAULT 'manual'; no existing data is overwritten by DML.
-- The existing payment/order/FK/unique-key records remain unchanged.
-- One-shot MariaDB 11.x migration. Run with a client that stops on the first SQL error.

SET @hdi_source_preflight_ok = (
    SELECT CASE WHEN
        DATABASE() = 'handmade_shop'
        AND LOWER(VERSION()) LIKE '%mariadb%'
        AND (
            SELECT COUNT(*) FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'handmade_deposit_intents'
              AND TABLE_TYPE = 'BASE TABLE'
              AND ENGINE = 'InnoDB'
        ) = 1
        AND NOT EXISTS (
            SELECT 1 FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'handmade_deposit_intents'
              AND COLUMN_NAME = 'confirmation_source'
        )
        AND (
            SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'handmade_deposit_intents'
              AND COLUMN_NAME IN ('status','bank_transaction_code','confirmation_key','confirmed_at','confirmed_by','order_id','payment_id')
        ) = 7
        AND (
            SELECT COUNT(*) FROM information_schema.CHECK_CONSTRAINTS
            WHERE CONSTRAINT_SCHEMA = DATABASE()
              AND CONSTRAINT_NAME = 'chk_hdi_status_audit'
              AND LOWER(CHECK_CLAUSE) LIKE '%bank_transaction_code%'
              AND LOWER(CHECK_CLAUSE) LIKE '%confirmed_by%'
        ) = 1
        AND (
            SELECT COUNT(*) FROM information_schema.STATISTICS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'handmade_deposit_intents'
              AND NON_UNIQUE = 0
              AND INDEX_NAME IN ('uq_hdi_bank_transaction','uq_hdi_confirmation_key','uq_hdi_order','uq_hdi_payment')
        ) = 4
        AND (
            SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
            WHERE CONSTRAINT_SCHEMA = DATABASE()
              AND TABLE_NAME = 'handmade_deposit_intents'
              AND CONSTRAINT_TYPE = 'FOREIGN KEY'
              AND CONSTRAINT_NAME IN ('fk_hdi_request','fk_hdi_quotation','fk_hdi_customer','fk_hdi_confirming_admin','fk_hdi_order','fk_hdi_payment')
        ) = 6
    THEN 1 ELSE 0 END
);

-- Fail closed before DDL if the live schema differs from the reviewed baseline.
-- Use mysql.exe with --abort-source-on-error and without --force.
SET @hdi_source_gate_sql = IF(
    COALESCE(@hdi_source_preflight_ok, 0) = 1,
    'SELECT ''HDI_CONFIRMATION_SOURCE_PREFLIGHT_OK'' AS migration_preflight',
    'SELECT * FROM'
);
PREPARE hdi_source_gate FROM @hdi_source_gate_sql;
EXECUTE hdi_source_gate;
DEALLOCATE PREPARE hdi_source_gate;

ALTER TABLE handmade_deposit_intents
  ADD COLUMN confirmation_source ENUM('manual','simulation') NOT NULL DEFAULT 'manual' AFTER status,
  DROP CONSTRAINT chk_hdi_status_audit,
  ADD CONSTRAINT chk_hdi_status_audit CHECK (
    (status = 'pending' AND confirmation_source = 'manual'
      AND bank_transaction_code IS NULL AND confirmation_key IS NULL
      AND confirmed_at IS NULL AND confirmed_by IS NULL AND order_id IS NULL AND payment_id IS NULL)
    OR
    (status = 'confirmed' AND confirmation_source = 'manual'
      AND bank_transaction_code IS NOT NULL AND confirmation_key IS NOT NULL
      AND confirmed_at IS NOT NULL AND confirmed_by IS NOT NULL AND order_id IS NOT NULL AND payment_id IS NOT NULL)
    OR
    (status = 'confirmed' AND confirmation_source = 'simulation'
      AND bank_transaction_code IS NULL AND confirmation_key IS NOT NULL
      AND confirmed_at IS NOT NULL AND confirmed_by IS NOT NULL AND order_id IS NOT NULL AND payment_id IS NOT NULL)
    OR
    (status = 'cancelled' AND confirmation_source = 'manual'
      AND bank_transaction_code IS NULL AND confirmation_key IS NULL
      AND confirmed_at IS NULL AND confirmed_by IS NULL AND order_id IS NULL AND payment_id IS NULL)
  );

-- Read-only verification after an approved execution:
-- SHOW CREATE TABLE handmade_deposit_intents;
-- Confirm confirmation_source ENUM('manual','simulation') NOT NULL DEFAULT 'manual'.
-- Confirm chk_hdi_status_audit has manual and simulation branches as above.
-- Confirm the six original FK names and uq_hdi_bank_transaction,
-- uq_hdi_confirmation_key, uq_hdi_order and uq_hdi_payment remain present.

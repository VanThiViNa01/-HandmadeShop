-- PREPARED ROLLBACK ONLY. Requires separate approval; never run automatically.
-- Rollback is prohibited while any SePay-confirmed deposit exists because
-- the prior ENUM/CHECK cannot represent those valid audit records.
-- If sourced as a script, require the MariaDB client to stop on the first error.
SELECT DATABASE() AS selected_database, VERSION() AS mariadb_version,
       (DATABASE() = 'handmade_shop' AND VERSION() LIKE '11.8.10-MariaDB%') AS target_ok;
SELECT COUNT(*) AS sepay_confirmed_rows
FROM handmade_deposit_intents
WHERE confirmation_source = 'sepay' AND status = 'confirmed';

SET @hdi_014_rollback_ok = (
  SELECT CASE WHEN DATABASE() = 'handmade_shop'
    AND VERSION() LIKE '11.8.10-MariaDB%'
    AND (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()
      AND TABLE_NAME='handmade_deposit_intents' AND COLUMN_NAME='confirmation_source'
      AND COLUMN_TYPE="enum('manual','simulation','sepay')" AND IS_NULLABLE='NO' AND COLUMN_DEFAULT='manual') = 1
    AND NOT EXISTS (SELECT 1 FROM handmade_deposit_intents WHERE confirmation_source='sepay')
    THEN 1 ELSE 0 END
);
SET @hdi_014_rollback_gate_sql = IF(COALESCE(@hdi_014_rollback_ok,0)=1,
  'SELECT ''SEPAY_HANDMADE_014_ROLLBACK_PREFLIGHT_OK'' AS rollback_preflight', 'SELECT * FROM');
PREPARE hdi_014_rollback_gate FROM @hdi_014_rollback_gate_sql;
EXECUTE hdi_014_rollback_gate;
DEALLOCATE PREPARE hdi_014_rollback_gate;

-- Do not run the ALTER below unless sepay_confirmed_rows = 0 and the schema exactly matches
-- migration 014 postflight. MariaDB DDL may commit implicitly.
ALTER TABLE handmade_deposit_intents
  MODIFY COLUMN confirmation_source ENUM('manual','simulation') NOT NULL DEFAULT 'manual' AFTER status,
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

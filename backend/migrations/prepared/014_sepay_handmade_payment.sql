-- PREPARED ONLY. Do not execute until separately approved.
-- MariaDB 11.8.10 / handmade_shop. This migration changes only the allowed
-- confirmation audit source and its CHECK. It performs no DML and does not
-- change existing order, payment, quote, deposit, or webhook-event rows.
-- MariaDB DDL can implicitly commit: run the single ALTER only after backup,
-- stop on error, inspect SHOW CREATE TABLE, and never blindly rerun this file.
-- If using the whole file as a script, use a client configured to stop on the
-- first error (mysql.exe --abort-source-on-error); do not use --force.

-- READ-ONLY PREFLIGHT. Every result must match the reviewed current schema.
SELECT DATABASE() AS selected_database, VERSION() AS mariadb_version,
       (DATABASE() = 'handmade_shop' AND VERSION() LIKE '11.8.10-MariaDB%') AS target_ok;

SELECT TABLE_NAME, ENGINE
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN
 ('handmade_deposit_intents','custom_requests','quotations','orders','payments','payment_provider_events');

SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'handmade_deposit_intents'
  AND COLUMN_NAME IN ('status','confirmation_source','bank_transaction_code','confirmation_key','confirmed_at','confirmed_by','order_id','payment_id')
ORDER BY ORDINAL_POSITION;

SELECT CONSTRAINT_NAME, TABLE_NAME, CONSTRAINT_TYPE
FROM information_schema.TABLE_CONSTRAINTS
WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'handmade_deposit_intents'
ORDER BY CONSTRAINT_TYPE, CONSTRAINT_NAME;

SELECT CONSTRAINT_NAME, CHECK_CLAUSE
FROM information_schema.CHECK_CONSTRAINTS
WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'chk_hdi_status_audit';

SELECT INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'handmade_deposit_intents'
ORDER BY INDEX_NAME, SEQ_IN_INDEX;

-- Stop unless zero: existing rows must use only the two currently supported
-- sources and each confirmed intent must point to its matching order/payment.
SELECT
  SUM(confirmation_source NOT IN ('manual','simulation')) AS unexpected_sources,
  SUM(status='confirmed' AND (order_id IS NULL OR payment_id IS NULL OR confirmation_key IS NULL OR confirmed_at IS NULL)) AS incomplete_audit,
  SUM(status='confirmed' AND NOT EXISTS (
      SELECT 1 FROM payments p WHERE p.id=handmade_deposit_intents.payment_id
        AND p.order_id=handmade_deposit_intents.order_id AND p.payment_stage='deposit' AND p.status='paid'
  )) AS broken_payment_links
FROM handmade_deposit_intents;
SELECT COUNT(*) AS intent_rows_before,
       SUM(status='pending') AS pending_rows_before,
       SUM(status='confirmed') AS confirmed_rows_before,
       SUM(status='cancelled') AS cancelled_rows_before
FROM handmade_deposit_intents;

-- Fail closed before DDL if the selected database, baseline ENUM, table engines,
-- and existing confirmed links do not match the reviewed migration-010 schema.
SET @hdi_014_preflight_ok = (
  SELECT CASE WHEN DATABASE() = 'handmade_shop'
    AND VERSION() LIKE '11.8.10-MariaDB%'
    AND (SELECT COUNT(*) FROM information_schema.TABLES
         WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('handmade_deposit_intents','custom_requests','quotations','orders','payments','payment_provider_events') AND ENGINE='InnoDB') = 6
    AND (SELECT COUNT(*) FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='handmade_deposit_intents' AND COLUMN_NAME='confirmation_source'
           AND COLUMN_TYPE="enum('manual','simulation')" AND IS_NULLABLE='NO' AND REPLACE(COLUMN_DEFAULT, CHAR(39), '')='manual') = 1
    AND (SELECT COUNT(*) FROM information_schema.CHECK_CONSTRAINTS
         WHERE CONSTRAINT_SCHEMA=DATABASE() AND CONSTRAINT_NAME='chk_hdi_status_audit') = 1
    AND (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
         WHERE CONSTRAINT_SCHEMA=DATABASE() AND TABLE_NAME='handmade_deposit_intents' AND CONSTRAINT_TYPE='FOREIGN KEY'
           AND CONSTRAINT_NAME IN ('fk_hdi_request','fk_hdi_quotation','fk_hdi_customer','fk_hdi_confirming_admin','fk_hdi_order','fk_hdi_payment')) = 6
    AND NOT EXISTS (SELECT 1 FROM handmade_deposit_intents WHERE confirmation_source NOT IN ('manual','simulation'))
    AND NOT EXISTS (SELECT 1 FROM handmade_deposit_intents i WHERE i.status='confirmed'
       AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.id=i.payment_id AND p.order_id=i.order_id AND p.payment_stage='deposit' AND p.status='paid'))
    THEN 1 ELSE 0 END
);
SET @hdi_014_gate_sql = IF(COALESCE(@hdi_014_preflight_ok,0)=1,
  'SELECT ''SEPAY_HANDMADE_014_PREFLIGHT_OK'' AS migration_preflight', 'SELECT * FROM');
PREPARE hdi_014_gate FROM @hdi_014_gate_sql;
EXECUTE hdi_014_gate;
DEALLOCATE PREPARE hdi_014_gate;

-- EXECUTE ONLY AFTER FINAL APPROVAL AND A VERIFIED FRESH BACKUP.
ALTER TABLE handmade_deposit_intents
  MODIFY COLUMN confirmation_source ENUM('manual','simulation','sepay') NOT NULL DEFAULT 'manual' AFTER status,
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
    (status = 'confirmed' AND confirmation_source = 'sepay'
      AND bank_transaction_code IS NOT NULL AND confirmation_key IS NOT NULL
      AND confirmed_at IS NOT NULL AND confirmed_by IS NULL AND order_id IS NOT NULL AND payment_id IS NOT NULL)
    OR
    (status = 'cancelled' AND confirmation_source = 'manual'
      AND bank_transaction_code IS NULL AND confirmation_key IS NULL
      AND confirmed_at IS NULL AND confirmed_by IS NULL AND order_id IS NULL AND payment_id IS NULL)
  );

-- READ-ONLY POSTFLIGHT. Check the source ENUM, CHECK branch, unchanged unique
-- keys/FKs, and compare row counts and aggregate IDs against the preflight.
SHOW CREATE TABLE handmade_deposit_intents;
SELECT confirmation_source, status, COUNT(*) AS row_count
FROM handmade_deposit_intents GROUP BY confirmation_source, status;
SELECT COUNT(*) AS intent_rows_after,
       SUM(status='pending') AS pending_rows_after,
       SUM(status='confirmed') AS confirmed_rows_after,
       SUM(status='cancelled') AS cancelled_rows_after
FROM handmade_deposit_intents;
SELECT CONSTRAINT_NAME, TABLE_NAME, CONSTRAINT_TYPE
FROM information_schema.TABLE_CONSTRAINTS
WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'handmade_deposit_intents'
ORDER BY CONSTRAINT_TYPE, CONSTRAINT_NAME;

-- Replacement for 003_delivery_coordinates.sql for MariaDB 11.5.x.
-- This file deliberately contains no CREATE PROCEDURE, CALL, DROP PROCEDURE,
-- DELIMITER, or mysql.proc access. Keep the original migration unchanged.
--
-- One-shot migration: run only against the exact pre-migration schema after
-- backup verification. It is NOT safe to rerun after any ALTER succeeded.
-- Run with mysql.exe reading this file through stdin and WITHOUT --force.
-- The prepared-statement gate fails before DDL if any preflight condition is
-- false. MariaDB ALTER TABLE is not atomic across the three tables.

SET @handmade_mig003_nr_version_text = LOWER(VERSION());
SET @handmade_mig003_nr_version_prefix = TRIM(BOTH '-' FROM SUBSTRING_INDEX(@handmade_mig003_nr_version_text, 'mariadb', 1));
SET @handmade_mig003_nr_version_candidate = SUBSTRING_INDEX(@handmade_mig003_nr_version_prefix, '-', -1);
SET @handmade_mig003_nr_version_format_ok = @handmade_mig003_nr_version_candidate REGEXP '^[0-9]+[.][0-9]+[.][0-9]+$';
SET @handmade_mig003_nr_version_major = CASE WHEN @handmade_mig003_nr_version_format_ok THEN CAST(SUBSTRING_INDEX(@handmade_mig003_nr_version_candidate, '.', 1) AS UNSIGNED) ELSE 0 END;
SET @handmade_mig003_nr_version_minor = CASE WHEN @handmade_mig003_nr_version_format_ok THEN CAST(SUBSTRING_INDEX(SUBSTRING_INDEX(@handmade_mig003_nr_version_candidate, '.', 2), '.', -1) AS UNSIGNED) ELSE 0 END;
SET @handmade_mig003_nr_version_patch = CASE WHEN @handmade_mig003_nr_version_format_ok THEN CAST(SUBSTRING_INDEX(@handmade_mig003_nr_version_candidate, '.', -1) AS UNSIGNED) ELSE 0 END;
SET @handmade_mig003_nr_version_ok = @handmade_mig003_nr_version_text LIKE '%mariadb%'
    AND @handmade_mig003_nr_version_format_ok
    AND (@handmade_mig003_nr_version_major > 10
      OR (@handmade_mig003_nr_version_major = 10 AND @handmade_mig003_nr_version_minor > 5)
      OR (@handmade_mig003_nr_version_major = 10 AND @handmade_mig003_nr_version_minor = 5 AND @handmade_mig003_nr_version_patch >= 10));

SET @handmade_mig003_nr_preflight_ok = (
    SELECT CASE WHEN
        DATABASE() = 'handmade_shop'
        AND @handmade_mig003_nr_version_ok = 1
        AND (
            SELECT COUNT(*)
              FROM information_schema.TABLES
             WHERE TABLE_SCHEMA = DATABASE()
               AND TABLE_TYPE = 'BASE TABLE'
               AND ENGINE = 'InnoDB'
               AND TABLE_NAME IN ('addresses', 'orders', 'handmade_deposit_intents')
        ) = 3
        AND NOT EXISTS (
            SELECT 1
              FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE()
               AND ((TABLE_NAME = 'addresses' AND COLUMN_NAME IN ('latitude', 'longitude'))
                 OR (TABLE_NAME = 'orders' AND COLUMN_NAME IN ('shipping_latitude', 'shipping_longitude'))
                 OR (TABLE_NAME = 'handmade_deposit_intents' AND COLUMN_NAME IN ('shipping_latitude', 'shipping_longitude')))
        )
        AND NOT EXISTS (
            SELECT 1
              FROM information_schema.TABLE_CONSTRAINTS
             WHERE CONSTRAINT_SCHEMA = DATABASE()
               AND CONSTRAINT_NAME IN (
                   'ck_addresses_coordinate_pair',
                   'ck_orders_shipping_coordinate_pair',
                   'ck_hdi_shipping_coordinate_pair'
               )
        )
    THEN 1 ELSE 0 END
);

-- PREPARE rejects the intentionally invalid statement on a failed preflight.
-- In mysql.exe batch mode without --force, this stops processing before ALTER.
SET @handmade_mig003_nr_gate_sql = IF(
    COALESCE(@handmade_mig003_nr_preflight_ok, 0) = 1,
    'SELECT ''MIGRATION_003_PREFLIGHT_OK'' AS migration_preflight',
    'SELECT * FROM'
);
PREPARE handmade_mig003_nr_gate FROM @handmade_mig003_nr_gate_sql;
EXECUTE handmade_mig003_nr_gate;
DEALLOCATE PREPARE handmade_mig003_nr_gate;

ALTER TABLE addresses
  ADD COLUMN latitude DECIMAL(10,7) NULL,
  ADD COLUMN longitude DECIMAL(10,7) NULL,
  ADD CONSTRAINT ck_addresses_coordinate_pair CHECK (
    (latitude IS NULL AND longitude IS NULL) OR
    (latitude IS NOT NULL AND longitude IS NOT NULL
      AND latitude BETWEEN -90 AND 90
      AND longitude BETWEEN -180 AND 180)
  );

ALTER TABLE orders
  ADD COLUMN shipping_latitude DECIMAL(10,7) NULL,
  ADD COLUMN shipping_longitude DECIMAL(10,7) NULL,
  ADD CONSTRAINT ck_orders_shipping_coordinate_pair CHECK (
    (shipping_latitude IS NULL AND shipping_longitude IS NULL) OR
    (shipping_latitude IS NOT NULL AND shipping_longitude IS NOT NULL
      AND shipping_latitude BETWEEN -90 AND 90
      AND shipping_longitude BETWEEN -180 AND 180)
  );

ALTER TABLE handmade_deposit_intents
  ADD COLUMN shipping_latitude DECIMAL(10,7) NULL,
  ADD COLUMN shipping_longitude DECIMAL(10,7) NULL,
  ADD CONSTRAINT ck_hdi_shipping_coordinate_pair CHECK (
    (shipping_latitude IS NULL AND shipping_longitude IS NULL) OR
    (shipping_latitude IS NOT NULL AND shipping_longitude IS NOT NULL
      AND shipping_latitude BETWEEN -90 AND 90
      AND shipping_longitude BETWEEN -180 AND 180)
  );

-- Read-only verification after success: inspect information_schema.COLUMNS,
-- TABLE_CONSTRAINTS and CHECK_CONSTRAINTS for all six columns and three checks.
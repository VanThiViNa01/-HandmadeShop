-- PREPARED ONLY. Do not run against any database until a current backup has
-- been restored and verified, and the deployment target has been approved.
-- Target guard: this prepared migration is scoped to handmade_shop. For an
-- isolated rehearsal, use a separate edited copy with its own explicit name.
--
-- This migration only adds nullable coordinate columns and CHECK constraints.
-- MariaDB ALTER TABLE statements are not one atomic transaction across all
-- three tables. A failure can leave earlier table ALTERs applied; inspect the
-- schema and rerun only when each existing pair and CHECK matches exactly.
-- The helper routine is intentionally not replaced or auto-dropped on error.
-- If it remains after a failed CALL, inspect SHOW CREATE PROCEDURE first and
-- remove it manually only after confirming it is this migration's helper.

SET @handmade_mig003_expected_schema = 'handmade_shop';

DELIMITER //
CREATE PROCEDURE handmade_mig003_delivery_coordinates_guard_v1()
BEGIN
    DECLARE v_table_count INT DEFAULT 0;
    DECLARE v_present INT DEFAULT 0;
    DECLARE v_named_constraints INT DEFAULT 0;
    DECLARE v_matching_constraints INT DEFAULT 0;
    DECLARE v_clause LONGTEXT;
    DECLARE v_version_text VARCHAR(255);
    DECLARE v_version_prefix VARCHAR(255);
    DECLARE v_version_candidate VARCHAR(255);
    DECLARE v_version_major INT DEFAULT 0;
    DECLARE v_version_minor INT DEFAULT 0;
    DECLARE v_version_patch INT DEFAULT 0;

    -- Fail closed unless the operator explicitly selected the intended DB.
    IF DATABASE() IS NULL OR DATABASE() <> @handmade_mig003_expected_schema THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Migration 003 blocked: select the explicitly approved handmade_shop database.';
    END IF;

    SET v_version_text = LOWER(VERSION());
    IF v_version_text NOT LIKE '%mariadb%' THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Migration 003 requires MariaDB; another server family is selected.';
    END IF;

    -- Strip the MariaDB suffix, then take the last hyphen-delimited version
    -- triplet before it. This supports compatibility prefixes such as
    -- 5.5.5-11.5.2-MariaDB without relying on a fixed position in VERSION().
    SET v_version_prefix = TRIM(BOTH '-' FROM SUBSTRING_INDEX(v_version_text, 'mariadb', 1));
    SET v_version_candidate = SUBSTRING_INDEX(v_version_prefix, '-', -1);
    -- Validate the whole candidate before any numeric cast. A malformed or
    -- letter-bearing version is rejected before it can reach CAST().
    IF v_version_candidate NOT REGEXP '^[0-9]+[.][0-9]+[.][0-9]+$' THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Migration 003 blocked: MariaDB version string could not be parsed safely.';
    END IF;

    SET v_version_major = CAST(SUBSTRING_INDEX(v_version_candidate, '.', 1) AS UNSIGNED);
    SET v_version_minor = CAST(SUBSTRING_INDEX(SUBSTRING_INDEX(v_version_candidate, '.', 2), '.', -1) AS UNSIGNED);
    SET v_version_patch = CAST(SUBSTRING_INDEX(v_version_candidate, '.', -1) AS UNSIGNED);
    -- TABLE_NAME in information_schema.CHECK_CONSTRAINTS is available from
    -- MariaDB 10.5.10; this is the actual lower bound used by this preflight.
    IF v_version_major < 10 OR
       (v_version_major = 10 AND v_version_minor < 5) OR
       (v_version_major = 10 AND v_version_minor = 5 AND v_version_patch < 10) THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Migration 003 requires MariaDB 10.5.10 or newer for CHECK metadata preflight.';
    END IF;

    -- Validate every prerequisite table before checking any proposed ALTER.
    SELECT COUNT(*) INTO v_table_count
      FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_TYPE = 'BASE TABLE'
       AND ENGINE = 'InnoDB'
       AND TABLE_NAME IN ('addresses', 'orders', 'handmade_deposit_intents');
    IF v_table_count <> 3 THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Migration 003 blocked: all three required InnoDB tables must exist.';
    END IF;

    -- Validate the type/nullability of every existing coordinate column.
    IF EXISTS (
        SELECT 1
          FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND ((TABLE_NAME = 'addresses' AND COLUMN_NAME IN ('latitude', 'longitude'))
             OR (TABLE_NAME = 'orders' AND COLUMN_NAME IN ('shipping_latitude', 'shipping_longitude'))
             OR (TABLE_NAME = 'handmade_deposit_intents' AND COLUMN_NAME IN ('shipping_latitude', 'shipping_longitude')))
           AND (LOWER(COLUMN_TYPE) <> 'decimal(10,7)' OR IS_NULLABLE <> 'YES'
             OR NUMERIC_PRECISION <> 10 OR NUMERIC_SCALE <> 7)
    ) THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Migration 003 blocked: an existing coordinate column is not nullable DECIMAL(10,7).';
    END IF;

    -- Preflight ALL six columns before the first ALTER. A one-column pair is
    -- treated as an inconsistent state and must be reviewed manually.
    SELECT COUNT(*) INTO v_present FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'addresses'
       AND COLUMN_NAME IN ('latitude', 'longitude');
    IF v_present = 1 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Migration 003 blocked: addresses has a partial coordinate pair.';
    END IF;

    SELECT COUNT(*) INTO v_present FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders'
       AND COLUMN_NAME IN ('shipping_latitude', 'shipping_longitude');
    IF v_present = 1 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Migration 003 blocked: orders has a partial coordinate pair.';
    END IF;

    SELECT COUNT(*) INTO v_present FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'handmade_deposit_intents'
       AND COLUMN_NAME IN ('shipping_latitude', 'shipping_longitude');
    IF v_present = 1 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Migration 003 blocked: handmade_deposit_intents has a partial coordinate pair.';
    END IF;

    -- For a complete pair, require exactly the migration's CHECK on the same
    -- table and verify the actual CHECK_CLAUSE. For an absent pair, reject a
    -- name collision anywhere in the schema. Nothing is repaired implicitly.

    SELECT COUNT(*) INTO v_present FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'addresses'
       AND COLUMN_NAME IN ('latitude', 'longitude');
    SELECT COUNT(*) INTO v_named_constraints FROM information_schema.TABLE_CONSTRAINTS
     WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'ck_addresses_coordinate_pair';
    IF v_present = 0 AND v_named_constraints <> 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Migration 003 blocked: addresses CHECK name is already in use.';
    ELSEIF v_present = 2 THEN
        SELECT COUNT(*) INTO v_matching_constraints
          FROM information_schema.TABLE_CONSTRAINTS tc
          JOIN information_schema.CHECK_CONSTRAINTS cc
            ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA
           AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
           AND cc.TABLE_NAME = tc.TABLE_NAME
         WHERE tc.CONSTRAINT_SCHEMA = DATABASE() AND tc.TABLE_NAME = 'addresses'
           AND tc.CONSTRAINT_NAME = 'ck_addresses_coordinate_pair'
           AND tc.CONSTRAINT_TYPE = 'CHECK';
        IF v_named_constraints <> 1 OR v_matching_constraints <> 1 THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Migration 003 blocked: addresses coordinate CHECK is missing, duplicated, or on another table.';
        END IF;
        SELECT cc.CHECK_CLAUSE INTO v_clause
          FROM information_schema.CHECK_CONSTRAINTS cc
         WHERE cc.CONSTRAINT_SCHEMA = DATABASE() AND cc.CONSTRAINT_NAME = 'ck_addresses_coordinate_pair';
        SET v_clause = LOWER(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(v_clause, '`', ''), ' ', ''), CHAR(9), ''), CHAR(10), ''), CHAR(13), ''));
        IF v_clause <> '(latitudeisnullandlongitudeisnull)or(latitudeisnotnullandlongitudeisnotnullandlatitudebetween-90and90andlongitudebetween-180and180)' THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Migration 003 blocked: addresses coordinate CHECK expression does not match.';
        END IF;
    END IF;

    SELECT COUNT(*) INTO v_present FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders'
       AND COLUMN_NAME IN ('shipping_latitude', 'shipping_longitude');
    SELECT COUNT(*) INTO v_named_constraints FROM information_schema.TABLE_CONSTRAINTS
     WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'ck_orders_shipping_coordinate_pair';
    IF v_present = 0 AND v_named_constraints <> 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Migration 003 blocked: orders CHECK name is already in use.';
    ELSEIF v_present = 2 THEN
        SELECT COUNT(*) INTO v_matching_constraints
          FROM information_schema.TABLE_CONSTRAINTS tc
          JOIN information_schema.CHECK_CONSTRAINTS cc
            ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA
           AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
           AND cc.TABLE_NAME = tc.TABLE_NAME
         WHERE tc.CONSTRAINT_SCHEMA = DATABASE() AND tc.TABLE_NAME = 'orders'
           AND tc.CONSTRAINT_NAME = 'ck_orders_shipping_coordinate_pair'
           AND tc.CONSTRAINT_TYPE = 'CHECK';
        IF v_named_constraints <> 1 OR v_matching_constraints <> 1 THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Migration 003 blocked: orders coordinate CHECK is missing, duplicated, or on another table.';
        END IF;
        SELECT cc.CHECK_CLAUSE INTO v_clause
          FROM information_schema.CHECK_CONSTRAINTS cc
         WHERE cc.CONSTRAINT_SCHEMA = DATABASE() AND cc.CONSTRAINT_NAME = 'ck_orders_shipping_coordinate_pair';
        SET v_clause = LOWER(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(v_clause, '`', ''), ' ', ''), CHAR(9), ''), CHAR(10), ''), CHAR(13), ''));
        IF v_clause <> '(shipping_latitudeisnullandshipping_longitudeisnull)or(shipping_latitudeisnotnullandshipping_longitudeisnotnullandshipping_latitudebetween-90and90andshipping_longitudebetween-180and180)' THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Migration 003 blocked: orders coordinate CHECK expression does not match.';
        END IF;
    END IF;

    SELECT COUNT(*) INTO v_present FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'handmade_deposit_intents'
       AND COLUMN_NAME IN ('shipping_latitude', 'shipping_longitude');
    SELECT COUNT(*) INTO v_named_constraints FROM information_schema.TABLE_CONSTRAINTS
     WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'ck_hdi_shipping_coordinate_pair';
    IF v_present = 0 AND v_named_constraints <> 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Migration 003 blocked: handmade deposit CHECK name is already in use.';
    ELSEIF v_present = 2 THEN
        SELECT COUNT(*) INTO v_matching_constraints
          FROM information_schema.TABLE_CONSTRAINTS tc
          JOIN information_schema.CHECK_CONSTRAINTS cc
            ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA
           AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
           AND cc.TABLE_NAME = tc.TABLE_NAME
         WHERE tc.CONSTRAINT_SCHEMA = DATABASE() AND tc.TABLE_NAME = 'handmade_deposit_intents'
           AND tc.CONSTRAINT_NAME = 'ck_hdi_shipping_coordinate_pair'
           AND tc.CONSTRAINT_TYPE = 'CHECK';
        IF v_named_constraints <> 1 OR v_matching_constraints <> 1 THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Migration 003 blocked: handmade deposit coordinate CHECK is missing, duplicated, or on another table.';
        END IF;
        SELECT cc.CHECK_CLAUSE INTO v_clause
          FROM information_schema.CHECK_CONSTRAINTS cc
         WHERE cc.CONSTRAINT_SCHEMA = DATABASE() AND cc.CONSTRAINT_NAME = 'ck_hdi_shipping_coordinate_pair';
        SET v_clause = LOWER(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(v_clause, '`', ''), ' ', ''), CHAR(9), ''), CHAR(10), ''), CHAR(13), ''));
        IF v_clause <> '(shipping_latitudeisnullandshipping_longitudeisnull)or(shipping_latitudeisnotnullandshipping_longitudeisnotnullandshipping_latitudebetween-90and90andshipping_longitudebetween-180and180)' THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Migration 003 blocked: handmade deposit coordinate CHECK expression does not match.';
        END IF;
    END IF;

    -- Every prerequisite has now been checked. The ALTERs below are separate
    -- DDL operations; they are deliberately not described as one transaction.
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'addresses' AND COLUMN_NAME = 'latitude'
    ) THEN
        ALTER TABLE addresses
          ADD COLUMN latitude DECIMAL(10,7) NULL,
          ADD COLUMN longitude DECIMAL(10,7) NULL,
          ADD CONSTRAINT ck_addresses_coordinate_pair CHECK (
            (latitude IS NULL AND longitude IS NULL) OR
            (latitude IS NOT NULL AND longitude IS NOT NULL AND latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)
          );
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'shipping_latitude'
    ) THEN
        ALTER TABLE orders
          ADD COLUMN shipping_latitude DECIMAL(10,7) NULL,
          ADD COLUMN shipping_longitude DECIMAL(10,7) NULL,
          ADD CONSTRAINT ck_orders_shipping_coordinate_pair CHECK (
            (shipping_latitude IS NULL AND shipping_longitude IS NULL) OR
            (shipping_latitude IS NOT NULL AND shipping_longitude IS NOT NULL AND shipping_latitude BETWEEN -90 AND 90 AND shipping_longitude BETWEEN -180 AND 180)
          );
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'handmade_deposit_intents' AND COLUMN_NAME = 'shipping_latitude'
    ) THEN
        ALTER TABLE handmade_deposit_intents
          ADD COLUMN shipping_latitude DECIMAL(10,7) NULL,
          ADD COLUMN shipping_longitude DECIMAL(10,7) NULL,
          ADD CONSTRAINT ck_hdi_shipping_coordinate_pair CHECK (
            (shipping_latitude IS NULL AND shipping_longitude IS NULL) OR
            (shipping_latitude IS NOT NULL AND shipping_longitude IS NOT NULL AND shipping_latitude BETWEEN -90 AND 90 AND shipping_longitude BETWEEN -180 AND 180)
          );
    END IF;
END//
DELIMITER ;

CALL handmade_mig003_delivery_coordinates_guard_v1();
DROP PROCEDURE handmade_mig003_delivery_coordinates_guard_v1;

-- Completion check for the operator (read-only): inspect six columns and the
-- three CHECK_CLAUSE values in information_schema after the CALL succeeds.

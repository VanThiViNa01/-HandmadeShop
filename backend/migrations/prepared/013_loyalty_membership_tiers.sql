-- MEMBERSHIP TIER MIGRATION 013 (PREPARED; DO NOT RUN WITHOUT FINAL APPROVAL)
-- Approved rehearsal targets: MariaDB 11.5.2 and MariaDB 11.8.10 / handmade_shop.
-- This migration preserves existing point values and voucher rows. It does not
-- backfill, recalculate, or award points for any previous order.
--
-- SAFETY PROCEDURE
-- 1) Select handmade_shop in phpMyAdmin, then run the READ-ONLY PREFLIGHT
--    statements below individually. Stop unless every preflight check passes.
-- 2) Take and verify a full database backup.
-- 3) Execute each numbered DDL/seed statement separately, checking its result.
--    Do not run this whole file as a batch and do not assume a transaction can
--    roll back MariaDB DDL.
-- 4) Run the POSTFLIGHT statements below and compare the saved aggregate values.

-- ======================= READ-ONLY PREFLIGHT =======================
SELECT DATABASE() AS selected_database, VERSION() AS mariadb_version,
       CASE WHEN DATABASE() = 'handmade_shop'
                  AND (VERSION() LIKE '11.5.2-MariaDB%' OR VERSION() LIKE '11.8.10-MariaDB%')
            THEN 'PASS' ELSE 'FAIL' END AS target_check;

-- This consolidated preflight must return 1 for every column before DDL.
SELECT
  (SELECT COUNT(*) = 5 FROM information_schema.TABLES
   WHERE TABLE_SCHEMA = 'handmade_shop' AND ENGINE = 'InnoDB'
     AND TABLE_NAME IN ('loyalty_accounts','loyalty_point_transactions',
       'loyalty_rewards','loyalty_redemptions','loyalty_settings')) AS loyalty_tables_innodb,
  (SELECT COUNT(*) = 1 FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = 'handmade_shop' AND TABLE_NAME = 'users'
     AND COLUMN_NAME = 'id' AND COLUMN_TYPE = 'int(11)') AS users_id_signed_int,
  (SELECT COUNT(*) = 1 FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = 'handmade_shop' AND TABLE_NAME = 'loyalty_accounts'
     AND COLUMN_NAME = 'id' AND COLUMN_TYPE = 'bigint(20)') AS loyalty_account_id_signed_bigint,
  (SELECT COUNT(*) = 1 FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = 'handmade_shop' AND TABLE_NAME = 'loyalty_accounts'
     AND COLUMN_NAME = 'user_id' AND COLUMN_TYPE = 'int(11)') AS loyalty_user_fk_signed_int,
  (SELECT COUNT(*) = 1 FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = 'handmade_shop' AND TABLE_NAME = 'loyalty_point_transactions'
     AND COLUMN_NAME = 'account_id' AND COLUMN_TYPE = 'bigint(20)') AS transaction_account_fk_signed_bigint,
  (SELECT COUNT(*) = 1 FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = 'handmade_shop' AND TABLE_NAME = 'loyalty_point_transactions'
     AND COLUMN_NAME = 'customer_user_id' AND COLUMN_TYPE = 'int(11)') AS transaction_user_fk_signed_int,
  (SELECT COUNT(*) = 1 FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = 'handmade_shop' AND TABLE_NAME = 'loyalty_point_transactions'
     AND COLUMN_NAME = 'order_id' AND COLUMN_TYPE = 'bigint(20)') AS transaction_order_fk_signed_bigint,
  (SELECT COUNT(*) = 1 FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = 'handmade_shop' AND TABLE_NAME = 'loyalty_point_transactions'
     AND COLUMN_NAME = 'redemption_id' AND COLUMN_TYPE = 'bigint(20)') AS transaction_redemption_fk_signed_bigint,
  (SELECT COUNT(*) = 1 FROM information_schema.TABLE_CONSTRAINTS
   WHERE CONSTRAINT_SCHEMA = 'handmade_shop' AND TABLE_NAME = 'loyalty_point_transactions'
     AND CONSTRAINT_NAME = 'ck_loyalty_point_transaction_values'
     AND CONSTRAINT_TYPE = 'CHECK') AS original_transaction_check_present,
  (SELECT COUNT(*) = 0 FROM information_schema.TABLES
   WHERE TABLE_SCHEMA = 'handmade_shop' AND TABLE_NAME IN
     ('loyalty_membership_configs','loyalty_membership_tier_rules',
      'loyalty_membership_config_history')) AS no_new_table_collision,
  (SELECT COUNT(*) = 0 FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = 'handmade_shop' AND TABLE_NAME = 'loyalty_point_transactions'
     AND COLUMN_NAME IN ('calculation_version','membership_config_version',
       'tier_key_snapshot','tier_multiplier_snapshot')) AS no_new_column_collision;

SELECT TABLE_NAME, ENGINE, TABLE_COLLATION
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = 'handmade_shop'
  AND TABLE_NAME IN ('users','orders','payments','vouchers',
    'loyalty_accounts','loyalty_point_transactions','loyalty_rewards',
    'loyalty_redemptions','loyalty_settings')
ORDER BY TABLE_NAME;

SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = 'handmade_shop'
  AND ((TABLE_NAME = 'users' AND COLUMN_NAME = 'id')
    OR (TABLE_NAME = 'loyalty_accounts' AND COLUMN_NAME IN
        ('id','user_id','environment','available_points','total_earned_points','total_redeemed_points'))
    OR (TABLE_NAME = 'loyalty_point_transactions' AND COLUMN_NAME IN
        ('id','account_id','customer_user_id','environment','transaction_type','points_delta',
         'amount_basis','earning_step_amount','points_per_step','origin','idempotency_key'))
    OR (TABLE_NAME = 'loyalty_settings' AND COLUMN_NAME IN
        ('environment','earning_step_amount','points_per_step','updated_by')))
ORDER BY TABLE_NAME, ORDINAL_POSITION;

SELECT TABLE_NAME, CONSTRAINT_NAME, CONSTRAINT_TYPE
FROM information_schema.TABLE_CONSTRAINTS
WHERE CONSTRAINT_SCHEMA = 'handmade_shop'
  AND TABLE_NAME IN ('loyalty_accounts','loyalty_point_transactions',
    'loyalty_rewards','loyalty_redemptions','loyalty_settings')
ORDER BY TABLE_NAME, CONSTRAINT_TYPE, CONSTRAINT_NAME;

SELECT TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME,
       REFERENCED_COLUMN_NAME
FROM information_schema.KEY_COLUMN_USAGE
WHERE CONSTRAINT_SCHEMA = 'handmade_shop'
  AND TABLE_NAME IN ('loyalty_accounts','loyalty_point_transactions',
    'loyalty_rewards','loyalty_redemptions','loyalty_settings')
  AND REFERENCED_TABLE_NAME IS NOT NULL
ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION;

SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA = 'handmade_shop'
  AND TABLE_NAME IN ('loyalty_accounts','loyalty_point_transactions',
    'loyalty_rewards','loyalty_redemptions','loyalty_settings')
ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX;

SELECT TABLE_NAME
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = 'handmade_shop'
  AND TABLE_NAME IN ('loyalty_membership_configs',
    'loyalty_membership_tier_rules','loyalty_membership_config_history');

SELECT COLUMN_NAME
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = 'handmade_shop'
  AND TABLE_NAME = 'loyalty_point_transactions'
  AND COLUMN_NAME IN ('calculation_version','membership_config_version',
    'tier_key_snapshot','tier_multiplier_snapshot');

-- Confirm that none of the names used below already exists.
SELECT CONSTRAINT_NAME, TABLE_NAME, CONSTRAINT_TYPE
FROM information_schema.TABLE_CONSTRAINTS
WHERE CONSTRAINT_SCHEMA = 'handmade_shop'
  AND CONSTRAINT_NAME IN ('fk_loyalty_membership_config_updater',
    'fk_loyalty_membership_rules_config','fk_loyalty_membership_history_config',
    'fk_loyalty_membership_history_actor','fk_loyalty_points_membership_version',
    'ck_loyalty_membership_config_version','ck_loyalty_membership_rule_range',
    'ck_loyalty_membership_rule_multiplier','ck_loyalty_membership_history_json',
    'ck_loyalty_point_tier_snapshot');
SELECT INDEX_NAME, TABLE_NAME
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA = 'handmade_shop'
  AND INDEX_NAME IN ('idx_loyalty_membership_config_updater',
    'idx_loyalty_membership_history_actor_time','idx_loyalty_membership_rules_env_order',
    'idx_loyalty_points_config_version','uq_loyalty_membership_rules_min',
    'uq_loyalty_membership_rules_order','uq_loyalty_membership_history_version');

-- Save these aggregate results before any DDL; compare them after migration.
-- They contain no customer-level rows.
SELECT 'loyalty_accounts' AS source_table, COUNT(*) AS row_count,
       COALESCE(SUM(available_points),0) AS available_sum,
       COALESCE(SUM(total_earned_points),0) AS earned_sum,
       COALESCE(SUM(total_redeemed_points),0) AS redeemed_sum
FROM loyalty_accounts;
SELECT 'loyalty_point_transactions' AS source_table, COUNT(*) AS row_count,
       COALESCE(SUM(points_delta),0) AS points_delta_sum
FROM loyalty_point_transactions;
SELECT 'loyalty_redemptions' AS source_table, COUNT(*) AS row_count,
       COALESCE(SUM(points_spent),0) AS points_spent_sum
FROM loyalty_redemptions;
SELECT 'vouchers' AS source_table, COUNT(*) AS row_count FROM vouchers;

-- Also inspect these definitions before proceeding:
-- SHOW CREATE TABLE users;
-- SHOW CREATE TABLE loyalty_accounts;
-- SHOW CREATE TABLE loyalty_point_transactions;
-- SHOW CREATE TABLE loyalty_settings;

-- =========================== DDL / SEEDS ===========================
-- Step 1: versioned per-environment configuration header.
CREATE TABLE loyalty_membership_configs (
    environment ENUM('demo','production') NOT NULL,
    config_version INT UNSIGNED NOT NULL DEFAULT 1,
    updated_by INT(11) DEFAULT NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
        ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (environment),
    KEY idx_loyalty_membership_config_updater (updated_by),
    CONSTRAINT fk_loyalty_membership_config_updater FOREIGN KEY (updated_by)
        REFERENCES users(id) ON UPDATE RESTRICT ON DELETE SET NULL,
    CONSTRAINT ck_loyalty_membership_config_version CHECK (config_version IS NOT NULL AND config_version >= 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

-- Step 2: current four tier rules, separated by environment.
-- max_points_exclusive is exclusive: 100 means the preceding tier ends at 99.
CREATE TABLE loyalty_membership_tier_rules (
    environment ENUM('demo','production') NOT NULL,
    tier_key VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    tier_name VARCHAR(40) NOT NULL,
    min_points BIGINT(20) NOT NULL,
    max_points_exclusive BIGINT(20) DEFAULT NULL,
    tier_multiplier DECIMAL(8,4) NOT NULL,
    sort_order TINYINT UNSIGNED NOT NULL,
    PRIMARY KEY (environment, tier_key),
    UNIQUE KEY uq_loyalty_membership_rules_min (environment, min_points),
    UNIQUE KEY uq_loyalty_membership_rules_order (environment, sort_order),
    KEY idx_loyalty_membership_rules_env_order (environment, min_points, max_points_exclusive),
    CONSTRAINT fk_loyalty_membership_rules_config FOREIGN KEY (environment)
        REFERENCES loyalty_membership_configs(environment)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_loyalty_membership_rule_range CHECK (
        min_points IS NOT NULL AND min_points >= 0
        AND (max_points_exclusive IS NULL OR max_points_exclusive > min_points)
        AND sort_order BETWEEN 1 AND 4
        AND tier_key IN ('member','silver','gold','diamond')
    ),
    CONSTRAINT ck_loyalty_membership_rule_multiplier CHECK (
        tier_multiplier IS NOT NULL AND tier_multiplier > 0
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

-- Step 3: immutable per-version audit snapshots. Actor name remains available
-- if the corresponding user is later removed; changed_by_user_id is SET NULL.
CREATE TABLE loyalty_membership_config_history (
    id BIGINT(20) NOT NULL AUTO_INCREMENT,
    environment ENUM('demo','production') NOT NULL,
    config_version INT UNSIGNED NOT NULL,
    changed_by_user_id INT(11) DEFAULT NULL,
    changed_by_name_snapshot VARCHAR(100) NOT NULL,
    before_snapshot LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
    after_snapshot LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    customers_upgraded INT UNSIGNED NOT NULL DEFAULT 0,
    customers_downgraded INT UNSIGNED NOT NULL DEFAULT 0,
    customers_unchanged INT UNSIGNED NOT NULL DEFAULT 0,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_loyalty_membership_history_version (environment, config_version),
    KEY idx_loyalty_membership_history_actor_time (changed_by_user_id, created_at),
    CONSTRAINT fk_loyalty_membership_history_config FOREIGN KEY (environment)
        REFERENCES loyalty_membership_configs(environment)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_loyalty_membership_history_actor FOREIGN KEY (changed_by_user_id)
        REFERENCES users(id) ON UPDATE RESTRICT ON DELETE SET NULL,
    CONSTRAINT ck_loyalty_membership_history_json CHECK (
        after_snapshot IS NOT NULL AND JSON_VALID(after_snapshot) = 1
        AND (before_snapshot IS NULL OR JSON_VALID(before_snapshot) = 1)
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

-- Step 4: seed defaults for both environments. No existing loyalty/voucher rows
-- are updated. Run this INSERT only after steps 1-3 succeed.
INSERT INTO loyalty_membership_configs (environment, config_version, updated_by)
VALUES ('demo', 1, NULL), ('production', 1, NULL);

-- Step 5: default rule rows (each environment is independent).
INSERT INTO loyalty_membership_tier_rules
    (environment, tier_key, tier_name, min_points, max_points_exclusive, tier_multiplier, sort_order)
VALUES
    ('demo','member','Thành viên',0,100,1.0000,1),
    ('demo','silver','Bạc',100,300,1.1000,2),
    ('demo','gold','Vàng',300,600,1.2000,3),
    ('demo','diamond','Kim cương',600,NULL,1.5000,4),
    ('production','member','Thành viên',0,100,1.0000,1),
    ('production','silver','Bạc',100,300,1.1000,2),
    ('production','gold','Vàng',300,600,1.2000,3),
    ('production','diamond','Kim cương',600,NULL,1.5000,4);

-- Step 6: initial history rows document the seeded policy, not a user change.
INSERT INTO loyalty_membership_config_history
    (environment, config_version, changed_by_user_id, changed_by_name_snapshot,
     before_snapshot, after_snapshot)
SELECT environment, config_version, NULL, 'Migration 013 - default policy', NULL,
       JSON_ARRAY(
         JSON_OBJECT('tier_key','member','tier_name','Thành viên','min_points',0,'max_points_exclusive',100,'tier_multiplier',1.0000,'sort_order',1),
         JSON_OBJECT('tier_key','silver','tier_name','Bạc','min_points',100,'max_points_exclusive',300,'tier_multiplier',1.1000,'sort_order',2),
         JSON_OBJECT('tier_key','gold','tier_name','Vàng','min_points',300,'max_points_exclusive',600,'tier_multiplier',1.2000,'sort_order',3),
         JSON_OBJECT('tier_key','diamond','tier_name','Kim cương','min_points',600,'max_points_exclusive',NULL,'tier_multiplier',1.5000,'sort_order',4)
       )
FROM loyalty_membership_configs;

-- Step 7: add nullable tier snapshots. Existing rows receive only the explicit
-- legacy version marker; all existing point amounts and base-rate snapshots
-- remain unchanged, and tier snapshot fields remain NULL.
ALTER TABLE loyalty_point_transactions
    ADD COLUMN calculation_version ENUM('legacy','tiered_v1') NOT NULL DEFAULT 'legacy'
        AFTER points_per_step,
    ADD COLUMN membership_config_version INT UNSIGNED DEFAULT NULL
        AFTER calculation_version,
    ADD COLUMN tier_key_snapshot VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL
        AFTER membership_config_version,
    ADD COLUMN tier_multiplier_snapshot DECIMAL(8,4) DEFAULT NULL
        AFTER tier_key_snapshot;

-- Step 8: bind new versioned earn rows to durable history for their environment.
ALTER TABLE loyalty_point_transactions
    ADD KEY idx_loyalty_points_config_version (environment, membership_config_version),
    ADD CONSTRAINT fk_loyalty_points_membership_version
        FOREIGN KEY (environment, membership_config_version)
        REFERENCES loyalty_membership_config_history(environment, config_version)
        ON UPDATE RESTRICT ON DELETE RESTRICT;

-- Step 9: install the expanded CHECK before removing the old one. If this
-- statement fails, the original CHECK remains active.
ALTER TABLE loyalty_point_transactions
    ADD CONSTRAINT ck_loyalty_point_tier_snapshot CHECK (
      (
        transaction_type = 'earn' AND points_delta > 0
        AND order_id IS NOT NULL AND order_code_snapshot IS NOT NULL
        AND amount_basis IS NOT NULL AND amount_basis > 0
        AND earning_step_amount IS NOT NULL AND earning_step_amount > 0
        AND points_per_step IS NOT NULL AND points_per_step > 0
        AND redemption_id IS NULL AND origin IN ('paid_order','simulation')
        AND (origin <> 'simulation' OR environment = 'demo')
        AND (
          (calculation_version = 'legacy' AND membership_config_version IS NULL
            AND tier_key_snapshot IS NULL AND tier_multiplier_snapshot IS NULL)
          OR
          (calculation_version = 'tiered_v1' AND membership_config_version IS NOT NULL
            AND tier_key_snapshot IS NOT NULL
            AND tier_key_snapshot IN ('member','silver','gold','diamond')
            AND tier_multiplier_snapshot IS NOT NULL AND tier_multiplier_snapshot > 0)
        )
      )
      OR
      (
        transaction_type = 'redeem' AND points_delta < 0
        AND order_id IS NULL AND order_code_snapshot IS NULL
        AND amount_basis IS NULL AND earning_step_amount IS NULL
        AND points_per_step IS NULL AND redemption_id IS NOT NULL
        AND origin = 'redemption' AND calculation_version = 'legacy'
        AND membership_config_version IS NULL AND tier_key_snapshot IS NULL
        AND tier_multiplier_snapshot IS NULL
      )
    );

-- Step 10: remove the superseded CHECK only after step 9 passed.
ALTER TABLE loyalty_point_transactions
    DROP CONSTRAINT ck_loyalty_point_transaction_values;

-- ======================= READ-ONLY POSTFLIGHT =======================
-- Run only after all steps complete. Every result must match the expected value.
SELECT TABLE_NAME, ENGINE, TABLE_COLLATION
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = 'handmade_shop'
  AND TABLE_NAME IN ('loyalty_membership_configs','loyalty_membership_tier_rules',
                     'loyalty_membership_config_history')
ORDER BY TABLE_NAME;

SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = 'handmade_shop'
  AND ((TABLE_NAME = 'loyalty_point_transactions' AND COLUMN_NAME IN
        ('calculation_version','membership_config_version','tier_key_snapshot','tier_multiplier_snapshot'))
    OR (TABLE_NAME = 'loyalty_membership_configs')
    OR (TABLE_NAME = 'loyalty_membership_tier_rules')
    OR (TABLE_NAME = 'loyalty_membership_config_history'))
ORDER BY TABLE_NAME, ORDINAL_POSITION;

SELECT environment, config_version, updated_by, updated_at
FROM loyalty_membership_configs ORDER BY environment;

SELECT
  (SELECT COUNT(*) = 2 FROM loyalty_membership_configs
   WHERE config_version = 1) AS two_initial_environment_configs,
  (SELECT COUNT(*) = 8 FROM loyalty_membership_tier_rules) AS eight_default_rules,
  (SELECT COUNT(*) = 8 FROM loyalty_membership_tier_rules
   WHERE (tier_key='member' AND min_points=0 AND max_points_exclusive=100 AND tier_multiplier=1.0000)
      OR (tier_key='silver' AND min_points=100 AND max_points_exclusive=300 AND tier_multiplier=1.1000)
      OR (tier_key='gold' AND min_points=300 AND max_points_exclusive=600 AND tier_multiplier=1.2000)
      OR (tier_key='diamond' AND min_points=600 AND max_points_exclusive IS NULL AND tier_multiplier=1.5000)
  ) AS default_rule_values_match,
  (SELECT COUNT(*) = 2 FROM loyalty_membership_config_history
   WHERE config_version=1 AND changed_by_user_id IS NULL) AS two_initial_history_rows;

SELECT environment, tier_key, tier_name, min_points, max_points_exclusive,
       tier_multiplier, sort_order
FROM loyalty_membership_tier_rules
ORDER BY environment, sort_order;

SELECT environment, config_version, changed_by_user_id, changed_by_name_snapshot,
       customers_upgraded, customers_downgraded, customers_unchanged, created_at
FROM loyalty_membership_config_history
ORDER BY environment, config_version;

SELECT TABLE_NAME, CONSTRAINT_NAME, CONSTRAINT_TYPE
FROM information_schema.TABLE_CONSTRAINTS
WHERE CONSTRAINT_SCHEMA = 'handmade_shop'
  AND TABLE_NAME IN ('loyalty_membership_configs','loyalty_membership_tier_rules',
    'loyalty_membership_config_history','loyalty_point_transactions')
ORDER BY TABLE_NAME, CONSTRAINT_TYPE, CONSTRAINT_NAME;

SELECT
  (SELECT COUNT(*) = 5 FROM information_schema.TABLE_CONSTRAINTS
   WHERE CONSTRAINT_SCHEMA='handmade_shop' AND CONSTRAINT_TYPE='FOREIGN KEY'
     AND CONSTRAINT_NAME IN ('fk_loyalty_membership_config_updater',
       'fk_loyalty_membership_rules_config','fk_loyalty_membership_history_config',
       'fk_loyalty_membership_history_actor','fk_loyalty_points_membership_version')) AS expected_foreign_keys,
  (SELECT COUNT(*) = 5 FROM information_schema.TABLE_CONSTRAINTS
   WHERE CONSTRAINT_SCHEMA='handmade_shop' AND CONSTRAINT_TYPE='CHECK'
     AND CONSTRAINT_NAME IN ('ck_loyalty_membership_config_version',
       'ck_loyalty_membership_rule_range','ck_loyalty_membership_rule_multiplier',
       'ck_loyalty_membership_history_json','ck_loyalty_point_tier_snapshot')) AS expected_new_checks,
  (SELECT COUNT(*) = 0 FROM information_schema.TABLE_CONSTRAINTS
   WHERE CONSTRAINT_SCHEMA='handmade_shop' AND CONSTRAINT_NAME='ck_loyalty_point_transaction_values') AS old_check_removed;

SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA = 'handmade_shop'
  AND TABLE_NAME IN ('loyalty_membership_configs','loyalty_membership_tier_rules',
    'loyalty_membership_config_history','loyalty_point_transactions')
ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX;

-- Re-run the four aggregate preflight queries above and compare every count and
-- sum. Adding snapshots must not change balances, points_delta, redemptions,
-- vouchers, or existing transaction amounts. Existing ledger rows should all
-- have calculation_version='legacy' and NULL tier/config snapshots.
SELECT calculation_version, COUNT(*) AS row_count,
       SUM(membership_config_version IS NOT NULL) AS versioned_rows,
       SUM(tier_key_snapshot IS NOT NULL) AS tier_snapshot_rows,
       SUM(tier_multiplier_snapshot IS NOT NULL) AS multiplier_snapshot_rows
FROM loyalty_point_transactions
GROUP BY calculation_version;

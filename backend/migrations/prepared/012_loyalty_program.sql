-- PREPARED ONLY for MariaDB 11.5.2. DO NOT RUN without an approved,
-- verified backup and a successful read-only runtime preflight.
-- This migration does not backfill points for old completed orders.
-- It adds defaults only to new loyalty tables and classifies all existing
-- vouchers as source='admin' with NULL owner/environment.
--
-- IMPORTANT FOR PHPMYADMIN:
-- Select handmade_shop, run USE handmade_shop, then run the SELECT-only
-- PREFLIGHT block alone. Continue only when DATABASE() is handmade_shop and
-- every preflight boolean is 1 (with database_version_check = PASS).
-- Run each persistent DDL/INSERT separately, in order.
-- Execute each persistent DDL statement and seed INSERT separately,
-- inspecting success after each statement. Do not paste the whole file into
-- a client that may continue after an SQL error.
-- MariaDB DDL is not atomic as a whole; see deployment notes in the report.

-- ========================= PREFLIGHT =========================
USE handmade_shop;
SELECT DATABASE() AS database_name,
       VERSION() AS mariadb_version,
       CASE WHEN DATABASE()='handmade_shop'
                  AND LOWER(VERSION()) LIKE '%11.5%mariadb%'
            THEN 'PASS' ELSE 'FAIL' END AS database_version_check,
       (SELECT COUNT(*)=6 FROM information_schema.TABLES
        WHERE TABLE_SCHEMA=DATABASE()
          AND TABLE_NAME IN ('users','orders','payments','vouchers',
                             'handmade_deposit_intents','ordinary_transfer_reports')
          AND ENGINE='InnoDB') AS source_tables_innodb,
       (SELECT COUNT(*)=15 FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA=DATABASE() AND (
          (TABLE_NAME='users' AND COLUMN_NAME='id' AND LOWER(COLUMN_TYPE)='int(11)') OR
          (TABLE_NAME='orders' AND COLUMN_NAME='id' AND LOWER(COLUMN_TYPE)='bigint(20)') OR
          (TABLE_NAME='orders' AND COLUMN_NAME='user_id' AND LOWER(COLUMN_TYPE)='int(11)') OR
          (TABLE_NAME='orders' AND COLUMN_NAME='voucher_id' AND LOWER(COLUMN_TYPE)='bigint(20)' AND IS_NULLABLE='YES') OR
          (TABLE_NAME='payments' AND COLUMN_NAME='id' AND LOWER(COLUMN_TYPE)='bigint(20)') OR
          (TABLE_NAME='payments' AND COLUMN_NAME='order_id' AND LOWER(COLUMN_TYPE)='bigint(20)') OR
          (TABLE_NAME='payments' AND COLUMN_NAME='confirmed_by' AND LOWER(COLUMN_TYPE)='bigint(20)') OR
          (TABLE_NAME='payments' AND COLUMN_NAME='confirmation_key' AND LOWER(COLUMN_TYPE)='varchar(64)' AND CHARACTER_SET_NAME='ascii' AND COLLATION_NAME='ascii_bin') OR
          (TABLE_NAME='payments' AND COLUMN_NAME='payment_stage' AND LOWER(COLUMN_TYPE)="enum('deposit','balance','full')") OR
          (TABLE_NAME='vouchers' AND COLUMN_NAME='id' AND LOWER(COLUMN_TYPE)='bigint(20)') OR
          (TABLE_NAME='vouchers' AND COLUMN_NAME='code' AND LOWER(COLUMN_TYPE)='varchar(50)' AND CHARACTER_SET_NAME='ascii' AND COLLATION_NAME='ascii_bin') OR
          (TABLE_NAME='vouchers' AND COLUMN_NAME='customer_usage_limit' AND LOWER(COLUMN_TYPE)='int(11)') OR
          (TABLE_NAME='vouchers' AND COLUMN_NAME='is_public' AND LOWER(COLUMN_TYPE)='tinyint(1)' AND IS_NULLABLE='NO') OR
          (TABLE_NAME='orders' AND COLUMN_NAME='shipping_discount_amount' AND LOWER(COLUMN_TYPE)='decimal(12,2)') OR
          (TABLE_NAME='handmade_deposit_intents' AND COLUMN_NAME='confirmation_source' AND LOWER(COLUMN_TYPE)="enum('manual','simulation')")
        )) AS expected_key_columns,
       (SELECT COUNT(*)=1 FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='vouchers'
          AND INDEX_NAME='uq_vouchers_code' AND NON_UNIQUE=0 AND COLUMN_NAME='code') AS voucher_code_unique,
       EXISTS (SELECT 1 FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='orders'
          AND INDEX_NAME='idx_orders_voucher_customer_usage' AND COLUMN_NAME='voucher_id') AS migration_011_order_index,
       EXISTS (SELECT 1 FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='payments'
          AND INDEX_NAME='uq_payments_confirmation_key' AND NON_UNIQUE=0) AS payment_confirmation_unique,
       EXISTS (SELECT 1 FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='payments'
          AND INDEX_NAME='uq_payments_order_stage' AND NON_UNIQUE=0) AS payment_stage_unique,
       EXISTS (SELECT 1 FROM information_schema.STATISTICS s
        WHERE s.TABLE_SCHEMA=DATABASE() AND s.TABLE_NAME='orders' AND s.NON_UNIQUE=0
        GROUP BY s.INDEX_NAME HAVING COUNT(*)=1 AND MAX(s.COLUMN_NAME='order_code')=1) AS order_code_unique,
       EXISTS (SELECT 1 FROM information_schema.KEY_COLUMN_USAGE k
        JOIN information_schema.REFERENTIAL_CONSTRAINTS r
          ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND r.TABLE_NAME=k.TABLE_NAME
         AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME
        WHERE k.CONSTRAINT_SCHEMA=DATABASE() AND k.TABLE_NAME='orders'
          AND k.CONSTRAINT_NAME='fk_orders_voucher' AND k.COLUMN_NAME='voucher_id'
          AND k.REFERENCED_TABLE_NAME='vouchers' AND k.REFERENCED_COLUMN_NAME='id'
          AND r.DELETE_RULE='RESTRICT' AND r.UPDATE_RULE='RESTRICT') AS voucher_fk_matches,
       (EXISTS (SELECT 1 FROM information_schema.CHECK_CONSTRAINTS c
          WHERE c.CONSTRAINT_SCHEMA=DATABASE() AND c.CONSTRAINT_NAME='ck_vouchers_discount_value'
            AND LOWER(c.CHECK_CLAUSE) LIKE '%customer_usage_limit%'
            AND LOWER(c.CHECK_CLAUSE) LIKE '%free_shipping%')
        AND EXISTS (SELECT 1 FROM information_schema.CHECK_CONSTRAINTS c
          WHERE c.CONSTRAINT_SCHEMA=DATABASE() AND c.CONSTRAINT_NAME='ck_vouchers_is_public')
        AND EXISTS (SELECT 1 FROM information_schema.CHECK_CONSTRAINTS c
          WHERE c.CONSTRAINT_SCHEMA=DATABASE() AND c.CONSTRAINT_NAME='ck_orders_discount_total'
            AND LOWER(c.CHECK_CLAUSE) LIKE '%shipping_discount_amount%')) AS migration_011_checks,
       (NOT EXISTS (SELECT 1 FROM information_schema.TABLES
          WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN
            ('loyalty_accounts','loyalty_point_transactions','loyalty_rewards','loyalty_redemptions','loyalty_settings'))
        AND NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='vouchers'
            AND COLUMN_NAME IN ('owner_user_id','issued_source','issued_environment'))
        AND NOT EXISTS (SELECT 1 FROM information_schema.STATISTICS
          WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='vouchers'
            AND INDEX_NAME IN ('idx_vouchers_loyalty_owner','uq_vouchers_loyalty_scope'))
        AND NOT EXISTS (SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
          WHERE CONSTRAINT_SCHEMA=DATABASE()
            AND CONSTRAINT_NAME IN ('fk_vouchers_loyalty_owner','fk_loyalty_account_user',
              'fk_loyalty_points_account','fk_loyalty_points_order','fk_loyalty_points_redemption_scope',
              'fk_loyalty_reward_account','fk_loyalty_reward_definition','fk_loyalty_reward_voucher',
              'fk_loyalty_settings_admin','ck_vouchers_loyalty_origin'))) AS no_migration_collisions;

-- Record these aggregate values before DDL. Compare with the identical
-- query in POSTFLIGHT to detect changes to pre-existing voucher business data.
-- This intentionally emits no voucher codes or customer data.
SELECT COUNT(*) AS voucher_rows_before,
       COALESCE(SUM(CRC32(CONCAT_WS(CHAR(31),
           id, code, discount_type, CAST(discount_value AS CHAR),
           COALESCE(CAST(max_discount_amount AS CHAR),'#NULL#'),
           CAST(min_order_amount AS CHAR), CAST(starts_at AS CHAR), CAST(expires_at AS CHAR),
           COALESCE(CAST(usage_limit AS CHAR),'#NULL#'),
           COALESCE(CAST(customer_usage_limit AS CHAR),'#NULL#'),
           is_active, is_public, CAST(created_at AS CHAR), CAST(updated_at AS CHAR)
       ))),0) AS voucher_business_fingerprint_before
FROM vouchers;

-- ====================== PERSISTENT DDL =======================
-- Existing vouchers retain their code, rules, status, uses and visibility.
-- Existing rows receive issued_source='admin' and NULL owner/environment.
ALTER TABLE vouchers
    ADD COLUMN owner_user_id INT(11) NULL AFTER is_public,
    ADD COLUMN issued_source ENUM('admin','loyalty') NOT NULL DEFAULT 'admin' AFTER owner_user_id,
    ADD COLUMN issued_environment ENUM('demo','production') NULL AFTER issued_source,
    ADD KEY idx_vouchers_loyalty_owner (owner_user_id, issued_source, issued_environment, is_active, expires_at),
    ADD UNIQUE KEY uq_vouchers_loyalty_scope (id, owner_user_id, issued_environment, issued_source),
    ADD CONSTRAINT fk_vouchers_loyalty_owner FOREIGN KEY (owner_user_id)
        REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    ADD CONSTRAINT ck_vouchers_loyalty_origin CHECK (
        (issued_source='admin' AND owner_user_id IS NULL AND issued_environment IS NULL)
        OR
        (issued_source='loyalty' AND owner_user_id IS NOT NULL AND issued_environment IS NOT NULL
            AND is_public=0 AND usage_limit IS NOT NULL AND usage_limit=1
            AND customer_usage_limit IS NOT NULL AND customer_usage_limit=1)
    );

CREATE TABLE loyalty_accounts (
    id BIGINT(20) NOT NULL AUTO_INCREMENT,
    user_id INT(11) NOT NULL,
    environment ENUM('demo','production') NOT NULL,
    available_points BIGINT(20) NOT NULL DEFAULT 0,
    total_earned_points BIGINT(20) NOT NULL DEFAULT 0,
    total_redeemed_points BIGINT(20) NOT NULL DEFAULT 0,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_loyalty_accounts_user_environment (user_id, environment),
    UNIQUE KEY uq_loyalty_accounts_scope (id, user_id, environment),
    CONSTRAINT fk_loyalty_account_user FOREIGN KEY (user_id)
        REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_loyalty_account_balances CHECK (
        available_points >= 0 AND total_earned_points >= 0 AND total_redeemed_points >= 0
        AND available_points + total_redeemed_points = total_earned_points
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE loyalty_rewards (
    id BIGINT(20) NOT NULL AUTO_INCREMENT,
    reward_key VARCHAR(50) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    environment ENUM('demo','production') NOT NULL,
    name VARCHAR(120) NOT NULL,
    points_cost BIGINT(20) NOT NULL,
    discount_type ENUM('percent','fixed','free_shipping') NOT NULL,
    discount_value DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    max_discount_amount DECIMAL(12,2) NULL,
    min_order_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    voucher_validity_days INT(11) NOT NULL DEFAULT 30,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_loyalty_rewards_key_environment (reward_key, environment),
    UNIQUE KEY uq_loyalty_rewards_scope (id, environment),
    KEY idx_loyalty_rewards_active (environment, is_active, points_cost),
    CONSTRAINT ck_loyalty_reward_values CHECK (
        points_cost > 0 AND voucher_validity_days > 0 AND is_active IN (0,1)
        AND min_order_amount >= 0
        AND (max_discount_amount IS NULL OR max_discount_amount > 0)
        AND ((discount_type='free_shipping' AND discount_value=0)
          OR (discount_type='percent' AND discount_value > 0 AND discount_value <= 100)
          OR (discount_type='fixed' AND discount_value > 0))
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE loyalty_redemptions (
    id BIGINT(20) NOT NULL AUTO_INCREMENT,
    account_id BIGINT(20) NOT NULL,
    customer_user_id INT(11) NOT NULL,
    reward_id BIGINT(20) NOT NULL,
    voucher_id BIGINT(20) NOT NULL,
    environment ENUM('demo','production') NOT NULL,
    voucher_issued_source ENUM('admin','loyalty') NOT NULL DEFAULT 'loyalty',
    idempotency_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    request_fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    points_spent BIGINT(20) NOT NULL,
    reward_key_snapshot VARCHAR(50) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    reward_name_snapshot VARCHAR(120) NOT NULL,
    discount_type_snapshot ENUM('percent','fixed','free_shipping') NOT NULL,
    discount_value_snapshot DECIMAL(12,2) NOT NULL,
    max_discount_amount_snapshot DECIMAL(12,2) NULL,
    min_order_amount_snapshot DECIMAL(12,2) NOT NULL,
    redeemed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    expires_at DATETIME(3) NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_loyalty_redemptions_request (account_id, environment, idempotency_key),
    UNIQUE KEY uq_loyalty_redemptions_voucher (voucher_id),
    UNIQUE KEY uq_loyalty_redemptions_scope (id, account_id, customer_user_id, environment),
    KEY idx_loyalty_redemptions_customer_time (customer_user_id, environment, redeemed_at),
    CONSTRAINT fk_loyalty_reward_account FOREIGN KEY (account_id, customer_user_id, environment)
        REFERENCES loyalty_accounts(id, user_id, environment) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_loyalty_reward_definition FOREIGN KEY (reward_id, environment)
        REFERENCES loyalty_rewards(id, environment) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_loyalty_reward_voucher FOREIGN KEY
        (voucher_id, customer_user_id, environment, voucher_issued_source)
        REFERENCES vouchers(id, owner_user_id, issued_environment, issued_source)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_loyalty_redemption_values CHECK (
        voucher_issued_source='loyalty' AND points_spent > 0
        AND min_order_amount_snapshot >= 0 AND expires_at > redeemed_at
        AND (max_discount_amount_snapshot IS NULL OR max_discount_amount_snapshot > 0)
        AND ((discount_type_snapshot='free_shipping' AND discount_value_snapshot=0)
          OR (discount_type_snapshot='percent' AND discount_value_snapshot > 0 AND discount_value_snapshot <= 100)
          OR (discount_type_snapshot='fixed' AND discount_value_snapshot > 0))
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE loyalty_point_transactions (
    id BIGINT(20) NOT NULL AUTO_INCREMENT,
    account_id BIGINT(20) NOT NULL,
    customer_user_id INT(11) NOT NULL,
    environment ENUM('demo','production') NOT NULL,
    transaction_type ENUM('earn','redeem') NOT NULL,
    points_delta BIGINT(20) NOT NULL,
    order_id BIGINT(20) NULL,
    order_code_snapshot VARCHAR(50) NULL,
    amount_basis DECIMAL(12,2) NULL,
    earning_step_amount DECIMAL(12,2) NULL,
    points_per_step INT(11) NULL,
    origin ENUM('paid_order','simulation','redemption') NOT NULL,
    redemption_id BIGINT(20) NULL,
    idempotency_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_loyalty_point_order_type (order_id, transaction_type),
    UNIQUE KEY uq_loyalty_point_redemption_type (redemption_id, transaction_type),
    UNIQUE KEY uq_loyalty_point_idempotency (account_id, environment, idempotency_key),
    KEY idx_loyalty_point_account_time (account_id, environment, created_at, id),
    KEY idx_loyalty_point_customer_time (customer_user_id, environment, created_at, id),
    CONSTRAINT fk_loyalty_points_account FOREIGN KEY (account_id, customer_user_id, environment)
        REFERENCES loyalty_accounts(id, user_id, environment) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_loyalty_points_order FOREIGN KEY (order_id)
        REFERENCES orders(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_loyalty_points_redemption_scope FOREIGN KEY
        (redemption_id, account_id, customer_user_id, environment)
        REFERENCES loyalty_redemptions(id, account_id, customer_user_id, environment)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_loyalty_point_transaction_values CHECK (
        (transaction_type='earn' AND points_delta > 0 AND order_id IS NOT NULL
            AND order_code_snapshot IS NOT NULL
            AND amount_basis IS NOT NULL AND amount_basis > 0
            AND earning_step_amount IS NOT NULL AND earning_step_amount > 0
            AND points_per_step IS NOT NULL AND points_per_step > 0
            AND redemption_id IS NULL
            AND origin IN ('paid_order','simulation')
            AND (origin <> 'simulation' OR environment='demo'))
        OR
        (transaction_type='redeem' AND points_delta < 0 AND order_id IS NULL
            AND order_code_snapshot IS NULL AND amount_basis IS NULL
            AND earning_step_amount IS NULL AND points_per_step IS NULL AND redemption_id IS NOT NULL
            AND origin='redemption')
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE loyalty_settings (
    environment ENUM('demo','production') NOT NULL,
    earning_step_amount DECIMAL(12,2) NOT NULL DEFAULT 10000.00,
    points_per_step INT(11) NOT NULL DEFAULT 1,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    updated_by INT(11) NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (environment),
    CONSTRAINT fk_loyalty_settings_admin FOREIGN KEY (updated_by)
        REFERENCES users(id) ON UPDATE RESTRICT ON DELETE SET NULL,
    CONSTRAINT ck_loyalty_settings_values CHECK (
        earning_step_amount > 0 AND points_per_step > 0 AND is_active IN (0,1)
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

-- ===================== INITIAL CONFIGURATION =====================
-- No point transactions or points for existing completed orders are created.
INSERT INTO loyalty_settings (environment, earning_step_amount, points_per_step, is_active)
VALUES ('demo',10000.00,1,1), ('production',10000.00,1,1);

INSERT INTO loyalty_rewards
    (reward_key, environment, name, points_cost, discount_type, discount_value,
     max_discount_amount, min_order_amount, voucher_validity_days, is_active)
VALUES
    ('FIXED_50','demo','Voucher giảm 10.000đ',50,'fixed',10000.00,NULL,100000.00,30,1),
    ('FIXED_100','demo','Voucher giảm 25.000đ',100,'fixed',25000.00,NULL,200000.00,30,1),
    ('SHIP_150','demo','Voucher miễn phí vận chuyển',150,'free_shipping',0.00,30000.00,150000.00,30,1),
    ('FIXED_200','demo','Voucher giảm 50.000đ',200,'fixed',50000.00,NULL,350000.00,30,1),
    ('FIXED_50','production','Voucher giảm 10.000đ',50,'fixed',10000.00,NULL,100000.00,30,1),
    ('FIXED_100','production','Voucher giảm 25.000đ',100,'fixed',25000.00,NULL,200000.00,30,1),
    ('SHIP_150','production','Voucher miễn phí vận chuyển',150,'free_shipping',0.00,30000.00,150000.00,30,1),
    ('FIXED_200','production','Voucher giảm 50.000đ',200,'fixed',50000.00,NULL,350000.00,30,1);

-- =========================== POSTFLIGHT ===========================
SELECT DATABASE() AS database_name,
       CASE WHEN DATABASE()='handmade_shop' THEN 'PASS' ELSE 'FAIL' END AS database_context;

SELECT CASE WHEN
    DATABASE()='handmade_shop'
    AND (SELECT COUNT(*) FROM information_schema.TABLES
     WHERE TABLE_SCHEMA=DATABASE() AND ENGINE='InnoDB'
       AND TABLE_NAME IN ('loyalty_accounts','loyalty_point_transactions','loyalty_rewards',
                          'loyalty_redemptions','loyalty_settings')) = 5
    AND (SELECT COUNT(*) FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='vouchers'
           AND COLUMN_NAME IN ('owner_user_id','issued_source','issued_environment')) = 3
    AND (SELECT COUNT(*) FROM loyalty_settings
         WHERE earning_step_amount=10000.00 AND points_per_step=1 AND is_active=1
           AND environment IN ('demo','production')) = 2
    AND (SELECT COUNT(*) FROM loyalty_rewards) = 8
    AND (SELECT COUNT(*) FROM loyalty_rewards WHERE environment='demo') = 4
    AND (SELECT COUNT(*) FROM loyalty_rewards WHERE environment='production') = 4
    AND (SELECT COUNT(*) FROM loyalty_accounts) = 0
    AND (SELECT COUNT(*) FROM loyalty_point_transactions) = 0
    AND (SELECT COUNT(*) FROM loyalty_redemptions) = 0
    AND (SELECT COUNT(*) FROM vouchers
         WHERE issued_source='admin' AND owner_user_id IS NULL AND issued_environment IS NULL)
        = (SELECT COUNT(*) FROM vouchers)
    AND (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
         WHERE CONSTRAINT_SCHEMA=DATABASE() AND CONSTRAINT_TYPE='FOREIGN KEY'
           AND CONSTRAINT_NAME IN ('fk_vouchers_loyalty_owner','fk_loyalty_account_user',
             'fk_loyalty_points_account','fk_loyalty_points_order','fk_loyalty_points_redemption_scope',
             'fk_loyalty_reward_account','fk_loyalty_reward_definition','fk_loyalty_reward_voucher',
             'fk_loyalty_settings_admin')) = 9
    AND (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
         WHERE CONSTRAINT_SCHEMA=DATABASE() AND CONSTRAINT_TYPE='CHECK'
           AND CONSTRAINT_NAME IN ('ck_vouchers_loyalty_origin','ck_loyalty_account_balances',
             'ck_loyalty_reward_values','ck_loyalty_redemption_values',
             'ck_loyalty_point_transaction_values','ck_loyalty_settings_values')) = 6
    AND (SELECT COUNT(DISTINCT CONCAT(TABLE_NAME, ':', INDEX_NAME))
         FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA=DATABASE() AND NON_UNIQUE=0
            AND INDEX_NAME IN ('uq_vouchers_loyalty_scope',
             'uq_loyalty_accounts_user_environment','uq_loyalty_accounts_scope',
             'uq_loyalty_rewards_key_environment','uq_loyalty_rewards_scope',
             'uq_loyalty_redemptions_request','uq_loyalty_redemptions_voucher',
             'uq_loyalty_redemptions_scope','uq_loyalty_point_order_type',
             'uq_loyalty_point_redemption_type','uq_loyalty_point_idempotency')) = 11
THEN 'PASS' ELSE 'FAIL' END AS loyalty_012_postflight;

SELECT TABLE_NAME, ENGINE, TABLE_COLLATION
FROM information_schema.TABLES
WHERE TABLE_SCHEMA=DATABASE()
  AND TABLE_NAME IN ('loyalty_accounts','loyalty_point_transactions','loyalty_rewards',
                     'loyalty_redemptions','loyalty_settings');

SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='vouchers'
  AND COLUMN_NAME IN ('owner_user_id','issued_source','issued_environment');

SELECT COUNT(*) AS voucher_rows_after,
       COALESCE(SUM(CRC32(CONCAT_WS(CHAR(31),
           id, code, discount_type, CAST(discount_value AS CHAR),
           COALESCE(CAST(max_discount_amount AS CHAR),'#NULL#'),
           CAST(min_order_amount AS CHAR), CAST(starts_at AS CHAR), CAST(expires_at AS CHAR),
           COALESCE(CAST(usage_limit AS CHAR),'#NULL#'),
           COALESCE(CAST(customer_usage_limit AS CHAR),'#NULL#'),
           is_active, is_public, CAST(created_at AS CHAR), CAST(updated_at AS CHAR)
       ))),0) AS voucher_business_fingerprint_after
FROM vouchers;

SELECT environment, earning_step_amount, points_per_step, is_active
FROM loyalty_settings ORDER BY environment;

SELECT environment, reward_key, points_cost, discount_type, discount_value,
       max_discount_amount, min_order_amount, voucher_validity_days, is_active
FROM loyalty_rewards ORDER BY environment, points_cost;

SELECT COUNT(*) AS total_vouchers,
       SUM(issued_source='admin' AND owner_user_id IS NULL AND issued_environment IS NULL) AS legacy_admin_vouchers
FROM vouchers;

SELECT k.TABLE_NAME, k.CONSTRAINT_NAME, k.COLUMN_NAME,
       k.REFERENCED_TABLE_NAME, k.REFERENCED_COLUMN_NAME,
       r.DELETE_RULE, r.UPDATE_RULE
FROM information_schema.KEY_COLUMN_USAGE k
LEFT JOIN information_schema.REFERENTIAL_CONSTRAINTS r
  ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND r.TABLE_NAME=k.TABLE_NAME
 AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME
WHERE k.CONSTRAINT_SCHEMA=DATABASE()
  AND k.TABLE_NAME IN ('vouchers','loyalty_accounts','loyalty_point_transactions',
                       'loyalty_rewards','loyalty_redemptions','loyalty_settings')
  AND k.REFERENCED_TABLE_NAME IS NOT NULL
ORDER BY k.TABLE_NAME, k.CONSTRAINT_NAME, k.ORDINAL_POSITION;

SELECT t.TABLE_NAME, t.CONSTRAINT_NAME, t.CONSTRAINT_TYPE, c.CHECK_CLAUSE
FROM information_schema.TABLE_CONSTRAINTS t
LEFT JOIN information_schema.CHECK_CONSTRAINTS c
  ON c.CONSTRAINT_SCHEMA=t.CONSTRAINT_SCHEMA AND c.CONSTRAINT_NAME=t.CONSTRAINT_NAME
WHERE t.CONSTRAINT_SCHEMA=DATABASE()
  AND t.TABLE_NAME IN ('vouchers','loyalty_accounts','loyalty_point_transactions',
                       'loyalty_rewards','loyalty_redemptions','loyalty_settings')
ORDER BY t.TABLE_NAME, t.CONSTRAINT_TYPE, t.CONSTRAINT_NAME;

SELECT TABLE_NAME, CONSTRAINT_NAME, CONSTRAINT_TYPE
FROM information_schema.TABLE_CONSTRAINTS
WHERE CONSTRAINT_SCHEMA=DATABASE()
  AND TABLE_NAME IN ('loyalty_accounts','loyalty_point_transactions','loyalty_rewards',
                     'loyalty_redemptions','loyalty_settings','vouchers')
ORDER BY TABLE_NAME, CONSTRAINT_TYPE, CONSTRAINT_NAME;

SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA=DATABASE()
  AND INDEX_NAME IN ('uq_vouchers_loyalty_scope',
    'uq_loyalty_accounts_user_environment','uq_loyalty_accounts_scope',
    'uq_loyalty_rewards_key_environment','uq_loyalty_rewards_scope',
    'uq_loyalty_redemptions_request','uq_loyalty_redemptions_voucher',
    'uq_loyalty_redemptions_scope','uq_loyalty_point_order_type',
    'uq_loyalty_point_redemption_type','uq_loyalty_point_idempotency')
ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX;

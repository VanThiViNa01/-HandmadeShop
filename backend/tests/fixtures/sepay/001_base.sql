-- TEST-ONLY fixture schema. Never apply to handmade_shop or production.
-- MariaDB mysql client only; connect explicitly to 127.0.0.1:13308, use --abort-source-on-error, never use --force.
-- Verify CURRENT_USER() and SHOW GRANTS in the same session before sourcing; a test schema admin needs the DDL/FK privileges.
USE `handmade_sepay_test`;
DELIMITER //
BEGIN NOT ATOMIC
    DECLARE v_existing_tables INT DEFAULT 0;

    IF CURRENT_USER() <> 'sepay_test_admin@127.0.0.1'
       OR @@port <> 13308
       OR BINARY DATABASE() <> BINARY 'handmade_sepay_test'
       OR LOWER(TRIM(TRAILING '/' FROM REPLACE(@@datadir, CHAR(92), '/')))
          <> 'd:/handmadeshop_sepaytest/instance_20261203_v2/data' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SePay fixture blocked: wrong port, database, or datadir.';
    END IF;

    SELECT COUNT(*) INTO v_existing_tables
      FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = 'handmade_sepay_test'
       AND TABLE_NAME IN ('users','custom_requests','products','orders','order_items','product_images','reviews','payments','payment_provider_events');
    IF v_existing_tables <> 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SePay base fixture blocked: one or more target tables already exist.';
    END IF;

    CREATE TABLE users (
        id INT(11) NOT NULL AUTO_INCREMENT,
        email VARCHAR(254) NOT NULL,
        full_name VARCHAR(120) NOT NULL,
        password_hash VARCHAR(255) NULL,
        role ENUM('customer','admin') NOT NULL DEFAULT 'customer',
        status ENUM('active','blocked') NOT NULL DEFAULT 'active',
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        PRIMARY KEY (id),
        UNIQUE KEY uq_sepay_test_users_email (email)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

    CREATE TABLE custom_requests (
        id BIGINT(20) NOT NULL AUTO_INCREMENT,
        request_code VARCHAR(64) NOT NULL,
        title VARCHAR(200) NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_sepay_test_request_code (request_code)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

    CREATE TABLE products (
        id BIGINT(20) NOT NULL AUTO_INCREMENT,
        name VARCHAR(200) NOT NULL,
        stock_quantity INT(11) NOT NULL DEFAULT 0,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        PRIMARY KEY (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

    CREATE TABLE orders (
        id BIGINT(20) NOT NULL AUTO_INCREMENT,
        user_id INT(11) NOT NULL,
        custom_request_id BIGINT(20) NULL DEFAULT NULL,
        order_code VARCHAR(50) NOT NULL,
        receiver_name VARCHAR(150) NOT NULL,
        receiver_phone VARCHAR(30) NOT NULL,
        shipping_address VARCHAR(500) NOT NULL,
        subtotal DECIMAL(12,2) NOT NULL,
        shipping_fee DECIMAL(12,2) NOT NULL DEFAULT 0.00,
        discount_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
        total_amount DECIMAL(12,2) NOT NULL,
        payment_method ENUM('cod','bank_transfer') NULL DEFAULT NULL,
        payment_status ENUM('unpaid','pending','deposit_paid','paid','failed') NOT NULL DEFAULT 'unpaid',
        order_status ENUM('pending','confirmed','processing','ready','shipping','delivered','completed','cancelled') NOT NULL DEFAULT 'pending',
        cancel_request_status VARCHAR(20) NOT NULL DEFAULT 'none',
        cancel_request_reason TEXT NULL,
        cancel_requested_at DATETIME(3) NULL DEFAULT NULL,
        cancel_request_decision_note TEXT NULL,
        cancel_request_decided_at DATETIME(3) NULL DEFAULT NULL,
        cancel_request_decided_by INT(11) NULL DEFAULT NULL,
        note TEXT NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at DATETIME(3) NULL DEFAULT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_sepay_test_order_code (order_code),
        KEY idx_sepay_test_order_user (user_id),
        CONSTRAINT fk_sepay_test_order_user FOREIGN KEY (user_id) REFERENCES users(id)
            ON UPDATE RESTRICT ON DELETE RESTRICT,
        CONSTRAINT fk_sepay_test_order_custom_request FOREIGN KEY (custom_request_id) REFERENCES custom_requests(id)
            ON UPDATE RESTRICT ON DELETE RESTRICT,
        CONSTRAINT ck_sepay_test_order_amounts CHECK (
            subtotal >= 0 AND shipping_fee >= 0 AND discount_amount >= 0
            AND discount_amount <= subtotal
            AND total_amount = subtotal - discount_amount + shipping_fee
        )
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

    CREATE TABLE order_items (
        id BIGINT(20) NOT NULL AUTO_INCREMENT,
        order_id BIGINT(20) NOT NULL,
        product_id BIGINT(20) NULL DEFAULT NULL,
        product_name VARCHAR(200) NOT NULL,
        price DECIMAL(12,2) NOT NULL,
        quantity INT(11) NOT NULL,
        subtotal DECIMAL(12,2) NOT NULL,
        PRIMARY KEY (id),
        KEY idx_sepay_test_item_order (order_id),
        CONSTRAINT fk_sepay_test_item_order FOREIGN KEY (order_id) REFERENCES orders(id)
            ON UPDATE RESTRICT ON DELETE CASCADE,
        CONSTRAINT fk_sepay_test_item_product FOREIGN KEY (product_id) REFERENCES products(id)
            ON UPDATE RESTRICT ON DELETE RESTRICT,
        CONSTRAINT ck_sepay_test_item_amounts CHECK (price >= 0 AND quantity > 0 AND subtotal = price * quantity)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

    CREATE TABLE product_images (
        id BIGINT(20) NOT NULL AUTO_INCREMENT,
        product_id BIGINT(20) NOT NULL,
        image_url VARCHAR(500) NOT NULL,
        is_primary TINYINT(1) NOT NULL DEFAULT 0,
        PRIMARY KEY (id),
        KEY idx_sepay_test_image_primary (product_id, is_primary),
        CONSTRAINT fk_sepay_test_image_product FOREIGN KEY (product_id) REFERENCES products(id)
            ON UPDATE RESTRICT ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

    CREATE TABLE reviews (
        id BIGINT(20) NOT NULL AUTO_INCREMENT,
        order_id BIGINT(20) NOT NULL,
        product_id BIGINT(20) NOT NULL,
        user_id INT(11) NOT NULL,
        rating TINYINT(1) NOT NULL,
        comment TEXT NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        PRIMARY KEY (id),
        KEY idx_sepay_test_review_lookup (order_id, product_id, user_id),
        CONSTRAINT fk_sepay_test_review_order FOREIGN KEY (order_id) REFERENCES orders(id)
            ON UPDATE RESTRICT ON DELETE CASCADE,
        CONSTRAINT fk_sepay_test_review_product FOREIGN KEY (product_id) REFERENCES products(id)
            ON UPDATE RESTRICT ON DELETE RESTRICT,
        CONSTRAINT fk_sepay_test_review_user FOREIGN KEY (user_id) REFERENCES users(id)
            ON UPDATE RESTRICT ON DELETE RESTRICT,
        CONSTRAINT ck_sepay_test_review_rating CHECK (rating BETWEEN 1 AND 5)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

    CREATE TABLE payments (
        id BIGINT(20) NOT NULL AUTO_INCREMENT,
        order_id BIGINT(20) NOT NULL,
        payment_method ENUM('cod','bank_transfer') NOT NULL,
        amount DECIMAL(12,2) NOT NULL,
        status ENUM('unpaid','pending','paid','failed') NOT NULL DEFAULT 'pending',
        paid_at DATETIME(3) NULL DEFAULT NULL,
        transaction_code VARCHAR(120) NULL DEFAULT NULL,
        payment_stage ENUM('deposit','balance','full') NULL DEFAULT NULL,
        confirmation_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL DEFAULT NULL,
        confirmed_by BIGINT(20) NULL DEFAULT NULL,
        confirmation_paid_before DECIMAL(12,2) NULL DEFAULT NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at DATETIME(3) NULL DEFAULT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_payments_order_stage (order_id, payment_stage),
        UNIQUE KEY uq_payments_confirmation_key (confirmation_key),
        KEY idx_sepay_test_payment_order (order_id),
        CONSTRAINT fk_sepay_test_payment_order FOREIGN KEY (order_id) REFERENCES orders(id)
            ON UPDATE RESTRICT ON DELETE CASCADE,
        CONSTRAINT ck_sepay_test_payment_amount CHECK (amount > 0)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;
END//
DELIMITER ;

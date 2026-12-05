-- TEST-ONLY synthetic rows. No real customer, bank account, order, credential, or transaction data.
-- Fake expected receiver account in payload tests: 0000133080; wrong account: 9999999999.
-- Duplicate replay uses synthetic transaction ID 700001 twice; do not seed a second event for it.
-- Seeded review rows are display fixtures; webhook tests must separately verify these outcomes are generated.
-- Run once, after 001_base.sql and 002_payment_provider_events.sql.
-- MariaDB mysql client only; connect explicitly to 127.0.0.1:13308, use --abort-source-on-error, never use --force.
-- Verify CURRENT_USER() and SHOW GRANTS in the same session before sourcing; runtime fixture account needs SELECT and INSERT.
USE `handmade_sepay_test`;
DELIMITER //
BEGIN NOT ATOMIC
    DECLARE v_fixture_tables INT DEFAULT 0;
    DECLARE v_fixture_rows BIGINT DEFAULT 0;
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;

    START TRANSACTION;

    IF CURRENT_USER() <> 'sepay_test_app@127.0.0.1'
       OR @@port <> 13308
       OR BINARY DATABASE() <> BINARY 'handmade_sepay_test'
       OR LOWER(TRIM(TRAILING '/' FROM REPLACE(@@datadir, CHAR(92), '/')))
          <> 'd:/handmadeshop_sepaytest/instance_20261203_v2/data' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SePay scenario fixture blocked: wrong port, database, or datadir.';
    END IF;

    SELECT COUNT(*) INTO v_fixture_tables
      FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = 'handmade_sepay_test'
       AND TABLE_NAME IN ('users','custom_requests','products','orders','order_items','product_images','reviews','payments','payment_provider_events') AND ENGINE = 'InnoDB';
    IF v_fixture_tables <> 9 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SePay scenario fixture blocked: required tables missing or not InnoDB.';
    END IF;

    SELECT (SELECT COUNT(*) FROM users)
         + (SELECT COUNT(*) FROM custom_requests)
         + (SELECT COUNT(*) FROM products)
         + (SELECT COUNT(*) FROM orders)
         + (SELECT COUNT(*) FROM order_items)
         + (SELECT COUNT(*) FROM product_images)
         + (SELECT COUNT(*) FROM reviews)
         + (SELECT COUNT(*) FROM payments)
         + (SELECT COUNT(*) FROM payment_provider_events)
      INTO v_fixture_rows;
    IF v_fixture_rows <> 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SePay scenario fixture blocked: tables are not empty; do not rerun.';
    END IF;

    INSERT INTO users (id, email, full_name, password_hash, role, status) VALUES
        (9001, 'sepay.customer.9001@example.invalid', 'Fixture Customer One', NULL, 'customer', 'active'),
        (9002, 'sepay.admin.9002@example.invalid', 'Fixture Admin One', NULL, 'admin', 'active');

    INSERT INTO products (id, name, stock_quantity, is_active) VALUES
        (920001, 'Fixture Crochet Flower', 5, 1),
        (920002, 'Fixture Yarn Animal', 5, 1),
        (920003, 'Fixture Handmade Bag', 5, 1),
        (920004, 'Fixture Yarn Accessory', 5, 1);

    INSERT INTO orders (
        id, user_id, custom_request_id, order_code, receiver_name, receiver_phone, shipping_address,
        subtotal, shipping_fee, discount_amount, total_amount, payment_method, payment_status,
        order_status, cancel_request_status, note
    ) VALUES
        (900001, 9001, NULL, 'DH900001', 'Fixture Customer One', '0000000001', 'Synthetic address 1', 220000.00, 10000.00, 0.00, 230000.00, 'bank_transfer', 'pending', 'pending', 'none', 'Valid payment and duplicate replay fixture'),
        (900002, 9001, NULL, 'DH900002', 'Fixture Customer One', '0000000001', 'Synthetic address 2', 175000.00, 5000.00, 0.00, 180000.00, 'bank_transfer', 'pending', 'pending', 'none', 'Wrong receiver account fixture'),
        (900003, 9001, NULL, 'DH900003', 'Fixture Customer One', '0000000001', 'Synthetic address 3', 175000.00, 5000.00, 0.00, 180000.00, 'bank_transfer', 'pending', 'pending', 'none', 'Wrong transfer amount fixture'),
        (900004, 9001, NULL, 'DH900004', 'Fixture Customer One', '0000000001', 'Synthetic address 4', 99000.00, 0.00, 0.00, 99000.00, 'bank_transfer', 'pending', 'cancelled', 'none', 'Cancelled order fixture');

    INSERT INTO payments (
        id, order_id, payment_method, amount, status, paid_at, payment_stage,
        confirmation_key, confirmed_by, confirmation_paid_before
    ) VALUES
        (910001, 900001, 'bank_transfer', 230000.00, 'pending', NULL, 'full', NULL, NULL, NULL),
        (910002, 900002, 'bank_transfer', 180000.00, 'pending', NULL, 'full', NULL, NULL, NULL),
        (910003, 900003, 'bank_transfer', 180000.00, 'pending', NULL, 'full', NULL, NULL, NULL),
        (910004, 900004, 'bank_transfer', 99000.00, 'pending', NULL, 'full', NULL, NULL, NULL);

    INSERT INTO order_items (id, order_id, product_id, product_name, price, quantity, subtotal) VALUES
        (930001, 900001, 920001, 'Fixture Crochet Flower', 220000.00, 1, 220000.00),
        (930002, 900002, 920002, 'Fixture Yarn Animal', 175000.00, 1, 175000.00),
        (930003, 900003, 920003, 'Fixture Handmade Bag', 175000.00, 1, 175000.00),
        (930004, 900004, 920004, 'Fixture Yarn Accessory', 99000.00, 1, 99000.00);

    INSERT INTO payment_provider_events (
        provider, environment, transaction_id, payment_id, order_id_snapshot, order_code_snapshot,
        payment_stage_snapshot, transfer_type, transfer_amount, payment_code, provider_reference,
        payload_sha256, processing_status, review_status, review_reason
    ) VALUES
        ('sepay', 'sandbox', '700002', NULL, 900002, 'DH900002', 'full', 'in', 180000.00, 'DH900002', 'FT-MOCK-700002', REPEAT('a',64), 'needs_review', 'open', 'ACCOUNT_MISMATCH'),
        ('sepay', 'sandbox', '700003', 910003, 900003, 'DH900003', 'full', 'in', 179999.00, 'DH900003', 'FT-MOCK-700003', REPEAT('b',64), 'needs_review', 'open', 'AMOUNT_MISMATCH'),
        ('sepay', 'sandbox', '700004', 910004, 900004, 'DH900004', 'full', 'in', 99000.00, 'DH900004', 'FT-MOCK-700004', REPEAT('c',64), 'needs_review', 'open', 'ORDER_CANCELLED');

    COMMIT;
END//
DELIMITER ;

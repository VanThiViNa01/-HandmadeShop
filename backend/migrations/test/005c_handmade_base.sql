CREATE TABLE users (
 id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
 full_name VARCHAR(120) NOT NULL,
 role VARCHAR(16) NOT NULL CHECK (role IN ('customer','admin')),
 UNIQUE KEY uq_test_user_role(id,role)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE custom_requests (
 id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, user_id INT NOT NULL,
 request_code VARCHAR(64) NOT NULL UNIQUE, title VARCHAR(200) NOT NULL,
 description TEXT NOT NULL, status VARCHAR(40) NOT NULL DEFAULT 'pending',
 created_at DATETIME(3) NOT NULL, updated_at DATETIME(3) NULL,
 UNIQUE KEY uq_test_request_owner(id,user_id),
 CONSTRAINT fk_test_request_customer FOREIGN KEY(user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE custom_request_images (
 id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, custom_request_id BIGINT NOT NULL,
 image_url VARCHAR(500) NOT NULL, created_at DATETIME(3) NULL,
 CONSTRAINT fk_test_reference_request FOREIGN KEY(custom_request_id) REFERENCES custom_requests(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE design_samples (
 id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, custom_request_id BIGINT NOT NULL,
 version INT NOT NULL, image_url VARCHAR(500) NOT NULL, note TEXT NULL,
 status VARCHAR(40) NOT NULL DEFAULT 'pending', created_by INT NOT NULL, created_at DATETIME(3) NOT NULL,
 UNIQUE KEY uq_test_design_version(custom_request_id,version), UNIQUE KEY uq_test_design_scope(id,custom_request_id),
 CONSTRAINT fk_test_design_request FOREIGN KEY(custom_request_id) REFERENCES custom_requests(id),
 CONSTRAINT fk_test_design_creator FOREIGN KEY(created_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE design_revisions (
 id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, design_sample_id BIGINT NOT NULL, customer_id INT NOT NULL,
 content TEXT NOT NULL, created_at DATETIME(3) NULL,
 CONSTRAINT fk_test_revision_design FOREIGN KEY(design_sample_id) REFERENCES design_samples(id),
 CONSTRAINT fk_test_revision_customer FOREIGN KEY(customer_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE quotations (
 id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, custom_request_id BIGINT NOT NULL,
 quotation_code VARCHAR(64) NOT NULL UNIQUE, unit_price DECIMAL(12,2) NOT NULL, quantity INT NOT NULL,
 shipping_fee DECIMAL(12,2) NOT NULL, total_amount DECIMAL(12,2) NOT NULL,
 note TEXT NULL, status VARCHAR(40) NOT NULL, created_by INT NOT NULL, created_at DATETIME(3) NOT NULL, confirmed_at DATETIME(3) NULL,
 CHECK(unit_price>0 AND quantity>0 AND shipping_fee>=0 AND total_amount=unit_price*quantity+shipping_fee),
 UNIQUE KEY uq_test_quote_request(id,custom_request_id),
 CONSTRAINT fk_test_quote_request FOREIGN KEY(custom_request_id) REFERENCES custom_requests(id),
 CONSTRAINT fk_test_quote_creator FOREIGN KEY(created_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE orders (
 id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, custom_request_id BIGINT NULL, user_id INT NOT NULL,
 subtotal DECIMAL(12,2) NOT NULL, shipping_fee DECIMAL(12,2) NOT NULL, total_amount DECIMAL(12,2) NOT NULL,
 payment_method VARCHAR(30) NULL, payment_status VARCHAR(30) NOT NULL, order_status VARCHAR(30) NOT NULL, created_at DATETIME(3) NOT NULL,
 UNIQUE KEY uq_test_order_request(custom_request_id), UNIQUE KEY uq_test_order_scope(id,custom_request_id),
 CONSTRAINT fk_test_order_request FOREIGN KEY(custom_request_id) REFERENCES custom_requests(id),
 CONSTRAINT fk_test_order_customer FOREIGN KEY(user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE order_items (
 id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, order_id BIGINT NOT NULL, product_id BIGINT NULL,
 product_name VARCHAR(200) NOT NULL, price DECIMAL(12,2) NOT NULL, quantity INT NOT NULL, subtotal DECIMAL(12,2) NOT NULL,
 CONSTRAINT fk_test_item_order FOREIGN KEY(order_id) REFERENCES orders(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE payments (
 id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, order_id BIGINT NOT NULL,
 payment_method VARCHAR(30) NOT NULL, amount DECIMAL(12,2) NOT NULL, status VARCHAR(30) NOT NULL, paid_at DATETIME(3) NULL,
 UNIQUE KEY uq_test_legacy_payment_order(order_id),
 CONSTRAINT fk_test_payment_order FOREIGN KEY(order_id) REFERENCES orders(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

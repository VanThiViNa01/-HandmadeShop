-- Records the most recent and rate-limited product views per signed-in user.
-- The referenced key definitions were verified against the production schema:
-- users.id INT signed; products.id BIGINT signed. Both parent tables use InnoDB.
-- This migration creates only this new table and does not alter existing tables.
CREATE TABLE product_view_history (
    id BIGINT NOT NULL AUTO_INCREMENT,
    user_id INT NOT NULL,
    product_id BIGINT NOT NULL,
    view_count INT UNSIGNED NOT NULL DEFAULT 1,
    last_viewed_at DATETIME NOT NULL,
    last_counted_at DATETIME NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_product_view_history_user_product (user_id, product_id),
    KEY idx_product_view_history_user_last_counted (user_id, last_counted_at),
    KEY idx_product_view_history_product (product_id),
    CONSTRAINT fk_product_view_history_user
        FOREIGN KEY (user_id) REFERENCES users (id)
        ON UPDATE RESTRICT ON DELETE CASCADE,
    CONSTRAINT fk_product_view_history_product
        FOREIGN KEY (product_id) REFERENCES products (id)
        ON UPDATE RESTRICT ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

const db = require('../src/config/database');

const createFavoritesTable = async () => {
    try {
        await db.execute(`
            CREATE TABLE IF NOT EXISTS favorites (
                id BIGINT AUTO_INCREMENT PRIMARY KEY,
                user_id INT NOT NULL,
                product_id BIGINT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY unique_user_product_favorite (user_id, product_id),
                KEY idx_favorites_product_id (product_id),
                CONSTRAINT fk_favorites_user
                    FOREIGN KEY (user_id) REFERENCES users(id)
                    ON DELETE CASCADE,
                CONSTRAINT fk_favorites_product
                    FOREIGN KEY (product_id) REFERENCES products(id)
                    ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);

        console.log('Favorites table is ready.');
    } catch (error) {
        console.error('Create favorites table error:', error);
        process.exitCode = 1;
    } finally {
        await db.end();
    }
};

createFavoritesTable();

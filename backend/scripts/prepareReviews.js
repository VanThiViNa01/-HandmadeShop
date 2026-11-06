const db = require('../src/config/database');

async function tableExists(tableName) {
  const [rows] = await db.query(
    `SELECT 1 FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
     LIMIT 1`,
    [tableName]
  );
  return rows.length > 0;
}

async function main() {
  if (!(await tableExists('reviews'))) {
    await db.query(`
      CREATE TABLE reviews (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        product_id BIGINT NOT NULL,
        order_id BIGINT NOT NULL,
        rating TINYINT NOT NULL,
        comment TEXT NULL,
        created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        CONSTRAINT fk_reviews_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        CONSTRAINT fk_reviews_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
        CONSTRAINT fk_reviews_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
        CONSTRAINT uq_reviews_user_product_order UNIQUE (user_id, product_id, order_id),
        CONSTRAINT chk_reviews_rating CHECK (rating >= 1 AND rating <= 5)
      )
    `);
  }

  console.log('Reviews schema is ready.');
}

main()
  .catch((error) => {
    console.error('Prepare reviews schema error:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.end();
  });

const jwt = require('jsonwebtoken');
const db = require('../config/database');
const { rankSimilarProducts, rankForYouProducts, rankPopularProducts, rankNeedProducts, getInterestCategories } = require('../services/productRecommendationService');

const CANDIDATE_PRODUCTS_SQL = `
    SELECT p.id, p.category_id, p.name, p.description, p.price, p.stock_quantity, p.status,
           p.created_at, c.name AS category_name,
           (SELECT pi.image_url FROM product_images pi WHERE pi.product_id = p.id ORDER BY pi.is_primary DESC, pi.id ASC LIMIT 1) AS image_url,
           COALESCE(fav.favorite_count, 0) AS favorite_count,
           COALESCE(sold.total_sold, 0) AS total_sold
      FROM products p
      JOIN categories c ON c.id = p.category_id
      LEFT JOIN (SELECT product_id, COUNT(*) AS favorite_count FROM favorites GROUP BY product_id) fav ON fav.product_id = p.id
      LEFT JOIN (
          SELECT oi.product_id, SUM(oi.quantity) AS total_sold
            FROM order_items oi JOIN orders o ON o.id = oi.order_id
           WHERE oi.product_id IS NOT NULL AND o.order_status IN ('delivered', 'completed')
           GROUP BY oi.product_id
      ) sold ON sold.product_id = p.id
     WHERE p.status = 'active' AND p.stock_quantity > 0
     ORDER BY p.id ASC
     LIMIT 500`;

const getOptionalUserId = (req) => {
    try {
        const header = req.headers.authorization || '';
        if (!header.startsWith('Bearer ') || !process.env.JWT_SECRET) return null;
        const decoded = jwt.verify(header.slice(7), process.env.JWT_SECRET);
        const id = Number(decoded?.id);
        return Number.isSafeInteger(id) && id > 0 ? id : null;
    } catch {
        return null;
    }
};

const isMissingViewHistoryTable = (error) => error?.code === 'ER_NO_SUCH_TABLE' || Number(error?.errno) === 1146;

const createRecommendationController = ({ database = db, readUserId = getOptionalUserId } = {}) => {
    const loadCandidates = async () => {
        const [rows] = await database.execute(CANDIDATE_PRODUCTS_SQL);
        return rows.map((row) => ({ ...row, id: Number(row.id), category_id: Number(row.category_id), price: Number(row.price), stock_quantity: Number(row.stock_quantity), favorite_count: Number(row.favorite_count || 0), total_sold: Number(row.total_sold || 0) }));
    };

    const getSimilar = async (req, res) => {
        const productId = Number(req.params.productId);
        if (!Number.isSafeInteger(productId) || productId < 1) return res.status(400).json({ success: false, message: 'Mã sản phẩm không hợp lệ.' });
        try {
            const [references] = await database.execute(
                `SELECT p.id, p.category_id, p.name, p.description, p.price, c.name AS category_name
                   FROM products p JOIN categories c ON c.id = p.category_id
                  WHERE p.id = ? AND p.status IN ('active', 'out_of_stock') LIMIT 1`,
                [productId],
            );
            if (!references.length) return res.status(404).json({ success: false, message: 'Không tìm thấy sản phẩm.' });
            const candidates = await loadCandidates();
            return res.json({ success: true, data: rankSimilarProducts({ reference: references[0], candidates, limit: 6 }) });
        } catch (error) {
            console.error('Get similar recommendations error:', error.code || 'DB_ERROR');
            return res.status(500).json({ success: false, message: 'Chưa thể tải sản phẩm tương tự.' });
        }
    };

    const getForYou = async (req, res) => {
        try {
            const userId = readUserId(req);
            const candidates = await loadCandidates();
            let signals = [];
            if (userId) {
                const [rows] = await database.execute(
                    `SELECT p.id, p.category_id, p.name, p.description, p.price, c.name AS category_name,
                            activity.signal_strength, activity.behavior_type, activity.event_at
                       FROM (
                            SELECT f.product_id, 5 AS signal_strength, 'favorite' AS behavior_type, f.created_at AS event_at
                              FROM favorites f WHERE f.user_id = ?
                            UNION ALL
                            SELECT ci.product_id, 3 AS signal_strength, 'cart' AS behavior_type, ci.created_at AS event_at
                              FROM carts ca JOIN cart_items ci ON ci.cart_id = ca.id WHERE ca.user_id = ?
                            UNION ALL
                            SELECT oi.product_id, 6 AS signal_strength, 'purchase' AS behavior_type,
                                   COALESCE(o.updated_at, o.created_at) AS event_at
                              FROM orders o JOIN order_items oi ON oi.order_id = o.id
                             WHERE o.user_id = ? AND o.custom_request_id IS NULL
                               AND o.order_status IN ('delivered', 'completed') AND oi.product_id IS NOT NULL
                       ) activity
                       JOIN products p ON p.id = activity.product_id
                       JOIN categories c ON c.id = p.category_id
                      WHERE p.status IN ('active', 'out_of_stock')`,
                    [userId, userId, userId],
                );
                signals = rows;

                try {
                    const [viewRows] = await database.execute(
                        `SELECT p.id, p.category_id, p.name, p.description, p.price, c.name AS category_name,
                                1 + LEAST(GREATEST(history.view_count - 1, 0), 2) * 0.25 AS signal_strength,
                                'view' AS behavior_type, history.last_viewed_at AS event_at
                           FROM product_view_history history
                           JOIN products p ON p.id = history.product_id
                           JOIN categories c ON c.id = p.category_id
                          WHERE history.user_id = ? AND p.status IN ('active', 'out_of_stock')`,
                        [userId],
                    );
                    signals = signals.concat(viewRows);
                } catch (error) {
                    // V1 must remain available before the optional V2 history migration is installed.
                    console.warn('Recommendation view history unavailable:', error.code || 'DB_ERROR');
                }
            }
            let data = signals.length ? rankForYouProducts({ signals, candidates, limit: 6 }) : [];
            const mode = data.length ? 'personalized' : 'popular';
            const interestCategories = mode === 'personalized' ? getInterestCategories({ signals }) : [];
            if (!data.length) data = rankPopularProducts({ candidates, limit: 6 });
            return res.json({
                success: true,
                mode,
                meta: { source: mode, personalized: mode === 'personalized', interest_categories: interestCategories },
                interest_categories: interestCategories,
                data,
            });
        } catch (error) {
            console.error('Get for-you recommendations error:', error.code || 'DB_ERROR');
            return res.status(500).json({ success: false, message: 'Chưa thể tải gợi ý sản phẩm.' });
        }
    };

    const recordView = async (req, res) => {
        if (req.user?.role !== 'customer') {
            return res.status(req.user ? 403 : 401).json({ success: false, message: 'Chức năng này chỉ dành cho khách hàng đã đăng nhập.' });
        }
        const userId = Number(req.user?.id);
        const productId = Number(req.params.productId);
        if (!Number.isSafeInteger(userId) || userId < 1) {
            return res.status(401).json({ success: false, message: 'Cần đăng nhập để ghi nhận lượt xem.' });
        }
        if (!Number.isSafeInteger(productId) || productId < 1) {
            return res.status(400).json({ success: false, message: 'Mã sản phẩm không hợp lệ.' });
        }

        try {
            const [products] = await database.execute(
                `SELECT id FROM products WHERE id = ? AND status IN ('active', 'out_of_stock') LIMIT 1`,
                [productId],
            );
            if (!products.length) return res.status(404).json({ success: false, message: 'Không tìm thấy sản phẩm.' });

            await database.execute(
                `INSERT INTO product_view_history (user_id, product_id, view_count, last_viewed_at, last_counted_at)
                 VALUES (?, ?, 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))
                 ON DUPLICATE KEY UPDATE
                    view_count = LEAST(view_count + IF(last_counted_at <= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 30 MINUTE), 1, 0), 2147483647),
                    last_viewed_at = UTC_TIMESTAMP(3),
                    last_counted_at = IF(last_counted_at <= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 30 MINUTE), UTC_TIMESTAMP(3), last_counted_at)`,
                [userId, productId],
            );
            return res.json({ success: true });
        } catch (error) {
            console.error('Record product view error:', error.code || 'DB_ERROR');
            if (isMissingViewHistoryTable(error)) {
                return res.status(503).json({ success: false, code: 'VIEW_HISTORY_UNAVAILABLE', message: 'Lịch sử xem chưa được kích hoạt.' });
            }
            return res.status(500).json({ success: false, message: 'Chưa thể ghi nhận lượt xem.' });
        }
    };

    const getByNeed = async (req, res) => {
        const query = String(req.query.query || '').trim();
        const budget = req.query.budget === undefined || req.query.budget === '' ? null : Number(req.query.budget);
        if (query.length < 2 || query.length > 500) return res.status(400).json({ success: false, message: 'Mô tả nhu cầu cần từ 2 đến 500 ký tự.' });
        if (budget !== null && (!Number.isFinite(budget) || budget < 0)) return res.status(400).json({ success: false, message: 'Ngân sách không hợp lệ.' });
        try {
            const candidates = await loadCandidates();
            return res.json({ success: true, data: rankNeedProducts({ query, budget, candidates, limit: 6 }) });
        } catch (error) {
            console.error('Get need recommendations error:', error.code || 'DB_ERROR');
            return res.status(500).json({ success: false, message: 'Chưa thể tìm sản phẩm phù hợp.' });
        }
    };

    return { getSimilar, getForYou, getByNeed, recordView };
};

module.exports = { createRecommendationController, CANDIDATE_PRODUCTS_SQL, getOptionalUserId };

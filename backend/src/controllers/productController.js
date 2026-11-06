const db = require("../config/database");
const jwt = require("jsonwebtoken");

const createSlug = (value) => {
    return value
        .toString()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/đ/g, "d")
        .replace(/Đ/g, "D")
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
};

const getOptionalUserId = (req) => {
    try {
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith("Bearer ") || !process.env.JWT_SECRET) return null;

        const token = authHeader.split(" ")[1];
        if (!token) return null;

        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        return decoded?.id || null;
    } catch {
        return null;
    }
};

const productStatsSelect = (userId) => `
    COALESCE(sold.total_sold, 0) AS total_sold,
    COALESCE(fav.favorite_count, 0) AS favorite_count,
    COALESCE(review_stats.average_rating, 0) AS average_rating,
    COALESCE(review_stats.review_count, 0) AS review_count,
    CASE WHEN p.created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY) THEN TRUE ELSE FALSE END AS is_new,
    CASE WHEN COALESCE(sold.total_sold, 0) > 5 THEN TRUE ELSE FALSE END AS is_best_seller,
    ${userId ? "CASE WHEN my_favorite.product_id IS NOT NULL THEN TRUE ELSE FALSE END" : "FALSE"} AS is_favorited
`;

const productStatsJoins = (userId) => `
    LEFT JOIN (
        SELECT oi.product_id, SUM(oi.quantity) AS total_sold
        FROM order_items oi
        JOIN orders o ON o.id = oi.order_id
        WHERE oi.product_id IS NOT NULL
          AND o.order_status IN ('delivered', 'completed')
        GROUP BY oi.product_id
    ) sold ON sold.product_id = p.id
    LEFT JOIN (
        SELECT product_id, COUNT(*) AS favorite_count
        FROM favorites
        GROUP BY product_id
    ) fav ON fav.product_id = p.id
    LEFT JOIN (
        SELECT product_id,
               ROUND(COALESCE(AVG(rating), 0), 1) AS average_rating,
               COUNT(*) AS review_count
        FROM reviews
        GROUP BY product_id
    ) review_stats ON review_stats.product_id = p.id
    ${userId ? "LEFT JOIN favorites my_favorite ON my_favorite.product_id = p.id AND my_favorite.user_id = ?" : ""}
`;

const normalizeProduct = (product) => ({
    ...product,
    price: Number(product.price || 0),
    stock_quantity: Number(product.stock_quantity || 0),
    total_sold: Number(product.total_sold || 0),
    favorite_count: Number(product.favorite_count || 0),
    average_rating: Number(product.average_rating || 0),
    review_count: Number(product.review_count || 0),
    is_new: Boolean(product.is_new),
    is_best_seller: Boolean(product.is_best_seller),
    is_favorited: Boolean(product.is_favorited)
});

const mapProductPayload = (body) => {
    const stockQuantity = Number(body.stock_quantity);
    let status = body.status || "active";

    if (status !== "inactive") {
        status = stockQuantity > 0 ? "active" : "out_of_stock";
    }

    return {
        category_id: body.category_id,
        name: body.name ? body.name.trim() : "",
        description: body.description ? body.description.trim() : null,
        price: Number(body.price),
        stock_quantity: stockQuantity,
        status,
        image_url: body.image_url ? body.image_url.trim() : null
    };
};

const validateProductPayload = (payload) => {
    if (!payload.category_id) return "Vui lòng chọn danh mục";
    if (!payload.name) return "Tên sản phẩm không được để trống";
    if (Number.isNaN(payload.price) || payload.price < 0) return "Giá sản phẩm không hợp lệ";
    if (Number.isNaN(payload.stock_quantity) || payload.stock_quantity < 0) return "Số lượng tồn kho không hợp lệ";
    return null;
};

const getProducts = async (req, res) => {
    try {
        const userId = getOptionalUserId(req);
        const params = userId ? [userId] : [];
        const [products] = await db.execute(
            `SELECT
                p.id, p.category_id, p.name, p.slug, p.description, p.price,
                p.stock_quantity, p.status, p.created_at, p.updated_at,
                c.name AS category_name,
                pi.image_url,
                ${productStatsSelect(userId)}
             FROM products p
             JOIN categories c ON c.id = p.category_id
             LEFT JOIN product_images pi
                ON pi.product_id = p.id
                AND pi.is_primary = TRUE
             ${productStatsJoins(userId)}
             WHERE p.status IN ('active', 'out_of_stock')
             ORDER BY p.created_at DESC`,
            params
        );

        return res.json({
            success: true,
            data: products.map(normalizeProduct)
        });
    } catch (error) {
        console.error("Get products error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi lấy sản phẩm"
        });
    }
};

const getAdminProducts = async (req, res) => {
    try {
        const userId = req.user?.id || null;
        const params = userId ? [userId] : [];
        const [products] = await db.execute(
            `SELECT
                p.id, p.category_id, p.name, p.slug, p.description, p.price,
                p.stock_quantity, p.status, p.created_at, p.updated_at,
                c.name AS category_name,
                pi.image_url,
                ${productStatsSelect(userId)}
             FROM products p
             JOIN categories c ON c.id = p.category_id
             LEFT JOIN product_images pi
                ON pi.product_id = p.id
                AND pi.is_primary = TRUE
             ${productStatsJoins(userId)}
             ORDER BY p.created_at DESC`,
            params
        );

        return res.json({
            success: true,
            data: products.map(normalizeProduct)
        });
    } catch (error) {
        console.error("Get admin products error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi lấy danh sách sản phẩm admin"
        });
    }
};

const getProductById = async (req, res) => {
    try {
        const { id } = req.params;
        const userId = getOptionalUserId(req);
        const params = userId ? [userId, id] : [id];

        const [products] = await db.execute(
            `SELECT
                p.id, p.category_id, p.name, p.slug, p.description, p.price,
                p.stock_quantity, p.status, p.created_at, p.updated_at,
                c.name AS category_name,
                pi.image_url,
                ${productStatsSelect(userId)}
             FROM products p
             JOIN categories c ON c.id = p.category_id
             LEFT JOIN product_images pi
                ON pi.product_id = p.id
                AND pi.is_primary = TRUE
             ${productStatsJoins(userId)}
             WHERE p.id = ? AND p.status IN ('active', 'out_of_stock')
             LIMIT 1`,
            params
        );

        if (products.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy sản phẩm"
            });
        }

        const [images] = await db.execute(
            `SELECT id, image_url, is_primary, created_at
             FROM product_images
             WHERE product_id = ?
             ORDER BY is_primary DESC, id ASC`,
            [id]
        );

        return res.json({
            success: true,
            data: {
                ...normalizeProduct(products[0]),
                images
            }
        });
    } catch (error) {
        console.error("Get product detail error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi lấy chi tiết sản phẩm"
        });
    }
};

const addFavorite = async (req, res) => {
    try {
        const { id } = req.params;
        const userId = req.user.id;

        const [products] = await db.execute(
            "SELECT id FROM products WHERE id = ? AND status IN ('active', 'out_of_stock') LIMIT 1",
            [id]
        );

        if (products.length === 0) {
            return res.status(404).json({ success: false, message: "Không tìm thấy sản phẩm" });
        }

        await db.execute(
            "INSERT IGNORE INTO favorites (user_id, product_id) VALUES (?, ?)",
            [userId, id]
        );

        const [[countRow]] = await db.execute(
            "SELECT COUNT(*) AS favorite_count FROM favorites WHERE product_id = ?",
            [id]
        );

        return res.json({
            success: true,
            message: "Đã thêm sản phẩm vào yêu thích",
            data: { product_id: Number(id), is_favorited: true, favorite_count: Number(countRow.favorite_count || 0) }
        });
    } catch (error) {
        console.error("Add favorite error:", error);
        return res.status(500).json({ success: false, message: "Có lỗi hệ thống khi thêm yêu thích" });
    }
};

const removeFavorite = async (req, res) => {
    try {
        const { id } = req.params;
        const userId = req.user.id;

        await db.execute(
            "DELETE FROM favorites WHERE user_id = ? AND product_id = ?",
            [userId, id]
        );

        const [[countRow]] = await db.execute(
            "SELECT COUNT(*) AS favorite_count FROM favorites WHERE product_id = ?",
            [id]
        );

        return res.json({
            success: true,
            message: "Đã bỏ yêu thích sản phẩm",
            data: { product_id: Number(id), is_favorited: false, favorite_count: Number(countRow.favorite_count || 0) }
        });
    } catch (error) {
        console.error("Remove favorite error:", error);
        return res.status(500).json({ success: false, message: "Có lỗi hệ thống khi bỏ yêu thích" });
    }
};

const getFavorites = async (req, res) => {
    try {
        const userId = req.user.id;
        const [favorites] = await db.execute(
            `SELECT f.id, f.product_id, f.created_at,
                    p.name, p.slug, p.price, p.stock_quantity,
                    c.name AS category_name,
                    pi.image_url
             FROM favorites f
             JOIN products p ON p.id = f.product_id
             JOIN categories c ON c.id = p.category_id
             LEFT JOIN product_images pi ON pi.product_id = p.id AND pi.is_primary = TRUE
             WHERE f.user_id = ? AND p.status IN ('active', 'out_of_stock')
             ORDER BY f.created_at DESC`,
            [userId]
        );

        return res.json({ success: true, data: favorites });
    } catch (error) {
        console.error("Get favorites error:", error);
        return res.status(500).json({ success: false, message: "Có lỗi hệ thống khi lấy danh sách yêu thích" });
    }
};

const createProduct = async (req, res) => {
    const connection = await db.getConnection();

    try {
        const payload = mapProductPayload(req.body);
        const validationError = validateProductPayload(payload);

        if (validationError) {
            return res.status(400).json({
                success: false,
                message: validationError
            });
        }

        const slug = createSlug(payload.name);

        const [existing] = await connection.execute(
            "SELECT id FROM products WHERE slug = ? LIMIT 1",
            [slug]
        );

        if (existing.length > 0) {
            return res.status(409).json({
                success: false,
                message: "Sản phẩm đã tồn tại"
            });
        }

        await connection.beginTransaction();

        const [result] = await connection.execute(
            `INSERT INTO products
                (category_id, name, slug, description, price, stock_quantity, status)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
                payload.category_id,
                payload.name,
                slug,
                payload.description,
                payload.price,
                payload.stock_quantity,
                payload.status
            ]
        );

        if (payload.image_url) {
            await connection.execute(
                `INSERT INTO product_images (product_id, image_url, is_primary)
                 VALUES (?, ?, TRUE)`,
                [result.insertId, payload.image_url]
            );
        }

        await connection.commit();

        return res.status(201).json({
            success: true,
            message: "Tạo sản phẩm thành công",
            data: {
                id: result.insertId,
                slug
            }
        });
    } catch (error) {
        await connection.rollback();
        console.error("Create product error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi tạo sản phẩm"
        });
    } finally {
        connection.release();
    }
};

const updateProduct = async (req, res) => {
    const connection = await db.getConnection();

    try {
        const { id } = req.params;
        const payload = mapProductPayload(req.body);
        const validationError = validateProductPayload(payload);

        if (validationError) {
            return res.status(400).json({
                success: false,
                message: validationError
            });
        }

        const slug = createSlug(payload.name);

        const [existing] = await connection.execute(
            "SELECT id FROM products WHERE slug = ? AND id <> ? LIMIT 1",
            [slug, id]
        );

        if (existing.length > 0) {
            return res.status(409).json({
                success: false,
                message: "Sản phẩm đã tồn tại"
            });
        }

        await connection.beginTransaction();

        const [result] = await connection.execute(
            `UPDATE products
             SET category_id = ?, name = ?, slug = ?, description = ?,
                 price = ?, stock_quantity = ?, status = ?
             WHERE id = ?`,
            [
                payload.category_id,
                payload.name,
                slug,
                payload.description,
                payload.price,
                payload.stock_quantity,
                payload.status,
                id
            ]
        );

        if (result.affectedRows === 0) {
            await connection.rollback();
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy sản phẩm"
            });
        }

        if (payload.image_url) {
            await connection.execute(
                "UPDATE product_images SET is_primary = FALSE WHERE product_id = ?",
                [id]
            );

            await connection.execute(
                `INSERT INTO product_images (product_id, image_url, is_primary)
                 VALUES (?, ?, TRUE)`,
                [id, payload.image_url]
            );
        }

        await connection.commit();

        return res.json({
            success: true,
            message: "Cập nhật sản phẩm thành công"
        });
    } catch (error) {
        await connection.rollback();
        console.error("Update product error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi cập nhật sản phẩm"
        });
    } finally {
        connection.release();
    }
};

const uploadProductImage = (req, res) => {
    if (!req.file) {
        return res.status(400).json({
            success: false,
            message: "Vui lòng chọn ảnh sản phẩm"
        });
    }

    return res.status(201).json({
        success: true,
        message: "Upload ảnh sản phẩm thành công",
        data: {
            image_url: `/uploads/products/${req.file.filename}`
        }
    });
};
const deleteProduct = async (req, res) => {
    try {
        const { id } = req.params;

        const [result] = await db.execute(
            "UPDATE products SET status = 'inactive' WHERE id = ?",
            [id]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy sản phẩm"
            });
        }

        return res.json({
            success: true,
            message: "Ẩn sản phẩm thành công"
        });
    } catch (error) {
        console.error("Delete product error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi ẩn sản phẩm"
        });
    }
};

const permanentDeleteProduct = async (req, res) => {
    const connection = await db.getConnection();

    try {
        const { id } = req.params;

        const [products] = await connection.execute(
            "SELECT id FROM products WHERE id = ? LIMIT 1",
            [id]
        );

        if (products.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy sản phẩm"
            });
        }

        await connection.beginTransaction();
        await connection.execute("DELETE FROM product_images WHERE product_id = ?", [id]);
        await connection.execute("DELETE FROM products WHERE id = ?", [id]);
        await connection.commit();

        return res.json({
            success: true,
            message: "Xóa sản phẩm thành công"
        });
    } catch (error) {
        await connection.rollback();

        if (error.code === "ER_ROW_IS_REFERENCED_2" || error.code === "ER_ROW_IS_REFERENCED") {
            return res.status(409).json({
                success: false,
                message: "Không thể xóa sản phẩm đang được sử dụng trong giỏ hàng hoặc đơn hàng. Hãy dùng chức năng Ẩn."
            });
        }

        console.error("Permanent delete product error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi xóa sản phẩm"
        });
    } finally {
        connection.release();
    }
};

module.exports = {
    getProducts,
    getAdminProducts,
    getProductById,
    addFavorite,
    removeFavorite,
    getFavorites,
    createProduct,
    updateProduct,
    uploadProductImage,
    deleteProduct,
    permanentDeleteProduct
};

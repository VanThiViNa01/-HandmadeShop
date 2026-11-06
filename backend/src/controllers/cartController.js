const db = require("../config/database");

const getOrCreateCart = async (userId, connection = db) => {
    const [carts] = await connection.execute(
        "SELECT id, user_id FROM carts WHERE user_id = ? LIMIT 1",
        [userId]
    );

    if (carts.length > 0) {
        return carts[0];
    }

    const [result] = await connection.execute(
        "INSERT INTO carts (user_id) VALUES (?)",
        [userId]
    );

    return {
        id: result.insertId,
        user_id: userId
    };
};

const buildCartResponse = async (userId) => {
    const cart = await getOrCreateCart(userId);

    const [items] = await db.execute(
        `SELECT
            ci.id AS cart_item_id,
            p.id AS product_id,
            p.name,
            p.price,
            p.stock_quantity,
            ci.quantity,
            pi.image_url,
            (p.price * ci.quantity) AS subtotal
         FROM cart_items ci
         JOIN products p ON p.id = ci.product_id
         LEFT JOIN product_images pi
            ON pi.product_id = p.id
            AND pi.is_primary = TRUE
         WHERE ci.cart_id = ?
         ORDER BY ci.created_at DESC`,
        [cart.id]
    );

    const total_quantity = items.reduce((sum, item) => sum + Number(item.quantity), 0);
    const total_amount = items.reduce((sum, item) => sum + Number(item.subtotal), 0);

    return {
        cart_id: cart.id,
        items,
        total_quantity,
        total_amount
    };
};

const getCart = async (req, res) => {
    try {
        const cart = await buildCartResponse(req.user.id);

        return res.json({
            success: true,
            data: cart
        });
    } catch (error) {
        console.error("Get cart error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi lấy giỏ hàng"
        });
    }
};

const addCartItem = async (req, res) => {
    const connection = await db.getConnection();

    try {
        const { product_id, quantity } = req.body;
        const requestedQuantity = Number(quantity || 1);

        if (!product_id) {
            return res.status(400).json({
                success: false,
                message: "Vui lòng chọn sản phẩm"
            });
        }

        if (!Number.isInteger(requestedQuantity) || requestedQuantity < 1) {
            return res.status(400).json({
                success: false,
                message: "Số lượng phải lớn hơn hoặc bằng 1"
            });
        }

        await connection.beginTransaction();

        const [products] = await connection.execute(
            `SELECT id, stock_quantity, status
             FROM products
             WHERE id = ?
             LIMIT 1`,
            [product_id]
        );

        if (products.length === 0 || products[0].status !== "active") {
            await connection.rollback();
            return res.status(404).json({
                success: false,
                message: "Sản phẩm không tồn tại hoặc đang ngừng bán"
            });
        }

        if (products[0].stock_quantity < requestedQuantity) {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: "Số lượng vượt quá tồn kho"
            });
        }

        const cart = await getOrCreateCart(req.user.id, connection);

        const [existingItems] = await connection.execute(
            `SELECT id, quantity
             FROM cart_items
             WHERE cart_id = ? AND product_id = ?
             LIMIT 1`,
            [cart.id, product_id]
        );

        if (existingItems.length > 0) {
            const newQuantity = existingItems[0].quantity + requestedQuantity;

            if (newQuantity > products[0].stock_quantity) {
                await connection.rollback();
                return res.status(400).json({
                    success: false,
                    message: "Số lượng trong giỏ vượt quá tồn kho"
                });
            }

            await connection.execute(
                "UPDATE cart_items SET quantity = ? WHERE id = ?",
                [newQuantity, existingItems[0].id]
            );
        } else {
            await connection.execute(
                `INSERT INTO cart_items (cart_id, product_id, quantity)
                 VALUES (?, ?, ?)`,
                [cart.id, product_id, requestedQuantity]
            );
        }

        await connection.commit();

        const cartData = await buildCartResponse(req.user.id);

        return res.status(201).json({
            success: true,
            message: "Thêm sản phẩm vào giỏ hàng thành công",
            data: cartData
        });
    } catch (error) {
        await connection.rollback();
        console.error("Add cart item error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi thêm sản phẩm vào giỏ"
        });
    } finally {
        connection.release();
    }
};

const updateCartItem = async (req, res) => {
    try {
        const { id } = req.params;
        const { quantity } = req.body;
        const newQuantity = Number(quantity);

        if (!Number.isInteger(newQuantity) || newQuantity < 1) {
            return res.status(400).json({
                success: false,
                message: "Số lượng phải lớn hơn hoặc bằng 1"
            });
        }

        const cart = await getOrCreateCart(req.user.id);

        const [items] = await db.execute(
            `SELECT ci.id, p.stock_quantity
             FROM cart_items ci
             JOIN products p ON p.id = ci.product_id
             WHERE ci.id = ? AND ci.cart_id = ?
             LIMIT 1`,
            [id, cart.id]
        );

        if (items.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy sản phẩm trong giỏ hàng"
            });
        }

        if (newQuantity > items[0].stock_quantity) {
            return res.status(400).json({
                success: false,
                message: "Số lượng vượt quá tồn kho"
            });
        }

        await db.execute(
            "UPDATE cart_items SET quantity = ? WHERE id = ? AND cart_id = ?",
            [newQuantity, id, cart.id]
        );

        const cartData = await buildCartResponse(req.user.id);

        return res.json({
            success: true,
            message: "Cập nhật giỏ hàng thành công",
            data: cartData
        });
    } catch (error) {
        console.error("Update cart item error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi cập nhật giỏ hàng"
        });
    }
};

const deleteCartItem = async (req, res) => {
    try {
        const { id } = req.params;
        const cart = await getOrCreateCart(req.user.id);

        const [result] = await db.execute(
            "DELETE FROM cart_items WHERE id = ? AND cart_id = ?",
            [id, cart.id]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy sản phẩm trong giỏ hàng"
            });
        }

        const cartData = await buildCartResponse(req.user.id);

        return res.json({
            success: true,
            message: "Xóa sản phẩm khỏi giỏ hàng thành công",
            data: cartData
        });
    } catch (error) {
        console.error("Delete cart item error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi xóa sản phẩm khỏi giỏ hàng"
        });
    }
};

const clearCart = async (req, res) => {
    try {
        const cart = await getOrCreateCart(req.user.id);

        await db.execute(
            "DELETE FROM cart_items WHERE cart_id = ?",
            [cart.id]
        );

        const cartData = await buildCartResponse(req.user.id);

        return res.json({
            success: true,
            message: "Đã xóa toàn bộ giỏ hàng",
            data: cartData
        });
    } catch (error) {
        console.error("Clear cart error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi xóa giỏ hàng"
        });
    }
};

module.exports = {
    getCart,
    addCartItem,
    updateCartItem,
    deleteCartItem,
    clearCart
};

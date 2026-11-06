const db = require("../config/database");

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

const getCategories = async (req, res) => {
    try {
        const [categories] = await db.execute(
            `SELECT id, name, slug, description, image_url, status, created_at, updated_at
             FROM categories
             WHERE status = 'active'
             ORDER BY id ASC`
        );

        return res.json({
            success: true,
            data: categories
        });
    } catch (error) {
        console.error("Get categories error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi lấy danh mục"
        });
    }
};

const createCategory = async (req, res) => {
    try {
        const { name, description, image_url, status } = req.body;

        if (!name || !name.trim()) {
            return res.status(400).json({
                success: false,
                message: "Tên danh mục không được để trống"
            });
        }

        const slug = createSlug(name);

        const [existing] = await db.execute(
            "SELECT id FROM categories WHERE slug = ? LIMIT 1",
            [slug]
        );

        if (existing.length > 0) {
            return res.status(409).json({
                success: false,
                message: "Danh mục đã tồn tại"
            });
        }

        const cleanImageUrl = image_url ? image_url.trim() : null;

        const [result] = await db.execute(
            `INSERT INTO categories (name, slug, description, image_url, status)
             VALUES (?, ?, ?, ?, ?)`,
            [
                name.trim(),
                slug,
                description ? description.trim() : null,
                cleanImageUrl,
                status || "active"
            ]
        );

        return res.status(201).json({
            success: true,
            message: "Tạo danh mục thành công",
            data: {
                id: result.insertId,
                name: name.trim(),
                slug,
                description: description ? description.trim() : null,
                image_url: cleanImageUrl,
                status: status || "active"
            }
        });
    } catch (error) {
        console.error("Create category error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi tạo danh mục"
        });
    }
};

const updateCategory = async (req, res) => {
    try {
        const { id } = req.params;
        const { name, description, image_url, status } = req.body;

        if (!name || !name.trim()) {
            return res.status(400).json({
                success: false,
                message: "Tên danh mục không được để trống"
            });
        }

        const slug = createSlug(name);

        const [existing] = await db.execute(
            "SELECT id FROM categories WHERE slug = ? AND id <> ? LIMIT 1",
            [slug, id]
        );

        if (existing.length > 0) {
            return res.status(409).json({
                success: false,
                message: "Danh mục đã tồn tại"
            });
        }

        const [result] = await db.execute(
            `UPDATE categories
             SET name = ?, slug = ?, description = ?, image_url = ?, status = ?
             WHERE id = ?`,
            [
                name.trim(),
                slug,
                description ? description.trim() : null,
                image_url ? image_url.trim() : null,
                status || "active",
                id
            ]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy danh mục"
            });
        }

        return res.json({
            success: true,
            message: "Cập nhật danh mục thành công"
        });
    } catch (error) {
        console.error("Update category error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi cập nhật danh mục"
        });
    }
};

const uploadCategoryImage = (req, res) => {
    if (!req.file) {
        return res.status(400).json({
            success: false,
            message: "Vui lòng chọn ảnh danh mục"
        });
    }

    return res.status(201).json({
        success: true,
        message: "Upload ảnh danh mục thành công",
        data: {
            image_url: `/uploads/categories/${req.file.filename}`
        }
    });
};

const deleteCategory = async (req, res) => {
    try {
        const { id } = req.params;

        const [result] = await db.execute(
            "UPDATE categories SET status = 'inactive' WHERE id = ?",
            [id]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy danh mục"
            });
        }

        return res.json({
            success: true,
            message: "Ẩn danh mục thành công"
        });
    } catch (error) {
        console.error("Delete category error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi ẩn danh mục"
        });
    }
};

const permanentDeleteCategory = async (req, res) => {
    try {
        const { id } = req.params;

        const [categories] = await db.execute(
            "SELECT id FROM categories WHERE id = ? LIMIT 1",
            [id]
        );

        if (categories.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy danh mục"
            });
        }

        const [productRows] = await db.execute(
            "SELECT COUNT(*) AS total FROM products WHERE category_id = ?",
            [id]
        );

        if (Number(productRows[0].total) > 0) {
            return res.status(409).json({
                success: false,
                message: "Không thể xóa danh mục đang có sản phẩm. Hãy chuyển sản phẩm sang danh mục khác hoặc dùng chức năng Ẩn."
            });
        }

        await db.execute("DELETE FROM categories WHERE id = ?", [id]);

        return res.json({
            success: true,
            message: "Xóa danh mục thành công"
        });
    } catch (error) {
        console.error("Permanent delete category error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi xóa danh mục"
        });
    }
};

module.exports = {
    getCategories,
    createCategory,
    updateCategory,
    uploadCategoryImage,
    deleteCategory,
    permanentDeleteCategory
};

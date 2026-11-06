const requireAdmin = (req, res, next) => {
    if (!req.user) {
        return res.status(401).json({
            success: false,
            message: "Bạn cần đăng nhập để truy cập chức năng này"
        });
    }

    if (req.user.role !== "admin") {
        return res.status(403).json({
            success: false,
            message: "Bạn không có quyền truy cập chức năng Admin"
        });
    }

    return next();
};

module.exports = {
    requireAdmin
};

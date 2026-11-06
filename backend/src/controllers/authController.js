const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const db = require("../config/database");

const register = async (req, res) => {
    try {
        const { full_name, email, password, phone } = req.body;

        if (!full_name || !email || !password) {
            return res.status(400).json({
                success: false,
                message: "Vui lòng nhập đầy đủ họ tên, email và mật khẩu"
            });
        }

        const normalizedEmail = email.trim().toLowerCase();
        const trimmedFullName = full_name.trim();
        const trimmedPhone = phone ? phone.trim() : null;

        if (!trimmedFullName || !normalizedEmail || !password.trim()) {
            return res.status(400).json({
                success: false,
                message: "Họ tên, email và mật khẩu không được để trống"
            });
        }

        const [existingUsers] = await db.execute(
            "SELECT id FROM users WHERE email = ? LIMIT 1",
            [normalizedEmail]
        );

        if (existingUsers.length > 0) {
            return res.status(409).json({
                success: false,
                message: "Email đã tồn tại"
            });
        }

        const hashedPassword = await bcrypt.hash(password, 10);

        const [result] = await db.execute(
            `INSERT INTO users (full_name, email, password, phone, role, status)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [
                trimmedFullName,
                normalizedEmail,
                hashedPassword,
                trimmedPhone,
                "customer",
                "active"
            ]
        );

        return res.status(201).json({
            success: true,
            message: "Đăng ký tài khoản thành công",
            data: {
                user: {
                    id: result.insertId,
                    full_name: trimmedFullName,
                    email: normalizedEmail,
                    phone: trimmedPhone,
                    role: "customer",
                    status: "active"
                }
            }
        });
    } catch (error) {
        console.error("Register error:", error);

        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi đăng ký tài khoản"
        });
    }
};

const login = async (req, res) => {
    try {
        const { email, password } = req.body;

        if (!email || !password) {
            return res.status(400).json({
                success: false,
                message: "Vui lòng nhập email và mật khẩu"
            });
        }

        const normalizedEmail = email.trim().toLowerCase();

        if (!normalizedEmail || !password.trim()) {
            return res.status(400).json({
                success: false,
                message: "Email và mật khẩu không được để trống"
            });
        }

        const [users] = await db.execute(
            `SELECT id, full_name, email, password, phone, role, status
             FROM users
             WHERE email = ?
             LIMIT 1`,
            [normalizedEmail]
        );

        if (users.length === 0) {
            return res.status(401).json({
                success: false,
                message: "Email hoặc mật khẩu không đúng"
            });
        }

        const user = users[0];

        const isPasswordValid = await bcrypt.compare(password, user.password);

        if (!isPasswordValid) {
            return res.status(401).json({
                success: false,
                message: "Email hoặc mật khẩu không đúng"
            });
        }

        if (user.status === "blocked") {
            return res.status(403).json({
                success: false,
                message: "Tài khoản đã bị khóa, vui lòng liên hệ quản trị viên"
            });
        }

        if (user.status !== "active") {
            return res.status(403).json({
                success: false,
                message: "Tài khoản không còn hoạt động, vui lòng liên hệ quản trị viên"
            });
        }

        if (!process.env.JWT_SECRET) {
            return res.status(500).json({
                success: false,
                message: "Hệ thống chưa cấu hình JWT_SECRET"
            });
        }

        const token = jwt.sign(
            {
                id: user.id,
                role: user.role
            },
            process.env.JWT_SECRET,
            {
                expiresIn: "1d"
            }
        );

        return res.json({
            success: true,
            message: "Đăng nhập thành công",
            token,
            user: {
                id: user.id,
                full_name: user.full_name,
                email: user.email,
                phone: user.phone,
                role: user.role
            }
        });
    } catch (error) {
        console.error("Login error:", error);

        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi đăng nhập"
        });
    }
};

const getMe = async (req, res) => {
    try {
        const [users] = await db.execute(
            `SELECT id, full_name, email, phone, role, status
             FROM users
             WHERE id = ?
             LIMIT 1`,
            [req.user.id]
        );

        if (users.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy người dùng"
            });
        }

        return res.json({
            success: true,
            message: "Lấy thông tin người dùng thành công",
            user: users[0]
        });
    } catch (error) {
        console.error("Get me error:", error);

        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi lấy thông tin người dùng"
        });
    }
};

const adminTest = (req, res) => {
    return res.json({
        success: true,
        message: "Bạn có quyền truy cập Admin",
        user: {
            id: req.user.id,
            role: req.user.role
        }
    });
};

module.exports = {
    register,
    login,
    getMe,
    adminTest
};


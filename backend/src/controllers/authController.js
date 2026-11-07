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

const createUpdateMe = ({ db }) => async (req, res) => {
    const userId = Number(req.user?.id);
    if (req.user?.role !== 'customer' || !Number.isSafeInteger(userId) || userId < 1) {
        return res.status(req.user ? 403 : 401).json({ success: false, message: 'Chỉ khách hàng đã đăng nhập mới có thể cập nhật hồ sơ.' });
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return res.status(400).json({ success: false, message: 'Thông tin cập nhật không hợp lệ.' });
    }
    const submittedKeys = Object.keys(body);
    if (!submittedKeys.length || submittedKeys.some((key) => !['full_name', 'phone'].includes(key))) {
        return res.status(400).json({ success: false, message: 'Chỉ được cập nhật họ tên và số điện thoại.' });
    }

    try {
        const [columns] = await db.execute(
            `SELECT COLUMN_NAME, DATA_TYPE, CHARACTER_MAXIMUM_LENGTH, IS_NULLABLE
             FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'
               AND COLUMN_NAME IN ('full_name', 'phone')`
        );
        const byName = new Map(columns.map((column) => [column.COLUMN_NAME, column]));
        const fullNameColumn = byName.get('full_name');
        const phoneColumn = byName.get('phone');
        const supportsBoundedText = (column) => column
            && ['char', 'varchar'].includes(String(column.DATA_TYPE).toLowerCase())
            && Number.isSafeInteger(Number(column.CHARACTER_MAXIMUM_LENGTH))
            && Number(column.CHARACTER_MAXIMUM_LENGTH) > 0;
        if (!supportsBoundedText(fullNameColumn) || !supportsBoundedText(phoneColumn)) {
            return res.status(503).json({ success: false, message: 'Cấu trúc hồ sơ hiện không hỗ trợ cập nhật an toàn.' });
        }

        const [currentRows] = await db.execute(
            'SELECT id, full_name, email, phone, role, status FROM users WHERE id = ? LIMIT 1',
            [userId]
        );
        if (!currentRows.length) return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản.' });
        const current = currentRows[0];
        const fields = {};
        let fullName = current.full_name;
        let phone = current.phone;

        if (Object.hasOwn(body, 'full_name')) {
            if (typeof body.full_name !== 'string' || !body.full_name.trim()) fields.full_name = 'Vui lòng nhập họ và tên.';
            else {
                fullName = body.full_name.trim();
                if ([...fullName].length > Number(fullNameColumn.CHARACTER_MAXIMUM_LENGTH)) {
                    fields.full_name = `Họ và tên không được vượt quá ${fullNameColumn.CHARACTER_MAXIMUM_LENGTH} ký tự.`;
                }
            }
        }

        if (Object.hasOwn(body, 'phone')) {
            if (body.phone == null || (typeof body.phone === 'string' && !body.phone.trim())) {
                if (phoneColumn.IS_NULLABLE === 'YES') phone = null;
                else fields.phone = 'Số điện thoại không được để trống.';
            } else if (typeof body.phone !== 'string') {
                fields.phone = 'Số điện thoại không hợp lệ.';
            } else {
                phone = body.phone.trim();
                if ([...phone].length > Number(phoneColumn.CHARACTER_MAXIMUM_LENGTH)) {
                    fields.phone = `Số điện thoại không được vượt quá ${phoneColumn.CHARACTER_MAXIMUM_LENGTH} ký tự.`;
                } else if (!/^\+?[0-9\s().-]{8,20}$/.test(phone)) {
                    fields.phone = 'Vui lòng nhập số điện thoại hợp lệ (8–20 ký tự số).';
                }
            }
        }

        if (Object.keys(fields).length) {
            return res.status(400).json({ success: false, message: 'Vui lòng kiểm tra lại thông tin.', fields });
        }

        await db.execute('UPDATE users SET full_name = ?, phone = ? WHERE id = ?', [fullName, phone, userId]);
        const [updatedRows] = await db.execute(
            'SELECT id, full_name, email, phone, role, status FROM users WHERE id = ? LIMIT 1',
            [userId]
        );
        if (!updatedRows.length) return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản sau khi cập nhật.' });
        return res.json({ success: true, message: 'Đã cập nhật hồ sơ cá nhân.', user: updatedRows[0] });
    } catch (error) {
        console.error('Update profile error:', error.code || 'DB_ERROR');
        return res.status(500).json({ success: false, message: 'Không thể cập nhật hồ sơ lúc này. Vui lòng thử lại.' });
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
    createUpdateMe,
    adminTest
};


const ADDRESS_FIELDS = `id, user_id, receiver_name, receiver_phone, address_line,
    ward, district, province, is_default, created_at`;
const { coordinateColumnsState, coordinateRequestPresent, deliveryCoordinateCapability, readCoordinatePair } = require('../utils/deliveryCoordinates');

const addressFields = (coordinateReady) => `${ADDRESS_FIELDS}${coordinateReady ? ', latitude, longitude' : ''}`;
const withCoordinates = (row) => ({ ...row, latitude: row.latitude ?? null, longitude: row.longitude ?? null });
const optionalCoordinateState = async (connection, table) => {
    try { return await coordinateColumnsState(connection, table); }
    catch (error) { return { available: false, absent: false, error }; }
};

const fail = (status, message) => Object.assign(new Error(message), { status });

function cleanRequired(value, label, maxLength) {
    if (typeof value !== 'string') throw fail(400, `${label} không hợp lệ.`);
    const cleaned = value.trim();
    if (!cleaned) throw fail(400, `Vui lòng nhập ${label.toLowerCase()}.`);
    if (cleaned.length > maxLength) throw fail(400, `${label} không được vượt quá ${maxLength} ký tự.`);
    return cleaned;
}

function cleanOptional(value, label, maxLength) {
    if (value == null || value === '') return null;
    if (typeof value !== 'string') throw fail(400, `${label} không hợp lệ.`);
    const cleaned = value.trim();
    if (cleaned.length > maxLength) throw fail(400, `${label} không được vượt quá ${maxLength} ký tự.`);
    return cleaned || null;
}

function parseDefault(value) {
    if (value === undefined) return undefined;
    if ([true, 1, '1'].includes(value)) return 1;
    if ([false, 0, '0'].includes(value)) return 0;
    throw fail(400, 'Lựa chọn địa chỉ mặc định không hợp lệ.');
}

function validateAddress(body = {}, { partial = false, ignoreDistrict = false } = {}) {
    const fields = {};
    const required = ['receiver_name', 'receiver_phone', 'address_line'];
    for (const key of required) {
        if (partial && body[key] === undefined) continue;
        const labels = { receiver_name: 'Tên người nhận', receiver_phone: 'Số điện thoại', address_line: 'Địa chỉ chi tiết' };
        const limits = { receiver_name: 100, receiver_phone: 20, address_line: 255 };
        fields[key] = cleanRequired(body[key], labels[key], limits[key]);
    }
    for (const key of ['ward', 'district', 'province']) {
        if (key === 'district' && ignoreDistrict) {
            fields.district = null;
            continue;
        }
        if (partial && body[key] === undefined) continue;
        const labels = { ward: 'Phường/xã', district: 'Quận/huyện', province: 'Tỉnh/thành phố' };
        fields[key] = cleanOptional(body[key], labels[key], 100);
    }
    if (fields.receiver_phone !== undefined && !/^\+?[0-9 .()-]{8,20}$/.test(fields.receiver_phone)) {
        throw fail(400, 'Số điện thoại cần có từ 8 đến 20 ký tự số hợp lệ.');
    }
    fields.is_default = parseDefault(body.is_default);
    Object.assign(fields, readCoordinatePair(body));
    return fields;
}

function parseId(value) {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id < 1) throw fail(400, 'Địa chỉ không hợp lệ.');
    return id;
}

function customerId(req) {
    if (!req.user || req.user.role !== 'customer') throw fail(req.user ? 403 : 401, 'Chức năng này chỉ dành cho khách hàng đã đăng nhập.');
    const id = Number(req.user.id);
    if (!Number.isSafeInteger(id) || id < 1) throw fail(401, 'Phiên đăng nhập không hợp lệ.');
    return id;
}

async function withLockedCustomer(db, userId, action) {
    const connection = await db.getConnection();
    try {
        const [engines] = await connection.execute(
            `SELECT TABLE_NAME, ENGINE FROM information_schema.TABLES
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('users', 'addresses')`
        );
        const engineByName = new Map(engines.map((table) => [table.TABLE_NAME, table.ENGINE]));
        if (engineByName.get('users') !== 'InnoDB' || engineByName.get('addresses') !== 'InnoDB') {
            throw fail(503, 'Sổ địa chỉ tạm thời chưa sẵn sàng. Vui lòng liên hệ cửa hàng.');
        }
        await connection.beginTransaction();
        const [users] = await connection.execute('SELECT id FROM users WHERE id = ? FOR UPDATE', [userId]);
        if (!users.length) throw fail(404, 'Không tìm thấy tài khoản.');
        const result = await action(connection);
        await connection.commit();
        return result;
    } catch (error) {
        try { await connection.rollback(); } catch { /* preserve the original error */ }
        throw error;
    } finally {
        connection.release();
    }
}

function createAddressController({ db }) {
    return {
        async list(req, res) {
            try {
                const userId = customerId(req);
                const coordinateState = await optionalCoordinateState(db, 'addresses');
                const [rows] = await db.execute(`SELECT ${addressFields(coordinateState.available)} FROM addresses WHERE user_id = ? ORDER BY is_default DESC, created_at DESC, id DESC`, [userId]);
                const canStoreDeliveryCoordinates = coordinateState.available && await deliveryCoordinateCapability(db);
                return res.json({ success: true, data: rows.map(withCoordinates), capabilities: {
                    address_coordinates: coordinateState.available,
                    delivery_coordinates: canStoreDeliveryCoordinates,
                } });
            } catch (error) {
                return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Không thể tải sổ địa chỉ.' });
            }
        },

        async create(req, res) {
            try {
                const userId = customerId(req);
                const data = validateAddress(req.body, { ignoreDistrict: true });
                const created = await withLockedCustomer(db, userId, async (connection) => {
                    const coordinateState = await optionalCoordinateState(connection, 'addresses');
                    if (coordinateRequestPresent(req.body) && (coordinateState.error || !coordinateState.available || !(await deliveryCoordinateCapability(connection)))) {
                        throw fail(503, 'Lưu vị trí ghim chưa sẵn sàng. Bạn vẫn có thể lưu địa chỉ dạng chữ.');
                    }
                    const [countRows] = await connection.execute('SELECT COUNT(*) AS total FROM addresses WHERE user_id = ?', [userId]);
                    const makeDefault = data.is_default === 1 || Number(countRows[0]?.total || 0) === 0;
                    if (makeDefault) await connection.execute('UPDATE addresses SET is_default = 0 WHERE user_id = ?', [userId]);
                    const coordinateColumns = coordinateState.available ? ', latitude, longitude' : '';
                    const coordinateValues = coordinateState.available ? ', ?, ?' : '';
                    const values = [userId, data.receiver_name, data.receiver_phone, data.address_line, data.ward, data.district, data.province, makeDefault ? 1 : 0];
                    if (coordinateState.available) values.push(data.latitude, data.longitude);
                    const [insert] = await connection.execute(
                        `INSERT INTO addresses (user_id, receiver_name, receiver_phone, address_line, ward, district, province, is_default${coordinateColumns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?${coordinateValues})`, values
                    );
                    const [rows] = await connection.execute(`SELECT ${addressFields(coordinateState.available)} FROM addresses WHERE id = ? AND user_id = ?`, [insert.insertId, userId]);
                    return withCoordinates(rows[0]);
                });
                return res.status(201).json({ success: true, data: created, message: 'Đã thêm địa chỉ.' });
            } catch (error) {
                return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Không thể thêm địa chỉ.' });
            }
        },

        async update(req, res) {
            try {
                const userId = customerId(req);
                const addressId = parseId(req.params.id);
                const data = validateAddress(req.body);
                const updated = await withLockedCustomer(db, userId, async (connection) => {
                    const coordinateState = await optionalCoordinateState(connection, 'addresses');
                    if (coordinateRequestPresent(req.body) && (coordinateState.error || !coordinateState.available || !(await deliveryCoordinateCapability(connection)))) {
                        throw fail(503, 'Lưu vị trí ghim chưa sẵn sàng. Bạn vẫn có thể lưu địa chỉ dạng chữ.');
                    }
                    const [ownedRows] = await connection.execute(`SELECT ${addressFields(coordinateState.available)} FROM addresses WHERE id = ? AND user_id = ? FOR UPDATE`, [addressId, userId]);
                    const owned = ownedRows[0];
                    if (!owned) throw fail(404, 'Không tìm thấy địa chỉ trong tài khoản của bạn.');
                    // Two-level clients omit the legacy field; never erase it as a side effect.
                    if (req.body.district == null || String(req.body.district).trim() === '') data.district = owned.district ?? null;
                    const isDefault = data.is_default === undefined ? Number(owned.is_default) : data.is_default;
                    if (isDefault === 1) await connection.execute('UPDATE addresses SET is_default = 0 WHERE user_id = ? AND id <> ?', [userId, addressId]);
                    const addressChanged = ['address_line', 'ward', 'district', 'province'].some((key) => (owned[key] || '') !== (data[key] || ''));
                    if (coordinateState.error && addressChanged) throw fail(503, 'Không thể xác minh trạng thái vị trí đã lưu. Vui lòng thử lại trước khi đổi địa chỉ.');
                    const coordinates = coordinateRequestPresent(req.body)
                        ? { latitude: data.latitude, longitude: data.longitude }
                        : addressChanged ? { latitude: null, longitude: null }
                            : { latitude: owned.latitude ?? null, longitude: owned.longitude ?? null };
                    const coordinateUpdate = coordinateState.available ? ', latitude = ?, longitude = ?' : '';
                    const values = [data.receiver_name, data.receiver_phone, data.address_line, data.ward, data.district, data.province, isDefault];
                    if (coordinateState.available) values.push(coordinates.latitude, coordinates.longitude);
                    values.push(addressId, userId);
                    await connection.execute(
                        `UPDATE addresses SET receiver_name = ?, receiver_phone = ?, address_line = ?, ward = ?, district = ?, province = ?, is_default = ?${coordinateUpdate} WHERE id = ? AND user_id = ?`, values
                    );
                    const [rows] = await connection.execute(`SELECT ${addressFields(coordinateState.available)} FROM addresses WHERE id = ? AND user_id = ?`, [addressId, userId]);
                    return withCoordinates(rows[0]);
                });
                return res.json({ success: true, data: updated, message: 'Đã cập nhật địa chỉ.' });
            } catch (error) {
                return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Không thể cập nhật địa chỉ.' });
            }
        },

        async remove(req, res) {
            try {
                const userId = customerId(req);
                const addressId = parseId(req.params.id);
                await withLockedCustomer(db, userId, async (connection) => {
                    const [owned] = await connection.execute(`SELECT id, is_default FROM addresses WHERE id = ? AND user_id = ? FOR UPDATE`, [addressId, userId]);
                    if (!owned.length) throw fail(404, 'Không tìm thấy địa chỉ trong tài khoản của bạn.');
                    await connection.execute('DELETE FROM addresses WHERE id = ? AND user_id = ?', [addressId, userId]);
                    if (Number(owned[0].is_default) === 1) {
                        const [remaining] = await connection.execute('SELECT id FROM addresses WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 1 FOR UPDATE', [userId]);
                        if (remaining.length) await connection.execute('UPDATE addresses SET is_default = 1 WHERE id = ? AND user_id = ?', [remaining[0].id, userId]);
                    }
                });
                return res.json({ success: true, message: 'Đã xóa địa chỉ.' });
            } catch (error) {
                return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Không thể xóa địa chỉ.' });
            }
        },

        async setDefault(req, res) {
            try {
                const userId = customerId(req);
                const addressId = parseId(req.params.id);
                const selected = await withLockedCustomer(db, userId, async (connection) => {
                    const [owned] = await connection.execute(`SELECT id FROM addresses WHERE id = ? AND user_id = ? FOR UPDATE`, [addressId, userId]);
                    if (!owned.length) throw fail(404, 'Không tìm thấy địa chỉ trong tài khoản của bạn.');
                    await connection.execute('UPDATE addresses SET is_default = 0 WHERE user_id = ? AND id <> ?', [userId, addressId]);
                    await connection.execute('UPDATE addresses SET is_default = 1 WHERE id = ? AND user_id = ?', [addressId, userId]);
                    const [rows] = await connection.execute(`SELECT ${ADDRESS_FIELDS} FROM addresses WHERE id = ? AND user_id = ?`, [addressId, userId]);
                    return rows[0];
                });
                return res.json({ success: true, data: selected, message: 'Đã đặt địa chỉ mặc định.' });
            } catch (error) {
                return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Không thể đặt địa chỉ mặc định.' });
            }
        },
    };
}

module.exports = { createAddressController, validateAddress };

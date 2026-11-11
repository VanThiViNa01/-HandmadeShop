const COORDINATE_COLUMNS = Object.freeze({
    addresses: ['latitude', 'longitude'],
    orders: ['shipping_latitude', 'shipping_longitude'],
    handmade_deposit_intents: ['shipping_latitude', 'shipping_longitude'],
});

function normalizeCoordinate(value, min, max) {
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    if (typeof value === 'string' && !/^-?\d+(?:\.\d+)?$/.test(value.trim())) return null;
    const number = Number(value);
    if (!Number.isFinite(number) || number < min || number > max) return null;
    return Number(number.toFixed(7));
}

function readCoordinatePair(source = {}, { latitudeKey = 'latitude', longitudeKey = 'longitude' } = {}) {
    const rawLatitude = source?.[latitudeKey];
    const rawLongitude = source?.[longitudeKey];
    const latitudeMissing = rawLatitude == null || rawLatitude === '';
    const longitudeMissing = rawLongitude == null || rawLongitude === '';
    if (latitudeMissing && longitudeMissing) return { latitude: null, longitude: null };
    if (latitudeMissing || longitudeMissing) {
        throw Object.assign(new Error('Vị trí giao hàng phải có đủ vĩ độ và kinh độ.'), { status: 400, code: 'DELIVERY_COORDINATES_INCOMPLETE' });
    }
    const latitude = normalizeCoordinate(rawLatitude, -90, 90);
    const longitude = normalizeCoordinate(rawLongitude, -180, 180);
    if (latitude == null || longitude == null) {
        throw Object.assign(new Error('Tọa độ giao hàng không hợp lệ.'), { status: 400, code: 'DELIVERY_COORDINATES_INVALID' });
    }
    return { latitude, longitude };
}

async function coordinateColumnsState(connection, table) {
    const columns = COORDINATE_COLUMNS[table];
    if (!columns) throw new Error('Unsupported delivery coordinate table');
    const [rows] = await connection.execute(
        `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME IN (?, ?)`,
        [table, ...columns]
    );
    if (rows.length === 0) return { available: false, absent: true, columns };
    const byName = new Map(rows.map((row) => [row.COLUMN_NAME, row]));
    const complete = columns.every((name) => byName.has(name));
    const valid = complete && columns.every((name) => byName.get(name).COLUMN_TYPE.toLowerCase() === 'decimal(10,7)'
        && byName.get(name).IS_NULLABLE === 'YES');
    if (!valid) {
        throw Object.assign(new Error('Cấu trúc lưu tọa độ chưa sẵn sàng.'), { status: 503, code: 'DELIVERY_COORDINATE_SCHEMA_INVALID' });
    }
    return { available: true, absent: false, columns };
}

async function deliveryCoordinateCapability(connection) {
    try {
        const states = await Promise.all(['addresses', 'orders', 'handmade_deposit_intents']
            .map((table) => coordinateColumnsState(connection, table)));
        return states.every((state) => state.available);
    } catch {
        return false;
    }
}

function coordinateRequestPresent(source = {}, keys = ['latitude', 'longitude']) {
    return keys.some((key) => source?.[key] != null && source[key] !== '');
}

module.exports = {
    COORDINATE_COLUMNS,
    coordinateColumnsState,
    coordinateRequestPresent,
    deliveryCoordinateCapability,
    normalizeCoordinate,
    readCoordinatePair,
};

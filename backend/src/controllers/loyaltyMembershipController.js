const db = require('../config/database');
const crypto = require('crypto');
const { createLoyaltyService, validateTierRules, calculateTierImpact } = require('../services/loyaltyService');

const service = createLoyaltyService();
const validEnvironment = value => value === 'demo' || value === 'production';
const fail = (status, message, code) => Object.assign(new Error(message), { status, code });
const snapshot = rules => JSON.stringify(rules.map(({ tier_key, tier_name, min_points, max_points_exclusive, tier_multiplier, sort_order }) =>
    ({ tier_key, tier_name, min_points, max_points_exclusive, tier_multiplier, sort_order })));
const previewFingerprint = (environment, version, rules, impact) => crypto.createHash('sha256').update(JSON.stringify({
    environment, version, rules: snapshot(rules), impact,
}), 'utf8').digest('hex');

async function loadImpact(connection, environment, proposed, currentRules) {
    const [accounts] = await connection.execute(`SELECT total_earned_points FROM loyalty_accounts WHERE environment=?`, [environment]);
    return calculateTierImpact(accounts.map(row => row.total_earned_points), currentRules, proposed);
}

function handle(error, res, label) {
    if (!error.status) console.error(`${label}:`, /^[A-Z0-9_]{1,64}$/.test(error.code || '') ? error.code : 'UNCLASSIFIED');
    return res.status(error.status || 500).json({ success: false,
        code: error.code || undefined, message: error.status ? error.message : 'Chưa thể xử lý cấu hình phân hạng.' });
}

function createLoyaltyMembershipController({ database = db, loyaltyService = service } = {}) {
const db = database;
const service = loyaltyService;

async function getMembershipConfig(req, res) {
    const environment = req.query.environment;
    if (!validEnvironment(environment)) return res.status(400).json({ success: false, message: 'Môi trường không hợp lệ.' });
    if (!service.tiersEnabled()) return res.status(404).json({ success: false, code: 'MEMBERSHIP_TIERS_DISABLED', message: 'Chức năng phân hạng hiện đang tắt.' });
    let connection;
    try {
        connection = await db.getConnection(); await service.assertTierSchemaReady(connection);
        const config = await service.readTierConfig(connection, environment);
        const [history] = await db.execute(`SELECT id,config_version,changed_by_user_id,changed_by_name_snapshot,
            before_snapshot,after_snapshot,customers_upgraded,customers_downgraded,customers_unchanged,created_at
            FROM loyalty_membership_config_history WHERE environment=? ORDER BY config_version DESC LIMIT 30`, [environment]);
        return res.json({ success: true, data: { environment, config_version: config.version,
            tiers: config.rules.map(({ multiplier_units, ...tier }) => tier), history } });
    } catch (error) { return handle(error, res, 'Loyalty tier config read failed'); }
    finally { connection?.release(); }
}

async function previewMembershipConfig(req, res) {
    const environment = req.params.environment;
    if (!validEnvironment(environment)) return res.status(400).json({ success: false, message: 'Môi trường không hợp lệ.' });
    if (!service.tiersEnabled()) return res.status(404).json({ success: false, code: 'MEMBERSHIP_TIERS_DISABLED', message: 'Chức năng phân hạng hiện đang tắt.' });
    let connection;
    try {
        const proposed = validateTierRules(req.body?.tiers);
        connection = await db.getConnection(); await service.assertTierSchemaReady(connection);
        const current = await service.readTierConfig(connection, environment);
        const impact = await loadImpact(connection, environment, proposed, current.rules);
        return res.json({ success: true, data: { environment, config_version: current.version,
            tiers: proposed.map(({ multiplier_units, ...tier }) => tier), impact,
            preview_fingerprint: previewFingerprint(environment, current.version, proposed, impact) } });
    } catch (error) { return handle(error, res, 'Loyalty tier preview failed'); }
    finally { connection?.release(); }
}

async function saveMembershipConfig(req, res) {
    const environment = req.params.environment;
    if (!validEnvironment(environment)) return res.status(400).json({ success: false, message: 'Môi trường không hợp lệ.' });
    if (!service.tiersEnabled()) return res.status(404).json({ success: false, code: 'MEMBERSHIP_TIERS_DISABLED', message: 'Chức năng phân hạng hiện đang tắt.' });
    const expectedVersion = Number(req.body?.expected_version);
    const preview = req.body?.preview_impact;
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || !preview
        || typeof req.body?.preview_fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(req.body.preview_fingerprint)
        || !['upgraded','downgraded','unchanged'].every(key => Number.isSafeInteger(Number(preview[key])) && Number(preview[key]) >= 0)) {
        return res.status(400).json({ success: false, message: 'Cần xem trước và xác nhận thay đổi cấu hình trước khi lưu.' });
    }
    let connection; let transaction = false;
    try {
        const proposed = validateTierRules(req.body?.tiers);
        connection = await db.getConnection(); await connection.beginTransaction(); transaction = true;
        await service.assertTierSchemaReady(connection);
        const [configs] = await connection.execute(`SELECT config_version FROM loyalty_membership_configs WHERE environment=? LIMIT 1 FOR UPDATE`, [environment]);
        if (!configs[0]) throw fail(503, 'Cấu hình hạng thành viên chưa được khởi tạo.', 'MEMBERSHIP_TIER_CONFIG_MISSING');
        const currentVersion = Number(configs[0].config_version);
        if (currentVersion !== expectedVersion) throw fail(409, 'Cấu hình đã thay đổi. Hãy tải lại và xem trước lần nữa.', 'MEMBERSHIP_TIER_VERSION_CONFLICT');
        const current = await service.readTierConfig(connection, environment);
        const impact = await loadImpact(connection, environment, proposed, current.rules);
        if (['upgraded','downgraded','unchanged'].some(key => Number(preview[key]) !== impact[key])) {
            throw fail(409, 'Dữ liệu khách hàng đã đổi sau lần xem trước. Hãy xem trước lại.', 'MEMBERSHIP_TIER_PREVIEW_STALE');
        }
        if (previewFingerprint(environment, currentVersion, proposed, impact) !== req.body.preview_fingerprint) {
            throw fail(409, 'Cấu hình đã thay đổi sau lần xem trước. Hãy xem trước lại.', 'MEMBERSHIP_TIER_PREVIEW_STALE');
        }
        const [actors] = await connection.execute(`SELECT full_name FROM users WHERE id=? LIMIT 1`, [req.user.id]);
        const nextVersion = currentVersion + 1;
        if (!Number.isSafeInteger(nextVersion)) throw fail(409, 'Đã đạt giới hạn phiên bản cấu hình.');
        await connection.execute(`UPDATE loyalty_membership_configs SET config_version=?,updated_by=? WHERE environment=?`, [nextVersion, req.user.id, environment]);
        await connection.execute(`DELETE FROM loyalty_membership_tier_rules WHERE environment=?`, [environment]);
        for (const tier of proposed) await connection.execute(`INSERT INTO loyalty_membership_tier_rules
            (environment,tier_key,tier_name,min_points,max_points_exclusive,tier_multiplier,sort_order)
            VALUES (?,?,?,?,?,?,?)`, [environment,tier.tier_key,tier.tier_name,tier.min_points,tier.max_points_exclusive,tier.tier_multiplier,tier.sort_order]);
        await connection.execute(`INSERT INTO loyalty_membership_config_history
            (environment,config_version,changed_by_user_id,changed_by_name_snapshot,before_snapshot,after_snapshot,
             customers_upgraded,customers_downgraded,customers_unchanged)
            VALUES (?,?,?,?,?,?,?,?,?)`, [environment,nextVersion,req.user.id,String(actors[0]?.full_name || `Admin #${req.user.id}`).slice(0,100),
            snapshot(current.rules),snapshot(proposed),impact.upgraded,impact.downgraded,impact.unchanged]);
        await connection.commit(); transaction = false;
        return res.json({ success: true, data: { environment, config_version: nextVersion,
            tiers: proposed.map(({ multiplier_units, ...tier }) => tier), impact } });
    } catch (error) {
        if (transaction) await connection.rollback().catch(() => {});
        return handle(error, res, 'Loyalty tier config save failed');
    } finally { connection?.release(); }
}

return { getMembershipConfig, previewMembershipConfig, saveMembershipConfig };
}

const controller = createLoyaltyMembershipController();
module.exports = { ...controller, createLoyaltyMembershipController };

const db = require('../config/database');
const { createForUser } = require('../services/notificationService');
const { createLoyaltyService, moneyCents } = require('../services/loyaltyService');
const service = createLoyaltyService();
const fail = (status, message) => Object.assign(new Error(message), { status });
const validEnvironment = (value) => value === 'demo' || value === 'production';
const customerOnly = (req) => req.user?.role === 'customer' && Number.isSafeInteger(Number(req.user.id)) && Number(req.user.id) > 0;

const getMyLoyalty = async (req, res) => {
    if (!customerOnly(req)) return res.status(403).json({ success: false, message: 'Chức năng này dành cho tài khoản khách hàng.' });
    try {
        const environment = service.environment();
        let membership = null;
        if (service.tiersEnabled()) {
            const connection = await db.getConnection();
            try {
                await service.assertTierSchemaReady(connection);
                const config = await service.readTierConfig(connection, environment);
                const totalRows = (await connection.execute(`SELECT total_earned_points FROM loyalty_accounts WHERE user_id=? AND environment=? LIMIT 1`, [req.user.id, environment]))[0];
                const total = Number(totalRows[0]?.total_earned_points || 0);
                const tierState = require('../services/loyaltyService').tierProgress(total, config.rules);
                const { multiplier_units: ignoredCurrentUnits, ...currentTier } = tierState.current;
                const nextTier = tierState.next && (({ multiplier_units, ...tier }) => tier)(tierState.next);
                membership = { enabled: true, total_earned_points: total, config_version: config.version,
                    current_tier: currentTier, next_tier: nextTier, points_to_next: tierState.points_to_next,
                    progress_percent: tierState.progress_percent, tiers: config.rules.map(({ multiplier_units, ...tier }) => tier) };
            } finally { connection.release(); }
        }
        const [accounts] = await db.execute(`SELECT id,available_points,total_earned_points,total_redeemed_points
            FROM loyalty_accounts WHERE user_id=? AND environment=? LIMIT 1`, [req.user.id, environment]);
        const account = accounts[0] || null;
        const [rewards] = await db.execute(`SELECT id,reward_key,name,points_cost,discount_type,discount_value,
            max_discount_amount,min_order_amount,voucher_validity_days,is_active
            FROM loyalty_rewards WHERE environment=? AND is_active=1 ORDER BY points_cost,id`, [environment]);
        const [vouchers] = await db.execute(`SELECT v.id,v.code,v.discount_type,v.discount_value,v.max_discount_amount,v.min_order_amount,
            v.starts_at,v.expires_at,v.is_active,v.issued_environment,
            (v.expires_at <= NOW()) AS is_expired,
            EXISTS (SELECT 1 FROM orders o WHERE o.voucher_id=v.id AND o.custom_request_id IS NULL
                AND (o.order_status <> 'cancelled' OR o.payment_status IN ('paid','deposit_paid')
                    OR EXISTS (SELECT 1 FROM payments p WHERE p.order_id=o.id AND p.status='paid'))) AS is_used
            FROM vouchers v WHERE v.owner_user_id=? AND v.issued_source='loyalty' AND v.issued_environment=?
            ORDER BY v.created_at DESC,v.id DESC`, [req.user.id, environment]);
        const [transactions] = account ? await db.execute(`SELECT id,transaction_type,points_delta,order_id,
            order_code_snapshot,amount_basis,earning_step_amount,points_per_step,origin,redemption_id,created_at
            FROM loyalty_point_transactions WHERE account_id=? AND environment=? ORDER BY id DESC LIMIT 50`, [account.id, environment]) : [[]];
        const [redemptions] = account ? await db.execute(`SELECT r.id,r.points_spent,r.reward_name_snapshot,r.redeemed_at,r.expires_at,
            v.id AS voucher_id,v.code,v.discount_type,v.discount_value,v.max_discount_amount,v.min_order_amount,v.is_active
            FROM loyalty_redemptions r JOIN vouchers v ON v.id=r.voucher_id
            WHERE r.account_id=? AND r.environment=? ORDER BY r.id DESC LIMIT 50`, [account.id, environment]) : [[]];
        return res.json({ success: true, data: { environment, account: account && {
            ...account, available_points: Number(account.available_points), total_earned_points: Number(account.total_earned_points),
            total_redeemed_points: Number(account.total_redeemed_points) }, rewards, vouchers, transactions, redemptions, ...(membership && { membership }) } });
    } catch (error) {
        console.error('Loyalty customer summary failed:', /^[A-Z0-9_]{1,64}$/.test(error.code || '') ? error.code : 'UNCLASSIFIED');
        return res.status(error.status || 500).json({ success: false, code: error.code || undefined,
            message: error.status ? error.message : 'Chưa thể tải thông tin điểm thưởng.' });
    }
};

const redeemReward = async (req, res) => {
    if (!customerOnly(req)) return res.status(403).json({ success: false, message: 'Chức năng này dành cho tài khoản khách hàng.' });
    try {
        const result = await service.redeem({ customerId: Number(req.user.id), rewardId: Number(req.body?.reward_id), idempotencyKey: req.body?.idempotency_key });
        if (!result.replayed) void createForUser({ userId: req.user.id, type: 'loyalty_reward_redeemed', title: 'Đổi điểm thành công',
            message: `Bạn đã đổi ${Number(result.redemption?.points_spent || 0)} điểm lấy voucher ${result.redemption?.code || ''}.`,
            targetUrl: '/account?tab=loyalty', dedupeKey: `loyalty-redemption:${result.redemption?.id}:customer` });
        return res.status(result.replayed ? 200 : 201).json({ success: true, data: result,
            message: result.replayed ? 'Yêu cầu đổi thưởng đã được ghi nhận.' : 'Đổi điểm thành công.' });
    } catch (error) {
        if (!error.status) console.error('Loyalty redemption failed:', /^[A-Z0-9_]{1,64}$/.test(error.code || '') ? error.code : 'UNCLASSIFIED');
        return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Chưa thể đổi điểm lúc này.' });
    }
};

const adminOverview = async (req, res) => {
    const environment = validEnvironment(req.query.environment) ? req.query.environment : 'demo';
    const page = Math.min(Math.max(Number.parseInt(req.query.page, 10) || 1, 1), 1000000);
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 20, 1), 100);
    const offset = (page - 1) * limit;
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
    const balance = ['all','positive','low'].includes(req.query.balance) ? req.query.balance : 'all';
    const tierFilter = ['member','silver','gold','diamond'].includes(req.query.tier) ? req.query.tier : '';
    const customerFilter = `a.environment=? AND (?='' OR u.full_name LIKE CONCAT('%',?,'%')
        OR u.email LIKE CONCAT('%',?,'%') OR CAST(u.id AS CHAR) LIKE CONCAT('%',?,'%'))
        AND (?='all' OR (?='positive' AND a.available_points>0) OR (?='low' AND a.available_points<50))`;
    try {
        const membershipEnabled = service.tiersEnabled();
        let membership = null;
        if (membershipEnabled) {
            const connection = await db.getConnection();
            try { await service.assertTierSchemaReady(connection); membership = await service.readTierConfig(connection, environment); }
            finally { connection.release(); }
        }
        const tierSelect = membershipEnabled ? `,(SELECT tr.tier_key FROM loyalty_membership_tier_rules tr
            WHERE tr.environment=a.environment AND a.total_earned_points>=tr.min_points
              AND (tr.max_points_exclusive IS NULL OR a.total_earned_points<tr.max_points_exclusive)
            ORDER BY tr.min_points DESC LIMIT 1) AS membership_tier` : '';
        const tierWhere = membershipEnabled ? ` AND (?='' OR EXISTS (SELECT 1 FROM loyalty_membership_tier_rules tf
            WHERE tf.environment=a.environment AND tf.tier_key=? AND a.total_earned_points>=tf.min_points
              AND (tf.max_points_exclusive IS NULL OR a.total_earned_points<tf.max_points_exclusive)))` : '';
        const customerParams = [environment,search,search,search,search,balance,balance,balance,
            ...(membershipEnabled ? [tierFilter,tierFilter] : [])];
        const [[summaryRows], [customers], [customerCount], [rewards], [transactions], [redemptions], [settings]] = await Promise.all([
            db.execute(`SELECT COUNT(DISTINCT a.user_id) AS customer_count,COALESCE(SUM(a.available_points),0) AS available_points,
                COALESCE(SUM(a.total_earned_points),0) AS earned_points,COALESCE(SUM(a.total_redeemed_points),0) AS redeemed_points
                FROM loyalty_accounts a WHERE a.environment=?`, [environment]),
            db.execute(`SELECT u.id,u.full_name,u.email,u.created_at,a.available_points,a.total_earned_points,a.total_redeemed_points${tierSelect}
                FROM loyalty_accounts a JOIN users u ON u.id=a.user_id WHERE ${customerFilter}${tierWhere}
                ORDER BY a.available_points DESC,u.id DESC LIMIT ? OFFSET ?`,
            [...customerParams,limit,offset]),
            db.execute(`SELECT COUNT(*) AS total FROM loyalty_accounts a JOIN users u ON u.id=a.user_id WHERE ${customerFilter}${tierWhere}`,
                customerParams),
            db.execute(`SELECT * FROM loyalty_rewards WHERE environment=? ORDER BY points_cost,id`, [environment]),
            db.execute(`SELECT t.id,t.customer_user_id,u.full_name AS customer_name,t.transaction_type,t.points_delta,t.order_id,
                t.order_code_snapshot,t.amount_basis,t.earning_step_amount,t.points_per_step,t.origin,t.redemption_id,t.created_at
                FROM loyalty_point_transactions t JOIN users u ON u.id=t.customer_user_id WHERE t.environment=?
                ORDER BY t.id DESC LIMIT ?`, [environment, limit]),
            db.execute(`SELECT r.id,r.customer_user_id,u.full_name AS customer_name,r.points_spent,r.reward_name_snapshot,
                r.redeemed_at,r.expires_at,v.code,v.discount_type,v.discount_value,v.min_order_amount,v.is_active,
                (v.expires_at <= NOW()) AS is_expired,
                EXISTS (SELECT 1 FROM orders o WHERE o.voucher_id=v.id AND o.custom_request_id IS NULL
                    AND (o.order_status <> 'cancelled' OR o.payment_status IN ('paid','deposit_paid')
                        OR EXISTS (SELECT 1 FROM payments p WHERE p.order_id=o.id AND p.status='paid'))) AS is_used
                FROM loyalty_redemptions r JOIN users u ON u.id=r.customer_user_id JOIN vouchers v ON v.id=r.voucher_id
                WHERE r.environment=? ORDER BY r.id DESC LIMIT ?`, [environment, limit]),
            db.execute(`SELECT environment,earning_step_amount,points_per_step,is_active,updated_by,updated_at
                FROM loyalty_settings WHERE environment=? LIMIT 1`, [environment]),
        ]);
        if (membershipEnabled) {
            const [tierCounts] = await db.execute(`SELECT tr.tier_key,COUNT(a.id) AS customer_count
                FROM loyalty_membership_tier_rules tr LEFT JOIN loyalty_accounts a ON a.environment=tr.environment
                  AND a.total_earned_points>=tr.min_points AND (tr.max_points_exclusive IS NULL OR a.total_earned_points<tr.max_points_exclusive)
                WHERE tr.environment=? GROUP BY tr.tier_key,tr.sort_order ORDER BY tr.sort_order`, [environment]);
            membership.counts = tierCounts;
            membership.rules = membership.rules.map(({ multiplier_units, ...tier }) => tier);
        }
        return res.json({ success: true, data: { environment, summary: summaryRows[0], customers,
            customer_pagination: { page, limit, total: Number(customerCount[0]?.total || 0) },
            rewards, transactions, redemptions, settings: settings[0] || null, ...(membershipEnabled ? { membership } : {}) } });
    } catch (error) {
        console.error('Loyalty admin overview failed:', /^[A-Z0-9_]{1,64}$/.test(error.code || '') ? error.code : 'UNCLASSIFIED');
        return res.status(error.status || 500).json({ success: false, code: error.code || undefined,
            message: error.status ? error.message : 'Chưa thể tải trang quản lý khách hàng thân thiết.' });
    }
};

const adminCustomerDetail = async (req, res) => {
    const environment = validEnvironment(req.query.environment) ? req.query.environment : 'demo';
    const customerId = Number(req.params.id);
    if (!Number.isSafeInteger(customerId) || customerId < 1) return res.status(400).json({ success: false, message: 'Khách hàng không hợp lệ.' });
    try {
        const [[customers], [transactions], [redemptions]] = await Promise.all([
            db.execute(`SELECT u.id,u.full_name,u.email,a.environment,a.available_points,a.total_earned_points,a.total_redeemed_points
                FROM loyalty_accounts a JOIN users u ON u.id=a.user_id WHERE a.user_id=? AND a.environment=? LIMIT 1`, [customerId, environment]),
            db.execute(`SELECT id,transaction_type,points_delta,order_id,order_code_snapshot,amount_basis,origin,created_at
                FROM loyalty_point_transactions WHERE customer_user_id=? AND environment=? ORDER BY id DESC LIMIT 100`, [customerId, environment]),
            db.execute(`SELECT r.id,r.points_spent,r.reward_name_snapshot,r.redeemed_at,r.expires_at,v.code,v.is_active,
                    (v.expires_at <= NOW()) AS is_expired,
                    EXISTS (SELECT 1 FROM orders o WHERE o.voucher_id=v.id AND o.custom_request_id IS NULL
                        AND (o.order_status <> 'cancelled' OR o.payment_status IN ('paid','deposit_paid')
                            OR EXISTS (SELECT 1 FROM payments p WHERE p.order_id=o.id AND p.status='paid'))) AS is_used
                FROM loyalty_redemptions r JOIN vouchers v ON v.id=r.voucher_id
                WHERE r.customer_user_id=? AND r.environment=? ORDER BY r.id DESC LIMIT 100`, [customerId, environment]),
        ]);
        if (!customers[0]) return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản điểm trong môi trường này.' });
        let membership = null;
        if (service.tiersEnabled()) {
            const connection = await db.getConnection();
            try {
                await service.assertTierSchemaReady(connection);
                const config = await service.readTierConfig(connection, environment);
                const tier = require('../services/loyaltyService').tierProgress(customers[0].total_earned_points, config.rules);
                const { multiplier_units: ignoredCurrentUnits, ...current } = tier.current;
                const next = tier.next && (({ multiplier_units, ...value }) => value)(tier.next);
                membership = { ...tier, current, next, total_earned_points: Number(customers[0].total_earned_points), available_points: Number(customers[0].available_points),
                    config_version: config.version };
            } finally { connection.release(); }
        }
        return res.json({ success: true, data: { customer: customers[0], transactions, redemptions, ...(membership && { membership }) } });
    } catch (error) {
        console.error('Loyalty admin customer detail failed:', /^[A-Z0-9_]{1,64}$/.test(error.code || '') ? error.code : 'UNCLASSIFIED');
        return res.status(error.status || 500).json({ success: false, code: error.code || undefined,
            message: error.status ? error.message : 'Chưa thể tải lịch sử khách hàng thân thiết.' });
    }
};

function rewardPayload(body = {}) {
    const environment = body.environment;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const rewardKey = typeof body.reward_key === 'string' ? body.reward_key.trim().toUpperCase() : '';
    const pointsCost = Number(body.points_cost);
    const discountType = body.discount_type;
    const discountValue = body.discount_value;
    const maxDiscount = body.max_discount_amount == null || body.max_discount_amount === '' ? null : body.max_discount_amount;
    const minOrder = body.min_order_amount ?? '0';
    const validity = Number(body.voucher_validity_days ?? 30);
    const active = body.is_active === true || body.is_active === 1 ? 1 : body.is_active === false || body.is_active === 0 ? 0 : null;
    if (!validEnvironment(environment) || !/^[A-Z0-9_-]{3,50}$/.test(rewardKey) || !name || name.length > 120
        || !Number.isSafeInteger(pointsCost) || pointsCost < 1 || !Number.isSafeInteger(validity) || validity < 1 || validity > 365
        || !['fixed','percent','free_shipping'].includes(discountType) || active == null) throw fail(400, 'Thông tin phần thưởng chưa hợp lệ.');
    let valueCents, maxCents = null, minCents;
    try {
        valueCents = moneyCents(discountValue ?? '0');
        if (maxDiscount != null) maxCents = moneyCents(maxDiscount);
        minCents = moneyCents(minOrder);
    } catch { throw fail(400, 'Giá trị phần thưởng chưa hợp lệ.'); }
    if (minCents < 0n || (maxCents != null && maxCents <= 0n)
        || (discountType === 'free_shipping' && valueCents !== 0n)
        || (discountType === 'fixed' && valueCents <= 0n)
        || (discountType === 'percent' && (valueCents <= 0n || valueCents > 10000n))) throw fail(400, 'Mức ưu đãi không hợp lệ.');
    return { environment, rewardKey, name, pointsCost, discountType, discountValue: (valueCents / 100n).toString() + '.' + String(valueCents % 100n).padStart(2,'0'),
        maxDiscount: maxCents == null ? null : `${maxCents / 100n}.${String(maxCents % 100n).padStart(2,'0')}`,
        minOrder: `${minCents / 100n}.${String(minCents % 100n).padStart(2,'0')}`, validity, active };
}

const saveReward = async (req, res) => {
    let connection;
    try {
        const data = rewardPayload(req.body);
        connection = await db.getConnection(); await connection.beginTransaction();
        let id = Number(req.params.id);
        if (req.method === 'POST') {
            const [created] = await connection.execute(`INSERT INTO loyalty_rewards
                (reward_key,environment,name,points_cost,discount_type,discount_value,max_discount_amount,min_order_amount,voucher_validity_days,is_active)
                VALUES (?,?,?,?,?,?,?,?,?,?)`, [data.rewardKey,data.environment,data.name,data.pointsCost,data.discountType,
                data.discountValue,data.maxDiscount,data.minOrder,data.validity,data.active]);
            id = created.insertId;
        } else {
            if (!Number.isSafeInteger(id) || id < 1) throw fail(400, 'Phần thưởng không hợp lệ.');
            const [current] = await connection.execute('SELECT id FROM loyalty_rewards WHERE id=? AND environment=? LIMIT 1 FOR UPDATE', [id,data.environment]);
            if (!current.length) throw fail(404, 'Không tìm thấy phần thưởng.');
            await connection.execute(`UPDATE loyalty_rewards SET reward_key=?,name=?,points_cost=?,discount_type=?,discount_value=?,
                max_discount_amount=?,min_order_amount=?,voucher_validity_days=?,is_active=? WHERE id=? AND environment=?`,
            [data.rewardKey,data.name,data.pointsCost,data.discountType,data.discountValue,data.maxDiscount,data.minOrder,data.validity,data.active,id,data.environment]);
        }
        await connection.commit();
        const [rows] = await db.execute('SELECT * FROM loyalty_rewards WHERE id=?', [id]);
        return res.status(req.method === 'POST' ? 201 : 200).json({ success: true, data: rows[0] });
    } catch (error) {
        if (connection) await connection.rollback().catch(() => {});
        if (!error.status) console.error('Loyalty reward save failed:', /^[A-Z0-9_]{1,64}$/.test(error.code || '') ? error.code : 'UNCLASSIFIED');
        return res.status(error.status || (error.code === 'ER_DUP_ENTRY' ? 409 : 500)).json({ success: false,
            message: error.status ? error.message : error.code === 'ER_DUP_ENTRY' ? 'Mã phần thưởng đã được sử dụng trong môi trường này.' : 'Chưa thể lưu phần thưởng.' });
    } finally { connection?.release(); }
};

const updateSettings = async (req, res) => {
    const { environment } = req.params;
    if (!validEnvironment(environment)) return res.status(400).json({ success: false, message: 'Môi trường không hợp lệ.' });
    let stepCents;
    try { stepCents = moneyCents(req.body?.earning_step_amount); } catch { return res.status(400).json({ success: false, message: 'Mốc tích điểm không hợp lệ.' }); }
    const points = Number(req.body?.points_per_step);
    const active = req.body?.is_active === true || req.body?.is_active === 1 ? 1 : req.body?.is_active === false || req.body?.is_active === 0 ? 0 : null;
    if (stepCents <= 0n || !Number.isSafeInteger(points) || points < 1 || points > 1000000 || active == null) return res.status(400).json({ success: false, message: 'Cấu hình tích điểm chưa hợp lệ.' });
    try {
        await db.execute(`UPDATE loyalty_settings SET earning_step_amount=?,points_per_step=?,is_active=?,updated_by=? WHERE environment=?`,
            [`${stepCents / 100n}.${String(stepCents % 100n).padStart(2,'0')}`,points,active,req.user.id,environment]);
        const [rows] = await db.execute('SELECT environment,earning_step_amount,points_per_step,is_active,updated_by,updated_at FROM loyalty_settings WHERE environment=?', [environment]);
        return res.json({ success: true, data: rows[0] });
    } catch (error) {
        console.error('Loyalty settings update failed:', /^[A-Z0-9_]{1,64}$/.test(error.code || '') ? error.code : 'UNCLASSIFIED');
        return res.status(500).json({ success: false, message: 'Chưa thể lưu cấu hình tích điểm.' });
    }
};

module.exports = { getMyLoyalty, redeemReward, adminOverview, adminCustomerDetail, saveReward, updateSettings };

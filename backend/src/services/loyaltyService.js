const crypto = require('crypto');
const db = require('../config/database');
const { notifyAdmins } = require('./notificationService');

const POINT_STEP = 10000n;
const fail = (status, message) => Object.assign(new Error(message), { status });
const moneyCents = (value) => {
    const text = String(value ?? '');
    if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(text)) throw fail(409, 'Số tiền không hợp lệ.');
    const [whole, fraction = ''] = text.split('.');
    return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
};
const decimal = (value) => `${value / 100n}.${String(value % 100n).padStart(2, '0')}`;
const environmentFromRuntime = (env = process.env) => env.NODE_ENV === 'production' ? 'production' : 'demo';
const calculateEarnedPoints = (basis, stepAmount = '10000.00', pointsPerStep = 1) => {
    const basisCents = typeof basis === 'bigint' ? basis : moneyCents(basis);
    const stepCents = moneyCents(stepAmount);
    const multiplier = BigInt(pointsPerStep);
    if (basisCents <= 0n || stepCents <= 0n || multiplier <= 0n) return 0;
    const points = basisCents / stepCents * multiplier;
    if (points > BigInt(Number.MAX_SAFE_INTEGER)) throw fail(409, 'Số điểm vượt giới hạn hỗ trợ.');
    return Number(points);
};
const requestFingerprint = ({ rewardId, environment }) => crypto.createHash('sha256')
    .update(JSON.stringify({ reward_id: Number(rewardId), environment }), 'utf8').digest('hex');
const safeId = (value) => Number.isSafeInteger(Number(value)) && Number(value) > 0;

function createLoyaltyService({ pool = db, env = process.env, sendAdminNotice = notifyAdmins } = {}) {
    async function awardForCompletedOrder(connection, order) {
        const netItems = moneyCents(order.subtotal) - moneyCents(order.discount_amount || '0.00');
        if (!safeId(order.user_id) || netItems < POINT_STEP) return { awarded: false, points: 0, reason: 'below_minimum' };

        const [payments] = await connection.execute(`SELECT id,amount,status,payment_stage,confirmed_by,confirmation_key
            FROM payments WHERE order_id=? ORDER BY id FOR UPDATE`, [order.id]);
        const paidCents = payments.filter((row) => row.status === 'paid')
            .reduce((sum, row) => sum + moneyCents(row.amount), 0n);
        if (paidCents < moneyCents(order.total_amount)) return { awarded: false, points: 0, reason: 'not_fully_paid' };

        let simulated = false;
        const configuredSystemId = String(env.MANUAL_TRANSFER_SIMULATION_SYSTEM_USER_ID || '');
        if (configuredSystemId && payments.some((row) => String(row.confirmed_by || '') === configuredSystemId
            && String(row.confirmation_key || '').startsWith('sim_'))) simulated = true;
        if (order.custom_request_id) {
            const [intents] = await connection.execute(`SELECT confirmation_source FROM handmade_deposit_intents
                WHERE order_id=? LIMIT 1`, [order.id]);
            if (intents[0]?.confirmation_source === 'simulation') simulated = true;
        }
        const environment = simulated ? 'demo' : environmentFromRuntime(env);
        const origin = simulated ? 'simulation' : 'paid_order';
        const [settings] = await connection.execute(`SELECT earning_step_amount,points_per_step FROM loyalty_settings
            WHERE environment=? AND is_active=1 LIMIT 1 FOR UPDATE`, [environment]);
        if (!settings[0]) return { awarded: false, points: 0, reason: 'settings_disabled' };
        const basis = netItems > 0n ? netItems : 0n;
        const points = calculateEarnedPoints(basis, settings[0].earning_step_amount, settings[0].points_per_step);
        if (!points) return { awarded: false, points: 0, reason: 'below_step' };

        await connection.execute(`INSERT INTO loyalty_accounts (user_id,environment)
            VALUES (?,?) ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)`, [order.user_id, environment]);
        const [accounts] = await connection.execute(`SELECT id FROM loyalty_accounts
            WHERE user_id=? AND environment=? LIMIT 1 FOR UPDATE`, [order.user_id, environment]);
        if (!accounts[0]) throw fail(500, 'Không thể mở tài khoản điểm.');
        const [existing] = await connection.execute(`SELECT id,points_delta FROM loyalty_point_transactions
            WHERE order_id=? AND transaction_type='earn' LIMIT 1 FOR UPDATE`, [order.id]);
        if (existing[0]) return { awarded: false, replayed: true, points: Number(existing[0].points_delta), environment };

        await connection.execute(`UPDATE loyalty_accounts SET available_points=available_points+?,
            total_earned_points=total_earned_points+? WHERE id=?`, [points, points, accounts[0].id]);
        await connection.execute(`INSERT INTO loyalty_point_transactions
            (account_id,customer_user_id,environment,transaction_type,points_delta,order_id,order_code_snapshot,
             amount_basis,earning_step_amount,points_per_step,origin,idempotency_key)
            VALUES (?,?,?,'earn',?,?,?,?,?,?,?,?)`, [accounts[0].id, order.user_id, environment, points, order.id,
            order.order_code, decimal(basis), settings[0].earning_step_amount, settings[0].points_per_step,
            origin, `order:${order.id}:complete`]);
        return { awarded: true, points, environment, origin, amountBasis: decimal(basis) };
    }

    async function redeem({ customerId, rewardId, idempotencyKey }) {
        if (!safeId(customerId) || !safeId(rewardId)) throw fail(400, 'Phần thưởng không hợp lệ.');
        if (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{20,64}$/.test(idempotencyKey)) throw fail(400, 'Yêu cầu đổi thưởng không hợp lệ. Vui lòng thử lại.');
        const environment = environmentFromRuntime(env);
        const fingerprint = requestFingerprint({ rewardId, environment });
        const connection = await pool.getConnection();
        let transaction = false;
        try {
            await connection.beginTransaction(); transaction = true;
            const [customers] = await connection.execute("SELECT id,role,status FROM users WHERE id=? LIMIT 1 FOR UPDATE", [customerId]);
            if (!customers[0] || customers[0].role !== 'customer' || customers[0].status !== 'active') throw fail(403, 'Tài khoản khách hàng hiện không thể đổi điểm.');
            const [accounts] = await connection.execute(`SELECT * FROM loyalty_accounts
                WHERE user_id=? AND environment=? LIMIT 1 FOR UPDATE`, [customerId, environment]);
            if (!accounts[0]) throw fail(409, 'Bạn chưa có đủ điểm để đổi phần thưởng này.');
            const account = accounts[0];
            const [prior] = await connection.execute(`SELECT r.*,v.code,v.discount_type,v.discount_value,v.max_discount_amount,v.min_order_amount,v.expires_at AS voucher_expires_at
                FROM loyalty_redemptions r JOIN vouchers v ON v.id=r.voucher_id
                WHERE r.account_id=? AND r.environment=? AND r.idempotency_key=? LIMIT 1 FOR UPDATE`, [account.id, environment, idempotencyKey]);
            if (prior[0]) {
                if (prior[0].request_fingerprint !== fingerprint || Number(prior[0].reward_id) !== Number(rewardId)) throw fail(409, 'Mã yêu cầu đã được dùng cho yêu cầu đổi thưởng khác.');
                await connection.commit(); transaction = false;
                return { replayed: true, redemption: prior[0] };
            }
            const [rewards] = await connection.execute(`SELECT * FROM loyalty_rewards
                WHERE id=? AND environment=? AND is_active=1 LIMIT 1 FOR UPDATE`, [rewardId, environment]);
            const reward = rewards[0];
            if (!reward) throw fail(404, 'Phần thưởng hiện không khả dụng.');
            if (Number(account.available_points) < Number(reward.points_cost)) throw fail(409, 'Số điểm hiện có chưa đủ để đổi phần thưởng này.');

            let voucherId = null;
            let voucherCode = null;
            for (let attempt = 0; attempt < 5; attempt += 1) {
                voucherCode = `LN${crypto.randomBytes(9).toString('hex').toUpperCase()}`;
                try {
                    const [created] = await connection.execute(`INSERT INTO vouchers
                        (code,discount_type,discount_value,max_discount_amount,min_order_amount,starts_at,expires_at,
                         usage_limit,is_active,customer_usage_limit,is_public,owner_user_id,issued_source,issued_environment)
                        VALUES (?,?,?,?,?,NOW(),DATE_ADD(NOW(),INTERVAL ? DAY),1,1,1,0,?,'loyalty',?)`,
                    [voucherCode, reward.discount_type, reward.discount_value, reward.max_discount_amount,
                        reward.min_order_amount, reward.voucher_validity_days, customerId, environment]);
                    voucherId = created.insertId;
                    break;
                } catch (error) { if (error.code !== 'ER_DUP_ENTRY' || attempt === 4) throw error; }
            }
            if (!voucherId) throw fail(500, 'Không thể tạo mã đổi thưởng.');
            const [inserted] = await connection.execute(`INSERT INTO loyalty_redemptions
                (account_id,customer_user_id,reward_id,voucher_id,environment,voucher_issued_source,
                 idempotency_key,request_fingerprint,points_spent,reward_key_snapshot,reward_name_snapshot,
                 discount_type_snapshot,discount_value_snapshot,max_discount_amount_snapshot,min_order_amount_snapshot,
                 expires_at)
                SELECT ?,?,?,?,?, 'loyalty',?,?,?,?,?,?,?,?,?,v.expires_at
                FROM vouchers v WHERE v.id=?`, [account.id, customerId, reward.id, voucherId, environment,
                idempotencyKey, fingerprint, reward.points_cost, reward.reward_key, reward.name, reward.discount_type,
                reward.discount_value, reward.max_discount_amount, reward.min_order_amount, voucherId]);
            if (inserted.affectedRows !== 1) throw fail(500, 'Không thể lưu lịch sử đổi thưởng.');
            const [redemptionRows] = await connection.execute(`SELECT id FROM loyalty_redemptions
                WHERE voucher_id=? LIMIT 1`, [voucherId]);
            const redemptionId = redemptionRows[0]?.id;
            if (!redemptionId) throw fail(500, 'Không thể xác minh lịch sử đổi thưởng.');
            await connection.execute(`UPDATE loyalty_accounts SET available_points=available_points-?,
                total_redeemed_points=total_redeemed_points+? WHERE id=?`, [reward.points_cost, reward.points_cost, account.id]);
            await connection.execute(`INSERT INTO loyalty_point_transactions
                (account_id,customer_user_id,environment,transaction_type,points_delta,redemption_id,origin,idempotency_key)
                VALUES (?,?,?,'redeem',?,?,'redemption',?)`, [account.id, customerId, environment,
                -Number(reward.points_cost), redemptionId, `redemption:${redemptionId}`]);
            const [result] = await connection.execute(`SELECT r.id,r.points_spent,r.reward_name_snapshot,r.redeemed_at,r.expires_at,
                v.id AS voucher_id,v.code,v.discount_type,v.discount_value,v.max_discount_amount,v.min_order_amount
                FROM loyalty_redemptions r JOIN vouchers v ON v.id=r.voucher_id WHERE r.id=?`, [redemptionId]);
            await connection.commit(); transaction = false;
            void sendAdminNotice({ type: 'loyalty_reward_redeemed', title: 'Khách hàng vừa đổi điểm',
                message: `Một khách hàng đã đổi ${Number(reward.points_cost)} điểm lấy phần thưởng.`,
                targetUrl: '/admin/customers?tab=redemptions', dedupeKey: `loyalty-redemption:${redemptionId}` });
            return { replayed: false, redemption: result[0], available_points: Number(account.available_points) - Number(reward.points_cost) };
        } catch (error) {
            if (transaction) await connection.rollback().catch(() => {});
            if (error.code === 'ER_DUP_ENTRY') throw fail(409, 'Yêu cầu đổi thưởng đã được xử lý. Tải lại số dư điểm.');
            throw error;
        } finally { connection.release(); }
    }

    return { awardForCompletedOrder, redeem, environment: () => environmentFromRuntime(env) };
}

module.exports = { POINT_STEP, moneyCents, decimal, environmentFromRuntime, calculateEarnedPoints, requestFingerprint, createLoyaltyService };

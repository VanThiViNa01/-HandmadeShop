const crypto = require('crypto');
const db = require('../config/database');
const { notifyAdmins } = require('./notificationService');

const POINT_STEP = 10000n;
const TIER_FLAG = 'LOYALTY_MEMBERSHIP_TIERS_ENABLED';
const TIER_KEYS = ['member', 'silver', 'gold', 'diamond'];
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
const tiersEnabled = (env = process.env) => env[TIER_FLAG] === '1';

function validateTierRules(rules) {
    if (!Array.isArray(rules) || rules.length !== 4) throw fail(400, 'Cần cấu hình đủ bốn hạng thành viên.');
    const normalized = rules.map((row, index) => {
        const tierKey = String(row.tier_key || '');
        const name = String(row.tier_name || '').trim();
        const min = Number(row.min_points);
        const max = row.max_points_exclusive == null || row.max_points_exclusive === '' ? null : Number(row.max_points_exclusive);
        const multiplierText = String(row.tier_multiplier ?? '');
        if (tierKey !== TIER_KEYS[index] || !name || name.length > 40 || !Number.isSafeInteger(min) || min < 0
            || (max != null && (!Number.isSafeInteger(max) || max <= min)) || !/^\d{1,4}(?:\.\d{1,4})?$/.test(multiplierText)) {
            throw fail(400, 'Cấu hình hạng thành viên chưa hợp lệ.');
        }
        const multiplier = BigInt(multiplierText.replace('.', '').padEnd((multiplierText.split('.')[0].length || 0) + 4, '0'));
        if (multiplier <= 0n) throw fail(400, 'Hệ số tích điểm phải lớn hơn 0.');
        return { tier_key: tierKey, tier_name: name, min_points: min, max_points_exclusive: max,
            tier_multiplier: `${multiplier / 10000n}.${String(multiplier % 10000n).padStart(4, '0')}`, multiplier_units: multiplier, sort_order: index + 1 };
    });
    if (normalized[0].min_points !== 0 || normalized[3].max_points_exclusive !== null) throw fail(400, 'Các mốc hạng phải bắt đầu từ 0 và hạng cao nhất không giới hạn.');
    for (let i = 1; i < normalized.length; i += 1) {
        if (normalized[i].min_points !== normalized[i - 1].max_points_exclusive
            || normalized[i].multiplier_units < normalized[i - 1].multiplier_units) {
            throw fail(400, 'Các khoảng điểm phải liền nhau và hệ số không giảm theo hạng.');
        }
    }
    return normalized;
}

function selectTier(totalEarned, rules) {
    const total = Number(totalEarned || 0);
    const list = validateTierRules(rules);
    return list.find((tier) => total >= tier.min_points && (tier.max_points_exclusive == null || total < tier.max_points_exclusive)) || null;
}

function tierProgress(totalEarned, rules) {
    const current = selectTier(totalEarned, rules);
    const list = validateTierRules(rules);
    const next = list.find((tier) => tier.min_points > Number(totalEarned || 0)) || null;
    if (!current) return null;
    const total = Number(totalEarned || 0);
    return { current, next, points_to_next: next ? Math.max(0, next.min_points - total) : 0,
        progress_percent: next ? Math.min(100, Math.max(0, ((total - current.min_points) / (next.min_points - current.min_points)) * 100)) : 100 };
}

function calculateTierImpact(earnedPointValues, currentRules, proposedRules) {
    const current = validateTierRules(currentRules);
    const proposed = validateTierRules(proposedRules);
    const impact = { upgraded: 0, downgraded: 0, unchanged: 0 };
    for (const total of earnedPointValues) {
        const oldTier = current.find(row => Number(total) >= row.min_points && (row.max_points_exclusive == null || Number(total) < row.max_points_exclusive));
        const newTier = proposed.find(row => Number(total) >= row.min_points && (row.max_points_exclusive == null || Number(total) < row.max_points_exclusive));
        const oldRank = current.findIndex(row => row.tier_key === oldTier?.tier_key);
        const newRank = proposed.findIndex(row => row.tier_key === newTier?.tier_key);
        if (oldRank === newRank) impact.unchanged += 1;
        else if (newRank > oldRank) impact.upgraded += 1;
        else impact.downgraded += 1;
    }
    return impact;
}

function calculateTierEarnedPoints(basisCents, stepAmount, basePoints, multiplier) {
    const basis = typeof basisCents === 'bigint' ? basisCents : moneyCents(basisCents);
    const stepCents = moneyCents(stepAmount);
    const base = BigInt(basePoints);
    const multiplierUnits = typeof multiplier === 'bigint' ? multiplier : BigInt(String(multiplier).replace('.', '').padEnd(5, '0'));
    if (basis <= 0n || stepCents <= 0n || base <= 0n || multiplierUnits <= 0n || basis < stepCents) return 0;
    const points = basis * base * multiplierUnits / (stepCents * 10000n);
    if (points > BigInt(Number.MAX_SAFE_INTEGER)) throw fail(409, 'Số điểm vượt giới hạn hỗ trợ.');
    return Number(points);
}

// These expectations mirror backend/migrations/prepared/013_loyalty_membership_tiers.sql.
// Keep the schema gate tied to that migration: do not enable tiered writes merely
// because similarly named constraints happen to exist somewhere in the schema.
const TIER_TABLES = [
    'loyalty_membership_configs', 'loyalty_membership_tier_rules',
    'loyalty_membership_config_history', 'loyalty_point_transactions',
    'loyalty_accounts', 'loyalty_settings', 'loyalty_rewards', 'loyalty_redemptions',
];
const TIER_REFERENCE_TABLES = ['users','orders','vouchers'];

const TIER_COLUMN_SPEC = [
    ['users','id','int',false,false,null,null,null,'ignore'],
    ['orders','id','bigint',false,false,null,null,null,'ignore'],
    ['vouchers','id','bigint',false,false,null,null,null,'ignore'],
    ['vouchers','is_public','tinyint',false,false,'0',null,null],
    ['vouchers','usage_limit','int',true,false,null,null,null],
    ['vouchers','customer_usage_limit','int',true,false,null,null,null],
    ['vouchers','owner_user_id','int',true,false,null,null,null],
    ['vouchers','issued_source',"enum('admin','loyalty')",false,false,'admin',null,null],
    ['vouchers','issued_environment',"enum('demo','production')",true,false,null,null,null],
    ['loyalty_accounts','id','bigint',false,false,null,null,null,'auto_increment'],
    ['loyalty_accounts','user_id','int',false,false,null,null,null],
    ['loyalty_accounts','environment',"enum('demo','production')",false,false,null,null,null],
    ['loyalty_accounts','available_points','bigint',false,false,'0',null,null],
    ['loyalty_accounts','total_earned_points','bigint',false,false,'0',null,null],
    ['loyalty_accounts','total_redeemed_points','bigint',false,false,'0',null,null],
    ['loyalty_accounts','created_at','datetime(3)',false,false,'current_timestamp(3)',null,null],
    ['loyalty_accounts','updated_at','datetime(3)',false,false,'current_timestamp(3)',null,null,'on_update_timestamp'],
    ['loyalty_rewards','id','bigint',false,false,null,null,null,'auto_increment'],
    ['loyalty_rewards','reward_key','varchar(50)',false,false,null,'ascii_bin','ascii'],
    ['loyalty_rewards','environment',"enum('demo','production')",false,false,null,null,null],
    ['loyalty_rewards','name','varchar(120)',false,false,null,null,null],
    ['loyalty_rewards','points_cost','bigint',false,false,null,null,null],
    ['loyalty_rewards','discount_type',"enum('percent','fixed','free_shipping')",false,false,null,null,null],
    ['loyalty_rewards','discount_value','decimal(12,2)',false,false,'0.00',null,null],
    ['loyalty_rewards','max_discount_amount','decimal(12,2)',true,false,null,null,null],
    ['loyalty_rewards','min_order_amount','decimal(12,2)',false,false,'0.00',null,null],
    ['loyalty_rewards','voucher_validity_days','int',false,false,'30',null,null],
    ['loyalty_rewards','is_active','tinyint',false,false,'1',null,null],
    ['loyalty_rewards','created_at','datetime(3)',false,false,'current_timestamp(3)',null,null],
    ['loyalty_rewards','updated_at','datetime(3)',false,false,'current_timestamp(3)',null,null,'on_update_timestamp'],
    ['loyalty_redemptions','id','bigint',false,false,null,null,null,'auto_increment'],
    ['loyalty_redemptions','account_id','bigint',false,false,null,null,null],
    ['loyalty_redemptions','customer_user_id','int',false,false,null,null,null],
    ['loyalty_redemptions','reward_id','bigint',false,false,null,null,null],
    ['loyalty_redemptions','voucher_id','bigint',false,false,null,null,null],
    ['loyalty_redemptions','environment',"enum('demo','production')",false,false,null,null,null],
    ['loyalty_redemptions','voucher_issued_source',"enum('admin','loyalty')",false,false,'loyalty',null,null],
    ['loyalty_redemptions','idempotency_key','varchar(64)',false,false,null,'ascii_bin','ascii'],
    ['loyalty_redemptions','request_fingerprint','char(64)',false,false,null,'ascii_bin','ascii'],
    ['loyalty_redemptions','points_spent','bigint',false,false,null,null,null],
    ['loyalty_redemptions','reward_key_snapshot','varchar(50)',false,false,null,'ascii_bin','ascii'],
    ['loyalty_redemptions','reward_name_snapshot','varchar(120)',false,false,null,null,null],
    ['loyalty_redemptions','discount_type_snapshot',"enum('percent','fixed','free_shipping')",false,false,null,null,null],
    ['loyalty_redemptions','discount_value_snapshot','decimal(12,2)',false,false,null,null,null],
    ['loyalty_redemptions','max_discount_amount_snapshot','decimal(12,2)',true,false,null,null,null],
    ['loyalty_redemptions','min_order_amount_snapshot','decimal(12,2)',false,false,null,null,null],
    ['loyalty_redemptions','redeemed_at','datetime(3)',false,false,'current_timestamp(3)',null,null],
    ['loyalty_redemptions','expires_at','datetime(3)',false,false,null,null,null],
    ['loyalty_settings','environment',"enum('demo','production')",false,false,null,null,null],
    ['loyalty_settings','earning_step_amount','decimal(12,2)',false,false,'10000.00',null,null],
    ['loyalty_settings','points_per_step','int',false,false,'1',null,null],
    ['loyalty_settings','is_active','tinyint',false,false,'1',null,null],
    ['loyalty_settings','updated_by','int',true,false,null,null,null],
    ['loyalty_settings','updated_at','datetime(3)',false,false,'current_timestamp(3)',null,null,'on_update_timestamp'],
    ['loyalty_point_transactions','id','bigint',false,false,null,null,null,'auto_increment'],
    ['loyalty_point_transactions','account_id','bigint',false,false,null,null,null],
    ['loyalty_point_transactions','customer_user_id','int',false,false,null,null,null],
    ['loyalty_point_transactions','environment',"enum('demo','production')",false,false,null,null,null],
    ['loyalty_point_transactions','transaction_type',"enum('earn','redeem')",false,false,null,null,null],
    ['loyalty_point_transactions','points_delta','bigint',false,false,null,null,null],
    ['loyalty_point_transactions','order_id','bigint',true,false,null,null,null],
    ['loyalty_point_transactions','order_code_snapshot','varchar(50)',true,false,null,null,null],
    ['loyalty_point_transactions','amount_basis','decimal(12,2)',true,false,null,null,null],
    ['loyalty_point_transactions','earning_step_amount','decimal(12,2)',true,false,null,null,null],
    ['loyalty_point_transactions','points_per_step','int',true,false,null,null,null],
    ['loyalty_point_transactions','origin',"enum('paid_order','simulation','redemption')",false,false,null,null,null],
    ['loyalty_point_transactions','redemption_id','bigint',true,false,null,null,null],
    ['loyalty_point_transactions','idempotency_key','varchar(100)',false,false,null,'ascii_bin','ascii'],
    ['loyalty_point_transactions','created_at','datetime(3)',false,false,'current_timestamp(3)',null,null],
    ['loyalty_point_transactions','calculation_version',"enum('legacy','tiered_v1')",false,false,'legacy',null,null],
    ['loyalty_point_transactions','membership_config_version','int unsigned',true,false,null,null,null],
    ['loyalty_point_transactions','tier_key_snapshot','varchar(16)',true,false,null,'ascii_bin','ascii'],
    ['loyalty_point_transactions','tier_multiplier_snapshot','decimal(8,4)',true,false,null,null,null],
    ['loyalty_membership_configs','environment',"enum('demo','production')",false,false,null,null,null],
    ['loyalty_membership_configs','config_version','int unsigned',false,false,'1',null,null],
    ['loyalty_membership_configs','updated_by','int',true,false,null,null,null],
    ['loyalty_membership_configs','updated_at','datetime(3)',false,false,'current_timestamp(3)',null,null,'on_update_timestamp'],
    ['loyalty_membership_tier_rules','environment',"enum('demo','production')",false,false,null,null,null],
    ['loyalty_membership_tier_rules','tier_key','varchar(16)',false,false,null,'ascii_bin','ascii'],
    ['loyalty_membership_tier_rules','tier_name','varchar(40)',false,false,null,null,null],
    ['loyalty_membership_tier_rules','min_points','bigint',false,false,null,null,null],
    ['loyalty_membership_tier_rules','max_points_exclusive','bigint',true,false,null,null,null],
    ['loyalty_membership_tier_rules','tier_multiplier','decimal(8,4)',false,false,null,null,null],
    ['loyalty_membership_tier_rules','sort_order','tinyint unsigned',false,false,null,null,null],
    ['loyalty_membership_config_history','id','bigint',false,false,null,null,null,'auto_increment'],
    ['loyalty_membership_config_history','environment',"enum('demo','production')",false,false,null,null,null],
    ['loyalty_membership_config_history','config_version','int unsigned',false,false,null,null,null],
    ['loyalty_membership_config_history','changed_by_user_id','int',true,false,null,null,null],
    ['loyalty_membership_config_history','changed_by_name_snapshot','varchar(100)',false,false,null,null,null],
    ['loyalty_membership_config_history','before_snapshot','longtext',true,false,null,'utf8mb4_bin','utf8mb4'],
    ['loyalty_membership_config_history','after_snapshot','longtext',false,false,null,'utf8mb4_bin','utf8mb4'],
    ['loyalty_membership_config_history','customers_upgraded','int unsigned',false,false,'0',null,null],
    ['loyalty_membership_config_history','customers_downgraded','int unsigned',false,false,'0',null,null],
    ['loyalty_membership_config_history','customers_unchanged','int unsigned',false,false,'0',null,null],
    ['loyalty_membership_config_history','created_at','datetime(3)',false,false,'current_timestamp(3)',null,null],
];

const TIER_CONSTRAINT_SPEC = [
    ['loyalty_accounts','PRIMARY','PRIMARY KEY'],
    ['loyalty_accounts','uq_loyalty_accounts_user_environment','UNIQUE'],
    ['loyalty_accounts','uq_loyalty_accounts_scope','UNIQUE'],
    ['loyalty_accounts','fk_loyalty_account_user','FOREIGN KEY'],
    ['loyalty_accounts','ck_loyalty_account_balances','CHECK'],
    ['vouchers','fk_vouchers_loyalty_owner','FOREIGN KEY'],
    ['vouchers','ck_vouchers_loyalty_origin','CHECK'],
    ['loyalty_rewards','PRIMARY','PRIMARY KEY'],
    ['loyalty_rewards','uq_loyalty_rewards_key_environment','UNIQUE'],
    ['loyalty_rewards','uq_loyalty_rewards_scope','UNIQUE'],
    ['loyalty_rewards','ck_loyalty_reward_values','CHECK'],
    ['loyalty_redemptions','PRIMARY','PRIMARY KEY'],
    ['loyalty_redemptions','uq_loyalty_redemptions_request','UNIQUE'],
    ['loyalty_redemptions','uq_loyalty_redemptions_voucher','UNIQUE'],
    ['loyalty_redemptions','uq_loyalty_redemptions_scope','UNIQUE'],
    ['loyalty_redemptions','fk_loyalty_reward_account','FOREIGN KEY'],
    ['loyalty_redemptions','fk_loyalty_reward_definition','FOREIGN KEY'],
    ['loyalty_redemptions','fk_loyalty_reward_voucher','FOREIGN KEY'],
    ['loyalty_redemptions','ck_loyalty_redemption_values','CHECK'],
    ['loyalty_settings','PRIMARY','PRIMARY KEY'],
    ['loyalty_settings','fk_loyalty_settings_admin','FOREIGN KEY'],
    ['loyalty_settings','ck_loyalty_settings_values','CHECK'],
    ['loyalty_membership_configs','PRIMARY','PRIMARY KEY'],
    ['loyalty_membership_configs','fk_loyalty_membership_config_updater','FOREIGN KEY'],
    ['loyalty_membership_configs','ck_loyalty_membership_config_version','CHECK'],
    ['loyalty_membership_tier_rules','PRIMARY','PRIMARY KEY'],
    ['loyalty_membership_tier_rules','uq_loyalty_membership_rules_min','UNIQUE'],
    ['loyalty_membership_tier_rules','uq_loyalty_membership_rules_order','UNIQUE'],
    ['loyalty_membership_tier_rules','fk_loyalty_membership_rules_config','FOREIGN KEY'],
    ['loyalty_membership_tier_rules','ck_loyalty_membership_rule_range','CHECK'],
    ['loyalty_membership_tier_rules','ck_loyalty_membership_rule_multiplier','CHECK'],
    ['loyalty_membership_config_history','PRIMARY','PRIMARY KEY'],
    ['loyalty_membership_config_history','uq_loyalty_membership_history_version','UNIQUE'],
    ['loyalty_membership_config_history','fk_loyalty_membership_history_config','FOREIGN KEY'],
    ['loyalty_membership_config_history','fk_loyalty_membership_history_actor','FOREIGN KEY'],
    ['loyalty_membership_config_history','ck_loyalty_membership_history_json','CHECK'],
    ['loyalty_point_transactions','PRIMARY','PRIMARY KEY'],
    ['loyalty_point_transactions','fk_loyalty_points_account','FOREIGN KEY'],
    ['loyalty_point_transactions','fk_loyalty_points_order','FOREIGN KEY'],
    ['loyalty_point_transactions','fk_loyalty_points_redemption_scope','FOREIGN KEY'],
    ['loyalty_point_transactions','uq_loyalty_point_order_type','UNIQUE'],
    ['loyalty_point_transactions','uq_loyalty_point_redemption_type','UNIQUE'],
    ['loyalty_point_transactions','uq_loyalty_point_idempotency','UNIQUE'],
    ['loyalty_point_transactions','fk_loyalty_points_membership_version','FOREIGN KEY'],
    ['loyalty_point_transactions','ck_loyalty_point_tier_snapshot','CHECK'],
];
const TIER_FORBIDDEN_CONSTRAINT_SPEC = [
    ['loyalty_point_transactions','ck_loyalty_point_transaction_values'],
];

const TIER_INDEX_SPEC = [
    ['loyalty_accounts','PRIMARY',0,['id']],
    ['loyalty_accounts','uq_loyalty_accounts_user_environment',0,['user_id','environment']],
    ['loyalty_accounts','uq_loyalty_accounts_scope',0,['id','user_id','environment']],
    ['loyalty_rewards','PRIMARY',0,['id']],
    ['loyalty_rewards','uq_loyalty_rewards_key_environment',0,['reward_key','environment']],
    ['loyalty_rewards','uq_loyalty_rewards_scope',0,['id','environment']],
    ['loyalty_rewards','idx_loyalty_rewards_active',1,['environment','is_active','points_cost']],
    ['loyalty_settings','PRIMARY',0,['environment']],
    ['vouchers','uq_vouchers_loyalty_scope',0,['id','owner_user_id','issued_environment','issued_source']],
    ['vouchers','idx_vouchers_loyalty_owner',1,['owner_user_id','issued_source','issued_environment','is_active','expires_at']],
    ['loyalty_redemptions','PRIMARY',0,['id']],
    ['loyalty_redemptions','uq_loyalty_redemptions_request',0,['account_id','environment','idempotency_key']],
    ['loyalty_redemptions','uq_loyalty_redemptions_voucher',0,['voucher_id']],
    ['loyalty_redemptions','uq_loyalty_redemptions_scope',0,['id','account_id','customer_user_id','environment']],
    ['loyalty_redemptions','idx_loyalty_redemptions_customer_time',1,['customer_user_id','environment','redeemed_at']],
    ['loyalty_point_transactions','idx_loyalty_point_account_time',1,['account_id','environment','created_at','id']],
    ['loyalty_point_transactions','idx_loyalty_point_customer_time',1,['customer_user_id','environment','created_at','id']],
    ['loyalty_membership_configs','PRIMARY',0,['environment']],
    ['loyalty_membership_configs','idx_loyalty_membership_config_updater',1,['updated_by']],
    ['loyalty_membership_tier_rules','PRIMARY',0,['environment','tier_key']],
    ['loyalty_membership_tier_rules','uq_loyalty_membership_rules_min',0,['environment','min_points']],
    ['loyalty_membership_tier_rules','uq_loyalty_membership_rules_order',0,['environment','sort_order']],
    ['loyalty_membership_tier_rules','idx_loyalty_membership_rules_env_order',1,['environment','min_points','max_points_exclusive']],
    ['loyalty_membership_config_history','PRIMARY',0,['id']],
    ['loyalty_membership_config_history','uq_loyalty_membership_history_version',0,['environment','config_version']],
    ['loyalty_membership_config_history','idx_loyalty_membership_history_actor_time',1,['changed_by_user_id','created_at']],
    ['loyalty_point_transactions','PRIMARY',0,['id']],
    ['loyalty_point_transactions','uq_loyalty_point_order_type',0,['order_id','transaction_type']],
    ['loyalty_point_transactions','uq_loyalty_point_redemption_type',0,['redemption_id','transaction_type']],
    ['loyalty_point_transactions','uq_loyalty_point_idempotency',0,['account_id','environment','idempotency_key']],
    ['loyalty_point_transactions','idx_loyalty_points_config_version',1,['environment','membership_config_version']],
];

const TIER_FOREIGN_KEY_SPEC = [
    ['vouchers','fk_vouchers_loyalty_owner',['owner_user_id'],'users',['id'],'RESTRICT','RESTRICT'],
    ['loyalty_accounts','fk_loyalty_account_user',['user_id'],'users',['id'],'RESTRICT','RESTRICT'],
    ['loyalty_redemptions','fk_loyalty_reward_account',['account_id','customer_user_id','environment'],'loyalty_accounts',['id','user_id','environment'],'RESTRICT','RESTRICT'],
    ['loyalty_redemptions','fk_loyalty_reward_definition',['reward_id','environment'],'loyalty_rewards',['id','environment'],'RESTRICT','RESTRICT'],
    ['loyalty_redemptions','fk_loyalty_reward_voucher',['voucher_id','customer_user_id','environment','voucher_issued_source'],'vouchers',['id','owner_user_id','issued_environment','issued_source'],'RESTRICT','RESTRICT'],
    ['loyalty_point_transactions','fk_loyalty_points_account',['account_id','customer_user_id','environment'],'loyalty_accounts',['id','user_id','environment'],'RESTRICT','RESTRICT'],
    ['loyalty_point_transactions','fk_loyalty_points_order',['order_id'],'orders',['id'],'RESTRICT','RESTRICT'],
    ['loyalty_point_transactions','fk_loyalty_points_redemption_scope',['redemption_id','account_id','customer_user_id','environment'],'loyalty_redemptions',['id','account_id','customer_user_id','environment'],'RESTRICT','RESTRICT'],
    ['loyalty_settings','fk_loyalty_settings_admin',['updated_by'],'users',['id'],'SET NULL','RESTRICT'],
    ['loyalty_membership_configs','fk_loyalty_membership_config_updater',['updated_by'],'users',['id'],'SET NULL','RESTRICT'],
    ['loyalty_membership_tier_rules','fk_loyalty_membership_rules_config',['environment'],'loyalty_membership_configs',['environment'],'RESTRICT','RESTRICT'],
    ['loyalty_membership_config_history','fk_loyalty_membership_history_config',['environment'],'loyalty_membership_configs',['environment'],'RESTRICT','RESTRICT'],
    ['loyalty_membership_config_history','fk_loyalty_membership_history_actor',['changed_by_user_id'],'users',['id'],'SET NULL','RESTRICT'],
    ['loyalty_point_transactions','fk_loyalty_points_membership_version',['environment','membership_config_version'],'loyalty_membership_config_history',['environment','config_version'],'RESTRICT','RESTRICT'],
];

const TIER_CHECK_SPEC = [
    ['vouchers','ck_vouchers_loyalty_origin',"((issued_source='admin' AND owner_user_id IS NULL AND issued_environment IS NULL) OR (issued_source='loyalty' AND owner_user_id IS NOT NULL AND issued_environment IS NOT NULL AND is_public=0 AND usage_limit IS NOT NULL AND usage_limit=1 AND customer_usage_limit IS NOT NULL AND customer_usage_limit=1))"],
    ['loyalty_accounts','ck_loyalty_account_balances','available_points >= 0 AND total_earned_points >= 0 AND total_redeemed_points >= 0 AND available_points + total_redeemed_points = total_earned_points'],
    ['loyalty_rewards','ck_loyalty_reward_values',"points_cost > 0 AND voucher_validity_days > 0 AND is_active IN (0,1) AND min_order_amount >= 0 AND (max_discount_amount IS NULL OR max_discount_amount > 0) AND ((discount_type='free_shipping' AND discount_value=0) OR (discount_type='percent' AND discount_value > 0 AND discount_value <= 100) OR (discount_type='fixed' AND discount_value > 0))"],
    ['loyalty_redemptions','ck_loyalty_redemption_values',"voucher_issued_source='loyalty' AND points_spent > 0 AND min_order_amount_snapshot >= 0 AND expires_at > redeemed_at AND (max_discount_amount_snapshot IS NULL OR max_discount_amount_snapshot > 0) AND ((discount_type_snapshot='free_shipping' AND discount_value_snapshot=0) OR (discount_type_snapshot='percent' AND discount_value_snapshot > 0 AND discount_value_snapshot <= 100) OR (discount_type_snapshot='fixed' AND discount_value_snapshot > 0))"],
    ['loyalty_settings','ck_loyalty_settings_values','earning_step_amount > 0 AND points_per_step > 0 AND is_active IN (0,1)'],
    ['loyalty_membership_configs','ck_loyalty_membership_config_version',
        'config_version IS NOT NULL AND config_version >= 1'],
    ['loyalty_membership_tier_rules','ck_loyalty_membership_rule_range',
        "min_points IS NOT NULL AND min_points >= 0 AND (max_points_exclusive IS NULL OR max_points_exclusive > min_points) AND sort_order BETWEEN 1 AND 4 AND tier_key IN ('member','silver','gold','diamond')"],
    ['loyalty_membership_tier_rules','ck_loyalty_membership_rule_multiplier',
        'tier_multiplier IS NOT NULL AND tier_multiplier > 0'],
    ['loyalty_membership_config_history','ck_loyalty_membership_history_json',
        'after_snapshot IS NOT NULL AND JSON_VALID(after_snapshot) = 1 AND (before_snapshot IS NULL OR JSON_VALID(before_snapshot) = 1)'],
    ['loyalty_point_transactions','ck_loyalty_point_tier_snapshot',
        "((transaction_type='earn' AND points_delta > 0 AND order_id IS NOT NULL AND order_code_snapshot IS NOT NULL AND amount_basis IS NOT NULL AND amount_basis > 0 AND earning_step_amount IS NOT NULL AND earning_step_amount > 0 AND points_per_step IS NOT NULL AND points_per_step > 0 AND redemption_id IS NULL AND origin IN ('paid_order','simulation') AND (origin <> 'simulation' OR environment='demo') AND ((calculation_version='legacy' AND membership_config_version IS NULL AND tier_key_snapshot IS NULL AND tier_multiplier_snapshot IS NULL) OR (calculation_version='tiered_v1' AND membership_config_version IS NOT NULL AND tier_key_snapshot IS NOT NULL AND tier_key_snapshot IN ('member','silver','gold','diamond') AND tier_multiplier_snapshot IS NOT NULL AND tier_multiplier_snapshot > 0))) OR (transaction_type='redeem' AND points_delta < 0 AND order_id IS NULL AND order_code_snapshot IS NULL AND amount_basis IS NULL AND earning_step_amount IS NULL AND points_per_step IS NULL AND redemption_id IS NOT NULL AND origin='redemption' AND calculation_version='legacy' AND membership_config_version IS NULL AND tier_key_snapshot IS NULL AND tier_multiplier_snapshot IS NULL))"],
];

function tokenizeCheck(expression) {
    const source = String(expression || '').replace(/`/g, '');
    const tokens = [];
    let index = 0;
    while (index < source.length) {
        if (/\s/.test(source[index])) { index += 1; continue; }
        const rest = source.slice(index);
        const string = rest.match(/^'(?:''|\\.|[^'])*'/);
        if (string) { tokens.push({ type: 'literal', value: string[0].replace(/''/g, "'").toLowerCase() }); index += string[0].length; continue; }
        const operator = rest.match(/^(?:>=|<=|<>|!=|=|>|<|\+)/);
        if (operator) { tokens.push({ type: 'operator', value: operator[0] === '!=' ? '<>' : operator[0] }); index += operator[0].length; continue; }
        const number = rest.match(/^\d+(?:\.\d+)?/);
        if (number) { tokens.push({ type: 'literal', value: number[0] }); index += number[0].length; continue; }
        const word = rest.match(/^[A-Za-z_$][A-Za-z0-9_$]*/);
        if (word) { tokens.push({ type: 'word', value: word[0].toLowerCase() }); index += word[0].length; continue; }
        if ('(),.'.includes(source[index])) { tokens.push({ type: source[index], value: source[index] }); index += 1; continue; }
        throw new Error(`Unsupported CHECK token near character ${index}`);
    }
    return tokens;
}

function canonicalCheck(expression) {
    const tokens = tokenizeCheck(expression);
    let cursor = 0;
    const peek = value => tokens[cursor]?.value === value;
    const take = value => {
        if (!peek(value)) throw new Error(`Expected ${value || 'token'} in CHECK expression`);
        return tokens[cursor++];
    };
    const group = (operator, args) => {
        const flat = args.flatMap(arg => arg[0] === operator ? arg.slice(1) : [arg]);
        flat.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
        return [operator, ...flat];
    };
    const primary = () => {
        if (peek('(')) { take('('); const value = parseOr(); take(')'); return value; }
        const token = tokens[cursor++];
        if (!token || !['word','literal'].includes(token.type)) throw new Error('Expected CHECK value');
        if (token.type === 'literal') {
            if (/^\d/.test(token.value)) {
                const [whole, fraction = ''] = token.value.split('.');
                return ['number', `${whole}${fraction ? `.${fraction.replace(/0+$/, '')}` : ''}`.replace(/\.$/, '')];
            }
            return ['literal', token.value];
        }
        if (peek('(')) {
            take('('); const args = [];
            if (!peek(')')) { do { args.push(parseOr()); if (!peek(',')) break; take(','); } while (true); }
            take(')'); return ['call', token.value, ...args];
        }
        return ['identifier', token.value];
    };
    const value = () => {
        let result=primary();
        while(peek('+')) { take('+'); result=['+',result,primary()]; }
        return result;
    };
    const predicate = () => {
        const left = value();
        if (peek('is')) {
            take('is'); const negative = peek('not'); if (negative) take('not'); take('null');
            return [negative ? 'is-not-null' : 'is-null', left];
        }
        if (peek('not') && (tokens[cursor + 1]?.value === 'in' || tokens[cursor + 1]?.value === 'between')) take('not');
        const negative = tokens[cursor - 1]?.value === 'not';
        if (peek('in')) {
            take('in'); take('('); const values = [];
            if (!peek(')')) { do { values.push(value()); if (!peek(',')) break; take(','); } while (true); }
            take(')'); return group(negative ? 'and' : 'or', values.map(value => [negative ? '<>' : '=', left, value]));
        }
        if (peek('between')) {
            take('between'); const low = primary(); take('and'); const high = primary();
            const bounded = group('and', [['>=', left, low], ['<=', left, high]]);
            return negative ? ['not', bounded] : bounded;
        }
        const op = tokens[cursor]?.type === 'operator' ? tokens[cursor++].value : null;
        if (op) {
            const right = value();
            if (op === '=') return ['=', ...[left, right].sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))];
            return [op, left, right];
        }
        if (negative) throw new Error('Unexpected NOT in CHECK expression');
        return left;
    };
    const parseAnd = () => { const values = [predicate()]; while (peek('and')) { take('and'); values.push(predicate()); } return values.length === 1 ? values[0] : group('and', values); };
    const parseOr = () => { const values = [parseAnd()]; while (peek('or')) { take('or'); values.push(parseAnd()); } return values.length === 1 ? values[0] : group('or', values); };
    const result = parseOr();
    if (cursor !== tokens.length) throw new Error('Unexpected trailing CHECK tokens');
    return JSON.stringify(result);
}

function normalizeColumnType(type) {
    return String(type || '').toLowerCase().replace(/\b(int|bigint|tinyint|smallint|mediumint)\(\d+\)/g, '$1').replace(/\s+/g, ' ').trim();
}

function normalizeDefault(value) {
    if (value == null) return null;
    let text = String(value).trim().toLowerCase();
    if (text === 'null') return null;
    if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) {
        text = text.slice(1, -1).replace(/''/g, "'");
    }
    text = text.replace(/^current_timestamp$/, 'current_timestamp(0)');
    if (/^\d+(?:\.\d+)?$/.test(text)) return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
    return text.replace(/\s+/g, '');
}

function validateTierSchemaMetadata({ tables, columns, constraints, indexes, foreignKeys, checks }) {
    const issues = [];
    const tableMap = new Map((tables || []).map(row => [row.TABLE_NAME, row]));
    for (const name of TIER_TABLES) {
        if (!tableMap.has(name)) issues.push(`thiếu bảng ${name}`);
        else if (String(tableMap.get(name).ENGINE).toLowerCase() !== 'innodb') issues.push(`${name} phải dùng InnoDB`);
        else if (tableMap.get(name).TABLE_COLLATION && String(tableMap.get(name).TABLE_COLLATION).toLowerCase() !== 'utf8mb4_uca1400_ai_ci') {
            issues.push(`${name} sai collation bảng (cần utf8mb4_uca1400_ai_ci)`);
        }
    }
    for (const name of TIER_REFERENCE_TABLES) {
        if (!tableMap.has(name)) issues.push(`thiếu bảng tham chiếu ${name}`);
        else if (String(tableMap.get(name).ENGINE).toLowerCase() !== 'innodb') issues.push(`bảng tham chiếu ${name} phải dùng InnoDB`);
    }
    const columnMap = new Map((columns || []).map(row => [`${row.TABLE_NAME}.${row.COLUMN_NAME}`, row]));
    for (const [table, column, type, nullable, unsigned, defaultValue, collation, charset, extra] of TIER_COLUMN_SPEC) {
        const key = `${table}.${column}`; const actual = columnMap.get(key);
        if (!actual) { issues.push(`thiếu cột ${key}`); continue; }
        const actualType = normalizeColumnType(actual.COLUMN_TYPE);
        const expectedType = normalizeColumnType(`${type}${unsigned && !type.includes('unsigned') ? ' unsigned' : ''}`);
        if (actualType !== expectedType) issues.push(`${key} sai kiểu/signedness (cần ${expectedType}, nhận ${actualType})`);
        if ((actual.IS_NULLABLE === 'YES') !== nullable) issues.push(`${key} sai NULL/NOT NULL`);
        if (normalizeDefault(actual.COLUMN_DEFAULT) !== normalizeDefault(defaultValue)) issues.push(`${key} sai DEFAULT`);
        if (collation && String(actual.COLLATION_NAME || '').toLowerCase() !== collation) issues.push(`${key} sai collation`);
        if (charset && String(actual.CHARACTER_SET_NAME || '').toLowerCase() !== charset) issues.push(`${key} sai character set`);
        if (extra !== 'ignore') {
            const expectedExtra = extra || '';
            const actualExtra=String(actual.EXTRA||'').toLowerCase();
            if (expectedExtra === 'auto_increment' && !actualExtra.includes('auto_increment')) issues.push(`${key} sai thuộc tính AUTO_INCREMENT`);
            if (expectedExtra === 'on_update_timestamp' && !/on update current_timestamp\(3\)/.test(actualExtra)) issues.push(`${key} sai thuộc tính ON UPDATE`);
            if (!expectedExtra && actualExtra.includes('auto_increment')) issues.push(`${key} có AUTO_INCREMENT ngoài migration`);
        }
    }
    const constraintMap = new Map((constraints || []).map(row => [`${row.TABLE_NAME}.${row.CONSTRAINT_NAME}`, row]));
    for (const [table, name, type] of TIER_CONSTRAINT_SPEC) {
        const key = `${table}.${name}`; const actual = constraintMap.get(key);
        if (!actual) {
            const elsewhere = (constraints || []).find(row => row.CONSTRAINT_NAME === name);
            issues.push(elsewhere ? `constraint ${name} nằm ở ${elsewhere.TABLE_NAME}, cần ở ${table}` : `thiếu constraint ${name} trên ${table}`);
        } else if (String(actual.CONSTRAINT_TYPE).toUpperCase() !== type) issues.push(`constraint ${name} trên ${table} sai loại`);
    }
    for (const [table,name] of TIER_FORBIDDEN_CONSTRAINT_SPEC) {
        if ((constraints || []).some(row => row.TABLE_NAME === table && row.CONSTRAINT_NAME === name)) {
            issues.push(`constraint cũ ${name} vẫn tồn tại trên ${table}; migration 013 chưa hoàn tất`);
        }
    }
    const indexMap = new Map();
    for (const row of indexes || []) {
        const key = `${row.TABLE_NAME}.${row.INDEX_NAME}`;
        if (!indexMap.has(key)) indexMap.set(key, []);
        indexMap.get(key).push(row);
    }
    for (const [table, name, nonUnique, expectedColumns] of TIER_INDEX_SPEC) {
        const key = `${table}.${name}`; const rows = (indexMap.get(key) || []).sort((a,b)=>Number(a.SEQ_IN_INDEX)-Number(b.SEQ_IN_INDEX));
        const actualColumns = rows.map(row => row.COLUMN_NAME);
        if (!rows.length) {
            const elsewhere=(indexes||[]).find(row=>row.INDEX_NAME===name);
            issues.push(elsewhere?`index ${name} nằm ở ${elsewhere.TABLE_NAME}, cần ở ${table}`:`thiếu index ${name} trên ${table}`); continue;
        }
        if (rows.some(row => Number(row.NON_UNIQUE) !== nonUnique) || JSON.stringify(actualColumns) !== JSON.stringify(expectedColumns)) {
            issues.push(`index ${name} trên ${table} sai tính unique hoặc thứ tự cột (cần ${expectedColumns.join(', ')})`);
        }
    }
    const fkMap = new Map();
    for (const row of foreignKeys || []) {
        const key = `${row.TABLE_NAME}.${row.CONSTRAINT_NAME}`;
        if (!fkMap.has(key)) fkMap.set(key, []);
        fkMap.get(key).push(row);
    }
    for (const [table,name,sourceColumns,targetTable,targetColumns,onDelete,onUpdate] of TIER_FOREIGN_KEY_SPEC) {
        const rows=(fkMap.get(`${table}.${name}`)||[]).sort((a,b)=>Number(a.ORDINAL_POSITION)-Number(b.ORDINAL_POSITION));
        const actualSource=rows.map(row=>row.COLUMN_NAME), actualTarget=rows.map(row=>row.REFERENCED_COLUMN_NAME);
        if (!rows.length) {
            const elsewhere=(foreignKeys||[]).find(row=>row.CONSTRAINT_NAME===name);
            issues.push(elsewhere?`foreign key ${name} nằm ở ${elsewhere.TABLE_NAME}, cần ở ${table}`:`thiếu foreign key ${name} trên ${table}`); continue;
        }
        if (JSON.stringify(actualSource)!==JSON.stringify(sourceColumns)
            || rows.some(row=>row.REFERENCED_TABLE_NAME!==targetTable)
            || JSON.stringify(actualTarget)!==JSON.stringify(targetColumns)) issues.push(`foreign key ${name} sai cột nguồn/đích`);
        if (String(rows[0].DELETE_RULE).toUpperCase()!==onDelete || String(rows[0].UPDATE_RULE).toUpperCase()!==onUpdate) {
            issues.push(`foreign key ${name} sai ON DELETE/ON UPDATE`);
        }
    }
    const checkMap=new Map((checks||[]).map(row=>[`${row.TABLE_NAME}.${row.CONSTRAINT_NAME}`,row]));
    for(const [table,name,expectedExpression] of TIER_CHECK_SPEC){
        const actual=checkMap.get(`${table}.${name}`);
        if(!actual){
            const elsewhere=(checks||[]).find(row=>row.CONSTRAINT_NAME===name);
            issues.push(elsewhere?`CHECK ${name} nằm ở ${elsewhere.TABLE_NAME}, cần ở ${table}`:`thiếu CHECK ${name} trên ${table}`);continue;
        }
        try { if(canonicalCheck(actual.CHECK_CLAUSE)!==canonicalCheck(expectedExpression)) issues.push(`CHECK ${name} trên ${table} không còn đúng ý nghĩa migration 013`); }
        catch { issues.push(`không phân tích được CHECK ${name} trên ${table}`); }
    }
    return issues;
}

async function assertTierSchemaReady(connection) {
    const tableNames = [...new Set([...TIER_TABLES, ...TIER_REFERENCE_TABLES])].map(name => `'${name}'`).join(',');
    const constraintNames = TIER_CONSTRAINT_SPEC.map(([,name]) => `'${name}'`).join(',');
    const allConstraintNames = [...new Set([...TIER_CONSTRAINT_SPEC.map(([,name]) => name), ...TIER_FORBIDDEN_CONSTRAINT_SPEC.map(([,name]) => name)])]
        .map(name => `'${name}'`).join(',');
    const [tables] = await connection.execute(`SELECT TABLE_NAME,ENGINE,TABLE_COLLATION FROM information_schema.TABLES
        WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (${tableNames})`);
    const [columns] = await connection.execute(`SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA,CHARACTER_SET_NAME,COLLATION_NAME
        FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()
          AND (TABLE_NAME IN (${tableNames}) OR (TABLE_NAME='users' AND COLUMN_NAME='id')
            OR (TABLE_NAME='orders' AND COLUMN_NAME='id')
            OR (TABLE_NAME='vouchers' AND COLUMN_NAME IN ('id','owner_user_id','issued_source','issued_environment')))`);
    // Search schema-wide by expected names as well: a same-named object on the
    // wrong table must be reported as misplaced, not treated as absent/ready.
    const [constraints] = await connection.execute(`SELECT TABLE_NAME,CONSTRAINT_NAME,CONSTRAINT_TYPE FROM information_schema.TABLE_CONSTRAINTS
        WHERE CONSTRAINT_SCHEMA=DATABASE() AND CONSTRAINT_NAME IN (${allConstraintNames})`);
    const [indexes] = await connection.execute(`SELECT TABLE_NAME,INDEX_NAME,NON_UNIQUE,SEQ_IN_INDEX,COLUMN_NAME
        FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE()
          AND INDEX_NAME IN (${TIER_INDEX_SPEC.map(([,name]) => `'${name}'`).join(',')})`);
    const [foreignKeys] = await connection.execute(`SELECT k.TABLE_NAME,k.CONSTRAINT_NAME,k.COLUMN_NAME,k.REFERENCED_TABLE_NAME,
        k.REFERENCED_COLUMN_NAME,k.ORDINAL_POSITION,r.DELETE_RULE,r.UPDATE_RULE
        FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r
          ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND r.TABLE_NAME=k.TABLE_NAME AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME
        WHERE k.CONSTRAINT_SCHEMA=DATABASE() AND k.CONSTRAINT_NAME IN (${allConstraintNames}) AND k.REFERENCED_TABLE_NAME IS NOT NULL`);
    const [checks] = await connection.execute(`SELECT tc.TABLE_NAME,tc.CONSTRAINT_NAME,cc.CHECK_CLAUSE
        FROM information_schema.TABLE_CONSTRAINTS tc JOIN information_schema.CHECK_CONSTRAINTS cc
          ON cc.CONSTRAINT_SCHEMA=tc.CONSTRAINT_SCHEMA AND cc.CONSTRAINT_NAME=tc.CONSTRAINT_NAME
        WHERE tc.CONSTRAINT_SCHEMA=DATABASE() AND tc.CONSTRAINT_TYPE='CHECK' AND tc.CONSTRAINT_NAME IN (${allConstraintNames})`);
    const issues=validateTierSchemaMetadata({tables,columns,constraints,indexes,foreignKeys,checks});
    if(issues.length) throw Object.assign(fail(503,`Schema phân hạng chưa sẵn sàng: ${issues.slice(0,8).join('; ')}.`),
        {code:'MEMBERSHIP_TIER_SCHEMA_NOT_READY',details:issues});
    for(const environment of ['demo','production']){
        try { await readTierConfig(connection,environment); }
        catch(error){
            throw Object.assign(fail(503,`Cấu hình phân hạng ${environment} thiếu hoặc không hợp lệ: ${error.message}`),
                {code:'MEMBERSHIP_TIER_CONFIG_INVALID',details:[environment,error.code||'INVALID_CONFIG']});
        }
    }
}

async function readTierConfig(connection, environment, { lock = false } = {}) {
    const [configs] = await connection.execute(`SELECT config_version FROM loyalty_membership_configs WHERE environment=? LIMIT 1${lock ? ' FOR UPDATE' : ''}`, [environment]);
    const [rows] = await connection.execute(`SELECT tier_key,tier_name,min_points,max_points_exclusive,tier_multiplier,sort_order
        FROM loyalty_membership_tier_rules WHERE environment=? ORDER BY sort_order`, [environment]);
    if (!configs[0]) throw Object.assign(fail(503, 'Cấu hình hạng thành viên chưa được khởi tạo.'), { code: 'MEMBERSHIP_TIER_CONFIG_MISSING' });
    const version = Number(configs[0].config_version);
    if (!Number.isSafeInteger(version) || version < 1) throw Object.assign(fail(503, 'Phiên bản cấu hình hạng không hợp lệ.'), { code: 'MEMBERSHIP_TIER_CONFIG_VERSION_INVALID' });
    if (rows.length !== 4 || rows.some((row, index) => Number(row.sort_order) !== index + 1)) {
        throw Object.assign(fail(503, 'Cấu hình hạng phải có đủ bốn quy tắc theo thứ tự.'), { code: 'MEMBERSHIP_TIER_RULES_INVALID' });
    }
    const [history] = await connection.execute(`SELECT id FROM loyalty_membership_config_history
        WHERE environment=? AND config_version=? LIMIT 1`, [environment, configs[0].config_version]);
    if (!history[0]) throw Object.assign(fail(503, 'Lịch sử phiên bản cấu hình hạng chưa đầy đủ.'), { code: 'MEMBERSHIP_TIER_CONFIG_HISTORY_MISSING' });
    return { version, rules: validateTierRules(rows) };
}

function createLoyaltyService({ pool = db, env = process.env, sendAdminNotice = notifyAdmins } = {}) {
    async function awardForCompletedOrder(connection, order) {
        const netItems = moneyCents(order.subtotal) - moneyCents(order.discount_amount || '0.00');
        const enabled = tiersEnabled(env);
        if (!safeId(order.user_id) || (!enabled && netItems < POINT_STEP)) return { awarded: false, points: 0, reason: 'below_minimum' };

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
        if (enabled) await assertTierSchemaReady(connection);
        const [settings] = await connection.execute(`SELECT earning_step_amount,points_per_step FROM loyalty_settings
            WHERE environment=? AND is_active=1 LIMIT 1 FOR UPDATE`, [environment]);
        if (!settings[0]) return { awarded: false, points: 0, reason: 'settings_disabled' };
        const basis = netItems > 0n ? netItems : 0n;
        if (enabled && basis < moneyCents(settings[0].earning_step_amount)) return { awarded: false, points: 0, reason: 'below_step' };
        const tierConfig = enabled ? await readTierConfig(connection, environment, { lock: true }) : null;
        const legacyPoints = enabled ? null : calculateEarnedPoints(basis, settings[0].earning_step_amount, settings[0].points_per_step);
        if (!enabled && !legacyPoints) return { awarded: false, points: 0, reason: 'below_step' };

        await connection.execute(`INSERT INTO loyalty_accounts (user_id,environment)
            VALUES (?,?) ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)`, [order.user_id, environment]);
        const [accounts] = await connection.execute(`SELECT id${enabled ? ',total_earned_points' : ''} FROM loyalty_accounts
            WHERE user_id=? AND environment=? LIMIT 1 FOR UPDATE`, [order.user_id, environment]);
        if (!accounts[0]) throw fail(500, 'Không thể mở tài khoản điểm.');
        const [existing] = await connection.execute(`SELECT id,points_delta FROM loyalty_point_transactions
            WHERE order_id=? AND transaction_type='earn' LIMIT 1 FOR UPDATE`, [order.id]);
        if (existing[0]) return { awarded: false, replayed: true, points: Number(existing[0].points_delta), environment };

        const tierState = enabled ? tierProgress(accounts[0].total_earned_points, tierConfig.rules) : null;
        const points = enabled
            ? calculateTierEarnedPoints(basis, settings[0].earning_step_amount, settings[0].points_per_step, tierState.current.multiplier_units)
            : legacyPoints;
        if (!points) return { awarded: false, points: 0, reason: 'below_step' };

        await connection.execute(`UPDATE loyalty_accounts SET available_points=available_points+?,
            total_earned_points=total_earned_points+? WHERE id=?`, [points, points, accounts[0].id]);
        if (enabled) {
            await connection.execute(`INSERT INTO loyalty_point_transactions
             (account_id,customer_user_id,environment,transaction_type,points_delta,order_id,order_code_snapshot,
              amount_basis,earning_step_amount,points_per_step,calculation_version,membership_config_version,
              tier_key_snapshot,tier_multiplier_snapshot,origin,idempotency_key)
             VALUES (?,?,?,'earn',?,?,?,?,?,?,'tiered_v1',?,?,?,?,?)`, [accounts[0].id, order.user_id, environment, points, order.id,
                order.order_code, decimal(basis), settings[0].earning_step_amount, settings[0].points_per_step,
                tierConfig.version, tierState.current.tier_key, tierState.current.tier_multiplier, origin, `order:${order.id}:complete`]);
        } else await connection.execute(`INSERT INTO loyalty_point_transactions
            (account_id,customer_user_id,environment,transaction_type,points_delta,order_id,order_code_snapshot,
             amount_basis,earning_step_amount,points_per_step,origin,idempotency_key)
            VALUES (?,?,?,'earn',?,?,?,?,?,?,?,?)`, [accounts[0].id, order.user_id, environment, points, order.id,
            order.order_code, decimal(basis), settings[0].earning_step_amount, settings[0].points_per_step,
            origin, `order:${order.id}:complete`]);
        return { awarded: true, points, environment, origin, amountBasis: decimal(basis), ...(tierState && { tier: tierState.current.tier_key, tierMultiplier: tierState.current.tier_multiplier }) };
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

    return { awardForCompletedOrder, redeem, environment: () => environmentFromRuntime(env), tiersEnabled: () => tiersEnabled(env), assertTierSchemaReady, readTierConfig };
}

module.exports = { POINT_STEP, moneyCents, decimal, environmentFromRuntime, calculateEarnedPoints, calculateTierEarnedPoints,
    validateTierRules, selectTier, tierProgress, calculateTierImpact, tiersEnabled, assertTierSchemaReady, requestFingerprint,
    validateTierSchemaMetadata, canonicalCheck, TIER_TABLES, TIER_REFERENCE_TABLES, TIER_COLUMN_SPEC, TIER_CONSTRAINT_SPEC,
    TIER_INDEX_SPEC, TIER_FOREIGN_KEY_SPEC, TIER_CHECK_SPEC, createLoyaltyService };

const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateEarnedPoints, calculateTierEarnedPoints, validateTierRules, selectTier, tierProgress, calculateTierImpact,
    environmentFromRuntime, createLoyaltyService, validateTierSchemaMetadata, canonicalCheck, TIER_TABLES, TIER_REFERENCE_TABLES,
    TIER_COLUMN_SPEC, TIER_CONSTRAINT_SPEC, TIER_INDEX_SPEC, TIER_FOREIGN_KEY_SPEC, TIER_CHECK_SPEC } = require('../src/services/loyaltyService');
const { requireLoyaltyVoucherOwner } = require('../src/services/voucherService');

function validTierMetadata() {
    return {
        tables: [...TIER_TABLES,...TIER_REFERENCE_TABLES].map(TABLE_NAME => ({ TABLE_NAME, ENGINE: 'InnoDB', TABLE_COLLATION:'utf8mb4_uca1400_ai_ci' })),
        columns: TIER_COLUMN_SPEC.map(([TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,nullable,unsigned,defaultValue,COLLATION_NAME,CHARACTER_SET_NAME,extra]) => ({
            TABLE_NAME,COLUMN_NAME,COLUMN_TYPE:`${COLUMN_TYPE}${unsigned?' unsigned':''}`,IS_NULLABLE:nullable?'YES':'NO',
            COLUMN_DEFAULT:defaultValue,EXTRA:extra==='auto_increment'?'auto_increment':extra==='on_update_timestamp'?'on update current_timestamp(3)':'',COLLATION_NAME,CHARACTER_SET_NAME,
        })),
        constraints: TIER_CONSTRAINT_SPEC.map(([TABLE_NAME,CONSTRAINT_NAME,CONSTRAINT_TYPE])=>({TABLE_NAME,CONSTRAINT_NAME,CONSTRAINT_TYPE})),
        indexes: TIER_INDEX_SPEC.flatMap(([TABLE_NAME,INDEX_NAME,NON_UNIQUE,COLUMNS])=>COLUMNS.map((COLUMN_NAME,index)=>({TABLE_NAME,INDEX_NAME,NON_UNIQUE,SEQ_IN_INDEX:index+1,COLUMN_NAME}))),
        foreignKeys: TIER_FOREIGN_KEY_SPEC.flatMap(([TABLE_NAME,CONSTRAINT_NAME,COLUMNS,REFERENCED_TABLE_NAME,TARGETS,DELETE_RULE,UPDATE_RULE])=>COLUMNS.map((COLUMN_NAME,index)=>({
            TABLE_NAME,CONSTRAINT_NAME,COLUMN_NAME,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME:TARGETS[index],ORDINAL_POSITION:index+1,DELETE_RULE,UPDATE_RULE,
        }))),
        checks: TIER_CHECK_SPEC.map(([TABLE_NAME,CONSTRAINT_NAME,CHECK_CLAUSE])=>({TABLE_NAME,CONSTRAINT_NAME,CHECK_CLAUSE})),
    };
}

function metadataRows(sql, fixture=validTierMetadata()) {
    if(sql.includes('information_schema.TABLES')) return fixture.tables;
    if(sql.includes('information_schema.COLUMNS')) return fixture.columns;
    if(sql.includes('information_schema.CHECK_CONSTRAINTS')) return fixture.checks;
    if(sql.includes('information_schema.TABLE_CONSTRAINTS')) return fixture.constraints;
    if(sql.includes('information_schema.STATISTICS')) return fixture.indexes;
    if(sql.includes('information_schema.KEY_COLUMN_USAGE')) return fixture.foreignKeys;
    return null;
}

test('earn calculation floors eligible merchandise subtotal and excludes shipping', () => {
    assert.equal(calculateEarnedPoints('9999.99'), 0);
    assert.equal(calculateEarnedPoints('10000.00'), 1);
    assert.equal(calculateEarnedPoints('30999.99'), 3);
    assert.equal(calculateEarnedPoints('20000.00', '10000.00', 2), 4);
});

test('environment is resolved from backend runtime only', () => {
    assert.equal(environmentFromRuntime({ NODE_ENV: 'production' }), 'production');
    assert.equal(environmentFromRuntime({ NODE_ENV: 'development', LOYALTY_ENVIRONMENT: 'production' }), 'demo');
    assert.equal(environmentFromRuntime({}), 'demo');
});

test('completion award is transactional/idempotent at the locked order boundary', async () => {
    const ledger = new Map();
    let accountAvailable = 0;
    let accountTotal = 0;
    const calls = [];
    const connection = { execute: async (sql, params) => {
        calls.push(sql);
        if (sql.includes('FROM payments WHERE order_id=?')) return [[{ id: 10, amount: '100000.00', status: 'paid', confirmed_by: null, confirmation_key: null }]];
        if (sql.includes('FROM loyalty_settings')) return [[{ earning_step_amount: '10000.00', points_per_step: 1 }]];
        if (sql.includes('INSERT INTO loyalty_accounts')) return [{ affectedRows: 1 }];
        if (sql.includes('SELECT id FROM loyalty_accounts')) return [[{ id: 7 }]];
        if (sql.includes("transaction_type='earn'")) return [ledger.has(params[0]) ? [{ id: 30, points_delta: ledger.get(params[0]) }] : []];
        if (sql.includes('UPDATE loyalty_accounts SET available_points')) { accountAvailable += params[0]; accountTotal += params[1]; return [{ affectedRows: 1 }]; }
        if (sql.includes('INSERT INTO loyalty_point_transactions')) { ledger.set(params[4], params[3]); return [{ insertId: 30, affectedRows: 1 }]; }
        throw new Error(`Unexpected SQL in loyalty mock: ${sql}`);
    } };
    const service = createLoyaltyService({ pool: {}, env: { NODE_ENV: 'development' } });
    const order = { id: 41, user_id: 9, order_code: 'DH000041', custom_request_id: null,
        subtotal: '109000.00', discount_amount: '9000.00', total_amount: '100000.00' };
    const first = await service.awardForCompletedOrder(connection, order);
    const second = await service.awardForCompletedOrder(connection, order);
    assert.equal(first.awarded, true);
    assert.equal(first.points, 10);
    assert.equal(first.environment, 'demo');
    assert.equal(second.replayed, true);
    assert.equal(accountAvailable, 10);
    assert.equal(accountTotal, 10);
    assert.equal(calls.filter(sql => sql.includes('INSERT INTO loyalty_point_transactions')).length, 1);
    assert.equal(calls.some(sql=>sql.includes('information_schema')),false,'feature flag off must not inspect 013 schema');
});

test('simulation source forces Handmade award into demo environment', async () => {
    const seen = [];
    const connection = { execute: async (sql) => {
        if (sql.includes('FROM payments WHERE order_id=?')) return [[{ id: 1, amount: '100000.00', status: 'paid', confirmed_by: 32, confirmation_key: 'sim_confirm_abc' }]];
        if (sql.includes('FROM handmade_deposit_intents')) return [[{ confirmation_source: 'simulation' }]];
        if (sql.includes('FROM loyalty_settings')) { seen.push(sql); return [[{ earning_step_amount: '10000.00', points_per_step: 1 }]]; }
        if (sql.includes('INSERT INTO loyalty_accounts')) return [{ affectedRows: 1 }];
        if (sql.includes('SELECT id FROM loyalty_accounts')) return [[{ id: 7 }]];
        if (sql.includes("transaction_type='earn'")) return [[]];
        if (sql.includes('UPDATE loyalty_accounts')) return [{ affectedRows: 1 }];
        if (sql.includes('INSERT INTO loyalty_point_transactions')) { assert.equal(sql.includes("'simulation'"), false); assert.equal(sql.includes('origin'), true); assert.equal(sql.includes('confirmation_key'), false); return [{ affectedRows: 1 }]; }
        throw new Error(`Unexpected SQL in loyalty mock: ${sql}`);
    } };
    const service = createLoyaltyService({ pool: {}, env: { NODE_ENV: 'production', MANUAL_TRANSFER_SIMULATION_SYSTEM_USER_ID: '32' } });
    const result = await service.awardForCompletedOrder(connection, { id: 50,user_id: 9,order_code:'DH000050',custom_request_id:3,
        subtotal:'100000.00',discount_amount:'0.00',total_amount:'100000.00' });
    assert.equal(result.environment, 'demo');
    assert.equal(result.origin, 'simulation');
    assert.equal(seen.length, 1);
});

test('loyalty voucher is owner and environment scoped while admin vouchers stay shared', () => {
    assert.doesNotThrow(() => requireLoyaltyVoucherOwner({ issued_source: 'admin' }, 5, 'demo', true));
    assert.doesNotThrow(() => requireLoyaltyVoucherOwner({ issued_source: 'loyalty', owner_user_id: 5, issued_environment: 'demo' }, 5, 'demo', true));
    assert.throws(() => requireLoyaltyVoucherOwner({ issued_source: 'loyalty', owner_user_id: 6, issued_environment: 'demo' }, 5, 'demo', true), { status: 400 });
    assert.throws(() => requireLoyaltyVoucherOwner({ issued_source: 'loyalty', owner_user_id: 5, issued_environment: 'production' }, 5, 'production', true), { status: 400 });
});

test('redemption debits points and issues scoped voucher inside one transaction', async () => {
    const calls = [];
    let committed = false, rolledBack = false, voucherInsertParams;
    const connection = {
        beginTransaction: async () => {}, commit: async () => { committed = true }, rollback: async () => { rolledBack = true }, release: () => {},
        execute: async (sql, params) => {
            calls.push(sql);
            if (sql.includes('FROM users WHERE id=?')) return [[{ id: 9, role: 'customer', status: 'active' }]];
            if (sql.includes('FROM loyalty_accounts')) return [[{ id: 7, user_id: 9, environment: 'demo', available_points: 80 }]];
            if (sql.includes('FROM loyalty_redemptions r JOIN vouchers v')) return [[]];
            if (sql.includes('FROM loyalty_rewards')) return [[{ id: 3, reward_key: 'FIXED_50', name: 'Giảm 10.000đ', points_cost: 50,
                discount_type: 'fixed', discount_value: '10000.00', max_discount_amount: null, min_order_amount: '100000.00', voucher_validity_days: 30 }]];
            if (sql.includes('INSERT INTO vouchers')) { voucherInsertParams = params; return [{ insertId: 100 }]; }
            if (sql.includes('INSERT INTO loyalty_redemptions')) return [{ affectedRows: 1 }];
            if (sql.includes('SELECT id FROM loyalty_redemptions')) return [[{ id: 20 }]];
            if (sql.includes('UPDATE loyalty_accounts')) return [{ affectedRows: 1 }];
            if (sql.includes('INSERT INTO loyalty_point_transactions')) return [{ insertId: 30 }];
            if (sql.includes('SELECT r.id,r.points_spent')) return [[{ id: 20, points_spent: 50, code: 'LNFAKECODE' }]];
            throw new Error(`Unexpected SQL in redemption mock: ${sql}`);
        }
    };
    const service = createLoyaltyService({ pool: { getConnection: async () => connection }, env: { NODE_ENV: 'development' }, sendAdminNotice: () => {} });
    const result = await service.redeem({ customerId: 9, rewardId: 3, idempotencyKey: '0123456789abcdef0123456789abcdef' });
    assert.equal(result.replayed, false);
    assert.equal(result.available_points, 30);
    assert.equal(committed, true);
    assert.equal(rolledBack, false);
    assert.ok(calls.some(sql => sql.includes('FOR UPDATE')));
    assert.ok(calls.some(sql => sql.includes('UPDATE loyalty_accounts SET available_points=available_points-?')));
    assert.equal(voucherInsertParams[6], 9);
    assert.equal(voucherInsertParams[7], 'demo');
});

test('redemption with insufficient points rolls back before issuing a voucher', async () => {
    let committed = false, rolledBack = false, insertedVoucher = false;
    const connection = {
        beginTransaction: async () => {}, commit: async () => { committed = true }, rollback: async () => { rolledBack = true }, release: () => {},
        execute: async sql => {
            if (sql.includes('FROM users WHERE id=?')) return [[{ id: 9, role: 'customer', status: 'active' }]];
            if (sql.includes('FROM loyalty_accounts')) return [[{ id: 7, available_points: 10 }]];
            if (sql.includes('FROM loyalty_redemptions r JOIN vouchers v')) return [[]];
            if (sql.includes('FROM loyalty_rewards')) return [[{ id: 3, reward_key: 'FIXED_50', name: 'Reward', points_cost: 50,
                discount_type: 'fixed', discount_value: '10000.00', max_discount_amount: null, min_order_amount: '100000.00', voucher_validity_days: 30 }]];
            if (sql.includes('INSERT INTO vouchers')) insertedVoucher = true;
            throw new Error(`Unexpected SQL in insufficient points mock: ${sql}`);
        }
    };
    const service = createLoyaltyService({ pool: { getConnection: async () => connection }, env: { NODE_ENV: 'development' } });
    await assert.rejects(service.redeem({ customerId: 9, rewardId: 3, idempotencyKey: '0123456789abcdef0123456789abcdef' }), { status: 409 });
    assert.equal(committed, false);
    assert.equal(rolledBack, true);
    assert.equal(insertedVoucher, false);
});

const defaultTiers = [
    { tier_key: 'member', tier_name: 'Thành viên', min_points: 0, max_points_exclusive: 100, tier_multiplier: '1.0000' },
    { tier_key: 'silver', tier_name: 'Bạc', min_points: 100, max_points_exclusive: 300, tier_multiplier: '1.1000' },
    { tier_key: 'gold', tier_name: 'Vàng', min_points: 300, max_points_exclusive: 600, tier_multiplier: '1.2000' },
    { tier_key: 'diamond', tier_name: 'Kim cương', min_points: 600, max_points_exclusive: null, tier_multiplier: '1.5000' },
];

test('membership tiers use lifetime earned points at all configured boundaries', () => {
    for (const [pointsValue, expected] of [[0,'member'],[99,'member'],[100,'silver'],[299,'silver'],[300,'gold'],[599,'gold'],[600,'diamond'],[900,'diamond']]) {
        assert.equal(selectTier(pointsValue, defaultTiers).tier_key, expected);
    }
    assert.equal(tierProgress(99, defaultTiers).points_to_next, 1);
    assert.equal(tierProgress(600, defaultTiers).next, null);
    assert.equal(tierProgress(600, defaultTiers).progress_percent, 100);
    assert.equal(tierProgress(300, defaultTiers).current.tier_key, 'gold');
});

test('tier point formula uses exact integer math, setting basis and floors once', () => {
    assert.equal(calculateTierEarnedPoints('9999.99', '10000.00', 1, '1.5000'), 0);
    assert.equal(calculateTierEarnedPoints('10000.00', '10000.00', 1, '1.1000'), 1);
    assert.equal(calculateTierEarnedPoints('19999.99', '10000.00', 1, '1.2000'), 2);
    assert.equal(calculateTierEarnedPoints('25000.00', '10000.00', 2, '1.5000'), 7);
});

test('tier rules reject gaps, overlaps, missing top range and decreasing multipliers', () => {
    assert.equal(validateTierRules(defaultTiers).length, 4);
    assert.throws(() => validateTierRules(defaultTiers.map((row, index) => index === 1 ? { ...row, min_points: 101 } : row)), { status: 400 });
    assert.throws(() => validateTierRules(defaultTiers.map((row, index) => index === 3 ? { ...row, max_points_exclusive: 900 } : row)), { status: 400 });
    assert.throws(() => validateTierRules(defaultTiers.map((row, index) => index === 2 ? { ...row, tier_multiplier: '1.0000' } : row)), { status: 400 });
});

test('configuration preview counts customers moving up, down and staying in the same tier', () => {
    const loweredSilverThreshold = defaultTiers.map((row,index)=>index===0?{...row,max_points_exclusive:90}:index===1?{...row,min_points:90}:row);
    assert.deepEqual(calculateTierImpact([0,89,90,99,100,300,600],defaultTiers,loweredSilverThreshold),
        {upgraded:2,downgraded:0,unchanged:5});
    const raisedSilverThreshold = defaultTiers.map((row,index)=>index===0?{...row,max_points_exclusive:110}:index===1?{...row,min_points:110}:row);
    assert.deepEqual(calculateTierImpact([99,100,109,110,300,600],defaultTiers,raisedSilverThreshold),
        {upgraded:0,downgraded:2,unchanged:4});
});

test('tier feature flag is opt-in and missing migration schema fails closed', async () => {
    const serviceOff = createLoyaltyService({ pool: {}, env: {} });
    assert.equal(serviceOff.tiersEnabled(), false);
    const serviceOn = createLoyaltyService({ pool: {}, env: { LOYALTY_MEMBERSHIP_TIERS_ENABLED: '1' } });
    let metadataQueries = 0;
    const connection = { execute: async sql => { if(sql.includes('information_schema')) metadataQueries++; return [metadataRows(sql,{tables:[],columns:[],constraints:[],indexes:[],foreignKeys:[],checks:[]})||[]]; } };
    await assert.rejects(serviceOn.assertTierSchemaReady(connection), error => error.status===503
        && error.code==='MEMBERSHIP_TIER_SCHEMA_NOT_READY' && error.details.some(issue=>issue.includes('loyalty_membership_configs')));
    assert.equal(metadataQueries, 6);
});

test('schema readiness checks migration metadata shape and meaning, not constraint name counts', () => {
    const fixture=validTierMetadata();
    assert.deepEqual(validateTierSchemaMetadata(fixture),[]);
    assert.equal(canonicalCheck("((( `sort_order` BETWEEN 1 AND 4 )))"),canonicalCheck('sort_order>=1 AND sort_order<=4'));
    const checkCases=[
        ['missing table',m=>{m.tables=m.tables.filter(row=>row.TABLE_NAME!=='loyalty_membership_configs')},'thiếu bảng loyalty_membership_configs'],
        ['missing column',m=>{m.columns=m.columns.filter(row=>row.COLUMN_NAME!=='tier_multiplier_snapshot')},'thiếu cột loyalty_point_transactions.tier_multiplier_snapshot'],
        ['wrong data type',m=>{m.columns.find(row=>row.COLUMN_NAME==='tier_key_snapshot').COLUMN_TYPE='varchar(32)'},'sai kiểu/signedness'],
        ['wrong signedness',m=>{m.columns.find(row=>row.COLUMN_NAME==='membership_config_version').COLUMN_TYPE='int'},'sai kiểu/signedness'],
        ['wrong default',m=>{m.columns.find(row=>row.TABLE_NAME==='loyalty_settings'&&row.COLUMN_NAME==='points_per_step').COLUMN_DEFAULT='2'},'sai DEFAULT'],
        ['constraint elsewhere',m=>{m.constraints.find(row=>row.CONSTRAINT_NAME==='ck_loyalty_membership_rule_range').TABLE_NAME='loyalty_rewards'},'nằm ở loyalty_rewards'],
        ['constraint wrong type',m=>{m.constraints.find(row=>row.CONSTRAINT_NAME==='fk_loyalty_membership_rules_config').CONSTRAINT_TYPE='CHECK'},'sai loại'],
        ['FK target mismatch',m=>{m.foreignKeys.find(row=>row.CONSTRAINT_NAME==='fk_loyalty_points_membership_version').REFERENCED_TABLE_NAME='loyalty_accounts'},'sai cột nguồn/đích'],
        ['FK source column mismatch',m=>{m.foreignKeys.find(row=>row.CONSTRAINT_NAME==='fk_loyalty_points_membership_version').COLUMN_NAME='membership_config_version_wrong'},'sai cột nguồn/đích'],
        ['FK referenced column mismatch',m=>{m.foreignKeys.find(row=>row.CONSTRAINT_NAME==='fk_loyalty_points_membership_version').REFERENCED_COLUMN_NAME='config_version_wrong'},'sai cột nguồn/đích'],
        ['FK action mismatch',m=>{m.foreignKeys.find(row=>row.CONSTRAINT_NAME==='fk_loyalty_membership_config_updater').DELETE_RULE='CASCADE'},'sai ON DELETE/ON UPDATE'],
        ['composite index order mismatch',m=>{const rows=m.indexes.filter(row=>row.INDEX_NAME==='idx_loyalty_points_config_version');rows.reverse().forEach((row,index)=>{row.SEQ_IN_INDEX=index+1})},'sai tính unique hoặc thứ tự cột'],
        ['primary key columns mismatch',m=>{const row=m.indexes.find(row=>row.TABLE_NAME==='loyalty_membership_configs'&&row.INDEX_NAME==='PRIMARY');row.COLUMN_NAME='config_version'},'sai tính unique hoặc thứ tự cột'],
        ['CHECK semantics mismatch',m=>{m.checks.find(row=>row.CONSTRAINT_NAME==='ck_loyalty_point_tier_snapshot').CHECK_CLAUSE='1=1'},'không còn đúng ý nghĩa'],
    ];
    for(const [label,mutate,expected] of checkCases){const bad=validTierMetadata();mutate(bad);assert.ok(validateTierSchemaMetadata(bad).some(issue=>issue.includes(expected)),label)}
});

test('schema readiness accepts MariaDB NULL and quoted enum default metadata without weakening checks', () => {
    const fixture = validTierMetadata();
    fixture.columns.find(row => row.TABLE_NAME === 'vouchers' && row.COLUMN_NAME === 'usage_limit').COLUMN_DEFAULT = 'NULL';
    fixture.columns.find(row => row.TABLE_NAME === 'vouchers' && row.COLUMN_NAME === 'issued_source').COLUMN_DEFAULT = "'admin'";
    assert.deepEqual(validateTierSchemaMetadata(fixture), []);

    const wrongDefault = validTierMetadata();
    wrongDefault.columns.find(row => row.TABLE_NAME === 'vouchers' && row.COLUMN_NAME === 'issued_source').COLUMN_DEFAULT = "'loyalty'";
    assert.ok(validateTierSchemaMetadata(wrongDefault).some(issue => issue.includes('vouchers.issued_source sai DEFAULT')));
});

test('enabled schema readiness rejects missing or malformed current environment configuration', async t => {
    for(const scenario of [
        {name:'missing current config',config:[],rules:defaultTiers,history:[{id:1}],expected:'MEMBERSHIP_TIER_CONFIG_MISSING'},
        {name:'missing tier rules',rules:[],expected:'MEMBERSHIP_TIER_RULES_INVALID'},
        {name:'missing version history',rules:defaultTiers.map((row,index)=>({...row,sort_order:index+1})),history:[],expected:'MEMBERSHIP_TIER_CONFIG_HISTORY_MISSING'},
        {name:'invalid overlapping tier rule',rules:defaultTiers.map((row,index)=>({...row,sort_order:index+1,...(index===1?{min_points:101}:{})})),expected:'MEMBERSHIP_TIER_CONFIG_INVALID'},
    ]) await t.test(scenario.name,async()=>{
        const connection={execute:async(sql,params=[])=>{
            const metadata=metadataRows(sql);if(metadata)return [metadata];
            if(/FROM loyalty_membership_configs\s/.test(sql))return [scenario.config||[{config_version:1}]];
            if(sql.includes('FROM loyalty_membership_tier_rules'))return [scenario.rules];
            if(sql.includes('FROM loyalty_membership_config_history'))return [scenario.history||[{id:1}]];
            throw new Error(`Unexpected SQL: ${sql}`);
        }};
        const service=createLoyaltyService({pool:{},env:{LOYALTY_MEMBERSHIP_TIERS_ENABLED:'1'}});
        await assert.rejects(service.assertTierSchemaReady(connection),error=>error.status===503
            && (error.code===scenario.expected||error.details?.includes(scenario.expected)));
    });
});

test('tiered award snapshots the pre-award tier, multiplier and config version; replay does not add again', async () => {
    const ledger = new Set(); let available = 0; let total = 99; let insertParams; let awards = 0; const queries = [];
    const connection = { execute: async (sql, params) => {
        queries.push(sql);
        if (sql.includes('information_schema')) return [metadataRows(sql)];
        if (sql.includes('FROM payments WHERE order_id=?')) return [[{ id: 10, amount: '100000.00', status: 'paid', payment_stage: 'full' }]];
        if (sql.includes('FROM loyalty_settings')) return [[{ earning_step_amount: '10000.00', points_per_step: 1 }]];
        if (sql.includes('FROM loyalty_membership_configs')) return [[{ config_version: 7 }]];
        if (sql.includes('FROM loyalty_membership_tier_rules')) return [defaultTiers.map((row,index)=>({...row,sort_order:index+1}))];
        if (sql.includes('FROM loyalty_membership_config_history')) return [[{ id: 4 }]];
        if (sql.includes('INSERT INTO loyalty_accounts')) return [{ affectedRows: 1 }];
        if (sql.includes('SELECT id,total_earned_points FROM loyalty_accounts')) return [[{ id: 7, total_earned_points: total }]];
        if (sql.includes("transaction_type='earn'")) return [[...(ledger.has(params[0]) ? [{ id: 30, points_delta: 1 }] : [])]];
        if (sql.includes('UPDATE loyalty_accounts SET available_points')) { available += params[0]; total += params[1]; return [{ affectedRows: 1 }]; }
        if (sql.includes('INSERT INTO loyalty_point_transactions')) { awards++; insertParams = params; ledger.add(params[4]); return [{ affectedRows: 1 }]; }
        throw new Error(`Unexpected SQL in tier award mock: ${sql}`);
    } };
    const service = createLoyaltyService({ pool: {}, env: { LOYALTY_MEMBERSHIP_TIERS_ENABLED: '1', NODE_ENV: 'development' } });
    const order = { id: 81, user_id: 9, order_code: 'DH000081', custom_request_id: null,
        subtotal: '29000.00', discount_amount: '10000.00', shipping_fee: '80000.00', total_amount: '99000.00' };
    const first = await service.awardForCompletedOrder(connection, order);
    const replay = await service.awardForCompletedOrder(connection, order);
    assert.equal(first.points, 1);
    assert.equal(first.tier, 'member');
    assert.equal(first.tierMultiplier, '1.0000');
    assert.equal(replay.replayed, true);
    assert.equal(available, 1);
    assert.equal(total, 100);
    assert.equal(awards, 1);
    assert.equal(insertParams[9], 7);
    assert.equal(insertParams[10], 'member');
    assert.equal(insertParams[11], '1.0000');
    assert.ok(queries.some(sql => /FROM loyalty_accounts[\s\S]*FOR UPDATE/.test(sql)));
    assert.ok(queries.some(sql => /loyalty_membership_configs[\s\S]*FOR UPDATE/.test(sql)));
});

test('concurrent completed orders for one account serialize and use the tier before each award', async () => {
    let lockTail = Promise.resolve(); let total = 99; let available = 0; let insertCount = 0;
    const ledger = new Map();
    const newConnection = () => {
        let unlockAccount = null;
        return { execute: async (sql, params) => {
            if (sql.includes('information_schema')) return [metadataRows(sql)];
            if (sql.includes('FROM payments WHERE order_id=?')) return [[{id:params[0],amount:'99000.00',status:'paid'}]];
            if (sql.includes('FROM loyalty_settings')) return [[{earning_step_amount:'10000.00',points_per_step:1}]];
            if (sql.includes('FROM loyalty_membership_configs')) return [[{config_version:1}]];
            if (sql.includes('FROM loyalty_membership_tier_rules')) return [defaultTiers.map((row,index)=>({...row,sort_order:index+1}))];
            if (sql.includes('FROM loyalty_membership_config_history')) return [[{id:1}]];
            if (sql.includes('INSERT INTO loyalty_accounts')) return [{affectedRows:1}];
            if (sql.includes('SELECT id,total_earned_points FROM loyalty_accounts')) {
                let release;
                const previous=lockTail;
                lockTail=new Promise(resolve=>{release=resolve;});
                await previous;
                unlockAccount=release;
                return [[{id:7,total_earned_points:total}]];
            }
            if (sql.includes("transaction_type='earn'")) {
                const prior=ledger.get(params[0]);
                if(prior){unlockAccount?.();unlockAccount=null;return [[prior]];}
                return [[]];
            }
            if (sql.includes('UPDATE loyalty_accounts SET available_points')) {available+=params[0];total+=params[1];return [{affectedRows:1}];}
            if (sql.includes('INSERT INTO loyalty_point_transactions')) {insertCount++;ledger.set(params[4],{id:insertCount,points_delta:params[3]});unlockAccount?.();unlockAccount=null;return [{affectedRows:1}];}
            throw new Error(`Unexpected SQL in concurrency mock: ${sql}`);
        }};
    };
    const service=createLoyaltyService({pool:{},env:{LOYALTY_MEMBERSHIP_TIERS_ENABLED:'1',NODE_ENV:'development'}});
    const base={user_id:9,custom_request_id:null,subtotal:'29000.00',discount_amount:'10000.00',total_amount:'99000.00'};
    const results=await Promise.all([service.awardForCompletedOrder(newConnection(),{...base,id:91,order_code:'DH000091'}),
        service.awardForCompletedOrder(newConnection(),{...base,id:92,order_code:'DH000092'})]);
    assert.deepEqual(results.map(item=>item.tier).sort(),['member','silver']);
    assert.deepEqual(results.map(item=>item.points).sort((a,b)=>a-b),[1,2]);
    assert.equal(total,102);
    assert.equal(available,3);
    assert.equal(insertCount,2);
});

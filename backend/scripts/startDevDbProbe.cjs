const db = require('../src/config/database');
const { assertTierSchemaReady } = require('../src/services/loyaltyService');
const { summarizeSePayEventGroups } = require('../src/services/sepayEventAuditPolicy');

(async () => {
  let connection;
  try {
    connection = await db.getConnection();
    const [[identity]] = await connection.query(
      'SELECT DATABASE() AS db_name, @@port AS db_port, @@datadir AS db_datadir, VERSION() AS db_version'
    );
    const [tables] = await connection.query(
      "SELECT TABLE_NAME AS table_name, ENGINE AS engine FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'"
    );
    const tierEnabled = process.env.LOYALTY_MEMBERSHIP_TIERS_ENABLED === '1';
    if (tierEnabled) await assertTierSchemaReady(connection);
    const expectedLoyaltyTables = ['loyalty_accounts','loyalty_point_transactions','loyalty_rewards','loyalty_redemptions','loyalty_settings','loyalty_membership_configs','loyalty_membership_tier_rules','loyalty_membership_config_history'];
    const tableNames = new Set(tables.map((table) => table.table_name));
    const missingLoyaltyTables = expectedLoyaltyTables.filter((name) => !tableNames.has(name));
    let sepayEventAudit = { available: false, errorCode: null, groups: [], unresolvedCount: null };
    try {
      const [eventGroups] = await connection.query(
        `SELECT environment, transfer_type, processing_status, review_status, review_reason,
                (payment_code IS NULL OR TRIM(payment_code) = '') AS has_no_order_code,
                (order_id_snapshot IS NULL AND order_code_snapshot IS NULL AND payment_id IS NULL) AS is_unlinked,
                COUNT(*) AS event_count
         FROM payment_provider_events
         WHERE provider = ?
         GROUP BY environment, transfer_type, processing_status, review_status, review_reason,
                  has_no_order_code, is_unlinked`,
        ['sepay'],
      );
      const groups = eventGroups.map((row) => ({
        environment: row.environment,
        transferType: row.transfer_type,
        processingStatus: row.processing_status,
        reviewStatus: row.review_status,
        reviewReason: row.review_reason,
        hasNoOrderCode: Number(row.has_no_order_code) === 1,
        isUnlinked: Number(row.is_unlinked) === 1,
        count: Number(row.event_count),
      }));
      const counts = summarizeSePayEventGroups(groups);
      sepayEventAudit = { available: true, errorCode: null, groups, ...counts };
    } catch (error) {
      sepayEventAudit = {
        available: false,
        errorCode: error && error.code ? String(error.code) : 'SEPAY_EVENT_AUDIT_FAILED',
        groups: [],
        unresolvedCount: null,
      };
    }
    const result = { identity, tableCount: tables.length, engines: [...new Set(tables.map((table) => table.engine))], missingLoyaltyTables, tierEnabled, sepayEventAudit };
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (identity.db_name !== 'handmade_shop' || Number(identity.db_port) !== 3310 || !String(identity.db_datadir).toLowerCase().includes('instance_3310') || tables.length !== 33 || missingLoyaltyTables.length > 0 || (tierEnabled && tables.some((table) => table.engine !== 'InnoDB'))) process.exitCode = 2;
  } finally {
    if (connection) connection.release();
    await db.end();
  }
})().catch(async (error) => {
  const code = error && error.code ? error.code : 'DB_ERROR';
  const message = String(error && error.message ? error.message : 'Database preflight failed').replace(/\s+/g, ' ').slice(0, 500);
  console.error(`DB_PREFLIGHT_FAILED=${code}: ${message}`);
  try { await db.end(); } catch {}
  process.exitCode = 1;
});

const db = require('../src/config/database');
const { assertTierSchemaReady } = require('../src/services/loyaltyService');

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
    const result = { identity, tableCount: tables.length, engines: [...new Set(tables.map((table) => table.engine))], missingLoyaltyTables, tierEnabled };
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
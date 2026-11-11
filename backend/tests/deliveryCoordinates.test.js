const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { coordinateColumnsState, deliveryCoordinateCapability, readCoordinatePair } = require('../src/utils/deliveryCoordinates');

const columns = (table) => table === 'addresses' ? ['latitude', 'longitude'] : ['shipping_latitude', 'shipping_longitude'];
const readyRows = (table) => columns(table).map((COLUMN_NAME) => ({ COLUMN_NAME, COLUMN_TYPE: 'decimal(10,7)', IS_NULLABLE: 'YES' }));
const metadataDb = (rowsByTable) => ({ execute: async (_sql, values) => [rowsByTable[values[0]] || []] });

test('accepts absent or complete coordinate pairs and rejects partial or out-of-range values', () => {
  assert.deepEqual(readCoordinatePair({}), { latitude: null, longitude: null });
  assert.deepEqual(readCoordinatePair({ latitude: '14.123456789', longitude: '100.123456789' }), { latitude: 14.1234568, longitude: 100.1234568 });
  assert.throws(() => readCoordinatePair({ latitude: 16 }), { code: 'DELIVERY_COORDINATES_INCOMPLETE' });
  assert.throws(() => readCoordinatePair({ latitude: 91, longitude: 105 }), { code: 'DELIVERY_COORDINATES_INVALID' });
  assert.throws(() => readCoordinatePair({ latitude: 16, longitude: 181 }), { code: 'DELIVERY_COORDINATES_INVALID' });
});

test('detects schema absent, complete, and incompatible without writing', async () => {
  const absent = await coordinateColumnsState(metadataDb({}), 'orders');
  assert.equal(absent.available, false);
  const ready = await coordinateColumnsState(metadataDb({ orders: readyRows('orders') }), 'orders');
  assert.equal(ready.available, true);
  await assert.rejects(() => coordinateColumnsState(metadataDb({ orders: [readyRows('orders')[0]] }), 'orders'), { code: 'DELIVERY_COORDINATE_SCHEMA_INVALID' });
  await assert.rejects(() => coordinateColumnsState(metadataDb({ orders: readyRows('orders').map((row) => ({ ...row, IS_NULLABLE: 'NO' })) }), 'orders'), { code: 'DELIVERY_COORDINATE_SCHEMA_INVALID' });
  await assert.rejects(() => coordinateColumnsState(metadataDb({ orders: readyRows('orders').map((row) => ({ ...row, COLUMN_TYPE: 'varchar(20)' })) }), 'orders'), { code: 'DELIVERY_COORDINATE_SCHEMA_INVALID' });
});

test('delivery capability requires all three complete column pairs', async () => {
  const all = { addresses: readyRows('addresses'), orders: readyRows('orders'), handmade_deposit_intents: readyRows('handmade_deposit_intents') };
  assert.equal(await deliveryCoordinateCapability(metadataDb(all)), true);
  delete all.orders;
  assert.equal(await deliveryCoordinateCapability(metadataDb(all)), false);
});

const migrationSql = fs.readFileSync(path.join(__dirname, '../migrations/prepared/003_delivery_coordinates.sql'), 'utf8');
const pairs = [
  { table: 'addresses', lat: 'latitude', lon: 'longitude', check: 'ck_addresses_coordinate_pair' },
  { table: 'orders', lat: 'shipping_latitude', lon: 'shipping_longitude', check: 'ck_orders_shipping_coordinate_pair' },
  { table: 'handmade_deposit_intents', lat: 'shipping_latitude', lon: 'shipping_longitude', check: 'ck_hdi_shipping_coordinate_pair' },
];
const expectedChecks = {
  addresses: '(latitudeisnullandlongitudeisnull)or(latitudeisnotnullandlongitudeisnotnullandlatitudebetween-90and90andlongitudebetween-180and180)',
  orders: '(shipping_latitudeisnullandshipping_longitudeisnull)or(shipping_latitudeisnotnullandshipping_longitudeisnotnullandshipping_latitudebetween-90and90andshipping_longitudebetween-180and180)',
  handmade_deposit_intents: '(shipping_latitudeisnullandshipping_longitudeisnull)or(shipping_latitudeisnotnullandshipping_longitudeisnotnullandshipping_latitudebetween-90and90andshipping_longitudebetween-180and180)',
};

function normalizeCheck(value) {
  return String(value).toLowerCase().replaceAll('`', '').replace(/\s+/g, '');
}

function preflightMock(schema) {
  if (schema.name !== 'handmade_shop') throw new Error('wrong target schema');
  if (schema.version !== '11.5.2-MariaDB') throw new Error('unsupported server');
  for (const pair of pairs) {
    if (schema.tables[pair.table]?.engine !== 'InnoDB') throw new Error(`missing or non-InnoDB table: ${pair.table}`);
    const cols = schema.tables[pair.table].columns;
    const hasLat = Object.hasOwn(cols, pair.lat);
    const hasLon = Object.hasOwn(cols, pair.lon);
    if (hasLat !== hasLon) throw new Error(`partial pair: ${pair.table}`);
    if (hasLat) {
      for (const name of [pair.lat, pair.lon]) {
        const column = cols[name];
        if (column.type !== 'decimal(10,7)' || column.nullable !== true) throw new Error(`incompatible column: ${pair.table}.${name}`);
      }
      const checksNamed = schema.constraints.filter((item) => item.name === pair.check);
      if (checksNamed.length !== 1 || checksNamed[0].table !== pair.table || checksNamed[0].type !== 'CHECK') {
        throw new Error(`missing, duplicate, or misplaced check: ${pair.check}`);
      }
      if (normalizeCheck(checksNamed[0].clause) !== expectedChecks[pair.table]) throw new Error(`wrong check expression: ${pair.check}`);
    } else if (schema.constraints.some((item) => item.name === pair.check)) {
      throw new Error(`constraint name collision: ${pair.check}`);
    }
  }
}

function schemaFixture() {
  return {
    name: 'handmade_shop',
    version: '11.5.2-MariaDB',
    tables: Object.fromEntries(pairs.map(({ table }) => [table, { engine: 'InnoDB', columns: {} }])),
    constraints: [],
  };
}

function applyMigrationMock(schema) {
  // Models the important safety contract: the whole preflight completes
  // before any table state is changed. It does not execute or parse SQL.
  preflightMock(schema);
  for (const pair of pairs) {
    const table = schema.tables[pair.table];
    if (!Object.hasOwn(table.columns, pair.lat)) {
      table.columns[pair.lat] = { type: 'decimal(10,7)', nullable: true };
      table.columns[pair.lon] = { type: 'decimal(10,7)', nullable: true };
      schema.constraints.push({ table: pair.table, name: pair.check, type: 'CHECK', clause: expectedChecks[pair.table] });
    }
  }
}

test('prepared migration targets handmade_shop and completes every preflight before the first ALTER', () => {
  const executableSql = migrationSql.replace(/^\s*--.*$/gm, '');
  const firstAlter = executableSql.search(/\bALTER\s+TABLE\b/i);
  assert.ok(firstAlter > 0);
  const preAlter = executableSql.slice(0, firstAlter);
  assert.match(preAlter, /@handmade_mig003_expected_schema\s*=\s*'handmade_shop'/i);
  assert.match(preAlter, /DATABASE\(\)\s*<>\s*@handmade_mig003_expected_schema/i);
  assert.match(preAlter, /information_schema\.TABLES/i);
  assert.match(preAlter, /information_schema\.COLUMNS/i);
  assert.match(preAlter, /information_schema\.CHECK_CONSTRAINTS/i);
  assert.equal((preAlter.match(/cc\.TABLE_NAME\s*=\s*tc\.TABLE_NAME/gi) || []).length, 3);
  for (const pair of pairs) assert.ok(preAlter.includes(pair.check), `${pair.check} is preflighted before ALTER`);
  assert.equal((migrationSql.match(/DECIMAL\(10,7\) NULL/g) || []).length, 6);
  assert.match(migrationSql, /NUMERIC_PRECISION\s*<>\s*10/i);
  assert.match(migrationSql, /NUMERIC_SCALE\s*<>\s*7/i);
  assert.match(migrationSql, /MariaDB 10\.5\.10 or newer/i);
  assert.doesNotMatch(migrationSql, /\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP TABLE)\b/i);
  assert.match(migrationSql, /ALTER TABLE addresses[\s\S]*ALTER TABLE orders[\s\S]*ALTER TABLE handmade_deposit_intents/i);
  assert.match(migrationSql, /MariaDB ALTER TABLE statements are not one atomic transaction/i);
});

test('mock migration succeeds on first run and is idempotent after complete success', () => {
  const schema = schemaFixture();
  applyMigrationMock(schema);
  const completed = structuredClone(schema);
  applyMigrationMock(schema);
  assert.deepEqual(schema, completed);
  assert.equal(schema.constraints.length, 3);
});

test('mock preflight rejects a partial pair on a later table before changing an earlier table', () => {
  const schema = schemaFixture();
  schema.tables.orders.columns.shipping_latitude = { type: 'decimal(10,7)', nullable: true };
  const before = structuredClone(schema);
  assert.throws(() => applyMigrationMock(schema), /partial pair: orders/);
  assert.deepEqual(schema, before);
});

test('mock can resume after an earlier table ALTER completed but before later tables changed', () => {
  const schema = schemaFixture();
  const addresses = schema.tables.addresses;
  addresses.columns.latitude = { type: 'decimal(10,7)', nullable: true };
  addresses.columns.longitude = { type: 'decimal(10,7)', nullable: true };
  schema.constraints.push({ table: 'addresses', name: 'ck_addresses_coordinate_pair', type: 'CHECK', clause: expectedChecks.addresses });
  applyMigrationMock(schema);
  for (const pair of pairs) {
    assert.ok(Object.hasOwn(schema.tables[pair.table].columns, pair.lat));
    assert.ok(Object.hasOwn(schema.tables[pair.table].columns, pair.lon));
    assert.equal(schema.constraints.filter((item) => item.name === pair.check && item.table === pair.table).length, 1);
  }
});

test('mock preflight rejects a wrong CHECK expression or a constraint-name collision before changes', () => {
  const wrongExpression = schemaFixture();
  const address = wrongExpression.tables.addresses;
  address.columns.latitude = { type: 'decimal(10,7)', nullable: true };
  address.columns.longitude = { type: 'decimal(10,7)', nullable: true };
  wrongExpression.constraints.push({ table: 'addresses', name: 'ck_addresses_coordinate_pair', type: 'CHECK', clause: 'latitude IS NOT NULL' });
  const beforeWrong = structuredClone(wrongExpression);
  assert.throws(() => applyMigrationMock(wrongExpression), /wrong check expression/);
  assert.deepEqual(wrongExpression, beforeWrong);

  const collision = schemaFixture();
  collision.constraints.push({ table: 'products', name: 'ck_orders_shipping_coordinate_pair', type: 'CHECK', clause: '1=1' });
  const beforeCollision = structuredClone(collision);
  assert.throws(() => applyMigrationMock(collision), /constraint name collision/);
  assert.deepEqual(collision, beforeCollision);
});

test('mock preflight blocks wrong target and incompatible complete pairs without touching tables', () => {
  const wrongTarget = schemaFixture();
  wrongTarget.name = 'handmade_shop_test';
  const beforeTarget = structuredClone(wrongTarget);
  assert.throws(() => applyMigrationMock(wrongTarget), /wrong target schema/);
  assert.deepEqual(wrongTarget, beforeTarget);

  const incompatible = schemaFixture();
  incompatible.tables.addresses.columns.latitude = { type: 'decimal(10,7)', nullable: true };
  incompatible.tables.addresses.columns.longitude = { type: 'decimal(10,7)', nullable: false };
  incompatible.constraints.push({ table: 'addresses', name: 'ck_addresses_coordinate_pair', type: 'CHECK', clause: expectedChecks.addresses });
  const beforeIncompatible = structuredClone(incompatible);
  assert.throws(() => applyMigrationMock(incompatible), /incompatible column/);
  assert.deepEqual(incompatible, beforeIncompatible);
});

test('migration helper is versioned and never auto-drops or replaces a possibly pre-existing helper', () => {
  assert.match(migrationSql, /CREATE PROCEDURE handmade_mig003_delivery_coordinates_guard_v1/i);
  assert.doesNotMatch(migrationSql, /CREATE\s+OR\s+REPLACE\s+PROCEDURE/i);
  assert.match(migrationSql, /inspect SHOW CREATE PROCEDURE first/i);
  assert.match(migrationSql, /DROP PROCEDURE handmade_mig003_delivery_coordinates_guard_v1/i);
});

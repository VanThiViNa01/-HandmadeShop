'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { BOOTSTRAP_IDENTITY_SQL, SHUTDOWN_IDENTITY_SQL, safeFailureSummary, safeGrantForReport, validateRootHostScope, pendingRootAccounts, assertAdminGrants, compoundFixtureSql } = require('../scripts/provisionSepayTestDb.cjs');

test('root bootstrap accepts installer hostname row only when name resolution is disabled', () => {
  const identity = {
    current_user: 'root@localhost',
    hostname: 'laptop-fgpab462',
    skip_name_resolve: 1,
  };
  assert.doesNotThrow(() => validateRootHostScope(identity, [
    { User: 'root', Host: 'localhost' },
    { User: 'root', Host: 'laptop-fgpab462' },
  ]));
  assert.throws(() => validateRootHostScope(identity, [
    { User: 'root', Host: 'localhost' },
    { User: 'root', Host: '%' },
  ]), { code: 'INITIAL_ROOT_HOST_SCOPE_UNEXPECTED' });
  assert.throws(() => validateRootHostScope({ ...identity, skip_name_resolve: 0 }, [
    { User: 'root', Host: 'localhost' },
  ]), { code: 'ROOT_AUTH_SCOPE_UNEXPECTED' });
  assert.throws(() => validateRootHostScope({ ...identity, current_user: 'root@laptop-fgpab462' }, [
    { User: 'root', Host: 'localhost' },
    { User: 'root', Host: 'laptop-fgpab462' },
  ]), { code: 'ROOT_AUTH_SCOPE_UNEXPECTED' });
});

test('provisioning failure includes a safe stage and technical code but never its error message', () => {
  const error = Object.assign(new Error('password=fixture-secret should never be logged'), {
    code: 'ER_ACCESS_DENIED_ERROR',
  });
  const summary = safeFailureSummary(error, 'bootstrap_connect_initial_root');
  assert.match(summary, /stage=bootstrap_connect_initial_root/);
  assert.match(summary, /code=ER_ACCESS_DENIED_ERROR/);
  assert.match(summary, /MariaDB rejected the supplied account authentication/);
  assert.doesNotMatch(summary, /fixture-secret|password=/i);
});
test('safe provisioning summary includes query name and SQLSTATE without SQL text or credentials', () => {
  const error = Object.assign(new Error('SELECT secret=do-not-log'), {
    code: 'ER_PARSE_ERROR',
    sqlState: '42000',
    safeQueryName: 'bootstrap_identity_query',
  });
  const summary = safeFailureSummary(error, 'bootstrap_check_instance_identity');
  assert.match(summary, /stage=bootstrap_check_instance_identity/);
  assert.match(summary, /query=bootstrap_identity_query/);
  assert.match(summary, /code=ER_PARSE_ERROR/);
  assert.match(summary, /sqlstate=42000/);
  assert.match(summary, /MariaDB rejected the named read query/);
  assert.doesNotMatch(summary, /do-not-log|secret=|SELECT/i);
});

test('grant diagnostic preserves privilege scope while redacting authentication verifier and account', () => {
  const report = safeGrantForReport({ grant: "GRANT USAGE ON *.* TO `sepay_test_app`@`127.0.0.1` IDENTIFIED BY PASSWORD '*0123456789ABCDEF0123456789ABCDEF01234567'" });
  assert.match(report, /^GRANT USAGE ON \*\.\* TO \[ACCOUNT\] IDENTIFIED BY PASSWORD '\[REDACTED\]'$/);
  assert.doesNotMatch(report, /0123456789|sepay_test_app|127\.0\.0\.1/i);
});
test('bootstrap and shutdown identity SQL use MariaDB-safe account aliases', () => {
  for (const sql of [BOOTSTRAP_IDENTITY_SQL, SHUTDOWN_IDENTITY_SQL]) {
    assert.match(sql, /CURRENT_USER\(\)\s+AS\s+authenticated_account/i);
    assert.doesNotMatch(sql, /\bAS\s+current_user\b/i);
  }
});

test('resuming root bootstrap changes only local rows that still have no password', () => {
  const identity = { authenticated_account: 'root@127.0.0.1', hostname: 'test-host', skip_name_resolve: 1 };
  const accounts = [
    { Host: 'localhost', plugin: 'mysql_native_password', password_set: 1 },
    { Host: '127.0.0.1', plugin: '', password_set: 0 },
    { Host: '::1', plugin: '', password_set: 0 },
    { Host: 'test-host', plugin: '', password_set: 0 },
  ];
  assert.deepEqual(pendingRootAccounts(identity, accounts).map((row) => row.Host), ['127.0.0.1', '::1']);
  assert.throws(() => pendingRootAccounts(identity, [
    ...accounts, { Host: '%', plugin: '', password_set: 0 },
  ]), { code: 'INITIAL_ROOT_HOST_SCOPE_UNEXPECTED' });
  assert.throws(() => pendingRootAccounts(identity, accounts.map((row) => ({
    ...row, alternative_auth: 1,
  }))), { code: 'UNEXPECTED_ROOT_AUTH_PLUGIN' });
});

test('MariaDB returns one global SHUTDOWN grant and one scoped schema grant', () => {
  const grantee = ['sepay_test_admin', '127.0.0.1'].map((part) => String.fromCharCode(96) + part + String.fromCharCode(96)).join('@');
  const schema = 'GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, REFERENCES, INDEX, ALTER ON handmade_sepay_test.* TO ' + grantee;
  const global = 'GRANT SHUTDOWN ON *.* TO ' + grantee + " IDENTIFIED BY PASSWORD '*" + 'F'.repeat(40) + "'";
  assert.doesNotThrow(() => assertAdminGrants([{ grant: global }, { grant: schema }]));
  for (const invalid of [global + ' WITH GRANT OPTION', global.replace('SHUTDOWN', 'SHUTDOWN, SELECT')]) {
    assert.throws(() => assertAdminGrants([{ grant: invalid }, { grant: schema }]), /ADMIN_GRANTS_OUT_OF_SCOPE/);
  }
});

test('repository fixtures provide a single MariaDB compound statement including their safety check', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  for (const filename of ['001_base.sql', '003_fake_scenarios.sql']) {
    const sql = compoundFixtureSql(fs.readFileSync(path.join(__dirname, 'fixtures/sepay', filename), 'utf8'));
    assert.match(sql, /^BEGIN NOT ATOMIC/);
    assert.match(sql, /CURRENT_USER\(\).*sepay_test_/);
    assert.match(sql, /@@port <> 13308/);
    assert.match(sql, /END$/);
    assert.doesNotMatch(sql, /DELIMITER/);
  }
});

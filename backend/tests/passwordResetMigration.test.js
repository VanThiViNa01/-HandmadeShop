const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('password reset migration prepares only the challenge table and references existing users id', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../migrations/prepared/004_password_reset_challenges.sql'), 'utf8');
  const executableSql = sql.replace(/^\s*--.*$/gm, '');
  assert.match(sql, /CREATE TABLE password_reset_challenges/i);
  assert.match(executableSql, /USE\s+handmade_shop\s*;/i);
  assert.match(sql, /email_digest CHAR\(64\).*PRIMARY KEY/s);
  assert.match(sql, /otp_hash CHAR\(64\)/i);
  assert.match(sql, /reset_token_hash CHAR\(64\)/i);
  assert.match(sql, /FOREIGN KEY \(user_id\) REFERENCES users \(id\)/i);
  assert.match(sql, /ENGINE=InnoDB/i);
  assert.doesNotMatch(executableSql, /\b(?:ALTER|DROP|TRUNCATE|UPDATE|DELETE)\s+(?:TABLE\s+)?(?:users|orders|payments)\b/i);
  assert.equal((executableSql.match(/\bCREATE TABLE\b/gi) || []).length, 1);
});

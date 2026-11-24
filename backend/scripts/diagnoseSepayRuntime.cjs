/*
 * Local, read-only SePay runtime diagnostic.
 * This opens a separate pool using the backend's normal database module; it
 * does NOT inspect or prove the configuration of an already-running PID.
 */
const path = require('path')

const backendDir = path.resolve(__dirname, '..')
process.chdir(backendDir)

function emit(label, value) {
  process.stdout.write(`${label}: ${value}\n`)
}

function configStatus(value, valid) {
  if (typeof value !== 'string' || value.length === 0) return 'MISSING'
  return valid(value) ? 'PRESENT' : 'INVALID'
}

async function main() {
  try {
    // Match the normal backend's dotenv lookup directory without printing values.
    require('dotenv').config()
  } catch {
    const secretStatus = configStatus(process.env.SEPAY_LIVE_WEBHOOK_SECRET, (value) => value.length >= 16)
    const accountStatus = configStatus(process.env.SEPAY_LIVE_BANK_ACCOUNT_NUMBER, (value) => /^\d{6,19}$/.test(value))
    emit('PREFLIGHT', 'FAIL')
    emit('CONFIG_LOAD', 'FAILED')
    emit('DATABASE_IDENTITY', 'FAIL (configuration load failed; query not run)')
    emit('SEPAY_LIVE_MODE', process.env.SEPAY_LIVE_MODE === '1' ? 'ENABLED' : 'DISABLED')
    emit('LIVE_CONFIGURATION', secretStatus === 'PRESENT' && accountStatus === 'PRESENT' ? 'READY' : 'INCOMPLETE')
    return 1
  }

  const liveEnabled = process.env.SEPAY_LIVE_MODE === '1'
  const secretStatus = configStatus(
    process.env.SEPAY_LIVE_WEBHOOK_SECRET,
    (value) => value.length >= 16,
  )
  const accountStatus = configStatus(
    process.env.SEPAY_LIVE_BANK_ACCOUNT_NUMBER,
    (value) => /^\d{6,19}$/.test(value),
  )

  const rawPort = process.env.DB_PORT
  const effectivePort = rawPort == null || rawPort === ''
    ? 3306
    : (/^\d+$/.test(rawPort) ? Number(rawPort) : NaN)
  const testMode = process.env.SEPAY_TEST_MODE === '1'
  const localDbHosts = new Set(['localhost', '127.0.0.1'])
  const dbConfigMatches = localDbHosts.has(String(process.env.DB_HOST || '').toLowerCase())
    && process.env.DB_NAME === 'handmade_shop'
    && effectivePort === 3306
    && !testMode
  const liveConfigurationReady = secretStatus === 'PRESENT' && accountStatus === 'PRESENT'

  emit('DB_CONFIG_HOST', localDbHosts.has(String(process.env.DB_HOST || '').toLowerCase()) ? 'MATCH' : 'MISMATCH')
  emit('DB_CONFIG_NAME', process.env.DB_NAME === 'handmade_shop' ? 'MATCH' : 'MISMATCH')
  emit('DB_CONFIG_PORT', effectivePort === 3306 ? 'MATCH' : 'MISMATCH')
  emit('SEPAY_LIVE_MODE', liveEnabled ? 'ENABLED' : 'DISABLED')
  emit('SEPAY_LIVE_WEBHOOK_SECRET', secretStatus)
  emit('SEPAY_LIVE_BANK_ACCOUNT_NUMBER', accountStatus)
  emit('PROCESS_SCOPE', 'separate diagnostic process; does not verify backend PID 12312')

  if (!dbConfigMatches) {
    emit('DATABASE_IDENTITY', 'FAIL (configuration gate rejected; query not run)')
    emit('LIVE_CONFIGURATION', liveConfigurationReady ? 'READY' : 'INCOMPLETE')
    emit('PREFLIGHT', 'FAIL')
    return 1
  }

  let db
  try {
    db = require('../src/config/database')
    const [rows] = await db.query(
      'SELECT DATABASE() AS db_name, @@port AS db_port, @@hostname AS db_host',
    )
    const identity = rows[0]
    const identityMatches = identity?.db_name === 'handmade_shop'
      && Number(identity?.db_port) === 3306
    emit('DATABASE_IDENTITY', identityMatches ? 'PASS' : 'FAIL')
    emit('DATABASE', identity?.db_name === 'handmade_shop' ? 'handmade_shop' : 'MISMATCH')
    emit('MARIADB_PORT', Number(identity?.db_port) === 3306 ? '3306' : 'MISMATCH')
    emit('MARIADB_HOSTNAME', typeof identity?.db_host === 'string' ? identity.db_host : 'UNAVAILABLE')
    emit('LIVE_CONFIGURATION', liveConfigurationReady ? 'READY' : 'INCOMPLETE')
    const preflight = !identityMatches ? 'FAIL' : liveConfigurationReady ? 'PASS' : 'PARTIAL'
    emit('PREFLIGHT', preflight)
    return preflight === 'FAIL' ? 1 : 0
  } catch (error) {
    const code = typeof error?.code === 'string' && /^[A-Z0-9_]+$/.test(error.code)
      ? error.code
      : 'DATABASE_QUERY_FAILED'
    emit('DATABASE_IDENTITY', `FAIL (${code})`)
    emit('LIVE_CONFIGURATION', liveConfigurationReady ? 'READY' : 'INCOMPLETE')
    emit('PREFLIGHT', 'FAIL')
    return 1
  } finally {
    if (db) {
      try { await db.end() } catch { /* Do not print connection details. */ }
    }
  }
}

main().then((exitCode) => {
  process.exitCode = exitCode
}).catch(() => {
  emit('PREFLIGHT', 'FAIL')
  emit('ERROR', 'DIAGNOSTIC_FAILED')
  process.exitCode = 1
})

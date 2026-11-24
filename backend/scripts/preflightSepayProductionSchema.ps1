[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [string]$User,

    [string]$MysqlExe = 'C:\xampp\mysql\bin\mysql.exe'
)

$ErrorActionPreference = 'Stop'
$ExpectedDatabase = 'handmade_shop'
$ExpectedPort = 3306
$MigrationPath = Join-Path $PSScriptRoot '..\migrations\prepared\008_payment_provider_events.sql'

function Write-Check([string]$Name, [bool]$Passed, [string]$Details) {
    $state = if ($Passed) { 'PASS' } else { 'FAIL' }
    Write-Output ("[{0}] {1}: {2}" -f $state, $Name, $Details)
}

if (-not (Test-Path -LiteralPath $MysqlExe -PathType Leaf)) {
    throw "mysql.exe was not found. Pass -MysqlExe; never provide a password as a parameter."
}
if (-not (Test-Path -LiteralPath $MigrationPath -PathType Leaf)) {
    throw "Prepared migration 008 was not found."
}

$migration = Get-Content -LiteralPath $MigrationPath -Raw
$migrationChecks = [ordered]@{
    'payment_id is signed BIGINT and nullable' = [regex]::IsMatch($migration, '(?im)^\s*payment_id\s+BIGINT(?:\(20\))?\s+NULL\b') -and -not [regex]::IsMatch($migration, '(?im)^\s*payment_id\s+BIGINT(?:\(20\))?\s+UNSIGNED')
    'reviewed_by is signed INT and nullable' = [regex]::IsMatch($migration, '(?im)^\s*reviewed_by\s+INT\(11\)\s+NULL\b') -and -not [regex]::IsMatch($migration, '(?im)^\s*reviewed_by\s+INT\(11\)\s+UNSIGNED')
    'payment FK uses SET NULL/RESTRICT' = [regex]::IsMatch($migration, '(?is)CONSTRAINT\s+fk_provider_event_payment\s+FOREIGN KEY\s*\(payment_id\)\s+REFERENCES\s+payments\s*\(id\)\s+ON UPDATE RESTRICT\s+ON DELETE SET NULL')
    'reviewer FK uses RESTRICT/RESTRICT' = [regex]::IsMatch($migration, '(?is)CONSTRAINT\s+fk_provider_event_reviewer\s+FOREIGN KEY\s*\(reviewed_by\)\s+REFERENCES\s+users\s*\(id\)\s+ON UPDATE RESTRICT\s+ON DELETE RESTRICT')
    'Unique key provider/environment/transaction_id' = [regex]::IsMatch($migration, '(?im)UNIQUE KEY\s+uq_provider_environment_transaction\s*\(provider,\s*environment,\s*transaction_id\)')
    'New table uses InnoDB and expected collation' = [regex]::IsMatch($migration, '(?im)\)\s*ENGINE\s*=\s*InnoDB\s+DEFAULT CHARSET\s*=\s*utf8mb4\s+COLLATE\s*=\s*utf8mb4_uca1400_ai_ci\s*;\s*$')
    'Migration contains no destructive or existing-table writes' = -not [regex]::IsMatch($migration, '(?im)^\s*(DROP|ALTER|TRUNCATE|DELETE|UPDATE|INSERT)\b')
}

Write-Output 'SEPAY_PRODUCTION_SCHEMA_PREFLIGHT'
foreach ($item in $migrationChecks.GetEnumerator()) {
    $detail = if ($item.Value) { 'static check passed' } else { 'does not match migration 008' }
    Write-Check ("Migration: {0}" -f $item.Key) $item.Value $detail
}

# This batch contains SELECT statements only. --password has no value so mysql.exe prompts interactively;
# no password is accepted as a script parameter, placed in the command line, or written to a file.
$query = @"
SELECT CONCAT('SERVER|', VERSION(), '|', @@port, '|', COALESCE(DATABASE(), ''), '|', CURRENT_USER());
SELECT CONCAT('TABLE|', TABLE_NAME, '|', COALESCE(ENGINE, ''), '|', COALESCE(TABLE_COLLATION, ''))
  FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = 'handmade_shop' AND TABLE_NAME IN ('users','payments','orders','payment_provider_events')
 ORDER BY TABLE_NAME;
SELECT CONCAT('COLUMN|', TABLE_NAME, '|', COLUMN_NAME, '|', COLUMN_TYPE, '|', IS_NULLABLE, '|', EXTRA)
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = 'handmade_shop'
   AND ((TABLE_NAME = 'users' AND COLUMN_NAME = 'id')
     OR (TABLE_NAME = 'payments' AND COLUMN_NAME IN ('id','order_id'))
     OR (TABLE_NAME = 'orders' AND COLUMN_NAME = 'id'))
 ORDER BY TABLE_NAME, ORDINAL_POSITION;
SELECT CONCAT('FK|', k.TABLE_NAME, '|', k.CONSTRAINT_NAME, '|', k.COLUMN_NAME, '|',
              k.REFERENCED_TABLE_NAME, '.', k.REFERENCED_COLUMN_NAME, '|', r.DELETE_RULE, '|', r.UPDATE_RULE)
  FROM information_schema.KEY_COLUMN_USAGE k
  JOIN information_schema.REFERENTIAL_CONSTRAINTS r
    ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA
   AND r.TABLE_NAME = k.TABLE_NAME
   AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
 WHERE k.CONSTRAINT_SCHEMA = 'handmade_shop'
   AND k.REFERENCED_TABLE_NAME IS NOT NULL
   AND (k.TABLE_NAME IN ('payments','payment_provider_events')
     OR k.REFERENCED_TABLE_NAME IN ('payments','users'))
 ORDER BY k.TABLE_NAME, k.CONSTRAINT_NAME, k.ORDINAL_POSITION;
SELECT CONCAT('INDEX|', TABLE_NAME, '|', INDEX_NAME, '|', NON_UNIQUE, '|',
              GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX SEPARATOR ','))
  FROM information_schema.STATISTICS
 WHERE TABLE_SCHEMA = 'handmade_shop' AND TABLE_NAME IN ('users','orders','payments','payment_provider_events')
 GROUP BY TABLE_NAME, INDEX_NAME, NON_UNIQUE
 ORDER BY INDEX_NAME;
SHOW COLLATION LIKE 'utf8mb4_uca1400_ai_ci';
"@

$mysqlArgs = @(
    '--protocol=tcp', '--host=127.0.0.1', '--port=3306', "--user=$User", '--password',
    '--database=handmade_shop', '--connect-timeout=8', '--batch', '--raw', '--skip-column-names',
    '--default-character-set=utf8mb4', "--execute=$query"
)
Write-Output 'Read-only connection to 127.0.0.1:3306/handmade_shop; mysql.exe will prompt for the password.'
$rows = @(& $MysqlExe @mysqlArgs)
$mysqlExitCode = $LASTEXITCODE
if ($mysqlExitCode -ne 0) {
    Write-Check 'Metadata connection/query' $false "mysql.exe exit code $mysqlExitCode; no database changes were made."
    exit 2
}

$server = $null
$tables = @{}
$columns = @{}
$foreignKeys = @()
$indexes = @()
$collationShowFound = $false
$collationShowCompiled = $false
$collationShowName = ''
$collationShowCharset = ''
foreach ($line in $rows) {
    # SHOW COLLATION returns tab-separated columns in mysql --batch mode, unlike the SELECT marker rows above.
    $showColumns = $line.Split([char]9)
    if ($showColumns.Count -ge 5 -and @('utf8mb4_uca1400_ai_ci','uca1400_ai_ci') -contains $showColumns[0].ToLowerInvariant()) {
        $collationShowFound = $true
        $collationShowCompiled = $showColumns[4] -eq 'Yes'
        $collationShowName = $showColumns[0]
        $collationShowCharset = $showColumns[1]
        continue
    }
    $parts = $line.Split('|')
    switch ($parts[0]) {
        'SERVER' { $server = $parts }
        'TABLE' { $tables[$parts[1]] = @{ Engine = $parts[2]; Collation = $parts[3] } }
        'COLUMN' { $columns["$($parts[1]).$($parts[2])"] = @{ Type = $parts[3].ToLowerInvariant(); Nullable = $parts[4]; Extra = $parts[5].ToLowerInvariant() } }
        'FK' { $foreignKeys += ,@{ Table = $parts[1]; Name = $parts[2]; Column = $parts[3]; Target = $parts[4]; Delete = $parts[5]; Update = $parts[6] } }
        'INDEX' { $indexes += ,@{ Table = $parts[1]; Name = $parts[2]; NonUnique = $parts[3]; Columns = $parts[4] } }
    }
}

$serverOk = $server -and $server.Count -ge 5 -and $server[2] -eq "$ExpectedPort" -and $server[3] -eq $ExpectedDatabase -and $server[1] -match '^11\.5\.2.*MariaDB'
Write-Check 'Server/database identity' ([bool]$serverOk) $(if ($server) { "version=$($server[1]); port=$($server[2]); database=$($server[3]); current_user=$($server[4])" } else { 'no server identity row returned' })

$baseTablesOk = @('users','orders','payments') | Where-Object { -not $tables.ContainsKey($_) } | Measure-Object | Select-Object -ExpandProperty Count
Write-Check 'Required business tables exist' ($baseTablesOk -eq 0) $(if ($baseTablesOk -eq 0) { 'users, orders, payments all exist' } else { 'at least one required table is missing' })
$eventAbsent = -not $tables.ContainsKey('payment_provider_events')
Write-Check 'payment_provider_events does not exist yet' $eventAbsent $(if ($eventAbsent) { 'pre-migration condition met' } else { 'table already exists; stop and do not rerun migration' })

$usersTypeOk = $columns.ContainsKey('users.id') -and $columns['users.id'].Type -match '^int\(11\)$'
$paymentsTypeOk = $columns.ContainsKey('payments.id') -and $columns['payments.id'].Type -match '^bigint\(20\)$'
$paymentsOrderTypeOk = $columns.ContainsKey('payments.order_id') -and $columns['payments.order_id'].Type -match '^bigint\(20\)$'
$ordersTypeOk = $columns.ContainsKey('orders.id') -and $columns['orders.id'].Type -match '^bigint\(20\)$'
Write-Check 'users.id matches signed reviewed_by INT' $usersTypeOk $(if ($usersTypeOk) { $columns['users.id'].Type } else { if ($columns.ContainsKey('users.id')) { $columns['users.id'].Type } else { 'users.id was not readable' } })
Write-Check 'payments.id matches signed payment_id BIGINT' $paymentsTypeOk $(if ($paymentsTypeOk) { $columns['payments.id'].Type } else { if ($columns.ContainsKey('payments.id')) { $columns['payments.id'].Type } else { 'payments.id was not readable' } })
Write-Check 'payments.order_id is signed BIGINT' $paymentsOrderTypeOk $(if ($paymentsOrderTypeOk) { $columns['payments.order_id'].Type } else { if ($columns.ContainsKey('payments.order_id')) { $columns['payments.order_id'].Type } else { 'payments.order_id was not readable' } })
$ordersTypeOk = $ordersTypeOk -and $paymentsOrderTypeOk -and $columns['orders.id'].Type -eq $columns['payments.order_id'].Type
Write-Check 'orders.id matches payments.order_id' $ordersTypeOk $(if ($ordersTypeOk) { $columns['orders.id'].Type } else { 'type or signedness differs/is unreadable' })

$parentsEngineOk = @('users','orders','payments') | Where-Object { -not $tables.ContainsKey($_) -or $tables[$_].Engine -ne 'InnoDB' } | Measure-Object | Select-Object -ExpandProperty Count
Write-Check 'Related tables use an FK-capable engine' ($parentsEngineOk -eq 0) $(if ($parentsEngineOk -eq 0) { 'users, orders, payments use InnoDB' } else { 'a table is not InnoDB or metadata is unreadable' })
$collationOk = @('users','orders','payments') | Where-Object { -not $tables.ContainsKey($_) -or $tables[$_].Collation -ne 'utf8mb4_uca1400_ai_ci' } | Measure-Object | Select-Object -ExpandProperty Count
$utf8mb4CollationEvidence = @('users','orders','payments') | Where-Object { $tables.ContainsKey($_) -and $tables[$_].Collation -eq 'utf8mb4_uca1400_ai_ci' }
$targetCollationAvailable = $collationShowFound -and $collationShowCompiled -and (@($utf8mb4CollationEvidence).Count -gt 0)
$collationEvidence = if ($targetCollationAvailable) {
    "SHOW COLLATION returned compiled alias '$collationShowName' (Charset='$collationShowCharset'); existing utf8mb4 table '$($utf8mb4CollationEvidence[0])' proves this collation is supported for utf8mb4."
} elseif (-not $collationShowFound) {
    'SHOW COLLATION did not return either recognized UCA 14 alias.'
} elseif (-not $collationShowCompiled) {
    "SHOW COLLATION returned '$collationShowName' but Compiled was not Yes."
} else {
    "SHOW COLLATION returned '$collationShowName' (Charset='$collationShowCharset'), but no existing users/orders/payments table confirmed utf8mb4_uca1400_ai_ci; utf8mb4 compatibility remains unverified."
}
Write-Check 'Migration collation is available for utf8mb4' $targetCollationAvailable $collationEvidence
if ($collationOk -eq 0) { Write-Output 'INFO: users, orders, payments use utf8mb4_uca1400_ai_ci.' }
else { Write-Output 'INFO: Existing table collations differ; see TABLE rows. Numeric FK compatibility does not require matching table collations.' }

$usersPrimaryOk = [bool]($indexes | Where-Object { $_.Table -eq 'users' -and $_.Name -eq 'PRIMARY' -and $_.NonUnique -eq '0' -and $_.Columns -eq 'id' })
$paymentsPrimaryOk = [bool]($indexes | Where-Object { $_.Table -eq 'payments' -and $_.Name -eq 'PRIMARY' -and $_.NonUnique -eq '0' -and $_.Columns -eq 'id' })
$ordersPrimaryOk = [bool]($indexes | Where-Object { $_.Table -eq 'orders' -and $_.Name -eq 'PRIMARY' -and $_.NonUnique -eq '0' -and $_.Columns -eq 'id' })
Write-Check 'Referenced IDs are primary keys' ($usersPrimaryOk -and $paymentsPrimaryOk -and $ordersPrimaryOk) 'users.id, payments.id and orders.id must each be PRIMARY KEY.'
$idsAutoIncrement = $columns.ContainsKey('users.id') -and $columns['users.id'].Extra -match 'auto_increment' -and $columns.ContainsKey('payments.id') -and $columns['payments.id'].Extra -match 'auto_increment' -and $columns.ContainsKey('orders.id') -and $columns['orders.id'].Extra -match 'auto_increment'
Write-Check 'Existing IDs are AUTO_INCREMENT' $idsAutoIncrement 'users.id, payments.id and orders.id are checked.'

$paymentsOrderFk = $foreignKeys | Where-Object { $_.Table -eq 'payments' -and $_.Column -eq 'order_id' -and $_.Target -eq 'orders.id' -and $_.Delete -eq 'CASCADE' -and $_.Update -eq 'RESTRICT' }
Write-Check 'Existing FK payments.order_id' ([bool]$paymentsOrderFk) $(if ($paymentsOrderFk) { 'references orders.id; ON DELETE CASCADE, ON UPDATE RESTRICT' } else { 'relationship/rules differ from supplied schema; inspect FK metadata below' })

$eventUnique = [bool]($indexes | Where-Object { $_.Table -eq 'payment_provider_events' -and $_.Name -eq 'uq_provider_environment_transaction' -and $_.NonUnique -eq '0' -and $_.Columns -eq 'provider,environment,transaction_id' })
if ($eventAbsent) { Write-Check 'Event unique index definition' $migrationChecks['Unique key provider/environment/transaction_id'] 'the table is absent; static migration definition was checked above.' }
else { Write-Check 'Existing event unique index' $eventUnique 'expected ordered columns: provider, environment, transaction_id.' }

Write-Output '--- Read metadata (structure only; no customer rows) ---'
foreach ($name in @('users','orders','payments','payment_provider_events')) {
    if ($tables.ContainsKey($name)) { Write-Output ("TABLE|{0}|{1}|{2}" -f $name, $tables[$name].Engine, $tables[$name].Collation) }
}
foreach ($fk in $foreignKeys) { Write-Output ("FK|{0}|{1}|{2}|{3}|DELETE={4}|UPDATE={5}" -f $fk.Table,$fk.Name,$fk.Column,$fk.Target,$fk.Delete,$fk.Update) }
foreach ($idx in $indexes) { Write-Output ("INDEX|{0}|{1}|NON_UNIQUE={2}|COLUMNS={3}" -f $idx.Table,$idx.Name,$idx.NonUnique,$idx.Columns) }

$runtimeChecks = $serverOk -and $baseTablesOk -eq 0 -and $eventAbsent -and $usersTypeOk -and $paymentsTypeOk -and $paymentsOrderTypeOk -and $ordersTypeOk -and $parentsEngineOk -eq 0 -and $targetCollationAvailable -and $usersPrimaryOk -and $paymentsPrimaryOk -and $ordersPrimaryOk -and $idsAutoIncrement -and [bool]$paymentsOrderFk
$overall = $runtimeChecks -and (($migrationChecks.Values | Where-Object { -not $_ } | Measure-Object).Count -eq 0)
$resultLabel = if ($overall) { 'SEPAY_PRODUCTION_SCHEMA_PREFLIGHT: PASS' } else { 'SEPAY_PRODUCTION_SCHEMA_PREFLIGHT: FAIL' }
Write-Output $resultLabel
if (-not $overall) { exit 1 }
exit 0

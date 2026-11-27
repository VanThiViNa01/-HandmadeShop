[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$projectRoot = 'D:\HandmadeShop'
$backendRoot = Join-Path $projectRoot 'backend'
$frontendRoot = Join-Path $projectRoot 'frontend'
$instanceRoot = 'D:\HandmadeShop_LoyaltyBackups\sepay_mariadb_lts_rehearsal_20261127'
$mariaDbBinary = Join-Path $instanceRoot 'mariadb-11.8.10-winx64\bin\mariadbd.exe'
$mariaDbConfig = Join-Path $instanceRoot 'instance_3310\data\my.ini'
$expectedDataDir = Join-Path $instanceRoot 'instance_3310\data'
$nodeExe = (Get-Command node.exe -ErrorAction Stop).Source

function Get-ProjectPortListeners([int]$Port) {
    @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)
}

function Get-ProcessDetails([int]$ProcessId) {
    Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction Stop
}

function Wait-ForPort([int]$Port, [int]$Seconds = 30) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    do {
        $listeners = Get-ProjectPortListeners $Port
        if ($listeners.Count -gt 0) { return $listeners }
        Start-Sleep -Milliseconds 400
    } while ((Get-Date) -lt $deadline)
    throw "Timed out waiting for local port $Port."
}

function Normalize-Path([string]$Path) {
    [System.IO.Path]::GetFullPath($Path).TrimEnd('\').ToLowerInvariant()
}

if (!(Test-Path -LiteralPath $mariaDbBinary) -or !(Test-Path -LiteralPath $mariaDbConfig)) {
    throw 'The verified MariaDB 11.8.10 binary or configuration is missing.'
}
$version = (& $mariaDbBinary --version 2>&1 | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $version -notmatch '11\.8\.10') {
    throw 'MariaDB binary version check failed.'
}
$config = Get-Content -LiteralPath $mariaDbConfig
$expectedSettings = @{
    basedir = Join-Path $instanceRoot 'mariadb-11.8.10-winx64'
    datadir = $expectedDataDir
    port = '3310'
    'bind-address' = '127.0.0.1'
}
foreach ($name in $expectedSettings.Keys) {
    $line = $config | Where-Object { $_ -match "^\s*$([regex]::Escape($name))\s*=" } | Select-Object -First 1
    if (!$line) { throw "MariaDB config is missing $name." }
    $actual = ($line -split '=', 2)[1].Trim().Trim('"').Replace('/', '\')
    $expected = ([string]$expectedSettings[$name]).Replace('/', '\')
    if ($name -in @('basedir', 'datadir')) {
        if ((Normalize-Path $actual) -ne (Normalize-Path $expected)) { throw "MariaDB config $name does not match the approved instance." }
    } elseif ($actual -ne $expected) {
        throw "MariaDB config $name does not match the approved instance."
    }
}

$dbListeners = Get-ProjectPortListeners 3310
if ($dbListeners.Count -gt 0) {
    foreach ($listener in $dbListeners) {
        $process = Get-ProcessDetails ([int]$listener.OwningProcess)
        if ($process.ExecutablePath -ine $mariaDbBinary -or $process.CommandLine -notmatch [regex]::Escape($mariaDbConfig)) {
            throw 'Port 3310 belongs to a different process or MariaDB configuration; refusing to continue.'
        }
    }
} else {
    $otherDbProcesses = @(Get-Process -Name mariadbd, mysqld -ErrorAction SilentlyContinue)
    foreach ($candidate in $otherDbProcesses) {
        $details = Get-ProcessDetails ([int]$candidate.Id)
        if ($details.CommandLine -match [regex]::Escape($mariaDbConfig) -or $details.CommandLine -match [regex]::Escape($expectedDataDir)) {
            throw 'The approved MariaDB datadir is already in use without a 3310 listener; refusing to start a duplicate.'
        }
    }
    Start-Process -FilePath $mariaDbBinary -ArgumentList @("--defaults-file=$mariaDbConfig") -WorkingDirectory (Split-Path $mariaDbBinary) -WindowStyle Hidden | Out-Null
    $dbListeners = Wait-ForPort 3310
}

$savedEnvironment = @{}
foreach ($name in @('DB_HOST', 'DB_PORT', 'DB_NAME', 'PORT')) {
    $savedEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}
try {
    $env:DB_HOST = '127.0.0.1'
    $env:DB_PORT = '3310'
    $env:DB_NAME = 'handmade_shop'
    $env:PORT = '3000'
    $probe = @'
const db = require('./src/config/database');
const { assertTierSchemaReady } = require('./src/services/loyaltyService');
(async () => {
  const c = await db.getConnection();
  try {
    const [identity] = await c.query('SELECT DATABASE() AS db_name, @@port AS db_port, @@datadir AS db_datadir, VERSION() AS db_version');
    const [tables] = await c.query("SELECT TABLE_NAME AS table_name, ENGINE AS engine FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE'");
    const tierEnabled = process.env.LOYALTY_MEMBERSHIP_TIERS_ENABLED === '1';
    if (tierEnabled) await assertTierSchemaReady(c);
    const expected = ['loyalty_accounts','loyalty_point_transactions','loyalty_rewards','loyalty_redemptions','loyalty_settings','loyalty_membership_configs','loyalty_membership_tier_rules','loyalty_membership_config_history'];
    const names = new Set(tables.map(x => x.table_name));
    const missing = expected.filter(x => !names.has(x));
    const result = { identity: identity[0], tableCount: tables.length, engines: [...new Set(tables.map(x => x.engine))], missingLoyaltyTables: missing, tierEnabled };
    console.log(JSON.stringify(result));
    if (identity[0].db_name !== 'handmade_shop' || Number(identity[0].db_port) !== 3310 || !identity[0].db_datadir.toLowerCase().includes('instance_3310') || tables.length !== 33 || missing.length || (tierEnabled && tables.some(x => x.engine !== 'InnoDB'))) process.exitCode = 2;
  } finally { c.release(); await db.end(); }
})().catch(async e => { console.error('DB_PREFLIGHT_FAILED:' + (e.code || 'DB_ERROR')); try { await db.end(); } catch {} process.exitCode = 1; });
'@
    Push-Location $backendRoot
    try {
        $probeOutput = @(& $nodeExe -e $probe 2>&1)
        if ($LASTEXITCODE -ne 0) { throw 'Read-only MariaDB/Loyalty preflight failed.' }
        $identity = ($probeOutput | Where-Object { $_ -match '^\{' } | Select-Object -Last 1) | ConvertFrom-Json
        if (!$identity -or $identity.identity.db_name -ne 'handmade_shop' -or [int]$identity.identity.db_port -ne 3310 -or [int]$identity.tableCount -ne 33) {
            throw 'MariaDB runtime identity is not the approved HandmadeShop instance.'
        }
        Write-Host 'MariaDB 3310: verified handmade_shop (33 tables).'
    } finally { Pop-Location }

    $backendListeners = Get-ProjectPortListeners 3000
    if ($backendListeners.Count -gt 0) {
        foreach ($listener in $backendListeners) {
            $process = Get-ProcessDetails ([int]$listener.OwningProcess)
            if ($process.Name -ne 'node.exe' -or $process.CommandLine -notmatch 'src[\\/]server\.js') {
                throw 'Port 3000 is occupied by an unverified process; refusing to start a duplicate.'
            }
        }
    } else {
        Start-Process -FilePath $nodeExe -ArgumentList @('src/server.js') -WorkingDirectory $backendRoot -WindowStyle Hidden | Out-Null
        $backendListeners = Wait-ForPort 3000
    }
    $backendHealth = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/test-db' -TimeoutSec 15
    if ($backendHealth.success -ne $true) { throw 'Backend database health check failed.' }
    $recommendations = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/recommendations/for-you' -TimeoutSec 20
    $items = @($recommendations.data)
    if ($recommendations.success -ne $true -or $items.Count -gt 6 -or ($items | Where-Object { !$_.reason -or !$_.reason_code }).Count -gt 0) {
        throw 'Recommendation API did not return the updated response structure.'
    }
    Write-Host ("Backend 3000: healthy; recommendations mode={0}, items={1}." -f $recommendations.mode, $items.Count)

    $frontendListeners = Get-ProjectPortListeners 5173
    if ($frontendListeners.Count -gt 0) {
        foreach ($listener in $frontendListeners) {
            $process = Get-ProcessDetails ([int]$listener.OwningProcess)
            if ($process.Name -ne 'node.exe' -or $process.CommandLine -notmatch [regex]::Escape((Join-Path $frontendRoot 'node_modules'))) {
                throw 'Port 5173 is occupied by an unverified process; refusing to start a duplicate.'
            }
        }
    } else {
        $vite = Join-Path $frontendRoot 'node_modules\vite\bin\vite.js'
        if (!(Test-Path -LiteralPath $vite)) { throw 'Project Vite executable is missing.' }
        Start-Process -FilePath $nodeExe -ArgumentList @($vite, '--host', '127.0.0.1', '--port', '5173', '--strictPort') -WorkingDirectory $frontendRoot -WindowStyle Hidden | Out-Null
        $frontendListeners = Wait-ForPort 5173
    }
    $page = Invoke-WebRequest -Uri 'http://127.0.0.1:5173/' -TimeoutSec 15 -UseBasicParsing
    if ([int]$page.StatusCode -ne 200 -or $page.Content -notmatch 'Len Nhà Mình') { throw 'Frontend health check failed.' }
    Write-Host 'Frontend 5173: healthy (Len Nhà Mình).'
} finally {
    foreach ($name in @('DB_HOST', 'DB_PORT', 'DB_NAME', 'PORT')) {
        [Environment]::SetEnvironmentVariable($name, $savedEnvironment[$name], 'Process')
    }
}


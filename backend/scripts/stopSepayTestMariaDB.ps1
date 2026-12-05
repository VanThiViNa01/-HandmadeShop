[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$root = 'D:\HandmadeShop_SePayTest\instance_20261203_v2'
$pidFile = Join-Path $root 'run\mariadb.pid'
$errorLog = Join-Path $root 'logs\mariadb.err'
$runtime = 'D:\HandmadeShop_LoyaltyBackups\sepay_mariadb_lts_rehearsal_20261127\mariadb-11.8.10-winx64\bin'
$admin = Join-Path $runtime 'mariadb-admin.exe'
$client = Join-Path $runtime 'mariadb.exe'
$port = 13308

if (!(Test-Path $pidFile)) { throw 'No MariaDB Test PID file; refusing to guess which process to stop.' }
foreach ($path in @('D:\HandmadeShop_SePayTest',$root,(Join-Path $root 'data'),(Join-Path $root 'my.ini'))) {
    $item = Get-Item -LiteralPath $path -Force -ErrorAction Stop
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "Test instance path is a reparse point: $path" }
}
$pidValue = 0
if (![int]::TryParse((Get-Content -LiteralPath $pidFile -Raw).Trim(),[ref]$pidValue)) { throw 'MariaDB Test PID file is invalid.' }
$proc = Get-Process -Id $pidValue -ErrorAction Stop
if ($proc.ProcessName -notin @('mariadbd','mysqld')) {
    throw 'PID file does not point to a MariaDB server process; no shutdown request sent.'
}
$processPath = [string]$proc.Path
if ($processPath -and $processPath -ine 'D:\HandmadeShop_LoyaltyBackups\sepay_mariadb_lts_rehearsal_20261127\mariadb-11.8.10-winx64\bin\mariadbd.exe') {
    throw 'PID file points to a different executable; no shutdown request sent.'
}
$listenerOwners = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction Stop | Select-Object -ExpandProperty OwningProcess -Unique)
if ($listenerOwners.Count -ne 1 -or [int]$listenerOwners[0] -ne $pidValue) {
    throw 'PID file and 13308 listener do not identify the same process; no shutdown request sent.'
}

$tcp = [System.Net.Sockets.TcpClient]::new()
try {
    $task = $tcp.BeginConnect('127.0.0.1',$port,$null,$null)
    if (!$task.AsyncWaitHandle.WaitOne(1000)) { throw 'PID exists but 127.0.0.1:13308 is not listening; refusing to issue an unverified shutdown.' }
    $tcp.EndConnect($task)
} finally { $tcp.Dispose() }

$identityLines = @(& $client --protocol=tcp --host=127.0.0.1 --port=$port --user=sepay_test_admin --password --database=handmade_sepay_test --batch --skip-column-names --execute "SELECT JSON_OBJECT('database', DATABASE(), 'port', @@port, 'version', @@version, 'basedir', @@basedir, 'datadir', @@datadir, 'account', CURRENT_USER())")
if ($LASTEXITCODE -ne 0 -or $identityLines.Count -ne 1) { throw 'Could not authenticate and verify the Test database identity; no shutdown request sent.' }
$identity = $null
try { $identity = $identityLines[0].ToString() | ConvertFrom-Json -ErrorAction Stop }
catch { throw 'Authenticated identity query did not return valid JSON; no shutdown request sent.' }
$normalizedData = ([string]$identity.datadir).Replace('\','/').TrimEnd('/').ToLowerInvariant()
$normalizedBase = ([string]$identity.basedir).Replace('\','/').TrimEnd('/').ToLowerInvariant()
$mismatches = @()
if ([string]$identity.database -cne 'handmade_sepay_test') { $mismatches += 'database' }
if ([int]$identity.port -ne 13308) { $mismatches += 'port' }
if ([string]$identity.version -notmatch '^11\.8\.10-MariaDB') { $mismatches += 'version' }
if ($normalizedBase -cne 'd:/handmadeshop_loyaltybackups/sepay_mariadb_lts_rehearsal_20261127/mariadb-11.8.10-winx64') { $mismatches += 'basedir' }
if ($normalizedData -cne 'd:/handmadeshop_sepaytest/instance_20261203_v2/data') { $mismatches += 'datadir' }
if ([string]$identity.account -notmatch '^sepay_test_admin@127\.0\.0\.1$') { $mismatches += 'account' }
if ($mismatches.Count) {
    throw ('Authenticated SQL identity mismatch in field(s): ' + ($mismatches -join ', ') + '. No shutdown request sent.')
}

& $admin --protocol=tcp --host=127.0.0.1 --port=$port --user=sepay_test_admin --password shutdown
if ($LASTEXITCODE -ne 0) { throw 'Authenticated MariaDB shutdown command failed; no forced termination was attempted.' }
try { Wait-Process -Id $pidValue -Timeout 30 -ErrorAction Stop } catch { throw 'MariaDB shutdown was requested but the process did not exit in 30 seconds; do not force-kill it.' }

$listener = [System.Net.Sockets.TcpClient]::new()
try {
    $attempt = $listener.BeginConnect('127.0.0.1',$port,$null,$null)
    if ($attempt.AsyncWaitHandle.WaitOne(500)) { try { $listener.EndConnect($attempt); throw 'Port 13308 remains open after shutdown.' } catch [System.Net.Sockets.SocketException] { } }
} finally { $listener.Dispose() }

$logText = if (Test-Path $errorLog) { Get-Content -LiteralPath $errorLog -Raw } else { '' }
if ($logText -notmatch 'Shutdown complete|Normal shutdown') { throw 'Process exited, but the Test error log does not confirm clean shutdown.' }
Write-Host 'SEPAY_TEST_SHUTDOWN: PASS (authenticated shutdown, PID exited, 13308 closed, clean-shutdown log found).'

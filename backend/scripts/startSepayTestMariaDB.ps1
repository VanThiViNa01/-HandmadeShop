[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$root = 'D:\HandmadeShop_SePayTest\instance_20261203_v2'
$ini = Join-Path $root 'my.ini'
$data = Join-Path $root 'data'
$pidFile = Join-Path $root 'run\mariadb.pid'
$errorLog = Join-Path $root 'logs\mariadb.err'
$runtime = 'D:\HandmadeShop_LoyaltyBackups\sepay_mariadb_lts_rehearsal_20261127\mariadb-11.8.10-winx64\bin'
$server = Join-Path $runtime 'mariadbd.exe'
$client = Join-Path $runtime 'mariadb.exe'
$port = 13308

if (!(Test-Path $ini) -or !(Test-Path (Join-Path $data 'mysql'))) { throw 'New Test instance is not initialized; run initializeSepayTestMariaDB.ps1 once.' }
if (!(Test-Path $server) -or !(Test-Path $client)) { throw 'Approved MariaDB 11.8.10 binary is missing.' }
foreach ($path in @('D:\HandmadeShop_SePayTest',$root,$data,$ini)) {
    $item = Get-Item -LiteralPath $path -Force -ErrorAction Stop
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "Test instance path is a reparse point: $path" }
}
$resolvedData = (Resolve-Path $data).Path.TrimEnd('\').Replace('\','/').ToLowerInvariant()
if ($resolvedData -ne 'd:/handmadeshop_sepaytest/instance_20261203_v2/data') { throw 'Resolved datadir does not match the approved Test instance.' }

$tcp = [System.Net.Sockets.TcpClient]::new()
try {
    $task = $tcp.BeginConnect('127.0.0.1',$port,$null,$null)
    if ($task.AsyncWaitHandle.WaitOne(500)) { try { $tcp.EndConnect($task); throw 'Port 13308 is already open; refusing to start a duplicate.' } catch [System.Net.Sockets.SocketException] { } }
} finally { $tcp.Dispose() }

if (Test-Path $pidFile) {
    $pidValue = 0
    if (![int]::TryParse((Get-Content -LiteralPath $pidFile -Raw).Trim(),[ref]$pidValue)) {
        throw 'PID file is unreadable; refusing to start or alter it.'
    }
    $existing = Get-Process -Id $pidValue -ErrorAction SilentlyContinue
    if ($existing) { throw 'PID file belongs to a live process; refusing to start or stop it automatically.' }
    $archiveName = 'mariadb.pid.stale-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff')
    $archivePath = Join-Path (Split-Path -Parent $pidFile) $archiveName
    if (Test-Path -LiteralPath $archivePath) { throw 'Stale PID archive path already exists; refusing to overwrite it.' }
    Move-Item -LiteralPath $pidFile -Destination $archivePath -ErrorAction Stop
    Write-Host 'Archived a stale PID file after confirming its process is absent and port 13308 is closed.'
}

$stdout = Join-Path $root 'logs\mariadbd.stdout.log'
$stderr = Join-Path $root 'logs\mariadbd.stderr.log'
$proc = Start-Process -FilePath $server -ArgumentList @("--defaults-file=$ini",'--console') -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
$deadline = (Get-Date).AddSeconds(45)
$connected = $false
do {
    if ($proc.HasExited) { throw "MariaDB Test exited with code $($proc.ExitCode); inspect only the Test log files." }
    $clientProbe = [System.Net.Sockets.TcpClient]::new()
    try {
        $attempt = $clientProbe.BeginConnect('127.0.0.1',$port,$null,$null)
        if ($attempt.AsyncWaitHandle.WaitOne(250)) { $clientProbe.EndConnect($attempt); $connected = $true }
    } catch { } finally { $clientProbe.Dispose() }
    if (!$connected) { Start-Sleep -Milliseconds 250 }
} while (!$connected -and (Get-Date) -lt $deadline)
if (!$connected) { throw 'MariaDB Test did not listen on 127.0.0.1:13308 within 45 seconds.' }

Write-Host 'MariaDB Test listener is open on 127.0.0.1:13308.'
Write-Host 'Now verify the database identity with the authenticated client:'
$identityLines = @(& $client --protocol=tcp --host=127.0.0.1 --port=$port --user=sepay_test_admin --password --database=handmade_sepay_test --batch --skip-column-names --execute "SELECT JSON_OBJECT('database', DATABASE(), 'port', @@port, 'version', @@version, 'datadir', @@datadir, 'account', CURRENT_USER())")
if ($LASTEXITCODE -ne 0) { throw 'Authenticated identity query failed; use the Test-only error log and do not connect this launcher to another instance.' }
if ($identityLines.Count -ne 1) { throw 'Authenticated identity query returned an unexpected result shape.' }
$identity = $null
try { $identity = $identityLines[0].ToString() | ConvertFrom-Json -ErrorAction Stop }
catch { throw 'Authenticated identity query did not return valid JSON; no other instance was modified.' }
$normalizedData = ([string]$identity.datadir).Replace('\','/').TrimEnd('/').ToLowerInvariant()
$mismatches = @()
if ([string]$identity.database -cne 'handmade_sepay_test') { $mismatches += 'database' }
if ([int]$identity.port -ne 13308) { $mismatches += 'port' }
if ([string]$identity.version -notmatch '^11\.8\.10-MariaDB') { $mismatches += 'version' }
if ($normalizedData -cne 'd:/handmadeshop_sepaytest/instance_20261203_v2/data') { $mismatches += 'datadir' }
if ([string]$identity.account -notmatch '^sepay_test_admin@127\.0\.0\.1$') { $mismatches += 'account' }
if ($mismatches.Count) {
    throw ('Authenticated SQL identity mismatch in field(s): ' + ($mismatches -join ', ') + '. No other instance was modified.')
}
if (Test-Path $errorLog) { Get-Content -LiteralPath $errorLog -Tail 8 }

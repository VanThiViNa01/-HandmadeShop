[CmdletBinding()]
param([switch]$Resume)

$ErrorActionPreference = 'Stop'

$instanceRoot = 'D:\HandmadeShop_SePayTest\instance_20261203_v2'
$dataDir = Join-Path $instanceRoot 'data'
$logsDir = Join-Path $instanceRoot 'logs'
$runDir = Join-Path $instanceRoot 'run'
$tmpDir = Join-Path $instanceRoot 'tmp'
$myIni = Join-Path $instanceRoot 'my.ini'
$runtimeRoot = 'D:\HandmadeShop_LoyaltyBackups\sepay_mariadb_lts_rehearsal_20261127\mariadb-11.8.10-winx64'
$binDir = Join-Path $runtimeRoot 'bin'
$installer = Join-Path $binDir 'mysql_install_db.exe'
$server = Join-Path $binDir 'mariadbd.exe'
$nodeScript = Join-Path $PSScriptRoot 'provisionSepayTestDb.cjs'
$port = 13308
$passwordPointers = [System.Collections.Generic.List[IntPtr]]::new()
$startedProcess = $null
$bootstrapSucceeded = $false
$rootPassword = $null
$adminPassword = $null
$appPassword = $null

function Assert-TcpPortFree([int]$TargetPort) {
    $client = [System.Net.Sockets.TcpClient]::new()
    try {
        $task = $client.BeginConnect('127.0.0.1', $TargetPort, $null, $null)
        if ($task.AsyncWaitHandle.WaitOne(700)) {
            try { $client.EndConnect($task); throw "Port $TargetPort is already accepting connections." }
            catch [System.Net.Sockets.SocketException] { }
        }
    } finally { $client.Dispose() }
}

function ConvertFrom-SecureInput([System.Security.SecureString]$Value, [string]$Label) {
    if ($null -eq $Value) { throw "$Label was not entered." }
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Value)
    $passwordPointers.Add($pointer)
    $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    if ($plain.Length -lt 24 -or $plain.Length -gt 128 -or $plain -notmatch '^[A-Za-z0-9!@#$%^&*._+-]+$') {
        throw ($Label + ' must be 24 to 128 characters using letters, numbers, or the approved password characters.')
    }
    return $plain
}

try {
    $instanceExists = Test-Path -LiteralPath $instanceRoot
    if ($instanceExists -and !$Resume) {
        throw 'An initialized Test path already exists. Use -Resume only after reviewing its state; initialization will not overwrite it.'
    }
    if (!$instanceExists -and $Resume) { throw '-Resume requires the existing approved Test instance path.' }
    if (!(Test-Path -LiteralPath $runtimeRoot) -or !(Test-Path -LiteralPath $installer) -or !(Test-Path -LiteralPath $server)) {
        throw 'The approved MariaDB 11.8.10 runtime or required binaries are missing.'
    }
    $runtimeResolved = (Resolve-Path -LiteralPath $runtimeRoot).Path.TrimEnd('\')
    $approvedRuntime = 'D:\HandmadeShop_LoyaltyBackups\sepay_mariadb_lts_rehearsal_20261127\mariadb-11.8.10-winx64'
    if ($runtimeResolved -ine $approvedRuntime) { throw 'MariaDB runtime path did not resolve to the approved 11.8.10 binary directory.' }

    # The approved instance parent may not exist yet. Check every existing
    # component without requiring the future target directory to pre-exist.
    $approvedParent = 'D:\HandmadeShop_SePayTest'
    if (Test-Path -LiteralPath $approvedParent) {
        $parentItem = Get-Item -LiteralPath $approvedParent -Force -ErrorAction Stop
        if (($parentItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw 'The approved Test parent is a reparse point; refusing to use it.'
        }
    }
    $runtimeItem = Get-Item -LiteralPath $runtimeResolved -Force -ErrorAction Stop
    if (($runtimeItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw 'The approved MariaDB runtime path is a reparse point; refusing to use it.'
    }

    $version = (& $server --version 2>&1 | Select-Object -First 1 | Out-String).Trim()
    if ($version -notmatch '11\.8\.10-MariaDB') { throw 'The selected server binary is not MariaDB 11.8.10.' }

    if ($Resume) {
        foreach ($path in @($instanceRoot,$dataDir,$logsDir,$runDir,$tmpDir,$myIni,(Join-Path $dataDir 'mysql'))) {
            if (!(Test-Path -LiteralPath $path)) { throw "Resume preflight is missing an expected initialized path: $path" }
            $item = Get-Item -LiteralPath $path -Force -ErrorAction Stop
            if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "Resume path is a reparse point: $path" }
        }
        $existingConfig = Get-Content -LiteralPath $myIni -Raw
        foreach ($requiredConfig in @(
            'basedir=D:/HandmadeShop_LoyaltyBackups/sepay_mariadb_lts_rehearsal_20261127/mariadb-11.8.10-winx64',
            'datadir=D:/HandmadeShop_SePayTest/instance_20261203_v2/data',
            'port=13308', 'bind-address=127.0.0.1', 'skip-name-resolve=ON',
            'pid-file=D:/HandmadeShop_SePayTest/instance_20261203_v2/run/mariadb.pid',
            'log-error=D:/HandmadeShop_SePayTest/instance_20261203_v2/logs/mariadb.err',
            'tmpdir=D:/HandmadeShop_SePayTest/instance_20261203_v2/tmp'
        )) {
            if (!$existingConfig.Contains($requiredConfig)) { throw "Resume my.ini does not contain an approved setting: $requiredConfig" }
        }
        if ($existingConfig -match '(?im)^\s*skip-grant-tables\b') { throw 'Resume blocked: skip-grant-tables is forbidden.' }
    }
    else {
        Assert-TcpPortFree $port
    }

    $rootSecure = Read-Host 'Root password for this new Test instance (save it in your password manager first)' -AsSecureString
    $adminSecure = Read-Host 'Password for sepay_test_admin (save it in your password manager first)' -AsSecureString
    $appSecure = Read-Host 'Password for sepay_test_app (save it in your password manager first)' -AsSecureString
    $rootPassword = ConvertFrom-SecureInput $rootSecure 'Root password'
    $adminPassword = ConvertFrom-SecureInput $adminSecure 'Admin password'
    $appPassword = ConvertFrom-SecureInput $appSecure 'Application password'
    if ($rootPassword -ceq $adminPassword -or $rootPassword -ceq $appPassword -or $adminPassword -ceq $appPassword) {
        throw 'Use three different passwords for root, Test admin, and Test application.'
    }

    if (!$Resume) {
    New-Item -ItemType Directory -Path $instanceRoot,$dataDir,$logsDir,$runDir,$tmpDir -ErrorAction Stop | Out-Null
    foreach ($path in @($instanceRoot,$dataDir,$logsDir,$runDir,$tmpDir)) {
        $item = Get-Item -LiteralPath $path -Force -ErrorAction Stop
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "New Test path unexpectedly became a reparse point: $path"
        }
    }
    $config = @"
[client]
host=127.0.0.1
port=13308
protocol=tcp
default-character-set=utf8mb4

[mysqld]
basedir=D:/HandmadeShop_LoyaltyBackups/sepay_mariadb_lts_rehearsal_20261127/mariadb-11.8.10-winx64
datadir=D:/HandmadeShop_SePayTest/instance_20261203_v2/data
port=13308
bind-address=127.0.0.1
skip-name-resolve=ON
server-id=13308
pid-file=D:/HandmadeShop_SePayTest/instance_20261203_v2/run/mariadb.pid
log-error=D:/HandmadeShop_SePayTest/instance_20261203_v2/logs/mariadb.err
tmpdir=D:/HandmadeShop_SePayTest/instance_20261203_v2/tmp
character-set-server=utf8mb4
collation-server=utf8mb4_uca1400_ai_ci
default-storage-engine=InnoDB
innodb-file-per-table=ON
innodb-buffer-pool-size=128M
event-scheduler=OFF
general-log=OFF
slow-query-log=OFF
"@
    Set-Content -LiteralPath $myIni -Value $config -Encoding ASCII

    & $installer --datadir=$dataDir --port=$port --config=$myIni --silent
    if ($LASTEXITCODE -ne 0) { throw "mysql_install_db.exe failed with exit code $LASTEXITCODE; Test files were preserved." }
    if (!(Test-Path -LiteralPath (Join-Path $dataDir 'mysql'))) { throw 'MariaDB system tables were not created in the approved new datadir.' }
    }

    $stdout = Join-Path $logsDir 'bootstrap-console.stdout.log'
    $stderr = Join-Path $logsDir 'bootstrap-console.stderr.log'
    $portClient = [System.Net.Sockets.TcpClient]::new()
    $portOpen = $false
    try {
        $probe = $portClient.BeginConnect('127.0.0.1',$port,$null,$null)
        if ($probe.AsyncWaitHandle.WaitOne(700)) { try { $portClient.EndConnect($probe); $portOpen = $true } catch [System.Net.Sockets.SocketException] { } }
    } finally { $portClient.Dispose() }

    if ($Resume -and $portOpen) {
        $existingPidFile = Join-Path $runDir 'mariadb.pid'
        if (!(Test-Path -LiteralPath $existingPidFile)) { throw 'A listener owns 13308 but the approved Test PID file is missing; refusing to reuse it.' }
        $resumePid = 0
        if (![int]::TryParse((Get-Content -LiteralPath $existingPidFile -Raw).Trim(),[ref]$resumePid)) { throw 'The approved Test PID file is invalid; refusing to reuse the listener.' }
        $existingProcess = Get-Process -Id $resumePid -ErrorAction Stop
        if ($existingProcess.ProcessName -notin @('mariadbd','mysqld')) { throw 'The PID file does not identify a MariaDB server process; refusing to reuse the listener.' }
        $processPath = [string]$existingProcess.Path
        if ($processPath -and $processPath -ine $server) { throw 'The PID file points to a different executable; refusing to reuse the listener.' }
        $listenerOwners = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction Stop | Select-Object -ExpandProperty OwningProcess -Unique)
        if ($listenerOwners.Count -ne 1 -or [int]$listenerOwners[0] -ne $resumePid) { throw 'PID file and 13308 listener do not identify the same process; refusing to reuse it.' }
        $startedProcess = $existingProcess
        Write-Host 'Reusing the existing Test process; mysql_install_db.exe will not run.'
    }
    else {
        if ($portOpen) { throw 'Port 13308 is already occupied; refusing to start a duplicate MariaDB process.' }
        if ($Resume) {
            $existingPidFile = Join-Path $runDir 'mariadb.pid'
            if (Test-Path -LiteralPath $existingPidFile) {
                $stalePid = 0
                $pidWasRead = [int]::TryParse((Get-Content -LiteralPath $existingPidFile -Raw).Trim(),[ref]$stalePid)
                if (!$pidWasRead) { throw 'Resume PID file is unreadable; refusing to start or alter it.' }
                $pidProcess = Get-Process -Id $stalePid -ErrorAction SilentlyContinue
                if ($null -ne $pidProcess) { throw 'Resume PID file points to a live process but port 13308 is closed; refusing to start a duplicate.' }
                $staleArchive = Join-Path $runDir ('mariadb.pid.stale-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff'))
                if (Test-Path -LiteralPath $staleArchive) { throw 'Resume stale PID archive path already exists; refusing to overwrite it.' }
                Move-Item -LiteralPath $existingPidFile -Destination $staleArchive -ErrorAction Stop
                Write-Host 'Archived the stale Test PID file after confirming its process is absent and port 13308 is closed.'
            }
        }
        if ($Resume) {
            $logStamp = [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff')
            $stdout = Join-Path $logsDir "resume-$logStamp.stdout.log"
            $stderr = Join-Path $logsDir "resume-$logStamp.stderr.log"
        }
        $startedProcess = Start-Process -FilePath $server -ArgumentList @("--defaults-file=$myIni",'--console') -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    }

    $deadline = (Get-Date).AddSeconds(60)
    $ready = $false
    do {
        if ($startedProcess.HasExited) { throw "New MariaDB process exited with code $($startedProcess.ExitCode); inspect the Test-only logs." }
        $tcp = [System.Net.Sockets.TcpClient]::new()
        try {
            $connect = $tcp.BeginConnect('127.0.0.1',$port,$null,$null)
            if ($connect.AsyncWaitHandle.WaitOne(300)) { $tcp.EndConnect($connect); $ready = $true }
        } catch { } finally { $tcp.Dispose() }
        if (!$ready) { Start-Sleep -Milliseconds 300 }
    } while (!$ready -and (Get-Date) -lt $deadline)
    if (!$ready) { throw 'MariaDB Test did not open 127.0.0.1:13308 within 60 seconds.' }

    $env:SEPAY_BOOTSTRAP_ROOT_PASSWORD = $rootPassword
    $env:SEPAY_BOOTSTRAP_ADMIN_PASSWORD = $adminPassword
    $env:SEPAY_BOOTSTRAP_APP_PASSWORD = $appPassword
    if ($Resume) { $env:SEPAY_BOOTSTRAP_RESUME = '1' }
    & node $nodeScript bootstrap
    $nodeExit = $LASTEXITCODE
    if ($nodeExit -ne 0) { throw 'Credential bootstrap did not complete. No schema fixture was sourced.' }

    & node $nodeScript verify-auth
    if ($LASTEXITCODE -ne 0) { throw 'Read-only Test identity/grants verification failed.' }

    & node $nodeScript load-fixtures
    if ($LASTEXITCODE -ne 0) { throw 'Test fixture or migration failed. Inspect the reported stage before retrying.' }

    & node $nodeScript verify
    $verifyExit = $LASTEXITCODE
    if ($verifyExit -ne 0) { throw 'Final read-only schema, fixture, login, grants, or guard verification failed.' }

    $shutdownLogs = @((Join-Path $logsDir 'mariadb.err'), $stderr)
    $logLineCounts = @{}
    foreach ($logPath in $shutdownLogs) {
        $logLineCounts[$logPath] = if (Test-Path -LiteralPath $logPath) {
            @(Get-Content -LiteralPath $logPath).Count
        } else { 0 }
    }
    & node $nodeScript shutdown-admin
    if ($LASTEXITCODE -ne 0) { throw 'Authenticated Test admin shutdown request failed.' }
    $shutdownDeadline = (Get-Date).AddSeconds(30)
    while ((Get-Process -Id $startedProcess.Id -ErrorAction SilentlyContinue) -and (Get-Date) -lt $shutdownDeadline) {
        Start-Sleep -Milliseconds 250
    }
    if (Get-Process -Id $startedProcess.Id -ErrorAction SilentlyContinue) { throw 'MariaDB Test did not exit after shutdown.' }
    Assert-TcpPortFree $port
    $cleanShutdown = $false
    foreach ($logPath in $shutdownLogs) {
        if (Test-Path -LiteralPath $logPath) {
            $freshLines = Get-Content -LiteralPath $logPath | Select-Object -Skip $logLineCounts[$logPath]
            if ($freshLines -match 'Shutdown complete\s*$') { $cleanShutdown = $true }
        }
    }
    if (!$cleanShutdown) { throw 'The current shutdown was not confirmed in the Test logs.' }

    $bootstrapSucceeded = $true
    Write-Host 'SEPAY_TEST_INSTANCE: READY (13308 / handmade_sepay_test / MariaDB 11.8.10)'
    Write-Host 'SEPAY_TEST_CREDENTIALS: Entered through hidden prompts; script did not print or persist values.'
    Write-Host 'SEPAY_TEST_FIXTURES: Synthetic data only; no customer or bank-account data copied.'
    Write-Host 'Confirm all three credentials are safely saved in your password manager.'
    Write-Host 'MariaDB Test was shut down cleanly and is ready for a later startSepayTestMariaDB.ps1 run.'
}
catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    if ($null -ne $startedProcess -and !$startedProcess.HasExited) {
        try {
            & node $nodeScript shutdown
            $shutdownExit = $LASTEXITCODE
            if ($shutdownExit -eq 0) {
                try { Wait-Process -Id $startedProcess.Id -Timeout 25 -ErrorAction Stop } catch { }
            } else {
                Write-Host 'Could not confirm graceful shutdown after initialization failure; no force-stop was attempted.' -ForegroundColor Yellow
            }
        } catch {
            Write-Host 'Could not confirm graceful shutdown after initialization failure; no force-stop was attempted.' -ForegroundColor Yellow
        }
    }
    throw
}
finally {
    Remove-Item Env:SEPAY_BOOTSTRAP_ROOT_PASSWORD,Env:SEPAY_BOOTSTRAP_ADMIN_PASSWORD,Env:SEPAY_BOOTSTRAP_APP_PASSWORD,Env:SEPAY_BOOTSTRAP_RESUME -ErrorAction SilentlyContinue
    foreach ($pointer in $passwordPointers) {
        if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
    }
    $rootPassword = $null; $adminPassword = $null; $appPassword = $null
    if (!$bootstrapSucceeded -and $null -ne $startedProcess) {
        Write-Host 'No force-stop was attempted. Verify the Test-only error log and process before retrying.'
    }
}

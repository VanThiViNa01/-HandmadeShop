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
    $listeners = New-Object System.Collections.Generic.List[object]
    if ([string]::IsNullOrWhiteSpace($env:SystemRoot)) { throw 'SYSTEMROOT is unavailable; cannot safely inspect local port listeners.' }
    $netstat = Join-Path $env:SystemRoot 'System32\netstat.exe'
    if (!(Test-Path -LiteralPath $netstat)) { throw 'Windows netstat.exe is unavailable; cannot safely inspect local port listeners.' }
    $netstatLines = @(& $netstat -ano -p tcp 2>$null)
    if ($LASTEXITCODE -ne 0) { throw "netstat.exe failed with exit code $LASTEXITCODE while checking port $Port." }
    foreach ($line in $netstatLines) {
        if ($line -match '^\s*TCP\s+(\S+)\s+\S+\s+LISTENING\s+(\d+)\s*$') {
            $endpoint = $Matches[1]
            $ownerProcessId = [int]$Matches[2]
            $portMatch = [regex]::Match($endpoint, ':(\d+)$')
            if ($portMatch.Success -and [int]$portMatch.Groups[1].Value -eq $Port) {
                $address = $endpoint.Substring(0, $portMatch.Index).Trim('[', ']')
                $listeners.Add([pscustomobject]@{
                    LocalAddress = $address
                    LocalPort = $Port
                    OwningProcess = $ownerProcessId
                })
            }
        }
    }
    return $listeners.ToArray()
}

function Get-ProcessDetails([int]$ProcessId) {
    try {
        $process = Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction Stop
    } catch {
        throw "Cannot verify the owner of local port process $ProcessId through CIM: $($_.Exception.Message)"
    }
    if ($null -eq $process) {
        throw "Cannot verify local port process $ProcessId because Windows returned no process metadata."
    }
    return $process
}

function Wait-ForPort([int]$Port, [int]$Seconds = 30) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    do {
        $listeners = @(Get-ProjectPortListeners $Port)
        if ($listeners.Count -gt 0) { return $listeners }
        Start-Sleep -Milliseconds 400
    } while ((Get-Date) -lt $deadline)
    throw "Timed out waiting for local port $Port."
}

function Get-MariaDbStartupAction($Listeners, $TargetProcessIds) {
    $listenerCount = 0
    $targetProcessCount = 0
    if ($null -ne $Listeners) { $listenerCount = @($Listeners).Count }
    if ($null -ne $TargetProcessIds) { $targetProcessCount = @($TargetProcessIds).Count }
    if ($listenerCount -gt 0) { return 'VerifyListener' }
    if ($targetProcessCount -gt 0) { return 'WaitForStartingProcess' }
    return 'StartInstance'
}

function ConvertFrom-RequiredJson([string]$Json, [string]$Context) {
    if ([string]::IsNullOrWhiteSpace($Json)) {
        throw "$Context returned empty output; expected a JSON result."
    }
    try {
        $parsed = ConvertFrom-Json -InputObject $Json -ErrorAction Stop
    } catch {
        throw "$Context returned invalid JSON: $($_.Exception.Message)"
    }
    if ($null -eq $parsed) { throw "$Context returned JSON null; expected a JSON object." }
    return $parsed
}

function Get-TargetMariaDbProcessIds {
    $targetIds = @()
    $expectedBinary = [System.IO.Path]::GetFullPath($mariaDbBinary)
    $pidFile = Join-Path $instanceRoot 'instance_3310\mariadb.pid'
    $pidFromFile = 0
    if (Test-Path -LiteralPath $pidFile) {
        $pidContent = Get-Content -LiteralPath $pidFile -Raw -ErrorAction Stop
        if ($null -eq $pidContent) { $pidContent = '' }
        $pidText = ([string]$pidContent).Trim()
        if ($pidText -match '^\d+$') { $pidFromFile = [int]$pidText }
    }

    foreach ($candidate in @(Get-Process -Name mariadbd, mysqld -ErrorAction SilentlyContinue)) {
        $candidatePath = [string]$candidate.Path
        $sameBinary = ![string]::IsNullOrWhiteSpace($candidatePath) -and [string]::Equals(
            [System.IO.Path]::GetFullPath($candidatePath),
            $expectedBinary,
            [System.StringComparison]::OrdinalIgnoreCase
        )
        if ([int]$candidate.Id -eq $pidFromFile -and !$sameBinary) {
            throw 'The approved datadir PID file points to a different or unverifiable process; refusing to start another instance.'
        }
        if ($sameBinary) { $targetIds += [int]$candidate.Id }
    }
    return @($targetIds | Select-Object -Unique)
}

function Assert-TargetMariaDbListeners($Listeners) {
    $validListeners = @()
    if ($null -ne $Listeners) { $validListeners = @($Listeners | Where-Object { $null -ne $_ }) }
    if ($validListeners.Count -eq 0) { throw 'MariaDB 11.8.10 has no listener on 3310.' }
    foreach ($listener in $validListeners) {
        if ($null -eq $listener -or $null -eq $listener.OwningProcess) {
            throw 'Port 3310 returned a listener without an owning PID; refusing to continue.'
        }
        $process = Get-Process -Id ([int]$listener.OwningProcess) -ErrorAction SilentlyContinue
        if ($null -eq $process -or [string]::IsNullOrWhiteSpace([string]$process.Path) -or
            [System.IO.Path]::GetFullPath($process.Path) -ine [System.IO.Path]::GetFullPath($mariaDbBinary)) {
            throw 'Port 3310 belongs to a different or unverifiable process; refusing to continue.'
        }
    }
}
function Start-ApprovedMariaDb {
    $stdoutPath = [System.IO.Path]::GetTempFileName()
    $stderrPath = [System.IO.Path]::GetTempFileName()
    try {
        $process = Start-Process -FilePath $mariaDbBinary -ArgumentList @("--defaults-file=$mariaDbConfig") -WorkingDirectory (Split-Path $mariaDbBinary) -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath
        return [pscustomobject]@{ Process = $process; StdoutPath = $stdoutPath; StderrPath = $stderrPath }
    } catch {
        Remove-Item -LiteralPath $stdoutPath,$stderrPath -Force -ErrorAction SilentlyContinue
        throw
    }
}

function Wait-ForStartedMariaDb($Startup, [int]$Seconds = 45) {
    if ($null -eq $Startup) { throw 'MariaDB startup returned no process handle.' }
    if ($null -eq $Startup.Process) { throw 'MariaDB startup returned no process handle.' }
    $startupProcess = $Startup.Process
    $stdoutPath = [string]$Startup.StdoutPath
    $stderrPath = [string]$Startup.StderrPath
    if ([string]::IsNullOrWhiteSpace($stdoutPath) -or [string]::IsNullOrWhiteSpace($stderrPath)) {
        throw 'MariaDB startup diagnostic capture paths are missing.'
    }
    $deadline = (Get-Date).AddSeconds($Seconds)
    do {
        $listeners = @(Get-ProjectPortListeners 3310)
        if ($listeners.Count -gt 0) {
            Assert-TargetMariaDbListeners $listeners
            Remove-Item -LiteralPath $stdoutPath,$stderrPath -Force -ErrorAction SilentlyContinue
            return $listeners
        }
        try {
            $startupProcess.Refresh()
        } catch {
            throw "Cannot refresh MariaDB process status: $($_.Exception.Message)"
        }
        if ($startupProcess.HasExited) {
            $processId = $startupProcess.Id
            $exitCode = $startupProcess.ExitCode
            $stdout = Get-Content -LiteralPath $stdoutPath -Raw -ErrorAction SilentlyContinue
            $stderr = Get-Content -LiteralPath $stderrPath -Raw -ErrorAction SilentlyContinue
            if ([string]::IsNullOrWhiteSpace($stdout)) { $stdout = '(stdout empty)' }
            if ([string]::IsNullOrWhiteSpace($stderr)) { $stderr = '(stderr empty)' }
            Remove-Item -LiteralPath $stdoutPath,$stderrPath -Force -ErrorAction SilentlyContinue
            throw "MariaDB process $processId exited with code $exitCode before opening port 3310.`nSTDOUT:`n$($stdout.Trim())`nSTDERR:`n$($stderr.Trim())"
        }
        Start-Sleep -Milliseconds 400
    } while ((Get-Date) -lt $deadline)

    $stdout = Get-Content -LiteralPath $stdoutPath -Raw -ErrorAction SilentlyContinue
    $stderr = Get-Content -LiteralPath $stderrPath -Raw -ErrorAction SilentlyContinue
    if ($null -eq $stdout) { $stdout = '' }
    if ($null -eq $stderr) { $stderr = '' }
    throw "MariaDB process $($startupProcess.Id) is still running but port 3310 did not open. No process was stopped. Log: $((Join-Path $instanceRoot 'instance_3310\log\mariadb.err')); stdout capture: $stdoutPath; stderr capture: $stderrPath`nSTDOUT:`n$($stdout.Trim())`nSTDERR:`n$($stderr.Trim())"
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

$dbStartMutex = New-Object System.Threading.Mutex($false, 'Local\HandmadeShopMariaDB3310Start')
$dbStartMutexAcquired = $false
try {
    try {
        $dbStartMutexAcquired = $dbStartMutex.WaitOne([TimeSpan]::FromSeconds(30))
    } catch [System.Threading.AbandonedMutexException] {
        $dbStartMutexAcquired = $true
    }
    if (!$dbStartMutexAcquired) {
        throw 'Another start-dev.ps1 invocation is checking or starting MariaDB 3310; wait and run the launcher again.'
    }

    $dbListeners = @(Get-ProjectPortListeners 3310)
    $targetProcessIds = @()
    if ($dbListeners.Count -eq 0) { $targetProcessIds = @(Get-TargetMariaDbProcessIds) }
    $startupAction = Get-MariaDbStartupAction $dbListeners $targetProcessIds
    if ($startupAction -eq 'VerifyListener') {
        Assert-TargetMariaDbListeners $dbListeners
    } elseif ($startupAction -eq 'WaitForStartingProcess') {
            Write-Host 'The approved MariaDB process is already starting; waiting for its 3310 listener.'
            $deadline = (Get-Date).AddSeconds(45)
            do {
                $dbListeners = @(Get-ProjectPortListeners 3310)
                if ($dbListeners.Count -gt 0) {
                    Assert-TargetMariaDbListeners $dbListeners
                    break
                }

                $targetProcessIds = @(Get-TargetMariaDbProcessIds)
                if ($targetProcessIds.Count -eq 0) {
                    $dbListeners = @(Get-ProjectPortListeners 3310)
                    if ($dbListeners.Count -gt 0) {
                        Assert-TargetMariaDbListeners $dbListeners
                        break
                    }
                    Write-Host 'The previous MariaDB startup process exited before opening 3310; starting one verified instance.'
                    $startup = Start-ApprovedMariaDb
                    $dbListeners = Wait-ForStartedMariaDb $startup 45
                    break
                }
                Start-Sleep -Milliseconds 500
            } while ((Get-Date) -lt $deadline)

            if (@($dbListeners).Count -eq 0) {
                throw "The approved MariaDB process is still running but has not opened port 3310. No duplicate was started. Check $((Join-Path $instanceRoot 'instance_3310\log\mariadb.err'))."
            }
    } elseif ($startupAction -eq 'StartInstance') {
        $startup = Start-ApprovedMariaDb
        $dbListeners = Wait-ForStartedMariaDb $startup 45
    } else {
        throw "Unknown MariaDB startup state '$startupAction'. No process was started."
    }
} finally {
    if ($dbStartMutexAcquired) { $dbStartMutex.ReleaseMutex() }
    if ($null -ne $dbStartMutex) { $dbStartMutex.Dispose() }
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
    $probeScript = Join-Path $backendRoot 'scripts\startDevDbProbe.cjs'
    if (!(Test-Path -LiteralPath $probeScript)) { throw 'The read-only database probe script is missing.' }
    $probeStdoutPath = [System.IO.Path]::GetTempFileName()
    $probeStderrPath = [System.IO.Path]::GetTempFileName()
    try {
        $probeProcess = Start-Process -FilePath $nodeExe -ArgumentList @($probeScript) -WorkingDirectory $backendRoot -NoNewWindow -Wait -PassThru -RedirectStandardOutput $probeStdoutPath -RedirectStandardError $probeStderrPath
        if ($null -eq $probeProcess) { throw 'Node.js database preflight did not return a process result.' }
        $probeOutput = Get-Content -LiteralPath $probeStdoutPath -Raw -ErrorAction Stop
        $probeStderr = Get-Content -LiteralPath $probeStderrPath -Raw -ErrorAction SilentlyContinue
        if ($null -eq $probeOutput) { $probeOutput = '' }
        if ($null -eq $probeStderr) { $probeStderr = '' }
        if ($probeProcess.ExitCode -ne 0) {
            if ([string]::IsNullOrWhiteSpace($probeStderr)) { $probeStderr = '(stderr empty)' }
            throw "Read-only MariaDB/Loyalty preflight failed (exit $($probeProcess.ExitCode)).`n$($probeStderr.Trim())"
        }
        if (![string]::IsNullOrWhiteSpace($probeStderr)) { Write-Warning $probeStderr.Trim() }
        $identity = ConvertFrom-RequiredJson $probeOutput 'Read-only MariaDB/Loyalty preflight'
        if ($null -eq $identity.identity) { throw 'MariaDB preflight JSON is missing the identity object.' }
        $identityPort = 0
        $identityTableCount = 0
        if (![int]::TryParse([string]$identity.identity.db_port, [ref]$identityPort) -or
            ![int]::TryParse([string]$identity.tableCount, [ref]$identityTableCount) -or
            $identity.identity.db_name -ne 'handmade_shop' -or $identityPort -ne 3310 -or $identityTableCount -ne 33) {
            throw 'MariaDB runtime identity is not the approved HandmadeShop instance (expected handmade_shop, port 3310, 33 tables).'
        }
        Write-Host 'MariaDB 3310: verified handmade_shop (33 tables).'
    } finally {
        Remove-Item -LiteralPath $probeStdoutPath,$probeStderrPath -Force -ErrorAction SilentlyContinue
    }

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


$ErrorActionPreference = 'Stop'

Write-Output 'SEPAY_LIVE_RUNTIME_PREFLIGHT — read-only OS inspection'
Write-Output 'No HTTP request, database connection, environment file, or secret value is read by this script.'

try {
    $connections = @(Get-NetTCPConnection -State Listen -ErrorAction Stop)
    $processes = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, ExecutablePath -ErrorAction Stop)
} catch {
    Write-Output 'PROCESS_INSPECTION: BLOCKED (Windows process/socket inspection was denied or unavailable).'
    Write-Output 'SEPAY_LIVE_MODE: NOT_VERIFIABLE'
    Write-Output 'LIVE_CONFIGURATION: NOT_VERIFIABLE'
    Write-Output 'DATABASE_RUNTIME: NOT_VERIFIED (no application diagnostic endpoint; this script does not connect to MariaDB).'
    exit 2
}

$processById = @{}
foreach ($process in $processes) { $processById[[int]$process.ProcessId] = $process }
$nodeProcessIds = @($processes | Where-Object { $_.Name -ieq 'node.exe' } | ForEach-Object { [int]$_.ProcessId })
$nodeListeners = @($connections | Where-Object { $nodeProcessIds -contains [int]$_.OwningProcess })

if ($nodeListeners.Count -eq 0) {
    Write-Output 'NODE_LISTENERS: none found by this inspection.'
} else {
    Write-Output 'NODE_LISTENERS:'
    $nodeListeners |
        Sort-Object LocalPort, OwningProcess -Unique |
        ForEach-Object {
            $processId = [int]$_.OwningProcess
            $process = $processById[$processId]
            [pscustomobject]@{
                Address = $_.LocalAddress
                Port = $_.LocalPort
                PID = $processId
                Process = $process.Name
                Kind = 'NODE_PROCESS_UNCLASSIFIED (no command line or environment inspected)'
            }
        } | Format-Table -AutoSize | Out-String | Write-Output
}

Write-Output 'SEPAY_LIVE_MODE: NOT_VERIFIABLE (process environment is not exposed by this read-only OS inspection).'
Write-Output 'LIVE_CONFIGURATION: NOT_VERIFIABLE (no secret, account value, or target-process environment was inspected).'
Write-Output 'DATABASE_RUNTIME: NOT_VERIFIED (source uses DB_* environment variables; this script does not connect to MariaDB).'
Write-Output 'ROUTE: source inspection confirms POST /api/webhooks/sepay is mounted only when Live config validation passes; runtime mount state is not inferred here.'
exit 0

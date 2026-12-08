[CmdletBinding()]
param(
    [switch]$EnableLive,
    [switch]$SafeMode,
    [switch]$EmergencyLiveOff,
    [switch]$ConfirmReleaseLiveKillSwitch,
    [switch]$UseQuickTunnel,
    [string]$QuickTunnelUrl,
    [string]$ElevationDiagnosticPath
)

$ErrorActionPreference = 'Stop'

if (![string]::IsNullOrWhiteSpace($ElevationDiagnosticPath)) {
    trap {
        $record = $_
        try {
            $safeMessage = [string]$record.Exception.Message
            $secretValues = @(
                $env:SEPAY_LIVE_WEBHOOK_SECRET,
                $env:SEPAY_LIVE_BANK_ACCOUNT_NUMBER,
                $env:HANDMADE_RUNTIME_CONTROL_TOKEN,
                $script:sepayCredential.webhookSecret,
                $script:sepayCredential.bankAccountNumber
            )
            foreach ($secretValue in $secretValues) {
                if (![string]::IsNullOrWhiteSpace([string]$secretValue)) {
                    $safeMessage = $safeMessage.Replace([string]$secretValue, '[REDACTED]')
                }
            }
            $safeMessage = [regex]::Replace($safeMessage, '(?i)(password|secret|token|authorization)\s*[:=]\s*[^\s;,]+', '$1=[REDACTED]')
            $diagnostic = [ordered]@{
                status = 'failed'
                exitCode = 1
                message = $safeMessage
                errorId = [string]$record.FullyQualifiedErrorId
                category = [string]$record.CategoryInfo.Category
                script = [string]$record.InvocationInfo.ScriptName
                line = [int]$record.InvocationInfo.ScriptLineNumber
                stack = [string]$record.ScriptStackTrace
            } | ConvertTo-Json -Compress
            [System.IO.File]::WriteAllText($ElevationDiagnosticPath, [string]$diagnostic)
        } catch { }
        exit 1
    }
}

$currentIdentity = [Security.Principal.WindowsIdentity]::GetCurrent()
$currentPrincipal = New-Object Security.Principal.WindowsPrincipal -ArgumentList $currentIdentity
if (!$currentPrincipal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    $windowsPowerShell51 = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    if (!(Test-Path -LiteralPath $windowsPowerShell51) -or [string]::IsNullOrWhiteSpace($PSCommandPath)) {
        throw 'Windows PowerShell 5.1 or the current script path is unavailable; no service was started.'
    }
    if ($QuickTunnelUrl -match '["\r\n]') { throw 'Quick Tunnel URL contains unsupported characters.' }

    $elevationDiagnosticPath = Join-Path ([System.IO.Path]::GetTempPath()) ('HandmadeShop-start-dev-elevated-' + [guid]::NewGuid().ToString('N') + '.json')
    [System.IO.File]::WriteAllText($elevationDiagnosticPath, '')
    $elevatedArguments = @(
        '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass',
        '-File', ('"{0}"' -f $PSCommandPath)
    )
    if ($EnableLive) { $elevatedArguments += '-EnableLive' }
    if ($SafeMode) { $elevatedArguments += '-SafeMode' }
    if ($EmergencyLiveOff) { $elevatedArguments += '-EmergencyLiveOff' }
    if ($ConfirmReleaseLiveKillSwitch) { $elevatedArguments += '-ConfirmReleaseLiveKillSwitch' }
    if ($UseQuickTunnel) { $elevatedArguments += '-UseQuickTunnel' }
    if (![string]::IsNullOrWhiteSpace($QuickTunnelUrl)) {
        $elevatedArguments += @('-QuickTunnelUrl', ('"{0}"' -f $QuickTunnelUrl))
    }
    $elevatedArguments += @('-ElevationDiagnosticPath', ('"{0}"' -f $elevationDiagnosticPath))

    try {
        # Do not use -Wait here: Windows PowerShell can wait for the elevated process tree,
        # including the persistent Backend/Frontend/Tunnel children. The elevated script
        # writes a completion record to this private, one-use file instead.
        $elevatedRun = Start-Process -FilePath $windowsPowerShell51 -ArgumentList $elevatedArguments -Verb RunAs -WorkingDirectory $PSScriptRoot -PassThru
    } catch {
        Remove-Item -LiteralPath $elevationDiagnosticPath -Force -ErrorAction SilentlyContinue
        throw 'Administrator approval was cancelled or elevation failed. No website process was launched by this session.'
    }
    $childDiagnostic = $null
    $elevationDeadline = (Get-Date).AddMinutes(4)
    do {
        try {
            if ((Get-Item -LiteralPath $elevationDiagnosticPath -ErrorAction Stop).Length -gt 0) {
                $candidateDiagnostic = Get-Content -LiteralPath $elevationDiagnosticPath -Raw | ConvertFrom-Json -ErrorAction Stop
                if ($candidateDiagnostic.status -in @('completed','failed')) { $childDiagnostic = $candidateDiagnostic; break }
            }
        } catch { }
        try { $elevatedRun.Refresh() } catch { }
        if ($elevatedRun.HasExited) { break }
        Start-Sleep -Milliseconds 400
    } while ((Get-Date) -lt $elevationDeadline)

    try { $elevatedRun.Refresh() } catch { }
    $childExitCode = $null
    if ($elevatedRun.HasExited) { $childExitCode = [int]$elevatedRun.ExitCode }
    if (!$childDiagnostic -or $childDiagnostic.status -ne 'completed' -or
        [int]$childDiagnostic.exitCode -ne 0 -or ($null -ne $childExitCode -and $childExitCode -ne 0)) {
        if ($childDiagnostic -and $childDiagnostic.status -eq 'failed') {
            Write-Host 'Elevated launcher failed (safe diagnostic; credential values redacted):' -ForegroundColor Red
            Write-Host ('Message: ' + [string]$childDiagnostic.message)
            Write-Host ('ErrorId: ' + [string]$childDiagnostic.errorId)
            Write-Host ('Category: ' + [string]$childDiagnostic.category)
            Write-Host ('Location: {0}:{1}' -f [string]$childDiagnostic.script, [int]$childDiagnostic.line)
            if (![string]::IsNullOrWhiteSpace([string]$childDiagnostic.stack)) { Write-Host ('Stack: ' + [string]$childDiagnostic.stack) }
        } elseif (!$childDiagnostic -and $elevatedRun.HasExited -and $elevatedRun.ExitCode -ne 0) {
            Write-Host 'Elevated launcher failed without a diagnostic record. Check whether Windows PowerShell started and could write its temporary diagnostic.' -ForegroundColor Red
        } else {
            Write-Host 'Elevated launcher did not report completion before the four-minute timeout. Its current processes were left untouched; verify runtime status before retrying.' -ForegroundColor Yellow
        }
        Remove-Item -LiteralPath $elevationDiagnosticPath -Force -ErrorAction SilentlyContinue
        if ($childDiagnostic -and $childDiagnostic.status -eq 'failed') {
            throw "Elevated launcher failed with exit code $([int]$childDiagnostic.exitCode); see the safe diagnostic above."
        }
        throw 'Elevated launcher did not confirm successful completion; no process was force-stopped.'
    }
    Write-Host ("Elevated launcher completed. Live={0}; Test={1}; kill switch={2}." -f [bool]$childDiagnostic.liveEnabled, [bool]$childDiagnostic.testEnabled, [bool]$childDiagnostic.killSwitchActive)
    if ($childDiagnostic.liveEnabled -ne $true) {
        Write-Warning ("SePay Live remains safely blocked: {0}" -f [string]$childDiagnostic.liveBlockReason)
        Write-Host ("Safe gate diagnostics: requested={0}; preflight={1}; database={2}; backend={3}; proxy={4}; tunnel={5}; scopes={6}; operatorLock={7}; backendConfiguredLive={8}; paymentScope={9}; handmadeEnabled={10}; handmadeScope={11}." -f [bool]$childDiagnostic.liveRequested, [bool]$childDiagnostic.livePreflightPassed, [bool]$childDiagnostic.databaseReady, [bool]$childDiagnostic.backendRuntimeReady, [bool]$childDiagnostic.proxyReady, [bool]$childDiagnostic.tunnelReady, [bool]$childDiagnostic.runtimeScopesReady, [bool]$childDiagnostic.operatorKillSwitch, [bool]$childDiagnostic.backendConfiguredLive, [string]$childDiagnostic.paymentScope, [bool]$childDiagnostic.handmadeEnabled, [string]$childDiagnostic.handmadeScope)
        Write-Host ("Transition diagnostics: confirmationPassed={0}; startupOwnedLock={1}; protectedShutdownReady={2}; restartAttempted={3}; restartOutcome={4}; requestedModeVerified={5}." -f [bool]$childDiagnostic.approvedKillSwitchRelease, [bool]$childDiagnostic.killSwitchOwnedByStartup, [bool]$childDiagnostic.backendShutdownControlReady, [bool]$childDiagnostic.backendRestartAttempted, [string]$childDiagnostic.backendRestartOutcome, [bool]$childDiagnostic.backendRequestedModeVerified)
        if (![string]::IsNullOrWhiteSpace([string]$childDiagnostic.livePreflightFailure)) { Write-Warning ("Live preflight detail: {0}" -f [string]$childDiagnostic.livePreflightFailure) }
        if (![string]::IsNullOrWhiteSpace([string]$childDiagnostic.liveReleaseFailureCode)) { Write-Warning ("Release verification stopped at {0} ({1})." -f [string]$childDiagnostic.liveReleaseFailureStage, [string]$childDiagnostic.liveReleaseFailureCode) }
    }
    if ($childDiagnostic.tunnelReady -eq $true -and ![string]::IsNullOrWhiteSpace([string]$childDiagnostic.webhookUrl)) {
        Write-Host ("Verified fixed webhook URL: {0}" -f [string]$childDiagnostic.webhookUrl)
    } elseif ($childDiagnostic.tunnelReady -ne $true) {
        Write-Warning 'Local website startup completed, but SePay Tunnel is not ready; Live remains blocked.'
    }
    Remove-Item -LiteralPath $elevationDiagnosticPath -Force -ErrorAction SilentlyContinue
    return
}

$opsModule = Join-Path $PSScriptRoot 'backend\scripts\SepayRuntimeConfig.psm1'
if (!(Test-Path -LiteralPath $opsModule)) { throw 'SePay runtime configuration module is missing.' }
Import-Module $opsModule -Force
$nodeExe = (Get-Command node.exe -ErrorAction Stop).Source
$runtimeDirectory = Join-Path $env:LOCALAPPDATA 'HandmadeShop'
Initialize-HandmadeRuntimeDirectory
$runtimeStatePath = Get-SepayRuntimeStatePath
$quickTunnelUrlPath = Join-Path $runtimeDirectory 'quick-tunnel-url.txt'
$publicTunnelUrlPath = Join-Path $runtimeDirectory 'public-tunnel-url.txt'
$liveKillSwitchPath = Join-Path $runtimeDirectory 'sepay-live.disabled'
$startupKillSwitchMarkerPath = Join-Path $runtimeDirectory 'sepay-live.startup-lock.json'
$projectRoot = 'D:\HandmadeShop'
$tunnelProvider = if ($UseQuickTunnel) { 'cloudflare-quick' } else { 'ngrok-free' }
$ngrokRuntimeModule = Join-Path $PSScriptRoot 'backend\scripts\NgrokRuntime.psm1'
$ngrokExecutable = Join-Path $runtimeDirectory 'bin\ngrok.exe'
$backendRoot = Join-Path $projectRoot 'backend'
$backendEntryPoint = Join-Path $backendRoot 'src\server.js'
$frontendRoot = Join-Path $projectRoot 'frontend'
$instanceRoot = 'D:\HandmadeShop_LoyaltyBackups\sepay_mariadb_lts_rehearsal_20261127'
$mariaDbBinary = Join-Path $instanceRoot 'mariadb-11.8.10-winx64\bin\mariadbd.exe'
$mariaDbConfig = Join-Path $instanceRoot 'instance_3310\data\my.ini'
$expectedDataDir = Join-Path $instanceRoot 'instance_3310\data'
$requestedQuickTunnelUrl = $QuickTunnelUrl
$QuickTunnelUrl = $null
$backendPid = $null
$frontendPid = $null
$proxyPid = $null
$tunnelPid = $null
$tunnelLogPath = $null
$tunnelStartedUtc = $null
$tunnelReady = $false
$tunnelDnsSource = 'unverified'
$tunnelProbeTransport = 'none'
$publicMethodStatus = 0
$publicRouteStatus = 0
$publicPostStatus = 0
$publicPostExpectedStatus = 0
$tunnelPostReleaseHmacVerified = $false
$liveReleaseStage = 'not_started'
$liveReleaseFailureCode = ''
$liveReleaseFailureStage = ''
$mariaDbPid = $null
$databaseReady = $false
$backendRuntimeReady = $false
$backendShutdownControlReady = $false
$backendRestartAttempted = $false
$backendRestartOutcome = 'not_needed'
$backendRequestedModeVerified = $false
$proxyReady = $false
$liveRouteEnabled = $false
$savedSepayEnvironment = @{}
$sepayEnvironmentNames = @(
    'SEPAY_LIVE_MODE', 'SEPAY_TEST_MODE', 'SEPAY_LIVE_HANDMADE_ENABLED',
    'SEPAY_LIVE_PAYMENT_SCOPE', 'SEPAY_LIVE_HANDMADE_SCOPE',
    'SEPAY_LIVE_TRIAL_ORDER_CODE', 'SEPAY_LIVE_HANDMADE_TRIAL_INTENT_ID',
    'SEPAY_LIVE_WEBHOOK_SECRET', 'SEPAY_LIVE_BANK_ACCOUNT_NUMBER',
    'HANDMADE_RUNTIME_CONTROL_TOKEN', 'HANDMADE_SEPAY_LIVE_KILL_SWITCH_PATH'
)
foreach ($name in $sepayEnvironmentNames) { $savedSepayEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
$sepayCredential = $null
try { $sepayCredential = Read-SepayCredential } catch { $sepayCredential = $null }
$runtimeState = $null
if (Test-Path -LiteralPath $runtimeStatePath) {
    try { $runtimeState = Get-Content -LiteralPath $runtimeStatePath -Raw | ConvertFrom-Json -ErrorAction Stop } catch { $runtimeState = $null }
}
$runtimeTunnelProvider = ''
if (Test-Path -LiteralPath $ngrokRuntimeModule -PathType Leaf) {
    Import-Module $ngrokRuntimeModule -Force -DisableNameChecking
    $runtimeTunnelProvider = Resolve-HandmadeTunnelProvider $runtimeState
# Preserve the last recorded ingress metadata until its current PID/log/agent/routes
# are revalidated later. This avoids erasing a fixed URL when an earlier startup gate
# stops the launcher before tunnel checks.
if ($runtimeState -and $runtimeState.projectRoot -eq $projectRoot -and $runtimeTunnelProvider -eq $tunnelProvider) {
    $QuickTunnelUrl = [string]$runtimeState.quickTunnelUrl
    $tunnelStartedUtc = [string]$runtimeState.tunnelStartedUtc
    $tunnelLogPath = [string]$runtimeState.tunnelLogPath
    $tunnelReady = $runtimeState.tunnelReady -eq $true
    $tunnelDnsSource = if ($runtimeState.tunnelDnsSource) { [string]$runtimeState.tunnelDnsSource } else { 'unverified' }
    $tunnelProbeTransport = if ($runtimeState.tunnelProbeTransport) { [string]$runtimeState.tunnelProbeTransport } else { 'unverified' }
    $publicMethodStatus = if ($runtimeState.tunnelWebhookGetStatus) { [int]$runtimeState.tunnelWebhookGetStatus } else { 0 }
    $publicRouteStatus = if ($runtimeState.tunnelUnapprovedGetStatus) { [int]$runtimeState.tunnelUnapprovedGetStatus } else { 0 }
    $publicPostStatus = if ($runtimeState.tunnelWebhookPostStatus) { [int]$runtimeState.tunnelWebhookPostStatus } else { 0 }
    $publicPostExpectedStatus = if ($runtimeState.tunnelWebhookPostExpectedStatus) { [int]$runtimeState.tunnelWebhookPostExpectedStatus } else { 0 }
    $tunnelPostReleaseHmacVerified = $runtimeState.tunnelPostReleaseHmacVerified -eq $true
}
}

function Get-HandmadeFileSha256([string]$Path) {
    $stream = [System.IO.File]::OpenRead($Path)
    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha256.ComputeHash($stream)).Replace('-', '') }
    finally { $sha256.Dispose(); $stream.Dispose() }
}

function Test-HandmadeStartupKillSwitchMarker([string]$KillSwitchPath, [string]$MarkerPath) {
    if (!(Test-Path -LiteralPath $KillSwitchPath) -or !(Test-Path -LiteralPath $MarkerPath)) { return $false }
    try {
        $marker = Get-Content -LiteralPath $MarkerPath -Raw | ConvertFrom-Json -ErrorAction Stop
        $lockItem = Get-Item -LiteralPath $KillSwitchPath -ErrorAction Stop
        $lockHash = Get-HandmadeFileSha256 $KillSwitchPath
        return ($marker.version -eq 1 -and
            $marker.source -eq 'start-dev-startup' -and
            $marker.lockHash -eq $lockHash -and
            [long]$marker.lockLastWriteUtcTicks -eq $lockItem.LastWriteTimeUtc.Ticks)
    } catch { return $false }
}

function Set-HandmadeStartupKillSwitchMarker([string]$KillSwitchPath, [string]$MarkerPath) {
    if (!(Test-Path -LiteralPath $KillSwitchPath)) { return }
    $lockItem = Get-Item -LiteralPath $KillSwitchPath -ErrorAction Stop
    $lockHash = Get-HandmadeFileSha256 $KillSwitchPath
    $marker = [ordered]@{
        version = 1
        source = 'start-dev-startup'
        lockHash = $lockHash
        lockLastWriteUtcTicks = $lockItem.LastWriteTimeUtc.Ticks
        createdUtc = [DateTime]::UtcNow.ToString('o')
    }
    $marker | ConvertTo-Json -Depth 2 | Set-Content -LiteralPath $MarkerPath -Encoding UTF8
    Set-HandmadePrivateAcl $MarkerPath $false
}

$runtimeControlToken = if ($runtimeState -and $runtimeState.controlToken -match '^[a-f0-9]{64}$') { [string]$runtimeState.controlToken } else { [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N') }
if (($SafeMode -and $EnableLive) -or ($EmergencyLiveOff -and $EnableLive)) { throw 'Choose either the default Live startup or SafeMode/EmergencyLiveOff; conflicting switches are not allowed.' }
if ($ConfirmReleaseLiveKillSwitch -and ($SafeMode -or $EmergencyLiveOff)) { throw 'ConfirmReleaseLiveKillSwitch cannot be combined with SafeMode or EmergencyLiveOff.' }
if ($EmergencyLiveOff) { $SafeMode = $true }
$liveRequested = !$SafeMode
$killSwitchPresentAtStart = Test-Path -LiteralPath $liveKillSwitchPath
$startupKillSwitchOwnedAtStart = $killSwitchPresentAtStart -and (Test-HandmadeStartupKillSwitchMarker $liveKillSwitchPath $startupKillSwitchMarkerPath)
if ($ConfirmReleaseLiveKillSwitch -and (!$killSwitchPresentAtStart -or $startupKillSwitchOwnedAtStart)) {
    throw 'ConfirmReleaseLiveKillSwitch requires an existing unmarked operator kill switch.'
}
$approvedKillSwitchReleaseAtStart = $ConfirmReleaseLiveKillSwitch -and $liveRequested -and $killSwitchPresentAtStart -and !$startupKillSwitchOwnedAtStart
$approvedKillSwitchHashAtStart = if ($approvedKillSwitchReleaseAtStart) { Get-HandmadeFileSha256 $liveKillSwitchPath } else { $null }
$approvedKillSwitchWriteTicksAtStart = if ($approvedKillSwitchReleaseAtStart) { (Get-Item -LiteralPath $liveKillSwitchPath -ErrorAction Stop).LastWriteTimeUtc.Ticks } else { 0L }
if ($SafeMode -or $EmergencyLiveOff) {
    Remove-Item -LiteralPath $startupKillSwitchMarkerPath -Force -ErrorAction SilentlyContinue
}
$operatorKillSwitch = ($killSwitchPresentAtStart -and !$startupKillSwitchOwnedAtStart -and !$approvedKillSwitchReleaseAtStart) -or $SafeMode -or $EmergencyLiveOff
try {
    $priorRuntimeStatus = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/internal/sepay-runtime-status' -TimeoutSec 3
    if ($priorRuntimeStatus.success -eq $true -and $priorRuntimeStatus.liveKillSwitchActive -eq $true -and !$startupKillSwitchOwnedAtStart -and !$approvedKillSwitchReleaseAtStart) { $operatorKillSwitch = $true }
} catch { }
if ($runtimeState -and $runtimeState.projectRoot -eq $projectRoot) {
    foreach ($field in @('backendPid','frontendPid','proxyPid','tunnelPid','mariadbPid')) {
        $value = 0
        if ([int]::TryParse([string]$runtimeState.$field, [ref]$value) -and $value -gt 0) { Set-Variable -Name $field -Value $value -Scope Script }
    }
}

function Get-ProcessStartedUtc([int]$ProcessId) {
    if ($ProcessId -le 0) { return $null }
    try { return (Get-Process -Id $ProcessId -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o') } catch { return $null }
}

function Save-HandmadeRuntimeState {
    $state = [ordered]@{
        version = 1
        controlToken = $runtimeControlToken
        quickTunnelUrl = $QuickTunnelUrl
        tunnelProvider = $tunnelProvider
        backendPid = $backendPid
        frontendPid = $frontendPid
        proxyPid = $proxyPid
        tunnelPid = $tunnelPid
        tunnelLogPath = $tunnelLogPath
        tunnelStartedUtc = $tunnelStartedUtc
        tunnelReady = $tunnelReady
        tunnelDnsSource = $tunnelDnsSource
        tunnelProbeTransport = $tunnelProbeTransport
        tunnelWebhookGetStatus = $publicMethodStatus
        tunnelWebhookPostStatus = $publicPostStatus
        tunnelWebhookPostExpectedStatus = $publicPostExpectedStatus
        tunnelPostReleaseHmacVerified = $tunnelPostReleaseHmacVerified
        liveReleaseStage = $liveReleaseStage
        liveReleaseFailureCode = $liveReleaseFailureCode
        liveReleaseFailureStage = $liveReleaseFailureStage
        tunnelUnapprovedGetStatus = $publicRouteStatus
        mariadbPid = $mariaDbPid
        backendStartedUtc = Get-ProcessStartedUtc $backendPid
        frontendStartedUtc = Get-ProcessStartedUtc $frontendPid
        proxyStartedUtc = Get-ProcessStartedUtc $proxyPid
        mariadbStartedUtc = Get-ProcessStartedUtc $mariaDbPid
        projectRoot = $projectRoot
        backendRoot = $backendRoot
        frontendRoot = $frontendRoot
        mariaDbBinary = $mariaDbBinary
        createdUtc = [DateTime]::UtcNow.ToString('o')
    }
    $state | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $runtimeStatePath -Encoding UTF8
    Set-HandmadePrivateAcl $runtimeStatePath $false
}

$preliminaryState = [ordered]@{
    version = 1
    controlToken = $runtimeControlToken
    quickTunnelUrl = $QuickTunnelUrl
    tunnelProvider = $tunnelProvider
    backendPid = $backendPid
    frontendPid = $frontendPid
    proxyPid = $proxyPid
    tunnelPid = $tunnelPid
    tunnelLogPath = $tunnelLogPath
    tunnelStartedUtc = $tunnelStartedUtc
    tunnelReady = $tunnelReady
    tunnelDnsSource = $tunnelDnsSource
    tunnelProbeTransport = $tunnelProbeTransport
    tunnelWebhookGetStatus = $publicMethodStatus
    tunnelWebhookPostStatus = $publicPostStatus
    tunnelWebhookPostExpectedStatus = $publicPostExpectedStatus
    tunnelPostReleaseHmacVerified = $tunnelPostReleaseHmacVerified
    tunnelUnapprovedGetStatus = $publicRouteStatus
    mariadbPid = $mariaDbPid
    backendStartedUtc = Get-ProcessStartedUtc $backendPid
    frontendStartedUtc = Get-ProcessStartedUtc $frontendPid
    proxyStartedUtc = Get-ProcessStartedUtc $proxyPid
    mariadbStartedUtc = Get-ProcessStartedUtc $mariaDbPid
    projectRoot = $projectRoot
    backendRoot = $backendRoot
    frontendRoot = $frontendRoot
    mariaDbBinary = $mariaDbBinary
}
$preliminaryState | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath $runtimeStatePath -Encoding UTF8
Set-HandmadePrivateAcl $runtimeStatePath $false

try {
# Live is the default; SafeMode and EmergencyLiveOff force both payment modes off.
$env:SEPAY_LIVE_MODE = if ($liveRequested) { '1' } else { '0' }
$env:SEPAY_TEST_MODE = '0'
$env:SEPAY_LIVE_HANDMADE_ENABLED = if ($liveRequested) { '1' } else { '0' }
$env:SEPAY_LIVE_PAYMENT_SCOPE = if ($liveRequested) { 'ready_made' } else { 'trial' }
$env:SEPAY_LIVE_HANDMADE_SCOPE = if ($liveRequested) { 'all' } else { 'trial' }
$env:SEPAY_LIVE_TRIAL_ORDER_CODE = ''
$env:SEPAY_LIVE_HANDMADE_TRIAL_INTENT_ID = ''
$env:SEPAY_LIVE_WEBHOOK_SECRET = if ($sepayCredential) { [string]$sepayCredential.webhookSecret } else { '' }
$env:SEPAY_LIVE_BANK_ACCOUNT_NUMBER = if ($sepayCredential) { [string]$sepayCredential.bankAccountNumber } else { '' }
$env:HANDMADE_RUNTIME_CONTROL_TOKEN = $runtimeControlToken
$env:HANDMADE_SEPAY_LIVE_KILL_SWITCH_PATH = $liveKillSwitchPath

if (!(Test-Path -LiteralPath $liveKillSwitchPath)) {
    Set-Content -LiteralPath $liveKillSwitchPath -Value 'disabled' -Encoding ASCII
    Set-HandmadePrivateAcl $liveKillSwitchPath $false
    if ($liveRequested -and !$operatorKillSwitch) { Set-HandmadeStartupKillSwitchMarker $liveKillSwitchPath $startupKillSwitchMarkerPath }
}

if ($EmergencyLiveOff) {
    Remove-Item -LiteralPath $startupKillSwitchMarkerPath -Force -ErrorAction SilentlyContinue
    Set-Content -LiteralPath $liveKillSwitchPath -Value 'disabled' -Encoding ASCII
    Set-HandmadePrivateAcl $liveKillSwitchPath $false
    Write-Host 'Emergency SePay Live kill switch: ACTIVE. Live webhook requests are blocked even in an already-running Backend.'
    Write-Host 'Also pause webhook delivery in SePay Dashboard to avoid retries.'
}

$livePreflightPassed = !$liveRequested
$livePreflightFailure = $null
if ($liveRequested -and !$sepayCredential) { $livePreflightFailure = 'DPAPI credential is unavailable.' }
if ($liveRequested -and $sepayCredential) {
    $checkScript = Join-Path $PSScriptRoot 'backend\scripts\checkSepayLiveConfig.cjs'
    $checkStdoutPath = Join-Path $runtimeDirectory ('sepay-live-preflight-' + [guid]::NewGuid().ToString('N') + '.stdout')
    $checkStderrPath = Join-Path $runtimeDirectory ('sepay-live-preflight-' + [guid]::NewGuid().ToString('N') + '.stderr')
    $checkExitCode = $null
    try {
        $checkProcess = Start-Process -FilePath $nodeExe -ArgumentList @($checkScript) -WorkingDirectory $backendRoot -NoNewWindow -Wait -PassThru -RedirectStandardOutput $checkStdoutPath -RedirectStandardError $checkStderrPath
        $checkExitCode = [int]$checkProcess.ExitCode
        Set-HandmadePrivateAcl $checkStdoutPath $false
        Set-HandmadePrivateAcl $checkStderrPath $false
        $checkText = [System.IO.File]::ReadAllText($checkStdoutPath).Trim()
        try { $liveCheck = ConvertFrom-Json -InputObject $checkText -ErrorAction Stop } catch { throw 'Live preflight returned invalid status JSON; Live was not started.' }
    } catch {
        $livePreflightFailure = 'Node.js checker could not execute or return valid JSON.'
    } finally {
        foreach ($capturePath in @($checkStdoutPath, $checkStderrPath)) {
            if (Test-Path -LiteralPath $capturePath) { Remove-Item -LiteralPath $capturePath -Force -ErrorAction SilentlyContinue }
        }
    }
    if (!$livePreflightFailure -and $checkExitCode -eq 0 -and $liveCheck.liveReady -eq $true -and $liveCheck.testEnabled -eq $false -and $liveCheck.receivingAccountMatchesQr -eq $true -and $liveCheck.secretConfigured -eq $true -and $liveCheck.receivingAccountConfigured -eq $true -and $liveCheck.scopeValid -eq $true -and $liveCheck.handmadeScopeValid -eq $true -and $liveCheck.paymentScope -eq 'ready_made' -and $liveCheck.handmadeEnabled -eq $true -and $liveCheck.handmadeScope -eq 'all') {
        $livePreflightPassed = $true
    } else {
        if (!$livePreflightFailure) { $livePreflightFailure = 'Credential, account/QR, mode or scope check failed.' }
    }
}
if ($liveRequested -and $livePreflightPassed) {
    Write-Host 'Live config preflight: PASS; ready_made + Handmade all; Test=OFF. Runtime route stays kill-switched until startup checks finish.'
} elseif ($liveRequested) {
    $env:SEPAY_LIVE_MODE = '0'
    $env:SEPAY_TEST_MODE = '0'
    $env:SEPAY_LIVE_HANDMADE_ENABLED = '0'
    Set-Content -LiteralPath $liveKillSwitchPath -Value 'disabled' -Encoding ASCII
    Set-HandmadePrivateAcl $liveKillSwitchPath $false
    $operatorKillSwitch = $true
    Write-Warning ("SEPAY_LIVE_BLOCKED: {0} Local website startup will continue with Live/Test OFF." -f $livePreflightFailure)
} else {
    Set-Content -LiteralPath $liveKillSwitchPath -Value 'disabled' -Encoding ASCII
    Set-HandmadePrivateAcl $liveKillSwitchPath $false
    Write-Host 'SePay startup mode: Live=OFF, Test=OFF (SafeMode); local kill switch remains active.'
}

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

function Test-SavedBackendProcessIdentity([int]$ProcessId) {
    if ($ProcessId -le 0 -or !$runtimeState -or
        $runtimeState.projectRoot -ne $projectRoot -or
        $runtimeState.backendRoot -ne $backendRoot -or
        [int]$runtimeState.backendPid -ne $ProcessId -or
        [string]::IsNullOrWhiteSpace([string]$runtimeState.backendStartedUtc)) {
        return $false
    }
    try {
        $process = Get-Process -Id $ProcessId -ErrorAction Stop
        $actualStartUtc = $process.StartTime.ToUniversalTime()
        $savedValue = $runtimeState.backendStartedUtc
        $savedCandidates = New-Object System.Collections.Generic.List[datetime]
        if ($savedValue -is [datetime]) {
            $savedCandidates.Add(([datetime]$savedValue).ToUniversalTime())
        } else {
            $savedText = [string]$savedValue
            $parsed = [datetime]::MinValue
            if ([datetime]::TryParse($savedText, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind, [ref]$parsed)) {
                $savedCandidates.Add($parsed.ToUniversalTime())
            }
            if ([datetime]::TryParse($savedText, [Globalization.CultureInfo]::CurrentCulture, [Globalization.DateTimeStyles]::AllowWhiteSpaces, [ref]$parsed)) {
                $savedCandidates.Add($parsed.ToUniversalTime())
            }
        }
        foreach ($candidate in $savedCandidates) {
            if ([Math]::Abs(($actualStartUtc - $candidate).TotalSeconds) -le 3) { return $true }
        }
    } catch { return $false }
    return $false
}

function Start-BackendProcess {
    if (!(Test-Path -LiteralPath $backendEntryPoint -PathType Leaf)) {
        throw 'Approved Backend entry point is missing; no process was started.'
    }
    # Match the stable launcher flow: start node directly in the backend working
    # directory. Pass the absolute entrypoint so the child command line can be
    # independently checked; the SePay environment is already set in this process.
    return Start-Process -FilePath $nodeExe -ArgumentList @($backendEntryPoint) -WorkingDirectory $backendRoot -WindowStyle Hidden -PassThru
}

function Wait-ForBackendListener([int]$ExpectedProcessId, [int]$Seconds = 30) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    do {
        $listeners = @(Get-ProjectPortListeners 3000)
        if ($listeners.Count -gt 0) {
            $otherListeners = @($listeners | Where-Object { [int]$_.OwningProcess -ne $ExpectedProcessId })
            if ($otherListeners.Count -gt 0) {
                $owners = ($otherListeners | ForEach-Object { [string]$_.OwningProcess } | Select-Object -Unique) -join ', '
                throw "Port 3000 was opened by unexpected PID(s) $owners instead of the new launcher-owned Backend PID $ExpectedProcessId; no process was adopted."
            }
            $process = Get-ProcessDetails $ExpectedProcessId
            if ($process.Name -ne 'node.exe') {
                throw 'The new Backend listener is not owned by the Node.js executable started by this launcher.'
            }
            if (![string]::IsNullOrWhiteSpace([string]$process.CommandLine) -and
                $process.CommandLine -notmatch [regex]::Escape($backendEntryPoint)) {
                throw 'The newly launched Backend PID command line does not match the approved absolute source entry point.'
            }
            # If Windows withholds command-line metadata, the PID still has to equal
            # the Process object returned by Start-Process and be the sole port owner.
            return $listeners
        }
        if (!(Get-Process -Id $ExpectedProcessId -ErrorAction SilentlyContinue)) {
            throw 'The explicitly launched Backend process exited before it opened port 3000.'
        }
        Start-Sleep -Milliseconds 300
    } while ((Get-Date) -lt $deadline)
    throw "Timed out waiting for launcher-owned Backend PID $ExpectedProcessId to open port 3000."
}
function Get-QuickTunnelDnsAddresses([string]$HostName, [string]$Resolver) {
    if ([string]::IsNullOrWhiteSpace($Resolver)) {
        $records = @(Resolve-DnsName -Name $HostName -Type A -DnsOnly -ErrorAction Stop)
    } else {
        $records = @(Resolve-DnsName -Name $HostName -Type A -Server $Resolver -DnsOnly -ErrorAction Stop)
    }
    return @($records | Where-Object { $_.Type -eq 'A' -and $_.IPAddress -match '^(?:\d{1,3}\.){3}\d{1,3}$' } | ForEach-Object { [string]$_.IPAddress } | Select-Object -Unique)
}

function Get-QuickTunnelPowerShellStatus([string]$Url) {
    $previousProtocol = [Net.ServicePointManager]::SecurityProtocol
    try {
        # Windows PowerShell 5.1 can otherwise negotiate a legacy TLS protocol based on
        # machine defaults. This change is process-local and certificate validation stays on.
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $response = Invoke-WebRequest -Uri $Url -Method Get -TimeoutSec 8 -UseBasicParsing -UserAgent 'curl/8.22.0' -MaximumRedirection 0 -ErrorAction Stop
        return [int]$response.StatusCode
    } catch {
        if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode }
        return 0
    } finally {
        [Net.ServicePointManager]::SecurityProtocol = $previousProtocol
    }
}

function Get-QuickTunnelPowerShellPostStatus([string]$Url, [string]$Timestamp, [string]$Signature) {
    $previousProtocol = [Net.ServicePointManager]::SecurityProtocol
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $headers = @{
            'X-Sepay-Timestamp' = $Timestamp
            'X-Sepay-Signature' = $Signature
        }
        $response = Invoke-WebRequest -Uri $Url -Method Post -ContentType 'application/json' -Body '{}' -Headers $headers -TimeoutSec 8 -UseBasicParsing -UserAgent 'curl/8.22.0' -MaximumRedirection 0 -ErrorAction Stop
        return [int]$response.StatusCode
    } catch {
        if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode }
        return 0
    } finally {
        [Net.ServicePointManager]::SecurityProtocol = $previousProtocol
    }
}

function Get-QuickTunnelCurlStatus([string]$Url, [string]$HostName, [string]$Address) {
    $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
    if (!$curl -or [string]::IsNullOrWhiteSpace($Address)) { return 0 }
    $resolveRule = $HostName + ':443:' + $Address
    $tlsFailure = $false
    for ($attempt = 1; $attempt -le 2; $attempt++) {
        $output = @()
        $curlExit = -1
        try {
            $output = @(& $curl.Source --silent --show-error --output NUL --write-out '%{http_code}|%{ssl_verify_result}' --connect-timeout 5 --max-time 8 --resolve $resolveRule $Url 2>&1)
            $curlExit = $LASTEXITCODE
        } catch {
            $output = @([string]$_.Exception.Message)
        }
        $outputText = (@($output | ForEach-Object { [string]$_ }) -join "`n")
        if ($curlExit -eq 0) {
            $match = [regex]::Match($outputText, '(?m)(\d{3})\|(\d+)\s*$')
            if ($match.Success -and $match.Groups[2].Value -eq '0') { return [int]$match.Groups[1].Value }
        }
        if ($outputText -match '(?i)schannel|SSL/TLS connection failed|failed to receive handshake|curl:\s*\(35\)') { $tlsFailure = $true }
        if ($attempt -lt 2) { Start-Sleep -Milliseconds 400 }
    }

    if ($tlsFailure) {
        # PowerShell fallback uses normal DNS and .NET's default certificate validation.
        # Only use it when Windows DNS contains the exact edge address being probed.
        try {
            $systemAddresses = @(Get-QuickTunnelDnsAddresses $HostName '')
            if ($systemAddresses -contains $Address) {
                $fallbackStatus = Get-QuickTunnelPowerShellStatus $Url
                if ($fallbackStatus -gt 0) { return $fallbackStatus }
            }
        } catch { }
    }
    return 0
}

function Get-PublicInvalidSignaturePostStatus([string]$Url, [string]$HostName, [string]$Address) {
    $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
    if (!$curl -or [string]::IsNullOrWhiteSpace($Address)) { return 0 }
    $resolveRule = $HostName + ':443:' + $Address
    $timestamp = [string]([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())
    $body = '{}'
    $signature = 'sha256=' + ('0' * 64)
    $tlsFailure = $false
    for ($attempt = 1; $attempt -le 2; $attempt++) {
        $output = @()
        $curlExit = -1
        try {
            $output = @(& $curl.Source --silent --show-error --output NUL --write-out '%{http_code}|%{ssl_verify_result}' --connect-timeout 5 --max-time 8 --resolve $resolveRule --request POST --header 'Content-Type: application/json' --header ('X-Sepay-Timestamp: ' + $timestamp) --header ('X-Sepay-Signature: ' + $signature) --data-binary $body $Url 2>&1)
            $curlExit = $LASTEXITCODE
        } catch {
            $output = @([string]$_.Exception.Message)
        }
        $outputText = (@($output | ForEach-Object { [string]$_ }) -join "`n")
        if ($curlExit -eq 0) {
            $match = [regex]::Match($outputText, '(?m)(\d{3})\|(\d+)\s*$')
            if ($match.Success -and $match.Groups[2].Value -eq '0') { return [int]$match.Groups[1].Value }
        }
        if ($outputText -match '(?i)schannel|SSL/TLS connection failed|failed to receive handshake|curl:\s*\(35\)') { $tlsFailure = $true }
        if ($attempt -lt 2) { Start-Sleep -Milliseconds 400 }
    }
    if ($tlsFailure) {
        try {
            $systemAddresses = @(Get-QuickTunnelDnsAddresses $HostName '')
            if ($systemAddresses -contains $Address) {
                $fallbackStatus = Get-QuickTunnelPowerShellPostStatus $Url $timestamp $signature
                if ($fallbackStatus -gt 0) { return $fallbackStatus }
            }
        } catch { }
    }
    return 0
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
        if (![string]::IsNullOrWhiteSpace($probeStderr)) {
            $probeStderrLines = @($probeStderr -split "`r?`n" | Where-Object { $_ -and $_ -notmatch 'injected env \(\d+\) from \.env' })
            if ($probeStderrLines.Count -gt 0) { Write-Warning ($probeStderrLines -join [Environment]::NewLine) }
        }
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
        $sepayEventAudit = $identity.sepayEventAudit
        if ($liveRequested -and ($null -eq $sepayEventAudit -or $sepayEventAudit.available -ne $true -or $null -eq $sepayEventAudit.blockingCount -or [int]$sepayEventAudit.blockingCount -ne 0)) {
            $auditReason = if ($null -eq $sepayEventAudit -or $sepayEventAudit.available -ne $true -or $null -eq $sepayEventAudit.blockingCount) { 'read-only SePay event audit is unavailable' } else { 'blocking unresolved SePay events remain' }
            $livePreflightPassed = $false
            $livePreflightFailure = "Live was blocked because $auditReason."
            $operatorKillSwitch = $true
            $env:SEPAY_LIVE_MODE = '0'
            $env:SEPAY_TEST_MODE = '0'
            $env:SEPAY_LIVE_HANDMADE_ENABLED = '0'
            $env:SEPAY_LIVE_PAYMENT_SCOPE = 'trial'
            $env:SEPAY_LIVE_HANDMADE_SCOPE = 'trial'
            if (!(Test-Path -LiteralPath $liveKillSwitchPath)) {
                Set-Content -LiteralPath $liveKillSwitchPath -Value 'disabled' -Encoding ASCII
                Set-HandmadePrivateAcl $liveKillSwitchPath $false
            }
            Remove-Item -LiteralPath $startupKillSwitchMarkerPath -Force -ErrorAction SilentlyContinue
            Write-Warning ("SEPAY_LIVE_BLOCKED: {0} Website startup will continue with Live/Test OFF." -f $livePreflightFailure)
        } elseif ($liveRequested) {
            Write-Host ("SePay event reconciliation audit: PASS (blocking={0}; unresolved={1}; no-code-awaiting-review={2})." -f [int]$sepayEventAudit.blockingCount, [int]$sepayEventAudit.unresolvedCount, [int]$sepayEventAudit.pendingNoCodeReviewCount)
        }
    } finally {
        Remove-Item -LiteralPath $probeStdoutPath,$probeStderrPath -Force -ErrorAction SilentlyContinue
    }

    $backendListeners = Get-ProjectPortListeners 3000
    $backendPid = $null
    if ($backendListeners.Count -gt 0) {
        foreach ($listener in $backendListeners) {
            $listenerPid = [int]$listener.OwningProcess
            $process = Get-ProcessDetails $listenerPid
            $commandLineIdentifiesBackend = ![string]::IsNullOrWhiteSpace([string]$process.CommandLine) -and
                $process.CommandLine -match 'src[\\/]server\.js' -and
                ($process.CommandLine -match [regex]::Escape($backendRoot) -or $process.CommandLine -match [regex]::Escape($backendEntryPoint))
            $savedRuntimeIdentityMatches = Test-SavedBackendProcessIdentity $listenerPid
            if ($process.Name -ne 'node.exe' -or (!$commandLineIdentifiesBackend -and !$savedRuntimeIdentityMatches)) {
                throw 'Port 3000 is occupied by a process whose executable/source identity cannot be verified; refusing to start or adopt a duplicate.'
            }
            $backendPid = $listenerPid
        }        try {
            $runtimeStatus = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/internal/sepay-runtime-status' -TimeoutSec 8
        } catch {
            throw 'Existing Backend has no safe runtime-status endpoint. Stop it from its owning terminal, then rerun this launcher.'
        }
        if ($runtimeStatus.success -ne $true -or [int]$runtimeStatus.pid -ne $backendPid) {
            throw 'Backend runtime identity check failed; refusing to adopt the process.'
        }
        $expectedLiveEffective = ($env:SEPAY_LIVE_MODE -eq '1') -and !(Test-Path -LiteralPath $liveKillSwitchPath)
        $effectiveModeMatches = $runtimeStatus.liveEnabled -eq $expectedLiveEffective -and $runtimeStatus.testEnabled -eq ($env:SEPAY_TEST_MODE -eq '1')
        $configuredModeMatches = $runtimeStatus.liveConfigured -eq ($env:SEPAY_LIVE_MODE -eq '1')
        $backendShutdownControlReady = $runtimeStatus.shutdownControlReady -eq $true
        if (!$effectiveModeMatches -or !$configuredModeMatches) {
            $requestedModeIsSafeForRestart = ($env:SEPAY_TEST_MODE -eq '0') -and ($env:SEPAY_LIVE_MODE -eq '0' -or $env:SEPAY_LIVE_MODE -eq '1')
            if ($requestedModeIsSafeForRestart -and $backendShutdownControlReady) {
                $backendRestartAttempted = $true
                $shutdownResponse = Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:3000/api/internal/runtime/shutdown' -Headers @{ 'x-handmade-runtime-token' = $runtimeControlToken } -TimeoutSec 5
                if ($shutdownResponse.success -ne $true) { throw 'Protected Backend shutdown endpoint did not confirm the request; existing process and kill switch were preserved.' }
                $deadline = (Get-Date).AddSeconds(20)
                do { Start-Sleep -Milliseconds 300; $backendListeners = @(Get-ProjectPortListeners 3000) } while ($backendListeners.Count -gt 0 -and (Get-Date) -lt $deadline)
                if ($backendListeners.Count -gt 0) { throw 'Authenticated graceful Backend shutdown did not release port 3000. No force stop was used.' }
                $backendRestartOutcome = 'graceful_shutdown_verified'
                $backendPid = $null
            } elseif ($runtimeStatus.liveConfigured -eq $false -and $runtimeStatus.liveEnabled -eq $false -and $runtimeStatus.testEnabled -eq $false -and $runtimeStatus.liveKillSwitchActive -eq $true) {
                if ($liveRequested) {
                    $backendRestartOutcome = 'blocked_missing_shutdown_control'
                    throw 'Existing Backend is in SafeMode but does not expose its protected shutdown control. Live was not downgraded silently; the process and kill switch were preserved.'
                }
                $env:SEPAY_LIVE_MODE = '0'
                $env:SEPAY_TEST_MODE = '0'
                $operatorKillSwitch = $true
                Write-Warning 'Backend remains in verified SafeMode; the local website can continue.'
            } else {
                throw 'Existing Backend mode differs and cannot be changed safely; no process was force-stopped.'
            }
        } elseif ($runtimeStatus.shutdownControlReady -ne $true -and $liveRequested) {
            $operatorKillSwitch = $true
            $backendRestartOutcome = 'blocked_missing_shutdown_control'
            throw 'Backend runtime has no protected shutdown control; Live cannot be verified or released.'
        }
    }
    if ($null -eq $backendPid) {
        $backendStartProcess = Start-BackendProcess
        if ($null -eq $backendStartProcess) { throw 'Backend process creation failed.' }
        $backendPid = [int]$backendStartProcess.Id
        $backendRestartOutcome = if ($backendRestartAttempted) { 'restarted_direct_node' } else { 'started_direct_node' }
        $backendListeners = Wait-ForBackendListener $backendPid
    } else {
        Write-Host "Backend 3000: adopting verified project process PID $backendPid."
    }
    $backendHealth = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/test-db' -TimeoutSec 15
    if ($backendHealth.success -ne $true) { throw 'Backend database health check failed.' }
    $databaseReady = $true
    $runtimeStatus = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/internal/sepay-runtime-status' -TimeoutSec 8
    $backendShutdownControlReady = $runtimeStatus.shutdownControlReady -eq $true
    if ([int]$runtimeStatus.pid -ne $backendPid) { throw 'Runtime status endpoint belongs to a different Backend PID than the launcher verified.' }
    $killSwitchActive = Test-Path -LiteralPath $liveKillSwitchPath
    if ($runtimeStatus.testEnabled -ne $false) { throw 'Backend Test mode is unexpectedly enabled; startup stopped.' }
    if ($runtimeStatus.liveEnabled -eq $true -and $killSwitchActive) {
        Start-Sleep -Milliseconds 200
        $runtimeStatus = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/internal/sepay-runtime-status' -TimeoutSec 8
    }
    if ($runtimeStatus.liveEnabled -eq $true -and $killSwitchActive) {
        throw 'Backend did not honor the active emergency kill switch; no further startup action was taken.'
    }
    if ($runtimeStatus.liveConfigured -ne ($env:SEPAY_LIVE_MODE -eq '1') -or
        $runtimeStatus.liveEnabled -ne (($env:SEPAY_LIVE_MODE -eq '1') -and !$killSwitchActive) -or
        $runtimeStatus.liveKillSwitchActive -ne $killSwitchActive) {
        if ($liveRequested -and $runtimeStatus.liveEnabled -eq $false -and $runtimeStatus.testEnabled -eq $false -and $runtimeStatus.liveKillSwitchActive -eq $true) {
            $backendRestartOutcome = if ($backendRestartAttempted) { 'restarted_but_live_configuration_mismatch' } else { 'reused_backend_live_configuration_mismatch' }
            throw ("Backend runtime mode mismatch: apiPid={0}; expectedPid={1}; liveConfigured={2}; liveEnabled={3}; test={4}; killSwitch={5}; paymentScope={6}; handmadeEnabled={7}; handmadeScope={8}; expectedLiveConfigured={9}." -f [int]$runtimeStatus.pid, [int]$backendPid, [bool]$runtimeStatus.liveConfigured, [bool]$runtimeStatus.liveEnabled, [bool]$runtimeStatus.testEnabled, [bool]$runtimeStatus.liveKillSwitchActive, [string]$runtimeStatus.paymentScope, [bool]$runtimeStatus.handmadeEnabled, [string]$runtimeStatus.handmadeScope, [bool]($env:SEPAY_LIVE_MODE -eq '1'))
        }
        throw 'Backend SePay runtime status does not match the requested mode or kill switch.'
    }
    $backendRequestedModeVerified = $runtimeStatus.liveConfigured -eq ($env:SEPAY_LIVE_MODE -eq '1') -and $runtimeStatus.testEnabled -eq ($env:SEPAY_TEST_MODE -eq '1')
    if ($liveRequested -and !$backendRequestedModeVerified) { throw 'Backend runtime mode verification failed; the kill switch remains active.' }
    if ($livePreflightPassed -and ($runtimeStatus.secretConfigured -ne $true -or
        $runtimeStatus.receivingAccountConfigured -ne $true -or
        $runtimeStatus.paymentScope -ne 'ready_made' -or
        $runtimeStatus.handmadeEnabled -ne $true -or
        $runtimeStatus.handmadeScope -ne 'all' -or
        $runtimeStatus.shutdownControlReady -ne $true)) {
        $livePreflightPassed = $false
        $operatorKillSwitch = $true
        Write-Warning 'Backend runtime scopes/credentials differ from the verified Live preflight; keeping Live blocked.'
    }
    $backendRuntimeReady = $true
    $recommendations = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/recommendations/for-you' -TimeoutSec 20
    $items = @($recommendations.data)
    if ($recommendations.success -ne $true -or $items.Count -gt 6 -or ($items | Where-Object { !$_.reason -or !$_.reason_code }).Count -gt 0) {
        throw 'Recommendation API did not return the updated response structure.'
    }
    Write-Host ("Backend 3000: healthy; recommendations mode={0}, items={1}." -f $recommendations.mode, $items.Count)
    Save-HandmadeRuntimeState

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

    $frontendPid = [int]$frontendListeners[0].OwningProcess
    Save-HandmadeRuntimeState
    $proxyScript = Join-Path $backendRoot 'scripts\sepayWebhookProxy.cjs'
    $proxyListeners = @(Get-ProjectPortListeners 8787)
    $proxyPid = $null
    if ($proxyListeners.Count -gt 0) {
        foreach ($listener in $proxyListeners) {
            $process = Get-ProcessDetails ([int]$listener.OwningProcess)
            $proxyCommandVerified = $process.CommandLine -match [regex]::Escape($proxyScript) -or $process.CommandLine -match '(?:^|[\\/\s])scripts[\\/]sepayWebhookProxy\.cjs(?:\s|$)'
            if ($process.Name -ne 'node.exe') {
                throw 'Port 8787 belongs to an unverified process; refusing to attach or start another proxy.'
            }
            if (!$proxyCommandVerified) {
                if (![string]::IsNullOrWhiteSpace([string]$process.CommandLine) -or $proxyListeners.Count -ne 1) {
                    throw 'Port 8787 process identity is ambiguous; refusing to attach or start another proxy.'
                }
                $unseenProxyMethodStatus = 0
                try { $null = Invoke-WebRequest -Uri 'http://127.0.0.1:8787/api/webhooks/sepay' -Method Get -TimeoutSec 5 -UseBasicParsing; $unseenProxyMethodStatus = 200 }
                catch { if ($_.Exception.Response) { $unseenProxyMethodStatus = [int]$_.Exception.Response.StatusCode } }
                $unseenProxyRouteStatus = 0
                try { $null = Invoke-WebRequest -Uri 'http://127.0.0.1:8787/not-allowed' -Method Get -TimeoutSec 5 -UseBasicParsing; $unseenProxyRouteStatus = 200 }
                catch { if ($_.Exception.Response) { $unseenProxyRouteStatus = [int]$_.Exception.Response.StatusCode } }
                if ($unseenProxyMethodStatus -ne 405 -or $unseenProxyRouteStatus -ne 404) {
                    throw 'Port 8787 owner could not be identified and did not prove the required proxy route restrictions; no duplicate was started.'
                }
                Write-Host 'Webhook proxy 8787: command line is not visible to this session; unique Node listener verified by exact 405/404 route behavior.'
            }
            $proxyPid = [int]$listener.OwningProcess
        }
    } else {
        Start-Process -FilePath $nodeExe -ArgumentList @($proxyScript) -WorkingDirectory $backendRoot -WindowStyle Hidden | Out-Null
        $proxyListeners = Wait-ForPort 8787 20
        $proxyPid = [int]$proxyListeners[0].OwningProcess
    }
    $proxyMethodStatus = 0
    try { $null = Invoke-WebRequest -Uri 'http://127.0.0.1:8787/api/webhooks/sepay' -Method Get -TimeoutSec 8 -UseBasicParsing; $proxyMethodStatus = 200 }
    catch { if ($_.Exception.Response) { $proxyMethodStatus = [int]$_.Exception.Response.StatusCode } }
    if ($proxyMethodStatus -ne 405) { throw 'Webhook proxy did not reject GET with HTTP 405.' }
    $proxyRouteStatus = 0
    try { $null = Invoke-WebRequest -Uri 'http://127.0.0.1:8787/not-allowed' -Method Get -TimeoutSec 8 -UseBasicParsing; $proxyRouteStatus = 200 }
    catch { if ($_.Exception.Response) { $proxyRouteStatus = [int]$_.Exception.Response.StatusCode } }
    if ($proxyRouteStatus -ne 404) { throw 'Webhook proxy did not block an unapproved path with HTTP 404.' }
    $proxyReady = $true
    Write-Host "Webhook proxy 8787: verified (PID $proxyPid; POST path only)."
    Save-HandmadeRuntimeState

    try {
    if ($UseQuickTunnel) {
    $tunnelProvider = 'cloudflare-quick'
    $activeNgrokProcesses = @(Get-CimInstance Win32_Process -Filter "Name='ngrok.exe'" -ErrorAction Stop)
    $ngrokForProxy = @($activeNgrokProcesses | Where-Object { $_.CommandLine -match '(?i)ngrok\.exe"?\s+http\s+8787' })
    $ngrokUnobservable = @($activeNgrokProcesses | Where-Object { [string]::IsNullOrWhiteSpace([string]$_.CommandLine) })
    if ($ngrokForProxy.Count -gt 0 -or $ngrokUnobservable.Count -gt 0) {
        throw 'An Ngrok endpoint may still target the webhook proxy; run stop-dev.ps1 before switching to the Cloudflare rollback path.'
    }
    $allCloudflaredProcesses = @(Get-CimInstance Win32_Process -Filter "Name='cloudflared.exe'" -ErrorAction Stop)
    $cloudflaredProcesses = @($allCloudflaredProcesses | Where-Object { $_.CommandLine -match 'tunnel\s+--url\s+https?://127\.0\.0\.1:8787' })
    $tunnelCommandLineUnobservable = $false
    $unobservableCloudflared = @($allCloudflaredProcesses | Where-Object { [string]::IsNullOrWhiteSpace([string]$_.CommandLine) })
    if ($cloudflaredProcesses.Count -eq 0 -and $unobservableCloudflared.Count -gt 0) {
        if ($allCloudflaredProcesses.Count -ne 1) { throw 'cloudflared command lines are unavailable and multiple instances exist; refusing to create a possible duplicate tunnel.' }
        $cloudflaredProcesses = @($unobservableCloudflared[0])
        $tunnelCommandLineUnobservable = $true
    }
    # Resolve a stale, project-owned tunnel before entering the reuse/start branch.
    # Doing this inside the reuse branch leaves the branch decision unchanged and can
    # accidentally retain the old URL while the PID has already been cleared.
    if ($cloudflaredProcesses.Count -eq 1 -and !$tunnelCommandLineUnobservable) {
        $candidateTunnel = $cloudflaredProcesses[0]
        $candidateTunnelPid = [int]$candidateTunnel.ProcessId
        $candidateTunnelProcess = Get-Process -Id $candidateTunnelPid -ErrorAction Stop
        $candidateTunnelPath = [string]$candidateTunnelProcess.Path
        $candidateCommandLineVerified = ![string]::IsNullOrWhiteSpace([string]$candidateTunnel.CommandLine) -and
            $candidateTunnel.CommandLine -match 'cloudflared\.exe"?\s+tunnel\s+--url\s+http://127\.0\.0\.1:8787'
        $candidateStateStartMatches = $false
        $candidateProjectMatches = $runtimeState -and
            $runtimeState.projectRoot -eq $projectRoot -and
            [int]$runtimeState.tunnelPid -eq $candidateTunnelPid -and
            ![string]::IsNullOrWhiteSpace([string]$runtimeState.tunnelStartedUtc)
        if ($candidateProjectMatches) {
            try {
                $candidateSavedStart = [DateTime]::Parse(
                    [string]$runtimeState.tunnelStartedUtc,
                    [Globalization.CultureInfo]::InvariantCulture,
                    [Globalization.DateTimeStyles]::RoundtripKind
                ).ToUniversalTime()
                $candidateStateStartMatches = [Math]::Abs(($candidateSavedStart - $candidateTunnelProcess.StartTime.ToUniversalTime()).TotalSeconds) -lt 3
            } catch { $candidateStateStartMatches = $false }
        }
        if ($candidateStateStartMatches -and $candidateCommandLineVerified -and
            [System.IO.Path]::GetFileName($candidateTunnelPath) -ieq 'cloudflared.exe' -and
            $runtimeState.quickTunnelUrl -match '^https://[a-z0-9-]+\.trycloudflare\.com/?$') {
            $savedTunnelLogs = @([string]$runtimeState.tunnelLogPath -split ';' | Where-Object { ![string]::IsNullOrWhiteSpace($_) })
            $savedLogsBelongToProject = $savedTunnelLogs.Count -ge 2
            $runtimePrefix = [System.IO.Path]::GetFullPath($runtimeDirectory).TrimEnd('\') + '\'
            foreach ($savedLog in $savedTunnelLogs) {
                try {
                    $fullSavedLog = [System.IO.Path]::GetFullPath($savedLog)
                    if (!$fullSavedLog.StartsWith($runtimePrefix, [System.StringComparison]::OrdinalIgnoreCase) -or
                        !(Test-Path -LiteralPath $fullSavedLog)) { $savedLogsBelongToProject = $false }
                } catch { $savedLogsBelongToProject = $false }
            }
            $savedStderrPath = @($savedTunnelLogs | Where-Object { $_ -match '\.stderr\.log$' }) | Select-Object -First 1
            $savedStderrText = if ($savedStderrPath) { Get-Content -LiteralPath $savedStderrPath -Raw -ErrorAction SilentlyContinue } else { '' }
            $cloudflareForgotTunnel = [string]$savedStderrText -match '(?i)Unauthorized: Tunnel not found'
            $savedTunnelDnsMissing = $false
            try {
                $savedHost = ([uri]$runtimeState.quickTunnelUrl).Host
                $savedAddresses = @(Get-QuickTunnelDnsAddresses $savedHost '')
                $savedTunnelDnsMissing = $savedAddresses.Count -eq 0
            } catch {
                $dnsFailure = [string]$_.Exception.Message
                $savedTunnelDnsMissing = $dnsFailure -match '(?i)DNS name does not exist|DNS_ERROR_RCODE_NAME_ERROR|Non-existent domain'
            }
            if (($cloudflareForgotTunnel -or ($runtimeState.tunnelReady -eq $false -and $savedTunnelDnsMissing)) -and $savedLogsBelongToProject) {
                Write-Warning "Saved Quick Tunnel PID $candidateTunnelPid is verified as this project's expired tunnel; stopping only that PID before creating a replacement."
                Stop-Process -Id $candidateTunnelPid -ErrorAction Stop
                $stopDeadline = (Get-Date).AddSeconds(10)
                do {
                    Start-Sleep -Milliseconds 250
                    $stillRunning = Get-Process -Id $candidateTunnelPid -ErrorAction SilentlyContinue
                } while ($stillRunning -and (Get-Date) -lt $stopDeadline)
                if ($stillRunning) { throw 'The verified expired Quick Tunnel process did not stop cleanly; no replacement Tunnel was started.' }
                $cloudflaredProcesses = @()
                Write-Host 'Expired HandmadeShop Quick Tunnel stopped; creating exactly one replacement Tunnel.'
            }
        }
    }
    $tunnelPid = $null
    if ($cloudflaredProcesses.Count -gt 0) {
        if ($cloudflaredProcesses.Count -ne 1) { throw 'Multiple Quick Tunnel processes target the webhook proxy; refusing to choose one.' }
        $tunnelProcess = $cloudflaredProcesses[0]
        $cloudflaredPath = (Get-Process -Id ([int]$tunnelProcess.ProcessId) -ErrorAction Stop).Path
        $tunnelPid = [int]$tunnelProcess.ProcessId
        $runningTunnel = Get-Process -Id $tunnelPid -ErrorAction Stop
        $tunnelStartedUtc = $runningTunnel.StartTime.ToUniversalTime().ToString('o')
        $stateStartMatches = $false
        $stateProjectMatches = $runtimeState -and
            $runtimeState.projectRoot -eq $projectRoot -and
            [int]$runtimeState.tunnelPid -eq $tunnelPid -and
            ![string]::IsNullOrWhiteSpace([string]$runtimeState.tunnelStartedUtc)
        if ($stateProjectMatches) {
            try {
                if ($runtimeState.tunnelStartedUtc -is [DateTime]) {
                    $savedTunnelStart = ([DateTime]$runtimeState.tunnelStartedUtc).ToUniversalTime()
                } else {
                    $savedTunnelStart = [DateTime]::Parse(
                        [string]$runtimeState.tunnelStartedUtc,
                        [Globalization.CultureInfo]::InvariantCulture,
                        [Globalization.DateTimeStyles]::RoundtripKind
                    ).ToUniversalTime()
                }
                $stateStartMatches = [Math]::Abs(($savedTunnelStart - $runningTunnel.StartTime.ToUniversalTime()).TotalSeconds) -lt 3
            } catch { $stateStartMatches = $false }
        }
        $commandLineVerified = ![string]::IsNullOrWhiteSpace([string]$tunnelProcess.CommandLine) -and
            $tunnelProcess.CommandLine -match 'cloudflared\.exe"?\s+tunnel\s+--url\s+http://127\.0\.0\.1:8787'
        if ((!$commandLineVerified -and !$stateStartMatches) -or
            ([string]::IsNullOrWhiteSpace($cloudflaredPath) -and !$tunnelCommandLineUnobservable)) {
            throw 'Existing cloudflared process identity could not be verified.'
        }
        $currentLogPaths = @()
        if ($stateStartMatches -and $runtimeState.quickTunnelUrl -match '^https://[a-z0-9-]+\.trycloudflare\.com/?$') {
            $QuickTunnelUrl = ([string]$runtimeState.quickTunnelUrl).TrimEnd('/')
            if ($runtimeState.tunnelLogPath) { $tunnelLogPath = [string]$runtimeState.tunnelLogPath }
        } else {
            $logCandidates = @()
            foreach ($pattern in @('cloudflared.*.stdout.log', 'cloudflared.*.stderr.log')) {
                $logCandidates += @(Get-ChildItem -LiteralPath $runtimeDirectory -Filter $pattern -File -ErrorAction SilentlyContinue)
            }
            foreach ($legacyLog in @((Join-Path $runtimeDirectory 'cloudflared.stdout.log'), (Join-Path $runtimeDirectory 'cloudflared.stderr.log'))) {
                if (Test-Path -LiteralPath $legacyLog) { $logCandidates += Get-Item -LiteralPath $legacyLog }
            }
            if ($stateStartMatches -and ![string]::IsNullOrWhiteSpace([string]$runtimeState.tunnelLogPath)) {
                foreach ($stateLog in ([string]$runtimeState.tunnelLogPath -split ';')) {
                    if (Test-Path -LiteralPath $stateLog) { $logCandidates += Get-Item -LiteralPath $stateLog }
                }
            }
            $processStartUtc = $runningTunnel.StartTime.ToUniversalTime()
            foreach ($logItem in @($logCandidates | Sort-Object FullName -Unique)) {
                $logCreatedUtc = $logItem.CreationTimeUtc
                $logBelongsToProcessStart = $logCreatedUtc -ge $processStartUtc.AddSeconds(-3) -and
                    $logCreatedUtc -le $processStartUtc.AddSeconds(15) -and
                    $logItem.LastWriteTimeUtc -ge $processStartUtc.AddSeconds(-2)
                if ($logBelongsToProcessStart) { $currentLogPaths += $logItem.FullName }
            }
            $loggedUrls = @()
            foreach ($candidateLog in $currentLogPaths) {
                $candidateText = Get-Content -LiteralPath $candidateLog -Raw -ErrorAction SilentlyContinue
                if ($candidateText) { $loggedUrls += [regex]::Matches([string]$candidateText, 'https://[a-z0-9-]+\.trycloudflare\.com', [System.Text.RegularExpressions.RegexOptions]::IgnoreCase) | ForEach-Object { $_.Value.TrimEnd('/') } }
            }
            $loggedUrls = @($loggedUrls | Select-Object -Unique)
            if ($loggedUrls.Count -ne 1) { throw 'Quick Tunnel PID is running, but no unique URL could be tied to its current process logs; refusing to reuse the saved URL or create a duplicate.' }
            $QuickTunnelUrl = [string]$loggedUrls[0]
            $tunnelLogPath = $currentLogPaths -join ';'
        }
        if (![string]::IsNullOrWhiteSpace($requestedQuickTunnelUrl) -and $requestedQuickTunnelUrl.TrimEnd('/') -ne $QuickTunnelUrl) {
            throw 'The supplied Quick Tunnel URL does not match the verified URL for the active cloudflared PID.'
        }
    } else {
        $cloudflaredCommand = Get-Command cloudflared.exe -ErrorAction SilentlyContinue
        $cloudflaredPath = if ($cloudflaredCommand) { $cloudflaredCommand.Source } else { 'C:\Program Files (x86)\cloudflared\cloudflared.exe' }
        if (!(Test-Path -LiteralPath $cloudflaredPath)) { throw 'cloudflared.exe was not found; no Tunnel was started.' }
        $QuickTunnelUrl = $null
        $tunnelLogId = [guid]::NewGuid().ToString('N')
        $tunnelStdout = Join-Path $runtimeDirectory ('cloudflared.' + $tunnelLogId + '.stdout.log')
        $tunnelStderr = Join-Path $runtimeDirectory ('cloudflared.' + $tunnelLogId + '.stderr.log')
        $tunnelLogPath = $tunnelStdout + ';' + $tunnelStderr
        $tunnelStart = Start-Process -FilePath $cloudflaredPath -ArgumentList @('tunnel', '--url', 'http://127.0.0.1:8787', '--no-autoupdate') -WindowStyle Hidden -PassThru -RedirectStandardOutput $tunnelStdout -RedirectStandardError $tunnelStderr
        $tunnelPid = [int]$tunnelStart.Id
        $tunnelStart.Refresh()
        $tunnelStartedAt = $tunnelStart.StartTime
        $tunnelStartedUtc = $tunnelStartedAt.ToUniversalTime().ToString('o')
        $deadline = (Get-Date).AddSeconds(35)
        do {
            $logText = (Get-Content -LiteralPath $tunnelStdout -Raw -ErrorAction SilentlyContinue) + "`n" + (Get-Content -LiteralPath $tunnelStderr -Raw -ErrorAction SilentlyContinue)
            $match = [regex]::Match([string]$logText, 'https://[a-z0-9-]+\.trycloudflare\.com', [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
            if ($match.Success) { $QuickTunnelUrl = $match.Value.TrimEnd('/') ; break }
            $tunnelStart.Refresh()
            if ($tunnelStart.HasExited) {
                $startupLogText = [System.IO.File]::ReadAllText($tunnelStdout) + "`n" + [System.IO.File]::ReadAllText($tunnelStderr)
                if ($startupLogText -match '(?i)quick tunnel provisioning failed with status\s+429\s*:\s*\[10000\]\s*Tunnelstore request failed') {
                    throw "Cloudflare refused Quick Tunnel provisioning with HTTP 429 (Tunnelstore rate limit); no URL was issued. The launcher will not reuse the previous URL or immediately retry. Local logs: $tunnelLogPath"
                }
                if ($startupLogText -match '(?i)Unauthorized: Tunnel not found') {
                    throw "Cloudflare rejected the existing Quick Tunnel identity (Tunnel not found); no replacement URL was issued. Local logs: $tunnelLogPath"
                }
                throw "cloudflared exited before creating a Quick Tunnel (exit $($tunnelStart.ExitCode)); no saved URL is valid for this attempt. Local logs: $tunnelLogPath"
            }
            Start-Sleep -Milliseconds 400
        } while ((Get-Date) -lt $deadline)
        if ([string]::IsNullOrWhiteSpace($QuickTunnelUrl)) { throw "Timed out waiting for Quick Tunnel URL; see local logs in $runtimeDirectory." }
        if (![string]::IsNullOrWhiteSpace($requestedQuickTunnelUrl) -and $requestedQuickTunnelUrl.TrimEnd('/') -ne $QuickTunnelUrl) {
            throw 'The supplied Quick Tunnel URL does not match the URL issued to the newly started cloudflared PID.'
        }
    }
    if ($QuickTunnelUrl -notmatch '^https://[a-z0-9-]+\.trycloudflare\.com/?$') { throw 'Quick Tunnel URL is not a valid trycloudflare HTTPS hostname.' }
    $QuickTunnelUrl = $QuickTunnelUrl.TrimEnd('/')
    $tunnelState = Get-Content -LiteralPath $runtimeStatePath -Raw | ConvertFrom-Json -ErrorAction Stop
    $tunnelState.quickTunnelUrl = $QuickTunnelUrl
    $tunnelState.tunnelPid = $tunnelPid
    $tunnelState.tunnelLogPath = $tunnelLogPath
    $tunnelState.tunnelStartedUtc = $tunnelStartedUtc
    $tunnelState | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $runtimeStatePath -Encoding UTF8
    Set-HandmadePrivateAcl $runtimeStatePath $false

    $publicMethodStatus = 0
    $publicRouteStatus = 0
    $dnsReady = $false
    $dnsSource = 'none'
    $probeTransport = 'none'
    $systemDnsError = ''
    $publicDnsIps = @()
    $publicDnsResults = [ordered]@{ '1.1.1.1' = 'not-queried'; '8.8.8.8' = 'not-queried' }
    $probeAttempt = 0
    $maxProbeAttempts = 8
    $tunnelHostName = ([uri]$QuickTunnelUrl).Host
    do {
        $probeAttempt++
        $dnsReady = $false
        $dnsSource = 'none'
        $systemDnsIps = @()
        try {
            $systemDnsIps = @(Get-QuickTunnelDnsAddresses $tunnelHostName '')
            if ($systemDnsIps.Count -gt 0) { $dnsReady = $true; $dnsSource = 'Windows resolver' }
        } catch {
            $dnsReady = $false
            $systemDnsError = $_.Exception.GetType().Name + ': ' + $_.Exception.Message
        }

        if ($systemDnsIps.Count -gt 0) {
            $publicMethodStatus = Get-QuickTunnelPowerShellStatus ($QuickTunnelUrl + '/api/webhooks/sepay')
            $publicRouteStatus = Get-QuickTunnelPowerShellStatus ($QuickTunnelUrl + '/not-allowed')
            if ($publicMethodStatus -eq 405 -and $publicRouteStatus -eq 404) {
                $probeTransport = 'PowerShell HTTPS'
                break
            }
        }

        # A transient/negative Windows DNS cache must not mask a healthy public tunnel.
        # Query public resolvers directly and pin curl to the returned edge IP; curl still
        # validates the HTTPS certificate and hostname (no -k / insecure mode).
        if ($publicDnsIps.Count -eq 0 -and ($probeAttempt -eq 1 -or ($probeAttempt % 3) -eq 0)) {
            foreach ($resolver in @('1.1.1.1', '8.8.8.8')) {
                try {
                    $resolverIps = @(Get-QuickTunnelDnsAddresses $tunnelHostName $resolver)
                    if ($resolverIps.Count -gt 0) {
                        $publicDnsIps += $resolverIps
                        $publicDnsResults[$resolver] = 'A record'
                    } else { $publicDnsResults[$resolver] = 'no A record' }
                } catch {
                    $publicDnsResults[$resolver] = $_.Exception.GetType().Name
                }
            }
            $publicDnsIps = @($publicDnsIps | Select-Object -Unique)
        }

        if ($systemDnsIps.Count -eq 0 -and $publicDnsIps.Count -gt 0) {
            $dnsReady = $true
            $dnsSource = 'public DNS fallback'
        }
        $curlAddresses = if ($systemDnsIps.Count -gt 0) { $systemDnsIps } else { $publicDnsIps }
        if ($curlAddresses.Count -gt 0) {
            foreach ($edgeIp in $curlAddresses) {
                $curlMethodStatus = Get-QuickTunnelCurlStatus ($QuickTunnelUrl + '/api/webhooks/sepay') $tunnelHostName $edgeIp
                $curlRouteStatus = Get-QuickTunnelCurlStatus ($QuickTunnelUrl + '/not-allowed') $tunnelHostName $edgeIp
                if ($curlMethodStatus -eq 405 -and $curlRouteStatus -eq 404) {
                    $publicMethodStatus = $curlMethodStatus
                    $publicRouteStatus = $curlRouteStatus
                    $probeTransport = 'curl.exe HTTPS with verified host resolution'
                    break
                }
                $publicMethodStatus = $curlMethodStatus
                $publicRouteStatus = $curlRouteStatus
            }
            if ($publicMethodStatus -eq 405 -and $publicRouteStatus -eq 404) { break }
        }

        if ($probeAttempt -lt $maxProbeAttempts) { Start-Sleep -Seconds 2 }
    } while ($probeAttempt -lt $maxProbeAttempts)

    $tunnelReady = $dnsReady -and $publicMethodStatus -eq 405 -and $publicRouteStatus -eq 404
    $tunnelDnsSource = $dnsSource
    $tunnelProbeTransport = $probeTransport
    if ($tunnelReady) {
        Set-Content -LiteralPath $quickTunnelUrlPath -Value $QuickTunnelUrl -Encoding ASCII
        Set-Content -LiteralPath $publicTunnelUrlPath -Value $QuickTunnelUrl -Encoding ASCII
        Write-Host "Quick Tunnel: ready (PID $tunnelPid; DNS=$dnsSource; HTTPS=$probeTransport). Webhook URL: $QuickTunnelUrl/api/webhooks/sepay"
        Write-Host 'Copy the URL above into SePay Dashboard only when you choose to configure it; the launcher does not enable the webhook.'
        Write-Output 'SEPAY_TUNNEL_READY'
    } else {
        $resolverSummary = '1.1.1.1=' + $publicDnsResults['1.1.1.1'] + '; 8.8.8.8=' + $publicDnsResults['8.8.8.8']
        $systemDnsSummary = if ($systemDnsError) { $systemDnsError } else { 'no A record' }
        $tunnelState = Get-Content -LiteralPath $runtimeStatePath -Raw | ConvertFrom-Json -ErrorAction Stop
        $tunnelState.tunnelReady = $false
        $tunnelState.tunnelDnsSource = $tunnelDnsSource
        $tunnelState.tunnelProbeTransport = $tunnelProbeTransport
        $tunnelState.tunnelWebhookGetStatus = $publicMethodStatus
        $tunnelState.tunnelUnapprovedGetStatus = $publicRouteStatus
        $tunnelState | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $runtimeStatePath -Encoding UTF8
        Set-HandmadePrivateAcl $runtimeStatePath $false
        Write-Warning "SEPAY_TUNNEL_NOT_READY: current PID=$tunnelPid; candidate URL=$QuickTunnelUrl; Windows DNS=$systemDnsSummary; public DNS=[$resolverSummary]; webhook GET=$publicMethodStatus; unapproved route GET=$publicRouteStatus. No Live route will be enabled."
        Write-Output 'SEPAY_TUNNEL_NOT_READY'
        Write-Output 'WEBSITE_READY: http://localhost:5173 (local services passed; SePay tunnel is unavailable)'
    }
    } else {
        $tunnelProvider = 'ngrok-free'
        if (![string]::IsNullOrWhiteSpace($requestedQuickTunnelUrl)) { throw 'QuickTunnelUrl can only be used together with -UseQuickTunnel.' }
        if (!(Test-Path -LiteralPath $ngrokRuntimeModule)) { throw 'Ngrok runtime module is missing; no public tunnel was started.' }
        Import-Module $ngrokRuntimeModule -Force -DisableNameChecking
        if (!(Test-Path -LiteralPath $ngrokExecutable)) { throw 'Verified Ngrok executable is missing; install it from the official ngrok.com Windows download before Live can be enabled.' }
        $activeCloudflaredProcesses = @(Get-CimInstance Win32_Process -Filter "Name='cloudflared.exe'" -ErrorAction Stop)
        $cloudflareForProxy = @($activeCloudflaredProcesses | Where-Object { $_.CommandLine -match '(?i)tunnel\s+--url\s+https?://127\.0\.0\.1:8787' })
        $cloudflareUnobservable = @($activeCloudflaredProcesses | Where-Object { [string]::IsNullOrWhiteSpace([string]$_.CommandLine) })
        if ($cloudflareForProxy.Count -gt 0 -or $cloudflareUnobservable.Count -gt 0) {
            throw 'A Cloudflare tunnel may still target the webhook proxy; run stop-dev.ps1 before switching the public ingress to Ngrok.'
        }
        $ngrokProcesses = @(Get-CimInstance Win32_Process -Filter "Name='ngrok.exe'" -ErrorAction Stop)
        $ngrokStarted = $false
        $ngrokLogPath = $null
        if ($ngrokProcesses.Count -gt 0) {
            if ($ngrokProcesses.Count -ne 1) { throw 'Multiple Ngrok agents are running; refusing to create or reuse an ambiguous endpoint.' }
            $candidate = $ngrokProcesses[0]
            $candidateId = [int]$candidate.ProcessId
            $candidateProcess = Get-Process -Id $candidateId -ErrorAction Stop
            $candidatePath = [string]$candidateProcess.Path
            $savedUrl = ([string]$runtimeState.quickTunnelUrl).Trim().TrimEnd('/')
            $savedStart = $false
            if ($runtimeState -and $runtimeState.projectRoot -eq $projectRoot -and
                $runtimeTunnelProvider -eq 'ngrok-free' -and [int]$runtimeState.tunnelPid -eq $candidateId -and
                ![string]::IsNullOrWhiteSpace([string]$runtimeState.tunnelStartedUtc)) {
                try {
                    $savedStartUtc = [DateTime]::Parse([string]$runtimeState.tunnelStartedUtc, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime()
                    $savedStart = [Math]::Abs(($savedStartUtc - $candidateProcess.StartTime.ToUniversalTime()).TotalSeconds) -lt 3
                } catch { $savedStart = $false }
            }
            $commandMatches = ![string]::IsNullOrWhiteSpace([string]$candidate.CommandLine) -and [string]$candidate.CommandLine -match '(?i)ngrok\.exe"?\s+http\s+8787'
            if (!$savedStart -or !$commandMatches -or $candidatePath -ine $ngrokExecutable) {
                throw 'An Ngrok process exists but is not verified as the launcher fixed-domain proxy endpoint; no duplicate was started.'
            }
            $tunnelPid = $candidateId
            $tunnelStartedUtc = $candidateProcess.StartTime.ToUniversalTime().ToString('o')
            $tunnelLogPath = [string]$runtimeState.tunnelLogPath
            if ([string]::IsNullOrWhiteSpace($tunnelLogPath) -or !(Test-Path -LiteralPath $tunnelLogPath)) { throw 'The owned Ngrok endpoint has no current-session log for URL verification.' }
            $loggedEndpoint = Get-NgrokStartupEndpointFromLog $tunnelLogPath
            if ($null -eq $loggedEndpoint -or ($savedUrl -and $savedUrl -ne $loggedEndpoint.Url)) {
                throw 'The saved Ngrok URL is not tied to the current process startup log; refusing to reuse it.'
            }
            $QuickTunnelUrl = [string]$loggedEndpoint.Url
            $agent = Invoke-RestMethod -Uri 'http://127.0.0.1:4040/api/tunnels' -TimeoutSec 4 -ErrorAction Stop
            $verifiedAgentEndpoint = Get-NgrokAgentEndpoint $agent $QuickTunnelUrl
            if ($null -eq $verifiedAgentEndpoint) { throw 'The Ngrok loopback agent does not report the logged domain forwarding to the approved proxy at port 8787.' }
            Write-Host "Reusing verified Ngrok endpoint PID $tunnelPid with the accounts fixed dev domain."
        } else {
            $agentListeners = @(Get-NetTCPConnection -State Listen -LocalPort 4040 -ErrorAction SilentlyContinue)
            if ($agentListeners.Count -gt 0) { throw 'Ngrok local agent port 4040 is already occupied; refusing to attach to an unverified agent.' }
            $unattributedAgent = $null
            try { $unattributedAgent = Invoke-RestMethod -Uri 'http://127.0.0.1:4040/api/tunnels' -TimeoutSec 2 -ErrorAction Stop } catch { $unattributedAgent = $null }
            if ($null -ne $unattributedAgent) { throw 'Ngrok agent API responds on 127.0.0.1:4040 but no listener owner was verified; refusing to create a duplicate tunnel.' }
            $ngrokCredential = Read-NgrokAuthtoken
            if ([string]::IsNullOrWhiteSpace($ngrokCredential)) { throw 'Ngrok agent credential is not enrolled. Run backend\scripts\configureNgrokCredential.ps1 once using the hidden prompt.' }
            $ngrokConfigPath = Ensure-NgrokAgentConfig
            $configOutput = @(& $ngrokExecutable config check --config $ngrokConfigPath 2>&1)
            if ($LASTEXITCODE -ne 0) { throw 'Dedicated Ngrok config failed ngrok config check; no tunnel was started.' }
            $ngrokLogId = [guid]::NewGuid().ToString('N')
            $ngrokLogPath = Join-Path $runtimeDirectory ('ngrok.' + $ngrokLogId + '.jsonl')
            $previousNgrokToken = [Environment]::GetEnvironmentVariable('NGROK_AUTHTOKEN', 'Process')
            try {
                [Environment]::SetEnvironmentVariable('NGROK_AUTHTOKEN', $ngrokCredential, 'Process')
                $ngrokStart = Start-Process -FilePath $ngrokExecutable -ArgumentList @('http','8787','--url','https://','--config',$ngrokConfigPath,'--log',$ngrokLogPath,'--log-format','json','--log-level','info') -WorkingDirectory $runtimeDirectory -WindowStyle Hidden -PassThru
            } finally {
                [Environment]::SetEnvironmentVariable('NGROK_AUTHTOKEN', $previousNgrokToken, 'Process')
                $ngrokCredential = $null
            }
            $tunnelPid = [int]$ngrokStart.Id
            $tunnelStartedUtc = $ngrokStart.StartTime.ToUniversalTime().ToString('o')
            $tunnelLogPath = $ngrokLogPath
            $deadline = (Get-Date).AddSeconds(45)
            do {
                $ngrokStart.Refresh()
                if ($ngrokStart.HasExited) { throw "Ngrok exited before issuing its account dev domain (exit $($ngrokStart.ExitCode)); inspect the protected local log at $ngrokLogPath." }
                if (Test-Path -LiteralPath $ngrokLogPath) {
                    $loggedEndpoint = Get-NgrokStartupEndpointFromLog $ngrokLogPath
                    if ($null -ne $loggedEndpoint) { $QuickTunnelUrl = [string]$loggedEndpoint.Url }
                }
                if (![string]::IsNullOrWhiteSpace($QuickTunnelUrl)) { break }
                Start-Sleep -Milliseconds 400
            } while ((Get-Date) -lt $deadline)
            if ([string]::IsNullOrWhiteSpace($QuickTunnelUrl)) { throw "Timed out waiting for a verified Ngrok fixed-domain startup log; inspect $ngrokLogPath." }
            if ($runtimeState -and $runtimeTunnelProvider -eq 'ngrok-free' -and
                $runtimeState.quickTunnelUrl -match '^https://[a-z0-9-]+\.ngrok-free\.(dev|app)$' -and
                $runtimeState.quickTunnelUrl -ne $QuickTunnelUrl) {
                throw 'Ngrok issued a different dev domain than the previously recorded account endpoint; Live remains blocked pending SePay Dashboard review.'
            }
            Write-Host "New Ngrok endpoint issued by the authenticated Free account (PID $tunnelPid)."
        }
        $agentListenersAfterStart = @(Get-NetTCPConnection -State Listen -LocalPort 4040 -ErrorAction SilentlyContinue)
        if ($agentListenersAfterStart.Count -lt 1 -or @($agentListenersAfterStart | Where-Object {
            [int]$_.OwningProcess -ne [int]$tunnelPid -or $_.LocalAddress -notin @('127.0.0.1','::1')
        }).Count -gt 0) {
            throw 'Ngrok agent inspection/control API is not exclusively bound to loopback on the verified Ngrok PID.'
        }
        $agent = Invoke-RestMethod -Uri 'http://127.0.0.1:4040/api/tunnels' -TimeoutSec 4 -ErrorAction Stop
        $verifiedAgentEndpoint = Get-NgrokAgentEndpoint $agent $QuickTunnelUrl
        if ($null -eq $verifiedAgentEndpoint) {
            throw 'Ngrok agent endpoint verification failed: the current public domain does not uniquely forward to localhost port 8787.'
        }
        $tunnelState = Get-Content -LiteralPath $runtimeStatePath -Raw | ConvertFrom-Json -ErrorAction Stop
        $tunnelState.quickTunnelUrl = $QuickTunnelUrl
        $tunnelState.tunnelProvider = $tunnelProvider
        $tunnelState.tunnelPid = $tunnelPid
        $tunnelState.tunnelLogPath = $tunnelLogPath
        $tunnelState.tunnelStartedUtc = $tunnelStartedUtc
        $tunnelState | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $runtimeStatePath -Encoding UTF8
        Set-HandmadePrivateAcl $runtimeStatePath $false
        $publicMethodStatus = 0
        $publicRouteStatus = 0
        $publicPostStatus = 0
        $dnsReady = $false
        $dnsSource = 'none'
        $probeTransport = 'none'
        $systemDnsError = ''
        $publicDnsIps = @()
        $publicDnsResults = [ordered]@{ '1.1.1.1' = 'not-queried'; '8.8.8.8' = 'not-queried' }
        $probeAttempt = 0
        $maxProbeAttempts = 8
        $tunnelHostName = ([uri]$QuickTunnelUrl).Host
        $expectedPreReleasePostStatus = 401
        if (Test-Path -LiteralPath $liveKillSwitchPath) {
            # While the authenticated runtime kill switch is active, the backend intentionally
            # hides the webhook route. Verify that it remains hidden (404), then test HMAC after
            # a guarded release below; never weaken the kill-switch middleware for preflight.
            $expectedPreReleasePostStatus = 404
        }
        $publicPostExpectedStatus = $expectedPreReleasePostStatus
        do {
            $probeAttempt++
            $systemDnsIps = @()
            try { $systemDnsIps = @(Get-QuickTunnelDnsAddresses $tunnelHostName '') } catch { $systemDnsError = $_.Exception.GetType().Name }
            if ($systemDnsIps.Count -gt 0) { $dnsReady = $true; $dnsSource = 'Windows resolver' }
            if ($publicDnsIps.Count -eq 0 -and ($probeAttempt -eq 1 -or ($probeAttempt % 3) -eq 0)) {
                foreach ($resolver in @('1.1.1.1','8.8.8.8')) {
                    try { $publicDnsIps += @(Get-QuickTunnelDnsAddresses $tunnelHostName $resolver); if ($publicDnsIps.Count -gt 0) { $publicDnsResults[$resolver] = 'A record' } else { $publicDnsResults[$resolver] = 'no A record' } }
                    catch { $publicDnsResults[$resolver] = $_.Exception.GetType().Name }
                }
                $publicDnsIps = @($publicDnsIps | Select-Object -Unique)
            }
            $probeIps = if ($systemDnsIps.Count -gt 0) { $systemDnsIps } else { $publicDnsIps }
            if ($systemDnsIps.Count -eq 0 -and $publicDnsIps.Count -gt 0) { $dnsReady = $true; $dnsSource = 'public DNS fallback' }
            foreach ($edgeIp in $probeIps) {
                $publicMethodStatus = Get-QuickTunnelCurlStatus ($QuickTunnelUrl + '/api/webhooks/sepay') $tunnelHostName $edgeIp
                $publicRouteStatus = Get-QuickTunnelCurlStatus ($QuickTunnelUrl + '/not-allowed') $tunnelHostName $edgeIp
                $publicPostStatus = Get-PublicInvalidSignaturePostStatus ($QuickTunnelUrl + '/api/webhooks/sepay') $tunnelHostName $edgeIp
                if ($publicMethodStatus -eq 405 -and $publicRouteStatus -eq 404 -and $publicPostStatus -eq $expectedPreReleasePostStatus) { $probeTransport = 'Ngrok HTTPS with verified DNS/TLS and POST route'; break }
            }
            if ($dnsReady -and $publicMethodStatus -eq 405 -and $publicRouteStatus -eq 404 -and $publicPostStatus -eq $expectedPreReleasePostStatus) { break }
            if ($probeAttempt -lt $maxProbeAttempts) { Start-Sleep -Seconds 2 }
        } while ($probeAttempt -lt $maxProbeAttempts)
        $tunnelReady = $dnsReady -and $publicMethodStatus -eq 405 -and $publicRouteStatus -eq 404 -and $publicPostStatus -eq $expectedPreReleasePostStatus
        $tunnelDnsSource = $dnsSource
        $tunnelProbeTransport = $probeTransport
        if ($tunnelReady) {
            Set-Content -LiteralPath $publicTunnelUrlPath -Value $QuickTunnelUrl -Encoding ASCII
            Write-Host "Ngrok Free endpoint ready (PID $tunnelPid; DNS=$dnsSource; HTTPS=$probeTransport). Fixed webhook URL: $QuickTunnelUrl/api/webhooks/sepay"
            Write-Output 'SEPAY_TUNNEL_READY'
        } else {
            $resolverSummary = '1.1.1.1=' + $publicDnsResults['1.1.1.1'] + '; 8.8.8.8=' + $publicDnsResults['8.8.8.8']
            $tunnelState = Get-Content -LiteralPath $runtimeStatePath -Raw | ConvertFrom-Json -ErrorAction Stop
            $tunnelState.tunnelReady = $false
            $tunnelState.tunnelDnsSource = $tunnelDnsSource
            $tunnelState.tunnelProbeTransport = $tunnelProbeTransport
            $tunnelState.tunnelWebhookGetStatus = $publicMethodStatus
            $tunnelState.tunnelWebhookPostStatus = $publicPostStatus
            $tunnelState.tunnelUnapprovedGetStatus = $publicRouteStatus
            $tunnelState | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $runtimeStatePath -Encoding UTF8
            Set-HandmadePrivateAcl $runtimeStatePath $false
            Write-Warning "SEPAY_TUNNEL_NOT_READY: Ngrok endpoint failed DNS/HTTPS/method checks; DNS=[$resolverSummary]; webhook GET=$publicMethodStatus; invalid-signature POST=$publicPostStatus (expected $expectedPreReleasePostStatus before release); unapproved route GET=$publicRouteStatus. Live remains blocked."
            Write-Output 'SEPAY_TUNNEL_NOT_READY'
            Write-Output 'WEBSITE_READY: http://localhost:5173 (local services passed; SePay tunnel is unavailable)'
        }
    }
    } catch {
        $tunnelReady = $false
        $tunnelDnsSource = 'unverified'
        $tunnelProbeTransport = 'none'
        $publicMethodStatus = 0
        $publicRouteStatus = 0
        $failedTunnelStillRunning = $false
        if ($tunnelPid -and [int]$tunnelPid -gt 0) {
            $failedTunnelStillRunning = [bool](Get-Process -Id ([int]$tunnelPid) -ErrorAction SilentlyContinue)
        }
        if (!$failedTunnelStillRunning) {
            $tunnelPid = $null
            $tunnelStartedUtc = $null
            $QuickTunnelUrl = $null
            if (Test-Path -LiteralPath $quickTunnelUrlPath) {
                Remove-Item -LiteralPath $quickTunnelUrlPath -Force -ErrorAction SilentlyContinue
            }
        }
        try { Save-HandmadeRuntimeState } catch { Write-Warning 'Could not save the tunnel failure state.' }
        Write-Warning ("SEPAY_TUNNEL_NOT_READY: {0}. Existing cloudflared processes were left untouched; no duplicate tunnel was started. Live remains blocked." -f $_.Exception.Message)
        Write-Output 'SEPAY_TUNNEL_NOT_READY'
        Write-Output 'WEBSITE_READY: http://localhost:5173 (local services passed; SePay tunnel is unavailable)'
    }

    $runtimeScopesReady = $runtimeStatus.liveConfigured -eq $true -and
        $runtimeStatus.secretConfigured -eq $true -and
        $runtimeStatus.receivingAccountConfigured -eq $true -and
        $runtimeStatus.testEnabled -eq $false -and
        $runtimeStatus.paymentScope -eq 'ready_made' -and
        $runtimeStatus.handmadeEnabled -eq $true -and
        $runtimeStatus.handmadeScope -eq 'all' -and
        $runtimeStatus.shutdownControlReady -eq $true
    $mayReleaseStartupKillSwitch = $liveRequested -and $livePreflightPassed -and
        $databaseReady -and $backendRuntimeReady -and $proxyReady -and $tunnelReady -and
        $runtimeScopesReady -and !$operatorKillSwitch
    if ($mayReleaseStartupKillSwitch) {
        try {
            $liveReleaseStage = 'release_startup_lock'
            if ($approvedKillSwitchReleaseAtStart) {
                if (!(Test-Path -LiteralPath $liveKillSwitchPath) -or
                    (Get-HandmadeFileSha256 $liveKillSwitchPath) -ne $approvedKillSwitchHashAtStart -or
                    (Get-Item -LiteralPath $liveKillSwitchPath -ErrorAction Stop).LastWriteTimeUtc.Ticks -ne $approvedKillSwitchWriteTicksAtStart) {
                    throw 'The confirmed kill switch changed during startup; preserving the current lock.'
                }
                Write-Host 'Explicit one-time kill-switch release confirmed; all startup guards passed before removal.'
            }
            Remove-Item -LiteralPath $liveKillSwitchPath -ErrorAction Stop
            $liveReleaseStage = 'verify_runtime_after_release'
            $runtimeStatus = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/internal/sepay-runtime-status' -TimeoutSec 8
            if ([int]$runtimeStatus.pid -ne $backendPid) { throw 'Backend PID changed during release verification; restore the kill switch.' }
            if ($runtimeStatus.liveEnabled -ne $true -or
                $runtimeStatus.testEnabled -ne $false -or
                $runtimeStatus.liveConfigured -ne $true -or
                $runtimeStatus.paymentScope -ne 'ready_made' -or
                $runtimeStatus.handmadeEnabled -ne $true -or
                $runtimeStatus.handmadeScope -ne 'all' -or
                $runtimeStatus.liveKillSwitchActive -ne $false) {
                throw 'Runtime did not confirm the requested Live scopes after startup checks.'
            }
            $postReleaseHmacStatus = 0
            $liveReleaseStage = 'verify_public_hmac_rejection'
            foreach ($edgeIp in @($probeIps)) {
                $postReleaseHmacStatus = Get-PublicInvalidSignaturePostStatus ($QuickTunnelUrl + '/api/webhooks/sepay') $tunnelHostName $edgeIp
                if ($postReleaseHmacStatus -eq 401) { break }
            }
            if ($postReleaseHmacStatus -ne 401) {
                throw "Post-release HTTPS/HMAC verification failed (invalid-signature POST=$postReleaseHmacStatus); restoring the Live kill switch."
            }
            $liveReleaseStage = 'finalize_runtime_state'
            $publicPostStatus = 401
            $publicPostExpectedStatus = 401
            $tunnelPostReleaseHmacVerified = $true
            $liveReleaseStage = 'complete'
            $liveReleaseFailureCode = ''
            Write-Host 'Post-release public HMAC guard: PASS (invalid signature rejected with HTTP 401; no payment data was written).'
            Remove-Item -LiteralPath $startupKillSwitchMarkerPath -Force -ErrorAction SilentlyContinue
            $liveRouteEnabled = $true
        } catch {
            $liveReleaseFailureStage = [string]$liveReleaseStage
            $tunnelPostReleaseHmacVerified = $false
            $liveReleaseFailureCode = if ($liveReleaseStage -eq 'verify_public_hmac_rejection' -and $postReleaseHmacStatus -ne 401) {
                'public_hmac_probe_status_' + [string]$postReleaseHmacStatus
            } elseif ($liveReleaseStage -eq 'finalize_runtime_state') {
                $exceptionType = if ($_.Exception) { $_.Exception.GetType().Name } else { 'UnknownError' }
                'runtime_state_finalize_' + [regex]::Replace([string]$exceptionType, '[^A-Za-z0-9_.-]', '')
            } elseif ($liveReleaseStage -eq 'verify_runtime_after_release') {
                'runtime_scope_verification_failed'
            } else {
                'startup_lock_release_failed'
            }
            Set-Content -LiteralPath $liveKillSwitchPath -Value 'disabled' -Encoding ASCII
            Set-HandmadePrivateAcl $liveKillSwitchPath $false
            if (!$operatorKillSwitch -and !$ConfirmReleaseLiveKillSwitch) { Set-HandmadeStartupKillSwitchMarker $liveKillSwitchPath $startupKillSwitchMarkerPath }
            $liveReleaseStage = 'blocked_and_lock_restored'
            Write-Warning ("SEPAY_LIVE_BLOCKED: final verification failed at {0} ({1}); kill switch restored. Local website remains available." -f $liveReleaseFailureStage, $liveReleaseFailureCode)
        }
    } elseif ($liveRequested) {
        if (!(Test-Path -LiteralPath $liveKillSwitchPath)) {
            Set-Content -LiteralPath $liveKillSwitchPath -Value 'disabled' -Encoding ASCII
            Set-HandmadePrivateAcl $liveKillSwitchPath $false
            if (!$operatorKillSwitch -and !$ConfirmReleaseLiveKillSwitch) { Set-HandmadeStartupKillSwitchMarker $liveKillSwitchPath $startupKillSwitchMarkerPath }
        }
        $liveBlockReason = if ($SafeMode) { 'SafeMode selected.' }
            elseif ($operatorKillSwitch) { 'An existing operator/emergency kill switch is active; it was preserved.' }
            elseif (!$livePreflightPassed) { 'Live preflight did not pass.' }
        elseif (!$tunnelReady) { 'The selected public tunnel did not pass DNS and HTTPS route checks.' }
            else { 'Runtime, database or proxy verification was incomplete.' }
        Write-Warning ("SEPAY_LIVE_BLOCKED: {0} Local website remains available; SePay Dashboard webhook was not changed." -f $liveBlockReason)
    } else {
        Write-Host 'SEPAY_LIVE=OFF; SEPAY_TEST=OFF (SafeMode). Emergency kill switch remains active.'
    }

    $mariaDbPid = [int]$dbListeners[0].OwningProcess
    if ($tunnelReady) { Write-Output 'WEBSITE_READY: http://localhost:5173' }
    if ($liveRouteEnabled) {
        Write-Host 'SEPAY_LIVE=ON; Test=OFF; scope=ready_made; Handmade=all.'
        Write-Host "SePay webhook endpoint (Ngrok Free fixed dev domain; Dashboard unchanged): $QuickTunnelUrl/api/webhooks/sepay"
    } elseif ($liveRequested) {
        Write-Host 'SEPAY_LIVE=BLOCKED; Test=OFF. Website remains local and the kill switch is active.'
    }
    Save-HandmadeRuntimeState
} catch {
    try { Save-HandmadeRuntimeState } catch { Write-Warning 'Could not refresh launcher ownership state; no process was force-stopped.' }
    throw
} finally {
    foreach ($name in @('DB_HOST', 'DB_PORT', 'DB_NAME', 'PORT')) {
        [Environment]::SetEnvironmentVariable($name, $savedEnvironment[$name], 'Process')
    }
}

} finally {
    foreach ($name in $sepayEnvironmentNames) {
        [Environment]::SetEnvironmentVariable($name, $savedSepayEnvironment[$name], 'Process')
    }
}

if (![string]::IsNullOrWhiteSpace($ElevationDiagnosticPath)) {
    $finalRuntimeStatus = $null
    try { $finalRuntimeStatus = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/internal/sepay-runtime-status' -TimeoutSec 5 } catch { }
    $finalKillSwitchActive = Test-Path -LiteralPath $liveKillSwitchPath
    $completionRecord = [ordered]@{
        status = 'completed'
        exitCode = 0
        liveEnabled = [bool]($null -ne $finalRuntimeStatus -and $finalRuntimeStatus.liveEnabled -eq $true -and !$finalKillSwitchActive)
        testEnabled = [bool]($null -ne $finalRuntimeStatus -and $finalRuntimeStatus.testEnabled -eq $true)
        liveConfigured = [bool]($null -ne $finalRuntimeStatus -and $finalRuntimeStatus.liveConfigured -eq $true)
        killSwitchActive = [bool]$finalKillSwitchActive
        liveReleaseFailureCode = [string]$liveReleaseFailureCode
        liveReleaseFailureStage = [string]$liveReleaseFailureStage
        liveRequested = [bool]$liveRequested
        livePreflightPassed = [bool]$livePreflightPassed
        livePreflightFailure = [string]$livePreflightFailure
        operatorKillSwitch = [bool]$operatorKillSwitch
        killSwitchOwnedByStartup = [bool]$startupKillSwitchOwnedAtStart
        approvedKillSwitchRelease = [bool]$approvedKillSwitchReleaseAtStart
        databaseReady = [bool]$databaseReady
        backendRuntimeReady = [bool]$backendRuntimeReady
        backendShutdownControlReady = [bool]$backendShutdownControlReady
        backendRestartAttempted = [bool]$backendRestartAttempted
        backendRestartOutcome = [string]$backendRestartOutcome
        backendRequestedModeVerified = [bool]$backendRequestedModeVerified
        proxyReady = [bool]$proxyReady
        runtimeScopesReady = [bool]$runtimeScopesReady
        mayReleaseStartupKillSwitch = [bool]$mayReleaseStartupKillSwitch
        liveBlockReason = [string]$liveBlockReason
        backendConfiguredLive = [bool]($null -ne $finalRuntimeStatus -and $finalRuntimeStatus.liveConfigured -eq $true)
        paymentScope = if ($null -ne $finalRuntimeStatus) { [string]$finalRuntimeStatus.paymentScope } else { '' }
        handmadeEnabled = [bool]($null -ne $finalRuntimeStatus -and $finalRuntimeStatus.handmadeEnabled -eq $true)
        handmadeScope = if ($null -ne $finalRuntimeStatus) { [string]$finalRuntimeStatus.handmadeScope } else { '' }
        tunnelPostReleaseHmacVerified = [bool]($null -ne $finalRuntimeStatus -and $finalRuntimeStatus.liveEnabled -eq $true -and !$finalKillSwitchActive -and $tunnelPostReleaseHmacVerified)
        liveReleaseStage = [string]$liveReleaseStage
        tunnelReady = [bool]$tunnelReady
        webhookUrl = if ($tunnelReady) { [string]($QuickTunnelUrl + '/api/webhooks/sepay') } else { '' }
    } | ConvertTo-Json -Compress
    [System.IO.File]::WriteAllText($ElevationDiagnosticPath, [string]$completionRecord)
}


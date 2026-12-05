$ErrorActionPreference = 'Stop'
$runtimeStatePath = Join-Path $env:LOCALAPPDATA 'HandmadeShop\runtime-state.json'
$projectRoot = 'D:\HandmadeShop'
$ngrokRuntimeModule = Join-Path $projectRoot 'backend\scripts\NgrokRuntime.psm1'
if (Test-Path -LiteralPath $ngrokRuntimeModule -PathType Leaf) {
    Import-Module $ngrokRuntimeModule -Force -DisableNameChecking
}
if (!(Test-Path -LiteralPath $runtimeStatePath)) {
    Write-Host 'No HandmadeShop launcher ownership state exists; no process was stopped.'
    exit 2
}
$state = Get-Content -LiteralPath $runtimeStatePath -Raw | ConvertFrom-Json -ErrorAction Stop
if ($state.projectRoot -ne $projectRoot -or $state.version -ne 1) { throw 'Launcher state does not identify the approved HandmadeShop project.' }
$tunnelProvider = Resolve-HandmadeTunnelProvider $state
$tunnelUrl = ([string]$state.quickTunnelUrl).Trim().TrimEnd('/')
if ([string]::IsNullOrWhiteSpace($tunnelUrl) -and $tunnelProvider -eq 'ngrok-free' -and (Test-Path -LiteralPath ([string]$state.tunnelLogPath))) {
    $loggedEndpoint = Get-NgrokStartupEndpointFromLog ([string]$state.tunnelLogPath)
    if ($null -ne $loggedEndpoint) { $tunnelUrl = [string]$loggedEndpoint.Url }
}

function Get-ProcessById([int]$ProcessId) {
    if ($ProcessId -le 0) { return $null }
    return Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction SilentlyContinue
}

function Wait-ProcessExit([int]$ProcessId, [int]$Seconds = 15) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    do {
        if ($null -eq (Get-ProcessById $ProcessId)) { return $true }
        Start-Sleep -Milliseconds 300
    } while ((Get-Date) -lt $deadline)
    return $false
}

function Get-ListenerIds([int]$Port) {
    return @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.OwningProcess } | Select-Object -Unique)
}

function Wait-PortClosed([int]$Port, [int]$Seconds = 15) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    do {
        if (@(Get-ListenerIds $Port).Count -eq 0) { return $true }
        Start-Sleep -Milliseconds 300
    } while ((Get-Date) -lt $deadline)
    return $false
}

function Stop-VerifiedProcess([int]$ProcessId, [string]$ExpectedName, [string]$CommandPattern, [string]$Label, [string]$RecordedStartUtc) {
    if ($ProcessId -le 0) { Write-Host "${Label}: not owned by this launcher; skipped."; return $true }
    $process = Get-ProcessById $ProcessId
    if ($null -eq $process) { Write-Host "${Label}: already stopped."; return $true }
    $identityVerified = ![string]::IsNullOrWhiteSpace([string]$process.CommandLine) -and $process.CommandLine -match $CommandPattern
    if (!$identityVerified -and [string]::IsNullOrWhiteSpace([string]$process.CommandLine) -and ![string]::IsNullOrWhiteSpace($RecordedStartUtc)) {
        try {
            $recordedStart = [DateTime]::Parse($RecordedStartUtc).ToUniversalTime()
            $actualStart = (Get-Process -Id $ProcessId -ErrorAction Stop).StartTime.ToUniversalTime()
            $identityVerified = [Math]::Abs(($recordedStart - $actualStart).TotalSeconds) -lt 3
        } catch { $identityVerified = $false }
    }
    if ($process.Name -ine $ExpectedName -or !$identityVerified) {
        Write-Warning "$Label PID $ProcessId identity mismatch; left running."
        return $false
    }
    try { Stop-Process -Id $ProcessId -ErrorAction Stop } catch {
        Write-Warning "$Label PID $ProcessId could not receive a normal stop request."
        return $false
    }
    if (Wait-ProcessExit $ProcessId) { Write-Host "${Label}: stopped (PID $ProcessId)."; return $true }
    Write-Warning "$Label PID $ProcessId did not exit; no force stop was attempted."
    return $false
}

$allStopped = $true

# Stop the public ingress first, then the local proxy.
$tunnelId = [int]$state.tunnelPid
if ($tunnelId -le 0) {
    Write-Host 'Tunnel: no launcher-owned PID recorded; skipped.'
} elseif ($tunnelProvider -eq 'ngrok-free') {
    $ngrokTunnelStopped = $false
    $ngrokProcess = Get-ProcessById $tunnelId
    $ngrokAgentListener = @(Get-NetTCPConnection -State Listen -LocalPort 4040 -ErrorAction SilentlyContinue)
    $expectedNgrokPath = [System.IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'HandmadeShop\bin\ngrok.exe'))
    $actualNgrokPath = if ($ngrokProcess) { [string]$ngrokProcess.ExecutablePath } else { '' }
    $ngrokIdentityMatches = $ngrokProcess -and $ngrokProcess.Name -ieq 'ngrok.exe' -and
        $ngrokProcess.CommandLine -match '(?i)ngrok\.exe"?\s+http\s+8787' -and
        ![string]::IsNullOrWhiteSpace($actualNgrokPath) -and
        [System.IO.Path]::GetFullPath($actualNgrokPath) -ieq $expectedNgrokPath -and
        [int]$state.tunnelPid -eq $tunnelId
    if (!$ngrokIdentityMatches) {
        Write-Warning "Ngrok PID $tunnelId identity could not be verified; left running."
        $allStopped = $false
    } elseif ($ngrokAgentListener.Count -gt 0 -and @($ngrokAgentListener | Where-Object {
        [int]$_.OwningProcess -ne $tunnelId -or $_.LocalAddress -notin @('127.0.0.1','::1')
    }).Count -gt 0) {
        Write-Warning 'Ngrok agent port 4040 is not exclusively owned by the recorded loopback Ngrok process; no public endpoint was removed.'
        $allStopped = $false
    } elseif ($ngrokAgentListener.Count -eq 1 -and $tunnelUrl) {
        try {
            $agent = Invoke-RestMethod -Uri 'http://127.0.0.1:4040/api/tunnels' -TimeoutSec 3
            $ownedTunnel = Get-NgrokAgentEndpoint $agent $tunnelUrl
            if ($null -ne $ownedTunnel -and $ownedTunnel.Name) {
                $encodedTunnelName = [Uri]::EscapeDataString([string]$ownedTunnel.Name)
                $null = Invoke-WebRequest -Method Delete -Uri ('http://127.0.0.1:4040/api/tunnels/' + $encodedTunnelName) -TimeoutSec 5 -UseBasicParsing
                $ngrokTunnelStopped = $true
                Write-Host 'Ngrok public endpoint: gracefully removed through the loopback agent API.'
            }
        } catch {
            Write-Warning 'Ngrok loopback endpoint shutdown could not be confirmed; verifying the exact process before a normal stop request.'
        }
    }
    if (!$ngrokTunnelStopped) {
        $allStopped = (Stop-VerifiedProcess $tunnelId 'ngrok.exe' 'ngrok\.exe"?\s+http\s+8787' 'Ngrok endpoint' ([string]$state.tunnelStartedUtc)) -and $allStopped
    } else {
        $agentProcess = Get-Process -Id $tunnelId -ErrorAction SilentlyContinue
        if ($agentProcess) {
            # Stopping the endpoint first prevents any further public delivery. Closing the local
            # agent is a normal, identity-checked process stop; this script never force-kills it.
            $allStopped = (Stop-VerifiedProcess $tunnelId 'ngrok.exe' 'ngrok\.exe"?\s+http\s+8787' 'Ngrok agent' ([string]$state.tunnelStartedUtc)) -and $allStopped
        }
    }
} elseif ($tunnelProvider -eq 'cloudflare-quick') {
    $allStopped = (Stop-VerifiedProcess $tunnelId 'cloudflared.exe' 'cloudflared\.exe"?\s+tunnel\s+--url\s+http://127\.0\.0\.1:8787' 'Quick Tunnel' ([string]$state.tunnelStartedUtc)) -and $allStopped
} else {
    Write-Warning "Tunnel PID $tunnelId has no consistent provider identity in the saved state/URL; left running."
    $allStopped = $false
}
$proxyId = [int]$state.proxyPid
$allStopped = (Stop-VerifiedProcess $proxyId 'node.exe' 'sepayWebhookProxy\.cjs' 'Webhook proxy' ([string]$state.proxyStartedUtc)) -and $allStopped

# Backend has a loopback-only, token-protected graceful shutdown endpoint.
$backendId = [int]$state.backendPid
$backend = Get-ProcessById $backendId
if (!$backend -or !(Get-ListenerIds 3000 | Where-Object { $_ -eq $backendId })) {
    $listenerIds = @(Get-ListenerIds 3000)
    if ($listenerIds.Count -eq 1) {
        try {
            $candidateStatus = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/internal/sepay-runtime-status' -TimeoutSec 5
            if ([int]$candidateStatus.pid -eq $listenerIds[0] -and $candidateStatus.shutdownControlReady -eq $true) {
                $backendId = [int]$listenerIds[0]
                $backend = Get-ProcessById $backendId
            }
        } catch { }
    }
}
if ($backend) {
    if ($backend.Name -ine 'node.exe') {
        Write-Warning 'Backend PID is not a Node.js process; left running.'
        $allStopped = $false
    } else {
        try {
            $beforeStatus = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/internal/sepay-runtime-status' -TimeoutSec 5
            if ([int]$beforeStatus.pid -ne $backendId -or $beforeStatus.shutdownControlReady -ne $true) { throw 'runtime identity is not verified' }
            $response = Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:3000/api/internal/runtime/shutdown' -Headers @{ 'x-handmade-runtime-token' = [string]$state.controlToken } -TimeoutSec 5
            if ($response.success -ne $true -or !(Wait-ProcessExit $backendId 20) -or !(Wait-PortClosed 3000 12)) { throw 'graceful shutdown was not confirmed (a process supervisor may have restarted Backend)' }
            Write-Host "Backend: graceful shutdown complete (PID $backendId)."
        } catch {
            Write-Warning 'Backend graceful shutdown could not be confirmed; left process state for a safe retry.'
            $allStopped = $false
        }
    }
} else { Write-Host 'Backend: already stopped.' }

$frontendId = [int]$state.frontendPid
$allStopped = (Stop-VerifiedProcess $frontendId 'node.exe' 'node_modules[\\/]vite[\\/]bin[\\/]vite\.js' 'Frontend' ([string]$state.frontendStartedUtc)) -and $allStopped

# MariaDB is intentionally never force-stopped by this script.
$dbListener = @(Get-NetTCPConnection -State Listen -LocalPort 3310 -ErrorAction SilentlyContinue)
if ($dbListener.Count -gt 0) { Write-Host 'MariaDB 3310 remains running for data safety; stop it only through its approved graceful admin/service method.' }

if ($allStopped) {
    Remove-Item -LiteralPath $runtimeStatePath -ErrorAction Stop
    Write-Host 'Website application processes are stopped. Quick Tunnel URL file is retained for reference.'
} else {
    Write-Warning 'Some process did not stop cleanly; ownership state was retained and no force-kill was used.'
    exit 1
}

$script:NgrokRuntimeDirectory = Join-Path $env:LOCALAPPDATA 'HandmadeShop'
$script:NgrokCredentialPath = Join-Path $script:NgrokRuntimeDirectory 'ngrok-authtoken.dpapi'
$script:NgrokConfigPath = Join-Path $script:NgrokRuntimeDirectory 'ngrok-agent.yml'

function Set-NgrokPrivateAcl([string]$Path, [bool]$IsDirectory) {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $icacls = Join-Path $env:SystemRoot 'System32\icacls.exe'
    if (!(Test-Path -LiteralPath $icacls)) { throw 'icacls.exe is unavailable; cannot protect Ngrok credentials.' }
    $suffix = if ($IsDirectory) { '(OI)(CI)F' } else { 'F' }
    $userGrant = '*' + $identity.User.Value + ':' + $suffix
    $systemGrant = '*S-1-5-18:' + $suffix
    & $icacls $Path '/inheritance:r' '/grant:r' $userGrant $systemGrant 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not restrict access to the Ngrok local credential.' }
}

function Initialize-NgrokRuntimeDirectory {
    if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) { throw 'LOCALAPPDATA is unavailable.' }
    if (!(Test-Path -LiteralPath $script:NgrokRuntimeDirectory)) {
        New-Item -ItemType Directory -Path $script:NgrokRuntimeDirectory -Force -ErrorAction Stop | Out-Null
    }
    Set-NgrokPrivateAcl $script:NgrokRuntimeDirectory $true
}

function Get-NgrokCredentialPath { return $script:NgrokCredentialPath }
function Get-NgrokConfigPath { return $script:NgrokConfigPath }

function Protect-NgrokAuthtoken([Security.SecureString]$SecureToken) {
    if ($null -eq $SecureToken -or $SecureToken.Length -lt 20 -or $SecureToken.Length -gt 512) {
        throw 'Ngrok agent credential length is outside the accepted range.'
    }
    Initialize-NgrokRuntimeDirectory
    Add-Type -AssemblyName System.Security
    $pointer = [IntPtr]::Zero
    $plainBytes = $null
    $cipherBytes = $null
    try {
        $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecureToken)
        $plainText = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
        if ([string]::IsNullOrWhiteSpace($plainText) -or $plainText -match '[\r\n\s]') {
            throw 'Ngrok agent credential contains unsupported whitespace.'
        }
        $plainBytes = [Text.Encoding]::UTF8.GetBytes($plainText)
        $cipherBytes = [Security.Cryptography.ProtectedData]::Protect(
            $plainBytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser
        )
        $temp = Join-Path $script:NgrokRuntimeDirectory ([guid]::NewGuid().ToString('N') + '.ngrok.tmp')
        try {
            [IO.File]::WriteAllBytes($temp, $cipherBytes)
            Set-NgrokPrivateAcl $temp $false
            if (Test-Path -LiteralPath $script:NgrokCredentialPath) {
                $backup = $script:NgrokCredentialPath + '.replace-' + [guid]::NewGuid().ToString('N')
                [IO.File]::Replace($temp, $script:NgrokCredentialPath, $backup)
                Set-NgrokPrivateAcl $script:NgrokCredentialPath $false
                Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
            } else {
                [IO.File]::Move($temp, $script:NgrokCredentialPath)
                Set-NgrokPrivateAcl $script:NgrokCredentialPath $false
            }
        } finally {
            if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue }
        }
    } finally {
        if ($null -ne $plainBytes) { [Array]::Clear($plainBytes, 0, $plainBytes.Length) }
        if ($null -ne $cipherBytes) { [Array]::Clear($cipherBytes, 0, $cipherBytes.Length) }
        if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
        $plainText = $null
    }
}

function Read-NgrokAuthtoken {
    if (!(Test-Path -LiteralPath $script:NgrokCredentialPath)) { return $null }
    Add-Type -AssemblyName System.Security
    $cipherBytes = [IO.File]::ReadAllBytes($script:NgrokCredentialPath)
    $plainBytes = $null
    try {
        $plainBytes = [Security.Cryptography.ProtectedData]::Unprotect(
            $cipherBytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser
        )
        $value = [Text.Encoding]::UTF8.GetString($plainBytes)
        if ([string]::IsNullOrWhiteSpace($value) -or $value.Length -lt 20 -or $value -match '[\r\n\s]') {
            throw 'The encrypted Ngrok credential has an invalid shape.'
        }
        return $value
    } finally {
        [Array]::Clear($cipherBytes, 0, $cipherBytes.Length)
        if ($null -ne $plainBytes) { [Array]::Clear($plainBytes, 0, $plainBytes.Length) }
    }
}

function Ensure-NgrokAgentConfig {
    Initialize-NgrokRuntimeDirectory
    $expected = "version: 2`r`nweb_addr: 127.0.0.1:4040`r`ninspect_db_size: -1`r`nlog_level: info`r`nlog_format: json`r`n"
    if (Test-Path -LiteralPath $script:NgrokConfigPath) {
        $actual = [IO.File]::ReadAllText($script:NgrokConfigPath)
        if ($actual -ne $expected) { throw 'Dedicated Ngrok config differs from the verified loopback/no-capture policy; refusing to overwrite it.' }
    } else {
        [IO.File]::WriteAllText($script:NgrokConfigPath, $expected, [Text.Encoding]::ASCII)
        Set-NgrokPrivateAcl $script:NgrokConfigPath $false
    }
    return $script:NgrokConfigPath
}

function ConvertTo-NgrokUpstreamAddress($Address) {
    if ($null -eq $Address) { return $null }

    $scheme = 'http'
    $hostPort = $null
    if ($Address -is [string]) {
        $text = ([string]$Address).Trim()
        if ($text -match '^(?i)(https?)://') {
            try {
                $uri = New-Object System.Uri($text, [System.UriKind]::Absolute)
                $scheme = $uri.Scheme.ToLowerInvariant()
                $hostPort = $uri.Authority
            } catch { return $null }
        } else {
            $hostPort = $text
        }
    } else {
        # Ngrok 3.39.13 JSON emits the tunnel startup log's addr as a Uri object.
        # The agent API may instead serialize config.addr as a plain URL string.
        if ($null -ne $Address.Scheme -and ![string]::IsNullOrWhiteSpace([string]$Address.Scheme)) {
            $scheme = ([string]$Address.Scheme).ToLowerInvariant()
        }
        if ($null -ne $Address.Host -and ![string]::IsNullOrWhiteSpace([string]$Address.Host)) {
            $hostPort = [string]$Address.Host
            if ($hostPort -notmatch ':\d+$' -and $null -ne $Address.Port -and ![string]::IsNullOrWhiteSpace([string]$Address.Port)) {
                $hostPort += ':' + [string]$Address.Port
            }
        } elseif ($null -ne $Address.Authority -and ![string]::IsNullOrWhiteSpace([string]$Address.Authority)) {
            $hostPort = [string]$Address.Authority
        }
    }

    if ($scheme -ne 'http' -or [string]::IsNullOrWhiteSpace($hostPort)) { return $null }
    if ($hostPort -match '^(?i)(localhost|127\.0\.0\.1):8787$') { return 'http://' + $hostPort.ToLowerInvariant() }
    return $null
}

function Get-NgrokStartupEndpointFromLog([string]$Path) {
    if ([string]::IsNullOrWhiteSpace($Path) -or !(Test-Path -LiteralPath $Path -PathType Leaf)) { return $null }
    $endpointMatches = @()
    foreach ($line in @(Get-Content -LiteralPath $Path -ErrorAction Stop)) {
        if ([string]::IsNullOrWhiteSpace([string]$line)) { continue }
        try { $entry = ConvertFrom-Json -InputObject $line -ErrorAction Stop } catch { continue }
        if ([string]$entry.msg -notmatch '(?i)^started tunnel$' -or
            [string]$entry.obj -ne 'tunnels' -or [string]$entry.name -ne 'command_line') { continue }
        $url = ([string]$entry.url).TrimEnd('/')
        if ($url -notmatch '^https://[a-z0-9-]+\.ngrok-free\.(dev|app)$') { continue }
        $upstream = ConvertTo-NgrokUpstreamAddress $entry.addr
        if ($null -eq $upstream) { continue }
        $endpointMatches += [pscustomobject]@{ Url = $url; Upstream = $upstream; Name = [string]$entry.name }
    }
    if ($endpointMatches.Count -eq 0) { return $null }
    $unique = @($endpointMatches | Sort-Object Url,Upstream -Unique)
    if ($unique.Count -ne 1) { throw 'Ngrok startup log contains ambiguous fixed-domain endpoints.' }
    return $unique[0]
}

function Get-NgrokAgentEndpoint($AgentResponse, [string]$ExpectedUrl) {
    if ($null -eq $AgentResponse -or [string]::IsNullOrWhiteSpace($ExpectedUrl)) { return $null }
    $agentMatches = @()
    foreach ($tunnel in @($AgentResponse.tunnels)) {
        if ([string]$tunnel.public_url -ne $ExpectedUrl.TrimEnd('/')) { continue }
        $upstream = ConvertTo-NgrokUpstreamAddress $tunnel.config.addr
        if ($upstream -eq 'http://localhost:8787' -or $upstream -eq 'http://127.0.0.1:8787') {
            $agentMatches += [pscustomobject]@{ Url = [string]$tunnel.public_url; Upstream = $upstream; Name = [string]$tunnel.name }
        }
    }
    if ($agentMatches.Count -ne 1) { return $null }
    return $agentMatches[0]
}

function Resolve-HandmadeTunnelProvider($RuntimeState) {
    if ($null -eq $RuntimeState) { return '' }
    $savedProvider = ([string]$RuntimeState.tunnelProvider).Trim().ToLowerInvariant()
    $savedUrl = ([string]$RuntimeState.quickTunnelUrl).Trim().TrimEnd('/')
    if ([string]::IsNullOrWhiteSpace($savedUrl) -and ![string]::IsNullOrWhiteSpace([string]$RuntimeState.tunnelLogPath)) {
        try {
            $loggedEndpoint = Get-NgrokStartupEndpointFromLog ([string]$RuntimeState.tunnelLogPath)
            if ($null -ne $loggedEndpoint) { $savedUrl = [string]$loggedEndpoint.Url }
        } catch { return '' }
    }
    $isNgrokUrl = $savedUrl -match '^https://[a-z0-9-]+\.ngrok-free\.(dev|app)$'
    $isCloudflareUrl = $savedUrl -match '^https://[a-z0-9-]+\.trycloudflare\.com$'

    if ($savedProvider -eq 'ngrok-free' -and $isNgrokUrl) { return 'ngrok-free' }
    if ($savedProvider -eq 'cloudflare-quick' -and $isCloudflareUrl) { return 'cloudflare-quick' }
    if ([string]::IsNullOrWhiteSpace($savedProvider)) {
        if ($isNgrokUrl) { return 'ngrok-free' }
        if ($isCloudflareUrl) { return 'cloudflare-quick' }
    }
    return ''
}

Export-ModuleMember -Function Initialize-NgrokRuntimeDirectory, Get-NgrokCredentialPath, Get-NgrokConfigPath, Protect-NgrokAuthtoken, Read-NgrokAuthtoken, Ensure-NgrokAgentConfig, ConvertTo-NgrokUpstreamAddress, Get-NgrokStartupEndpointFromLog, Get-NgrokAgentEndpoint, Resolve-HandmadeTunnelProvider

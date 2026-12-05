$script:SepayRuntimeDirectory = Join-Path $env:LOCALAPPDATA 'HandmadeShop'
$script:SepayCredentialPath = Join-Path $script:SepayRuntimeDirectory 'sepay-live.dpapi'
$script:SepayRuntimeStatePath = Join-Path $script:SepayRuntimeDirectory 'runtime-state.json'

function Set-HandmadePrivateAcl([string]$Path, [bool]$IsDirectory) {
    $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    $icacls = Join-Path $env:SystemRoot 'System32\icacls.exe'
    if (!(Test-Path -LiteralPath $icacls)) { throw 'icacls.exe is unavailable; cannot protect local credential files.' }
    $suffix = if ($IsDirectory) { '(OI)(CI)F' } else { 'F' }
    $currentGrant = '*' + $identity.User.Value + ':' + $suffix
    $systemGrant = '*S-1-5-18:' + $suffix
    & $icacls $Path '/inheritance:r' '/grant:r' $currentGrant $systemGrant 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not restrict access to the local DPAPI credential file.' }
}

function Initialize-HandmadeRuntimeDirectory {
    if (!(Test-Path -LiteralPath $script:SepayRuntimeDirectory)) {
        New-Item -ItemType Directory -Path $script:SepayRuntimeDirectory -Force | Out-Null
    }
    Set-HandmadePrivateAcl $script:SepayRuntimeDirectory $true
}

function Get-SepayCredentialPath { return $script:SepayCredentialPath }
function Get-SepayRuntimeStatePath { return $script:SepayRuntimeStatePath }

function Protect-SepayCredential([string]$Secret, [string]$BankAccount) {
    if ([string]::IsNullOrWhiteSpace($Secret) -or $Secret.Length -lt 16) { throw 'HMAC secret must contain at least 16 characters.' }
    if ($BankAccount -notmatch '^\d{6,19}$') { throw 'Bank account must contain 6 to 19 digits.' }
    Initialize-HandmadeRuntimeDirectory
    Add-Type -AssemblyName System.Security
    $json = @{ webhookSecret = $Secret; bankAccountNumber = $BankAccount } | ConvertTo-Json -Compress
    $plain = [System.Text.Encoding]::UTF8.GetBytes($json)
    $cipher = [System.Security.Cryptography.ProtectedData]::Protect($plain, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    [Array]::Clear($plain, 0, $plain.Length)
    $target = $script:SepayCredentialPath
    $temp = Join-Path $script:SepayRuntimeDirectory ([guid]::NewGuid().ToString('N') + '.tmp')
    $backup = Join-Path $script:SepayRuntimeDirectory ([guid]::NewGuid().ToString('N') + '.bak')
    try {
        [System.IO.File]::WriteAllBytes($temp, $cipher)
        Set-HandmadePrivateAcl $temp $false
        if (Test-Path -LiteralPath $target) {
            [System.IO.File]::Replace($temp, $target, $backup)
        } else {
            [System.IO.File]::Move($temp, $target)
        }
        Set-HandmadePrivateAcl $target $false
        if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Force }
    } finally {
        [Array]::Clear($cipher, 0, $cipher.Length)
        if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue }
    }
}

function Read-SepayCredential {
    if (!(Test-Path -LiteralPath $script:SepayCredentialPath)) { return $null }
    Add-Type -AssemblyName System.Security
    $cipher = [System.IO.File]::ReadAllBytes($script:SepayCredentialPath)
    $plain = $null
    try {
        $plain = [System.Security.Cryptography.ProtectedData]::Unprotect($cipher, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
        $json = [System.Text.Encoding]::UTF8.GetString($plain)
        $value = ConvertFrom-Json -InputObject $json -ErrorAction Stop
        if ($value.webhookSecret -isnot [string] -or $value.webhookSecret.Length -lt 16 -or $value.bankAccountNumber -notmatch '^\d{6,19}$') {
            throw 'Encrypted SePay configuration has an invalid shape.'
        }
        return $value
    } finally {
        [Array]::Clear($cipher, 0, $cipher.Length)
        if ($null -ne $plain) { [Array]::Clear($plain, 0, $plain.Length) }
    }
}

Export-ModuleMember -Function Initialize-HandmadeRuntimeDirectory, Get-SepayCredentialPath, Get-SepayRuntimeStatePath, Protect-SepayCredential, Read-SepayCredential, Set-HandmadePrivateAcl

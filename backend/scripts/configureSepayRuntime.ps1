$ErrorActionPreference = 'Stop'
$modulePath = Join-Path $PSScriptRoot 'SepayRuntimeConfig.psm1'
Import-Module $modulePath -Force
$credentialPath = Get-SepayCredentialPath
if (Test-Path -LiteralPath $credentialPath) {
    $replace = Read-Host 'Encrypted SePay credentials already exist. Type REPLACE to replace them'
    if ($replace -cne 'REPLACE') { Write-Host 'No credential change made.'; exit 0 }
}
$accountSecure = Read-Host 'Enter the SePay receiving bank account (hidden input)' -AsSecureString
$secretSecure = Read-Host 'Enter the SePay HMAC secret (hidden input)' -AsSecureString
$accountPtr = [IntPtr]::Zero
$secretPtr = [IntPtr]::Zero
$account = $null
$secret = $null
try {
    $accountPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($accountSecure)
    $secretPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secretSecure)
    $account = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($accountPtr)
    $secret = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($secretPtr)
    Protect-SepayCredential -Secret $secret -BankAccount $account
    Write-Host 'SEPAY_CREDENTIAL_STORAGE=PASS (DPAPI CurrentUser; value and path omitted from output).'
} finally {
    if ($accountPtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($accountPtr) }
    if ($secretPtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secretPtr) }
    $account = $null
    $secret = $null
    $accountSecure.Dispose()
    $secretSecure.Dispose()
}

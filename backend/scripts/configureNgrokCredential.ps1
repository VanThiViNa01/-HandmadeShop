[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$modulePath = Join-Path $PSScriptRoot 'NgrokRuntime.psm1'
if (!(Test-Path -LiteralPath $modulePath)) { throw 'Ngrok runtime module is missing.' }
Import-Module $modulePath -Force -DisableNameChecking

Write-Host 'Enter the Ngrok agent token from your Ngrok dashboard. It will be DPAPI-protected for this Windows user and never written to the repository.'
$secureToken = Read-Host 'Ngrok agent token (hidden)' -AsSecureString
try {
    Protect-NgrokAuthtoken $secureToken
    $stored = Read-NgrokAuthtoken
    if ([string]::IsNullOrWhiteSpace($stored)) { throw 'Credential verification did not return a value.' }
    Write-Host 'NGROK_CREDENTIAL=STORED_AND_DPAPI_VERIFIED. The credential was not displayed.'
} catch {
    Write-Error ('NGROK_CREDENTIAL=BLOCKED: ' + $_.Exception.Message)
    exit 1
} finally {
    if ($null -ne $secureToken) { $secureToken.Dispose() }
    $stored = $null
}

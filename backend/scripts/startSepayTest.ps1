$ErrorActionPreference = 'Stop'

$backendRoot = 'D:\HandmadeShop\backend'
$nodeScript = Join-Path $backendRoot 'scripts\startSepayTest.cjs'
$passwordPointer = [IntPtr]::Zero
$webhookSecretPointer = [IntPtr]::Zero
$bankAccountPointer = [IntPtr]::Zero
$nodeExitCode = 1

try {
    $securePassword = Read-Host 'MariaDB Test password for sepay_test_app' -AsSecureString
    $secureWebhookSecret = Read-Host 'SePay Test HMAC secret (minimum 16 characters)' -AsSecureString
    if ($null -eq $secureWebhookSecret -or $secureWebhookSecret.Length -lt 16) {
        throw 'SePay Test HMAC secret must contain at least 16 characters.'
    }
    $secureBankAccount = Read-Host 'SePay Test MB Bank account number' -AsSecureString

    $passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
    $webhookSecretPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureWebhookSecret)
    $bankAccountPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureBankAccount)

    $bankAccountValue = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bankAccountPointer)
    if ($bankAccountValue -cne '0000133080') {
        throw 'SePay Test MB Bank account number is not the approved Test account.'
    }

    $env:SEPAY_TEST_DB_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)
    $env:SEPAY_TEST_WEBHOOK_SECRET = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($webhookSecretPointer)
    $env:SEPAY_TEST_BANK_ACCOUNT_NUMBER = $bankAccountValue
    & node $nodeScript
    $nodeExitCode = $LASTEXITCODE
}
finally {
    Remove-Item Env:SEPAY_TEST_DB_PASSWORD -ErrorAction SilentlyContinue
    Remove-Item Env:SEPAY_TEST_WEBHOOK_SECRET -ErrorAction SilentlyContinue
    Remove-Item Env:SEPAY_TEST_BANK_ACCOUNT_NUMBER -ErrorAction SilentlyContinue
    $bankAccountValue = $null
    if ($passwordPointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer) }
    if ($webhookSecretPointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($webhookSecretPointer) }
    if ($bankAccountPointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bankAccountPointer) }
}

exit $nodeExitCode

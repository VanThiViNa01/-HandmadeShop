$ErrorActionPreference = 'Stop'

# This script sends one request to the local SePay Test backend only.
$endpoint = 'http://127.0.0.1:13000/api/webhooks/sepay'
$expectedAccount = '0000133080'
$expectedLauncher = [regex]::Escape('D:\HandmadeShop\backend\scripts\startSepayTest.cjs')

$secretSecure = $null
$secretPointer = [IntPtr]::Zero
$secretValue = $null
$secretBytes = $null
$signedBytes = $null
$signatureBytes = $null
$hmac = $null
$requestStream = $null
$response = $null
$responseStream = $null
$reader = $null

try {
    $uri = [Uri]$endpoint
    if ($uri.Scheme -ne 'http' -or $uri.Host -ne '127.0.0.1' -or $uri.Port -ne 13000 -or $uri.AbsolutePath -ne '/api/webhooks/sepay') {
        throw 'Fixed local Test endpoint validation failed; no request sent.'
    }

    $listeners = @(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 13000 -State Listen -ErrorAction SilentlyContinue)
    if ($listeners.Count -ne 1) {
        throw 'Expected exactly one listener on 127.0.0.1:13000; no request sent.'
    }
    $listenerProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $($listeners[0].OwningProcess)"
    if ($listenerProcess.Name -ne 'node.exe' -or $listenerProcess.CommandLine -notmatch $expectedLauncher) {
        throw 'Port 13000 is not owned by the SePay Test launcher; no request sent.'
    }

    $secretSecure = Read-Host -Prompt 'SePay Test HMAC secret (input hidden)' -AsSecureString
    if ($null -eq $secretSecure -or $secretSecure.Length -lt 16) {
        throw 'HMAC Test configuration is missing or too short; no request sent.'
    }
    $secretPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secretSecure)
    $secretValue = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($secretPointer)
    if ([string]::IsNullOrEmpty($secretValue) -or $secretValue.Length -lt 16) {
        throw 'HMAC Test configuration is invalid; no request sent.'
    }

    Write-Host 'Test payload: order DH900001, amount 230000 VND, incoming transfer, synthetic Test account 0000133080.'
    Write-Host 'Confirm separately that fixture order 900001/payment 910001 is still pending and has not already been paid.'
    $confirmation = Read-Host 'Type SEND TEST to send exactly one local Test webhook'
    if ($confirmation -cne 'SEND TEST') {
        throw 'Confirmation did not match; no request sent.'
    }

    $timestamp = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds().ToString([Globalization.CultureInfo]::InvariantCulture)
    $transactionId = [long]([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() * 1000L + (Get-Random -Minimum 0 -Maximum 1000))
    $transactionDate = [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTimeOffset]::UtcNow, 'SE Asia Standard Time').ToString('yyyy-MM-dd HH:mm:ss')
    $payload = [ordered]@{
        id = $transactionId
        gateway = 'MBBank'
        transactionDate = $transactionDate
        accountNumber = $expectedAccount
        subAccount = ''
        code = 'DH900001'
        content = 'DH900001 SEPAY TEST'
        transferType = 'in'
        description = 'Synthetic local Test webhook'
        transferAmount = 230000
        accumulated = 0
        referenceCode = "FT-LOCAL-$transactionId"
    }

    $utf8 = [System.Text.UTF8Encoding]::new($false)
    $rawBody = $utf8.GetBytes(($payload | ConvertTo-Json -Depth 4 -Compress))
    $prefix = $utf8.GetBytes("$timestamp.")
    $signedBytes = New-Object byte[] ($prefix.Length + $rawBody.Length)
    [Buffer]::BlockCopy($prefix, 0, $signedBytes, 0, $prefix.Length)
    [Buffer]::BlockCopy($rawBody, 0, $signedBytes, $prefix.Length, $rawBody.Length)
    $secretBytes = $utf8.GetBytes($secretValue)
    $hmac = [System.Security.Cryptography.HMACSHA256]::new($secretBytes)
    $signatureBytes = $hmac.ComputeHash($signedBytes)
    $signatureHex = ([BitConverter]::ToString($signatureBytes)).Replace('-', '').ToLowerInvariant()

    $request = [System.Net.HttpWebRequest]::Create($uri)
    $request.Method = 'POST'
    $request.ContentType = 'application/json'
    $request.AllowAutoRedirect = $false
    $request.Timeout = 10000
    $request.ReadWriteTimeout = 10000
    $request.Headers.Add('X-SePay-Timestamp', $timestamp)
    $request.Headers.Add('X-SePay-Signature', "sha256=$signatureHex")
    $request.ContentLength = $rawBody.Length

    # Exactly one request; there is no retry loop or retry policy here.
    $requestStream = $request.GetRequestStream()
    $requestStream.Write($rawBody, 0, $rawBody.Length)
    $requestStream.Dispose()
    $requestStream = $null

    try {
        $response = [System.Net.HttpWebResponse]$request.GetResponse()
    }
    catch [System.Net.WebException] {
        $response = $_.Exception.Response
        if ($null -eq $response) {
            Write-Host 'HTTP status: no response (request was not retried).'
            throw 'Local Test webhook did not return an HTTP response.'
        }
    }

    $responseStream = $response.GetResponseStream()
    $reader = [System.IO.StreamReader]::new($responseStream)
    $responseBody = $reader.ReadToEnd()
    $httpStatus = [int]$response.StatusCode
    Write-Host "HTTP status: $httpStatus"
    Write-Host "Response: $responseBody"

    if ($httpStatus -notin 200, 201) {
        throw 'Webhook did not return a success HTTP status.'
    }
    $result = $responseBody | ConvertFrom-Json
    if ($result.success -ne $true) {
        throw 'Webhook response did not report success.'
    }
    Write-Host 'SEPAY_TEST_WEBHOOK: ACCEPTED'
}
catch {
    Write-Error $_.Exception.Message
    exit 1
}
finally {
    if ($reader) { $reader.Dispose() }
    if ($responseStream) { $responseStream.Dispose() }
    if ($response) { $response.Dispose() }
    if ($requestStream) { $requestStream.Dispose() }
    if ($hmac) { $hmac.Dispose() }
    if ($secretBytes) { [Array]::Clear($secretBytes, 0, $secretBytes.Length) }
    if ($signedBytes) { [Array]::Clear($signedBytes, 0, $signedBytes.Length) }
    if ($signatureBytes) { [Array]::Clear($signatureBytes, 0, $signatureBytes.Length) }
    $secretValue = $null
    if ($secretPointer -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secretPointer)
    }
}

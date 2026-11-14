[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

# This script is for an operator-run restore rehearsal only. It never targets
# port 3306, never drops a database, and requires a typed confirmation before
# creating the isolated destination database or importing any SQL.
$ExpectedPort = 13306
$ExpectedDataDir = 'D:/HandmadeShop_TestMariaDB/instance_20261027_93f745bb/data'
$ExpectedVersionPrefix = '11.5.2-MariaDB'
$ExpectedBackupDir = 'D:\HandmadeShop\database\backups\handmade_shop_otp_pre_20261113_223212'
$ExpectedDump = Join-Path $ExpectedBackupDir 'handmade_shop.sql'
$ExpectedSha256 = 'ddbf7fd545feedb8e6908c2b9635ee40b4e5441b6e1370d0de75106cd9e58742'
$TargetDatabase = 'handmade_shop_restore_otp'
$TestDatabase = 'handmade_shop_test'
$Mysql = 'C:\xampp\mysql\bin\mysql.exe'

function Stop-Safely([string]$Message) {
    Write-Host "BLOCKED: $Message" -ForegroundColor Yellow
    throw 'SAFE_PREFLIGHT_STOP'
}

function Normalize-Path([string]$Value) {
    return $Value.Replace('\\', '/').Replace('\', '/').TrimEnd('/').ToLowerInvariant()
}

function Invoke-MysqlText([string]$Sql, [string]$Database = '') {
    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $Mysql
    $psi.Arguments = "--defaults-file=`"$script:ClientOptionFile`" --protocol=TCP --host=127.0.0.1 --port=13306 --batch --raw --skip-column-names"
    if ($Database) { $psi.Arguments += " --database=$Database" }
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $process = [System.Diagnostics.Process]::new()
    $process.StartInfo = $psi
    if (-not $process.Start()) { throw 'mysql_start_failed' }
    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()
    $inputBytes = [System.Text.UTF8Encoding]::new($false).GetBytes($Sql)
    $process.StandardInput.BaseStream.Write($inputBytes, 0, $inputBytes.Length)
    $process.StandardInput.Close()
    $process.WaitForExit()
    $stdout = $stdoutTask.GetAwaiter().GetResult()
    $stderr = $stderrTask.GetAwaiter().GetResult()
    if ($process.ExitCode -ne 0) {
        throw "mysql_exit_$($process.ExitCode): $($stderr.Trim())"
    }
    return $stdout.TrimEnd("`r", "`n")
}

function Get-ValueTupleCount([string]$Statement) {
    $valuesMatch = [regex]::Match($Statement, '(?is)\bVALUES\s*(.*);\s*$')
    if (-not $valuesMatch.Success) { throw 'unrecognized_insert_statement' }
    $tail = $valuesMatch.Groups.Item(1).Value
    $depth = 0; $count = 0; $quote = [char]0; $escaped = $false
    for ($i = 0; $i -lt $tail.Length; $i++) {
        $ch = $tail[$i]
        if ($quote -ne [char]0) {
            if ($escaped) { $escaped = $false; continue }
            if ($ch -eq '\') { $escaped = $true; continue }
            if ($ch -eq $quote) {
                if (($i + 1) -lt $tail.Length -and $tail[$i + 1] -eq $quote) { $i++; continue }
                $quote = [char]0
            }
            continue
        }
        if ($ch -eq "'" -or $ch -eq '"' -or $ch -eq [char]96) { $quote = $ch; continue }
        if ($ch -eq '(') { if ($depth -eq 0) { $count++ }; $depth++; continue }
        if ($ch -eq ')') { $depth--; if ($depth -lt 0) { throw 'invalid_insert_parentheses' } }
    }
    if ($depth -ne 0 -or $quote -ne [char]0) { throw 'incomplete_insert_statement' }
    return $count
}

function Get-SqlStatements([string]$Text) {
    $items = [System.Collections.Generic.List[string]]::new()
    $start = 0; $quote = [char]0; $escaped = $false; $lineComment = $false; $blockComment = $false
    for ($i = 0; $i -lt $Text.Length; $i++) {
        $ch = $Text[$i]
        if ($lineComment) { if ($ch -eq "`n") { $lineComment = $false }; continue }
        if ($blockComment) { if ($ch -eq '*' -and ($i + 1) -lt $Text.Length -and $Text[$i + 1] -eq '/') { $i++; $blockComment = $false }; continue }
        if ($quote -ne [char]0) {
            if ($escaped) { $escaped = $false; continue }
            if ($ch -eq '\') { $escaped = $true; continue }
            if ($ch -eq $quote) {
                if (($i + 1) -lt $Text.Length -and $Text[$i + 1] -eq $quote) { $i++; continue }
                $quote = [char]0
            }
            continue
        }
        if ($ch -eq "'" -or $ch -eq '"' -or $ch -eq [char]96) { $quote = $ch; continue }
        if ($ch -eq '#' -or ($ch -eq '-' -and ($i + 2) -lt $Text.Length -and $Text[$i + 1] -eq '-' -and [char]::IsWhiteSpace($Text[$i + 2]))) { $lineComment = $true; continue }
        if ($ch -eq '/' -and ($i + 1) -lt $Text.Length -and $Text[$i + 1] -eq '*') { $i++; $blockComment = $true; continue }
        if ($ch -eq ';') {
            $statement = $Text.Substring($start, $i - $start + 1).Trim()
            if ($statement) { $items.Add($statement) }
            $start = $i + 1
        }
    }
    if ($quote -ne [char]0 -or $blockComment) { throw 'unterminated_sql_literal_or_comment' }
    $tail = $Text.Substring($start).Trim()
    if ($tail) { $items.Add($tail) }
    return $items.ToArray()
}

if (-not (Test-Path -LiteralPath $Mysql -PathType Leaf)) { Stop-Safely 'Không tìm thấy mysql.exe của XAMPP.' }
if (-not (Test-Path -LiteralPath $ExpectedDump -PathType Leaf)) { Stop-Safely 'Không tìm thấy dump nguồn đã chỉ định.' }

$dumpInfo = Get-Item -LiteralPath $ExpectedDump
$actualHash = (Get-FileHash -LiteralPath $ExpectedDump -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualHash -ne $ExpectedSha256) { Stop-Safely 'SHA-256 dump không khớp giá trị đã ghi nhận.' }
if ($dumpInfo.Length -ne 94122) { Stop-Safely 'Kích thước dump không khớp giá trị đã ghi nhận.' }
$exitFile = Join-Path $ExpectedBackupDir 'exit-code.txt'
$stderrFile = Join-Path $ExpectedBackupDir 'stderr.txt'
if ((Get-Content -LiteralPath $exitFile -Raw).Trim() -ne '0') { Stop-Safely 'Exit code backup không bằng 0.' }
if ((Get-Item -LiteralPath $stderrFile).Length -ne 0) { Stop-Safely 'stderr backup không rỗng; cần xem xét thủ công.' }
$dumpText = [System.IO.File]::ReadAllText($ExpectedDump)
if ($dumpText -notmatch '(?i)Dump completed') { Stop-Safely 'Không tìm thấy dấu kết thúc dump.' }

# Only the two known database selectors may be removed from the derived copy.
$createDbLines = [regex]::Matches($dumpText, '(?im)^\s*CREATE\s+(?:DATABASE|SCHEMA)\b[^\r\n]*$')
$useLines = [regex]::Matches($dumpText, '(?im)^\s*USE\s+[^;\r\n]+;\s*$')
if ($createDbLines.Count -ne 1 -or $createDbLines[0].Value -notmatch '(?i)^\s*CREATE DATABASE\b.*\x60handmade_shop\x60') {
    Stop-Safely 'Chỉ thị CREATE DATABASE không đúng chính xác mẫu database nguồn đã kiểm tra.'
}
if ($useLines.Count -ne 1 -or $useLines[0].Value -notmatch '(?i)^\s*USE\s+\x60handmade_shop\x60;\s*$') {
    Stop-Safely 'Chỉ thị USE không đúng chính xác mẫu database nguồn đã kiểm tra.'
}
if ($dumpText -match '(?im)^\s*(?:SOURCE|\\\.|CONNECT)\b') { Stop-Safely 'Dump có lệnh điều khiển mysql client không được phép.' }
$databaseDdlMatches = [regex]::Matches($dumpText, '(?im)^\s*(?:ALTER|DROP|TRUNCATE)\s+(?:DATABASE|SCHEMA)\b')
if ($databaseDdlMatches.Count -gt 0) { Stop-Safely 'Dump có DDL có thể thay đổi/xóa database.' }
if ($dumpText -match '(?im)^\s*(?:CREATE\s+TABLE|INSERT\s+INTO|REPLACE\s+INTO|LOCK\s+TABLES|ALTER\s+TABLE)\s+\x60?[A-Za-z0-9_]+\x60?\s*\.') {
    Stop-Safely 'Dump có đối tượng được định danh bằng database khác.'
}

$tableNameMatches = [regex]::Matches($dumpText, '(?im)^CREATE TABLE\s+\x60([A-Za-z0-9_]+)\x60')
$tableNames = @()
foreach ($tableMatch in $tableNameMatches) { $tableNames += $tableMatch.Groups.Item(1).Value }
if ($tableNames.Count -ne 20 -or ($tableNames | Select-Object -Unique).Count -ne 20) { Stop-Safely 'Dump không có đúng 20 bảng duy nhất.' }
$fkMatches = [regex]::Matches($dumpText, '(?is)FOREIGN KEY\s*\(([^)]*)\)\s*REFERENCES\s+\x60?[A-Za-z0-9_]+\x60?\s*\(([^)]*)\)')
$fkColumnCount = 0
foreach ($fk in $fkMatches) { $fkColumnCount += (($fk.Groups.Item(1).Value -split ',').Count) }
if ($fkColumnCount -ne 35) { Stop-Safely 'Số cột khóa ngoại trong dump không bằng 35.' }

$insertCounts = @{}
$allStatements = @(Get-SqlStatements $dumpText)
$insertStatements = @($allStatements | Where-Object { $_ -match '(?is)^INSERT\s+INTO\s+\x60[A-Za-z0-9_]+\x60\s+VALUES\b' })
foreach ($insert in $insertStatements) {
    $tableMatch = [regex]::Match($insert, '(?is)^INSERT\s+INTO\s+\x60([A-Za-z0-9_]+)\x60')
    if (-not $tableMatch.Success) { Stop-Safely 'Không phân tích được tên bảng trong INSERT.' }
    $table = $tableMatch.Groups.Item(1).Value
    $rows = Get-ValueTupleCount $insert
    if (-not $insertCounts.ContainsKey($table)) { $insertCounts[$table] = 0 }
    $insertCounts[$table] += $rows
}
foreach ($table in $tableNames) { if (-not $insertCounts.ContainsKey($table)) { $insertCounts[$table] = 0 } }
if (@($insertCounts.Keys | Where-Object { $_ -notin $tableNames }).Count -gt 0) { Stop-Safely 'Dump có INSERT vào bảng ngoài danh sách CREATE TABLE.' }

Write-Host "PASS: dump SHA256=$actualHash; bytes=$($dumpInfo.Length); tables=$($tableNames.Count); FK columns=$fkColumnCount; data rows=$((($insertCounts.Values | Measure-Object -Sum).Sum))."
Write-Host 'PASS: CREATE DATABASE/USE nguồn sẽ chỉ bị bỏ trong bản sao phục hồi; dump gốc không bị sửa.'
Write-Host 'Chưa có thao tác ghi nào được thực hiện.'

$adminUser = Read-Host 'Nhập tên tài khoản QUẢN TRỊ của MariaDB THỬ NGHIỆM (không dùng tài khoản ứng dụng handmade_test)'
if ([string]::IsNullOrWhiteSpace($adminUser) -or $adminUser -eq 'handmade_test') { Stop-Safely 'Tài khoản không hợp lệ hoặc là tài khoản ứng dụng bị cấm.' }
$securePassword = Read-Host 'Nhập mật khẩu tài khoản quản trị thử nghiệm (không hiển thị)' -AsSecureString
$passwordPtr = [IntPtr]::Zero
$plainPassword = $null
$optionPath = Join-Path $env:TEMP ("handmade-restore-" + [guid]::NewGuid().ToString('N') + '.cnf')
$workDir = Join-Path $ExpectedBackupDir ("restore_staging_" + [guid]::NewGuid().ToString('N'))
$script:ClientOptionFile = $optionPath
try {
    $passwordPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
    $plainPassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPtr)
    function Escape-Option([string]$Value) {
        return '"' + $Value.Replace('\', '\\').Replace('"', '\"').Replace("`r", '\r').Replace("`n", '\n') + '"'
    }
    $optionText = "[client]`r`nuser=$(Escape-Option $adminUser)`r`npassword=$(Escape-Option $plainPassword)`r`nprotocol=TCP`r`nhost=127.0.0.1`r`nport=13306`r`n"
    [System.IO.File]::WriteAllText($optionPath, $optionText, [System.Text.UTF8Encoding]::new($false))
    $acl = Get-Acl -LiteralPath $optionPath
    $acl.SetAccessRuleProtection($true, $false)
    $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    $rule = [System.Security.AccessControl.FileSystemAccessRule]::new($identity, 'FullControl', 'Allow')
    [void]$acl.AddAccessRule($rule)
    Set-Acl -LiteralPath $optionPath -AclObject $acl

    $identityText = Invoke-MysqlText "SELECT CONCAT(@@port,'|',@@datadir,'|',VERSION(),'|',COALESCE(DATABASE(),'NULL'),'|',CURRENT_USER());"
    $parts = $identityText -split '\|', 5
    if ($parts.Count -ne 5 -or [int]$parts[0] -ne $ExpectedPort -or (Normalize-Path $parts[1]) -ne (Normalize-Path $ExpectedDataDir) -or $parts[2] -notlike "$ExpectedVersionPrefix*") {
        Stop-Safely 'Sai port, datadir hoặc phiên bản MariaDB thử nghiệm.'
    }
    $accountName = ($parts[4] -split '@')[0].Trim([char[]]@([char]96, [char]39))
    if ($accountName -eq 'handmade_test') { Stop-Safely 'Đã xác thực bằng tài khoản ứng dụng, không được phép tạo database.' }
    $grants = Invoke-MysqlText 'SHOW GRANTS;'
    if ($grants -notmatch '(?i)GRANT\s+ALL PRIVILEGES\s+ON\s+\*\.\*') { Stop-Safely 'Không chứng minh được quyền quản trị toàn cục cần thiết; không tạo database.' }
    $testExists = Invoke-MysqlText "SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME='$TestDatabase';"
    if ($testExists.Trim() -ne '1') { Stop-Safely 'Không xác minh được database kiểm thử hiện có; dừng.' }
    $targetExists = Invoke-MysqlText "SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME='$TargetDatabase';"
    if ($targetExists.Trim() -ne '0') { Stop-Safely 'Database đích đã tồn tại; script không ghi đè hoặc dọn database đó.' }
    $testTableCountBefore = Invoke-MysqlText "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$TestDatabase' AND TABLE_TYPE='BASE TABLE';"
    Write-Host "PASS: instance=$ExpectedPort; datadir=$($parts[1]); version=$($parts[2]); account=$($parts[4]); quyền quản trị và database đích đã kiểm tra."
    Write-Host "PASS: handmade_shop_test được giữ nguyên; số bảng hiện tại=$($testTableCountBefore.Trim())."

    $confirm = Read-Host "Để TẠO $TargetDatabase và nhập dump vào instance cách ly, gõ chính xác RESTORE $TargetDatabase"
    if ($confirm -cne "RESTORE $TargetDatabase") { Stop-Safely 'Bạn chưa xác nhận; không ghi database.' }

    New-Item -ItemType Directory -Path $workDir | Out-Null
    $restoreSql = Join-Path $workDir 'handmade_shop_restore_otp.sql'
    $derived = [regex]::Replace($dumpText, '(?im)^\s*CREATE\s+DATABASE\s+[^\r\n]*\r?\n', '')
    $derived = [regex]::Replace($derived, '(?im)^\s*USE\s+\x60handmade_shop\x60;\s*\r?\n', '')
    if ($derived -match '(?im)^\s*(?:CREATE\s+(?:DATABASE|SCHEMA)|USE)\b') { Stop-Safely 'Bản sao vẫn còn chỉ thị chuyển database; import bị hủy.' }
    [System.IO.File]::WriteAllText($restoreSql, $derived, [System.Text.UTF8Encoding]::new($false))
    $recheckHash = (Get-FileHash -LiteralPath $ExpectedDump -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($recheckHash -ne $ExpectedSha256) { Stop-Safely 'Dump nguồn thay đổi sau preflight; import bị hủy.' }

    $tick = [char]96
    Invoke-MysqlText ('CREATE DATABASE ' + $tick + $TargetDatabase + $tick + ' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;') | Out-Null
    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $Mysql
    $psi.Arguments = "--defaults-file=`"$optionPath`" --protocol=TCP --host=127.0.0.1 --port=13306 --default-character-set=utf8mb4 --database=$TargetDatabase --batch"
    $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
    $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
    $proc = [System.Diagnostics.Process]::new(); $proc.StartInfo = $psi
    if (-not $proc.Start()) { throw 'mysql_import_start_failed' }
    $outTask = $proc.StandardOutput.ReadToEndAsync(); $errTask = $proc.StandardError.ReadToEndAsync()
    $bytes = [System.IO.File]::ReadAllBytes($restoreSql)
    $proc.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length); $proc.StandardInput.Close(); $proc.WaitForExit()
    $importOut = $outTask.GetAwaiter().GetResult(); $importErr = $errTask.GetAwaiter().GetResult()
    Set-Content -LiteralPath (Join-Path $workDir 'import-exit-code.txt') -Value $proc.ExitCode
    [System.IO.File]::WriteAllText((Join-Path $workDir 'import-stderr.txt'), $importErr, [System.Text.UTF8Encoding]::new($false))
    if ($proc.ExitCode -ne 0) { throw "Import lỗi exit code $($proc.ExitCode). Database phục hồi có thể dở dang; không xóa hoặc chạy lại tự động. Xem log trong $workDir" }
    if (-not [string]::IsNullOrWhiteSpace($importErr)) { throw "Import exit code 0 nhưng stderr có cảnh báo; chưa chứng nhận phục hồi. Xem nhật ký trong $workDir" }

    $restoredTables = Invoke-MysqlText "SELECT CONCAT(TABLE_NAME,'|',ENGINE) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$TargetDatabase' AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME;"
    $tableLines = @($restoredTables -split '\r?\n' | Where-Object { $_ })
    if ($tableLines.Count -ne 20 -or @($tableLines | Where-Object { $_ -notmatch '\|InnoDB$' }).Count -gt 0) { throw 'Post-restore table/engine verification failed; keep target intact for inspection.' }
    $fkCount = Invoke-MysqlText "SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA='$TargetDatabase' AND REFERENCED_TABLE_NAME IS NOT NULL;"
    if ($fkCount.Trim() -ne '35') { throw 'Post-restore foreign-key column count is not 35; keep target intact.' }
    $restoredRows = @{}
    foreach ($table in $tableNames) {
        $rowCount = Invoke-MysqlText ('SELECT COUNT(*) FROM ' + $tick + $TargetDatabase + $tick + '.' + $tick + $table + $tick + ';')
        $restoredRows[$table] = [long]$rowCount.Trim()
        $expectedRows = [long]$insertCounts[$table]
        if ($restoredRows[$table] -ne $expectedRows) { throw "Row count mismatch for table $table; keep target intact." }
    }
    $testTableCountAfter = Invoke-MysqlText "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$TestDatabase' AND TABLE_TYPE='BASE TABLE';"
    if ($testTableCountAfter.Trim() -ne $testTableCountBefore.Trim()) { throw 'The existing handmade_shop_test table count changed; stop for review.' }
    Write-Host 'PASS: phục hồi hoàn tất; 20 bảng InnoDB, 35 cột khóa ngoại và số dòng từng bảng khớp dump.'
    Write-Host "PASS: handmade_shop_test không đổi về số bảng. Database phục hồi: $TargetDatabase trên 127.0.0.1:$ExpectedPort."
    Write-Host "Restore SQL và nhật ký: $workDir"
    Write-Host 'Lưu ý: script không khởi động lại/dừng MariaDB; khả năng restart cần kiểm tra riêng sau khi được cho phép.'
} catch {
    Write-Host "FAILED/BLOCKED: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host 'Không tự xóa database hoặc chạy lại import; kiểm tra trạng thái trước khi xử lý tiếp.'
    return
} finally {
    if ($passwordPtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPtr) }
    $plainPassword = $null
    $securePassword = $null
    if (Test-Path -LiteralPath $optionPath) { Remove-Item -LiteralPath $optionPath -Force -ErrorAction SilentlyContinue }
}

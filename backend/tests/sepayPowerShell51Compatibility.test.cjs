'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const scripts = [
  'initializeSepayTestMariaDB.ps1',
  'startSepayTestMariaDB.ps1',
  'stopSepayTestMariaDB.ps1',
  'startSepayTest.ps1',
  'testSepayWebhook.ps1',
];

test('SePay PowerShell scripts are UTF-8 BOM and parse with Windows PowerShell 5.1', () => {
  const scriptPaths = scripts.map((name) => path.resolve(__dirname, '..', 'scripts', name));
  for (const scriptPath of scriptPaths) {
    const bytes = fs.readFileSync(scriptPath);
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], `${path.basename(scriptPath)} must use UTF-8 BOM`);
  }

  if (process.platform !== 'win32') return;

  const parserPaths = [...scriptPaths, path.resolve(__dirname, '..', '..', 'start-dev.ps1')];
  const powershellPaths = parserPaths.map((scriptPath) => `'${scriptPath.replace(/'/g, "''")}'`);
  const command = [
    "$version = $PSVersionTable.PSVersion;",
    "[Console]::WriteLine(('PS_VERSION=' + $version.ToString()));",
    "if ($version.Major -ne 5 -or $version.Minor -ne 1) { exit 2 };",
    `$files = @(${powershellPaths.join(',')});`,
    '$failed = $false;',
    'foreach ($file in $files) {',
    '  $tokens = $null; $errors = $null;',
    '  [void][System.Management.Automation.Language.Parser]::ParseFile($file, [ref]$tokens, [ref]$errors);',
    '  if ($errors.Count) { $failed = $true; foreach ($errorItem in $errors) { [Console]::Error.WriteLine($file + ":" + $errorItem.Extent.StartLineNumber + ": " + $errorItem.Message) } }',
    '  else { [Console]::WriteLine("PASS=" + [System.IO.Path]::GetFileName($file)) }',
    '}',
  ].join('\n') + '\nif ($failed) { exit 1 }';
  const encodedCommand = Buffer.from(command, 'utf16le').toString('base64');
  const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodedCommand], {
    encoding: 'utf8',
    timeout: 15000,
  });

  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /PS_VERSION=5\.1/);
  for (const scriptPath of parserPaths) {
    assert.match(result.stdout, new RegExp(`PASS=${path.basename(scriptPath).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  }
});

test('EnableLive preflight captures Node output without a PowerShell native-command pipeline', () => {
  const launcher = fs.readFileSync(path.resolve(__dirname, '..', '..', 'start-dev.ps1'), 'utf8');
  const checker = fs.readFileSync(path.resolve(__dirname, '..', 'scripts', 'checkSepayLiveConfig.cjs'), 'utf8');

  assert.match(launcher, /Start-Process -FilePath \$nodeExe -ArgumentList @\(\$checkScript\)[^\r\n]*-RedirectStandardOutput \$checkStdoutPath -RedirectStandardError \$checkStderrPath/);
  assert.doesNotMatch(launcher, /&\s*\$nodeExe\s+\$checkScript/);
  assert.match(launcher, /\[switch\]\$SafeMode/);
  assert.match(launcher, /\$env:SEPAY_LIVE_PAYMENT_SCOPE = if \(\$liveRequested\) \{ 'ready_made' \}/);
  assert.match(launcher, /\$env:SEPAY_LIVE_HANDMADE_SCOPE = if \(\$liveRequested\) \{ 'all' \}/);
  assert.match(launcher, /Authenticated graceful Backend shutdown did not release port 3000/);
  assert.match(launcher, /\$operatorKillSwitch = \(\$killSwitchPresentAtStart -and !\$startupKillSwitchOwnedAtStart -and !\$approvedKillSwitchReleaseAtStart\) -or \$SafeMode -or \$EmergencyLiveOff/);
  assert.match(launcher, /\$databaseReady -and \$backendRuntimeReady -and \$proxyReady -and \$tunnelReady/);
  assert.doesNotMatch(launcher, /Read-Host 'Type ENABLE SEPAY LIVE/);
  assert.doesNotMatch(launcher, /Read-Host 'Type ENABLE SEPAY WEBHOOK ROUTE/);
  assert.match(checker, /require\('dotenv'\)\.config\(\{\s*quiet:\s*true\s*\}\)/);
});

test('start-dev requests UAC before side effects and forwards launcher mode safely', () => {
  const launcherPath = path.resolve(__dirname, '..', '..', 'start-dev.ps1');
  const launcher = fs.readFileSync(launcherPath, 'utf8');
  const uacBlock = launcher.indexOf("$windowsPowerShell51 = Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'");
  const firstSideEffect = launcher.indexOf("Import-Module $opsModule -Force");
  assert.notEqual(uacBlock, -1, 'launcher must explicitly select Windows PowerShell 5.1');
  assert.ok(firstSideEffect > uacBlock, 'elevation must happen before importing modules or touching runtime state');
  assert.match(launcher, /Start-Process -FilePath \$windowsPowerShell51 -ArgumentList \$elevatedArguments -Verb RunAs -WorkingDirectory \$PSScriptRoot -Wait -PassThru/);
  assert.match(launcher, /if \(\$EnableLive\) \{ \$elevatedArguments \+= '-EnableLive' \}/);
  assert.match(launcher, /if \(\$SafeMode\) \{ \$elevatedArguments \+= '-SafeMode' \}/);
  assert.match(launcher, /if \(\$EmergencyLiveOff\) \{ \$elevatedArguments \+= '-EmergencyLiveOff' \}/);
  assert.match(launcher, /Administrator approval was cancelled or elevation failed/);
  assert.match(launcher, /Elevated launcher ended with exit code/);
  assert.match(launcher, /ElevationDiagnosticPath/);
  assert.match(launcher, /FullyQualifiedErrorId/);
  assert.match(launcher, /\[REDACTED\]/);
  assert.match(launcher, /Elevated launcher failed \(safe diagnostic; credential values redacted\)/);
  assert.match(launcher, /\n    return\n\}/);

  if (process.platform !== 'win32') return;
  const ps51 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const encoded = (source) => Buffer.from(source, 'utf16le').toString('base64');
  const runPowerShell = (source) => spawnSync(ps51, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded(source)], {
    encoding: 'utf8', timeout: 15000,
  });
  const psLauncherPath = launcherPath.replace(/'/g, "''");
  const accepted = runPowerShell([
    'function Start-Process { param([string]$FilePath,[string[]]$ArgumentList,[string]$Verb,[string]$WorkingDirectory,[switch]$Wait,[switch]$PassThru); $global:captured = [pscustomobject]@{ FilePath=$FilePath; ArgumentList=$ArgumentList; Verb=$Verb; WorkingDirectory=$WorkingDirectory; Wait=[bool]$Wait; PassThru=[bool]$PassThru }; [pscustomobject]@{ ExitCode=0 } }',
    `$scriptPath = '${psLauncherPath}'`,
    "& $scriptPath -EnableLive -QuickTunnelUrl 'https://example.trycloudflare.com'",
    "if (!$global:captured) { throw 'UAC was not requested' }",
    "'RESULT=' + (ConvertTo-Json $global:captured -Compress)",
  ].join('\n'));
  assert.equal(accepted.error, undefined, accepted.error?.message);
  assert.equal(accepted.status, 0, `${accepted.stdout}\n${accepted.stderr}`);
  const recordLine = accepted.stdout.split(/\r?\n/).find((line) => line.startsWith('RESULT='));
  assert.ok(recordLine, accepted.stdout);
  const record = JSON.parse(recordLine.slice('RESULT='.length));
  assert.match(record.FilePath, /WindowsPowerShell\\v1\.0\\powershell\.exe$/i);
  assert.equal(record.Verb, 'RunAs');
  assert.equal(record.Wait, true);
  assert.equal(record.PassThru, true);
  assert.ok(record.ArgumentList.includes('-EnableLive'));
  assert.ok(record.ArgumentList.includes('-QuickTunnelUrl'));
  assert.ok(record.ArgumentList.includes('"https://example.trycloudflare.com"'));
  assert.ok(record.ArgumentList.includes(`"${launcherPath}"`));

  const cancelled = runPowerShell([
    "function Start-Process { throw 'mock UAC cancellation' }",
    `$scriptPath = '${psLauncherPath}'`,
    'try { & $scriptPath -SafeMode; throw \'launcher returned after a failed elevation\' } catch { if ($_.Exception.Message -notmatch \'Administrator approval was cancelled or elevation failed\') { throw }; \'CANCEL=PASS\' }',
  ].join('\n'));
  assert.equal(cancelled.error, undefined, cancelled.error?.message);
  assert.equal(cancelled.status, 0, `${cancelled.stdout}\n${cancelled.stderr}`);
  assert.match(cancelled.stdout, /CANCEL=PASS/);

  const childFailure = runPowerShell([
    "function Start-Process { param([string]$FilePath,[string[]]$ArgumentList); $index=[Array]::IndexOf($ArgumentList,'-ElevationDiagnosticPath'); if($index -lt 0){throw 'diagnostic path was not forwarded'}; $path=$ArgumentList[$index+1].Trim('\"'); [System.IO.File]::WriteAllText($path,'{\"message\":\"Mock MariaDB identity failure\",\"errorId\":\"MOCK_IDENTITY\",\"category\":\"OperationStopped\",\"script\":\"D:\\\\HandmadeShop\\\\start-dev.ps1\",\"line\":321,\"stack\":\"start-dev.ps1:321\"}'); [pscustomobject]@{ ExitCode=23 } }",
    `$scriptPath = '${psLauncherPath}'`,
    'try { & $scriptPath -EnableLive; throw \'launcher returned after child failure\' } catch { if ($_.Exception.Message -notmatch \'Elevated launcher ended with exit code 23\') { throw }; \'CHILD_FAILURE=PASS\' }',
  ].join('\n'));
  assert.equal(childFailure.error, undefined, childFailure.error?.message);
  assert.equal(childFailure.status, 0, `${childFailure.stdout}\n${childFailure.stderr}`);
  assert.match(childFailure.stdout, /CHILD_FAILURE=PASS/);
  assert.match(childFailure.stdout, /Mock MariaDB identity failure/);
  assert.match(childFailure.stdout, /MOCK_IDENTITY/);
  assert.match(childFailure.stdout, /start-dev\.ps1:321/);
});

test('Quick Tunnel recovery ties UUID logs to the current process and keeps website local on failure', () => {
  const launcherPath = path.resolve(__dirname, '..', '..', 'start-dev.ps1');
  const launcher = fs.readFileSync(launcherPath, 'utf8');
  assert.match(launcher, /cloudflared\.\*\.stdout\.log/);
  assert.match(launcher, /cloudflared\.\*\.stderr\.log/);
  assert.match(launcher, /logCreatedUtc -ge \$processStartUtc\.AddSeconds\(-3\)/);
  assert.match(launcher, /logCreatedUtc -le \$processStartUtc\.AddSeconds\(15\)/);
  assert.match(launcher, /\$runtimeState\.projectRoot -eq \$projectRoot/);
  assert.match(launcher, /\$runtimeState\.tunnelPid -eq \$tunnelPid/);
  assert.match(launcher, /\$runtimeState\.tunnelStartedUtc -is \[DateTime\]/);
  assert.match(launcher, /\[Globalization\.CultureInfo\]::InvariantCulture/);
  assert.match(launcher, /stateStartMatches = \[Math\]::Abs/);
  assert.match(launcher, /\$publicMethodStatus -eq 405 -and \$publicRouteStatus -eq 404/);
  assert.match(launcher, /SEPAY_TUNNEL_NOT_READY: \{0\}\. Existing cloudflared processes were left untouched; no duplicate tunnel was started\. Live remains blocked\./);
  assert.match(launcher, /WEBSITE_READY: http:\/\/localhost:5173 \(local services passed; SePay tunnel is unavailable\)/);

  assert.match(launcher, /marker\.source -eq 'start-dev-startup'/);
  assert.match(launcher, /marker\.lockHash -eq \$lockHash/);
  assert.match(launcher, /marker\.lockLastWriteUtcTicks -eq \$lockItem\.LastWriteTimeUtc\.Ticks/);
  assert.match(launcher, /function Get-HandmadeFileSha256/);
  assert.match(launcher, /if \(\$runtimeState\.tunnelStartedUtc -is \[DateTime\]\)/);
  assert.match(launcher, /if \(\$EmergencyLiveOff\) \{\s*Remove-Item -LiteralPath \$startupKillSwitchMarkerPath/);
  assert.match(launcher, /Remove-Item -LiteralPath \$startupKillSwitchMarkerPath -Force -ErrorAction SilentlyContinue\s*\$liveRouteEnabled = \$true/);

  if (process.platform !== 'win32') return;
  const ps51 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const sourcePath = launcherPath.replace(/'/g, "''");
  const command = [
    `$sourcePath = '${sourcePath}'`,
    "$stamp=(ConvertFrom-Json -InputObject '{\"tunnelStartedUtc\":\"2026-12-05T06:47:57.8641225Z\"}').tunnelStartedUtc; if($stamp -is [DateTime]){$utc=([DateTime]$stamp).ToUniversalTime()}else{$utc=[DateTime]::Parse([string]$stamp,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime()}; if($utc.ToString('o') -ne '2026-12-05T06:47:57.8641225Z'){throw 'Runtime timestamp changed during normalization'}; 'TIMESTAMP=PASS'",
    '$tokens=$null; $errors=$null; $ast=[System.Management.Automation.Language.Parser]::ParseFile($sourcePath,[ref]$tokens,[ref]$errors); if($errors.Count){throw $errors[0].Message}',
    '$nodes=$ast.FindAll({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -in @("Get-HandmadeFileSha256","Test-HandmadeStartupKillSwitchMarker","Set-HandmadeStartupKillSwitchMarker")},$true)',
    'if($nodes.Count -ne 3){throw "Expected startup marker helpers in source"}; foreach($node in $nodes){Invoke-Expression $node.Extent.Text}',
    'function Set-HandmadePrivateAcl { param([string]$Path,[bool]$Directory) }',
    '$testRoot=Join-Path ([System.IO.Path]::GetTempPath()) ("HandmadeShop-kill-marker-"+[guid]::NewGuid().ToString("N")); New-Item -ItemType Directory -Path $testRoot | Out-Null',
    'try { $lockPath=Join-Path $testRoot "sepay-live.disabled"; $markerPath=Join-Path $testRoot "sepay-live.startup-lock.json"; Set-Content -LiteralPath $lockPath -Value "disabled" -Encoding ASCII; Set-HandmadeStartupKillSwitchMarker $lockPath $markerPath; if(!(Test-HandmadeStartupKillSwitchMarker $lockPath $markerPath)){throw "startup marker was not accepted"}; Set-Content -LiteralPath $lockPath -Value "operator" -Encoding ASCII; if(Test-HandmadeStartupKillSwitchMarker $lockPath $markerPath){throw "modified/operator lock was misclassified"}; Set-Content -LiteralPath $lockPath -Value "disabled" -Encoding ASCII; Set-HandmadeStartupKillSwitchMarker $lockPath $markerPath; Remove-Item -LiteralPath $markerPath; if(Test-HandmadeStartupKillSwitchMarker $lockPath $markerPath){throw "unmarked lock was not treated conservatively"}; "KILL_MARKER=PASS" } finally {Remove-Item -LiteralPath $testRoot -Recurse -Force -ErrorAction SilentlyContinue}',
  ].join('\n');
  const result = spawnSync(ps51, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], {
    encoding: 'utf8', timeout: 15000,
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /TIMESTAMP=PASS/);
  assert.match(result.stdout, /KILL_MARKER=PASS/);
});

test('MariaDB identity checks use JSON instead of tab-delimited batch output', () => {
  for (const name of ['startSepayTestMariaDB.ps1', 'stopSepayTestMariaDB.ps1']) {
    const script = fs.readFileSync(path.resolve(__dirname, '..', 'scripts', name), 'utf8');
    assert.match(script, /SELECT JSON_OBJECT\(/, `${name} must request a structured identity row`);
    assert.match(script, /ConvertFrom-Json/, `${name} must parse the structured identity row`);
    assert.doesNotMatch(script, /CHAR\(9\)|Split\("`t"\)/, `${name} must not parse mysql batch-escaped tabs`);
  }
});

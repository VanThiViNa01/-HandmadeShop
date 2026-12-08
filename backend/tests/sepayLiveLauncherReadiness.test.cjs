'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const backendRoot = path.resolve(__dirname, '..');
const projectRoot = path.resolve(backendRoot, '..');
const launcherPath = path.join(projectRoot, 'start-dev.ps1');
const launcher = fs.readFileSync(launcherPath, 'utf8');
const probe = fs.readFileSync(path.join(backendRoot, 'scripts', 'startDevDbProbe.cjs'), 'utf8');
const auditPolicy = fs.readFileSync(path.join(backendRoot, 'src', 'services', 'sepayEventAuditPolicy.js'), 'utf8');

test('read-only SePay event audit is aggregated in the existing database probe', () => {
  assert.match(probe, /FROM payment_provider_events/);
  assert.match(probe, /GROUP BY environment, transfer_type, processing_status, review_status, review_reason/);
  assert.match(probe, /processingStatus: row\.processing_status/);
  assert.match(probe, /reviewStatus: row\.review_status/);
  assert.match(probe, /unresolvedCount/);
  assert.match(probe, /hasNoOrderCode/);
  assert.match(probe, /isUnlinked/);
  assert.match(probe, /summarizeSePayEventGroups/);
  assert.match(auditPolicy, /INVALID_OR_MISSING_CODE/);
  assert.match(auditPolicy, /blockingCount/);
  assert.match(auditPolicy, /pendingNoCodeReviewCount/);
  assert.match(probe, /available: false/);
  assert.match(launcher, /sepayEventAudit\.available -ne \$true/);
  assert.match(launcher, /sepayEventAudit\.blockingCount -ne 0/);
  assert.match(launcher, /Start-Process -FilePath \$nodeExe -ArgumentList @\(\$probeScript\)[^\r\n]*-RedirectStandardOutput \$probeStdoutPath -RedirectStandardError \$probeStderrPath/);
  assert.doesNotMatch(launcher, /\$sql\s*\|\s*node(?:\.exe)?/);
});

test('unmarked kill switch needs explicit one-time confirmation and startup guards', () => {
  assert.match(launcher, /\[switch\]\$ConfirmReleaseLiveKillSwitch/);
  assert.match(launcher, /if \(\$ConfirmReleaseLiveKillSwitch\) \{ \$elevatedArguments \+= '-ConfirmReleaseLiveKillSwitch' \}/);
  assert.match(launcher, /if \(\$EnableLive\) \{ \$elevatedArguments \+= '-EnableLive' \}/);
  assert.match(launcher, /Live was not downgraded silently; the process and kill switch were preserved/);
  assert.match(launcher, /Backend runtime mode mismatch: apiPid=\{0\}; expectedPid=\{1\}/);
  assert.match(launcher, /Backend PID changed during release verification/);
  assert.match(launcher, /backendRestartOutcome = \[string\]\$backendRestartOutcome/);
  assert.match(launcher, /backendRequestedModeVerified = \[bool\]\$backendRequestedModeVerified/);
  assert.match(launcher, /ConfirmReleaseLiveKillSwitch cannot be combined with SafeMode or EmergencyLiveOff/);
  assert.match(launcher, /ConfirmReleaseLiveKillSwitch requires an existing unmarked operator kill switch/);
  assert.match(launcher, /\$operatorKillSwitch = \(\$killSwitchPresentAtStart -and !\$startupKillSwitchOwnedAtStart -and !\$approvedKillSwitchReleaseAtStart\)/);
  assert.match(launcher, /\$runtimeScopesReady -and !\$operatorKillSwitch/);
  assert.match(launcher, /Get-HandmadeFileSha256 \$liveKillSwitchPath\) -ne \$approvedKillSwitchHashAtStart/);
  assert.match(launcher, /LastWriteTimeUtc\.Ticks -ne \$approvedKillSwitchWriteTicksAtStart/);
  assert.match(launcher, /Emergency SePay Live kill switch: ACTIVE/);
  assert.match(launcher, /\$livePreflightPassed -and/);
});

test('Quick Tunnel recovery stops only the expired HandmadeShop-owned process and keeps public route guards', () => {
  assert.match(launcher, /\$candidateProjectMatches = \$runtimeState -and/);
  assert.match(launcher, /if \(\$candidateStateStartMatches -and \$candidateCommandLineVerified/);
  assert.match(launcher, /Unauthorized: Tunnel not found/);
  assert.match(launcher, /savedTunnelDnsMissing/);
  assert.match(launcher, /savedLogsBelongToProject\) \{/);
  assert.match(launcher, /Stop-Process -Id \$candidateTunnelPid -ErrorAction Stop/);
  assert.doesNotMatch(launcher, /Stop-Process -Id \$candidateTunnelPid[^\r\n]*-Force/);
  assert.match(launcher, /The verified expired Quick Tunnel process did not stop cleanly; no replacement Tunnel was started/);
  const staleStopIndex = launcher.indexOf('Stop-Process -Id $candidateTunnelPid');
  const replacementDecisionIndex = launcher.indexOf('if ($cloudflaredProcesses.Count -gt 0)', staleStopIndex);
  assert.ok(staleStopIndex >= 0 && replacementDecisionIndex > staleStopIndex,
    'expired PID must be removed from the candidate list before choosing reuse vs. replacement');
  assert.match(launcher, /\$cloudflaredProcesses = @\(\)[\s\S]*?creating exactly one replacement Tunnel/);
  assert.match(launcher, /\$QuickTunnelUrl = \$null[\s\S]*?Start-Process -FilePath \$cloudflaredPath/);
  assert.match(launcher, /loggedUrls\.Count -ne 1/);
  assert.match(launcher, /publicMethodStatus -eq 405 -and \$publicRouteStatus -eq 404/);
  assert.match(launcher, /Cloudflare refused Quick Tunnel provisioning with HTTP 429 \(Tunnelstore rate limit\)/);
  assert.match(launcher, /Cloudflare rejected the existing Quick Tunnel identity \(Tunnel not found\)/);
  assert.match(launcher, /no saved URL is valid for this attempt/);
  assert.match(launcher, /failedTunnelStillRunning/);
  assert.match(launcher, /Remove-Item -LiteralPath \$quickTunnelUrlPath -Force/);
});

test('Backend uses stable direct Node startup with absolute source and verifies PID ownership', () => {
  assert.match(launcher, /\$backendEntryPoint = Join-Path \$backendRoot 'src\\server\.js'/);
  assert.match(launcher, /function Start-BackendProcess/);
  assert.match(launcher, /Start-Process -FilePath \$nodeExe -ArgumentList @\(\$backendEntryPoint\) -WorkingDirectory \$backendRoot -WindowStyle Hidden -PassThru/);
  assert.match(launcher, /function Test-SavedBackendProcessIdentity/);
  assert.match(launcher, /runtimeState\.backendPid -ne \$ProcessId/);
  assert.match(launcher, /runtimeState\.backendStartedUtc/);
  assert.match(launcher, /commandLineIdentifiesBackend/);
  assert.match(launcher, /savedRuntimeIdentityMatches/);
  assert.match(launcher, /Wait-ForBackendListener \$backendPid/);
  assert.match(launcher, /Runtime status endpoint belongs to a different Backend PID/);
  assert.doesNotMatch(launcher, /ProcessStartInfo/);
});test('Windows PowerShell 5.1 captures native stderr without terminating a successful Node probe', () => {
  if (process.platform !== 'win32') return;
  const ps51 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const mockScript = path.join(__dirname, `.sepay-stderr-${process.pid}.cjs`);
  fs.writeFileSync(mockScript, "process.stderr.write('mock dotenv banner\\n'); process.stdout.write('{\\\"ok\\\":true}\\n');\n", 'utf8');
  const psQuote = (value) => `'${value.replace(/'/g, "''")}'`;
  const command = [
    "$ErrorActionPreference='Stop'",
    `$scriptPath=${psQuote(mockScript)}`,
    "$out=[IO.Path]::GetTempFileName();$err=[IO.Path]::GetTempFileName()",
    `try{$p=Start-Process -FilePath 'node.exe' -ArgumentList @($scriptPath) -WorkingDirectory ${psQuote(__dirname)} -NoNewWindow -Wait -PassThru -RedirectStandardOutput $out -RedirectStandardError $err;if($p.ExitCode -ne 0){throw 'mock Node failed'};$stdout=[IO.File]::ReadAllText($out);$stderr=[IO.File]::ReadAllText($err);if($stdout -notmatch '"ok":true' -or $stderr -notmatch 'mock dotenv banner'){throw 'redirected output mismatch'};'STDERR_CAPTURE=PASS'}finally{Remove-Item $out,$err -Force -ErrorAction SilentlyContinue}`,
  ].join('\n');
  const encoded = Buffer.from(command, 'utf16le').toString('base64');
  try {
    const result = spawnSync(ps51, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      encoding: 'utf8',
      timeout: 15000,
    });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /STDERR_CAPTURE=PASS/);
  } finally {
    fs.rmSync(mockScript, { force: true });
  }
});

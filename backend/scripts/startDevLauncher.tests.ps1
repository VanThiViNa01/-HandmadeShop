$ErrorActionPreference = 'Stop'

$launcherPath = Join-Path (Split-Path $PSScriptRoot -Parent | Split-Path -Parent) 'start-dev.ps1'
if (!(Test-Path -LiteralPath $launcherPath)) { throw "Launcher not found: $launcherPath" }

$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($launcherPath, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count -gt 0) {
    throw "Launcher has PowerShell syntax errors: $($parseErrors[0].Message)"
}

foreach ($functionName in @('Get-MariaDbStartupAction', 'ConvertFrom-RequiredJson', 'Wait-ForStartedMariaDb')) {
    $functionAst = $ast.FindAll({
        param($node)
        $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $functionName
    }, $true) | Select-Object -First 1
    if ($null -eq $functionAst) { throw "Launcher function is missing: $functionName" }
    Invoke-Expression $functionAst.Extent.Text
}

function Assert-Equal([string]$Name, $Expected, $Actual) {
    if ($Expected -ne $Actual) { throw "FAIL ${Name}: expected '$Expected', got '$Actual'." }
    Write-Output "PASS $Name"
}

function Assert-ThrowsContaining([string]$Name, [scriptblock]$Action, [string]$ExpectedText) {
    try {
        & $Action
    } catch {
        if ($_.Exception.Message -notlike "*$ExpectedText*") {
            throw "FAIL ${Name}: unexpected error: $($_.Exception.Message)"
        }
        Write-Output "PASS $Name"
        return
    }
    throw "FAIL ${Name}: expected a controlled error containing '$ExpectedText'."
}

# Exercise the same state decision used by start-dev.ps1 without starting processes.
Assert-Equal 'MariaDB stopped -> start one instance' 'StartInstance' (Get-MariaDbStartupAction @() @())
Assert-Equal 'MariaDB process exists, listener not ready -> wait' 'WaitForStartingProcess' (Get-MariaDbStartupAction @() @(12345))
$listener = [pscustomobject]@{ LocalAddress = '127.0.0.1'; LocalPort = 3310; OwningProcess = 12345 }
Assert-Equal 'MariaDB listener exists -> verify, do not start duplicate' 'VerifyListener' (Get-MariaDbStartupAction @($listener) @(12345))
Assert-Equal 'Null process/listener results -> safe stopped state' 'StartInstance' (Get-MariaDbStartupAction $null $null)

# Empty stdout was an unguarded .Trim() call path; it must now fail explicitly.
Assert-ThrowsContaining 'Empty DB probe stdout is reported clearly' { ConvertFrom-RequiredJson $null 'DB probe' } 'returned empty output'
Assert-ThrowsContaining 'Whitespace DB probe stdout is reported clearly' { ConvertFrom-RequiredJson '   ' 'DB probe' } 'returned empty output'
Assert-ThrowsContaining 'Malformed DB probe JSON is reported clearly' { ConvertFrom-RequiredJson '{bad' 'DB probe' } 'returned invalid JSON'
Assert-ThrowsContaining 'JSON null is rejected explicitly' { ConvertFrom-RequiredJson 'null' 'DB probe' } 'returned JSON null'
$validJson = ConvertFrom-RequiredJson '{"identity":{"db_name":"handmade_shop","db_port":3310},"tableCount":33}' 'DB probe'
Assert-Equal 'Valid probe JSON is parsed' 'handmade_shop' $validJson.identity.db_name
Assert-ThrowsContaining 'Missing startup handle is reported clearly' { Wait-ForStartedMariaDb $null 0 } 'returned no process handle'

Write-Output 'START_DEV_LAUNCHER_MOCK_TESTS: PASS'

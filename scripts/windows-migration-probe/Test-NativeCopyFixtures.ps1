param([Parameter(Mandatory)][string]$ReportPath)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$probe = Join-Path $PSScriptRoot 'Test-C3MigrationNativeCopy.ps1'
$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ('c3-native-fixtures-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
[IO.Directory]::CreateDirectory($fixtureRoot) | Out-Null

try {
    $provider = "providers\antigravity\$('a' * 64)"
    $legacy = Join-Path $fixtureRoot '.convene-code\userdata'
    $source = Join-Path $legacy "$provider\antigravity-acp\sessions\test\00000001.jsonl"
    $sourceDir = [IO.Path]::GetDirectoryName($source)
    [IO.Directory]::CreateDirectory($sourceDir) | Out-Null
    $content = '{"synthetic":true}'
    [IO.File]::WriteAllText($source, $content)
    $initialWriteTicks = [IO.File]::GetLastWriteTimeUtc($source).Ticks
    $normal = (& $probe -SourceFile $source) | ConvertFrom-Json

    $handle = [IO.File]::Open($source, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
    try { $locked = (& $probe -SourceFile $source) | ConvertFrom-Json } finally { $handle.Dispose() }

    $missingFile = Join-Path $sourceDir 'missing.jsonl'
    $missing = (& $probe -SourceFile $missingFile) | ConvertFrom-Json

    $missingTarget = Join-Path $fixtureRoot 'absent\child\output.bin'
    $targetFailure = [C3NativeCopyDiagnostic]::Write($missingTarget, 16)

    $report = [ordered]@{
        powershellVersion = [string]$PSVersionTable.PSVersion
        normal = $normal
        locked = $locked
        missing = $missing
        missingTarget = $targetFailure
        sourcePreserved = ([IO.File]::ReadAllText($source) -ceq $content -and
            [IO.File]::GetLastWriteTimeUtc($source).Ticks -eq $initialWriteTicks)
        remainingTempCount = @(Get-ChildItem -LiteralPath $fixtureRoot -Filter '.c3-home-probe-*' -Force).Count
    }
    $report | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $ReportPath -Encoding UTF8
    if (!$normal.stages.sourceRead.ok -or !$normal.stages.targetWrite.ok -or !$normal.stages.nativeCopy.ok) {
        throw 'The ordinary-file probe did not pass.'
    }
    if ($locked.stages.sourceRead.win32Code -ne 32 -or !$locked.stages.targetWrite.ok -or
        $locked.stages.nativeCopy.win32Code -ne 32) {
        throw 'The independent stages did not identify the source sharing violation.'
    }
    if ($missing.stages.sourceRead.win32Code -ne 2 -or !$missing.stages.targetWrite.ok -or
        $missing.stages.nativeCopy.win32Code -ne 2) {
        throw 'The report did not distinguish a missing source from a writable destination.'
    }
    if ($targetFailure.Win32Code -ne 3 -or $targetFailure.Operation -ne 'CreateFileW(create target)') {
        throw 'The native writer did not report which call failed at the target.'
    }
    if (!$report.sourcePreserved -or $report.remainingTempCount -ne 0) {
        throw 'Preservation or cleanup check failed.'
    }
} finally { Remove-Item -LiteralPath $fixtureRoot -Recurse -Force }

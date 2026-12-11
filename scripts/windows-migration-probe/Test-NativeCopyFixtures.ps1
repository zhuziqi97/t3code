param([Parameter(Mandatory)][string]$ReportPath)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$probe = Join-Path $PSScriptRoot 'Test-C3MigrationNativeCopy.ps1'
$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ('c3-native-fixtures-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
[IO.Directory]::CreateDirectory($fixtureRoot) | Out-Null

try {
    $provider = "providers\antigravity\ac0a3$('a' * 59)"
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


    $longDirectory = Join-Path $sourceDir (('d' * 100) + '\nested')
    $longSource = Join-Path $longDirectory '00000001.jsonl'
    [IO.Directory]::CreateDirectory('\\?\' + $longDirectory) | Out-Null
    [IO.File]::WriteAllText(('\\?\' + $longSource), '{"synthetic":true,"long":true}')
    $otherProfile = Join-Path $legacy 'providers\antigravity\another-profile'
    [IO.Directory]::CreateDirectory($otherProfile) | Out-Null
    [IO.File]::WriteAllText((Join-Path $otherProfile '00000001.jsonl'), $content)
    [IO.File]::WriteAllText((Join-Path $sourceDir '00000002.jsonl'), $content)
    $outside = Join-Path $fixtureRoot 'outside-legacy'
    [IO.Directory]::CreateDirectory($outside) | Out-Null
    [IO.File]::WriteAllText((Join-Path $outside '00000001.jsonl'), $content)
    New-Item -ItemType Junction -Path (Join-Path $sourceDir 'linked-dir') -Target $outside | Out-Null
    $userRoot = $env:USERPROFILE
    try {
        $env:USERPROFILE = $fixtureRoot
        $discovered = (& $probe) | ConvertFrom-Json
        $noMatch = (& $probe -ProfilePrefix 'unknown-profile') | ConvertFrom-Json
    } finally {
        $env:USERPROFILE = $userRoot
    }
    $report = [ordered]@{
        powershellVersion = [string]$PSVersionTable.PSVersion
        normal = $normal
        discovered = $discovered
        noMatch = $noMatch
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
    if ($discovered.search.matchedProfiles -ne 1 -or $discovered.search.matchedFiles -ne 2 -or
        $discovered.search.skippedDirectoryLinks -ne 1 -or $discovered.search.scanErrorCount -ne 0) {
        throw 'Automatic discovery missed a matching file or searched outside the matching profile.'
    }
    if (@($discovered.candidates | Where-Object { $_.stages.nativeCopy.ok }).Count -ne 2 -or
        @($discovered.candidates | Where-Object { $_.sourcePathLength -gt 260 }).Count -ne 1) {
        throw 'Automatic discovery did not diagnose both the normal and long-path candidates.'
    }
    if ($noMatch.search.matchedFiles -ne 0 -or $noMatch.candidates.Count -ne 0) {
        throw 'The diagnostic reported a file after a non-matching search.'
    }
    if (!$report.sourcePreserved -or $report.remainingTempCount -ne 0) {
        throw 'Preservation or cleanup check failed.'
    }
} finally { Remove-Item -LiteralPath $fixtureRoot -Recurse -Force }

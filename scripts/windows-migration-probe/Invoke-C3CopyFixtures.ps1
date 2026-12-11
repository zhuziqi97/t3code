param(
    [Parameter(Mandatory)][string]$ElectronExecutable,
    [Parameter(Mandatory)][string]$ReportPath
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$probe = Join-Path $PSScriptRoot 'Test-C3MigrationCopy.ps1'
$root = Join-Path ([IO.Path]::GetTempPath()) ('c3-win-fixtures-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
[IO.Directory]::CreateDirectory($root) | Out-Null
function New-Fixture([string]$Layout) {
    $file = Join-Path $root (".convene-code\userdata\$Layout")
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file)) | Out-Null
    [IO.File]::WriteAllText($file, '{"synthetic":true}')
    $file
}
function Measure-Fixture([string]$File) {
    (& $probe -SourceFile $File -ElectronExecutable $ElectronExecutable) | ConvertFrom-Json
}
try {
    $agy = "providers\antigravity\$('a' * 64)\antigravity-acp"
    $shortFile = New-Fixture "$agy\sessions\session-1\00000001.jsonl"
    $externalSkills = Join-Path $root 'external-skills'
    [IO.Directory]::CreateDirectory($externalSkills) | Out-Null
    $junction = Join-Path $root ".convene-code\userdata\$agy\linked-skills"
    New-Item -ItemType Junction -Path $junction -Target $externalSkills | Out-Null
    $results = [ordered]@{
        agy = (& $probe -SourceFile $shortFile -ElectronExecutable $ElectronExecutable -Junction $junction) | ConvertFrom-Json
        agyLongPath = Measure-Fixture (New-Fixture "$agy\sessions\$('s' * 70)\$('r' * 85)\00000001.jsonl")
        codexShadow = Measure-Fixture (New-Fixture 'providers\codex\example-instance\shadow\sessions\2026\12\12\rollout-example.jsonl')
        sharedDb = Measure-Fixture (New-Fixture 'statev2.sqlite')
    }
    $lockFixture = New-Fixture "$agy\sessions\locked\00000001.jsonl"
    $lock = [IO.File]::Open($lockFixture, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
    try { $results.agySharingLock = Measure-Fixture $lockFixture } finally { $lock.Dispose() }
    $results | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $ReportPath -Encoding UTF8
    $results | ConvertTo-Json -Depth 12
    foreach ($control in @($results.agy, $results.codexShadow, $results.sharedDb)) {
        if (!$control.stages.nativeCopyFileW.ok -or !$control.electron.stages.cpSync.ok) {
            throw 'A normal control file did not copy.'
        }
    }
    $junctionResult = $results.agy.electron.stages.cpSyncJunction
    if (!$junctionResult.ok -or !$junctionResult.result.isLink -or !$junctionResult.result.sameTarget) {
        throw 'The AGY junction was not preserved by recursive copy.'
    }
    if ($results.agySharingLock.stages.nativeCopyFileW.ok -or $results.agySharingLock.electron.stages.copyFileSync.ok) {
        throw 'The controlled sharing lock did not block copying.'
    }
} finally {
    Remove-Item -LiteralPath $root -Recurse -Force
}

[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$SourceFile,
    [string]$ElectronExecutable,
    [string]$Junction
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$source = Get-Item -LiteralPath $SourceFile -Force
if ($source.PSIsContainer) { throw 'Select the single file named in the migration error.' }

if (-not ('C3CopyProbe' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class C3CopyProbe {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
    private static extern bool CopyFileW(string source, string destination, bool failIfExists);

    public static int Copy(string source, string destination) {
        return CopyFileW(source, destination, true) ? 0 : Marshal.GetLastWin32Error();
    }
}
'@
}

# Put the target beside the legacy home when available, as C3 does during migration.
$legacyHome = $source.Directory
while ($null -ne $legacyHome -and $legacyHome.Name -ne '.convene-code') {
    $legacyHome = $legacyHome.Parent
}
$base = if ($null -ne $legacyHome) { $legacyHome.Parent.FullName } else { $source.DirectoryName }
$temp = Join-Path $base ('.c3-copy-probe-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
[IO.Directory]::CreateDirectory($temp) | Out-Null
$destFolder = $temp
if ($null -ne $legacyHome) {
    $relative = $source.DirectoryName.Substring($legacyHome.FullName.Length).TrimStart('\')
    if ($relative) { $destFolder = Join-Path $temp $relative }
}

$report = [ordered]@{
    fileName = $source.Name
    fileLength = $source.Length
    attributes = [string]$source.Attributes
    sourcePathLength = $source.FullName.Length
    targetPathLength = (Join-Path $destFolder $source.Name).Length
    sameVolume = ([IO.Path]::GetPathRoot($source.FullName) -eq [IO.Path]::GetPathRoot($destFolder))
    stages = [ordered]@{}
}

function Invoke-ProbeStage([string]$Name, [scriptblock]$Action) {
    try {
        $observation = & $Action
        $report.stages[$Name] = [ordered]@{ ok = $true; result = $observation }
    } catch {
        $errorDetail = $_.Exception
        while ($null -ne $errorDetail.InnerException) { $errorDetail = $errorDetail.InnerException }
        $report.stages[$Name] = [ordered]@{
            ok = $false
            exception = $errorDetail.GetType().Name
            hresult = '0x' + $errorDetail.HResult.ToString('X8')
        }
    }
}

try {
    Invoke-ProbeStage 'creatingTargetDirectory' {
        [IO.Directory]::CreateDirectory($destFolder) | Out-Null
    }
    Invoke-ProbeStage 'readingSourceBytes' {
        $mode = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
        $stream = [IO.File]::Open($source.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, $mode)
        try {
            $stream.CopyTo([IO.Stream]::Null)
            $stream.Position
        } finally { $stream.Dispose() }
    }
    Invoke-ProbeStage 'writingTargetBytes' {
        $emptyTarget = Join-Path $destFolder 'write-check.bin'
        [IO.File]::WriteAllBytes($emptyTarget, [byte[]]@(67, 51))
        (Get-Item -LiteralPath $emptyTarget).Length
    }
    $nativeTarget = Join-Path $destFolder $source.Name
    $win32 = [C3CopyProbe]::Copy($source.FullName, $nativeTarget)
    $report.stages.nativeCopyFileW = [ordered]@{
        ok = ($win32 -eq 0)
        win32Code = $win32
        win32Message = if ($win32 -eq 0) { $null } else { ([ComponentModel.Win32Exception]::new($win32)).Message }
    }
    if ($ElectronExecutable) {
        $program = Join-Path $temp 'copy-probe.cjs'
        @'
const fs = require("node:fs");
const { basename, join } = require("node:path");
const [source, destFolder, junction] = process.argv.slice(2);
const stages = {};
function inspect(name, doWork) {
  try {
    stages[name] = { ok: true, result: doWork() };
  } catch (error) {
    const { code, errno, syscall } = error;
    stages[name] = { ok: false, code, errno, syscall };
  }
}
inspect("lstat", () => {
  const stat = fs.lstatSync(source);
  return { file: stat.isFile(), socket: stat.isSocket(), symlink: stat.isSymbolicLink() };
});
for (const [name, copy] of [
  ["copyFileSync", fs.copyFileSync],
  ["cpSync", (src, dest) => fs.cpSync(src, dest, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (file) => !fs.lstatSync(file).isSocket(),
  })],
]) {
  inspect(name, () => {
    const parent = join(destFolder, name);
    fs.mkdirSync(parent);
    const destination = join(parent, basename(source));
    copy(source, destination);
    return fs.statSync(destination).size;
  });
}
if (junction) {
  inspect("cpSyncJunction", () => {
    const destination = join(destFolder, "junction-probe");
    fs.cpSync(junction, destination, { recursive: true, verbatimSymlinks: true });
    return {
      isLink: fs.lstatSync(destination).isSymbolicLink(),
      sameTarget: fs.realpathSync(destination) === fs.realpathSync(junction),
    };
  });
}
console.log(JSON.stringify({
  versions: { electron: process.versions.electron, node: process.versions.node, uv: process.versions.uv },
  stages,
}));
'@ | Set-Content -LiteralPath $program -Encoding UTF8
        Invoke-ProbeStage 'startingElectronProbe' {
            $info = [Diagnostics.ProcessStartInfo]::new()
            $info.FileName = $ElectronExecutable
            $info.Arguments = '"' + $program + '" "' + $source.FullName + '" "' + $destFolder + '"'
            if ($Junction) { $info.Arguments += ' "' + $Junction + '"' }
            $info.UseShellExecute = $false
            $info.RedirectStandardOutput = $true
            $info.RedirectStandardError = $true
            $info.EnvironmentVariables['ELECTRON_RUN_AS_NODE'] = '1'
            $process = [Diagnostics.Process]::Start($info)
            try {
                $stdout = $process.StandardOutput.ReadToEndAsync()
                $stderr = $process.StandardError.ReadToEndAsync()
                $process.WaitForExit()
                $report.electron = if ($process.ExitCode -eq 0) {
                    $stdout.GetAwaiter().GetResult() | ConvertFrom-Json
                } else {
                    [ordered]@{ probeExitCode = $process.ExitCode; stderrLength = $stderr.GetAwaiter().GetResult().Length }
                }
                $process.ExitCode
            } finally { $process.Dispose() }
        }
    }
} finally {
    Remove-Item -LiteralPath $temp -Recurse -Force
}
[PSCustomObject]$report | ConvertTo-Json -Depth 9

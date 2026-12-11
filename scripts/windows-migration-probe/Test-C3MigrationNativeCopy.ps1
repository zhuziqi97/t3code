[CmdletBinding()]
param(
    [string]$SourceFile,
    [string]$ProfilePrefix = 'ac0a3',
    [string]$FileName = '00000001.jsonl',
    [string]$LegacyHome
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Run this diagnostic in PowerShell on Windows.' }

if (-not ('C3NativeCopyDiagnostic' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public static class C3NativeCopyDiagnostic {
    private const uint GenericRead = 0x80000000u;
    private const uint GenericWrite = 0x40000000u;
    private const uint ShareReadWriteDelete = 7;
    private const uint CreateNew = 1;
    private const uint OpenExisting = 3;
    private const uint NormalAttribute = 0x80;

    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
    private static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security,
        uint disposition, uint flags, IntPtr templateFile);

    [DllImport("kernel32.dll", ExactSpelling=true, SetLastError=true)]
    private static extern bool ReadFile(SafeFileHandle file, [Out] byte[] buffer, uint length,
        out uint count, IntPtr overlapped);

    [DllImport("kernel32.dll", ExactSpelling=true, SetLastError=true)]
    private static extern bool WriteFile(SafeFileHandle file, byte[] buffer, uint length,
        out uint count, IntPtr overlapped);

    [DllImport("kernel32.dll", ExactSpelling=true, SetLastError=true)]
    private static extern bool FlushFileBuffers(SafeFileHandle file);

    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
    private static extern bool CopyFileW(string source, string destination, bool failIfExists);

    public sealed class Result {
        public string Operation { get; private set; }
        public int Win32Code { get; private set; }
        public long Bytes { get; private set; }
        public bool Ok { get; private set; }

        public Result(string operation, int code, long bytes, bool ok) {
            Operation = operation;
            Win32Code = code;
            Bytes = bytes;
            Ok = ok;
        }
    }

    public static Result Read(string source) {
        using (var file = CreateFileW(source, GenericRead, ShareReadWriteDelete, IntPtr.Zero,
                                     OpenExisting, NormalAttribute, IntPtr.Zero)) {
            if (file.IsInvalid)
                return new Result("CreateFileW(open source)", Marshal.GetLastWin32Error(), 0, false);

            var buffer = new byte[65536];
            long total = 0;
            while (true) {
                uint count;
                if (!ReadFile(file, buffer, (uint)buffer.Length, out count, IntPtr.Zero))
                    return new Result("ReadFile", Marshal.GetLastWin32Error(), total, false);
                if (count == 0)
                    return new Result("ReadFile", 0, total, true);
                total += count;
            }
        }
    }

    public static Result Write(string destination, long length) {
        using (var file = CreateFileW(destination, GenericWrite, 0, IntPtr.Zero,
                                     CreateNew, NormalAttribute, IntPtr.Zero)) {
            if (file.IsInvalid)
                return new Result("CreateFileW(create target)", Marshal.GetLastWin32Error(), 0, false);

            var buffer = new byte[65536];
            long total = 0;
            while (total < length) {
                uint count;
                uint requested = (uint)Math.Min(buffer.Length, length - total);
                if (!WriteFile(file, buffer, requested, out count, IntPtr.Zero))
                    return new Result("WriteFile", Marshal.GetLastWin32Error(), total, false);
                if (count == 0)
                    return new Result("WriteFile(no progress)", 0, total, false);
                total += count;
            }
            if (!FlushFileBuffers(file))
                return new Result("FlushFileBuffers", Marshal.GetLastWin32Error(), total, false);
            return new Result("WriteFile + FlushFileBuffers", 0, total, true);
        }
    }

    public static Result Copy(string source, string destination) {
        if (!CopyFileW(source, destination, true))
            return new Result("CopyFileW", Marshal.GetLastWin32Error(), 0, false);
        return new Result("CopyFileW", 0, 0, true);
    }
}
'@
}

function ConvertTo-ExtendedPath([string]$Path) {
    if ($Path.StartsWith('\\?\')) { return $Path }
    if ($Path.StartsWith('\\')) { return '\\?\UNC\' + $Path.Substring(2) }
    return '\\?\' + $Path
}

function Format-NativeResult($Result) {
    return [ordered]@{
        ok = $Result.Ok
        operation = $Result.Operation
        win32Code = $Result.Win32Code
        win32Message = if ($Result.Win32Code -ne 0) {
            ([ComponentModel.Win32Exception]::new($Result.Win32Code)).Message
        } else { $null }
        bytes = if ($Result.Operation -eq 'CopyFileW') { $null } else { $Result.Bytes }
    }
}

function Invoke-C3NativeCopyProbe([string]$File) {
    $sourcePath = [IO.Path]::GetFullPath($File)
    $sourceDirectory = [IO.DirectoryInfo]::new([IO.Path]::GetDirectoryName($sourcePath))
    $legacy = $sourceDirectory
    while ($null -ne $legacy -and $legacy.Name -ine '.convene-code') { $legacy = $legacy.Parent }
    $base = if ($null -ne $legacy) { $legacy.Parent.FullName } else { $sourceDirectory.FullName }
    $temp = Join-Path $base ('.c3-home-probe-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
    $targetDirectory = $temp
    if ($null -ne $legacy -and $sourceDirectory.FullName.Length -gt $legacy.FullName.Length) {
        $targetDirectory = Join-Path $temp $sourceDirectory.FullName.Substring($legacy.FullName.Length + 1)
    }
    $sourceName = [IO.Path]::GetFileName($sourcePath)
    $copyTarget = Join-Path $targetDirectory $sourceName
    $writeTarget = Join-Path $targetDirectory 'write-probe.bin'

    $metadata = $null
    $metadataHResult = $null
    try {
        $metadata = Get-Item -LiteralPath $sourcePath -Force
    } catch {
        $metadataHResult = '0x' + $_.Exception.HResult.ToString('X8')
    }
    if ($null -ne $metadata -and $metadata.PSIsContainer) { throw 'Select the file named in the migration error.' }

    $report = [ordered]@{
        fileName = $sourceName
        sourcePathLength = $sourcePath.Length
        targetPathLength = $copyTarget.Length
        targetBesideLegacyHome = ($null -ne $legacy)
        sourceAttributes = if ($null -ne $metadata) { [string]$metadata.Attributes } else { $null }
        sourceLength = if ($null -ne $metadata) { $metadata.Length } else { $null }
        sourceMetadataHResult = $metadataHResult
        stages = [ordered]@{}
    }
    $sourceNative = ConvertTo-ExtendedPath $sourcePath
    $readResult = [C3NativeCopyDiagnostic]::Read($sourceNative)
    $report.stages.sourceRead = Format-NativeResult $readResult

    $writeLength = if ($readResult.Ok) {
        [Math]::Max(1L, $readResult.Bytes)
    } elseif ($null -ne $metadata) {
        [Math]::Max(1L, $metadata.Length)
    } else { 4096L }
    $ownsTemp = $false
    try {
        [IO.Directory]::CreateDirectory($temp) | Out-Null
        $ownsTemp = $true
        [IO.Directory]::CreateDirectory((ConvertTo-ExtendedPath $targetDirectory)) | Out-Null
        $report.stages.targetDirectory = [ordered]@{ ok = $true }
    } catch {
        $cause = $_.Exception
        while ($null -ne $cause.InnerException) { $cause = $cause.InnerException }
        $report.stages.targetDirectory = [ordered]@{ ok = $false; hresult = ('0x' + $cause.HResult.ToString('X8')) }
    }

    try {
        $report.stages.targetWrite = Format-NativeResult ([C3NativeCopyDiagnostic]::Write((ConvertTo-ExtendedPath $writeTarget), $writeLength))
        $report.stages.targetWrite.requestedBytes = $writeLength
        if ($ownsTemp) {
            # Free the test file before the native copy so the probes do not compete for space.
            try {
                [IO.File]::Delete((ConvertTo-ExtendedPath $writeTarget))
            } catch {
                $report.stages.freeWriteTarget = [ordered]@{ ok = $false; hresult = ('0x' + $_.Exception.HResult.ToString('X8')) }
            }
        }
        $report.stages.nativeCopy = Format-NativeResult ([C3NativeCopyDiagnostic]::Copy($sourceNative, (ConvertTo-ExtendedPath $copyTarget)))
        if ($sourcePath.Length -ge 260 -or $copyTarget.Length -ge 260) {
            $plainTarget = Join-Path $targetDirectory 'native-plain-copy.bin'
            if ($report.stages.nativeCopy.ok) {
                try {
                    [IO.File]::Delete((ConvertTo-ExtendedPath $copyTarget))
                } catch {
                    $report.stages.freeFirstCopy = [ordered]@{ ok = $false; hresult = ('0x' + $_.Exception.HResult.ToString('X8')) }
                }
            }
            $report.stages.nativeCopyPlainPath = Format-NativeResult ([C3NativeCopyDiagnostic]::Copy($sourcePath, $plainTarget))
        }
    } finally {
        if ($ownsTemp) {
            try {
                Remove-Item -LiteralPath $temp -Recurse -Force
                $report.cleanup = [ordered]@{ ok = $true }
            } catch {
                $report.cleanup = [ordered]@{ ok = $false; tempDirectoryName = [IO.Path]::GetFileName($temp) }
            }
        }
    }

    return $report
}

function Find-AgyDiagnosticFiles([string]$HomePath, [string]$Prefix, [string]$LeafName) {
    $providerRoot = Join-Path $HomePath 'userdata\providers\antigravity'
    $directories = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
    $files = [Collections.Generic.List[string]]::new()
    $scanErrors = @()
    $skippedLinks = 0
    $profiles = @(Get-ChildItem -LiteralPath $providerRoot -Force -Directory -ErrorAction SilentlyContinue -ErrorVariable +scanErrors |
        Where-Object {
            $_.Name.StartsWith($Prefix, [StringComparison]::OrdinalIgnoreCase)
        })
    foreach ($profile in $profiles) {
        if ($profile.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            $skippedLinks++
        } else {
            $directories.Push($profile)
        }
    }
    while ($directories.Count -gt 0) {
        $directory = $directories.Pop()
        foreach ($item in Get-ChildItem -LiteralPath $directory.FullName -Force -ErrorAction SilentlyContinue -ErrorVariable +scanErrors) {
            if ($item.PSIsContainer) {
                if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                    $skippedLinks++
                } else {
                    $directories.Push($item)
                }
            } elseif ($item.Name -ieq $LeafName) {
                $files.Add($item.FullName)
            }
        }
    }
    return [PSCustomObject]@{
        profiles = $profiles.Count
        files = @($files | Sort-Object)
        skippedDirectoryLinks = $skippedLinks
        scanErrorCount = $scanErrors.Count
    }
}

if ($PSBoundParameters.ContainsKey('SourceFile')) {
    [PSCustomObject](Invoke-C3NativeCopyProbe -File $SourceFile) | ConvertTo-Json -Depth 8
    return
}
if (!$LegacyHome) { $LegacyHome = Join-Path $env:USERPROFILE '.convene-code' }
$search = Find-AgyDiagnosticFiles -HomePath $LegacyHome -Prefix $ProfilePrefix -LeafName $FileName
$number = 0
$reports = foreach ($file in $search.files) {
    $number++
    try {
        $result = Invoke-C3NativeCopyProbe -File $file
        $result.candidateNumber = $number
        [PSCustomObject]$result
    } catch {
        [PSCustomObject]@{
            candidateNumber = $number
            diagnosticHResult = '0x' + $_.Exception.HResult.ToString('X8')
        }
    }
}
[PSCustomObject]@{
    search = [ordered]@{
        profilePrefix = $ProfilePrefix
        fileName = $FileName
        matchedProfiles = $search.profiles
        matchedFiles = $search.files.Count
        skippedDirectoryLinks = $search.skippedDirectoryLinks
        scanErrorCount = $search.scanErrorCount
    }
    candidates = @($reports)
} | ConvertTo-Json -Depth 9

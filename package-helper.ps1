param(
    [Parameter(Mandatory)] [string]$Directory,
    [Parameter(Mandatory)] [string]$OutDir,
    [Parameter(Mandatory)] [string]$Upstream,
    [string]$PatchPath = (Join-Path $PSScriptRoot 'system-text-json-11.0.1.patch')
)
$ErrorActionPreference = 'Stop'

$expected = 'bb6cdc38265d7e445b9ae6e18ff025cc918a9b87'
$source = git -C $Upstream rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $source -ne $expected) { throw 'Unexpected DSH checkout' }
$observed = [IO.Path]::GetTempFileName()
try {
    git -C $Upstream diff --no-ext-diff --no-color --no-renames --full-index --src-prefix=a/ --dst-prefix=b/ --unified=3 --binary "--output=$observed" HEAD
    if ($LASTEXITCODE -ne 0 -or [IO.File]::ReadAllText($observed).Replace("`r`n", "`n") -cne [IO.File]::ReadAllText($PatchPath).Replace("`r`n", "`n")) {
        throw 'The upstream checkout differs from the approved dependency patch'
    }
} finally { Remove-Item -LiteralPath $observed }

$root = (Resolve-Path -LiteralPath $Directory).Path
$exe = 'dsh-cua-windows.exe'
$binary = [IO.File]::ReadAllBytes((Join-Path $root $exe))
if ($binary.Length -lt 64 -or [BitConverter]::ToUInt16($binary, 0) -ne 0x5a4d) { throw 'Missing PE header' }
$pe = [BitConverter]::ToInt32($binary, 0x3c)
if ($pe -lt 64 -or $pe -gt ($binary.Length - 6) -or [BitConverter]::ToUInt32($binary, $pe) -ne 0x4550 `
    -or [BitConverter]::ToUInt16($binary, $pe + 4) -ne 0xaa64) { throw 'The helper is not an ARM64 PE' }

$manifestPath = Join-Path $root 'cua-helper.json'
$files = [ordered]@{}
foreach ($file in Get-ChildItem -LiteralPath $root -Recurse -File | Sort-Object FullName) {
    $relative = $file.FullName.Substring($root.Length + 1).Replace('\', '/')
    if ($relative -eq 'cua-helper.json') { continue }
    if ($file.Extension -eq '.pdb' -or $file.Name -in @('coreclr.dll', 'hostfxr.dll', 'hostpolicy.dll', 'System.Private.CoreLib.dll', 'clrjit.dll', 'dsh-cua-windows.log')) {
        throw "Unexpected file in helper payload: $relative"
    }
    $files[$relative] = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
}
$manifest = [ordered]@{
    schemaVersion = 1
    platform = 'windows'
    architecture = 'arm64'
    runtime = 'Microsoft .NET Framework 4.8.1'
    version = '0.3.0-rc.1'
    source = "deepseek-ai/deepseek-harness@$source"
    executable = $exe
    sha256 = $files[$exe]
    files = $files
}
New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
$zip = Join-Path $OutDir 'cua-helper-win-arm64-framework.zip'
[IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 8), [Text.UTF8Encoding]::new($false))
Compress-Archive -Path "$root\*" -DestinationPath $zip -CompressionLevel Optimal
$archiveHash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
$manifestHash = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash.ToLowerInvariant()
"$archiveHash  $([IO.Path]::GetFileName($zip))" | Set-Content -LiteralPath "$zip.sha256" -Encoding ascii
$summary = "Archive SHA-256: $archiveHash", "Manifest SHA-256: $manifestHash", "Archive bytes: $((Get-Item -LiteralPath $zip).Length)"
$summary
if ($env:GITHUB_STEP_SUMMARY) { $summary >> $env:GITHUB_STEP_SUMMARY }

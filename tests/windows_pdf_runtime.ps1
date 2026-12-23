# Run with Windows PowerShell against an administrative MSI extraction.
# Never launch the desktop or open the user's actual profile.
param(
    [Parameter(Mandatory)][string]$Desktop,
    [Parameter(Mandatory)][string]$Work
)
$ErrorActionPreference = 'Stop'
$launcher = (Resolve-Path -LiteralPath (Join-Path $Desktop 'FamilyMediaLibrary.exe')).Path
$archive = (Resolve-Path -LiteralPath (Join-Path $Desktop 'Host/pdf-runtime.zip')).Path
$base = (Resolve-Path -LiteralPath $Work).Path
$root = Join-Path $base ([Guid]::NewGuid().ToString('N'))
$runtime = Join-Path $root 'Runtime'
$legacy = Join-Path $runtime 'pdf-previous'
[IO.Directory]::CreateDirectory($legacy) | Out-Null
$assembly = [Reflection.Assembly]::LoadFrom($launcher)
$method = $assembly.GetType('LocalServer', $true).GetMethod('PdfRuntime', [Reflection.BindingFlags]'NonPublic,Static')
if (!$method) { throw 'Missing PDF runtime entry point' }
function Expand-TestRuntime([string]$source) {
    $method.Invoke($null, [object[]]@($runtime.PSObject.BaseObject, $source.PSObject.BaseObject))
}
$first = Expand-TestRuntime $archive
if ($first -ne (Join-Path $runtime ('pdf-sha256-' + (Get-FileHash -LiteralPath $archive).Hash))) {
    throw 'Unexpected PDF package identity'
}
$entry = Join-Path $first 'extract.mjs'
$original = (Get-FileHash -LiteralPath $entry).Hash
$other = Join-Path $root 'other-release.zip'
Copy-Item -LiteralPath $archive -Destination $other
if ((Expand-TestRuntime $other) -ne $first) { throw 'A matching package was unpacked again' }
$fixture = Join-Path $root 'fixture'
[IO.Directory]::CreateDirectory($fixture) | Out-Null
[IO.File]::WriteAllText((Join-Path $fixture 'extract.mjs'), 'export default 1;')
$changed = Join-Path $root 'changed.zip'
[IO.Compression.ZipFile]::CreateFromDirectory($fixture, $changed)
$second = Expand-TestRuntime $changed
if ($first -eq $second -or [IO.File]::ReadAllText((Join-Path $second 'extract.mjs')) -ne 'export default 1;') {
    throw 'Changed package incorrectly reused old files'
}
if ((Expand-TestRuntime $other) -ne $first -or (Get-FileHash -LiteralPath $entry).Hash -ne $original -or
    !(Test-Path -LiteralPath $legacy) -or @(Get-ChildItem -LiteralPath $runtime -Directory).Count -ne 3) {
    throw 'Earlier runtime not preserved or unexpected copy left behind'
}
Write-Output 'PASS desktop launcher reused identical PDF payload, isolated changes and retained older versions'

param(
    [string]$ToolCache = (Join-Path $PSScriptRoot '../../.runtime/windows-tools'),
    [string]$OutDir = (Join-Path $PSScriptRoot '../../.runtime/releases/0.255.106'),
    [string]$CargoTargetDir = (Join-Path $PSScriptRoot '../../.runtime/win-native-target')
)
$ErrorActionPreference = 'Stop'
$ToolCache = [IO.Path]::GetFullPath($ToolCache)
$OutDir = [IO.Path]::GetFullPath($OutDir)
$payload = Join-Path $ToolCache 'desktop-payload'
foreach ($dir in @($ToolCache, $OutDir, $payload)) {
    [IO.Directory]::CreateDirectory($dir) | Out-Null
}
function Expand-Verified($name, $uri, $hash) {
    $archive = Join-Path $ToolCache ($name + '.zip')
    if (!(Test-Path -LiteralPath $archive -PathType Leaf)) {
        Invoke-WebRequest $uri -OutFile $archive
    }
    if ((Get-FileHash -LiteralPath $archive).Hash -ne $hash) { throw ("Incorrect archive digest: " + $name) }
    $destination = Join-Path $ToolCache ($name + '-sdk')
    Expand-Archive -LiteralPath $archive -DestinationPath $destination -Force
    return $destination
}
$web = Expand-Verified 'webview' 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4370.26/microsoft.web.webview2.1.0.4370.26.nupkg' '1c0dacac84b70109b3fd42f90c53a0ba942abc3a87590d7a4e0ccd86e4a06cf4'
$wix = Expand-Verified 'wix-verified' 'https://github.com/wixtoolset/wix3/releases/download/wix3141rtm/wix314-binaries.zip' '6ac824e1642d6f7277d0ed7ea09411a508f6116ba6fae0aa5f2c7daa2ff43d31'
$core = 'Microsoft.Web.WebView2.Core.dll'
$forms = 'Microsoft.Web.WebView2.WinForms.dll'
foreach ($assembly in @($core, $forms)) { Copy-Item -LiteralPath (Join-Path $web "lib/net462/$assembly") -Destination $payload }
Copy-Item -LiteralPath (Join-Path $web 'runtimes/win-x64/native/WebView2Loader.dll') -Destination $payload
Copy-Item -LiteralPath (Join-Path $web 'LICENSE.txt') -Destination (Join-Path $payload 'WebView2-LICENSE.txt')
$csc = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$app = Join-Path $payload 'FamilyMediaLibrary.exe'
$native = Join-Path $payload 'Host'
[IO.Directory]::CreateDirectory($native) | Out-Null
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$env:CARGO_TARGET_DIR = [IO.Path]::GetFullPath($CargoTargetDir)
$env:CARGO_ENCODED_RUSTFLAGS = ('--remap-path-prefix='+$repo+'=/src'+[char]31+'--remap-path-prefix='+$env:USERPROFILE+'=/build-user'+[char]31+'--remap-path-prefix='+$env:CARGO_TARGET_DIR+'=/cargo-target'+[char]31+'-Ctarget-feature=+crt-static')
Push-Location $repo
try {
    cargo build --release --locked -p reader-rs-server
    if ($LASTEXITCODE) { throw 'Native Rust server build failed' }
    foreach ($exe in 'reader-rs-server.exe','reader-music-inspect.exe') {
        Copy-Item (Join-Path $env:CARGO_TARGET_DIR "release/$exe") $native
    }
    $node = (Get-Command node.exe).Source
    if ((Get-FileHash $node).Hash -ne 'D14BA95CDCE1EF7DC9AD3AC74949CA5DB38B27378EE30F30A23CF26F9E875A11') { throw 'Use the official x64 Node.js 24.13.0 binary' }
    Copy-Item $node (Join-Path $native 'node.exe')
    $license = Join-Path $ToolCache 'node-license-24.13.0.txt'
    if (!(Test-Path -LiteralPath $license)) { Invoke-WebRequest 'https://raw.githubusercontent.com/nodejs/node/v24.13.0/LICENSE' -OutFile $license }
    if ((Get-FileHash $license).Hash -ne '537308465103A306D0E3EECF42632B4FF1B48AAAEC044E9FC10A78C81FD00B34') { throw 'Node.js license digest differs' }
    Copy-Item $license (Join-Path $native 'Node-LICENSE.txt')
    Copy-Item THIRD_PARTY_NOTICES.md $native
    # Only the build machine needs WSL. The installed helpers are native win64.
    $sdk = $env:FAMILY_MEDIA_SDK
    if (!$sdk) { $sdk = '~/.cache/family-media/ffmpeg-5.1.11' }
    $dest = & wsl.exe -d Ubuntu-24.04 -- wslpath -a ($native -replace '\\','/')
    if ($LASTEXITCODE -or !$dest) { throw 'WSL could not resolve the media payload directory' }
    & wsl.exe -d Ubuntu-24.04 -- bash apps/windows/media/build.sh $sdk $dest $env:FAMILY_MINGW_ROOT
    if ($LASTEXITCODE) { throw 'Native video helper build failed' }
    python (Join-Path $PSScriptRoot 'bundle_pdf.py') (Join-Path $native 'pdf-runtime.zip')
    if ($LASTEXITCODE) { throw 'PDF runtime packaging failed' }
} finally { Pop-Location }
& $csc /nologo /target:winexe /platform:x64 /codepage:65001 /optimize+ "/out:$app" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Xml.Linq.dll /reference:System.Web.Extensions.dll /reference:System.IO.Compression.FileSystem.dll "/reference:$payload\$core" "/reference:$payload\$forms" (Join-Path $PSScriptRoot 'LibraryWindow.cs') (Join-Path $PSScriptRoot 'LocalServer.cs')
if ($LASTEXITCODE) { throw 'Desktop compilation failed' }
$obj = Join-Path $ToolCache 'family-desktop.wixobj'
& (Join-Path $wix 'candle.exe') -nologo "-dPayload=$payload" -out $obj (Join-Path $PSScriptRoot 'installer.wxs')
if ($LASTEXITCODE) { throw 'Installer compilation failed' }
$msi = Join-Path $OutDir 'FamilyMediaLibrary-0.255.106-windows-x64.msi'
& (Join-Path $wix 'light.exe') -nologo -spdb -out $msi $obj
if ($LASTEXITCODE) { throw 'MSI linking failed' }
Get-FileHash -LiteralPath $msi

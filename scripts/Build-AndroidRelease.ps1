<#
.SYNOPSIS
Builds the signed Android App Bundle for Google Play.

.DESCRIPTION
Prepares the generated Gradle project, asks for the upload key's password, and
copies the signed bundle to artifacts\android. The password is never written to
disk.

.PARAMETER TestBuild
Builds APKs signed with Android's shared debug key instead, for trying the
release build on a device. Google Play rejects these.
#>
[CmdletBinding()]
param(
    [string]$Keystore = (Join-Path $env:USERPROFILE ".android-keys\pocket-player-upload.jks"),
    [string]$KeyAlias = "upload",
    [switch]$TestBuild
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repositoryRoot = Split-Path -Parent $PSScriptRoot
$androidRoot = Join-Path $repositoryRoot "src-tauri\gen\android"
$app = Join-Path $androidRoot "app"
$utf8 = New-Object System.Text.UTF8Encoding $false

if (-not $env:JAVA_HOME) {
    $jdk = Get-ChildItem (Join-Path $env:USERPROFILE ".jdks") -Directory -Filter "jbr-21*" -ErrorAction SilentlyContinue |
        Sort-Object Name -Descending | Select-Object -First 1
    if (-not $jdk) { throw "Set JAVA_HOME to a JDK 17 or 21. See DEVELOPMENT.md." }
    $env:JAVA_HOME = $jdk.FullName
}
if (-not $env:ANDROID_HOME) { $env:ANDROID_HOME = Join-Path $env:LOCALAPPDATA "Android\Sdk" }
if (-not $env:NDK_HOME) {
    $ndk = Get-ChildItem (Join-Path $env:ANDROID_HOME "ndk") -Directory -Filter "30.*" | Select-Object -Last 1
    if (-not $ndk) { throw "Install Android NDK 30. See DEVELOPMENT.md." }
    $env:NDK_HOME = $ndk.FullName
}

if ($TestBuild) {
    $Keystore = Join-Path $env:USERPROFILE ".android\debug.keystore"
    $KeyAlias = "androiddebugkey"
}
if (-not (Test-Path -LiteralPath $Keystore -PathType Leaf)) {
    throw "No signing key at $Keystore. Create it first: see 'Releasing on Google Play' in DEVELOPMENT.md."
}
if (-not (Test-Path -LiteralPath $app -PathType Container)) {
    throw "The Android project is missing. Run 'npx tauri android init --ci' first."
}

# Reapplied on every run, because `tauri android init` replaces these files.
$gradle = Join-Path $app "build.gradle.kts"
$text = [IO.File]::ReadAllText($gradle)
if (-not $text.Contains("android-release-signing.gradle")) {
    $text = $text.TrimEnd() + "`n`napply(from = `"../../../android-release-signing.gradle`")`n"
    [IO.File]::WriteAllText($gradle, $text, $utf8)
}

# Tauri's template also declares an Android TV app, which Pocket Player is not.
$manifest = Join-Path $app "src\main\AndroidManifest.xml"
$text = [IO.File]::ReadAllText($manifest)
$text = $text -replace '(?m)^.*(AndroidTV support|LEANBACK_LAUNCHER|android\.software\.leanback).*\r?\n', ''
if ($text -match '(?i)leanback') { throw "Could not remove the Android TV entries from $manifest." }
[IO.File]::WriteAllText($manifest, $text, $utf8)

Push-Location $repositoryRoot
try {
    $env:POCKET_PLAYER_KEYSTORE = $Keystore
    $env:POCKET_PLAYER_KEY_ALIAS = $KeyAlias
    if ($TestBuild) {
        $env:POCKET_PLAYER_KEYSTORE_PASSWORD = "android"
    } else {
        $secret = Read-Host "Password for $Keystore" -AsSecureString
        $env:POCKET_PLAYER_KEYSTORE_PASSWORD = (New-Object Net.NetworkCredential("", $secret)).Password
        # Fail now rather than after a long build.
        & (Join-Path $env:JAVA_HOME "bin\keytool.exe") -list -keystore $Keystore -alias $KeyAlias `
            -storepass:env POCKET_PLAYER_KEYSTORE_PASSWORD | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "That password or key alias does not open $Keystore." }
    }

    $kind = if ($TestBuild) { "--apk" } else { "--aab" }
    & npx.cmd tauri android build --target aarch64 x86_64 $kind
    if ($LASTEXITCODE -ne 0) { throw "The Android build failed." }
} finally {
    Remove-Item Env:POCKET_PLAYER_KEYSTORE, Env:POCKET_PLAYER_KEY_ALIAS, Env:POCKET_PLAYER_KEYSTORE_PASSWORD -ErrorAction SilentlyContinue
    Pop-Location
}

$version = (Get-Content (Join-Path $repositoryRoot "src-tauri\tauri.conf.json") -Raw | ConvertFrom-Json).version
$output = Join-Path $repositoryRoot "artifacts\android"
New-Item -ItemType Directory -Force -Path $output | Out-Null
if ($TestBuild) {
    $built = Join-Path $app "build\outputs\apk\universal\release\app-universal-release.apk"
    $target = Join-Path $output "pocket-player-$version-test.apk"
} else {
    $built = Join-Path $app "build\outputs\bundle\universalRelease\app-universal-release.aab"
    $target = Join-Path $output "pocket-player-$version.aab"
}
Copy-Item -LiteralPath $built -Destination $target -Force
Write-Host "Built $target"

# One-line Windows PowerShell installer for Pi Studio Desktop.
# Usage: irm https://raw.githubusercontent.com/LovelyYuumi/pi-web/main/install-desktop.ps1 | iex
$ErrorActionPreference = "Stop"

$Repo = if ($env:PI_WEB_REPO) { $env:PI_WEB_REPO } else { "LovelyYuumi/pi-web" }
$RequestedVersion = if ($env:PI_STUDIO_VERSION) { $env:PI_STUDIO_VERSION.Trim() } else { "" }

function Write-Step([string]$Message) {
  Write-Host "==> $Message" -ForegroundColor Cyan
}

function Resolve-ReleaseTag {
  if ($RequestedVersion) {
    return $(if ($RequestedVersion.StartsWith("v")) { $RequestedVersion } else { "v$RequestedVersion" })
  }
  $headers = @{ "Accept" = "application/vnd.github+json"; "User-Agent" = "pi-studio-desktop-installer" }
  if ($env:GITHUB_TOKEN) {
    $headers["Authorization"] = "Bearer $($env:GITHUB_TOKEN)"
  }
  $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers $headers -TimeoutSec 20
  if (-not $release.tag_name) {
    throw "Could not determine the latest Pi Studio release tag."
  }
  return [string]$release.tag_name
}

$Tag = Resolve-ReleaseTag
$Version = $Tag.TrimStart("v")
$AssetName = "Pi-Studio-$Version-x64-setup.exe"
$BaseUrl = "https://github.com/$Repo/releases/download/$Tag"
$InstallerUrl = "$BaseUrl/$AssetName"
$SumsUrl = "$BaseUrl/SHA256SUMS"

$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("pi-studio-desktop-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null

try {
  $InstallerPath = Join-Path $TempDir $AssetName
  $SumsPath = Join-Path $TempDir "SHA256SUMS"

  Write-Step "Downloading Pi Studio Desktop $Tag ($AssetName)..."
  Invoke-WebRequest -Uri $InstallerUrl -OutFile $InstallerPath -UseBasicParsing

  Write-Step "Verifying SHA-256 checksum..."
  Invoke-WebRequest -Uri $SumsUrl -OutFile $SumsPath -UseBasicParsing
  $ExpectedHash = $null
  foreach ($line in Get-Content -Path $SumsPath) {
    if ($line -match '^\s*([0-9a-fA-F]{64})\s+\*?(.+?)\s*$') {
      if ($Matches[2] -eq $AssetName) {
        $ExpectedHash = $Matches[1].ToLowerInvariant()
        break
      }
    }
  }
  if (-not $ExpectedHash) {
    throw "SHA256SUMS does not contain an entry for $AssetName."
  }
  $ActualHash = (Get-FileHash -Path $InstallerPath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($ActualHash -ne $ExpectedHash) {
    throw "SHA-256 verification failed for $AssetName (expected $ExpectedHash, got $ActualHash)."
  }
  Write-Step "SHA-256 verified."

  # Clear Mark-of-the-Web before launching the verified official installer.
  Unblock-File -Path $InstallerPath -ErrorAction SilentlyContinue

  Write-Step "Launching Pi Studio installer..."
  $proc = Start-Process -FilePath $InstallerPath -PassThru -Wait
  if ($proc.ExitCode -ne 0) {
    throw "Installer exited with code $($proc.ExitCode)."
  }

  Write-Host ""
  Write-Host "Pi Studio Desktop $Tag is installed!" -ForegroundColor Green
  Write-Host "  - Open from Start Menu: Pi Studio"
  Write-Host "  - Open a project folder from terminal: piw --app"
  Write-Host "  - Browser mode remains available anytime via: piw"
} finally {
  Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue
}

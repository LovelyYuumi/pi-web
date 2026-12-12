#requires -Version 5.1
<#
  Pi Studio installer for Windows (PowerShell 5.1+ / 7+).
    irm https://raw.githubusercontent.com/LovelyYuumi/pi-web/main/install.ps1 | iex
  Optional environment variables: PI_WEB_REPO, PI_WEB_REF, PI_WEB_VERSION, PI_WEB_FORCE_SOURCE, PI_WEB_STATE_DIR.
#>
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Info($Message) { Write-Host "==> $Message" -ForegroundColor Cyan }
function Warn($Message) { Write-Host "[!] $Message" -ForegroundColor Yellow }
function Fail($Message) { Write-Host "[x] $Message" -ForegroundColor Red; throw $Message }

function Get-PiStudioArchive($Uri, $Destination) {
    for ($Attempt = 1; $Attempt -le 3; $Attempt++) {
        try {
            Invoke-WebRequest -Uri $Uri -OutFile $Destination -UseBasicParsing -TimeoutSec 180
            return
        } catch {
            if ($Attempt -eq 3) { throw }
            Start-Sleep -Seconds $Attempt
        }
    }
}

$Repo = if ($env:PI_WEB_REPO) { $env:PI_WEB_REPO } else { 'LovelyYuumi/pi-web' }
$Ref = if ($env:PI_WEB_REF) { $env:PI_WEB_REF } else { 'main' }
$ReleaseTag = if ($env:PI_WEB_VERSION) { 'v' + $env:PI_WEB_VERSION.TrimStart('v') } else { '' }
$ForceSource = $env:PI_WEB_FORCE_SOURCE -eq '1'

# TLS 1.2 is not the default on Windows PowerShell 5.1.
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }

foreach ($Tool in 'node', 'npm') {
    if (-not (Get-Command $Tool -ErrorAction SilentlyContinue)) {
        Fail "Missing '$Tool'. Please install Node.js >= 20.11.0 (https://nodejs.org/) and re-run."
    }
}

# Prefer the native shim over npm.ps1 on machines with restricted script execution.
$NpmCommand = (Get-Command npm -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1)
if (-not $NpmCommand) { Fail "Cannot find npm.cmd or npm.exe on PATH. Repair the Node.js installation and try again." }
$NpmCommand = $NpmCommand.Source
function Test-InstallDirectory([string]$Folder) {
    if (-not $Folder -or -not [IO.Path]::IsPathRooted($Folder)) { return $false }
    try {
        $Parent = [IO.DirectoryInfo]::new($Folder)
        while ($Parent -and -not $Parent.Exists) {
            if ([IO.File]::Exists($Parent.FullName)) { return $false }
            $Parent = $Parent.Parent
        }
        if (-not $Parent) { return $false }
        $Probe = Join-Path $Parent.FullName (".pi-write-" + [Guid]::NewGuid().ToString("N"))
        [IO.Directory]::CreateDirectory($Probe) | Out-Null
        [IO.Directory]::Delete($Probe)
        return $true
    } catch { return $false }
}

$NodeVersion = (& node -p 'process.versions.node').Trim()
$NodeOk = (& node -e "const [a,b]=process.versions.node.split('.').map(Number);process.stdout.write(a>20||(a===20&&b>=11)?'1':'0')").Trim()
if ($NodeOk -ne '1') { Fail "Node.js v$NodeVersion detected, but Pi Studio requires Node.js >= 20.11.0." }
Info "Node.js v$NodeVersion detected."

$TmpDir = Join-Path ([IO.Path]::GetTempPath()) ("pi-studio-install-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $TmpDir | Out-Null

$OriginalNpmPrefix = $env:npm_config_prefix
$OriginalNpmCache = $env:npm_config_cache
$UserInstall = $null
try {
    $NpmCache = (& $NpmCommand config get cache | Select-Object -Last 1)
    if ($NpmCache -and -not (Test-InstallDirectory (Join-Path $NpmCache '_cacache'))) {
        $env:npm_config_cache = Join-Path $TmpDir 'npm-cache'
        Warn 'Using a private temporary cache because the npm cache is not writable.'
    }
    $GlobalRoot = (& $NpmCommand root -g | Select-Object -Last 1)
    $GlobalBin = (& $NpmCommand prefix -g | Select-Object -Last 1)
    if (-not (Test-InstallDirectory $GlobalRoot) -or -not (Test-InstallDirectory $GlobalBin)) {
        $UserInstall = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Pi Studio\npm' } else { Join-Path $HOME '.pi\studio\npm' }
        if (-not (Test-InstallDirectory (Join-Path $UserInstall 'node_modules'))) {
            Fail "Cannot write to the global npm directory or $UserInstall. Check your user folder permissions."
        }
        $env:npm_config_prefix = $UserInstall
        Warn "The global npm directory is not writable. Installing under $UserInstall for this user."
    }
    $TarballPath = ''
    if (-not $ForceSource -and ($ReleaseTag -or $Ref -eq 'main')) {
        $ApiUrl = if ($ReleaseTag) { "https://api.github.com/repos/$Repo/releases/tags/$ReleaseTag" } else { "https://api.github.com/repos/$Repo/releases/latest" }
        $ApiHeaders = @{ 'User-Agent' = 'pi-web-installer' }
        $GhToken = if ($env:GITHUB_TOKEN) { $env:GITHUB_TOKEN.Trim() } elseif ($env:GH_TOKEN) { $env:GH_TOKEN.Trim() } else { '' }
        if ($GhToken) {
            $ApiHeaders['Authorization'] = "Bearer $GhToken"
        }

        $TarballUrl = ''
        try {
            $Release = Invoke-RestMethod -Uri $ApiUrl -Headers $ApiHeaders -TimeoutSec 15
            $Asset = $Release.assets | Where-Object { $_.name -match '^pi-web-.*\.tgz$' } | Select-Object -First 1
            if ($Asset -and $Asset.browser_download_url) {
                $TarballUrl = $Asset.browser_download_url
            }
        } catch {
            $TarballUrl = ''
        }

        if (-not $TarballUrl) {
            if ($ReleaseTag) {
                $TarballUrl = "https://github.com/$Repo/releases/download/$ReleaseTag/pi-web-$($ReleaseTag.TrimStart('v')).tgz"
            } else {
                try {
                    $Req = [System.Net.HttpWebRequest]::Create("https://github.com/$Repo/releases/latest")
                    $Req.Method = 'HEAD'
                    $Req.AllowAutoRedirect = $false
                    $Req.UserAgent = 'pi-web-installer'
                    $Req.Timeout = 15000
                    $Resp = $Req.GetResponse()
                    try {
                        $Loc = $Resp.Headers['Location']
                        if ($Loc -and $Loc -match '/releases/tag/([^/?#]+)$') {
                            $FallbackTag = $Matches[1]
                            $FallbackVer = $FallbackTag.TrimStart('v')
                            if ($FallbackVer) {
                                $TarballUrl = "https://github.com/$Repo/releases/download/$FallbackTag/pi-web-$FallbackVer.tgz"
                            }
                        }
                    } finally {
                        if ($Resp) { $Resp.Close() }
                    }
                } catch {
                    $TarballUrl = ''
                }
            }
        }

        if ($TarballUrl) {
            try {
                $TarballPath = Join-Path $TmpDir 'pi-web.tgz'
                Info "Downloading release package from $TarballUrl..."
                Get-PiStudioArchive $TarballUrl $TarballPath
            } catch {
                Warn "Could not download the release package ($($_.Exception.Message)). Falling back to a source build."
                $TarballPath = ''
            }
        } else {
            Warn 'Could not resolve the latest release metadata. Falling back to a source build.'
        }
    }

    if ($TarballPath -and -not $ReleaseTag -and (Get-Command tar -ErrorAction SilentlyContinue)) {
        # The latest release must already ship the piw command; otherwise build from source.
        $HasPiw = & tar -xOzf $TarballPath package/package.json | & node -e "try{const p=JSON.parse(require('node:fs').readFileSync(0,'utf8'));process.exitCode=typeof p.bin?.piw==='string'?0:1}catch{process.exitCode=1}"
        if ($LASTEXITCODE -ne 0) {
            Info 'Building from source to install the piw command.'
            $TarballPath = ''
        }
    }

    if ($TarballPath) {
        Info 'Installing Pi Studio globally via npm...'
        & $NpmCommand install -g $TarballPath --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { Fail 'npm install failed.' }
    } else {
        $SrcUrl = if ($ReleaseTag) { "https://github.com/$Repo/archive/refs/tags/$ReleaseTag.zip" } else { "https://github.com/$Repo/archive/refs/heads/$Ref.zip" }
        $SrcArchive = Join-Path $TmpDir 'source.zip'
        $SrcExtract = Join-Path $TmpDir 'src'
        $Label = if ($ReleaseTag) { $ReleaseTag } else { $Ref }
        Info "Building Pi Studio from source ($Repo@$Label)..."
        Get-PiStudioArchive $SrcUrl $SrcArchive
        Expand-Archive -LiteralPath $SrcArchive -DestinationPath $SrcExtract -Force
        $Root = Get-ChildItem -LiteralPath $SrcExtract -Directory | Select-Object -First 1
        Push-Location $Root.FullName
        try {
            Info 'Installing build dependencies & compiling...'
            & $NpmCommand ci --no-audit --no-fund
            if ($LASTEXITCODE -ne 0) { Fail 'npm ci failed.' }
            & $NpmCommand run build
            if ($LASTEXITCODE -ne 0) { Fail 'npm run build failed.' }
            $PkgFile = (& $NpmCommand pack --silent | Select-Object -Last 1).Trim()
            Info "Installing $PkgFile globally via npm..."
            & $NpmCommand install -g (Join-Path $Root.FullName $PkgFile) --no-audit --no-fund
            if ($LASTEXITCODE -ne 0) { Fail 'npm install failed.' }
        } finally {
            Pop-Location
        }
    }

    $NpmRoot = (& $NpmCommand root -g).Trim()
    $env:npm_config_prefix = $OriginalNpmPrefix
    $env:npm_config_cache = $OriginalNpmCache
    $PackageDir = Join-Path $NpmRoot 'pi-web'
    $CliEntry = Join-Path $PackageDir 'dist\cli.js'
    $CliName = if ((& node -p "require(process.argv[1]).bin?.piw ? 'piw' : 'pi-web'" (Join-Path $PackageDir 'package.json')).Trim() -eq 'piw') { 'piw' } else { 'pi-web' }
    $Installed = (& node $CliEntry --version).Trim()
    Info "Pi Studio ($Installed) is installed. Command: $CliName"

    & node $CliEntry setup
    if ($LASTEXITCODE -ne 0) {
        Warn "Pi CLI setup could not finish. Run '$CliName setup' to retry, or pass '--pi-bin' to use an existing Pi CLI."
    }

    $StateDir = if ($env:PI_WEB_STATE_DIR) { $env:PI_WEB_STATE_DIR } else { Join-Path (Join-Path $HOME '.pi') 'studio' }
    $LegacyDaemon = Join-Path (Join-Path $HOME '.pi-web') 'daemon.json'
    if ((Test-Path -LiteralPath (Join-Path $StateDir 'daemon.json')) -or ((-not $env:PI_WEB_STATE_DIR) -and (Test-Path -LiteralPath $LegacyDaemon))) {
        Info 'Detected an existing Pi Studio daemon. Attempting a graceful restart...'
        & node $CliEntry restart
        if ($LASTEXITCODE -ne 0) {
            Warn "Could not restart the running daemon. Run '$CliName restart' after active tasks finish."
        }
    }

    if ($UserInstall) {
        Warn "Add the folder $UserInstall to the front of your user PATH to use this installation."
        $CliName = '& "' + (Join-Path $UserInstall ($CliName + '.cmd')) + '"'
    } elseif (-not (Get-Command $CliName -ErrorAction SilentlyContinue)) {
        Warn "The '$CliName' command is not on PATH."
        $NpmPrefix = (& $NpmCommand prefix -g).Trim()
        Warn "Add `"$NpmPrefix`" to your PATH and re-open your terminal."
    }

    Write-Host ''
    Write-Host 'Quick start:'
    Write-Host '  cd C:\path\to\your-project'
    Write-Host "  $CliName"
} finally {
    $env:npm_config_prefix = $OriginalNpmPrefix
    $env:npm_config_cache = $OriginalNpmCache
    Remove-Item -LiteralPath $TmpDir -Recurse -Force -ErrorAction SilentlyContinue
}

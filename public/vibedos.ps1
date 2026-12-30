<#
.SYNOPSIS
Cross-platform PowerShell installer for the vibeDOS, vibeOS, and vibebox CLIs.
Works on Windows (PowerShell 5.1 & PowerShell 7+), macOS, and Linux.

.EXAMPLE
irm https://vibeos.fracit.al/vibedos.ps1 | iex
.EXAMPLE
irm https://vibeos.fracit.al/vibeos.ps1 | iex
#>
[CmdletBinding()]
param(
	[string]$Dir = '',
	[string]$Prefix = '',
	[string]$BaseUrl = '',
	[string]$Repo = '',
	[switch]$FromSource,
	[switch]$NoSourceFallback,
	[switch]$Service,
	[switch]$NoService,
	[switch]$NoSymlink,
	[switch]$NoPath,
	[switch]$Uninstall,
	[switch]$Help
)

$ErrorActionPreference = 'Stop'

# Force TLS 1.2 on Windows PowerShell 5.1.
try {
	[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {}

$H1 = 'vibeos'
$H2 = 'fracit'
$H3 = 'al'
$DefaultBaseUrl = "https://$H1.$H2.$H3/vibebox"
$DefaultGitUrl = 'https://github.com/Fracital/vibeOS.git'

function Write-VbLog { param([string]$Msg) Write-Host "[vibebox] $Msg" }
function Write-VbWarn { param([string]$Msg) Write-Warning "[vibebox] $Msg" }
function Stop-VbDie { param([string]$Msg) throw "[vibebox] error: $Msg" }

function Get-EnvFirst {
	param([string[]]$Names, [string]$Fallback = '')
	foreach ($n in $Names) {
		$v = [Environment]::GetEnvironmentVariable($n)
		if (-not [string]::IsNullOrWhiteSpace($v)) { return $v }
	}
	return $Fallback
}

if ($Help) {
	@"
Usage: install.ps1 [options]

Install vibedos, vibeos, and vibebox CLIs on Windows, macOS, or Linux.

Options:
  -Dir <DIR>            Install binaries directly into DIR
  -Prefix <PREFIX>      Install binaries into PREFIX/bin
  -BaseUrl <URL>        Base URL for prebuilt archives
  -FromSource           Build from source with cargo instead of downloading
  -NoSourceFallback     Fail if no prebuilt archive exists for this platform
  -Service              Require userspace daemon registration
  -NoService            Skip userspace daemon registration
  -NoSymlink            Do not create vibedos and vibeos alongside vibebox
  -NoPath               Do not modify the user PATH
  -Uninstall            Remove vibebox, vibedos, and vibeos binaries
  -Help                 Show this help text
"@
	return
}

if ([string]::IsNullOrWhiteSpace($BaseUrl)) {
	$BaseUrl = Get-EnvFirst @('VIBEBOX_BASE_URL', 'VIBEDOS_BASE_URL', 'VIBEOS_BASE_URL') $DefaultBaseUrl
}
if ([string]::IsNullOrWhiteSpace($Repo)) {
	$Repo = Get-EnvFirst @('VIBEBOX_GIT_URL', 'VIBEDOS_GIT_URL', 'VIBEOS_GIT_URL') $DefaultGitUrl
}
if ([string]::IsNullOrWhiteSpace($Dir)) {
	$Dir = Get-EnvFirst @('VIBEBOX_INSTALL_DIR', 'VIBEDOS_INSTALL_DIR', 'VIBEOS_INSTALL_DIR') ''
}
if ([string]::IsNullOrWhiteSpace($Prefix)) {
	$Prefix = Get-EnvFirst @('VIBEBOX_PREFIX', 'VIBEDOS_PREFIX', 'VIBEOS_PREFIX') ''
}
if (-not $FromSource) {
	$fsEnv = Get-EnvFirst @('VIBEBOX_FROM_SOURCE', 'VIBEDOS_FROM_SOURCE', 'VIBEOS_FROM_SOURCE') '0'
	if ($fsEnv -match '^(1|true|yes)$') { $FromSource = $true }
}
if (-not $NoService) {
	$nsEnv = Get-EnvFirst @('VIBEBOX_NO_SERVICE', 'VIBEDOS_NO_SERVICE', 'VIBEOS_NO_SERVICE') '0'
	if ($nsEnv -match '^(1|true|yes)$') { $NoService = $true }
}

$ServiceMode = 'auto'
if ($NoService) { $ServiceMode = 'no' }
elseif ($Service) { $ServiceMode = 'require' }

function Get-HostPlatformInfo {
	$isWin = ($env:OS -eq 'Windows_NT')
	$osName = 'linux'
	if ($isWin) {
		$osName = 'windows'
	} elseif ([System.Runtime.InteropServices.RuntimeInformation]::IsOSPlatform([System.Runtime.InteropServices.OSPlatform]::OSX)) {
		$osName = 'darwin'
	} elseif ([System.Runtime.InteropServices.RuntimeInformation]::IsOSPlatform([System.Runtime.InteropServices.OSPlatform]::Windows)) {
		$osName = 'windows'
		$isWin = $true
	}

	$rawArch = ''
	try {
		$rawArch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()
	} catch {
		$rawArch = ($env:PROCESSOR_ARCHITECTURE | ForEach-Object { $_.ToLowerInvariant() })
	}

	$archName = switch -Regex ($rawArch) {
		'^(x64|amd64|x86_64)$' { 'x86_64'; break }
		'^(arm64|aarch64)$' {
			if ($osName -eq 'linux') { 'aarch64' } else { 'arm64' }
			break
		}
		default { Stop-VbDie "unsupported CPU architecture: $rawArch" }
	}

	return @{
		Os      = $osName
		Arch    = $archName
		Target  = "$osName-$archName"
		ExeExt  = if ($isWin) { '.exe' } else { '' }
		IsWin   = $isWin
	}
}

function Invoke-DownloadFile {
	param([string]$Url, [string]$OutFile)
	$headers = @{ 'User-Agent' = 'vibebox-installer' }
	$params = @{ Uri = $Url; OutFile = $OutFile; Headers = $headers }
	if ($PSVersionTable.PSVersion.Major -lt 6) {
		$params['UseBasicParsing'] = $true
	}
	Invoke-WebRequest @params | Out-Null
}

function Get-Sha256Hex {
	param([string]$FilePath)
	return (Get-FileHash -LiteralPath $FilePath -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Assert-Sha256 {
	param([string]$FilePath, [string]$Expected, [string]$Label)
	$actual = Get-Sha256Hex $FilePath
	if ($actual -ne $Expected.ToLowerInvariant()) {
		Stop-VbDie "SHA-256 mismatch for ${Label}: expected $Expected, got $actual"
	}
}

function Parse-Sha256Manifest {
	param([string]$FilePath)
	if (-not (Test-Path -LiteralPath $FilePath)) { return $null }
	$raw = Get-Content -LiteralPath $FilePath -Raw -ErrorAction SilentlyContinue
	if ([string]::IsNullOrWhiteSpace($raw)) { return $null }
	if ($raw -match '<html|<!doctype') { return $null }

	$entries = @{}
	$parts = @()
	foreach ($line in ($raw -split "`r?`n")) {
		$trimmed = $line.Trim()
		if (-not $trimmed -or $trimmed.StartsWith('#')) { continue }
		if ($trimmed -notmatch '^([0-9a-fA-F]{64})\s+(\S+)$') { return $null }
		$hash = $Matches[1].ToLowerInvariant()
		$name = $Matches[2]
		$entries[$name] = $hash
		if ($name -match '^vibebox\.(zip|tar\.xz)\.part-[a-z0-9]+$') {
			$parts += @{ Hash = $hash; Name = $name }
		}
	}

	if ($entries.ContainsKey('vibebox.zip') -and $entries.ContainsKey('vibebox.exe')) {
		return @{ ArchiveName = 'vibebox.zip'; BinName = 'vibebox.exe'; Entries = $entries; Parts = $parts }
	}
	if ($entries.ContainsKey('vibebox.tar.xz') -and $entries.ContainsKey('vibebox')) {
		return @{ ArchiveName = 'vibebox.tar.xz'; BinName = 'vibebox'; Entries = $entries; Parts = $parts }
	}
	return $null
}

function Resolve-InstallDir {
	param($Platform)
	if (-not [string]::IsNullOrWhiteSpace($Dir)) { return $Dir }
	if (-not [string]::IsNullOrWhiteSpace($Prefix)) { return (Join-Path $Prefix 'bin') }
	if ($Platform.IsWin) {
		$base = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME 'AppData\Local' }
		return (Join-Path $base 'vibeos\bin')
	}
	return (Join-Path (Join-Path $HOME '.local') 'bin')
}

function Invoke-Uninstall {
	param($Platform)
	$dest = Resolve-InstallDir $Platform
	$vbBin = Join-Path $dest ("vibebox" + $Platform.ExeExt)
	if (Test-Path -LiteralPath $vbBin) {
		try { & $vbBin service uninstall 2>$null | Out-Null } catch {}
	}
	foreach ($name in @('vibebox', 'vibedos', 'vibeos')) {
		$p = Join-Path $dest ($name + $Platform.ExeExt)
		if (Test-Path -LiteralPath $p) {
			Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue
			Write-VbLog "removed $p"
		}
	}
	Write-VbLog "uninstall complete"
}

function Try-DownloadPrebuilt {
	param($Platform, [string]$TmpDir)
	$cleanBase = $BaseUrl.TrimEnd('/')
	$cands = @($cleanBase)
	if (-not $cleanBase.EndsWith('/vibebox')) { $cands += "$cleanBase/vibebox" }

	$resolvedBase = $null
	$manifest = $null
	$manifestPath = Join-Path $TmpDir 'manifest.sha256'
	foreach ($cand in $cands) {
		$mUrl = "$cand/bin/$($Platform.Target)/manifest.sha256"
		Remove-Item -LiteralPath $manifestPath -Force -ErrorAction SilentlyContinue
		try {
			Invoke-DownloadFile $mUrl $manifestPath
			$parsed = Parse-Sha256Manifest $manifestPath
			if ($null -ne $parsed) {
				$resolvedBase = $cand
				$manifest = $parsed
				break
			}
		} catch {}
	}

	if ($null -eq $resolvedBase) { return $null }

	$archiveName = $manifest.ArchiveName
	$binName = $manifest.BinName
	$archivePath = Join-Path $TmpDir $archiveName
	Remove-Item -LiteralPath $archivePath -Force -ErrorAction SilentlyContinue

	$matchingParts = @($manifest.Parts | Where-Object { $_.Name.StartsWith("$archiveName.part-") })
	if ($matchingParts.Count -gt 0) {
		Write-VbLog "downloading prebuilt archive ($($Platform.Target)) in $($matchingParts.Count) verified chunks from $resolvedBase..."
		$outStream = [System.IO.File]::OpenWrite($archivePath)
		try {
			$idx = 0
			foreach ($part in $matchingParts) {
				$idx++
				$partPath = Join-Path $TmpDir $part.Name
				$partUrl = "$resolvedBase/bin/$($Platform.Target)/$($part.Name)"
				Write-VbLog "  chunk $idx/$($matchingParts.Count): $($part.Name)"
				Invoke-DownloadFile $partUrl $partPath
				Assert-Sha256 $partPath $part.Hash $part.Name
				$bytes = [System.IO.File]::ReadAllBytes($partPath)
				$outStream.Write($bytes, 0, $bytes.Length)
				Remove-Item -LiteralPath $partPath -Force -ErrorAction SilentlyContinue
			}
		} finally {
			$outStream.Dispose()
		}
	} else {
		$archiveUrl = "$resolvedBase/bin/$($Platform.Target)/$archiveName"
		Write-VbLog "downloading prebuilt archive ($($Platform.Target)) from $archiveUrl..."
		Invoke-DownloadFile $archiveUrl $archivePath
	}

	$archiveSha = $manifest.Entries[$archiveName]
	Write-VbLog "verifying archive SHA-256 ($archiveSha)..."
	Assert-Sha256 $archivePath $archiveSha $archiveName

	$extractDir = Join-Path $TmpDir 'extract'
	New-Item -ItemType Directory -Path $extractDir -Force | Out-Null
	Write-VbLog "extracting $archiveName..."
	if ($archiveName.EndsWith('.zip')) {
		Expand-Archive -LiteralPath $archivePath -DestinationPath $extractDir -Force
	} else {
		if (-not (Get-Command tar -ErrorAction SilentlyContinue)) {
			Stop-VbDie "tar is required to extract $archiveName"
		}
		& tar -xf $archivePath -C $extractDir
		if ($LASTEXITCODE -ne 0) { Stop-VbDie "failed to extract $archiveName" }
	}
	Remove-Item -LiteralPath $archivePath -Force -ErrorAction SilentlyContinue

	$stagedBin = Join-Path $extractDir $binName
	if (-not (Test-Path -LiteralPath $stagedBin)) {
		Stop-VbDie "archive did not contain $binName"
	}
	Assert-Sha256 $stagedBin $manifest.Entries[$binName] $binName
	return $stagedBin
}

function Build-FromSource {
	param($Platform, [string]$TmpDir)
	Write-VbLog "building vibebox/vibedos/vibeos ($($Platform.Target)) from source via cargo..."
	$missing = @()
	foreach ($tool in @('git', 'cargo', 'cmake')) {
		if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { $missing += $tool }
	}
	if ($missing.Count -gt 0) {
		if ($Platform.IsWin) {
			Write-VbWarn "install build tools with: winget install Git.Git Rustlang.Rustup Kitware.CMake Ninja-build.Ninja"
		} elseif ($Platform.Os -eq 'darwin') {
			Write-VbWarn "install build tools with: brew install git cmake ninja pkg-config gtk4"
		}
		if ($missing -contains 'cargo') {
			Write-VbWarn "install Rust toolchain first: https://rustup.rs"
		}
		Stop-VbDie ("missing build tools required for source fallback: " + ($missing -join ', '))
	}

	$srcDir = Join-Path $TmpDir 'vibeOS-src'
	$cargoOut = Join-Path $TmpDir 'cargo-target'
	Write-VbLog "cloning $Repo (shallow depth=1)..."
	& git clone --depth 1 $Repo $srcDir
	if ($LASTEXITCODE -ne 0) { Stop-VbDie "git clone failed" }

	Write-VbLog "running cargo build --release -p vibe-box..."
	$prevTarget = $env:CARGO_TARGET_DIR
	try {
		$env:CARGO_TARGET_DIR = $cargoOut
		& cargo build --release --manifest-path (Join-Path $srcDir 'rust\Cargo.toml') -p vibe-box
		if ($LASTEXITCODE -ne 0) { Stop-VbDie "cargo build --release -p vibe-box failed" }
	} finally {
		$env:CARGO_TARGET_DIR = $prevTarget
	}

	$extractDir = Join-Path $TmpDir 'extract'
	New-Item -ItemType Directory -Path $extractDir -Force | Out-Null
	$binName = "vibebox" + $Platform.ExeExt
	$built = Join-Path (Join-Path $cargoOut 'release') $binName
	if (-not (Test-Path -LiteralPath $built)) { Stop-VbDie "built binary not found at $built" }
	$staged = Join-Path $extractDir $binName
	Copy-Item -LiteralPath $built -Destination $staged -Force
	return $staged
}

function Add-ToUserPath {
	param($Platform, [string]$DestDir)
	if ($NoPath -or -not $Platform.IsWin) { return }
	$clean = $DestDir.TrimEnd('\')
	$cur = [Environment]::GetEnvironmentVariable('Path', 'User')
	$items = @()
	if ($cur) { $items = @($cur -split ';' | Where-Object { $_ -ne '' }) }
	$exists = $items | Where-Object { $_.TrimEnd('\') -ieq $clean }
	if (-not $exists) {
		$next = (@($clean) + $items) -join ';'
		[Environment]::SetEnvironmentVariable('Path', $next, 'User')
		Write-VbLog "added $clean to User PATH"
	}
	if (-not ($env:PATH -split ';' | Where-Object { $_.TrimEnd('\') -ieq $clean })) {
		$env:PATH = "$clean;$env:PATH"
	}
}

$platform = Get-HostPlatformInfo
if ($Uninstall) {
	Invoke-Uninstall $platform
	return
}

$tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("vibebox-install-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null

try {
	$stagedBin = $null
	if ($FromSource) {
		$stagedBin = Build-FromSource $platform $tmpDir
	} else {
		$stagedBin = Try-DownloadPrebuilt $platform $tmpDir
		if (-not $stagedBin) {
			if (-not $NoSourceFallback) {
				Write-VbLog "no prebuilt archive published for $($platform.Target); falling back to cargo source build..."
				$stagedBin = Build-FromSource $platform $tmpDir
			} else {
				Stop-VbDie "no prebuilt archive found for $($platform.Target) at $BaseUrl (and -NoSourceFallback was set)"
			}
		}
	}

	$destDir = Resolve-InstallDir $platform
	New-Item -ItemType Directory -Path $destDir -Force | Out-Null

	$installedBin = Join-Path $destDir ("vibebox" + $platform.ExeExt)
	$tmpOut = Join-Path $destDir (".vibebox.tmp." + $PID)
	Copy-Item -LiteralPath $stagedBin -Destination $tmpOut -Force
	Move-Item -LiteralPath $tmpOut -Destination $installedBin -Force

	if (-not $NoSymlink) {
		foreach ($aliasName in @('vibedos', 'vibeos')) {
			$aliasTarget = Join-Path $destDir ($aliasName + $platform.ExeExt)
			if ($platform.IsWin) {
				$tmpAlias = Join-Path $destDir (".$aliasName.tmp." + $PID)
				Copy-Item -LiteralPath $stagedBin -Destination $tmpAlias -Force
				Move-Item -LiteralPath $tmpAlias -Destination $aliasTarget -Force
			} else {
				if (Test-Path -LiteralPath $aliasTarget) { Remove-Item -LiteralPath $aliasTarget -Force }
				New-Item -ItemType SymbolicLink -Path $aliasTarget -Target ("vibebox" + $platform.ExeExt) -Force | Out-Null
			}
		}
	}

	Add-ToUserPath $platform $destDir

	$verOut = & $installedBin --version 2>&1
	if ($LASTEXITCODE -ne 0) { Stop-VbDie "smoke check failed: $verOut" }
	& $installedBin list | Out-Null
	if ($LASTEXITCODE -ne 0) { Stop-VbDie "smoke check failed: vibebox list" }
	if (-not $NoSymlink) {
		& (Join-Path $destDir ("vibedos" + $platform.ExeExt)) --version | Out-Null
		& (Join-Path $destDir ("vibeos" + $platform.ExeExt)) --version | Out-Null
	}
	Write-VbLog "verified $verOut at $installedBin"

	if ($ServiceMode -ne 'no') {
		Write-VbLog "registering userspace daemon (vibebox service install)..."
		try {
			$svcOut = & $installedBin service install 2>&1
			if ($LASTEXITCODE -eq 0) {
				Write-VbLog ($svcOut -join "`n")
			} elseif ($ServiceMode -eq 'require') {
				Stop-VbDie ("vibebox service install failed: " + ($svcOut -join "`n"))
			} else {
				Write-VbWarn ("skipping userspace daemon autostart (" + ($svcOut -join ' ') + ")")
			}
		} catch {
			if ($ServiceMode -eq 'require') { Stop-VbDie "vibebox service install failed: $_" }
			Write-VbWarn "skipping userspace daemon autostart ($_)"
		}
	}

	if (-not $NoSymlink) {
		Write-VbLog "installed $installedBin, $(Join-Path $destDir ("vibedos" + $platform.ExeExt)), and $(Join-Path $destDir ("vibeos" + $platform.ExeExt))"
	} else {
		Write-VbLog "installed $installedBin"
	}
	Write-VbLog "try: vibedos list | vibeos --help | vibebox list"
} finally {
	if (Test-Path -LiteralPath $tmpDir) {
		Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
	}
}

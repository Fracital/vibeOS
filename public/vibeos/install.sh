#!/bin/sh
# POSIX /bin/sh cross-platform installer for the vibeDOS, vibeOS, and vibebox CLIs.
# Supports macOS (Apple Silicon & Intel), Linux (x86_64 & aarch64, including WSL),
# Windows (Git Bash / MSYS2 / Cygwin), and BSD.
#
# Usage:
#   curl -fsSL https://vibeos.fracit.al/vibedos.sh | sh
#   curl -fsSL https://vibeos.fracit.al/vibeos.sh | sh
#   curl -fsSL https://vibeos.fracit.al/vibebox/install.sh | sh -s -- --prefix ~/.local --no-service
#
# Environment variables (VIBEBOX_*, VIBEDOS_*, and VIBEOS_* are all accepted):
#   VIBEBOX_INSTALL_DIR   Target binary directory (overrides --prefix and default selection)
#   VIBEBOX_PREFIX        Installation prefix (<prefix>/bin)
#   VIBEBOX_BASE_URL      Base URL hosting /bin/<os>-<arch>/manifest.sha256
#   VIBEBOX_NO_SERVICE    Set to 1 to skip `vibebox service install`
#   VIBEBOX_FROM_SOURCE   Set to 1 to build from source with cargo
#   VIBEBOX_GIT_URL       Git repository URL for source fallback

set -eu

VB_H1="vibeos"
VB_H2="fracit"
VB_H3="al"
VB_DEFAULT_BASE_URL="https://${VB_H1}.${VB_H2}.${VB_H3}/vibebox"
VB_DEFAULT_GIT_URL="https://github.com/Fracital/vibeOS.git"

VB_BASE_URL="${VIBEBOX_BASE_URL:-${VIBEDOS_BASE_URL:-${VIBEOS_BASE_URL:-$VB_DEFAULT_BASE_URL}}}"
VB_GIT_URL="${VIBEBOX_GIT_URL:-${VIBEDOS_GIT_URL:-${VIBEOS_GIT_URL:-$VB_DEFAULT_GIT_URL}}}"
VB_INSTALL_DIR="${VIBEBOX_INSTALL_DIR:-${VIBEDOS_INSTALL_DIR:-${VIBEOS_INSTALL_DIR:-}}}"
VB_PREFIX="${VIBEBOX_PREFIX:-${VIBEDOS_PREFIX:-${VIBEOS_PREFIX:-}}}"
VB_FROM_SOURCE="${VIBEBOX_FROM_SOURCE:-${VIBEDOS_FROM_SOURCE:-${VIBEOS_FROM_SOURCE:-0}}}"
VB_NO_SERVICE_ENV="${VIBEBOX_NO_SERVICE:-${VIBEDOS_NO_SERVICE:-${VIBEOS_NO_SERVICE:-0}}}"
VB_ALLOW_SOURCE_FALLBACK=1
VB_CREATE_SYMLINK=1
VB_CREATE_DESKTOP=1
VB_UNINSTALL=0
VB_SERVICE_MODE="auto"
VB_EXE_EXT=""
VB_ARCHIVE_KIND=""

case "$VB_NO_SERVICE_ENV" in
	1|true|TRUE|yes|YES)
		VB_SERVICE_MODE="no"
		;;
esac

VB_TMPDIR=""

vb_log() {
	printf '[vibebox] %s\n' "$*"
}

vb_warn() {
	printf '[vibebox] warning: %s\n' "$*" >&2
}

vb_die() {
	printf '[vibebox] error: %s\n' "$*" >&2
	exit 1
}

vb_cleanup() {
	if [ -n "${VB_TMPDIR:-}" ] && [ -d "$VB_TMPDIR" ]; then
		rm -rf "$VB_TMPDIR"
	fi
}

vb_usage() {
	cat <<EOF
Usage: install.sh [options]

Install the vibedos, vibeos, and vibebox CLIs on macOS, Linux, BSD, or Windows (Git Bash/MSYS2/Cygwin).

Options:
  --dir <DIR>             Install binaries directly into DIR
  --prefix <PREFIX>       Install binaries into PREFIX/bin (for example ~/.local)
  --base-url <URL>        Base URL for prebuilt archives
  --from-source           Build from source with cargo instead of downloading prebuilt archives
  --no-source-fallback    Do not fall back to cargo build when no prebuilt archive exists
  --service               Require userspace daemon setup (vibebox service install)
  --no-service            Skip userspace daemon setup
  --no-symlink            Do not create vibedos and vibeos links next to vibebox
  --no-desktop            Do not create Linux .desktop application shortcuts
  --repo <GIT_URL>        Git URL for source fallback (default: $VB_DEFAULT_GIT_URL)
  --uninstall             Remove vibebox, vibedos, and vibeos binaries and daemon autostart
  -h, --help              Show this help text

Environment variables (VIBEDOS_* and VIBEOS_* aliases are also supported):
  VIBEBOX_INSTALL_DIR     Target binary directory
  VIBEBOX_PREFIX          Target prefix directory (<prefix>/bin)
  VIBEBOX_BASE_URL        Override download base URL (default: $VB_DEFAULT_BASE_URL)
  VIBEBOX_NO_SERVICE=1    Skip userspace daemon installation
  VIBEBOX_FROM_SOURCE=1   Force building from source via cargo
EOF
}

vb_expand_tilde() {
	case "$1" in
		"~")
			printf '%s\n' "${HOME:-/tmp}"
			;;
		"~/"*)
			printf '%s/%s\n' "${HOME:-/tmp}" "${1#~/}"
			;;
		*)
			printf '%s\n' "$1"
			;;
	esac
}

while [ $# -gt 0 ]; do
	case "$1" in
		--dir|--bin-dir)
			[ $# -ge 2 ] || vb_die "$1 requires a directory argument"
			VB_INSTALL_DIR="$2"
			shift 2
			;;
		--dir=*|--bin-dir=*)
			VB_INSTALL_DIR="${1#*=}"
			shift
			;;
		--prefix)
			[ $# -ge 2 ] || vb_die "--prefix requires a directory argument"
			VB_PREFIX="$2"
			shift 2
			;;
		--prefix=*)
			VB_PREFIX="${1#*=}"
			shift
			;;
		--base-url)
			[ $# -ge 2 ] || vb_die "--base-url requires a URL argument"
			VB_BASE_URL="$2"
			shift 2
			;;
		--base-url=*)
			VB_BASE_URL="${1#*=}"
			shift
			;;
		--repo)
			[ $# -ge 2 ] || vb_die "--repo requires a git URL argument"
			VB_GIT_URL="$2"
			shift 2
			;;
		--repo=*)
			VB_GIT_URL="${1#*=}"
			shift
			;;
		--from-source)
			VB_FROM_SOURCE="1"
			shift
			;;
		--no-source-fallback)
			VB_ALLOW_SOURCE_FALLBACK=0
			shift
			;;
		--service)
			VB_SERVICE_MODE="require"
			shift
			;;
		--no-service)
			VB_SERVICE_MODE="no"
			shift
			;;
		--no-symlink)
			VB_CREATE_SYMLINK=0
			shift
			;;
		--no-desktop)
			VB_CREATE_DESKTOP=0
			shift
			;;
		--uninstall)
			VB_UNINSTALL=1
			shift
			;;
		-h|--help)
			vb_usage
			exit 0
			;;
		*)
			vb_die "unknown option: $1 (pass --help for usage)"
			;;
	esac
done

vb_detect_platform() {
	VB_UNAME_S="$(uname -s 2>/dev/null || printf 'unknown')"
	VB_UNAME_M="$(uname -m 2>/dev/null || printf 'unknown')"
	VB_EXE_EXT=""

	case "$VB_UNAME_S" in
		Linux)
			VB_OS="linux"
			if [ -r /proc/version ] && grep -qi 'microsoft' /proc/version 2>/dev/null; then
				vb_log "detected WSL environment (Linux target)"
			fi
			;;
		Darwin)
			VB_OS="darwin"
			if [ "$VB_UNAME_M" = "x86_64" ] && command -v sysctl >/dev/null 2>&1; then
				if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || printf '0')" = "1" ]; then
					VB_UNAME_M="arm64"
				fi
			fi
			;;
		MINGW*|MSYS*|CYGWIN*)
			VB_OS="windows"
			VB_EXE_EXT=".exe"
			;;
		FreeBSD)
			VB_OS="freebsd"
			;;
		OpenBSD)
			VB_OS="openbsd"
			;;
		NetBSD)
			VB_OS="netbsd"
			;;
		*)
			vb_die "unsupported operating system: $VB_UNAME_S (supported: Linux, macOS, Windows, FreeBSD, OpenBSD, NetBSD)"
			;;
	esac

	case "$VB_UNAME_M" in
		x86_64|amd64)
			VB_ARCH="x86_64"
			;;
		aarch64|arm64)
			if [ "$VB_OS" = "darwin" ] || [ "$VB_OS" = "windows" ]; then
				VB_ARCH="arm64"
			else
				VB_ARCH="aarch64"
			fi
			;;
		*)
			vb_die "unsupported CPU architecture: $VB_UNAME_M (supported: x86_64/amd64, aarch64/arm64)"
			;;
	esac

	VB_TARGET="${VB_OS}-${VB_ARCH}"
}

vb_fetch() {
	# $1: url, $2: destination file
	if command -v curl >/dev/null 2>&1; then
		curl -fsSL --retry 3 --connect-timeout 15 -o "$2" "$1"
		return $?
	fi
	if command -v wget >/dev/null 2>&1; then
		wget -q -T 15 -t 3 -O "$2" "$1"
		return $?
	fi
	if command -v fetch >/dev/null 2>&1; then
		fetch -q -T 15 -o "$2" "$1"
		return $?
	fi
	vb_die "neither curl, wget, nor fetch is installed"
}

vb_sha256() {
	if command -v sha256sum >/dev/null 2>&1; then
		sha256sum "$1" | awk '{print tolower($1)}'
		return 0
	fi
	if command -v shasum >/dev/null 2>&1; then
		shasum -a 256 "$1" | awk '{print tolower($1)}'
		return 0
	fi
	if command -v sha256 >/dev/null 2>&1; then
		sha256 -q "$1" | awk '{print tolower($1)}'
		return 0
	fi
	if command -v openssl >/dev/null 2>&1; then
		openssl dgst -sha256 "$1" | awk '{print tolower($NF)}'
		return 0
	fi
	vb_die "no SHA-256 tool found (expected sha256sum, shasum, sha256, or openssl)"
}

vb_verify_sha256() {
	# $1: file path, $2: expected lowercase sha256, $3: label
	VB_ACTUAL_HASH="$(vb_sha256 "$1")"
	if [ "$VB_ACTUAL_HASH" != "$2" ]; then
		vb_die "SHA-256 mismatch for $3: expected $2, got $VB_ACTUAL_HASH"
	fi
}

vb_valid_manifest() {
	# Rejects empty files and HTML fallback pages returned by single-page app hosts.
	[ -s "$1" ] || return 1
	awk '
		BEGIN { ok = 1; has_tar = 0; has_zip = 0; has_bin = 0; has_exe = 0; rows = 0 }
		/^[[:space:]]*$/ || /^[[:space:]]*#/ { next }
		{
			rows++
			if ($1 !~ /^[0-9a-fA-F]{64}$/ || NF != 2) {
				ok = 0
				exit 1
			}
			if ($2 == "vibebox.tar.xz") has_tar = 1
			else if ($2 == "vibebox.zip") has_zip = 1
			else if ($2 == "vibebox") has_bin = 1
			else if ($2 == "vibebox.exe") has_exe = 1
			else if ($2 !~ /^vibebox\.(tar\.xz|zip)\.part-[a-z0-9]+$/) {
				ok = 0
				exit 1
			}
		}
		END {
			if (!ok || rows < 2) exit 1
			if (!((has_tar && has_bin) || (has_zip && has_exe))) exit 1
		}
	' "$1" >/dev/null 2>&1
}

vb_extract_tar_xz() {
	# $1: archive.tar.xz, $2: destination directory
	mkdir -p "$2"
	VB_TEMP_TAR="$VB_TMPDIR/vibebox.tar"
	if command -v xz >/dev/null 2>&1; then
		if xz -dc "$1" > "$VB_TEMP_TAR" && tar -xf "$VB_TEMP_TAR" -C "$2"; then
			rm -f "$VB_TEMP_TAR"
			return 0
		fi
		rm -f "$VB_TEMP_TAR"
		return 1
	fi
	if command -v unxz >/dev/null 2>&1; then
		if unxz -c "$1" > "$VB_TEMP_TAR" && tar -xf "$VB_TEMP_TAR" -C "$2"; then
			rm -f "$VB_TEMP_TAR"
			return 0
		fi
		rm -f "$VB_TEMP_TAR"
		return 1
	fi
	if tar -xJf "$1" -C "$2" >/dev/null 2>&1; then
		return 0
	fi
	if command -v python3 >/dev/null 2>&1; then
		python3 -c 'import lzma, sys, tarfile; tarfile.open(fileobj=lzma.open(sys.argv[1]), mode="r|").extractall(sys.argv[2])' "$1" "$2"
		return $?
	fi
	return 1
}

vb_extract_zip() {
	# $1: archive.zip, $2: destination directory
	mkdir -p "$2"
	if command -v unzip >/dev/null 2>&1; then
		unzip -oq "$1" -d "$2" && return 0
	fi
	if command -v bsdtar >/dev/null 2>&1; then
		bsdtar -xf "$1" -C "$2" && return 0
	fi
	if command -v powershell.exe >/dev/null 2>&1; then
		VB_WIN_ZIP="$1"
		VB_WIN_DST="$2"
		if command -v cygpath >/dev/null 2>&1; then
			VB_WIN_ZIP="$(cygpath -w "$1")"
			VB_WIN_DST="$(cygpath -w "$2")"
		fi
		powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath '$VB_WIN_ZIP' -DestinationPath '$VB_WIN_DST' -Force" >/dev/null 2>&1 && return 0
	fi
	if command -v python3 >/dev/null 2>&1; then
		python3 -m zipfile -e "$1" "$2" && return 0
	fi
	return 1
}

vb_try_prebuilt() {
	VB_CLEAN_BASE="${VB_BASE_URL%/}"
	VB_MANIFEST_FILE="$VB_TMPDIR/manifest.sha256"
	VB_RESOLVED_BASE=""

	for VB_CAND_BASE in "$VB_CLEAN_BASE" "$VB_CLEAN_BASE/vibebox"; do
		VB_MANIFEST_URL="${VB_CAND_BASE}/bin/${VB_TARGET}/manifest.sha256"
		rm -f "$VB_MANIFEST_FILE"
		if vb_fetch "$VB_MANIFEST_URL" "$VB_MANIFEST_FILE" 2>/dev/null && vb_valid_manifest "$VB_MANIFEST_FILE"; then
			VB_RESOLVED_BASE="$VB_CAND_BASE"
			break
		fi
		case "$VB_CLEAN_BASE" in
			*/vibebox)
				break
				;;
		esac
	done

	if [ -z "$VB_RESOLVED_BASE" ]; then
		return 1
	fi

	if [ "$VB_OS" = "windows" ]; then
		VB_ARCHIVE_NAME="vibebox.zip"
		VB_BIN_NAME="vibebox.exe"
		VB_ARCHIVE_KIND="zip"
	else
		VB_ARCHIVE_NAME="vibebox.tar.xz"
		VB_BIN_NAME="vibebox"
		VB_ARCHIVE_KIND="tar.xz"
	fi

	VB_ARCHIVE_SHA="$(awk -v n="$VB_ARCHIVE_NAME" '$2 == n { print tolower($1); exit }' "$VB_MANIFEST_FILE")"
	VB_BINARY_SHA="$(awk -v n="$VB_BIN_NAME" '$2 == n { print tolower($1); exit }' "$VB_MANIFEST_FILE")"
	if [ -z "$VB_ARCHIVE_SHA" ] || [ -z "$VB_BINARY_SHA" ]; then
		return 1
	fi

	VB_PARTS_FILE="$VB_TMPDIR/parts.list"
	awk -v n="$VB_ARCHIVE_NAME" 'index($2, n ".part-") == 1 { print tolower($1) " " $2 }' "$VB_MANIFEST_FILE" > "$VB_PARTS_FILE"

	VB_ARCHIVE_PATH="$VB_TMPDIR/$VB_ARCHIVE_NAME"
	rm -f "$VB_ARCHIVE_PATH"

	if [ -s "$VB_PARTS_FILE" ]; then
		VB_PART_COUNT="$(awk 'END { print NR }' "$VB_PARTS_FILE")"
		vb_log "downloading prebuilt archive ($VB_TARGET) in $VB_PART_COUNT verified chunks from $VB_RESOLVED_BASE..."
		VB_PART_INDEX=0
		while read -r VB_PART_HASH VB_PART_NAME; do
			[ -n "$VB_PART_NAME" ] || continue
			VB_PART_INDEX=$((VB_PART_INDEX + 1))
			VB_PART_FILE="$VB_TMPDIR/$VB_PART_NAME"
			VB_PART_URL="${VB_RESOLVED_BASE}/bin/${VB_TARGET}/${VB_PART_NAME}"
			vb_log "  chunk ${VB_PART_INDEX}/${VB_PART_COUNT}: ${VB_PART_NAME}"
			vb_fetch "$VB_PART_URL" "$VB_PART_FILE" || vb_die "failed to download $VB_PART_URL"
			vb_verify_sha256 "$VB_PART_FILE" "$VB_PART_HASH" "$VB_PART_NAME"
			cat "$VB_PART_FILE" >> "$VB_ARCHIVE_PATH"
			rm -f "$VB_PART_FILE"
		done < "$VB_PARTS_FILE"
	else
		VB_ARCHIVE_URL="${VB_RESOLVED_BASE}/bin/${VB_TARGET}/${VB_ARCHIVE_NAME}"
		vb_log "downloading prebuilt archive ($VB_TARGET) from $VB_ARCHIVE_URL..."
		vb_fetch "$VB_ARCHIVE_URL" "$VB_ARCHIVE_PATH" || vb_die "failed to download $VB_ARCHIVE_URL"
	fi

	vb_log "verifying archive SHA-256 ($VB_ARCHIVE_SHA)..."
	vb_verify_sha256 "$VB_ARCHIVE_PATH" "$VB_ARCHIVE_SHA" "$VB_ARCHIVE_NAME"

	VB_EXTRACT_DIR="$VB_TMPDIR/extract"
	vb_log "extracting ${VB_ARCHIVE_NAME}..."
	if [ "$VB_ARCHIVE_KIND" = "zip" ]; then
		if ! vb_extract_zip "$VB_ARCHIVE_PATH" "$VB_EXTRACT_DIR"; then
			rm -f "$VB_ARCHIVE_PATH"
			if [ "$VB_ALLOW_SOURCE_FALLBACK" -eq 1 ]; then
				vb_warn "no zip extractor found; falling back to source build"
				return 1
			fi
			vb_die "cannot extract $VB_ARCHIVE_NAME: install unzip or use PowerShell"
		fi
	else
		if ! vb_extract_tar_xz "$VB_ARCHIVE_PATH" "$VB_EXTRACT_DIR"; then
			rm -f "$VB_ARCHIVE_PATH"
			if [ "$VB_ALLOW_SOURCE_FALLBACK" -eq 1 ]; then
				vb_warn "no xz extractor found (xz, unxz, tar -J, or python3); falling back to source build"
				return 1
			fi
			vb_die "cannot extract $VB_ARCHIVE_NAME: install xz-utils (Linux) or xz (macOS)"
		fi
	fi
	rm -f "$VB_ARCHIVE_PATH"

	VB_STAGED_BIN="$VB_EXTRACT_DIR/$VB_BIN_NAME"
	[ -f "$VB_STAGED_BIN" ] || vb_die "archive did not contain $VB_BIN_NAME"
	vb_verify_sha256 "$VB_STAGED_BIN" "$VB_BINARY_SHA" "$VB_BIN_NAME"
	chmod 0755 "$VB_STAGED_BIN"
	return 0
}

vb_print_build_deps_hint() {
	if [ "$VB_OS" = "darwin" ]; then
		vb_warn "required macOS build packages (Homebrew): brew install cmake ninja pkg-config gtk4"
	elif [ "$VB_OS" = "windows" ]; then
		vb_warn "required Windows build tools: winget install Git.Git Rustlang.Rustup Kitware.CMake Ninja-build.Ninja"
	elif [ "$VB_OS" = "freebsd" ]; then
		vb_warn "required FreeBSD build packages: sudo pkg install -y git rust cmake ninja pkgconf gtk4"
	elif command -v apt-get >/dev/null 2>&1; then
		vb_warn "required Debian/Ubuntu packages: sudo apt-get install -y build-essential cmake ninja-build pkg-config libgtk-4-dev libbrotli-dev"
	elif command -v dnf >/dev/null 2>&1; then
		vb_warn "required Fedora packages: sudo dnf install -y gcc gcc-c++ cmake ninja-build pkgconf-pkg-config gtk4-devel brotli-devel"
	elif command -v pacman >/dev/null 2>&1; then
		vb_warn "required Arch packages: sudo pacman -S --needed base-devel cmake ninja pkgconf gtk4 brotli"
	elif command -v apk >/dev/null 2>&1; then
		vb_warn "required Alpine packages: sudo apk add build-base cmake ninja pkgconf gtk4.0-dev brotli-dev"
	elif command -v zypper >/dev/null 2>&1; then
		vb_warn "required openSUSE packages: sudo zypper install -y gcc gcc-c++ cmake ninja pkg-config gtk4-devel libbrotli-devel"
	fi
}

vb_build_from_source() {
	vb_log "building vibebox/vibedos/vibeos ($VB_TARGET) from source via cargo..."
	VB_MISSING_TOOLS=""
	for VB_TOOL in git cargo cmake; do
		if ! command -v "$VB_TOOL" >/dev/null 2>&1; then
			VB_MISSING_TOOLS="${VB_MISSING_TOOLS} ${VB_TOOL}"
		fi
	done
	if ! command -v ninja >/dev/null 2>&1 && ! command -v ninja-build >/dev/null 2>&1; then
		VB_MISSING_TOOLS="${VB_MISSING_TOOLS} ninja"
	fi
	if ! command -v pkg-config >/dev/null 2>&1 && ! command -v pkgconf >/dev/null 2>&1; then
		VB_MISSING_TOOLS="${VB_MISSING_TOOLS} pkg-config"
	fi
	if [ -n "$VB_MISSING_TOOLS" ]; then
		vb_print_build_deps_hint
		if ! command -v cargo >/dev/null 2>&1; then
			vb_warn "install Rust toolchain first: https://rustup.rs"
		fi
		vb_die "missing build tools required for source fallback:${VB_MISSING_TOOLS}"
	fi

	VB_SRC_DIR="$VB_TMPDIR/vibeOS-src"
	VB_CARGO_OUT="$VB_TMPDIR/cargo-target"
	vb_log "cloning $VB_GIT_URL (shallow depth=1)..."
	git clone --depth 1 "$VB_GIT_URL" "$VB_SRC_DIR"

	vb_log "running cargo build --release -p vibe-box (this compiles V8 and vibe-html on first build)..."
	if ! CARGO_TARGET_DIR="$VB_CARGO_OUT" cargo build --release --manifest-path "$VB_SRC_DIR/rust/Cargo.toml" -p vibe-box; then
		vb_print_build_deps_hint
		vb_die "cargo build --release -p vibe-box failed"
	fi

	mkdir -p "$VB_TMPDIR/extract"
	VB_STAGED_BIN="$VB_TMPDIR/extract/vibebox${VB_EXE_EXT}"
	cp "$VB_CARGO_OUT/release/vibebox${VB_EXE_EXT}" "$VB_STAGED_BIN"
	chmod 0755 "$VB_STAGED_BIN"
}

vb_can_prompt_sudo() {
	[ "$VB_OS" = "windows" ] && return 1
	command -v sudo >/dev/null 2>&1 || return 1
	if sudo -n true >/dev/null 2>&1; then
		return 0
	fi
	if [ -t 1 ] && [ -r /dev/tty ] && [ -w /dev/tty ]; then
		return 0
	fi
	return 1
}

vb_run_sudo() {
	if sudo -n true >/dev/null 2>&1; then
		sudo "$@"
	else
		sudo "$@" </dev/tty
	fi
}

vb_dir_writable_or_creatable() {
	VB_CHECK_DIR="$1"
	while [ ! -e "$VB_CHECK_DIR" ]; do
		VB_NEXT_PARENT="$(dirname "$VB_CHECK_DIR")"
		if [ "$VB_NEXT_PARENT" = "$VB_CHECK_DIR" ]; then
			break
		fi
		VB_CHECK_DIR="$VB_NEXT_PARENT"
	done
	[ -d "$VB_CHECK_DIR" ] && [ -w "$VB_CHECK_DIR" ]
}

vb_windows_default_dir() {
	if [ -n "${LOCALAPPDATA:-}" ]; then
		if command -v cygpath >/dev/null 2>&1; then
			printf '%s/vibeos/bin\n' "$(cygpath -u "$LOCALAPPDATA")"
			return 0
		fi
		printf '%s/vibeos/bin\n' "$LOCALAPPDATA"
		return 0
	fi
	printf '%s/.local/bin\n' "${HOME:-/tmp}"
}

vb_windows_add_user_path() {
	command -v powershell.exe >/dev/null 2>&1 || return 0
	VB_WIN_DIR="$1"
	if command -v cygpath >/dev/null 2>&1; then
		VB_WIN_DIR="$(cygpath -w "$1")"
	fi
	powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "
		\$d = '$VB_WIN_DIR'.TrimEnd('\\');
		\$cur = [Environment]::GetEnvironmentVariable('Path', 'User');
		\$items = @();
		if (\$cur) { \$items = \$cur -split ';' | Where-Object { \$_ -ne '' } }
		\$exists = \$items | Where-Object { \$_.TrimEnd('\\') -ieq \$d };
		if (-not \$exists) {
			\$next = (@(\$d) + \$items) -join ';';
			[Environment]::SetEnvironmentVariable('Path', \$next, 'User');
		}
	" >/dev/null 2>&1 || true
}

vb_install_alias_entry() {
	# $1: dest dir, $2: 1 if sudo else 0, $3: alias name (vibeos or vibedos)
	VB_A_DIR="$1"
	VB_A_SUDO="$2"
	VB_A_NAME="$3"
	VB_TMP_ALIAS="${VB_A_DIR}/.${VB_A_NAME}.tmp.$$"
	VB_FINAL_ALIAS="${VB_A_DIR}/${VB_A_NAME}${VB_EXE_EXT}"

	if [ "$VB_OS" = "windows" ]; then
		cp "$VB_STAGED_BIN" "$VB_TMP_ALIAS" || return 1
		chmod 0755 "$VB_TMP_ALIAS" || return 1
		mv -f "$VB_TMP_ALIAS" "$VB_FINAL_ALIAS" || return 1
		return 0
	fi

	if [ "$VB_A_SUDO" -eq 1 ]; then
		vb_run_sudo rm -f "$VB_TMP_ALIAS"
		vb_run_sudo ln -s "vibebox${VB_EXE_EXT}" "$VB_TMP_ALIAS" || return 1
		vb_run_sudo mv -f "$VB_TMP_ALIAS" "$VB_FINAL_ALIAS" || return 1
	else
		rm -f "$VB_TMP_ALIAS"
		ln -s "vibebox${VB_EXE_EXT}" "$VB_TMP_ALIAS" || return 1
		mv -f "$VB_TMP_ALIAS" "$VB_FINAL_ALIAS" || return 1
	fi
}

vb_install_into_dir() {
	# $1: target dir, $2: 1 if using sudo else 0
	VB_DEST_DIR="$1"
	VB_USE_SUDO="$2"
	VB_TMP_BIN="${VB_DEST_DIR}/.vibebox.tmp.$$"
	VB_FINAL_BIN="${VB_DEST_DIR}/vibebox${VB_EXE_EXT}"

	if [ "$VB_USE_SUDO" -eq 1 ]; then
		vb_run_sudo mkdir -p "$VB_DEST_DIR" || return 1
		vb_run_sudo cp "$VB_STAGED_BIN" "$VB_TMP_BIN" || return 1
		vb_run_sudo chmod 0755 "$VB_TMP_BIN" || return 1
		# Smoke-test before replacing an existing binary so an incompatible build never bricks `vibebox update`.
		if ! VB_PRECHECK_OUT="$("$VB_TMP_BIN" --version 2>&1)"; then
			vb_run_sudo rm -f "$VB_TMP_BIN" 2>/dev/null || true
			vb_die "staged binary failed pre-install smoke check (--version): $VB_PRECHECK_OUT"
		fi
		vb_run_sudo mv -f "$VB_TMP_BIN" "$VB_FINAL_BIN" || return 1
	else
		mkdir -p "$VB_DEST_DIR" || return 1
		cp "$VB_STAGED_BIN" "$VB_TMP_BIN" || return 1
		chmod 0755 "$VB_TMP_BIN" || return 1
		if ! VB_PRECHECK_OUT="$("$VB_TMP_BIN" --version 2>&1)"; then
			rm -f "$VB_TMP_BIN" 2>/dev/null || true
			vb_die "staged binary failed pre-install smoke check (--version): $VB_PRECHECK_OUT"
		fi
		mv -f "$VB_TMP_BIN" "$VB_FINAL_BIN" || return 1
	fi

	if [ "$VB_CREATE_SYMLINK" -eq 1 ]; then
		vb_install_alias_entry "$VB_DEST_DIR" "$VB_USE_SUDO" "vibeos" || return 1
		vb_install_alias_entry "$VB_DEST_DIR" "$VB_USE_SUDO" "vibedos" || return 1
	fi

	if [ "$VB_OS" = "windows" ]; then
		vb_windows_add_user_path "$VB_DEST_DIR"
	fi

	VB_INSTALLED_BIN="$VB_FINAL_BIN"
	VB_INSTALLED_DIR="$VB_DEST_DIR"
	return 0
}

vb_cleanup_shadowing_local_bin() {
	# Remove stale copies in ~/.local/bin that shadow a fresh /usr/local/bin install on PATH.
	VB_PRIM_DIR="$1"
	[ -n "${HOME:-}" ] || return 0
	VB_SHADOW_DIR="${HOME%/}/.local/bin"
	[ "$VB_SHADOW_DIR" != "$VB_PRIM_DIR" ] || return 0
	[ -d "$VB_SHADOW_DIR" ] || return 0
	for VB_NAME in vibebox vibedos vibeos; do
		VB_SHADOW_PATH="${VB_SHADOW_DIR}/${VB_NAME}"
		VB_PRIM_PATH="${VB_PRIM_DIR}/${VB_NAME}"
		if [ -e "$VB_SHADOW_PATH" ] || [ -L "$VB_SHADOW_PATH" ]; then
			if [ "$VB_SHADOW_PATH" -ef "$VB_PRIM_PATH" ] 2>/dev/null; then
				continue
			fi
			if [ -e "$VB_PRIM_PATH" ] && rm -f "$VB_SHADOW_PATH" 2>/dev/null; then
				vb_log "removed stale shadowing $VB_SHADOW_PATH (now using $VB_PRIM_PATH)"
			fi
		fi
	done
}

vb_select_and_install() {
	VB_EXPLICIT_DIR=""
	if [ -n "$VB_INSTALL_DIR" ]; then
		VB_EXPLICIT_DIR="$(vb_expand_tilde "$VB_INSTALL_DIR")"
	elif [ -n "$VB_PREFIX" ]; then
		VB_EXPANDED_PREFIX="$(vb_expand_tilde "$VB_PREFIX")"
		VB_EXPLICIT_DIR="${VB_EXPANDED_PREFIX%/}/bin"
	fi

	if [ -n "$VB_EXPLICIT_DIR" ]; then
		if [ "$VB_OS" = "windows" ] || vb_dir_writable_or_creatable "$VB_EXPLICIT_DIR"; then
			vb_install_into_dir "$VB_EXPLICIT_DIR" 0 || vb_die "failed to install into $VB_EXPLICIT_DIR"
			return 0
		fi
		if vb_can_prompt_sudo; then
			vb_log "elevating with sudo to install into $VB_EXPLICIT_DIR..."
			vb_install_into_dir "$VB_EXPLICIT_DIR" 1 || vb_die "failed to install into $VB_EXPLICIT_DIR with sudo"
			return 0
		fi
		vb_die "directory $VB_EXPLICIT_DIR is not writable (re-run with sudo or pass --prefix ~/.local)"
	fi

	if [ "$VB_OS" = "windows" ]; then
		VB_WIN_BIN_DIR="$(vb_windows_default_dir)"
		vb_install_into_dir "$VB_WIN_BIN_DIR" 0 || vb_die "failed to install into $VB_WIN_BIN_DIR"
		return 0
	fi

	if [ "$(id -u 2>/dev/null || printf '1')" = "0" ] || vb_dir_writable_or_creatable "/usr/local/bin"; then
		if vb_install_into_dir "/usr/local/bin" 0; then
			vb_cleanup_shadowing_local_bin "/usr/local/bin"
			return 0
		fi
	elif vb_can_prompt_sudo; then
		vb_log "installing into /usr/local/bin via sudo (pass --prefix ~/.local to install without sudo)..."
		if vb_install_into_dir "/usr/local/bin" 1; then
			vb_cleanup_shadowing_local_bin "/usr/local/bin"
			return 0
		fi
		vb_warn "sudo install into /usr/local/bin did not succeed; falling back to ~/.local/bin"
	fi

	VB_FALLBACK_HOME="${HOME:-}"
	[ -n "$VB_FALLBACK_HOME" ] || vb_die "HOME is not set and /usr/local/bin is not writable; set VIBEBOX_INSTALL_DIR"
	VB_LOCAL_BIN="${VB_FALLBACK_HOME%/}/.local/bin"
	vb_install_into_dir "$VB_LOCAL_BIN" 0 || vb_die "failed to install into $VB_LOCAL_BIN"
}

vb_remove_dir_entries() {
	# $1: dir, $2: 1 if sudo else 0
	VB_R_DIR="$1"
	VB_R_SUDO="$2"
	VB_REMOVED=0
	for VB_NAME in vibebox vibedos vibeos; do
		VB_TARGET_PATH="${VB_R_DIR}/${VB_NAME}${VB_EXE_EXT}"
		if [ -e "$VB_TARGET_PATH" ] || [ -L "$VB_TARGET_PATH" ]; then
			if [ "$VB_R_SUDO" -eq 1 ]; then
				vb_run_sudo rm -f "$VB_TARGET_PATH" || true
			else
				rm -f "$VB_TARGET_PATH" || true
			fi
			vb_log "removed $VB_TARGET_PATH"
			VB_REMOVED=1
		fi
	done
	return 0
}

vb_do_uninstall() {
	if command -v vibebox >/dev/null 2>&1; then
		vibebox service uninstall >/dev/null 2>&1 || true
	fi
	VB_EXPLICIT_DIR=""
	if [ -n "$VB_INSTALL_DIR" ]; then
		VB_EXPLICIT_DIR="$(vb_expand_tilde "$VB_INSTALL_DIR")"
	elif [ -n "$VB_PREFIX" ]; then
		VB_EXPANDED_PREFIX="$(vb_expand_tilde "$VB_PREFIX")"
		VB_EXPLICIT_DIR="${VB_EXPANDED_PREFIX%/}/bin"
	fi

	if [ -n "$VB_EXPLICIT_DIR" ]; then
		if [ -x "${VB_EXPLICIT_DIR}/vibebox${VB_EXE_EXT}" ]; then
			"${VB_EXPLICIT_DIR}/vibebox${VB_EXE_EXT}" service uninstall >/dev/null 2>&1 || true
		fi
		if [ "$VB_OS" != "windows" ] && [ ! -w "$VB_EXPLICIT_DIR" ] && vb_can_prompt_sudo; then
			vb_remove_dir_entries "$VB_EXPLICIT_DIR" 1
		else
			vb_remove_dir_entries "$VB_EXPLICIT_DIR" 0
		fi
		vb_log "uninstall complete"
		return 0
	fi

	if [ "$VB_OS" = "windows" ]; then
		vb_remove_dir_entries "$(vb_windows_default_dir)" 0
	else
		for VB_CAND_DIR in "/usr/local/bin" "${HOME:-/tmp}/.local/bin"; do
			if [ -x "${VB_CAND_DIR}/vibebox" ]; then
				"${VB_CAND_DIR}/vibebox" service uninstall >/dev/null 2>&1 || true
			fi
			if [ -d "$VB_CAND_DIR" ]; then
				if [ ! -w "$VB_CAND_DIR" ] && vb_can_prompt_sudo; then
					vb_remove_dir_entries "$VB_CAND_DIR" 1
				elif [ -w "$VB_CAND_DIR" ]; then
					vb_remove_dir_entries "$VB_CAND_DIR" 0
				fi
			fi
		done
		if [ "$VB_OS" = "linux" ]; then
			VB_DATA_HOME="${XDG_DATA_HOME:-${HOME:-}/.local/share}"
			if [ -n "$VB_DATA_HOME" ]; then
				for VB_DF in al.fracit.vibebox.ui.desktop al.fracit.vibebox.native.desktop al.fracit.vibedos.desktop vibebox.desktop vibeos.desktop vibedos.desktop; do
					rm -f "${VB_DATA_HOME%/}/applications/${VB_DF}" 2>/dev/null || true
				done
				for VB_SZ in 16x16 32x32 48x48 64x64 128x128; do
					for VB_ICON_NAME in vibebox vibeos vibedos; do
						rm -f "${VB_DATA_HOME%/}/icons/hicolor/${VB_SZ}/apps/${VB_ICON_NAME}.png" 2>/dev/null || true
					done
				done
				if command -v update-desktop-database >/dev/null 2>&1; then
					update-desktop-database "${VB_DATA_HOME%/}/applications" >/dev/null 2>&1 || true
				fi
				if command -v gtk-update-icon-cache >/dev/null 2>&1; then
					gtk-update-icon-cache -f -t "${VB_DATA_HOME%/}/icons/hicolor" >/dev/null 2>&1 || true
				fi
			fi
		fi
	fi
	vb_log "uninstall complete"
}

vb_smoke_check() {
	if ! VB_VERSION_OUT="$("$VB_INSTALLED_BIN" --version 2>&1)"; then
		if [ "$VB_OS" = "linux" ] && command -v ldd >/dev/null 2>&1; then
			VB_MISSING_LIBS="$(ldd "$VB_INSTALLED_BIN" 2>/dev/null | grep 'not found' || true)"
			if [ -n "$VB_MISSING_LIBS" ]; then
				vb_warn "missing runtime shared libraries:"
				printf '%s\n' "$VB_MISSING_LIBS" >&2
				if command -v apt-get >/dev/null 2>&1; then
					vb_warn "install runtime dependencies with: sudo apt-get update && sudo apt-get install -y libgtk-4-1 libbrotli1"
				elif command -v dnf >/dev/null 2>&1; then
					vb_warn "install runtime dependencies with: sudo dnf install -y gtk4 brotli"
				elif command -v pacman >/dev/null 2>&1; then
					vb_warn "install runtime dependencies with: sudo pacman -S --needed gtk4 brotli"
				fi
			fi
		fi
		vb_die "installed binary failed smoke check ($VB_INSTALLED_BIN --version): $VB_VERSION_OUT"
	fi
	"$VB_INSTALLED_BIN" --help >/dev/null 2>&1 || vb_die "installed binary failed --help smoke check"
	"$VB_INSTALLED_BIN" list >/dev/null 2>&1 || vb_die "installed binary failed 'vibebox list' smoke check"
	if [ "$VB_CREATE_SYMLINK" -eq 1 ]; then
		"${VB_INSTALLED_DIR}/vibedos${VB_EXE_EXT}" --version >/dev/null 2>&1 || vb_die "installed vibedos failed --version smoke check"
		"${VB_INSTALLED_DIR}/vibeos${VB_EXE_EXT}" --version >/dev/null 2>&1 || vb_die "installed vibeos failed --version smoke check"
	fi
	vb_log "verified $VB_VERSION_OUT at $VB_INSTALLED_BIN"
}

vb_download_icon() {
	# $1: URL, $2: destination path
	VB_ICON_URL="$1"
	VB_ICON_DEST="$2"
	VB_ICON_TMP="${VB_ICON_DEST}.tmp"
	if command -v curl >/dev/null 2>&1; then
		if curl -fsSL "$VB_ICON_URL" -o "$VB_ICON_TMP" 2>/dev/null && [ -s "$VB_ICON_TMP" ]; then
			mv -f "$VB_ICON_TMP" "$VB_ICON_DEST"
			chmod 0644 "$VB_ICON_DEST" 2>/dev/null || true
			return 0
		fi
	elif command -v wget >/dev/null 2>&1; then
		if wget -qO "$VB_ICON_TMP" "$VB_ICON_URL" 2>/dev/null && [ -s "$VB_ICON_TMP" ]; then
			mv -f "$VB_ICON_TMP" "$VB_ICON_DEST"
			chmod 0644 "$VB_ICON_DEST" 2>/dev/null || true
			return 0
		fi
	fi
	rm -f "$VB_ICON_TMP" 2>/dev/null || true
	return 1
}

vb_setup_desktop_entries() {
	if [ "$VB_OS" != "linux" ] || [ "$VB_CREATE_DESKTOP" -ne 1 ]; then
		return 0
	fi
	VB_TARGET_HOME="${HOME:-}"
	if [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != "root" ]; then
		VB_SUDO_HOME="$(getent passwd "$SUDO_USER" 2>/dev/null | cut -d: -f6 || true)"
		if [ -n "$VB_SUDO_HOME" ] && [ -d "$VB_SUDO_HOME" ]; then
			VB_TARGET_HOME="$VB_SUDO_HOME"
		fi
	fi
	VB_DATA_HOME="${XDG_DATA_HOME:-${VB_TARGET_HOME%/}/.local/share}"
	[ -n "$VB_DATA_HOME" ] || return 0
	VB_APPS_DIR="${VB_DATA_HOME%/}/applications"
	VB_HICOLOR_DIR="${VB_DATA_HOME%/}/icons/hicolor"
	mkdir -p "$VB_APPS_DIR" \
		"${VB_HICOLOR_DIR}/16x16/apps" \
		"${VB_HICOLOR_DIR}/32x32/apps" \
		"${VB_HICOLOR_DIR}/48x48/apps" \
		"${VB_HICOLOR_DIR}/64x64/apps" \
		"${VB_HICOLOR_DIR}/128x128/apps" 2>/dev/null || {
		vb_warn "could not create $VB_APPS_DIR; skipping .desktop shortcuts"
		return 0
	}
	VB_SITE_URL="${VB_BASE_URL%/vibebox}"
	if [ -n "$VB_SITE_URL" ]; then
		for VB_APP_ICON in vibebox vibeos vibedos; do
			for VB_SZ in 16 32 48 64 128; do
				vb_download_icon "${VB_SITE_URL}/vibebox-icons/${VB_APP_ICON}_${VB_SZ}px.png" "${VB_HICOLOR_DIR}/${VB_SZ}x${VB_SZ}/apps/${VB_APP_ICON}.png" || true
			done
		done
	fi
	VB_BOX_ICON_64="${VB_HICOLOR_DIR}/64x64/apps/vibebox.png"
	VB_OS_ICON_64="${VB_HICOLOR_DIR}/64x64/apps/vibeos.png"
	VB_DOS_ICON_64="${VB_HICOLOR_DIR}/64x64/apps/vibedos.png"
	VB_BOX_ICON_REF="vibebox"
	VB_OS_ICON_REF="vibeos"
	VB_DOS_ICON_REF="vibedos"
	[ -s "$VB_BOX_ICON_64" ] && VB_BOX_ICON_REF="$VB_BOX_ICON_64"
	[ -s "$VB_OS_ICON_64" ] && VB_OS_ICON_REF="$VB_OS_ICON_64"
	[ -s "$VB_DOS_ICON_64" ] && VB_DOS_ICON_REF="$VB_DOS_ICON_64"
	# Remove legacy mismatched desktop entries so launchers do not show duplicates.
	rm -f "${VB_APPS_DIR}/vibebox.desktop" "${VB_APPS_DIR}/vibeos.desktop" "${VB_APPS_DIR}/vibedos.desktop" 2>/dev/null || true
	# Filenames and StartupWMClass match GTK4 application_id values in vbui/mod.rs and native/window.rs.
	cat > "${VB_APPS_DIR}/al.fracit.vibebox.ui.desktop" <<EOF
[Desktop Entry]
Version=1.0
Type=Application
Name=vibeBox
Comment=vibeBox VM Manager
TryExec=${VB_INSTALLED_BIN}
Exec=${VB_INSTALLED_BIN}
Icon=${VB_BOX_ICON_REF}
Terminal=false
Categories=System;Emulator;
StartupWMClass=al.fracit.vibebox.ui
EOF
	chmod 0644 "${VB_APPS_DIR}/al.fracit.vibebox.ui.desktop" 2>/dev/null || true
	if [ "$VB_CREATE_SYMLINK" -eq 1 ]; then
		cat > "${VB_APPS_DIR}/al.fracit.vibebox.native.desktop" <<EOF
[Desktop Entry]
Version=1.0
Type=Application
Name=vibeOS
Comment=vibeOS Desktop
TryExec=${VB_INSTALLED_DIR}/vibeos${VB_EXE_EXT}
Exec=${VB_INSTALLED_DIR}/vibeos${VB_EXE_EXT}
Icon=${VB_OS_ICON_REF}
Terminal=false
Categories=System;Emulator;
StartupWMClass=al.fracit.vibebox.native
EOF
		chmod 0644 "${VB_APPS_DIR}/al.fracit.vibebox.native.desktop" 2>/dev/null || true
		cat > "${VB_APPS_DIR}/al.fracit.vibedos.desktop" <<EOF
[Desktop Entry]
Version=1.0
Type=Application
Name=vibeDOS
Comment=vibeDOS Machine Runner
TryExec=${VB_INSTALLED_DIR}/vibedos${VB_EXE_EXT}
Exec=${VB_INSTALLED_DIR}/vibedos${VB_EXE_EXT}
Icon=${VB_DOS_ICON_REF}
Terminal=false
Categories=System;Emulator;
StartupWMClass=al.fracit.vibedos
EOF
		chmod 0644 "${VB_APPS_DIR}/al.fracit.vibedos.desktop" 2>/dev/null || true
	fi
	if command -v gtk-update-icon-cache >/dev/null 2>&1; then
		gtk-update-icon-cache -f -t "$VB_HICOLOR_DIR" >/dev/null 2>&1 || true
	fi
	if command -v update-desktop-database >/dev/null 2>&1; then
		update-desktop-database "$VB_APPS_DIR" >/dev/null 2>&1 || true
	fi
	if command -v kbuildsycoca6 >/dev/null 2>&1; then
		kbuildsycoca6 >/dev/null 2>&1 || true
	elif command -v kbuildsycoca5 >/dev/null 2>&1; then
		kbuildsycoca5 >/dev/null 2>&1 || true
	fi
	vb_log "installed desktop shortcuts in $VB_APPS_DIR"
}

vb_setup_service() {
	if [ "$VB_SERVICE_MODE" = "no" ]; then
		return 0
	fi
	vb_log "registering userspace daemon (vibebox service install)..."
	if VB_SVC_OUT="$("$VB_INSTALLED_BIN" service install 2>&1)"; then
		vb_log "$VB_SVC_OUT"
	else
		if [ "$VB_SERVICE_MODE" = "require" ]; then
			vb_die "vibebox service install failed: $VB_SVC_OUT"
		fi
		vb_warn "skipping userspace daemon autostart ($VB_SVC_OUT)"
	fi
}

vb_check_path() {
	case ":${PATH:-}:" in
		*":${VB_INSTALLED_DIR}:"*)
			;;
		*)
			vb_log ""
			vb_log "note: ${VB_INSTALLED_DIR} is not currently in your PATH."
			if [ "$VB_OS" = "windows" ]; then
				vb_log "open a new terminal so User PATH takes effect, or run:"
			else
				vb_log "add it to your shell profile (~/.profile, ~/.bashrc, or ~/.zshrc):"
			fi
			vb_log "  export PATH=\"${VB_INSTALLED_DIR}:\$PATH\""
			;;
	esac
}

main() {
	trap 'vb_cleanup' EXIT INT TERM HUP
	VB_TMPDIR="$(mktemp -d "${TMPDIR:-/tmp}/vibebox-install.XXXXXX")"

	vb_detect_platform

	if [ "$VB_UNINSTALL" -eq 1 ]; then
		vb_do_uninstall
		return 0
	fi

	VB_HAVE_BIN=0
	if [ "$VB_FROM_SOURCE" = "1" ]; then
		vb_build_from_source
		VB_HAVE_BIN=1
	else
		if vb_try_prebuilt; then
			VB_HAVE_BIN=1
		elif [ "$VB_ALLOW_SOURCE_FALLBACK" -eq 1 ]; then
			vb_log "no prebuilt archive published for $VB_TARGET; falling back to cargo source build..."
			vb_build_from_source
			VB_HAVE_BIN=1
		else
			vb_die "no prebuilt archive found for $VB_TARGET at $VB_BASE_URL (and --no-source-fallback was set)"
		fi
	fi

	[ "$VB_HAVE_BIN" -eq 1 ] || vb_die "failed to prepare vibebox binary"

	vb_select_and_install
	vb_smoke_check
	vb_setup_service
	vb_setup_desktop_entries
	if [ "$VB_OS" != "windows" ]; then
		"$VB_INSTALLED_BIN" completions --install >/dev/null 2>&1 || true
	fi

	if [ "$VB_CREATE_SYMLINK" -eq 1 ]; then
		vb_log "installed ${VB_INSTALLED_BIN}, ${VB_INSTALLED_DIR}/vibedos${VB_EXE_EXT}, and ${VB_INSTALLED_DIR}/vibeos${VB_EXE_EXT}"
	else
		vb_log "installed ${VB_INSTALLED_BIN}"
	fi
	vb_log "try: vibedos list | vibeos --help | vibebox list"
	vb_check_path
}

main

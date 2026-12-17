#!/bin/sh
# POSIX /bin/sh installer for the vibebox CLI (Linux and macOS).
#
# Usage:
#   curl -fsSL <origin>/vibebox/install.sh | sh
#   curl -fsSL <origin>/vibebox/install.sh | sh -s -- --prefix ~/.local --no-service
#
# Environment variables:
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

VB_BASE_URL="${VIBEBOX_BASE_URL:-$VB_DEFAULT_BASE_URL}"
VB_GIT_URL="${VIBEBOX_GIT_URL:-$VB_DEFAULT_GIT_URL}"
VB_INSTALL_DIR="${VIBEBOX_INSTALL_DIR:-}"
VB_PREFIX="${VIBEBOX_PREFIX:-}"
VB_FROM_SOURCE="${VIBEBOX_FROM_SOURCE:-0}"
VB_ALLOW_SOURCE_FALLBACK=1
VB_CREATE_SYMLINK=1
VB_SERVICE_MODE="auto"

case "${VIBEBOX_NO_SERVICE:-0}" in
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

Install the vibebox CLI and vibeos symlink on Linux or macOS.

Options:
  --dir <DIR>             Install binaries directly into DIR
  --prefix <PREFIX>       Install binaries into PREFIX/bin (for example ~/.local)
  --base-url <URL>        Base URL for prebuilt vibebox archives
  --from-source           Build vibebox from source with cargo instead of downloading
  --no-source-fallback    Do not fall back to cargo build when no prebuilt archive exists
  --service               Require userspace daemon setup (vibebox service install)
  --no-service            Skip userspace daemon setup
  --no-symlink            Do not create the vibeos symlink next to vibebox
  --repo <GIT_URL>        Git URL for source fallback (default: $VB_DEFAULT_GIT_URL)
  -h, --help              Show this help text

Environment variables:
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

	case "$VB_UNAME_S" in
		Linux)
			VB_OS="linux"
			;;
		Darwin)
			VB_OS="darwin"
			;;
		*)
			vb_die "unsupported operating system: $VB_UNAME_S (supported: Linux, macOS)"
			;;
	esac

	case "$VB_UNAME_M" in
		x86_64|amd64)
			VB_ARCH="x86_64"
			;;
		aarch64|arm64)
			if [ "$VB_OS" = "darwin" ]; then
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
	vb_die "neither curl nor wget is installed"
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
	if command -v openssl >/dev/null 2>&1; then
		openssl dgst -sha256 "$1" | awk '{print tolower($NF)}'
		return 0
	fi
	vb_die "no SHA-256 tool found (expected sha256sum, shasum, or openssl)"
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
		BEGIN { ok = 1; has_archive = 0; has_bin = 0; rows = 0 }
		/^[[:space:]]*$/ || /^[[:space:]]*#/ { next }
		{
			rows++
			if ($1 !~ /^[0-9a-fA-F]{64}$/ || NF != 2) {
				ok = 0
				exit 1
			}
			if ($2 == "vibebox.tar.xz") has_archive = 1
			else if ($2 == "vibebox") has_bin = 1
			else if ($2 !~ /^vibebox\.tar\.xz\.part-[a-z0-9]+$/) {
				ok = 0
				exit 1
			}
		}
		END {
			if (!ok || rows < 2 || !has_archive || !has_bin) exit 1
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

	VB_ARCHIVE_SHA="$(awk '$2 == "vibebox.tar.xz" { print tolower($1); exit }' "$VB_MANIFEST_FILE")"
	VB_BINARY_SHA="$(awk '$2 == "vibebox" { print tolower($1); exit }' "$VB_MANIFEST_FILE")"
	VB_PARTS_FILE="$VB_TMPDIR/parts.list"
	awk '$2 ~ /^vibebox\.tar\.xz\.part-/ { print tolower($1) " " $2 }' "$VB_MANIFEST_FILE" > "$VB_PARTS_FILE"

	VB_ARCHIVE_PATH="$VB_TMPDIR/vibebox.tar.xz"
	rm -f "$VB_ARCHIVE_PATH"

	if [ -s "$VB_PARTS_FILE" ]; then
		VB_PART_COUNT="$(awk 'END { print NR }' "$VB_PARTS_FILE")"
		vb_log "downloading prebuilt vibebox ($VB_TARGET) in $VB_PART_COUNT verified chunks from $VB_RESOLVED_BASE..."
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
		VB_ARCHIVE_URL="${VB_RESOLVED_BASE}/bin/${VB_TARGET}/vibebox.tar.xz"
		vb_log "downloading prebuilt vibebox ($VB_TARGET) from $VB_ARCHIVE_URL..."
		vb_fetch "$VB_ARCHIVE_URL" "$VB_ARCHIVE_PATH" || vb_die "failed to download $VB_ARCHIVE_URL"
	fi

	vb_log "verifying archive SHA-256 ($VB_ARCHIVE_SHA)..."
	vb_verify_sha256 "$VB_ARCHIVE_PATH" "$VB_ARCHIVE_SHA" "vibebox.tar.xz"

	VB_EXTRACT_DIR="$VB_TMPDIR/extract"
	vb_log "extracting vibebox.tar.xz..."
	if ! vb_extract_tar_xz "$VB_ARCHIVE_PATH" "$VB_EXTRACT_DIR"; then
		rm -f "$VB_ARCHIVE_PATH"
		if [ "$VB_ALLOW_SOURCE_FALLBACK" -eq 1 ]; then
			vb_warn "no xz extractor found (xz, unxz, tar -J, or python3); falling back to source build"
			return 1
		fi
		vb_die "cannot extract vibebox.tar.xz: install xz-utils (Linux) or xz (macOS)"
	fi
	rm -f "$VB_ARCHIVE_PATH"

	VB_STAGED_BIN="$VB_EXTRACT_DIR/vibebox"
	[ -f "$VB_STAGED_BIN" ] || vb_die "archive did not contain vibebox binary"
	vb_verify_sha256 "$VB_STAGED_BIN" "$VB_BINARY_SHA" "vibebox binary"
	chmod 0755 "$VB_STAGED_BIN"
	return 0
}

vb_print_build_deps_hint() {
	if [ "$VB_OS" = "darwin" ]; then
		vb_warn "required macOS build packages (Homebrew): brew install cmake ninja pkg-config gtk4"
	elif command -v apt-get >/dev/null 2>&1; then
		vb_warn "required Debian/Ubuntu packages: sudo apt-get install -y build-essential cmake ninja-build pkg-config libgtk-4-dev libbrotli-dev"
	elif command -v dnf >/dev/null 2>&1; then
		vb_warn "required Fedora packages: sudo dnf install -y gcc gcc-c++ cmake ninja-build pkgconf-pkg-config gtk4-devel brotli-devel"
	elif command -v pacman >/dev/null 2>&1; then
		vb_warn "required Arch packages: sudo pacman -S --needed base-devel cmake ninja pkgconf gtk4 brotli"
	fi
}

vb_build_from_source() {
	vb_log "building vibebox ($VB_TARGET) from source via cargo..."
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
	VB_STAGED_BIN="$VB_TMPDIR/extract/vibebox"
	cp "$VB_CARGO_OUT/release/vibebox" "$VB_STAGED_BIN"
	chmod 0755 "$VB_STAGED_BIN"
}

vb_can_prompt_sudo() {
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

vb_install_into_dir() {
	# $1: target dir, $2: 1 if using sudo else 0
	VB_DEST_DIR="$1"
	VB_USE_SUDO="$2"
	VB_TMP_BIN="${VB_DEST_DIR}/.vibebox.tmp.$$"
	VB_FINAL_BIN="${VB_DEST_DIR}/vibebox"
	VB_TMP_LINK="${VB_DEST_DIR}/.vibeos.tmp.$$"
	VB_FINAL_LINK="${VB_DEST_DIR}/vibeos"

	if [ "$VB_USE_SUDO" -eq 1 ]; then
		vb_run_sudo mkdir -p "$VB_DEST_DIR" || return 1
		vb_run_sudo cp "$VB_STAGED_BIN" "$VB_TMP_BIN" || return 1
		vb_run_sudo chmod 0755 "$VB_TMP_BIN" || return 1
		vb_run_sudo mv -f "$VB_TMP_BIN" "$VB_FINAL_BIN" || return 1
		if [ "$VB_CREATE_SYMLINK" -eq 1 ]; then
			vb_run_sudo rm -f "$VB_TMP_LINK"
			vb_run_sudo ln -s vibebox "$VB_TMP_LINK" || return 1
			vb_run_sudo mv -f "$VB_TMP_LINK" "$VB_FINAL_LINK" || return 1
		fi
	else
		mkdir -p "$VB_DEST_DIR" || return 1
		cp "$VB_STAGED_BIN" "$VB_TMP_BIN" || return 1
		chmod 0755 "$VB_TMP_BIN" || return 1
		mv -f "$VB_TMP_BIN" "$VB_FINAL_BIN" || return 1
		if [ "$VB_CREATE_SYMLINK" -eq 1 ]; then
			rm -f "$VB_TMP_LINK"
			ln -s vibebox "$VB_TMP_LINK" || return 1
			mv -f "$VB_TMP_LINK" "$VB_FINAL_LINK" || return 1
		fi
	fi
	VB_INSTALLED_BIN="$VB_FINAL_BIN"
	VB_INSTALLED_DIR="$VB_DEST_DIR"
	return 0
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
		if vb_dir_writable_or_creatable "$VB_EXPLICIT_DIR"; then
			vb_install_into_dir "$VB_EXPLICIT_DIR" 0 || vb_die "failed to install vibebox into $VB_EXPLICIT_DIR"
			return 0
		fi
		if vb_can_prompt_sudo; then
			vb_log "elevating with sudo to install into $VB_EXPLICIT_DIR..."
			vb_install_into_dir "$VB_EXPLICIT_DIR" 1 || vb_die "failed to install vibebox into $VB_EXPLICIT_DIR with sudo"
			return 0
		fi
		vb_die "directory $VB_EXPLICIT_DIR is not writable (re-run with sudo or pass --prefix ~/.local)"
	fi

	if [ "$(id -u 2>/dev/null || printf '1')" = "0" ] || vb_dir_writable_or_creatable "/usr/local/bin"; then
		if vb_install_into_dir "/usr/local/bin" 0; then
			return 0
		fi
	elif vb_can_prompt_sudo; then
		vb_log "installing into /usr/local/bin via sudo (pass --prefix ~/.local to install without sudo)..."
		if vb_install_into_dir "/usr/local/bin" 1; then
			return 0
		fi
		vb_warn "sudo install into /usr/local/bin did not succeed; falling back to ~/.local/bin"
	fi

	VB_FALLBACK_HOME="${HOME:-}"
	[ -n "$VB_FALLBACK_HOME" ] || vb_die "HOME is not set and /usr/local/bin is not writable; set VIBEBOX_INSTALL_DIR"
	VB_LOCAL_BIN="${VB_FALLBACK_HOME%/}/.local/bin"
	vb_install_into_dir "$VB_LOCAL_BIN" 0 || vb_die "failed to install vibebox into $VB_LOCAL_BIN"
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
	vb_log "verified $VB_VERSION_OUT at $VB_INSTALLED_BIN"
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
			vb_log "add it to your shell profile (~/.profile, ~/.bashrc, or ~/.zshrc):"
			vb_log "  export PATH=\"${VB_INSTALLED_DIR}:\$PATH\""
			;;
	esac
}

main() {
	trap 'vb_cleanup' EXIT INT TERM HUP
	VB_TMPDIR="$(mktemp -d "${TMPDIR:-/tmp}/vibebox-install.XXXXXX")"

	vb_detect_platform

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

	if [ "$VB_CREATE_SYMLINK" -eq 1 ]; then
		vb_log "installed ${VB_INSTALLED_BIN} and ${VB_INSTALLED_DIR}/vibeos"
	else
		vb_log "installed ${VB_INSTALLED_BIN}"
	fi
	vb_log "try: vibebox list"
	vb_check_path
}

main

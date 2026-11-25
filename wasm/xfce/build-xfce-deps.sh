#!/usr/bin/env bash
# Build real upstream XFCE support libraries for wasm32 (plan step P0B).
#
# Order: libxfce4util, xfconf (libxfconf-0), the staged GTK 3 Broadway
# development files, libxfce4ui (+libxfce4kbd-private), garcon (garcon-1 and
# garcon-gtk3-1), libxfce4windowing (+ui) with a Broadway backend, then a
# configure probe of upstream xfce4-session and xfce4-panel. Every library
# is configured with upstream Meson against the canonical wasm32 target
# prefix from build-gtk3-broadway.sh; the patches are pinned files in
# patches/ or documented inline. Nothing is satisfied with invented
# pkg-config files, stub symbols or no-op window APIs. When upstream refuses
# to configure, the exact refusal is recorded as BLOCKED and the run
# continues.
#
# Other builds link against .parity/xfce-deps/prefix while this one runs,
# so nothing is installed there directly: Meson configures every project
# for /usr and /etc, the layout of the vibeOS root file systems (compiled-in
# paths name those, never .parity), and installs into a staging copy of the
# prefix (meson install --destdir, usr_destdir below), the smokes run
# against the staging copy,
# and only a run without FAIL or UNEXPECTED swaps it into place with one
# rename (renameat2 RENAME_EXCHANGE). The stage markers live inside the
# prefix, so they always describe the prefix they are in. The diagnostic
# builds of stage 7 are published the same way (a symlink replaced by a
# rename), and re-extracted sources are exchanged, not deleted first.
#
# Usage: build-xfce-deps.sh [--dry-run|--gtk-stage]
#   --dry-run    verify toolchain, target prefix and source pins, build nothing
#   --gtk-stage  only restage GTK (stage 3) from the current gtk-build and run
#                its link smoke; the prefix is not touched (after a GTK rebuild)
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$root/../.." && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
dry_run=0
gtk_stage_only=0
if [[ "${1:-}" == '--dry-run' && "$#" -eq 1 ]]; then
	dry_run=1
elif [[ "${1:-}" == '--gtk-stage' && "$#" -eq 1 ]]; then
	gtk_stage_only=1
elif [[ "$#" -ne 0 ]]; then
	echo 'Usage: build-xfce-deps.sh [--dry-run|--gtk-stage]' >&2
	exit 2
fi

work="$repo/.parity/xfce-deps"
gtk3="$repo/.parity/xfce-gtk3-build"
merged="$gtk3/merged-prefix/lib"
tools_pc="$gtk3/pkgconfig-tools"
gtk_build="$gtk3/gtk-build"
cross="$demo/tooling/emscripten.cross"
# live: the prefix other builds use; prefix: this run's staging copy of it,
# under $stage_root, where usr_destdir () installs
live="$work/prefix"
stage_root="$work/staging"
prefix="$stage_root$live"
gtk_stage="$work/gtk-stage"
# the wasm32 X.Org libICE and libSM (with the vibeOS wasm Xtrans transport)
# for libxfce4ui's XfceSMClient: build-session-wasm.sh --stage=1
xorg="${XFCE_XORG_PREFIX:-$repo/.parity/xfce-session-wasm/prefix}"
jobs=4

# Source pins: name version archive-url sha256 git-tag-commit.
# The SHA-256 values were taken from archive.xfce.org on November 22, 2026,
# and each archive's contents were compared with the matching gitlab.xfce.org
# tag snapshot (identical sources, release tarballs add only generated files).
pins=(
	'libxfce4util 4.21.0 https://archive.xfce.org/src/xfce/libxfce4util/4.21/libxfce4util-4.21.0.tar.xz 205677cb96b778e5079eeac80f3a636d2a909b08fcf2aa05bfe4513c69c27f29 af5f49d889cb55483c36ca8b20f11913da26b325'
	'xfconf 4.21.2 https://archive.xfce.org/src/xfce/xfconf/4.21/xfconf-4.21.2.tar.xz 99aa4366e909ba7b9f746aba48b610b9e9d2933aeb283c7fa5f37a7c3dc7a3a6 a6f0a7aa9073f9d8a0935cee73c0da52b6e49660'
	'garcon 4.21.0 https://archive.xfce.org/src/xfce/garcon/4.21/garcon-4.21.0.tar.xz 3acc3f6b81059199f4e6646da7b6ca39edf84ea90dd3ff87088ffca6aa108269 8ffd94b7c6a392501ed66e4c44dcf3b539079caa'
	'libxfce4ui 4.21.9 https://archive.xfce.org/src/xfce/libxfce4ui/4.21/libxfce4ui-4.21.9.tar.xz d2072e0c3c27e39e1c38050c660f34806e34e8b1abba660684db586f8c4f7142 9e5b8a1efbd887821d451bb68d582bdeee2c5e7b'
	'libxfce4windowing 4.20.7 https://archive.xfce.org/src/xfce/libxfce4windowing/4.20/libxfce4windowing-4.20.7.tar.bz2 01320b279648ab5b13263f8d260bc5958be599e1eaac77c4503598dfcf96c8bb e288652b65a103c64161307281116b838c5df643'
)

# vibeOS patches and the upstream GTK header the Broadway backend speaks.
ui_patch="$root/patches/libxfce4ui-4.21.9-broadway.patch"
xfw_patch="$root/patches/libxfce4windowing-4.20.7-broadway.patch"
broadway_protocol="$demo/upstream/gtk3/gdk/broadway/broadway-protocol.h"
file_pins=(
	"$ui_patch 18cdd2e7d89ace182a58ffcebf497b288f68aac388a1b81889dc6d770d3ba92d"
	"$xfw_patch d5e80ad6fef5b77916a25d32ddad4c4a3a7c649f22f72f5f4b011cdc43faef2f"
	"$broadway_protocol be974a2a0f4f2ae48e8cc5aea156749faa3bdbd7518330181c2af783eaeb7391"
)
# Upstream applications probed in stage 7 (xfce-demo sibling checkouts).
session_commit='f6e8535b698fa8ade9ba8c304920131bbf4b1b4e'
panel_commit='e801d6e2c99fb599a882041fe1f10dc2a52097c8'
# Host msgfmt (a native code generator, like glib-compile-resources in
# build-gtk3-broadway.sh) for the stage 7 probe only.
gettext_url='https://deb.debian.org/debian/pool/main/g/gettext/gettext_0.23.1-2_amd64.deb'
gettext_sha='25293e75989db79a1d4a6b942674b0e7243da54a0985f8d9df1b345d255d262b'

# Upstream Xfce desktop entries used as garcon smoke fixtures. These files
# come from the sibling xfce-demo checkouts (xfce4-panel e801d6e2,
# xfce4-session f6e8535b) and are fingerprinted here.
fixture_pins=(
	"$demo/upstream/xfce4-panel/panel-preferences.desktop.in c00cdd7870531e875a79a566af536fe41a03aa9d3c7f3d53a0f137f54b3c59c3"
	"$demo/upstream/xfce4-session/settings/xfce4-session-settings.desktop.in 95a91d0fd5d6608e46a9659fd9fe46fc06ebd9cb99578b5f153072625d4fb222"
	"$demo/upstream/xfce4-session/xfce4-session-logout/xfce4-session-logout.desktop.in b6b4efbbf99cc656034e807391431b65048d7e42d44c83f125c0bf120be90b6e"
)

missing=0
for required in "$cross" "$demo/toolchains/emsdk/emsdk_env.sh" \
	"$merged/pkgconfig/gio-2.0.pc" "$merged/pkgconfig/glib-2.0.pc" \
	"$merged/pkgconfig/gdk-pixbuf-2.0.pc" "$merged/pkgconfig/pangocairo.pc" \
	"$merged/pkgconfig/atk.pc" "$merged/pkgconfig/epoxy.pc" \
	"$merged/glib-2.0/include/glibconfig.h" "$tools_pc/gio-2.0.pc" \
	"$gtk_build/gtk/libgtk-3.a" "$gtk_build/gdk/libgdk-3.a" \
	"$gtk_build/gtk+-3.0.pc" "$gtk_build/meson-info/intro-installed.json" \
	"$root/xfce-util-smoke.c" "$root/xfconf-types-smoke.c" "$root/garcon-menu-smoke.c" \
	"$root/libxfce4ui-smoke.c" "$root/garcon-gtk-smoke.c" "$root/smclient-wasm/xfce-sm-client-smoke.c" \
	"$root/xfw-broadway/broadway-toplevel-protocol.h" \
	"$root/xfw-broadway/libxfce4windowing/xfw-screen-broadway.c"; do
	if [[ ! -s "$required" ]]; then
		echo "MISSING $required" >&2
		missing=1
	fi
done
xorg_inputs=("$xorg/lib/pkgconfig/sm.pc" "$xorg/lib/pkgconfig/ice.pc" "$xorg/share/pkgconfig/xproto.pc"
	"$xorg/lib/libSM.a" "$xorg/lib/libICE.a" "$xorg/include/X11/SM/SMlib.h" "$xorg/include/X11/ICE/ICElib.h")
for required in "${xorg_inputs[@]}"; do
	if [[ ! -s "$required" ]]; then
		echo "MISSING $required (run bash wasm/xfce/session-wasm/build-session-wasm.sh --stage=1)" >&2
		missing=1
	fi
done
for f in "${fixture_pins[@]}" "${file_pins[@]}"; do
	printf '%s  %s\n' "${f##* }" "${f% *}" | sha256sum --check --status 2>/dev/null || {
		echo "MISSING or changed pinned file ${f% *}" >&2
		missing=1
	}
done
for commit in "$demo/upstream/xfce4-session $session_commit" "$demo/upstream/xfce4-panel $panel_commit"; do
	git -C "${commit% *}" cat-file -e "${commit##* }^{commit}" 2>/dev/null || {
		echo "MISSING commit ${commit##* } in ${commit% *}" >&2
		missing=1
	}
done
for tool in meson ninja pkg-config sha256sum curl tar patch python3 sed grep git dpkg-deb; do
	command -v "$tool" >/dev/null || { echo "MISSING host tool $tool" >&2; missing=1; }
done
[[ "$missing" == 0 ]] || { echo 'Run wasm/xfce/build-gtk3-broadway.sh first.' >&2; exit 1; }
echo 'PASS toolchain, canonical wasm32 prefix and GTK3 Broadway archives present'

# Verify (or, outside dry runs, fetch then verify) every pinned archive.
mkdir -p "$work/sources" 2>/dev/null || true
pin_failed=0
for line in "${pins[@]}"; do
	read -r name version url sha tag <<< "$line"
	archive="$work/sources/${url##*/}"
	if [[ ! -s "$archive" ]]; then
		if [[ "$dry_run" == 1 ]]; then
			echo "PIN $name $version not cached (would fetch $url)"
			continue
		fi
		curl -fLsS --retry 2 --max-time 300 "$url" -o "$archive.part"
		mv -- "$archive.part" "$archive"
	fi
	if printf '%s  %s\n' "$sha" "$archive" | sha256sum --check --status; then
		echo "PIN $name $version sha256=$sha tag-commit=$tag OK"
	else
		echo "PIN $name $version SHA-256 MISMATCH: $archive" >&2
		pin_failed=1
	fi
done
[[ "$pin_failed" == 0 ]] || exit 1

if [[ "$dry_run" == 1 ]]; then
	echo 'DRY RUN ONLY: nothing extracted, configured or compiled'
	echo "Work directory: $work"
	echo '1. libxfce4util 4.21.0: Meson static build, install to prefix, xfce-util-smoke under Node'
	echo '2. xfconf 4.21.2: libxfconf-0 + xfconf-query, xfconf-types-smoke and xfconf-query --version'
	echo '3. Stage the real GTK 3.24.53 Broadway headers, archives and pkg-config files, link-check them'
	echo '   (copied from gtk-build per meson-info/intro-installed.json, prefix rewritten)'
	echo '4. libxfce4ui 4.21.9 + libxfce4kbd-private-3 with patches/libxfce4ui-4.21.9-broadway.patch,'
	echo "   XfceSMClient with libSM $(PKG_CONFIG_LIBDIR="$xorg/lib/pkgconfig:$xorg/share/pkgconfig" pkg-config --modversion sm) and libICE $(PKG_CONFIG_LIBDIR="$xorg/lib/pkgconfig:$xorg/share/pkgconfig" pkg-config --modversion ice) from $xorg,"
	echo '   libxfce4ui-smoke and smclient-wasm/xfce-sm-client-smoke under Node'
	echo '5. garcon 4.21.0: garcon-1 and garcon-gtk3-1 (one documented inline Meson patch),'
	echo '   garcon-menu-smoke parses the upstream xfce-applications.menu, garcon-gtk-smoke under Node'
	echo '6. libxfce4windowing 4.20.7 + libxfce4windowingui with patches/libxfce4windowing-4.20.7-broadway.patch'
	echo '   and the Broadway backend in xfw-broadway/libxfce4windowing (Chromium smoke: xfw-broadway/)'
	echo "7. xfce4-session ${session_commit:0:8} and xfce4-panel ${panel_commit:0:8}: unmodified Meson configure"
	echo '   (expected BLOCKED on X11/Wayland), then a DIAGNOSTIC build past that check'
	echo "Installs into $prefix; only a run without FAIL or UNEXPECTED swaps it with $live"
	exit 0
fi

# Writes a file other builds may read at any moment: a new file, then a rename.
write_atomic() {
	local target="$1"
	cat > "$target.new.$$"
	mv -f -- "$target.new.$$" "$target"
}

mkdir -p "$work"
# Emscripten emits CommonJS glue; vibeOS's package.json says type=module.
printf '{"type":"commonjs"}\n' | write_atomic "$work/package.json"
log="$work/logs"
mkdir -p "$log"

# The staging prefix starts as a copy of the live one. Only the .pc files
# name the prefix they are in (they are rewritten to the staging path here
# and back before the swap); compiled-in paths name /usr and /etc.
pc_rewrite() {
	local from="$1" to="$2"
	find "$prefix/lib/pkgconfig" -maxdepth 1 -type f -name '*.pc' \
		-exec sed -i "s|${from//./\\.}|$to|g" {} +
}
pc_to_staging() {
	pc_rewrite "$prefix" "$live"
	pc_rewrite "$live" "$prefix"
}
stage_markers=(util xfconf libxfce4ui garcon-gtk libxfce4windowing)
if [[ "$gtk_stage_only" == 0 ]]; then
	rm -rf -- "$stage_root"
	mkdir -p "$(dirname "$prefix")"
	if [[ -d "$live" ]]; then
		cp -a -- "$live" "$prefix"
	else
		mkdir -p "$prefix"
	fi
	mkdir -p "$prefix/lib/pkgconfig" "$prefix/.vibeos-stages"
	# markers from before the staging layout lived in $work/.stage-NAME
	for m in "${stage_markers[@]}"; do
		if [[ ! -e "$prefix/.vibeos-stages/$m" && -s "$work/.stage-$m" ]]; then
			cp -- "$work/.stage-$m" "$prefix/.vibeos-stages/$m"
		fi
	done
	pc_to_staging
	echo "INFO staging prefix $prefix (live prefix $live is not touched until the swap)"
fi

EMSDK_QUIET=1 source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PKG_CONFIG_PATH=''
export PKG_CONFIG_SYSTEM_INCLUDE_PATH=''
export PKG_CONFIG_SYSTEM_LIBRARY_PATH=''
# Host code generator from the GTK build (glib-compile-resources 2.84.4).
resource_tool="$(PKG_CONFIG_LIBDIR="$tools_pc:$merged/pkgconfig" pkg-config --variable=glib_compile_resources gio-2.0)"
[[ -x "$resource_tool" ]] || { echo "Missing host resource compiler $resource_tool" >&2; exit 1; }
export PATH="$(dirname "$resource_tool"):$PATH"
target_pc="$prefix/lib/pkgconfig:$gtk_stage/lib/pkgconfig:$tools_pc:$merged/pkgconfig"
export PKG_CONFIG_LIBDIR="$target_pc"
node="${EMSDK_NODE:-node}"
# Binaryen's fpcast-emu pass defaults to 16 parameters; GTK has wider
# functions, so raise the limit (needed once libgtk-3.a is linked).
link_flags=(-pthread -sPTHREAD_POOL_SIZE=4 -sSTACK_SIZE=1048576 -sASSERTIONS=2
	-sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@20
	-sALLOW_MEMORY_GROWTH=1 -sERROR_ON_UNDEFINED_SYMBOLS=1)
results=()
record() { results+=("$1"); echo "$1"; }

# Markers of the stages that install into the prefix live in the prefix
# (staging until the swap); the gtk-stage marker stays in $work.
marker() {
	if [[ "$1" == gtk-stage ]]; then
		printf '%s\n' "$work/.stage-$1"
	else
		printf '%s\n' "$prefix/.vibeos-stages/$1"
	fi
}
# a marker names the install prefix of its stage: one from a build for the
# .parity prefix does not count, and the stage is rebuilt for /usr
complete() { [[ "$(cat "$(marker "$1")" 2>/dev/null)" == 'complete prefix=/usr' ]]; }
mark_complete() { printf 'complete prefix=/usr\n' > "$(marker "$1")"; }

# Fresh extraction for every unfinished stage so reruns are deterministic.
# Other builds read some of these trees (the libxfce4util tools on PATH,
# garcon's menu data), so the new tree replaces the old one with a rename.
extract() {
	local name="$1" version="$2" archive tmp="$work/src/.extract-$$"
	archive="$(ls "$work/sources/$name-$version".tar.* | head -1)"
	rm -rf -- "$tmp"
	mkdir -p "$tmp"
	tar -xf "$archive" -C "$tmp"
	if [[ -d "$work/src/$name-$version" ]]; then
		mv -T --exchange -- "$tmp/$name-$version" "$work/src/$name-$version"
	else
		mv -T -- "$tmp/$name-$version" "$work/src/$name-$version"
	fi
	rm -rf -- "$tmp"
}

# Programs built by the Meson projects (xfconf-query, the libxfce4ui
# tools) link the static archives (prefer_static) and GTK, which needs the
# wider fpcast-emu limit.
xfce_link_args='-pthread -sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@20'
meson_xfce() {
	local name="$1"
	shift
	meson setup "$work/build-$name" "$work/src/$name" \
		--cross-file "$cross" --prefix=/usr --libdir=lib --wrap-mode=nofallback \
		-Ddefault_library=static -Dprefer_static=true -Dc_args=-pthread \
		"-Dc_link_args=$xfce_link_args" "$@"
}

# A destdir for a /usr build whose usr and etc lead into the staging prefix:
# the files land where they did when the projects were configured for the
# prefix itself.
usr_destdir() {
	local dest="$stage_root/destdir"
	if [[ ! -L "$dest/usr" ]]; then
		mkdir -p "$dest" "$prefix/etc"
		ln -sfn "$prefix" "$dest/usr"
		ln -sfn "$prefix/etc" "$dest/etc"
	fi
	printf '%s\n' "$dest"
}

build_install() {
	local name="$1" stage="$2"
	shift 2
	rm -rf -- "$work/build-$name"
	meson_xfce "$name" "$@" > "$log/$stage-setup.log" 2>&1 || {
		tail -40 "$log/$stage-setup.log" >&2
		return 1
	}
	meson compile -C "$work/build-$name" -j"$jobs" > "$log/$stage-compile.log" 2>&1 || {
		tail -40 "$log/$stage-compile.log" >&2
		return 1
	}
	meson install -C "$work/build-$name" --no-rebuild --destdir "$(usr_destdir)" > "$log/$stage-install.log" 2>&1 || {
		tail -20 "$log/$stage-install.log" >&2
		return 1
	}
	# the symlinked X.Org .pc files are left alone, like pc_rewrite does
	find "$prefix/lib/pkgconfig" -maxdepth 1 -type f -name '*.pc' \
		-exec sed -i "s|^prefix=/usr\$|prefix=$prefix|" {} +
	pc_to_staging
}

smoke() {
	local name="$1" source="$2" packages="$3"
	shift 3
	# shellcheck disable=SC2046
	emcc "$source" -o "$work/smoke/$name.js" \
		$(pkg-config --cflags --libs --static $packages) \
		"${link_flags[@]}" "$@" > "$log/smoke-$name-link.log" 2>&1 || {
			grep -E 'error|undefined' "$log/smoke-$name-link.log" | head -20 >&2
			return 1
		}
	"$node" "$work/smoke/$name.js" > "$log/smoke-$name-runtime.log" 2>&1 || true
	cat "$log/smoke-$name-runtime.log"
}
mkdir -p "$work/smoke"

# Stage 3 of the build, also run alone with --gtk-stage. The pkg-config
# files are the ones GTK's own Meson generated; only the install prefix
# changes. The new copy is built beside gtk-stage and exchanged with it in
# one rename (renameat2 RENAME_EXCHANGE), because every GTK program links
# from gtk-stage; the previous copy is kept as gtk-stage.previous. The
# stage is current when its archives are the ones gtk-build has now
# (build-gtk3-broadway.sh replaces gtk-build when GTK or its patches change).
gtk_stage_current() {
	[[ -s "$work/.stage-gtk-stage" && -s "$gtk_stage/archives.sha256" ]] || return 1
	[[ "$(cut -d' ' -f1 "$gtk_stage/archives.sha256" | paste -sd' ')" == \
		"$(sha256sum "$gtk_build/gtk/libgtk-3.a" "$gtk_build/gdk/libgdk-3.a" | cut -d' ' -f1 | paste -sd' ')" ]]
}
stage_gtk() {
	local next="$work/.gtk-stage.next"
	rm -rf -- "$next"
	python3 -I - "$gtk_build/meson-info/intro-installed.json" "$next" <<'PY'
import json, os, shutil, sys
manifest, stage = sys.argv[1], sys.argv[2]
wanted_pc = {'gtk+-3.0.pc', 'gdk-3.0.pc', 'gtk+-broadway-3.0.pc',
	'gdk-broadway-3.0.pc', 'gtk+-unix-print-3.0.pc'}
wanted_lib = {'libgtk-3.a', 'libgdk-3.a'}
count = 0
for source, destination in json.load(open(manifest)).items():
	# GTK is configured for /usr (build-gtk3-broadway.sh); a build from
	# before that has its own gtk-prefix
	if destination.startswith('/usr/'):
		relative = destination[len('/usr/'):]
	elif '/gtk-prefix/' in destination:
		relative = destination.split('/gtk-prefix/', 1)[1]
	else:
		continue
	base = os.path.basename(relative)
	keep = relative.startswith('include/gtk-3.0/') \
		or (relative.startswith('lib/pkgconfig/') and base in wanted_pc) \
		or (relative.startswith('lib/') and base in wanted_lib)
	if not keep:
		continue
	if not os.path.isfile(source):
		sys.exit('missing GTK install source: ' + source)
	target = os.path.join(stage, relative)
	os.makedirs(os.path.dirname(target), exist_ok=True)
	shutil.copyfile(source, target)
	count += 1
print('staged', count, 'GTK files')
PY
	# the .pc files name the final path, not the one they are built at
	for pc in "$next"/lib/pkgconfig/*.pc; do
		sed -i "s|^prefix=.*|prefix=$gtk_stage|" "$pc"
	done
	sha256sum "$next/lib/libgtk-3.a" "$next/lib/libgdk-3.a" | sed "s|$next|$gtk_stage|" > "$next/archives.sha256"
	if [[ -d "$gtk_stage" ]]; then
		mv -T --exchange -- "$next" "$gtk_stage"
		# the copy just replaced stays as gtk-stage.previous until the next restage
		rm -rf -- "$work/gtk-stage.previous"
		mv -T -- "$next" "$work/gtk-stage.previous"
	else
		mv -T -- "$next" "$gtk_stage"
	fi
	mark_complete gtk-stage
	echo "INFO restaged $gtk_stage from $(readlink -f "$gtk_build") with one rename"
}
gtk_stage_smoke() {
	cmp -s "$gtk_stage/lib/libgtk-3.a" "$gtk_build/gtk/libgtk-3.a" \
		|| echo 'NOTE staged libgtk-3.a differs from gtk-build (GTK rebuilt since staging)'
	[[ "$(pkg-config --modversion gtk+-3.0)" == '3.24.53' ]]
	[[ "$(pkg-config --variable=targets gtk+-3.0)" == 'broadway' ]]
	# Link through the staged .pc files alone, undefined symbols fatal.
	smoke gtkpc "$root/gtk-pkgconfig-smoke.c" gtk+-3.0
	if grep -Fxq 'PASS gtk 3.24.53 types=GtkWindow,GtkMenu' "$log/smoke-gtkpc-runtime.log"; then
		record "PASS staged gtk+-3.0 (targets=$(pkg-config --variable=targets gdk-3.0)): $(grep '^PASS' "$log/smoke-gtkpc-runtime.log")"
	else
		record 'FAIL staged gtk+-3.0 pkg-config link smoke'
	fi
}

if [[ "$gtk_stage_only" == 1 ]]; then
	if ! gtk_stage_current; then
		stage_gtk
	fi
	gtk_stage_smoke
	[[ "${results[*]}" != *FAIL* ]] || exit 1
	echo "PASS --gtk-stage: $gtk_stage holds the archives of $(readlink -f "$gtk_build")"
	exit 0
fi

# 1. libxfce4util
if ! complete util; then
	extract libxfce4util 4.21.0
	export PATH="$work/src/libxfce4util-4.21.0:$PATH"
	build_install libxfce4util-4.21.0 util \
		-Dintrospection=false -Dvala=disabled -Dgtk-doc=false -Dvisibility=false
	mark_complete util
fi
test -s "$prefix/lib/libxfce4util.a"
smoke util "$root/xfce-util-smoke.c" libxfce4util-1.0
if grep -Fxq 'PASS xfceutil=4.21 replace=vibeOS-desktop utf8=vibeOS-☃' "$log/smoke-util-runtime.log"; then
	record "PASS libxfce4util-1.0 $(pkg-config --modversion libxfce4util-1.0): $(grep '^PASS' "$log/smoke-util-runtime.log")"
else
	record 'FAIL libxfce4util runtime smoke'
fi

# 2. xfconf client library and CLI
if ! complete xfconf; then
	extract xfconf 4.21.2
	export PATH="$work/src/xfconf-4.21.2:$PATH"
	build_install xfconf-4.21.2 xfconf \
		-Dintrospection=false -Dvala=disabled -Dgtk-doc=false \
		-Dvisibility=false -Dtests=false -Dgsettings-backend=false
	mark_complete xfconf
fi
test -s "$prefix/lib/libxfconf-0.a"
smoke xfconf "$root/xfconf-types-smoke.c" libxfconf-0
"$node" "$work/build-xfconf-4.21.2/xfconf-query/xfconf-query.js" --version \
	> "$log/xfconf-query-version.log" 2>&1 || true
if grep -Fxq 'PASS xfconf uint16=4242 copy=4242 int16=-1234 types=XfconfUint16,XfconfInt16' "$log/smoke-xfconf-runtime.log" \
	&& grep -Fq 'xfconf-query 4.21.2' "$log/xfconf-query-version.log"; then
	record "PASS libxfconf-0 4.21.2: $(grep '^PASS' "$log/smoke-xfconf-runtime.log"); $(head -1 "$log/xfconf-query-version.log")"
else
	record 'FAIL libxfconf-0 runtime smoke'
fi
blocked_init="$(grep '^BLOCKED xfconf_init' "$log/smoke-xfconf-runtime.log" || true)"
[[ -z "$blocked_init" ]] || record "BLOCKED libxfconf-0 service (session D-Bus): ${blocked_init#BLOCKED }"

# 3. Stage the real GTK3 Broadway development files (stage_gtk above).
if ! gtk_stage_current; then
	stage_gtk
fi
gtk_stage_smoke

# A stage that builds from patched sources is complete only for the exact
# inputs it was built from: its marker holds their fingerprint.
fingerprint() { { cat "$@"; echo 'prefix=/usr'; } | sha256sum | cut -d' ' -f1; }
complete_for() { [[ "$(cat "$(marker "$1")" 2>/dev/null)" == "$2" ]]; }
mark_complete_for() { printf '%s\n' "$2" > "$(marker "$1")"; }

# 4. libxfce4ui and libxfce4kbd-private, with the pinned Broadway patch
# (patches/libxfce4ui-4.21.9-broadway.patch): a 'broadway' feature option
# satisfies upstream's backend check with gdk-broadway-3.0, xfce4-about is
# skipped without host msgfmt, and xfce-spawn.c's daemon () child callback
# calls setsid () instead (Emscripten has no daemon (); the callback runs in
# the child of the session runtime's vfork (), before execve ()). The patch
# also builds the XSMP session client XfceSMClient with the wasm32 libSM
# and libICE of build-session-wasm.sh stage 1 (ENABLE_LIBSM, without
# ENABLE_X11). The X11-only services (XfceClipboardManager, the XGrabKey
# XfceShortcutsGrabber) stay out exactly as in upstream's Wayland-only
# build: their code is under ENABLE_X11.
#
# libxfce4ui-2.pc now names sm and ice (and sm names xproto). They are
# linked into this prefix's pkgconfig directory as symlinks to the real
# files of the X.Org build, so every build that already resolves
# libxfce4ui-2 from this prefix finds them without a new search path, and
# the archives and headers are only ever the X.Org build's own.
for pc in "$xorg/lib/pkgconfig/sm.pc" "$xorg/lib/pkgconfig/ice.pc" "$xorg/share/pkgconfig/xproto.pc"; do
	ln -sfn -- "$pc" "$prefix/lib/pkgconfig/${pc##*/}"
done
[[ "$(pkg-config --variable=prefix sm)" == "$xorg" && "$(pkg-config --variable=prefix ice)" == "$xorg" ]]
ui_fp="$(fingerprint "$ui_patch" "$xorg/lib/pkgconfig/sm.pc" "$xorg/lib/pkgconfig/ice.pc" \
	"$xorg"/include/X11/SM/*.h "$xorg"/include/X11/ICE/*.h)"
if ! complete_for libxfce4ui "$ui_fp"; then
	extract libxfce4ui 4.21.9
	(cd "$work/src/libxfce4ui-4.21.9" && patch -p1 --forward --quiet) < "$ui_patch"
	export PATH="$work/src/libxfce4ui-4.21.9:$PATH"
	build_install libxfce4ui-4.21.9 libxfce4ui \
		-Dintrospection=false -Dvala=disabled -Dgtk-doc=false -Dvisibility=false \
		-Dlibgtop=disabled -Dsession-management=enabled -Dstartup-notification=disabled \
		-Dx11=disabled -Dwayland=disabled -Dbroadway=enabled
	mark_complete_for libxfce4ui "$ui_fp"
fi
test -s "$prefix/lib/libxfce4ui-2.a"
test -s "$prefix/lib/libxfce4kbd-private-3.a"
# XfceSMClient is the real XSMP client: ENABLE_LIBSM without ENABLE_X11, the
# object in the archive, the public header installed and included
ui_include="$prefix/include/xfce4/libxfce4ui-2/libxfce4ui"
grep -q -- '-DENABLE_LIBSM=1' "$work/build-libxfce4ui-4.21.9/build.ninja"
if grep -q -- '-DENABLE_X11=1' "$work/build-libxfce4ui-4.21.9/build.ninja"; then exit 1; fi
emar t "$prefix/lib/libxfce4ui-2.a" | grep -q 'xfce-sm-client[.]c[.]o$'
test -s "$ui_include/xfce-sm-client.h"
grep -q '^#include <libxfce4ui/xfce-sm-client.h>$' "$ui_include/libxfce4ui.h"
if grep -q 'xfce-clipboard-manager' "$ui_include/libxfce4ui.h"; then exit 1; fi
# libxfce4ui's GResource (the dialog and about .ui files) registers itself
# from a constructor in meson-generated_.._libxfce4ui-resources.c.o, which
# nothing else references: a shared library always runs it, but a static
# link drops the object and xfce_dialog_show_error () then aborts with
# "failed to add UI". The installed .pc keeps that object in every link:
# wasm-ld runs an archive member's constructors only when the member is
# live, and --undefined loads it without making it live, so the .pc exports
# libxfce4ui_get_resource (an export is a GC root, a plain -u is not).
ui_pc="$prefix/lib/pkgconfig/libxfce4ui-2.pc"
if ! grep -q -- '--export=libxfce4ui_get_resource' "$ui_pc"; then
	sed -i 's|^Libs: -L${libdir} -lxfce4ui-2|& -Wl,--export=libxfce4ui_get_resource|' "$ui_pc"
fi
grep -q '^Libs: .*-lxfce4ui-2 -Wl,--export=libxfce4ui_get_resource' "$ui_pc"
grep -E 'Run-time dependency (gdk-broadway-3.0|gdk-x11-3.0|gdk-wayland-3.0|sm|ice) found' "$log/libxfce4ui-setup.log" \
	| sed 's/^/  meson: /' || true
smoke libxfce4ui "$root/libxfce4ui-smoke.c" 'libxfce4ui-2 libxfce4kbd-private-3'
if grep -Eq '^PASS libxfce4ui 4[.]21[.]9 ' "$log/smoke-libxfce4ui-runtime.log"; then
	record "PASS libxfce4ui-2 + libxfce4kbd-private-3 4.21.9 (Broadway): $(grep '^PASS' "$log/smoke-libxfce4ui-runtime.log")"
else
	record 'FAIL libxfce4ui runtime smoke'
fi
# XfceSMClient under Node: no display and no session manager, so libSM's
# own refusals come back through XfceSMClient's GError. The registration
# with the real xfce4-session is wasm/xfce/smclient-wasm (Chromium).
smoke smclient "$root/smclient-wasm/xfce-sm-client-smoke.c" libxfce4ui-2
if grep -Eq '^PASS XfceSMClient ' "$log/smoke-smclient-runtime.log"; then
	record "PASS XfceSMClient (libxfce4ui-2 4.21.9, Requires: $(pkg-config --print-requires libxfce4ui-2 | grep -E '^(sm|ice)\b' | tr '\n' ' ' | sed 's/ $//'); libSM $(pkg-config --modversion sm), libICE $(pkg-config --modversion ice) from $xorg): $(grep '^PASS' "$log/smoke-smclient-runtime.log" | sed 's/^PASS XfceSMClient //'); live: node wasm/xfce/smclient-wasm/smoke-smclient-browser.mjs"
else
	record 'FAIL XfceSMClient runtime smoke'
fi
record 'NOT BUILT (X11 only, as upstream without X11): XfceClipboardManager, XfceShortcutsGrabber (XGrabKey)'

# 5. garcon (garcon-1 and garcon-gtk3-1). Upstream's top-level meson.build
# requires libxfce4ui-2 even though only garcon-gtk uses it; the patch
# keeps that requirement optional (garcon-gtk is still asserted below)
# and skips the data/xfce install (msgfmt-merged .directory files) when the
# host has no gettext msgfmt; no library code depends on it.
garcon_patch() {
	(cd "$work/src/garcon-4.21.0" && patch -p1 --forward --quiet) <<'DIFF'
--- a/meson.build
+++ b/meson.build
@@ -31,7 +31,9 @@
 gobject = dependency('gobject-2.0', version: dependency_versions['glib'])
 gthread = dependency('gthread-2.0', version: dependency_versions['glib'])
 gtk = dependency('gtk+-3.0', version: dependency_versions['gtk'])
-libxfce4ui = dependency('libxfce4ui-2', version: dependency_versions['libxfce4ui'])
+# vibeOS wasm32: garcon-1 does not use libxfce4ui; only garcon-gtk does.
+libxfce4ui = dependency('libxfce4ui-2', version: dependency_versions['libxfce4ui'],
+                        required: false)
 libxfce4util = dependency('libxfce4util-1.0', version: dependency_versions['xfce4'])

 xdt_gen_visibility = find_program('xdt-gen-visibility', required: true)
@@ -152,7 +154,12 @@

-subdir('data' / 'xfce')
+# vibeOS wasm32: translated .directory files need host msgfmt (gettext).
+if find_program('msgfmt', required: false).found()
+  subdir('data' / 'xfce')
+endif
 subdir('garcon')
-subdir('garcon-gtk')
+if libxfce4ui.found()
+  subdir('garcon-gtk')
+endif
 subdir('docs' / 'reference')
 subdir('icons')
 subdir('po')
DIFF
}
garcon_fp="$(fingerprint "$prefix/lib/libxfce4ui-2.a")"
if ! complete_for garcon-gtk "$garcon_fp"; then
	extract garcon 4.21.0
	garcon_patch
	export PATH="$work/src/garcon-4.21.0:$PATH"
	build_install garcon-4.21.0 garcon \
		-Dintrospection=false -Dgtk-doc=false -Dvisibility=false -Dtests=false
	mark_complete_for garcon-gtk "$garcon_fp"
fi
test -s "$prefix/lib/libgarcon-1.a"
test -s "$prefix/lib/libgarcon-gtk3-1.a"
grep -E 'libxfce4ui-2|Dependency gtk\+-3.0' "$log/garcon-setup.log" | sed 's/^/  meson: /'

# Smoke fixture: the real upstream menu, directory entries and desktop files.
fixture="$work/smoke/garcon-xdg"
rm -rf -- "$fixture"
mkdir -p "$fixture/config/menus" "$fixture/data/desktop-directories" "$fixture/data/applications" \
	"$fixture/home-config" "$fixture/home-data"
cp "$work/src/garcon-4.21.0/data/xfce/xfce-applications.menu" "$fixture/config/menus/"
# Directory entries are the untranslated .desktop.in sources that Meson
# feeds to msgfmt; translations are irrelevant for the C locale smoke.
for f in "$work/src/garcon-4.21.0"/data/xfce/*.desktop.in; do
	b="${f##*/}"
	cp "$f" "$fixture/data/desktop-directories/${b%.desktop.in}.directory"
done
for f in "${fixture_pins[@]}"; do
	f="${f% *}"
	b="${f##*/}"
	cp "$f" "$fixture/data/applications/${b%.in}"
done
tar -xOf "$work/sources/libxfce4ui-4.21.9.tar.xz" libxfce4ui-4.21.9/xfce4-about/xfce4-about.desktop.in \
	> "$fixture/data/applications/xfce4-about.desktop"
# GLib 2.86 gio/glocalfile.c:g_local_file_query_exists() calls
# faccessat(0, path, F_OK, AT_EACCESS | AT_SYMLINK_NOFOLLOW). Emscripten
# 7.0.1's JS ___syscall_faccessat asserts flags is 0 or AT_EACCESS when
# ASSERTIONS is on, and otherwise ignores the flag and follows links. The
# fixture holds no symlinks, so this smoke links with ASSERTIONS=0 (the
# last -s wins); see docs/XFCE_DEPS_WASM.md.
smoke garcon "$root/garcon-menu-smoke.c" garcon-1 --embed-file "$fixture@/xdg" -sASSERTIONS=0
if grep -Eq '^PASS garcon 4[.]21[.]0 menu=Xfce ' "$log/smoke-garcon-runtime.log"; then
	record "PASS garcon-1 4.21.0: $(grep '^PASS' "$log/smoke-garcon-runtime.log")"
else
	record 'FAIL garcon-1 runtime smoke'
fi
smoke garcon-gtk "$root/garcon-gtk-smoke.c" garcon-gtk3-1
if grep -Fxq 'PASS garcon-gtk3-1 type=GarconGtkMenu parent=GtkMenu properties=6/6 menu-property=GarconMenu' "$log/smoke-garcon-gtk-runtime.log"; then
	record "PASS garcon-gtk3-1 4.21.0: $(grep '^PASS' "$log/smoke-garcon-gtk-runtime.log")"
else
	record 'FAIL garcon-gtk3-1 runtime smoke'
fi

# 6. libxfce4windowing and libxfce4windowingui with a Broadway backend.
# The pinned patch (patches/libxfce4windowing-4.20.7-broadway.patch) adds a
# 'broadway' feature, XFW_WINDOWING_BROADWAY and the XfwScreen dispatch;
# the backend sources come from xfw-broadway/libxfce4windowing/, plus the
# vibeOS toplevel protocol header and upstream GTK's broadway-protocol.h.
# Tests are off: their executables would need the vibeOS Broadway host
# (broadway_wasm_client_stream), which the installed .pc names in its
# broadway_transport variable. Runtime proof in Chromium:
# wasm/xfce/xfw-broadway/build-xfw-broadway.sh + smoke-xfw-broadway.mjs.
xfw_inputs=("$xfw_patch" "$broadway_protocol" "$root/xfw-broadway/broadway-toplevel-protocol.h"
	"$root"/xfw-broadway/libxfce4windowing/*)
xfw_fp="$(fingerprint "${xfw_inputs[@]}" "$prefix/lib/libxfce4ui-2.a")"
if ! complete_for libxfce4windowing "$xfw_fp"; then
	extract libxfce4windowing 4.20.7
	xfw_src="$work/src/libxfce4windowing-4.20.7"
	(cd "$xfw_src" && patch -p1 --forward --quiet) < "$xfw_patch"
	cp "$root"/xfw-broadway/libxfce4windowing/* "$root/xfw-broadway/broadway-toplevel-protocol.h" \
		"$broadway_protocol" "$xfw_src/libxfce4windowing/"
	export PATH="$xfw_src:$PATH"
	build_install libxfce4windowing-4.20.7 libxfce4windowing \
		-Dintrospection=false -Dvala=disabled -Dgtk-doc=false -Dvisibility=false -Dtests=false \
		-Dx11=disabled -Dwayland=disabled -Dbroadway=enabled
	mark_complete_for libxfce4windowing "$xfw_fp"
fi
test -s "$prefix/lib/libxfce4windowing-0.a"
test -s "$prefix/lib/libxfce4windowingui-0.a"
xfw_objects="$(emar t "$prefix/lib/libxfce4windowing-0.a" | grep -c 'broadway' || true)"
if grep -q '^broadway_transport=vibeos-broadway-wasm-host$' "$prefix/lib/pkgconfig/libxfce4windowing-0.pc" \
	&& [[ "$xfw_objects" == 6 && "$(pkg-config --modversion libxfce4windowingui-0)" == '4.20.7' ]]; then
	record "PASS libxfce4windowing-0 + libxfce4windowingui-0 4.20.7 with the Broadway backend ($xfw_objects backend objects; Requires: $(pkg-config --print-requires libxfce4windowing-0 | tr '\n' ' ' | sed 's/ $//'); runtime: node wasm/xfce/xfw-broadway/smoke-xfw-broadway.mjs)"
else
	record 'FAIL libxfce4windowing Broadway install'
fi

# 7. Configure upstream xfce4-session and xfce4-panel (pinned commits of the
# sibling xfce-demo checkouts, exported with git archive) against this
# prefix. Two host code generators are provided the way
# build-gtk3-broadway.sh provides glib-compile-resources: msgfmt from a
# pinned Debian gettext package (only on PATH for this stage) and the host
# gdk-pixbuf-csource through a COPY of the canonical gdk-pixbuf-2.0.pc that
# changes only that variable. Unmodified upstream refuses to configure
# without X11 or Wayland; that refusal is the recorded BLOCKED line. The
# DIAGNOSTIC that follows (never installed, never linked by anything) turns
# only that error () into a warning and builds with ninja -k 0, to name
# what comes after it. Every run builds its diagnostics in a new directory
# under diagnostic-runs/; diagnostic/ is a symlink to the published run
# (the panel build reads libxfce4session-client-1 from it), replaced with a
# rename together with the prefix swap. The previous run is kept, so a
# build that resolved its paths a moment earlier still finds its files.
tools="$work/host-tools"
mkdir -p "$tools/bin" "$work/pkgconfig-tools"
gettext_deb="$tools/${gettext_url##*/}"
if ! printf '%s  %s\n' "$gettext_sha" "$gettext_deb" | sha256sum --check --status 2>/dev/null; then
	curl -fLsS --retry 2 --max-time 120 "$gettext_url" -o "$gettext_deb"
fi
printf '%s  %s\n' "$gettext_sha" "$gettext_deb" | sha256sum --check --status
if [[ ! -x "$tools/gettext/usr/bin/msgfmt" ]]; then
	dpkg-deb --extract "$gettext_deb" "$tools/gettext"
fi
write_atomic "$tools/bin/msgfmt.tmp" <<EOF
#!/bin/sh
# host msgfmt from $(basename "$gettext_deb") (build-xfce-deps.sh)
LD_LIBRARY_PATH='$tools/gettext/usr/lib/x86_64-linux-gnu'\${LD_LIBRARY_PATH:+:\$LD_LIBRARY_PATH} \\
GETTEXTDATADIR='$tools/gettext/usr/share/gettext' \\
	exec '$tools/gettext/usr/bin/msgfmt' "\$@"
EOF
chmod +x "$tools/bin/msgfmt.tmp"
mv -f -- "$tools/bin/msgfmt.tmp" "$tools/bin/msgfmt"
[[ "$("$tools/bin/msgfmt" --version | head -1)" == 'msgfmt (GNU gettext-tools) 0.23.1' ]]
sed 's|^gdk_pixbuf_csource=.*|gdk_pixbuf_csource=/usr/bin/gdk-pixbuf-csource|' \
	"$merged/pkgconfig/gdk-pixbuf-2.0.pc" | write_atomic "$work/pkgconfig-tools/gdk-pixbuf-2.0.pc"
[[ "$(diff "$merged/pkgconfig/gdk-pixbuf-2.0.pc" "$work/pkgconfig-tools/gdk-pixbuf-2.0.pc" | grep -c '^[<>]')" == 2 ]]
export PATH="$tools/bin:$PATH"
export PKG_CONFIG_LIBDIR="$work/pkgconfig-tools:$target_pc"

# upstream_probe NAME CHECKOUT COMMIT EXTRA_PKG_CONFIG_DIR MESON_OPTIONS...
upstream_probe() {
	local name="$1" checkout="$2" commit="$3" extra_pc="$4" src diag failed built export
	shift 4
	git -C "$checkout" cat-file -e "$commit^{commit}"
	src="$work/src/$name-${commit:0:8}"
	export="$work/src/.export-$$"
	rm -rf -- "$export" "$work/build-$name"
	mkdir -p "$export"
	git -C "$checkout" archive "$commit" | tar -x -C "$export"
	if [[ -d "$src" ]]; then
		mv -T --exchange -- "$export" "$src"
	else
		mv -T -- "$export" "$src"
	fi
	rm -rf -- "$export"
	PATH="$work/src/libxfce4util-4.21.0:$PATH" meson setup "$work/build-$name" "$src" \
		--cross-file "$cross" --prefix=/usr --wrap-mode=nofallback \
		-Ddefault_library=static -Dprefer_static=true -Dc_args=-pthread "-Dc_link_args=${xfce_link_args}" "$@" \
		> "$log/$name-setup.log" 2>&1 && {
		record "UNEXPECTED $name ${commit:0:8} configured unmodified"
		return 0
	}
	grep -E 'Run-time dependency (libxfce4ui-2|libxfce4windowing-0|libxfce4windowingui-0|garcon-gtk3-1|libxfce4session-client-1|gdk-x11-3.0|gdk-wayland-3.0) found' \
		"$log/$name-setup.log" | sed 's/^/  meson: /' || true
	record "BLOCKED $name ${commit:0:8}: $(grep -E 'meson.build:[0-9]+:[0-9]+: ERROR' "$log/$name-setup.log" | sed -E 's|^.*/([^/]*/meson.build:[0-9]+)|\1|' | head -1)"
	# A dependency that only exists as another project's diagnostic build
	# (libxfce4session-client-1 for the panel): show the refusal behind it.
	if [[ -n "$extra_pc" ]]; then
		rm -rf -- "$work/build-$name"
		PKG_CONFIG_LIBDIR="$extra_pc:$PKG_CONFIG_LIBDIR" PATH="$work/src/libxfce4util-4.21.0:$PATH" \
			meson setup "$work/build-$name" "$src" \
			--cross-file "$cross" --prefix=/usr --wrap-mode=nofallback \
			-Ddefault_library=static -Dprefer_static=true -Dc_args=-pthread "-Dc_link_args=${xfce_link_args}" "$@" \
			> "$log/$name-setup-with-diagnostic-deps.log" 2>&1 \
			&& record "UNEXPECTED $name configured with the diagnostic dependencies" \
			|| record "BLOCKED $name ${commit:0:8} given the diagnostic libxfce4session-client-1: $(grep -E 'meson.build:[0-9]+:[0-9]+: ERROR' "$log/$name-setup-with-diagnostic-deps.log" | sed -E 's|^.*/([^/]*/meson.build:[0-9]+)|\1|' | head -1)"
	fi

	diag="$diag_run/$name"
	rm -rf -- "$diag"
	mkdir -p "$diag"
	cp -a "$src" "$diag/src"
	sed -i "s|^  error('At least one of the X11 and Wayland backends must be enabled')$|  warning('DIAGNOSTIC: no windowing backend')|" \
		"$diag/src/meson.build"
	[[ "$(grep -c 'DIAGNOSTIC: no windowing backend' "$diag/src/meson.build")" == 1 ]]
	PKG_CONFIG_LIBDIR="${extra_pc:+$extra_pc:}$PKG_CONFIG_LIBDIR" PATH="$work/src/libxfce4util-4.21.0:$PATH" \
		meson setup "$diag/build" "$diag/src" \
		--cross-file "$cross" --prefix=/usr --wrap-mode=nofallback \
		-Ddefault_library=static -Dprefer_static=true -Dc_args=-pthread "-Dc_link_args=${xfce_link_args}" "$@" \
		> "$log/diagnostic-$name-setup.log" 2>&1 || {
		record "DIAGNOSTIC $name without the backend check stops at configure: $(grep -E 'ERROR' "$log/diagnostic-$name-setup.log" | sed "s|^.*$diag/src/||" | head -1)"
		return 0
	}
	ninja -C "$diag/build" -j"$jobs" -k 0 > "$log/diagnostic-$name-compile.log" 2>&1 || true
	failed="$(grep -c '^FAILED: ' "$log/diagnostic-$name-compile.log" || true)"
	compile_failed="$(grep -cE '^FAILED: [^ ]+[.]o ' "$log/diagnostic-$name-compile.log" || true)"
	compiled="$(find "$diag/build" -name '*.c.o' | wc -l)"
	built="$(find "$diag/build" -path '*/meson-private' -prune -o \( -name '*.a' -o -name '*.wasm' \) -print \
		| sed "s|$diag/build/||" | sort | tr '\n' ' ' | sed 's/ $//')"
	record "DIAGNOSTIC $name without the backend check: $compiled C objects compiled, $compile_failed compile and $((failed - compile_failed)) link steps failed; built: $built (not installed, not a PASS)"
	# the first error of each failed target, then every undefined symbol
	while IFS= read -r line; do
		record "$line"
	done < <(awk '
		/^FAILED: / { target = $2; want = 1; next }
		want && /(error:|undefined symbol)/ { print "  " target ": " $0; want = 0 }
	' "$log/diagnostic-$name-compile.log" | sed -e "s|$diag/src/||g" -e "s|$diag/build/||g" -e "s|$prefix/|prefix/|g" -e "s|$work/||g" -e "s|$repo/||g")
	while IFS= read -r line; do
		record "  undefined: $line"
	done < <(grep -h 'undefined symbol' "$log/diagnostic-$name-compile.log" | sed -e 's/.*undefined symbol: //' | sort -u)
}
command -v dpkg-deb >/dev/null
diag_run="$work/diagnostic-runs/$(date -u +%Y%m%dT%H%M%SZ)-$$"
mkdir -p "$diag_run"
[[ -x /usr/bin/gdk-pixbuf-csource ]] || record 'BLOCKED xfce4-session: host /usr/bin/gdk-pixbuf-csource (Debian libgdk-pixbuf2.0-bin) missing'
probe_options=(-Dintrospection=false -Dvala=disabled -Dgtk-doc=false -Dvisibility=false)
upstream_probe xfce4-session "$demo/upstream/xfce4-session" "$session_commit" '' \
	"${probe_options[@]}" -Dpolkit=disabled
session_pc="$diag_run/xfce4-session/build/meson-uninstalled"
if [[ -s "$session_pc/libxfce4session-client-1-uninstalled.pc" && -s "$diag_run/xfce4-session/build/libxfce4session-client/libxfce4session-client-1.a" ]]; then
	record "DIAGNOSTIC libxfce4session-client-1 $(PKG_CONFIG_LIBDIR="$session_pc:$PKG_CONFIG_LIBDIR" pkg-config --modversion libxfce4session-client-1) built by the xfce4-session diagnostic; the xfce4-panel diagnostic uses its uninstalled .pc"
else
	session_pc=''
fi
upstream_probe xfce4-panel "$demo/upstream/xfce4-panel" "$panel_commit" "$session_pc" \
	"${probe_options[@]}" -Ddbusmenu=disabled -Dgtk-layer-shell=disabled
# The probes above are unmodified upstream on purpose. The port itself, with
# the pinned broadway/static-plugins patch, lives in its own build.
record "SEE xfce4-panel ${panel_commit:0:8} with patches/xfce4-panel-e801d6e2-broadway.patch: wasm/xfce/xfce-panel-wasm/build-xfce-panel-wasm.sh, live in Chromium: node wasm/xfce/xfce-panel-wasm/smoke-xfce-panel.mjs (docs/XFCE_PANEL_WASM.md)"

echo
echo 'Summary:'
printf '  %s\n' "${results[@]}"
echo "Logs: $log"
ok=1
for r in "${results[@]}"; do
	[[ "$r" != FAIL* && "$r" != UNEXPECTED* ]] || ok=0
done
if [[ "$ok" != 1 ]]; then
	echo "NOT SWAPPED: $live is unchanged; this run's prefix is kept in $prefix"
	du -sh "$work" | sed 's/^/Disk used: /'
	exit 1
fi

# Swap the validated staging prefix into place. Its .pc files go back to
# the live path first; nothing in it may name the staging path afterwards.
pc_rewrite "$prefix" "$live"
if grep -rlI -- "$stage_root" "$prefix" > "$log/staging-paths.txt"; then
	echo "NOT SWAPPED: files name the staging path (see $log/staging-paths.txt)" >&2
	exit 1
fi
if [[ -d "$live" ]]; then
	mv -T --exchange -- "$prefix" "$live"
else
	mv -T -- "$prefix" "$live"
fi
rm -rf -- "$stage_root"
for m in "${stage_markers[@]}"; do
	rm -f -- "$work/.stage-$m"
done
echo "SWAPPED $live (one rename; markers: $(ls "$live/.vibeos-stages" | tr '\n' ' ' | sed 's/ $//'))"

# Publish this run's diagnostics: replace the diagnostic symlink (or, the
# first time, the directory it used to be) with one rename, keep the
# previous run, delete older ones.
previous=''
ln -sfn -- "diagnostic-runs/${diag_run##*/}" "$work/.diagnostic.next"
if [[ -d "$work/diagnostic" && ! -L "$work/diagnostic" ]]; then
	mv -T --exchange -- "$work/.diagnostic.next" "$work/diagnostic"
	mv -T -- "$work/.diagnostic.next" "$work/diagnostic-runs/before-$(date -u +%Y%m%dT%H%M%SZ)"
else
	previous="$(readlink "$work/diagnostic" 2>/dev/null || true)"
	mv -T -- "$work/.diagnostic.next" "$work/diagnostic"
fi
for run in "$work"/diagnostic-runs/*; do
	case "${run##*/}" in
		"${diag_run##*/}" | "${previous##*/}") ;;
		before-*) [[ -z "$previous" ]] || rm -rf -- "$run" ;;
		*) rm -rf -- "$run" ;;
	esac
done
echo "PUBLISHED $work/diagnostic -> $(readlink "$work/diagnostic")"
echo "Prefix: $live"
du -sh "$work" | sed 's/^/Disk used: /'

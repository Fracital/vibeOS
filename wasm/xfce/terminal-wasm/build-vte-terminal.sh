#!/usr/bin/env bash
# Build upstream VTE 0.76.6 (vte-2.91, GTK 3) and upstream xfce4-terminal
# 1.2.0 for wasm32 and stage a browser page that runs them on GTK's Broadway
# backend in the split layout (broadwayd and upstream broadway.js on the
# page, each GTK program in its own Web Worker).
#
# Stage 1  lz4 1.10.0 (VTE's scrollback compression), static liblz4.a and
#          liblz4.pc from the pinned release tarball.
# Stage 2  VTE 0.76.6 with wasm/xfce/patches/vte-0.76.6-wasm.patch and
#          vte-0.76.6-wasm-notices.patch, Meson, static libvte-2.91.a and
#          vte-2.91.pc.
# Stage 3  vte-demo (wasm/xfce/terminal-wasm/vte-demo): a VteTerminal fed
#          with escape sequences, no process.
# Stage 4  xfce4-terminal bcc92696 (tag xfce4-terminal-1.2.0) with
#          wasm/xfce/patches/xfce4-terminal-bcc92696-broadway.patch.
# Stage 5  the data package, the browser links of vte-demo and
#          xfce4-terminal with the terminal runtime and the page
#          terminal.html in .parity/terminal-wasm/www.
#
# Run build-terminal-wasm.sh first: stage 5 links the terminal runtime
# (.parity/terminal-wasm/term-obj) and puts BusyBox's program descriptors
# (/bin/sh and the applets) into the data package.
#
# Nothing here edits other build trees: GTK, GLib, libxfce4ui, xfconf, the
# Broadway host, the D-Bus modules and the session port's gspawn-posix.o
# are consumed from their own outputs. Every input is checked against its
# SHA-256 or commit.
#
# The browser link of every program is saved as
# .parity/terminal-wasm/<program>-browser-link.sh. Extra objects or flags
# passed to that script are appended to the link. TERMINAL_PROC_OBJS (a
# space separated list of object files) replaces the process runtime
# objects (vibeos-proc.o, vibeos-kfd.o, vibeos-user.o, gspawn-posix.o) in
# the links.
#
# Usage: build-vte-terminal.sh [--stage=N]
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
cross="$demo/tooling/emscripten.cross"
work="$repo/.parity/terminal-wasm"
prefix="$work/prefix"
sources="$work/sources"
src="$work/src"
logs="$work/logs"
jobs=4
only_stage=''
for arg in "$@"; do
	case "$arg" in
	--stage=*) only_stage="${arg#--stage=}" ;;
	*)
		echo 'Usage: build-vte-terminal.sh [--stage=N]' >&2
		exit 2
		;;
	esac
done

lz4_url='https://github.com/lz4/lz4/releases/download/v1.10.0/lz4-1.10.0.tar.gz'
lz4_sha='537512904744b35e232912055ccf8ec66d768639ff3abe5788d90d792ec5f48b'
vte_url='https://download.gnome.org/sources/vte/0.76/vte-0.76.6.tar.xz'
vte_sha='9ac739ad73b63e109269088a6d27029b6d45700b0993977c1e00ed1bcb1a3d39'
vte_patch="$repo/wasm/xfce/patches/vte-0.76.6-wasm.patch"
vte_patch_sha='0fb6ea79c5c197378e3acc3191b24680a1945a34d8097461251cf473d76e1177'
# drops VTE's GnuTLS and PCRE2 JIT start-up notices on Emscripten (see its header)
vte_notices_patch="$repo/wasm/xfce/patches/vte-0.76.6-wasm-notices.patch"
vte_notices_patch_sha='cf71b190ed46358f31194ddef449847ea5d586c5f45a1efa3d69949b2e996244'
terminal_checkout="$demo/upstream/xfce4-terminal"
terminal_tag='xfce4-terminal-1.2.0'
terminal_commit='bcc92696a1526b85875f03c21b265bd376bce00d'
terminal_patch="$repo/wasm/xfce/patches/xfce4-terminal-bcc92696-broadway.patch"
terminal_patch_sha='f0321ee90bdaa07edea78c1a53767bc99b65e90a46b05c034b94cf5e2b62c4f6'
broadway_js_pin='736e9237b8f2a1b3cdc1d2b0d9ff11433f6d452a78ddd6e452acda17477f1064'
rawinflate_pin='eecc22badfd43885c141c4b906ef9cd60bfe56044ffd657e816f1e891fc1bc82'

deps="$repo/.parity/xfce-deps"
gtk3="$repo/.parity/xfce-gtk3-build"
merged="$gtk3/merged-prefix/lib"
tools_pc="$gtk3/pkgconfig-tools"
fc_prefix="$gtk3/fontconfig-chain/prefix"
broadway="$repo/.parity/broadway-wasm"
broadway_src="$repo/wasm/xfce/broadway-wasm"
dbus="$repo/.parity/dbus-wasm"
session_obj="$repo/.parity/xfce-session-wasm/obj"
session_src="$repo/wasm/xfce/session-wasm"
self_dlsym="$repo/wasm/xfce/self-dlsym"
gtk_src="$demo/upstream/gtk3"
font_dir="${XFCE_BROADWAY_FONT_DIR:-/usr/share/fonts/truetype/dejavu}"

note() { printf '%s\n' "$*"; }
fail() {
	printf 'FAIL %s\n' "$*" >&2
	exit 1
}
check_sha() {
	local file="$1" want="$2" got
	[[ -f "$file" ]] || fail "missing $file"
	got="$(sha256sum "$file" | cut -d' ' -f1)"
	[[ "$got" == "$want" ]] || fail "SHA-256 mismatch for $file: $got, expected $want"
}
fetch() {
	local url="$1" sha="$2" file="$sources/${1##*/}"
	mkdir -p "$sources"
	if [[ ! -f "$file" ]]; then
		curl -sSfL "$url" -o "$file.part"
		mv "$file.part" "$file"
	fi
	check_sha "$file" "$sha"
}
stage_wanted() {
	[[ -z "$only_stage" || "$only_stage" == "$1" ]]
}
disk_check() {
	local avail
	avail="$(df --output=avail -BG /home/dev | tail -1 | tr -dc 0-9)"
	((avail >= 8)) || fail "only ${avail} GB free on /home/dev (8 GB needed before $1)"
}

[[ -f "$demo/toolchains/emsdk/emsdk_env.sh" ]] || fail "missing emsdk at $demo/toolchains/emsdk"
fetch "$lz4_url" "$lz4_sha"
fetch "$vte_url" "$vte_sha"
check_sha "$vte_patch" "$vte_patch_sha"
check_sha "$vte_notices_patch" "$vte_notices_patch_sha"
check_sha "$terminal_patch" "$terminal_patch_sha"
git -C "$terminal_checkout" cat-file -e "$terminal_commit^{commit}" || fail "xfce4-terminal commit $terminal_commit missing"
[[ "$(git -C "$terminal_checkout" rev-parse "$terminal_tag^{commit}")" == "$terminal_commit" ]] ||
	fail "tag $terminal_tag does not name $terminal_commit"
note "PASS pinned inputs: lz4 1.10.0 ($lz4_sha), VTE 0.76.6 ($vte_sha), xfce4-terminal $terminal_commit ($terminal_tag), patches $vte_patch_sha $vte_notices_patch_sha $terminal_patch_sha"

# shellcheck disable=SC1091
EMSDK_QUIET=1 source "$demo/toolchains/emsdk/emsdk_env.sh" > /dev/null 2>&1
export BINARYEN_CORES=4
mkdir -p "$src" "$prefix" "$logs"
resource_tool="$(PKG_CONFIG_LIBDIR="$tools_pc:$merged/pkgconfig" pkg-config --variable=glib_compile_resources gio-2.0)"
export PATH="$deps/host-tools/bin:$deps/src/libxfce4util-4.21.0:$(dirname "$resource_tool"):$PATH"
export PKG_CONFIG_PATH='' PKG_CONFIG_SYSTEM_INCLUDE_PATH='' PKG_CONFIG_SYSTEM_LIBRARY_PATH=''
# this build's prefix (lz4, VTE) first, then the composition of the session
# port (build-session-wasm.sh session_env)
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig:$deps/pkgconfig-tools:$broadway/prefix/lib/pkgconfig:$deps/prefix/lib/pkgconfig:$deps/gtk-stage/lib/pkgconfig:$tools_pc:$merged/pkgconfig"
# xfce-revision.h comes from 'git rev-parse'; the exports live inside the
# vibeOS checkout, whose HEAD is not xfce4-terminal's
export GIT_CEILING_DIRECTORIES="$work"

# a static C++ library (VTE) linked into a C program: emcc then links libc++
# and libc++abi only with DEFAULT_TO_CXX
gtk_link_args() {
	local broadway_libs
	[[ "$(pkg-config --variable=role vibeos-broadway-wasm-client)" == client ]] || fail 'vibeos-broadway-wasm-client.pc has no client role'
	broadway_libs="$(pkg-config --libs --maximum-traverse-depth=2 vibeos-broadway-wasm-client)"
	printf '%s' "-pthread -sDEFAULT_TO_CXX=1 -sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24 $broadway_libs"
}

no_signature_mismatch() {
	if grep -q 'function signature mismatch' "$1"; then
		grep -A2 'function signature mismatch' "$1" >&2
		fail "wasm-ld reported a function signature mismatch (see $1)"
	fi
}

# --------------------------------------------------------------------
# Stage 1: lz4
# --------------------------------------------------------------------
stage1() {
	rm -rf -- "$src/lz4-1.10.0"
	tar -C "$src" -xzf "$sources/lz4-1.10.0.tar.gz"
	(cd "$src/lz4-1.10.0" && emmake make -C lib -j"$jobs" liblz4.a CC=emcc AR=emar CFLAGS='-O2 -pthread' &&
		emmake make -C lib install PREFIX="$prefix" BUILD_SHARED=no CC=emcc AR=emar) > "$logs/lz4.log" 2>&1 ||
		fail "lz4 (see $logs/lz4.log)"
	[[ "$(pkg-config --modversion liblz4)" == 1.10.0 ]] || fail 'liblz4.pc not found'
	note "PASS lz4 1.10.0 static liblz4.a ($(emnm "$prefix/lib/liblz4.a" 2>/dev/null | grep -c ' T ') global functions) and liblz4.pc"
}

# --------------------------------------------------------------------
# Stage 2: VTE
# --------------------------------------------------------------------
vte_src="$src/vte-0.76.6"
vte_build="$work/build-vte"
stage2() {
	disk_check 'the VTE build'
	rm -rf -- "$vte_src" "$vte_build"
	tar -C "$src" -xf "$sources/vte-0.76.6.tar.xz"
	(cd "$vte_src" && patch -p1 --forward --quiet) < "$vte_patch" || fail 'apply the VTE patch'
	(cd "$vte_src" && patch -p1 --forward --quiet) < "$vte_notices_patch" || fail 'apply the VTE notices patch'
	# gtk3 only; gnutls (stream encryption), ICU (legacy charsets) and
	# systemd (scopes) off; fribidi on (BiDi); a11y on (ATK is in the
	# merged prefix and GTK 3 links it); -Bsymbolic-functions is a shared
	# library option that wasm-ld does not have; $repo/wasm/xfce/session-wasm/proc has
	# vibeos-vfork.h, which the patched spawn.cc uses for vfork ()
	# configured for /usr: VTE compiles its LOCALEDIR in, and the vibeOS
	# root file systems have /usr/share/locale, never this build directory
	meson setup "$vte_build" "$vte_src" --cross-file "$cross" --prefix=/usr --libdir=lib \
		--wrap-mode=nofallback -Ddefault_library=static -Dprefer_static=true \
		-Dc_args=-pthread "-Dcpp_args=-pthread -I$repo/wasm/xfce/session-wasm/proc" \
		-Dgtk3=true -Dgtk4=false -Dgir=false -Dvapi=false -Ddocs=false -Dglade=false \
		-Dgnutls=false -Dicu=false -D_systemd=false -Dfribidi=true -Da11y=true -D_b_symbolic_functions=false \
		> "$logs/vte-setup.log" 2>&1 || {
		tail -30 "$logs/vte-setup.log" >&2
		fail "VTE meson setup (see $logs/vte-setup.log)"
	}
	grep -E 'Run-time dependency (gtk\+-3.0|libpcre2-8|liblz4|fribidi|pango)' "$logs/vte-setup.log" | sed 's/^/  meson: /' || true
	local begin=$SECONDS
	ninja -C "$vte_build" -j"$jobs" src/libvte-2.91.a > "$logs/vte-compile.log" 2>&1 || {
		grep -E '^FAILED|error:' "$logs/vte-compile.log" | head -30 >&2
		fail "VTE build (see $logs/vte-compile.log)"
	}
	# installed through a destdir whose usr and etc lead into $prefix, where
	# the later stages and the session build read libvte-2.91.a and its .pc
	local dest="$work/vte-destdir"
	rm -rf -- "$dest"
	mkdir -p "$dest" "$prefix/etc"
	ln -s "$prefix" "$dest/usr"
	ln -s "$prefix/etc" "$dest/etc"
	meson install -C "$vte_build" --no-rebuild --tags devel --destdir "$dest" > "$logs/vte-install.log" 2>&1 ||
		fail "VTE install (see $logs/vte-install.log)"
	sed -i "s|^prefix=/usr\$|prefix=$prefix|" "$prefix/lib/pkgconfig/vte-2.91.pc"
	[[ "$(pkg-config --modversion vte-2.91)" == 0.76.6 ]] || fail 'vte-2.91.pc not found'
	note "PASS VTE 0.76.6 libvte-2.91.a in $((SECONDS - begin)) s ($(emar t "$prefix/lib/libvte-2.91.a" | wc -l) objects), vte-2.91.pc, patches $(basename "$vte_patch") $(basename "$vte_notices_patch")"
}

# --------------------------------------------------------------------
# Stage 3: the VTE widget demo
# --------------------------------------------------------------------
demo_build="$work/build-demo"
stage3() {
	rm -rf -- "$demo_build"
	meson setup "$demo_build" "$here/vte-demo" --cross-file "$cross" --wrap-mode=nofallback \
		-Ddefault_library=static -Dprefer_static=true -Dc_args=-pthread "-Dc_link_args=$(gtk_link_args)" \
		> "$logs/demo-setup.log" 2>&1 || fail "vte-demo meson setup (see $logs/demo-setup.log)"
	ninja -C "$demo_build" -j"$jobs" -d keeprsp > "$logs/demo-compile.log" 2>&1 || {
		grep -E '^FAILED|error' "$logs/demo-compile.log" | head -30 >&2
		fail "vte-demo build (see $logs/demo-compile.log)"
	}
	no_signature_mismatch "$logs/demo-compile.log"
	note 'PASS built vte-demo with Meson (GTK 3 Broadway, static VTE)'
}

# --------------------------------------------------------------------
# Stage 4: xfce4-terminal
# --------------------------------------------------------------------
terminal_src="$src/xfce4-terminal-${terminal_commit:0:8}"
terminal_build="$work/build-terminal"
stage4() {
	disk_check 'the xfce4-terminal build'
	rm -rf -- "$terminal_src" "$terminal_build"
	mkdir -p "$terminal_src"
	git -C "$terminal_checkout" archive "$terminal_commit" | tar -x -C "$terminal_src"
	(cd "$terminal_src" && patch -p1 --forward --quiet) < "$terminal_patch" || fail 'apply the xfce4-terminal patch'
	note "PASS exported xfce4-terminal ${terminal_commit:0:8} and applied $(basename "$terminal_patch")"
	# Meson's own link has no process runtime, whose vfork () VTE's spawn.cc
	# calls: it may leave those symbols undefined. The browser link (stage
	# 5) adds the runtime and requires every symbol again
	# (-sERROR_ON_UNDEFINED_SYMBOLS=1 comes later on its command line).
	meson setup "$terminal_build" "$terminal_src" --cross-file "$cross" --prefix=/usr --sysconfdir=/etc \
		--wrap-mode=nofallback -Ddefault_library=static -Dprefer_static=true \
		-Dc_args=-pthread "-Dc_link_args=$(gtk_link_args) -sERROR_ON_UNDEFINED_SYMBOLS=0" \
		-Dx11=disabled -Dwayland=disabled -Dbroadway=enabled -Dgtk-layer-shell=disabled \
		-Dlibutempter=disabled -Ddoc=false \
		> "$logs/terminal-setup.log" 2>&1 || {
		tail -30 "$logs/terminal-setup.log" >&2
		fail "xfce4-terminal meson setup (see $logs/terminal-setup.log)"
	}
	grep -E 'Run-time dependency (vte-2.91|gdk-broadway-3.0|libxfce4ui-2|libxfce4kbd-private-3|libxfconf-0)' \
		"$logs/terminal-setup.log" | sed 's/^/  meson: /' || true
	grep -q -- '-DENABLE_BROADWAY=1' "$terminal_build/build.ninja" || fail 'ENABLE_BROADWAY not defined'
	local begin=$SECONDS themes
	themes=()
	for f in "$terminal_src"/colorschemes/*.desktop.in; do
		themes+=("colorschemes/$(basename "${f%.desktop.in}").theme")
	done
	ninja -C "$terminal_build" -j"$jobs" -d keeprsp terminal/xfce4-terminal.js xfce4-terminal.desktop \
		"${themes[@]}" > "$logs/terminal-compile.log" 2>&1 || {
		grep -E '^FAILED|error:|undefined symbol|duplicate symbol' "$logs/terminal-compile.log" | head -40 >&2
		fail "xfce4-terminal build (see $logs/terminal-compile.log)"
	}
	no_signature_mismatch "$logs/terminal-compile.log"
	note "PASS built xfce4-terminal with Meson in $((SECONDS - begin)) s (-Dbroadway=enabled -Dx11=disabled -Dwayland=disabled, ${#themes[@]} color schemes)"
}

# --------------------------------------------------------------------
# Stage 5: data package, browser links, page
# --------------------------------------------------------------------
root="$work/rootfs"
www="$work/www"
# the terminal runtime (build-terminal-wasm.sh stage 1): the process
# runtime with kernel file descriptors, ptys, vfork () and execve ()
term_obj="$work/term-obj"
term_proc=(vibeos-proc.o vibeos-kfd.o vibeos-user.o)
# GLib's g_spawn () for vibeOS processes, from the session port's build
session_proc=(gspawn-posix.o)
passwd_objs=(musl-passwd-getpw_r.o musl-passwd-getpw_a.o musl-passwd-getpwent_a.o musl-passwd-nscd_query.o
	musl-passwd-getpwent.o musl-passwd-getgr_a.o musl-passwd-getgr_r.o musl-passwd-getgrent.o musl-passwd-getgrent_a.o)
passwd_ldflags=(-Wl,--wrap=getpwuid -Wl,--wrap=getpwnam -Wl,--wrap=getpwent)
# the libc entry points the terminal runtime wraps (build-terminal-wasm.sh)
term_wraps=(_exit _Exit ioctl fcntl dup dup2 dup3 close open chdir __sigaction sigaction __ptsname_r ptsname_r)
# with VIBEOS_FILL_FRAME=1 (the page's ?fill=1) the main window of
# xfce4-terminal fills the frame, undecorated and maximized
# (session-wasm/proc/vibeos-gtk-frame.c, which wraps GTK's init entry
# points); vte-demo does not link it
frame_src="$session_src/proc/vibeos-gtk-frame.c"
frame_link=("$work/vibeos-gtk-frame.o" -Wl,--wrap=gtk_init,--wrap=gtk_init_check,--wrap=gtk_init_with_args)

stage_rootfs() {
	local size t
	rm -rf -- "$root"
	mkdir -p "$root/etc/fonts" "$root/usr/share/fonts/truetype/dejavu" "$root/usr/share/icons/hicolor" \
		"$root/usr/share/icons/Tango" "$root/etc/xdg/gtk-3.0" "$root/usr/share/xfce4/terminal/colorschemes" \
		"$root/usr/share/applications" "$root/tmp" "$root/home/xfce/.config" "$root/usr/share/glib-2.0/schemas"
	cp -rL "$fc_prefix/etc/fonts/." "$root/etc/fonts/"
	# DejaVu Sans Mono is the terminal font (VTE's default "Monospace"
	# resolves to it through fontconfig's conf.d)
	cp "$font_dir"/DejaVuSans.ttf "$font_dir"/DejaVuSans-Bold.ttf "$font_dir"/DejaVuSansMono.ttf \
		"$font_dir"/DejaVuSansMono-Bold.ttf "$root/usr/share/fonts/truetype/dejavu/"
	cp /usr/share/icons/Tango/index.theme "$root/usr/share/icons/Tango/"
	for size in 16x16 22x22 24x24 32x32; do
		[[ -d "/usr/share/icons/Tango/$size" ]] && cp -rL "/usr/share/icons/Tango/$size" "$root/usr/share/icons/Tango/"
	done
	cp /usr/share/icons/hicolor/index.theme "$root/usr/share/icons/hicolor/"
	# xfce4-terminal's own icons, the PNG sizes its icons/meson.build
	# installs (the wasm gdk-pixbuf has no SVG loader)
	for size in 16 24 32 48 64 96 128; do
		mkdir -p "$root/usr/share/icons/hicolor/${size}x${size}/apps"
		cp "$terminal_src/icons/${size}x${size}"/*.png "$root/usr/share/icons/hicolor/${size}x${size}/apps/"
	done
	for t in Tango hicolor; do
		gtk-update-icon-cache --force --quiet "$root/usr/share/icons/$t" || fail "gtk-update-icon-cache $t"
	done
	cp "$terminal_build"/colorschemes/*.theme "$root/usr/share/xfce4/terminal/colorschemes/"
	cp "$terminal_build/xfce4-terminal.desktop" "$root/usr/share/applications/"
	# GTK reads settings.ini from every XDG_CONFIG_DIRS entry (gtksettings.c)
	cat > "$root/etc/xdg/gtk-3.0/settings.ini" <<'INI'
[Settings]
gtk-icon-theme-name=Tango
gtk-font-name=DejaVu Sans 9
INI
	cp "$gtk_src"/gtk/org.gtk.Settings.*.gschema.xml "$root/usr/share/glib-2.0/schemas/"
	glib-compile-schemas --strict "$root/usr/share/glib-2.0/schemas"
	cp "$session_src/rootfs/etc/passwd" "$session_src/rootfs/etc/group" "$root/etc/"
	# the shell and its applets: program descriptors for BusyBox
	# (build-terminal-wasm.sh stage 3), so xfce4-terminal finds the login
	# shell of /etc/passwd (/bin/sh) and execve () starts BusyBox
	cp -r "$work/busybox-rootfs/bin" "$work/busybox-rootfs/usr" "$root/"
	cp "$work/busybox-rootfs/etc/profile" "$root/etc/"
	note "INFO data: fonts $(ls "$root/usr/share/fonts/truetype/dejavu" | paste -sd' '), $(ls "$root/usr/share/xfce4/terminal/colorschemes" | wc -l) color schemes, $(find "$root/usr/share/icons" -name '*.png' | wc -l) PNG icons, Tango ($(dpkg-query -W -f='${Version}' tango-icon-theme 2>/dev/null))"
}

# relinks NAME from Meson's own link command in BUILD for a Web Worker:
# the process runtime objects, the D-Bus transport, musl's passwd lookup,
# dlsym () on the program itself (GtkBuilder's lazy type lookup), the
# browser flags and the data package; then wasm-opt -O2. Arguments after
# FACTORY are more objects and flags for this program's link.
browser_link() {
	local build="$1" target="$2" name="$3" factory="$4"
	shift 4
	local extra=("$@")
	local link_cmd script="$work/$name-browser-link.sh" proc_objs=() o
	if [[ -n "${TERMINAL_PROC_OBJS:-}" ]]; then
		read -ra proc_objs <<< "$TERMINAL_PROC_OBJS"
	else
		for o in "${term_proc[@]}"; do proc_objs+=("$term_obj/$o"); done
		for o in "${session_proc[@]}"; do proc_objs+=("$work/proc-obj/$o"); done
	fi
	for o in "${passwd_objs[@]}"; do proc_objs+=("$term_obj/$o"); done
	link_cmd="$(ninja -C "$build" -t commands "$target" | tail -n 1)"
	# the self dlsym table needs function names: Meson's link again with a
	# name section
	mkdir -p "$work/names"
	local names_cmd="${link_cmd/ -o $target / -o $work/names/$name.js --profiling-funcs }"
	[[ "$names_cmd" != "$link_cmd" ]] || fail "unexpected link command for $target"
	(cd "$build" && eval "$names_cmd") > "$logs/$name-names-link.log" 2>&1 ||
		{ tail -20 "$logs/$name-names-link.log" >&2; fail "names link of $name"; }
	python3 -I "$self_dlsym/gen-self-symbols.py" "$work/names/$name.wasm" '[a-z0-9_]+_get_type' \
		"$work/$name-self-symbols.c" > "$logs/$name-self-symbols.log" || fail "gen-self-symbols.py $name"
	rm -f -- "$work/names/$name.js" "$work/names/$name.wasm"
	emcc -pthread -O2 -c "$work/$name-self-symbols.c" -o "$work/$name-self-symbols.o"
	python3 -I - "$build" "$link_cmd" "$www/$name.js" "${proc_objs[@]}" \
		"$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
		"$work/self-dlfcn.o" "$work/$name-self-symbols.o" "${extra[@]}" > "$script" <<'PY'
import os, shlex, sys
build, cmd, out, *objects = sys.argv[1:]
args = []
for a in shlex.split(cmd):
	# Ninja passes long link lines through a response file
	if a.startswith('@'):
		args += shlex.split(open(os.path.join(build, a[1:])).read())
	else:
		args.append(a)
i = args.index('-o')
args[i + 1] = out
args[i + 2:i + 2] = objects
print('#!/usr/bin/env bash')
print('# browser link of this program (build-vte-terminal.sh stage 5); run from')
print('# its Meson build directory; extra arguments are appended to the link')
print('set -euo pipefail')
print('cd ' + shlex.quote(build))
print(shlex.join(args), end='')
PY
	local flags=(
		-sPROXY_TO_PTHREAD=1 -sEXIT_RUNTIME=1 -sPTHREAD_POOL_SIZE=8 -Wl,--wrap=exit "${passwd_ldflags[@]}"
		"${term_wraps[@]/#/-Wl,--wrap=}" --js-library "$repo/wasm/xfce/session-wasm/proc/vibeos-kfd.js"
		-sSTACK_SIZE=4194304 -sDEFAULT_PTHREAD_STACK_SIZE=1048576
		-sINITIAL_MEMORY=268435456 -sALLOW_MEMORY_GROWTH=1
		-sMODULARIZE=1 "-sEXPORT_NAME=$factory" -sENVIRONMENT=web,worker
		-sERROR_ON_UNDEFINED_SYMBOLS=1 -sASSERTIONS=0 -O0 --profiling-funcs
		-sEXPORTED_FUNCTIONS=_main,_malloc,_free,_broadway_wasm_client_deliver
		-sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8,ENV,FS,wasmMemory
		"-sINCOMING_MODULE_JS_API=[arguments,thisProgram,locateFile,mainScriptUrlOrBlob,print,printErr,preRun,onExit,onAbort]"
		--preload-file "$root@/"
	)
	printf ' %q' "${flags[@]}" >> "$script"
	printf ' "$@"\n' >> "$script"
	chmod 755 "$script"
	local begin=$SECONDS
	bash "$script" > "$logs/$name-browser-link.log" 2>&1 || {
		grep -E 'error|undefined symbol|duplicate symbol' "$logs/$name-browser-link.log" | head -30 >&2
		fail "browser link of $name (see $logs/$name-browser-link.log)"
	}
	no_signature_mismatch "$logs/$name-browser-link.log"
	local linked
	linked=$(stat -c %s "$www/$name.wasm")
	# emcc's own -O2 runs --post-emscripten after --fpcast-emu, which breaks
	# validation (docs/XFCE_BROADWAY_BROWSER.md, "Optimized link")
	# wasm-opt parses and validates the module (wasm-ld can emit invalid
	# code for a --wrap, build-terminal-wasm.sh validate_wasm)
	"$demo/toolchains/emsdk/upstream/bin/wasm-opt" "$www/$name.wasm" -O2 -g -o "$www/$name.wasm" \
		>> "$logs/$name-browser-link.log" 2>&1 || fail "wasm-opt of $name.wasm (see $logs/$name-browser-link.log)"
	note "PASS linked $name.wasm for a Web Worker in $((SECONDS - begin)) s: $linked bytes, -O2 $(stat -c %s "$www/$name.wasm") bytes, data $(stat -c %s "$www/$name.data") bytes; self dlsym: $(cat "$logs/$name-self-symbols.log"); link script $script"
}

stage5() {
	local input m pin
	for input in "$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" "$broadway/www/broadwayd.wasm" \
		"$dbus/www/gdbus-wasm-bus.wasm" "$dbus/www/xfconfd.wasm" "$dbus/www/xfconf-query.wasm" \
		"${term_proc[@]/#/$term_obj/}" "${passwd_objs[@]/#/$term_obj/}" "${session_proc[@]/#/$session_obj/}" \
		"$www/busybox.wasm" "$work/busybox-rootfs/bin/sh" \
		"$demo_build/vte-demo.js" "$terminal_build/terminal/xfce4-terminal.js" "$frame_src"; do
		[[ -s "$input" ]] || fail "missing input $input"
	done
	for pin in "$broadway_js_pin  $gtk_src/gdk/broadway/broadway.js" "$rawinflate_pin  $gtk_src/gdk/broadway/rawinflate.min.js"; do
		printf '%s\n' "$pin" | sha256sum --check --status || fail "pin mismatch: ${pin#*  }"
	done
	# a snapshot of the session port's gspawn-posix.o (that build may run
	# again meanwhile); proc-objects.txt records what was linked
	rm -rf -- "$work/proc-obj" "$work/www-gtk"	# www-gtk: the page directory of earlier builds
	mkdir -p "$work/proc-obj" "$www"
	cp "${session_proc[@]/#/$session_obj/}" "$work/proc-obj/"
	(cd "$work/proc-obj" && sha256sum ./*.o && cd "$term_obj" && sha256sum "${term_proc[@]}" "${passwd_objs[@]}") > "$work/proc-objects.txt"
	emcc -pthread -O2 -c "$self_dlsym/self-dlfcn.c" -o "$work/self-dlfcn.o"
	# shellcheck disable=SC2046
	emcc -pthread -O2 $(pkg-config --cflags gtk+-3.0) -c "$frame_src" -o "$work/vibeos-gtk-frame.o"
	stage_rootfs
	browser_link "$demo_build" vte-demo.js vte-demo createVteDemo
	browser_link "$terminal_build" terminal/xfce4-terminal.js xfce4-terminal createXfce4Terminal "${frame_link[@]}"

	cp "$gtk_src/gdk/broadway/broadway.js" "$gtk_src/gdk/broadway/rawinflate.min.js" "$www/"
	cp "$gtk_src/COPYING" "$www/COPYING.gtk"
	for m in "$vte_src"/COPYING*; do cp "$m" "$www/${m##*/}.vte"; done
	cp "$terminal_src/COPYING" "$www/COPYING.xfce4-terminal"
	cp "$src/lz4-1.10.0/lib/LICENSE" "$www/COPYING.lz4"
	cp "$broadway"/www/broadwayd.{js,wasm} "$www/"
	cp "$broadway_src"/www/broadway-socket.js "$broadway_src"/www/broadway-split.js "$www/"
	cp "$repo"/wasm/xfce/session-wasm/www/{proc-kernel.mjs,kernel-tty.mjs,kernel-fs.mjs,proc-worker.js} "$www/"
	for m in gdbus-wasm-bus xfconfd xfconf-query; do
		cp "$dbus/www/$m.mjs" "$dbus/www/$m.wasm" "$www/"
	done
	cp "$dbus/www/dbus-wasm-host.mjs" "$www/"
	cp "$here"/www/terminal.html "$here"/www/terminal-page.mjs "$www/"
	ls -l "$www" > "$work/www-files.txt"
	note "PASS staged $www ($(du -sh "$www" | cut -f1))"
}

stage_wanted 1 && stage1
stage_wanted 2 && stage2
stage_wanted 3 && stage3
stage_wanted 4 && stage4
stage_wanted 5 && stage5
note 'PASS build-vte-terminal.sh finished'

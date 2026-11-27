#!/usr/bin/env bash
# Reproducible upstream GTK 3.24.53 Broadway wasm32 dependency build.
# Build artifacts live in the ignored .parity directory, not volatile /tmp.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
dry_run=0
full_build=0
if [[ "${1:-}" == '--dry-run' && "$#" -eq 1 ]]; then
	dry_run=1
elif [[ "${1:-}" == '--full' && "$#" -eq 1 ]]; then
	full_build=1
elif [[ "$#" -ne 0 ]]; then
	echo 'Usage: build-gtk3-broadway.sh [--dry-run|--full]' >&2
	exit 2
fi

# Only a fixed ignored location is allowed. Existing stage markers support
# restart after an interrupted compile without rerunning dependency builds.
work="$root/../../.parity/xfce-gtk3-build"
[[ -z "${XFCE_GTK3_WORKDIR:-}" || "${XFCE_GTK3_WORKDIR}" == "$work" ]] || {
	echo "Refusing external XFCE_GTK3_WORKDIR: ${XFCE_GTK3_WORKDIR}" >&2
	exit 2
}
[[ ! -L "$work" ]] || { echo "Refusing symlink build root: $work" >&2; exit 2; }
[[ ! -L "$root/../../.parity" ]] || {
	echo 'Refusing symlink .parity parent for persistent build' >&2
	exit 2
}

cross="$demo/tooling/emscripten.cross"
gtk_source="$demo/upstream/gtk3"
cairo_source="$demo/upstream/cairo"
target_prefix="$demo/build/prefix"
target_pc="$target_prefix/lib/pkgconfig"
gtk_meson_sha='0483c493460135593465fd3b614a06fe8b93a849c28eb4aefeb57af3dff23eca'
cairo_meson_sha='3c2cad58d9c9f757e9cff46bc886184c330917d4200b945a219a2ad0859001dd'
cairo_options_sha='a86060fc0e96bf09d9c6ede96c196066a9816965bab2ed56176fb1d170ea7513'
gio_host_url='https://deb.debian.org/debian/pool/main/g/glib2.0/libgio-2.0-dev-bin_2.84.4-3~deb13u5_amd64.deb'
gio_host_sha='d43dddb9b306cb8427bd383e100b8510da8cfa03b5968624f3787bc66a5a95b8'
# GTK is built from an export of this commit of the xfce-demo checkout with
# the vibeOS patches below applied (the checkout itself is never edited)
gtk_commit='f90db0289333c52b86b08060d6c5ee49742adb28'
gtk_patches=(
	"$root/patches/gtk-3.24.53-broadway-initialize-monitor.patch fbc029c81deb66451a73c42a2bd49b015a386d3a781daa485b156f2baa2b096e"
	"$root/patches/gtk-3.24.53-broadway-keymap-consumed-modifiers.patch 77b03f4e39af89fbcb8137e62c846dcca6eaaceee2da95ab6a9a40c6e4ad1c21"
	"$root/patches/gtk-3.24.53-accel-map-save-one-write.patch 193b727f34c208d42d650ba4917b4da0aa946dbe3f06ca73bc2a26e0ea857bf1"
	"$root/patches/gtk-3.24.53-broadway-cursor-theme.patch 6e9290235cce594cbb6073684a7ec03f402d68a564880f713288331da2a7dd0c"
	"$root/patches/gtk-3.24.53-theme-png-check-assets.patch 2aa7662c311ea5d94fd0675719abf2de2ec6284b9d9a2756e1e458e88710ce5c"
)
# GTK compiles its install directories in (GTK_DATA_PREFIX, GTK_LIBDIR,
# GTK_SYSCONFDIR, GTK_DATADIR, GTK_LOCALEDIR). They are /usr and /etc, the
# layout of the vibeOS root file systems, never this build directory.
gtk_prefix_dir=/usr

for required in \
	"$cross" "$demo/toolchains/emsdk/emsdk_env.sh" \
	"$gtk_source/meson.build" "$cairo_source/meson.build" \
	"$cairo_source/meson.options" \
	"$target_pc/gio-2.0.pc" "$target_pc/glib-2.0.pc" \
	"$target_pc/gobject-2.0.pc" "$target_pc/gdk-pixbuf-2.0.pc" \
	"$target_pc/zlib.pc" "$target_pc/libpng.pc"; do
	[[ -f "$required" ]] || { echo "Missing pinned target input: $required" >&2; exit 1; }
done
for tool in meson pkg-config sha256sum sed grep curl dpkg-deb; do
	command -v "$tool" >/dev/null || { echo "Missing host tool: $tool" >&2; exit 1; }
done
[[ -x /usr/bin/glib-compile-schemas ]] || {
	echo 'Missing Debian host /usr/bin/glib-compile-schemas' >&2
	exit 1
}
[[ "$(/usr/bin/glib-compile-schemas --version)" == '2.84.4' ]] || {
	echo 'Expected Debian host glib-compile-schemas 2.84.4' >&2
	exit 1
}

printf '%s  %s\n' \
	"$gtk_meson_sha" "$gtk_source/meson.build" \
	"$cairo_meson_sha" "$cairo_source/meson.build" \
	"$cairo_options_sha" "$cairo_source/meson.options" | sha256sum --check --status
git -C "$gtk_source" cat-file -e "$gtk_commit^{commit}" || { echo "Missing GTK commit $gtk_commit in $gtk_source" >&2; exit 1; }
for pin in "${gtk_patches[@]}"; do
	printf '%s  %s\n' "${pin##* }" "${pin% *}" | sha256sum --check --status || {
		echo "Missing or changed pinned GTK patch ${pin% *}" >&2
		exit 1
	}
done
# the GTK source tree and build directory are named by the commit and the
# patch pins, so a changed patch set never reuses an old build
gtk_id="$(printf '%s\n' "$gtk_commit" "${gtk_patches[@]##* }" "prefix=$gtk_prefix_dir" | sha256sum | cut -c1-12)"
echo "PASS pinned upstream GTK3 $gtk_commit with ${#gtk_patches[@]} patch(es) (build id $gtk_id), Cairo and Cairo Meson option fingerprints"

# This mode checks source inputs and prints the plan, without creating
# directories, downloading archives, or launching any compiler.
if [[ "$dry_run" == 1 ]]; then
	echo 'DRY RUN ONLY: no directory created or build launched'
	echo "Working directory: $work (persistent, ignored, incremental)"
	echo '1. Run source-verified build-fontconfig-wasm.sh with persistent isolated intermediates'
	echo '2. Run probe-atk-deps.sh and probe-epoxy-deps.sh in persistent isolated prefixes'
	echo '3. Rebuild Cairo 1.18.7 with zlib/png/glib/fontconfig/freetype'
	echo '4. Stage a canonical prefix with exactly one upgraded libcairo.a and the Pango stack'
	echo '   Include a private CommonJS package.json so Node executes Emscripten smoke files'
	echo '5. Fetch and SHA256-check Debian host GLib resource generator into isolated tools'
	echo '6. Stage a copy of target gio-2.0.pc overriding only two host generator variables'
	echo "7. Export GTK $gtk_commit to gtk-src-$gtk_id and apply the pinned patches:"
	printf '   %s\n' "${gtk_patches[@]%% *}"
	echo "8. Configure and compile it in gtk-build-$gtk_id with target-only pkg-config"
	echo '9. Compile core GTK/GDK archives, optionally link/install helpers using --full'
	echo "10. Point gtk-build at gtk-build-$gtk_id with one rename (consumers never see a partial build)"
	exit 0
fi

mkdir -p -- "$work"
# Emscripten's generated .js smoke programs are CommonJS. Without this nearest
# package.json, nested output under vibeOS inherits the repo's type=module
# and Node throws "require is not defined" before any WASM code runs.
if [[ -e "$work/package.json" ]]; then
	[[ "$(tr -d '[:space:]' < "$work/package.json")" == '{"type":"commonjs"}' ]] || {
		echo "Refusing existing non-CommonJS package.json: $work/package.json" >&2
		exit 2
	}
else
	printf '{"type":"commonjs"}\n' > "$work/package.json"
fi
echo "GTK3 isolated work: $work"
echo 'This build can be expensive. Only ignored .parity files are created; no source edits.'

complete() { [[ -s "$work/.stage-$1" ]]; }
mark_complete() { printf 'complete\n' > "$work/.stage-$1"; }

# Existing sub-build scripts cannot resume their own Meson setup halfway
# through. If a stage did not complete, reset only its private worktree so a
# rerun is deterministic. Finished stages are never rebuilt needlessly.
reset_incomplete() {
	local stage="$1" directory="$2"
	[[ "$directory" == "$work/"* && ! -L "$directory" ]] || {
		echo "Refusing unsafe stage reset: $directory" >&2
		exit 2
	}
	if ! complete "$stage" && [[ -d "$directory" ]]; then
		echo "Resetting incomplete private $stage stage: $directory"
		rm -rf -- "$directory"
	fi
}

# Source the preexisting Emscripten SDK but keep Meson and pkg-config pointed
# to the target. Host binaries are only ever used for code generation.
source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PKG_CONFIG_PATH=''
export PKG_CONFIG_SYSTEM_INCLUDE_PATH=''
export PKG_CONFIG_SYSTEM_LIBRARY_PATH=''

echo 'Building the complete pinned FreeType/Fontconfig/Pango/Cairo dependency chain'
font_work="$work/fontconfig-chain"
# the chain and the merged library directory are named by the chain's
# scripts, so a changed script (compiled-in paths, flags) rebuilds both
fc_id="$(cat "$root/build-fontconfig-wasm.sh" "$root/build-harfbuzz-wasm.sh" "$root/build-fribidi-pango.sh" | sha256sum | cut -c1-12)"
if [[ -s "$work/.stage-fontconfig" && ! -s "$work/.stage-fontconfig-$fc_id" ]]; then
	rm -f -- "$work/.stage-fontconfig" "$work/.stage-merged"
fi
reset_incomplete "fontconfig-$fc_id" "$font_work"
if ! complete "fontconfig-$fc_id"; then
	# This worker's existing source-pinned build supports a caller-specified
	# working directory and writes all its own downloaded sources there.
	XFCE_DEMO="$demo" XFCE_FONTCONFIG_WORKDIR="$font_work" \
		bash "$root/build-fontconfig-wasm.sh" > "$work/fontconfig-chain.log" 2>&1 || {
			tail -45 "$work/fontconfig-chain.log" >&2
			exit 1
		}
	mark_complete "fontconfig-$fc_id"
fi
font_prefix="$font_work/prefix"
fribidi_prefix="$font_work/text-chain/fribidi-deps/fribidi-prefix"
for file in \
	"$font_prefix/lib/pkgconfig/pangocairo.pc" \
	"$font_prefix/lib/pkgconfig/cairo-ft.pc" \
	"$font_prefix/lib/pkgconfig/fontconfig.pc" \
	"$fribidi_prefix/lib/pkgconfig/fribidi.pc"; do
	[[ -s "$file" ]] || { echo "Missing generated target dependency: $file" >&2; exit 1; }
done

echo 'Building pinned target ATK and Epoxy in separate isolated prefixes'
atk_work="$work/atk"
epoxy_work="$work/epoxy"
reset_incomplete atk "$atk_work"
reset_incomplete epoxy "$epoxy_work"
if ! complete atk; then
	XFCE_DEMO="$demo" XFCE_ATK_WORK="$atk_work" \
		bash "$root/probe-atk-deps.sh" > "$work/atk.log" 2>&1 || {
			tail -45 "$work/atk.log" >&2
			exit 1
		}
	mark_complete atk
fi
if ! complete epoxy; then
	XFCE_DEMO="$demo" XFCE_EPOXY_WORK="$epoxy_work" \
		bash "$root/probe-epoxy-deps.sh" > "$work/epoxy.log" 2>&1 || {
			tail -45 "$work/epoxy.log" >&2
			exit 1
		}
	mark_complete epoxy
fi
atk_prefix="$atk_work/prefix"
epoxy_prefix="$epoxy_work/prefix"
[[ -s "$atk_prefix/lib/pkgconfig/atk.pc" ]] || { echo 'Missing target ATK pkg-config' >&2; exit 1; }
[[ -s "$epoxy_prefix/lib/pkgconfig/epoxy.pc" ]] || { echo 'Missing target Epoxy pkg-config' >&2; exit 1; }

# cairo-pdf/ps depend on zlib, and cairo-svg depends on png. The earlier
# text-chain cairo-ft build deliberately disabled both, so this must create
# a separate, higher-priority static Cairo prefix, never edit that build.
cairo_prefix="$work/cairo-prefix"
mkdir -p "$cairo_prefix"
export PKG_CONFIG_LIBDIR="$font_prefix/lib/pkgconfig:$fribidi_prefix/lib/pkgconfig:$target_pc"
for package in zlib libpng freetype2 fontconfig glib-2.0 gobject-2.0 cairo-ft pangocairo; do
	pkg-config --exists "$package" || { echo "Missing wasm32 pkg-config dependency: $package" >&2; exit 1; }
done
if ! complete cairo-configure; then
	if [[ -f "$work/cairo-build/build.ninja" ]]; then
		echo 'Reusing existing Cairo Meson configuration'
	else
		meson setup "$work/cairo-build" "$cairo_source" \
			--wrap-mode=nofallback --cross-file "$cross" --prefix="$cairo_prefix" \
			-Ddefault_library=static -Dzlib=enabled -Dpng=enabled \
			-Dglib=enabled -Dfontconfig=enabled -Dfreetype=enabled \
			-Dxlib=disabled -Dxcb=disabled -Dxlib-xcb=disabled \
			-Dquartz=disabled -Ddwrite=disabled \
			-Dtests=disabled -Dgtk2-utils=disabled -Dsymbol-lookup=disabled \
			-Dgtk_doc=false -Dc_args=-pthread -Dc_link_args=-pthread \
			> "$work/cairo-setup.log" 2>&1 || {
				tail -50 "$work/cairo-setup.log" >&2
				exit 1
			}
	fi
	mark_complete cairo-configure
fi
if ! complete cairo-install; then
	meson compile -C "$work/cairo-build" -j4 > "$work/cairo-compile.log" 2>&1 || {
		tail -45 "$work/cairo-compile.log" >&2
		exit 1
	}
	meson install -C "$work/cairo-build" --no-rebuild > "$work/cairo-install.log" 2>&1
	mark_complete cairo-install
fi
for feature in cairo cairo-gobject cairo-pdf cairo-ps cairo-svg cairo-ft; do
	[[ -s "$cairo_prefix/lib/pkgconfig/$feature.pc" ]] || {
		echo "Cairo rebuild did not expose required $feature.pc" >&2
		exit 1
	}
done
for header in cairo-pdf.h cairo-ps.h cairo-svg.h; do
	[[ -s "$cairo_prefix/include/cairo/$header" ]] || {
		echo "Missing Cairo surface header after target install: $header" >&2
		exit 1
	}
done
test -s "$cairo_prefix/lib/libcairo.a"
test -s "$cairo_prefix/lib/libcairo-gobject.a"
echo 'PASS pinned Cairo 1.18.7 PDF/PS/SVG target-only static headers and archives'

# Build a single canonical target library directory. Multiple Cairo archives
# occurred in the previous separate Pango and GTK prefixes, and emcc's -L
# order could silently select the old one with incompatible pthread atomics.
# This directory contains exactly one file named libcairo.a, copied LAST from
# the required zlib/png-enabled build. Include paths in .pc files still point
# to their original verified source prefixes, but all libdir variables point
# to this one merged archive directory, so no old Cairo is selected.
merged_prefix="$work/merged-prefix"
merged_lib="$merged_prefix/lib"
merged_pc="$merged_lib/pkgconfig"
if ! complete "merged-$fc_id"; then
	rm -rf -- "$merged_prefix"
	mkdir -p "$merged_pc"
	shopt -s nullglob
	for prefix in "$target_prefix" "$font_prefix" "$fribidi_prefix" "$atk_prefix" "$epoxy_prefix" "$cairo_prefix"; do
		for archive in "$prefix"/lib/*.a; do
			cp -fL -- "$archive" "$merged_lib/${archive##*/}"
		done
		for original in "$prefix"/lib/pkgconfig/*.pc; do
			sed "s|^libdir=.*|libdir=$merged_lib|" "$original" > "$merged_pc/${original##*/}"
		done
	done
	shopt -u nullglob
	cmp -s "$merged_lib/libcairo.a" "$cairo_prefix/lib/libcairo.a" || {
		echo 'Merged libcairo.a is not the upgraded PDF/PS/SVG archive' >&2
		exit 1
	}
	mark_complete "merged-$fc_id"
fi
test -s "$merged_lib/libcairo.a"
test -s "$merged_lib/libpangocairo-1.0.a"
test -s "$merged_lib/libatk-1.0.a"
test -s "$merged_lib/libepoxy.a"
# GLib's installed pkg-config Cflags use ${libdir}/glib-2.0/include for
# generated glibconfig.h. The canonical libdir is intentionally rebased,
# so carry the matching wasm32-generated header into that target tree too.
mkdir -p "$merged_lib/glib-2.0/include"
cp -f -- "$target_prefix/lib/glib-2.0/include/glibconfig.h" \
	"$merged_lib/glib-2.0/include/glibconfig.h"
test -s "$merged_lib/glib-2.0/include/glibconfig.h"
cmp -s "$merged_lib/libcairo.a" "$cairo_prefix/lib/libcairo.a"
echo "PASS single canonical wasm32 Cairo/Pango/ATK/Epoxy library directory: $merged_lib"

# glib-compile-resources is a native Linux code generator. Download an exact
# Debian version into this isolated tree; never mix its binary libraries into
# PKG_CONFIG_LIBDIR, CFLAGS or the final linker.
tools_dir="$work/host-tools"
mkdir -p "$tools_dir"
deb="$tools_dir/libgio-2.0-dev-bin_2.84.4-3~deb13u5_amd64.deb"
if ! printf '%s  %s\n' "$gio_host_sha" "$deb" | sha256sum --check --status 2>/dev/null; then
	curl -fLsS --retry 2 --max-time 120 "$gio_host_url" -o "$deb"
fi
printf '%s  %s\n' "$gio_host_sha" "$deb" | sha256sum --check --status
if ! complete host-tools; then
	dpkg-deb --extract "$deb" "$tools_dir/debian"
	mark_complete host-tools
fi
resource_tool="$tools_dir/debian/usr/bin/glib-compile-resources"
[[ -x "$resource_tool" ]] || { echo "Missing extracted host resource tool: $resource_tool" >&2; exit 1; }
[[ "$($resource_tool --version)" == '2.84.4' ]] || {
	echo 'Unexpected host resource compiler version' >&2
	exit 1
}
# Meson's gnome.compile_resources() also invokes the generator by basename
# during dependency scanning, so the isolated host binary must be in PATH.
export PATH="$(dirname "$resource_tool"):$PATH"

# Meson's GNOME module reads gio-2.0.pc tool variables. Override only the
# compiler paths in a COPY of the canonical target .pc. The canonical copy
# already contains the merged target libdir and unchanged target Cflags.
tool_pc="$work/pkgconfig-tools"
mkdir -p "$tool_pc"
sed \
	-e "s|^glib_compile_resources=.*|glib_compile_resources=$resource_tool|" \
	-e 's|^glib_compile_schemas=.*|glib_compile_schemas=/usr/bin/glib-compile-schemas|' \
	"$merged_pc/gio-2.0.pc" > "$tool_pc/gio-2.0.pc"
grep -Fx "glib_compile_resources=$resource_tool" "$tool_pc/gio-2.0.pc" >/dev/null
grep -Fx 'glib_compile_schemas=/usr/bin/glib-compile-schemas' "$tool_pc/gio-2.0.pc" >/dev/null
diff -u \
	<(sed '/^glib_compile_resources=/d; /^glib_compile_schemas=/d' "$merged_pc/gio-2.0.pc") \
	<(sed '/^glib_compile_resources=/d; /^glib_compile_schemas=/d' "$tool_pc/gio-2.0.pc") \
	> "$work/gio-pc-untouched-fields.diff"

export PKG_CONFIG_LIBDIR="$tool_pc:$merged_pc"
for package in gio-2.0 glib-2.0 gobject-2.0 cairo cairo-gobject cairo-pdf cairo-ps cairo-svg pangocairo fribidi atk epoxy gdk-pixbuf-2.0; do
	pkg-config --exists "$package" || { echo "Missing target GTK3 package: $package" >&2; exit 1; }
done
[[ "$(pkg-config --variable=glib_compile_resources gio-2.0)" == "$resource_tool" ]]
[[ "$(pkg-config --variable=glib_compile_schemas gio-2.0)" == '/usr/bin/glib-compile-schemas' ]]
pkg-config --variable=libdir gio-2.0 | grep -Fx "$merged_lib" >/dev/null
pkg-config --variable=libdir cairo | grep -Fx "$merged_lib" >/dev/null
pkg-config --variable=libdir pangocairo | grep -Fx "$merged_lib" >/dev/null

# The patched GTK source: an export of the pinned commit (git archive, so
# untracked files of the checkout never leak in) plus the pinned patches,
# moved into place with one rename once it is complete.
gtk_tree="$work/gtk-src-$gtk_id"
gtk_build="$work/gtk-build-$gtk_id"
reset_incomplete "gtk-src-$gtk_id" "$gtk_tree"
if ! complete "gtk-src-$gtk_id"; then
	export_dir="$work/.gtk-src-export-$$"
	rm -rf -- "$export_dir"
	mkdir -p "$export_dir"
	git -C "$gtk_source" archive "$gtk_commit" | tar -x -C "$export_dir"
	for pin in "${gtk_patches[@]}"; do
		(cd "$export_dir" && patch -p1 --forward --quiet) < "${pin% *}" || {
			echo "Failed to apply ${pin% *}" >&2
			exit 1
		}
	done
	mv -T -- "$export_dir" "$gtk_tree"
	mark_complete "gtk-src-$gtk_id"
fi
grep -q '^    \*consumed_modifiers = 0;$' "$gtk_tree/gdk/broadway/gdkkeys-broadway.c" || {
	echo "Patched GTK source $gtk_tree lacks the Broadway keymap fix" >&2
	exit 1
}
echo "PASS GTK source $gtk_tree: $gtk_commit with $(printf '%s ' "${gtk_patches[@]%% *}" | sed "s|$root/patches/||g")"

echo 'Configuring pinned GTK3 Broadway, without host X11 or Wayland libraries'
reset_incomplete "gtk-configure-$gtk_id" "$gtk_build"
if ! complete "gtk-configure-$gtk_id"; then
	meson setup "$gtk_build" "$gtk_tree" \
		--wrap-mode=nofallback --cross-file "$cross" --prefix="$gtk_prefix_dir" --libdir=lib \
		-Ddefault_library=static \
		-Dx11_backend=false -Dwayland_backend=false -Dbroadway_backend=true \
		-Dquartz_backend=false -Dwin32_backend=false \
		-Dintrospection=false -Dtests=false -Ddemos=false -Dexamples=false \
		-Dprint_backends=file \
		-Dc_args=-pthread "-Dc_link_args=['-pthread','-L$merged_lib']" \
		> "$work/gtk-setup-$gtk_id.log" 2>&1 || {
			tail -50 "$work/gtk-setup-$gtk_id.log" >&2
			exit 1
		}
	mark_complete "gtk-configure-$gtk_id"
fi

# GTK also defines icon-cache and utility executables. Those can fail to
# link on wasm32 because of host-only ftw/pthread_getaffinity_np entrypoints,
# even when both REAL GTK/GDK libraries have already compiled successfully.
# Build archives explicitly and never misreport optional helpers as core GTK.
if ! complete "gtk-core-$gtk_id"; then
	meson compile -C "$gtk_build" -j4 \
		gdk-3 gtk-3 > "$work/gtk-core-compile-$gtk_id.log" 2>&1 || {
			tail -55 "$work/gtk-core-compile-$gtk_id.log" >&2
			exit 1
		}
	mark_complete "gtk-core-$gtk_id"
fi
test -s "$gtk_build/gdk/libgdk-3.a"
test -s "$gtk_build/gtk/libgtk-3.a"
emar t "$gtk_build/gdk/libgdk-3.a" | grep -q 'gdkkeys-broadway[.]c[.]o$' || {
	echo "libgdk-3.a of $gtk_build has no Broadway keymap object" >&2
	exit 1
}

# Optional full install for the users of GTK helper executables. Unlike core
# archives, this may fail at target link on Emscripten. Leave the archives and
# exact logs intact, distinguish the failure and never declare full success.
if [[ "$full_build" == 1 ]]; then
	if ! complete "gtk-full-$gtk_id"; then
		if ! meson compile -C "$gtk_build" -j4 > "$work/gtk-full-compile-$gtk_id.log" 2>&1; then
			echo 'GTK3 core built, but optional full helper executable linking failed:' >&2
			tail -55 "$work/gtk-full-compile-$gtk_id.log" >&2
			echo "See logs and core archives in $work" >&2
			exit 1
		fi
		# installed for /usr: the destdir's usr and etc lead into gtk-prefix
		gtk_dest="$work/gtk-destdir"
		rm -rf -- "$gtk_dest"
		mkdir -p "$gtk_dest" "$work/gtk-prefix/etc"
		ln -s "$work/gtk-prefix" "$gtk_dest/usr"
		ln -s "$work/gtk-prefix/etc" "$gtk_dest/etc"
		meson install -C "$gtk_build" --no-rebuild --destdir "$gtk_dest" > "$work/gtk-install-$gtk_id.log" 2>&1 || {
			tail -55 "$work/gtk-install-$gtk_id.log" >&2
			exit 1
		}
		mark_complete "gtk-full-$gtk_id"
	fi
	test -s "$work/gtk-prefix/lib/libgdk-3.a"
	test -s "$work/gtk-prefix/lib/libgtk-3.a"
	test -s "$work/gtk-prefix/lib/pkgconfig/gtk+-3.0.pc"
	echo "PASS full upstream GTK3 Broadway build and install: $work/gtk-prefix"
fi

# Publish: every consumer reads $work/gtk-build (the archives, generated
# headers, compile_commands.json, meson-info). It becomes a symlink to the
# finished build directory, replaced with one rename, so a consumer sees the
# old complete build or the new complete build, never a partial one. The
# first time, gtk-build is the real directory of the earlier unpatched
# build: the two are exchanged (renameat2 RENAME_EXCHANGE) and that
# directory is kept under a dated name, not deleted.
link_next="$work/.gtk-build.next"
ln -sfn -- "gtk-build-$gtk_id" "$link_next"
if [[ -d "$work/gtk-build" && ! -L "$work/gtk-build" ]]; then
	mv -T --exchange -- "$link_next" "$work/gtk-build"
	mv -T -- "$link_next" "$work/gtk-build-before-$(date -u +%Y%m%dT%H%M%SZ)"
else
	mv -T -- "$link_next" "$work/gtk-build"
fi
[[ "$(readlink "$work/gtk-build")" == "gtk-build-$gtk_id" ]]
# a plain archive copy for callers that want only the two libraries, each
# replaced with a rename as well
mkdir -p "$work/gtk-core-prefix/lib"
for archive in gdk/libgdk-3.a gtk/libgtk-3.a; do
	cp -f -- "$gtk_build/$archive" "$work/gtk-core-prefix/lib/.${archive##*/}.new"
	mv -f -- "$work/gtk-core-prefix/lib/.${archive##*/}.new" "$work/gtk-core-prefix/lib/${archive##*/}"
done
echo "PASS real upstream GTK3 Broadway GDK/GTK wasm32 core archives: $work/gtk-build -> gtk-build-$gtk_id ($(sha256sum "$gtk_build/gdk/libgdk-3.a" | cut -c1-16) libgdk-3.a), $work/gtk-core-prefix/lib"

echo 'NOTE: static archive compilation does not prove runnable GTK Broadway output.'
echo "Logs and persistent resume markers: $work"

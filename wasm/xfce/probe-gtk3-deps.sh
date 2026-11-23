#!/usr/bin/env bash
# Probe real GTK3 dependency resolution and compile Cairo's GObject adapter
# for wasm32. This script writes only into a disposable temporary directory.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
work="${XFCE_GTK3_PROBE_DIR:-$(mktemp -d /tmp/xfce-gtk3-deps-XXXXXXXX)}"
mkdir -p "$work"
echo "Audit output: $work"

for required in "$demo/upstream/gtk3/meson.build" \
	"$demo/upstream/cairo/meson.build" \
	"$demo/upstream/cairo/meson.options" \
	"$demo/upstream/cairo/util/cairo-gobject/meson.build"; do
	if [[ ! -f "$required" ]]; then
		echo "Required upstream source missing: $required" >&2
		exit 1
	fi
done

# Fail closed if the source layouts and associated dependency requirements drift.
printf '%s\n' \
	"3c2cad58d9c9f757e9cff46bc886184c330917d4200b945a219a2ad0859001dd  $demo/upstream/cairo/meson.build" \
	"a86060fc0e96bf09d9c6ede96c196066a9816965bab2ed56176fb1d170ea7513  $demo/upstream/cairo/meson.options" \
	"0fa5a03e10ddbebc3071d00c86bcd282739d5e0c88a78efd473659dc64f8e53a  $demo/upstream/cairo/util/cairo-gobject/meson.build" \
	"0483c493460135593465fd3b614a06fe8b93a849c28eb4aefeb57af3dff23eca  $demo/upstream/gtk3/meson.build" \
	"b55c17fe1060717b20de6a235cb74dc61f4b3638c265fd9ff51d329dda321839  $demo/upstream/gtk3/subprojects/pango/meson.build" \
	| sha256sum --check --status
echo 'PASS pinned Cairo 1.18.7 / GTK3 3.24.53 / bundled Pango source fingerprints'

source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PKG_CONFIG_LIBDIR="$demo/build/prefix/lib/pkgconfig"
cross="$demo/tooling/emscripten.cross"
gtk_options=(
	--cross-file "$cross"
	--prefix="$work/gtk-prefix"
	-Dx11_backend=false
	-Dwayland_backend=false
	-Dbroadway_backend=false
	-Dquartz_backend=false
	-Dwin32_backend=false
	-Dintrospection=false
	-Dtests=false
	-Ddemos=false
	-Dexamples=false
)

# Preserve a reliable initial missing-dependency probe rather than pretending
# that a missing pkg-config package can be satisfied by host libraries.
if meson setup "$work/gtk-initial" "$demo/upstream/gtk3" \
	--wrap-mode=nofallback "${gtk_options[@]}" > "$work/gtk-initial.log" 2>&1; then
	echo 'Unexpectedly configured GTK3 before cairo-gobject build' >&2
	exit 1
fi
if ! grep -Fq 'Dependency "cairo-gobject" not found' "$work/gtk-initial.log"; then
	echo 'GTK3 first missing dependency changed:' >&2
	tail -30 "$work/gtk-initial.log" >&2
	exit 1
fi
echo 'PASS initial GTK3 configure stops at missing required cairo-gobject'

meson setup "$work/cairo-build" "$demo/upstream/cairo" \
	--wrap-mode=nofallback \
	--cross-file "$cross" --prefix="$work/cairo-prefix" \
	-Ddefault_library=static -Dglib=enabled -Dfontconfig=disabled \
	-Dfreetype=disabled -Dxlib=disabled -Dxcb=disabled \
	-Dxlib-xcb=disabled -Dpng=disabled -Dzlib=disabled \
	-Dtests=disabled -Dgtk2-utils=disabled -Dsymbol-lookup=disabled \
	-Dgtk_doc=false -Dc_args=-pthread -Dc_link_args=-pthread \
	> "$work/cairo-setup.log" 2>&1
meson compile -C "$work/cairo-build" -j4 > "$work/cairo-compile.log" 2>&1
meson install -C "$work/cairo-build" --no-rebuild > "$work/cairo-install.log" 2>&1
test -s "$work/cairo-prefix/lib/libcairo-gobject.a"
test -s "$work/cairo-prefix/lib/libcairo.a"
echo 'PASS real Emscripten wasm32 static cairo and cairo-gobject archives'

export PKG_CONFIG_LIBDIR="$work/cairo-prefix/lib/pkgconfig:$demo/build/prefix/lib/pkgconfig"
pkg-config --modversion cairo cairo-gobject > "$work/cairo-versions.txt"
emcc "$root/cairo-gobject-smoke.c" -o "$work/cairo-gobject-smoke.js" \
	$(pkg-config --cflags --static --libs cairo-gobject) \
	-pthread -sPTHREAD_POOL_SIZE=4 -sSTACK_SIZE=1048576 -sASSERTIONS=2 \
	> "$work/cairo-smoke-link.log" 2>&1
"${EMSDK_NODE:-node}" "$work/cairo-gobject-smoke.js" \
	| tee "$work/cairo-smoke-runtime.log"

# After Cairo is available GTK3 advances to Pango. Use nofallback here so the
# missing target-only package is visible rather than downloading a mismatched
# latest fallback release.
if meson setup "$work/gtk-with-cairo" "$demo/upstream/gtk3" \
	--wrap-mode=nofallback "${gtk_options[@]}" > "$work/gtk-with-cairo.log" 2>&1; then
	echo 'GTK3 unexpectedly configured without Pango and other dependencies' >&2
	exit 1
fi
if ! grep -Eq 'Dependency .pango. is required but not found' "$work/gtk-with-cairo.log"; then
	echo 'GTK3 next missing dependency changed:' >&2
	tail -30 "$work/gtk-with-cairo.log" >&2
	exit 1
fi
echo 'PASS GTK3 advances to missing required pango >= 1.41.0'

echo 'Remaining requirements after Pango, from pinned GTK3 meson.build:'
echo 'fribidi >=0.19.7; pangocairo; gdk-pixbuf-2.0 >=2.30.0 (present)'
echo 'epoxy >=1.4; atk >=2.35.1; optional harfbuzz >=0.9'
echo 'Bundled Pango 1.59.0 needs GLib >=2.88, target has GLib 2.86.0.'

# Optional fully source-checked probe for an older, GLib 2.86-compatible Pango.
# Obtain https://download.gnome.org/sources/pango/1.56/pango-1.56.4.tar.xz
# separately (SHA256 17065e2fcc5f5a5bdbffc884c956bfc7c451a96e8c4fb2f8ad837c6413cb5a01).
# Pass XFCE_PANGO_SOURCE to its unpacked pango-1.56.4 directory.
if [[ -n "${XFCE_PANGO_SOURCE:-}" ]]; then
	printf '%s\n' \
		"c804cc0e0f364d1e9f67cdc3ee44f93d3f0bc67be073525c60087a017455199e  $XFCE_PANGO_SOURCE/meson.build" \
		| sha256sum --check --status
	echo 'PASS Pango 1.56.4 pinned source fingerprint'
	if meson setup "$work/pango-compatible" "$XFCE_PANGO_SOURCE" \
		--wrap-mode=nofallback --cross-file "$cross" \
		-Dintrospection=disabled -Ddocumentation=false \
		-Dbuild-testsuite=false -Dbuild-examples=false \
		> "$work/pango-compatible.log" 2>&1; then
		echo 'Pango 1.56.4 unexpectedly configured successfully; inspect the dependency log'
	else
		if ! grep -Eq 'Dependency .fribidi. is required but not found' "$work/pango-compatible.log"; then
			echo 'Pango 1.56.4 first missing dependency changed:' >&2
			tail -28 "$work/pango-compatible.log" >&2
			exit 1
		fi
		echo 'PASS Pango 1.56.4 accepts target GLib 2.86.0; next missing fribidi >=1.0.6'
	fi
fi
echo "PASS audit logs retained in $work"

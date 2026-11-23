#!/usr/bin/env bash
# Build the shared wasm32 libffi with function pointer cast emulation support
# and install it where every vibeOS native program links it from.
#
# Source: libffi v3.8.1, commit de7afe7a of the xfce-demo checkout
# (xfce-demo/upstream/libffi), exported with git archive, plus the autotools
# files its autogen.sh generated there (pinned below as one fingerprint, so
# no host autotools are needed), plus
# patches/libffi-3.8.1-wasm-fpcast-emu.patch (src/wasm/ffi.c: ffi_call () in
# the thunk ABI of -sEMULATE_FUNCTION_POINTER_CASTS, detected at run time;
# without the emulation nothing changes). Configured exactly as
# xfce-demo/tooling/build-native-deps.sh configures it.
#
# The archive replaces libffi.a in two places, each with one rename, so a
# link that runs meanwhile reads either the old or the new archive:
#   xfce-demo/build/prefix/lib/libffi.a    the shared target prefix
#   .parity/xfce-gtk3-build/merged-prefix/lib/libffi.a
#                                          its copy in the canonical library
#                                          directory every vibeOS link uses
# The archive it replaces is checked against its pin first and kept in
# .parity/libffi-wasm/original/ (xfce-demo/build/libffi-wasm, the build
# that produced it, is not touched). Nothing in xfce-demo links libffi
# today; the change is a no-op for programs without the emulation.
#
# Usage: build-libffi-wasm.sh [--dry-run]
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
dry_run=0
if [[ "${1:-}" == '--dry-run' && "$#" -eq 1 ]]; then
	dry_run=1
elif [[ "$#" -ne 0 ]]; then
	echo 'Usage: build-libffi-wasm.sh [--dry-run]' >&2
	exit 2
fi

work="$repo/.parity/libffi-wasm"
checkout="$demo/upstream/libffi"
ffi_commit='de7afe7aa9e8ab7ac36429428a7222caae1e7988'
ffi_c_sha='f7162ea0c5a2ecf4769be6c61bcad9e61cb38894817aba69ebdbe35d0961d3e7'
# the files autogen.sh generated in the checkout (ignored by its git)
generated=(Makefile.in aclocal.m4 compile configure depcomp doc/Makefile.in doc/libffi.info doc/mdate-sh
	doc/texinfo.tex fficonfig.h.in include/Makefile.in install-sh ltmain.sh m4/libtool.m4 m4/ltoptions.m4
	m4/ltsugar.m4 m4/ltversion.m4 'm4/lt~obsolete.m4' man/Makefile.in missing testsuite/Makefile.in)
generated_sha='4746bce356d3c16aaf3eec58d3550662387d5c83f044d257d72f4767b90f8f82'
patch_file="$here/patches/libffi-3.8.1-wasm-fpcast-emu.patch"
patch_sha='6cd68b4972654f2e8bf98310346488e84bbd136ac7e3bb5e19c3b8436e57ac4d'
# the unpatched archive both places hold before the first run
original_sha='789b14950f26181c79e279411cf38a4e77a137738ae43abba8136ebf9922582e'
targets=("$demo/build/prefix/lib/libffi.a" "$repo/.parity/xfce-gtk3-build/merged-prefix/lib/libffi.a")
members='prep_cif.o types.o raw_api.o java_raw_api.o closures.o tramp.o ffi.o'

fail() { echo "FAIL $*" >&2; exit 1; }

[[ -f "$demo/toolchains/emsdk/emsdk_env.sh" ]] || fail "missing emsdk at $demo/toolchains/emsdk"
git -C "$checkout" cat-file -e "$ffi_commit^{commit}" || fail "libffi commit $ffi_commit missing in $checkout"
[[ "$(git -C "$checkout" rev-parse HEAD)" == "$ffi_commit" ]] || fail "$checkout is not at $ffi_commit"
[[ -z "$(git -C "$checkout" status --porcelain --untracked-files=no)" ]] || fail "$checkout has modified tracked files"
[[ "$(git -C "$checkout" show "$ffi_commit:src/wasm/ffi.c" | sha256sum | cut -d' ' -f1)" == "$ffi_c_sha" ]] \
	|| fail "src/wasm/ffi.c of $ffi_commit does not match $ffi_c_sha"
[[ "$(cd "$checkout" && sha256sum "${generated[@]}" | sha256sum | cut -d' ' -f1)" == "$generated_sha" ]] \
	|| fail "the generated autotools files of $checkout do not match $generated_sha"
printf '%s  %s\n' "$patch_sha" "$patch_file" | sha256sum --check --status || fail "$patch_file does not match $patch_sha"
for target in "${targets[@]}"; do
	[[ -s "$target" ]] || fail "missing $target (run xfce-demo/tooling/build-native-deps.sh and build-gtk3-broadway.sh first)"
done
echo "PASS pinned inputs: libffi $ffi_commit (v3.8.1, generated files $generated_sha), $(basename "$patch_file") ($patch_sha)"
if [[ "$dry_run" == 1 ]]; then
	for target in "${targets[@]}"; do
		echo "would replace $target ($(sha256sum "$target" | cut -c1-16))"
	done
	echo 'DRY RUN ONLY: nothing extracted, configured or installed'
	exit 0
fi

avail_kb="$(df -Pk /home/dev | awk 'NR == 2 { print $4 }')"
(( avail_kb >= 8 * 1024 * 1024 )) || fail "less than 8 GB free on /home/dev ($((avail_kb / 1024)) MB)"
mkdir -p "$work/logs" "$work/original"
log="$work/logs"
# keep the unpatched archive once, from whichever place still holds it
if [[ ! -s "$work/original/libffi.a" ]]; then
	for target in "${targets[@]}"; do
		if [[ "$(sha256sum "$target" | cut -d' ' -f1)" == "$original_sha" ]]; then
			cp -- "$target" "$work/original/libffi.a"
			break
		fi
	done
fi
[[ "$(sha256sum "$work/original/libffi.a" 2>/dev/null | cut -d' ' -f1)" == "$original_sha" ]] \
	|| fail "no copy of the unpatched archive $original_sha to compare with"

# 1. the source tree: tracked files of the commit, the generated files with
# their times (newer than the sources, so make never reruns automake), the patch
src="$work/src"
rm -rf -- "$src" "$work/build" "$work/prefix"
mkdir -p "$src"
git -C "$checkout" archive "$ffi_commit" | tar -x -C "$src"
(cd "$checkout" && cp -p --parents -- "${generated[@]}" "$src/")
(cd "$src" && patch -p1 --forward --quiet) < "$patch_file" || fail "apply $(basename "$patch_file")"
grep -q 'ffi_wasm_fpcast_probe' "$src/src/wasm/ffi.c" || fail 'patched ffi.c has no fpcast probe'
echo "PASS exported libffi ${ffi_commit:0:8} and applied $(basename "$patch_file")"

# 2. configure and build as xfce-demo/tooling/build-native-deps.sh does
EMSDK_QUIET=1 source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
mkdir -p "$work/build"
(cd "$work/build" && emconfigure "$src/configure" --host=wasm32-unknown-emscripten \
	--prefix="$work/prefix" --disable-shared --enable-static --disable-multi-os-directory) \
	> "$log/configure.log" 2>&1 || { tail -30 "$log/configure.log" >&2; fail 'libffi configure'; }
(cd "$work/build" && emmake make -j4 && emmake make install) > "$log/make.log" 2>&1 \
	|| { grep -E 'error|Error' "$log/make.log" | head -20 >&2; fail 'libffi make'; }
built="$work/prefix/lib/libffi.a"
[[ "$(emar t "$built" | tr '\n' ' ')" == "$members " ]] || fail "unexpected members in $built"
# the build is upstream's apart from the patched file: every other member
# is byte for byte the one of the unpatched archive, and so is ffi.h
mkdir -p "$work/members/new" "$work/members/original"
rm -f -- "$work"/members/new/*.o "$work"/members/original/*.o
(cd "$work/members/new" && emar x "$built")
(cd "$work/members/original" && emar x "$work/original/libffi.a")
for m in $members; do
	[[ "$m" == ffi.o ]] && continue
	cmp -s "$work/members/new/$m" "$work/members/original/$m" || fail "$m differs from the unpatched build"
done
cmp -s "$work/members/new/ffi.o" "$work/members/original/ffi.o" && fail 'ffi.o is unchanged'
for header in ffi.h ffitarget.h; do
	cmp -s "$work/prefix/include/$header" "$demo/build/prefix/include/$header" || fail "$header differs from the shared prefix"
done
new_sha="$(sha256sum "$built" | cut -d' ' -f1)"
echo "PASS built libffi.a $new_sha: $(echo $members | wc -w) members, all but ffi.o identical to the unpatched archive, ffi.h and ffitarget.h identical"

# 3. proof under Node before anything is installed (libffi-fpcast-smoke.c):
# ffi_call () directly, without the emulation and with both max-func-params
# values vibeOS links with, and with the emulation a GObject signal through
# GLib's generic marshaller as well (GLib itself does not run on wasm32
# without the emulation). The new archive is linked ahead of the shared one.
# As a control, the unpatched archive with the emulation must fail.
smoke_dir="$work/smoke"
merged_pc="$repo/.parity/xfce-gtk3-build/merged-prefix/lib/pkgconfig"
mkdir -p "$smoke_dir"
printf '{"type":"commonjs"}\n' > "$smoke_dir/package.json"
read -ra glib_flags <<< "$(PKG_CONFIG_LIBDIR="$merged_pc" PKG_CONFIG_PATH='' pkg-config --cflags --libs --static gobject-2.0)"
node="${EMSDK_NODE:-node}"
smoke_run() { # name archive emcc-flags...
	local name="$1" archive="$2"
	shift 2
	emcc -O1 -I"$work/prefix/include" "$here/libffi-fpcast-smoke.c" -o "$smoke_dir/$name.js" "$archive" "$@" \
		-pthread -sPTHREAD_POOL_SIZE=2 -sEXIT_RUNTIME=1 -sENVIRONMENT=node,worker -sERROR_ON_UNDEFINED_SYMBOLS=1 \
		> "$log/smoke-$name-link.log" 2>&1 || { tail -20 "$log/smoke-$name-link.log" >&2; fail "link smoke $name"; }
	timeout 120 "$node" "$smoke_dir/$name.js" > "$log/smoke-$name.log" 2>&1
}
fpcast=(-sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@)
for variant in plain fpcast20 fpcast24; do
	case "$variant" in
	plain) flags=() want=1 ;;
	fpcast*) flags=(-DWITH_GOBJECT "${glib_flags[@]}" "${fpcast[0]}" "${fpcast[1]}${variant#fpcast}") want=2 ;;
	esac
	smoke_run "$variant" "$built" "${flags[@]}" || { cat "$log/smoke-$variant.log" >&2; fail "smoke $variant"; }
	[[ "$(grep -c '^PASS ' "$log/smoke-$variant.log")" == "$want" ]] || { cat "$log/smoke-$variant.log" >&2; fail "smoke $variant"; }
	echo "PASS smoke $variant ($([[ "$variant" == plain ]] && echo 'no emulation' || echo "-sEMULATE_FUNCTION_POINTER_CASTS max-func-params@${variant#fpcast}")): $(grep '^PASS' "$log/smoke-$variant.log" | sed 's/^PASS //' | paste -sd ';')"
done
if smoke_run control "$work/original/libffi.a" -DWITH_GOBJECT "${glib_flags[@]}" "${fpcast[0]}" "${fpcast[1]}24" \
	&& grep -q '^PASS' "$log/smoke-control.log"; then
	fail 'control: the unpatched libffi passed under fpcast-emu, so the smoke proves nothing'
fi
echo "PASS control: the unpatched archive under -sEMULATE_FUNCTION_POINTER_CASTS fails: $(grep -m1 -oE 'Cannot convert .* to a BigInt|RuntimeError.*' "$log/smoke-control.log" || tail -1 "$log/smoke-control.log")"

# 4. install: a new file beside each target, then one rename over it
for target in "${targets[@]}"; do
	cp -- "$built" "$target.vibeos-new.$$"
	mv -f -- "$target.vibeos-new.$$" "$target"
	[[ "$(sha256sum "$target" | cut -d' ' -f1)" == "$new_sha" ]] || fail "install of $target"
	echo "INSTALLED $target"
done
printf '%s  libffi.a (%s + %s)\n' "$new_sha" "$ffi_commit" "$(basename "$patch_file")" > "$work/installed.sha256"
echo "PASS build-libffi-wasm.sh: shared libffi.a $new_sha (unpatched original kept in $work/original)"

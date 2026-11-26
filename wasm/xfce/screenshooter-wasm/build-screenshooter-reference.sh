#!/usr/bin/env bash
# Upstream 1.11.1 Broadway dialog reference. No X11 or Wayland capture.
# Run under the coordinator build slot, after freezing the inputs.
set -euo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
work="$repo/.parity/screenshooter-wasm"
frozen="${VIBEOS_SCREENSHOOTER_INPUTS:-$repo/.parity/screenshooter-inputs-2026-11-25}"
src="$work/src/xfce4-screenshooter-1.11.1"
demo=/home/dev/src/xfce-demo
cd "$work"
printf '%s  %s\n' d94c4a37ac9b26f6d73214bdc254624a4ede4e111bee8d34e689f8f04c37d34d dl/xfce4-screenshooter-1.11.1.tar.bz2 | sha256sum -c
test -d "$frozen/xfce-gtk3-build/gtk-build-b28d16586dcb"
mkdir -p pc obj www include/exo
# Relocate pkg-config metadata without modifying the frozen inputs.
python3 - "$frozen" "$PWD/pc" <<'PY'
import pathlib,sys
root,out=map(pathlib.Path,sys.argv[1:])
sources=['xfce-deps/pkgconfig-tools','broadway-wasm/prefix/lib/pkgconfig','xfce-deps/prefix/lib/pkgconfig','xfce-deps/gtk-stage/lib/pkgconfig','xfce-gtk3-build/pkgconfig-tools','xfce-gtk3-build/merged-prefix/lib/pkgconfig','xfce-session-wasm/prefix/lib/pkgconfig','xfce-session-wasm/prefix/share/pkgconfig']
for folder in reversed(sources):
    for p in (root/folder).glob('*.pc'):
        if p.is_symlink() and str(p.readlink()).startswith('/home/dev/src/vibeos/.parity/'):
            p=root/str(p.readlink()).removeprefix('/home/dev/src/vibeos/.parity/')
        text=p.read_text().replace('/home/dev/src/vibeos/wasm/xfce/../../.parity',str(root)).replace('/home/dev/src/vibeos/.parity',str(root)).replace('/home/dev/src/xfce-demo/build/prefix',str(root/'demo/prefix'))
        (out/p.name).write_text(text)
PY
cat > include/config.h <<'CONFIG'
#define PACKAGE "xfce4-screenshooter"
#define PACKAGE_NAME "xfce4-screenshooter"
#define PACKAGE_STRING "xfce4-screenshooter 1.11.1"
#define GETTEXT_PACKAGE "xfce4-screenshooter"
#define PACKAGE_LOCALE_DIR "/usr/share/locale"
#define PACKAGE_SCRIPTS_DIR "/usr/libexec/xfce4/screenshooter/scripts"
#define HAVE_GIO 1
CONFIG
# Exo is not present in the session. This reference-only compatibility
# implementation supplies the preview, not a modified screenshot dialog.
cat > include/exo/exo.h <<'HEADER'
#pragma once
#include <gtk/gtk.h>
void exo_gtk_file_chooser_add_thumbnail_preview(GtkFileChooser *chooser);
HEADER
cat > exo-preview.c <<'C'
#include <exo/exo.h>
static void update(GtkFileChooser *chooser, GtkImage *image) {
    gchar *path = gtk_file_chooser_get_preview_filename(chooser);
    GdkPixbuf *pixbuf = path ? gdk_pixbuf_new_from_file_at_scale(path, 128, 128, TRUE, NULL) : NULL;
    gtk_image_set_from_pixbuf(image, pixbuf);
    gtk_file_chooser_set_preview_widget_active(chooser, pixbuf != NULL);
    if (pixbuf) g_object_unref(pixbuf);
    g_free(path);
}
void exo_gtk_file_chooser_add_thumbnail_preview(GtkFileChooser *chooser) {
    GtkWidget *image = gtk_image_new();
    gtk_file_chooser_set_preview_widget(chooser, image);
    g_signal_connect(chooser, "update-preview", G_CALLBACK(update), image);
}
C
EMSDK_QUIET=1 source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PKG_CONFIG_PATH='' PKG_CONFIG_SYSTEM_INCLUDE_PATH='' PKG_CONFIG_SYSTEM_LIBRARY_PATH=''
export PKG_CONFIG_LIBDIR="$work/pc"
export BINARYEN_CORES=4
deps=(vibeos-broadway-wasm-client libxfce4ui-2 libxfce4util-1.0 libxfconf-0 gtk+-3.0 gthread-2.0)
read -ra cflags <<< "$(pkg-config --cflags "${deps[@]}")"
read -ra libs <<< "$(pkg-config --libs --static "${deps[@]}")"
files=("$src/src/main.c" "$src/lib/screenshooter-actions.c" "$src/lib/screenshooter-capture.c" "$src/lib/screenshooter-custom-actions.c" "$src/lib/screenshooter-dialogs.c" "$src/lib/screenshooter-format.c" "$src/lib/screenshooter-utils.c" "$src/lib/screenshooter-marshal.c" exo-preview.c)
objects=()
for f in "${files[@]}"; do
    o="obj/$(basename "$f" .c).o"
    emcc -pthread -O0 -DHAVE_CONFIG_H -include include/config.h -Iinclude -I"$src/lib" "${cflags[@]}" -c "$f" -o "$o"
    objects+=("$o")
done
proc_objs=(vibeos-proc.o gspawn-posix.o vibeos-user.o musl-passwd-getpw_r.o musl-passwd-getpw_a.o musl-passwd-getpwent_a.o musl-passwd-nscd_query.o musl-passwd-getpwent.o musl-passwd-getgr_a.o musl-passwd-getgr_r.o musl-passwd-getgrent.o musl-passwd-getgrent_a.o)
for o in "${proc_objs[@]}"; do objects+=("$frozen/xfce-session-wasm/obj/$o"); done
objects+=("$frozen/dbus-wasm/obj/gdbus-wasm-transport.o" "$frozen/dbus-wasm/obj/gdbusaddress.o")
flags=(-pthread -sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24 --profiling-funcs -sPROXY_TO_PTHREAD=1 -sEXIT_RUNTIME=1 -sPTHREAD_POOL_SIZE=8 -Wl,--wrap=exit -Wl,--wrap=getpwuid -Wl,--wrap=getpwnam -Wl,--wrap=getpwent -sSTACK_SIZE=4194304 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 -sINITIAL_MEMORY=268435456 -sALLOW_MEMORY_GROWTH=1 -sMODULARIZE=1 -sEXPORT_NAME=createXfce4Screenshooter -sENVIRONMENT=web,worker -sERROR_ON_UNDEFINED_SYMBOLS=1 -sASSERTIONS=0 -O0 -sEXPORTED_FUNCTIONS=_main,_malloc,_free,_broadway_wasm_client_deliver -sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8,ENV,FS,wasmMemory '-sINCOMING_MODULE_JS_API=[arguments,thisProgram,locateFile,mainScriptUrlOrBlob,print,printErr,preRun,onExit,onAbort]')
emcc "${objects[@]}" "${libs[@]}" "${flags[@]}" -o www/xfce4-screenshooter.js
python3 -I "$repo/wasm/xfce/self-dlsym/gen-self-symbols.py" www/xfce4-screenshooter.wasm '[a-z0-9_]+_get_type' self-symbols.c
emcc -pthread -O2 -c self-symbols.c -o obj/self-symbols.o
emcc -pthread -O2 -c "$repo/wasm/xfce/self-dlsym/self-dlfcn.c" -o obj/self-dlfcn.o
emcc "${objects[@]}" obj/self-symbols.o obj/self-dlfcn.o "${libs[@]}" "${flags[@]}" -o www/xfce4-screenshooter.js
sha256sum www/xfce4-screenshooter.{js,wasm}

// fastfetch 2.71.0 src/detection/libc/libc.h and libc_linux.c. Emscripten's
// headers define neither __UCLIBC__ nor __GNU_LIBRARY__, so the name is musl;
// FF_MUSL_VERSION comes from running /lib/ld-musl-<arch>.so.1 at configure
// time, and the wasm build's configure.log defines none, so version is nullptr.
export interface FFLibcResult { name: string; version: string | null }

export function ffDetectLibc(result: FFLibcResult): string | null {
	result.name = 'musl';
	result.version = null;
	return null;
}

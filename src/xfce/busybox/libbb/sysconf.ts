// BusyBox 1.37.0, libbb/sysconf.c (GPL-2.0-or-later).
// Ported: bb_arg_max. sysconf (_SC_ARG_MAX) of Emscripten's musl is the
// constant ARG_MAX of its limits.h, 131072.
const ARG_MAX = 131072;

export function bb_arg_max(): number {
	let r = ARG_MAX;
	// I've seen a version of uclibc which returned -1. Guard about it,
	// and also avoid insanely large values
	if (r >>> 0 > 64 * 1024 * 1024) r = 64 * 1024 * 1024;
	return r;
}

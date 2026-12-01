// fastfetch 2.71.0 src/detection/loadavg/loadavg.h and loadavg_linux.c with
// the vibeOS patch (Emscripten's libc has no sysinfo ()).
import type { FF } from '../../common/ff';
import { ffReadFileData } from '../../common/impl/io_unix';
import { cstr, strtod } from '../../common/libc';

// sscanf (buf, "%lf%lf%lf", ...): the number of doubles read
function scan3(buf: string, result: number[]): number {
	let pos = 0;
	for (let i = 0; i < 3; i++) {
		const [v, end] = strtod(buf, pos);
		if (end === pos) return i;
		result[i] = v;
		pos = end;
	}
	return 3;
}

export async function ffDetectLoadavg(ff: FF, result: number[]): Promise<string | null> {
	// char buf[64]
	const buf = await ffReadFileData(ff, '/proc/loadavg', 63);
	if (buf !== null && buf.length > 0) {
		if (scan3(cstr(buf), result) === 3) return null;
	}
	return '/proc/loadavg failed';
}

// fastfetch 2.71.0 src/detection/uptime/uptime.h and uptime_linux.c.
import type { FF } from '../../common/ff';
import { ffReadFileData } from '../../common/impl/io_unix';
import { ffTimeGetNow } from '../../common/impl/time';
import { strtod } from '../../common/libc';

export interface FFUptimeResult { bootTime: number; uptime: number }

export async function ffDetectUptime(ff: FF, result: FFUptimeResult): Promise<string | null> {
	// char buf[64]: one read of at most 63 bytes
	const buf = await ffReadFileData(ff, '/proc/uptime', 63);
	if (buf !== null && buf.length > 0) {
		const [sec, end] = strtod(buf);
		if (end !== 0) {
			result.uptime = Math.trunc(sec * 1000);
			result.bootTime = ffTimeGetNow(ff) - result.uptime;
			return null;
		}
	}
	// Emscripten's clock_gettime passes the clock id to the WASI clock_time_get
	// import, which accepts only REALTIME, MONOTONIC and the CPU time clocks:
	// CLOCK_BOOTTIME (7) fails with EINVAL there
	return 'clock_gettime(CLOCK_BOOTTIME) failed';
}


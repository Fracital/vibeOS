// fastfetch 2.71.0 src/detection/uptime/uptime_linux.c
// CLOCK_BOOTTIME fallback requires a guest clock adapter; not invented.
import { ffTimeGetNow } from '../../common/impl/time';
import type { Detection, Guest } from '../../guest';
export interface Uptime { uptime: number; bootTime: number }
export async function ffDetectUptime(guest: Guest): Promise<Detection<Uptime>> {
	const buf = await guest.readText('/proc/uptime');
	const sec = Number.parseFloat(buf ?? '');
	if (!Number.isNaN(sec) && sec >= 0) {
		const uptime = Math.trunc(sec * 1000);
		return { uptime, bootTime: ffTimeGetNow(guest.now()) - uptime };
	}
	return { error: 'clock_gettime(CLOCK_BOOTTIME) failed' };
}

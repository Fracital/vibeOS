// fastfetch 2.71.0 src/detection/loadavg/loadavg_linux.c.
// Emscripten patch: no sysinfo fallback when /proc/loadavg fails.
import type { Guest, Detection } from '../../guest';
export async function ffDetectLoadavg(guest: Guest): Promise<Detection<{values:number[]}>> {
	const data=await guest.readText('/proc/loadavg');
	const values=data?.trim().split(/\s+/).slice(0,3).map(Number);
	return values?.length===3&&values.every(Number.isFinite)?{values}:{error:'/proc/loadavg failed'};
}

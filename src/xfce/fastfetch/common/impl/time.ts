// fastfetch 2.71.0 src/common/time.h and src/common/impl/time.c.
import type { FF } from '../ff';
import { clockMonotonic, clockRealtime, localtime, mktime, strftime } from '../libcTime';
import { sprintf } from '../libc';

// CLOCK_MONOTONIC in ms
export function ffTimeGetTick(ff: FF): number {
	const t = clockMonotonic(ff);
	return t.sec * 1000 + t.nsec / 1000000;
}
// CLOCK_REALTIME in whole ms (libc truncation of the i64 nanoseconds)
export function ffTimeGetNow(ff: FF): number {
	const t = clockRealtime(ff);
	return t.sec * 1000 + Math.floor(t.nsec / 1000000);
}
export async function ffTimeSleep(ff: FF, msec: number): Promise<boolean> {
	ff.fflush();
	await ff.guest.sleep(msec);
	return true;
}
export function ffTimeToFullStr(ff: FF, msec: number): string {
	if (msec === 0) return '';
	const tm = localtime(ff, Math.floor(msec / 1000));
	return strftime('%FT%T', tm) + sprintf('.%03u', msec % 1000) + strftime('%z', tm);
}
export function ffTimeToShortStr(ff: FF, msec: number): string {
	if (msec === 0) return '';
	return strftime('%F %T', localtime(ff, Math.floor(msec / 1000)));
}
export function ffTimeToTimeStr(ff: FF, msec: number): string {
	if (msec === 0) return '';
	return strftime('%T', localtime(ff, Math.floor(msec / 1000))) + sprintf('.%03u', msec % 1000);
}
export interface FFTimeGetAgeResult { years: number; daysOfYear: number; yearsFraction: number }
export function ffTimeGetAge(ff: FF, birthMs: number, nowMs: number): FFTimeGetAgeResult {
	const result = { years: 0, daysOfYear: 0, yearsFraction: 0 };
	if (birthMs === 0 || nowMs < birthMs) return result;
	let birthS = Math.floor(birthMs / 1000);
	const birthTm = localtime(ff, birthS);
	const nowS = Math.floor(nowMs / 1000);
	const nowTm = localtime(ff, nowS);
	result.years = (nowTm.tm_year - birthTm.tm_year) >>> 0;
	if (nowTm.tm_yday < birthTm.tm_yday) result.years = (result.years - 1) >>> 0;
	birthTm.tm_year += result.years | 0;
	birthS = mktime(ff, birthTm);
	const diffS = (nowS - birthS) >>> 0;
	result.daysOfYear = Math.floor(diffS / (24 * 60 * 60));
	birthTm.tm_year += 1;
	result.yearsFraction = diffS / (mktime(ff, birthTm) - birthS) + result.years;
	return result;
}

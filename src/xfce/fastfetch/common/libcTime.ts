// The time parts of Emscripten's libc that fastfetch 2.71.0 uses:
// clock_gettime (the JS import's milliseconds, multiplied by 1e6 as a
// double, rounded and stored as i64 nanoseconds), localtime_r and mktime in
// the process's local zone, and strftime in the C locale (musl has no
// translated LC_TIME data).
import type { FF } from './ff';
import { sprintf } from './libc';

export interface Timespec { sec: number; nsec: number }
function fromMs(ms: number): Timespec {
	const ns = BigInt(Math.round(ms * 1e6));
	return { sec: Number(ns / 1000000000n), nsec: Number(ns % 1000000000n) };
}
export const clockRealtime = (ff: FF): Timespec => fromMs(ff.guest.realtimeMs());
export const clockMonotonic = (ff: FF): Timespec => fromMs(ff.guest.monotonicMs());

export interface Tm {
	tm_sec: number; tm_min: number; tm_hour: number; tm_mday: number; tm_mon: number; tm_year: number;
	tm_wday: number; tm_yday: number; tm_isdst: number; tm_gmtoff: number; tm_zone: string;
}
const DAY = 86400;
function civil(days: number): [number, number, number] {
	// days since 1970-01-01 to [year, month 0-11, day 1-31]
	const z = days + 719468;
	const era = Math.floor(z / 146097);
	const doe = z - era * 146097;
	const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
	const y = yoe + era * 400;
	const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
	const mp = Math.floor((5 * doy + 2) / 153);
	const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
	const m = mp < 10 ? mp + 3 : mp - 9;
	return [m <= 2 ? y + 1 : y, m - 1, d];
}
function daysFromCivil(y: number, m: number, d: number): number {
	y -= m <= 2 ? 1 : 0;
	const era = Math.floor(y / 400);
	const yoe = y - era * 400;
	const mp = (m + 9) % 12;
	const doy = Math.floor((153 * mp + 2) / 5) + d - 1;
	const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
	return era * 146097 + doe - 719468;
}
const isLeap = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
function tmFromUtcSeconds(t: number, gmtoff: number, zone: string, isdst: number): Tm {
	const local = t + gmtoff;
	const days = Math.floor(local / DAY);
	let rem = local - days * DAY;
	const [y, m, d] = civil(days);
	const hour = Math.floor(rem / 3600); rem -= hour * 3600;
	const min = Math.floor(rem / 60);
	const sec = rem - min * 60;
	const yday = days - daysFromCivil(y, 1, 1);
	return { tm_sec: sec, tm_min: min, tm_hour: hour, tm_mday: d, tm_mon: m, tm_year: y - 1900, tm_wday: ((days % 7) + 11) % 7, tm_yday: yday, tm_isdst: isdst, tm_gmtoff: gmtoff, tm_zone: zone };
}
export function localtime(ff: FF, t: number): Tm {
	const ms = t * 1000;
	const off = ff.guest.localOffsetMinutes(ms) * 60;
	// DST when the offset differs from the standard (the smaller of January and July)
	const year = new Date(ms).getUTCFullYear();
	const jan = ff.guest.localOffsetMinutes(Date.UTC(year, 0, 1)) * 60, jul = ff.guest.localOffsetMinutes(Date.UTC(year, 6, 1)) * 60;
	return tmFromUtcSeconds(t, off, ff.guest.tzName(ms), off !== Math.min(jan, jul) ? 1 : 0);
}
export const gmtime = (t: number): Tm => tmFromUtcSeconds(t, 0, 'GMT', 0);
// mktime: normalizes TM and returns the epoch seconds of the local time it names
export function mktime(ff: FF, tm: Tm): number {
	let y = tm.tm_year + 1900, mon = tm.tm_mon;
	y += Math.floor(mon / 12); mon = ((mon % 12) + 12) % 12;
	const days = daysFromCivil(y, mon + 1, 1) + tm.tm_mday - 1;
	const localSec = days * DAY + tm.tm_hour * 3600 + tm.tm_min * 60 + tm.tm_sec;
	// the offset in effect at that local time (one refinement, as musl's __secs_to_zone does)
	let off = ff.guest.localOffsetMinutes(localSec * 1000) * 60;
	off = ff.guest.localOffsetMinutes((localSec - off) * 1000) * 60;
	const t = localSec - off;
	Object.assign(tm, localtime(ff, t));
	return t;
}

const WDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const p2 = (n: number): string => String(n).padStart(2, '0');
// ISO 8601 week-based year and week (%G, %V)
function isoWeek(tm: Tm): [number, number] {
	const y = tm.tm_year + 1900;
	const wday = (tm.tm_wday + 6) % 7;
	let week = Math.floor((tm.tm_yday - wday + 10) / 7);
	if (week < 1) {
		const py = y - 1;
		const pyday = tm.tm_yday + (isLeap(py) ? 366 : 365);
		return [py, Math.floor((pyday - wday + 10) / 7)];
	}
	const ylen = isLeap(y) ? 366 : 365;
	if (week === 53 && tm.tm_yday - wday + 3 >= ylen) return [y + 1, 1];
	return [y, week];
}
// strftime in the C locale (musl src/time/strftime.c)
export function strftime(fmt: string, tm: Tm): string {
	let out = '';
	for (let i = 0; i < fmt.length; i++) {
		if (fmt[i] !== '%') { out += fmt[i]; continue; }
		let c = fmt[++i];
		if (c === 'E' || c === 'O') c = fmt[++i];
		const y = tm.tm_year + 1900;
		switch (c) {
			case 'a': out += WDAY[tm.tm_wday].slice(0, 3); break;
			case 'A': out += WDAY[tm.tm_wday]; break;
			case 'b': case 'h': out += MON[tm.tm_mon].slice(0, 3); break;
			case 'B': out += MON[tm.tm_mon]; break;
			case 'c': out += strftime('%a %b %e %H:%M:%S %Y', tm); break;
			case 'C': out += p2(Math.floor(y / 100)); break;
			case 'd': out += p2(tm.tm_mday); break;
			case 'D': out += strftime('%m/%d/%y', tm); break;
			case 'e': out += String(tm.tm_mday).padStart(2, ' '); break;
			case 'F': out += strftime('%Y-%m-%d', tm); break;
			case 'g': out += p2(isoWeek(tm)[0] % 100); break;
			case 'G': out += String(isoWeek(tm)[0]); break;
			case 'H': out += p2(tm.tm_hour); break;
			case 'I': out += p2(tm.tm_hour % 12 || 12); break;
			case 'j': out += String(tm.tm_yday + 1).padStart(3, '0'); break;
			case 'm': out += p2(tm.tm_mon + 1); break;
			case 'M': out += p2(tm.tm_min); break;
			case 'n': out += '\n'; break;
			case 'p': out += tm.tm_hour >= 12 ? 'PM' : 'AM'; break;
			case 'r': out += strftime('%I:%M:%S %p', tm); break;
			case 'R': out += strftime('%H:%M', tm); break;
			case 's': out += String(Math.floor(Date.UTC(y, tm.tm_mon, tm.tm_mday, tm.tm_hour, tm.tm_min, tm.tm_sec) / 1000) - tm.tm_gmtoff); break;
			case 'S': out += p2(tm.tm_sec); break;
			case 't': out += '\t'; break;
			case 'T': out += strftime('%H:%M:%S', tm); break;
			case 'u': out += String(tm.tm_wday || 7); break;
			case 'U': out += p2(Math.floor((tm.tm_yday + 7 - tm.tm_wday) / 7)); break;
			case 'V': out += p2(isoWeek(tm)[1]); break;
			case 'w': out += String(tm.tm_wday); break;
			case 'W': out += p2(Math.floor((tm.tm_yday + 7 - ((tm.tm_wday + 6) % 7)) / 7)); break;
			case 'x': out += strftime('%m/%d/%y', tm); break;
			case 'X': out += strftime('%H:%M:%S', tm); break;
			case 'y': out += p2(y % 100); break;
			case 'Y': out += String(y); break;
			case 'z': {
				const o = tm.tm_gmtoff;
				const a = Math.abs(o);
				out += sprintf('%c%02d%02d', o < 0 ? 45 : 43, Math.floor(a / 3600), Math.floor((a % 3600) / 60));
				break;
			}
			case 'Z': out += tm.tm_zone; break;
			case '%': out += '%'; break;
			// musl returns 0 for an unknown conversion: the caller gets no text
			default: return '';
		}
	}
	return out;
}

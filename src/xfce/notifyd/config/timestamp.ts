// common/xfce-notify-log-util.c: timestamp display in the guest local zone.
// GLib gdatetime.c, pinned e33be08b, g_date_time_format_utf8 and format_z.
// Emscripten musl has no MUSL_LOCPATH: all locale names use C LC_TIME
// data, as verified by the pinned GLib WASM oracle.
import { relativeTimestamp, unixSeconds } from './history.ts';
import { guestZoneInfoAt, type GuestZone } from './guest-zone.ts';
import { constantOffset, zoneOffsetAt } from '../xfce-notify-log-util.ts';

const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad = (v: number, n = 2, fill = '0') => String(v).padStart(n, fill);
const utcDate = (y: number, m: number, d: number) => { const date = new Date(0); date.setUTCFullYear(y, m - 1, d); return date; };

// g_date_time_to_local preserves sub-minute offsets and floors negative
// Unix timestamps. Date.UTC's special 1900 rule for 0..99 is not GLib's.
export function timestampFields(timestamp: bigint, timezone: string, zone?: GuestZone | null) {
	const seconds = Number(unixSeconds(timestamp));
	const info = zone ? guestZoneInfoAt(zone, seconds) : undefined;
	const offset = info?.offset ?? zoneOffsetAt(timezone, seconds);
	const date = new Date(seconds * 1000);
	const local = new Date((seconds + offset) * 1000);
	const y = local.getUTCFullYear(), m = local.getUTCMonth() + 1, d = local.getUTCDate();
	const day = local.getUTCDay(), weekday = day || 7;
	const thursday = utcDate(y, m, d + 4 - weekday);
	const weekYear = thursday.getUTCFullYear();
	const week = 1 + Math.floor((thursday.getTime() - utcDate(weekYear, 1, 1).getTime()) / 604800000);
	return { date, local, abbreviation: info?.abbreviation, y, m, d, h: local.getUTCHours(), min: local.getUTCMinutes(), s: local.getUTCSeconds(), day, weekday, offset, week, weekYear,
		dayOfYear: 1 + Math.round((utcDate(y, m, d).getTime() - utcDate(y, 1, 1).getTime()) / 86400000) };
}

function formatZone(offset: number, colons: number): string {
	const sign = offset < 0 ? '-' : '+';
	const abs = Math.abs(offset), h = pad(Math.floor(abs / 3600)), m = pad(Math.floor(abs / 60) % 60), s = pad(abs % 60);
	if (colons === 0) return sign + h + m;
	if (colons === 1) return sign + h + ':' + m;
	if (colons === 2) return sign + h + ':' + m + ':' + s;
	return sign + h + (abs % 3600 ? ':' + m + (abs % 60 ? ':' + s : '') : '');
}

export function formatTimestamp(timestamp: bigint, mode: string, custom: string, timezone = 'UTC', _locale = 'C', now = BigInt(Date.now()) * 1000n, zone?: GuestZone | null): string | null {
	const f = timestampFields(timestamp, timezone, zone);
	const microsecond = Number(timestamp - unixSeconds(timestamp) * 1000000n);
	const clock = pad(f.h) + ':' + pad(f.min) + ':' + pad(f.s);
	const iso = pad(f.y, 4) + '-' + pad(f.m) + '-' + pad(f.d) + 'T' + clock +
		(microsecond ? '.' + pad(microsecond, 6) : '') + (f.offset === 0 ? 'Z' : formatZone(f.offset, 3));
	if (mode === 'iso8601') return iso;
	if (mode === 'relative-times') return relativeTimestamp(timestamp, now) ?? iso;
	const monthName = (long: boolean) => long ? months[f.m - 1] : months[f.m - 1].slice(0, 3);
	const period = f.h < 12 ? 'AM' : 'PM';
	const zoneName = () => {
		if (f.abbreviation !== undefined) return f.abbreviation;
		const fixed = constantOffset(timezone);
		if (fixed !== null) return timezone;
		try { return new Intl.DateTimeFormat('en-US', { timeZone: timezone.replace(/^:/, ''), timeZoneName: 'short' }).formatToParts(f.date).find(p => p.type === 'timeZoneName')?.value ?? 'UTC'; }
		catch { return 'UTC'; }
	};
	// GLib ignores padding modifiers on directives that use printf or have
	// no fixed width; %e/%k/%l use U+2007 by default, not ASCII space.
	const render = (format: string): string | null => {
		let result = '';
		for (let i = 0; i < format.length; i++) {
			if (format[i] !== '%') { result += format[i]; continue; }
			if (++i === format.length) break; // trailing percent is ignored
			let fill: string | undefined, caseMode = '', colons = 0;
			for (; i < format.length; i++) {
				const modifier = format[i];
				if (modifier === '-' || modifier === '_' || modifier === '0') fill = modifier === '-' ? '' : modifier === '_' ? ' ' : '0';
				else if (modifier === '^' || modifier === '#') caseMode = modifier;
				else if (modifier === 'O' || modifier === 'E') { /* no alternate digits/months or eras in guest LC_TIME */ }
				else if (modifier === ':') { colons++; if (format[i + 1] !== ':' && format[i + 1] !== 'z') return null; }
				else break;
			}
			const number = (v: number, width = 2, defaultFill = '0') => pad(v, width, fill ?? defaultFill);
			const upper = (s: string) => caseMode ? s.toUpperCase() : s;
			let value: string | null;
			switch (format[i]) {
				case 'a': value = upper(days[f.day].slice(0, 3)); break;
				case 'A': value = upper(days[f.day]); break;
				case 'b': case 'h': value = upper(monthName(false)); break;
				case 'B': value = upper(monthName(true)); break;
				case 'c': value = render('%a %b %e %T %Y'); break;
				case 'C': value = number(Math.floor(f.y / 100)); break;
				case 'd': value = number(f.d); break;
				case 'e': value = number(f.d, 2, '\u2007'); break;
				case 'f': value = pad(microsecond, 6); break;
				case 'F': value = f.y + '-' + pad(f.m) + '-' + pad(f.d); break;
				case 'g': value = number(f.weekYear % 100); break;
				case 'G': value = String(f.weekYear); break;
				case 'H': value = number(f.h); break;
				case 'I': value = number(f.h % 12 || 12); break;
				case 'j': value = number(f.dayOfYear, 3); break;
				case 'k': value = number(f.h, 2, '\u2007'); break;
				case 'l': value = number(f.h % 12 || 12, 2, '\u2007'); break;
				case 'm': value = number(f.m); break;
				case 'M': value = number(f.min); break;
				case 'n': value = '\n'; break;
				case 'p': value = caseMode === '#' ? period.toLowerCase() : period.toUpperCase(); break;
				case 'P': value = caseMode === '^' ? period.toUpperCase() : period.toLowerCase(); break;
				case 'r': value = render('%I:%M:%S %p'); break;
				case 'R': value = clock.slice(0, 5); break;
				case 's': value = String(unixSeconds(timestamp)); break;
				case 'S': value = number(f.s); break;
				case 't': value = '\t'; break;
				case 'T': value = clock; break;
				case 'u': value = String(f.weekday); break;
				case 'V': value = number(f.week); break;
				case 'w': value = String(f.day); break;
				case 'x': value = render('%m/%d/%y'); break;
				case 'X': value = clock; break;
				case 'y': value = number(f.y % 100); break;
				case 'Y': value = String(f.y); break;
				case 'z': value = colons <= 3 ? formatZone(f.offset, colons) : null; break;
				case 'Z': value = caseMode === '#' ? zoneName().toLowerCase() : zoneName(); break;
				case '%': value = '%'; break;
				default: value = null; // GLib returns NULL for unsupported directives
			}
			if (value === null) return null;
			result += value;
		}
		return result;
	};
	return render(mode === 'custom' && custom ? custom : '%c');
}

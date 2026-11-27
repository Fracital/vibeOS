// common/xfce-notify-log-util.c: timestamp display in the guest local zone.
// The guest's C locale is implemented explicitly; other locales use Intl
// names. GLib's complete strftime extension surface is not assumed.
import { relativeTimestamp } from './history.ts';

const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (v: number, n = 2, fill = '0') => String(v).padStart(n, fill);
export function timestampFields(timestamp: bigint, timezone: string) {
	const date = new Date(Number(timestamp / 1000n));
	let format: Intl.DateTimeFormat;
	try {
		format = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
	} catch {
		format = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
	}
	const parts = Object.fromEntries(format.formatToParts(date).map(p => [p.type, p.value]));
	const [y, m, d, h, min, s] = ['year', 'month', 'day', 'hour', 'minute', 'second'].map(k => Number(parts[k]));
	const local = new Date(Date.UTC(y, m - 1, d, h, min, s));
	const offset = Math.round((local.getTime() - Math.floor(date.getTime() / 1000) * 1000) / 60000);
	const zone = (offset < 0 ? '-' : '+') + pad(Math.floor(Math.abs(offset) / 60)) + pad(Math.abs(offset) % 60);
	return { date, y, m, d, h, min, s, day: local.getUTCDay(), zone, offset, timezone: format.resolvedOptions().timeZone,
		dayOfYear: 1 + Math.round((Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 1)) / 86400000) };
}

export function formatTimestamp(timestamp: bigint, mode: string, custom: string, timezone = 'UTC', locale = 'C', now = BigInt(Date.now()) * 1000n): string {
	const f = timestampFields(timestamp, timezone);
	const microsecond = Number((timestamp % 1000000n + 1000000n) % 1000000n);
	const iso = pad(f.y, 4) + '-' + pad(f.m) + '-' + pad(f.d) + 'T' + pad(f.h) + ':' + pad(f.min) + ':' + pad(f.s) +
		(microsecond ? '.' + pad(microsecond, 6) : '') + (f.offset === 0 ? 'Z' : f.zone.slice(0, 3) + ':' + f.zone.slice(3));
	if (mode === 'iso8601') return iso;
	if (mode === 'relative-times') return relativeTimestamp(timestamp, now) ?? iso;
	const cLocale = /^(?:C|POSIX)(?:\.|$)/.test(locale);
	const localeId = cLocale ? 'en-US' : locale.split('.')[0].replace(/_/g, '-');
	const localized = (options: Intl.DateTimeFormatOptions) => {
		try { return new Intl.DateTimeFormat(localeId, { ...options, timeZone: f.timezone }).format(f.date); }
		catch { return new Intl.DateTimeFormat('en-US', { ...options, timeZone: f.timezone }).format(f.date); }
	};
	const clock = pad(f.h) + ':' + pad(f.min) + ':' + pad(f.s);
	const c = days[f.day] + ' ' + months[f.m - 1] + ' ' + pad(f.d, 2, ' ') + ' ' + clock + ' ' + pad(f.y, 4);
	const map: Record<string, string> = {
		'%': '%', a: cLocale ? days[f.day] : localized({ weekday: 'short' }),
		A: localized({ weekday: 'long' }), b: cLocale ? months[f.m - 1] : localized({ month: 'short' }),
		B: localized({ month: 'long' }), c: cLocale ? c : localized({ dateStyle: 'medium', timeStyle: 'medium' }),
		C: pad(Math.floor(f.y / 100)), d: pad(f.d), e: pad(f.d, 2, ' '), F: iso.slice(0, 10),
		H: pad(f.h), I: pad(f.h % 12 || 12), j: pad(f.dayOfYear, 3), m: pad(f.m),
		M: pad(f.min), p: f.h < 12 ? 'AM' : 'PM', P: f.h < 12 ? 'am' : 'pm',
		R: clock.slice(0, 5), S: pad(f.s), s: String(timestamp / 1000000n),
		T: clock, u: String(f.day || 7), w: String(f.day), x: pad(f.m) + '/' + pad(f.d) + '/' + pad(f.y % 100),
		X: clock, y: pad(f.y % 100), Y: pad(f.y, 4), z: f.zone,
		Z: f.offset === 0 ? 'UTC' : localized({ timeZoneName: 'short' }).split(' ').at(-1) ?? f.zone,
		f: pad(microsecond, 6), n: '\n', t: '\t',
	};
	return (mode === 'custom' && custom ? custom : '%c').replace(/%(:z|[A-Za-z%])/g, (token, code) => code === ':z' ? f.zone.slice(0, 3) + ':' + f.zone.slice(3) : map[code] ?? token);
}

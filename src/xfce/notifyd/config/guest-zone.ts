// GLib gtimezone.c: TZif transition and abbreviation tables from the guest,
// not the browser's (possibly different) IANA/CLDR database.
import type { FileSystem } from '../../../vgtk/platform/types.ts';
import { constantOffset } from '../xfce-notify-log-util.ts';

export type ZoneInfo = { offset: number; abbreviation: string; dst: boolean }
export type GuestZone = { types: ZoneInfo[]; transitions: { at: number; type: number }[]; footer: string }
const decoder = new TextDecoder();
export function parseGuestZone(bytes: Uint8Array): GuestZone {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const invalid = () => Error('Invalid guest TZif');
	const header = (at: number, width: number) => {
		if (at + 44 > bytes.length || decoder.decode(bytes.subarray(at, at + 4)) !== 'TZif') throw invalid();
		const [gmt, std, leap, time, type, chars] = Array.from({ length: 6 }, (_, i) => view.getUint32(at + 20 + i * 4));
		const end = at + 44 + (width + 1) * time + 6 * type + chars + (width + 4) * leap + std + gmt;
		if (!type || type > 256 || end > bytes.length) throw invalid();
		return { time, type, chars, start: at + 44, end };
	};
	let width = 4, h = header(0, width);
	if (bytes[4] >= 50) { width = 8; h = header(h.end, width); }
	const index = h.start + width * h.time, info = index + h.time, names = info + 6 * h.type;
	const types = Array.from({ length: h.type }, (_, i) => {
		const p = info + i * 6, start = names + bytes[p + 5];
		const end = bytes.indexOf(0, start);
		if (start >= names + h.chars || end < start || end >= names + h.chars) throw invalid();
		return { offset: view.getInt32(p), dst: !!bytes[p + 4], abbreviation: decoder.decode(bytes.subarray(start, end)) };
	});
	const transitions = Array.from({ length: h.time }, (_, i) => {
		const at = width === 8 ? Number(view.getBigInt64(h.start + width * i)) : view.getInt32(h.start + width * i);
		const type = bytes[index + i];
		if (type >= types.length || i && at < (width === 8 ? Number(view.getBigInt64(h.start + width * (i - 1))) : view.getInt32(h.start + width * (i - 1)))) throw invalid();
		return { at, type };
	});
	const footer = width === 8 ? decoder.decode(bytes.subarray(h.end)).split('\n')[1] ?? '' : '';
	return { types, transitions, footer };
}

// All recurring rules in the pinned 2026f archive use Mmonth.week.weekday.
// The numeric/angle-bracket names and signed transition hours are significant.
const offsetSeconds = (s: string) => {
	const [h, m = 0, sec = 0] = s.replace(/^[+-]/, '').split(':').map(Number);
	return (s.startsWith('-') ? -1 : 1) * (h * 3600 + m * 60 + sec);
};
const name = (s: string) => s.replace(/^<|>$/g, '');
function footerInfo(footer: string, seconds: number, after: number): ZoneInfo | undefined {
	const match = /^(<[-+\w]+>|[A-Za-z]{3,})([+-]?\d{1,2}(?::\d{2}){0,2})(?:(<[-+\w]+>|[A-Za-z]{3,})([+-]?\d{1,2}(?::\d{2}){0,2})?,(M\d{1,2}\.\d\.\d(?:\/[+-]?\d{1,3}(?::\d{2}){0,2})?),(M\d{1,2}\.\d\.\d(?:\/[+-]?\d{1,3}(?::\d{2}){0,2})?))?$/.exec(footer);
	if (!match) return;
	const standard = { offset: -offsetSeconds(match[2]), abbreviation: name(match[1]), dst: false };
	if (!match[3]) return Number.isFinite(after) ? undefined : standard;
	// rules_from_identifier treats an explicit zero DST offset as omitted.
	const daylight = { offset: match[4] && offsetSeconds(match[4]) !== 0 ? -offsetSeconds(match[4]) : standard.offset + 3600, abbreviation: name(match[3]), dst: true };
	const boundary = (rule: string, year: number, priorOffset: number) => {
		const [date, time = '2'] = rule.split('/');
		const [month, week, weekday] = date.slice(1).split('.').map(Number);
		const first = new Date(0); first.setUTCFullYear(year, month - 1, 1);
		let day = 1 + (weekday - first.getUTCDay() + 7) % 7 + (week - 1) * 7;
		const last = new Date(0); last.setUTCFullYear(year, month, 0);
		if (day > last.getUTCDate()) day -= 7;
		first.setUTCDate(day);
		return first.getTime() / 1000 + offsetSeconds(time) - priorOffset;
	};
	const year = Math.min(2999, new Date(seconds * 1000).getUTCFullYear());
	const events: { at: number; info: ZoneInfo }[] = [];
	for (let y = year - 1; y <= year + 1 && y <= 2999; y++) {
		if (y < 2999) events.push({ at: boundary(match[5], y, standard.offset), info: daylight });
		// GLib stops rule generation after 2998, with a final southern
		// hemisphere transition back to standard time in 2999.
		if (y < 2999 || Number(match[5].split('.')[0].slice(1)) > Number(match[6].split('.')[0].slice(1))) {
			events.push({ at: boundary(match[6], y, daylight.offset), info: standard });
		}
	}
	return events.sort((a, b) => a.at - b.at).filter(e => e.at > after && e.at <= seconds).at(-1)?.info;
}
export function guestZoneInfoAt(zone: GuestZone, seconds: number): ZoneInfo {
	const { transitions, types } = zone;
	let lo = 0, hi = transitions.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (transitions[mid].at <= seconds) lo = mid + 1; else hi = mid;
	}
	if (zone.footer && (!transitions.length || seconds > transitions.at(-1)!.at)) {
		const info = footerInfo(zone.footer, seconds, transitions.at(-1)?.at ?? -Infinity);
		if (info) return info;
	}
	return lo ? types[transitions[lo - 1].type] : types.find(t => !t.dst) ?? types[0];
}

export async function loadGuestZone(fs: FileSystem, env: Readonly<Record<string, string>>): Promise<{ timezone: string; zone: GuestZone | null }> {
	const timezone = env.TZ || 'UTC';
	if (constantOffset(timezone) !== null) return { timezone, zone: null };
	const id = timezone.replace(/^:/, '');
	try {
		const bytes = await fs.readFile(id.startsWith('/') ? id : (env.TZDIR ?? '/usr/share/zoneinfo') + '/' + id);
		return { timezone, zone: parseGuestZone(bytes) };
	} catch {
		// GLib falls back to UTC for unloadable identifiers; POSIX rule-only
		// environment strings are not part of the shipped IANA archive.
		return { timezone: 'UTC', zone: null };
	}
}

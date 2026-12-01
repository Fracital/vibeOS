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
	const rules = parseRules(footer);
	if (rules) {
		const last = transitions.at(-1)?.at ?? -Infinity, base = types.length;
		types.push(...rules.types);
		for (const trans of rules.transitions) if (trans.at > last) transitions.push({ at: trans.at, type: base + trans.type });
	} else if (footer) throw invalid();
	return { types, transitions, footer };
}

// All recurring rules in the pinned 2026f archive use Mmonth.week.weekday.
// The numeric/angle-bracket names and signed transition hours are significant.
const offsetSeconds = (s: string) => {
	const [h, m = 0, sec = 0] = s.replace(/^[+-]/, '').split(':').map(Number);
	return (s.startsWith('-') ? -1 : 1) * (h * 3600 + m * 60 + sec);
};
const name = (s: string) => s.replace(/^<|>$/g, '');
function parseRules(footer: string): GuestZone | undefined {
	const match = /^(<[-+\w]+>|[A-Za-z]{3,})([+-]?\d{1,2}(?::\d{2}){0,2})(?:(<[-+\w]+>|[A-Za-z]{3,})([+-]?\d{1,2}(?::\d{2}){0,2})?,(M\d{1,2}\.\d\.\d(?:\/[+-]?\d{1,3}(?::\d{2}){0,2})?),(M\d{1,2}\.\d\.\d(?:\/[+-]?\d{1,3}(?::\d{2}){0,2})?))?$/.exec(footer);
	if (!match) return;
	const std = constantOffset(match[2]), dst = match[4] ? constantOffset(match[4]) : 0;
	if (std === null || dst === null) return;
	const standard = { offset: -std || 0, abbreviation: name(match[1]), dst: false };
	const types = [standard], transitions: GuestZone['transitions'] = [];
	if (!match[3]) return { types, transitions, footer };
	// rules_from_identifier treats an explicit zero DST offset as omitted.
	const daylight = { offset: dst ? -dst : standard.offset + 3600, abbreviation: name(match[3]), dst: true };
	types.push(daylight);
	const boundary = (rule: string) => {
		const [date, time = '2'] = rule.split('/');
		const [month, week, weekday] = date.slice(1).split('.').map(Number);
		if (month < 1 || month > 12 || week < 1 || week > 5 || weekday > 6) return;
		return { month, at(year: number, priorOffset: number) {
			const first = new Date(0); first.setUTCFullYear(year, month - 1, 1);
			let day = 1 + (weekday - first.getUTCDay() + 7) % 7 + (week - 1) * 7;
			const last = new Date(0); last.setUTCFullYear(year, month, 0);
			if (day > last.getUTCDate()) day -= 7;
			first.setUTCDate(day);
			return first.getTime() / 1000 + offsetSeconds(time) - priorOffset;
		} };
	};
	const start = boundary(match[5]), end = boundary(match[6]);
	if (!start || !end) return;
	// init_zone_from_rules emits transitions from 1916 through 2998, with
	// a final southern-hemisphere return to standard time in 2999.
	const south = start.month > end.month;
	for (let year = 1916; year < 2999; year++) {
		const begin = { at: start.at(year, standard.offset), type: 1 };
		const finish = { at: end.at(year, daylight.offset), type: 0 };
		if (south) { if (year !== 1916) transitions.push(finish); transitions.push(begin); }
		else transitions.push(begin, finish);
	}
	if (south) transitions.push({ at: end.at(2999, daylight.offset), type: 0 });
	return { types, transitions, footer };
}
function intervalAt(zone: GuestZone, seconds: number): number {
	let lo = 0, hi = zone.transitions.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (zone.transitions[mid].at <= seconds) lo = mid + 1; else hi = mid;
	}
	return lo;
}
function intervalInfo(zone: GuestZone, i: number): ZoneInfo {
	return i ? zone.types[zone.transitions[i - 1].type] : zone.types.find(t => !t.dst) ?? zone.types[0];
}
export function guestZoneInfoAt(zone: GuestZone, seconds: number): ZoneInfo {
	return intervalInfo(zone, intervalAt(zone, seconds));
}
// g_time_zone_adjust_time(G_TIME_TYPE_STANDARD): select the adjacent
// interval using local boundaries; skipped times clamp to the start of
// the next interval (not the requested clock time plus the DST gap).
export function guestLocalToUnix(zone: GuestZone, local: number): number {
	const start = (i: number) => i ? zone.transitions[i - 1].at + intervalInfo(zone, i).offset : -Infinity;
	const end = (i: number) => i < zone.transitions.length ? zone.transitions[i].at - 1 + intervalInfo(zone, i).offset : Infinity;
	let i = intervalAt(zone, local);
	if (local < start(i)) {
		i--;
		if (local > end(i)) local = start(++i);
	} else if (local > end(i)) {
		i++;
		if (local < start(i)) local = start(i);
	} else if (intervalInfo(zone, i).dst) {
		if (i && local <= end(i - 1)) i--;
		else if (i < zone.transitions.length && local >= start(i + 1)) i++;
	}
	return local - intervalInfo(zone, i).offset;
}
export async function loadZoneIdentifier(fs: FileSystem, env: Readonly<Record<string, string>>, timezone: string): Promise<{ timezone: string; zone: GuestZone | null } | null> {
	if (constantOffset(timezone) !== null) return { timezone, zone: null };
	const rules = parseRules(timezone);
	if (rules) return { timezone, zone: rules };
	const id = timezone.replace(/^:/, '');
	if (!id) return null;
	try {
		const bytes = await fs.readFile(id.startsWith('/') ? id : (env.TZDIR ?? '/usr/share/zoneinfo') + '/' + id);
		return { timezone, zone: parseGuestZone(bytes) };
	} catch { return null; }
}

export async function loadGuestZone(fs: FileSystem, env: Readonly<Record<string, string>>): Promise<{ timezone: string; zone: GuestZone | null }> {
	return await loadZoneIdentifier(fs, env, env.TZ || 'UTC') ?? { timezone: 'UTC', zone: null };
}

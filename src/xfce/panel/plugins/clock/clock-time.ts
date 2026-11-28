// xfce4-panel e801d6e2, plugins/clock/clock-time.c.
// Copyright (C) 2013 Andrzej <ndrwrdck@gmail.com>.
// GPL-2.0-or-later. ClockTime and ClockTimeTimeout, with GLib's
// g_date_time_format (glib 2.86 gdatetime.c:3270) translated for the
// formatting the clock relies on. Zone rules come from Intl once the guest
// zoneinfo file for the identifier has been found (see resolveTimeZone).
import { GObject } from '../../../../vgtk/object.ts';
import type { ClockSleepMonitor } from './clock-sleep-monitor.ts';

export const CLOCK_INTERVAL_SECOND = 1;
export const CLOCK_INTERVAL_MINUTE = 60;
const DEFAULT_TIMEZONE = '';

// a resolved GTimeZone: GLib's constant offset zones, or a tz database zone
export type ClockZone =
	| { kind: 'offset'; seconds: number; name: string }
	| { kind: 'iana'; id: string };
export const utcZone: ClockZone = { kind: 'offset', seconds: 0, name: 'UTC' };

// the GDateTime getters the clock reads
export interface ClockDateTime {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
	second: number;
	microsecond: number;
	// ISO day of week, Monday 1 to Sunday 7 (g_date_time_get_day_of_week)
	dayOfWeek: number;
	dayOfYear: number;
	utcOffset: number;
	abbreviation: string;
	unix: number;
}
export type ClockDateFields = ClockDateTime;

const zoneFormats = new Map<string, Intl.DateTimeFormat>();
function zoneFormat(id: string): Intl.DateTimeFormat {
	let format = zoneFormats.get(id);
	if (!format) {
		format = new Intl.DateTimeFormat('en-US', {
			timeZone: id, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
			second: 'numeric', hourCycle: 'h23', era: 'short', timeZoneName: 'short', calendar: 'gregory', numberingSystem: 'latn',
		});
		zoneFormats.set(id, format);
	}
	return format;
}

export function intlZoneValid(id: string): boolean {
	if (!id) return false;
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: id });
		return true;
	} catch {
		return false;
	}
}

function dayOfYear(year: number, month: number, day: number): number {
	return Math.round((Date.UTC(year, month - 1, day) - Date.UTC(year, 0, 1)) / 86400000) + 1;
}

// g_date_time_new_now (tz) for a JS instant
export function dateTimeAt(date: Date, zone: ClockZone): ClockDateTime {
	const ms = date.getTime();
	const unix = Math.floor(ms / 1000);
	const microsecond = (ms - unix * 1000) * 1000;
	let year: number, month: number, day: number, hour: number, minute: number, second: number, abbreviation: string;
	if (zone.kind === 'offset') {
		const shifted = new Date((unix + zone.seconds) * 1000);
		year = shifted.getUTCFullYear(); month = shifted.getUTCMonth() + 1; day = shifted.getUTCDate();
		hour = shifted.getUTCHours(); minute = shifted.getUTCMinutes(); second = shifted.getUTCSeconds();
		abbreviation = zone.name;
	} else {
		const parts = zoneFormat(zone.id).formatToParts(new Date(unix * 1000));
		const get = (type: string) => parts.find(part => part.type === type)?.value ?? '';
		year = Number(get('year'));
		if (get('era') === 'BC') year = 1 - year;
		month = Number(get('month')); day = Number(get('day'));
		hour = Number(get('hour')); minute = Number(get('minute')); second = Number(get('second'));
		abbreviation = get('timeZoneName');
	}
	const local = Date.UTC(year, month - 1, day, hour, minute, second);
	const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay() || 7;
	return {
		year, month, day, hour, minute, second, microsecond, dayOfWeek: weekday,
		dayOfYear: dayOfYear(year, month, day), utcOffset: Math.round(local / 1000) - unix, abbreviation, unix,
	};
}

// g_date_time_get_week_of_year and g_date_time_get_week_numbering_year
export function isoWeek(dt: Pick<ClockDateTime, 'year' | 'month' | 'day' | 'dayOfWeek'>): { week: number; year: number } {
	const thursday = new Date(Date.UTC(dt.year, dt.month - 1, dt.day + 4 - dt.dayOfWeek));
	const year = thursday.getUTCFullYear();
	const week = Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / 86400000 / 7) + 1;
	return { week, year };
}

// LC_TIME as GLib reads it through nl_langinfo or its own C fallbacks
// (gdatetime.c:156-382). Both give the same strings in the C locale.
export interface TimeLocale {
	weekdayAbbr(dt: ClockDateTime): string;
	weekdayFull(dt: ClockDateTime): string;
	monthAbbr(dt: ClockDateTime): string;
	monthFull(dt: ClockDateTime): string;
	ampm(dt: ClockDateTime): string;
	// a nested format for %c, %x, %X and %r, or the finished text
	preferred(kind: 'c' | 'x' | 'X' | 'r', dt: ClockDateTime): { format: string } | { text: string };
}

const cWeekdayAbbr = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const cWeekdayFull = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const cMonthAbbr = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const cMonthFull = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const cPreferred = { c: '%a %b %e %H:%M:%S %Y', x: '%m/%d/%y', X: '%H:%M:%S', r: '%I:%M:%S %p' } as const;

export const cTimeLocale: TimeLocale = {
	weekdayAbbr: dt => cWeekdayAbbr[dt.dayOfWeek - 1],
	weekdayFull: dt => cWeekdayFull[dt.dayOfWeek - 1],
	monthAbbr: dt => cMonthAbbr[dt.month - 1],
	monthFull: dt => cMonthFull[dt.month - 1],
	ampm: dt => dt.hour < 12 ? 'AM' : 'PM',
	preferred: kind => ({ format: cPreferred[kind] }),
};

// LC_TIME other than C or POSIX. The wasm GLib build reads musl's
// nl_langinfo, which has no LC_TIME catalogs in the guest; Intl names are
// kept for those locales until the guest locale data is established.
export function intlTimeLocale(locale: string): TimeLocale {
	const at = (dt: ClockDateTime) => new Date(Date.UTC(dt.year, dt.month - 1, dt.day, dt.hour, dt.minute, dt.second));
	const text = (options: Intl.DateTimeFormatOptions) => {
		const format = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...options });
		return (dt: ClockDateTime) => format.format(at(dt));
	};
	const weekdayAbbr = text({ weekday: 'short' }), weekdayFull = text({ weekday: 'long' });
	const monthAbbr = text({ month: 'short' }), monthFull = text({ month: 'long' });
	const dateTime = text({ dateStyle: 'medium', timeStyle: 'medium' }), date = text({ dateStyle: 'short' });
	const time = text({ timeStyle: 'medium' }), time12 = text({ hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
	const period = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', hour: 'numeric', hour12: true });
	return {
		weekdayAbbr, weekdayFull, monthAbbr, monthFull,
		ampm: dt => period.formatToParts(at(dt)).find(part => part.type === 'dayPeriod')?.value ?? (dt.hour < 12 ? 'AM' : 'PM'),
		preferred: (kind, dt) => ({ text: (kind === 'c' ? dateTime : kind === 'x' ? date : kind === 'X' ? time : time12)(dt) }),
	};
}

export function timeLocaleFor(locale: string): TimeLocale {
	if (locale === 'C' || locale === 'POSIX') return cTimeLocale;
	try {
		new Intl.DateTimeFormat(locale);
		return intlTimeLocale(locale);
	} catch {
		return cTimeLocale;
	}
}

// LC_ALL, LC_TIME, LANG as setlocale (LC_TIME, "") resolves them, reduced to
// a BCP 47 tag for the Intl fallback
export function localeFromEnv(env: Readonly<Record<string, string>> | undefined): string {
	const raw = env?.LC_ALL || env?.LC_TIME || env?.LANG || 'C';
	const locale = raw.split('.')[0].split('@')[0].replace('_', '-');
	return locale === 'C' || locale === 'POSIX' ? 'C' : locale;
}

// gdatetime.c:3101 format_number. The guest libc has no _NL_CTYPE_OUTDIGIT,
// so the O modifier keeps ASCII digits.
function formatNumber(out: string[], pad: string | null, width: number, number: number): void {
	const digits = String(Math.trunc(Math.abs(number)));
	let fill = '';
	for (let i = digits.length; pad !== null && i < width; i++) fill += pad;
	out.push(fill + digits);
}

// gdatetime.c:2867 format_z
function formatZ(out: string[], offset: number, colons: number): boolean {
	const sign = offset >= 0 ? '+' : '-';
	offset = Math.abs(offset);
	const hours = Math.trunc(offset / 3600), minutes = Math.trunc(offset / 60) % 60, seconds = offset % 60;
	const two = (n: number) => String(n).padStart(2, '0');
	switch (colons) {
		case 0: out.push(sign + two(hours) + two(minutes)); break;
		case 1: out.push(sign + two(hours) + ':' + two(minutes)); break;
		case 2: out.push(sign + two(hours) + ':' + two(minutes) + ':' + two(seconds)); break;
		case 3:
			out.push(sign + two(hours));
			if (minutes !== 0 || seconds !== 0) {
				out.push(':' + two(minutes));
				if (seconds !== 0) out.push(':' + two(seconds));
			}
			break;
		default: return false;
	}
	return true;
}

// gdatetime.c:3270 g_date_time_format_utf8. The E modifier has no era data
// in the C locale and falls back to the plain conversion, as GLib does.
function formatUtf8(dt: ClockDateTime, locale: TimeLocale, format: string, out: string[]): boolean {
	const chars = Array.from(format);
	let p = 0;
	while (p < chars.length) {
		let len = 0;
		while (p + len < chars.length && chars[p + len] !== '%') len++;
		if (len) out.push(chars.slice(p, p + len).join(''));
		p += len;
		if (p >= chars.length) break;
		p++;
		if (p >= chars.length) break;
		let colons = 0, padSet = false, modCase = false;
		let pad = '', mod = '';
		for (;;) {
			const c = chars[p++];
			const padOr = (fallback: string | null) => padSet ? pad : fallback;
			const name = (value: string) => {
				if (value === '') return false;
				out.push(modCase ? value.toLocaleUpperCase() : value);
				return true;
			};
			const preferred = (kind: 'c' | 'x' | 'X' | 'r') => {
				const value = locale.preferred(kind, dt);
				if ('text' in value) {
					out.push(value.text);
					return true;
				}
				return value.format !== '' && formatUtf8(dt, locale, value.format, out);
			};
			let ok = true, next = false;
			switch (c) {
				case 'a': ok = name(locale.weekdayAbbr(dt)); break;
				case 'A': ok = name(locale.weekdayFull(dt)); break;
				case 'b': case 'h': ok = name(locale.monthAbbr(dt)); break;
				case 'B': ok = name(locale.monthFull(dt)); break;
				case 'c': ok = preferred('c'); break;
				case 'C': formatNumber(out, padOr('0'), 2, Math.trunc(dt.year / 100)); break;
				case 'd': formatNumber(out, padOr('0'), 2, dt.day); break;
				case 'e': formatNumber(out, padOr('\u2007'), 2, dt.day); break;
				case 'f': out.push(String(dt.microsecond).padStart(6, '0')); break;
				case 'F': out.push(dt.year + '-' + String(dt.month).padStart(2, '0') + '-' + String(dt.day).padStart(2, '0')); break;
				case 'g': formatNumber(out, padOr('0'), 2, isoWeek(dt).year % 100); break;
				case 'G': formatNumber(out, padOr(null), 0, isoWeek(dt).year); break;
				case 'H': formatNumber(out, padOr('0'), 2, dt.hour); break;
				case 'I': formatNumber(out, padOr('0'), 2, (dt.hour + 11) % 12 + 1); break;
				case 'j': formatNumber(out, padOr('0'), 3, dt.dayOfYear); break;
				case 'k': formatNumber(out, padOr('\u2007'), 2, dt.hour); break;
				case 'l': formatNumber(out, padOr('\u2007'), 2, (dt.hour + 11) % 12 + 1); break;
				case 'm': formatNumber(out, padOr('0'), 2, dt.month); break;
				case 'M': formatNumber(out, padOr('0'), 2, dt.minute); break;
				case 'n': out.push('\n'); break;
				case 'O': case 'E': next = true; break;
				case 'p': {
					const value = locale.ampm(dt);
					out.push(modCase && mod === '#' ? value.toLocaleLowerCase() : value.toLocaleUpperCase());
					break;
				}
				case 'P': {
					const value = locale.ampm(dt);
					out.push(modCase && mod === '^' ? value.toLocaleUpperCase() : value.toLocaleLowerCase());
					break;
				}
				case 'r': ok = preferred('r'); break;
				case 'R': out.push(String(dt.hour).padStart(2, '0') + ':' + String(dt.minute).padStart(2, '0')); break;
				case 's': out.push(String(dt.unix)); break;
				case 'S': formatNumber(out, padOr('0'), 2, dt.second); break;
				case 't': out.push('\t'); break;
				case 'T': out.push([dt.hour, dt.minute, dt.second].map(n => String(n).padStart(2, '0')).join(':')); break;
				case 'u': formatNumber(out, null, 0, dt.dayOfWeek); break;
				case 'V': formatNumber(out, padOr('0'), 2, isoWeek(dt).week); break;
				case 'w': formatNumber(out, null, 0, dt.dayOfWeek % 7); break;
				case 'x': ok = preferred('x'); break;
				case 'X': ok = preferred('X'); break;
				case 'y': formatNumber(out, padOr('0'), 2, dt.year % 100); break;
				case 'Y': formatNumber(out, null, 0, dt.year); break;
				case 'z': ok = formatZ(out, dt.utcOffset, colons); break;
				case 'Z': out.push(modCase && mod === '#' ? dt.abbreviation.toLocaleLowerCase() : dt.abbreviation); break;
				case '%': out.push('%'); break;
				case '-': padSet = true; pad = ''; next = true; break;
				case '_': padSet = true; pad = ' '; next = true; break;
				case '0': padSet = true; pad = '0'; next = true; break;
				case ':':
					// colons are only allowed before 'z'
					if (p < chars.length && chars[p] !== 'z' && chars[p] !== ':') return false;
					colons++; next = true;
					break;
				case '^': modCase = true; mod = '^'; next = true; break;
				case '#': modCase = true; mod = '#'; next = true; break;
				default: return false;
			}
			if (!ok) return false;
			if (!next) break;
			// a trailing modifier reads the terminating NUL, which is no conversion
			if (p >= chars.length) return false;
		}
	}
	return true;
}

// g_date_time_format
export function dateTimeFormat(dt: ClockDateTime, format: string, locale: TimeLocale = cTimeLocale): string | null {
	const out: string[] = [];
	return formatUtf8(dt, locale, format, out) ? out.join('') : null;
}

type TimerHandle = number;

// the GLib main loop timeout sources of one plugin. A plugin constructed for
// a configuration that is then dropped has created timeouts already; held
// timers arm only on start, and dispose removes every source still pending.
export class ClockTimers {
	private nextId = 1;
	private readonly live = new Map<TimerHandle, ReturnType<typeof setTimeout> | undefined>();
	private readonly held = new Map<TimerHandle, { callback: () => void; delay: number; created: number }>();

	constructor(private started = true) {}

	setTimeout(callback: () => void, delay: number): TimerHandle {
		const id = this.nextId++;
		if (!this.started) {
			this.held.set(id, { callback, delay, created: Date.now() });
			this.live.set(id, undefined);
			return id;
		}
		this.arm(id, callback, delay);
		return id;
	}

	private arm(id: TimerHandle, callback: () => void, delay: number): void {
		this.live.set(id, setTimeout(() => {
			this.live.delete(id);
			callback();
		}, delay));
	}

	clearTimeout(id: TimerHandle | undefined): void {
		if (id === undefined) return;
		const handle = this.live.get(id);
		if (handle !== undefined) clearTimeout(handle);
		this.live.delete(id);
		this.held.delete(id);
	}

	start(): void {
		if (this.started) return;
		this.started = true;
		const now = Date.now();
		for (const [id, timer] of this.held) this.arm(id, timer.callback, Math.max(0, timer.delay - (now - timer.created)));
		this.held.clear();
	}

	get pending(): number {
		return this.live.size;
	}

	dispose(): void {
		for (const id of [...this.live.keys()]) this.clearTimeout(id);
	}
}

// ClockTime GObject: the timezone property and the time-changed signal
export class ClockTime extends GObject {
	private zone: ClockZone | undefined;
	readonly timeLocale: TimeLocale;

	// clock_time_init. localZone is g_time_zone_new_local in the guest;
	// resolve is g_time_zone_new_identifier, undefined where it returns NULL.
	constructor(
		readonly localZone: ClockZone = utcZone,
		readonly locale = 'C',
		readonly now: () => Date = () => new Date(),
		private readonly resolve: (identifier: string) => ClockZone | undefined = intlZone,
		readonly timers = new ClockTimers(),
	) {
		super({ timezone: DEFAULT_TIMEZONE });
		this.timeLocale = timeLocaleFor(locale);
	}

	// clock_time_get_property
	get timezone(): string {
		return this.getProperty<string>('timezone');
	}

	// clock_time_set_property
	set timezone(value: string) {
		if (this.timezone === value) return;
		if (!value) {
			super.setProperty('timezone', DEFAULT_TIMEZONE);
			this.zone = undefined;
		} else {
			super.setProperty('timezone', value);
			this.zone = this.resolve(value) ?? utcZone;
		}
		this.emit('time-changed');
	}

	override setProperty(name: string, value: unknown): void {
		if (name === 'timezone') this.timezone = typeof value === 'string' ? value : '';
		else super.setProperty(name, value);
	}

	// g_object_set and g_object_get for the property binding
	set(name: string, value: unknown): void {
		if (name === 'timezone' && typeof value === 'string') this.setProperty(name, value);
		else console.warn('invalid value for clock time property ' + name);
	}

	get(name: string): string | undefined {
		return name === 'timezone' ? this.timezone : undefined;
	}

	get activeZone(): ClockZone {
		return this.zone ?? this.localZone;
	}

	// clock_time_get_time
	getTime(date = this.now()): ClockDateTime {
		return dateTimeAt(date, this.activeZone);
	}

	// clock_time_strdup_strftime: an empty result counts as a failed specifier
	strdupStrftime(format: string, date = this.now()): string | null {
		const str = dateTimeFormat(this.getTime(date), format, this.timeLocale);
		return str ? str : null;
	}

	// clock_time_finalize
	finalize(): void {
		this.dispose();
	}
}

// clock_time_interval_from_format
export function intervalFromFormat(format: string): number {
	if (!format) return CLOCK_INTERVAL_MINUTE;
	for (let p = 0; p < format.length; ++p) {
		if (format[p] === '%' && p + 1 < format.length) {
			switch (format[++p]) {
				case 'c': case 'N': case 'r': case 's': case 'S': case 'T': case 'X':
					return CLOCK_INTERVAL_SECOND;
			}
		}
	}
	return CLOCK_INTERVAL_MINUTE;
}

// ClockTimeTimeout: a GLib timeout that emits ClockTime::time-changed and
// keeps itself aligned to the next second or minute
export class ClockTimeTimeout {
	interval = 0;
	private timeoutId: TimerHandle | undefined;
	private timeoutCounter = 0;
	private restartPending = false;
	private readonly timeChangedId: number;
	private sleepId?: number;

	// clock_time_timeout_new
	constructor(interval: number, readonly time: ClockTime, readonly sleepMonitor: ClockSleepMonitor | undefined, handler: () => void) {
		if (interval <= 0) throw Error('ClockTimeTimeout interval must be positive');
		this.timeChangedId = time.connect('time-changed', () => handler());
		if (sleepMonitor) this.sleepId = sleepMonitor.connect('woke-up', () => this.restart());
		this.setInterval(interval);
	}

	get running(): boolean {
		return this.timeoutId !== undefined;
	}

	// g_timeout_add_full: a repeating source, destroyed when its callback
	// returns FALSE
	private addTimeout(interval: number, callback: () => boolean, destroyed?: () => void): TimerHandle {
		const fire = () => {
			if (callback()) {
				this.timeoutId = this.time.timers.setTimeout(fire, interval);
				return;
			}
			this.timeoutId = undefined;
			destroyed?.();
		};
		return this.time.timers.setTimeout(fire, interval);
	}

	// clock_time_timeout_running
	private timeoutRunning(): boolean {
		this.time.emit('time-changed');

		// check if the timeout still runs in time and sync again if necessary
		if (this.interval === CLOCK_INTERVAL_MINUTE) {
			// accurate to the second
			this.restartPending = this.time.getTime().second !== 0;
		} else if (++this.timeoutCounter === 10) {
			// accurate to the tenth of a second
			this.restartPending = Math.trunc(this.time.getTime().microsecond / 100000) !== 0;
			this.timeoutCounter = 0;
		}
		return !this.restartPending;
	}

	// clock_time_timeout_destroyed
	private timeoutDestroyed(): void {
		this.timeoutId = undefined;
		if (this.restartPending) this.setInterval(this.interval);
	}

	// clock_time_timeout_sync
	private timeoutSync(): boolean {
		this.time.emit('time-changed');

		// start the real timeout
		this.timeoutId = this.addTimeout(this.interval * 1000, () => this.timeoutRunning(), () => this.timeoutDestroyed());

		// stop the sync timeout
		return false;
	}

	// clock_time_timeout_set_interval
	setInterval(interval: number): void {
		if (interval <= 0) return;
		const restart = this.restartPending;

		// leave if nothing changed and we're not restarting
		if (!restart && this.interval === interval) return;
		this.interval = interval;
		this.restartPending = false;

		// stop running timeout
		if (this.timeoutId !== undefined) this.time.timers.clearTimeout(this.timeoutId);
		this.timeoutId = undefined;
		this.timeoutCounter = 0;

		// run function when not restarting
		if (!restart) this.time.emit('time-changed');

		const time = this.time.getTime();
		const nextInterval = interval === CLOCK_INTERVAL_MINUTE
			// get the seconds to the next minute
			? (60 - time.second) * 1000
			// get the milliseconds to the next second
			: 1000 - Math.trunc(time.microsecond / 1000);

		if (nextInterval > 0) {
			// start the sync timeout; it installs the real timeout and then
			// returns FALSE, so its completion must not clear the new id
			const sync = this.time.timers.setTimeout(() => {
				if (this.timeoutId === sync) this.timeoutId = undefined;
				this.timeoutSync();
			}, nextInterval);
			this.timeoutId = sync;
		} else {
			// directly start running the normal timeout
			this.timeoutId = this.addTimeout(interval * 1000, () => this.timeoutRunning(), () => this.timeoutDestroyed());
		}
	}

	// clock_time_timeout_restart
	restart(): void {
		this.time.emit('time-changed');
		this.restartPending = true;
		this.setInterval(this.interval);
	}

	// clock_time_timeout_free
	free(): void {
		this.restartPending = false;
		this.time.disconnect(this.timeChangedId);
		if (this.sleepId !== undefined) this.sleepMonitor?.disconnect(this.sleepId);
		if (this.timeoutId !== undefined) this.time.timers.clearTimeout(this.timeoutId);
		this.timeoutId = undefined;
	}
}

// gtimezone.c zone_for_constant_offset: "UTC", "Z" and +hh[:mm[:ss]]
export function constantOffsetZone(identifier: string): ClockZone | undefined {
	if (identifier === 'UTC' || identifier === 'Z') return utcZone;
	const match = /^([+-])(\d{2})(?::?(\d{2})(?::?(\d{2}))?)?$/.exec(identifier);
	if (!match) return;
	const hours = Number(match[2]), minutes = Number(match[3] ?? 0), seconds = Number(match[4] ?? 0);
	if (hours > 24 || minutes > 59 || seconds > 59) return;
	const total = (hours * 3600 + minutes * 60 + seconds) * (match[1] === '-' ? -1 : 1);
	return { kind: 'offset', seconds: total, name: identifier };
}

// an identifier Intl understands, after GLib's zoneinfo path handling
function intlIdentifier(identifier: string): string | undefined {
	let id = identifier.replace(/^:/, '');
	const marker = 'zoneinfo/';
	if (id.startsWith('/') && id.includes(marker)) id = id.slice(id.lastIndexOf(marker) + marker.length);
	id = id.replace(/^(posix|right)\//, '');
	return intlZoneValid(id) ? id : undefined;
}

// resolver for code that cannot read the guest zoneinfo database
export function intlZone(identifier: string): ClockZone | undefined {
	const constant = constantOffsetZone(identifier);
	if (constant) return constant;
	const id = intlIdentifier(identifier);
	return id ? { kind: 'iana', id } : undefined;
}

export interface ZoneFs {
	readFile?(path: string): Promise<Uint8Array>;
	readlink?(path: string): Promise<string>;
}

// gtimezone.c zone_info_unix: TZDIR or /usr/share/zoneinfo, absolute paths
// and the POSIX ':' prefix
export function zoneInfoPath(identifier: string, env: Readonly<Record<string, string>> = {}): string {
	const id = identifier.replace(/^:/, '');
	if (id.startsWith('/')) return id;
	return (env.TZDIR ?? '/usr/share/zoneinfo').replace(/\/$/, '') + '/' + id;
}

async function isTzif(fs: ZoneFs, path: string): Promise<boolean> {
	try {
		const data = await fs.readFile?.(path);
		return !!data && data.length >= 44 && String.fromCharCode(data[0], data[1], data[2], data[3]) === 'TZif';
	} catch {
		return false;
	}
}

// g_time_zone_new_identifier (gtimezone.c:1831) for a non-empty identifier:
// constant offsets, then POSIX TZ rules, then the guest TZif file. Rules and
// transitions are taken from Intl for the matching tz database name.
export async function resolveTimeZone(identifier: string, env: Readonly<Record<string, string>>, fs: ZoneFs): Promise<ClockZone | undefined> {
	const constant = constantOffsetZone(identifier);
	if (constant) return constant;
	// rules_from_identifier takes POSIX TZ strings such as EST5EDT first
	if (/^[A-Za-z]{3,}[+-]?\d/.test(identifier) && intlZoneValid(identifier)) return { kind: 'iana', id: identifier };
	if (!await isTzif(fs, zoneInfoPath(identifier, env))) return undefined;
	const id = intlIdentifier(identifier);
	return id ? { kind: 'iana', id } : undefined;
}

// g_time_zone_new_local in the guest: TZ, else the /etc/localtime link.
// GLib falls back to UTC when neither yields a zone, never to the browser.
export async function guestLocalZone(env: Readonly<Record<string, string>>, fs: ZoneFs): Promise<ClockZone> {
	if (env.TZ !== undefined) return await resolveTimeZone(env.TZ, env, fs) ?? utcZone;
	try {
		const target = await fs.readlink?.('/etc/localtime');
		const marker = 'zoneinfo/';
		if (target?.includes(marker) && await isTzif(fs, '/etc/localtime')) {
			const id = intlIdentifier(target.slice(target.lastIndexOf(marker) + marker.length));
			if (id) return { kind: 'iana', id };
		}
	} catch {
		// missing localtime in the shipped guest
	}
	// a custom TZif localtime without a tz database name needs a TZif reader
	return utcZone;
}

// the local zone by name, for callers that only need a label
export async function guestLocalTimezone(env: Readonly<Record<string, string>>, fs: ZoneFs): Promise<string> {
	const zone = await guestLocalZone(env, fs);
	return zone.kind === 'iana' ? zone.id : zone.name;
}

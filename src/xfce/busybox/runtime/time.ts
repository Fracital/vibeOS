// The time functions busybox.wasm links: Emscripten's mktime.c (MIT)
// wrappers over the glue's _localtime_js, _gmtime_js and _tzset_js (the
// host's JS Date time zone, not $TZ), and musl's (MIT) asctime_r.c,
// ctime.c and strftime.c in the C locale (BusyBox never calls
// setlocale ()). Times are numbers of seconds (time_t is 64 bits).
// mktime () and strptime () follow at the end of the file.
import { jsOf, cOf, bytesOf } from './cstr.ts';

export interface Tm {
	tm_sec: number;
	tm_min: number;
	tm_hour: number;
	tm_mday: number;
	tm_mon: number;
	tm_year: number;
	tm_wday: number;
	tm_yday: number;
	tm_isdst: number;
	tm_gmtoff: number;
	tm_zone: string;
}

const MONTH_DAYS_LEAP_CUMULATIVE = [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335];
const MONTH_DAYS_REGULAR_CUMULATIVE = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
const isLeapYear = (year: number): boolean => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
const ydayFromDate = (date: Date): number =>
	(isLeapYear(date.getFullYear()) ? MONTH_DAYS_LEAP_CUMULATIVE : MONTH_DAYS_REGULAR_CUMULATIVE)[date.getMonth()] + date.getDate() - 1;

export const tzname = ['', ''];
export const tz = { timezone: 0, daylight: 0 };

// _tzset_js (): the names are UTC+hhmm forms of the January and July offsets
export function tzset(): void {
	const currentYear = new Date().getFullYear();
	const winterOffset = new Date(currentYear, 0, 1).getTimezoneOffset();
	const summerOffset = new Date(currentYear, 6, 1).getTimezoneOffset();
	tz.timezone = Math.max(winterOffset, summerOffset) * 60;
	tz.daylight = Number(winterOffset !== summerOffset);
	const extractZone = (o: number): string => {
		const sign = o >= 0 ? '-' : '+';
		const a = Math.abs(o);
		return `UTC${sign}${String(Math.floor(a / 60)).padStart(2, '0')}${String(a % 60).padStart(2, '0')}`;
	};
	const winterName = extractZone(winterOffset), summerName = extractZone(summerOffset);
	if (summerOffset < winterOffset) {
		tzname[0] = winterName;
		tzname[1] = summerName;
	} else {
		tzname[1] = winterName;
		tzname[0] = summerName;
	}
}

// localtime (): null where the glue's Date is invalid (musl returns NULL)
export function localtime(t: number): Tm | null {
	tzset();
	const date = new Date(t * 1e3);
	if (isNaN(date.getTime())) return null;
	const start = new Date(date.getFullYear(), 0, 1);
	const summerOffset = new Date(date.getFullYear(), 6, 1).getTimezoneOffset();
	const winterOffset = start.getTimezoneOffset();
	const dst = Number(summerOffset !== winterOffset && date.getTimezoneOffset() === Math.min(winterOffset, summerOffset));
	return {
		tm_sec: date.getSeconds(), tm_min: date.getMinutes(), tm_hour: date.getHours(), tm_mday: date.getDate(),
		tm_mon: date.getMonth(), tm_year: date.getFullYear() - 1900, tm_wday: date.getDay(), tm_yday: ydayFromDate(date) | 0,
		tm_isdst: dst, tm_gmtoff: -(date.getTimezoneOffset() * 60), tm_zone: dst ? tzname[1] : tzname[0],
	};
}

// gmtime (): _gmtime_js
export function gmtime(t: number): Tm | null {
	tzset();
	const date = new Date(t * 1000);
	if (isNaN(date.getTime())) return null;
	const start = Date.UTC(date.getUTCFullYear(), 0, 1, 0, 0, 0, 0);
	return {
		tm_sec: date.getUTCSeconds(), tm_min: date.getUTCMinutes(), tm_hour: date.getUTCHours(), tm_mday: date.getUTCDate(),
		tm_mon: date.getUTCMonth(), tm_year: date.getUTCFullYear() - 1900, tm_wday: date.getUTCDay(),
		tm_yday: ((date.getTime() - start) / (1000 * 60 * 60 * 24)) | 0, tm_isdst: 0, tm_gmtoff: 0, tm_zone: 'GMT',
	};
}

const abday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const day = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const abmon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const mon = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const D_T_FMT = '%a %b %e %T %Y', D_FMT = '%m/%d/%y', T_FMT = '%H:%M:%S', T_FMT_AMPM = '%I:%M:%S %p';

const pad = (n: number, w: number, c = '0'): string => {
	const neg = n < 0;
	let s = String(Math.abs(n));
	if (c === '0') s = s.padStart(neg ? w - 1 : w, '0');
	s = (neg ? '-' : '') + s;
	return c === ' ' ? s.padStart(w, ' ') : s;
};

// asctime (): musl's format; the fields always fit for the times ls shows
export function asctime(tm: Tm): string {
	return `${abday[tm.tm_wday] ?? ''} ${abmon[tm.tm_mon] ?? ''}${pad(tm.tm_mday, 3, ' ')} ${pad(tm.tm_hour, 2)}:${pad(tm.tm_min, 2)}:${pad(tm.tm_sec, 2)} ${1900 + tm.tm_year}\n`;
}

export function ctime(t: number): string | null {
	const tm = localtime(t);
	return tm ? asctime(tm) : null;
}

function is_leap(y: number): boolean {
	if (y > 0x7fffffff - 1900) y -= 2000;
	y += 1900;
	return !(y % 4) && (!!(y % 100) || !(y % 400));
}

const u32 = (x: number): number => x >>> 0;

function week_num(tm: Tm): number {
	let val = Math.floor(u32(tm.tm_yday + 7 - u32(tm.tm_wday + 6) % 7) / 7);
	if (u32(tm.tm_wday + 371 - tm.tm_yday - 2) % 7 <= 2) val++;
	if (!val) {
		val = 52;
		const dec31 = u32(tm.tm_wday + 7 - tm.tm_yday - 1) % 7;
		if (dec31 === 4 || (dec31 === 5 && is_leap((tm.tm_year % 400) - 1))) val++;
	} else if (val === 53) {
		const jan1 = u32(tm.tm_wday + 371 - tm.tm_yday) % 7;
		if (jan1 !== 4 && (jan1 !== 3 || !is_leap(tm.tm_year))) val = 1;
	}
	return val;
}

const tm_to_secs = (tm: Tm): number => Date.UTC(1900 + tm.tm_year, tm.tm_mon, tm.tm_mday, tm.tm_hour, tm.tm_min, tm.tm_sec) / 1000;

// __strftime_fmt_1 (): the conversion of one specifier, or null
function fmt1(f: string, tm: Tm, padc: string): string | null {
	let val: number;
	let width = 2, def_pad = '0';
	let item: string;
	switch (f) {
		case 'a':
			if (u32(tm.tm_wday) > 6) return '-';
			return abday[tm.tm_wday];
		case 'A':
			if (u32(tm.tm_wday) > 6) return '-';
			return day[tm.tm_wday];
		case 'h':
		case 'b':
			if (u32(tm.tm_mon) > 11) return '-';
			return abmon[tm.tm_mon];
		case 'B':
			if (u32(tm.tm_mon) > 11) return '-';
			return mon[tm.tm_mon];
		case 'c':
			return recu(D_T_FMT, tm);
		case 'C':
			val = Math.trunc((1900 + tm.tm_year) / 100);
			break;
		case 'e':
			def_pad = '_';
		// fallthrough
		case 'd':
			val = tm.tm_mday;
			break;
		case 'D':
			return recu('%m/%d/%y', tm);
		case 'F':
			return recu('%Y-%m-%d', tm);
		case 'g':
		case 'G':
			val = tm.tm_year + 1900;
			if (tm.tm_yday < 3 && week_num(tm) !== 1) val--;
			else if (tm.tm_yday > 360 && week_num(tm) === 1) val++;
			if (f === 'g') val %= 100;
			else width = 4;
			break;
		case 'H':
			val = tm.tm_hour;
			break;
		case 'I':
			val = tm.tm_hour;
			if (!val) val = 12;
			else if (val > 12) val -= 12;
			break;
		case 'j':
			val = tm.tm_yday + 1;
			width = 3;
			break;
		case 'm':
			val = tm.tm_mon + 1;
			break;
		case 'M':
			val = tm.tm_min;
			break;
		case 'n':
			return '\n';
		case 'p':
			return tm.tm_hour >= 12 ? 'PM' : 'AM';
		case 'r':
			return recu(T_FMT_AMPM, tm);
		case 'R':
			return recu('%H:%M', tm);
		case 's':
			val = tm_to_secs(tm) - tm.tm_gmtoff;
			width = 1;
			break;
		case 'S':
			val = tm.tm_sec;
			break;
		case 't':
			return '\t';
		case 'T':
			return recu('%H:%M:%S', tm);
		case 'u':
			val = tm.tm_wday ? tm.tm_wday : 7;
			width = 1;
			break;
		case 'U':
			val = Math.floor(u32(tm.tm_yday + 7 - tm.tm_wday) / 7);
			break;
		case 'W':
			val = Math.floor(u32(tm.tm_yday + 7 - u32(tm.tm_wday + 6) % 7) / 7);
			break;
		case 'V':
			val = week_num(tm);
			break;
		case 'w':
			val = tm.tm_wday;
			width = 1;
			break;
		case 'x':
			return recu(D_FMT, tm);
		case 'X':
			return recu(T_FMT, tm);
		case 'y':
			val = (tm.tm_year + 1900) % 100;
			if (val < 0) val = -val;
			break;
		case 'Y':
			val = tm.tm_year + 1900;
			if (val >= 10000) return '+' + val;
			width = 4;
			break;
		case 'z': {
			if (tm.tm_isdst < 0) return '';
			const g = tm.tm_gmtoff;
			const v = Math.trunc(g / 3600) * 100 + Math.trunc((g % 3600) / 60);
			return (v < 0 ? '-' : '+') + String(Math.abs(v)).padStart(4, '0');
		}
		case 'Z':
			if (tm.tm_isdst < 0) return '';
			item = tm.tm_zone;
			return item;
		case '%':
			return '%';
		default:
			return null;
	}
	switch (padc || def_pad) {
		case '-':
			return String(val);
		case '_':
			return pad(val, width, ' ');
		default:
			return pad(val, width, '0');
	}
}

// the buffer of __strftime_fmt_1 holds 100 bytes
function recu(fmt: string, tm: Tm): string | null {
	const r = strftime(100, fmt, tm);
	return r.len ? r.s : null;
}

const isdigit = (c: string | undefined): boolean => c !== undefined && c >= '0' && c <= '9';

// strftime (): S as C leaves it in the N-byte buffer, LEN the return value
export function strftime(n: number, f: string, tm: Tm): { s: string; len: number } {
	let s = '';
	let i = 0;
	while (s.length < n) {
		if (i >= f.length || f[i] === '\0') return { s, len: s.length };
		// Emscripten: a trailing % is output, not an error
		if (f[i] !== '%' || i + 1 >= f.length || f[i + 1] === '\0') {
			s += f[i++];
			continue;
		}
		i++;
		let padc = '';
		if (f[i] === '-' || f[i] === '_' || f[i] === '0') padc = f[i++];
		const plus = f[i] === '+';
		if (plus) i++;
		let width = 0;
		let p = i;
		if (isdigit(f[i])) {
			while (isdigit(f[p])) p++;
			width = Number(f.slice(i, p));
		}
		if (f[p] === 'C' || f[p] === 'F' || f[p] === 'G' || f[p] === 'Y') {
			if (!width && p !== i) width = 1;
		} else {
			width = 0;
		}
		const conv = f[p];
		i = p;
		if (f[i] === 'E' || f[i] === 'O') i++;
		let t = fmt1(f[i] ?? '\0', tm, padc);
		if (t === null) break;
		if (width) {
			if (t[0] === '+' || t[0] === '-') t = t.slice(1);
			while (t[0] === '0' && isdigit(t[1])) t = t.slice(1);
			const k = t.length;
			if (width < k) width = k;
			let d = 0;
			while (isdigit(t[d])) d++;
			if (tm.tm_year < -1900) {
				s += '-';
				width--;
			} else if (plus && d + (width - k) >= (conv === 'C' ? 3 : 5)) {
				s += '+';
				width--;
			}
			for (; width > k && s.length < n; width--) s += '0';
		}
		s += t.slice(0, Math.max(0, n - s.length));
		i++;
	}
	if (n) s = s.slice(0, n - 1);
	return { s, len: 0 };
}

// mktime (): Emscripten's mktime.c over the glue's _mktime_js (the host's
// Date; years 0 to 99 become 1900 to 1999 there). TM is normalized in
// place except tm_gmtoff and tm_zone; -1 also for a time that is -1.
export function mktime(tm: Tm): number {
	tzset();
	const date = new Date(tm.tm_year + 1900, tm.tm_mon, tm.tm_mday, tm.tm_hour, tm.tm_min, tm.tm_sec, 0);
	if (isNaN(date.getTime())) return -1;
	// tm_isdst picks the offset of an ambiguous hour; -1 takes Date's guess
	let dst = tm.tm_isdst;
	const guessedOffset = date.getTimezoneOffset();
	const start = new Date(date.getFullYear(), 0, 1);
	const summerOffset = new Date(date.getFullYear(), 6, 1).getTimezoneOffset();
	const winterOffset = start.getTimezoneOffset();
	const dstOffset = Math.min(winterOffset, summerOffset);
	if (dst < 0) {
		dst = Number(summerOffset != winterOffset && dstOffset == guessedOffset);
	} else if ((dst > 0) != (dstOffset == guessedOffset)) {
		const nonDstOffset = Math.max(winterOffset, summerOffset);
		const trueOffset = dst > 0 ? dstOffset : nonDstOffset;
		date.setTime(date.getTime() + (trueOffset - guessedOffset) * 6e4);
		if (isNaN(date.getTime())) return -1;
	}
	tm.tm_isdst = dst;
	tm.tm_wday = date.getDay();
	tm.tm_yday = ydayFromDate(date) | 0;
	tm.tm_sec = date.getSeconds();
	tm.tm_min = date.getMinutes();
	tm.tm_hour = date.getHours();
	tm.tm_mday = date.getDate();
	tm.tm_mon = date.getMonth();
	tm.tm_year = date.getFullYear() - 1900;
	return date.getTime() / 1e3;
}

const MONTH_DAYS_LEAP = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const MONTH_DAYS_REGULAR = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function addDays(date: Date, days: number): Date {
	const newDate = new Date(date.getTime());
	while (days > 0) {
		const leap = isLeapYear(newDate.getFullYear());
		const currentMonth = newDate.getMonth();
		const daysInCurrentMonth = (leap ? MONTH_DAYS_LEAP : MONTH_DAYS_REGULAR)[currentMonth];
		if (days > daysInCurrentMonth - newDate.getDate()) {
			days -= daysInCurrentMonth - newDate.getDate() + 1;
			newDate.setDate(1);
			if (currentMonth < 11) {
				newDate.setMonth(currentMonth + 1);
			} else {
				newDate.setMonth(0);
				newDate.setFullYear(newDate.getFullYear() + 1);
			}
		} else {
			newDate.setDate(newDate.getDate() + days);
			return newDate;
		}
	}
	return newDate;
}

function arraySum(array: number[], index: number): number {
	let sum = 0;
	for (let i = 0; i <= index; sum += array[i++]) {}
	return sum;
}

// strptime (): the glue's JS _strptime (Emscripten library, MIT), on the
// UTF8ToString () of BUF and FORMAT. The C pointer it returns is the end
// of the match: here its byte offset into BUF, or null. FORMAT becomes
// one anchored, case-insensitive RegExp; a field it does not set comes
// from TM, clamped (a year before 1970 becomes 1970).
export function strptime(buf: string, format: string, tm: Tm): number | null {
	let pattern = jsOf(format);
	const SPECIAL_CHARS = '\\!@#$^&*()+=-[]/{}|:<>?,.';
	for (let i = 0, ii = SPECIAL_CHARS.length; i < ii; ++i) {
		pattern = pattern.replace(new RegExp('\\' + SPECIAL_CHARS[i], 'g'), '\\' + SPECIAL_CHARS[i]);
	}
	const EQUIVALENT_MATCHERS: Record<string, string> = {
		'A': '%a', 'B': '%b', 'c': '%a %b %d %H:%M:%S %Y', 'D': '%m\\/%d\\/%y', 'e': '%d', 'F': '%Y-%m-%d', 'h': '%b',
		'R': '%H\\:%M', 'r': '%I\\:%M\\:%S\\s%p', 'T': '%H\\:%M\\:%S', 'x': '%m\\/%d\\/(?:%y|%Y)', 'X': '%H\\:%M\\:%S',
	};
	const DATE_PATTERNS: Record<string, string> = {
		'a': '(?:Sun(?:day)?)|(?:Mon(?:day)?)|(?:Tue(?:sday)?)|(?:Wed(?:nesday)?)|(?:Thu(?:rsday)?)|(?:Fri(?:day)?)|(?:Sat(?:urday)?)',
		'b': '(?:Jan(?:uary)?)|(?:Feb(?:ruary)?)|(?:Mar(?:ch)?)|(?:Apr(?:il)?)|May|(?:Jun(?:e)?)|(?:Jul(?:y)?)|(?:Aug(?:ust)?)|(?:Sep(?:tember)?)|(?:Oct(?:ober)?)|(?:Nov(?:ember)?)|(?:Dec(?:ember)?)',
		'C': '\\d\\d',
		'd': '0[1-9]|[1-9](?!\\d)|1\\d|2\\d|30|31',
		'H': '\\d(?!\\d)|[0,1]\\d|20|21|22|23',
		'I': '\\d(?!\\d)|0\\d|10|11|12',
		'j': '00[1-9]|0?[1-9](?!\\d)|0?[1-9]\\d(?!\\d)|[1,2]\\d\\d|3[0-6]\\d',
		'm': '0[1-9]|[1-9](?!\\d)|10|11|12',
		'M': '0\\d|\\d(?!\\d)|[1-5]\\d',
		'n': ' ',
		'p': 'AM|am|PM|pm|A\\.M\\.|a\\.m\\.|P\\.M\\.|p\\.m\\.',
		'S': '0\\d|\\d(?!\\d)|[1-5]\\d|60',
		'U': '0\\d|\\d(?!\\d)|[1-4]\\d|50|51|52|53',
		'W': '0\\d|\\d(?!\\d)|[1-4]\\d|50|51|52|53',
		'w': '[0-6]',
		'y': '\\d\\d',
		'Y': '\\d\\d\\d\\d',
		't': ' ',
		'z': 'Z|(?:[\\+\\-]\\d\\d:?(?:\\d\\d)?)',
	};
	const MONTH_NUMBERS: Record<string, number> = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
	const DAY_NUMBERS_SUN_FIRST: Record<string, number> = { SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6 };
	const DAY_NUMBERS_MON_FIRST: Record<string, number> = { MON: 0, TUE: 1, WED: 2, THU: 3, FRI: 4, SAT: 5, SUN: 6 };
	const capture: string[] = [];
	const pattern_out = pattern.replace(/%(.)/g, (m, c) => EQUIVALENT_MATCHERS[c] || m).replace(/%(.)/g, (_, c) => {
		const pat = DATE_PATTERNS[c];
		if (pat) {
			capture.push(c);
			return `(${pat})`;
		}
		return c;
	}).replace(/\s+/g, '\\s*');
	const input = jsOf(buf);
	const matches = new RegExp('^' + pattern_out, 'i').exec(input);
	const fixup = (value: number, min: number, max: number): number =>
		typeof value !== 'number' || isNaN(value) ? min : value >= min ? (value <= max ? value : max) : min;
	if (!matches) return null;
	const date = {
		year: fixup(tm.tm_year + 1900, 1970, 9999),
		month: fixup(tm.tm_mon, 0, 11),
		day: fixup(tm.tm_mday, 1, 31),
		hour: fixup(tm.tm_hour, 0, 23),
		min: fixup(tm.tm_min, 0, 59),
		sec: fixup(tm.tm_sec, 0, 59),
		gmtoff: 0,
	};
	let value: string | undefined;
	const getMatch = (symbol: string): string | undefined => {
		const pos = capture.indexOf(symbol);
		if (pos >= 0) return matches[pos + 1];
		return undefined;
	};
	if ((value = getMatch('S'))) date.sec = Number(value);
	if ((value = getMatch('M'))) date.min = Number(value);
	if ((value = getMatch('H'))) {
		date.hour = Number(value);
	} else if ((value = getMatch('I'))) {
		let hour = Number(value);
		if ((value = getMatch('p'))) hour += value.toUpperCase()[0] === 'P' ? 12 : 0;
		date.hour = hour;
	}
	if ((value = getMatch('Y'))) {
		date.year = Number(value);
	} else if ((value = getMatch('y'))) {
		let year = Number(value);
		if ((value = getMatch('C'))) year += Number(value) * 100;
		else year += year < 69 ? 2e3 : 1900;
		date.year = year;
	}
	if ((value = getMatch('m'))) {
		date.month = Number(value) - 1;
	} else if ((value = getMatch('b'))) {
		date.month = MONTH_NUMBERS[value.substring(0, 3).toUpperCase()] || 0;
	}
	if ((value = getMatch('d'))) {
		date.day = Number(value);
	} else if ((value = getMatch('j'))) {
		const day = Number(value);
		const leapYear = isLeapYear(date.year);
		for (let month = 0; month < 12; ++month) {
			const daysUntilMonth = arraySum(leapYear ? MONTH_DAYS_LEAP : MONTH_DAYS_REGULAR, month - 1);
			if (day <= daysUntilMonth + (leapYear ? MONTH_DAYS_LEAP : MONTH_DAYS_REGULAR)[month]) date.day = day - daysUntilMonth;
		}
	} else if ((value = getMatch('a'))) {
		const weekDay = value.substring(0, 3).toUpperCase();
		if ((value = getMatch('U'))) {
			const weekDayNumber = DAY_NUMBERS_SUN_FIRST[weekDay];
			const weekNumber = Number(value);
			const janFirst = new Date(date.year, 0, 1);
			let endDate;
			if (janFirst.getDay() === 0) endDate = addDays(janFirst, weekDayNumber + 7 * (weekNumber - 1));
			else endDate = addDays(janFirst, 7 - janFirst.getDay() + weekDayNumber + 7 * (weekNumber - 1));
			date.day = endDate.getDate();
			date.month = endDate.getMonth();
		} else if ((value = getMatch('W'))) {
			const weekDayNumber = DAY_NUMBERS_MON_FIRST[weekDay];
			const weekNumber = Number(value);
			const janFirst = new Date(date.year, 0, 1);
			let endDate;
			if (janFirst.getDay() === 1) endDate = addDays(janFirst, weekDayNumber + 7 * (weekNumber - 1));
			else endDate = addDays(janFirst, 7 - janFirst.getDay() + 1 + weekDayNumber + 7 * (weekNumber - 1));
			date.day = endDate.getDate();
			date.month = endDate.getMonth();
		}
	}
	if ((value = getMatch('z'))) {
		if (value.toLowerCase() === 'z') {
			date.gmtoff = 0;
		} else {
			const match = value.match(/^((?:\-|\+)\d\d):?(\d\d)?/)!;
			date.gmtoff = (match[1] as unknown as number) * 3600;
			if (match[2]) date.gmtoff += date.gmtoff > 0 ? (match[2] as unknown as number) * 60 : -(match[2] as unknown as number) * 60;
		}
	}
	const fullDate = new Date(date.year, date.month, date.day, date.hour, date.min, date.sec, 0);
	// the HEAP32 stores: int32 fields
	tm.tm_sec = fullDate.getSeconds() | 0;
	tm.tm_min = fullDate.getMinutes() | 0;
	tm.tm_hour = fullDate.getHours() | 0;
	tm.tm_mday = fullDate.getDate() | 0;
	tm.tm_mon = fullDate.getMonth() | 0;
	tm.tm_year = (fullDate.getFullYear() - 1900) | 0;
	tm.tm_wday = fullDate.getDay() | 0;
	tm.tm_yday = (arraySum(isLeapYear(fullDate.getFullYear()) ? MONTH_DAYS_LEAP : MONTH_DAYS_REGULAR, fullDate.getMonth() - 1) + fullDate.getDate() - 1) | 0;
	tm.tm_isdst = 0;
	tm.tm_gmtoff = date.gmtoff | 0;
	return bytesOf(cOf(matches[0])).length;
}

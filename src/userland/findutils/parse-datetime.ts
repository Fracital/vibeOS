// GNU findutils 4.10.0, gl/lib/parse-datetime.y (GPL-3.0-or-later): the
// gnulib grammar and lexer behind find -newerXt and date -d, with the
// pieces of gl/lib/mktime.c and gl/lib/time_rz.c it depends on and the
// glibc 2.41 TZ string rules (time/tzset.c, time/tzfile.c, LGPL-2.1-or-later)
// that decide what localtime and mktime return.
// Copyright (C) 1999-2024 Free Software Foundation, Inc.
// Originally written by Steven M. Bellovin, overhauled by Rich $alz and Jim
// Berets, later modified by Paul Eggert and Assaf Gordon.
//
// The parser runs the LALR tables Bison 3.8.2 generated for the shipped
// parse-datetime.c, so the 31 shift/reduce resolutions, default reductions
// and the 20-state stack limit are the ones GNU find uses. Integers the C
// code keeps in intmax_t or time_t are BigInt here, so every ckd_* overflow
// check that decides between success and failure is exact.

import type { Bytes, Timespec, Tm } from './system';

// A time zone as gnulib's timezone_t sees it: localtime_rz and mktime_z.
// localtime throws a RangeError where glibc fails with EOVERFLOW (the year
// does not fit an int). mktime follows mktime_z: on success it overwrites
// every field of tm with the normalized value and returns the time; on
// failure it leaves tm alone and returns null.
export interface TimeZone {
	localtime(sec: number): Tm;
	mktime(tm: Tm): number | null;
	name?: string;
}

// int64_t and int bounds for the ckd_* checks.
const INT64_MAX = 9223372036854775807n;
const INT64_MIN = -9223372036854775808n;
const INT_MAX = 2147483647;
const INT_MIN = -2147483648;
const fitsI64 = (v: bigint) => INT64_MIN <= v && v <= INT64_MAX;
const fitsI32 = (v: bigint) => -2147483648n <= v && v <= 2147483647n;

const BILLION = 1000000000;

// Token kinds, numbered as in the generated parser.
const tAGO = 258;
const tDST = 259;
const tYEAR_UNIT = 260;
const tMONTH_UNIT = 261;
const tHOUR_UNIT = 262;
const tMINUTE_UNIT = 263;
const tSEC_UNIT = 264;
const tDAY_UNIT = 265;
const tDAY_SHIFT = 266;
const tDAY = 267;
const tDAYZONE = 268;
const tLOCAL_ZONE = 269;
const tMERIDIAN = 270;
const tMONTH = 271;
const tORDINAL = 272;
const tZONE = 273;
const tSNUMBER = 274;
const tUNUMBER = 275;
const tSDECIMAL_NUMBER = 276;
const tUDECIMAL_NUMBER = 277;

const MERam = 0;
const MERpm = 1;
const MER24 = 2;

const HOUR = (x: number) => 60 * 60 * x;

interface TextInt { negative: boolean; value: bigint; digits: number }
interface Ts { sec: bigint; nsec: number }
interface Rel { year: bigint; month: bigint; day: bigint; hour: bigint; minutes: bigint; seconds: bigint; ns: number }
type Sem = bigint | TextInt | Ts | Rel | null;

const rel0 = (): Rel => ({ year: 0n, month: 0n, day: 0n, hour: 0n, minutes: 0n, seconds: 0n, ns: 0 });

interface Entry { name: string; type: number; value: number }

interface Parser {
	input: Bytes;
	pos: number;
	lval: Sem;
	dayOrdinal: bigint;
	dayNumber: number;
	localIsdst: number;
	timeZone: number;
	meridian: number;
	year: TextInt;
	month: bigint;
	day: bigint;
	hour: bigint;
	minutes: bigint;
	seconds: Ts;
	rel: Rel;
	timespecSeen: boolean;
	relsSeen: boolean;
	datesSeen: number;
	daysSeen: number;
	JZonesSeen: number;
	localZonesSeen: number;
	dstsSeen: number;
	timesSeen: number;
	zonesSeen: number;
	yearSeen: boolean;
	localTimeZoneTable: Entry[];
}

const e = (name: string, type: number, value: number): Entry => ({ name, type, value });

const meridianTable = [e('AM', tMERIDIAN, MERam), e('A.M.', tMERIDIAN, MERam), e('PM', tMERIDIAN, MERpm), e('P.M.', tMERIDIAN, MERpm)];
const dstEntry = e('DST', tDST, 0);
const monthAndDayTable = [
	e('JANUARY', tMONTH, 1), e('FEBRUARY', tMONTH, 2), e('MARCH', tMONTH, 3), e('APRIL', tMONTH, 4),
	e('MAY', tMONTH, 5), e('JUNE', tMONTH, 6), e('JULY', tMONTH, 7), e('AUGUST', tMONTH, 8),
	e('SEPTEMBER', tMONTH, 9), e('SEPT', tMONTH, 9), e('OCTOBER', tMONTH, 10), e('NOVEMBER', tMONTH, 11),
	e('DECEMBER', tMONTH, 12), e('SUNDAY', tDAY, 0), e('MONDAY', tDAY, 1), e('TUESDAY', tDAY, 2),
	e('TUES', tDAY, 2), e('WEDNESDAY', tDAY, 3), e('WEDNES', tDAY, 3), e('THURSDAY', tDAY, 4),
	e('THUR', tDAY, 4), e('THURS', tDAY, 4), e('FRIDAY', tDAY, 5), e('SATURDAY', tDAY, 6),
];
const timeUnitsTable = [
	e('YEAR', tYEAR_UNIT, 1), e('MONTH', tMONTH_UNIT, 1), e('FORTNIGHT', tDAY_UNIT, 14), e('WEEK', tDAY_UNIT, 7),
	e('DAY', tDAY_UNIT, 1), e('HOUR', tHOUR_UNIT, 1), e('MINUTE', tMINUTE_UNIT, 1), e('MIN', tMINUTE_UNIT, 1),
	e('SECOND', tSEC_UNIT, 1), e('SEC', tSEC_UNIT, 1),
];
// SECOND is not an ordinal here, as upstream: it would clash with the unit.
const relativeTimeTable = [
	e('TOMORROW', tDAY_SHIFT, 1), e('YESTERDAY', tDAY_SHIFT, -1), e('TODAY', tDAY_SHIFT, 0), e('NOW', tDAY_SHIFT, 0),
	e('LAST', tORDINAL, -1), e('THIS', tORDINAL, 0), e('NEXT', tORDINAL, 1), e('FIRST', tORDINAL, 1),
	e('THIRD', tORDINAL, 3), e('FOURTH', tORDINAL, 4), e('FIFTH', tORDINAL, 5), e('SIXTH', tORDINAL, 6),
	e('SEVENTH', tORDINAL, 7), e('EIGHTH', tORDINAL, 8), e('NINTH', tORDINAL, 9), e('TENTH', tORDINAL, 10),
	e('ELEVENTH', tORDINAL, 11), e('TWELFTH', tORDINAL, 12), e('AGO', tAGO, -1), e('HENCE', tAGO, 1),
];
const universalTimeZoneTable = [e('GMT', tZONE, HOUR(0)), e('UT', tZONE, HOUR(0)), e('UTC', tZONE, HOUR(0))];
const timeZoneTable = [
	e('WET', tZONE, HOUR(0)), e('WEST', tDAYZONE, HOUR(0)), e('BST', tDAYZONE, HOUR(0)),
	e('ART', tZONE, -HOUR(3)), e('BRT', tZONE, -HOUR(3)), e('BRST', tDAYZONE, -HOUR(3)),
	e('NST', tZONE, -(HOUR(3) + 30 * 60)), e('NDT', tDAYZONE, -(HOUR(3) + 30 * 60)),
	e('AST', tZONE, -HOUR(4)), e('ADT', tDAYZONE, -HOUR(4)), e('CLT', tZONE, -HOUR(4)), e('CLST', tDAYZONE, -HOUR(4)),
	e('EST', tZONE, -HOUR(5)), e('EDT', tDAYZONE, -HOUR(5)), e('CST', tZONE, -HOUR(6)), e('CDT', tDAYZONE, -HOUR(6)),
	e('MST', tZONE, -HOUR(7)), e('MDT', tDAYZONE, -HOUR(7)), e('PST', tZONE, -HOUR(8)), e('PDT', tDAYZONE, -HOUR(8)),
	e('AKST', tZONE, -HOUR(9)), e('AKDT', tDAYZONE, -HOUR(9)), e('HST', tZONE, -HOUR(10)), e('HAST', tZONE, -HOUR(10)),
	e('HADT', tDAYZONE, -HOUR(10)), e('SST', tZONE, -HOUR(12)), e('WAT', tZONE, HOUR(1)), e('CET', tZONE, HOUR(1)),
	e('CEST', tDAYZONE, HOUR(1)), e('MET', tZONE, HOUR(1)), e('MEZ', tZONE, HOUR(1)), e('MEST', tDAYZONE, HOUR(1)),
	e('MESZ', tDAYZONE, HOUR(1)), e('EET', tZONE, HOUR(2)), e('EEST', tDAYZONE, HOUR(2)), e('CAT', tZONE, HOUR(2)),
	e('SAST', tZONE, HOUR(2)), e('EAT', tZONE, HOUR(3)), e('MSK', tZONE, HOUR(3)), e('MSD', tDAYZONE, HOUR(3)),
	e('IST', tZONE, HOUR(5) + 30 * 60), e('SGT', tZONE, HOUR(8)), e('KST', tZONE, HOUR(9)), e('JST', tZONE, HOUR(9)),
	e('GST', tZONE, HOUR(10)), e('NZST', tZONE, HOUR(12)), e('NZDT', tDAYZONE, HOUR(12)),
];
// 'J' is local time and 'T' doubles as the ISO 8601 separator, so both are
// their own tokens rather than zones.
const militaryTable = [
	e('A', tZONE, HOUR(1)), e('B', tZONE, HOUR(2)), e('C', tZONE, HOUR(3)), e('D', tZONE, HOUR(4)),
	e('E', tZONE, HOUR(5)), e('F', tZONE, HOUR(6)), e('G', tZONE, HOUR(7)), e('H', tZONE, HOUR(8)),
	e('I', tZONE, HOUR(9)), e('J', 74, 0), e('K', tZONE, HOUR(10)), e('L', tZONE, HOUR(11)),
	e('M', tZONE, HOUR(12)), e('N', tZONE, -HOUR(1)), e('O', tZONE, -HOUR(2)), e('P', tZONE, -HOUR(3)),
	e('Q', tZONE, -HOUR(4)), e('R', tZONE, -HOUR(5)), e('S', tZONE, -HOUR(6)), e('T', 84, 0),
	e('U', tZONE, -HOUR(8)), e('V', tZONE, -HOUR(9)), e('W', tZONE, -HOUR(10)), e('X', tZONE, -HOUR(11)),
	e('Y', tZONE, -HOUR(12)), e('Z', tZONE, HOUR(0)),
];

// Bison 3.8.2 tables from the parse-datetime.c shipped in findutils-4.10.0.
const YYFINAL = 12;
const YYLAST = 114;
const YYNTOKENS = 29;
const YYPACT_NINF = -91;
const YYMAXDEPTH = 20;
const yypact = [-14,7,39,-91,37,-91,-91,-91,-91,-91,-91,-91,-91,-91,-91,-91,-91,-91,-91,-91,14,-91,64,47,67,6,82,-4,74,75,-91,76,-91,-91,-91,-91,-91,-91,-91,-91,-91,69,-91,93,-91,-91,-91,-91,-91,-91,79,72,-91,-91,-91,-91,-91,-91,-91,-91,26,-91,-91,-91,-91,-91,-91,-91,-91,-91,-91,-91,-91,-91,-91,-91,62,11,80,81,-91,-91,-91,-91,-91,83,-91,-91,84,85,-91,-91,-91,-91,-91,45,86,-12,-91,-91,-91,-91,87,18,-91,-91,88,89,78,-91,59,-91,-91,18,91];
const yydefact = [5,0,0,2,3,86,88,85,87,4,83,84,1,57,60,66,69,74,63,82,38,36,29,0,0,31,0,89,0,0,10,32,6,7,17,8,22,9,11,13,12,50,14,53,75,54,15,16,39,30,0,46,55,58,64,67,70,61,40,37,91,33,76,77,79,80,81,78,56,59,65,68,71,62,41,19,48,91,0,0,23,90,72,73,34,0,52,45,0,0,35,44,49,51,28,26,42,0,18,47,92,20,91,0,24,27,0,0,26,43,26,21,25,0,26];
const yypgoto = [-91,-91,-91,-91,-91,-91,-91,-91,17,-28,-27,-91,-91,-91,-91,-91,-91,-91,38,-91,-91,-91,-90,-91,-91,46];
const yydefgoto = [0,2,3,4,32,33,34,35,36,104,105,37,38,39,40,41,42,43,44,45,9,10,11,46,47,94];
const yytable = [80,68,69,70,71,72,73,102,74,1,59,75,76,108,107,77,62,63,64,65,66,67,78,114,79,60,5,6,7,8,93,62,63,64,65,66,67,89,6,12,8,48,13,14,15,16,17,18,19,20,21,22,89,23,24,25,26,27,28,29,101,30,31,61,102,81,50,51,49,84,80,103,52,53,54,55,56,57,102,58,112,91,92,82,83,113,112,62,63,64,65,66,67,111,85,26,86,102,87,88,95,96,98,97,99,100,90,0,109,110,102,0,0,89,106];
const yycheck = [27,5,6,7,8,9,10,19,12,23,4,15,16,103,26,19,5,6,7,8,9,10,26,113,28,19,19,20,21,22,19,5,6,7,8,9,10,26,20,0,22,27,5,6,7,8,9,10,11,12,13,14,26,16,17,18,19,20,21,22,15,24,25,25,19,27,19,20,4,31,97,26,5,6,7,8,9,10,19,12,108,19,20,9,9,26,114,5,6,7,8,9,10,15,25,19,3,19,19,27,20,20,85,20,20,20,60,-1,20,20,19,-1,-1,26,28];
const yyr1 = [0,29,30,30,31,32,32,33,33,33,33,33,33,33,33,33,33,34,35,36,36,36,36,37,37,37,38,38,39,40,40,41,41,41,41,41,41,41,42,42,42,42,43,43,43,43,43,43,43,43,43,44,45,45,45,46,46,46,46,46,46,46,46,46,46,46,46,46,46,46,46,46,46,46,46,46,47,47,47,47,47,47,48,49,49,50,50,51,51,52,53,54,54];
const yyr2 = [0,2,1,1,2,0,2,1,1,1,1,1,1,1,1,1,1,1,3,2,4,6,1,2,4,6,0,1,2,1,2,1,1,2,2,3,1,2,1,2,2,2,3,5,3,3,2,4,2,3,1,3,2,1,1,2,2,1,2,2,1,2,2,1,2,2,1,2,2,1,2,2,2,2,1,1,2,2,2,2,2,2,1,1,1,1,1,1,1,1,2,0,2];

// YYTRANSLATE: '@' 'J' 'T' ':' ',' '/' and the named tokens; everything
// else, including the '?' yylex returns for garbage, is "invalid token".
const yytranslate = (c: number): number => {
	if (c === 0) return 0;
	if (258 <= c && c <= 277) return c - 255;
	switch (c) {
		case 64: return 23;
		case 74: return 24;
		case 84: return 25;
		case 58: return 26;
		case 44: return 27;
		case 47: return 28;
		case 256: return 1;
		default: return 2;
	}
};

const isspace = (c: number) => c === 32 || (9 <= c && c <= 13);
const isdigit = (c: number) => 48 <= c && c <= 57;
const isalpha = (c: number) => (65 <= c && c <= 90) || (97 <= c && c <= 122);
const toupper = (s: string) => s.replace(/[a-z]+/g, (m) => m.toUpperCase());

// Reading past the end yields the C string terminator.
const at = (s: string, i: number) => (i < s.length ? s.charCodeAt(i) : 0);
const ch = (pc: Parser, i: number) => at(pc.input, i);

function digitsToDateTime(pc: Parser, t: TextInt): void {
	if (pc.datesSeen && !pc.year.digits && !pc.relsSeen && (pc.timesSeen || 2 < t.digits)) {
		pc.yearSeen = true;
		pc.year = t;
		return;
	}
	if (4 < t.digits) {
		pc.datesSeen++;
		pc.day = t.value % 100n;
		pc.month = (t.value / 100n) % 100n;
		pc.year = { negative: pc.year.negative, value: t.value / 10000n, digits: t.digits - 4 };
		return;
	}
	pc.timesSeen++;
	if (t.digits <= 2) {
		pc.hour = t.value;
		pc.minutes = 0n;
	} else {
		pc.hour = t.value / 100n;
		pc.minutes = t.value % 100n;
	}
	pc.seconds = { sec: 0n, nsec: 0 };
	pc.meridian = MER24;
}

// apply_relative_time: rel.ns is an int and the rest intmax_t; any
// overflow aborts the parse.
function applyRelativeTime(pc: Parser, r: Rel, factor: number): boolean {
	const f = factor < 0 ? -1n : 1n;
	const ns = pc.rel.ns + (factor < 0 ? -r.ns : r.ns);
	const out: Rel = {
		ns,
		seconds: pc.rel.seconds + f * r.seconds,
		minutes: pc.rel.minutes + f * r.minutes,
		hour: pc.rel.hour + f * r.hour,
		day: pc.rel.day + f * r.day,
		month: pc.rel.month + f * r.month,
		year: pc.rel.year + f * r.year,
	};
	if (ns < INT_MIN || INT_MAX < ns) return false;
	if (!fitsI64(out.seconds) || !fitsI64(out.minutes) || !fitsI64(out.hour) || !fitsI64(out.day) || !fitsI64(out.month) || !fitsI64(out.year)) return false;
	pc.rel = out;
	pc.relsSeen = true;
	return true;
}

function setHhmmss(pc: Parser, hour: bigint, minutes: bigint, sec: bigint, nsec: number): void {
	pc.hour = hour;
	pc.minutes = minutes;
	pc.seconds = { sec, nsec };
}

function timeZoneHhmm(pc: Parser, s: TextInt, mm: bigint): boolean {
	let value = s.value;
	if (s.digits <= 2 && mm < 0n) value *= 100n;
	let nMinutes: bigint;
	if (mm < 0n) {
		nMinutes = (value / 100n) * 60n + (value % 100n);
	} else {
		nMinutes = value * 60n;
		if (!fitsI64(nMinutes)) return false;
		nMinutes = s.negative ? nMinutes - mm : nMinutes + mm;
		if (!fitsI64(nMinutes)) return false;
	}
	if (!(-24n * 60n <= nMinutes && nMinutes <= 24n * 60n)) return false;
	pc.timeZone = Number(nMinutes) * 60;
	return true;
}

function toHour(hours: bigint, meridian: number): number {
	const h = hours;
	if (meridian === MERam) return 0n < h && h < 12n ? Number(h) : h === 12n ? 0 : -1;
	if (meridian === MERpm) return 0n < h && h < 12n ? Number(h) + 12 : h === 12n ? 12 : -1;
	return 0n <= h && h < 24n ? Number(h) : -1;
}

// to_tm_year: two-digit years 00-68 are 2000-2068 and 69-99 are 1969-1999
// (XPG4). A negative year maps to -1900 - year, as upstream.
function toTmYear(t: TextInt): number | null {
	let year = t.value;
	if (0n <= year && t.digits === 2) year += year < 69n ? 2000n : 1900n;
	const r = year < 0n ? -1900n - year : year - 1900n;
	return fitsI32(r) ? Number(r) : null;
}

function lookupZone(pc: Parser, name: string): Entry | null {
	for (const tp of universalTimeZoneTable) if (tp.name === name) return tp;
	// Local abbreviations go first: they are more likely to be right.
	for (const tp of pc.localTimeZoneTable) if (tp.name === name) return tp;
	for (const tp of timeZoneTable) if (tp.name === name) return tp;
	return null;
}

function lookupWord(pc: Parser, raw: string): Entry | null {
	const word = toupper(raw);
	for (const tp of meridianTable) if (tp.name === word) return tp;

	const wordlen = word.length;
	const abbrev = wordlen === 3 || (wordlen === 4 && word[3] === '.');
	for (const tp of monthAndDayTable) {
		if (abbrev ? word.slice(0, 3) === tp.name.slice(0, 3) : word === tp.name) return tp;
	}

	let tp = lookupZone(pc, word);
	if (tp) return tp;
	if (word === dstEntry.name) return dstEntry;
	for (const u of timeUnitsTable) if (u.name === word) return u;

	// Plural units ("DAYS"), keeping "THIS" for the relative table.
	if (word[wordlen - 1] === 'S') {
		const single = word.slice(0, -1);
		for (const u of timeUnitsTable) if (u.name === single) return u;
	}
	for (const r of relativeTimeTable) if (r.name === word) return r;

	if (wordlen === 1) for (const m of militaryTable) if (word[0] === m.name) return m;

	// "E.S.T." style abbreviations.
	if (word.includes('.')) {
		tp = lookupZone(pc, word.replace(/\./g, ''));
		if (tp) return tp;
	}
	return null;
}

// yylex. Returns a token kind or a character code and leaves the semantic
// value in pc.lval.
function yylex(pc: Parser): number {
	for (;;) {
		let c = ch(pc, pc.pos);
		while (isspace(c)) c = ch(pc, ++pc.pos);

		if (isdigit(c) || c === 45 || c === 43) {
			let p = pc.pos;
			let sign: number;
			if (c === 45 || c === 43) {
				sign = c === 45 ? -1 : 1;
				do {
					pc.pos = ++p;
					c = ch(pc, p);
				} while (isspace(c));
				// A sign with no digits after it is dropped.
				if (!isdigit(c)) continue;
			} else {
				sign = 0;
			}

			let value = 0n;
			do {
				value = value * 10n + BigInt(sign < 0 ? 48 - c : c - 48);
				if (!fitsI64(value)) return 63;
				c = ch(pc, ++p);
			} while (isdigit(c));

			if ((c === 46 || c === 44) && isdigit(ch(pc, p + 1))) {
				let s = value;
				p++;
				let ns = ch(pc, p++) - 48;
				for (let digits = 2; digits <= 9; digits++) {
					ns *= 10;
					if (isdigit(ch(pc, p))) ns += ch(pc, p++) - 48;
				}
				// Excess digits truncate toward -Infinity.
				if (sign < 0) {
					for (; isdigit(ch(pc, p)); p++) {
						if (ch(pc, p) !== 48) {
							ns++;
							break;
						}
					}
				}
				while (isdigit(ch(pc, p))) p++;
				// tv_nsec stays a positive offset even when tv_sec is negative.
				if (sign < 0 && ns) {
					s -= 1n;
					if (!fitsI64(s)) return 63;
					ns = BILLION - ns;
				}
				pc.lval = { sec: s, nsec: ns };
				pc.pos = p;
				return sign ? tSDECIMAL_NUMBER : tUDECIMAL_NUMBER;
			}
			pc.lval = { negative: sign < 0, value, digits: p - pc.pos };
			pc.pos = p;
			return sign ? tSNUMBER : tUNUMBER;
		}

		if (isalpha(c)) {
			// Words longer than 19 bytes are cut to fit upstream's buffer.
			let buff = '';
			do {
				if (buff.length < 19) buff += String.fromCharCode(c);
				c = ch(pc, ++pc.pos);
			} while (isalpha(c) || c === 46);
			const tp = lookupWord(pc, buff);
			if (!tp) return 63;
			pc.lval = BigInt(tp.value);
			return tp.type;
		}

		if (c !== 40) {
			pc.pos++;
			return c;
		}

		// Parenthesized comments nest.
		let count = 0;
		do {
			c = ch(pc, pc.pos++);
			if (c === 0) return 0;
			if (c === 40) count++;
			else if (c === 41) count--;
		} while (count !== 0);
	}
}

// The semantic actions of parse-datetime.y, by rule number. Returns false
// for YYABORT.
function action(pc: Parser, rule: number, v: (k: number) => Sem, out: { val: Sem }): boolean {
	const ti = (k: number) => v(k) as TextInt;
	const iv = (k: number) => v(k) as bigint;
	const ts = (k: number) => v(k) as Ts;
	const rl = (k: number) => v(k) as Rel;
	const relOf = (field: 'year' | 'month' | 'hour' | 'minutes' | 'seconds', n: bigint): Rel => {
		const r = rel0();
		r[field] = n;
		return r;
	};
	const relDay = (n: bigint, unit: bigint): boolean => {
		const d = n * unit;
		if (!fitsI64(d)) return false;
		const r = rel0();
		r.day = d;
		out.val = r;
		return true;
	};
	switch (rule) {
		case 4:
			pc.seconds = ts(2);
			pc.timespecSeen = true;
			return true;
		case 7: pc.timesSeen++; pc.datesSeen++; return true;
		case 8: pc.timesSeen++; return true;
		case 9: pc.localZonesSeen++; return true;
		case 10: pc.JZonesSeen++; return true;
		case 11: pc.zonesSeen++; return true;
		case 12: pc.datesSeen++; return true;
		case 13: pc.daysSeen++; return true;
		case 19:
			setHhmmss(pc, ti(1).value, 0n, 0n, 0);
			pc.meridian = Number(iv(2));
			return true;
		case 20:
			setHhmmss(pc, ti(1).value, ti(3).value, 0n, 0);
			pc.meridian = Number(iv(4));
			return true;
		case 21:
			setHhmmss(pc, ti(1).value, ti(3).value, ts(5).sec, ts(5).nsec);
			pc.meridian = Number(iv(6));
			return true;
		case 23:
			setHhmmss(pc, ti(1).value, 0n, 0n, 0);
			pc.meridian = MER24;
			return true;
		case 24:
			setHhmmss(pc, ti(1).value, ti(3).value, 0n, 0);
			pc.meridian = MER24;
			return true;
		case 25:
			setHhmmss(pc, ti(1).value, ti(3).value, ts(5).sec, ts(5).nsec);
			pc.meridian = MER24;
			return true;
		case 28:
			pc.zonesSeen++;
			return timeZoneHhmm(pc, ti(1), iv(2));
		case 29: pc.localIsdst = Number(iv(1)); return true;
		case 30: pc.localIsdst = 1; pc.dstsSeen++; return true;
		case 31: pc.timeZone = Number(iv(1)); return true;
		case 32: pc.timeZone = -HOUR(7); return true;
		case 33:
			pc.timeZone = Number(iv(1));
			return applyRelativeTime(pc, rl(2), 1);
		case 34:
			pc.timeZone = -HOUR(7);
			return applyRelativeTime(pc, rl(2), 1);
		case 35: {
			if (!timeZoneHhmm(pc, ti(2), iv(3))) return false;
			const z = pc.timeZone + Number(iv(1));
			if (z < INT_MIN || INT_MAX < z) return false;
			pc.timeZone = z;
			return true;
		}
		case 36: pc.timeZone = Number(iv(1)) + 60 * 60; return true;
		case 37: pc.timeZone = Number(iv(1)) + 60 * 60; return true;
		case 38:
		case 39:
			pc.dayOrdinal = 0n;
			pc.dayNumber = Number(iv(1));
			return true;
		case 40:
			pc.dayOrdinal = iv(1);
			pc.dayNumber = Number(iv(2));
			return true;
		case 41:
			pc.dayOrdinal = ti(1).value;
			pc.dayNumber = Number(iv(2));
			return true;
		case 42:
			pc.month = ti(1).value;
			pc.day = ti(3).value;
			return true;
		case 43:
			// YYYY/MM/DD only for legacy machine output such as RCS logs.
			if (4 <= ti(1).digits) {
				pc.year = ti(1);
				pc.month = ti(3).value;
				pc.day = ti(5).value;
			} else {
				pc.month = ti(1).value;
				pc.day = ti(3).value;
				pc.year = ti(5);
			}
			return true;
		case 44: {
			// 17-JUN-1992. The year keeps its old sign flag, as upstream.
			pc.day = ti(1).value;
			pc.month = iv(2);
			const y = 0n - ti(3).value;
			if (!fitsI64(y)) return false;
			pc.year = { negative: pc.year.negative, value: y, digits: ti(3).digits };
			return true;
		}
		case 45: {
			// JUN-17-1992.
			pc.month = iv(1);
			const d = 0n - ti(2).value;
			if (!fitsI64(d)) return false;
			pc.day = d;
			const y = 0n - ti(3).value;
			if (!fitsI64(y)) return false;
			pc.year = { negative: pc.year.negative, value: y, digits: ti(3).digits };
			return true;
		}
		case 46:
			pc.month = iv(1);
			pc.day = ti(2).value;
			return true;
		case 47:
			pc.month = iv(1);
			pc.day = ti(2).value;
			pc.year = ti(4);
			return true;
		case 48:
			pc.day = ti(1).value;
			pc.month = iv(2);
			return true;
		case 49:
			pc.day = ti(1).value;
			pc.month = iv(2);
			pc.year = ti(3);
			return true;
		case 51: {
			pc.year = ti(1);
			const m = 0n - ti(2).value;
			if (!fitsI64(m)) return false;
			pc.month = m;
			const d = 0n - ti(3).value;
			if (!fitsI64(d)) return false;
			pc.day = d;
			return true;
		}
		case 52: return applyRelativeTime(pc, rl(1), Number(iv(2)));
		case 53: return applyRelativeTime(pc, rl(1), 1);
		case 54: return applyRelativeTime(pc, rl(1), 1);
		case 55: out.val = relOf('year', iv(1)); return true;
		case 56: out.val = relOf('year', ti(1).value); return true;
		case 57: out.val = relOf('year', 1n); return true;
		case 58: out.val = relOf('month', iv(1)); return true;
		case 59: out.val = relOf('month', ti(1).value); return true;
		case 60: out.val = relOf('month', 1n); return true;
		case 61: return relDay(iv(1), iv(2));
		case 62: return relDay(ti(1).value, iv(2));
		case 63: return relDay(iv(1), 1n);
		case 64: out.val = relOf('hour', iv(1)); return true;
		case 65: out.val = relOf('hour', ti(1).value); return true;
		case 66: out.val = relOf('hour', 1n); return true;
		case 67: out.val = relOf('minutes', iv(1)); return true;
		case 68: out.val = relOf('minutes', ti(1).value); return true;
		case 69: out.val = relOf('minutes', 1n); return true;
		case 70: out.val = relOf('seconds', iv(1)); return true;
		case 71: out.val = relOf('seconds', ti(1).value); return true;
		case 72:
		case 73: {
			const r = relOf('seconds', ts(1).sec);
			r.ns = ts(1).nsec;
			out.val = r;
			return true;
		}
		case 74: out.val = relOf('seconds', 1n); return true;
		case 76: out.val = relOf('year', ti(1).value); return true;
		case 77: out.val = relOf('month', ti(1).value); return true;
		case 78: return relDay(ti(1).value, iv(2));
		case 79: out.val = relOf('hour', ti(1).value); return true;
		case 80: out.val = relOf('minutes', ti(1).value); return true;
		case 81: out.val = relOf('seconds', ti(1).value); return true;
		case 82: {
			const r = rel0();
			r.day = iv(1);
			out.val = r;
			return true;
		}
		// time_overflow never fires for a 64-bit time_t: the lexer already
		// refused anything wider.
		case 86:
		case 88:
			out.val = { sec: ti(1).value, nsec: 0 };
			return true;
		case 89:
			digitsToDateTime(pc, ti(1));
			return true;
		case 90:
			// "YYYYMMDD +N days" as well as "YYYYMMDD N days".
			digitsToDateTime(pc, ti(1));
			return applyRelativeTime(pc, rl(2), 1);
		case 91: out.val = -1n; return true;
		case 92: out.val = ti(2).value; return true;
		default: return true;
	}
}

// yyparse from Bison's yacc.c skeleton: 0 on success, 1 on a syntax error
// or YYABORT, 2 when the 20-entry stack is exhausted. The grammar has no
// error rules, so any syntax error ends the parse.
function yyparse(pc: Parser): number {
	const ss: number[] = [0];
	const vs: Sem[] = [null];
	let state = 0;
	let yychar = -2;
	for (;;) {
		if (ss.length >= YYMAXDEPTH) return 2;
		if (state === YYFINAL) return 0;

		let n = yypact[state];
		let rule: number;
		if (n === YYPACT_NINF) {
			rule = yydefact[state];
		} else {
			if (yychar === -2) yychar = yylex(pc);
			let token: number;
			if (yychar <= 0) {
				yychar = 0;
				token = 0;
			} else {
				token = yytranslate(yychar);
			}
			n += token;
			if (n < 0 || YYLAST < n || yycheck[n] !== token) {
				rule = yydefact[state];
			} else {
				n = yytable[n];
				if (n > 0) {
					state = n;
					vs.push(pc.lval);
					yychar = -2;
					ss.push(state);
					continue;
				}
				rule = -n;
			}
		}
		if (rule === 0) return 1;

		const len = yyr2[rule];
		const base = vs.length - len - 1;
		const out = { val: len ? vs[base + 1] : null };
		if (!action(pc, rule, (k) => vs[base + k], out)) return 1;
		ss.length -= len;
		vs.length -= len;
		const lhs = yyr1[rule] - YYNTOKENS;
		const top = ss[ss.length - 1];
		const i = yypgoto[lhs] + top;
		state = 0 <= i && i <= YYLAST && yycheck[i] === top ? yytable[i] : yydefgoto[lhs];
		ss.push(state);
		vs.push(out.val);
	}
}

// mktime_ok: mktime failed (tm_wday still negative) or normalized a
// mainline member, which means the input was out of range (2023-02-30).
function mktimeOk(tm0: Tm, tm1: Tm): boolean {
	if (tm1.wday < 0) return false;
	return tm0.sec === tm1.sec && tm0.min === tm1.min && tm0.hour === tm1.hour
		&& tm0.mday === tm1.mday && tm0.mon === tm1.mon && tm0.year === tm1.year;
}

function timeZoneStr(tz: number): string {
	const sign = tz < 0 ? '-' : '+';
	const two = (n: number) => String(n).padStart(2, '0');
	let s = sign + two(Math.abs(Math.trunc(tz / 3600)));
	const fromHour = Math.abs(tz % 3600);
	if (fromHour !== 0) {
		const mm = Math.trunc(fromHour / 60);
		const sec = fromHour % 60;
		s += ':' + two(mm);
		if (sec) s += ':' + two(sec);
	}
	return s;
}

const blankTm = (): Tm => ({ sec: 0, min: 0, hour: 0, mday: 0, mon: 0, year: 0, wday: 0, yday: 0, isdst: 0, gmtoff: 0, zone: '' });

function localtimeRz(tz: TimeZone, t: number): Tm | null {
	try {
		return tz.localtime(t);
	} catch (err) {
		if (err instanceof RangeError) return null;
		throw err;
	}
}

// parse_datetime_body with debugging off. now is find's start time; tzdefault
// is tzalloc (getenv ("TZ")). Returns null where the C function returns
// false.
export function parse_datetime(input: Bytes, now: Timespec, tzdefault: TimeZone): Timespec | null {
	// A C string ends at the first NUL.
	const nul = input.indexOf('\0');
	let str = nul < 0 ? input : input.slice(0, nul);

	let start = BigInt(now.sec);
	const startNs = now.nsec;

	let p = 0;
	while (isspace(at(str, p))) p++;
	let tz = tzdefault;

	if (str.startsWith('TZ="', p)) {
		const tzbase = p + 4;
		for (let s = tzbase; s < str.length; s++) {
			if (str[s] === '\\') {
				s++;
				if (!(str[s] === '\\' || str[s] === '"')) break;
			} else if (str[s] === '"') {
				let z = '';
				for (let q = tzbase; str[q] !== '"'; q++) {
					if (str[q] === '\\') q++;
					z += str[q];
				}
				tz = makeTimeZone(z);
				p = s + 1;
				while (isspace(at(str, p))) p++;
				break;
			}
		}
	}
	str = str.slice(p);

	const tmp = localtimeRz(tz, now.sec);
	if (!tmp) return null;

	// The empty string means "0", so it parses even during a DST change.
	if (str === '') str = '0';

	const pc: Parser = {
		input: str,
		pos: 0,
		lval: null,
		dayOrdinal: 0n,
		dayNumber: 0,
		localIsdst: 0,
		timeZone: 0,
		meridian: MER24,
		year: { negative: false, value: BigInt(tmp.year) + 1900n, digits: 0 },
		month: BigInt(tmp.mon + 1),
		day: BigInt(tmp.mday),
		hour: BigInt(tmp.hour),
		minutes: BigInt(tmp.min),
		seconds: { sec: BigInt(tmp.sec), nsec: startNs },
		rel: rel0(),
		timespecSeen: false,
		relsSeen: false,
		datesSeen: 0,
		daysSeen: 0,
		JZonesSeen: 0,
		localZonesSeen: 0,
		dstsSeen: 0,
		timesSeen: 0,
		zonesSeen: 0,
		yearSeen: false,
		localTimeZoneTable: [],
	};
	const tm = blankTm();
	tm.isdst = tmp.isdst;

	// The local abbreviations: the current one, plus the first one with a
	// different tm_isdst in the next three calendar quarters.
	const table: Entry[] = [{ name: tmp.zone, type: tLOCAL_ZONE, value: tmp.isdst }];
	for (let quarter = 1; quarter <= 3; quarter++) {
		const probe = start + BigInt(quarter * 90 * 24 * 60 * 60);
		if (!fitsI64(probe)) break;
		const probeTm = localtimeRz(tz, Number(probe));
		if (probeTm && probeTm.isdst !== table[0].value) {
			table.push({ name: probeTm.zone, type: tLOCAL_ZONE, value: probeTm.isdst });
			break;
		}
	}
	// One abbreviation for both standard and daylight time says nothing
	// about DST.
	if (table.length === 2 && table[0].name === table[1].name) {
		table[0].value = -1;
		table.length = 1;
	}
	pc.localTimeZoneTable = table;

	if (yyparse(pc) !== 0) return null;

	if (pc.timespecSeen) return { sec: Number(pc.seconds.sec), nsec: pc.seconds.nsec };

	if (1 < (pc.timesSeen | pc.datesSeen | pc.daysSeen | pc.dstsSeen | (pc.JZonesSeen + pc.localZonesSeen + pc.zonesSeen))) return null;

	const tmYear = toTmYear(pc.year);
	if (tmYear === null) return null;
	const mon = pc.month - 1n;
	if (!fitsI32(mon) || !fitsI32(pc.day)) return null;
	tm.year = tmYear;
	tm.mon = Number(mon);
	tm.mday = Number(pc.day);

	if (pc.timesSeen || (pc.relsSeen && !pc.datesSeen && !pc.daysSeen)) {
		tm.hour = toHour(pc.hour, pc.meridian);
		if (tm.hour < 0) return null;
		// Plain int assignments in C: out-of-range values wrap.
		tm.min = Number(BigInt.asIntN(32, pc.minutes));
		tm.sec = Number(BigInt.asIntN(32, pc.seconds.sec));
	} else {
		tm.hour = tm.min = tm.sec = 0;
		pc.seconds.nsec = 0;
	}

	// mktime deduces tm_isdst for an absolute timestamp, unless the input
	// named the local zone with or without DST.
	if (pc.datesSeen | pc.daysSeen | pc.timesSeen) tm.isdst = -1;
	if (pc.localZonesSeen) tm.isdst = pc.localIsdst;

	const tm0: Tm = { ...tm };
	tm.wday = -1;

	let Start = tz.mktime(tm);

	if (!mktimeOk(tm0, tm)) {
		let repaired = false;
		if (pc.zonesSeen) {
			// Near the time_t limits a time valid in the input's zone can be
			// out of range locally; retry in a zone at the input's offset.
			const tz2 = makeTimeZone('XXX' + timeZoneStr(pc.timeZone));
			Object.assign(tm, { sec: tm0.sec, min: tm0.min, hour: tm0.hour, mday: tm0.mday, mon: tm0.mon, year: tm0.year, isdst: tm0.isdst, wday: -1 });
			Start = tz2.mktime(tm);
			repaired = mktimeOk(tm0, tm);
		}
		if (!repaired) return null;
	}

	if (pc.daysSeen && !pc.datesSeen) {
		tm.yday = -1;
		const dayOrdinal = pc.dayOrdinal - (0n < pc.dayOrdinal && tm.wday !== pc.dayNumber ? 1n : 0n);
		let dayincr = dayOrdinal * 7n;
		let ok = fitsI64(dayincr);
		if (ok) {
			dayincr = BigInt((pc.dayNumber - tm.wday + 7) % 7) + dayincr;
			ok = fitsI64(dayincr);
		}
		if (ok) {
			const mday = dayincr + BigInt(tm.mday);
			ok = fitsI32(mday);
			if (ok) tm.mday = Number(mday);
		}
		if (ok) {
			tm.isdst = -1;
			Start = tz.mktime(tm);
		}
		if (tm.yday < 0) return null;
	}

	if (pc.rel.year | pc.rel.month | pc.rel.day) {
		const year = BigInt(tm.year) + pc.rel.year;
		const month = BigInt(tm.mon) + pc.rel.month;
		const day = BigInt(tm.mday) + pc.rel.day;
		if (!fitsI32(year) || !fitsI32(month) || !fitsI32(day)) return null;
		tm.year = Number(year);
		tm.mon = Number(month);
		tm.mday = Number(day);
		tm.hour = tm0.hour;
		tm.min = tm0.min;
		tm.sec = tm0.sec;
		tm.isdst = tm0.isdst;
		tm.wday = -1;
		Start = tz.mktime(tm);
		if (tm.wday < 0) return null;
	}

	// mktime_ok passed, so Start is a real time here.
	start = BigInt(Start as number);

	if (pc.zonesSeen) {
		const delta = BigInt(pc.timeZone) - BigInt(tm.gmtoff);
		const t1 = start - delta;
		if (!fitsI64(t1)) return null;
		start = t1;
	}

	// Relative hours, minutes and seconds go on after the zone, ignoring
	// leap seconds: "+ 10 minutes" is always 600 seconds.
	const sumNs = pc.seconds.nsec + pc.rel.ns;
	const normalizedNs = ((sumNs % BILLION) + BILLION) % BILLION;
	const d4 = BigInt((sumNs - normalizedNs) / BILLION);
	const d1 = pc.rel.hour * 3600n;
	if (!fitsI64(d1)) return null;
	const t1 = start + d1;
	if (!fitsI64(t1)) return null;
	const d2 = pc.rel.minutes * 60n;
	if (!fitsI64(d2)) return null;
	const t2 = t1 + d2;
	if (!fitsI64(t2)) return null;
	const t3 = t2 + pc.rel.seconds;
	if (!fitsI64(t3)) return null;
	const t4 = t3 + d4;
	if (!fitsI64(t4)) return null;
	return { sec: Number(t4), nsec: normalizedNs };
}

// ---------------------------------------------------------------------
// mktime: glibc's __mktime_internal (the same code as gnulib mktime.c),
// generic over a zone's localtime.

const monYday = [
	[0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365],
	[0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335, 366],
];
const MKTIME_MAX = 9223372036854775807;
const MKTIME_MIN = -9223372036854775808;

// glibc keeps one static guess of the UTC offset for every mktime call in
// the process. It only changes which probes run, and a spring-forward gap
// can resolve differently depending on the guess, so it is kept too.
let localtimeOffset = 0;

const shr = (a: number, b: number) => Math.floor(a / 2 ** b);
const mod4 = (x: number) => ((x % 4) + 4) % 4;
const wrapInt = (x: number) => Number(BigInt.asIntN(32, BigInt(Math.trunc(x))));
const isleap = (y: number) => y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);

// Is YEAR + 1900 a leap year? -(1900 / 100) & 3 is 1.
const leapyear = (year: number) => mod4(year) === 0 && (year % 100 !== 0 || mod4(Math.trunc(year / 100)) === 1);

function ydhmsDiff(year1: number, yday1: number, hour1: number, min1: number, sec1: number,
	year0: number, yday0: number, hour0: number, min0: number, sec0: number): number {
	const a4 = shr(year1, 2) + 475 - (mod4(year1) === 0 ? 1 : 0);
	const b4 = shr(year0, 2) + 475 - (mod4(year0) === 0 ? 1 : 0);
	const a100 = Math.trunc((a4 + (a4 < 0 ? 1 : 0)) / 25) - (a4 < 0 ? 1 : 0);
	const b100 = Math.trunc((b4 + (b4 < 0 ? 1 : 0)) / 25) - (b4 < 0 ? 1 : 0);
	const a400 = shr(a100, 2);
	const b400 = shr(b100, 2);
	const leapDays = (a4 - b4) - (a100 - b100) + (a400 - b400);
	const days = 365 * (year1 - year0) + yday1 - yday0 + leapDays;
	const hours = 24 * days + hour1 - hour0;
	const minutes = 60 * hours + min1 - min0;
	return 60 * minutes + sec1 - sec0;
}

const tmDiff = (year: number, yday: number, hour: number, min: number, sec: number, tp: Tm) =>
	ydhmsDiff(year, yday, hour, min, sec, tp.year, tp.yday, tp.hour, tp.min, tp.sec);

const isdstDiffer = (a: number, b: number) => (!a !== !b) && 0 <= a && 0 <= b;

type Convert = (t: number) => Tm | null;

// ranged_convert: clamp to the long_int range, and when the conversion
// overflows binary-search for the nearest time that converts.
function rangedConvert(convert: Convert, t: number): { t: number; tm: Tm } | null {
	const t1 = t < MKTIME_MIN ? MKTIME_MIN : t <= MKTIME_MAX ? t : MKTIME_MAX;
	const r = convert(t1);
	if (r) return { t: t1, tm: r };
	let bad = t1;
	let ok = 0;
	let oktm: Tm | null = null;
	for (;;) {
		const mid = shr(ok, 1) + shr(bad, 1) + (ok % 2 !== 0 || bad % 2 !== 0 ? 1 : 0);
		if (mid === ok || mid === bad) break;
		const m = convert(mid);
		if (m) {
			ok = mid;
			oktm = m;
		} else {
			bad = mid;
		}
	}
	return oktm ? { t: ok, tm: oktm } : null;
}

function mktimeInternal(tp: Tm, convert: Convert): number | null {
	let remainingProbes = 6;
	let sec = tp.sec;
	const min = tp.min;
	const hour = tp.hour;
	const mday = tp.mday;
	const mon = tp.mon;
	const isdst = tp.isdst;
	let dst2 = 0;

	const monRemainder = mon % 12;
	const negativeMonRemainder = monRemainder < 0 ? 1 : 0;
	const monYears = Math.trunc(mon / 12) - negativeMonRemainder;
	const year = tp.year + monYears;
	const yday = monYday[leapyear(year) ? 1 : 0][monRemainder + 12 * negativeMonRemainder] - 1 + mday;

	const off = localtimeOffset;
	const secRequested = sec;
	// ydhms_diff assumes 60-second minutes.
	if (sec < 0) sec = 0;
	if (59 < sec) sec = 59;

	const negativeOffsetGuess = wrapInt(0 - off);
	const t0 = ydhmsDiff(year, yday, hour, min, sec, 70, 0, 0, 0, negativeOffsetGuess);
	let t = t0;
	let t1 = t0;
	let t2 = t0;
	let tm: Tm = blankTm();
	let found = false;

	for (;;) {
		const r = rangedConvert(convert, t);
		if (!r) return null;
		t = r.t;
		tm = r.tm;
		const dt = tmDiff(year, yday, hour, min, sec, tm);
		if (dt === 0) break;
		// Oscillating between two values: the time is in a spring-forward
		// gap. Take the one DT away, preferring a tm_isdst different from
		// the requested one (or the nonzero one if none was requested).
		if (t === t1 && t !== t2
			&& (tm.isdst < 0 || (isdst < 0 ? dst2 <= (tm.isdst !== 0 ? 1 : 0) : (isdst !== 0) !== (tm.isdst !== 0)))) {
			found = true;
			break;
		}
		if (--remainingProbes === 0) return null;
		t1 = t2;
		t2 = t;
		t += dt;
		dst2 = tm.isdst !== 0 ? 1 : 0;
	}

	if (!found && isdstDiffer(isdst, tm.isdst)) {
		// Wrong tm_isdst: use the UTC offset of the nearest time with the
		// requested one, else assume a one-hour difference.
		const dstDifference = (isdst === 0 ? 1 : 0) - (tm.isdst === 0 ? 1 : 0);
		const stride = 601200;
		const durationMax = 457243209;
		const deltaBound = Math.trunc(durationMax / 2) + stride;
		search: for (let delta = stride; delta < deltaBound; delta += stride) {
			for (let direction = -1; direction <= 1; direction += 2) {
				const r = rangedConvert(convert, t + delta * direction);
				if (!r) return null;
				if (!isdstDiffer(isdst, r.tm.isdst)) {
					const gt = r.t + tmDiff(year, yday, hour, min, sec, r.tm);
					if (MKTIME_MIN <= gt && gt <= MKTIME_MAX) {
						const g = convert(gt);
						if (g) {
							t = gt;
							tm = g;
							found = true;
							break search;
						}
					}
				}
			}
		}
		if (!found) {
			t += 60 * 60 * dstDifference;
			const g = MKTIME_MIN <= t && t <= MKTIME_MAX ? convert(t) : null;
			if (!g) return null;
			tm = g;
		}
	}

	localtimeOffset = t - t0 - negativeOffsetGuess;

	if (secRequested !== tm.sec) {
		// Put back the tm_sec that was asked for, and repair a false match
		// on a leap second.
		const adjustment = (sec === 0 && tm.sec === 60 ? 1 : 0) - sec + secRequested;
		t += adjustment;
		if (!(MKTIME_MIN <= t && t <= MKTIME_MAX)) return null;
		const g = convert(t);
		if (!g) return null;
		tm = g;
	}
	Object.assign(tp, tm);
	return t;
}

// mktime_z: mktime on a copy, accepted only when it set tm_yday.
function mktimeZ(localtime: (t: number) => Tm, tm: Tm): number | null {
	const tm1: Tm = { ...tm, yday: -1 };
	const convert: Convert = (t) => {
		try {
			return localtime(t);
		} catch (err) {
			if (err instanceof RangeError) return null;
			throw err;
		}
	};
	const t = mktimeInternal(tm1, convert);
	if (t === null || tm1.yday < 0) return null;
	Object.assign(tm, tm1);
	return t;
}

// ---------------------------------------------------------------------
// Time zones.

function daysFromCivil(y: number, m: number, d: number): number {
	y -= m <= 2 ? 1 : 0;
	const era = Math.floor(y / 400);
	const yoe = y - era * 400;
	const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
	const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
	return era * 146097 + doe - 719468;
}

// __offtime: break T + OFF down, failing when the year overflows an int.
function breakdown(t: number, off: number, isdst: number, zone: string): Tm {
	const s = t + off;
	const days = Math.floor(s / 86400);
	let rem = s - days * 86400;
	const hour = Math.floor(rem / 3600);
	rem -= hour * 3600;
	const min = Math.floor(rem / 60);
	const sec = rem - min * 60;
	const wday = (((days + 4) % 7) + 7) % 7;
	const z = days + 719468;
	const era = Math.floor(z / 146097);
	const doe = z - era * 146097;
	const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
	const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
	const mp = Math.floor((5 * doy + 2) / 153);
	const mday = doy - Math.floor((153 * mp + 2) / 5) + 1;
	const month = mp < 10 ? mp + 3 : mp - 9;
	const y = yoe + era * 400 + (month <= 2 ? 1 : 0);
	const year = y - 1900;
	if (year < INT_MIN || INT_MAX < year) throw new RangeError('Value too large for defined data type');
	const yday = monYday[isleap(y) ? 1 : 0][month - 1] + mday - 1;
	return { sec, min, hour, mday, mon: month - 1, year, wday, yday, isdst, gmtoff: off, zone };
}

const utcYear = (t: number) => breakdown(t, 0, 0, '').year + 1900;

function makeZone(name: string | undefined, localtime: (t: number) => Tm): TimeZone {
	const zone: TimeZone = { localtime, mktime: (tm) => mktimeZ(localtime, tm) };
	if (name !== undefined) zone.name = name;
	return zone;
}

const fixedZone = (name: string | undefined, off: number, abbr: string) =>
	makeZone(name, (t) => breakdown(t, off, 0, abbr));

// glibc tzset.c rule types.
const J0 = 0;
const J1 = 1;
const M = 2;
interface TzRule { name: string; offset: number; type: number; d: number; m: number; n: number; secs: number }
const blankRule = (): TzRule => ({ name: '', offset: 0, type: J0, d: 0, m: 0, n: 0, secs: 0 });

// sscanf "%hu": digits, wrapped to unsigned short.
function scanHu(s: string, i: number): { v: number; end: number } | null {
	let j = i;
	while (isdigit(s.charCodeAt(j))) j++;
	if (j === i) return null;
	return { v: Number(BigInt(s.slice(i, j)) % 65536n), end: j };
}

// sscanf "%hu%n:%hu%n:%hu%n": how far it got and the fields it read.
function scanHms(s: string, i: number): { hh: number; mm: number; ss: number; count: number; consumed: number } {
	const r = { hh: 0, mm: 0, ss: 0, count: 0, consumed: 0 };
	const h = scanHu(s, i);
	if (!h) return r;
	r.hh = h.v;
	r.count = 1;
	r.consumed = h.end - i;
	if (s[h.end] !== ':') return r;
	const m = scanHu(s, h.end + 1);
	if (!m) return r;
	r.mm = m.v;
	r.count = 2;
	r.consumed = m.end - i;
	if (s[m.end] !== ':') return r;
	const x = scanHu(s, m.end + 1);
	if (!x) return r;
	r.ss = x.v;
	r.count = 3;
	r.consumed = x.end - i;
	return r;
}

interface PosixTz { rules: [TzRule, TzRule]; complete: boolean; defaultRules: boolean }

// __tzset_parse_tz: what glibc makes of a TZ value that names no tzfile.
function parsePosixTz(tz: string): PosixTz {
	const rules: [TzRule, TzRule] = [blankRule(), blankRule()];
	const res: PosixTz = { rules, complete: false, defaultRules: false };
	let i = 0;

	const parseName = (which: number): boolean => {
		let p = i;
		while (isalpha(tz.charCodeAt(p))) p++;
		let start = i;
		let len = p - i;
		if (len < 3) {
			p = i;
			if (tz[p++] !== '<') return false;
			start = p;
			while (isalpha(tz.charCodeAt(p)) || isdigit(tz.charCodeAt(p)) || tz[p] === '+' || tz[p] === '-') p++;
			len = p - start;
			if (tz[p++] !== '>' || len < 3) return false;
		}
		rules[which].name = tz.slice(start, start + len);
		i = p;
		return true;
	};

	const parseOffset = (which: number): boolean => {
		const c = tz[i];
		if (which === 0 && (c === undefined || (c !== '+' && c !== '-' && !isdigit(tz.charCodeAt(i))))) return false;
		let sign = -1;
		if (c === '+' || c === '-') {
			sign = c === '-' ? 1 : -1;
			i++;
		}
		const r = scanHms(tz, i);
		if (r.count > 0) {
			rules[which].offset = sign * (Math.min(r.ss, 59) + Math.min(r.mm, 59) * 60 + Math.min(r.hh, 24) * 3600);
		} else if (which === 0) {
			rules[0].offset = 0;
			return false;
		} else {
			// DST defaults to an hour ahead of standard time.
			rules[1].offset = rules[0].offset + 60 * 60;
		}
		i += r.consumed;
		return true;
	};

	const parseRule = (which: number): boolean => {
		const r = rules[which];
		if (tz[i] === ',') i++;
		const c = tz[i];
		if (c === 'J' || isdigit(tz.charCodeAt(i))) {
			r.type = c === 'J' ? J1 : J0;
			if (r.type === J1 && !isdigit(tz.charCodeAt(++i))) return false;
			let j = i;
			while (isdigit(tz.charCodeAt(j))) j++;
			if (j === i) return false;
			const d = Number(tz.slice(i, j));
			if (d > 365) return false;
			if (r.type === J1 && d === 0) return false;
			r.d = d;
			i = j;
		} else if (c === 'M') {
			r.type = M;
			const m = scanHu(tz, i + 1);
			if (!m || tz[m.end] !== '.') return false;
			const n = scanHu(tz, m.end + 1);
			if (!n || tz[n.end] !== '.') return false;
			const d = scanHu(tz, n.end + 1);
			if (!d) return false;
			r.m = m.v;
			r.n = n.v;
			r.d = d.v;
			if (r.m < 1 || r.m > 12 || r.n < 1 || r.n > 5 || r.d > 6) return false;
			i = d.end;
		} else if (c === undefined) {
			// The US rules since 2007, "M3.2.0,M11.1.0".
			r.type = M;
			if (which === 0) {
				r.m = 3;
				r.n = 2;
			} else {
				r.m = 11;
				r.n = 1;
			}
			r.d = 0;
		} else {
			return false;
		}
		if (tz[i] !== undefined && tz[i] !== '/' && tz[i] !== ',') return false;
		if (tz[i] === '/') {
			i++;
			if (tz[i] === undefined) return false;
			const negative = tz[i] === '-';
			if (negative) i++;
			const hms = scanHms(tz, i);
			const hh = hms.count >= 1 ? hms.hh : 2;
			i += hms.consumed;
			r.secs = (negative ? -1 : 1) * (hh * 3600 + hms.mm * 60 + hms.ss);
		} else {
			r.secs = 2 * 60 * 60;
		}
		return true;
	};

	if (parseName(0) && parseOffset(0)) {
		res.complete = true;
		if (i < tz.length) {
			let parseRules = true;
			if (parseName(1)) {
				parseOffset(1);
				if (i >= tz.length || (tz[i] === ',' && i + 1 === tz.length)) {
					// No rule: glibc takes the transitions from the
					// posixrules file (__tzfile_default).
					res.defaultRules = true;
					parseRules = false;
				}
			}
			if (parseRules && parseRule(0)) parseRule(1);
		} else {
			rules[1].name = rules[0].name;
			rules[1].offset = rules[0].offset;
		}
	}
	return res;
}

// compute_change. Years up to 1970 all use 1970-01-01 as January 1st, as
// glibc does, so rule-based DST never applies before 1970 in the northern
// hemisphere and always applies in the southern one.
function computeChange(rule: TzRule, year: number): number {
	let t = 0;
	if (year > 1970) {
		t = ((year - 1970) * 365
			+ (Math.floor((year - 1) / 4) - Math.floor(1970 / 4))
			- (Math.floor((year - 1) / 100) - Math.floor(1970 / 100))
			+ (Math.floor((year - 1) / 400) - Math.floor(1970 / 400))) * 86400;
	}
	const leap = isleap(year) ? 1 : 0;
	if (rule.type === J1) {
		t += (rule.d - 1) * 86400;
		if (rule.d >= 60 && leap) t += 86400;
	} else if (rule.type === J0) {
		t += rule.d * 86400;
	} else {
		const myday = monYday[leap];
		t += myday[rule.m - 1] * 86400;
		// Zeller's congruence for the weekday of the 1st of the month.
		const m1 = ((rule.m + 9) % 12) + 1;
		const yy0 = rule.m <= 2 ? year - 1 : year;
		const yy1 = Math.trunc(yy0 / 100);
		const yy2 = yy0 % 100;
		let dow = (Math.trunc((26 * m1 - 2) / 10) + 1 + yy2 + Math.trunc(yy2 / 4) + Math.trunc(yy1 / 4) - 2 * yy1) % 7;
		if (dow < 0) dow += 7;
		let d = rule.d - dow;
		if (d < 0) d += 7;
		for (let k = 1; k < rule.n; k++) {
			if (d + 7 >= myday[rule.m] - myday[rule.m - 1]) break;
			d += 7;
		}
		t += d * 86400;
	}
	return t - rule.offset + rule.secs;
}

// ---------------------------------------------------------------------
// Zones from the Intl API, for tzfile names: the guest has no tzdata.

const INTL_LIMIT = 8.64e12;
const CYCLE = 146097 * 86400;
const abbrLocales = ['en-US', 'en-GB', 'en-IN', 'en-AU', 'en-CA', 'en-ZA', 'en-SG', 'en-HK', 'en-NZ', 'en-IE', 'en-PH'];

interface IntlZone { offsetAt(t: number): number; isdstAt(t: number, off: number): number; abbrAt(t: number, off: number): string }

// Date only covers +-8.64e15 ms. Further out, the yearly rules repeat
// every 400 Gregorian years and the far past is local mean time anyway.
function intoDateRange(t: number): number {
	if (t > INTL_LIMIT) return t - Math.ceil((t - INTL_LIMIT) / CYCLE) * CYCLE;
	if (t < -INTL_LIMIT) return t + Math.ceil((-INTL_LIMIT - t) / CYCLE) * CYCLE;
	return t;
}

function numericAbbr(off: number): string {
	const a = Math.abs(off);
	const two = (n: number) => String(n).padStart(2, '0');
	let s = (off < 0 ? '-' : '+') + two(Math.trunc(a / 3600));
	if (a % 3600) s += two(Math.trunc((a % 3600) / 60));
	if (a % 60) s += two(a % 60);
	return s;
}

function intlZone(name: string): IntlZone {
	const offFmt = new Intl.DateTimeFormat('en-US', { timeZone: name, timeZoneName: 'longOffset', hour: 'numeric' });
	const shortFmts = new Map<string, Intl.DateTimeFormat>();
	const stdByYear = new Map<number, number>();
	const abbrByName = new Map<string, string>();
	const partName = (f: Intl.DateTimeFormat, u: number) =>
		f.formatToParts(new Date(u * 1000)).find((x) => x.type === 'timeZoneName')?.value ?? '';
	const offsetAt = (t: number): number => {
		const v = partName(offFmt, intoDateRange(t));
		const m = /^GMT(?:([+-])(\d\d):(\d\d)(?::(\d\d))?)?$/.exec(v);
		if (!m || !m[1]) return 0;
		const s = Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4] ?? 0);
		return m[1] === '-' ? -s : s;
	};
	// ICU has no tm_isdst: call the larger of the January and July
	// offsets of the year daylight time.
	const isdstAt = (t: number, off: number): number => {
		const y = utcYear(intoDateRange(t));
		let std = stdByYear.get(y);
		if (std === undefined) {
			std = Math.min(offsetAt(daysFromCivil(y, 1, 1) * 86400), offsetAt(daysFromCivil(y, 7, 1) * 86400));
			stdByYear.set(y, std);
		}
		return off > std ? 1 : 0;
	};
	const shortName = (locale: string, u: number) => {
		let f = shortFmts.get(locale);
		if (!f) {
			f = new Intl.DateTimeFormat(locale, { timeZone: name, timeZoneName: 'short', hour: 'numeric' });
			shortFmts.set(locale, f);
		}
		return partName(f, u);
	};
	// tzdata abbreviations: the first English locale that has a real one
	// ("BST" is only in en-GB, "IST" only in en-IN), else tzdata's numeric
	// form ("+09", "+0530").
	const abbrAt = (t: number, off: number): string => {
		const u = intoDateRange(t);
		const first = shortName('en-US', u);
		const key = first + ' ' + off;
		let abbr = abbrByName.get(key);
		if (abbr === undefined) {
			abbr = numericAbbr(off);
			for (const locale of abbrLocales) {
				const n = locale === 'en-US' ? first : shortName(locale, u);
				if (/^[A-Za-z]{3,}$/.test(n) && !(n === 'GMT' && off !== 0)) {
					abbr = n;
					break;
				}
			}
			abbrByName.set(key, abbr);
		}
		return abbr;
	};
	return { offsetAt, isdstAt, abbrAt };
}

function intlSupports(name: string): string | null {
	try {
		return new Intl.DateTimeFormat('en-US', { timeZone: name }).resolvedOptions().timeZone;
	} catch {
		return null;
	}
}

// A TZ string with a DST name but no rule ("EST5EDT", "CST6CDT") takes
// its transitions from the posixrules file, America/New_York on Debian.
// __tzfile_default moves each transition by the TZ string's offset minus
// the file's (-5 hours standard, -4 daylight), choosing by the state
// before the transition: DST starts at New York's instant shifted by
// (stdoff + 18000) and ends shifted by (dstoff + 14400). After the file's
// last transition, 2037-11-01 06:00 UTC, glibc uses the file's own TZ
// string, "EST5EDT,M3.2.0,M11.1.0", names and offsets included.
const POSIXRULES_LAST = 2140668000;

function posixRulesZone(name: string, std: TzRule, dst: TzRule): TimeZone | null {
	if (!intlSupports('America/New_York')) return null;
	const ny = intlZone('America/New_York');
	// EST is -5:00 and LMT -4:56:02, so only EDT, EWT and EPT reach -4:00.
	const nyIsdst = (t: number) => (ny.offsetAt(t) >= -14400 ? 1 : 0);
	const footer = posixZone(undefined, parsePosixTz('EST5EDT,M3.2.0,M11.1.0').rules);
	const a = std.offset + 18000;
	const b = dst.offset + 14400;
	return makeZone(name, (t) => {
		if (t >= POSIXRULES_LAST + b) return footer.localtime(t);
		// Transitions are months apart and the shifts hours, so the two
		// readings differ only between a shifted start and a shifted end;
		// whichever shift is later decides.
		const x = nyIsdst(t - a);
		const y = nyIsdst(t - b);
		const isdst = x === y ? x : b > a ? 1 : 0;
		const r = isdst ? dst : std;
		return breakdown(t, r.offset, isdst, r.name);
	});
}

// A zone from TZ string rules (tzset.c __tz_compute).
function posixZone(name: string | undefined, rules: [TzRule, TzRule]): TimeZone {
	const [std, dst] = rules;
	return makeZone(name, (t) => {
		const year = utcYear(t);
		const c0 = computeChange(std, year);
		const c1 = computeChange(dst, year);
		// Southern hemisphere DST ends in the next year.
		const isdst = c0 > c1 ? (t < c1 || t >= c0 ? 1 : 0) : (t >= c0 && t < c1 ? 1 : 0);
		const r = isdst ? dst : std;
		return breakdown(t, r.offset, isdst, r.name);
	});
}

const zoneCache = new Map<string, TimeZone>();
const utcZone = fixedZone(undefined, 0, 'UTC');

// tzalloc (TZ). Unset TZ is UTC on the guest, which has no
// /etc/localtime. A TZ that parses as a POSIX string with a name and an
// offset follows glibc's rules; otherwise a name the Intl API knows stands
// in for the tzfile; anything else is glibc's fallback, UTC under whatever
// name parsed.
export function makeTimeZone(tzString: string | undefined): TimeZone {
	if (tzString === undefined) return utcZone;
	const cached = zoneCache.get(tzString);
	if (cached) return cached;

	// glibc reads TZ="" as "Universal" and ignores a leading colon.
	let tz = tzString === '' ? 'Universal' : tzString;
	if (tz[0] === ':') tz = tz.slice(1);

	let zone: TimeZone | null = null;
	const posix = parsePosixTz(tz);
	if (!posix.complete && /^[A-Za-z]/.test(tz)) {
		const resolved = intlSupports(tz);
		if (resolved !== null) {
			if (/^(Etc\/)?(UTC|GMT|UCT|Universal|Zulu)$/.test(resolved)) {
				zone = fixedZone(tzString, 0, /GMT/.test(tz) ? 'GMT' : 'UTC');
			} else {
				const z = intlZone(tz);
				zone = makeZone(tzString, (t) => {
					const off = z.offsetAt(t);
					return breakdown(t, off, z.isdstAt(t, off), z.abbrAt(t, off));
				});
			}
		}
	}
	if (!zone && posix.defaultRules) zone = posixRulesZone(tzString, posix.rules[0], posix.rules[1]);
	if (!zone) {
		if (posix.defaultRules) {
			// No posixrules either: glibc's built-in US rules.
			Object.assign(posix.rules[0], { type: M, m: 3, n: 2, d: 0, secs: 7200 });
			Object.assign(posix.rules[1], { type: M, m: 11, n: 1, d: 0, secs: 7200 });
		}
		zone = posixZone(tzString, posix.rules);
	}
	zoneCache.set(tzString, zone);
	return zone;
}

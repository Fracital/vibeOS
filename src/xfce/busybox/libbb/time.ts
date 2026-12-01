// BusyBox 1.37.0, libbb/time.c (GPL-2.0-or-later).
// Copyright (C) 2007 Denys Vlasenko
// Ported: parse_datestr and validate_tm_time, with DESKTOP and
// FEATURE_TIMEZONE off (sscanf () forms, no strptime () table, no
// timegm ()). As in C, a failed sscanf () keeps the fields it stored
// before the mismatch.
import { errno } from '../runtime/libc.ts';
import { sscanf, type ScanValue } from '../runtime/scanf.ts';
import { localtime, mktime, type Tm } from '../runtime/time.ts';
import { bb_strtoll } from './bb_strtonum.ts';
import { bb_error_msg_and_die } from './verror_msg.ts';
import { bb_msg_invalid_date } from './messages.ts';

type Field = 'tm_sec' | 'tm_min' | 'tm_hour' | 'tm_mday' | 'tm_mon' | 'tm_year';

// sscanf () into the int fields of PTM (a %u lands in an int: | 0) and the
// char END; the match count
function scan(str: string, fmt: string, ptm: Tm, fields: Field[], end: { c: string }): number {
	const r = sscanf(str, fmt);
	r.out.forEach((v: ScanValue, i: number) => {
		if (i < fields.length) ptm[fields[i]] = Number(v) | 0;
		else end.c = v as string;
	});
	return r.matches;
}

// 0 when PTM holds an absolute UTC time that no DST check may move
export function parse_datestr(date_str: string, ptm: Tm): number {
	const end = { c: '\0' };
	const nul = date_str.indexOf('\0');
	if (nul >= 0) date_str = date_str.slice(0, nul);
	const last_colon = date_str.lastIndexOf(':');

	if (last_colon >= 0) {
		if (scan(date_str, '%u:%u%c', ptm, ['tm_hour', 'tm_min'], end) >= 2) {
			// HH:MM, nothing to adjust
		} else if (scan(date_str, '%u.%u-%u:%u%c', ptm, ['tm_mon', 'tm_mday', 'tm_hour', 'tm_min'], end) >= 4) {
			// mm.dd-HH:MM
			ptm.tm_mon -= 1;
		} else if (scan(date_str, '%u.%u.%u-%u:%u%c', ptm, ['tm_year', 'tm_mon', 'tm_mday', 'tm_hour', 'tm_min'], end) >= 5
			|| scan(date_str, '%u-%u-%u %u:%u%c', ptm, ['tm_year', 'tm_mon', 'tm_mday', 'tm_hour', 'tm_min'], end) >= 5) {
			// yyyy.mm.dd-HH:MM or yyyy-mm-dd HH:MM
			ptm.tm_year -= 1900;
			ptm.tm_mon -= 1;
		} else {
			bb_error_msg_and_die(bb_msg_invalid_date, date_str);
		}
		if (end.c === ':') {
			// xxx:SS
			if (scan(date_str.slice(last_colon + 1), '%u%c', ptm, ['tm_sec'], end) === 1) end.c = '\0';
		}
	} else if (date_str.includes('-')
		// the dash check keeps these sscanf () calls from trashing tm_year
		// of a "MMddhhmm" string
		&& (scan(date_str, '%u-%u-%u %u%c', ptm, ['tm_year', 'tm_mon', 'tm_mday', 'tm_hour'], end) >= 4
			|| scan(date_str, '%u-%u-%u%c', ptm, ['tm_year', 'tm_mon', 'tm_mday'], end) >= 3)) {
		ptm.tm_year -= 1900;
		ptm.tm_mon -= 1;
	} else if (date_str[0] === '@') {
		// time_t is 64 bits, long is 32: bb_strtoll ()
		const t = Number(bb_strtoll(date_str.slice(1), 10).value);
		if (!errno()) {
			const lt = localtime(t);
			if (lt) {
				Object.assign(ptm, lt);
				return 0;
			}
		}
		end.c = '1';
	} else {
		const cur_year = ptm.tm_year >>> 0;
		const dot = date_str.indexOf('.');
		const len = dot < 0 ? date_str.length : dot;
		const err = (): never => bb_error_msg_and_die(bb_msg_invalid_date, date_str);
		if (len === 2 && scan(date_str, '%2u%c', ptm, ['tm_min'], end) >= 1) {
			// MM[.SS]
		} else if (len === 4 && scan(date_str, '%2u%2u%c', ptm, ['tm_hour', 'tm_min'], end) >= 2) {
			// HHMM[.SS]
		} else if (len === 6 && scan(date_str, '%2u%2u%2u%c', ptm, ['tm_mday', 'tm_hour', 'tm_min'], end) >= 3) {
			// ddHHMM[.SS]
		} else if (len === 8 && scan(date_str, '%2u%2u%2u%2u%c', ptm, ['tm_mon', 'tm_mday', 'tm_hour', 'tm_min'], end) >= 4) {
			// mmddHHMM[.SS]
			ptm.tm_mon -= 1;
		} else if (len === 10 && scan(date_str, '%2u%2u%2u%2u%2u%c', ptm, ['tm_year', 'tm_mon', 'tm_mday', 'tm_hour', 'tm_min'], end) >= 5) {
			// yymmddHHMM[.SS]
			ptm.tm_mon -= 1;
			if ((cur_year | 0) >= 50) {
				// into the current century, then within 50 years of now
				// (unsigned comparisons, as cur_year is unsigned)
				ptm.tm_year = (ptm.tm_year + Math.floor(cur_year / 100) * 100) | 0;
				if (ptm.tm_year >>> 0 < (cur_year - 50) >>> 0) ptm.tm_year = (ptm.tm_year + 100) | 0;
				if (ptm.tm_year >>> 0 > (cur_year + 50) >>> 0) ptm.tm_year = (ptm.tm_year - 100) | 0;
			}
		} else if (len === 12 && scan(date_str, '%4u%2u%2u%2u%2u%c', ptm, ['tm_year', 'tm_mon', 'tm_mday', 'tm_hour', 'tm_min'], end) >= 5) {
			// ccyymmddHHMM[.SS]
			ptm.tm_year -= 1900;
			ptm.tm_mon -= 1;
		} else {
			err();
		}
		// no [.SS]: zero seconds
		ptm.tm_sec = 0;
		if (end.c === '.') {
			// xxx.SS
			if (scan(date_str.slice(date_str.indexOf('.') + 1), '%u%c', ptm, ['tm_sec'], end) === 1) end.c = '\0';
		}
		// "date -s 20180923" would otherwise pass as MMDDhhmm with month 20
		if (ptm.tm_sec > 60 || ptm.tm_min > 59 || ptm.tm_hour > 23 || ptm.tm_mday > 31 || ptm.tm_mon > 11) err();
	}
	if (end.c !== '\0') bb_error_msg_and_die(bb_msg_invalid_date, date_str);
	return 1;
}

export function validate_tm_time(date_str: string, ptm: Tm): number {
	const t = mktime(ptm);
	if (t === -1) bb_error_msg_and_die(bb_msg_invalid_date, date_str);
	return t;
}

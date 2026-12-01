// BusyBox 1.37.0, coreutils/date.c (GPL-2.0-or-later).
// by Matthew Grant <grantma@anathoth.gen.nz>; iso-format handling by
// Robert Griebl <griebl@gmx.de>; cleanup by Bernhard Reutner-Fischer.
// FEATURE_DATE_ISOFMT on; FEATURE_DATE_NANO, FEATURE_DATE_COMPAT and
// LOCALE_SUPPORT off. Emscripten's clock_settime () always fails with
// EPERM, and its localtime () ignores TZ, so -u only changes environ.
import { putenv, time, setErrno } from '../runtime/libc.ts';
import { EPERM } from '../runtime/errno.ts';
import { go } from '../runtime/getopt.ts';
import { puts } from '../runtime/stdio.ts';
import { sprintf } from '../runtime/printf.ts';
import { localtime, strftime, strptime, type Tm } from '../runtime/time.ts';
import { getopt32long, Required_argument, No_argument } from '../libbb/getopt32.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { bb_error_msg_and_die } from '../libbb/verror_msg.ts';
import { bb_simple_perror_msg } from '../libbb/perror_msg.ts';
import { index_in_substrings } from '../libbb/compare_string_array.ts';
import { xstat } from '../libbb/xfuncs_printf.ts';
import { bb_msg_invalid_date } from '../libbb/messages.ts';
import { parse_datestr, validate_tm_time } from '../libbb/time.ts';

const OPT_RFC2822 = 1 << 0, OPT_SET = 1 << 1, OPT_UTC = 1 << 2, OPT_DATE = 1 << 3, OPT_REFERENCE = 1 << 4,
	OPT_ISO8601 = 1 << 5, OPT_STR2DT = 1 << 6;

const date_longopts =
	'rfc-822\0' + No_argument + 'R' +
	'rfc-2822\0' + No_argument + 'R' +
	'set\0' + Required_argument + 's' +
	'utc\0' + No_argument + 'u' +
	'date\0' + Required_argument + 'd' +
	'reference\0' + Required_argument + 'r';

// COMMON_BUFSIZE of the build: date_buf is bb_common_bufsiz1
const COMMON_BUFSIZE = 1024;

// clock_settime (): Emscripten's musl refuses to set any clock
function clock_settime(): number {
	setErrno(EPERM);
	return -1;
}

export function date_main(_argc: number, argv: string[]): number {
	const ts = { tv_sec: 0, tv_nsec: 0 };
	let isofmt = -1;
	// -s and -d store into the same date_str
	const date_str = { v: null as string | null };
	const filename = { v: null as string | null };
	const isofmt_arg = { v: null as string | null };
	const fmt_str2dt = { v: null as string | null };

	let opt = getopt32long(argv, '^Rs:ud:r:I::D:\0d--s:s--d:R--I:I--R', date_longopts,
		date_str, date_str, filename, isofmt_arg, fmt_str2dt);
	let args = argv.slice(go.optind);

	if (opt & OPT_UTC) putenv('TZ=UTC0');

	if (opt & OPT_ISO8601) {
		isofmt = 0;
		if (isofmt_arg.v !== null) {
			isofmt = index_in_substrings('date\0hours\0minutes\0seconds\0ns\0', isofmt_arg.v);
			if (isofmt < 0) bb_show_usage();
		}
	}

	let fmt_dt2str: string | null = null;
	if (args[0] !== undefined && args[0][0] === '+') {
		fmt_dt2str = args[0].slice(1);
		args = args.slice(1);
	}
	if (!(opt & (OPT_SET | OPT_DATE))) {
		opt |= OPT_SET;
		date_str.v = args[0] ?? null;
		if (date_str.v !== null) args = args.slice(1);
	}
	if (args.length) bb_show_usage();

	if (opt & OPT_REFERENCE) {
		const statbuf = xstat(filename.v!);
		ts.tv_sec = statbuf.mtim.sec;
	} else {
		ts.tv_sec = time();
	}
	ts.tv_nsec = 0;
	// localtime_r () cannot fail for the times a clock or a stat holds here
	const tm_time: Tm = localtime(ts.tv_sec)!;

	if (date_str.v !== null) {
		let check_dst = 1;
		// back to midnight
		tm_time.tm_sec = 0;
		tm_time.tm_min = 0;
		tm_time.tm_hour = 0;
		if (opt & OPT_STR2DT) {
			if (strptime(date_str.v, fmt_str2dt.v!, tm_time) === null) bb_error_msg_and_die(bb_msg_invalid_date, date_str.v);
		} else {
			check_dst = parse_datestr(date_str.v, tm_time);
		}
		// mktime () recomputes the day of week and year, and DST unless UTC
		if (check_dst) tm_time.tm_isdst = -1;
		ts.tv_sec = validate_tm_time(date_str.v, tm_time);
		ts.tv_nsec = 0;
		if ((opt & OPT_SET) && clock_settime() < 0) bb_simple_perror_msg("can't set date");
	}

	if (fmt_dt2str === null) {
		if (isofmt >= 0) {
			// -I[SPEC]: 0 date, 1 hours, 2 minutes, 3 seconds, 4 ns
			let buf = '%Y-%m-%dT%H:%M:%S';
			let i = 8 + 3 * isofmt;
			buf = buf.slice(0, i);
			if (isofmt !== 0) {
				if (isofmt === 4) {
					i -= 3;
					buf = buf.slice(0, i) + sprintf(',%09u', ts.tv_nsec >>> 0);
					i = buf.length;
				}
				// coreutils 8.30 prints %z as "+hh:mm"
				const r = strftime(8, '%z', tm_time);
				const n = r.len;
				// a %z that does not fit leaves nothing (C ends the string at i)
				buf += n ? r.s : '';
				i += n;
				if (n === 5 && (buf[i - 5] === '+' || buf[i - 5] === '-')) buf = buf.slice(0, i - 2) + ':' + buf.slice(i - 2, i);
			}
			fmt_dt2str = buf;
		} else if (opt & OPT_RFC2822) {
			fmt_dt2str = '%a, %d %b %Y %H:%M:%S %z';
		} else {
			fmt_dt2str = '%a %b %e %H:%M:%S %Z %Y';
		}
	}

	let date_buf = '';
	if (fmt_dt2str !== '') date_buf = strftime(COMMON_BUFSIZE, fmt_dt2str, tm_time).s;
	puts(date_buf);
	return 0;
}

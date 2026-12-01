// Comparisons of the parse-datetime.y port (parse-datetime.ts) against GNU:
// coreutils date -f, which runs the same gnulib parse_datetime, and
// findutils 4.10.0 /usr/bin/find -newermt for the end-to-end checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { parse_datetime, makeTimeZone } = await import('./parse-datetime.ts');

const hostZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
// A line date -f prints for no input below, so it marks each case's end.
const SENTINEL = '@1234567';
const SENTINEL_OUT = '1234567.000000000';

const env = (tz) => {
	const e = { LC_ALL: 'C', PATH: '/usr/bin:/bin' };
	if (tz !== undefined) e.TZ = tz;
	return e;
};

// Date.now has millisecond resolution: round down before the run and up
// after it so the two readings bracket date's clock_gettime.
const nowTs = (up) => {
	const ms = Date.now() + (up ? 1 : 0);
	return { sec: Math.floor(ms / 1000), nsec: (ms % 1000) * 1000000 };
};

const fmt = (r) => (r ? `${r.sec}.${String(r.nsec).padStart(9, '0')}` : null);
const cmp = (a, b) => (a.sec - b.sec) || (a.nsec - b.nsec);
const parseOut = (s) => {
	const [sec, nsec] = s.split('.');
	return { sec: Number(sec), nsec: Number(nsec) };
};

// Every case through one date -f run: result per case, null when date
// rejected it.
function gnuDates(cases, tz) {
	const input = cases.map((c) => c + '\n' + SENTINEL + '\n').join('');
	const before = nowTs(false);
	const r = spawnSync('/usr/bin/date', ['-f', '-', '+%s.%N'], { input: Buffer.from(input, 'latin1'), env: env(tz) });
	const after = nowTs(true);
	const lines = r.stdout.toString('latin1').split('\n');
	const out = [];
	let i = 0;
	for (let k = 0; k < cases.length; k++) {
		if (lines[i] === SENTINEL_OUT) {
			out.push(null);
			i++;
		} else {
			out.push(lines[i]);
			i += 2;
		}
	}
	return { out, before, after };
}

// Cases whose answer does not depend on the clock beyond the current date.
const absolute = [
	'2024-02-29', '2023-02-29', '2023-02-30', '2024-02-30', '2024-13-01', '2024-00-10', '2024-01-00', '2024-01-32',
	'2024-12-31 23:59:59', '2024-12-31 23:59:60', '2024-06-15T12:34:56', '2024-06-15T12:34:56Z',
	'2024-06-15T12:34:56.123456789Z', '2024-06-15T12:34:56,5+05:30', '2024-06-15 12:34:56 -07:00', '2024-06-15 12:34 +0530',
	'2024-06-15 12:34:56.9999999999 UTC', '2024-06-15 12 UTC', '2024-06-15T12', '2024-06-15T12+01', '2024-06-15T12:30-0330',
	'20240615', '20240615 1230', '20240615T1230', '2024-06-15 +2 days', '2024-06-15 2 days ago', '20240615 +1 day',
	'20240615 1 day', '2024-06-15 1230', '2024-06-15 12', '02/29/2024', '02/29/24', '2/29/69', '1/1/68', '1/2/3',
	'1/2/99', '1/2/100', '1/2/0069', '2024/02/29', '69-01-01', '68-01-01', '0-01-01', '29 Feb 2024', 'Feb 29 2024',
	'Feb 29, 2024', 'February 29, 2024 10:00 PM', '29-Feb-2024', 'FEB-29-2024', '29-feb-24', 'Thu Feb 29 10:00:00 UTC 2024',
	'Thu, 29 Feb 2024 10:00:00 +0000', 'Thu Feb 29 2024 10:00:00 GMT+0100', 'Thu Feb 29 2024 10:00:00 GMT-02:30',
	'Sat Jun 15 10:00:00 2024', '15 June 2024 10:00:00.5 +0100', 'Sept 3 2024', 'Jan. 5 2024', 'jan 5 2024 10:00 a.m.',
	'2024-06-15 12am', '2024-06-15 12pm', '2024-06-15 12:30 A.M.', '2024-06-15 0am', '2024-06-15 13pm',
	'2024-06-15 25:00', '2024-06-15 24:00', '2024-06-15 23:59:59.5', '2024-06-15 10:00 pm', '2024-06-15 22:00 pm',
	'2024-06-15 10:00:00 PM', '2024-06-15 10 pm', '2024-06-15 10:61', '2024-06-15 10:30:61',
	'@0', '@-1', '@-1.5', '@1700000000.123', '@+5', '@ 5', '@-0.0000000001', '@9223372036854775807',
	'@9223372036854775808', '@-9223372036854775808', '@1,5', '@1.', '@',
	'1970-01-01 00:00 UTC', '1969-12-31 23:59:59 UTC', '1900-01-01', '1883-11-18 12:00', '0001-01-01 UTC', '9999-12-31 UTC',
	'1000000-01-01 UTC', '2038-01-19 03:14:08 UTC', '1960-07-01 12:00', '1960-01-01 12:00', '2006-03-20 12:00',
	'2006-04-10 12:00', '1975-01-15 12:00', '1944-06-06 06:30',
	'2024-06-15 EST', '2024-06-15 EDT', '2024-06-15 10:00 EST', '2024-06-15 10:00 EDT', '2024-01-15 10:00 EDT',
	'2024-06-15 10:00 CET', '2024-06-15 10:00 CEST', '2024-06-15 10:00 IST', '2024-06-15 10:00 JST', '2024-06-15 10:00 NZDT',
	'2024-06-15 10:00 BST', '2024-06-15 10:00 GMT', '2024-06-15 10:00 UT', '2024-06-15 10:00 MSK', '2024-06-15 10:00 NST',
	'2024-06-15 10:00 E.S.T.', '2024-06-15 10:00 HKT', '2024-06-15 10:00 AEST', '2024-06-15 10:00 EST DST',
	'2024-06-15 10:00 CST DST', '2024-06-15 10:00 DST', '2024-06-15 10:00 J', '2024-06-15 10:00 Z', '2024-06-15 10:00 A',
	'2024-06-15 10:00 M', '2024-06-15 10:00 Y', '2024-06-15 10:00 T', '2024-06-15T10:00 T', '2024-06-15 10:00 UTC+3',
	'2024-06-15 10:00 UTC-0230', '2024-06-15 10:00 UTC+25', '2024-06-15 10:00 +24', '2024-06-15 10:00 +2400',
	'2024-06-15 10:00 +2401', '2024-06-15 10:00 -24:00', '2024-06-15 10:00 +5:30', '2024-06-15 10:00 EST +1 hour',
	'2024-06-15 10:00 Z +1 hour', '2024-06-15 10:00 T +2 days',
	'2024-06-15 10:00:00 Z +1 hour', '2024-06-15 10:00 1 hour ago', '2024-06-15 tomorrow', '2024-06-15 yesterday',
	'2024-06-15 next week', '2024-06-15 last year', '2024-06-15 third month', '2024-06-15 3 days hence',
	'2024-02-29 +1 year', '2024-01-31 +1 month', '2024-03-31 -1 month', '2024-06-15 fortnight', '2024-06-15 2 fortnights ago',
	'2024-06-15 10:00 +1.5 seconds', '2024-06-15 10:00 -1.5 sec', '2024-06-15 10:00 1.25 secs ago',
	'2024-06-15 10:00 0.9 sec 0.9 sec 0.9 sec', '2024-06-15 10:00 0.9 sec 0.9 sec', '2024-06-15 10:00 9999999999999999999 days',
	'2024-06-15 1000000000000000000 days', '2024-06-15 10:00 99999999999 hours', '2024-06-15 10:00 2562047788015215 hours',
	'2024-06-15 10:00 -45 minutes 30 seconds', '2024-06-15 10:00 +1 min -1 sec', '2024-06-15 last day next day',
	'Thursday 2024-02-29', 'Friday 2024-02-29', '2024-06-15 10:00 10:00', '2024-06-15 2024-06-16', 'EST EDT',
	'2024-06-15 10:00 UTC UTC', '2024-06-15 Monday Tuesday', '2024-06-15 DST DST',
	'Jun 2024', '15 Jun', 'Jun 15 10:00 2025', '06/15 2025', '2024-6-5', '2024 Jun 15', '15 Jun 2024 1230',
	'2024-03-10 02:30', '2024-03-10 02:30 +1 hour', '2024-03-10 02:30 EST', '2024-03-10 02:30 EDT', '2024-03-10 03:30',
	'2024-11-03 01:30', '2024-11-03 01:30 EDT', '2024-11-03 01:30 EST', '2024-11-03 00:30 +1 day', '2024-11-02 01:30 +1 day',
	'2024-03-09 02:30 +1 day', '2024-03-31 02:30', '2024-10-27 01:30', '2024-10-06 02:30', '2024-04-07 02:30',
	'garbage', '', ' ', '  2024-06-15  ', '2024-06-15 (comment) 10:00', '2024-06-15 ((nested) more) 10:00',
	'2024-06-15 (unterminated', '2024-06-15 )', '2024-06-15 \xe9', '2024.06.15', '2024-06-15 -', '- 2024-06-15', '+',
	'TZ="Asia/Tokyo" 2024-06-15 10:00', 'TZ="UTC0" 2024-06-15', 'TZ="XXX-3" 2024-06-15', ' TZ="XXX-3"2024-06-15',
	'TZ="EST5EDT,M3.2.0,M11.1.0" 2024-07-01 12:00', 'TZ="bad\\x" 2024-06-15', 'TZ="a\\"b" 2024-06-15', 'TZ="" 2024-06-15',
	'TZ="Europe/London" 2024-07-01 12:00 BST', 'TZ="America/New_York"', 'TZ="unterminated 2024', 'tz="UTC0" 2024',
	'Wednesdayyyyyyyyyyyyyyyyy 2024-06-15', 'Tues 2024-06-18', 'wednes', 'thur 2024-06-20', 'sun.', 'Mon,',
	'12', '1', '123', '1230', '12345', '123456', '1234567', '20240615123', '0', '00', '2400', '2360',
	'10:00', '10:00:30.25', '10:00 tomorrow', 'today 10:00', '10am tomorrow', 'noon', 'midnight', 'second', 'this',
	'year', 'month', 'week', 'hour', 'min', 'sec', '5 years', '-5 years', 'first year', 'twelfth month', 'eighth hour',
	'1 year 2 months 3 days 4 hours 5 minutes 6 seconds ago', '2024-06-15 +1 week -7 days', 'J', 'T', 'TZ', 'DST',
];

// Cases relative to the current time.
const relative = [
	'now', 'today', 'yesterday', 'tomorrow', '1 day ago', '+2 weeks', 'last month', 'next year', '-1 hour',
	'3 hours ago 15 minutes ago', 'now 1 sec', '1 sec ago', 'mon', 'monday', 'this monday', 'last monday', 'next monday',
	'first monday', 'third friday', '2 monday', 'sunday', 'saturday', 'last sunday', 'next saturday 10:00',
	'friday UTC', 'friday EST', '12 tuesday', '-1 tuesday', 'next tuesday ago', '1.5 seconds', '+0.000000001 sec',
	'yesterday 23:59:59.999999999', 'tomorrow 00:00', '24 hours', '1440 minutes ago', 'fortnight ago', 'now UTC',
	'now EST', 'now +0100', 'hence', 'ago', 'last', 'next', 'twelfth friday',
];

const scenarios = [
	{ label: 'TZ=UTC', tz: 'UTC' },
	{ label: 'TZ=EST5EDT', tz: 'EST5EDT' },
	{ label: 'TZ=America/New_York', tz: 'America/New_York' },
	{ label: 'TZ=Asia/Kolkata', tz: 'Asia/Kolkata' },
	{ label: 'TZ=XXX-3', tz: 'XXX-3' },
	{ label: 'TZ=EST5EDT,M3.2.0,M11.1.0', tz: 'EST5EDT,M3.2.0,M11.1.0' },
	{ label: 'TZ=AEST-10AEDT,M10.1.0,M4.1.0/3', tz: 'AEST-10AEDT,M10.1.0,M4.1.0/3' },
	{ label: 'TZ=CST6CDT', tz: 'CST6CDT' },
	{ label: 'TZ=Europe/London', tz: 'Europe/London' },
	{ label: 'TZ=Australia/Sydney', tz: 'Australia/Sydney' },
	{ label: 'TZ=UTC0', tz: 'UTC0' },
	{ label: 'TZ=:UTC', tz: ':UTC' },
	{ label: 'TZ=GMT', tz: 'GMT' },
	// date with TZ unset uses the host's /etc/localtime; the port gets the
	// same zone by name.
	{ label: `TZ unset (host ${hostZone})`, tz: undefined, ours: hostZone },
];

let comparisons = 0;

// GNU's answer must be the port's answer for a "now" between the clock
// readings taken before and after date ran.
function check(label, cases, tz, ours) {
	const zone = makeTimeZone(ours ?? tz);
	const { out, before, after } = gnuDates(cases, tz);
	const failures = [];
	// date -f formats the sentinel with %s, which is a mktime call, right
	// before each case; glibc's mktime keeps its last UTC offset as the
	// next first guess, and that guess picks the side of a fall-back
	// overlap. Make the same call before each parse.
	const sentinelTm = () => zone.mktime(zone.localtime(1234567));
	cases.forEach((c, i) => {
		comparisons++;
		sentinelTm();
		const lo = parse_datetime(c, before, zone);
		sentinelTm();
		const hi = parse_datetime(c, after, zone);
		const g = out[i];
		let ok;
		if (g === '') {
			// GNU parsed it but cannot print a time that far out; the port
			// holds it as a double (see the precision note in the report).
			ok = lo !== null && hi !== null;
		} else if (g === null) {
			ok = lo === null || hi === null;
		} else if (lo === null || hi === null) {
			ok = false;
		} else {
			const gv = parseOut(g);
			ok = (cmp(lo, gv) <= 0 && cmp(gv, hi) <= 0) || fmt(lo) === g || fmt(hi) === g;
		}
		if (!ok) failures.push(`${JSON.stringify(c)}: GNU ${g} port ${fmt(lo)} .. ${fmt(hi)}`);
	});
	assert.deepEqual(failures, [], `${label}: ${failures.length} mismatches`);
}

for (const s of scenarios) {
	test(`absolute strings under ${s.label}`, () => check(s.label, absolute, s.tz, s.ours));
	test(`relative strings under ${s.label}`, () => check(s.label, relative, s.tz, s.ours));
}

test('unset TZ is UTC on the guest', () => {
	const unset = makeTimeZone(undefined);
	const utc = makeTimeZone('UTC0');
	const now = { sec: 1718445600, nsec: 123 };
	for (const c of absolute) {
		comparisons++;
		assert.deepEqual(parse_datetime(c, now, unset), parse_datetime(c, now, utc), c);
	}
	// TZ="" reads as UTC too.
	check('TZ=""', absolute, '', '');
});

test('fixed now: relative items from a given reference time', () => {
	// 2024-06-15 10:20:30.5 UTC, a Saturday.
	const now = { sec: 1718446830, nsec: 500000000 };
	const z = makeTimeZone('UTC');
	const expect = {
		'now': '1718446830.500000000',
		'today': '1718446830.500000000',
		'yesterday': '1718360430.500000000',
		'1 day ago': '1718360430.500000000',
		'next tuesday': '1718668800.000000000',
		'last saturday': '1717804800.000000000',
		'this saturday': '1718409600.000000000',
		'saturday': '1718409600.000000000',
		'10:00': '1718445600.000000000',
		'': '1718409600.000000000',
		'+1.25 sec': '1718446831.750000000',
		'-0.75 sec': '1718446829.750000000',
		'midnight': null,
	};
	for (const [c, want] of Object.entries(expect)) {
		comparisons++;
		assert.equal(fmt(parse_datetime(c, now, z)), want, c);
	}
});

test('time zone objects', () => {
	const ny = makeTimeZone('America/New_York');
	const t = ny.localtime(1718446830);
	assert.deepEqual([t.year, t.mon, t.mday, t.hour, t.min, t.sec, t.wday, t.yday, t.isdst, t.gmtoff, t.zone],
		[124, 5, 15, 6, 20, 30, 6, 166, 1, -14400, 'EDT']);
	const tm = { sec: 30, min: 20, hour: 6, mday: 15, mon: 5, year: 124, wday: -1, yday: -1, isdst: -1, gmtoff: 0, zone: '' };
	assert.equal(ny.mktime(tm), 1718446830);
	assert.equal(tm.zone, 'EDT');
	const kol = makeTimeZone('Asia/Kolkata').localtime(0);
	assert.deepEqual([kol.hour, kol.min, kol.gmtoff, kol.zone], [5, 30, 19800, 'IST']);
	const xxx = makeTimeZone('XXX-3').localtime(0);
	assert.deepEqual([xxx.hour, xxx.gmtoff, xxx.zone], [3, 10800, 'XXX']);
	const bad = { sec: 0, min: 0, hour: 0, mday: 1, mon: 12, year: 2147483647, wday: -1, yday: -1, isdst: -1, gmtoff: 0, zone: '' };
	assert.equal(makeTimeZone('UTC').mktime(bad), null);
	assert.equal(bad.wday, -1);
	assert.throws(() => makeTimeZone('UTC').localtime(9e18), RangeError);
	comparisons += 6;
});

// find -newermt over files with known mtimes, and its message for strings
// parse_datetime refuses.
test('end to end with /usr/bin/find -newermt', () => {
	const dir = mkdtempSync(join(tmpdir(), 'pdt-'));
	try {
		const files = {
			a: [1709200000, 0], b: [1718445600, 0], c: [1718445600, 500000000], d: [1718449200, 0],
			e: [1000000000, 0], f: [1893456000, 0], g: [-100000, 0], h: [1718409600, 0],
		};
		for (const [name, [sec, nsec]] of Object.entries(files)) {
			const p = join(dir, name);
			writeFileSync(p, '');
			spawnSync('/usr/bin/touch', ['-m', '-d', `@${sec}.${String(nsec).padStart(9, '0')}`, p], { env: env('UTC') });
		}
		const valid = [
			'2024-06-15 10:00 UTC', '2024-06-15 10:00:00.25 UTC', '2024-06-15 06:00', '2024-06-15', 'Feb 29 2024',
			'@1718445600', '@1718445600.5', '1970-01-01', '2030-01-01 +1 year', '2024-06-15 TZ', 'TZ="Asia/Kolkata" 2024-06-15 15:30',
			'2001-09-09 01:46:40 UTC', '2001-09-09 01:46:39 UTC', '1969-12-30 UTC', '2024-06-15T11:00:00+01:00',
		];
		// find quotes backslashes in its message, so these avoid them.
		const invalid = ['2023-02-30', 'garbage', 'midnight', '25:00', '2024-06-15 10:00 10:00', 'TZ="unterminated 2024', '2024-13-01', '@9223372036854775808'];
		for (const tz of ['UTC', 'America/New_York', 'Asia/Kolkata', 'EST5EDT']) {
			const zone = makeTimeZone(tz);
			for (const s of [...valid, ...invalid]) {
				comparisons++;
				const r = spawnSync('/usr/bin/find', [dir, '-newermt', s, '-type', 'f', '-printf', '%f\n'], { env: env(tz), argv0: 'find' });
				const ours = parse_datetime(s, { sec: Math.floor(Date.now() / 1000), nsec: 0 }, zone);
				if (r.status !== 0) {
					assert.equal(ours, null, `${tz} ${s}: find refused it`);
					assert.equal(r.stderr.toString(), `find: I cannot figure out how to interpret '${s}' as a date or time\n`);
					continue;
				}
				assert.notEqual(ours, null, `${tz} ${s}: find accepted it`);
				const want = Object.entries(files)
					.filter(([, [sec, nsec]]) => sec > ours.sec || (sec === ours.sec && nsec > ours.nsec))
					.map(([n]) => n).sort();
				assert.deepEqual(r.stdout.toString().split('\n').filter(Boolean).sort(), want, `${tz} ${s}`);
			}
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('comparison count', () => {
	assert.ok(comparisons >= 300, `${comparisons} comparisons`);
	console.log(`# ${comparisons} comparisons`);
});

// Byte comparisons of format.ts (glibc printf and strftime, gnulib
// human_readable, filemode and nstrftime) and listfile.ts (find -ls)
// against this host: glibc 2.41 called through python3 ctypes,
// /usr/bin/printf, /usr/bin/date, /usr/bin/ls, /usr/bin/du and GNU findutils
// 4.10.0 /usr/bin/find, all in the C locale.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, chmod, symlink, link, utimes, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';

process.env.TZ = 'UTC';
const { nodeSystem } = await import('./system-node.mjs');
const F = await import('./format.ts');
const { list_file, createListState } = await import('./listfile.ts');
const { Stream } = await import('./lib.ts');

const latin1 = s => Buffer.from(s, 'latin1');
const S = b => Buffer.from(b).toString('latin1');

// glibc through ctypes: snprintf with one typed argument, and strftime on
// a struct tm that glibc's own localtime_r filled (or one given field by
// field). JSON in on stdin, JSON out; strings travel as latin1.
const ORACLE = String.raw`
import ctypes, json, os, sys
libc = ctypes.CDLL('libc.so.6')
class TM(ctypes.Structure):
    _fields_ = [('sec', ctypes.c_int), ('min', ctypes.c_int), ('hour', ctypes.c_int), ('mday', ctypes.c_int),
                ('mon', ctypes.c_int), ('year', ctypes.c_int), ('wday', ctypes.c_int), ('yday', ctypes.c_int),
                ('isdst', ctypes.c_int), ('gmtoff', ctypes.c_long), ('zone', ctypes.c_char_p)]
req = json.load(sys.stdin)
res = {'printf': [], 'strftime': []}
buf = ctypes.create_string_buffer(1 << 16)
for fmt, kind, val in req.get('printf', []):
    f = fmt.encode('latin1')
    if kind == 'i': a = ctypes.c_int(int(val))
    elif kind == 'u': a = ctypes.c_uint(int(val))
    elif kind == 'll': a = ctypes.c_longlong(int(val))
    elif kind == 'ull': a = ctypes.c_ulonglong(int(val))
    elif kind == 'd': a = ctypes.c_double(float(val))
    elif kind == 's': a = val.encode('latin1')
    else: a = None
    n = libc.snprintf(buf, len(buf), f, a) if a is not None else libc.snprintf(buf, len(buf), f)
    res['printf'].append(buf.raw[:n].decode('latin1'))
for job in req.get('strftime', []):
    os.environ['TZ'] = job['tz']
    libc.tzset()
    tm = TM()
    if 'tm' in job:
        t = job['tm']
        zone = ctypes.c_char_p(t['zone'].encode('latin1'))
        tm = TM(t['sec'], t['min'], t['hour'], t['mday'], t['mon'], t['year'], t['wday'], t['yday'], t['isdst'], t['gmtoff'], zone.value)
    else:
        t = ctypes.c_long(job['epoch'])
        libc.localtime_r(ctypes.byref(t), ctypes.byref(tm))
    fields = {k: getattr(tm, k) for k, _ in TM._fields_}
    fields['zone'] = (tm.zone or b'').decode('latin1')
    outs = []
    for fmt in job['fmts']:
        n = libc.strftime(buf, len(buf), fmt.encode('latin1'), ctypes.byref(tm))
        outs.append(buf.raw[:n].decode('latin1'))
    res['strftime'].append({'tm': fields, 'out': outs})
json.dump(res, sys.stdout)
`;
function oracle(req) {
	const r = spawnSync('python3', ['-I', '-c', ORACLE], { input: JSON.stringify(req), env: { LC_ALL: 'C', PATH: '/usr/bin:/bin' }, maxBuffer: 1 << 26 });
	if (r.status !== 0) throw new Error('oracle failed: ' + r.stderr);
	return JSON.parse(r.stdout.toString());
}

let compared = 0;
const eq = (actual, expected, what) => {
	compared++;
	assert.equal(JSON.stringify(actual), JSON.stringify(expected), what);
};
after(() => console.log('# comparisons: ' + compared));

// --- cprintf -----------------------------------------------------------

test('cprintf matches glibc snprintf', () => {
	const cases = [];
	const flagSets = ['', '-', '+', ' ', '#', '0', '-0', '+0', ' 0', '#0', '-#', '+ ', '-+#0'];
	const widths = ['', '1', '5', '12'];
	const precs = ['', '.0', '.1', '.3', '.10'];
	const ints = [0, 1, -1, 7, 8, 42, -42, 255, 4096, 2147483647, -2147483648, 123456789];
	for (const conv of ['d', 'i', 'o', 'u', 'x', 'X']) {
		for (const fl of flagSets) for (const w of widths) for (const p of precs) {
			const v = ints[(fl.length * 7 + w.length * 3 + p.length + conv.charCodeAt(0)) % ints.length];
			cases.push(['[%' + fl + w + p + conv + ']', 'i', v]);
		}
		for (const v of ints) cases.push(['%' + conv, 'i', v]);
	}
	// 64-bit values through the l and ll modifiers, and through no
	// modifier as uintmax_t (the port's documented extension, oracle ll).
	const bigs = ['0', '4294967295', '4294967296', '9007199254740993', '18446744073709551615', '9223372036854775807'];
	for (const conv of ['o', 'u', 'x']) for (const b of bigs) {
		cases.push(['%ll' + conv, 'ull', b, BigInt(b), '%ll' + conv]);
		cases.push(['%#25l' + conv, 'ull', b, BigInt(b), '%#25l' + conv]);
		cases.push(['%' + conv, 'ull', b, BigInt(b), '%ll' + conv]);
	}
	for (const b of ['-9223372036854775808', '-1', '9223372036854775807']) {
		cases.push(['%lld', 'll', b, BigInt(b), '%lld']);
		cases.push(['%+30d', 'll', b, BigInt(b), '%+30lld']);
	}
	const doubles = [0, -0, 1, -1, 0.5, 1.5, 2.5, 3.5, 0.1, 1 / 3, 2 / 3, 123.456, 1e-5, 1e-4, 9.9999e-5, 99999.95, 999999.5, 1e6, 1e15, 1e16,
		1e21, 1e100, 1e300, 1.7976931348623157e308, 5e-324, 2.2250738585072014e-308, 123456789, 0.000123456, 9.5, 0.95, 0.095, 8.0,
		Infinity, -Infinity, NaN];
	for (const conv of ['e', 'E', 'f', 'F', 'g', 'G']) {
		for (const v of doubles) cases.push(['%' + conv, 'd', v]);
		for (const fl of ['', '-', '+', ' ', '#', '0', '+0', '-#', '#0']) for (const w of ['', '8', '15']) for (const p of ['', '.0', '.2', '.17']) {
			const v = doubles[(fl.length * 11 + w.length * 5 + p.length * 3 + conv.charCodeAt(0)) % doubles.length];
			cases.push(['<%' + fl + w + p + conv + '>', 'd', v]);
		}
	}
	for (const v of doubles) for (const p of ['.0', '.1', '.3', '.6', '.12', '.20', '.40']) cases.push(['%' + p + 'g', 'd', v]);
	for (const p of ['', '.30', '.60']) cases.push(['%' + p + 'f', 'd', 0.1]);
	cases.push(['%.20e', 'd', 5e-324], ['%f', 'd', 1e300], ['%.400f', 'd', 5e-324]);
	// %s: the '0' flag pads with spaces, precision cuts bytes.
	const strs = ['', 'a', 'hello', 'h\xe9llo w\xf6rld', '12345678901234567890', '-12', 'a\tb\nc'];
	for (const s of strs) for (const fl of ['', '-', '0', '#', ' ', '+', '-0']) for (const w of ['', '3', '10']) for (const p of ['', '.0', '.2', '.8']) {
		cases.push(['|%' + fl + w + p + 's|', 's', s]);
	}
	for (const c of [65, 0x7a, 0xe9, 32]) for (const f of ['%c', '%5c', '%-5c', '%05c', '%.0c', '[%-3.2c]']) cases.push([f, 'i', c]);
	// find's segments: literal prefix and %% in the same format.
	cases.push(['abc%%def', '', null], ['%-5%', '', null], ['%05%x', '', null], ['100%% of %s', 's', 'it'], ['pre fix %+05d post', 'i', 3]);

	const res = oracle({ printf: cases.map(c => [c[4] ?? c[0], c[1], typeof c[2] === 'number' && (!Number.isFinite(c[2]) || Object.is(c[2], -0)) ? (Object.is(c[2], -0) ? '-0' : String(c[2])) : c[2]]) }).printf;
	cases.forEach((c, i) => {
		const arg = c.length > 3 ? c[3] : c[1] === '' ? undefined : c[2];
		eq(F.cprintf(c[0], arg), res[i], JSON.stringify(c, (k, v) => typeof v === 'bigint' ? String(v) : v));
	});
});

test('cprintf matches /usr/bin/printf', () => {
	// coreutils printf hands each directive to the C library printf (as
	// intmax_t for integers, long double for floats), so exact values and
	// 64-bit integers compare directly.
	const cases = [
		['%d', '42', 42], ['%5d', '-42', -42], ['%-8dx', '7', 7], ['%+05d', '3', 3], ['% d', '3', 3], ['%.4d', '12', 12],
		['%o', '493', 493], ['%#o', '493', 493], ['%#o', '0', 0], ['%#10.6o', '8', 8], ['%x', '255', 255], ['%#X', '255', 255],
		['%u', '18446744073709551615', 18446744073709551615n], ['%d', '9223372036854775807', 9223372036854775807n],
		['%d', '-9223372036854775808', -9223372036854775808n], ['%o', '18446744073709551615', 18446744073709551615n],
		['%20u', '4294967296', 4294967296], ['%-20u|', '9007199254740993', 9007199254740993n],
		['%g', '0.5', 0.5], ['%g', '1024', 1024], ['%g', '1048576', 1048576], ['%#g', '2', 2], ['%.3g', '0.125', 0.125],
		['%e', '1024', 1024], ['%.0e', '2.5', 2.5], ['%f', '0.25', 0.25], ['%.1f', '0.25', 0.25], ['%010.3f', '-1.5', -1.5],
		['%G', '1e-10', 1e-10], ['%g', '1e+20', 1e20], ['%g', '0', 0], ['%+.2e', '65536', 65536],
		['%s', 'abc', 'abc'], ['%10s|', 'abc', 'abc'], ['%-10s|', 'abc', 'abc'], ['%.2s', 'abc', 'abc'],
		['%c', 'A', 65], ['%5c|', 'B', 66],
	];
	for (const [fmt, arg, value] of cases) {
		const want = S(execFileSync('/usr/bin/printf', [fmt, arg], { env: { LC_ALL: 'C' } }));
		eq(F.cprintf(fmt, value), want, fmt + ' ' + arg);
	}
});

// --- human_readable ----------------------------------------------------

test('human_readable matches ls and du block size printing', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'fmt-hr-'));
	try {
		const sizes = [0, 1, 2, 511, 512, 513, 999, 1000, 1001, 1023, 1024, 1025, 1536, 2047, 4095, 4096, 4097, 9999, 10239, 10240, 10241,
			99999, 102400, 1000000, 1048575, 1048576, 1048577, 1572864, 10485760, 123456789, 999999999, 1073741824, 5000000000];
		const files = [];
		for (const n of sizes) {
			const p = join(dir, 'f' + n);
			await writeFile(p, '');
			if (n > 0) {
				// Mostly sparse so a 5 GB file costs nothing; a little real
				// data gives st_blocks varied values.
				await truncate(p, n);
				if (n % 3 === 0 && n < 20000000) await writeFile(p, Buffer.alloc(n, 1));
			}
			files.push(p);
		}
		const { sys } = nodeSystem({ cwd: dir });
		const stats = [];
		for (const p of files) stats.push(await sys.lstat(p));
		// ls -l --block-size: human_readable (st_size, opts, 1, B).
		// ls -s --block-size: human_readable (st_blocks, opts, 512, B), the
		// floating point path when neither size divides the other.
		const blockSizes = [
			['1', 0, 1], ['512', 0, 512], ['1000', 0, 1000], ['1024', 0, 1024], ['3', 0, 3], ['4097', 0, 4097],
			// humblock: a suffix without leading digits also asks for the
			// SI suffix in the output ("K"), "1K" is only a size.
			['1K', 0, 1024], ['2K', 0, 2048], ['1kB', 0, 1000], ['1MiB', 0, 1048576],
			['K', F.human_SI | F.human_base_1024, 1024], ['KB', F.human_SI | F.human_B, 1000],
			['KiB', F.human_SI | F.human_B | F.human_base_1024, 1024], ['M', F.human_SI | F.human_base_1024, 1048576],
			['MB', F.human_SI | F.human_B, 1000000], ['kB', F.human_SI | F.human_B, 1000], ['G', F.human_SI | F.human_base_1024, 1073741824],
			["'1", F.human_group_digits, 1], ["'K", F.human_group_digits | F.human_SI | F.human_base_1024, 1024],
		];
		for (const [spec, opts, bs] of blockSizes) {
			const l = S(execFileSync('/usr/bin/ls', ['-1lgGdU', '--time-style=+', '--block-size=' + spec, ...files], { env: { LC_ALL: 'C', TZ: 'UTC' } })).split('\n');
			const s = S(execFileSync('/usr/bin/ls', ['-1sdU', '--block-size=' + spec, ...files], { env: { LC_ALL: 'C' } })).split('\n');
			stats.forEach((st, i) => {
				eq(l[i].split(/ +/)[2], F.human_readable(st.size, opts, 1, bs), 'ls -l --block-size=' + spec + ' ' + files[i]);
				eq(s[i].trim().split(' ')[0], F.human_readable(st.blocks, opts, 512, bs), 'ls -s --block-size=' + spec + ' ' + files[i]);
			});
		}
		// -h and --si autoscale; ls rounds up (human_ceiling).
		for (const [flag, opts] of [['-h', F.human_autoscale | F.human_SI | F.human_base_1024], ['--si', F.human_autoscale | F.human_SI]]) {
			const l = S(execFileSync('/usr/bin/ls', ['-1lgGdU', '--time-style=+', flag, ...files], { env: { LC_ALL: 'C' } })).split('\n');
			const s = S(execFileSync('/usr/bin/ls', ['-1sdU', flag, ...files], { env: { LC_ALL: 'C' } })).split('\n');
			stats.forEach((st, i) => {
				eq(l[i].split(/ +/)[2], F.human_readable(st.size, opts, 1, 1), 'ls -l ' + flag + ' ' + files[i]);
				eq(s[i].trim().split(' ')[0], F.human_readable(st.blocks, opts, 512, 1), 'ls -s ' + flag + ' ' + files[i]);
			});
			const d = S(execFileSync('/usr/bin/du', ['--apparent-size', flag, ...files], { env: { LC_ALL: 'C' } })).split('\n');
			stats.forEach((st, i) => eq(d[i].split('\t')[0], F.human_readable(st.size, opts, 1, 1), 'du --apparent-size ' + flag + ' ' + files[i]));
		}
		// find -printf %k %b %s: human_ceiling from 512-byte blocks.
		const fp = S(execFileSync('/usr/bin/find', [...files, '-maxdepth', '0', '-printf', '%k %b %s\n'], { env: { LC_ALL: 'C', PATH: '/usr/bin:/bin' } })).split('\n');
		stats.forEach((st, i) => {
			const want = F.human_readable(st.blocks, F.human_ceiling, 512, 1024) + ' ' + F.human_readable(st.blocks, F.human_ceiling, 512, 512)
				+ ' ' + F.human_readable(st.size, F.human_ceiling, 1, 1);
			eq(fp[i], want, 'find -printf %k %b %s ' + files[i]);
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('human_readable rounding styles and suffixes by hand', () => {
	const A = F.human_autoscale | F.human_SI | F.human_base_1024;
	const cases = [
		[[1023, A, 1, 1], '1023'], [[1024, A, 1, 1], '1.0K'], [[1025, A, 1, 1], '1.1K'], [[1025, A | F.human_floor, 1, 1], '1.0K'],
		[[1025, A | F.human_round_to_nearest, 1, 1], '1.0K'], [[1075, A | F.human_round_to_nearest, 1, 1], '1.0K'],
		[[1076, A | F.human_round_to_nearest, 1, 1], '1.1K'], [[1024, A | F.human_suppress_point_zero, 1, 1], '1K'],
		[[10240, A, 1, 1], '10K'], [[1048575, A, 1, 1], '1.0M'], [[1048575, A | F.human_floor, 1, 1], '1023K'],
		[[1024, A | F.human_space_before_unit, 1, 1], '1.0 K'], [[1024, A | F.human_B, 1, 1], '1.0KiB'],
		[[1000, F.human_autoscale | F.human_SI, 1, 1], '1.0k'], [[1000, F.human_autoscale | F.human_SI | F.human_B, 1, 1], '1.0kB'],
		[[5, F.human_SI | F.human_B | F.human_space_before_unit, 1, 1], '5 B'], [[18446744073709551615n, A, 1, 1], '16E'],
		[[18446744073709551615n, F.human_ceiling, 1, 1], '18446744073709551615'], [[-1, F.human_ceiling, 1, 1], '18446744073709551615'],
		[[3, F.human_ceiling, 512, 1024], '2'], [[3, F.human_floor, 512, 1024], '1'], [[3, F.human_round_to_nearest, 512, 1024], '2'],
		[[1, F.human_round_to_nearest, 512, 1024], '0'], [[1234567, F.human_group_digits, 1, 1], '1234567'],
		[[2n ** 63n, F.human_ceiling, 4, 1], '36893488147419103232'],
	];
	for (const [args, want] of cases) eq(F.human_readable(...args), want, JSON.stringify(args, (k, v) => typeof v === 'bigint' ? String(v) : v));
});

// --- filemode ----------------------------------------------------------

test('strmode and filemodestring', () => {
	const cases = [
		[0o100644, '-rw-r--r-- '], [0o040755, 'drwxr-xr-x '], [0o120777, 'lrwxrwxrwx '], [0o020666, 'crw-rw-rw- '],
		[0o060660, 'brw-rw---- '], [0o010644, 'prw-r--r-- '], [0o140755, 'srwxr-xr-x '], [0o104755, '-rwsr-xr-x '],
		[0o104644, '-rwSr--r-- '], [0o102755, '-rwxr-sr-x '], [0o102644, '-rw-r-Sr-- '], [0o041777, 'drwxrwxrwt '],
		[0o041776, 'drwxrwxrwT '], [0o107777, '-rwsrwsrwt '], [0o000644, '?rw-r--r-- '], [0o100000, '---------- '],
	];
	for (const [mode, want] of cases) {
		eq(F.strmode(mode), want, mode.toString(8));
		eq(F.filemodestring({ mode }), want, mode.toString(8));
	}
});

// --- strftime ----------------------------------------------------------

const LETTERS = 'aAbBcCdDeEfFgGhHiIjJkKlLmMnNoOpPqQrRsStTuUvVwWxXyYzZ+%@1:';
// Every conversion bare, flagged, widened and E/O modified, plus formats
// find builds ("_%k", "%Y-%m-%d+%T") and the corner cases of the parser.
function strftimeFormats() {
	const fmts = [];
	for (const c of LETTERS) {
		fmts.push('%' + c, '_%' + c, '%E' + c, '%O' + c);
		for (const fl of ['_', '-', '0', '^', '#', '+', '^#', '-^', '_5', '-5', '05', '+6', '10', '#12', '^3', '1']) fmts.push('%' + fl + c);
	}
	fmts.push('%Y-%m-%d+%T', '%a %b %e %H:%M:%S %Y', '%b %e %H:%M', '%b %e  %Y', 'plain', '', '%', 'a%', '%5', '%_', '%E', '%-', '%%%',
		'%5%', '%E%', '%::z', '%:::z', '%::::z', '%:x', '%:', '%10:z', '%_10z', '%-10z', '%010z', '%+10z', '%30c', '%-30c', '%_30c',
		'%^c', '%#c', '%#p', '%^p', '%^#p', '%#P', '%^P', '%#Z', '%^Z', '%#a', '%#A', '%#b', '%#B', '%^b', '%10F', '%-10F', '%_12F',
		'%+12F', '%3F', '%12D', '%_12T', '%012r', '%-3S', '%-3e', '%04e', '%_4d', '%3Ey', '%3Oy', '%5Od', '%_5Od', '%-5Od', '%^Ob',
		'%OB', '%Ec', '%Ex', '%EX', '%EC', '%EY', '%10EY', '%Oe', '%Ok', '%OH', '%Om', '%OS', '%Ou', '%OV', '%OW', '%Ow', '%OU',
		'%2147483648d', '%x%X%c', '%n%t', 'x\xc3\xa9y%Y\xe2\x82\xac');
	return fmts.filter(f => !/%(2147483648)/.test(f));
}

// Times spread over the calendar: ISO week edges, leap days, DST edges in
// New York, before 1970, far years, plus odd struct tm values given field
// by field (negative and huge years, hour 0 and 12).
const EPOCHS = [0, 1, 59, 86399, 951782400, 978307199, 1009843200, 1104451200, 1230681600, 1262217600, 1325289600,
	1647154800, 1647158400, 1667714400, 1667718000, 1700000000, 1704067200, 1735603200, -1, -86400, -2208988800, -62135596800,
	253402300799, 4102444800, 1709164800, 1711900800, 1234567890];
const ODD_TMS = [
	{ sec: 5, min: 4, hour: 0, mday: 1, mon: 0, year: -1900, wday: 6, yday: 0, isdst: 0, gmtoff: 0, zone: 'UTC' },
	{ sec: 5, min: 4, hour: 12, mday: 9, mon: 2, year: -1901, wday: 3, yday: 67, isdst: 0, gmtoff: 0, zone: 'UTC' },
	{ sec: 5, min: 4, hour: 13, mday: 31, mon: 11, year: -2000, wday: 0, yday: 364, isdst: 0, gmtoff: 0, zone: 'UTC' },
	{ sec: 60, min: 59, hour: 23, mday: 31, mon: 11, year: 8099, wday: 5, yday: 364, isdst: 0, gmtoff: 0, zone: 'UTC' },
	{ sec: 0, min: 0, hour: 6, mday: 1, mon: 0, year: -901, wday: 1, yday: 0, isdst: 0, gmtoff: 0, zone: 'UTC' },
	{ sec: 0, min: 0, hour: 6, mday: 1, mon: 0, year: -1801, wday: 1, yday: 0, isdst: 0, gmtoff: 0, zone: 'UTC' },
	{ sec: 0, min: 0, hour: 6, mday: 15, mon: 5, year: 99, wday: 2, yday: 165, isdst: -1, gmtoff: 0, zone: '' },
	{ sec: 0, min: 30, hour: 6, mday: 15, mon: 5, year: 120, wday: 1, yday: 166, isdst: 0, gmtoff: 5 * 3600 + 45 * 60 + 7, zone: '+0545', tz: '<+0545>-05:45:07' },
	{ sec: 0, min: 30, hour: 6, mday: 15, mon: 5, year: 120, wday: 1, yday: 166, isdst: 0, gmtoff: -12600, zone: '-0330', tz: '<-0330>03:30' },
	{ sec: 0, min: 30, hour: 6, mday: 15, mon: 5, year: 120, wday: 1, yday: 166, isdst: 0, gmtoff: 0, zone: '-00' },
];

test('strftime matches glibc strftime', () => {
	const fmts = strftimeFormats();
	const jobs = [];
	for (const tz of ['UTC', 'America/New_York', 'Asia/Kathmandu']) for (const epoch of EPOCHS) jobs.push({ tz, epoch, fmts });
	// %s is mktime in the TZ, so each odd tm runs in a zone matching its tm_gmtoff.
	for (const tm of ODD_TMS) jobs.push({ tz: tm.tz ?? 'UTC', tm, fmts });
	const res = oracle({ strftime: jobs }).strftime;
	res.forEach((r, j) => {
		fmts.forEach((fmt, i) => eq(F.strftime(fmt, r.tm), r.out[i], JSON.stringify([fmt, r.tm])));
	});
});

// The decimal seconds EPOCH + NS / 1e9 for date -d @...: a negative time
// with nanoseconds is the next second up minus the fraction.
const when = (epoch, ns) => epoch >= 0 || ns === 0 ? epoch + '.' + String(ns).padStart(9, '0')
	: '-' + Math.abs(epoch + 1) + '.' + String(1e9 - ns).padStart(9, '0');

test('nstrftime matches coreutils date', () => {
	// date rewrites %-N to the clock resolution (adjust_resolution), so it
	// is checked by hand below instead.
	const fmts = strftimeFormats().filter(f => !f.includes('%-N') && !f.endsWith('%') && !/%[-_0^#+]*[0-9]*[EO]?$/.test(f) && !f.includes('%2147483648'));
	// One date run per time zone and time: the formats joined by a line
	// that no directive can produce.
	const SEP = '\n@@SEP@@\n';
	const times = [[0, 0], [1700000000, 123456789], [1700000000, 500000000], [1700000000, 0], [951782400, 1], [-86400, 999999999],
		[1647158400, 120000000], [1735603200, 7], [4102444800, 0]];
	for (const tz of ['UTC', 'America/New_York', 'Asia/Kathmandu']) {
		const tms = oracle({ strftime: times.map(([epoch]) => ({ tz, epoch, fmts: [] })) }).strftime.map(r => r.tm);
		times.forEach(([epoch, ns], k) => {
			const extra = ['%N', '%3N', '%12N', '%_12N', '%-3N', '%^N', '%s.%N', '%T.%N', '%q', '%:z', '%::z', '%:::z', '%+Y', '%+4Y', '%+6Y',
				'%+2C', '%+3G', '%_+5Y', '%-+5Y'];
			const all = [...fmts, ...extra];
			const want = S(execFileSync('/usr/bin/date', ['-d', '@' + when(epoch, ns), Buffer.from('+' + all.join(SEP), 'latin1').toString('utf8')],
				{ env: { LC_ALL: 'C', TZ: tz } })).slice(0, -1).split(SEP);
			assert.equal(want.length, all.length);
			all.forEach((fmt, i) => eq(F.nstrftime(fmt, tms[k], ns), want[i], JSON.stringify([tz, epoch, fmt])));
		});
	}
	// %-N drops trailing zeros (gnulib strftime.c 'N').
	const tm0 = { sec: 0, min: 0, hour: 0, mday: 1, mon: 0, year: 70, wday: 4, yday: 0, isdst: 0, gmtoff: 0, zone: 'UTC' };
	for (const [ns, want] of [[0, '0'], [500000000, '5'], [123456789, '123456789'], [120000000, '12'], [7, '000000007']])
		eq(F.nstrftime('%-N', tm0, ns), want, '%-N ' + ns);
});

// --- list_file ---------------------------------------------------------

const FIND_ENV = { LC_ALL: 'C', TZ: 'UTC', PATH: '/usr/bin:/bin' };

async function lsLike(paths, opts) {
	// The System's localtime follows its own TZ, as glibc's does.
	const { sys, result } = nodeSystem({ cwd: opts.cwd ?? '/', env: { ...FIND_ENV, TZ: process.env.TZ } });
	const out = new Stream(sys.stdout, 'full');
	const state = createListState();
	for (const p of paths) {
		const st = await sys.lstat(p);
		await list_file(sys, out, p, p, st, opts.now, opts.blockSize, false, state);
	}
	await out.flush();
	return S(result().stdout);
}

let fixture;
before(async () => {
	fixture = await mkdtemp(join(tmpdir(), 'fmt-ls-'));
	const d = fixture;
	const w = (name, data = '') => writeFile(join(d, name), latin1(data));
	await w('empty');
	await w('one', 'x');
	await w('k4', 'y'.repeat(4096));
	await w('ten-mb', 'z'.repeat(10 * 1024 * 1024));
	await w('sparse');
	await truncate(join(d, 'sparse'), 64 * 1024 * 1024 * 1024);
	await mkdir(join(d, 'dir'));
	await mkdir(join(d, 'dir', 'sub'));
	await w('dir/inner', 'inner');
	await w('with space');
	await w('new\nline');
	await w('tab\there');
	await w('hi\xe9\xff\x80');
	await w('quote"s\'and\\back');
	await w('ctl\x01\x07\x0b\x7f');
	await w('old', 'old');
	await utimes(join(d, 'old'), new Date('2001-01-01T00:00:00Z'), new Date('2001-01-01T00:00:00Z'));
	await w('future', 'future');
	const fut = new Date(Date.now() + 400 * 86400 * 1000);
	await utimes(join(d, 'future'), fut, fut);
	await w('soonish');
	const soon = new Date(Date.now() + 30 * 60 * 1000);
	await utimes(join(d, 'soonish'), soon, soon);
	await w('fivemonths');
	const fm = new Date(Date.now() - 150 * 86400 * 1000);
	await utimes(join(d, 'fivemonths'), fm, fm);
	await w('sevenmonths');
	const sm = new Date(Date.now() - 210 * 86400 * 1000);
	await utimes(join(d, 'sevenmonths'), sm, sm);
	await w('pre1970');
	await utimes(join(d, 'pre1970'), new Date('1960-06-15T12:00:00Z'), new Date('1960-06-15T12:00:00Z'));
	for (const [name, mode] of [['suid', 0o4755], ['suidS', 0o4644], ['sgid', 0o2755], ['sgidS', 0o2644], ['stickyfile', 0o1644], ['all', 0o7777], ['none', 0]]) {
		await w(name);
		await chmod(join(d, name), mode);
	}
	await mkdir(join(d, 'sticky'));
	await chmod(join(d, 'sticky'), 0o1777);
	await mkdir(join(d, 'stickyT'));
	await chmod(join(d, 'stickyT'), 0o1770);
	await symlink('one', join(d, 'link'));
	await symlink('no such target', join(d, 'dangling'));
	await symlink('new\nline', join(d, 'link to odd'));
	await symlink('/dev/null', join(d, 'devlink'));
	await link(join(d, 'one'), join(d, 'hard1'));
	await link(join(d, 'one'), join(d, 'hard2'));
	spawnSync('/usr/bin/mkfifo', [join(d, 'fifo')]);
});
after(async () => { if (fixture) await rm(fixture, { recursive: true, force: true }); });

// find's traversal order, from the same find run that printed -ls.
function findOrder(args, env) {
	return S(execFileSync('/usr/bin/find', [...args, '-print0'], { env })).split('\0').slice(0, -1);
}

for (const [label, tz, posix] of [['UTC', 'UTC', false], ['America/New_York', 'America/New_York', false], ['POSIXLY_CORRECT', 'UTC', true]]) {
	test('list_file matches find -ls over the fixture, ' + label, async () => {
		process.env.TZ = tz;
		try {
			const env = { ...FIND_ENV, TZ: tz, ...(posix ? { POSIXLY_CORRECT: '1' } : {}) };
			const order = findOrder([fixture], env);
			const now = Math.floor(Date.now() / 1000);
			const want = S(execFileSync('/usr/bin/find', [fixture, '-ls'], { env }));
			const got = await lsLike(order, { now, blockSize: posix ? 512 : 1024 });
			const wl = want.split('\n'), gl = got.split('\n');
			assert.equal(gl.length, wl.length);
			wl.forEach((line, i) => eq(gl[i], line, label + ' line ' + i));
		} finally {
			process.env.TZ = 'UTC';
		}
	});
}

test('list_file matches find -ls over system directories', async () => {
	for (const args of [['/dev', '-maxdepth', '1'], ['/usr/bin', '-maxdepth', '1'], ['/etc', '-maxdepth', '1'], ['/dev/null', '-maxdepth', '0'],
		['/dev/pts', '-maxdepth', '1'], ['/usr/lib/x86_64-linux-gnu', '-maxdepth', '1', '-name', 'libc*']]) {
		const order = findOrder(args, FIND_ENV);
		const now = Math.floor(Date.now() / 1000);
		const want = S(execFileSync('/usr/bin/find', [...args, '-ls'], { env: FIND_ENV }));
		const got = await lsLike(order, { now, blockSize: 1024 });
		const wl = want.split('\n'), gl = got.split('\n');
		assert.equal(gl.length, wl.length, args.join(' '));
		wl.forEach((line, i) => eq(gl[i], line, args.join(' ') + ' line ' + i));
	}
});

// Owners and groups that have no name, devices with large numbers, and the
// widths that grow across calls, on a synthetic System.
test('list_file unknown ids, device numbers and growing widths', async () => {
	const names = { 0: 'root', 1000: 'averyveryverylongname' };
	const out = [];
	const sys = {
		stdout: { async write(d) { out.push(d); } },
		stderr: { async write() {} },
		async getpwuid(uid) { return names[uid] ?? null; },
		async getgrgid(gid) { return gid === 0 ? 'wheel' : null; },
		localtime(sec) { return { sec: 0, min: 2, hour: 3, mday: 4, mon: 4, year: 120, wday: 1, yday: 124, isdst: 0, gmtoff: 0, zone: 'UTC' }; },
		async readlink() { return 'tgt'; },
	};
	const stream = new Stream(sys.stdout, 'full');
	const state = createListState();
	const base = { dev: 1, ino: 12, mode: 0o100644, nlink: 1, uid: 0, gid: 0, rdev: 0, size: 5, blksize: 4096, blocks: 8,
		atime: { sec: 0, nsec: 0 }, mtime: { sec: 1588561320, nsec: 0 }, ctime: { sec: 0, nsec: 0 }, birthtime: null };
	const now = 1588561320 + 100;
	await list_file(sys, stream, 'a', 'a', base, now, 1024, false, state);
	await list_file(sys, stream, 'b', 'b', { ...base, uid: 4242, gid: 777 }, now, 1024, false, state);
	await list_file(sys, stream, 'c', 'c', { ...base, uid: 1000, gid: 123456789, ino: 12345678901, nlink: 1234 }, now, 1024, false, state);
	await list_file(sys, stream, 'd', 'd', base, now, 1024, false, state);
	// /dev/sda-like (8, 1) and a large dev_t: major 300, minor 70000.
	const big = 300 * 256 + (70000 & 0xff) + (70000 & ~0xff) * 4096;
	await list_file(sys, stream, 'e', 'e', { ...base, mode: 0o060660, rdev: 8 * 256 + 1 }, now, 1024, false, state);
	await list_file(sys, stream, 'f', 'f', { ...base, mode: 0o020600, rdev: big }, now, 1024, false, state);
	await list_file(sys, stream, 'g', 'g', { ...base, mode: 0o060660, rdev: 8 * 256 + 1 }, now, 1024, false, state);
	await list_file(sys, stream, 'h\ni', 'h', { ...base, mode: 0o120777 }, now, 1024, true, state);
	await stream.flush();
	const want = [
		'       12      4 -rw-r--r--   1 root     wheel           5 May  4 03:02 a',
		// "%-8lu " for an unnamed owner; its 9 characters, space included,
		// become the new owner width.
		'       12      4 -rw-r--r--   1 4242     777             5 May  4 03:02 b',
		'12345678901      4 -rw-r--r-- 1234 averyveryverylongname 123456789        5 May  4 03:02 c',
		'         12      4 -rw-r--r--    1 root                  wheel            5 May  4 03:02 d',
		'         12      4 brw-rw----    1 root                  wheel       8,   1 May  4 03:02 e',
		'         12      4 crw-------    1 root                  wheel     300, 70000 May  4 03:02 f',
		'         12      4 brw-rw----    1 root                  wheel       8,     1 May  4 03:02 g',
		'         12      4 lrwxrwxrwx    1 root                  wheel            5 May  4 03:02 h\ni -> tgt',
		'',
	];
	const got = out.join('').split('\n');
	// 'h\ni' is printed literally (literal_control_chars), so it spans two lines.
	const wantLines = want.join('\n').split('\n');
	assert.equal(got.length, wantLines.length);
	wantLines.forEach((l, i) => eq(got[i], l, 'synthetic line ' + i));
});

// A failed write ends find with the stage number, a failed readlink is
// reported and the line still ends.
test('list_file write and readlink errors', async () => {
	const { Exit } = await import('./lib.ts');
	const err = [];
	const sys = {
		stderr: { async write(d) { err.push(d); } },
		async getpwuid() { return 'root'; },
		async getgrgid() { return 'root'; },
		localtime() { return { sec: 0, min: 2, hour: 3, mday: 4, mon: 4, year: 120, wday: 1, yday: 124, isdst: 0, gmtoff: 0, zone: 'UTC' }; },
		async readlink() { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); },
	};
	const st = { dev: 1, ino: 12, mode: 0o120777, nlink: 1, uid: 0, gid: 0, rdev: 0, size: 5, blksize: 4096, blocks: 0,
		atime: { sec: 0, nsec: 0 }, mtime: { sec: 1588561320, nsec: 0 }, ctime: { sec: 0, nsec: 0 }, birthtime: null };
	const okOut = [];
	const stdout = new Stream({ async write(d) { okOut.push(d); } }, 'none');
	const proc = { programName: 'find', stdout, stderr: new Stream(sys.stderr, 'none') };
	await list_file(sys, stdout, 'gone', 'gone', st, 1588561400, 1024, false, createListState(proc));
	eq(err.join(''), 'find: gone: No such file or directory\n', 'readlink error');
	eq(okOut.join(''), '       12      0 lrwxrwxrwx   1 root     root            5 May  4 03:02 gone\n', 'line after readlink error');
	err.length = 0;
	const bad = new Stream({ async write() { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); } }, 'none');
	const proc2 = { programName: 'find', stdout: bad, stderr: new Stream(sys.stderr, 'none') };
	await assert.rejects(list_file(sys, bad, 'f', 'f', { ...st, mode: 0o100644 }, 1588561400, 1024, false, createListState(proc2)), Exit);
	eq(err.join(''), 'find: Failed to write output (at stage 100): No space left on device\n', 'write error stage');
});

// musl getopt.c and getopt_long.c as busybox.wasm has them (MIT): optind,
// opterr, optopt, optarg, __optpos, __optreset, __getopt_msg, getopt,
// permute, __getopt_long, __getopt_long_core, getopt_long,
// getopt_long_only. BusyBox never calls setlocale (), so mbtowc () runs in
// musl's C locale: every byte is one character (k = 1), a byte >= 0x80
// maps to CODEUNIT. ARGV is a JS array of C strings, permuted in place.

import { stderr, fputs, fwrite } from './stdio.ts';
import { bytesOf } from './cstr.ts';

export const go = { optarg: null as string | null, optind: 1, opterr: 1, optopt: 0, optpos: 0, optreset: 0 };

export const no_argument = 0, required_argument = 1, optional_argument = 2;

export interface Option {
	name: string;
	has_arg: number;
	val: number;
}

const ch = (s: string | undefined, i: number): number => (s != null && i < s.length ? s.charCodeAt(i) & 0xff : 0);
// mbtowc () in the C locale
const codeunit = (c: number): number => (c < 0x80 ? c : 0xdf00 | c);

export function getoptMsg(a: string, b: string, c: string, l: number): void {
	const f = stderr;
	const cb = bytesOf(c.slice(0, l));
	const bb = bytesOf(b);
	if (fputs(a, f) >= 0 && fwrite(bb, bb.length, 1, f) && fwrite(cb, 1, l, f) === l) fwrite(Uint8Array.of(10), 1, 1, f);
}

export function getopt(argc: number, argv: string[], optstring: string): number {
	if (!go.optind || go.optreset) {
		go.optreset = 0;
		go.optpos = 0;
		go.optind = 1;
	}
	if (go.optind >= argc || argv[go.optind] == null) return -1;
	const arg = argv[go.optind];
	if (arg[0] !== '-') {
		if (optstring[0] === '-') {
			go.optarg = argv[go.optind++];
			return 1;
		}
		return -1;
	}
	if (!ch(arg, 1)) return -1;
	if (arg[1] === '-' && !ch(arg, 2)) {
		go.optind++;
		return -1;
	}
	if (!go.optpos) go.optpos++;
	const k = 1;
	const c = codeunit(ch(arg, go.optpos));
	const optchar = arg.slice(go.optpos);
	go.optpos += k;
	if (!ch(arg, go.optpos)) {
		go.optind++;
		go.optpos = 0;
	}
	if (optstring[0] === '-' || optstring[0] === '+') optstring = optstring.slice(1);
	let i = 0, d = 0, l;
	do {
		const b = ch(optstring, i);
		d = codeunit(b);
		l = b ? 1 : 0;
		if (l > 0) i += l;
		else i++;
	} while (l && d !== c);
	if (d !== c || c === 58) {
		go.optopt = c;
		if (optstring[0] !== ':' && go.opterr) getoptMsg(argv[0], ': unrecognized option: ', optchar, k);
		return 63;
	}
	if (ch(optstring, i) === 58) {
		go.optarg = null;
		if (ch(optstring, i + 1) !== 58 || go.optpos) {
			go.optarg = argv[go.optind++] ?? null;
			if (go.optpos && go.optarg != null) go.optarg = go.optarg.slice(go.optpos);
			go.optpos = 0;
		}
		if (go.optind > argc) {
			go.optopt = c;
			if (optstring[0] === ':') return 58;
			if (go.opterr) getoptMsg(argv[0], ': option requires an argument: ', optchar, k);
			return 63;
		}
	}
	return c;
}

function permute(argv: string[], dest: number, src: number): void {
	const tmp = argv[src];
	for (let i = src; i > dest; i--) argv[i] = argv[i - 1];
	argv[dest] = tmp;
}

function getoptLong(argc: number, argv: string[], optstring: string, longopts: Option[] | null, idx: { v: number } | null, longonly: boolean): number {
	if (!go.optind || go.optreset) {
		go.optreset = 0;
		go.optpos = 0;
		go.optind = 1;
	}
	if (go.optind >= argc || argv[go.optind] == null) return -1;
	const skipped = go.optind;
	if (optstring[0] !== '+' && optstring[0] !== '-') {
		let i;
		for (i = go.optind; ; i++) {
			if (i >= argc || argv[i] == null) return -1;
			if (argv[i][0] === '-' && ch(argv[i], 1)) break;
		}
		go.optind = i;
	}
	const resumed = go.optind;
	const ret = getoptLongCore(argc, argv, optstring, longopts, idx, longonly);
	if (resumed > skipped) {
		const cnt = go.optind - resumed;
		for (let i = 0; i < cnt; i++) permute(argv, skipped, go.optind - 1);
		go.optind = skipped + cnt;
	}
	return ret;
}

function getoptLongCore(argc: number, argv: string[], optstring: string, longopts: Option[] | null, idx: { v: number } | null, longonly: boolean): number {
	go.optarg = null;
	const av = argv[go.optind];
	if (longopts && av[0] === '-' &&
		((longonly && ch(av, 1) && av[1] !== '-') || (av[1] === '-' && ch(av, 2)))) {
		const colon = optstring[optstring[0] === '+' || optstring[0] === '-' ? 1 : 0] === ':';
		let i, cnt, match = 0;
		const start = 1;
		let arg = 0;
		for (cnt = i = 0; i < longopts.length; i++) {
			const name = longopts[i].name;
			let opt = start, n = 0;
			if (av[opt] === '-') opt++;
			while (ch(av, opt) && av[opt] !== '=' && av[opt] === name[n] && n < name.length) {
				n++;
				opt++;
			}
			if (ch(av, opt) && av[opt] !== '=') continue;
			arg = opt;
			match = i;
			if (n >= name.length) {
				cnt = 1;
				break;
			}
			cnt++;
		}
		if (cnt === 1 && longonly && arg - start === 1) {
			const l = arg - start;
			for (i = 0; i < optstring.length; i++) {
				let j;
				for (j = 0; j < l && av[start + j] === optstring[i + j]; j++);
				if (j === l) {
					cnt++;
					break;
				}
			}
		}
		if (cnt === 1) {
			i = match;
			const opt = arg;
			go.optind++;
			if (av[opt] === '=') {
				if (!longopts[i].has_arg) {
					go.optopt = longopts[i].val;
					if (colon || !go.opterr) return 63;
					getoptMsg(argv[0], ': option does not take an argument: ', longopts[i].name, longopts[i].name.length);
					return 63;
				}
				go.optarg = av.slice(opt + 1);
			} else if (longopts[i].has_arg === required_argument) {
				if ((go.optarg = argv[go.optind] ?? null) == null) {
					go.optopt = longopts[i].val;
					if (colon) return 58;
					if (!go.opterr) return 63;
					getoptMsg(argv[0], ': option requires an argument: ', longopts[i].name, longopts[i].name.length);
					return 63;
				}
				go.optind++;
			}
			if (idx) idx.v = i;
			return longopts[i].val;
		}
		if (av[1] === '-') {
			go.optopt = 0;
			if (!colon && go.opterr)
				getoptMsg(argv[0], cnt ? ': option is ambiguous: ' : ': unrecognized option: ', av.slice(2), av.length - 2);
			go.optind++;
			return 63;
		}
	}
	return getopt(argc, argv, optstring);
}

export function getopt_long(argc: number, argv: string[], optstring: string, longopts: Option[] | null, idx: { v: number } | null = null): number {
	return getoptLong(argc, argv, optstring, longopts, idx, false);
}

export function getopt_long_only(argc: number, argv: string[], optstring: string, longopts: Option[] | null, idx: { v: number } | null = null): number {
	return getoptLong(argc, argv, optstring, longopts, idx, true);
}

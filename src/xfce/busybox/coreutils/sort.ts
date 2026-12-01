// BusyBox 1.37.0, coreutils/sort.c (GPL-2.0-or-later).
// Copyright (C) 2004 by Rob Landley <rob@landley.net>
// FEATURE_SORT_BIG is on; FEATURE_SORT_OPTIMIZE_MEMORY and
// LOCALE_SUPPORT are off. HAVE_STRVERSCMP is 1 (musl), so -V works.
// Lines are C strings: bytes after an embedded NUL never compare or print.
import { strtoul } from '../runtime/strtol.ts';
import { strtod, atof } from '../runtime/strtod.ts';
import { strcmp, strverscmp } from '../runtime/string.ts';
import { qsort } from '../runtime/qsort.ts';
import { stdout, stderr, fputs, putc } from '../runtime/stdio.ts';
import type { FILE } from '../runtime/stdio.ts';
import { fprintf } from '../runtime/printf.ts';
import { O_WRONLY, O_CREAT, O_TRUNC } from '../runtime/syscalls.ts';
import { go } from '../runtime/getopt.ts';
import { getopt32, g32 } from '../libbb/getopt32.ts';
import { G } from '../libbb/default_error_retval.ts';
import { bb_simple_error_msg_and_die } from '../libbb/verror_msg.ts';
import { xfopen_stdin } from '../libbb/wfopen_input.ts';
import { fclose_if_not_stdin } from '../libbb/fclose_nonstdin.ts';
import { bb_get_chunk_from_file, xmalloc_fgetline } from '../libbb/get_line_from_file.ts';
import { xmove_fd, xopen } from '../libbb/xfuncs_printf.ts';
import { skip_whitespace } from '../libbb/skip_whitespace.ts';
import { fflush_stdout_and_exit_SUCCESS } from '../libbb/fflush_stdout_and_exit.ts';

const FLAG_n = 1 << 0, FLAG_g = 1 << 1, FLAG_h = 1 << 2, FLAG_M = 1 << 3, FLAG_V = 1 << 4, FLAG_u = 1 << 5,
	FLAG_c = 1 << 6, FLAG_s = 1 << 7, FLAG_z = 1 << 8, FLAG_b = 1 << 9, FLAG_r = 1 << 10, FLAG_d = 1 << 11,
	FLAG_f = 1 << 12, FLAG_i = 1 << 13, FLAG_o = 1 << 17, FLAG_t = 1 << 19,
	FLAG_bb = 0x80000000 | 0, FLAG_no_tie_break = 0x40000000;

const sort_opt_str = '^nghMVucszbrdfimS:T:o:k:*t:\0o--o:t--t';
const OPT_STR = 'nghMVucszbrdfimS:T:o:k:*t:';

interface SortKey {
	range: number[];
	flags: number;
}

interface Line {
	s: string;
	// the original position, which -s keeps after the terminating NUL
	pos: number;
}

let key_separator = 0;
let key_list: SortKey[] = [];

const at = (s: string, i: number): number => (i < s.length ? s.charCodeAt(i) : 0);
const isspace = (c: number): boolean => c === 32 || (c >= 9 && c <= 13);
const isalnum = (c: number): boolean => (c >= 48 && c <= 57) || ((c | 32) >= 97 && (c | 32) <= 122);
const isprint_asciionly = (c: number): boolean => c >= 0x20 && c < 0x7f;
const opt32 = (): number => g32.option_mask32 | 0;

function get_key(str: string, key: SortKey, flags: number): string {
	if (key.range[0] === 1 && !key.range[1] && !key.range[2] && !key.range[3] && !(flags & (FLAG_b | FLAG_d | FLAG_f | FLAG_i | FLAG_bb))) {
		return str;
	}
	let start = 0, end = 0;
	const len = str.length;
	for (let j = 0; j < 2; j++) {
		if (!key.range[2 * j]) {
			end = len;
		} else {
			let ch = 0;
			end = 0;
			const lim = (key.range[2 * j] + j) >>> 0;
			for (let i = 1; i < lim; i = (i + 1) >>> 0) {
				if (key_separator) {
					while ((ch = at(str, end)) !== 0) {
						end++;
						if (ch === key_separator) break;
					}
				} else {
					while (isspace(at(str, end))) end++;
					while (at(str, end) !== 0) {
						if (isspace(at(str, end))) break;
						end++;
					}
				}
			}
			if (j && ch) end--;
		}
		if (!j) start = end;
	}
	if (flags & FLAG_b) while (isspace(at(str, start))) start++;
	if (flags & FLAG_bb) while (end > start && isspace(at(str, end - 1))) end--;
	if (key.range[3]) {
		end = key.range[3] | 0;
		if (end > len) end = len;
	}
	if (key.range[1]) {
		start = (start + (key.range[1] | 0) - 1) | 0;
		if (start > len) start = len;
	}
	if (end < start) end = start;
	let s = str.slice(start, end);
	if (flags & FLAG_d) {
		let o = '';
		for (let k = 0; k < s.length; k++) if (isspace(s.charCodeAt(k)) || isalnum(s.charCodeAt(k))) o += s[k];
		s = o;
	}
	if (flags & FLAG_i) {
		let o = '';
		for (let k = 0; k < s.length; k++) if (isprint_asciionly(s.charCodeAt(k))) o += s[k];
		s = o;
	}
	if (flags & FLAG_f) s = s.replace(/[a-z]+/g, (m) => m.toUpperCase());
	return s;
}

function scale_suffix(tail: string): number {
	const suffix = 'kmgtpezy';
	if (!tail.length) return -1;
	const c = tail.charCodeAt(0);
	const n = suffix.indexOf(String.fromCharCode(c | 0x20));
	if (n < 0) return -1;
	if (n !== 0 && c >= 97) return -1;
	return n;
}

const abmon = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const mon = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

// strptime (s, "%b", &thyme)->tm_mon. busybox.wasm links Emscripten's
// JS strptime (libtime.js), a case-insensitive regex of the English month
// names anchored at S; it picks the same month as musl's (full names,
// then abbreviations, December down), which this is. That strptime also
// rebuilds the whole tm through a Date from thyme's previous fields, so a
// stale tm_mday of 29 to 31 would roll Feb, Apr, Jun, Sep or Nov over;
// the stack slot holds a small day in every case recorded.
function strptime_b(s: string): number {
	const names = [...abmon, ...mon];
	for (let i = 23; i >= 0; i--) {
		const ex = names[i];
		if (s.slice(0, ex.length).replace(/[A-Z]/g, (m) => m.toLowerCase()) === ex) return i % 12;
	}
	return -1;
}

function compare_keys(xarg: Line, yarg: Line): number {
	let flags = opt32();
	let retval = 0;
	for (let k = 0; !retval && k < key_list.length; k++) {
		const key = key_list[k];
		flags = key.flags ? key.flags : opt32();
		const x = get_key(xarg.s, key, flags);
		const y = get_key(yarg.s, key, flags);
		switch (flags & (FLAG_n | FLAG_g | FLAG_h | FLAG_M | FLAG_V)) {
			default:
				bb_simple_error_msg_and_die('unknown sort type');
			case FLAG_V:
				retval = strverscmp(x, y);
				break;
			case 0:
				retval = strcmp(x, y);
				break;
			case FLAG_g:
			case FLAG_h: {
				const rx = strtod(x), ry = strtod(y);
				const dx = rx.value, dy = ry.value;
				if (rx.end === 0) retval = ry.end === 0 ? 0 : -1;
				else if (ry.end === 0) retval = 1;
				else if (dx !== dx) retval = dy !== dy ? 0 : -1;
				else if (dy !== dy) retval = 1;
				else {
					if (flags & FLAG_h) {
						const xs = scale_suffix(x.slice(rx.end));
						const ys = scale_suffix(y.slice(ry.end));
						if (xs !== ys) {
							retval = xs - ys;
							break;
						}
					}
					if (1.0 / dx === 0.0) {
						if (dx < 0) retval = 1.0 / dy === 0.0 && dy < 0 ? 0 : -1;
						else retval = 1.0 / dy === 0.0 && dy > 0 ? 0 : 1;
					} else if (1.0 / dy === 0.0) retval = dy < 0 ? 1 : -1;
					else retval = dx > dy ? 1 : dx < dy ? -1 : 0;
				}
				break;
			}
			case FLAG_M: {
				const dx = strptime_b(x.slice(skip_whitespace(x)));
				const dy = strptime_b(y.slice(skip_whitespace(y)));
				if (dx < 0) retval = dy < 0 ? 0 : -1;
				else if (dy < 0) retval = 1;
				else retval = dx - dy;
				break;
			}
			case FLAG_n: {
				const dx = atof(x), dy = atof(y);
				retval = dx > dy ? 1 : dx < dy ? -1 : 0;
				break;
			}
		}
	}
	if (retval === 0) {
		if (opt32() & FLAG_s) {
			// -r has no effect here
			return (xarg.pos > yarg.pos ? 1 : 0) * 2 - 1;
		}
		if (!(opt32() & FLAG_no_tie_break)) {
			flags = opt32();
			retval = strcmp(xarg.s, yarg.s);
		}
	}
	if (flags & FLAG_r) return -retval;
	return retval;
}

function str2u(str: { s: string }): number {
	const c = at(str.s, 0);
	if (!(c >= 48 && c <= 57)) bb_simple_error_msg_and_die('bad field specification');
	const r = strtoul(str.s, 10);
	str.s = str.s.slice(r.end);
	// wasm32: long is int, so only 0 is refused
	if (!r.value) bb_simple_error_msg_and_die('bad field specification');
	return r.value >>> 0;
}

const cline = (s: string): string => {
	const nul = s.indexOf('\0');
	return nul < 0 ? s : s.slice(0, nul);
};

export function sort_main(_argc: number, argv: string[]): number {
	key_separator = 0;
	key_list = [];
	G.xfunc_error_retval = 2;
	const str_ignored = { v: null as string | null };
	const str_o = { v: null as string | null };
	const lst_k = { v: [] as string[] };
	const str_t = { v: null as string | null };
	const opts = getopt32(argv, sort_opt_str, str_ignored, str_ignored, str_o, lst_k, str_t);
	if (opts & FLAG_b) g32.option_mask32 = (g32.option_mask32 | FLAG_bb) >>> 0;
	if (opts & FLAG_t) {
		const t = str_t.v ?? '';
		if (!t.length || t[0] === '\0' || (t.length > 1 && t[1] !== '\0')) bb_simple_error_msg_and_die('bad -t parameter');
		// static char is signed on wasm32: a separator byte of 0x80 or more
		// never equals the unsigned char get_key () compares it with
		key_separator = (t.charCodeAt(0) << 24) >> 24;
	}
	const FLAG_allowed_for_k = FLAG_n | FLAG_g | FLAG_h | FLAG_M | FLAG_b | FLAG_r | FLAG_d | FLAG_f | FLAG_i;
	for (const k of lst_k.v) {
		const key: SortKey = { range: [0, 0, 0, 0], flags: 0 };
		key_list.push(key);
		const str_k = { s: cline(k) };
		let i = 0;
		while (str_k.s.length) {
			key.range[2 * i] = str2u(str_k);
			if (str_k.s[0] === '.') {
				str_k.s = str_k.s.slice(1);
				key.range[2 * i + 1] = str2u(str_k);
			}
			while (str_k.s.length) {
				if (str_k.s[0] === ',' && !i++) {
					str_k.s = str_k.s.slice(1);
					break;
				}
				const idx = OPT_STR.indexOf(str_k.s[0]);
				if (idx < 0) bb_simple_error_msg_and_die('unknown key option');
				let flag = 1 << idx;
				if (flag & ~FLAG_allowed_for_k) bb_simple_error_msg_and_die('unknown sort type');
				if (i && flag === FLAG_b) flag = FLAG_bb;
				key.flags |= flag;
				str_k.s = str_k.s.slice(1);
			}
		}
	}

	let args = argv.slice(go.optind);
	if (!args.length) args = ['-'];
	const lines: Line[] = [];
	for (const arg of args) {
		const fp: FILE = xfopen_stdin(arg);
		for (;;) {
			const line = opt32() & FLAG_z ? bb_get_chunk_from_file(fp, null) : xmalloc_fgetline(fp);
			if (line == null) break;
			lines.push({ s: cline(line), pos: lines.length });
		}
		fclose_if_not_stdin(fp);
	}
	let linecount = lines.length;

	if (!key_list.length) key_list.push({ range: [1, 0, 0, 0], flags: 0 });
	if (opt32() & FLAG_c) {
		const j = opt32() & FLAG_u ? -1 : 0;
		for (let i = 1; i < linecount; i++) {
			if (compare_keys(lines[i - 1], lines[i]) > j) {
				fprintf(stderr, 'Check line %u\n', i);
				return 1;
			}
		}
		return 0;
	}

	qsort(lines, linecount, compare_keys);

	if (opt32() & FLAG_u) {
		let j = 0;
		g32.option_mask32 = ((g32.option_mask32 | FLAG_no_tie_break) & ~FLAG_s) >>> 0;
		for (let i = 1; i < linecount; i++) {
			if (compare_keys(lines[j], lines[i]) !== 0) lines[++j] = lines[i];
		}
		if (linecount) linecount = j + 1;
	}

	if (opt32() & FLAG_o) xmove_fd(xopen(str_o.v ?? '', O_WRONLY | O_CREAT | O_TRUNC), 1);
	const ch = opt32() & FLAG_z ? 0 : 10;
	for (let i = 0; i < linecount; i++) {
		fputs(lines[i].s, stdout);
		putc(ch, stdout);
	}
	return fflush_stdout_and_exit_SUCCESS();
}

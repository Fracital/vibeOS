// BusyBox 1.37.0, findutils/grep.c (GPL-2.0-or-later).
// Copyright (C) 1999,2000,2001 by Lineo, inc. and Mark Whitley.
// Copyright (C) 1999,2000,2001 by Mark Whitley <markw@codepoet.org>.
// 2004,2006 (C) Vladimir Oleynik <dzo@simtreas.ru>; (C) 2006 Jac Goudsmit.
// The config enables GREP, EGREP, FGREP and FEATURE_GREP_CONTEXT;
// EXTRA_COMPAT (-z, GNU regex) and FEATURE_CLEAN_UP are off, so this is
// the regcomp/regexec path over musl's TRE (runtime/regex.ts). Lines are
// C strings: xmalloc_fgetline () ends a line at '\n' or at a NUL byte.
import { stat, type Stat } from '../runtime/libc.ts';
import { S_IFMT, S_IFDIR, S_IFLNK } from '../runtime/syscalls.ts';
import { printf } from '../runtime/printf.ts';
import { stdin, puts, fclose, type FILE } from '../runtime/stdio.ts';
import { regexec, REG_EXTENDED, REG_ICASE, REG_NOSUB, REG_NOTBOL, type Regex, type Regmatch } from '../runtime/regex.ts';
import { app, bb_show_usage } from '../libbb/appletlib.ts';
import { getopt32long, g32, Optional_argument } from '../libbb/getopt32.ts';
import { go } from '../runtime/getopt.ts';
import { setXfuncErrorRetval } from '../libbb/default_error_retval.ts';
import { xmalloc_fgetline } from '../libbb/get_line_from_file.ts';
import { fopen_for_read } from '../libbb/wfopen.ts';
import { xfopen_stdin } from '../libbb/wfopen_input.ts';
import { fclose_if_not_stdin } from '../libbb/fclose_nonstdin.ts';
import { bb_simple_perror_msg } from '../libbb/perror_msg.ts';
import { xregcomp } from '../libbb/xregcomp.ts';
import { exit_SUCCESS } from '../libbb/xfuncs.ts';
import { recursive_action, ACTION_RECURSE, ACTION_FOLLOWLINKS, ACTION_FOLLOWLINKS_L0, ACTION_DEPTHFIRST,
	type recursive_state_t } from '../libbb/recursive_action.ts';

// -e,-f are lists; -m,-A,-B,-C have numeric param
const OPTSTR_GREP = 'lnqvscFiHhe:*f:*LorRm:+wx' + 'A:+B:+C:+' + 'E' + 'aI';
// ignored: -a "assume all files to be text", -I "assume binary files have no matches"
const OPT_l = 1 << 0, OPT_n = 1 << 1, OPT_q = 1 << 2, OPT_v = 1 << 3, OPT_s = 1 << 4, OPT_c = 1 << 5,
	OPT_F = 1 << 6, OPT_i = 1 << 7, OPT_H = 1 << 8, OPT_h = 1 << 9, /* OPT_e = 1 << 10, */ OPT_f = 1 << 11,
	OPT_L = 1 << 12, OPT_o = 1 << 13, OPT_r = 1 << 14, OPT_R = 1 << 15, OPT_m = 1 << 16, OPT_w = 1 << 17,
	OPT_x = 1 << 18, OPT_A = 1 << 19, OPT_B = 1 << 20, OPT_C = 1 << 21, OPT_E = 1 << 22;

const om = (): number => g32.option_mask32;
const PRINT_LINE_NUM = (): number => om() & OPT_n;
const BE_QUIET = (): number => om() & OPT_q;
const SUPPRESS_ERR_MSGS = (): number => om() & OPT_s;
const PRINT_MATCH_COUNTS = (): number => om() & OPT_c;
const FGREP_FLAG = (): number => om() & OPT_F;

interface Globals {
	max_matches: number;
	reflags: number;
	invert_search: number;
	print_filename: number;
	open_errors: number;
	did_print_line: number;
	lines_before: number;
	lines_after: number;
	before_buf: (string | null)[];
	last_line_printed: number;
	pattern_head: grep_list_data_t[];
	cur_file: string;
}
let G: Globals;

interface grep_list_data_t {
	pattern: string;
	compiled_regex: Regex | null;
	matched_range: Regmatch;
	flg_mem_allocated_compiled: number;
}
const COMPILED = 2;

// the byte at I of a C string, 0 past its end
const at = (s: string, i: number): number => (i < s.length ? s.charCodeAt(i) & 0xff : 0);
// isalnum () of the C locale (a char >= 0x80 is negative and no class)
const isalnum = (c: number): boolean => (c >= 48 && c <= 57) || ((c | 32) >= 97 && (c | 32) <= 122);
const tolower = (c: number): number => (c >= 65 && c <= 90 ? c | 32 : c);

// musl strstr (): the index of the first N in H at or after HS, or -1.
// -Fw with an empty pattern steps HS past the NUL, undefined in C; an
// empty needle then matches right there instead of looping forever.
function strstr(h: string, hs: number, n: string): number {
	if (hs > h.length) return n.length ? -1 : hs;
	return h.indexOf(n, hs);
}

// musl strcasestr (): strncasecmp () at each position while *h; an empty
// haystack finds nothing, not even an empty needle
function strcasestr(h: string, hs: number, n: string): number {
	const l = n.length;
	for (; hs < h.length; hs++) {
		let k = 0;
		while (k < l && tolower(at(h, hs + k)) === tolower(at(n, k))) k++;
		if (k === l) return hs;
	}
	return -1;
}

function print_line(line: string, linenum: number, decoration: number): void {
	// Happens when we go to next file, immediately hit match
	// and try to print prev context... from prev file! Don't do it
	if (linenum < 1) return;
	// possibly print the little '--' separator
	if ((G.lines_before || G.lines_after) && G.did_print_line && G.last_line_printed !== linenum - 1) {
		puts('--');
	}
	// guard against printing "--" before first line of first file
	G.did_print_line = 1;
	G.last_line_printed = linenum;
	if (G.print_filename) printf('%s%c', G.cur_file, decoration);
	if (PRINT_LINE_NUM()) printf('%i%c', linenum, decoration);
	// Emulate weird GNU grep behavior with -ov
	if ((om() & (OPT_v | OPT_o)) !== (OPT_v | OPT_o)) puts(line);
}

function grep_file(file: FILE): number {
	let found: number;
	let linenum = 0;
	let nmatches = 0;
	let line: string | null;
	let print_n_lines_after = 0;
	let curpos = 0; // where we are in the circular 'before' buffer
	let idx = 0;

	while ((line = xmalloc_fgetline(file)) !== null) {
		let pi = 0;
		let gl!: grep_list_data_t;

		linenum++;
		found = 0;
		while (pi < G.pattern_head.length) {
			gl = G.pattern_head[pi];
			if (FGREP_FLAG()) {
				let str = 0;
				for (;;) {
					// opt_f_again:
					const match = om() & OPT_i ? strcasestr(line, str, gl.pattern) : strstr(line, str, gl.pattern);
					if (match >= 0) {
						if (om() & OPT_x) {
							if (match !== str) break;
							if (at(line, str + gl.pattern.length) !== 0) break;
						} else if (om() & OPT_w) {
							let c = match !== 0 ? at(line, match - 1) : 32;
							if (!isalnum(c) && c !== 95) {
								c = at(line, match + gl.pattern.length);
								if (!c || (!isalnum(c) && c !== 95)) {
									found = 1;
									break;
								}
							}
							str = match + 1;
							continue;
						}
						found = 1;
					}
					break;
				}
			} else {
				let match_flg;
				let match_at;

				if (!(gl.flg_mem_allocated_compiled & COMPILED)) {
					gl.flg_mem_allocated_compiled |= COMPILED;
					gl.compiled_regex = xregcomp(gl.pattern, G.reflags);
				}
				gl.matched_range.rm_so = 0;
				gl.matched_range.rm_eo = 0;
				match_flg = 0;
				match_at = 0;
				for (;;) {
					// opt_w_again:
					if (regexec(gl.compiled_regex!, line.slice(match_at), 1, [gl.matched_range], match_flg) === 0) {
						if (om() & OPT_x) {
							found |= +(gl.matched_range.rm_so === 0 && at(line, match_at + gl.matched_range.rm_eo) === 0);
						} else if (!(om() & OPT_w)) {
							found = 1;
						} else {
							let c = 32;
							if (match_at > 0 || gl.matched_range.rm_so !== 0) c = at(line, match_at + gl.matched_range.rm_so - 1);
							if (!isalnum(c) && c !== 95) c = at(line, match_at + gl.matched_range.rm_eo);
							if (!isalnum(c) && c !== 95) {
								found = 1;
							} else {
								// a zero-length match makes -w skip the line
								// ("echo foo | grep -w ^" prints nothing) instead of
								// looping forever
								if (gl.matched_range.rm_eo !== 0) {
									match_at += gl.matched_range.rm_eo;
									match_flg |= REG_NOTBOL;
									continue;
								}
							}
						}
					}
					break;
				}
			}
			// a non-inverted search stops at the first match; an inverted one
			// moves on to the next line
			if (found) break;
			pi++;
		}

		if (found ^ G.invert_search) {
			// keep track of matches
			nmatches++;

			// quiet/print (non)matching file names only?
			if (om() & (OPT_q | OPT_l | OPT_L)) {
				// -q exits with zero status on any match, even after errors
				if (BE_QUIET()) exit_SUCCESS();
				// -l "print filenames with matches": stop after the first match
				if (om() & OPT_l) {
					puts(G.cur_file);
					return 1;
				}
				// -L "print filenames without matches": return early too
				return 0;
			}

			// Were we printing context and saw next (unwanted) match?
			if (om() & OPT_m && nmatches > G.max_matches) break;

			// print the matched line
			if (PRINT_MATCH_COUNTS() === 0) {
				const prevpos = curpos === 0 ? G.lines_before - 1 : curpos - 1;

				// the 'before' lines, if the circular buffer holds any
				if (G.lines_before && G.before_buf[prevpos] != null) {
					let first_buf_entry_line_num = linenum - G.lines_before;

					// the first entry in the circular buffer and its line number
					idx = curpos;
					while (G.before_buf[idx] == null) {
						idx = (idx + 1) % G.lines_before;
						first_buf_entry_line_num++;
					}

					// now print each line in the buffer, clearing them as we go
					while (G.before_buf[idx] != null) {
						print_line(G.before_buf[idx]!, first_buf_entry_line_num, 45);
						G.before_buf[idx] = null;
						idx = (idx + 1) % G.lines_before;
						first_buf_entry_line_num++;
					}
				}

				// make a note that we need to print 'after' lines
				print_n_lines_after = G.lines_after;
				if (om() & OPT_o) {
					if (FGREP_FLAG()) {
						// -Fo just prints the pattern (-Fov prints nothing at all)
						if (found) print_line(gl.pattern, linenum, 58);
					} else {
						for (;;) {
							const start = gl.matched_range.rm_so >>> 0;
							let end = gl.matched_range.rm_eo >>> 0;
							const len = (end - start) >>> 0;
							const old = at(line, end);
							// Empty match is not printed: try "echo test | grep -o ''"
							if (len !== 0) print_line(line.slice(start, end), linenum, 58);
							if (old === 0) break;
							if (len === 0) end++;
							if (regexec(gl.compiled_regex!, line.slice(end), 1, [gl.matched_range], REG_NOTBOL) !== 0) break;
							gl.matched_range.rm_so += end;
							gl.matched_range.rm_eo += end;
						}
					}
				} else {
					print_line(line, linenum, 58);
				}
			}
		} else {
			// no match: the context lines after the last match, if any
			if (print_n_lines_after) {
				print_line(line, linenum, 45);
				print_n_lines_after--;
			} else if (G.lines_before) {
				// Add the line to the circular 'before' buffer
				G.before_buf[curpos] = line;
				curpos = (curpos + 1) % G.lines_before;
			}
		}

		// Did we print all context after last requested match?
		if (om() & OPT_m && !print_n_lines_after && nmatches === G.max_matches) break;
	}

	// grep -c: print [filename:]count, even if count is zero
	if (PRINT_MATCH_COUNTS()) {
		if (G.print_filename) printf('%s:', G.cur_file);
		printf('%d\n', nmatches);
	}

	// grep -L: nmatches is zero here (a match returned 0 early)
	if (om() & OPT_L) {
		puts(G.cur_file);
		return 1;
	}

	return nmatches !== 0 ? 1 : 0;
}

function new_grep_list_data(pattern: string): grep_list_data_t {
	return { pattern, compiled_regex: null, matched_range: { rm_so: 0, rm_eo: 0 }, flg_mem_allocated_compiled: 0 };
}

// llist_add_to () prepends
function load_regexes_from_file(fopt: string[]): void {
	for (const ffile of fopt) {
		let line;
		const fp = xfopen_stdin(ffile);
		while ((line = xmalloc_fgetline(fp)) !== null) G.pattern_head.unshift(new_grep_list_data(line));
		fclose_if_not_stdin(fp);
	}
}

function load_pattern_list(lst: grep_list_data_t[], pattern: string): void {
	for (const p of pattern.split('\n')) lst.unshift(new_grep_list_data(p));
}

function file_action_grep(state: recursive_state_t, filename: string, statbuf: Stat): number {
	// a link to a directory bails out here instead of reading the "file"
	if ((statbuf.mode & S_IFMT) === S_IFLNK) {
		const sb = stat(filename);
		if (sb === null) {
			if (!SUPPRESS_ERR_MSGS()) bb_simple_perror_msg(filename);
			return 0;
		}
		if ((sb.mode & S_IFMT) === S_IFDIR) return 1;
	}

	const file = fopen_for_read(filename);
	if (file === null) {
		if (!SUPPRESS_ERR_MSGS()) bb_simple_perror_msg(filename);
		G.open_errors = 1;
		return 0;
	}
	G.cur_file = filename;
	(state.userData as { v: number }).v |= grep_file(file);
	fclose(file);
	return 1;
}

function grep_dir(dir: string): number {
	const matched = { v: 0 };
	recursive_action(dir, ACTION_RECURSE | (om() & OPT_R ? ACTION_FOLLOWLINKS : 0) |
		ACTION_FOLLOWLINKS_L0 /* grep -r ... SYMLINK follows it */ | ACTION_DEPTHFIRST,
	file_action_grep, null, matched);
	return matched.v;
}

export function grep_main(argc: number, argv: string[]): number {
	void argc;
	let file: FILE | null;
	let matched;
	G = {
		max_matches: 0, reflags: 0, invert_search: 0, print_filename: 0, open_errors: 0, did_print_line: 0,
		lines_before: 0, lines_after: 0, before_buf: [], last_line_printed: 0, pattern_head: [], cur_file: '',
	};

	// For grep, exitcode of 1 is "not found". Other errors are 2:
	setXfuncErrorRetval(2);

	// -H unsets -h; -C unsets -A,-B
	const eopt = { v: [] as string[] }, fopt = { v: [] as string[] }, mopt = { v: 0 };
	const aopt = { v: 0 }, bopt = { v: 0 }, Copt = { v: 0 };
	const opts = getopt32long(argv, '^' + OPTSTR_GREP + '\0' + 'H-h:C-AB',
		'color\0' + Optional_argument + '\xff',
		eopt, fopt, mopt, aopt, bopt, Copt, { v: null });
	G.max_matches = mopt.v;
	G.lines_after = aopt.v;
	G.lines_before = bopt.v;

	if (opts & OPT_C) {
		// -C unsets prev -A and -B, but following -A or -B may override it
		if (!(opts & OPT_A)) G.lines_after = Copt.v;
		if (!(opts & OPT_B)) G.lines_before = Copt.v;
	}
	// sanity checks
	if (opts & (OPT_c | OPT_q | OPT_l | OPT_L)) {
		g32.option_mask32 &= ~OPT_n;
		G.lines_before = 0;
		G.lines_after = 0;
	} else if (G.lines_before > 0) {
		// INT_MAX / sizeof(long long)
		if (G.lines_before > 268435455) G.lines_before = 268435455;
		G.before_buf = [];
	}
	G.invert_search = om() & OPT_v ? 1 : 0;

	{
		// convert char **argv to pattern_list
		const nw: grep_list_data_t[] = [];
		for (const p of eopt.v) load_pattern_list(nw, p);
		G.pattern_head = nw;
	}
	if (om() & OPT_f) {
		load_regexes_from_file(fopt.v);
		if (!G.pattern_head.length) {
			// -f EMPTY_FILE: GNU grep treats it as "nothing matches" except when -x
			const data = om() & OPT_x ? '.*' : '';
			G.pattern_head.unshift(new_grep_list_data(data));
			G.invert_search ^= 1;
		}
	}

	if (app.applet_name[0] === 'f') g32.option_mask32 |= OPT_F;

	if (!(om() & (OPT_o | OPT_w | OPT_x))) G.reflags = REG_NOSUB;

	if (app.applet_name[0] === 'e' || om() & OPT_E) G.reflags |= REG_EXTENDED;

	if (om() & OPT_i) G.reflags |= REG_ICASE;

	argv = argv.slice(go.optind);
	let ai = 0;

	// no -e and no -f: the first parameter is the pattern
	if (!G.pattern_head.length) {
		if (argv[ai] === undefined) bb_show_usage();
		load_pattern_list(G.pattern_head, argv[ai++]);
	}

	// more than one file to grep: print the filenames
	if (argv[ai] !== undefined && argv[ai + 1] !== undefined) G.print_filename = 1;
	// -H / -h of course override
	if (om() & OPT_H) G.print_filename = 1;
	if (om() & OPT_h) G.print_filename = 0;

	// no files, or '-': stdin
	matched = 0;
	do {
		const cur_file = argv[ai];
		file = stdin;
		grep_done: {
			if (cur_file === undefined || cur_file === '-') {
				G.cur_file = '(standard input)';
			} else {
				G.cur_file = cur_file;
				if (om() & (OPT_r | OPT_R)) {
					const st = stat(cur_file);
					if (st !== null && (st.mode & S_IFMT) === S_IFDIR) {
						if (!(om() & OPT_h)) G.print_filename = 1;
						matched |= grep_dir(cur_file);
						break grep_done;
					}
				}
				// else: fopen(dir) will succeed, but reading won't
				file = fopen_for_read(cur_file);
				if (file === null) {
					if (!SUPPRESS_ERR_MSGS()) bb_simple_perror_msg(cur_file);
					G.open_errors = 1;
					break grep_done;
				}
			}
			matched |= grep_file(file);
			fclose_if_not_stdin(file);
		}
	} while (argv[ai] !== undefined && argv[++ai] !== undefined);

	// 0 = success, 1 = failed, 2 = error
	if (G.open_errors) return 2;
	return matched ? 0 : 1;
}

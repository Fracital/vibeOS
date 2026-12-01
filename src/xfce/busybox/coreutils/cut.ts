// BusyBox 1.37.0, coreutils/cut.c (GPL-2.0-or-later).
// Copyright (C) 1999,2000,2001 by Lineo, inc.
// Written by Mark Whitley <markw@codepoet.org>.
// FEATURE_CUT_REGEX is off: no -F, and the regex hooks are the stubs
// upstream defines for that case, so shoe (the -F flag) is always 0 and
// its branches are left out. FEATURE_CLEAN_UP is off.
import { printf } from '../runtime/printf.ts';
import { putchar, puts, type FILE } from '../runtime/stdio.ts';
import { qsort } from '../runtime/qsort.ts';
import { getopt32, g32 } from '../libbb/getopt32.ts';
import { go } from '../runtime/getopt.ts';
import { bb_error_msg_and_die, bb_simple_error_msg_and_die } from '../libbb/verror_msg.ts';
import { xatoi_positive } from '../libbb/xatonum.ts';
import { xmalloc_fgetline } from '../libbb/get_line_from_file.ts';
import { fopen_or_warn_stdin } from '../libbb/wfopen_input.ts';
import { fclose_if_not_stdin } from '../libbb/fclose_nonstdin.ts';
import { fflush_stdout_and_exit } from '../libbb/fflush_stdout_and_exit.ts';

const CUT_OPT_BYTE_FLGS = 1 << 0;
const CUT_OPT_CHAR_FLGS = 1 << 1;
const CUT_OPT_FIELDS_FLGS = 1 << 2;
const CUT_OPT_DELIM_FLGS = 1 << 3;
const CUT_OPT_SUPPRESS_FLGS = 1 << 5;
const CUT_OPT_NOSORT_FLGS = 1 << 6;
const INT_MAX = 0x7fffffff;

interface cut_list {
	startpos: number;
	endpos: number;
}

const cmpfunc = (a: cut_list, b: cut_list): number => a.startpos - b.startpos;

// the C string up to its first NUL (strlen (), puts () and %s stop there)
const cstr = (s: string): string => {
	const nul = s.indexOf('\0');
	return nul < 0 ? s : s.slice(0, nul);
};

function cut_file(file: FILE, delim: string, odelim: string, cut_lists: cut_list[], nlists: number): void {
	let raw: string | null;
	// zero-based, like the positions
	let linenum = 0;
	while ((raw = xmalloc_fgetline(file)) !== null) {
		const line = cstr(raw);
		const linelen = line.length;
		// what has been printed of this line already
		const printed = new Uint8Array(linelen + 1);
		let cl_pos = 0;
		next_line: {
			if (g32.option_mask32 & (CUT_OPT_CHAR_FLGS | CUT_OPT_BYTE_FLGS)) {
				for (; cl_pos < nlists; cl_pos++) {
					for (let spos = cut_lists[cl_pos].startpos; spos < linelen;) {
						if (!printed[spos]) {
							printed[spos] = 88;
							putchar(line.charCodeAt(spos));
						}
						if (++spos > cut_lists[cl_pos].endpos) break;
					}
				}
			} else if (delim[0] === '\n') {
				// cut by lines
				let spos = cut_lists[cl_pos].startpos;
				// no more lists, or the lines are below the ones wanted
				if (linenum < spos || cl_pos >= nlists) break next_line;
				// a line below the one asked for was displayed already
				while (spos < linenum) {
					spos++;
					if (spos > cut_lists[cl_pos].endpos) {
						cl_pos++;
						if (cl_pos >= nlists) break next_line;
						spos = cut_lists[cl_pos].startpos;
						if (linenum < spos) break next_line;
					}
				}
				puts(line);
				break next_line;
			} else {
				// cut by fields; uu, start, end and out are unsigned
				let uu = 0, start = 0, end = 0, out = 0;
				let dcount = 0;
				for (;;) {
					// end of the current range
					if (end === linelen || dcount > cut_lists[cl_pos].endpos) {
						if (++cl_pos >= nlists) break;
						if (g32.option_mask32 & CUT_OPT_NOSORT_FLGS) start = dcount = uu = 0;
						end = 0;
					}
					if (uu === linelen) {
						// no delimiter seen: -s
						if (!cl_pos && !dcount) {
							if (g32.option_mask32 & CUT_OPT_SUPPRESS_FLGS) break next_line;
						} else if (dcount < cut_lists[cl_pos].startpos) start = linelen;
						end = linelen;
					} else {
						if (line[(end = uu++)] !== delim[0]) continue;
						// a delimiter: loop until within the range
						if (dcount++ < cut_lists[cl_pos].startpos) {
							start = uu;
							continue;
						}
					}
					// end - start is passed as an int precision; a negative
					// one prints the whole rest of the line
					printf('%s%.*s', out++ ? odelim : '', (end - start) | 0, line.slice(start));
					start = uu;
					if (!dcount) break;
				}
			}
			// anything printed ends with a newline
			putchar(10);
		}
		linenum++;
	}
}

export function cut_main(_argc: number, argv: string[]): number {
	const sopt = { v: null as string | null };
	const delimRef = { v: null as string | null };
	const odelimRef = { v: null as string | null };
	const opt = getopt32(argv, '^b:c:f:d:O:sDn\0b--bcf:c--bcf:f--bcf', sopt, sopt, sopt, delimRef, odelimRef);
	let delim = delimRef.v;
	let odelim = odelimRef.v;
	if (delim == null || !delim.length) delim = '\t';
	if (odelim == null) odelim = delim;
	argv = argv.slice(go.optind);
	if (!(opt & (CUT_OPT_BYTE_FLGS | CUT_OPT_CHAR_FLGS | CUT_OPT_FIELDS_FLGS)))
		bb_simple_error_msg_and_die('expected a list of bytes, characters, or fields');
	// non-field (char or byte) cutting has some special handling
	if (!(opt & CUT_OPT_FIELDS_FLGS)) {
		const _op_on_field = ' only when operating on fields';
		if (opt & CUT_OPT_SUPPRESS_FLGS) bb_error_msg_and_die('suppressing non-delimited lines makes sense%s', _op_on_field);
		if (opt & CUT_OPT_DELIM_FLGS) bb_error_msg_and_die('a delimiter may be specified%s', _op_on_field);
	}
	// lists: N, N-, N-M, -M, separated by commas
	const cut_lists: cut_list[] = [];
	let nlists = 0;
	{
		let s = 0, e = 0;
		for (const ltok0 of sopt.v!.split(',')) {
			// an empty list is legal
			if (!ltok0.length) continue;
			const dash = ltok0.indexOf('-');
			const ntok = dash < 0 ? ltok0 : ltok0.slice(0, dash);
			const ltok = dash < 0 ? null : ltok0.slice(dash + 1);
			if (!ntok.length) {
				s = 0;
			} else {
				s = xatoi_positive(ntok);
				// the user counts from 1
				if (s !== 0) s--;
			}
			if (ltok == null) {
				e = s;
			} else if (!ltok.length) {
				e = INT_MAX;
			} else {
				e = xatoi_positive(ltok);
				if (e < s) bb_error_msg_and_die('%d<%d', e, s);
				e--;
			}
			cut_lists.push({ startpos: s, endpos: e });
			nlists++;
		}
		if (nlists === 0) bb_simple_error_msg_and_die('missing list of positions');
		// sorted lists make the printing simpler
		if (!(opt & CUT_OPT_NOSORT_FLGS)) qsort(cut_lists, nlists, cmpfunc);
	}
	let retval = 0;
	if (!argv.length) argv = ['-'];
	let i = 0;
	do {
		const file = fopen_or_warn_stdin(argv[i]);
		if (!file) {
			retval = 1;
			continue;
		}
		cut_file(file, delim, odelim, cut_lists, nlists);
		fclose_if_not_stdin(file);
	} while (argv[++i] !== undefined);
	return fflush_stdout_and_exit(retval);
}

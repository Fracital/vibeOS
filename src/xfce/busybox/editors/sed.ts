// BusyBox 1.37.0, editors/sed.c (GPL-2.0-or-later).
// Copyright (C) 1999,2000,2001 by Lineo, inc. and Mark Whitley.
// Copyright (C) 1999,2000,2001 by Mark Whitley <markw@codepoet.org>.
// Copyright (C) 2002  Matt Kraai; 2003 by Glenn McGrath; 2003,2004 by
// Rob Landley <rob@landley.net>; 2005 Mike Frysinger.
// All of it ported over musl's TRE (runtime/regex.ts). FEATURE_CLEAN_UP is
// off and LONG_OPTS on. C strings are JS byte strings; a line read from a
// file ends at '\n' or at a NUL byte, so no string here holds a NUL.
import { stat, fchmod, fchown } from '../runtime/libc.ts';
import { strtol } from '../runtime/strtol.ts';
import { fprintf } from '../runtime/printf.ts';
import { stdin, stdout, puts, fputc, fputs, fgetc, ungetc, ferror, fflush, fclose, EOF, type FILE } from '../runtime/stdio.ts';
import { regexec, REG_EXTENDED, REG_ICASE, REG_NOMATCH, REG_NOTBOL, type Regex, type Regmatch } from '../runtime/regex.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { getopt32long, Optional_argument, No_argument, Required_argument } from '../libbb/getopt32.ts';
import { go } from '../runtime/getopt.ts';
import { G as XG } from '../libbb/default_error_retval.ts';
import { die } from '../libbb/xfunc_die.ts';
import { bb_get_chunk_from_file, xmalloc_fgetline } from '../libbb/get_line_from_file.ts';
import { fopen_or_warn, fopen_for_read, xfopen_for_write } from '../libbb/wfopen.ts';
import { xfopen_stdin, STDIN_NAME } from '../libbb/wfopen_input.ts';
import { fclose_if_not_stdin } from '../libbb/fclose_nonstdin.ts';
import { bb_simple_perror_msg } from '../libbb/perror_msg.ts';
import { bb_error_msg_and_die, bb_simple_error_msg_and_die } from '../libbb/verror_msg.ts';
import { xregcomp } from '../libbb/xregcomp.ts';
import { skip_whitespace } from '../libbb/skip_whitespace.ts';
import { xasprintf, xrename, xmkstemp, xfdopen_for_write } from '../libbb/xfuncs_printf.ts';
import { bb_msg_requires_arg, bb_msg_write_error } from '../libbb/messages.ts';
import { unlink } from '../runtime/libc.ts';

const OPT_in_place = 1 << 0;

interface sed_FILE {
	fname: string;
	fp: FILE;
}

// Each sed command turns into one of these structures.
interface sed_cmd_t {
	beg_match: Regex | null; // sed -e '/match/cmd'
	end_match: Regex | null; // sed -e '/match/,/end_match/cmd'
	sub_match: Regex | null; // For 's/sub_match/string/'
	beg_line: number; // 'sed 1p'   0 == apply commands to all lines
	beg_line_orig: number; // copy of the above, needed for -i
	end_line: number; // 'sed 1,3p' 0 == one line only. -1 = last line ($). -2-N = +N
	end_line_orig: number;
	sw_file: FILE | null; // File (sw) command writes to, null for none.
	string: string | null; // Data string for (saicytb) commands.
	which_match: number; // (s) Which match to replace (0 for all)
	invert: number; // the '!' after the address
	in_match: number; // Next line also included in match?
	sub_p: number; // (s) print option
	sw_last_char: { v: number }; // Last line written by (sw) had no '\n'
	cmd: number; // The command char: abcdDgGhHilnNpPqrstwxy:={}
}

const semicolon_whitespace = '; \n\r\t\v';

interface Globals {
	be_quiet: { v: number };
	regex_type: number;
	nonstdout: FILE;
	outname: string | null;
	hold_space: string | null;
	exitcode: number;
	current_input_file: number;
	last_input_file: number;
	input_file_list: string[];
	current_fp: FILE | null;
	regmatch: Regmatch[];
	previous_regex_ptr: Regex | null;
	sed_cmd: sed_cmd_t[];
	append_head: string[];
	FILE_head: sed_FILE[];
	add_cmd_line: string | null;
	pipeline: number[];
}
let G: Globals;

// the byte at I of a C string, 0 past its end
const at = (s: string, i: number): number => (i < s.length ? s.charCodeAt(i) & 0xff : 0);
// a char of the wasm32 build is signed
const schar = (c: number): number => (c & 0x80 ? (c & 0xff) - 256 : c & 0xff);
const isdigit = (c: number): boolean => c >= 48 && c <= 57;
const isspace = (c: number): boolean => c === 32 || (c >= 9 && c <= 13);
const strspn = (s: string, i: number, set: string): number => {
	let n = 0;
	while (at(s, i + n) && set.includes(s[i + n])) n++;
	return n;
};
const strcspn = (s: string, i: number, set: string): number => {
	let n = 0;
	while (at(s, i + n) && !set.includes(s[i + n])) n++;
	return n;
};

function sed_xfopen_w(fname: string): FILE {
	for (const cur of G.FILE_head) if (cur.fname === fname) return cur.fp;
	const cur: sed_FILE = { fname, fp: xfopen_for_write(fname) };
	G.FILE_head.push(cur);
	return cur.fp;
}

// If something bad happens during -i operation, delete temp file
function cleanup_outname(): void {
	if (G.outname) unlink(G.outname);
}

// strcpy, replacing "\from" with 'to'. If to is NUL, replacing "\any" with
// 'any'. LEN -1: up to the NUL.
function parse_escapes(string: string, len: number, from: number, to: number): string {
	let d = '';
	let i = 0;
	if (len === -1) len = string.length;
	while (i < len) {
		if (at(string, i) === 92) {
			if (!to || at(string, i + 1) === from) {
				const c = to ? to : at(string, i + 1);
				if (c === 0) return d;
				d += String.fromCharCode(c);
				i += 2;
				continue;
			}
			i++; // skip backslash in string[]
			d += '\\';
			// fall through: copy next char verbatim
		}
		const c = at(string, i++);
		if (c === 0) return d;
		d += String.fromCharCode(c);
	}
	return d;
}

function copy_parsing_escapes(string: string, len: number, delim: number): string {
	// sed recognizes \n; GNU sed also recognizes \t and \r
	for (const [to, from] of [[10, 110], [9, 116], [13, 114]]) {
		string = parse_escapes(string, len, from, to);
		len = string.length;
	}
	// then unescape the escaped delimiter: in 's+9\++X+' the
	// pattern is "9+", not "9\+"
	if (delim) string = parse_escapes(string, len, delim & 0xff, delim & 0xff);
	return string;
}

// the index of the next regexp delimiter in STR from START not preceded by
// a backslash; a negative delimiter disables square bracket checking
function index_of_next_unescaped_regexp_delim(delimiter: number, str: string, start: number): number {
	let bracket = -1;
	let escaped = 0;
	let idx = 0;
	let ch;
	if (delimiter < 0) {
		bracket--;
		delimiter = -delimiter;
	}
	for (; (ch = schar(at(str, start + idx))) !== 0; idx++) {
		if (bracket >= 0) {
			if (ch === 93 && !(bracket === idx - 1 || (bracket === idx - 2 && at(str, start + idx - 1) === 94))) bracket = -1;
		} else if (escaped) {
			escaped = 0;
		} else if (ch === 92) {
			escaped = 1;
		} else if (bracket === -1 && ch === 91) {
			bracket = idx;
		} else if (ch === delimiter) {
			return idx;
		}
	}
	// if we make it to here, we've hit the end of the string
	return bb_error_msg_and_die("unmatched '%c'", delimiter);
}

// the match and replacement of s or y, and the index (from START) of the
// third delimiter
function parse_regex_delim(cmdstr: string, start: number): { match: string; replace: string; idx: number } {
	let p = start;
	// the 's' or 'y' must be followed by the delimiter
	if (at(cmdstr, start) === 0) bb_simple_error_msg_and_die('bad format in substitution expression');
	const delimiter = at(cmdstr, p++);

	// save the match string
	let idx = index_of_next_unescaped_regexp_delim(delimiter, cmdstr, p);
	const match = copy_parsing_escapes(cmdstr.slice(p, p + idx), idx, schar(delimiter));
	// save the replacement string
	p += idx + 1;
	idx = index_of_next_unescaped_regexp_delim(-delimiter, cmdstr, p);
	const replace = copy_parsing_escapes(cmdstr.slice(p, p + idx), idx, delimiter !== 38 ? schar(delimiter) : 0);
	return { match, replace, idx: p - start + idx };
}

// the length of the address at POS; sets *LINENUM or *REGEX
function get_address(my_str: string, start: number, linenum: { v: number }, regex: { v: Regex | null }): number {
	let pos = start;
	if (isdigit(at(my_str, start))) {
		const r = strtol(my_str.slice(start), 10);
		linenum.v = r.value;
		pos = start + r.end;
	} else if (at(my_str, start) === 36) {
		linenum.v = -1;
		pos++;
	} else if (at(my_str, start) === 47 || at(my_str, start) === 92) {
		let delimiter = 47;
		if (at(my_str, start) === 92) delimiter = schar(at(my_str, ++pos));
		const next = index_of_next_unescaped_regexp_delim(delimiter, my_str, ++pos);
		if (next !== 0) {
			const temp = copy_parsing_escapes(my_str.slice(pos, pos + next), next, 0);
			G.previous_regex_ptr = regex.v = xregcomp(temp, G.regex_type);
		} else {
			regex.v = G.previous_regex_ptr;
			if (!G.previous_regex_ptr) bb_simple_error_msg_and_die('no previous regexp');
		}
		// Move position to next character after last delimiter
		pos += next + 1;
	}
	return pos - start;
}

// Grab a filename.  Whitespace at start is skipped, then goes to EOL.
function parse_file_cmd(filecmdstr: string, from: number, retval: { v: string }): number {
	const start = skip_whitespace(filecmdstr, from);
	let eol = filecmdstr.indexOf('\n', start);
	if (eol < 0) eol = filecmdstr.length;
	if (eol === start) bb_simple_error_msg_and_die('empty filename');
	if (at(filecmdstr, eol)) {
		// If lines glued together, put backslash back.
		retval.v = filecmdstr.slice(start, eol) + '\\';
	} else {
		retval.v = filecmdstr.slice(start);
	}
	return eol - from;
}

function parse_subst_cmd(sed_cmd: sed_cmd_t, substr: string, start: number): number {
	let cflags = G.regex_type;
	// s/match/replace/ #giIpw: the delimiters are mandatory, flags optional
	const r = parse_regex_delim(substr, start);
	const match = r.match;
	sed_cmd.string = r.replace;
	let idx = r.idx;

	// process the flags
	sed_cmd.which_match = 1;
	out: while (at(substr, start + ++idx)) {
		const c = at(substr, start + idx);
		// Parse match number
		if (isdigit(c)) {
			if (at(match, 0) !== 94) {
				// Match 0 treated as all, multiple matches we take the last one.
				const n = strtol(substr.slice(start + idx), 10);
				sed_cmd.which_match = n.value >>> 0;
				idx = idx + n.end - 1;
			}
			continue;
		}
		// Skip spaces
		if (isspace(c)) continue;

		switch (c) {
			// Replace all occurrences
			case 103: // 'g'
				sed_cmd.which_match = 0;
				break;
			// Print pattern space
			case 112: // 'p'
				sed_cmd.sub_p = 1;
				break;
			// Write to file
			case 119: { // 'w'
				const fname = { v: '' };
				idx += parse_file_cmd(substr, start + idx + 1, fname);
				sed_cmd.sw_file = sed_xfopen_w(fname.v);
				sed_cmd.sw_last_char.v = 10;
				break;
			}
			// Ignore case (gnu extension)
			case 105: // 'i'
			case 73: // 'I'
				cflags |= REG_ICASE;
				break;
			// Comment
			case 35: // '#'
				idx += substr.length - (start + idx);
				break out;
			// End of command
			case 59: // ';'
			case 125: // '}'
				break out;
			default:
				bb_simple_error_msg_and_die('bad option in substitution expression');
		}
	}
	// compile the match string into a regex; an empty one uses the last
	// regex used at runtime
	if (match !== '') sed_cmd.sub_match = xregcomp(match, cflags);
	return idx;
}

const cmd_letters = 'saicrw:btTydDgGhHlnNpPqx={}';
const IDX_s = 0, IDX_c = 3, IDX_w = 5, IDX_T = 9, IDX_y = 10, IDX_nul = cmd_letters.length;

// Process the commands arguments; returns the index past them
function parse_cmd_args(sed_cmd: sed_cmd_t, cmdstr: string, p: number): number {
	let idx = cmd_letters.indexOf(String.fromCharCode(sed_cmd.cmd));
	if (idx < 0 || sed_cmd.cmd === 0) idx = IDX_nul;

	// handle (s)ubstitution command
	if (idx === IDX_s) {
		p += parse_subst_cmd(sed_cmd, cmdstr, p);
	} else if (idx <= IDX_c) {
		// handle edit cmds: (a)ppend, (i)nsert, and (c)hange
		if (idx < IDX_c) {
			if (sed_cmd.end_line || sed_cmd.end_match)
				bb_error_msg_and_die("command '%c' uses only one address", sed_cmd.cmd);
		}
		for (;;) {
			if (at(cmdstr, p) === 10 || at(cmdstr, p) === 92) {
				p++;
				break;
			}
			if (!isspace(at(cmdstr, p))) break;
			p++;
		}
		const len = cmdstr.length - p;
		sed_cmd.string = copy_parsing_escapes(cmdstr.slice(p), len, 0);
		p += len;
		// "\anychar" -> "anychar"
		sed_cmd.string = parse_escapes(sed_cmd.string, -1, 0, 0);
	} else if (idx <= IDX_w) {
		// handle file cmds: (r)ead and (w)rite
		if (idx < IDX_w) {
			if (sed_cmd.end_line || sed_cmd.end_match)
				bb_error_msg_and_die("command '%c' uses only one address", sed_cmd.cmd);
		}
		const s = { v: '' };
		p += parse_file_cmd(cmdstr, p, s);
		sed_cmd.string = s.v;
		if (sed_cmd.cmd === 119) {
			sed_cmd.sw_file = sed_xfopen_w(sed_cmd.string);
			sed_cmd.sw_last_char.v = 10;
		}
	} else if (idx <= IDX_T) {
		// handle branch commands :, b, t, T
		p = skip_whitespace(cmdstr, p);
		const length = strcspn(cmdstr, p, semicolon_whitespace);
		if (length) {
			sed_cmd.string = cmdstr.slice(p, p + length);
			p += length;
		}
	} else if (idx === IDX_y) {
		// translation command
		const i = schar(at(cmdstr, p));
		const r = parse_regex_delim(cmdstr, p);
		p += r.idx + 1;
		// \n already parsed, but \delimiter needs unescaping.
		const match = parse_escapes(r.match, -1, i & 0xff, i & 0xff);
		const replace = parse_escapes(r.replace, -1, i & 0xff, i & 0xff);
		let s = '';
		for (let k = 0; at(match, k) && at(replace, k); k++) s += match[k] + replace[k];
		sed_cmd.string = s;
	} else if (idx >= IDX_nul) {
		// not a single-letter command that takes no arguments
		bb_error_msg_and_die('unsupported command %c', sed_cmd.cmd);
	}
	// give back whatever's left over
	return p;
}

// Parse address+command sets, skipping comment lines.
function add_cmd(cmdstr: string): void {
	// Append this line to any unfinished line from last time.
	if (G.add_cmd_line != null) {
		cmdstr = G.add_cmd_line = G.add_cmd_line + '\n' + cmdstr;
	}

	// If this line ends with unescaped backslash, request next line.
	const len = cmdstr.length;
	let n = len;
	while (n && at(cmdstr, n - 1) === 92) n--;
	if ((len - n) & 1) {
		// odd number of trailing backslashes
		G.add_cmd_line = cmdstr.slice(0, len - 1);
		return;
	}

	// Loop parsing all commands in this line.
	let p = 0;
	while (at(cmdstr, p)) {
		// Skip leading whitespace and semicolons
		p += strspn(cmdstr, p, semicolon_whitespace);

		// If no more commands, exit.
		if (!at(cmdstr, p)) break;

		// if this is a comment, jump past it and keep going
		if (at(cmdstr, p) === 35) {
			// "#n" is the same as using -n on the command line
			if (at(cmdstr, p + 1) === 110) G.be_quiet.v++;
			let q = p;
			while (at(cmdstr, q) && at(cmdstr, q) !== 10 && at(cmdstr, q) !== 13) q++;
			if (!at(cmdstr, q)) break;
			p = q;
			continue;
		}

		// format is: [addr][,addr][!]cmd
		const sed_cmd: sed_cmd_t = {
			beg_match: null, end_match: null, sub_match: null, beg_line: 0, beg_line_orig: 0, end_line: 0,
			end_line_orig: 0, sw_file: null, string: null, which_match: 0, invert: 0, in_match: 0, sub_p: 0,
			sw_last_char: { v: 0 }, cmd: 0,
		};

		// first part (if present) is an address: either a '$', a number or a /regex/
		const ln = { v: 0 }, re: { v: Regex | null } = { v: null };
		p += get_address(cmdstr, p, ln, re);
		sed_cmd.beg_line = ln.v;
		sed_cmd.beg_match = re.v;
		sed_cmd.beg_line_orig = sed_cmd.beg_line;

		// second part (if present) will begin with a comma
		if (at(cmdstr, p) === 44) {
			let idx;
			p++;
			if (at(cmdstr, p) === 43 && isdigit(at(cmdstr, p + 1))) {
				// GNU address2 "+num": the next num lines after address1
				const r = strtol(cmdstr.slice(p + 1), 10);
				idx = r.value;
				sed_cmd.end_line = -2 - idx;
				p = p + 1 + r.end;
			} else {
				const eln = { v: 0 }, ere: { v: Regex | null } = { v: null };
				idx = get_address(cmdstr, p, eln, ere);
				sed_cmd.end_line = eln.v;
				sed_cmd.end_match = ere.v;
				p += idx;
				idx--; // if 0, trigger error check below
			}
			if (idx < 0) bb_simple_error_msg_and_die('no address after comma');
			sed_cmd.end_line_orig = sed_cmd.end_line;
		}

		// skip whitespace before the command
		p = skip_whitespace(cmdstr, p);

		// Check for inversion flag
		if (at(cmdstr, p) === 33) {
			sed_cmd.invert = 1;
			p++;
			p = skip_whitespace(cmdstr, p);
		}

		// last part (mandatory) will be a command
		if (!at(cmdstr, p)) bb_simple_error_msg_and_die('missing command');
		sed_cmd.cmd = at(cmdstr, p++);
		p = parse_cmd_args(sed_cmd, cmdstr, p);

		// "sed 'pd'" is allowed, GNU sed wants a separator
		G.sed_cmd.push(sed_cmd);
	}

	// If we glued multiple lines together, free the memory.
	G.add_cmd_line = null;
}

function pipe_putc(c: number): void {
	G.pipeline.push(c);
}

function do_subst_w_backrefs(line: string, lp: number, replace: string): void {
	let i, j;
	// go through the replacement string
	for (i = 0; at(replace, i); i++) {
		// a backreference (\1, \2, etc.): the backref'ed text
		if (at(replace, i) === 92) {
			const backref = (at(replace, ++i) - 48) >>> 0;
			if (backref <= 9) {
				if (G.regmatch[backref].rm_so !== -1) {
					j = G.regmatch[backref].rm_so;
					while (j < G.regmatch[backref].rm_eo) pipe_putc(at(line, lp + j++));
				}
				continue;
			}
			// a backslash escaped character: the character
			pipe_putc(at(replace, i));
			continue;
		}
		// an unescaped '&': the whole matched text
		if (at(replace, i) === 38) {
			j = G.regmatch[0].rm_so;
			while (j < G.regmatch[0].rm_eo) pipe_putc(at(line, lp + j++));
			continue;
		}
		// Otherwise just output the character.
		pipe_putc(at(replace, i));
	}
}

function do_subst_command(sed_cmd: sed_cmd_t, line_p: { v: string }): number {
	const line = line_p.v;
	let lp = 0;
	let match_count = 0;
	let altered = 0;
	let prev_match_empty = true;
	let tried_at_eol = false;
	let current_regex = sed_cmd.sub_match;

	// Handle empty regex.
	if (!current_regex) {
		current_regex = G.previous_regex_ptr;
		if (!current_regex) bb_simple_error_msg_and_die('no previous regexp');
	}
	G.previous_regex_ptr = current_regex;

	// Find the first match
	if (REG_NOMATCH === regexec(current_regex!, line, 10, G.regmatch, 0)) return 0;

	// Initialize temporary output buffer.
	G.pipeline = [];

	// Now loop through, substituting for matches
	do {
		const start = G.regmatch[0].rm_so;
		let end = G.regmatch[0].rm_eo;
		let i;

		match_count++;

		next: {
			// not the match we want: the old line up to its end, then on
			if (sed_cmd.which_match && sed_cmd.which_match !== match_count) {
				for (i = 0; i < end; i++) pipe_putc(at(line, lp++));
				// Null match? Print one more char
				if (start === end && at(line, lp)) pipe_putc(at(line, lp++));
				break next;
			}

			// Print everything before the match
			for (i = 0; i < start; i++) pipe_putc(at(line, lp + i));

			// the substitution string, unless an empty match follows a
			// non-empty one: "cccd" with "c*" and "R" gives "RdR", not "RRdR"
			if (prev_match_empty || start !== 0 || start !== end) {
				do_subst_w_backrefs(line, lp, sed_cmd.string!);
				// Flag that something has changed
				altered = 1;
			}

			// an empty match ("c*"): the char after it goes out verbatim
			// before the next attempt
			prev_match_empty = start === end;
			if (prev_match_empty) {
				if (!at(line, lp + end)) {
					tried_at_eol = true;
				} else {
					pipe_putc(at(line, lp + end));
					end++;
				}
			}

			// Advance past the match
			lp += end;

			// if we're not doing this globally, get out now
			if (sed_cmd.which_match !== 0) break;
		}
		// next: Exit if we are at EOL and already tried matching at it
		if (at(line, lp) === 0) {
			if (tried_at_eol) break;
			tried_at_eol = true;
		}
	} while (regexec(current_regex!, line.slice(lp), 10, G.regmatch, REG_NOTBOL) !== REG_NOMATCH);

	// Copy rest of string into output pipeline
	for (;;) {
		const c = at(line, lp++);
		pipe_putc(c);
		if (c === 0) break;
	}

	const buf = G.pipeline;
	const nul = buf.indexOf(0);
	line_p.v = String.fromCharCode(...buf.slice(0, nul));
	return altered;
}

// the index of the command with this label (not for a null label)
function branch_to(label: string): number {
	for (let k = 0; k < G.sed_cmd.length; k++) {
		const sed_cmd = G.sed_cmd[k];
		if (sed_cmd.cmd === 58 && sed_cmd.string != null && sed_cmd.string === label) return k;
	}
	return bb_error_msg_and_die("can't find label for jump to '%s'", label);
}

function append(s: string): void {
	G.append_head.push(s);
}

// NO_EOL_CHAR and last_puts_char emulate GNU sed: a file's unterminated
// last line gets a '\n' only when more output follows
const NO_EOL_CHAR = 1, LAST_IS_NUL = 2;

function puts_maybe_newline(s: string, file: FILE, last_puts_char: { v: number }, last_gets_char: number): void {
	let lpc = last_puts_char.v;

	// a '\n' between two files when the first file's last line was not terminated
	if (lpc !== 10 && lpc !== 0) {
		fputc(10, file);
		lpc = 10;
	}
	fputs(s, file);

	// 'x' - just something which is not '\n', '\0' or NO_EOL_CHAR
	if (at(s, 0)) lpc = 120;

	// had trailing '\0' and it was last char of file?
	if (last_gets_char === LAST_IS_NUL) {
		fputc(0, file);
		lpc = 120;
	} else if (last_gets_char !== NO_EOL_CHAR) {
		// had trailing '\n' or '\0'?
		fputc(last_gets_char, file);
		lpc = last_gets_char;
	}

	if (ferror(file)) {
		XG.xfunc_error_retval = 4; // It's what gnu sed exits with...
		bb_simple_error_msg_and_die(bb_msg_write_error);
	}
	last_puts_char.v = lpc;
}

function flush_append(last_puts_char: { v: number }): void {
	// Output appended lines. They do not keep the "nonterminated-ness" of
	// the last line: '\n' always
	let data;
	while ((data = G.append_head.shift()) !== undefined) puts_maybe_newline(data, G.nonstdout, last_puts_char, 10);
}

// the next line of input from G.input_file_list, flushing the append
// buffer; GETS_CHAR gets its terminator, or NO_EOL_CHAR
function get_next_line(gets_char: { v: number }, last_puts_char: { v: number }): string | null {
	let temp: string | null = null;
	let gc;

	flush_append(last_puts_char);

	// returned if the last line in the file ends with neither '\n' nor '\0'
	gc = NO_EOL_CHAR;
	for (; G.current_input_file <= G.last_input_file; G.current_input_file++) {
		let fp = G.current_fp;
		if (!fp) {
			const path = G.input_file_list[G.current_input_file];
			fp = stdin;
			if (path !== STDIN_NAME) {
				fp = fopen_or_warn(path, 'r');
				if (!fp) {
					G.exitcode = 1;
					continue;
				}
			}
			G.current_fp = fp;
		}
		// a line up to a newline or NUL byte, inclusive
		const len = { value: 0 };
		temp = bb_get_chunk_from_file(fp, len);
		if (temp != null) {
			const c = at(temp, len.value - 1);
			if (c === 10 || c === 0) {
				temp = temp.slice(0, len.value - 1);
				gc = c;
				if (c === 0) {
					const ch = fgetc(fp);
					if (ch !== EOF) ungetc(ch, fp);
					else gc = LAST_IS_NUL;
				}
			}
			// else NO_EOL_CHAR goes to *gets_char
			break;
		}
		// Close this file and advance to next one
		fclose_if_not_stdin(fp);
		G.current_fp = null;
	}
	gets_char.v = gc;
	return temp;
}

function beg_match(sed_cmd: sed_cmd_t, pattern_space: string): number {
	const retval = sed_cmd.beg_match != null && !regexec(sed_cmd.beg_match, pattern_space, 0, null, 0);
	if (retval) G.previous_regex_ptr = sed_cmd.beg_match;
	return retval ? 1 : 0;
}

// Process all the lines in all the files
function process_files(): void {
	let next_line: string | null;
	let linenum = 0;
	const last_puts_char = { v: 10 };
	let last_gets_char = 0;
	const next_gets_char = { v: 0 };
	let substituted;
	const sed_puts = (s: string, n: number): void => puts_maybe_newline(s, G.nonstdout, last_puts_char, n);

	// Prime the pump
	next_line = get_next_line(next_gets_char, last_puts_char);

	// Go through every line in each file
	for (;;) {
		// again:
		substituted = 0;

		// Advance to next line.  Stop if out of lines.
		if (next_line == null) return;
		let pattern_space: string = next_line;
		last_gets_char = next_gets_char.v;

		// Read one line in advance so we can act on the last line, the '$' address
		next_line = get_next_line(next_gets_char, last_puts_char);
		linenum++;

		let discard_line = false;
		restart: for (;;) {
			cmds: for (let k = 0; k < G.sed_cmd.length; k++) {
				let sed_cmd = G.sed_cmd[k];
				const old_matched = sed_cmd.in_match;
				if (!old_matched) sed_cmd.end_line = sed_cmd.end_line_orig;

				// Determine if this command matches this line: a continued
				// multi-line match, no range needed, the start of a numerical
				// range (even past its numeric end, as GNU sed does), the begin
				// address regex, or the last line of input
				sed_cmd.in_match = sed_cmd.in_match ||
					(!sed_cmd.beg_line && !sed_cmd.end_line && !sed_cmd.beg_match && !sed_cmd.end_match) ||
					(sed_cmd.beg_line > 0 &&
						(sed_cmd.end_line || sed_cmd.end_match
							? sed_cmd.beg_line <= linenum // N,end
							: sed_cmd.beg_line === linenum)) || // N
					beg_match(sed_cmd, pattern_space) ||
					(sed_cmd.beg_line === -1 && next_line == null)
					? 1 : 0;

				// Snapshot the value
				const matched = sed_cmd.in_match;

				// Is this line the end of the current match?
				if (matched) {
					if (sed_cmd.end_line <= -2) {
						// address2 is +N, i.e. N lines from beg_line
						sed_cmd.end_line = linenum + (-sed_cmd.end_line - 2);
					}
					// once matched, "n,xxx" range is dead, disabling it
					if (sed_cmd.beg_line > 0) sed_cmd.beg_line = -2;
					sed_cmd.in_match = !(
						// has the ending line come, or is this a single address command?
						(sed_cmd.end_line
							? sed_cmd.end_line === -1
								? next_line == null
								: sed_cmd.end_line <= linenum
							: !sed_cmd.end_match) ||
						// or does this line matches our last address regex
						(sed_cmd.end_match && old_matched && regexec(sed_cmd.end_match, pattern_space, 0, null, 0) === 0)
					) ? 1 : 0;
				}

				// Skip blocks of commands we didn't match
				if (sed_cmd.cmd === 123) {
					if (sed_cmd.invert ? matched : !matched) {
						let nest_cnt = 0;
						for (;;) {
							if (sed_cmd.cmd === 123) nest_cnt++;
							if (sed_cmd.cmd === 125) {
								nest_cnt--;
								if (nest_cnt === 0) break;
							}
							k++;
							if (k >= G.sed_cmd.length) bb_simple_error_msg_and_die('unterminated {');
							sed_cmd = G.sed_cmd[k];
						}
					}
					continue;
				}

				// Okay, so did this line match?
				if (sed_cmd.invert ? matched : !matched) continue;

				// Update last used regex in case a blank substitute BRE is found
				if (sed_cmd.beg_match) G.previous_regex_ptr = sed_cmd.beg_match;

				// actual sedding
				let c = sed_cmd.cmd;
				// 'P' without a newline and 'D' without one fall through
				if (c === 80) {
					const tmp = pattern_space.indexOf('\n');
					if (tmp >= 0) {
						sed_puts(pattern_space.slice(0, tmp), 10);
						continue;
					}
					c = 112;
				}
				if (c === 68) {
					const tmp = pattern_space.indexOf('\n');
					if (tmp >= 0) {
						pattern_space = pattern_space.slice(tmp + 1);
						continue restart;
					}
					c = 100;
				}
				switch (c) {
					// Print line number
					case 61: // '='
						fprintf(G.nonstdout, '%d\n', linenum);
						break;

					// Write the current pattern space to output; before the
					// last line, even a nonterminated one gets '\n' (as gnu sed)
					case 112: // 'p'
						sed_puts(pattern_space, 10);
						break;

					// discard this line.
					case 100: // 'd'
						discard_line = true;
						break cmds;

					// Substitute with regex
					case 115: { // 's'
						const ps: { v: string } = { v: pattern_space };
						const r = do_subst_command(sed_cmd, ps);
						pattern_space = ps.v;
						if (!r) break;
						substituted |= 1;
						// handle p option
						if (sed_cmd.sub_p) sed_puts(pattern_space, last_gets_char);
						// handle w option
						if (sed_cmd.sw_file) puts_maybe_newline(pattern_space, sed_cmd.sw_file, sed_cmd.sw_last_char, last_gets_char);
						break;
					}

					// Append line to linked list to be printed later
					case 97: // 'a'
						append(sed_cmd.string!);
						break;

					// Insert text before this line
					case 105: // 'i'
						sed_puts(sed_cmd.string!, 10);
						break;

					// Cut and paste text (replace); only on the last line of a range
					case 99: // 'c'
						if (!sed_cmd.in_match) sed_puts(sed_cmd.string!, 10);
						discard_line = true;
						break cmds;

					// Read file, append contents to output
					case 114: { // 'r'
						const rfile = fopen_for_read(sed_cmd.string!);
						if (rfile) {
							let line;
							while ((line = xmalloc_fgetline(rfile)) !== null) append(line);
							fclose(rfile);
						}
						break;
					}

					// Write pattern space to file.
					case 119: // 'w'
						puts_maybe_newline(pattern_space, sed_cmd.sw_file!, sed_cmd.sw_last_char, last_gets_char);
						break;

					// Read next line from input
					case 110: // 'n'
						if (!G.be_quiet.v) sed_puts(pattern_space, last_gets_char);
						if (next_line == null) {
							// If no next line, jump to end of script and exit.
							discard_line = true;
							break cmds;
						}
						pattern_space = next_line;
						last_gets_char = next_gets_char.v;
						next_line = get_next_line(next_gets_char, last_puts_char);
						substituted = 0;
						linenum++;
						break;

					// Quit.  End of script, end of input.
					case 113: // 'q'
						next_line = null;
						break cmds;

					// Append the next line to the current line
					case 78: // 'N'
						// no next line: GNU sed prints the pattern space (unless -n)
						if (next_line == null) break cmds;
						pattern_space = pattern_space + '\n' + next_line;
						last_gets_char = next_gets_char.v;
						next_line = get_next_line(next_gets_char, last_puts_char);
						linenum++;
						break;

					// Test/branch if substitution occurred, then if it did not, then branch
					case 116: // 't'
					case 84: // 'T'
					case 98: // 'b'
						if (c === 116) {
							if (!substituted) break;
							substituted = 0;
						}
						if (c !== 98) {
							if (substituted) break;
						}
						if (!sed_cmd.string) break cmds;
						k = branch_to(sed_cmd.string);
						break;

					// Transliterate characters
					case 121: { // 'y'
						const map = sed_cmd.string!;
						let out = '';
						for (let i = 0; i < pattern_space.length; i++) {
							let ch = pattern_space[i];
							for (let j = 0; at(map, j); j += 2) {
								if (pattern_space[i] === map[j]) {
									ch = map[j + 1];
									break;
								}
							}
							out += ch;
						}
						pattern_space = out;
						break;
					}
					case 103: // 'g': Replace pattern space with hold space
						pattern_space = G.hold_space != null ? G.hold_space : '';
						break;
					case 71: // 'G': Append newline and hold space to pattern space
						pattern_space = pattern_space + '\n' + (G.hold_space != null ? G.hold_space : '');
						last_gets_char = 10;
						break;
					case 104: // 'h': Replace hold space with pattern space
						G.hold_space = pattern_space;
						break;
					case 72: // 'H': Append newline and pattern space to hold space
						G.hold_space = (G.hold_space != null ? G.hold_space : '') + '\n' + pattern_space;
						break;
					case 120: { // 'x': Exchange hold and pattern space
						const tmp = pattern_space;
						pattern_space = G.hold_space != null ? G.hold_space : '';
						last_gets_char = 10;
						G.hold_space = tmp;
						break;
					}
				}
			}
			break;
		}

		// discard_commands: print the line unless told to be quiet ('-n')
		// or the line was suppressed (ala 'd'elete)
		if (!discard_line && !G.be_quiet.v) sed_puts(pattern_space, last_gets_char);

		// discard_line:
		flush_append(last_puts_char);
	}
}

// A command line argument with embedded newlines is multiple command lines
// (an escaped newline, 's/e/z\<newline>z/', is glued back by add_cmd ()).
function add_cmd_block(cmdstr: string): void {
	for (const line of cmdstr.split('\n')) add_cmd(line);
}

export function sed_main(argc: number, argv: string[]): number {
	void argc;
	const sed_longopts =
		'in-place\0' + Optional_argument + 'i' +
		'regexp-extended\0' + No_argument + 'r' +
		'quiet\0' + No_argument + 'n' +
		'silent\0' + No_argument + 'n' +
		'expression\0' + Required_argument + 'e' +
		'file\0' + Required_argument + 'f';

	G = {
		be_quiet: { v: 0 }, regex_type: 0, nonstdout: stdout, outname: null, hold_space: null, exitcode: 0,
		current_input_file: 0, last_input_file: 0, input_file_list: [], current_fp: null, regmatch: [],
		previous_regex_ptr: null, sed_cmd: [], append_head: [], FILE_head: [], add_cmd_line: null, pipeline: [],
	};
	for (let i = 0; i < 10; i++) G.regmatch.push({ rm_so: 0, rm_eo: 0 });

	// Lie to autoconf when it starts asking stupid questions.
	if (argv[1] !== undefined && argv[1] === '--version') {
		puts('This is not GNU sed version 4.0');
		return 0;
	}

	// -i must be first, to match OPT_in_place; -E is a synonym of -r
	const opt_i: { v: string | null } = { v: null };
	const opt_e = { v: [] as string[] }, opt_f = { v: [] as string[] };
	const opt = getopt32long(argv, '^' + 'i::rEne:*f:*' + '\0' + 'nn', sed_longopts, opt_i, opt_e, opt_f, G.be_quiet);
	argv = argv.slice(go.optind);
	if (opt & OPT_in_place) die.func = cleanup_outname;
	if (opt & (2 | 4)) G.regex_type |= REG_EXTENDED; // -r or -E
	for (const e of opt_e.v) add_cmd_block(e);
	for (const f of opt_f.v) {
		let line;
		const cmdfile = xfopen_stdin(f);
		while ((line = xmalloc_fgetline(cmdfile)) !== null) add_cmd(line);
		fclose_if_not_stdin(cmdfile);
	}
	// if we didn't get a pattern from -e or -f, use argv[0]
	let ai = 0;
	if (!(opt & 0x30)) {
		if (argv[ai] === undefined) bb_show_usage();
		add_cmd_block(argv[ai++]);
	}
	argv = argv.slice(ai);
	// Flush any unfinished commands.
	add_cmd('');

	// By default, we write to stdout
	G.nonstdout = stdout;

	// the files to process; none or '-': stdin
	G.input_file_list = argv;
	if (argv[0] === undefined) {
		if (opt & OPT_in_place) bb_error_msg_and_die(bb_msg_requires_arg, '-i');
		argv[0] = STDIN_NAME;
	} else {
		for (let k = 0; argv[k] !== undefined; k++) {
			if (k) G.last_input_file++;
			if (!(opt & OPT_in_place)) {
				if (argv[k] === '-') {
					argv[k] = STDIN_NAME;
					process_files();
				}
				continue;
			}

			// -i: process each FILE separately:
			const statbuf = stat(argv[k]);
			if (statbuf === null) {
				bb_simple_perror_msg(argv[k]);
				G.exitcode = 1;
				G.current_input_file++;
				continue;
			}
			const tmpl = { s: xasprintf('%sXXXXXX', argv[k]) };
			G.outname = tmpl.s;
			const nonstdoutfd = xmkstemp(tmpl);
			G.outname = tmpl.s;
			G.nonstdout = xfdopen_for_write(nonstdoutfd);
			// chmod'ing AFTER chown would preserve suid/sgid bits, but GNU
			// sed 4.2.1 does not preserve them either
			fchmod(nonstdoutfd, statbuf.mode);
			fchown(nonstdoutfd, statbuf.uid, statbuf.gid);

			process_files();
			fflush(G.nonstdout);
			if (ferror(G.nonstdout)) {
				XG.xfunc_error_retval = 4; // It's what gnu sed exits with...
				bb_simple_error_msg_and_die(bb_msg_write_error);
			}
			fclose(G.nonstdout);
			G.nonstdout = stdout;

			if (opt_i.v != null) {
				const backupname = xasprintf('%s%s', argv[k], opt_i.v);
				xrename(argv[k], backupname);
			}
			// else unlink(*argv); - rename below does this
			xrename(G.outname, argv[k]);
			G.outname = null;

			// Fix disabled range matches and mangled ",+N" ranges
			for (const sed_cmd of G.sed_cmd) {
				sed_cmd.beg_line = sed_cmd.beg_line_orig;
				sed_cmd.end_line = sed_cmd.end_line_orig;
			}
		}
	}

	process_files();

	return G.exitcode;
}

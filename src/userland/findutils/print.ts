// GNU findutils 4.10.0, find/print.c: -printf and -fprintf.
// Copyright (C) 1990-2024 Free Software Foundation, Inc.
// GPL-3.0-or-later; see COPYING in this directory.
import { type Bytes, type Stat, type Timespec, type Tm, errnoOf, S_IFMT, S_IFREG, S_IFDIR, S_IFLNK, S_IFSOCK, S_IFBLK, S_IFCHR, S_IFIFO, S_ISLNK } from './system';
import { error } from './lib';
import { cprintf, human_readable, human_ceiling, filemodestring, strftime } from './format';
import {
	type Find, type FormatVal, type ParserTable, type Predicate, type Segment,
	KIND_PLAIN, KIND_STOP, KIND_FORMAT, NeedsNothing, NeedsLinkName, NeedsType, NeedsInodeNumber, NeedsStatInfo, NeedsAccessInfo,
} from './defs';
import { insert_primary_withpred, following_links, nonfatal_target_file_error, nonfatal_nontarget_file_error, safely_quote_err_filename } from './util';
import { base_name, print_quoted } from './pred';
import { filesystem_type } from './fstype';

const ST_NBLOCKSIZE = 512;
// strchr (S, C): a NUL C finds the terminator.
const strchr = (s: Bytes, c: Bytes | undefined) => c === undefined || c === '\0' || s.includes(c);
const isdigit = (c: Bytes | undefined) => c !== undefined && c >= '0' && c <= '9';

// Create a new segment with type KIND from the text FORMAT; a %-directive
// gets its conversion letter appended, as in C.
function make_segment(list: Segment[], format: Bytes, kind: number, format_char: Bytes, aux_format_char: Bytes, pred: Predicate): void {
	let mycost = NeedsNothing;
	// strncpy: the copy stops at a NUL and pads with NULs.
	const nul = format.indexOf('\0');
	let text = nul < 0 ? format : format.slice(0, nul) + '\0'.repeat(format.length - nul);
	const seg: Segment = { segkind: kind, format_char: [format_char, aux_format_char], text, text_len: format.length };
	list.push(seg);
	if (kind === KIND_PLAIN || kind === KIND_STOP) return;
	switch (format_char) {
	case '%': text += '%'; break;
	case 'l': pred.need_stat = true; mycost = NeedsLinkName; text += 's'; break;
	case 'y': pred.need_type = true; mycost = NeedsType; text += 's'; break;
	case 'i': pred.need_inum = true; mycost = NeedsInodeNumber; text += 's'; break;
	case 'a': case 'A': case 'B': case 'c': case 'C': case 'F': case 'g': case 'M': case 's': case 't': case 'T': case 'u':
		pred.need_stat = true; mycost = NeedsStatInfo; text += 's'; break;
	case 'S': pred.need_stat = true; mycost = NeedsStatInfo; text += 'g'; break;
	// true for amortised effect
	case 'Y': pred.need_stat = true; mycost = NeedsType; text += 's'; break;
	case 'f': case 'h': case 'p': case 'P': text += 's'; break;
	case 'Z': mycost = NeedsAccessInfo; text += 's'; break;
	case 'H': text += 's'; break;
	// Numeric items that do not honour the #, 0 and + flags.
	case 'G': case 'U': case 'b': case 'D': case 'k': case 'n':
		pred.need_stat = true; mycost = NeedsStatInfo; text += 's'; break;
	// Numeric items that do.
	case 'd': text += 'd'; break;
	case 'm': text += 'o'; pred.need_stat = true; mycost = NeedsStatInfo; break;
	}
	seg.text = text;
	if (mycost > pred.p_cost) pred.p_cost = mycost;
}

const is_octal_char = (ch: Bytes | undefined) => ch !== undefined && ch >= '0' && ch <= '7';

function parse_escape_char(ch: Bytes | undefined): Bytes {
	switch (ch) {
	case 'a': return '\x07';
	case 'b': return '\b';
	case 'f': return '\f';
	case 'n': return '\n';
	case 'r': return '\r';
	case 't': return '\t';
	case 'v': return '\v';
	case '\\': return '\\';
	default: return '';
	}
}

// Scan past the flags, width and precision after the % at P.
function get_format_flags_length(s: Bytes[], p: number): number {
	let n = 0;
	for (; s[p + ++n] !== undefined && strchr('-+ #', s[p + n]);) { /* skip flags */ }
	while (isdigit(s[p + n])) n++;
	if (s[p + n] === '.') for (n++; isdigit(s[p + n]); n++) { /* skip precision */ }
	return n;
}

function get_format_specifer_length(ch: Bytes | undefined): number {
	if (strchr('abcdDfFgGhHiklmMnpPsStuUyYZ%', ch)) return 1;
	if (ch !== undefined && 'ABCT'.includes(ch)) return 2;
	return 0;
}

export async function insert_fprintf(f: Find, vec: FormatVal, entry: ParserTable, format: Bytes): Promise<boolean> {
	// The C scan edits the format in place (escapes become their byte).
	const s = format.split('');
	const str = (a: number, b: number) => s.slice(a, b).join('');
	const our_pred = insert_primary_withpred(f, entry, pred_fprintf, format);
	our_pred.side_effects = our_pred.no_default_print = true;
	our_pred.args.printf_vec = { ...vec, segment: [] };
	our_pred.need_type = false;
	our_pred.need_stat = false;
	our_pred.p_cost = NeedsNothing;
	const segs = our_pred.args.printf_vec.segment;
	let segstart = 0;
	let fmt_editpos: number;
	for (fmt_editpos = segstart; fmt_editpos < s.length; fmt_editpos++) {
		if (s[fmt_editpos] === '\\' && s[fmt_editpos + 1] === 'c') {
			make_segment(segs, str(segstart, fmt_editpos), KIND_STOP, '', '', our_pred);
			if (our_pred.need_stat && our_pred.p_cost < NeedsStatInfo) our_pred.p_cost = NeedsStatInfo;
			our_pred.arg_text = s.join('');
			return true;
		} else if (s[fmt_editpos] === '\\') {
			let readpos = 1;
			if (s[fmt_editpos + readpos] === undefined) {
				await error(f.proc, 0, 0, "warning: escape `\\' followed by nothing at all");
				--readpos;
				// The '\\' itself is a reasonable result.
			} else if (is_octal_char(s[fmt_editpos + readpos])) {
				let n = 0, pos = 0;
				for (let i = 0; i < 3 && is_octal_char(s[fmt_editpos + readpos + pos]); i++, pos++)
					n = 8 * n + s[fmt_editpos + readpos + pos].charCodeAt(0) - 0x30;
				s[fmt_editpos] = String.fromCharCode(n & 0xff);
				readpos += pos - 1;
			} else {
				const val = parse_escape_char(s[fmt_editpos + readpos]);
				if (val) s[fmt_editpos] = val;
				else {
					await error(f.proc, 0, 0, 'warning: unrecognized escape `\\' + s[fmt_editpos + readpos] + "'");
					fmt_editpos += readpos;
					continue;
				}
			}
			make_segment(segs, str(segstart, fmt_editpos + 1), KIND_PLAIN, '', '', our_pred);
			segstart = fmt_editpos + readpos + 1; // Move past the escape.
			fmt_editpos += readpos; // Incremented immediately by `for'.
		} else if (s[fmt_editpos] === '%') {
			let len: number;
			if (s[fmt_editpos + 1] === undefined) {
				// Trailing %.  We don't like those.
				await error(f.proc, 1, 0, 'error: ' + str(fmt_editpos, s.length) + ' at end of format string');
			}
			if (s[fmt_editpos + 1] === '%') len = 1; // %% produces just %.
			else len = get_format_flags_length(s, fmt_editpos);
			fmt_editpos += len;
			len = get_format_specifer_length(s[fmt_editpos]);
			if (len && s[fmt_editpos + len - 1] !== undefined) {
				const fmt2 = len === 2 ? s[fmt_editpos + 1] : '';
				make_segment(segs, str(segstart, fmt_editpos), KIND_FORMAT, s[fmt_editpos], fmt2, our_pred);
				fmt_editpos += len - 1;
			} else {
				if (strchr('{[(', s[fmt_editpos]))
					await error(f.proc, 1, 0, 'error: the format directive `%' + (s[fmt_editpos] ?? '\0') + "' is reserved for future use");
				if (len === 2 && s[fmt_editpos + 1] === undefined)
					await error(f.proc, 0, 0, 'warning: format directive `%' + s[fmt_editpos] + "' should be followed by another character");
				else
					// An unrecognized % escape: print the char after the %.
					await error(f.proc, 0, 0, 'warning: unrecognized format directive `%' + s[fmt_editpos] + "'");
				make_segment(segs, str(segstart, fmt_editpos + 1), KIND_PLAIN, '', '', our_pred);
			}
			segstart = fmt_editpos + 1;
		}
	}
	if (fmt_editpos > segstart) make_segment(segs, str(segstart, fmt_editpos), KIND_PLAIN, '', '', our_pred);
	our_pred.arg_text = s.join('');
	return true;
}

function scan_for_digit_differences(p: Bytes, q: Bytes): { first: number; n: number } | null {
	let seen = false, first = 0, n = 0;
	let i: number;
	for (i = 0; i < p.length && i < q.length; i++) {
		if (p[i] !== q[i]) {
			if (!isdigit(p[i]) || !isdigit(q[i])) return null;
			if (!seen) { first = i; n = 1; seen = true; }
			else if (i - first === n) ++n; // Still in the first run.
			else return null; // More than one differing run.
		}
	}
	// strings are different lengths.
	if (i < p.length || i < q.length) return null;
	return { first, n };
}

// strftime FMT with TM, inserting NS after the seconds digits (found by
// formatting a time 11 seconds away and comparing).
function do_time_format(fmt: Bytes, p: Tm, ns: Bytes): Bytes {
	// The leading '_' keeps an empty expansion distinguishable.
	const timefmt = '_' + fmt;
	const altered_time = { ...p, sec: p.sec >= 11 ? p.sec - 11 : p.sec + 11 };
	let buf = strftime(timefmt, p);
	const altbuf = strftime(timefmt, altered_time);
	const d = scan_for_digit_differences(buf, altbuf);
	if (d && d.n === 2 && !isdigit(buf[d.first + d.n])) {
		const end_of_seconds = d.first + d.n;
		buf = buf.slice(0, end_of_seconds) + ns + buf.slice(end_of_seconds);
	}
	return buf.slice(1);
}

// A string formatting the time TS according to the strftime format
// character KIND.
function format_date(f: Find, ts: Timespec, kind: Bytes): Bytes {
	let fmt: Bytes;
	let need_ns_suffix: boolean;
	if (kind === '+') {
		fmt = '%Y-%m-%d+%T';
		need_ns_suffix = true;
	} else {
		fmt = '%' + kind;
		need_ns_suffix = kind === 'S' || kind === 'T' || kind === 'X' || kind === '@';
	}
	const ns_buf = need_ns_suffix ? cprintf('.%09ld0', ts.nsec) : '';
	if (kind !== '@') {
		let tm: Tm | null = null;
		try { tm = f.sys.localtime(ts.sec); } catch { tm = null; }
		if (tm) return do_time_format(fmt, tm, ns_buf);
	}
	// %@, or the fallback when localtime fails.
	const w = BigInt(ts.sec);
	let p = human_readable(w < 0n ? -w : w, human_ceiling, 1, 1);
	if (ts.sec < 0) p = '-' + p;
	if (need_ns_suffix) p += ns_buf;
	return p;
}

const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function ctime_format(f: Find, ts: Timespec): Bytes {
	let ptm: Tm | null = null;
	try { ptm = f.sys.localtime(ts.sec); } catch { ptm = null; }
	if (ptm) {
		const two = (n: number) => String(n).padStart(2, '0');
		// wkday mon mday hh:mm:ss.nnnnnnnnn yyyy
		return weekdays[ptm.wday] + ' ' + months[ptm.mon] + ' ' + String(ptm.mday).padStart(2, ' ') + ' '
			+ two(ptm.hour) + ':' + two(ptm.min) + ':' + two(ptm.sec) + '.' + String(ts.nsec).padStart(9, '0') + '0 '
			+ cprintf('%04d', 1900 + ptm.year);
	}
	// The time cannot be represented as a struct tm.
	return format_date(f, ts, '@');
}

function file_sparseness(p: Stat): number {
	if (p.size === 0) return p.blocks === 0 ? 1.0 : (p.blocks < 0 ? -Infinity : Infinity);
	return (ST_NBLOCKSIZE * p.blocks) / p.size;
}

async function checked_fprintf(f: Find, dest: FormatVal, fmt: Bytes, arg: Bytes | number): Promise<void> {
	await checked_put(f, dest, cprintf(fmt, arg));
}

async function checked_put(f: Find, dest: FormatVal, data: Bytes): Promise<void> {
	const before = dest.stream.error;
	await dest.stream.put(data);
	if (before === null && dest.stream.error !== null) await nonfatal_nontarget_file_error(f, dest.stream.error, dest.filename);
}

async function checked_print_quoted(f: Find, dest: FormatVal, format: Bytes, s: Bytes): Promise<void> {
	const before = dest.stream.error;
	await print_quoted(f, dest.stream, dest.dest_is_tty, format, s);
	if (before === null && dest.stream.error !== null) await nonfatal_nontarget_file_error(f, dest.stream.error, dest.filename);
}

function mode_to_filetype(m: number): Bytes {
	switch (m) {
	case S_IFREG: return 'f';
	case S_IFDIR: return 'd';
	case S_IFLNK: return 'l';
	case S_IFSOCK: return 's';
	case S_IFBLK: return 'b';
	case S_IFCHR: return 'c';
	case S_IFIFO: return 'p';
	default: return 'U';
	}
}

async function do_fprintf(f: Find, dest: FormatVal, segment: Segment, pathname: Bytes, stat_buf: Stat): Promise<void> {
	const text = segment.text;
	const hr = (n: number) => human_readable(n, human_ceiling, 1, 1);
	switch (segment.segkind) {
	case KIND_PLAIN:
		await checked_put(f, dest, text.slice(0, segment.text_len));
		return;
	case KIND_STOP: {
		await checked_put(f, dest, text.slice(0, segment.text_len));
		// checked_fflush
		const before = dest.stream.error;
		if (!await dest.stream.flush() && before === null) await nonfatal_nontarget_file_error(f, dest.stream.error!, dest.filename);
		return;
	}
	}
	switch (segment.format_char[0]) {
	case 'a': await checked_fprintf(f, dest, text, ctime_format(f, stat_buf.atime)); break;
	case 'b': await checked_fprintf(f, dest, text, human_readable(stat_buf.blocks, human_ceiling, ST_NBLOCKSIZE, 512)); break;
	case 'c': await checked_fprintf(f, dest, text, ctime_format(f, stat_buf.ctime)); break;
	case 'd': await checked_fprintf(f, dest, text, f.state.curdepth); break;
	case 'D': await checked_fprintf(f, dest, text, hr(stat_buf.dev)); break;
	case 'f': await checked_print_quoted(f, dest, text, base_name(pathname)); break;
	case 'F': await checked_print_quoted(f, dest, text, await filesystem_type(f, stat_buf, pathname)); break;
	case 'g': {
		const g = await f.sys.getgrgid(stat_buf.gid);
		if (g !== null) { await checked_fprintf(f, dest, text, g); break; }
		await checked_fprintf(f, dest, text, hr(stat_buf.gid));
		break;
	}
	case 'G': await checked_fprintf(f, dest, text, hr(stat_buf.gid)); break;
	case 'h': {
		// Remove trailing slashes, unless it's the root '/' directory.
		let pname = pathname;
		let s = pname.length - 1;
		for (; 0 <= s; s--) if (pname[s] !== '/') break;
		if (0 < s && pname[s + 1] === '/') pname = pname.slice(0, s + 1);
		const slash = pname.lastIndexOf('/');
		// No leading directories: %h expands to ".".
		await checked_print_quoted(f, dest, text, slash < 0 ? '.' : pname.slice(0, slash));
		break;
	}
	case 'H': await checked_fprintf(f, dest, text, pathname.slice(0, f.state.starting_path_length)); break;
	case 'i': await checked_fprintf(f, dest, text, hr(stat_buf.ino)); break;
	case 'k': await checked_fprintf(f, dest, text, human_readable(stat_buf.blocks, human_ceiling, ST_NBLOCKSIZE, 1024)); break;
	case 'l': {
		let linkname: Bytes | null = null;
		if (S_ISLNK(stat_buf.mode)) {
			try { linkname = await f.sys.readlink(f.state.rel_sys); } catch (e) {
				await nonfatal_target_file_error(f, errnoOf(e), pathname);
				f.state.exit_status = 1;
			}
		}
		// Honour the field width even with no link name.
		await checked_print_quoted(f, dest, text, linkname ?? '');
		break;
	}
	case 'M': await checked_fprintf(f, dest, text, filemodestring(stat_buf).slice(0, 10)); break;
	case 'm': await checked_fprintf(f, dest, text, stat_buf.mode & 0o7777); break;
	case 'n': await checked_fprintf(f, dest, text, hr(stat_buf.nlink)); break;
	case 'p': await checked_print_quoted(f, dest, text, pathname); break;
	case 'P': {
		let cp = '';
		if (f.state.curdepth > 0) {
			cp = pathname.slice(f.state.starting_path_length);
			// Skip the slash after the start point, unless it ended in one.
			if (cp[0] === '/') cp = cp.slice(1);
		}
		await checked_print_quoted(f, dest, text, cp);
		break;
	}
	case 's': await checked_fprintf(f, dest, text, hr(stat_buf.size)); break;
	case 'S': await checked_fprintf(f, dest, text, file_sparseness(stat_buf)); break;
	case 't': await checked_fprintf(f, dest, text, ctime_format(f, stat_buf.mtime)); break;
	case 'u': {
		const u = await f.sys.getpwuid(stat_buf.uid);
		if (u !== null) { await checked_fprintf(f, dest, text, u); break; }
		await checked_fprintf(f, dest, text, hr(stat_buf.uid));
		break;
	}
	case 'U': await checked_fprintf(f, dest, text, hr(stat_buf.uid)); break;
	case 'Y':
		if (S_ISLNK(stat_buf.mode)) {
			// Stat the link target whether or not we follow links.
			let sbuf: Stat;
			try {
				sbuf = await f.sys.stat(f.state.rel_sys);
			} catch (e) {
				const code = errnoOf(e);
				if (code === 'ENOENT' || code === 'ENOTDIR') await checked_fprintf(f, dest, text, 'N');
				else if (code === 'ELOOP') await checked_fprintf(f, dest, text, 'L');
				else {
					await checked_fprintf(f, dest, text, '?');
					await error(f.proc, 0, code, safely_quote_err_filename(f, pathname));
				}
				break;
			}
			await checked_fprintf(f, dest, text, mode_to_filetype(sbuf.mode & S_IFMT));
		} else await checked_fprintf(f, dest, text, mode_to_filetype(stat_buf.mode & S_IFMT));
		break;
	case 'y': await checked_fprintf(f, dest, text, mode_to_filetype(stat_buf.mode & S_IFMT)); break;
	case 'Z': {
		// getfilecon fails: the file has no SELinux context (ENODATA),
		// unless looking it up fails first, as lgetxattr would.
		let code = 'ENODATA';
		try { await (following_links(f) ? f.sys.stat(f.state.rel_sys) : f.sys.lstat(f.state.rel_sys)); } catch (e) { code = errnoOf(e); }
		await checked_fprintf(f, dest, text, '');
		await error(f.proc, 0, code, 'getfilecon failed: ' + safely_quote_err_filename(f, pathname));
		f.state.exit_status = 1;
		break;
	}
	case '%': await checked_put(f, dest, text.slice(0, segment.text_len)); break;
	}
}

export async function pred_fprintf(f: Find, pathname: Bytes, stat_buf: Stat, pred_ptr: Predicate): Promise<boolean> {
	const dest = pred_ptr.args.printf_vec!;
	for (const segment of dest.segment) {
		if (segment.segkind === KIND_FORMAT && segment.format_char[1]) {
			// Component of date.
			let ts: Timespec | null;
			let valid: boolean;
			switch (segment.format_char[0]) {
			case 'A': ts = stat_buf.atime; valid = true; break;
			case 'B':
				// get_stat_birthtime: struct stat on Linux has no birth
				// time, so GNU always gets {-1, -1}.
				ts = { sec: -1, nsec: -1 };
				valid = segment.format_char[1] === '@';
				break;
			case 'C': ts = stat_buf.ctime; valid = true; break;
			default: ts = stat_buf.mtime; valid = true;
			}
			// An unavailable timestamp prints as nothing, keeping the rest.
			await checked_fprintf(f, dest, segment.text, valid ? format_date(f, ts!, segment.format_char[1]) : '');
		} else {
			await do_fprintf(f, dest, segment, pathname, stat_buf);
		}
	}
	return true;
}

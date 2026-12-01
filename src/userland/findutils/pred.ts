// GNU findutils 4.10.0, find/pred.c: the predicates (tests and actions),
// with gnulib's base_name, mdir_name and strip_trailing_slashes and
// findutils' lib/printquoted.c and lib/qmark.c.
// Copyright (C) 1990-2024 Free Software Foundation, Inc.
// GPL-3.0-or-later; see COPYING in this directory.
import { type Bytes, type Stat, type Timespec, errnoOf, S_IFMT, S_IFREG, S_IFDIR, S_IFLNK, S_IFBLK, S_IFCHR, S_IFSOCK, S_IFIFO, S_ISDIR, S_ISREG, S_ISLNK, R_OK, W_OK, X_OK } from './system';
import { error, Exit, type Stream } from './lib';
import { cprintf } from './format';
import { fnmatch, FNM_CASEFOLD } from './fnmatch';
import { list_file } from './listfile';
import {
	type Find, type Predicate,
	COMP_GT, COMP_LT, PERM_AT_LEAST, PERM_ANY, DAYSECS,
	XVAL_ATIME, XVAL_BIRTHTIME, XVAL_CTIME, XVAL_TIME,
	FTYPE_BLK, FTYPE_CHR, FTYPE_DIR, FTYPE_REG, FTYPE_LNK, FTYPE_FIFO, FTYPE_SOCK, FTYPE_COUNT,
	ARG_OPTION, ARG_POSITIONAL_OPTION, ARG_ACTION, DebugSuccessRates, set_stat_placeholders,
} from './defs';
import {
	apply_predicate, nonfatal_target_file_error, safely_quote_err_filename, cleanup, following_links,
	optionl_stat, optionp_stat, get_statinfo,
} from './util';
import { impl_pred_exec } from './exec';
import { pred_fprintf } from './print';
import { print_predicate } from './tree';
import { filesystem_type } from './fstype';
import { getline } from './ftsfind';

export { pred_fprintf };

const MODE_ALL = 0o7777;

// gnulib last_component, base_name, mdir_name, strip_trailing_slashes.
export function last_component(name: Bytes): number {
	let base = 0;
	while (name[base] === '/') base++;
	let last_was_slash = false;
	for (let p = base; p < name.length; p++) {
		if (name[p] === '/') last_was_slash = true;
		else if (last_was_slash) { base = p; last_was_slash = false; }
	}
	return base;
}
function base_len(name: Bytes): number {
	let len = name.length;
	while (1 < len && name[len - 1] === '/') len--;
	return len;
}
export function base_name(name: Bytes): Bytes {
	let base = name.slice(last_component(name));
	if (base) {
		let length = base_len(base);
		// Collapse a sequence of trailing slashes into one.
		if (base[length] === '/') length++;
		return base.slice(0, length);
	}
	// A file system root or the empty string.
	return name.slice(0, base_len(name));
}
export function strip_trailing_slashes(file: Bytes): Bytes {
	let base = last_component(file);
	if (base === file.length) base = 0;
	return file.slice(0, base + base_len(file.slice(base)));
}
export function mdir_name(file: Bytes): Bytes {
	const prefix_length = file[0] === '/' ? 1 : 0;
	let length = last_component(file);
	for (; prefix_length < length; length--) if (file[length - 1] !== '/') break;
	return length === 0 ? '.' : file.slice(0, length);
}

// Returns ts1 - ts2.
function ts_difference(ts1: Timespec, ts2: Timespec): number {
	return (ts1.sec - ts2.sec) + 1.0e-9 * (ts1.nsec - ts2.nsec);
}
export function compare_ts(ts1: Timespec, ts2: Timespec): number {
	if (ts1.sec === ts2.sec && ts1.nsec === ts2.nsec) return 0;
	return ts_difference(ts1, ts2) < 0 ? -1 : 1;
}

// True if THE_TIME is COMP_GT: after the specified time, COMP_LT: before
// it, COMP_EQ: after it by not more than WINDOW seconds.
function pred_timewindow(ts: Timespec, pred_ptr: Predicate, window: number): boolean {
	const r = pred_ptr.args.reftime!;
	switch (r.kind) {
	case COMP_GT: return compare_ts(ts, r.ts) > 0;
	case COMP_LT: return compare_ts(ts, r.ts) < 0;
	default: {
		const delta = ts_difference(ts, r.ts);
		return delta > 0.0 && delta <= window;
	}
	}
}

export async function pred_amin(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return pred_timewindow(st.atime, p, 60); }
export async function pred_and(f: Find, pathname: Bytes, st: Stat, p: Predicate) {
	if (p.pred_left === null || await apply_predicate(f, pathname, st, p.pred_left)) return apply_predicate(f, pathname, st, p.pred_right!);
	return false;
}
export async function pred_anewer(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return compare_ts(st.atime, p.args.reftime!.ts) > 0; }
export async function pred_atime(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return pred_timewindow(st.atime, p, DAYSECS); }
export async function pred_closeparen(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return true; }
export async function pred_cmin(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return pred_timewindow(st.ctime, p, 60); }
export async function pred_cnewer(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return compare_ts(st.ctime, p.args.reftime!.ts) > 0; }
export async function pred_comma(f: Find, pathname: Bytes, st: Stat, p: Predicate) {
	if (p.pred_left !== null) await apply_predicate(f, pathname, st, p.pred_left);
	return apply_predicate(f, pathname, st, p.pred_right!);
}
export async function pred_ctime(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return pred_timewindow(st.ctime, p, DAYSECS); }

async function perform_delete(f: Find, dir: boolean): Promise<string | null> {
	try {
		if (dir) await f.sys.rmdir(f.state.rel_sys);
		else await f.sys.unlink(f.state.rel_sys);
		return null;
	} catch (e) {
		return errnoOf(e);
	}
}

export async function pred_delete(f: Find, pathname: Bytes, st: Stat, p: Predicate) {
	const { state } = f;
	if (state.rel_pathname === '.') return true; // nothing to do.
	let dir = state.have_stat && S_ISDIR(st.mode);
	let err = await perform_delete(f, dir);
	if (err === null) return true;
	if (err === 'ENOENT' && f.options.ignore_readdir_race) return true; // vanished
	if (err === 'EISDIR' && !dir) {
		// unlink() failed because we should have done rmdir().
		dir = true;
		err = await perform_delete(f, dir);
		if (err === null) return true;
	}
	await error(f.proc, 0, err, 'cannot delete ' + safely_quote_err_filename(f, pathname));
	// Diagnostics come with a nonzero exit status (findutils-4.3.11).
	state.exit_status = 1;
	return false;
}

export async function pred_empty(f: Find, pathname: Bytes, st: Stat, p: Predicate) {
	if (S_ISDIR(st.mode)) {
		let list;
		try {
			list = await f.sys.readdir(f.state.rel_sys);
		} catch (e) {
			await error(f.proc, 0, errnoOf(e), safely_quote_err_filename(f, pathname));
			f.state.exit_status = 1;
			return false;
		}
		return !list.some(d => d.name !== '.' && d.name !== '..');
	}
	if (S_ISREG(st.mode)) return st.size === 0;
	return false;
}

export async function pred_exec(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return impl_pred_exec(f, pathname, st, p); }
export async function pred_execdir(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return impl_pred_exec(f, f.state.rel_pathname, st, p); }
export async function pred_false(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return false; }

export async function pred_fls(f: Find, pathname: Bytes, st: Stat, p: Predicate) {
	await list_file(f.sys, p.args.printf_vec!.stream, pathname, f.state.rel_sys, st, f.options.start_time.sec,
		f.options.output_block_size, f.options.literal_control_chars, f.list_state);
	return true;
}

export async function pred_fprint(f: Find, pathname: Bytes, st: Stat, p: Predicate) {
	const v = p.args.printf_vec!;
	await print_quoted(f, v.stream, v.dest_is_tty, '%s\n', pathname);
	return true;
}

export async function pred_fprint0(f: Find, pathname: Bytes, st: Stat, p: Predicate) {
	// fputs stops at a NUL, as C strings do.
	const nul = pathname.indexOf('\0');
	await p.args.printf_vec!.stream.put((nul < 0 ? pathname : pathname.slice(0, nul)) + '\0');
	return true;
}

export async function pred_fstype(f: Find, pathname: Bytes, st: Stat, p: Predicate) {
	return await filesystem_type(f, st, pathname) === p.args.str;
}

function numcmp(kind: number, v: number, l_val: bigint): boolean {
	const b = BigInt(v);
	switch (kind) {
	case COMP_GT: return b > l_val;
	case COMP_LT: return b < l_val;
	default: return b === l_val;
	}
}
export async function pred_gid(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return numcmp(p.args.numinfo!.kind, st.gid, p.args.numinfo!.l_val); }
export async function pred_group(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return p.args.gid === st.gid; }
export async function pred_ilname(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return match_lname(f, pathname, st, p, true); }

// -name, -iname: match the base name, trailing slashes removed, without
// FNM_PERIOD (POSIX requires that).
function pred_name_common(f: Find, pathname: Bytes, str: Bytes, flags: number): boolean {
	const base = strip_trailing_slashes(base_name(pathname));
	return fnmatch(str, base, flags, f.options.posixly_correct) === 0;
}

export async function pred_iname(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return pred_name_common(f, pathname, p.args.str!, FNM_CASEFOLD); }
export async function pred_inum(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return numcmp(p.args.numinfo!.kind, st.ino, p.args.numinfo!.l_val); }
export async function pred_ipath(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return fnmatch(p.args.str!, pathname, FNM_CASEFOLD, f.options.posixly_correct) === 0; }
export async function pred_links(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return numcmp(p.args.numinfo!.kind, st.nlink, p.args.numinfo!.l_val); }
export async function pred_lname(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return match_lname(f, pathname, st, p, false); }

async function match_lname(f: Find, pathname: Bytes, st: Stat, p: Predicate, ignore_case: boolean): Promise<boolean> {
	let ret = false;
	if (S_ISLNK(st.mode)) {
		try {
			const linkname = await f.sys.readlink(f.state.rel_sys);
			if (fnmatch(p.args.str!, linkname, ignore_case ? FNM_CASEFOLD : 0, f.options.posixly_correct) === 0) ret = true;
		} catch (e) {
			await nonfatal_target_file_error(f, errnoOf(e), pathname);
			f.state.exit_status = 1;
		}
	}
	return ret;
}

export async function pred_ls(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return pred_fls(f, pathname, st, p); }
export async function pred_mmin(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return pred_timewindow(st.mtime, p, 60); }
export async function pred_mtime(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return pred_timewindow(st.mtime, p, DAYSECS); }
export async function pred_name(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return pred_name_common(f, pathname, p.args.str!, 0); }
export async function pred_negate(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return !await apply_predicate(f, pathname, st, p.pred_right!); }
export async function pred_newer(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return compare_ts(st.mtime, p.args.reftime!.ts) > 0; }

export async function pred_newerXY(f: Find, pathname: Bytes, st: Stat, p: Predicate) {
	let ts: Timespec;
	switch (p.args.reftime!.xval) {
	case XVAL_TIME: return false;
	case XVAL_ATIME: ts = st.atime; break;
	case XVAL_BIRTHTIME:
		if (st.birthtime === null) {
			// Cannot determine birth time.
			await error(f.proc, 0, 0, 'WARNING: cannot determine birth time of file ' + safely_quote_err_filename(f, pathname));
			return false;
		}
		ts = st.birthtime;
		break;
	case XVAL_CTIME: ts = st.ctime; break;
	default: ts = st.mtime;
	}
	return compare_ts(ts, p.args.reftime!.ts) > 0;
}

export async function pred_nogroup(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return await f.sys.getgrgid(st.gid) === null; }
export async function pred_nouser(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return await f.sys.getpwuid(st.uid) === null; }

// yesno (): read a line from stdin; true when rpmatch () says yes (^[yY]
// in the C locale).
async function yesno(f: Find): Promise<boolean> {
	const line = await getline(f);
	if (line === null) return false;
	return /^[yY]/.test(line);
}

async function is_ok(f: Find, program: Bytes, arg: Bytes): Promise<boolean> {
	await f.proc.stdout.flush();
	await f.proc.stderr.put('< ' + program + ' ... ' + arg + ' > ? ');
	if (f.proc.stderr.error) await error(f.proc, 1, f.proc.stderr.error, 'Failed to write prompt for -ok');
	return yesno(f);
}

export function predicate_uses_exec(p: Predicate): boolean {
	return p.pred_func === pred_exec || p.pred_func === pred_execdir || p.pred_func === pred_ok || p.pred_func === pred_okdir;
}

export async function pred_ok(f: Find, pathname: Bytes, st: Stat, p: Predicate) {
	if (await is_ok(f, p.args.exec_vec!.replace_vec[0], pathname)) return impl_pred_exec(f, pathname, st, p);
	return false;
}
export async function pred_okdir(f: Find, pathname: Bytes, st: Stat, p: Predicate) {
	if (await is_ok(f, p.args.exec_vec!.replace_vec[0], pathname)) return impl_pred_exec(f, f.state.rel_pathname, st, p);
	return false;
}
export async function pred_openparen(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return true; }
export async function pred_or(f: Find, pathname: Bytes, st: Stat, p: Predicate) {
	if (p.pred_left === null || !await apply_predicate(f, pathname, st, p.pred_left)) return apply_predicate(f, pathname, st, p.pred_right!);
	return true;
}
export async function pred_path(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return fnmatch(p.args.str!, pathname, 0, f.options.posixly_correct) === 0; }

export async function pred_perm(f: Find, pathname: Bytes, st: Stat, p: Predicate) {
	const mode = st.mode;
	const perm_val = p.args.perm!.val[S_ISDIR(mode) ? 1 : 0];
	switch (p.args.perm!.kind) {
	case PERM_AT_LEAST: return (mode & perm_val) === perm_val;
	case PERM_ANY:
		// Savannah bug 14748: -perm /000 matches every file.
		if (perm_val === 0) return true;
		return (mode & perm_val) !== 0;
	default: return (mode & MODE_ALL) === perm_val;
	}
}

async function access(f: Find, mode: number): Promise<boolean> {
	try { await f.sys.access(f.state.rel_sys, mode); return true; } catch { return false; }
}
export async function pred_executable(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return access(f, X_OK); }
export async function pred_readable(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return access(f, R_OK); }
export async function pred_writable(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return access(f, W_OK); }

export async function pred_print(f: Find, pathname: Bytes, st: Stat, p: Predicate) {
	const v = p.args.printf_vec!;
	await print_quoted(f, v.stream, v.dest_is_tty, '%s\n', pathname);
	return true;
}
export async function pred_print0(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return pred_fprint0(f, pathname, st, p); }

export async function pred_prune(f: Find, pathname: Bytes, st: Stat, p: Predicate) {
	// no effect with -depth
	if (f.options.do_dir_first === true) {
		if (st !== null && S_ISDIR(st.mode)) f.state.stop_at_current_level = true;
	}
	// POSIX requires -prune to always evaluate as true.
	return true;
}

export async function pred_quit(f: Find, pathname: Bytes, st: Stat, p: Predicate): Promise<boolean> {
	// Run any cleanups, including partly built command lines.
	await cleanup(f);
	throw new Exit(f.state.exit_status);
}

export async function pred_regex(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return p.args.regex!.matchWhole(pathname); }

export async function pred_size(f: Find, pathname: Bytes, st: Stat, p: Predicate) {
	const s = p.args.size!;
	const size = BigInt(st.size), bs = BigInt(s.blocksize);
	const f_val = size / bs + (size % bs !== 0n ? 1n : 0n);
	switch (s.kind) {
	case COMP_GT: return f_val > s.size;
	case COMP_LT: return f_val < s.size;
	default: return f_val === s.size;
	}
}

export async function pred_samefile(f: Find, pathname: Bytes, st: Stat, p: Predicate) {
	// Compare inode numbers first, which saves most stat calls.
	if (st.ino) {
		if (st.ino !== p.args.samefileid!.ino) return false;
	}
	// Now stat the file to check the device number.
	if (await get_statinfo(f, pathname, f.state.rel_sys, st, f.state.rel_pathname) === 0)
		return st.ino === p.args.samefileid!.ino && st.dev === p.args.samefileid!.dev;
	return false;
}

export async function pred_true(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return true; }

export async function pred_type(f: Find, pathname: Bytes, st: Stat, p: Predicate) {
	// Savannah bug #16378: broken NFS servers can leave the type unknown.
	if (f.state.type === 0) return false;
	const mode = f.state.have_stat ? st.mode : f.state.type;
	let type = FTYPE_COUNT;
	switch (mode & S_IFMT) {
	case S_IFREG: type = FTYPE_REG; break;
	case S_IFDIR: type = FTYPE_DIR; break;
	case S_IFLNK: type = FTYPE_LNK; break;
	case S_IFBLK: type = FTYPE_BLK; break;
	case S_IFCHR: type = FTYPE_CHR; break;
	case S_IFSOCK: type = FTYPE_SOCK; break;
	case S_IFIFO: type = FTYPE_FIFO; break;
	}
	return type !== FTYPE_COUNT && !!p.args.types![type];
}

export async function pred_uid(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return numcmp(p.args.numinfo!.kind, st.uid, p.args.numinfo!.l_val); }

export async function pred_used(f: Find, pathname: Bytes, st: Stat, p: Predicate) {
	const at = st.atime, ct = st.ctime;
	// Always evaluate to false if atime < ctime.
	if (compare_ts(at, ct) < 0) return false;
	const delta = { sec: ct.sec - at.sec, nsec: ct.nsec - at.nsec };
	if (delta.nsec < 0) {
		delta.nsec += 1000000000;
		delta.sec -= 1;
	}
	return pred_timewindow(delta, p, DAYSECS);
}

export async function pred_user(f: Find, pathname: Bytes, st: Stat, p: Predicate) { return p.args.uid === st.uid; }

export async function pred_xtype(f: Find, pathname: Bytes, st: Stat, p: Predicate) {
	// Stat the other way: the target if we would not follow, the link if
	// we would.
	const ystat_follows_links = !following_links(f);
	let sbuf: Stat;
	try {
		sbuf = ystat_follows_links ? await optionl_stat(f, f.state.rel_sys) : await optionp_stat(f, f.state.rel_sys);
	} catch (e) {
		const code = errnoOf(e);
		// A broken link: look at the link itself, like ls -lL.
		if (ystat_follows_links && (code === 'ELOOP' || code === 'ENOENT')) return pred_type(f, pathname, st, p);
		await error(f.proc, 0, code, safely_quote_err_filename(f, pathname));
		f.state.exit_status = 1;
		return false;
	}
	set_stat_placeholders(sbuf);
	return pred_type(f, pathname, sbuf, p);
}

export async function pred_context(f: Find, pathname: Bytes, st: Stat, p: Predicate) {
	// Only parsed when SELinux is enabled, which the guest never is.
	await error(f.proc, 0, 'ENOTSUP', 'getfilecon failed: ' + safely_quote_err_filename(f, pathname));
	return false;
}

// print_quoted (printquoted.c): on a terminal, replace characters that
// could act on it with '?' (qmark.c, unibyte C locale).
export async function print_quoted(f: Find, fp: Stream, dest_is_tty: boolean, format: Bytes, s: Bytes): Promise<void> {
	const nul = s.indexOf('\0');
	if (nul >= 0) s = s.slice(0, nul);
	if (dest_is_tty) s = qmark_chars(s);
	await fp.put(cprintf(format, s));
}

export function qmark_chars(buf: Bytes): Bytes {
	let out = '';
	for (let i = 0; i < buf.length; i++) {
		const c = buf.charCodeAt(i);
		out += c >= 0x20 && c < 0x7f ? buf[i] : '?';
	}
	return out;
}

// Print the predicate list starting at NODE.
export async function print_list(f: Find, fp: Stream, node: Predicate | null): Promise<void> {
	let s = '';
	for (let cur = node; cur !== null; cur = cur.pred_next) s += '[' + String(cur.p_name).replace(/[ \t]+$/, '') + '] ';
	await fp.put(s + '\n');
}

async function print_parenthesised(f: Find, fp: Stream, node: Predicate | null): Promise<void> {
	if (node) {
		if ((node.pred_func === pred_or || node.pred_func === pred_and) && node.pred_left === null) {
			// "<nothing> or X" and "<nothing> and X" print as just "X".
			await print_parenthesised(f, fp, node.pred_right);
		} else {
			const parens = !!(node.pred_left || node.pred_right);
			if (parens) await fp.put(' ( ');
			await print_optlist(f, fp, node);
			if (parens) await fp.put(' ) ');
		}
	}
}

export async function print_optlist(f: Find, fp: Stream, p: Predicate | null): Promise<void> {
	if (p) {
		await print_parenthesised(f, fp, p.pred_left);
		let s = (p.need_stat ? '[call stat] ' : '') + (p.need_type ? '[need type] ' : '') + (p.need_inum ? '[need inum] ' : '');
		s += print_predicate(p);
		s += ' [est success rate ' + cprintf('%.4g', p.est_success_rate) + '] ';
		if (f.options.debug_options & DebugSuccessRates) {
			s += '[real success rate ' + p.perf.successes + '/' + p.perf.visits;
			s += p.perf.visits ? '=' + cprintf('%.4g', p.perf.successes / p.perf.visits) + '] ' : '=_] ';
		}
		await fp.put(s);
		await print_parenthesised(f, fp, p.pred_right);
	}
}

export async function show_success_rates(f: Find, p: Predicate | null): Promise<void> {
	if (f.options.debug_options & DebugSuccessRates) {
		await f.proc.stderr.put('Predicate success rates after completion:\n');
		await print_optlist(f, f.proc.stderr, p);
		await f.proc.stderr.put('\n');
	}
}

// The C asserts are compiled in; they never fire on a valid parse.
export function pred_sanity_check(predicates: Predicate | null): void {
	for (let p = predicates; p !== null; p = p.pred_next) {
		if (p.pred_func === null || p.parser_entry === null) throw new Error('assertion failed: pred_sanity_check');
		const t = p.parser_entry.type;
		if (t === ARG_OPTION || t === ARG_POSITIONAL_OPTION) throw new Error('assertion failed: option in predicate list');
		if (t === ARG_ACTION && !p.side_effects) throw new Error('assertion failed: action without side effects');
	}
}


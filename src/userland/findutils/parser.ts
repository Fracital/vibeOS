// GNU findutils 4.10.0, find/parser.c: parsing the expression.
// Copyright (C) 1990-2024 Free Software Foundation, Inc.
// GPL-3.0-or-later; see COPYING in this directory.
import { type Bytes, type Stat, type Timespec, errnoOf, S_ISLNK } from './system';
import { error, Exit, quote, quotearg, Stream } from './lib';
import { bc_init_controlinfo, bc_use_sensible_arg_max, bc_init_state, bc_push_arg, BC_INIT_STATUS, type BuildcmdControl, type BuildcmdState } from './buildcmd';
import { re_compile_pattern, get_regex_type, regex_type_list, RE_SYNTAX } from './regex';
import { parse_datetime } from './parse-datetime';
import { mode_compile, mode_adjust } from './modechange';
import {
	type Find, type ParserTable, type Predicate, type PredFunc, type ParseFunc, type FormatVal, type ExecVal, type TimeVal,
	ARG_OPTION, ARG_NOOP, ARG_POSITIONAL_OPTION, ARG_TEST, ARG_SPECIAL_PARSE, ARG_PUNCTUATION, ARG_ACTION,
	BI_OP, UNI_OP, OPEN_PAREN, CLOSE_PAREN, NO_PREC, COMMA_PREC, OR_PREC, AND_PREC, NEGATE_PREC,
	COMP_GT, COMP_LT, COMP_EQ, PERM_AT_LEAST, PERM_ANY, PERM_EXACT, DAYSECS,
	XVAL_ATIME, XVAL_CTIME, XVAL_MTIME,
	FTYPE_BLK, FTYPE_CHR, FTYPE_DIR, FTYPE_REG, FTYPE_LNK, FTYPE_FIFO, FTYPE_SOCK, FTYPE_COUNT,
	SYMLINK_ALWAYS_DEREF, SYMLINK_NEVER_DEREF, SYMLINK_DEREF_ARGSONLY, DebugStat, DebugTreeOpt, DebugExpressionTree,
} from './defs';
import {
	pred_amin, pred_and, pred_anewer, pred_atime, pred_closeparen, pred_cmin, pred_cnewer, pred_comma, pred_context,
	pred_ctime, pred_delete, pred_empty, pred_exec, pred_execdir, pred_executable, pred_false, pred_fls, pred_fprint,
	pred_fprint0, pred_fstype, pred_gid, pred_group, pred_ilname, pred_iname, pred_inum, pred_ipath, pred_links,
	pred_lname, pred_ls, pred_mmin, pred_mtime, pred_name, pred_negate, pred_newer, pred_newerXY, pred_nogroup,
	pred_nouser, pred_ok, pred_okdir, pred_openparen, pred_or, pred_path, pred_perm, pred_print, pred_print0,
	pred_prune, pred_quit, pred_readable, pred_regex, pred_samefile, pred_size, pred_true, pred_type, pred_uid,
	pred_used, pred_user, pred_writable, pred_xtype,
} from './pred';
import { pred_fprintf, insert_fprintf } from './print';
import { get_new_pred_noarg, get_new_pred_chk_op, matches_start_point } from './tree';
import {
	insert_primary, insert_primary_noarg, insert_primary_withpred, usage,
	optionl_stat, optionp_stat, optionh_stat, debug_stat, fatal_target_file_error, fatal_nontarget_file_error,
	safely_quote_err_filename,
} from './util';
import { launch } from './exec';
import { is_used_fs_type, filesystem_type } from './fstype';

const fround = Math.fround;
type Ptr = { i: number };

// The table is built on first use: its entries name functions of modules
// that import this one.
let table: ParserTable[] | null = null;
let entry_newerXY: ParserTable | null = null;
function parse_table(): ParserTable[] {
	if (table) return table;
	const P = (type: number, name: Bytes, parse: ParseFunc | null, pred: PredFunc | null): ParserTable => ({ type, parser_name: name, parser_func: parse, pred_func: pred });
	entry_newerXY = P(ARG_SPECIAL_PARSE, 'newerXY', parse_newerXY, pred_newerXY);
	table = [
		P(ARG_PUNCTUATION, '!', parse_negate, pred_negate),
		P(ARG_PUNCTUATION, 'not', parse_negate, pred_negate),
		P(ARG_PUNCTUATION, '(', parse_openparen, pred_openparen),
		P(ARG_PUNCTUATION, ')', parse_closeparen, pred_closeparen),
		P(ARG_PUNCTUATION, ',', parse_comma, pred_comma),
		P(ARG_PUNCTUATION, 'a', parse_and, pred_and),
		P(ARG_TEST, 'amin', parse_amin, pred_amin),
		P(ARG_PUNCTUATION, 'and', parse_and, pred_and),
		P(ARG_TEST, 'anewer', parse_anewer, pred_anewer),
		P(ARG_TEST, 'atime', parse_time, pred_atime),
		P(ARG_TEST, 'cmin', parse_cmin, pred_cmin),
		P(ARG_TEST, 'cnewer', parse_cnewer, pred_cnewer),
		P(ARG_TEST, 'ctime', parse_time, pred_ctime),
		P(ARG_TEST, 'context', parse_context, pred_context),
		P(ARG_POSITIONAL_OPTION, 'daystart', parse_daystart, null),
		P(ARG_ACTION, 'delete', parse_delete, pred_delete),
		P(ARG_OPTION, 'd', parse_d, null),
		P(ARG_OPTION, 'depth', parse_depth, null),
		P(ARG_TEST, 'empty', parse_empty, pred_empty),
		P(ARG_ACTION, 'exec', parse_exec, pred_exec),
		P(ARG_TEST, 'executable', parse_accesscheck, pred_executable),
		P(ARG_ACTION, 'execdir', parse_execdir, pred_execdir),
		P(ARG_OPTION, 'files0-from', parse_files0_from, null),
		P(ARG_ACTION, 'fls', parse_fls, pred_fls),
		P(ARG_POSITIONAL_OPTION, 'follow', parse_follow, null),
		P(ARG_ACTION, 'fprint', parse_fprint, pred_fprint),
		P(ARG_ACTION, 'fprint0', parse_fprint0, pred_fprint0),
		P(ARG_ACTION, 'fprintf', parse_fprintf, pred_fprintf),
		P(ARG_TEST, 'fstype', parse_fstype, pred_fstype),
		P(ARG_TEST, 'gid', parse_gid, pred_gid),
		P(ARG_TEST, 'group', parse_group, pred_group),
		P(ARG_OPTION, 'ignore_readdir_race', parse_ignore_race, null),
		P(ARG_TEST, 'ilname', parse_ilname, pred_ilname),
		P(ARG_TEST, 'iname', parse_iname, pred_iname),
		P(ARG_TEST, 'inum', parse_inum, pred_inum),
		P(ARG_TEST, 'ipath', parse_ipath, pred_ipath),
		P(ARG_TEST, 'iregex', parse_iregex, null),
		P(ARG_TEST, 'iwholename', parse_iwholename, null),
		P(ARG_TEST, 'links', parse_links, pred_links),
		P(ARG_TEST, 'lname', parse_lname, pred_lname),
		P(ARG_ACTION, 'ls', parse_ls, pred_ls),
		P(ARG_OPTION, 'maxdepth', parse_maxdepth, null),
		P(ARG_OPTION, 'mindepth', parse_mindepth, null),
		P(ARG_TEST, 'mmin', parse_mmin, pred_mmin),
		P(ARG_OPTION, 'mount', parse_xdev, null),
		P(ARG_TEST, 'mtime', parse_time, pred_mtime),
		P(ARG_TEST, 'name', parse_name, pred_name),
		P(ARG_TEST, 'newer', parse_newer, pred_newer),
		P(ARG_TEST, 'atime', parse_time, pred_atime),
		P(ARG_OPTION, 'noleaf', parse_noleaf, null),
		P(ARG_TEST, 'nogroup', parse_nogroup, pred_nogroup),
		P(ARG_TEST, 'nouser', parse_nouser, pred_nouser),
		P(ARG_OPTION, 'noignore_readdir_race', parse_noignore_race, null),
		P(ARG_POSITIONAL_OPTION, 'nowarn', parse_nowarn, null),
		P(ARG_POSITIONAL_OPTION, 'warn', parse_warn, null),
		P(ARG_PUNCTUATION, 'o', parse_or, pred_or),
		P(ARG_PUNCTUATION, 'or', parse_or, pred_or),
		P(ARG_ACTION, 'ok', parse_ok, pred_ok),
		P(ARG_ACTION, 'okdir', parse_okdir, pred_okdir),
		P(ARG_TEST, 'path', parse_path, pred_path),
		P(ARG_TEST, 'perm', parse_perm, pred_perm),
		P(ARG_ACTION, 'print', parse_print, pred_print),
		P(ARG_ACTION, 'print0', parse_print0, pred_print0),
		P(ARG_ACTION, 'printf', parse_printf, null),
		P(ARG_ACTION, 'prune', parse_prune, pred_prune),
		P(ARG_ACTION, 'quit', parse_quit, pred_quit),
		P(ARG_TEST, 'readable', parse_accesscheck, pred_readable),
		P(ARG_TEST, 'regex', parse_regex, pred_regex),
		P(ARG_POSITIONAL_OPTION, 'regextype', parse_regextype, null),
		P(ARG_TEST, 'samefile', parse_samefile, pred_samefile),
		P(ARG_TEST, 'size', parse_size, pred_size),
		P(ARG_TEST, 'type', parse_type, pred_type),
		P(ARG_TEST, 'uid', parse_uid, pred_uid),
		P(ARG_TEST, 'used', parse_used, pred_used),
		P(ARG_TEST, 'user', parse_user, pred_user),
		P(ARG_TEST, 'wholename', parse_wholename, null),
		P(ARG_TEST, 'writable', parse_accesscheck, pred_writable),
		P(ARG_OPTION, 'xdev', parse_xdev, null),
		P(ARG_TEST, 'xtype', parse_xtype, pred_xtype),
		P(ARG_TEST, 'false', parse_false, pred_false),
		P(ARG_TEST, 'true', parse_true, pred_true),
		// Internal pseudo-option, therefore 3 minus: ---noop.
		P(ARG_NOOP, '--noop', null, pred_true),
		P(ARG_TEST, 'help', parse_help, null),
		P(ARG_TEST, '-help', parse_help, null),
		P(ARG_TEST, 'version', parse_version, null),
		P(ARG_TEST, '-version', parse_version, null),
	];
	return table;
}

export async function check_option_combinations(f: Find, p: Predicate | null): Promise<void> {
	let seen_delete = false, seen_prune = false;
	for (; p; p = p.pred_next) {
		if (p.pred_func === pred_delete) seen_delete = true;
		else if (p.pred_func === pred_prune) seen_prune = true;
	}
	// -delete turns on -depth, which makes -prune a no-op (Savannah bug #20865).
	if (seen_prune && seen_delete && !f.options.explicit_depth) {
		await error(f.proc, 1, 0, 'The -delete action automatically turns on -depth, '
			+ 'but -prune does nothing when -depth is in effect.  '
			+ 'If you want to carry on anyway, just explicitly use the -depth option.');
	}
}

function get_noop(): ParserTable {
	return parse_table().find(e => e.type === ARG_NOOP)!;
}

export function set_follow_state(f: Find, opt: number): void {
	const { options } = f;
	switch (opt) {
	case SYMLINK_ALWAYS_DEREF: // -L
		options.xstat = optionl_stat;
		options.no_leaf_check = true;
		break;
	case SYMLINK_NEVER_DEREF: // -P (default)
		options.xstat = optionp_stat;
		break;
	case SYMLINK_DEREF_ARGSONLY: // -H
		options.xstat = optionh_stat;
		options.no_leaf_check = true;
	}
	options.symlink_handling = opt;
	// For DebugStat, debug_stat chooses at runtime.
	if (options.debug_options & DebugStat) options.xstat = debug_stat;
}

export function parse_begin_user_args(f: Find): void {
	f.first_nonoption_arg = null;
}
export function parse_end_user_args(_f: Find): void { /* does nothing */ }

function should_issue_warnings(f: Find): boolean {
	if (f.options.posixly_correct) return false;
	return f.options.warnings;
}

// Check that it is legal to find the given primary in its position.
// The C warning about a global option after a non-option is printed by
// find_parser's caller (it needs error (), which is async); this records it.
function found_parser(f: Find, original_arg: Bytes, entry: ParserTable): ParserTable | null {
	if (entry.type !== ARG_POSITIONAL_OPTION) {
		if (entry.type === ARG_NOOP) return null; // internal use only
		if (entry.type === ARG_OPTION) {
			if (f.first_nonoption_arg !== null && should_issue_warnings(f)) pendingWarnings.push([f, original_arg]);
		} else if (f.first_nonoption_arg === null) {
			f.first_nonoption_arg = original_arg;
		}
	}
	return entry;
}
const pendingWarnings: [Find, Bytes][] = [];
export async function flush_parser_warnings(f: Find): Promise<void> {
	for (let i = 0; i < pendingWarnings.length;) {
		const [g, arg] = pendingWarnings[i];
		if (g !== f) { i++; continue; }
		pendingWarnings.splice(i, 1);
		await error(f.proc, 0, 0, 'warning: you have specified the global option ' + arg
			+ ' after the argument ' + f.first_nonoption_arg + ', but global options are not positional, '
			+ 'i.e., ' + arg + ' affects tests specified before it as well as those specified after it.  '
			+ 'Please specify global options before other arguments.');
	}
}

// The table entry named NAME, without find_parser's bookkeeping: the C
// code looks "and" up once, before parse_begin_user_args resets it.
export function lookup_parser(name: Bytes): ParserTable | null {
	return parse_table().find(e => e.parser_name === name) ?? null;
}

// The parser table entry for predicate SEARCH_NAME, or null.
export function find_parser(f: Find, search_name: Bytes): ParserTable | null {
	const original_arg = search_name;
	parse_table();
	// Ugh.  Special case -newerXY.
	if (search_name.startsWith('-newer') && search_name.length === 8) return found_parser(f, original_arg, entry_newerXY!);
	if (search_name[0] === '-') search_name = search_name.slice(1);
	for (const e of table!) if (e.parser_name === search_name) return found_parser(f, original_arg, e);
	return null;
}

function estimate_file_age_success_rate(num_days: number): number {
	if (num_days < 0.1) return fround(0.01); // timestamps in the future
	if (num_days < 1.0) return fround(0.3); // today
	if (num_days > 100.0) return fround(0.3); // very old
	return fround(0.39);
}
function estimate_timestamp_success_rate(f: Find, when: number): number {
	// The C int division truncates toward zero.
	return estimate_file_age_success_rate(Math.trunc((f.options.cur_day_start.sec - when) / 86400));
}

function collect_arg(argv: Bytes[], arg_ptr: Ptr): Bytes | null {
	if (arg_ptr.i >= argv.length) return null;
	return argv[arg_ptr.i++];
}

async function collect_arg_stat_info(f: Find, argv: Bytes[], arg_ptr: Ptr): Promise<{ arg: Bytes; st: Stat } | null> {
	const filename = collect_arg(argv, arg_ptr);
	if (filename === null) return null;
	try {
		return { arg: filename, st: await f.options.xstat(f, filename) };
	} catch (e) {
		if (e instanceof Exit) throw e;
		return fatal_target_file_error(f, errnoOf(e), filename);
	}
}

// The parsers continue scanning ARGV for their arguments from ARG_PTR,
// which they advance past what they consume.

async function parse_and(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const our_pred = get_new_pred_noarg(f, entry);
	our_pred.pred_func = pred_and;
	our_pred.p_type = BI_OP;
	our_pred.p_prec = AND_PREC;
	our_pred.need_stat = our_pred.need_type = false;
	return true;
}

async function parse_anewer(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const r = await collect_arg_stat_info(f, argv, arg_ptr);
	if (!r) return false;
	const our_pred = insert_primary(f, entry, r.arg);
	our_pred.args.reftime = { xval: XVAL_ATIME, ts: { ...r.st.mtime }, kind: COMP_GT };
	our_pred.est_success_rate = estimate_timestamp_success_rate(f, r.st.mtime.sec);
	return true;
}

export async function parse_closeparen(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const our_pred = get_new_pred_noarg(f, entry);
	our_pred.pred_func = pred_closeparen;
	our_pred.p_type = CLOSE_PAREN;
	our_pred.p_prec = NO_PREC;
	our_pred.need_stat = our_pred.need_type = false;
	return true;
}

async function parse_cnewer(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const r = await collect_arg_stat_info(f, argv, arg_ptr);
	if (!r) return false;
	const our_pred = insert_primary(f, entry, r.arg);
	// like -newercm
	our_pred.args.reftime = { xval: XVAL_CTIME, ts: { ...r.st.mtime }, kind: COMP_GT };
	our_pred.est_success_rate = estimate_timestamp_success_rate(f, r.st.mtime.sec);
	return true;
}

async function parse_comma(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const our_pred = get_new_pred_noarg(f, entry);
	our_pred.pred_func = pred_comma;
	our_pred.p_type = BI_OP;
	our_pred.p_prec = COMMA_PREC;
	our_pred.need_stat = our_pred.need_type = false;
	our_pred.est_success_rate = 1;
	return true;
}

async function parse_daystart(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const o = f.options;
	if (o.full_days === false) {
		o.cur_day_start.sec += DAYSECS;
		o.cur_day_start.nsec = 0;
		let local = null;
		try { local = f.sys.localtime(o.cur_day_start.sec); } catch { local = null; }
		o.cur_day_start.sec -= local ? local.sec + local.min * 60 + local.hour * 3600 : o.cur_day_start.sec % DAYSECS;
		o.full_days = true;
	}
	return true;
}

async function parse_delete(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const our_pred = insert_primary_noarg(f, entry);
	our_pred.side_effects = our_pred.no_default_print = true;
	// -delete implies -depth
	f.options.do_dir_first = false;
	// pred_delete handles EISDIR, so no stat is needed.
	our_pred.need_stat = our_pred.need_type = false;
	our_pred.est_success_rate = 1;
	return true;
}

async function parse_depth(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	f.options.do_dir_first = false;
	f.options.explicit_depth = true;
	return parse_noop(f, entry, argv, arg_ptr);
}

async function parse_d(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	if (should_issue_warnings(f))
		await error(f.proc, 0, 0, 'warning: the -d option is deprecated; please use -depth instead, because the latter is a POSIX-compliant feature.');
	return parse_depth(f, entry, argv, arg_ptr);
}

async function parse_empty(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const our_pred = insert_primary_noarg(f, entry);
	our_pred.est_success_rate = fround(0.01);
	return true;
}

async function parse_exec(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	return insert_exec_ok(f, '-exec', entry, argv, arg_ptr);
}
async function parse_execdir(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	return insert_exec_ok(f, '-execdir', entry, argv, arg_ptr);
}

function insert_false(f: Find): boolean {
	const our_pred = insert_primary_noarg(f, find_parser(f, 'false')!);
	our_pred.need_stat = our_pred.need_type = false;
	our_pred.side_effects = our_pred.no_default_print = false;
	our_pred.est_success_rate = 0;
	return true;
}

async function parse_false(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	return insert_false(f);
}

async function parse_files0_from(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const filename = collect_arg(argv, arg_ptr);
	if (filename === null) return false;
	f.options.files0_from = filename;
	return true;
}

async function insert_fls(f: Find, entry: ParserTable, filename: Bytes | null): Promise<boolean> {
	const our_pred = insert_primary_noarg(f, entry);
	our_pred.args.printf_vec = filename !== null ? await open_output_file(f, filename) : await open_stdout(f);
	our_pred.side_effects = our_pred.no_default_print = true;
	our_pred.est_success_rate = 1;
	return true;
}

async function parse_fls(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const filename = collect_arg(argv, arg_ptr);
	if (filename === null) return false;
	return insert_fls(f, entry, filename);
}

async function parse_follow(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	set_follow_state(f, SYMLINK_ALWAYS_DEREF);
	return parse_noop(f, entry, argv, arg_ptr);
}

async function parse_fprint(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const filename = collect_arg(argv, arg_ptr);
	if (filename === null) return false;
	const our_pred = insert_primary(f, entry, filename);
	our_pred.args.printf_vec = await open_output_file(f, filename);
	our_pred.side_effects = our_pred.no_default_print = true;
	our_pred.need_stat = our_pred.need_type = false;
	our_pred.est_success_rate = 1;
	return true;
}

async function insert_fprint(f: Find, entry: ParserTable, filename: Bytes | null): Promise<boolean> {
	const our_pred = insert_primary(f, entry, filename);
	our_pred.args.printf_vec = filename !== null ? await open_output_file(f, filename) : await open_stdout(f);
	our_pred.side_effects = our_pred.no_default_print = true;
	our_pred.need_stat = our_pred.need_type = false;
	our_pred.est_success_rate = 1;
	return true;
}

async function parse_fprint0(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const filename = collect_arg(argv, arg_ptr);
	if (filename === null) return false;
	return insert_fprint(f, entry, filename);
}

async function estimate_fstype_success_rate(f: Find, fsname: Bytes): Promise<number> {
	let dir_stat: Stat;
	try { dir_stat = await f.sys.stat('/'); } catch { return 1; }
	// Assume most files are on the same file system type as the root fs.
	return fround(fsname === await filesystem_type(f, dir_stat, '/') ? 0.7 : 0.3);
}

async function parse_fstype(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const typename = collect_arg(argv, arg_ptr);
	if (typename === null) return false;
	if (f.options.optimisation_level < 2 || await is_used_fs_type(f, typename)) {
		const our_pred = insert_primary(f, entry, typename);
		our_pred.args.str = typename;
		our_pred.est_success_rate = await estimate_fstype_success_rate(f, typename);
		return true;
	}
	// Not in the mount table: this test is always false.
	if (f.options.debug_options & DebugTreeOpt)
		await f.proc.stderr.put('-fstype ' + typename + ' can never succeed, substituting -false\n');
	return insert_false(f);
}

async function parse_gid(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const p = await insert_num(f, argv, arg_ptr, entry);
	if (!p) return false;
	p.est_success_rate = fround(p.args.numinfo!.l_val < 100n ? 0.99 : 0.2);
	return true;
}

// xstrtoumax (S, NULL, 10, &num, "") == LONGINT_OK.
function xstrtoumax(s: Bytes): bigint | null {
	const m = /^[ \t\n\v\f\r]*\+?([0-9]+)$/.exec(s);
	if (!m) return null;
	const v = BigInt(m[1]);
	return v > 18446744073709551615n ? null : v;
}

async function parse_group(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const groupname = collect_arg(argv, arg_ptr);
	if (groupname === null) return false;
	let gid: number;
	const cur_gr = groupname ? await f.sys.getgrnam(groupname) : null;
	if (cur_gr !== null) gid = cur_gr.gid;
	else {
		const num = xstrtoumax(groupname);
		if (num === null || num > 4294967295n)
			await error(f.proc, 1, 0, 'invalid group name or GID argument to -group: ' + quotearg(groupname, f.options.err_quoting_style));
		gid = Number(num);
	}
	const our_pred = insert_primary(f, entry, groupname);
	our_pred.args.gid = gid;
	our_pred.est_success_rate = fround(gid < 100 ? 0.99 : 0.2);
	return true;
}

async function parse_help(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	return usage(f, 0);
}

function estimate_pattern_match_rate(pattern: Bytes, is_regex: boolean): number {
	// A wildcard; assume the pattern matches most files.
	if (/[*?[]/.test(pattern) || (is_regex && pattern.includes('.'))) return fround(0.8);
	return fround(0.1);
}

async function parse_ilname(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const name = collect_arg(argv, arg_ptr);
	if (name === null) return false;
	const our_pred = insert_primary(f, entry, name);
	our_pred.args.str = name;
	// Most files won't be links.
	our_pred.est_success_rate = fround(fround(0.1) * estimate_pattern_match_rate(name, false));
	return true;
}

async function check_name_arg(f: Find, pred: Bytes, alt: Bytes, arg: Bytes): Promise<void> {
	if (should_issue_warnings(f) && arg.includes('/') && arg !== '/') {
		await error(f.proc, 0, 0, 'warning: ' + safely_quote_err_filename(f, pred) + ' matches against basenames only, '
			+ 'but the given pattern contains a directory separator (' + safely_quote_err_filename(f, '/') + '), '
			+ 'thus the expression will evaluate to false all the time.  Did you mean ' + safely_quote_err_filename(f, alt) + '?');
	}
}

async function parse_iname(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const name = collect_arg(argv, arg_ptr);
	if (name === null) return false;
	await check_name_arg(f, '-iname', '-iwholename', name);
	const our_pred = insert_primary(f, entry, name);
	our_pred.need_stat = our_pred.need_type = false;
	our_pred.args.str = name;
	our_pred.est_success_rate = estimate_pattern_match_rate(name, false);
	return true;
}

async function parse_inum(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const p = await insert_num(f, argv, arg_ptr, entry);
	if (!p) return false;
	// exact match only, so very few files match
	p.est_success_rate = fround(1e-6);
	p.need_inum = true;
	p.need_stat = false;
	p.need_type = false;
	return true;
}

async function parse_iregex(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	return insert_regex(f, argv, arg_ptr, entry, RE_SYNTAX.RE_ICASE | f.options.regex_options);
}

async function parse_links(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const p = await insert_num(f, argv, arg_ptr, entry);
	if (!p) return false;
	const v = p.args.numinfo!.l_val;
	p.est_success_rate = fround(v === 1n ? 0.99 : v === 2n ? 0.01 : 1e-3);
	return true;
}

async function parse_lname(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const name = collect_arg(argv, arg_ptr);
	if (name === null) return false;
	const our_pred = insert_primary(f, entry, name);
	our_pred.args.str = name;
	our_pred.est_success_rate = fround(fround(0.1) * estimate_pattern_match_rate(name, false));
	return true;
}

async function parse_ls(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	return insert_fls(f, entry, null);
}

// safe_atoi (lib/safe-atoi.c), as -maxdepth and -mindepth call it.
async function safe_atoi(f: Find, s: Bytes): Promise<number> {
	// Only reached with a string of digits.
	const v = BigInt(s);
	// strtol: LONG_MAX with ERANGE past it, LONG_MAX itself without.
	if (v > 9223372036854775807n) await error(f.proc, 1, 'ERANGE', s);
	if (v === 9223372036854775807n) await error(f.proc, 1, 0, s);
	if (v > 2147483647n) await error(f.proc, 1, 'ERANGE', s);
	return Number(v);
}

async function insert_depthspec(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr, set: (n: number) => void): Promise<boolean> {
	const predicate = argv[arg_ptr.i - 1];
	const depthstr = collect_arg(argv, arg_ptr);
	if (depthstr === null) return false; // missing argument
	if (/^[0-9]+$/.test(depthstr)) {
		const n = await safe_atoi(f, depthstr);
		if (n >= 0) {
			set(n);
			return parse_noop(f, entry, argv, arg_ptr);
		}
	}
	await error(f.proc, 1, 0, 'Expected a positive decimal integer argument to ' + predicate + ', but got ' + quotearg(depthstr, f.options.err_quoting_style));
	return false;
}

async function parse_maxdepth(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	return insert_depthspec(f, entry, argv, arg_ptr, n => { f.options.maxdepth = n; });
}
async function parse_mindepth(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	return insert_depthspec(f, entry, argv, arg_ptr, n => { f.options.mindepth = n; });
}

async function do_parse_xmin(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr, xv: number): Promise<boolean> {
	const saved_argc = arg_ptr.i;
	const minutes = collect_arg(argv, arg_ptr);
	if (minutes === null) return false;
	const origin = { ...f.options.cur_day_start };
	origin.sec += DAYSECS;
	const tval = await get_relative_timestamp(f, minutes, xv, origin, 60, 'arithmetic overflow while converting %s minutes to a number of seconds');
	if (tval) {
		const our_pred = insert_primary(f, entry, minutes);
		our_pred.args.reftime = tval;
		our_pred.est_success_rate = estimate_timestamp_success_rate(f, tval.ts.sec);
		return true;
	}
	// Don't consume the invalid argument.
	arg_ptr.i = saved_argc;
	return false;
}
async function parse_amin(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr) { return do_parse_xmin(f, entry, argv, arg_ptr, XVAL_ATIME); }
async function parse_cmin(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr) { return do_parse_xmin(f, entry, argv, arg_ptr, XVAL_CTIME); }
async function parse_mmin(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr) { return do_parse_xmin(f, entry, argv, arg_ptr, XVAL_MTIME); }

async function parse_name(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const name = collect_arg(argv, arg_ptr);
	if (name === null) return false;
	await check_name_arg(f, '-name', '-wholename', name);
	const our_pred = insert_primary(f, entry, name);
	our_pred.need_stat = our_pred.need_type = false;
	our_pred.args.str = name;
	our_pred.est_success_rate = estimate_pattern_match_rate(name, false);
	return true;
}

async function parse_negate(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const our_pred = get_new_pred_chk_op(f, entry, null);
	our_pred.pred_func = pred_negate;
	our_pred.p_type = UNI_OP;
	our_pred.p_prec = NEGATE_PREC;
	our_pred.need_stat = our_pred.need_type = false;
	return true;
}

async function parse_newer(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const r = await collect_arg_stat_info(f, argv, arg_ptr);
	if (!r) return false;
	const our_pred = insert_primary(f, entry, r.arg);
	our_pred.args.reftime = { xval: XVAL_MTIME, ts: { ...r.st.mtime }, kind: COMP_GT };
	our_pred.est_success_rate = estimate_timestamp_success_rate(f, r.st.mtime.sec);
	return true;
}

async function parse_newerXY(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	if (arg_ptr.i >= argv.length) return false;
	const a = argv[arg_ptr.i];
	if (a.length !== 8) return false;
	const x = a[6], y = a[7];
	// struct stat on Linux has no birth time.
	if (x === 'B' || y === 'B') {
		await error(f.proc, 0, 0, 'This system does not provide a way to find the birth time of a file.');
		return false;
	}
	// -newertY (for any Y) is invalid.
	if (x === 't' || !'aBcmt'.includes(x) || !'aBcmt'.includes(y)) return false;
	// ARG_SPECIAL_PARSE: advance past the test name ourselves.
	if (arg_ptr.i + 1 >= argv.length)
		await error(f.proc, 1, 0, 'The ' + quotearg(a, f.options.err_quoting_style) + ' test needs an argument');
	else arg_ptr.i++;
	const arg = argv[arg_ptr.i];
	const our_pred = insert_primary(f, entry, arg);
	const xval = x === 'a' ? XVAL_ATIME : x === 'c' ? XVAL_CTIME : XVAL_MTIME;
	let ts: Timespec;
	if (y === 't') {
		const r = parse_datetime(arg, f.options.start_time, f.tz);
		if (r === null) await error(f.proc, 1, 0, 'I cannot figure out how to interpret ' + quotearg(arg, f.options.err_quoting_style) + ' as a date or time');
		ts = r!;
	} else {
		let stat_newer: Stat;
		try {
			stat_newer = await f.options.xstat(f, arg);
		} catch (e) {
			if (e instanceof Exit) throw e;
			return fatal_target_file_error(f, errnoOf(e), arg);
		}
		ts = { ...(y === 'a' ? stat_newer.atime : y === 'c' ? stat_newer.ctime : stat_newer.mtime) };
	}
	our_pred.args.reftime = { xval, ts, kind: COMP_GT };
	our_pred.est_success_rate = estimate_timestamp_success_rate(f, ts.sec);
	arg_ptr.i++;
	return true;
}

async function parse_noleaf(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	f.options.no_leaf_check = true;
	return parse_noop(f, entry, argv, arg_ptr);
}

async function parse_nogroup(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const our_pred = insert_primary(f, entry, null);
	our_pred.est_success_rate = fround(1e-4);
	return true;
}

async function parse_nouser(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const our_pred = insert_primary_noarg(f, entry);
	our_pred.est_success_rate = fround(1e-3);
	return true;
}

async function parse_nowarn(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	f.options.warnings = false;
	return parse_noop(f, entry, argv, arg_ptr);
}

async function parse_ok(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr) { return insert_exec_ok(f, '-ok', entry, argv, arg_ptr); }
async function parse_okdir(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr) { return insert_exec_ok(f, '-okdir', entry, argv, arg_ptr); }

export async function parse_openparen(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const our_pred = get_new_pred_chk_op(f, entry, null);
	our_pred.pred_func = pred_openparen;
	our_pred.p_type = OPEN_PAREN;
	our_pred.p_prec = NO_PREC;
	our_pred.need_stat = our_pred.need_type = false;
	return true;
}

async function parse_or(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const our_pred = get_new_pred_noarg(f, entry);
	our_pred.pred_func = pred_or;
	our_pred.p_type = BI_OP;
	our_pred.p_prec = OR_PREC;
	our_pred.need_stat = our_pred.need_type = false;
	return true;
}

function is_feasible_path_argument(f: Find, arg: Bytes, foldcase: boolean): boolean {
	// "-path foo/" can succeed only if a start point is "foo/".
	if (arg.endsWith('/')) return matches_start_point(f, arg, foldcase);
	return true;
}

async function insert_path_check(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr, predicate_name: Bytes, pred: PredFunc): Promise<boolean> {
	const foldcase = pred === pred_ipath;
	const name = collect_arg(argv, arg_ptr);
	if (name === null) return false;
	const our_pred = insert_primary_withpred(f, entry, pred, name);
	our_pred.need_stat = our_pred.need_type = false;
	our_pred.args.str = name;
	our_pred.est_success_rate = estimate_pattern_match_rate(name, false);
	if (!f.options.posixly_correct && !is_feasible_path_argument(f, name, foldcase)) {
		await error(f.proc, 0, 0, 'warning: -' + predicate_name + ' ' + name + ' will not match anything because it ends with /.');
		our_pred.est_success_rate = fround(1.0e-8);
	}
	return true;
}

async function parse_path(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr) { return insert_path_check(f, entry, argv, arg_ptr, 'path', pred_path); }
async function parse_wholename(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr) { return insert_path_check(f, entry, argv, arg_ptr, 'wholename', pred_path); }
async function parse_ipath(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr) { return insert_path_check(f, entry, argv, arg_ptr, 'ipath', pred_ipath); }
async function parse_iwholename(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr) { return insert_path_check(f, entry, argv, arg_ptr, 'iwholename', pred_ipath); }

async function parse_perm(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const perm_expr = collect_arg(argv, arg_ptr);
	if (perm_expr === null) return false;
	let mode_start = 0, kind = PERM_EXACT, rate: number;
	switch (perm_expr[0]) {
	case '-': mode_start = 1; kind = PERM_AT_LEAST; rate = 0.2; break;
	case '/': mode_start = 1; kind = PERM_ANY; rate = 0.3; break;
	default: rate = 0.01;
	}
	const change = mode_compile(perm_expr.slice(mode_start));
	// Reject invalid modes, and +NUMERICMODE (once a GNU extension).
	if (change === null || (perm_expr[0] === '+' && '0' <= perm_expr[1] && perm_expr[1] < '8'))
		await error(f.proc, 1, 0, 'invalid mode ' + quotearg(perm_expr, f.options.err_quoting_style));
	const perm_val: [number, number] = [mode_adjust(0, false, 0, change!), mode_adjust(0, true, 0, change!)];
	if (perm_expr[0] === '/' && perm_val[0] === 0 && perm_val[1] === 0) {
		// -perm /000 now matches every file, like -perm -000.
		await error(f.proc, 0, 0, 'warning: you have specified a mode pattern ' + perm_expr + ' (which is equivalent to /000). '
			+ 'The meaning of -perm /000 has now been changed to be consistent with -perm -000; that is, while it used to '
			+ 'match no files, it now matches all files.');
		kind = PERM_AT_LEAST;
		// probably matches anything but a broken symlink
		rate = 0.9986;
	}
	const our_pred = insert_primary(f, entry, perm_expr);
	our_pred.est_success_rate = fround(rate);
	our_pred.args.perm = { kind, val: perm_val };
	return true;
}

export async function parse_print(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const our_pred = insert_primary_noarg(f, entry);
	// -print prints, which prevents the default print.
	our_pred.side_effects = our_pred.no_default_print = true;
	our_pred.need_stat = our_pred.need_type = false;
	our_pred.args.printf_vec = await open_stdout(f);
	return true;
}

async function parse_print0(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	return insert_fprint(f, entry, null);
}

async function parse_printf(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const format = collect_arg(argv, arg_ptr);
	if (format === null) return false;
	return insert_fprintf(f, await open_stdout(f), entry, format);
}

async function parse_fprintf(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	let saved_argc = arg_ptr.i;
	const filename = collect_arg(argv, arg_ptr);
	if (filename !== null) {
		const format = collect_arg(argv, arg_ptr);
		if (format !== null) {
			const fmt = await open_output_file(f, filename);
			saved_argc = arg_ptr.i;
			if (await insert_fprintf(f, fmt, entry, format)) return true;
		}
	}
	// don't consume the invalid argument.
	arg_ptr.i = saved_argc;
	return false;
}

async function parse_prune(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const our_pred = insert_primary_noarg(f, entry);
	if (f.options.do_dir_first === false) our_pred.need_stat = our_pred.need_type = false;
	// -prune does not descend into the current directory.
	our_pred.side_effects = true;
	our_pred.no_default_print = false;
	return true;
}

async function parse_quit(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const our_pred = insert_primary_noarg(f, entry);
	our_pred.need_stat = our_pred.need_type = false;
	// Exiting is a side effect, but does not inhibit the default print.
	our_pred.side_effects = true;
	our_pred.no_default_print = false;
	our_pred.est_success_rate = 1;
	return true;
}

async function parse_regextype(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const type_name = collect_arg(argv, arg_ptr);
	if (type_name === null) return false;
	const t = get_regex_type(type_name);
	if (t === null) await error(f.proc, 1, 0, 'Unknown regular expression type ' + quote(type_name) + '; valid types are ' + regex_type_list() + '.');
	f.options.regex_options = t!;
	return parse_noop(f, entry, argv, arg_ptr);
}

async function parse_regex(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	return insert_regex(f, argv, arg_ptr, entry, f.options.regex_options);
}

async function insert_regex(f: Find, argv: Bytes[], arg_ptr: Ptr, entry: ParserTable, regex_options: number): Promise<boolean> {
	const rx = collect_arg(argv, arg_ptr);
	if (rx === null) return false;
	const our_pred = insert_primary_withpred(f, entry, pred_regex, rx);
	our_pred.need_stat = our_pred.need_type = false;
	const r = re_compile_pattern(rx, regex_options);
	if ('error' in r) await error(f.proc, 1, 0, "failed to compile regular expression '" + rx + "': " + r.error);
	else our_pred.args.regex = r.re;
	our_pred.est_success_rate = estimate_pattern_match_rate(rx, true);
	return true;
}

async function parse_size(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	if (arg_ptr.i >= argv.length) return false;
	let arg = argv[arg_ptr.i];
	const len = arg.length;
	if (len === 0) await error(f.proc, 1, 0, 'invalid null argument to -size');
	let suffix = arg[len - 1];
	let blksize = 512;
	// The C code edits the argument in place, cutting the suffix.
	const cut = () => { arg = arg.slice(0, len - 1); argv[arg_ptr.i] = arg; };
	switch (suffix) {
	case 'b': blksize = 512; cut(); break;
	case 'c': blksize = 1; cut(); break;
	case 'k': blksize = 1024; cut(); break;
	case 'M': blksize = 1024 * 1024; cut(); break; // Mebibytes
	case 'G': blksize = 1024 * 1024 * 1024; cut(); break; // Gibibytes
	case 'w': blksize = 2; cut(); break;
	case '0': case '1': case '2': case '3': case '4': case '5': case '6': case '7': case '8': case '9':
		suffix = '';
		break;
	default:
		await error(f.proc, 1, 0, 'invalid -size type `' + suffix + "'");
	}
	const r = get_num(arg);
	if (r === null) await error(f.proc, 1, 0, 'Invalid argument `' + arg + suffix + "' to -size");
	const our_pred = insert_primary(f, entry, arg);
	our_pred.args.size = { kind: r!.kind, blocksize: blksize, size: r!.num };
	our_pred.need_stat = true;
	our_pred.need_type = false;
	// uintmax_t arithmetic wraps; the comparison only picks a rate.
	const big = BigInt.asUintN(64, r!.num * BigInt(blksize)) > 20480n;
	if (r!.kind === COMP_GT) our_pred.est_success_rate = fround(big ? 0.1 : 0.9);
	else if (r!.kind === COMP_LT) our_pred.est_success_rate = fround(big ? 0.9 : 0.1);
	else our_pred.est_success_rate = fround(0.01);
	arg_ptr.i++;
	return true;
}

async function parse_samefile(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	// Remember device and inode; the C code also holds the file open so
	// the inode number is not reused, which a System cannot do.
	const r = await collect_arg_stat_info(f, argv, arg_ptr);
	if (!r) return false;
	let st = r.st;
	// -P opens with O_NOFOLLOW, which fails on a link; otherwise the
	// open follows it and fstat gives the result.
	if (f.options.symlink_handling !== SYMLINK_NEVER_DEREF || !S_ISLNK(st.mode)) {
		try { st = await f.sys.stat(r.arg); } catch { /* the open failed: keep st */ }
	}
	const our_pred = insert_primary(f, entry, r.arg);
	our_pred.args.samefileid = { ino: st.ino, dev: st.dev };
	our_pred.need_type = false;
	our_pred.need_stat = true;
	our_pred.est_success_rate = fround(0.01);
	return true;
}

async function parse_true(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const our_pred = insert_primary_noarg(f, entry);
	our_pred.need_stat = our_pred.need_type = false;
	our_pred.est_success_rate = 1;
	return true;
}

async function parse_noop(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	return parse_true(f, get_noop(), argv, arg_ptr);
}

async function parse_accesscheck(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const our_pred = insert_primary_noarg(f, entry);
	our_pred.need_stat = our_pred.need_type = false;
	our_pred.side_effects = our_pred.no_default_print = false;
	our_pred.est_success_rate = fround(our_pred.pred_func === pred_executable ? 0.2 : 0.9);
	return true;
}

async function parse_type(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr) { return insert_type(f, argv, arg_ptr, entry, pred_type); }

async function parse_uid(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const p = await insert_num(f, argv, arg_ptr, entry);
	if (!p) return false;
	p.est_success_rate = fround(p.args.numinfo!.l_val < 100n ? 0.99 : 0.2);
	return true;
}

async function parse_used(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const offset_str = collect_arg(argv, arg_ptr);
	if (offset_str === null) return false; // missing argument
	// The timespec is a delta, so the origin is 0.
	const tval = await get_relative_timestamp(f, offset_str, 0, { sec: 0, nsec: 0 }, DAYSECS, 'arithmetic overflow while converting %s days to a number of seconds');
	if (tval === null) await error(f.proc, 1, 0, 'Invalid argument ' + offset_str + ' to -used');
	const our_pred = insert_primary(f, entry, offset_str);
	our_pred.args.reftime = tval!;
	our_pred.est_success_rate = estimate_file_age_success_rate(Math.trunc(tval!.ts.sec / DAYSECS));
	return true;
}

async function parse_user(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const username = collect_arg(argv, arg_ptr);
	if (username === null) return false;
	let uid: number;
	const cur_pwd = username ? await f.sys.getpwnam(username) : null;
	if (cur_pwd !== null) uid = cur_pwd.uid;
	else {
		const num = xstrtoumax(username);
		if (num === null || num > 4294967295n)
			await error(f.proc, 1, 0, 'invalid user name or UID argument to -user: ' + quotearg(username, f.options.err_quoting_style));
		uid = Number(num);
	}
	const our_pred = insert_primary(f, entry, username);
	our_pred.args.uid = uid;
	our_pred.est_success_rate = fround(uid < 100 ? 0.99 : 0.2);
	return true;
}

async function parse_version(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	await f.proc.stderr.flush();
	await f.proc.stdout.put('find (GNU findutils) 4.10.0\n'
		+ 'Copyright (C) 2024 Free Software Foundation, Inc.\n'
		+ 'License GPLv3+: GNU GPL version 3 or later <https://gnu.org/licenses/gpl.html>.\n'
		+ 'This is free software: you are free to change and redistribute it.\n'
		+ 'There is NO WARRANTY, to the extent permitted by law.\n\n'
		+ 'Written by Eric B. Decker, James Youngman, and Kevin Dalley.\n'
		+ 'Features enabled: D_TYPE O_NOFOLLOW(' + (f.options.open_nofollow_available ? 'enabled' : 'disabled') + ') LEAF_OPTIMISATION '
		+ 'FTS(FTS_CWDFD) CBO(level=' + f.options.optimisation_level + ') \n');
	throw new Exit(0);
}

async function parse_context(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	if (arg_ptr.i >= argv.length) return false;
	// SELinux is never enabled here.
	await error(f.proc, 1, 0, 'invalid predicate -context: SELinux is not enabled.');
	return false;
}

async function parse_xdev(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	f.options.stay_on_filesystem = true;
	return parse_noop(f, entry, argv, arg_ptr);
}
async function parse_ignore_race(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	f.options.ignore_readdir_race = true;
	return parse_noop(f, entry, argv, arg_ptr);
}
async function parse_noignore_race(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	f.options.ignore_readdir_race = false;
	return parse_noop(f, entry, argv, arg_ptr);
}
async function parse_warn(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	f.options.warnings = true;
	return parse_noop(f, entry, argv, arg_ptr);
}
async function parse_xtype(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr) { return insert_type(f, argv, arg_ptr, entry, pred_xtype); }

async function insert_type(f: Find, argv: Bytes[], arg_ptr: Ptr, entry: ParserTable, which_pred: PredFunc): Promise<boolean> {
	const pred_string = which_pred === pred_xtype ? '-xtype' : '-type';
	const typeletter = collect_arg(argv, arg_ptr);
	if (typeletter === null) return false;
	if (!typeletter) await error(f.proc, 1, 0, 'Arguments to ' + pred_string + ' should contain at least one letter');
	const our_pred = insert_primary_withpred(f, entry, which_pred, typeletter);
	our_pred.est_success_rate = 0;
	// -type can use d_type; -xtype needs a stat.
	if (which_pred === pred_xtype) {
		our_pred.need_stat = true;
		our_pred.need_type = false;
	} else {
		our_pred.need_stat = false;
		our_pred.need_type = true;
	}
	const types: boolean[] = new Array(FTYPE_COUNT).fill(false);
	our_pred.args.types = types;
	// The string ends at a NUL, as C strings do.
	const nul = typeletter.indexOf('\0');
	const tl = nul < 0 ? typeletter : typeletter.slice(0, nul);
	for (let i = 0; i < tl.length;) {
		let type_cell: number;
		let rate: number;
		switch (tl[i]) {
		case 'b': type_cell = FTYPE_BLK; rate = 0.000888; break;
		case 'c': type_cell = FTYPE_CHR; rate = 0.000443; break;
		case 'd': type_cell = FTYPE_DIR; rate = 0.0922; break;
		case 'f': type_cell = FTYPE_REG; rate = 0.875; break;
		case 'l': type_cell = FTYPE_LNK; rate = 0.0311; break;
		case 'p': type_cell = FTYPE_FIFO; rate = 7.554e-6; break;
		case 's': type_cell = FTYPE_SOCK; rate = 1.59e-5; break;
		case 'D':
			await error(f.proc, 1, 0, pred_string + ' ' + tl[i] + ' is not supported because Solaris doors are not supported on the platform find was compiled on.');
			return false;
		default:
			await error(f.proc, 1, 0, 'Unknown argument to ' + pred_string + ': ' + tl[i]);
			return false;
		}
		if (types[type_cell]) await error(f.proc, 1, 0, "Duplicate file type '" + tl[i] + "' in the argument list to " + pred_string + '.');
		our_pred.est_success_rate = fround(our_pred.est_success_rate + fround(rate));
		types[type_cell] = true;
		// Only 1-character file types separated by ',' are supported.
		i++;
		if (i < tl.length) {
			if (tl[i] !== ',') await error(f.proc, 1, 0, 'Must separate multiple arguments to ' + pred_string + " using: ','");
			i++;
			if (i >= tl.length) await error(f.proc, 1, 0, 'Last file type in list argument to ' + pred_string + " is missing, i.e., list is ending on: ','");
		}
	}
	return true;
}

async function check_path_safety(f: Find, action: Bytes): Promise<void> {
	const path = f.sys.env.PATH;
	// $PATH is not set: assume the OS default is safe.
	if (path === undefined) return;
	for (const part of path.split(':')) {
		if (part.length === 0 || part === '.') {
			await error(f.proc, 1, 0, 'The current directory is included in the PATH environment variable, which is insecure in combination with the '
				+ action + ' action of find.  Please remove the current directory from your $PATH (that is, remove ".", doubled colons, or leading or trailing colons)');
		} else if (part[0] !== '/') {
			await error(f.proc, 1, 0, 'The relative path ' + safely_quote_err_filename(f, part) + ' is included in the PATH environment variable, which is insecure in combination with the '
				+ action + ' action of find.  Please remove that entry from $PATH');
		}
	}
}

// -exec, -execdir, -ok and -okdir.
async function insert_exec_ok(f: Find, action: Bytes, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const func = entry.pred_func!;
	if (arg_ptr.i >= argv.length) return false;
	const our_pred = insert_primary_withpred(f, entry, func, '(some -exec* arguments)');
	our_pred.side_effects = our_pred.no_default_print = true;
	our_pred.need_type = our_pred.need_stat = false;
	const execp: ExecVal = {
		multiple: false, ctl: {} as BuildcmdControl, state: {} as BuildcmdState, replace_vec: [], num_args: 0,
		close_stdin: false, wd_for_exec: null, last_child_status: {},
	};
	our_pred.args.exec_vec = execp;
	let allow_plus: boolean;
	if (func !== pred_okdir && func !== pred_ok) {
		allow_plus = true;
		execp.close_stdin = false;
	} else {
		allow_plus = false;
		// -ok needs confirmations via stdin, so the child gets /dev/null.
		f.options.ok_prompt_stdin = true;
		execp.close_stdin = true;
	}
	if (func === pred_execdir || func === pred_okdir) {
		execp.wd_for_exec = null;
		f.options.ignore_readdir_race = false;
		await check_path_safety(f, action);
	} else {
		execp.wd_for_exec = f.initial_wd;
	}
	// Count the {} up to the ';', or find a "{} +" terminator.
	const start = arg_ptr.i;
	let end: number, saw_braces = false, brace_count = 0, brace_arg: Bytes | null = null;
	for (end = start; end < argv.length && argv[end] !== ';'; end++) {
		// For -exec and -execdir, "{} +" can terminate the command.
		if (allow_plus && argv[end] === '+' && saw_braces) {
			execp.multiple = true;
			break;
		}
		saw_braces = false;
		if (argv[end].includes('{}')) {
			saw_braces = true;
			brace_arg = argv[end];
			++brace_count;
			// {} in the utility name of -execdir/-okdir is a security risk.
			if (0 === end && (func === pred_execdir || func === pred_okdir))
				await error(f.proc, 1, 0, 'You may not use {} within the utility name for -execdir and -okdir, because this is a potential security problem.');
		}
	}
	// Fail if no command given or no semicolon found.
	if (end === start || end >= argv.length) {
		arg_ptr.i = end;
		// The C code frees the predicate but leaves it linked in.
		return false;
	}
	if (execp.multiple) {
		const suffix = func === pred_execdir ? 'dir' : '';
		if (brace_count > 1) await error(f.proc, 1, 0, 'Only one instance of {} is supported with -exec' + suffix + ' ... +');
		else if (brace_arg!.length !== 2) {
			const q = (s: Bytes) => quotearg(s, f.options.err_quoting_style);
			await error(f.proc, 1, 0, 'In ' + q('-exec' + suffix + ' ... {} +') + ' the ' + q('{}') + ' must appear by itself, but you specified ' + q(brace_arg!));
		}
	}
	// 2KiB of headroom, like xargs.
	const bcstatus = bc_init_controlinfo(f.sys, execp.ctl, 2048);
	if (bcstatus !== BC_INIT_STATUS.BC_INIT_OK) await error(f.proc, 1, 0, 'The environment is too large for exec().');
	bc_use_sensible_arg_max(execp.ctl);
	execp.ctl.exec_callback = (ctl, usercontext, argc, cmd) => launch(f, ctl, usercontext, argc, cmd);
	if (execp.multiple) {
		// "+": append our arguments after the command and initial args.
		execp.replace_vec = [];
		execp.ctl.replace_pat = null;
		execp.ctl.rplen = 0;
		execp.ctl.lines_per_exec = 0;
		execp.ctl.args_per_exec = 0;
		execp.ctl.initial_argc = (end - start) - 1;
		bc_init_state(execp.ctl, execp.state, execp);
		// Gather the initial arguments.  Skip the {}.
		for (let i = start; i < end - 1; ++i) await bc_push_arg(f.proc, execp.ctl, execp.state, argv[i], argv[i].length + 1, null, 0, true);
	} else {
		// ";": every {} is replaced.
		execp.num_args = end - start;
		execp.ctl.replace_pat = '{}';
		execp.ctl.rplen = 2;
		execp.ctl.lines_per_exec = 0;
		execp.ctl.args_per_exec = 0;
		bc_init_state(execp.ctl, execp.state, execp);
		for (let i = 0; i < execp.num_args; ++i) execp.replace_vec.push(argv[i + start]);
	}
	arg_ptr.i = end >= argv.length ? end : end + 1;
	return true;
}

// C strtod in the C locale: the longest prefix that parses, or null.
function strtod(s: Bytes): { value: number; end: number } | null {
	const m = /^[ \t\n\v\f\r]*[+-]?(?:(?:0[xX](?:[0-9a-fA-F]+\.?[0-9a-fA-F]*|\.[0-9a-fA-F]+)(?:[pP][+-]?[0-9]+)?)|(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?|inf(?:inity)?|nan(?:\([0-9A-Za-z_]*\))?)/i.exec(s);
	if (!m) return null;
	let text = m[0].trim().toLowerCase();
	const neg = text[0] === '-';
	if (text[0] === '+' || text[0] === '-') text = text.slice(1);
	let v: number;
	if (text.startsWith('inf')) v = Infinity;
	else if (text.startsWith('nan')) v = NaN;
	else if (text.startsWith('0x')) {
		const hm = /^0x([0-9a-f]*)\.?([0-9a-f]*)(?:p([+-]?[0-9]+))?$/.exec(text)!;
		const digits = hm[1] + hm[2];
		v = 0;
		for (const d of digits) v = v * 16 + parseInt(d, 16);
		v = v * Math.pow(2, Number(hm[3] ?? 0) - 4 * hm[2].length);
	} else v = Number(text);
	return { value: neg ? -v : v, end: m[0].length };
}

// Parse a +N, -N or N number of units relative to ORIGIN; the comparison
// sense is inverted, since an older time is a smaller number.
async function get_relative_timestamp(f: Find, str: Bytes, xval: number, origin: Timespec, sec_per_unit: number, overflowmessage: Bytes): Promise<TimeVal | null> {
	const c = get_comp_type(str);
	str = c.rest;
	// Invert the sense of the comparison.
	const kind = c.kind === COMP_LT ? COMP_GT : c.kind === COMP_GT ? COMP_LT : COMP_EQ;
	const r = strtod(str);
	if (r === null || r.end !== str.length) return null;
	const offset = r.value;
	// xstrtod rejects ERANGE overflow, but not a literal "inf".
	if (!Number.isFinite(offset) && !Number.isNaN(offset) && !/inf/i.test(str)) return null;
	if (Number.isNaN(offset)) await error(f.proc, 1, 0, 'invalid not-a-number argument: `' + str + "'");
	// Split into whole seconds and a fraction (modf), then nanoseconds.
	const total = offset * sec_per_unit;
	const seconds = Math.trunc(total);
	const nanosec = (total - seconds) * 1.0e9;
	// (time_t) of a double out of range is INT64_MIN on x86-64 (cvttsd2si),
	// which is what the overflow check below then sees.
	let sec = origin.sec - seconds;
	if (!(sec >= -9223372036854775808 && sec < 9223372036854775808)) sec = -9223372036854775808;
	if ((origin.sec < sec) !== (seconds < 0)) await error(f.proc, 1, 0, overflowmessage.replace('%s', str));
	const ts = { sec, nsec: Math.trunc(origin.nsec - nanosec) };
	if (origin.nsec < nanosec) {
		// Perform a carry operation.
		ts.nsec += 1000000000;
		ts.sec -= 1;
	}
	return { xval, kind, ts };
}

async function parse_time(f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: Ptr): Promise<boolean> {
	const saved_argc = arg_ptr.i;
	const timearg = collect_arg(argv, arg_ptr);
	if (timearg === null) return false;
	// Decide the origin by previewing the comparison type.
	const origin = { ...f.options.cur_day_start };
	// Inverted: a "-N" test (COMP_LT) runs to the end of today.
	if (get_comp_type(timearg).kind === COMP_LT) origin.sec += DAYSECS - 1;
	const xval = entry.pred_func === pred_atime ? XVAL_ATIME : entry.pred_func === pred_ctime ? XVAL_CTIME : XVAL_MTIME;
	const tval = await get_relative_timestamp(f, timearg, xval, origin, DAYSECS, 'arithmetic overflow while converting %s days to a number of seconds');
	if (tval === null) {
		// don't consume the invalid argument
		arg_ptr.i = saved_argc;
		return false;
	}
	const our_pred = insert_primary(f, entry, timearg);
	our_pred.args.reftime = tval;
	our_pred.est_success_rate = estimate_timestamp_success_rate(f, tval.ts.sec);
	if (f.options.debug_options & DebugExpressionTree) {
		const k = tval.kind;
		let s = 'inserting ' + our_pred.p_name + '\n';
		s += '    type: ' + (k === COMP_GT ? 'gt' : k === COMP_LT ? 'lt' : 'eq') + '    ' + (k === COMP_GT ? ' >' : k === COMP_LT ? ' <' : '>=') + '  ';
		s += tval.ts.sec + ' ' + ctime(f, tval.ts.sec);
		if (k === COMP_EQ) s += '                 <  ' + (tval.ts.sec + DAYSECS) + ' ' + ctime(f, tval.ts.sec + DAYSECS);
		await f.proc.stderr.put(s);
	}
	return true;
}

// ctime (3): "Www Mmm dd hh:mm:ss yyyy\n".
export function ctime(f: Find, t: number): Bytes {
	const tm = f.sys.localtime(t);
	const two = (n: number) => String(n).padStart(2, '0');
	const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
	const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
	return days[tm.wday] + ' ' + months[tm.mon] + ' ' + String(tm.mday).padStart(2, ' ') + ' ' + two(tm.hour) + ':' + two(tm.min) + ':' + two(tm.sec) + ' ' + (1900 + tm.year) + '\n';
}

function get_comp_type(str: Bytes): { kind: number; rest: Bytes } {
	switch (str[0]) {
	case '+': return { kind: COMP_GT, rest: str.slice(1) };
	case '-': return { kind: COMP_LT, rest: str.slice(1) };
	default: return { kind: COMP_EQ, rest: str };
	}
}

// A number with an optional + or - comparison prefix.
function get_num(str: Bytes): { num: bigint; kind: number } | null {
	const c = get_comp_type(str);
	const num = xstrtoumax(c.rest);
	return num === null ? null : { num, kind: c.kind };
}

// -inum, -uid, -gid and -links.
async function insert_num(f: Find, argv: Bytes[], arg_ptr: Ptr, entry: ParserTable): Promise<Predicate | null> {
	const numstr = collect_arg(argv, arg_ptr);
	if (numstr === null) return null;
	const r = get_num(numstr);
	if (r === null) {
		await error(f.proc, 1, 0, 'non-numeric argument to ' + argv[arg_ptr.i - 2] + ': ' + quotearg(numstr, f.options.err_quoting_style));
		return null;
	}
	const our_pred = insert_primary(f, entry, numstr);
	our_pred.args.numinfo = { kind: r.kind, l_val: r.num };
	if (f.options.debug_options & DebugExpressionTree) {
		const k = r.kind;
		await f.proc.stderr.put('inserting ' + our_pred.p_name + '\n    type: ' + (k === COMP_GT ? 'gt' : k === COMP_LT ? 'lt' : 'eq') + '    '
			+ (k === COMP_GT ? ' >' : k === COMP_LT ? ' <' : ' =') + '  ' + r.num + '\n');
	}
	return our_pred;
}

// /dev/stdout and /dev/stderr are find's own streams; other names open a
// file shared by every action that names the same file.
async function open_output_file(f: Find, path: Bytes): Promise<FormatVal> {
	let stream: Stream;
	let filename: Bytes;
	let fd: number;
	if (path === '/dev/stderr') {
		stream = f.proc.stderr; filename = 'standard error'; fd = 2;
	} else if (path === '/dev/stdout') {
		stream = f.proc.stdout; filename = 'standard output'; fd = 1;
	} else {
		filename = path;
		fd = -1;
		let file;
		try {
			file = await f.sys.openWrite(path);
		} catch (e) {
			if (e instanceof Exit) throw e;
			return fatal_nontarget_file_error(f, errnoOf(e), path);
		}
		const existing = f.shared_files.find(s => s.dev === file.dev && s.ino === file.ino);
		if (existing) {
			await file.close();
			stream = existing.stream;
		} else {
			stream = new Stream(file, 'full');
			f.shared_files.push({ dev: file.dev, ino: file.ino, name: path, stream, close: () => file.close() });
		}
	}
	return { segment: [], stream, filename, dest_is_tty: fd >= 0 ? await f.sys.isatty(fd) : false };
}

async function open_stdout(f: Find): Promise<FormatVal> {
	return open_output_file(f, '/dev/stdout');
}

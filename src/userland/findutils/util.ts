// GNU findutils 4.10.0, find/util.c: shared helpers of find.
// Copyright (C) 1990-2024 Free Software Foundation, Inc.
// GPL-3.0-or-later; see COPYING in this directory.
import { type Bytes, type Stat, errnoOf, S_ISDIR, S_ISLNK } from './system';
import { error, Exit, quotearg, QuotingStyle } from './lib';
import { bc_do_exec } from './buildcmd';
import {
	type Find, type ParserTable, type Predicate, type PredFunc, type Options,
	PRIMARY_TYPE, NO_PREC, SYMLINK_ALWAYS_DEREF, SYMLINK_DEREF_ARGSONLY, SYMLINK_NEVER_DEREF,
	DebugExec, DebugExpressionTree, DebugTreeOpt, DebugSuccessRates, DebugSearch, DebugStat, DebugTime, DebugAll, DebugHelp,
	DAYSECS, set_stat_placeholders,
} from './defs';
import { get_new_pred_chk_op, get_eval_tree } from './tree';
import { pred_execdir, pred_okdir, predicate_uses_exec } from './pred';
import { set_follow_state } from './parser';

const debugassoc: { name: Bytes; val: number; docstring: Bytes }[] = [
	{ name: 'exec', val: DebugExec, docstring: 'Show diagnostic information relating to -exec, -execdir, -ok and -okdir' },
	{ name: 'opt', val: DebugExpressionTree | DebugTreeOpt, docstring: 'Show diagnostic information relating to optimisation' },
	{ name: 'rates', val: DebugSuccessRates, docstring: 'Indicate how often each predicate succeeded' },
	{ name: 'search', val: DebugSearch, docstring: 'Navigate the directory tree verbosely' },
	{ name: 'stat', val: DebugStat, docstring: 'Trace calls to stat(2) and lstat(2)' },
	{ name: 'time', val: DebugTime, docstring: 'Show diagnostic information relating to time-of-day and timestamp comparisons' },
	{ name: 'tree', val: DebugExpressionTree, docstring: 'Display the expression tree' },
	{ name: 'all', val: DebugAll, docstring: 'Set all of the debug flags (but help)' },
	{ name: 'help', val: DebugHelp, docstring: 'Explain the various -D options' },
];

// Add a primary of predicate type PRED_FUNC (described by ENTRY) to the
// predicate input list, after an implicit -a when needed.
export function insert_primary_withpred(f: Find, entry: ParserTable, pred_func: PredFunc, arg: Bytes | null): Predicate {
	const new_pred = get_new_pred_chk_op(f, entry, arg);
	new_pred.pred_func = pred_func;
	new_pred.p_name = entry.parser_name;
	new_pred.args.str = undefined;
	new_pred.p_type = PRIMARY_TYPE;
	new_pred.p_prec = NO_PREC;
	return new_pred;
}

export function insert_primary(f: Find, entry: ParserTable, arg: Bytes | null): Predicate {
	return insert_primary_withpred(f, entry, entry.pred_func!, arg);
}

export function insert_primary_noarg(f: Find, entry: ParserTable): Predicate {
	return insert_primary(f, entry, null);
}

async function show_valid_debug_options(f: Find, full: boolean): Promise<void> {
	let s = 'Valid arguments for -D:\n';
	if (full) {
		for (const d of debugassoc) s += d.name.padEnd(10) + ' ' + d.docstring + '\n';
	} else {
		s += debugassoc.map(d => d.name).join(', ');
	}
	await f.proc.stdout.put(s);
}

export async function usage(f: Find, status: number): Promise<never> {
	const program_name = f.proc.programName;
	if (status !== 0) {
		await f.proc.stdout.flush();
		await f.proc.stderr.put("Try '" + program_name + " --help' for more information.\n");
		throw new Exit(status);
	}
	await f.proc.stdout.put('Usage: ' + program_name + ' [-H] [-L] [-P] [-Olevel] [-D debugopts] [path...] [expression]\n'
		+ '\nDefault path is the current directory; default expression is -print.\n'
		+ 'Expression may consist of: operators, options, tests, and actions.\n'
		+ '\nOperators (decreasing precedence; -and is implicit where no others are given):\n'
		+ '      ( EXPR )   ! EXPR   -not EXPR   EXPR1 -a EXPR2   EXPR1 -and EXPR2\n'
		+ '      EXPR1 -o EXPR2   EXPR1 -or EXPR2   EXPR1 , EXPR2\n'
		+ '\nPositional options (always true):\n'
		+ '      -daystart -follow -nowarn -regextype -warn\n'
		+ '\nNormal options (always true, specified before other expressions):\n'
		+ '      -depth -files0-from FILE -maxdepth LEVELS -mindepth LEVELS\n'
		+ '      -mount -noleaf -xdev -ignore_readdir_race -noignore_readdir_race\n'
		+ '\nTests (N can be +N or -N or N):\n'
		+ '      -amin N -anewer FILE -atime N -cmin N -cnewer FILE -context CONTEXT\n'
		+ '      -ctime N -empty -false -fstype TYPE -gid N -group NAME -ilname PATTERN\n'
		+ '      -iname PATTERN -inum N -iwholename PATTERN -iregex PATTERN\n'
		+ '      -links N -lname PATTERN -mmin N -mtime N -name PATTERN -newer FILE\n'
		+ '      -nouser -nogroup -path PATTERN -perm [-/]MODE -regex PATTERN\n'
		+ '      -readable -writable -executable\n'
		+ '      -wholename PATTERN -size N[bcwkMG] -true -type [bcdpflsD] -uid N\n'
		+ '      -used N -user NAME -xtype [bcdpfls]\n'
		+ '\nActions:\n'
		+ '      -delete -print0 -printf FORMAT -fprintf FILE FORMAT -print \n'
		+ '      -fprint0 FILE -fprint FILE -ls -fls FILE -prune -quit\n'
		+ '      -exec COMMAND ; -exec COMMAND {} + -ok COMMAND ;\n'
		+ '      -execdir COMMAND ; -execdir COMMAND {} + -okdir COMMAND ;\n'
		+ '\nOther common options:\n'
		+ '      --help                   display this help and exit\n'
		+ '      --version                output version information and exit\n\n');
	await show_valid_debug_options(f, false);
	await f.proc.stdout.put("\nUse '-D help' for a description of the options, or see find(1)\n\n");
	await explain_how_to_report_bugs(f, program_name);
	throw new Exit(status);
}

export async function explain_how_to_report_bugs(f: Find, program_name: Bytes): Promise<void> {
	await f.proc.stdout.put('Please see also the documentation at https://www.gnu.org/software/findutils/.\n'
		+ 'You can report (and track progress on fixing) bugs in the "' + program_name + '"\n'
		+ 'program via the GNU findutils bug-reporting page at\n'
		+ 'https://savannah.gnu.org/bugs/?group=findutils or, if\n'
		+ 'you have no web access, by sending email to <bug-findutils@gnu.org>.\n');
}

// Get the stat information for a file, if it is not already known.
// Returns 0 on success. NAME is a System path.
export async function get_statinfo(f: Find, pathname: Bytes, name: Bytes, p: Stat, shown?: Bytes): Promise<number> {
	const { state, options } = f;
	if (!state.have_stat) {
		set_stat_placeholders(p);
		try {
			Object.assign(p, await options.xstat(f, name, shown));
			if (p.mode === 0) {
				await error(f.proc, 0, 0, 'WARNING: file ' + quotearg(shown ?? name, options.err_quoting_style) + ' appears to have mode 0000');
				state.exit_status = 1;
			}
		} catch (e) {
			if (e instanceof Exit) throw e;
			const code = errnoOf(e);
			if (!options.ignore_readdir_race || code !== 'ENOENT') await nonfatal_target_file_error(f, code, pathname);
			return -1;
		}
	}
	state.have_stat = true;
	state.have_type = true;
	state.type = p.mode;
	return 0;
}

// Get the stat/type/inode information for a file, if it is not already
// known. Returns 0 on success (or if we did nothing).
async function get_info(f: Find, pathname: Bytes, p: Stat, pred_ptr: Predicate): Promise<number> {
	const { state } = f;
	let todo = false;
	if (pred_ptr.need_stat && !state.have_stat) todo = true;
	else if (pred_ptr.need_type && !state.have_type) todo = true;
	else if (pred_ptr.need_inum) {
		if (!p.ino) todo = true;
		// Do not trust d_ino for subdirectories, which may be mount points.
		else if (!state.have_type || S_ISDIR(p.mode)) todo = true;
	}
	if (todo) {
		if (await get_statinfo(f, pathname, state.rel_sys, p, state.rel_pathname) !== 0) return -1;
	}
	return 0;
}

async function do_exec(f: Find, p: Predicate): Promise<void> {
	const execp = p.args.exec_vec!;
	await bc_do_exec(f.proc, execp.ctl, execp.state);
	if (execp.wd_for_exec !== f.initial_wd) execp.wd_for_exec = null;
}

// Run any -execdir or -okdir ... {} + with arguments still waiting.
async function do_complete_pending_execdirs(f: Find, p: Predicate | null): Promise<void> {
	if (p === null) return;
	await do_complete_pending_execdirs(f, p.pred_left);
	// Only the dir-local ones: -exec ... {} + completes at exit.
	if (p.pred_func === pred_okdir || p.pred_func === pred_execdir) {
		if (p.args.exec_vec!.multiple && p.args.exec_vec!.state.todo) await do_exec(f, p);
	}
	await do_complete_pending_execdirs(f, p.pred_right);
}

export async function complete_pending_execdirs(f: Find): Promise<void> {
	if (f.state.execdirs_outstanding) {
		await do_complete_pending_execdirs(f, get_eval_tree(f));
		f.state.execdirs_outstanding = false;
	}
}

// Run every -exec ... {} + with arguments still waiting.
export async function complete_pending_execs(f: Find, p: Predicate | null): Promise<void> {
	if (p === null) return;
	await complete_pending_execs(f, p.pred_left);
	if (predicate_uses_exec(p) && p.args.exec_vec!.multiple) {
		const execp = p.args.exec_vec!;
		if (execp.state.todo) await bc_do_exec(f.proc, execp.ctl, execp.state);
	}
	await complete_pending_execs(f, p.pred_right);
}

async function traverse_tree(f: Find, tree: Predicate, callback: (f: Find, p: Predicate) => Promise<void>): Promise<void> {
	if (tree.pred_left) await traverse_tree(f, tree.pred_left, callback);
	await callback(f, tree);
	if (tree.pred_right) await traverse_tree(f, tree.pred_right, callback);
}

// Complete any outstanding commands. Flush and close any open files.
export async function cleanup(f: Find): Promise<void> {
	const eval_tree = get_eval_tree(f);
	if (eval_tree) {
		await traverse_tree(f, eval_tree, complete_pending_execs);
		await complete_pending_execdirs(f);
	}
	// sharefile_destroy: fclose every output file.
	await close_shared_files(f);
	if (!await f.proc.stdout.flush()) await nonfatal_nontarget_file_error(f, f.proc.stdout.error!, 'standard output');
}

export async function close_shared_files(f: Find): Promise<void> {
	const files = f.shared_files.splice(0);
	for (const file of files) {
		const ok = await file.stream.flush();
		let err = ok ? null : file.stream.error;
		try { await file.close(); } catch (e) { err ??= errnoOf(e); }
		if (err) await fatal_nontarget_file_error(f, err, file.name);
	}
}

// Our original stat() call failed. Perhaps we can't follow a symbolic
// link. If that might be the problem, lstat() the link.
async function fallback_stat(f: Find, name: Bytes, e: unknown): Promise<Stat> {
	const code = errnoOf(e);
	if (code === 'ENOENT' || code === 'ENOTDIR') {
		if (f.options.debug_options & DebugStat)
			await f.proc.stderr.put('fallback_stat(): stat(' + name + ') failed; falling back on lstat()\n');
		return f.sys.lstat(name);
	}
	throw e;
}

// -H: follow command-line arguments only.
export async function optionh_stat(f: Find, name: Bytes): Promise<Stat> {
	if (f.state.curdepth === 0) {
		try { return await f.sys.stat(name); } catch (e) { return fallback_stat(f, name, e); }
	}
	return f.sys.lstat(name);
}

// -L: examine what the symbolic link points to.
export async function optionl_stat(f: Find, name: Bytes): Promise<Stat> {
	try { return await f.sys.stat(name); } catch (e) { return fallback_stat(f, name, e); }
}

// -P (the default): examine the symbolic link itself.
export async function optionp_stat(f: Find, name: Bytes): Promise<Stat> {
	return f.sys.lstat(name);
}

export async function debug_stat(f: Find, file: Bytes, shown?: Bytes): Promise<Stat> {
	await f.proc.stderr.put('debug_stat (' + (shown ?? file) + ')\n');
	switch (f.options.symlink_handling) {
	case SYMLINK_ALWAYS_DEREF: return optionl_stat(f, file);
	case SYMLINK_DEREF_ARGSONLY: return optionh_stat(f, file);
	default: return optionp_stat(f, file);
	}
}

export function following_links(f: Find): boolean {
	switch (f.options.symlink_handling) {
	case SYMLINK_ALWAYS_DEREF: return true;
	case SYMLINK_DEREF_ARGSONLY: return f.state.curdepth === 0;
	default: return false;
	}
}

// Take a "mode" indicator and fill in the fields of 'state'. MODE is a
// one-element box for the C mode_t *.
export async function digest_mode(f: Find, mode: { v: number }, pathname: Bytes, name: Bytes, pstat: Stat, leaf: boolean): Promise<boolean> {
	const { state } = f;
	if (mode.v) {
		if (S_ISLNK(mode.v) && following_links(f)) {
			// mode is wrong because we should have followed the symlink.
			if (await get_statinfo(f, pathname, name, pstat) !== 0) return false;
			mode.v = state.type = pstat.mode;
			state.have_type = true;
		} else {
			state.have_type = true;
			pstat.mode = state.type = mode.v;
		}
	} else if (leaf) {
		state.have_stat = false;
		state.have_type = false;
		state.type = 0;
	} else {
		if (await get_statinfo(f, pathname, name, pstat) !== 0) return false;
		// With -L, st_mode is the mode of the link target.
		state.type = mode.v = pstat.mode;
		state.have_type = true;
	}
	return true;
}

// True when no predicate in PRED has no_default_print.
export function default_prints(pred: Predicate | null): boolean {
	while (pred !== null) {
		if (pred.no_default_print) return false;
		pred = pred.pred_next;
	}
	return true;
}

export function looks_like_expression(arg: Bytes, leading: boolean): boolean {
	switch (arg[0]) {
	case '-':
		// Just "-" is a filename.
		return arg.length > 1;
	case ')':
	case ',':
		// )x and ,z are not expressions; a leading ) or , is not either.
		if (arg.length > 1) return false;
		return !leading;
	case '!':
	case '(':
		// ( and ! are part of an expression, but (2 and !foo are filenames.
		return arg.length === 1;
	default:
		return false;
	}
}

async function process_debug_options(f: Find, arg: Bytes): Promise<void> {
	let empty = true;
	for (const p of arg.split(',')) {
		if (!p) continue;
		empty = false;
		const d = debugassoc.find(d => d.name === p);
		if (d) f.options.debug_options |= d.val;
		else await error(f.proc, 0, 0, 'Ignoring unrecognised debug flag ' + quotearg(arg, f.options.err_quoting_style));
	}
	if (empty) {
		await error(f.proc, 0, 0, 'Empty argument to the -D option.');
		await usage(f, 1);
	} else if (f.options.debug_options & DebugHelp) {
		await show_valid_debug_options(f, true);
		throw new Exit(0);
	}
}

async function process_optimisation_option(f: Find, arg: Bytes): Promise<void> {
	if (arg.length === 0) {
		await error(f.proc, 1, 0, 'The -O option must be immediately followed by a decimal integer');
	} else if (!(arg[0] >= '0' && arg[0] <= '9')) {
		await error(f.proc, 1, 0, 'Please specify a decimal number immediately after -O');
	} else {
		const m = /^[0-9]+/.exec(arg)!;
		if (m[0].length !== arg.length) {
			// unwanted trailing characters.
			await error(f.proc, 1, 0, 'Invalid optimisation level ' + arg);
		}
		const value = BigInt(m[0]);
		if (value > 18446744073709551615n) await error(f.proc, 1, 'ERANGE', 'Invalid optimisation level ' + arg);
		else if (value > 65535n) {
			await error(f.proc, 1, 0, 'Optimisation level ' + value + ' is too high.  '
				+ 'If you want to find files very quickly, consider using GNU locate.');
		} else f.options.optimisation_level = Number(value);
	}
}

// Check for -P, -H or -L options, and -D and -O. ARGV[0] is the program
// name, as in C; return the index of the first other argument.
export async function process_leading_options(f: Find, argv: Bytes[]): Promise<number> {
	const argc = argv.length;
	let i: number, end_of_leading_options = 1;
	for (i = 1; (end_of_leading_options = i) < argc; ++i) {
		const a = argv[i];
		if (a === '-H') set_follow_state(f, SYMLINK_DEREF_ARGSONLY);
		else if (a === '-L') set_follow_state(f, SYMLINK_ALWAYS_DEREF);
		else if (a === '-P') set_follow_state(f, SYMLINK_NEVER_DEREF);
		else if (a === '--') {
			// -- signifies the end of options.
			end_of_leading_options = i + 1;
			break;
		} else if (a === '-D') {
			if (argc <= i + 1) {
				await error(f.proc, 0, 0, 'Missing argument after the -D option.');
				await usage(f, 1);
			}
			await process_debug_options(f, argv[i + 1]);
			++i;
		} else if (a.startsWith('-O')) {
			await process_optimisation_option(f, a.slice(2));
		} else {
			// A path name or a predicate.
			end_of_leading_options = i;
			break;
		}
	}
	return end_of_leading_options;
}

export async function set_option_defaults(f: Find, p: Options): Promise<void> {
	p.posixly_correct = f.sys.env.POSIXLY_CORRECT !== undefined;
	p.open_nofollow_available = true;
	p.regex_options = 0;
	p.warnings = await f.sys.isatty(0);
	p.literal_control_chars = false;
	if (p.posixly_correct) p.warnings = false;
	p.do_dir_first = true;
	p.explicit_depth = false;
	p.maxdepth = p.mindepth = -1;
	p.start_time = f.sys.now();
	p.cur_day_start = { sec: p.start_time.sec - DAYSECS, nsec: p.start_time.nsec };
	p.full_days = false;
	p.stay_on_filesystem = false;
	p.ignore_readdir_race = false;
	p.output_block_size = p.posixly_correct ? 512 : 1024;
	p.debug_options = 0;
	p.optimisation_level = 1;
	if (f.sys.env.FIND_BLOCK_SIZE !== undefined) {
		await error(f.proc, 1, 0, 'The environment variable FIND_BLOCK_SIZE is not supported, '
			+ 'the only thing that affects the block size is the POSIXLY_CORRECT environment variable');
	}
	// LEAF_OPTIMISATION is enabled.
	p.no_leaf_check = false;
	set_follow_state(f, SYMLINK_NEVER_DEREF);
	p.err_quoting_style = QuotingStyle.locale;
	p.files0_from = null;
	p.ok_prompt_stdin = false;
}

export async function apply_predicate(f: Find, pathname: Bytes, stat_buf: Stat, p: Predicate): Promise<boolean> {
	++p.perf.visits;
	if (p.need_stat || p.need_type || p.need_inum) {
		// We may need a stat here.
		if (await get_info(f, pathname, stat_buf, p) !== 0) return false;
	}
	if (await p.pred_func!(f, pathname, stat_buf, p)) {
		++p.perf.successes;
		return true;
	}
	return false;
}

export function is_exec_in_local_dir(pred_func: PredFunc | null): boolean {
	return pred_execdir === pred_func || pred_okdir === pred_func;
}

export function safely_quote_err_filename(f: Find, arg: Bytes): Bytes {
	return quotearg(arg, f.options.err_quoting_style);
}

async function report_file_err(f: Find, exitval: number, errno_value: string | 0, is_target_file: boolean, name: Bytes): Promise<void> {
	if (!is_target_file || !f.state.already_issued_stat_error_msg) {
		f.state.exit_status = 1;
		await error(f.proc, exitval, errno_value, safely_quote_err_filename(f, name));
	}
	if (is_target_file) f.state.already_issued_stat_error_msg = true;
}

export const nonfatal_target_file_error = (f: Find, e: string | 0, name: Bytes) => report_file_err(f, 0, e, true, name);
export async function fatal_target_file_error(f: Find, e: string | 0, name: Bytes): Promise<never> {
	await report_file_err(f, 1, e, true, name);
	throw new Exit(1);
}
export const nonfatal_nontarget_file_error = (f: Find, e: string | 0, name: Bytes) => report_file_err(f, 0, e, false, name);
export async function fatal_nontarget_file_error(f: Find, e: string | 0, name: Bytes): Promise<never> {
	// Always issue the message when exiting, even if it is a duplicate.
	f.state.already_issued_stat_error_msg = false;
	await report_file_err(f, 1, e, false, name);
	throw new Exit(1);
}


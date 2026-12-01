// GNU findutils 4.10.0, find/ftsfind.c: main and the walk over each start
// point. The program name is always "find"; ARGV excludes it.
// Copyright (C) 1990-2024 Free Software Foundation, Inc.
// GPL-3.0-or-later; see COPYING in this directory.
import { type Bytes, type Stat, type System, type Input, errnoOf, S_ISDIR, S_ISLNK } from './system';
import { error, Exit, quotearg, Stream, closeStdout } from './lib';
import { createListState } from './listfile';
import { makeTimeZone } from './parse-datetime';
import { type Find, type Options, type State, copyStat, DebugSearch, DebugStat, DebugTime, SYMLINK_ALWAYS_DEREF, SYMLINK_DEREF_ARGSONLY } from './defs';
import {
	FTS, type FTSENT, emptyStat, FTS_COMFOLLOW, FTS_LOGICAL, FTS_PHYSICAL, FTS_NOSTAT, FTS_TIGHT_CYCLE_CHECK, FTS_CWDFD,
	FTS_VERBATIM, FTS_XDEV, FTS_D, FTS_DC, FTS_DEFAULT, FTS_DNR, FTS_DOT, FTS_DP, FTS_ERR, FTS_F, FTS_INIT, FTS_NS,
	FTS_NSOK, FTS_SL, FTS_SLNONE, FTS_W, FTS_SKIP, FTS_AGAIN,
} from './fts';
import {
	set_option_defaults, process_leading_options, apply_predicate, nonfatal_target_file_error, safely_quote_err_filename,
	digest_mode, complete_pending_execdirs, looks_like_expression, cleanup, close_shared_files, debug_stat,
} from './util';
import { build_expression_tree, get_eval_tree } from './tree';
import { show_success_rates } from './pred';
import { ctime } from './parser';

const ftsoptions0 = FTS_NOSTAT | FTS_TIGHT_CYCLE_CHECK | FTS_CWDFD | FTS_VERBATIM;

const infoNames: Record<number, Bytes> = {
	[FTS_D]: 'FTS_D', [FTS_DC]: 'FTS_DC', [FTS_DEFAULT]: 'FTS_DEFAULT', [FTS_DNR]: 'FTS_DNR', [FTS_DOT]: 'FTS_DOT',
	[FTS_DP]: 'FTS_DP', [FTS_ERR]: 'FTS_ERR', [FTS_F]: 'FTS_F', [FTS_INIT]: 'FTS_INIT', [FTS_NS]: 'FTS_NS',
	[FTS_NSOK]: 'FTS_NSOK', [FTS_SL]: 'FTS_SL', [FTS_SLNONE]: 'FTS_SLNONE', [FTS_W]: 'FTS_W',
};
const get_fts_info_name = (info: number) => infoNames[info] ?? '[' + info + ']';

// Read a line of stdin (yesno for -ok); null at end of file.
export async function getline(f: Find): Promise<Bytes | null> {
	for (;;) {
		const nl = f.stdin_buf.indexOf('\n');
		if (nl >= 0) {
			const line = f.stdin_buf.slice(0, nl);
			f.stdin_buf = f.stdin_buf.slice(nl + 1);
			return line;
		}
		if (f.stdin_eof) {
			if (!f.stdin_buf) return null;
			const line = f.stdin_buf;
			f.stdin_buf = '';
			return line;
		}
		const chunk = await f.sys.stdin.read(4096);
		if (!chunk) f.stdin_eof = true;
		else f.stdin_buf += chunk;
	}
}

async function visit(f: Find, p: FTS, ent: FTSENT, pstat: Stat): Promise<void> {
	const { state } = f;
	state.have_stat = ent.fts_info !== FTS_NS && ent.fts_info !== FTS_NSOK;
	state.rel_pathname = ent.fts_accpath;
	state.rel_sys = ent.sys;
	// Apply the predicates to this path.
	await apply_predicate(f, ent.fts_path, pstat, get_eval_tree(f)!);
	// Deal with any side effects of applying the predicates.
	if (state.stop_at_current_level) p.fts_set(ent, FTS_SKIP);
}

// A file system loop: a -L link to an ancestor (harmless), or a real
// cycle, which POSIX requires us to diagnose.
async function issue_loop_warning(f: Find, ent: FTSENT): Promise<void> {
	if (S_ISLNK(ent.fts_statp.mode)) {
		await error(f.proc, 0, 0, 'Symbolic link ' + safely_quote_err_filename(f, ent.fts_path)
			+ ' is part of a loop in the directory hierarchy; we have already visited the directory to which it points.');
	} else {
		await error(f.proc, 0, 0, 'File system loop detected; ' + safely_quote_err_filename(f, ent.fts_path)
			+ ' is part of the same file system loop as ' + quotearg(ent.fts_cycle!.fts_path.slice(0, ent.fts_cycle!.fts_pathlen), f.options.err_quoting_style) + '.');
	}
}

// True if NAME is part of a symbolic link loop.
async function symlink_loop(f: Find, name: Bytes): Promise<boolean> {
	try {
		await f.options.xstat(f, name);
		return false;
	} catch (e) {
		if (e instanceof Exit) throw e;
		return errnoOf(e) === 'ELOOP';
	}
}

async function consider_visiting(f: Find, p: FTS, ent: FTSENT): Promise<void> {
	const { state, options } = f;
	const q = (s: Bytes) => quotearg(s, options.err_quoting_style);
	if (options.debug_options & DebugSearch) {
		await f.proc.stderr.put('consider_visiting (early): ' + q(ent.fts_path) + ': fts_info=' + get_fts_info_name(ent.fts_info).padEnd(6)
			+ ', fts_level=' + String(ent.fts_level).padStart(2) + ', prev_depth=' + (f.prev_depth === -2147483648 ? '-2147483648' : f.prev_depth)
			+ ' fts_path=' + q(ent.fts_path) + ', fts_accpath=' + q(ent.fts_accpath) + '\n');
	}
	f.prev_depth = ent.fts_level;
	let statbuf: Stat = emptyStat();
	statbuf.ino = ent.fts_statp.ino;
	let mode: number;

	// Cope with various error conditions.
	if (ent.fts_info === FTS_ERR) {
		await nonfatal_target_file_error(f, ent.fts_errno, ent.fts_path);
		return;
	}
	if (ent.fts_info === FTS_DNR) {
		await nonfatal_target_file_error(f, ent.fts_errno, ent.fts_path);
		// Without -depth, return; with it the directory is still processed.
		if (options.do_dir_first) return;
	} else if (ent.fts_info === FTS_DC) {
		await issue_loop_warning(f, ent);
		state.exit_status = 1;
		return;
	} else if (ent.fts_info === FTS_SLNONE) {
		// A broken link, unless part of a symbolic link loop.
		if (await symlink_loop(f, ent.sys)) {
			await nonfatal_target_file_error(f, 'ELOOP', ent.fts_path);
			return;
		}
	} else if (ent.fts_info === FTS_NS) {
		if (ent.fts_level === 0) {
			// e.g., nonexistent starting point
			await nonfatal_target_file_error(f, ent.fts_errno, ent.fts_path);
			return;
		}
		// Savannah bug #19605: diagnose a symbolic link loop.
		if (await symlink_loop(f, ent.sys)) {
			await nonfatal_target_file_error(f, 'ELOOP', ent.fts_path);
			return;
		}
		// Continue: the name without stat information still gets
		// processed, so a directory's contents are not silently lost.
		await nonfatal_target_file_error(f, ent.fts_errno, ent.fts_path);
	}

	// Cope with the usual cases.
	if (ent.fts_info === FTS_NSOK || ent.fts_info === FTS_NS) {
		mode = state.type;
	} else {
		state.have_stat = true;
		state.have_type = true;
		statbuf = copyStat(ent.fts_statp);
		state.type = mode = statbuf.mode;
		if (mode === 0) {
			// Savannah bug #16378.
			await error(f.proc, 0, 0, 'WARNING: file ' + q(ent.fts_path) + ' appears to have mode 0000');
		}
	}

	// Set curdepth first: digest_mode may call following_links().
	state.curdepth = ent.fts_level;
	if (mode) {
		const m = { v: mode };
		// The C code stats fts_name relative to the directory descriptor.
		const name = ent.fts_level === 0 ? ent.fts_name : ent.sys;
		if (!await digest_mode(f, m, ent.fts_path, name, statbuf, false)) return;
		mode = m.v;
	}

	// examine this item.
	let ignore = false;
	const isdir = S_ISDIR(mode) || ent.fts_info === FTS_D || ent.fts_info === FTS_DP || ent.fts_info === FTS_DC;
	if (isdir && ent.fts_info === FTS_NSOK) {
		// A directory fts did not stat: stat it so its children are read.
		p.fts_set(ent, FTS_AGAIN);
		return;
	}
	if (options.maxdepth >= 0 && ent.fts_level >= options.maxdepth) {
		p.fts_set(ent, FTS_SKIP); // descend no further
		if (ent.fts_level > options.maxdepth) ignore = true; // don't even look at this one
	}
	if (ent.fts_info === FTS_D && !options.do_dir_first) ignore = true; // pre-order visit, but -depth
	else if (ent.fts_info === FTS_DP && options.do_dir_first) ignore = true; // post-order visit, no -depth
	else if (ent.fts_level < options.mindepth) ignore = true;

	if (options.debug_options & DebugSearch) {
		await f.proc.stderr.put('consider_visiting (late): ' + q(ent.fts_path) + ': fts_info=' + get_fts_info_name(ent.fts_info).padEnd(6)
			+ ', isdir=' + (isdir ? 1 : 0) + ' ignore=' + (ignore ? 1 : 0) + ' have_stat=' + (state.have_stat ? 1 : 0)
			+ ' have_type=' + (state.have_type ? 1 : 0) + ' \n');
	}
	if (!ignore) await visit(f, p, ent, statbuf);
	// we're leaving a directory.
	if (ent.fts_info === FTS_DP) state.stop_at_current_level = false;
}

async function find(f: Find, arg: Bytes): Promise<boolean> {
	const { state, options } = f;
	state.starting_path_length = arg.length;
	let ftsoptions = f.ftsoptions;
	switch (options.symlink_handling) {
	case SYMLINK_ALWAYS_DEREF: ftsoptions |= FTS_COMFOLLOW | FTS_LOGICAL; break;
	case SYMLINK_DEREF_ARGSONLY: ftsoptions |= FTS_COMFOLLOW | FTS_PHYSICAL; break;
	default: ftsoptions |= FTS_PHYSICAL;
	}
	if (options.stay_on_filesystem) ftsoptions |= FTS_XDEV;
	// ftsfind.c accumulates these flags across start points.
	f.ftsoptions = ftsoptions;
	const p = await FTS.open(f.sys, [arg], ftsoptions);
	let level = -2147483648;
	let ent: FTSENT | null;
	while ((ent = await p.fts_read()) !== null) {
		// Killed, or the reader of our output went away (SIGPIPE in C).
		if (f.sys.aborted()) throw new Exit(1);
		// Changing level: run any outstanding -execdir ... {} +.
		if (state.execdirs_outstanding && ent.fts_level !== level) await complete_pending_execdirs(f);
		level = ent.fts_level;
		state.already_issued_stat_error_msg = false;
		state.have_stat = false;
		state.have_type = !!ent.fts_statp.mode;
		state.type = state.have_type ? ent.fts_statp.mode : 0;
		await consider_visiting(f, p, ent);
	}
	return true;
}

// argv_iter over -files0-from input: NUL-terminated names.
class Files0 {
	private buf = '';
	private eof = false;
	n = 0;
	private input: { read(n: number): Promise<Bytes> };
	constructor(input: { read(n: number): Promise<Bytes> }) {
		this.input = input;
	}
	async next(): Promise<Bytes | null> {
		for (;;) {
			const nul = this.buf.indexOf('\0');
			if (nul >= 0) {
				const name = this.buf.slice(0, nul);
				this.buf = this.buf.slice(nul + 1);
				this.n++;
				return name;
			}
			if (this.eof) {
				if (!this.buf) return null;
				const name = this.buf;
				this.buf = '';
				this.n++;
				return name;
			}
			const chunk = await this.input.read(65536);
			if (!chunk) this.eof = true;
			else this.buf += chunk;
		}
	}
}

async function process_all_startpoints(f: Find, argv: Bytes[]): Promise<boolean> {
	const { options, state } = f;
	// Did the user pass starting points on the command line?
	const argv_starting_points = 0 < argv.length && !looks_like_expression(argv[0], true);
	let files0: Files0 | null = null;
	let files0_filename_quoted = '';
	let opened: Input | null = null;
	if (options.files0_from !== null) {
		// -files0-from does not combine with start points on the command line.
		if (argv_starting_points) {
			await error(f.proc, 0, 0, 'extra operand ' + safely_quote_err_filename(f, argv[0]));
			await error(f.proc, 1, 0, 'file operands cannot be combined with -files0-from');
		}
		if (options.files0_from === '-') {
			// Reading names from stdin would mix with -ok confirmations.
			if (options.ok_prompt_stdin)
				await error(f.proc, 1, 0, 'option -files0-from reading from standard input cannot be combined with -ok, -okdir');
			files0_filename_quoted = safely_quote_err_filename(f, '(standard input)');
			files0 = new Files0(f.sys.stdin);
		} else {
			files0_filename_quoted = safely_quote_err_filename(f, options.files0_from);
			try {
				opened = await f.sys.openRead(options.files0_from);
			} catch (e) {
				if (e instanceof Exit) throw e;
				await error(f.proc, 1, errnoOf(e), 'cannot open ' + files0_filename_quoted + ' for reading');
			}
			files0 = new Files0(opened!);
		}
	} else if (!argv_starting_points) {
		// No starting points: process ".".
		return find(f, '.');
	}
	let ok = true;
	let ai = 0;
	for (;;) {
		let file_name: Bytes | null;
		if (files0) {
			try {
				file_name = await files0.next();
			} catch (e) {
				if (e instanceof Exit) throw e;
				await error(f.proc, 0, errnoOf(e), files0_filename_quoted + ': read error');
				state.exit_status = 1;
				ok = false;
				break;
			}
		} else file_name = ai < argv.length ? argv[ai++] : null;
		if (file_name === null) break;
		// Report and skip empty file names: fts fails on them.
		if (!file_name) {
			if (options.files0_from === null) await error(f.proc, 0, 'ENOENT', safely_quote_err_filename(f, file_name));
			else await error(f.proc, 0, 0, files0_filename_quoted + ':' + files0!.n + ': invalid zero-length file name');
			state.exit_status = 1;
			ok = false;
			continue;
		}
		// The first expression ends the start points on the command line.
		if (options.files0_from === null && looks_like_expression(file_name, true)) break;
		state.starting_path_length = file_name.length;
		if (!await find(f, file_name)) {
			ok = false;
			break;
		}
	}
	if (opened) {
		try { await opened.close(); } catch { if (ok) await error(f.proc, 1, 0, 'error reading ' + files0_filename_quoted); }
	}
	return ok;
}

function newOptions(): Options {
	return {} as Options;
}
function newState(): State {
	return {
		curdepth: 0, have_stat: false, have_type: false, type: 0, rel_pathname: '', rel_sys: '', starting_path_length: 0,
		stop_at_current_level: false, exit_status: 0, execdirs_outstanding: false, already_issued_stat_error_msg: false,
	};
}

export async function main(args: Bytes[], sys: System): Promise<number> {
	const argv = ['find', ...args];
	const proc = {
		programName: 'find',
		stdout: new Stream(sys.stdout, await sys.isatty(1) ? 'line' : 'full'),
		stderr: new Stream(sys.stderr, 'none'),
	};
	const f: Find = {
		sys, proc, options: newOptions(), state: newState(), tz: makeTimeZone(sys.env.TZ),
		predicates: null, eval_tree: null, last_pred: null, start_points: [], num_start_points: 0,
		first_nonoption_arg: null, fnmatch_checked: false, ftsoptions: ftsoptions0, prev_depth: -2147483648,
		shared_files: [], fstype_cache: null, list_state: createListState(proc), modes: [],
		stdin_buf: '', stdin_eof: false, initial_wd: sys.cwd,
	};
	let status: number;
	try {
		await set_option_defaults(f, f.options);
		// -P, -H, -L, -D and -O.
		const end_of_leading_options = await process_leading_options(f, argv);
		if (f.options.debug_options & DebugStat) f.options.xstat = debug_stat;
		if (f.options.debug_options & DebugTime) await proc.stderr.put('cur_day_start = ' + ctime(f, f.options.cur_day_start.sec));
		const eval_tree = await build_expression_tree(f, argv, end_of_leading_options);
		// A false return means the working directory could not be restored,
		// so cleanup () (pending -execdir) would be unsafe.
		if (await process_all_startpoints(f, argv.slice(end_of_leading_options))) {
			// Run partly built -exec ... {} + command lines.
			await show_success_rates(f, eval_tree);
			await cleanup(f);
		}
		status = f.state.exit_status;
	} catch (e) {
		if (!(e instanceof Exit)) throw e;
		status = e.status;
	}
	// exit (): stdio flushes every open stream, then close_stdout runs.
	try { await close_shared_files(f); } catch (e) { if (!(e instanceof Exit)) throw e; status = e.status; }
	const closed = await closeStdout(proc);
	return closed ?? status;
}

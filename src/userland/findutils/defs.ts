// GNU findutils 4.10.0, find/defs.h and find/finddata.c: the types and the
// process state of find.
// Copyright (C) 1990-2024 Free Software Foundation, Inc.
// GPL-3.0-or-later; see COPYING in this directory.
//
// The C program keeps `options', `state' and the parser and tree statics in
// globals. Several finds can run at once in one JavaScript realm (a guest
// pipeline like `find | xargs find'), so each run gets a Find object that
// every function takes as its first argument instead.
import type { Bytes, Stat, System, Timespec } from './system';
import type { Proc, Stream, QuotingStyle } from './lib';
import type { BuildcmdControl, BuildcmdState } from './buildcmd';
import type { CompiledRegex } from './regex';
import type { ListState } from './listfile';
import type { ModeChange } from './modechange';
import type { TimeZone } from './parse-datetime';

export const DAYSECS = 86400;

export const COMP_GT = 0, COMP_LT = 1, COMP_EQ = 2;
export const PERM_AT_LEAST = 0, PERM_ANY = 1, PERM_EXACT = 2;
export const NO_TYPE = 0, PRIMARY_TYPE = 1, UNI_OP = 2, BI_OP = 3, OPEN_PAREN = 4, CLOSE_PAREN = 5;
export const NO_PREC = 0, COMMA_PREC = 1, OR_PREC = 2, AND_PREC = 3, NEGATE_PREC = 4, MAX_PREC = 5;
export const FTYPE_BLK = 0, FTYPE_CHR = 1, FTYPE_DIR = 2, FTYPE_REG = 3, FTYPE_LNK = 4, FTYPE_FIFO = 5,
	FTYPE_SOCK = 6, FTYPE_COUNT = 7;
export const XVAL_ATIME = 0, XVAL_BIRTHTIME = 1, XVAL_CTIME = 2, XVAL_MTIME = 3, XVAL_TIME = 4;
export const KIND_PLAIN = 0, KIND_STOP = 1, KIND_FORMAT = 2;
export const NeedsNothing = 0, NeedsInodeNumber = 1, NeedsType = 2, NeedsStatInfo = 3, NeedsLinkName = 4,
	NeedsAccessInfo = 5, NeedsSyncDiskHit = 6, NeedsEventualExec = 7, NeedsImmediateExec = 8,
	NeedsUserInteraction = 9, NeedsUnknown = 10, NumEvaluationCosts = 11;
export const SYMLINK_NEVER_DEREF = 0, SYMLINK_ALWAYS_DEREF = 1, SYMLINK_DEREF_ARGSONLY = 2;
export const ARG_OPTION = 0, ARG_NOOP = 1, ARG_POSITIONAL_OPTION = 2, ARG_TEST = 3, ARG_SPECIAL_PARSE = 4,
	ARG_PUNCTUATION = 5, ARG_ACTION = 6;
export const DebugNone = 0, DebugExpressionTree = 1 << 0, DebugStat = 1 << 1, DebugSearch = 1 << 2,
	DebugTreeOpt = 1 << 3, DebugHelp = 1 << 4, DebugExec = 1 << 5, DebugSuccessRates = 1 << 6, DebugTime = 1 << 7;
export const DebugAll = ~DebugNone & ~DebugHelp;

export type PredFunc = (f: Find, pathname: Bytes, stat_buf: Stat, pred_ptr: Predicate) => Promise<boolean>;
export type ParseFunc = (f: Find, entry: ParserTable, argv: Bytes[], arg_ptr: { i: number }) => Promise<boolean>;

export interface ParserTable {
	type: number;
	parser_name: Bytes;
	parser_func: ParseFunc | null;
	pred_func: PredFunc | null;
}

export interface LongVal { kind: number; l_val: bigint }
export interface SizeVal { kind: number; blocksize: number; size: bigint }
export interface TimeVal { xval: number; kind: number; ts: Timespec }
export interface PermVal { kind: number; val: [number, number] }
export interface SamefileId { ino: number; dev: number }

export interface Segment {
	segkind: number;
	format_char: [Bytes, Bytes];
	// Plain text, or the printf format ending in the conversion letter.
	text: Bytes;
	text_len: number;
}

export interface FormatVal {
	segment: Segment[];
	stream: Stream;
	filename: Bytes;
	dest_is_tty: boolean;
}

export interface ExecVal {
	multiple: boolean;
	ctl: BuildcmdControl;
	state: BuildcmdState;
	replace_vec: Bytes[];
	num_args: number;
	close_stdin: boolean;
	// The directory the command runs in (a System path), null until known.
	wd_for_exec: Bytes | null;
	last_child_status: { status?: number; signal?: number };
}

export interface PredArgs {
	str?: Bytes;
	regex?: CompiledRegex;
	exec_vec?: ExecVal;
	numinfo?: LongVal;
	size?: SizeVal;
	uid?: number;
	gid?: number;
	reftime?: TimeVal;
	perm?: PermVal;
	samefileid?: SamefileId;
	types?: boolean[];
	printf_vec?: FormatVal;
	scontext?: Bytes;
}

export interface Predicate {
	pred_func: PredFunc | null;
	p_name: Bytes | null;
	p_type: number;
	p_prec: number;
	side_effects: boolean;
	no_default_print: boolean;
	need_stat: boolean;
	need_type: boolean;
	need_inum: boolean;
	p_cost: number;
	// A C float: every assignment goes through Math.fround.
	est_success_rate: number;
	artificial: boolean;
	arg_text: Bytes | null;
	args: PredArgs;
	pred_next: Predicate | null;
	pred_left: Predicate | null;
	pred_right: Predicate | null;
	perf: { visits: number; successes: number };
	parser_entry: ParserTable | null;
}

export interface Options {
	do_dir_first: boolean;
	explicit_depth: boolean;
	maxdepth: number;
	mindepth: number;
	no_leaf_check: boolean;
	stay_on_filesystem: boolean;
	ignore_readdir_race: boolean;
	literal_control_chars: boolean;
	warnings: boolean;
	posixly_correct: boolean;
	start_time: Timespec;
	cur_day_start: Timespec;
	full_days: boolean;
	output_block_size: number;
	debug_options: number;
	symlink_handling: number;
	// Stat a System path; SHOWN is the name -D stat prints.
	xstat: (f: Find, name: Bytes, shown?: Bytes) => Promise<Stat>;
	open_nofollow_available: boolean;
	regex_options: number;
	optimisation_level: number;
	err_quoting_style: QuotingStyle;
	files0_from: Bytes | null;
	ok_prompt_stdin: boolean;
}

export interface State {
	curdepth: number;
	have_stat: boolean;
	have_type: boolean;
	type: number;
	// The C value of fts_accpath: what -D output and -execdir name use.
	rel_pathname: Bytes;
	// The same file as a System path, for every system call.
	rel_sys: Bytes;
	starting_path_length: number;
	stop_at_current_level: boolean;
	exit_status: number;
	execdirs_outstanding: boolean;
	already_issued_stat_error_msg: boolean;
}

export interface SharedFile { dev: number; ino: number; name: Bytes; stream: Stream; close(): Promise<void> }

export interface Find {
	sys: System;
	proc: Proc;
	options: Options;
	state: State;
	tz: TimeZone;
	// tree.c statics.
	predicates: Predicate | null;
	eval_tree: Predicate | null;
	last_pred: Predicate | null;
	start_points: Bytes[];
	num_start_points: number;
	// parser.c statics.
	first_nonoption_arg: Bytes | null;
	fnmatch_checked: boolean;
	// ftsfind.c statics.
	ftsoptions: number;
	prev_depth: number;
	// sharefile.c: output files by device and inode.
	shared_files: SharedFile[];
	// fstype.c cache.
	fstype_cache: { dev: number; type: Bytes } | null;
	list_state: ListState;
	// The mode changes -perm compiled, kept for the -D output.
	modes: ModeChange[][];
	// Buffered stdin for -ok prompts and -files0-from -.
	stdin_buf: Bytes;
	stdin_eof: boolean;
	// The process's initial working directory, a System path.
	initial_wd: Bytes;
}

// set_stat_placeholders: birth time unknown until a stat fills it in.
export function set_stat_placeholders(p: Stat): void {
	p.birthtime = null;
}

export function copyStat(s: Stat): Stat {
	return { ...s, atime: { ...s.atime }, mtime: { ...s.mtime }, ctime: { ...s.ctime }, birthtime: s.birthtime ? { ...s.birthtime } : null };
}

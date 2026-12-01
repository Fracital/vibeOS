// BusyBox 1.37.0, findutils/find.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 by Erik Andersen <andersen@codepoet.org>.
// Reworked by David Douthitt <n9ubh@callsign.net> and
// Matt Kraai <kraai@alumni.carnegiemellon.edu>.
// The build's .config enables FIND with FEATURE_FIND_PRINT0, _TYPE, _PATH,
// _NOT and _MAXDEPTH only; every other FEATURE_FIND_* (-exec, -prune,
// parentheses, -size, -mtime, -newer, -perm, -user, -delete, -depth,
// -xdev, -regex and the rest) and DESKTOP (-and, -or, -not, -wholename)
// are off, so those words reach "unrecognized". musl's fnmatch.h defines
// FNM_CASEFOLD under _GNU_SOURCE, so -iname and -ipath take the
// FNM_CASEFOLD branch, not strcpy_upcase.

import type { Stat } from '../runtime/libc.ts';
import { S_IFMT, S_IFDIR, S_IFBLK, S_IFCHR, S_IFIFO, S_IFREG, S_IFLNK, S_IFSOCK } from '../runtime/syscalls.ts';
import { stdout, fputs, putc, puts } from '../runtime/stdio.ts';
import { fnmatch, FNM_CASEFOLD } from '../runtime/fnmatch.ts';
import { getopt32 } from '../libbb/getopt32.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { bb_error_msg, bb_error_msg_and_die } from '../libbb/verror_msg.ts';
import { bb_msg_requires_arg, bb_msg_invalid_arg_to } from '../libbb/messages.ts';
import { index_in_strings } from '../libbb/compare_string_array.ts';
import { xatoi_positive } from '../libbb/xatonum.ts';
import {
	recursive_action, type recursive_state_t, FALSE, TRUE, SKIP,
	ACTION_RECURSE, ACTION_FOLLOWLINKS, ACTION_FOLLOWLINKS_L0, ACTION_DANGLING_OK,
} from '../libbb/recursive_action.ts';

const INT_MAX = 0x7fffffff;
const EXIT_FAILURE = 1;

type action_fp = (fileName: string, statbuf: Stat, ap: any) => number;

interface action {
	f: action_fp;
	invert: boolean;
}

interface action_name extends action { pattern: string; iname: boolean }
interface action_path extends action { pattern: string; ipath: boolean }
interface action_type extends action { type_mask: number }

// a group is NULL until its first action; appp ends with a NULL group
type action_group = (action | null)[];

interface globals {
	minmaxdepth: [number, number];
	actions: (action_group | null)[];
	need_print: number;
	exitstatus: number;
	recurse_flags: number;
}
let G: globals;

// Return values of ACTFs ('action functions') are a bit mask:
// bit 1=1: prune (use SKIP constant for setting it)
// bit 0=1: matched successfully (TRUE)

function exec_actions(appp: (action_group | null)[], fileName: string, statbuf: Stat): number {
	let cur_group: number;
	let cur_action: number;
	let rc = 0;
	let app: action_group | null | undefined;

	// "action group" is a set of actions ANDed together; groups are ORed
	// together. We simply evaluate each group until we find one in which
	// all actions succeed.

	// We invert TRUE bit (bit 0). Now 1 there means 'failure'. and bitwise
	// OR in "rc |= TRUE ^ ap->f()" will: (1) make SKIP (-prune) bit stick;
	// and (2) detect 'failure'. On return, bit is restored.

	cur_group = -1;
	while ((app = appp[++cur_group]) != null) {
		rc &= ~TRUE; // 'success' so far, clear TRUE bit
		cur_action = -1;
		for (;;) {
			const ap = app[++cur_action];
			if (!ap) // all actions in group were successful
				return rc ^ TRUE; // restore TRUE bit
			rc |= TRUE ^ ap.f(fileName, statbuf, ap);
			if (ap.invert) rc ^= TRUE;
			if (rc & TRUE) // current group failed, try next
				break;
		}
	}
	return rc ^ TRUE; // restore TRUE bit
}

function func_name(fileName: string, _statbuf: Stat, ap: action_name): number {
	let tmp = fileName.lastIndexOf('/') + 1; // bb_basename
	// GNU findutils: find DIR/ -name DIR prints "DIR/" (DIR// prints
	// "DIR//" etc). Need to strip trailing "/". Such names can come only
	// from top-level names, but we can't do this before recursive_action()
	// call, since then "find FILE/ -name FILE" would also work (on
	// non-directories), which is wrong.
	let trunc_slash = -1;

	if (tmp === fileName.length) {
		// "foo/bar/[//...]"
		while (tmp !== 0 && fileName[tmp - 1] === '/') tmp--;
		if (tmp === 0) {
			// entire fileName is "//..": convert "//..." to "/"
			// find / -maxdepth 1 -name /: prints /
			// find // -maxdepth 1 -name /: prints //
			// find / -maxdepth 1 -name //: prints nothing
			// find // -maxdepth 1 -name //: prints nothing
			if (tmp + 1 < fileName.length) trunc_slash = tmp + 1;
		} else {
			// no, it's "foo/bar/[//...]", go back to 'b'
			trunc_slash = tmp;
			while (tmp !== 0 && fileName[tmp - 1] !== '/') tmp--;
		}
	}

	// GNU find stopped using FNM_PERIOD somewhere between 4.1.20 and 4.4.0:
	// find -name '*foo' should match .foo too
	const s = trunc_slash >= 0 ? fileName.slice(tmp, trunc_slash) : fileName.slice(tmp);
	const r = fnmatch(ap.pattern, s, ap.iname ? FNM_CASEFOLD : 0);
	return r === 0 ? TRUE : FALSE;
}

function func_path(fileName: string, _statbuf: Stat, ap: action_path): number {
	return fnmatch(ap.pattern, fileName, ap.ipath ? FNM_CASEFOLD : 0) === 0 ? TRUE : FALSE;
}

function func_type(_fileName: string, statbuf: Stat, ap: action_type): number {
	return (statbuf.mode & S_IFMT) === ap.type_mask ? TRUE : FALSE;
}

function func_print0(fileName: string): number {
	// printf("%s%c", fileName, '\0')
	fputs(fileName, stdout);
	putc(0, stdout);
	return TRUE;
}

function func_print(fileName: string): number {
	puts(fileName);
	return TRUE;
}

function fileAction(state: recursive_state_t, fileName: string, statbuf: Stat): number {
	const same_fs = 1;

	if (state.depth < G.minmaxdepth[0]) {
		if (same_fs) return TRUE; // skip this, continue recursing
		return SKIP; // stop recursing
	}
	if (state.depth > G.minmaxdepth[1]) return SKIP; // stop recursing

	const r = exec_actions(G.actions, fileName, statbuf);
	// Had no explicit -print[0] or -exec? then print
	if ((r & TRUE) && G.need_print) puts(fileName);

	if ((statbuf.mode & S_IFMT) === S_IFDIR) {
		if (state.depth === G.minmaxdepth[1]) return SKIP;
	}

	// Cannot return 0: our caller, recursive_action(), will perror() and
	// skip dirs (if called on dir)
	return r & SKIP ? SKIP : TRUE;
}

function find_type(type: string): number {
	let mask = 0;

	if (type[0] === 'b') mask = S_IFBLK;
	else if (type[0] === 'c') mask = S_IFCHR;
	else if (type[0] === 'd') mask = S_IFDIR;
	else if (type[0] === 'p') mask = S_IFIFO;
	else if (type[0] === 'f') mask = S_IFREG;
	else if (type[0] === 'l') mask = S_IFLNK;
	else if (type[0] === 's') mask = S_IFSOCK;

	if (mask === 0 || type.length !== 1) bb_error_msg_and_die(bb_msg_invalid_arg_to, type, '-type');

	return mask;
}

interface pp_locals {
	appp: (action_group | null)[];
	cur_group: number;
	cur_action: number;
	invert_flag: boolean;
}

function alloc_action(ppl: pp_locals, f: action_fp): action {
	const ap: action = { f, invert: false };
	const app = ppl.appp[ppl.cur_group] ?? [];
	ppl.appp[ppl.cur_group] = app;
	app[ppl.cur_action++] = ap;
	app[ppl.cur_action] = null;
	ap.invert = ppl.invert_flag;
	ppl.invert_flag = false;
	return ap;
}

const OPT_FOLLOW = 0, PARM_a = 1, PARM_o = 2, PARM_char_not = 3, PARM_print = 4, PARM_print0 = 5,
	// All options/actions starting from here require argument
	PARM_name = 6, PARM_iname = 7, PARM_path = 8, PARM_ipath = 9, PARM_type = 10,
	OPT_MINDEPTH = 11;

const params =
	'-follow\0' +
	'-a\0' +
	'-o\0' +
	'!\0' +
	'-print\0' +
	'-print0\0' +
	'-name\0' +
	'-iname\0' +
	'-path\0' +
	'-ipath\0' +
	'-type\0' +
	'-mindepth\0' + '-maxdepth\0' +
	'\0';

function parse_params(argv: string[]): (action_group | null)[] {
	const ppl: pp_locals = { appp: [null, null], cur_group: 0, cur_action: 0, invert_flag: false };
	const ALLOC_ACTION = (f: action_fp): action => alloc_action(ppl, f);

	let i = 0;
	while (i < argv.length) {
		const arg = argv[i];
		const parm = index_in_strings(params, arg);
		const arg1: string | undefined = argv[i + 1];

		if (parm >= PARM_name) {
			// All options/actions starting from -name require argument
			if (arg1 === undefined) bb_error_msg_and_die(bb_msg_requires_arg, arg);
			i++;
		}

		// Options always return true. They always take effect rather than
		// being processed only when their place in the expression is reached.
		// Options
		if (parm === OPT_FOLLOW) {
			G.recurse_flags |= ACTION_FOLLOWLINKS | ACTION_DANGLING_OK;
		} else if (parm === OPT_MINDEPTH || parm === OPT_MINDEPTH + 1) {
			G.minmaxdepth[parm - OPT_MINDEPTH] = xatoi_positive(arg1!);
		}
		// Operators
		else if (parm === PARM_a) {
			// no further special handling required
		} else if (parm === PARM_o) {
			// start new OR group
			ppl.cur_group++;
			// appp[cur_group] = NULL - already NULL
			ppl.appp[ppl.cur_group + 1] = null;
			ppl.cur_action = 0;
		} else if (parm === PARM_char_not) {
			// also handles "find ! ! -name 'foo*'"
			ppl.invert_flag = !ppl.invert_flag;
		}
		// Actions
		else if (parm === PARM_print) {
			G.need_print = 0;
			ALLOC_ACTION(func_print);
		} else if (parm === PARM_print0) {
			G.need_print = 0;
			ALLOC_ACTION(func_print0);
		} else if (parm === PARM_name || parm === PARM_iname) {
			const ap = ALLOC_ACTION(func_name) as action_name;
			ap.pattern = arg1!;
			ap.iname = parm === PARM_iname;
		} else if (parm === PARM_path || parm === PARM_ipath) {
			const ap = ALLOC_ACTION(func_path) as action_path;
			ap.pattern = arg1!;
			ap.ipath = parm === PARM_ipath;
		} else if (parm === PARM_type) {
			const ap = ALLOC_ACTION(func_type) as action_type;
			ap.type_mask = find_type(arg1!);
		} else {
			bb_error_msg('unrecognized: %s', arg);
			bb_show_usage();
		}
		i++;
	}
	return ppl.appp;
}

export function find_main(_argc: number, argv: string[]): number {
	G = { minmaxdepth: [0, INT_MAX], actions: [], need_print: 1, exitstatus: 0, recurse_flags: ACTION_RECURSE };

	// "find -type f" + getopt("+HLP") => disaster. Need to avoid getopt
	// running into a non-HLP option: getopt32 sees only argv up to past_HLP.
	let past_HLP = 0;
	let saved: string | undefined;
	for (;;) {
		saved = argv[++past_HLP];
		if (saved === undefined) break;
		if (saved[0] !== '-') break;
		if (saved.length === 1) break; // it is "-"
		if (saved[1] === '-' && saved.length === 2) {
			// it is "--"; try: find -- /dev/null
			saved = argv[++past_HLP];
			break;
		}
		if (!/^[HLP]*$/.test(saved.slice(1))) break;
	}
	// "+": stop on first non-option
	const i = getopt32(argv.slice(0, past_HLP), '+HLP');
	if (i & (1 << 0)) G.recurse_flags |= ACTION_FOLLOWLINKS_L0 | ACTION_DANGLING_OK;
	if (i & (1 << 1)) G.recurse_flags |= ACTION_FOLLOWLINKS | ACTION_DANGLING_OK;
	// -P is default and is ignored
	const args = argv.slice(past_HLP); // same result as "argv += optind;"

	let firstopt: number;
	for (firstopt = 0; firstopt < args.length; firstopt++) {
		if (args[firstopt][0] === '-') break;
		if (args[firstopt] === '!') break;
	}
	if (firstopt === 0) {
		args.unshift('.');
		firstopt++;
	}

	G.actions = parse_params(args.slice(firstopt));

	for (let j = 0; j < firstopt; j++) {
		if (!recursive_action(args[j], G.recurse_flags, fileAction, fileAction, null)) {
			G.exitstatus |= EXIT_FAILURE;
		}
	}

	return G.exitstatus;
}

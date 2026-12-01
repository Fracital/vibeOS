// BusyBox 1.37.0, libbb/recursive_action.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 by Erik Andersen <andersen@codepoet.org>.
// All of it ported (DEBUG_RECURS_ACTION is undefined upstream). The
// struct stat is the runtime's Stat; userData stays an opaque value.

import { stat, lstat, opendir, readdir, closedir, errno, type Stat } from '../runtime/libc.ts';
import { S_IFMT, S_IFDIR } from '../runtime/syscalls.ts';
import { ENOENT } from '../runtime/errno.ts';
import { bb_simple_perror_msg } from './perror_msg.ts';
import { concat_subpath_file } from './concat_subpath_file.ts';

export const FALSE = 0, TRUE = 1, SKIP = 2;

export const ACTION_RECURSE = 1 << 0, ACTION_FOLLOWLINKS = 1 << 1, ACTION_FOLLOWLINKS_L0 = 1 << 2,
	ACTION_DEPTHFIRST = 1 << 3, ACTION_QUIET = 1 << 4, ACTION_DANGLING_OK = 1 << 5;

export type recursive_action_fn = (state: recursive_state_t, fileName: string, statbuf: Stat) => number;

export interface recursive_state_t {
	flags: number;
	depth: number;
	userData: unknown;
	fileAction: recursive_action_fn;
	dirAction: recursive_action_fn;
}

const true_action: recursive_action_fn = () => TRUE;

function recursive_action1(state: recursive_state_t, fileName: string): number {
	let follow = ACTION_FOLLOWLINKS;
	if (state.depth === 0) follow = ACTION_FOLLOWLINKS | ACTION_FOLLOWLINKS_L0;
	follow &= state.flags;
	let statbuf = follow ? stat(fileName) : lstat(fileName);
	done_nak_warn: {
		if (statbuf === null) {
			if ((state.flags & ACTION_DANGLING_OK) && errno() === ENOENT && (statbuf = lstat(fileName)) !== null) {
				// Dangling link
				return state.fileAction(state, fileName, statbuf);
			}
			break done_nak_warn;
		}

		if ((statbuf.mode & S_IFMT) !== S_IFDIR) return state.fileAction(state, fileName, statbuf);

		// It's a directory (or a link to one, and followLinks is set)

		if (!(state.flags & ACTION_RECURSE)) return state.dirAction(state, fileName, statbuf);

		if (!(state.flags & ACTION_DEPTHFIRST)) {
			const s = state.dirAction(state, fileName, statbuf);
			if (s === FALSE) break done_nak_warn;
			if (s === SKIP) return TRUE;
		}

		// findutils-4.1.20 reports an unreadable directory too (it does not
		// silently return with exit code 1)
		const dir = opendir(fileName);
		if (!dir) break done_nak_warn;
		let status = TRUE;
		for (let next; (next = readdir(dir)) !== null; ) {
			const nextFile = concat_subpath_file(fileName, next.d_name);
			if (nextFile === null) continue;
			// process every file (NB: ACTION_RECURSE is set in flags)
			state.depth++;
			const s = recursive_action1(state, nextFile);
			if (s === FALSE) status = FALSE;
			state.depth--;
		}
		closedir(dir);

		if (state.flags & ACTION_DEPTHFIRST) {
			if (!state.dirAction(state, fileName, statbuf)) break done_nak_warn;
		}

		return status;
	}
	if (!(state.flags & ACTION_QUIET)) bb_simple_perror_msg(fileName);
	return FALSE;
}

export function recursive_action(fileName: string, flags: number, fileAction: recursive_action_fn | null,
	dirAction: recursive_action_fn | null, userData: unknown): number {
	const state: recursive_state_t = {
		flags,
		depth: 0,
		userData,
		fileAction: fileAction ?? true_action,
		dirAction: dirAction ?? true_action,
	};
	return recursive_action1(state, fileName);
}

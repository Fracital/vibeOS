// gnulib modechange.c (findutils-4.10.0 gl/lib): mode_compile and
// mode_adjust, which find's -perm uses to read octal and symbolic modes.
// Copyright (C) 1989-2024 Free Software Foundation, Inc.
// GPL-3.0-or-later; see COPYING in this directory.
import type { Bytes } from './system';

const S_ISUID = 0o4000, S_ISGID = 0o2000, S_ISVTX = 0o1000;
const S_IRWXU = 0o700, S_IRWXG = 0o070, S_IRWXO = 0o007;
const S_IRUSR = 0o400, S_IWUSR = 0o200, S_IXUSR = 0o100;
const S_IRGRP = 0o040, S_IWGRP = 0o020, S_IXGRP = 0o010;
const S_IROTH = 0o004, S_IWOTH = 0o002, S_IXOTH = 0o001;
const S_IRWXUGO = S_IRWXU | S_IRWXG | S_IRWXO;
const CHMOD_MODE_BITS = S_ISUID | S_ISGID | S_ISVTX | S_IRWXUGO;
const ALLM = 0o7777;

const MODE_DONE = 0, MODE_ORDINARY_CHANGE = 1, MODE_X_IF_ANY_X = 2, MODE_COPY_EXISTING = 3;

export interface ModeChange {
	op: string;
	flag: number;
	affected: number;
	value: number;
	mentioned: number;
}

function make_node_op_equals(new_mode: number, mentioned: number): ModeChange[] {
	return [
		{ op: '=', flag: MODE_ORDINARY_CHANGE, affected: CHMOD_MODE_BITS, value: new_mode, mentioned },
		{ op: '', flag: MODE_DONE, affected: 0, value: 0, mentioned: 0 },
	];
}

// Return the mode changes MODE_STRING describes, or null when it is not
// an octal mode or [ugoa]*([-+=]([rwxXst]*|[ugo]))+|[-+=][0-7]+ list.
export function mode_compile(mode_string: Bytes): ModeChange[] | null {
	const at = (i: number) => (i < mode_string.length ? mode_string[i] : '\0');
	let p = 0;
	if ('0' <= at(0) && at(0) < '8') {
		let octal_mode = 0;
		do {
			octal_mode = 8 * octal_mode + mode_string.charCodeAt(p++) - 0x30;
			if (ALLM < octal_mode) return null;
		} while ('0' <= at(p) && at(p) < '8');
		if (at(p) !== '\0') return null;
		const mode = octal_mode;
		const mentioned = p < 5 ? (mode & (S_ISUID | S_ISGID)) | S_ISVTX | S_IRWXUGO : CHMOD_MODE_BITS;
		return make_node_op_equals(mode, mentioned);
	}
	const mc: ModeChange[] = [];
	for (;; p++) {
		let affected = 0;
		for (;; p++) {
			const ch = at(p);
			if (ch === 'u') affected |= S_ISUID | S_IRWXU;
			else if (ch === 'g') affected |= S_ISGID | S_IRWXG;
			else if (ch === 'o') affected |= S_ISVTX | S_IRWXO;
			else if (ch === 'a') affected |= CHMOD_MODE_BITS;
			else if (ch === '=' || ch === '+' || ch === '-') break;
			else return null;
		}
		do {
			const op = at(p++);
			let value: number;
			let mentioned = 0;
			let flag = MODE_COPY_EXISTING;
			const ch = at(p);
			if (ch >= '0' && ch <= '7') {
				let octal_mode = 0;
				do {
					octal_mode = 8 * octal_mode + mode_string.charCodeAt(p++) - 0x30;
					if (ALLM < octal_mode) return null;
				} while ('0' <= at(p) && at(p) < '8');
				if (affected || (at(p) !== '\0' && at(p) !== ',')) return null;
				affected = mentioned = CHMOD_MODE_BITS;
				value = octal_mode;
				flag = MODE_ORDINARY_CHANGE;
			} else if (ch === 'u') {
				value = S_IRWXU; p++;
			} else if (ch === 'g') {
				value = S_IRWXG; p++;
			} else if (ch === 'o') {
				value = S_IRWXO; p++;
			} else {
				value = 0;
				flag = MODE_ORDINARY_CHANGE;
				for (;; p++) {
					const v = at(p);
					if (v === 'r') value |= S_IRUSR | S_IRGRP | S_IROTH;
					else if (v === 'w') value |= S_IWUSR | S_IWGRP | S_IWOTH;
					else if (v === 'x') value |= S_IXUSR | S_IXGRP | S_IXOTH;
					else if (v === 'X') flag = MODE_X_IF_ANY_X;
					else if (v === 's') value |= S_ISUID | S_ISGID;
					else if (v === 't') value |= S_ISVTX;
					else break;
				}
			}
			mc.push({ op, flag, affected, value, mentioned: mentioned ? mentioned : affected ? affected & value : value });
		} while (at(p) === '=' || at(p) === '+' || at(p) === '-');
		if (at(p) !== ',') break;
	}
	if (at(p) === '\0') {
		mc.push({ op: '', flag: MODE_DONE, affected: 0, value: 0, mentioned: 0 });
		return mc;
	}
	return null;
}

// The file mode bits of OLDMODE (a directory if DIR) after CHANGES, with
// umask UMASK_VALUE.
export function mode_adjust(oldmode: number, dir: boolean, umask_value: number, changes: ModeChange[]): number {
	let newmode = oldmode & CHMOD_MODE_BITS;
	for (const ch of changes) {
		if (ch.flag === MODE_DONE) break;
		const affected = ch.affected;
		const omit_change = (dir ? S_ISUID | S_ISGID : 0) & ~ch.mentioned;
		let value = ch.value;
		switch (ch.flag) {
		case MODE_COPY_EXISTING:
			value &= newmode;
			value |= ((value & (S_IRUSR | S_IRGRP | S_IROTH) ? S_IRUSR | S_IRGRP | S_IROTH : 0)
				| (value & (S_IWUSR | S_IWGRP | S_IWOTH) ? S_IWUSR | S_IWGRP | S_IWOTH : 0)
				| (value & (S_IXUSR | S_IXGRP | S_IXOTH) ? S_IXUSR | S_IXGRP | S_IXOTH : 0));
			break;
		case MODE_X_IF_ANY_X:
			if ((newmode & (S_IXUSR | S_IXGRP | S_IXOTH)) || dir) value |= S_IXUSR | S_IXGRP | S_IXOTH;
			break;
		}
		value &= (affected ? affected : ~umask_value) & ~omit_change;
		switch (ch.op) {
		case '=': {
			const preserved = (affected ? ~affected : 0) | omit_change;
			newmode = (newmode & preserved) | value;
			break;
		}
		case '+':
			newmode |= value;
			break;
		case '-':
			newmode &= ~value;
			break;
		}
	}
	return newmode & 0o7777;
}

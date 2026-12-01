// BusyBox 1.37.0, libbb/wfopen_input.c (GPL-2.0-or-later).
// Copyright (C) 2003 Manuel Novoa III <mjn3@codepoet.org>
// C compares the pointer with bb_msg_standard_input; callers here pass
// STDIN_NAME (the same object) for that case.
import { stdin, type FILE } from '../runtime/stdio.ts';
import { O_RDONLY } from '../runtime/syscalls.ts';
import { fopen_or_warn } from './wfopen.ts';
import { open_or_warn } from './xfuncs_printf.ts';
import { xfunc_die } from './xfunc_die.ts';

// a distinct String object stands for the bb_msg_standard_input pointer
export const STDIN_NAME: string = new String('standard input') as unknown as string;

export function fopen_or_warn_stdin(filename: string): FILE | null {
	let fp: FILE | null = stdin;
	if (filename !== STDIN_NAME && filename !== '-') fp = fopen_or_warn(filename, 'r');
	return fp;
}

export function xfopen_stdin(filename: string): FILE {
	const fp = fopen_or_warn_stdin(filename);
	if (fp) return fp;
	return xfunc_die();
}

export function open_or_warn_stdin(filename: string): number {
	let fd = 0;
	if (filename !== STDIN_NAME && filename !== '-') fd = open_or_warn(filename, O_RDONLY);
	return fd;
}

export function xopen_stdin(filename: string): number {
	const fd = open_or_warn_stdin(filename);
	if (fd >= 0) return fd;
	return xfunc_die();
}

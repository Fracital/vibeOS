// BusyBox 1.37.0, libbb/wfopen.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 by Erik Andersen <andersen@codepoet.org>
// Ported: fopen_or_warn, fopen_for_read, xfopen_for_read, fopen_for_write,
// xfopen_for_write.
import { fopen, type FILE } from '../runtime/stdio.ts';
import { bb_simple_perror_msg } from './perror_msg.ts';
import { xfopen } from './xfuncs_printf.ts';

export function fopen_or_warn(path: string, mode: string): FILE | null {
	const fp = fopen(path, mode);
	if (!fp) bb_simple_perror_msg(path);
	return fp;
}

export const fopen_for_read = (path: string): FILE | null => fopen(path, 'r');
export const xfopen_for_read = (path: string): FILE => xfopen(path, 'r');
export const fopen_for_write = (path: string): FILE | null => fopen(path, 'w');
export const xfopen_for_write = (path: string): FILE => xfopen(path, 'w');

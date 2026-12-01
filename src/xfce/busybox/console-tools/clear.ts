// BusyBox 1.37.0, console-tools/clear.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 Erik Andersen.
import { full_write1_str } from '../libbb/xfuncs.ts';

export function clear_main(_argc: number, _argv: string[]): number {
	return Number(full_write1_str('\x1b[H\x1b[J') !== 6);
}

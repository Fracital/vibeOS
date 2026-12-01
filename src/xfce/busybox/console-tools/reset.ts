// BusyBox 1.37.0, console-tools/reset.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 Erik Andersen and Kent Robotti.
import { isatty } from '../runtime/libc.ts';
import { printf } from '../runtime/printf.ts';
import { stty_main } from '../coreutils/stty.ts';

export function reset_main(_argc: number, _argv: string[]): number {
	if (isatty(1)) {
		printf('\x1bc\x1b(B\x1b[m\x1b[J\x1b[?25h');
		return stty_main(2, ['stty', 'sane']);
	}
	return 0;
}

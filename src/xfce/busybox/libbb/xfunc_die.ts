// BusyBox 1.37.0, libbb/xfunc_die.c (GPL-2.0-or-later).
// Copyright (C) 2008 by Denys Vlasenko <vda.linux@googlemail.com>.
// All of it ported.

import { exit } from '../runtime/libc.ts';
import { G } from './default_error_retval.ts';

export const die = { func: null as null | (() => void) };

export function xfunc_die(): never {
	if (die.func) die.func();
	return exit(G.xfunc_error_retval);
}

// BusyBox 1.37.0, libbb/default_error_retval.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 by Erik Andersen <andersen@codepoet.org>.
// All of it ported: xfunc_error_retval (an uint8_t).

export const G = { xfunc_error_retval: 1 };

export function setXfuncErrorRetval(v: number): void {
	G.xfunc_error_retval = v & 0xff;
}

// BusyBox 1.37.0, libbb/verror_msg.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 by Erik Andersen <andersen@codepoet.org>.
// Ported: logmode, msg_eol, bb_verror_msg (the non-writev variant),
// bb_error_msg_and_die, bb_error_msg, bb_simple_error_msg,
// bb_simple_error_msg_and_die. Excluded: syslog (FEATURE_SYSLOG off),
// VERSION_WITH_WRITEV, bb_logenv_override (no logging applet).
// The message is built whole and written with one full_write, as the C
// code does; the stack buffer fast path gives the same bytes.

import { vasprintf, type Arg } from '../runtime/printf.ts';
import { fflush } from '../runtime/stdio.ts';
import { full_write } from './full_write.ts';
import { xfunc_die } from './xfunc_die.ts';
import { app } from './appletlib.ts';

export const LOGMODE_NONE = 0, LOGMODE_STDIO = 1, LOGMODE_SYSLOG = 2, LOGMODE_BOTH = 3;
export const V = { logmode: LOGMODE_STDIO, msg_eol: '\n' };

export function bb_verror_msg(s: string, p: Arg[], strerr: string | null): void {
	if (!V.logmode) return;
	const body = vasprintf(s, p);
	if (body == null) return;
	let msg = app.applet_name + ': ' + body;
	if (strerr != null) {
		if (s.length && s[0] !== '\0') msg += ': ';
		msg += strerr;
	}
	msg += V.msg_eol;
	if (V.logmode & LOGMODE_STDIO) {
		fflush(null);
		full_write(2, msg);
	}
}

export function bb_error_msg_and_die(s: string, ...p: Arg[]): never {
	bb_verror_msg(s, p, null);
	return xfunc_die();
}

export function bb_error_msg(s: string, ...p: Arg[]): void {
	bb_verror_msg(s, p, null);
}

export function bb_simple_error_msg(s: string): void {
	bb_error_msg('%s', s);
}

export function bb_simple_error_msg_and_die(s: string): never {
	return bb_error_msg_and_die('%s', s);
}

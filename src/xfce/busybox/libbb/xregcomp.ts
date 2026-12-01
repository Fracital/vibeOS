// BusyBox 1.37.0, libbb/xregcomp.c (GPL-2.0-or-later).
// Copyright (C) many different people.
// All of it ported, over runtime/regex.ts (musl TRE, not ported yet: its
// entry points fail loudly).
import { regcomp, regerror, type Regex } from '../runtime/regex.ts';
import { bb_error_msg_and_die } from './verror_msg.ts';

// the compiled regex, or the regerror () text
export function regcomp_or_errmsg(regex: string, cflags: number): { re: Regex | null; errmsg: string | null } {
	const r = regcomp(regex, cflags);
	if (r.err) return { re: null, errmsg: regerror(r.err, r.re) };
	return { re: r.re, errmsg: null };
}

export function xregcomp(regex: string, cflags: number): Regex {
	const r = regcomp_or_errmsg(regex, cflags);
	if (r.errmsg != null) bb_error_msg_and_die("bad regex '%s': %s", regex, r.errmsg);
	return r.re!;
}

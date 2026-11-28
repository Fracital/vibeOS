// BusyBox 1.37.0, libbb/last_char_is.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 by Erik Andersen <andersen@codepoet.org>.
// All of it ported: the index of the last char if it is C, or -1.

export function last_char_is(s: string | null, c: string): number {
	if (!s || !s.length) return -1;
	return s[s.length - 1] === c ? s.length - 1 : -1;
}

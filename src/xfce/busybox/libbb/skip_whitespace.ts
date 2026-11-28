// BusyBox 1.37.0, libbb/skip_whitespace.c (GPL-2.0-or-later).
// Copyright (C) 2003 Manuel Novoa III <mjn3@codepoet.org>.
// All of it ported: indices into the C string S (FROM: the start).

const ws = (c: number): boolean => c === 32 || ((c - 9) & 0xff) <= 13 - 9;

export function skip_whitespace(s: string, from = 0): number {
	while (from < s.length && s.charCodeAt(from) !== 0 && ws(s.charCodeAt(from))) from++;
	return from;
}

export function skip_non_whitespace(s: string, from = 0): number {
	while (from < s.length && s.charCodeAt(from) !== 0 && !ws(s.charCodeAt(from))) from++;
	return from;
}

export function skip_dev_pfx(tty_name: string): string {
	return tty_name.startsWith('/dev/') ? tty_name.slice(5) : tty_name;
}

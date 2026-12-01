// BusyBox 1.37.0, libbb/mode_string.c (GPL-2.0-or-later).
// Copyright (C) 2003 Manuel Novoa III <mjn3@codepoet.org>
// The S_IF* and permission bits have the standard values, so this is the
// mode_flags[] variant.

const mode_flags = [0o400, 0o200, 0o100, 0o4000, 0o40, 0o20, 0o10, 0o2000, 0o4, 0o2, 0o1, 0o1000];
const type_chars = '?pc?d?b?-?l?s???';
const mode_chars = 'rwxSTst';

export function bb_mode_string(mode: number): string {
	const buf: string[] = [type_chars[(mode >> 12) & 0xf]];
	let i = 0;
	do {
		let j = 0, k = 0;
		do {
			let ch = '-';
			if (mode & mode_flags[i + j]) {
				ch = mode_chars[j];
				k = j;
			}
			buf.push(ch);
		} while (++j < 3);
		if (mode & mode_flags[i + j]) buf[buf.length - 1] = mode_chars[3 + (k & 2) + ((i & 8) >> 3)];
		i += 4;
	} while (i < 12);
	return buf.join('');
}

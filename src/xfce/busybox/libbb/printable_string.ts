// BusyBox 1.37.0, libbb/printable_string.c (GPL-2.0-or-later).
// Copyright (C) 2010 Denys Vlasenko
// UNICODE_SUPPORT is off: every byte below ' ' or from 0x7f up is '?',
// and the width is the byte count.

export interface UniStat {
	byte_count: number;
	unicode_count: number;
	unicode_width: number;
}

export function printable_string2(stats: UniStat | null, str: string): string {
	const nul = str.indexOf('\0');
	if (nul >= 0) str = str.slice(0, nul);
	let out = '';
	for (let i = 0; i < str.length; i++) {
		const c = str.charCodeAt(i);
		out += c < 0x20 || c >= 0x7f ? '?' : str[i];
	}
	if (stats) stats.byte_count = stats.unicode_count = stats.unicode_width = out.length;
	return out;
}

export const printable_string = (str: string): string => printable_string2(null, str);

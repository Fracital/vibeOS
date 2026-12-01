// BusyBox 1.37.0, libbb/get_line_from_file.c (GPL-2.0-or-later).
// Copyright (C) 2005, 2006 Rob Landley; 2004 Erik Andersen; 2001 Matt Kraai.
import { getc, type FILE } from '../runtime/stdio.ts';

export function bb_get_chunk_from_file(file: FILE, end: { value: number } | null): string | null {
	let line = '';
	for (;;) {
		const ch = getc(file);
		if (ch < 0) break;
		line += String.fromCharCode(ch);
		if (ch === 0 || (end && ch === 10)) break;
	}
	if (end) end.value = line.length;
	return line.length ? line : null;
}

export function xmalloc_fgets(file: FILE): string | null {
	const line = bb_get_chunk_from_file(file, { value: 0 });
	return line?.endsWith('\0') ? line.slice(0, -1) : line;
}

export function xmalloc_fgetline(file: FILE): string | null {
	const line = xmalloc_fgets(file);
	return line?.endsWith('\n') ? line.slice(0, -1) : line;
}

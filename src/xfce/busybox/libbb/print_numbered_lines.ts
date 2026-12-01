// BusyBox 1.37.0, libbb/print_numbered_lines.c and its
// get_line_from_file.c xmalloc_fgetline path (GPL-2.0-or-later).
// Copyright (C) 2017 Denys Vlasenko.
import { stdin, fopen, getc, puts, fputs, stdout, fclose, type FILE } from '../runtime/stdio.ts';
import { bb_simple_perror_msg } from './perror_msg.ts';

export interface NumberState {
	width: number;
	start: number;
	inc: number;
	sep: string;
	empty_str: string | null;
	all: boolean;
	nonempty: boolean;
}

function xmalloc_fgetline(fp: FILE): string | null {
	let line = '';
	for (;;) {
		const ch = getc(fp);
		if (ch < 0) return line.length ? line : null;
		if (ch === 0 || ch === 10) return line;
		line += String.fromCharCode(ch);
	}
}

export function print_numbered_lines(ns: NumberState, filename: string): number {
	const fp = filename === '-' ? stdin : fopen(filename, 'r');
	if (!fp) {
		bb_simple_perror_msg(filename);
		return 1;
	}
	let n = ns.start;
	for (;;) {
		const line = xmalloc_fgetline(fp);
		if (line === null) break;
		if (ns.all || (ns.nonempty && line.length)) {
			fputs(String(n).padStart(ns.width) + ns.sep, stdout);
			n = (n + ns.inc) >>> 0;
		} else if (ns.empty_str) {
			fputs(ns.empty_str, stdout);
		}
		puts(line);
	}
	ns.start = n;
	fclose(fp);
	return 0;
}

// BusyBox 1.37.0, coreutils/wc.c (GPL-2.0-or-later).
// Copyright (C) 2003 Manuel Novoa III.
// FEATURE_WC_LARGE, UNICODE_SUPPORT and LOCALE_SUPPORT are off.
import { getopt_long, go } from '../runtime/getopt.ts';
import { stdin, stdout, fopen, fclose, getc, ferror, fflush, fputs } from '../runtime/stdio.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { bb_simple_perror_msg, bb_simple_perror_msg_and_die } from '../libbb/perror_msg.ts';

const WC_LINES = 0, WC_WORDS = 1, WC_UNICHARS = 2, WC_BYTES = 3, WC_LENGTH = 4;

export function wc_main(argc: number, argv: string[]): number {
	let print_type = 0;
	go.optind = 0;
	for (;;) {
		const c = getopt_long(argc, argv, 'lwmcL', null);
		if (c === -1) break;
		const bit = 'lwmcL'.indexOf(String.fromCharCode(c));
		if (bit < 0) bb_show_usage();
		print_type |= 1 << bit;
	}
	if (!print_type) print_type = (1 << WC_LINES) | (1 << WC_WORDS) | (1 << WC_BYTES);
	argv = argv.slice(go.optind);
	const implicit_stdin = !argv.length;
	if (implicit_stdin) argv = ['-'];
	const single = argv.length === 1 && !(print_type & (print_type - 1));
	const totals = [0, 0, 0, 0, 0];
	let status = 0;
	const output = (counts: number[], arg: string): void => {
		let text = '';
		for (let u = 0; u < counts.length; u++) {
			if (print_type & (1 << u)) {
				if (text) text += ' ';
				text += String(counts[u]).padStart(single ? 1 : 9);
			}
		}
		fputs(text + (implicit_stdin ? '' : ' ' + arg) + '\n', stdout);
	};
	for (const arg of argv) {
		const fp = arg === '-' ? stdin : fopen(arg, 'r');
		if (!fp) {
			bb_simple_perror_msg(arg);
			status = 1;
			continue;
		}
		const counts = [0, 0, 0, 0, 0];
		let linepos = 0;
		let in_word = 0;
		for (;;) {
			const c = getc(fp);
			if (c < 0) {
				if (ferror(fp)) {
					bb_simple_perror_msg(arg);
					status = 1;
				}
			} else {
				counts[WC_BYTES] = (counts[WC_BYTES] + 1) >>> 0;
				counts[WC_UNICHARS] = (counts[WC_UNICHARS] + 1) >>> 0;
			}
			if (c >= 32 && c <= 126) {
				linepos = (linepos + 1) >>> 0;
				if (c !== 32) {
					in_word = 1;
					continue;
				}
			} else if (c < 0 || (c >= 9 && c <= 13)) {
				if (c === 9) linepos = ((linepos | 7) + 1) >>> 0;
				else {
					if (linepos > counts[WC_LENGTH]) counts[WC_LENGTH] = linepos;
					if (c === 10) counts[WC_LINES] = (counts[WC_LINES] + 1) >>> 0;
					if (c !== 11) linepos = 0;
				}
			} else continue;
			counts[WC_WORDS] = (counts[WC_WORDS] + in_word) >>> 0;
			in_word = 0;
			if (c < 0) break;
		}
		if (fp !== stdin) fclose(fp);
		for (let u = 0; u < WC_LENGTH; u++) totals[u] = (totals[u] + counts[u]) >>> 0;
		totals[WC_LENGTH] = Math.max(totals[WC_LENGTH], counts[WC_LENGTH]);
		output(counts, arg);
	}
	if (argv.length > 1) output(totals, 'total');
	if (fflush(stdout)) bb_simple_perror_msg_and_die('standard output');
	return status;
}

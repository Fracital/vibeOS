// BusyBox 1.37.0, coreutils/tee.c (GPL-2.0-or-later).
// FEATURE_TEE_USE_BLOCK_IO is off.
import { getopt_long, go } from '../runtime/getopt.ts';
import { signal } from '../runtime/libc.ts';
import { SIGINT, SIG_IGN } from '../runtime/signal.ts';
import { stdin, stdout, fopen, setvbuf, _IONBF, getchar, putc, fflush, type FILE } from '../runtime/stdio.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { bb_simple_perror_msg, bb_simple_perror_msg_and_die } from '../libbb/perror_msg.ts';
import { die_if_ferror } from '../libbb/xfuncs_printf.ts';

export function tee_main(argc: number, argv: string[]): number {
	let opt = 0;
	go.optind = 0;
	for (;;) {
		const c = getopt_long(argc, argv, 'ia', null);
		if (c === -1) break;
		const bit = 'ia'.indexOf(String.fromCharCode(c));
		if (bit < 0) bb_show_usage();
		opt |= 1 << bit;
	}
	const mode = opt & 2 ? 'a' : 'w';
	if (opt & 1) signal(SIGINT, SIG_IGN);
	let retval = 0;
	const files: FILE[] = [stdout];
	const names = ['standard input'];
	setvbuf(stdout, null, _IONBF, 0);
	for (const name of argv.slice(go.optind)) {
		const fp = name === '-' ? stdout : fopen(name, mode);
		if (fp === null) {
			bb_simple_perror_msg(name);
			retval = 1;
			continue;
		}
		setvbuf(fp, null, _IONBF, 0);
		files.push(fp);
		names.push(name);
	}
	for (let c; (c = getchar()) !== -1; )
		for (const fp of files) putc(c, fp);
	files[0] = stdin;
	for (let i = 0; i < files.length; i++) die_if_ferror(files[i], names[i]);
	if (fflush(stdout)) bb_simple_perror_msg_and_die('standard output');
	return retval;
}

// BusyBox 1.37.0, coreutils/echo.c (GPL-2.0-or-later).
// Copyright (c) 1991, 1993 The Regents of the University of California
// (BSD, see the upstream file); Manuel Novoa III <mjn3@codepoet.org>,
// Mar 16, 2003.
// CONFIG_FEATURE_FANCY_ECHO=y: echo_main ported in full. Excluded: the
// non-fancy build and VERSION_WITH_WRITEV (not compiled).

import { bb_process_escape_sequence } from '../libbb/process_escape_sequence.ts';
import { full_write } from '../libbb/full_write.ts';
import { bb_simple_perror_msg } from '../libbb/perror_msg.ts';
import { setErrno } from '../runtime/libc.ts';

export function echo_main(argc: number, argv: string[]): number {
	let nflag = 1;
	let eflag = 0;
	let at = 1;
	just_echo: for (; at < argv.length; at++) {
		const arg = argv[at];
		if (arg[0] !== '-') break;
		let n = nflag, e = eflag, p = 1;
		do {
			const ch = arg[p] ?? '\0';
			if (ch === 'n') n = 0;
			else if (ch === 'e') e = 92;
			else if (ch !== 'E') break just_echo;
		} while (++p < arg.length);
		nflag = n;
		eflag = e;
	}
	let out = '';
	do_write: {
		while (at < argv.length) {
			const arg = argv[at];
			if (!eflag) {
				const nul = arg.indexOf('\0');
				out += nul < 0 ? arg : arg.slice(0, nul);
			} else {
				let p = 0;
				let c;
				while (p < arg.length && (c = arg.charCodeAt(p++)) !== 0) {
					if (c === eflag) {
						if (arg[p] === 'c') break do_write;
						if (arg[p] === '0' && ((arg.charCodeAt(p + 1) || 0) - 48 & 0xff) < 8) p++;
						const z = bb_process_escape_sequence(arg, p);
						c = z.c;
						p = z.ptr;
					}
					out += String.fromCharCode(c);
				}
			}
			if (++at >= argv.length) break;
			out += ' ';
		}
		if (nflag) out += '\n';
	}
	setErrno(0);
	const err = full_write(1, out) !== out.length ? 1 : 0;
	if (err) bb_simple_perror_msg('write error');
	return err;
}

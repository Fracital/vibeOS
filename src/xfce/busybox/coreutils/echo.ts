// BusyBox 1.37.0, coreutils/echo.c (GPL-2.0-or-later).
// Manuel Novoa III <mjn3@codepoet.org>, Mar 16, 2003.
// CONFIG_FEATURE_FANCY_ECHO=y. echo_main ported in full; unused
// non-fancy and VERSION_WITH_WRITEV builds are not ported.
/*
 * Copyright (c) 1991, 1993
 *	The Regents of the University of California.  All rights reserved.
 *
 * This code is derived from software contributed to Berkeley by
 * Kenneth Almquist.
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions
 * are met:
 * 1. Redistributions of source code must retain the above copyright
 *    notice, this list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright
 *    notice, this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 *
 * 3. <BSD Advertising Clause omitted per the July 22, 1999 licensing change
 *		ftp://ftp.cs.berkeley.edu/pub/4bsd/README.Impt.License.Change>
 *
 *	California, Berkeley and its contributors.
 * 4. Neither the name of the University nor the names of its contributors
 *    may be used to endorse or promote products derived from this software
 *    without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE REGENTS AND CONTRIBUTORS ''AS IS'' AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
 * IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
 * ARE DISCLAIMED.  IN NO EVENT SHALL THE REGENTS OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
 * OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
 * HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT
 * LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY
 * OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF
 * SUCH DAMAGE.
 *
 *	@(#)echo.c	8.1 (Berkeley) 5/31/93
 */

import { bbProcessEscapeSequence } from '../libbb/process_escape_sequence.ts';
import { fullWrite } from '../libbb/full_write.ts';
import type { Write } from '../libbb/safe_write.ts';

export interface EchoContext {
	write: Write;
	// applet_name may be the shell when invoked as a builtin.
	appletName: string;
	strerror(errno: number): string;
}

// argv includes argv[0]; the dispatcher handles multicall and --help.
export async function echoMain(argv: readonly Uint8Array[], ctx: EchoContext): Promise<number> {
	let nflag = 1;
	let eflag = 0;
	let at = 1;

	justEcho: for (; at < argv.length; at++) {
		const arg = argv[at];
		if (arg[0] !== 45) break;
		let n = nflag;
		let e = eflag;
		let p = 1;
		do {
			const ch = arg[p] ?? 0;
			if (ch === 110) n = 0;
			else if (ch === 101) e = 92;
			else if (ch !== 69) break justEcho;
		} while (++p < arg.length);
		nflag = n;
		eflag = e;
	}

	let buflen = 0;
	for (let pp = at; pp < argv.length; pp++) buflen += argv[pp].length + 1;
	const buffer = new Uint8Array(buflen + 1);
	let out = 0;

	doWrite: {
		while (at < argv.length) {
			const arg = argv[at];
			if (!eflag) {
				buffer.set(arg, out);
				out += arg.length;
			} else {
				let p = 0;
				while (p < arg.length) {
					let c = arg[p++];
					if (c === eflag) {
						if (arg[p] === 99) break doWrite;
						if (arg[p] === 48 && ((arg[p + 1] ?? 0) - 48 >>> 0) < 8) p++;
						const z = bbProcessEscapeSequence(arg, p);
						c = z.value;
						p = z.ptr;
					}
					buffer[out++] = c;
				}
			}

			if (++at === argv.length) break;
			buffer[out++] = 32;
		}
		if (nflag) buffer[out++] = 10;
	}

	const result = await fullWrite(ctx.write, 1, buffer.subarray(0, out));
	const err = result.count !== out;
	if (err) {
		await fullWrite(ctx.write, 2, new TextEncoder().encode(
			ctx.appletName + ': write error: ' + ctx.strerror(result.errno) + '\n'
		));
	}
	return Number(err);
}

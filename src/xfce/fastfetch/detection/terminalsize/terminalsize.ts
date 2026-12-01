// fastfetch 2.71.0 src/detection/terminalsize/terminalsize.h and
// terminalsize_linux.c. The result is null where the C function returns false.
import type { FF } from '../../common/ff';
import { ffGetTerminalResponse } from '../../common/impl/io_unix';
import { isspace } from '../../common/libc';

export interface FFTerminalSizeResult { rows: number; columns: number; width: number; height: number }

// sscanf (reply, "\e[<code>;%hu;%hut"): the fields converted, into OUT
function scanPair(reply: string, prefix: string, out: number[]): number {
	if (!reply.startsWith(prefix)) return 0;
	let i = prefix.length, n = 0;
	for (let k = 0; k < 2; k++) {
		if (k && reply[i++] !== ';') return n;
		while (isspace(reply[i])) i++;
		const m = /^[+-]?\d+/.exec(reply.slice(i));
		if (!m) return n;
		out[n++] = Number(BigInt.asUintN(16, BigInt(m[0])));
		i += m[0].length;
	}
	return n;
}

// `fastOnly` skips the terminal query sequences (startup layout decisions)
export async function ffDetectTerminalSize(ff: FF, fastOnly: boolean): Promise<FFTerminalSizeResult | null> {
	const winsize = { ws_row: 0, ws_col: 0, ws_xpixel: 0, ws_ypixel: 0 };
	// `static int ttyfd = STDOUT_FILENO`: once replaced by /dev/tty, it stays
	let ttyfd = ff.statics.has('terminalsize.ttyfd') ? ff.statics.get('terminalsize.ttyfd') as number : 1;
	if (!(ttyfd >= 0 && ttyfd <= 2 && ff.guest.isatty(ttyfd))) {
		// open ("/dev/tty"): Guest.openTerminal answers whether it opens; the
		// raw mode it also sets is the one ffGetTerminalResponse sets next
		if (await ff.guest.openTerminal() === 'open') ttyfd = -1;
		else throw Error('fastfetch port: Guest has no TIOCGWINSZ on an opened /dev/tty (ffDetectTerminalSize)');
		ff.statics.set('terminalsize.ttyfd', ttyfd);
	}
	if (ttyfd >= 0) {
		const ws = await ff.guest.winsize(ttyfd);
		if (ws) { winsize.ws_row = ws.rows; winsize.ws_col = ws.cols; winsize.ws_xpixel = ws.xpixel; winsize.ws_ypixel = ws.ypixel; }
	}
	if (!fastOnly) {
		if (winsize.ws_row === 0 || winsize.ws_col === 0) {
			const v = [winsize.ws_row, winsize.ws_col];
			await ffGetTerminalResponse(ff, '\x1b[18t', reply => scanPair(reply, '\x1b[8;', v), 2);
			[winsize.ws_row, winsize.ws_col] = v;
		}
		if (winsize.ws_ypixel === 0 || winsize.ws_xpixel === 0) {
			const v = [winsize.ws_ypixel, winsize.ws_xpixel];
			await ffGetTerminalResponse(ff, '\x1b[14t', reply => scanPair(reply, '\x1b[4;', v), 2);
			[winsize.ws_ypixel, winsize.ws_xpixel] = v;
		}
	}
	const result: FFTerminalSizeResult = { rows: winsize.ws_row, columns: winsize.ws_col, width: winsize.ws_xpixel, height: winsize.ws_ypixel };
	return result.rows > 0 && result.columns > 0 ? result : null;
}

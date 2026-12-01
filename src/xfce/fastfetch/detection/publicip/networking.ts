// fastfetch 2.71.0 src/common/networking.h over networking_linux.c, which
// PublicIp and Weather share. The request goes out through getaddrinfo,
// socket, setsockopt, connect / sendto (TCP Fast Open) and poll / recv, none
// of which the Guest has: both entry points stop with a PENDING error.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendC, ffStrbufAppendF, ffStrbufAppendS } from '../../common/FFstrbuf';

export interface FFNetworkingState { command: FFstrbuf; timeout: number; ipv6: boolean; tfo: boolean; host: string; port: number; sent: boolean }
export const ffNetworkingStateCreate = (): FFNetworkingState => ({ command: new FFstrbuf(), timeout: 0, ipv6: false, tfo: false, host: '', port: 0, sent: false });

// initNetworkingState: the request; the connect () and send () of
// connectAndSend run when the response is read (Guest.tcpExchange), which
// keeps their order relative to the reads of every other module
export function ffNetworkingSendHttpRequest(_ff: FF, state: FFNetworkingState, host: string, port: number, path: string, headers: string | null): string | null {
	state.command = new FFstrbuf();
	ffStrbufAppendS(state.command, 'GET ');
	ffStrbufAppendS(state.command, path);
	ffStrbufAppendS(state.command, ' HTTP/1.0\r\nHost: ');
	if (host.includes(':')) {
		ffStrbufAppendC(state.command, '[');
		ffStrbufAppendS(state.command, host);
		ffStrbufAppendC(state.command, ']');
	} else ffStrbufAppendS(state.command, host);
	if (port !== 80) ffStrbufAppendF(state.command, ':%u', port);
	ffStrbufAppendS(state.command, '\r\nConnection: close\r\n');
	if (headers) ffStrbufAppendS(state.command, headers);
	ffStrbufAppendS(state.command, '\r\n');
	state.host = host; state.port = port; state.sent = true;
	return null;
}
export async function ffNetworkingRecvHttpResponse(ff: FF, state: FFNetworkingState, buffer: FFstrbuf): Promise<string | null> {
	if (!state.sent) return 'ffNetworkingSendHttpRequest() failed';
	const received = await ff.guest.tcpExchange(state.host, state.port, state.command.chars);
	if (received === null) return 'ffNetworkingSendHttpRequest() failed';
	ffStrbufAppendS(buffer, received);
	if (buffer.length === 0) return 'Empty server response received';
	// the header and body framing after a response arrives is not translated:
	// the session's sockets reach no network (Guest.tcpExchange)
	throw Error('PENDING translation: HTTP response framing of networking_linux.c');
}
// returns STATE to the idle state, the request buffer included
export function ffNetworkingResetState(state: FFNetworkingState): void {
	state.command = new FFstrbuf();
	state.timeout = 0;
	state.ipv6 = false;
	state.tfo = false;
	state.host = '';
	state.port = 0;
	state.sent = false;
}

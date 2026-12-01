// fastfetch 2.71.0 src/detection/localip/localip.h and the entry of
// localip_linux.c. Its first libc call is getifaddrs (), which Emscripten's
// musl answers through a netlink socket (src/network/getifaddrs.c,
// netlink.c) that the session kernel serves; the Guest interface has no such
// call, so nothing past it is translated and the detection stops there.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendC, ffStrbufAppendS } from '../../common/FFstrbuf';
import type { FFLocalIpOptions } from '../../modules/localip/localip';

export interface FFLocalIpResult { name: FFstrbuf; ipv4: FFstrbuf; ipv6: FFstrbuf; mac: FFstrbuf; flags: FFstrbuf; mtu: number; speed: number; defaultRoute: number }
export interface FFLocalIpNIFlag { flag: number; name: string }

export function ffLocalIpFillNIFlags(buf: FFstrbuf, flag: number, names: readonly FFLocalIpNIFlag[]): void {
	for (const nf of names) {
		if (!flag) break;
		if (flag & nf.flag) {
			if (buf.length > 0) ffStrbufAppendC(buf, ',');
			ffStrbufAppendS(buf, nf.name);
			flag &= ~nf.flag;
		}
	}
}

export async function ffDetectLocalIps(ff: FF, _options: FFLocalIpOptions, _results: FFLocalIpResult[]): Promise<string | null> {
	// musl's getifaddrs () opens a netlink socket first and returns -1 when
	// that fails
	if (!ff.guest.netlinkSocket()) return 'getifaddrs(&ifAddrStruct) failed';
	throw Error('PENDING Guest gap: getifaddrs (netlink RTM_GETLINK / RTM_GETADDR)');
}

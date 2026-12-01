// fastfetch 2.71.0 src/detection/dns/dns.h and dns_linux.c. fopen + getline is
// one read of the whole file split into getline's lines.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufEqualS, ffStrbufTrimRightSpace } from '../../common/FFstrbuf';
import { ffStrContainsC, ffStrStartsWith } from '../../common/strutil';
import { cstr } from '../../common/libc';
import { FF_DNS_TYPE_IPV4_BIT, FF_DNS_TYPE_IPV6_BIT, type FFDNSOptions } from '../../modules/dns/option';

function getlines(text: string): string[] {
	const out: string[] = [];
	let i = 0;
	while (i < text.length) {
		const j = text.indexOf('\n', i);
		if (j < 0) { out.push(text.slice(i)); break; }
		out.push(text.slice(i, j + 1));
		i = j + 1;
	}
	return out;
}

async function detectDnsFromConf(ff: FF, path: string, options: FFDNSOptions, results: FFstrbuf[]): Promise<string | null> {
	const text = await ff.guest.readFile(path);
	if (text === null) return 'fopen(path, r) failed';
	if (results.length > 0) results.length = 0;
	for (const rawLine of getlines(text)) {
		// a NUL in the line ends the C string
		const line = cstr(rawLine);
		if (!ffStrStartsWith(line, 'nameserver')) continue;
		let p = 'nameserver'.length;
		while (line[p] === ' ' || line[p] === '\t') p++;
		if (p >= line.length) continue;
		let nameserver = line.slice(p);
		const comment = nameserver.indexOf('#');
		if (comment >= 0) nameserver = nameserver.slice(0, comment);
		if ((ffStrContainsC(nameserver, ':') && !(options.showType & FF_DNS_TYPE_IPV6_BIT)) ||
			(ffStrContainsC(nameserver, '.') && !(options.showType & FF_DNS_TYPE_IPV4_BIT))) continue;
		const item = new FFstrbuf(nameserver);
		results.push(item);
		ffStrbufTrimRightSpace(item);
	}
	return null;
}

export async function ffDetectDNS(ff: FF, options: FFDNSOptions, results: FFstrbuf[]): Promise<string | null> {
	const error = await detectDnsFromConf(ff, '/etc/resolv.conf', options, results);
	if (error !== null) return error;

	// Handle different DNS management services
	if (results.length === 1) {
		const firstEntry = results[0];
		if (ffStrbufEqualS(firstEntry, '127.0.0.53')) {
			// Managed by systemd-resolved
			if ((await detectDnsFromConf(ff, '/run/systemd/resolve/resolv.conf', options, results)) === null) return null;
		} else if (ffStrbufEqualS(firstEntry, '127.0.0.1')) {
			// Managed by NetworkManager
			if ((await detectDnsFromConf(ff, '/var/run/NetworkManager/resolv.conf', options, results)) === null) return null;
		}
	}
	if (results.length === 0) {
		if ((await detectDnsFromConf(ff, '/run/resolvconf/resolv.conf', options, results)) === null && results.length > 0) return null;
		if ((await detectDnsFromConf(ff, '/var/run/dnsmasq/resolv.conf', options, results)) === null && results.length > 0) return null;
		if ((await detectDnsFromConf(ff, '/etc/resolv.conf.openresolv', options, results)) === null && results.length > 0) return null;
	}
	return null;
}

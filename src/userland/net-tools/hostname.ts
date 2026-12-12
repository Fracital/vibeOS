// Debian hostname 3.23 hostname(1). The name comes from /etc/hostname when it exists, else from the
// page network state, so it matches what ipconfig shows in cmd.exe. Setting it needs CAP_SYS_ADMIN,
// which no vibeOS process has.
import type { CommandResult } from '../coreutils/common';
import type { NetworkSnapshot } from '../../dom/networkState';
import { interfaces } from './netinfo';

export interface HostnameIO {
	snapshot(): NetworkSnapshot;
	// contents of /etc/hostname, null when the file is missing
	readEtcHostname(): Promise<string | null>;
}

const USAGE =
	'Usage: hostname [-b] {hostname|-F file}         set host name (from file)\n' +
	'       hostname [-a|-A|-d|-f|-i|-I|-s|-y]       display formatted name\n' +
	'       hostname                                 display host name\n\n' +
	'       {yp,nis,}domainname {nisdomain|-F file}  set NIS domain name (from file)\n' +
	'       {yp,nis,}domainname                      display NIS domain name\n\n' +
	'       dnsdomainname                            display dns domain name\n\n' +
	'       hostname -V|--version|-h|--help          print info and exit\n\n' +
	'Program name:\n' +
	'       {yp,nis,}domainname=hostname -y\n' +
	'       dnsdomainname=hostname -d\n\n' +
	'Program options:\n' +
	'    -a, --alias            alias names\n' +
	'    -A, --all-fqdns        all long host names (FQDNs)\n' +
	'    -b, --boot             set default hostname if none available\n' +
	'    -d, --domain           DNS domain name\n' +
	'    -f, --fqdn, --long     long host name (FQDN)\n' +
	'    -F, --file             read host name or NIS domain name from given file\n' +
	'    -i, --ip-address       addresses for the host name\n' +
	'    -I, --all-ip-addresses all addresses for the host\n' +
	'    -s, --short            short host name\n' +
	'    -y, --yp, --nis        NIS/YP domain name\n\n' +
	'Description:\n' +
	'   This command can get or set the host name or the NIS domain name. You can\n' +
	'   also get the DNS domain or the FQDN (fully qualified domain name).\n' +
	'   Unless you are using bind or NIS for host lookups you can change the\n' +
	'   FQDN (Fully Qualified Domain Name) and the DNS domain name (which is\n' +
	'   part of the FQDN) in the /etc/hosts file.\n';

const LONG: Record<string, string> = {
	alias: 'a',
	'all-fqdns': 'A',
	boot: 'b',
	domain: 'd',
	fqdn: 'f',
	long: 'f',
	file: 'F',
	'ip-address': 'i',
	'all-ip-addresses': 'I',
	short: 's',
	yp: 'y',
	nis: 'y',
	version: 'V',
	help: 'h',
};

export async function main(argv: readonly string[], io: HostnameIO): Promise<CommandResult> {
	let mode = '';
	const operands: string[] = [];
	for (const arg of argv) {
		if (arg.startsWith('--')) {
			const name = arg.slice(2);
			const hit = Object.hasOwn(LONG, name) ? name : Object.keys(LONG).find((k) => k.startsWith(name));
			if (!hit || !name) return { status: 1, stdout: '', stderr: `hostname: unrecognized option '${arg}'\n${USAGE}` };
			mode = LONG[hit];
		} else if (arg.startsWith('-') && arg.length > 1) {
			for (const c of arg.slice(1)) {
				if (!'aAbdfFiIsyVh'.includes(c)) return { status: 1, stdout: '', stderr: `hostname: invalid option -- '${c}'\n${USAGE}` };
				mode = c;
			}
		} else operands.push(arg);
	}
	if (mode === 'h') return { status: 0, stdout: USAGE, stderr: '' };
	if (mode === 'V') return { status: 0, stdout: 'hostname 3.23\n', stderr: '' };
	if (operands.length > 0 || mode === 'F' || mode === 'b') {
		return { status: 1, stdout: '', stderr: 'hostname: you must be root to change the host name\n' };
	}
	const s = io.snapshot();
	const etc = (await io.readEtcHostname())?.split('\n')[0].trim();
	const name = etc || s.hostname || 'localhost';
	const dot = name.indexOf('.');
	const line = (text: string): CommandResult => ({ status: 0, stdout: text + '\n', stderr: '' });
	switch (mode) {
		case 's':
			return line(dot >= 0 ? name.slice(0, dot) : name);
		case 'd':
			return line(dot >= 0 ? name.slice(dot + 1) : '');
		case 'a':
			return line('');
		case 'f':
			return line(name);
		case 'A':
			return line(name + ' ');
		case 'i':
			return line(s.eth.ip);
		case 'I': {
			// every configured address but loopback and link-local, each followed by a space
			let out = '';
			for (const i of interfaces(s)) if (!i.loopback && i.ipv4) out += i.ipv4.addr + ' ';
			return line(out);
		}
		case 'y':
			return { status: 1, stdout: '', stderr: 'hostname: Local domain name not set\n' };
		default:
			return line(name);
	}
}

// net-tools 2.10 ifconfig(8) output (lib/interface.c ife_print_long and ife_print_short) for the
// interfaces in netinfo.ts. Read-only: changing an interface needs CAP_NET_ADMIN, which no vibeOS
// process has, so those forms fail the way an unprivileged ifconfig does.
//
// Colour: net-tools has none, but distro shells (and vida) expect one on a terminal. It follows the
// iproute2 `ip -c` palette so both tools read alike: interface names bold cyan, IPv4 magenta, IPv6
// blue, MAC yellow. It is on only for a TTY (or --color=always) and off whenever NO_COLOR is set.
import type { CommandResult } from '../coreutils/common';
import type { NetworkSnapshot } from '../../dom/networkState';
import { ifaceFlags, interfaces, type NetIface } from './netinfo';

export interface IfconfigIO {
	snapshot(): NetworkSnapshot;
	isatty(): boolean;
}

const BOLD_CYAN = '\x1b[1;36m';
const MAGENTA = '\x1b[35m';
const BLUE = '\x1b[34m';
const YELLOW = '\x1b[33m';
const RESET = '\x1b[0m';

// net-tools print_bytes_scaled: SI steps of 1000 with one truncated decimal
function scaled(bytes: number): string {
	const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'];
	let int = bytes;
	let frac = 0;
	let i = 0;
	while (int > 1000 && i < units.length - 1) {
		frac = int % 1000;
		int = Math.floor(int / 1000);
		i++;
	}
	return `${int}.${Math.floor(frac / 100)} ${units[i]}`;
}

function flagNames(i: NetIface): string {
	const names: string[] = [];
	if (i.up) names.push('UP');
	if (!i.loopback) names.push('BROADCAST');
	if (i.loopback) names.push('LOOPBACK');
	if (i.running) names.push('RUNNING');
	if (!i.loopback) names.push('MULTICAST');
	return `flags=${ifaceFlags(i)}<${names.join(',')}>`;
}

function shortFlags(i: NetIface): string {
	let f = '';
	if (!i.loopback) f += 'B';
	if (i.loopback) f += 'L';
	if (!i.loopback) f += 'M';
	if (i.running) f += 'R';
	if (i.up) f += 'U';
	return f;
}

function longEntry(i: NetIface, color: boolean): string {
	const c = (code: string, text: string): string => (color ? code + text + RESET : text);
	const pad = '        ';
	let out = `${c(BOLD_CYAN, i.name)}: ${flagNames(i)}  mtu ${i.mtu}\n`;
	if (i.ipv4) {
		out += `${pad}inet ${c(MAGENTA, i.ipv4.addr)}  netmask ${i.ipv4.mask}`;
		if (i.ipv4.brd) out += `  broadcast ${c(MAGENTA, i.ipv4.brd)}`;
		out += '\n';
	}
	for (const a of i.ipv6) {
		const scope = a.scope === 'host' ? '0x10<host>' : '0x20<link>';
		out += `${pad}inet6 ${c(BLUE, a.addr)}  prefixlen ${a.prefix}  scopeid ${scope}\n`;
	}
	if (i.loopback) out += `${pad}loop  txqueuelen 1000  (Local Loopback)\n`;
	else out += `${pad}ether ${c(YELLOW, i.mac)}  txqueuelen 1000  (Ethernet)\n`;
	out += `${pad}RX packets ${i.rxPackets}  bytes ${i.rxBytes} (${scaled(i.rxBytes)})\n`;
	out += `${pad}RX errors 0  dropped 0  overruns 0  frame 0\n`;
	out += `${pad}TX packets ${i.txPackets}  bytes ${i.txBytes} (${scaled(i.txBytes)})\n`;
	out += `${pad}TX errors 0  dropped 0 overruns 0  carrier 0  collisions 0\n`;
	return out + '\n';
}

function shortEntry(i: NetIface): string {
	const n = (v: number, w: number): string => String(v).padStart(w);
	return `${i.name.padEnd(8)} ${n(i.mtu, 5)} ${n(i.rxPackets, 8)} ${n(0, 6)} ${n(0, 6)} ${'0'.padEnd(6)} ${n(i.txPackets, 8)} ${n(0, 6)} ${n(0, 6)} ${n(0, 6)} ${shortFlags(i)}\n`;
}

const SHORT_HEADER = 'Iface      MTU    RX-OK RX-ERR RX-DRP RX-OVR    TX-OK TX-ERR TX-DRP TX-OVR Flg\n';

const USAGE =
	'Usage:\n' +
	'  ifconfig [-a] [-v] [-s] <interface> [[<AF>] <address>]\n' +
	'  [add <address>[/<prefixlen>]]\n' +
	'  [del <address>[/<prefixlen>]]\n' +
	'  [[-]broadcast [<address>]]  [[-]pointopoint [<address>]]\n' +
	'  [netmask <address>]  [dstaddr <address>]  [tunnel <address>]\n' +
	'  [hw <HW> <address>]  [mtu <NN>]\n' +
	'  [[-]trailers]  [[-]arp]  [[-]allmulti]\n' +
	'  [multicast]  [[-]promisc]\n' +
	'  [mem_start <NN>]  [io_addr <NN>]  [irq <NN>]  [media <type>]\n' +
	'  [txqueuelen <NN>]\n' +
	'  [[-]dynamic]\n' +
	'  [up|down] ...\n\n' +
	'  <HW>=Hardware Type.\n' +
	'  List of possible hardware types:\n' +
	'    loop (Local Loopback) ether (Ethernet)\n' +
	'  <AF>=Address family. Default: inet\n' +
	'  List of possible address families:\n' +
	'    inet (DARPA Internet) inet6 (IPv6)\n';

export function main(argv: readonly string[], io: IfconfigIO, env: Record<string, string> = {}): CommandResult {
	let short = false;
	let colorMode: 'auto' | 'always' | 'never' = 'auto';
	const rest: string[] = [];
	for (const arg of argv) {
		if (arg === '-a' || arg === '-v') continue;
		if (arg === '-s') short = true;
		else if (arg === '-h' || arg === '--help') return { status: 0, stdout: '', stderr: USAGE };
		else if (arg === '-V' || arg === '--version') return { status: 0, stdout: 'net-tools 2.10\nifconfig 1.62\n', stderr: '' };
		else if (arg === '--color' || arg === '--colour') colorMode = 'always';
		else if (/^--colou?r=(auto|always|never)$/.test(arg)) colorMode = arg.slice(arg.indexOf('=') + 1) as typeof colorMode;
		else if (arg.startsWith('-') && rest.length === 0) return { status: 1, stdout: '', stderr: USAGE };
		else rest.push(arg);
	}
	const color = !('NO_COLOR' in env) && !short && (colorMode === 'always' || (colorMode === 'auto' && io.isatty()));
	const ifs = interfaces(io.snapshot()).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
	let selected = ifs;
	if (rest.length > 0) {
		const found = ifs.find((i) => i.name === rest[0]);
		if (!found) {
			if (rest.length > 1) return { status: 1, stdout: '', stderr: 'SIOCSIFADDR: No such device\n' };
			return { status: 1, stdout: '', stderr: `${rest[0]}: error fetching interface information: Device not found\n` };
		}
		// any change (address, up, down, mtu) needs CAP_NET_ADMIN
		if (rest.length > 1) {
			const op = rest[1];
			const ioctl = op === 'up' || op === 'down' || /^-?(arp|promisc|allmulti|trailers|multicast|dynamic)$/.test(op) ? 'SIOCSIFFLAGS' : op === 'mtu' ? 'SIOCSIFMTU' : op === 'netmask' ? 'SIOCSIFNETMASK' : op === 'hw' ? 'SIOCSIFHWADDR' : 'SIOCSIFADDR';
			return { status: 1, stdout: '', stderr: `${ioctl}: Operation not permitted\n` };
		}
		selected = [found];
	}
	if (short) return { status: 0, stdout: SHORT_HEADER + selected.map(shortEntry).join(''), stderr: '' };
	return { status: 0, stdout: selected.map((i) => longEntry(i, color)).join(''), stderr: '' };
}

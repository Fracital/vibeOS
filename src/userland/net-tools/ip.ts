// iproute2 6.1 ip(8) for the interfaces in netinfo.ts: address, link, route, neigh and rule, in
// text, -brief, -oneline and -json (-pretty) form. Changes (add, del, set, flush) need
// CAP_NET_ADMIN, so they fail with the kernel's EPERM answer.
//
// Colour follows lib/color.c with its light palette: interface names cyan, MAC yellow, IPv4
// magenta, IPv6 blue, state UP green and DOWN red. As in iproute2 built with the default
// CONF_COLOR=never, colour is off unless -c is given; -c and -c=always force it, -c=auto colours a
// terminal only, and JSON output is never coloured.
import type { CommandResult } from '../coreutils/common';
import { ipFromString, type NetworkSnapshot } from '../../dom/networkState';
import { DHCP_LEASE_SEC, GUEST_UID, interfaces, neighbours, routeFor, routes, type NetIface, type NetRoute } from './netinfo';

export interface IpIO {
	snapshot(): NetworkSnapshot;
	isatty(): boolean;
}

const C_IFNAME = '\x1b[36m';
const C_MAC = '\x1b[33m';
const C_INET = '\x1b[35m';
const C_INET6 = '\x1b[34m';
const C_UP = '\x1b[32m';
const C_DOWN = '\x1b[31m';
const C_RESET = '\x1b[0m';

const USAGE =
	'Usage: ip [ OPTIONS ] OBJECT { COMMAND | help }\n' +
	'       ip [ -force ] -batch filename\n' +
	'where  OBJECT := { address | addrlabel | amt | fou | help | ila | ioam | l2tp | link |\n' +
	'                   macsec | maddress | monitor | mptcp | mroute | mrule |\n' +
	'                   neighbor | neighbour | netconf | netns | nexthop | ntable |\n' +
	'                   ntbl | route | rule | sr | stats | tap | tcpmetrics |\n' +
	'                   token | tunnel | tuntap | vrf | xfrm }\n' +
	'       OPTIONS := { -V[ersion] | -s[tatistics] | -d[etails] | -r[esolve] |\n' +
	'                    -h[uman-readable] | -iec | -j[son] | -p[retty] |\n' +
	'                    -f[amily] { inet | inet6 | mpls | bridge | link } |\n' +
	'                    -4 | -6 | -M | -B | -0 |\n' +
	'                    -l[oops] { maximum-addr-flush-attempts } | -echo | -br[ief] |\n' +
	'                    -o[neline] | -t[imestamp] | -ts[hort] | -b[atch] [filename] |\n' +
	'                    -rc[vbuf] [size] | -n[etns] name | -N[umeric] | -a[ll] |\n' +
	'                    -c[olor]}\n';

interface Opts {
	family: 0 | 4 | 6;
	brief: boolean;
	json: boolean;
	pretty: boolean;
	oneline: boolean;
	color: boolean;
}

// iproute2 matches(): the argument is a prefix of the full word
const matches = (arg: string, word: string): boolean => arg.length > 0 && word.startsWith(arg);

const FOREVER = 4294967295;

function linkFlags(i: NetIface): string[] {
	const f: string[] = [];
	if (i.up && !i.running) f.push('NO-CARRIER');
	if (i.loopback) f.push('LOOPBACK');
	else f.push('BROADCAST', 'MULTICAST');
	if (i.up) f.push('UP');
	if (i.running) f.push('LOWER_UP');
	return f;
}

class Out {
	text = '';
	constructor(private readonly color: boolean) {}
	c(code: string, s: string): string {
		return this.color ? code + s + C_RESET : s;
	}
	state(s: string): string {
		return s === 'UP' ? this.c(C_UP, s) : s === 'DOWN' ? this.c(C_DOWN, s) : s;
	}
}

function deviceError(name: string): CommandResult {
	return { status: 1, stdout: '', stderr: `Device "${name}" does not exist.\n` };
}

const EPERM: CommandResult = { status: 2, stdout: '', stderr: 'RTNETLINK answers: Operation not permitted\n' };

function jsonOut(value: unknown, o: Opts): CommandResult {
	return { status: 0, stdout: (o.pretty ? JSON.stringify(value, null, 4) : JSON.stringify(value)) + '\n', stderr: '' };
}

// show [dev] NAME, the only form that reads; anything else changes state
function parseShow(args: string[], extraShow: string[] = []): { dev: string | null; write: boolean; error: CommandResult | null } {
	let dev: string | null = null;
	let i = 0;
	if (args.length > 0) {
		const cmd = args[0];
		if (matches(cmd, 'show') || matches(cmd, 'list') || cmd === 'lst' || extraShow.includes(cmd)) i = 1;
		else if (cmd === 'help') return { dev: null, write: false, error: { status: 255, stdout: '', stderr: USAGE } };
		else if (/^(add|del|delete|change|replace|set|flush|append|prepend|save|restore|test)$/.test(cmd) || matches(cmd, 'flush')) {
			return { dev: null, write: true, error: null };
		}
	}
	for (; i < args.length; i++) {
		const a = args[i];
		if (a === 'dev') dev = args[++i] ?? null;
		else if (a === 'up' || a === 'scope' || a === 'to' || a === 'label' || a === 'type' || a === 'table') {
			if (a !== 'up') i++;
		} else if (!a.startsWith('-')) dev = a;
	}
	return { dev, write: false, error: null };
}

function addrJson(i: NetIface, o: Opts): Record<string, unknown> {
	const info: Record<string, unknown>[] = [];
	if (i.ipv4 && o.family !== 6) {
		const a: Record<string, unknown> = { family: 'inet', local: i.ipv4.addr, prefixlen: i.ipv4.prefix };
		if (i.ipv4.brd) a.broadcast = i.ipv4.brd;
		a.scope = i.ipv4.scope;
		if (i.ipv4.dynamic) a.dynamic = true;
		a.label = i.name;
		a.valid_life_time = i.ipv4.dynamic ? DHCP_LEASE_SEC : FOREVER;
		a.preferred_life_time = i.ipv4.dynamic ? DHCP_LEASE_SEC : FOREVER;
		info.push(a);
	}
	if (o.family !== 4) {
		for (const v6 of i.ipv6) info.push({ family: 'inet6', local: v6.addr, prefixlen: v6.prefix, scope: v6.scope, valid_life_time: FOREVER, preferred_life_time: FOREVER });
	}
	return { ...linkJson(i), addr_info: info };
}

function linkJson(i: NetIface): Record<string, unknown> {
	return {
		ifindex: i.index,
		ifname: i.name,
		flags: linkFlags(i),
		mtu: i.mtu,
		qdisc: i.qdisc,
		operstate: i.operstate,
		group: 'default',
		txqlen: 1000,
		link_type: i.loopback ? 'loopback' : 'ether',
		address: i.mac,
		broadcast: i.brdMac,
	};
}

function headerLine(i: NetIface, out: Out): string {
	return `${i.index}: ${out.c(C_IFNAME, i.name)}: <${linkFlags(i).join(',')}> mtu ${i.mtu} qdisc ${i.qdisc} state ${out.state(i.operstate)} group default qlen 1000`;
}

function linkLine(i: NetIface, out: Out): string {
	return `    link/${i.loopback ? 'loopback' : 'ether'} ${out.c(C_MAC, i.mac)} brd ${out.c(C_MAC, i.brdMac)}`;
}

function addrLines(i: NetIface, o: Opts, out: Out): string[] {
	const lines: string[] = [];
	if (i.ipv4 && o.family !== 6) {
		const a = i.ipv4;
		let l = `    inet ${out.c(C_INET, a.addr)}/${a.prefix} `;
		if (a.brd) l += `brd ${out.c(C_INET, a.brd)} `;
		l += `scope ${a.scope} ${a.dynamic ? 'dynamic ' : ''}${i.name}`;
		lines.push(l);
		const lft = a.dynamic ? `${DHCP_LEASE_SEC}sec` : 'forever';
		lines.push(`       valid_lft ${lft} preferred_lft ${lft}`);
	}
	if (o.family !== 4) {
		for (const v6 of i.ipv6) {
			lines.push(`    inet6 ${out.c(C_INET6, v6.addr)}/${v6.prefix} scope ${v6.scope} `);
			lines.push('       valid_lft forever preferred_lft forever');
		}
	}
	return lines;
}

function doAddress(args: string[], s: NetworkSnapshot, o: Opts): CommandResult {
	const p = parseShow(args);
	if (p.error) return p.error;
	if (p.write) return EPERM;
	let ifs = interfaces(s);
	if (p.dev) {
		ifs = ifs.filter((i) => i.name === p.dev);
		if (ifs.length === 0) return deviceError(p.dev);
	}
	// a family filter drops interfaces with no address of that family
	if (o.family === 4) ifs = ifs.filter((i) => i.ipv4);
	if (o.family === 6) ifs = ifs.filter((i) => i.ipv6.length > 0);
	if (o.json) return jsonOut(ifs.map((i) => addrJson(i, o)), o);
	const out = new Out(o.color);
	for (const i of ifs) {
		if (o.brief) {
			const addrs: string[] = [];
			if (i.ipv4 && o.family !== 6) addrs.push(out.c(C_INET, `${i.ipv4.addr}/${i.ipv4.prefix}`) + ' ');
			if (o.family !== 4) for (const v6 of i.ipv6) addrs.push(out.c(C_INET6, `${v6.addr}/${v6.prefix}`) + ' ');
			out.text += `${out.c(C_IFNAME, i.name.padEnd(16))} ${briefState(i, out)} ${addrs.join('')}\n`;
			continue;
		}
		if (o.oneline) {
			const lines = addrLines(i, o, out);
			for (let k = 0; k < lines.length; k += 2) {
				out.text += `${i.index}: ${out.c(C_IFNAME, i.name)}${lines[k]}\\${lines[k + 1]}\n`;
			}
			continue;
		}
		out.text += headerLine(i, out) + '\n' + linkLine(i, out) + '\n';
		for (const l of addrLines(i, o, out)) out.text += l + '\n';
	}
	return { status: 0, stdout: out.text, stderr: '' };
}

function briefState(i: NetIface, out: Out): string {
	const padded = i.operstate.padEnd(14);
	return i.operstate === 'UP' ? out.c(C_UP, padded) : i.operstate === 'DOWN' ? out.c(C_DOWN, padded) : padded;
}

function doLink(args: string[], s: NetworkSnapshot, o: Opts): CommandResult {
	const p = parseShow(args);
	if (p.error) return p.error;
	if (p.write) return EPERM;
	let ifs = interfaces(s);
	if (p.dev) {
		ifs = ifs.filter((i) => i.name === p.dev);
		if (ifs.length === 0) return deviceError(p.dev);
	}
	if (o.json) return jsonOut(ifs.map(linkJson), o);
	const out = new Out(o.color);
	for (const i of ifs) {
		if (o.brief) out.text += `${out.c(C_IFNAME, i.name.padEnd(16))} ${briefState(i, out)} ${out.c(C_MAC, i.mac)} <${linkFlags(i).join(',')}> \n`;
		else if (o.oneline) out.text += `${headerLine(i, out)}\\${linkLine(i, out)}\n`;
		else out.text += headerLine(i, out) + '\n' + linkLine(i, out) + '\n';
	}
	return { status: 0, stdout: out.text, stderr: '' };
}

function routeText(r: NetRoute, out: Out): string {
	let l = r.dst === 'default' ? 'default ' : `${out.c(C_INET, `${r.dst}/${r.prefix}`)} `;
	if (r.gateway) l += `via ${out.c(C_INET, r.gateway)} `;
	l += `dev ${out.c(C_IFNAME, r.dev)} proto ${r.proto} `;
	if (r.scope) l += `scope ${r.scope} `;
	l += `src ${out.c(C_INET, r.src)} `;
	if (r.metric !== null) l += `metric ${r.metric} `;
	return l;
}

function routeJson(r: NetRoute): Record<string, unknown> {
	const j: Record<string, unknown> = { dst: r.dst === 'default' ? 'default' : `${r.dst}/${r.prefix}` };
	if (r.gateway) j.gateway = r.gateway;
	j.dev = r.dev;
	j.protocol = r.proto;
	if (r.scope) j.scope = r.scope;
	j.prefsrc = r.src;
	if (r.metric !== null) j.metric = r.metric;
	j.flags = [];
	return j;
}

function doRoute(args: string[], s: NetworkSnapshot, o: Opts): CommandResult {
	const out = new Out(o.color);
	if (args.length > 0 && matches(args[0], 'get')) {
		const target = args.slice(1).find((a) => a !== 'to');
		if (!target) return { status: 255, stdout: '', stderr: 'need at least a destination address\n' };
		if (!/^\d+\.\d+\.\d+\.\d+$/.test(target) || ipFromString(target) === 0 && target !== '0.0.0.0') {
			return { status: 1, stdout: '', stderr: `Error: inet prefix is expected rather than "${target}".\n` };
		}
		const r = routeFor(s, target);
		if (r.local) {
			if (o.json) return jsonOut([{ type: 'local', dst: target, dev: 'lo', prefsrc: r.src, flags: [], uid: GUEST_UID, cache: ['local'] }], o);
			return { status: 0, stdout: `local ${out.c(C_INET, target)} dev ${out.c(C_IFNAME, 'lo')} src ${out.c(C_INET, r.src)} uid ${GUEST_UID} \n    cache <local> \n`, stderr: '' };
		}
		if (!r.route) return { status: 2, stdout: '', stderr: 'RTNETLINK answers: Network is unreachable\n' };
		if (o.json) {
			const j: Record<string, unknown> = { dst: target };
			if (r.route.gateway) j.gateway = r.route.gateway;
			Object.assign(j, { dev: r.route.dev, prefsrc: r.src, flags: [], uid: GUEST_UID, cache: [] });
			return jsonOut([j], o);
		}
		let l = `${out.c(C_INET, target)} `;
		if (r.route.gateway) l += `via ${out.c(C_INET, r.route.gateway)} `;
		l += `dev ${out.c(C_IFNAME, r.route.dev)} src ${out.c(C_INET, r.src)} uid ${GUEST_UID} \n    cache \n`;
		return { status: 0, stdout: l, stderr: '' };
	}
	const p = parseShow(args);
	if (p.error) return p.error;
	if (p.write) return EPERM;
	if (o.family === 6) {
		const v6 = interfaces(s).filter((i) => !i.loopback && i.ipv6.length > 0);
		if (o.json) return jsonOut(v6.map((i) => ({ dst: 'fe80::/64', dev: i.name, protocol: 'kernel', metric: 256, flags: [], pref: 'medium' })), o);
		return { status: 0, stdout: v6.map((i) => `${out.c(C_INET6, 'fe80::/64')} dev ${out.c(C_IFNAME, i.name)} proto kernel metric 256 pref medium\n`).join(''), stderr: '' };
	}
	let rs = routes(s);
	if (p.dev) rs = rs.filter((r) => r.dev === p.dev);
	if (o.json) return jsonOut(rs.map(routeJson), o);
	return { status: 0, stdout: rs.map((r) => routeText(r, out) + '\n').join(''), stderr: '' };
}

function doNeigh(args: string[], s: NetworkSnapshot, o: Opts): CommandResult {
	const p = parseShow(args);
	if (p.error) return p.error;
	if (p.write) return EPERM;
	if (o.family === 6) return o.json ? jsonOut([], o) : { status: 0, stdout: '', stderr: '' };
	let ns = neighbours(s);
	if (p.dev) ns = ns.filter((n) => n.dev === p.dev);
	if (o.json) return jsonOut(ns.map((n) => ({ dst: n.addr, dev: n.dev, lladdr: n.lladdr, state: ['REACHABLE'] })), o);
	const out = new Out(o.color);
	return { status: 0, stdout: ns.map((n) => `${out.c(C_INET, n.addr)} dev ${out.c(C_IFNAME, n.dev)} lladdr ${out.c(C_MAC, n.lladdr)} REACHABLE\n`).join(''), stderr: '' };
}

function doRule(args: string[], o: Opts): CommandResult {
	const p = parseShow(args);
	if (p.error) return p.error;
	if (p.write) return EPERM;
	const rules: Array<[number, string]> = [[0, 'local'], [32766, 'main'], [32767, 'default']];
	if (o.json) return jsonOut(rules.map(([priority, table]) => ({ priority, src: 'all', table })), o);
	return { status: 0, stdout: rules.map(([prio, table]) => `${prio}:\tfrom all lookup ${table}\n`).join(''), stderr: '' };
}

export function main(argv: readonly string[], io: IpIO, env: Record<string, string> = {}): CommandResult {
	const o: Opts = { family: 0, brief: false, json: false, pretty: false, oneline: false, color: false };
	let colorMode: 'never' | 'always' | 'auto' = 'never';
	let i = 0;
	for (; i < argv.length; i++) {
		let a = argv[i];
		if (!a.startsWith('-') || a === '-') break;
		if (a.startsWith('--')) a = a.slice(1);
		if (a === '-4') o.family = 4;
		else if (a === '-6') o.family = 6;
		else if (a === '-0' || a === '-B' || a === '-M') return { status: 0, stdout: '', stderr: '' };
		else if (matches(a.slice(1), 'family') && a.length > 1 && a !== '-') {
			const fam = argv[++i];
			if (fam === 'inet') o.family = 4;
			else if (fam === 'inet6') o.family = 6;
			else if (fam === undefined) return { status: 255, stdout: '', stderr: 'Command line is not complete. Try option "help"\n' };
		} else if (a === '-br' || matches(a.slice(1), 'brief') && a.length >= 3) o.brief = true;
		else if (a === '-j' || (a.length >= 3 && matches(a.slice(1), 'json'))) o.json = true;
		else if (a === '-p' || (a.length >= 3 && matches(a.slice(1), 'pretty'))) o.pretty = true;
		else if (a === '-o' || (a.length >= 3 && matches(a.slice(1), 'oneline'))) o.oneline = true;
		else if (/^-c(olor|olour)?$/.test(a) || /^-c(olor|olour)?=always$/.test(a)) colorMode = 'always';
		else if (/^-c(olor|olour)?=auto$/.test(a)) colorMode = 'auto';
		else if (/^-c(olor|olour)?=never$/.test(a)) colorMode = 'never';
		else if (a === '-V' || matches(a.slice(1), 'Version')) return { status: 0, stdout: 'ip utility, iproute2-6.1.0, libbpf 1.1.0\n', stderr: '' };
		else if (a.length >= 4 && matches(a.slice(1), 'help')) return { status: 255, stdout: '', stderr: USAGE };
		else if (/^-(s|stats|statistics|d|details|r|resolve|N|numeric|a|all|t|timestamp|ts|tshort|iec|echo|h|human|human-readable)$/.test(a)) continue;
		else return { status: 255, stdout: '', stderr: `Option "${argv[i]}" is unknown, try "ip -help".\n` };
	}
	o.color = !o.json && (colorMode === 'always' || (colorMode === 'auto' && io.isatty() && !('NO_COLOR' in env)));
	const object = argv[i];
	const rest = argv.slice(i + 1);
	if (object === undefined) return { status: 255, stdout: '', stderr: USAGE };
	const s = io.snapshot();
	if (matches(object, 'address')) return doAddress(rest, s, o);
	if (matches(object, 'link')) return doLink(rest, s, o);
	if (matches(object, 'route')) return doRoute(rest, s, o);
	if (object.length >= 2 && matches(object, 'rule')) return doRule(rest, o);
	if (matches(object, 'neighbour') || matches(object, 'neighbor')) return doNeigh(rest, s, o);
	if (matches(object, 'help')) return { status: 255, stdout: '', stderr: USAGE };
	return { status: 1, stdout: '', stderr: `Object "${object}" is unknown, try "ip help".\n` };
}

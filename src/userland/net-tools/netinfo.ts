// The interface model ifconfig, ip, hostname, /proc/net and /sys/class/net print, built from the
// page network state (src/dom/networkState.ts): lo, eth0 (the NIC behind the Wisp relay) and vlan0
// (the relay's virtual LAN). Indexes follow the order a Linux kernel registers them: 1 lo, 2 eth0,
// 3 vlan0.
import {
	activeVlan,
	emptyVlanState,
	ipFromString,
	ipToString,
	linkLocalFromMac,
	maskToPrefix,
	prefixMask,
	vlanIsUp,
	vlanMac,
	ETH_MTU,
	VLAN_MTU,
	type NetworkSnapshot,
} from '../../dom/networkState';

export interface Ipv4Addr {
	addr: string;
	prefix: number;
	mask: string;
	brd: string | null;
	scope: 'host' | 'global';
	dynamic: boolean;
}

export interface Ipv6Addr {
	addr: string;
	hex: string;
	prefix: number;
	scope: 'host' | 'link';
}

export interface NetIface {
	index: number;
	name: string;
	loopback: boolean;
	// IFF_UP (administratively up) and IFF_RUNNING / LOWER_UP (carrier)
	up: boolean;
	running: boolean;
	mtu: number;
	mac: string;
	brdMac: string;
	ipv4: Ipv4Addr | null;
	ipv6: Ipv6Addr[];
	qdisc: string;
	operstate: 'UP' | 'DOWN' | 'UNKNOWN';
	rxBytes: number;
	rxPackets: number;
	txBytes: number;
	txPackets: number;
}

export interface NetRoute {
	dst: string;
	prefix: number;
	gateway: string | null;
	dev: string;
	proto: 'dhcp' | 'kernel';
	scope: 'link' | null;
	src: string;
	metric: number | null;
}

export interface NetNeigh {
	addr: string;
	dev: string;
	lladdr: string;
}

// slirp style gateway MAC, as QEMU user networking answers ARP for 10.0.2.2
export const GATEWAY_MAC = '52:55:0a:00:02:02';
export const GUEST_UID = 1000;
// DHCP lease the relay bridge hands out, reported as valid_lft by ip addr
export const DHCP_LEASE_SEC = 86400;

const IFF_UP = 0x1;
const IFF_BROADCAST = 0x2;
const IFF_LOOPBACK = 0x8;
const IFF_RUNNING = 0x40;
const IFF_MULTICAST = 0x1000;

export function broadcastOf(ip: string, prefix: number): string {
	const mask = prefixMask(prefix);
	return ipToString((ipFromString(ip) & mask) | (~mask >>> 0));
}

export function networkOf(ip: string, prefix: number): string {
	return ipToString(ipFromString(ip) & prefixMask(prefix));
}

export function interfaces(s: NetworkSnapshot): NetIface[] {
	const lo: NetIface = {
		index: 1,
		name: 'lo',
		loopback: true,
		up: true,
		running: true,
		mtu: 65536,
		mac: '00:00:00:00:00:00',
		brdMac: '00:00:00:00:00:00',
		ipv4: { addr: '127.0.0.1', prefix: 8, mask: '255.0.0.0', brd: null, scope: 'host', dynamic: false },
		ipv6: [{ addr: '::1', hex: '00000000000000000000000000000001', prefix: 128, scope: 'host' }],
		qdisc: 'noqueue',
		operstate: 'UNKNOWN',
		rxBytes: 0,
		rxPackets: 0,
		txBytes: 0,
		txPackets: 0,
	};
	const e = s.eth;
	const ethPrefix = maskToPrefix(e.mask) || 24;
	const ethLl = linkLocalFromMac(e.mac);
	const eth0: NetIface = {
		index: 2,
		name: 'eth0',
		loopback: false,
		up: true,
		running: true,
		mtu: e.mtu || ETH_MTU,
		mac: e.mac.toLowerCase().replace(/-/g, ':'),
		brdMac: 'ff:ff:ff:ff:ff:ff',
		ipv4: { addr: e.ip, prefix: ethPrefix, mask: ipToString(prefixMask(ethPrefix)), brd: broadcastOf(e.ip, ethPrefix), scope: 'global', dynamic: true },
		ipv6: [{ addr: ethLl.text, hex: ethLl.hex, prefix: 64, scope: 'link' }],
		qdisc: 'fq_codel',
		operstate: 'UP',
		rxBytes: e.rxBytes,
		rxPackets: e.rxPackets,
		txBytes: e.txBytes,
		txPackets: e.txPackets,
	};
	const v = activeVlan(s) ?? emptyVlanState('host');
	const joined = vlanIsUp(v);
	const mac = vlanMac(v);
	const ll = linkLocalFromMac(mac);
	const vip = ipToString(v.vip);
	const vlan0: NetIface = {
		index: 3,
		name: 'vlan0',
		loopback: false,
		up: true,
		running: joined,
		mtu: VLAN_MTU,
		mac,
		brdMac: 'ff:ff:ff:ff:ff:ff',
		ipv4: joined
			? { addr: vip, prefix: v.prefixLen, mask: ipToString(prefixMask(v.prefixLen)), brd: broadcastOf(vip, v.prefixLen), scope: 'global', dynamic: false }
			: null,
		ipv6: joined ? [{ addr: ll.text, hex: ll.hex, prefix: 64, scope: 'link' }] : [],
		qdisc: 'noqueue',
		operstate: joined ? 'UP' : 'DOWN',
		rxBytes: v.rxBytes,
		rxPackets: v.rxPackets,
		txBytes: v.txBytes,
		txPackets: v.txPackets,
	};
	return [lo, eth0, vlan0];
}

export function ifaceFlags(i: NetIface): number {
	let f = i.up ? IFF_UP : 0;
	f |= i.loopback ? IFF_LOOPBACK : IFF_BROADCAST | IFF_MULTICAST;
	if (i.running) f |= IFF_RUNNING;
	return f;
}

export function routes(s: NetworkSnapshot): NetRoute[] {
	const e = s.eth;
	const prefix = maskToPrefix(e.mask) || 24;
	const out: NetRoute[] = [
		{ dst: 'default', prefix: 0, gateway: e.gateway, dev: 'eth0', proto: 'dhcp', scope: null, src: e.ip, metric: 100 },
		{ dst: networkOf(e.ip, prefix), prefix, gateway: null, dev: 'eth0', proto: 'kernel', scope: 'link', src: e.ip, metric: 100 },
	];
	const v = activeVlan(s);
	if (vlanIsUp(v)) {
		out.push({ dst: ipToString(v.prefix & prefixMask(v.prefixLen)), prefix: v.prefixLen, gateway: null, dev: 'vlan0', proto: 'kernel', scope: 'link', src: ipToString(v.vip), metric: null });
	}
	return out;
}

export function neighbours(s: NetworkSnapshot): NetNeigh[] {
	const out: NetNeigh[] = [{ addr: s.eth.gateway, dev: 'eth0', lladdr: GATEWAY_MAC }];
	const v = activeVlan(s);
	if (vlanIsUp(v)) {
		for (const m of v.members) {
			out.push({ addr: ipToString(m.vip), dev: 'vlan0', lladdr: vlanMac({ ...emptyVlanState(v.source), playerId: m.playerId, vip: m.vip }) });
		}
	}
	return out;
}

// the route `ip route get` and connect() pick for a destination
export function routeFor(s: NetworkSnapshot, addr: string): { local: boolean; route: NetRoute | null; src: string } {
	const ip = ipFromString(addr);
	if ((ip >>> 24) === 127) return { local: true, route: null, src: '127.0.0.1' };
	const ifs = interfaces(s);
	for (const i of ifs) if (i.ipv4 && i.ipv4.addr === addr && !i.loopback) return { local: true, route: null, src: addr };
	let best: NetRoute | null = null;
	for (const r of routes(s)) {
		if (r.dst !== 'default' && ((ip & prefixMask(r.prefix)) >>> 0) !== ipFromString(r.dst)) continue;
		if (!best || r.prefix > best.prefix) best = r;
	}
	return { local: false, route: best, src: best?.src ?? s.eth.ip };
}

// ---- /proc/net and /sys/class/net ----

function hexLe(ip: string): string {
	const n = ipFromString(ip);
	// the kernel prints a network-order u32 read as a little-endian integer
	const le = (((n & 0xff) << 24) | (((n >>> 8) & 0xff) << 16) | (((n >>> 16) & 0xff) << 8) | (n >>> 24)) >>> 0;
	return le.toString(16).toUpperCase().padStart(8, '0');
}

export function procNetDev(s: NetworkSnapshot): string {
	let out =
		'Inter-|   Receive                                                |  Transmit\n' +
		' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed\n';
	const n = (v: number, w: number): string => String(v).padStart(w);
	for (const i of interfaces(s)) {
		out +=
			i.name.padStart(6) + ':' + n(i.rxBytes, 8) + ' ' + n(i.rxPackets, 7) + ' ' + n(0, 4) + ' ' + n(0, 4) + ' ' + n(0, 4) + ' ' + n(0, 5) + ' ' + n(0, 10) + ' ' + n(0, 9) + ' ' +
			n(i.txBytes, 8) + ' ' + n(i.txPackets, 7) + ' ' + n(0, 4) + ' ' + n(0, 4) + ' ' + n(0, 4) + ' ' + n(0, 5) + ' ' + n(0, 7) + ' ' + n(0, 10) + '\n';
	}
	return out;
}

export function procNetRoute(s: NetworkSnapshot): string {
	const pad = (line: string): string => line.padEnd(127) + '\n';
	let out = pad('Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT');
	for (const r of routes(s)) {
		const flags = 0x1 | (r.gateway ? 0x2 : 0);
		const dst = r.dst === 'default' ? '00000000' : hexLe(r.dst);
		const gw = r.gateway ? hexLe(r.gateway) : '00000000';
		const mask = hexLe(ipToString(prefixMask(r.prefix)));
		out += pad(`${r.dev}\t${dst}\t${gw}\t${flags.toString(16).toUpperCase().padStart(4, '0')}\t0\t0\t${r.metric ?? 0}\t${mask}\t0\t0\t0`);
	}
	return out;
}

export function procNetIfInet6(s: NetworkSnapshot): string {
	let out = '';
	for (const i of interfaces(s)) {
		for (const a of i.ipv6) {
			const scope = a.scope === 'host' ? 0x10 : 0x20;
			const hex2 = (v: number): string => v.toString(16).padStart(2, '0');
			// IFA_F_PERMANENT
			out += `${a.hex} ${hex2(i.index)} ${hex2(a.prefix)} ${hex2(scope)} ${hex2(0x80)} ${i.name.padStart(8)}\n`;
		}
	}
	return out;
}

export function procNetArp(s: NetworkSnapshot): string {
	let out = 'IP address       HW type     Flags       HW address            Mask     Device\n';
	for (const n of neighbours(s)) {
		out += n.addr.padEnd(16) + ' 0x1         0x2         ' + n.lladdr + '     *        ' + n.dev + '\n';
	}
	return out;
}

export const PROC_NET_TCP = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n';
export const PROC_NET_UDP = '   sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops\n';
export const PROC_NET_TCP6 =
	'  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n';
export const PROC_NET_UDP6 =
	'  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops\n';

// every /proc/net file, by name
export function procNetFiles(s: () => NetworkSnapshot): Record<string, () => string> {
	return {
		dev: () => procNetDev(s()),
		route: () => procNetRoute(s()),
		if_inet6: () => procNetIfInet6(s()),
		arp: () => procNetArp(s()),
		tcp: () => PROC_NET_TCP,
		udp: () => PROC_NET_UDP,
		tcp6: () => PROC_NET_TCP6,
		udp6: () => PROC_NET_UDP6,
	};
}

// /sys/class/net/<iface> entries in the sysTree shape (null is a directory)
export function sysClassNet(s: NetworkSnapshot): Record<string, string | null> {
	const tree: Record<string, string | null> = {};
	for (const i of interfaces(s)) {
		const base = '/sys/class/net/' + i.name;
		const sysFlags = ifaceFlags(i) & ~IFF_RUNNING;
		tree[base] = null;
		tree[base + '/address'] = i.mac + '\n';
		tree[base + '/broadcast'] = i.brdMac + '\n';
		tree[base + '/mtu'] = i.mtu + '\n';
		tree[base + '/operstate'] = i.operstate.toLowerCase() + '\n';
		tree[base + '/carrier'] = (i.running ? '1' : '0') + '\n';
		tree[base + '/flags'] = '0x' + sysFlags.toString(16) + '\n';
		tree[base + '/ifindex'] = i.index + '\n';
		tree[base + '/iflink'] = i.index + '\n';
		tree[base + '/type'] = (i.loopback ? 772 : 1) + '\n';
		tree[base + '/tx_queue_len'] = '1000\n';
		tree[base + '/statistics'] = null;
		const stats: Record<string, number> = {
			rx_bytes: i.rxBytes,
			rx_packets: i.rxPackets,
			tx_bytes: i.txBytes,
			tx_packets: i.txPackets,
			rx_errors: 0,
			tx_errors: 0,
			rx_dropped: 0,
			tx_dropped: 0,
			collisions: 0,
			multicast: 0,
		};
		for (const [k, v] of Object.entries(stats)) tree[base + '/statistics/' + k] = v + '\n';
	}
	return tree;
}

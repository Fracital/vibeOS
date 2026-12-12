// What every network tool in the page reports: ipconfig in cmd.exe, ifconfig and ip in the Linux
// shell, /proc/net and Node's os.networkInterfaces. Two adapters: eth0, the virtual NIC behind the
// Wisp relay (10.0.2.15, gateway 10.0.2.2), and vlan0, the address the relay's virtual LAN (holyWisp
// extension 0xE6) assigned. The HLE Winsock mux (src/nt/x86hle/wispStream.ts) joins the vLAN for the
// page; a vibeDOS guest bridge (src/dos/wispNet.ts) publishes its own join as the 'vm' adapter.
// State crosses workers over a BroadcastChannel, so a cmd window on the main thread sees a join made
// by an HLE worker.

export type VlanLinkState = 'off' | 'connecting' | 'joined' | 'refused' | 'released' | 'left' | 'unsupported' | 'down';

export interface VlanMemberInfo {
	memberId: number;
	// host byte order, as wispV2.vipFrom returns it
	vip: number;
	name: string;
	playerId: string;
}

export interface VlanAdapterState {
	source: 'host' | 'vm';
	state: VlanLinkState;
	relayUrl: string;
	room: string;
	name: string;
	vip: number;
	prefix: number;
	prefixLen: number;
	memberId: number;
	playerId: string;
	membersMax: number;
	ownerMemberId: number;
	roomFlags: number;
	members: VlanMemberInfo[];
	listeners: Array<{ proto: 'tcp' | 'udp'; port: number }>;
	rxBytes: number;
	rxPackets: number;
	txBytes: number;
	txPackets: number;
	// relay REFUSED reason or close reason, for ipconfig /renew and ifconfig to explain a down link
	lastError: string;
	updatedAt: number;
}

export interface EthAdapterState {
	ip: string;
	mask: string;
	gateway: string;
	dns: string;
	mac: string;
	mtu: number;
	rxBytes: number;
	rxPackets: number;
	txBytes: number;
	txPackets: number;
}

export interface NetworkSnapshot {
	hostname: string;
	eth: EthAdapterState;
	vlan: VlanAdapterState | null;
	vmVlan: VlanAdapterState | null;
}

export interface VlanController {
	// connect and JOIN when not joined yet
	ensure(): void;
	// LEAVE: the adapter drops its address
	release(): void;
	// LEAVE and JOIN again (reconnecting first when the relay link is down) for a fresh ASSIGN
	renew(): void;
}

export const VLAN_MTU = 1400;
export const ETH_MTU = 1500;

const CHANNEL = 'vibeos-netstate';

const state: NetworkSnapshot = {
	hostname: 'vibeos',
	eth: {
		ip: '10.0.2.15',
		mask: '255.255.255.0',
		gateway: '10.0.2.2',
		dns: '10.0.2.3',
		mac: '52:54:00:12:34:56',
		mtu: ETH_MTU,
		rxBytes: 0,
		rxPackets: 0,
		txBytes: 0,
		txPackets: 0,
	},
	vlan: null,
	vmVlan: null,
};

const listeners = new Set<(s: NetworkSnapshot) => void>();
let controller: VlanController | null = null;
let channel: BroadcastChannel | null = null;

function openChannel(): BroadcastChannel | null {
	if (channel) return channel;
	if (typeof BroadcastChannel !== 'function') return null;
	try {
		channel = new BroadcastChannel(CHANNEL);
	} catch {
		return null;
	}
	// node (tests, tooling) would otherwise stay alive on the open channel
	(channel as unknown as { unref?: () => void }).unref?.();
	channel.onmessage = (ev: MessageEvent) => {
		const msg = ev.data as { type?: string; key?: 'vlan' | 'vmVlan' | 'eth'; value?: unknown; op?: keyof VlanController; hostname?: string } | null;
		if (!msg || typeof msg !== 'object') return;
		if (msg.type === 'state' && msg.key) {
			applyLocal(msg.key, msg.value);
			return;
		}
		if (msg.type === 'hostname' && typeof msg.hostname === 'string') {
			state.hostname = msg.hostname;
			emit();
			return;
		}
		// a window without the mux asks the realm that has it
		if (msg.type === 'control' && msg.op && controller) controller[msg.op]();
		if (msg.type === 'hello' && state.vlan) post({ type: 'state', key: 'vlan', value: state.vlan });
	};
	post({ type: 'hello' });
	return channel;
}

function post(msg: unknown): void {
	try {
		openChannel()?.postMessage(msg);
	} catch {
		// a closed channel only loses cross-worker updates
	}
}

function emit(): void {
	for (const fn of listeners) {
		try {
			fn(state);
		} catch {
			// one bad listener must not stop the rest
		}
	}
}

function applyLocal(key: 'vlan' | 'vmVlan' | 'eth', value: unknown): void {
	if (key === 'eth') state.eth = { ...state.eth, ...(value as Partial<EthAdapterState>) };
	else state[key] = (value as VlanAdapterState | null) ?? null;
	emit();
}

export function emptyVlanState(source: 'host' | 'vm'): VlanAdapterState {
	return {
		source,
		state: 'off',
		relayUrl: '',
		room: '',
		name: '',
		vip: 0,
		prefix: 0,
		prefixLen: 0,
		memberId: 0,
		playerId: '',
		membersMax: 0,
		ownerMemberId: 0,
		roomFlags: 0,
		members: [],
		listeners: [],
		rxBytes: 0,
		rxPackets: 0,
		txBytes: 0,
		txPackets: 0,
		lastError: '',
		updatedAt: 0,
	};
}

// the live object: later publishes change it, so copy what must stay fixed
export function getNetworkState(): NetworkSnapshot {
	openChannel();
	return state;
}

// the vLAN adapter tools show: the page's own join, else a running VM's
export function activeVlan(s: NetworkSnapshot = state): VlanAdapterState | null {
	if (s.vlan && s.vlan.state === 'joined') return s.vlan;
	if (s.vmVlan && s.vmVlan.state === 'joined') return s.vmVlan;
	return s.vlan ?? s.vmVlan;
}

export function publishVlanState(source: 'host' | 'vm', value: VlanAdapterState | null): void {
	const key = source === 'host' ? 'vlan' : 'vmVlan';
	// strictly increasing, so requestVlan sees a change published within the same millisecond
	const prev = state[key]?.updatedAt ?? 0;
	const v = value ? { ...value, members: value.members.slice(), listeners: value.listeners.slice(), updatedAt: Math.max(Date.now(), prev + 1) } : null;
	applyLocal(key, v);
	post({ type: 'state', key, value: v });
}

export function publishEthState(value: Partial<EthAdapterState>): void {
	applyLocal('eth', value);
	post({ type: 'state', key: 'eth', value });
}

export function setNetworkHostname(name: string): void {
	if (!name || name === state.hostname) return;
	state.hostname = name;
	emit();
	post({ type: 'hostname', hostname: name });
}

export function onNetworkState(fn: (s: NetworkSnapshot) => void): () => void {
	openChannel();
	listeners.add(fn);
	return () => listeners.delete(fn);
}

export function registerVlanController(c: VlanController): void {
	controller = c;
	openChannel();
}

export function hasVlanController(): boolean {
	return controller !== null;
}

// runs a vLAN control op here or in the realm that owns the relay link, then waits up to timeoutMs
// for the adapter to settle (joined, refused, released, unsupported or down)
export async function requestVlan(op: keyof VlanController, timeoutMs = 3000): Promise<NetworkSnapshot> {
	const before = state.vlan?.updatedAt ?? 0;
	if (controller) controller[op]();
	else post({ type: 'control', op });
	const settled = (): boolean => {
		const v = state.vlan;
		if (!v || v.updatedAt === before) return false;
		if (op === 'release') return v.state !== 'joined';
		return v.state !== 'connecting';
	};
	if (settled()) return state;
	await new Promise<void>((resolve) => {
		let timer: ReturnType<typeof setTimeout> | null = null;
		const off = onNetworkState(() => {
			if (!settled()) return;
			if (timer !== null) clearTimeout(timer);
			off();
			resolve();
		});
		timer = setTimeout(() => {
			off();
			resolve();
		}, timeoutMs);
	});
	return state;
}

// ---- formatting helpers shared by ipconfig, ifconfig, ip and /proc/net ----

export function ipToString(hostOrderIp: number): string {
	const u = hostOrderIp >>> 0;
	return `${u >>> 24}.${(u >>> 16) & 0xff}.${(u >>> 8) & 0xff}.${u & 0xff}`;
}

export function ipFromString(text: string): number {
	const p = text.split('.').map((x) => Number(x));
	if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return 0;
	return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0;
}

export function prefixMask(len: number): number {
	if (len <= 0) return 0;
	if (len >= 32) return 0xffff_ffff;
	return (~((1 << (32 - len)) - 1)) >>> 0;
}

export function maskToPrefix(mask: string): number {
	let m = ipFromString(mask);
	let n = 0;
	while (m & 0x8000_0000) {
		n++;
		m = (m << 1) >>> 0;
	}
	return n;
}

// a stable locally administered MAC for vlan0, from the member's player id (or the vIP)
export function vlanMac(v: VlanAdapterState): string {
	const src = v.playerId && /^[0-9a-f]{16}$/.test(v.playerId) ? v.playerId : (v.vip >>> 0).toString(16).padStart(8, '0') + '00000000';
	const b = [0x02, 0x76];
	for (let i = 0; i < 4; i++) b.push(parseInt(src.slice(i * 2, i * 2 + 2), 16));
	return b.map((x) => x.toString(16).padStart(2, '0')).join(':');
}

// EUI-64 link-local address from a MAC, as the kernel derives it
export function linkLocalFromMac(mac: string): { text: string; hex: string } {
	const b = mac.split(/[:-]/).map((x) => parseInt(x, 16));
	const eui = [b[0] ^ 0x02, b[1], b[2], 0xff, 0xfe, b[3], b[4], b[5]];
	const groups: string[] = [];
	for (let i = 0; i < 8; i += 2) groups.push(((eui[i] << 8) | eui[i + 1]).toString(16));
	const hex = 'fe80000000000000' + eui.map((x) => x.toString(16).padStart(2, '0')).join('');
	return { text: `fe80::${groups.join(':')}`, hex };
}

export function vlanIsUp(v: VlanAdapterState | null): v is VlanAdapterState {
	return v !== null && v.state === 'joined' && v.vip !== 0;
}

// what a relay REFUSED reason means, for the tools' error lines
export function vlanRefusedText(reason: number): string {
	if (reason === 0x48) return 'not let in (whitelist, ban or draining relay)';
	if (reason === 0x49) return 'room or relay limit reached';
	return 'refused by the relay';
}

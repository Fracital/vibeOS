// vibeBox live L2 virtual LAN switch (in-window and cross-tab via BroadcastChannel) and v86 bus bridge.
import type { VirtualNetwork, VmNetworkAdapter } from './model';

export interface NetworkTelemetry {
	txPackets: number;
	rxPackets: number;
	txBytes: number;
	rxBytes: number;
}

export interface NetworkAttachCallbacks {
	onActivity?: (dir: 'tx' | 'rx') => void;
}

export interface V86Bus {
	send(name: string, data?: unknown): void;
	register(name: string, fn: (data: unknown) => void, thisValue?: unknown): void;
	unregister(name: string, fn: (data: unknown) => void): void;
}

export interface V86BusHost {
	bus?: V86Bus;
}

export interface AttachedV86Network {
	detach(): void;
	setCableConnected(connected: boolean): void;
	isCableConnected(): boolean;
	getStats(): NetworkTelemetry;
}

interface SwitchPort {
	portId: string;
	vmId: string;
	networkName: string;
	cableConnected: boolean;
	deliver: (frame: Uint8Array) => void;
}

export interface SwitchPortHandle {
	readonly portId: string;
	send(frame: Uint8Array): void;
	setCableConnected(connected: boolean): void;
	detach(): void;
}

interface MacEntry {
	portId: string;
	seenAt: number;
}

interface LanBroadcastMessage {
	senderTabId: string;
	vmId: string;
	portId: string;
	frame: Uint8Array;
}

interface LanSegment {
	name: string;
	ports: Map<string, SwitchPort>;
	macTable: Map<string, MacEntry>;
	channel: BroadcastChannel | null;
	onChannelMessage: ((event: MessageEvent<LanBroadcastMessage>) => void) | null;
}

const MAC_TTL_MS = 5 * 60 * 1000;
const BROADCAST_MAC = 'ff:ff:ff:ff:ff:ff';

function formatMac(frame: Uint8Array, offset: number): string {
	let out = '';
	for (let i = 0; i < 6; i++) {
		if (i > 0) out += ':';
		out += frame[offset + i].toString(16).padStart(2, '0');
	}
	return out;
}

function isMulticastOrBroadcast(frame: Uint8Array, offset: number): boolean {
	return (frame[offset] & 1) === 1;
}

function createId(prefix: string): string {
	return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export class VirtualLanSwitch {
	private readonly tabId = createId('tab');
	private readonly segments = new Map<string, LanSegment>();

	private getOrCreateSegment(networkName: string): LanSegment {
		let segment = this.segments.get(networkName);
		if (segment) return segment;

		let channel: BroadcastChannel | null = null;
		let onChannelMessage: ((event: MessageEvent<LanBroadcastMessage>) => void) | null = null;

		if (typeof BroadcastChannel !== 'undefined') {
			try {
				channel = new BroadcastChannel(`vibebox-lan-${networkName}`);
				onChannelMessage = (event: MessageEvent<LanBroadcastMessage>) => {
					const msg = event.data;
					if (!msg || msg.senderTabId === this.tabId) return;
					if (!(msg.frame instanceof Uint8Array) || msg.frame.byteLength < 14) return;
					this.handleFrame(networkName, `remote:${msg.senderTabId}:${msg.portId}`, msg.frame, false);
				};
				channel.addEventListener('message', onChannelMessage);
			} catch {
				channel = null;
				onChannelMessage = null;
			}
		}

		segment = {
			name: networkName,
			ports: new Map(),
			macTable: new Map(),
			channel,
			onChannelMessage,
		};
		this.segments.set(networkName, segment);
		return segment;
	}

	private cleanupSegmentIfEmpty(networkName: string): void {
		const segment = this.segments.get(networkName);
		if (!segment || segment.ports.size > 0) return;
		if (segment.channel) {
			if (segment.onChannelMessage) segment.channel.removeEventListener('message', segment.onChannelMessage);
			try {
				segment.channel.close();
			} catch {
				// ignore already closed channel
			}
		}
		this.segments.delete(networkName);
	}

	private pruneMacTable(segment: LanSegment, now: number): void {
		for (const [mac, entry] of segment.macTable) {
			if (now - entry.seenAt > MAC_TTL_MS) segment.macTable.delete(mac);
		}
	}

	private handleFrame(networkName: string, srcPortId: string, frame: Uint8Array, fromLocal: boolean): void {
		const segment = this.segments.get(networkName);
		if (!segment || frame.byteLength < 14) return;

		const now = Date.now();
		if (segment.macTable.size > 256) this.pruneMacTable(segment, now);

		// Learn source MAC if unicast
		if (!isMulticastOrBroadcast(frame, 6)) {
			const srcMac = formatMac(frame, 6);
			segment.macTable.set(srcMac, { portId: srcPortId, seenAt: now });
		}

		const dstMac = formatMac(frame, 0);
		const broadcast = dstMac === BROADCAST_MAC || isMulticastOrBroadcast(frame, 0);
		const learned = broadcast ? undefined : segment.macTable.get(dstMac);
		const targetPortId = learned && now - learned.seenAt <= MAC_TTL_MS ? learned.portId : undefined;

		if (targetPortId && !targetPortId.startsWith('remote:')) {
			if (targetPortId === srcPortId) return;
			const target = segment.ports.get(targetPortId);
			if (target && target.cableConnected) {
				try {
					target.deliver(frame.slice());
				} catch (error) {
					console.error('vibebox LAN unicast deliver error:', error);
				}
			}
			return;
		}

		if (targetPortId && targetPortId.startsWith('remote:')) {
			if (fromLocal && segment.channel) {
				const srcPort = segment.ports.get(srcPortId);
				try {
					segment.channel.postMessage({
						senderTabId: this.tabId,
						vmId: srcPort?.vmId ?? '',
						portId: srcPortId,
						frame: frame.slice(),
					} satisfies LanBroadcastMessage);
				} catch {
					// ignore channel post errors
				}
			}
			return;
		}

		// Flood unknown unicast, multicast, or broadcast frames to all other local ports
		for (const port of segment.ports.values()) {
			if (port.portId === srcPortId || !port.cableConnected) continue;
			try {
				port.deliver(frame.slice());
			} catch (error) {
				console.error('vibebox LAN flood deliver error:', error);
			}
		}

		if (fromLocal && segment.channel) {
			const srcPort = segment.ports.get(srcPortId);
			try {
				segment.channel.postMessage({
					senderTabId: this.tabId,
					vmId: srcPort?.vmId ?? '',
					portId: srcPortId,
					frame: frame.slice(),
				} satisfies LanBroadcastMessage);
			} catch {
				// ignore channel post errors
			}
		}
	}

	attach(
		networkName: string,
		vmId: string,
		deliver: (frame: Uint8Array) => void,
		cableConnected = true
	): SwitchPortHandle {
		const segment = this.getOrCreateSegment(networkName);
		const portId = createId(`port-${vmId}`);
		const port: SwitchPort = {
			portId,
			vmId,
			networkName,
			cableConnected,
			deliver,
		};
		segment.ports.set(portId, port);

		let detached = false;
		return {
			portId,
			send: (frame: Uint8Array) => {
				if (detached || !port.cableConnected) return;
				this.handleFrame(networkName, portId, frame, true);
			},
			setCableConnected: (connected: boolean) => {
				port.cableConnected = connected;
			},
			detach: () => {
				if (detached) return;
				detached = true;
				const seg = this.segments.get(networkName);
				if (seg) {
					seg.ports.delete(portId);
					for (const [mac, entry] of seg.macTable) {
						if (entry.portId === portId) seg.macTable.delete(mac);
					}
				}
				this.cleanupSegmentIfEmpty(networkName);
			},
		};
	}

	transmit(networkName: string, srcPortId: string, frame: Uint8Array): void {
		this.handleFrame(networkName, srcPortId, frame, true);
	}

	connectedVmIds(networkName: string): string[] {
		const segment = this.segments.get(networkName);
		if (!segment) return [];
		const ids = new Set<string>();
		for (const port of segment.ports.values()) {
			ids.add(port.vmId);
		}
		return Array.from(ids);
	}

	getMacTable(networkName: string): Array<{ mac: string; portId: string; seenAt: number }> {
		const segment = this.segments.get(networkName);
		if (!segment) return [];
		return Array.from(segment.macTable.entries()).map(([mac, entry]) => ({
			mac,
			portId: entry.portId,
			seenAt: entry.seenAt,
		}));
	}

	destroy(): void {
		for (const segment of this.segments.values()) {
			if (segment.channel) {
				if (segment.onChannelMessage) segment.channel.removeEventListener('message', segment.onChannelMessage);
				try {
					segment.channel.close();
				} catch {
					// ignore
				}
			}
		}
		this.segments.clear();
	}
}

export const virtualLanSwitch = new VirtualLanSwitch();

export function connectedVmIds(networkName: string): string[] {
	return virtualLanSwitch.connectedVmIds(networkName);
}

export function attachV86Network(
	vmId: string,
	vmInstance: V86BusHost,
	adapter: VmNetworkAdapter,
	networkDef: VirtualNetwork | undefined,
	callbacks?: NetworkAttachCallbacks
): AttachedV86Network {
	const stats: NetworkTelemetry = {
		txPackets: 0,
		rxPackets: 0,
		txBytes: 0,
		rxBytes: 0,
	};

	const enabled = adapter.enabled && adapter.attachment !== 'none';
	let cableConnected = enabled && adapter.cableConnected;
	let detached = false;

	const bus = vmInstance.bus;
	const origSend = bus ? bus.send.bind(bus) : null;

	const usesLanSwitch =
		enabled && (adapter.attachment === 'wisp-nat-network' || adapter.attachment === 'internal');
	const lanName = networkDef?.name || adapter.networkName || (adapter.attachment === 'internal' ? 'intnet' : 'WispNet');

	let switchHandle: SwitchPortHandle | null = null;
	if (usesLanSwitch && bus) {
		switchHandle = virtualLanSwitch.attach(
			lanName,
			vmId,
			(frame: Uint8Array) => {
				if (detached || !cableConnected) return;
				bus.send('net0-receive', frame);
			},
			cableConnected
		);
	}

	let rxSeenViaBusSend = false;
	const onEthReceiveEnd = (data: unknown): void => {
		if (detached || !cableConnected) return;
		if (rxSeenViaBusSend) {
			rxSeenViaBusSend = false;
			return;
		}
		const len = Array.isArray(data) && typeof data[0] === 'number' ? data[0] : 0;
		if (len > 0) {
			stats.rxPackets++;
			stats.rxBytes += len;
			callbacks?.onActivity?.('rx');
		}
	};

	if (bus && origSend) {
		bus.register('eth-receive-end', onEthReceiveEnd);
		bus.send = (name: string, data?: unknown): void => {
			if (name === 'net0-send') {
				if (!cableConnected) return;
				if (data instanceof Uint8Array) {
					stats.txPackets++;
					stats.txBytes += data.byteLength;
					callbacks?.onActivity?.('tx');
					if (switchHandle) switchHandle.send(data);
				}
				origSend(name, data);
				return;
			}
			if (name === 'net0-receive') {
				if (!cableConnected) return;
				if (data instanceof Uint8Array) {
					rxSeenViaBusSend = true;
					stats.rxPackets++;
					stats.rxBytes += data.byteLength;
					callbacks?.onActivity?.('rx');
				}
				origSend(name, data);
				return;
			}
			origSend(name, data);
		};
	}

	return {
		detach(): void {
			if (detached) return;
			detached = true;
			if (switchHandle) {
				switchHandle.detach();
				switchHandle = null;
			}
			if (bus && origSend) {
				bus.send = origSend;
				bus.unregister('eth-receive-end', onEthReceiveEnd);
			}
		},
		setCableConnected(connected: boolean): void {
			cableConnected = enabled && connected;
			if (switchHandle) switchHandle.setCableConnected(cableConnected);
		},
		isCableConnected(): boolean {
			return cableConnected;
		},
		getStats(): NetworkTelemetry {
			return { ...stats };
		},
	};
}

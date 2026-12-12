// Shared test fixture: the page network state with eth0 and a joined vLAN. BroadcastChannel is
// removed first so networkState does not hold the node event loop open.
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(specifier + '.ts', context);
		return next(specifier, context);
	},
});
globalThis.BroadcastChannel = undefined;

export const ns = await import('../../dom/networkState.ts');

export const VIP = ((10 << 24) | (66 << 16) | (1 << 8) | 2) >>> 0;
export const PEER = ((10 << 24) | (66 << 16) | (1 << 8) | 3) >>> 0;

export function joined() {
	ns.publishEthState({ ip: '10.0.2.15', mask: '255.255.255.0', gateway: '10.0.2.2', dns: '10.0.2.3', mac: '52:54:00:12:34:56', mtu: 1500, rxBytes: 1234567, rxPackets: 900, txBytes: 5964, txPackets: 61 });
	ns.publishVlanState('host', {
		...ns.emptyVlanState('host'),
		state: 'joined',
		room: 'lab',
		name: 'vibeos',
		vip: VIP,
		prefix: ((10 << 24) | (66 << 16)) >>> 0,
		prefixLen: 16,
		memberId: 1,
		playerId: '0123456789abcdef',
		members: [{ memberId: 2, vip: PEER, name: 'bob', playerId: 'fedcba9876543210' }],
		rxBytes: 999,
		rxPackets: 3,
		txBytes: 1000,
		txPackets: 4,
	});
	return ns.getNetworkState();
}

export function detached() {
	ns.publishVlanState('host', null);
	ns.publishVlanState('vm', null);
	return ns.getNetworkState();
}

export const io = (snap, tty = false) => ({ snapshot: () => snap, isatty: () => tty });

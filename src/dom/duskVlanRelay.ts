// The host relay Dusk's net.listen hands servers to (ProcessManager.setRelay). It listens on the
// page's vLAN address through the Wisp relay (holyWisp 0xE6 LISTEN), so a Node server inside vibeOS,
// net.createServer().listen(3000) or an Express app, is reachable from other vibeOS members at
// <vIP>:3000. Each relay ACCEPT becomes one socket for Dusk's server registry. Loopback binds never
// get here (Dusk keeps them in the page, see tooling/patch-dusk-backend.mjs).

import type { WinNetStream } from '../nt/x86hle/wispStream';

// the socket shape Dusk's net.listen relay path drives
export interface DuskRelaySocket {
	send(data: Uint8Array): void;
	close(): void;
	onData(cb: (data: Uint8Array) => void): () => void;
	onClose(cb: (reason?: unknown) => void): () => void;
}

export interface DuskRelay {
	authorizeListen(req: { hostname: string; port: number; pid: number; tls: boolean }): boolean;
	registerListener(host: string, port: number, onSocket: (socket: DuskRelaySocket) => void): () => void;
}

export type VlanListenFn = (
	proto: 'tcp' | 'udp',
	port: number,
	onAccept: (stream: WinNetStream, info: { srcVip: number; srcPort: number; dstPort: number }) => void,
) => () => void;

// wraps one accepted Wisp stream: data the relay delivered goes to onData in arrival order, and the
// stream's close (either side) fires onClose once
export function relaySocketFromStream(stream: WinNetStream): DuskRelaySocket {
	const dataCbs = new Set<(data: Uint8Array) => void>();
	const closeCbs = new Set<(reason?: unknown) => void>();
	let closedFired = false;
	const pump = (): void => {
		// bytes wait in the stream until Dusk has attached its data handler
		while (dataCbs.size > 0 && stream.available > 0) {
			const chunk = stream.read(stream.available);
			if (!chunk) break;
			for (const cb of dataCbs) cb(chunk);
		}
		if (stream.closed && stream.available === 0 && !closedFired) {
			closedFired = true;
			for (const cb of closeCbs) cb(stream.closeReason);
		}
	};
	stream.onReadable = pump;
	return {
		send: (data) => stream.send(data),
		close: () => {
			stream.close();
			pump();
		},
		onData: (cb) => {
			dataCbs.add(cb);
			// bytes that arrived before Dusk attached its handler
			queueMicrotask(pump);
			return () => dataCbs.delete(cb);
		},
		onClose: (cb) => {
			closeCbs.add(cb);
			queueMicrotask(pump);
			return () => closeCbs.delete(cb);
		},
	};
}

export function createDuskVlanRelay(listen: VlanListenFn): DuskRelay {
	return {
		// a bind on an address the vLAN cannot reach still succeeds in the page; refusing would make
		// listen() throw where Linux would have bound
		authorizeListen: () => true,
		registerListener(_host, port, onSocket) {
			return listen('tcp', port, (stream) => onSocket(relaySocketFromStream(stream)));
		},
	};
}

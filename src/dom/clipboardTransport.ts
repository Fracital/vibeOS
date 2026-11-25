import {
	clipboardStore,
	type ClipboardStore,
	type SelectionData,
	type SelectionName,
} from './clipboardStore';

// Each connection is bound to a process by the display host, not by a
// client-supplied PID. The local owner token identifies its GdkWindow.
export type SelectionClientMessage =
	| { type: 'selection-claim'; selection: SelectionName; owner: number; timestamp: number; targets?: string[] }
	| { type: 'selection-release'; selection: SelectionName; owner: number }
	| { type: 'selection-convert'; selection: SelectionName; target: string; request: number }
	| { type: 'selection-reply'; request: number; data: SelectionData | null };

export type SelectionHostMessage =
	| { type: 'selection-request'; selection: SelectionName; owner: number; target: string; request: number }
	| { type: 'selection-result'; request: number; data: SelectionData | null }
	| { type: 'selection-clear'; selection: SelectionName; owner: number };

interface Pending {
	resolve(data: SelectionData | null): void;
	timer: ReturnType<typeof setTimeout>;
	selection: SelectionName;
	owner: number;
}

export interface SelectionConnection {
	receive(message: SelectionClientMessage): void;
	close(): void;
}

export class ClipboardTransport {
	private nextPeer = 0;
	private nextRequest = 0;
	private store: ClipboardStore;
	private timeout: number;

	constructor(store: ClipboardStore, timeout = 5000) {
		this.store = store;
		this.timeout = timeout;
	}

	connect(
		send: (message: SelectionHostMessage) => void,
		convert = (selection: SelectionName, target: string) => this.store.convert(selection, target),
	): SelectionConnection {
		const peer = ++this.nextPeer;
		const owned = new Map<SelectionName, { owner: number; generation: number }>();
		const pending = new Map<number, Pending>();
		let closed = false;

		const ownerId = (owner: number) => 'gtk:' + peer + ':' + owner;
		const settle = (request: number, data: SelectionData | null) => {
			const entry = pending.get(request);
			if (!entry) return;
			pending.delete(request);
			clearTimeout(entry.timer);
			entry.resolve(data);
		};
		const cancel = (selection: SelectionName, owner: number) => {
			for (const [request, entry] of pending) {
				if (entry.selection === selection && entry.owner === owner) settle(request, null);
			}
		};
		const requestTarget = (selection: SelectionName, owner: number, target: string) => {
			return new Promise<SelectionData | null>((resolve) => {
				if (closed) {
					resolve(null);
					return;
				}
				const request = ++this.nextRequest;
				const timer = setTimeout(() => settle(request, null), this.timeout);
				pending.set(request, { resolve, timer, selection, owner });
				try {
					send({ type: 'selection-request', selection, owner, target, request });
				} catch {
					settle(request, null);
				}
			});
		};

		return {
			receive: (message) => {
				if (closed) return;
				switch (message.type) {
					case 'selection-claim': {
						const { selection, owner, timestamp, targets } = message;
						const prior = owned.get(selection);
						if (prior) cancel(selection, prior.owner);
						const claim = this.store.claim(selection, {
							id: ownerId(owner),
							timestamp,
							targets,
							convert: (target) => requestTarget(selection, owner, target),
							clear: () => {
								owned.delete(selection);
								cancel(selection, owner);
								if (!closed) {
									try { send({ type: 'selection-clear', selection, owner }); } catch { /* owner exited */ }
								}
							},
						});
						owned.set(selection, { owner, generation: claim.generation });
						break;
					}
					case 'selection-release': {
						const entry = owned.get(message.selection);
						if (!entry || entry.owner !== message.owner) break;
						owned.delete(message.selection);
						cancel(message.selection, entry.owner);
						this.store.release(message.selection, ownerId(entry.owner), entry.generation);
						break;
					}
					case 'selection-convert':
						void convert(message.selection, message.target).catch(() => null).then((data) => {
							if (!closed) {
								try { send({ type: 'selection-result', request: message.request, data }); } catch { /* requester exited */ }
							}
						});
						break;
					case 'selection-reply':
						settle(message.request, message.data);
						break;
				}
			},
			close: () => {
				if (closed) return;
				closed = true;
				for (const request of pending.keys()) settle(request, null);
				for (const [selection, { owner, generation }] of owned) {
					this.store.release(selection, ownerId(owner), generation);
				}
				owned.clear();
			},
		};
	}
}

export const clipboardTransport = new ClipboardTransport(clipboardStore);

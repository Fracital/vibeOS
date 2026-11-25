// Native notifyd descriptor for the shared vgtk native port host.
// The host evaluates native-notifyd / native-all and owns boot suppression.
import type { WorkerContext, ProgramMessage } from '../../vgtk/shell.ts';
import { createNotifydBus, type NotifydPeer, type NotifydMessage } from './notifyd-bus.ts';
import { createNotifydWorker, type NotifydWorkerHandle } from './notifyd.worker.ts';
import { createView } from './notifyd.view.ts';

// Structural subset of NativePortHost until nativePorts.ts lands. No boot
// integration is implemented in the component.
export interface NotifydHost {
	connectDBus(): Promise<NotifydPeer>;
	readDBusBody(message: NotifydMessage): unknown[];
	openView(options?: { kind?: 'window' | 'dock' | 'desktop' | 'popup' }): Promise<void>;
	closeView(): Promise<void>;
}

export const port = {
	id: 'notifyd' as const,
	replaces: ['xfce4-notifyd'],
	busNames: ['org.freedesktop.Notifications', 'org.xfce.Notifyd'],
	startup: 'boot' as const,
	view: createView,
	async start(host: NotifydHost, ctx: WorkerContext): Promise<{
		receive(message: ProgramMessage): void | Promise<void>;
		dispose(): Promise<void>;
	}> {
		const peer = await host.connectDBus();
		let worker: NotifydWorkerHandle | undefined;
		let viewOpened = false;
		let lost = false;
		let disposal: Promise<void> | undefined;
		const bus = createNotifydBus(peer, message => host.readDBusBody(message), () => {
			lost = true;
			if (worker) void dispose().catch(console.error);
		});
		function dispose(): Promise<void> {
			if (!disposal) disposal = (async () => {
				try { await worker?.dispose(); }
				finally {
					bus.dispose();
					peer.close();
					if (viewOpened) await host.closeView();
				}
			})();
			return disposal;
		}
		try {
			// The popup view must be ready before acquiring the names. The host
			// will not suppress a wasm service until start resolves.
			await host.openView({ kind: 'popup' });
			viewOpened = true;
			worker = await createNotifydWorker(ctx, undefined, bus, () => {
				void dispose().catch(console.error);
			});
			if (lost) throw new Error('Native notifyd lost its D-Bus name during startup');
			return {
				receive: message => worker!.receive(message),
				dispose,
			};
		} catch (error) {
			await dispose();
			throw error;
		}
	},
};
export default port;

// Native notifyd descriptor for the shared vgtk native port host.
// The host evaluates native-notifyd / native-all and owns boot suppression.
import type { NativePortDescriptor, NativePortHost, NativePortContext, NativePortHandle } from '../../vgtk/platform/nativePorts.ts';
import { createNotifydBus } from './notifyd-bus.ts';
import { createNotifydWorker, type NotifydWorkerHandle } from './notifyd.worker.ts';
import { createView } from './notifyd.view.ts';
import { getNotifydThemeEngine } from './notifyd-theme.ts';
import { loadSqlite, SqliteLogStorage, type SqliteFactory } from './sqlite-log.ts';

export function createPort(loadEngine: SqliteFactory = loadSqlite): NativePortDescriptor {
	return {
		id: 'notifyd' as const,
		replaces: ['xfce4-notifyd'],
		busNames: ['org.freedesktop.Notifications', 'org.xfce.Notifyd'],
		startup: 'boot' as const,
		view: createView,
		async start(host: NativePortHost, ctx: NativePortContext): Promise<NativePortHandle> {
			if (!getNotifydThemeEngine(ctx.services)) throw Error('Native notifyd requires the vgtk ThemeEngine');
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
				const storage = new SqliteLogStorage(ctx.services.fs, await loadEngine(), ctx.services.env);
				// Validate an existing history before taking ownership. A bad database
				// must not be replaced silently.
				await storage.readEntries();
				worker = await createNotifydWorker(ctx, storage, bus, () => {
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
}

export const port = createPort();
export default port;

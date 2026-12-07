// Native notifyd descriptor for the shared vgtk native port host.
// The host evaluates native-notifyd / native-all and owns boot suppression.
import type { NativePortDescriptor, NativePortHost, NativePortContext, NativePortHandle } from '../../vgtk/platform/nativePorts.ts';
import { createNotifydBus, readMachineId } from './notifyd-bus.ts';
import { createNotifydWorker, type NotifydWorkerHandle } from './notifyd.worker.ts';
import { createView } from './notifyd.view.ts';
import { getNotifydThemeEngine } from './notifyd-theme.ts';
import { SqliteLogStorage, type SqliteFactory } from './sqlite-log.ts';
import { IdbLogStorage } from './idb-log.ts';
import type { LogStorage } from './xfce-notify-log.ts';
import { notifySendCli } from './notify-send.ts';

export function createPort(loadEngine?: SqliteFactory): NativePortDescriptor {
	return {
		id: 'notifyd' as const,
		replaces: ['xfce4-notifyd', 'notify-send'],
		busNames: ['org.freedesktop.Notifications', 'org.xfce.Notifyd'],
		startup: 'boot' as const,
		view: createView,
		cli: notifySendCli,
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
			}, () => readMachineId(file => ctx.services.fs.readFile(file)));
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
				let storage: LogStorage | undefined = loadEngine
					? new SqliteLogStorage(ctx.services.fs, await loadEngine(), ctx.services.env)
					: new IdbLogStorage(ctx.services.fs, ctx.services.env);
				// Upstream runs without a log when the history cannot open: popups keep
				// working and every Log method answers "Log is unavailable". A bad
				// database is left as it is, never replaced.
				try { await storage.readEntries(); }
				catch (error) {
					console.error('xfce4-notifyd: notification log unavailable', error);
					storage = undefined;
				}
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

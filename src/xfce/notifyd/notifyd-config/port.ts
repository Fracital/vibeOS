// Separate on-demand controller, never the notification daemon's bus owner.
import type { NativePortDescriptor } from '../../../vgtk/platform/nativePorts.ts';
import { createConfigWorker } from '../config/config.worker.ts';
import { createConfigView } from '../config/config.view.ts';

export const port: NativePortDescriptor = {
	id: 'notifyd-config',
	replaces: ['xfce4-notifyd-config'],
	busNames: [],
	startup: 'on-demand',
	instancePolicy: 'per-launch',
	view: createConfigView,
	async start(host, context) {
		const worker = await createConfigWorker(context);
		try {
			await host.openView({ title: 'Notifications', width: 550, height: 600, resizable: true });
			return { receive: message => worker.receive(message), dispose: async () => { await worker.dispose?.(); } };
		} catch (error) {
			await worker.dispose?.();
			throw error;
		}
	},
};
export default port;

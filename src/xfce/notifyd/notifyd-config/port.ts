// Separate on-demand controller, never the notification daemon's bus owner.
import type { NativePortDescriptor } from '../../../vgtk/platform/nativePorts.ts';
import { createConfigWorker } from '../config/config.worker.ts';
import { createConfigView } from '../config/config.view.ts';
import { configCli } from '../config/cli.ts';

export const port: NativePortDescriptor = {
	id: 'notifyd-config',
	replaces: ['xfce4-notifyd-config'],
	busNames: [],
	startup: 'on-demand',
	instancePolicy: 'per-launch',
	view: createConfigView,
	// --version, --help and option errors end before the dialog opens
	cli: configCli,
	async start(host, context) {
		const worker = await createConfigWorker(context);
		try {
			// Upstream Glade: center-on-parent (NONE with no mapped transient parent),
			// org.xfce.notification icon, and the unmodified default size.
			const options = { title: 'Notifications', iconName: 'org.xfce.notification', position: 'center-on-parent', width: 550, height: 600, resizable: true } as const;
			await host.openView(options);
			return { receive: message => worker.receive(message), dispose: async () => { await worker.dispose?.(); } };
		} catch (error) {
			await worker.dispose?.();
			throw error;
		}
	},
};
export default port;

// Native view entry; id is pending inclusion in vgtk's NativePortId union.
import type { NativePortDescriptor } from '../../vgtk/platform/nativePorts';
import { createWorker, aboutWindow } from './main.worker';
import { createView } from './main.view';

export const port = {
	id: 'about',
	replaces: ['xfce4-about'],
	busNames: [],
	startup: 'on-demand',
	view: createView,
	async start(host, context) {
		// The version CLI requires the same process output seam as xfconf-query.
		if (context.argv.length > 1) throw Error('xfce4-about options require native CLI integration');
		const worker = await createWorker(context);
		try {
			await host.openView(aboutWindow);
			return {
				receive: worker.receive,
				async launch(argv) {
					if (argv.length > 1) throw Error('xfce4-about options require native CLI integration');
					await host.openView(aboutWindow);
				},
				async dispose() { await worker.dispose?.(); },
			};
		} catch (error) {
			await worker.dispose?.();
			throw error;
		}
	},
} satisfies Omit<NativePortDescriptor, 'id'> & { id: 'about' };

export default port;

// Native xfdesktop application entry. The common vgtk host owns boot and
// switch routing; the default wasm executable is not modified here.
import type { NativePortDescriptor } from '../../vgtk/platform/nativePorts.ts';
import { createWorker } from './xfdesktop.worker.ts';
import { createView } from './xfdesktop.view.ts';
import { APPLICATION_ID, registerApplication } from './application.ts';

export const port: NativePortDescriptor = {
	id: 'xfdesktop',
	replaces: ['xfdesktop'],
	busNames: [APPLICATION_ID],
	startup: 'boot',
	view: createView,
	async start(host, context) {
		await host.openView({ kind: 'desktop' });
		const app = await createWorker(context);
		let unregister: Awaited<ReturnType<typeof registerApplication>>;
		try {
			unregister = await registerApplication(context.services.bus, app);
		} catch (error) {
			await app.dispose();
			throw error;
		}
		return {
			receive: message => app.receive(message),
			launch: argv => app.launch(argv),
			async dispose() {
				try { await unregister(); }
				finally { await app.dispose(); }
			},
		};
	},
};
export default port;

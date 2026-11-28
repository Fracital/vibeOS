// Native xfdesktop application entry. The common vgtk host owns boot and
// switch routing; the default wasm executable is not modified here.
// The port handle outlives one xfdesktop process: --quit (or a session
// quit) ends the application and closes its view, and a later launch starts
// a fresh one, as running xfdesktop again does.
import type { NativePortDescriptor, NativePortHandle } from '../../vgtk/platform/nativePorts.ts';
import { createWorker, type XfdesktopProgram } from './xfdesktop.worker.ts';
import { createView } from './xfdesktop.view.ts';
import { APPLICATION_ID, registerApplication } from './application.ts';

export const port: NativePortDescriptor = {
	id: 'xfdesktop',
	replaces: ['xfdesktop'],
	busNames: [APPLICATION_ID],
	startup: 'boot',
	view: createView,
	async start(host, context): Promise<NativePortHandle> {
		let current: { program: XfdesktopProgram; unregister: () => Promise<void> } | undefined;
		let stopping = false;
		let exiting: Promise<void> | undefined;

		// The application quit: release the bus name, end the program and
		// close the view, after the call that asked for the quit has replied.
		const exited = (program: XfdesktopProgram): void => {
			// A program that ends during startup has no instance yet; open's
			// error path disposes it.
			if (stopping || !current || current.program !== program) return;
			const instance = current;
			current = undefined;
			exiting = (async () => {
				await new Promise(resolve => setTimeout(resolve, 0));
				try { await instance.unregister(); }
				finally {
					try { await instance.program.dispose(); }
					finally { await host.closeView(); }
				}
			})();
			void exiting.catch(console.error);
		};

		const open = async (argv: readonly string[], viewOpen: boolean): Promise<void> => {
			if (!viewOpen) await host.openView({ kind: 'desktop' });
			let program: XfdesktopProgram | undefined;
			try {
				program = await createWorker(context, { exit: () => exited(program!) }, argv);
				const unregister = await registerApplication(context.services.bus, { launch: launchArgv => program!.launch(launchArgv) });
				current = { program, unregister };
			} catch (error) {
				await program?.dispose();
				if (!viewOpen) await host.closeView();
				throw error;
			}
		};

		await host.openView({ kind: 'desktop' });
		await open(context.argv.length ? context.argv : ['xfdesktop'], true);

		return {
			receive: message => current?.program.receive(message),
			async launch(argv) {
				if (current) {
					await current.program.launch(argv);
					return;
				}
				await exiting?.catch(() => undefined);
				await open(argv, false);
			},
			async dispose() {
				stopping = true;
				await exiting?.catch(() => undefined);
				const instance = current;
				current = undefined;
				if (!instance) return;
				try { await instance.unregister(); }
				finally { await instance.program.dispose(); }
			},
		};
	},
};
export default port;

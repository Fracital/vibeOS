// xfce4-taskmanager 1.6.0, src/main.c, native shell entry point.
// Keep the executable on demand and preserve its GApplication activation.
import type { WorkerContext, ProgramMessage } from '../../vgtk/shell';
import { createWorker } from './taskmanager.worker.ts';
import { createView } from './taskmanager.view.ts';
import { channelName, defaultWindowWidth, defaultWindowHeight } from './settings.ts';

// Structural subset of the accepted nativePorts.ts contract until it lands.
interface TaskmanagerHost {
	openView(options?: { title?: string; width?: number; height?: number; kind?: 'window' }): Promise<void>;
	closeView(): Promise<void>;
}
interface TaskmanagerContext extends WorkerContext {
	search: string;
	argv: readonly string[];
}
const busName = 'xfce.taskmanager';

export const port = {
	id: 'taskmanager' as const,
	replaces: ['xfce4-taskmanager'],
	busNames: [busName],
	startup: 'on-demand' as const,
	view: createView,
	async start(host: TaskmanagerHost, ctx: TaskmanagerContext) {
		const { bus, xfconf } = ctx.services;
		const settings = xfconf.channel(channelName);
		const width = await settings.getProperty<number>('/window-width', defaultWindowWidth);
		const height = await settings.getProperty<number>('/window-height', defaultWindowHeight);
		const open = () => host.openView({
			title: 'Task Manager', kind: 'window',
			width: width && width > 0 ? width : defaultWindowWidth,
			height: height && height > 0 ? height : defaultWindowHeight,
		});
		if (ctx.argv.includes('--standalone') || ctx.argv.includes('--start-hidden')) {
			throw new Error('Native Task Manager does not yet support standalone or hidden launch');
		}
		await bus.requestName(busName);
		let unexport: (() => void) | undefined;
		let opened = false;
		try {
			unexport = bus.exportObject('/xfce/taskmanager', 'org.gtk.Application', {
				Activate: async () => { await open(); return []; },
			}, { methods: { Activate: { inSignature: 'a{sv}', outSignature: '' } } });
			await open();
			opened = true;
			const worker = await createWorker(ctx);
			let disposed = false;
			return {
				receive(message: ProgramMessage) { return worker.receive(message); },
				async launch(argv: readonly string[]) {
					if (argv.includes('--standalone') || argv.includes('--start-hidden')) {
						throw new Error('Native Task Manager does not yet support standalone or hidden launch');
					}
					if (!disposed) await open();
				},
				async dispose() {
					if (disposed) return;
					disposed = true;
					worker.dispose?.();
					try { unexport?.(); }
					finally { await bus.releaseName(busName); }
				},
			};
		} catch (error) {
			try {
				if (opened) await host.closeView();
			} finally {
				try { unexport?.(); }
				finally { await bus.releaseName(busName); }
			}
			throw error;
		}
	},
};
export default port;

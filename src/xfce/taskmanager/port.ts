// xfce4-taskmanager 1.6.0, src/main.c and process-window.c.
// GApplication singleton activation and persisted WM geometry.
import type { NativePortDescriptor, NativePortHandle, NativeCloseGeometry } from '../../vgtk/platform/nativePorts';
import { createWorker } from './taskmanager.worker.ts';
import { createView } from './taskmanager.view.ts';
import { channelName, defaultWindowWidth, defaultWindowHeight } from './settings.ts';

const busName = 'xfce.taskmanager';

export const port: NativePortDescriptor = {
	id: 'taskmanager',
	optInKeys: ['taskmanager-identify'],
	replaces: ['xfce4-taskmanager'],
	busNames: [busName],
	startup: 'on-demand',
	view: createView,
	async start(host, ctx): Promise<NativePortHandle> {
		const { bus, xfconf } = ctx.services;
		const settings = xfconf.channel(channelName);
		const width = await settings.getProperty<number>('/window-width', defaultWindowWidth);
		const height = await settings.getProperty<number>('/window-height', defaultWindowHeight);
		const maximized = await settings.getProperty<boolean>('/window-maximized', false);
		const open = () => host.openView({
			title: 'Task Manager', kind: 'window',
			desktopId: 'xfce4-taskmanager.desktop', iconName: 'org.xfce.taskmanager',
			width: width && width > 0 ? width : defaultWindowWidth,
			height: height && height > 0 ? height : defaultWindowHeight,
			maximized: maximized === true,
		});
		const saveGeometry = async (geometry: NativeCloseGeometry): Promise<void> => {
			// The host supplies the actual managed window size before closing.
			await settings.setProperty('/window-maximized', geometry.maximized, 'b');
			if (!geometry.maximized && !geometry.fullscreen) {
				await settings.setProperty('/window-width', Math.round(geometry.width), 'i');
				await settings.setProperty('/window-height', Math.round(geometry.height), 'i');
			}
		};
		if (ctx.argv.includes('--standalone') || ctx.argv.includes('--start-hidden')) {
			throw new Error('Native Task Manager does not yet support standalone or hidden launch');
		}
		await bus.requestName(busName);
		const unexports: (() => void)[] = [];
		let opened = false;
		try {
			const activate = async () => { await open(); return []; };
			for (const interfaceName of ['org.gtk.Application', 'org.freedesktop.Application']) {
				unexports.push(bus.exportObject('/xfce/taskmanager', interfaceName, {
					Activate: activate,
				}, { methods: { Activate: { inSignature: 'a{sv}', outSignature: '' } } }));
			}
			await open();
			opened = true;
			const worker = await createWorker(ctx);
			let disposed = false;
			return {
				receive: message => worker.receive(message),
				async launch(argv) {
					if (argv.includes('--standalone')) {
						throw new Error('Native Task Manager does not yet support standalone launch');
					}
					// A hidden launch never activates an already running GApplication.
					if (!disposed && !argv.includes('--start-hidden')) await open();
				},
				beforeClose: saveGeometry,
				async dispose() {
					if (disposed) return;
					disposed = true;
					worker.dispose?.();
					try { for (const unexport of unexports.reverse()) unexport(); }
					finally { await bus.releaseName(busName); }
				},
			};
		} catch (error) {
			try {
				if (opened) await host.closeView();
			} finally {
				try { for (const unexport of unexports.reverse()) unexport(); }
				finally { await bus.releaseName(busName); }
			}
			throw error;
		}
	},
};
export default port;

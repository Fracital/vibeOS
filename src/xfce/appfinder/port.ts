// xfce4-appfinder src/main.c and appfinder-gdbus.c, 1ce6be94.
// Opt-in registry descriptor only. Actual guest activation and WM view adapters
// are owned by vgtk. The current host supports one view per persistent service;
// /single-window=false, --disable-server, --replace and CLI output are pending.
import type { NativePortDescriptor, NativePortHost, NativePortContext } from '../../vgtk/platform/nativePorts';
import type { CloneValue, ProgramMessage } from '../../vgtk';
import { createWorker } from './appfinder.worker';
import { createView } from './appfinder.view';
import { parseLaunch } from './appfinder-options';
export { parseLaunch } from './appfinder-options';

const service = 'org.xfce.Appfinder';
const objectPath = '/org/xfce/Appfinder';
const methods = {
	OpenWindow: { inSignature: 'bs', outSignature: '' },
	ToggleWindow: { inSignature: 'bs', outSignature: '' },
	Quit: { inSignature: '', outSignature: '' },
};
const introspectionXml = '<node><interface name="org.xfce.Appfinder">' +
	'<method name="OpenWindow"><arg type="b" name="expanded" direction="in"/><arg type="s" name="startup-id" direction="in"/></method>' +
	'<method name="ToggleWindow"><arg type="b" name="expanded" direction="in"/><arg type="s" name="startup-id" direction="in"/></method>' +
	'<method name="Quit"/></interface></node>';


async function start(host: NativePortHost, context: NativePortContext) {
	const initial = parseLaunch(context.argv);
	if (initial.version || initial.help) throw Error('Appfinder CLI output requires a kernel invocation');
	let effects: Promise<void> = Promise.resolve();
	let active = true;
	const send = (type: string, payload?: CloneValue) => {
		effects = effects.then(async () => {
			if (!active) return;
			if (type === 'open') {
				const options = payload as { expanded: boolean; width: number; height: number; position: 'center' | 'none' };
				await host.openView({ title: 'Application Finder', width: options.width, height: options.height, position: options.position });
			} else if (type === 'close') {
				await host.closeView();
				return;
			}
			context.send(type, payload);
		});
		// attach rejection handler immediately; receive/launch also await effects.
		void effects.catch(() => {});
	};
	const worker = await createWorker({ ...context, send });
	const bus = context.services.bus;
	let unexport: (() => void) | undefined;
	let owned = false;
	let serial: Promise<void> = Promise.resolve();
	const receive = (message: ProgramMessage): Promise<void> => {
		const next = serial.then(async () => {
			if (!active) return;
			await worker.receive(message);
			await effects;
		});
		serial = next.catch(() => {});
		return next;
	};
	const openWindow = (expanded: boolean, toggle = false) => receive({ type: 'open', payload: { expanded, toggle } });
	const launch = async (argv: readonly string[]) => {
		const options = parseLaunch(argv);
		if (options.version || options.help) throw Error('Appfinder CLI output requires a kernel invocation');
		if (options.quit) await receive({ type: 'close' });
		else if (!options.daemon) await openWindow(options.expanded, options.toggle);
	};
	async function dispose() {
		if (!active) return;
		active = false;
		unexport?.();
		try {
			worker.dispose?.();
			await serial;
			await effects.catch(() => {});
		} finally {
			if (owned) await bus.releaseName(service);
		}
	}
	try {
		unexport = bus.exportObject(objectPath, service, {
			OpenWindow: async args => { await openWindow(args[0] === true); return []; },
			ToggleWindow: async args => { await openWindow(args[0] === true, true); return []; },
			Quit: async () => { await receive({ type: 'close' }); return []; },
		}, { methods, introspectionXml });
		await bus.requestName(service);
		owned = true;
		await launch(context.argv);
	} catch (error) {
		await dispose();
		throw error;
	}
	return {
		receive,
		launch,
		async beforeClose(geometry: { width: number; height: number; maximized: boolean; fullscreen: boolean }) {
			if (!geometry.maximized && !geometry.fullscreen) {
				await receive({ type: 'configure', payload: { width: geometry.width, height: geometry.height } });
			}
			await receive({ type: 'view-closed' });
		},
		dispose,
	};
}

export const port: NativePortDescriptor = {
	id: 'appfinder',
	replaces: ['xfce4-appfinder', 'xfrun4'],
	busNames: [service],
	startup: 'on-demand',
	closePolicy: 'keep-running',
	view: createView,
	start,
};
export default port;

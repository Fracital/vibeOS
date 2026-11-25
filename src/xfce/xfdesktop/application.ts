// xfdesktop src/xfdesktop-application.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// GApplication actions and remote invocation on the guest session bus.
// Version/help stdout and remote process exit lifecycle still require the
// per-invocation CLI transport; unsupported command lines return failure.
import type { Bus, BusHandler, Unsubscribe, Variant } from '../../vgtk/platform/index.ts';
import type { XfdesktopWorker } from './xfdesktop.worker.ts';

export const APPLICATION_ID = 'org.xfce.xfdesktop';
export const APPLICATION_PATH = '/org/xfce/xfdesktop';

const actions = [
	['reload', ''], ['next', ''], ['quit', ''], ['menu', 'b'], ['arrange', ''], ['debug', 'b'],
] as const;
const actionArgs = new Map<string, string>(actions);
const actionDescription = (name: string): [boolean, string, Variant[]] => [true, actionArgs.get(name) ?? '', []];

function variantValue(value: unknown): unknown {
	if (value && typeof value === 'object' && 'value' in value) return (value as Variant).value;
	return value;
}

export async function registerApplication(bus: Bus, app: XfdesktopWorker): Promise<() => Promise<void>> {
	const exports: Unsubscribe[] = [];
	let owns = false;
	const activate = async (name: string, parameters: unknown[]): Promise<void> => {
		if (!actionArgs.has(name)) throw Error('Unknown xfdesktop action: ' + name);
		switch (name) {
			case 'menu': await app.launch(['xfdesktop', variantValue(parameters[0]) === false ? '--windowlist' : '--menu']); break;
			case 'debug': break;
			default: await app.launch(['xfdesktop', '--' + name]); break;
		}
	};
	const exportInterface = (
		interfaceName: string,
		handlers: Record<string, BusHandler>,
		methods: Record<string, { inSignature: string; outSignature: string }>,
	) => exports.push(bus.exportObject(APPLICATION_PATH, interfaceName, handlers, { methods }));
	try {
		exportInterface('org.gtk.Actions', {
			List: () => [actions.map(([name]) => name)],
			Describe: ([name]) => {
				if (!actionArgs.has(String(name))) throw Error('Unknown xfdesktop action: ' + name);
				return [actionDescription(String(name))];
			},
			DescribeAll: () => [Object.fromEntries(actions.map(([name]) => [name, actionDescription(name)]))],
			Activate: async ([name, parameters]) => { await activate(String(name), Array.isArray(parameters) ? parameters : []); return []; },
			SetState: () => { throw Error('xfdesktop actions have no state'); },
		}, {
			List: { inSignature: '', outSignature: 'as' },
			Describe: { inSignature: 's', outSignature: '(bgav)' },
			DescribeAll: { inSignature: '', outSignature: 'a{s(bgav)}' },
			Activate: { inSignature: 'sava{sv}', outSignature: '' },
			SetState: { inSignature: 'sva{sv}', outSignature: '' },
		});
		exportInterface('org.gtk.Application', {
			Activate: () => [],
			Open: () => { throw Error('xfdesktop does not handle file-open invocations'); },
			CommandLine: async ([_path, rawArgv]) => {
				if (!Array.isArray(rawArgv)) return [1];
				const argv = rawArgv.map(arg => {
					const bytes = arg instanceof Uint8Array ? arg : Array.isArray(arg) ? Uint8Array.from(arg) : new Uint8Array();
					return new TextDecoder().decode(bytes).replace(/\0$/, '');
				});
				if (argv.length < 2 || !argv.slice(1).some(arg => ['--reload', '-R', '--next', '-N', '--menu', '-M', '--windowlist', '-W', '--arrange', '-A', '--quit', '-Q'].includes(arg))) return [1];
				try { await app.launch(argv); return [0]; }
				catch { return [1]; }
			},
		}, {
			Activate: { inSignature: 'a{sv}', outSignature: '' },
			Open: { inSignature: 'assa{sv}', outSignature: '' },
			CommandLine: { inSignature: 'oaaya{sv}', outSignature: 'i' },
		});
		exportInterface('org.freedesktop.Application', {
			Activate: () => [],
			Open: () => { throw Error('xfdesktop does not handle file-open invocations'); },
			ActivateAction: async ([name, parameters]) => { await activate(String(name), Array.isArray(parameters) ? parameters : []); return []; },
		}, {
			Activate: { inSignature: 'a{sv}', outSignature: '' },
			Open: { inSignature: 'asa{sv}', outSignature: '' },
			ActivateAction: { inSignature: 'sava{sv}', outSignature: '' },
		});
		await bus.requestName(APPLICATION_ID);
		owns = true;
	} catch (error) {
		for (const unregister of exports.reverse()) unregister();
		throw error;
	}
	return async () => {
		for (const unregister of exports.reverse()) unregister();
		if (owns) {
			owns = false;
			await bus.releaseName(APPLICATION_ID);
		}
	};
}

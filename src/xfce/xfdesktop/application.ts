// xfdesktop src/xfdesktop-application.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// The org.gtk.Actions, org.gtk.Application and org.freedesktop.Application
// export GApplication makes for the primary instance, on the guest session
// bus. Actions and command lines reach XfdesktopApplication
// (xfdesktop-application.ts) through the program's launch. Version/help
// stdout of the remote invocation is the CLI transport's.
import type { Bus, BusHandler, Unsubscribe, Variant } from '../../vgtk/platform/index.ts';
import { handleOption, parseRemoteOptions } from './options.ts';
import { GStrHashTable } from './ghash-table.ts';

/**
 * The running application as the export reaches it: a command line from
 * another invocation, answered with its exit status (a void result is 0).
 * XfdesktopProgram.launch runs xfdesktop_application_command_line.
 */
export interface XfdesktopCommandLineTarget {
	launch(argv: readonly string[]): Promise<number | void> | number | void;
}

export const APPLICATION_ID = 'org.xfce.xfdesktop';
export const APPLICATION_PATH = '/org/xfce/xfdesktop';

const actions = [
	['reload', ''], ['next', ''], ['quit', ''], ['menu', 'b'], ['arrange', ''], ['debug', 'b'],
] as const;
const actionArgs = new Map<string, string>(actions);
// GSimpleActionGroup keeps its actions in a g_str_hash GHashTable, and
// List and DescribeAll walk it in bucket order (quit, arrange, menu, debug,
// next, reload), not in registration order; remote callers see that order.
const actionTable = new GStrHashTable<string>();
for (const [name, type] of actions) actionTable.set(name, type);
const actionOrder = [...actionTable.keys()];
const actionDescription = (name: string): [boolean, string, Variant[]] => [true, actionArgs.get(name) ?? '', []];

function dictValue(dict: unknown, key: string): unknown {
	if (Array.isArray(dict)) return dict.find(entry => Array.isArray(entry) && entry[0] === key)?.[1];
	if (dict && typeof dict === 'object') return (dict as Record<string, unknown>)[key];
	return undefined;
}

function variantValue(value: unknown): unknown {
	if (value && typeof value === 'object' && 'value' in value) return (value as Variant).value;
	return value;
}

export async function registerApplication(bus: Bus, app: XfdesktopCommandLineTarget): Promise<() => Promise<void>> {
	const registrations: Unsubscribe[] = [];
	let owns = false;
	const activate = async (name: string, parameters: unknown[]): Promise<void> => {
		if (!actionArgs.has(name)) throw Error('Unknown xfdesktop action: ' + name);
		switch (name) {
			case 'menu':
			case 'debug': {
				const value = variantValue(parameters[0]);
				if (parameters.length !== 1 || typeof value !== 'boolean') throw Error('Expected boolean action argument');
				await app.launch(['xfdesktop', name === 'menu' ? (value ? '--menu' : '--windowlist') : (value ? '--enable-debug' : '--disable-debug')]);
				break;
			}
			default: await app.launch(['xfdesktop', '--' + name]); break;
		}
	};
	const exportInterface = (
		interfaceName: string,
		handlers: Record<string, BusHandler>,
		methods: Record<string, { inSignature: string; outSignature: string }>,
	) => registrations.push(bus.exportObject(APPLICATION_PATH, interfaceName, handlers, { methods }));
	try {
		exportInterface('org.gtk.Actions', {
			List: () => [[...actionOrder]],
			Describe: ([name]) => {
				if (!actionArgs.has(String(name))) throw Error('Unknown xfdesktop action: ' + name);
				return [actionDescription(String(name))];
			},
			// The wire writer encodes a{..} from [key, value] pairs; a plain
			// object made every remote CLI fail before it sent CommandLine.
			DescribeAll: () => [actionOrder.map(name => [name, actionDescription(name)])],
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
			CommandLine: async ([_path, rawArgv, platformData]) => {
				if (!Array.isArray(rawArgv)) return [1];
				const argv = rawArgv.map(arg => {
					const bytes = arg instanceof Uint8Array ? arg : Array.isArray(arg) ? Uint8Array.from(arg) : new Uint8Array();
					return new TextDecoder().decode(bytes).replace(/\0$/, '');
				});
				// xfdesktop_application_command_line answers with its status.
				try {
					// GLib removes recognized options from argv and sends them in
					// the platform-data options GVariantDict. Prefer that dict
					// when present; raw argv remains supported for direct callers.
					const options = variantValue(dictValue(platformData, 'options'));
					const parsed = options === undefined ? parseRemoteOptions(argv) : new Map(
						['quit', 'reload', 'next', 'menu', 'windowlist', 'arrange', 'enable-debug', 'disable-debug']
							.map(name => [name, variantValue(dictValue(options, name)) === true]));
					if (!handleOption(parsed)) return [1];
					const args = options === undefined ? argv : [argv[0] || 'xfdesktop', ...[...parsed].filter(([, enabled]) => enabled).map(([name]) => '--' + name)];
					const status = await app.launch(args);
					return [typeof status === 'number' ? status : 0];
				}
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
		for (const unregister of registrations.reverse()) unregister();
		throw error;
	}
	return async () => {
		for (const unregister of registrations.reverse()) unregister();
		if (owns) {
			owns = false;
			await bus.releaseName(APPLICATION_ID);
		}
	};
}

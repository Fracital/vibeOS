// xfce4-panel e801d6e2, panel/main.c: the command line of a second
// xfce4-panel process, which talks to the running panel over D-Bus.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. A kernel invocation with a client option runs here and
// gets its stdout, stderr and exit status; a plain launch is the panel itself
// (port-service.ts). xfce_dialog_show_error and the "start the panel?"
// confirmation need a GTK display the command process lacks, so their text
// goes to stderr.
import type { PlatformServices } from '../../vgtk/platform/index.ts';
import type { NativeCliProcess } from '../../vgtk/platform/cli.ts';
import type { Bus } from '../../vgtk/platform/types.ts';
import {
	panelDBusClientAddNewItem, panelDBusClientDisplayItemsDialog, panelDBusClientDisplayPreferencesDialog,
	panelDBusClientPluginEvent, panelDBusClientSave, panelDBusClientTerminate,
} from './panel-dbus-client.ts';
import { PACKAGE_BUGREPORT, PACKAGE_NAME, VERSION_FULL, XFCE_VERSION_STRING, COPYRIGHT_YEAR } from './panel-dialogs.ts';
import { popupWhiskermenuMain } from './plugins/whiskermenu/popup-whiskermenu.ts';

export interface PanelOptions {
	preferences: number;
	addItems: number;
	save: boolean;
	add: string | null;
	restart: boolean;
	quit: boolean;
	version: boolean;
	disableWmCheck: boolean;
	pluginEvent: string | null;
	socketId: number;
	arguments: string[];
	help: 'main' | 'all' | 'gtk' | 'sm-client' | null;
	smClientId: string | null;
	smClientDisable: boolean;
}

// option_entries[]: long name, short name, argument kind, description, argument description
interface OptionEntry { long: string; short?: string; arg: 'none' | 'optional-int' | 'string' | 'int'; description?: string; argDescription?: string; hidden?: boolean; group: 'main' | 'gtk' | 'sm-client' }
const entries: OptionEntry[] = [
	{ long: 'preferences', short: 'p', arg: 'optional-int', description: 'Show the \'Panel Preferences\' dialog', argDescription: 'PANEL-NUMBER', group: 'main' },
	{ long: 'add-items', short: 'a', arg: 'optional-int', description: 'Show the \'Add New Items\' dialog', argDescription: 'PANEL-NUMBER', group: 'main' },
	{ long: 'save', short: 's', arg: 'none', description: 'Save the panel configuration', group: 'main' },
	{ long: 'add', arg: 'string', description: 'Add a new plugin to the panel', argDescription: 'PLUGIN-NAME', group: 'main' },
	{ long: 'restart', short: 'r', arg: 'none', description: 'Restart the running panel instance', group: 'main' },
	{ long: 'quit', short: 'q', arg: 'none', description: 'Quit the running panel instance', group: 'main' },
	{ long: 'disable-wm-check', short: 'd', arg: 'none', description: 'Do not wait for a window manager on startup', group: 'main' },
	{ long: 'version', short: 'V', arg: 'none', description: 'Print version information and exit', group: 'main' },
	{ long: 'plugin-event', arg: 'string', hidden: true, group: 'main' },
	{ long: 'socket-id', arg: 'int', hidden: true, group: 'main' },
	// gtk_get_option_group (TRUE) of the Broadway GTK build
	{ long: 'class', arg: 'string', description: 'Program class as used by the window manager', argDescription: 'CLASS', group: 'gtk' },
	{ long: 'name', arg: 'string', description: 'Program name as used by the window manager', argDescription: 'NAME', group: 'gtk' },
	{ long: 'gtk-module', arg: 'string', description: 'Load additional GTK+ modules', argDescription: 'MODULES', group: 'gtk' },
	{ long: 'g-fatal-warnings', arg: 'none', description: 'Make all warnings fatal', group: 'gtk' },
	{ long: 'display', arg: 'string', description: 'X display to use', argDescription: 'DISPLAY', group: 'gtk' },
	// xfce_session_client_get_option_group
	{ long: 'sm-client-id', arg: 'string', description: 'Session management client ID', argDescription: 'ID', group: 'sm-client' },
	{ long: 'sm-client-disable', arg: 'none', description: 'Disable session management', group: 'sm-client' },
];

export class PanelOptionParseError extends Error {}

// panel_callback_handler: MAX (0, atoi (value)), or 0 without a value
const atoi = (value: string) => { const n = Number.parseInt(value.trim(), 10); return Number.isNaN(n) ? 0 : Math.max(-2147483648, Math.min(2147483647, n)); };

// g_option_context_parse over option_entries and the GTK and session groups
export function parsePanelOptions(argv: readonly string[]): PanelOptions {
	const options: PanelOptions = {
		preferences: -1, addItems: -1, save: false, add: null, restart: false, quit: false, version: false,
		disableWmCheck: false, pluginEvent: null, socketId: 0, arguments: [], help: null,
		smClientId: null, smClientDisable: false,
	};
	const set = (entry: OptionEntry, value: string | null, name: string) => {
		switch (entry.long) {
			case 'preferences': options.preferences = value !== null ? Math.max(0, atoi(value)) : 0; break;
			case 'add-items': options.addItems = value !== null ? Math.max(0, atoi(value)) : 0; break;
			case 'save': options.save = true; break;
			case 'add': options.add = value; break;
			case 'restart': options.restart = true; break;
			case 'quit': options.quit = true; break;
			case 'disable-wm-check': options.disableWmCheck = true; break;
			case 'version': options.version = true; break;
			case 'plugin-event': options.pluginEvent = value; break;
			case 'socket-id': {
				if (value === null || !/^\s*[+-]?\d+\s*$/.test(value)) throw new PanelOptionParseError('Cannot parse integer value \u201c' + value + '\u201d for ' + name);
				const n = Number.parseInt(value, 10);
				if (n < -2147483648 || n > 2147483647) throw new PanelOptionParseError('Integer value \u201c' + value + '\u201d for ' + name + ' out of range');
				options.socketId = n;
				break;
			}
			case 'sm-client-id': options.smClientId = value; break;
			case 'sm-client-disable': options.smClientDisable = true; break;
		}
	};
	for (let i = 1; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--') { options.arguments.push(...argv.slice(i + 1)); break; }
		if (arg === '-h' || arg === '--help' || arg === '-?') { options.help = 'main'; continue; }
		if (arg === '--help-all') { options.help = 'all'; continue; }
		if (arg === '--help-gtk') { options.help = 'gtk'; continue; }
		if (arg === '--help-sm-client') { options.help = 'sm-client'; continue; }
		if (arg.startsWith('--')) {
			const eq = arg.indexOf('=');
			const key = eq < 0 ? arg.slice(2) : arg.slice(2, eq);
			const entry = entries.find(item => item.long === key);
			if (!entry) throw new PanelOptionParseError('Unknown option ' + arg);
			const name = '--' + entry.long;
			if (entry.arg === 'none') {
				if (eq >= 0) throw new PanelOptionParseError('Unknown option ' + arg);
				set(entry, null, name);
			} else if (eq >= 0) set(entry, arg.slice(eq + 1), name);
			else if (i < argv.length - 1 && !(entry.arg === 'optional-int' && argv[i + 1].startsWith('-'))) set(entry, argv[++i], name);
			else if (entry.arg === 'optional-int') set(entry, null, name);
			else throw new PanelOptionParseError('Missing argument for ' + name);
			continue;
		}
		if (arg.startsWith('-') && arg.length > 1) {
			// a group of short options; one taking a value takes the next argv
			let consumed = false;
			for (const c of arg.slice(1)) {
				const entry = entries.find(item => item.short === c);
				if (!entry) throw new PanelOptionParseError('Unknown option ' + arg);
				const name = '-' + c;
				if (entry.arg === 'none') { set(entry, null, name); continue; }
				if (consumed) throw new PanelOptionParseError('Error parsing option ' + name);
				if (i < argv.length - 1 && !(entry.arg === 'optional-int' && argv[i + 1].startsWith('-'))) { set(entry, argv[i + 1], name); consumed = true; }
				else if (entry.arg === 'optional-int') set(entry, null, name);
				else throw new PanelOptionParseError('Missing argument for ' + name);
			}
			if (consumed) i++;
			continue;
		}
		options.arguments.push(arg);
	}
	return options;
}

// whether the options make this process a D-Bus client (or print and exit)
export function isPanelClient(options: PanelOptions): boolean {
	return options.help !== null || options.version || options.preferences >= 0 || options.addItems >= 0 || options.save ||
		options.add !== null || options.restart || options.quit || options.pluginEvent !== null;
}

// g_option_context_get_help
export function panelHelp(kind: NonNullable<PanelOptions['help']>): string {
	const rows = (group: OptionEntry['group']) => entries.filter(entry => entry.group === group && !entry.hidden).map(entry => {
		const left = (entry.short ? '-' + entry.short + ', ' : '') + '--' + entry.long + (entry.argDescription ? '=' + entry.argDescription : '');
		return [left, entry.description ?? ''] as const;
	});
	const help: (readonly [string, string])[] = [
		['-h, --help', 'Show help options'], ['--help-all', 'Show all help options'],
		['--help-gtk', 'Show GTK+ Options'], ['--help-sm-client', 'Show session management options'],
	];
	const sections: [string, (readonly [string, string])[]][] = [['Help Options:', help]];
	if (kind === 'all' || kind === 'gtk') sections.push(['GTK+ Options', rows('gtk')]);
	if (kind === 'all' || kind === 'sm-client') sections.push(['Session management options', rows('sm-client')]);
	if (kind === 'main' || kind === 'all') sections.push(['Application Options:', rows('main')]);
	const width = Math.max(...sections.flatMap(([, list]) => list.map(([left]) => left.length))) + 4;
	let text = 'Usage:\n  ' + PACKAGE_NAME + ' [OPTION\u2026] [ARGUMENTS...]\n\n';
	for (const [title, list] of sections) {
		text += title + '\n';
		for (const [left, right] of list) text += '  ' + left.padEnd(width - 2) + right + '\n';
		text += '\n';
	}
	return text;
}

// the --version text of main ()
export function panelVersion(options: PanelOptions): string {
	let text = options.arguments.length ? options.arguments[0] + ' (' + PACKAGE_NAME + ')' : PACKAGE_NAME;
	text += ' ' + VERSION_FULL + ' (Xfce ' + XFCE_VERSION_STRING + ')\n\n';
	text += 'Copyright (c) 2004-' + COPYRIGHT_YEAR + '\n';
	text += '\tThe Xfce development team. All rights reserved.\n\n';
	text += 'Please report bugs to <' + PACKAGE_BUGREPORT + '>.\n';
	return text;
}

const encoder = new TextEncoder();
const G_LOG_DOMAIN = 'xfce4-panel';
// error->code == G_DBUS_ERROR_NAME_HAS_NO_OWNER
const nameHasNoOwner = (error: unknown) => error instanceof Error && error.name === 'org.freedesktop.DBus.Error.NameHasNoOwner';
const basename = (path: string) => path.substring(path.lastIndexOf('/') + 1);

interface PanelCliInvocation {
	readonly pid: number;
	readonly argv: readonly string[];
	stdout(bytes: Uint8Array): Promise<void>;
	stderr(bytes: Uint8Array): Promise<void>;
}

// plugins/applicationsmenu/xfce4-popup-applicationsmenu.sh
async function runPopupApplicationsMenu(invocation: PanelCliInvocation, getBus: () => Promise<Pick<Bus, 'call'>>): Promise<number> {
	const print = (text: string) => invocation.stdout(encoder.encode(text));
	const arg1 = invocation.argv[1];
	const prog = basename(invocation.argv[0] ?? 'xfce4-popup-applicationsmenu') || 'xfce4-popup-applicationsmenu';
	if (arg1 === '-h' || arg1 === '--help' || arg1 === '-?') {
		await print(
			'Usage:\n' +
			'  ' + prog + ' [OPTION...]\n\n' +
			'Options:\n' +
			'  -p, --pointer   Popup menu at current mouse position\n' +
			'  -h, --help      Show help options\n' +
			'  -V, --version   Print version information and exit\n'
		);
		return 0;
	}
	if (arg1 === '-V' || arg1 === '--version') {
		await print(panelVersion({
			preferences: -1, addItems: -1, save: false, add: null, restart: false, quit: false, version: true,
			disableWmCheck: false, pluginEvent: null, socketId: 0, arguments: [prog], help: null,
			smClientId: null, smClientDisable: false,
		}));
		return 0;
	}
	const atPointer = arg1 === '-p' || arg1 === '--pointer';
	try {
		const succeed = await panelDBusClientPluginEvent(await getBus(), 'applicationsmenu:popup:bool:' + (atPointer ? 'true' : 'false'));
		return succeed ? 0 : 1;
	} catch (error) {
		const message = nameHasNoOwner(error)
			? 'No running instance of ' + G_LOG_DOMAIN + ' was found'
			: error instanceof Error ? error.message : String(error);
		await invocation.stderr(encoder.encode(G_LOG_DOMAIN + ': Failed to send D-Bus message: ' + message + '\n'));
		return 1;
	}
}

// panel-plugin/xfce4-popup-whiskermenu.cpp via popupWhiskermenuMain
async function runPopupWhiskerMenu(
	invocation: PanelCliInvocation,
	services: Pick<PlatformServices, 'bus'> & Partial<Pick<PlatformServices, 'xfconf'>>,
	getBus: () => Promise<Pick<Bus, 'call'>>,
): Promise<number> {
	const prog = basename(invocation.argv[0] ?? 'xfce4-popup-whiskermenu') || 'xfce4-popup-whiskermenu';
	for (let i = 1; i < invocation.argv.length; i++) {
		const arg = invocation.argv[i];
		if (arg === '--') break;
		if (arg === '-h' || arg === '--help' || arg === '-?') {
			await invocation.stdout(encoder.encode(
				'Usage:\n' +
				'  ' + prog + ' [OPTION...]\n\n' +
				'Help Options:\n' +
				'  -h, --help         Show help options\n\n' +
				'Application Options:\n' +
				'  -p, --pointer      Popup menu at current mouse position\n' +
				'  -c, --center       Popup menu at center of screen\n' +
				'  -l, --list         Print available menu instance IDs\n' +
				'  -i, --instance=ID  Choose which menu to popup by instance ID\n' +
				'  -V, --version      Print version information\n'
			));
			return 0;
		}
	}
	let pending = Promise.resolve();
	const output = {
		out(text: string) { pending = pending.then(() => invocation.stdout(encoder.encode(text))); },
		err(text: string) { pending = pending.then(() => invocation.stderr(encoder.encode(text))); },
	};
	const channel = services.xfconf
		? services.xfconf.channel('xfce4-panel')
		: { getProperty: async <T,>(_path: string, fallback?: T) => fallback as T };
	const lazyBus: Pick<Bus, 'call'> = {
		call: async (destination, path, interfaceName, method, signature, args) =>
			(await getBus()).call(destination, path, interfaceName, method, signature, args),
	};
	const code = await popupWhiskermenuMain(invocation.argv, channel, lazyBus, output);
	await pending;
	return code;
}

// main () from the option parse to dbus_return, for a client invocation
export async function runPanelClient(
	invocation: PanelCliInvocation,
	services: Pick<PlatformServices, 'bus'> & Partial<Pick<PlatformServices, 'xfconf'>>,
	process?: NativeCliProcess,
): Promise<number> {
	const prog = basename(invocation.argv[0] ?? '');
	let ownedBus: (Bus & { dispose(): void }) | undefined;
	const getBus = async (): Promise<Pick<Bus, 'call'>> => {
		if (!process) return services.bus;
		if (!ownedBus) {
			try { ownedBus = await process.connectBus(); }
			catch { return services.bus; }
		}
		return ownedBus;
	};
	try {
		if (prog === 'xfce4-popup-applicationsmenu') {
			return await runPopupApplicationsMenu(invocation, getBus);
		}
		if (prog === 'xfce4-popup-whiskermenu') {
			return await runPopupWhiskerMenu(invocation, services, getBus);
		}
		const print = (text: string) => invocation.stdout(encoder.encode(text));
		let options: PanelOptions;
		try {
			options = parsePanelOptions(invocation.argv);
		} catch (error) {
			await print(PACKAGE_NAME + ': ' + (error instanceof Error ? error.message : String(error)) + '.\n');
			await print('Type "' + G_LOG_DOMAIN + ' --help" for usage.\n');
			return 1;
		}
		if (options.help !== null) {
			await print(panelHelp(options.help));
			return 0;
		}
		if (options.version) {
			await print(panelVersion(options));
			return 0;
		}
		let succeed = false;
		let failure: unknown;
		try {
			const bus = await getBus();
			if (options.preferences >= 0) await panelDBusClientDisplayPreferencesDialog(bus, options.preferences, options.socketId);
			else if (options.addItems >= 0) await panelDBusClientDisplayItemsDialog(bus, options.addItems);
			else if (options.save) await panelDBusClientSave(bus);
			else if (options.add !== null) await panelDBusClientAddNewItem(bus, options.add, options.arguments);
			else if (options.restart || options.quit) await panelDBusClientTerminate(bus, options.restart);
			// the panel returns EXIT_FAILURE if the dbus event succeeds, but no
			// suitable plugin was found on the service side
			else if (options.pluginEvent !== null) {
				if (!await panelDBusClientPluginEvent(bus, options.pluginEvent)) return 1;
			}
			succeed = true;
		} catch (error) {
			failure = error;
		}
		if (failure !== undefined) {
			let errorMsg: string;
			if (options.preferences >= 0) errorMsg = 'Failed to show the preferences dialog';
			else if (options.addItems >= 0) errorMsg = 'Failed to show the add new items dialog';
			else if (options.save) errorMsg = 'Failed to save the panel configuration';
			else if (options.add !== null) errorMsg = 'Failed to add a plugin to the panel';
			else if (options.restart) errorMsg = 'Failed to restart the panel';
			else if (options.quit) errorMsg = 'Failed to quit the panel';
			else errorMsg = 'Failed to send D-Bus message';
			let message = failure instanceof Error ? failure.message : String(failure);
			if (nameHasNoOwner(failure)) {
				// upstream asks "Do you want to start the panel?" for --preferences
				// and --restart; without a display the answer is no
				message = 'No running instance of ' + G_LOG_DOMAIN + ' was found';
			}
			await invocation.stderr(encoder.encode(G_LOG_DOMAIN + ': ' + errorMsg + ': ' + message + '\n'));
		}
		return succeed ? 0 : 1;
	} finally {
		ownedBus?.dispose();
	}
}

// the NativeCliDescriptor of the panel port (src/vgtk/platform/cli.ts)
export const panelCli = {
	names: ['xfce4-panel', 'xfce4-popup-applicationsmenu', 'xfce4-popup-whiskermenu'] as readonly string[],
	// a plain launch is the panel; a client option, a popup helper, or an argv
	// the option parser rejects (main () prints the error and exits) is a command
	matches(argv: readonly string[]): boolean {
		const prog = basename(argv[0] ?? '');
		if (prog === 'xfce4-popup-applicationsmenu' || prog === 'xfce4-popup-whiskermenu') return true;
		try { return isPanelClient(parsePanelOptions(argv)); } catch { return true; }
	},
	async run(invocation: PanelCliInvocation, services: PlatformServices, _view?: unknown, process?: NativeCliProcess): Promise<{ code: number }> {
		if (!Number.isSafeInteger(invocation.pid) || invocation.pid <= 0) throw Error('Panel CLI requires kernel PID');
		return { code: await runPanelClient(invocation, services, process) };
	},
};

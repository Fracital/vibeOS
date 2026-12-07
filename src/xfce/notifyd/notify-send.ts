// libnotify 0.8.9, tools/notify-send.c.
// Copyright (C) 2004 Christian Hammond. LGPL-2.1-or-later.
// Pure-JS CLI replacement that sends org.freedesktop.Notifications.Notify
// over the session bus via NativeCliProcess.connectBus().
import type { NativeCliDescriptor, NativeCliInvocation, NativeCliProcess, NativeCliResult } from '../../vgtk/platform/cli.ts';
import type { PlatformServices } from '../../vgtk/platform/index.ts';
import type { Bus, Unsubscribe, Variant } from '../../vgtk/platform/types.ts';

const FDO_NAME = 'org.freedesktop.Notifications';
const FDO_PATH = '/org/freedesktop/Notifications';
const VERSION = '0.8.9';
const encoder = new TextEncoder();

export interface NotifySendOptions {
	urgency: number;
	expireTime: number;
	appName: string;
	icon: string | null;
	appIcon: string | null;
	category: string | null;
	transient: boolean;
	hints: [string, Variant][];
	actions: string[];
	printId: boolean;
	replaceId: number;
	wait: boolean;
	help: boolean;
	version: boolean;
	summary: string | null;
	body: string;
}

export class NotifySendParseError extends Error {}

function parseInt32(text: string, optionName: string): number {
	if (!/^\s*[+-]?\d+\s*$/.test(text)) {
		throw new NotifySendParseError('Cannot parse integer value "' + text + '" for ' + optionName);
	}
	const n = Number.parseInt(text.trim(), 10);
	if (n < -2147483648 || n > 2147483647) {
		throw new NotifySendParseError('Integer value "' + text + '" for ' + optionName + ' out of range');
	}
	return n;
}

function parseHint(spec: string): [string, Variant] {
	const match = /^([^:]+):([^:]+):([\s\S]*)$/.exec(spec);
	if (!match) {
		throw new NotifySendParseError('Invalid hint "' + spec + '". Valid format is TYPE:NAME:VALUE.');
	}
	const [, rawType, name, rawValue] = match;
	switch (rawType.toLowerCase()) {
		case 'string':
			return [name, { signature: 's', value: rawValue }];
		case 'int': {
			const n = parseInt32(rawValue, '--hint');
			return [name, { signature: 'i', value: n }];
		}
		case 'double': {
			const n = Number(rawValue);
			if (!rawValue.trim() || !Number.isFinite(n)) {
				throw new NotifySendParseError('Invalid double hint value "' + rawValue + '".');
			}
			return [name, { signature: 'd', value: n }];
		}
		case 'byte': {
			const trimmed = rawValue.trim();
			const n = /^0[xX][0-9a-fA-F]+$/.test(trimmed)
				? Number.parseInt(trimmed.slice(2), 16)
				: /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : NaN;
			if (!Number.isInteger(n) || n < 0 || n > 255) {
				throw new NotifySendParseError('Invalid byte hint value "' + rawValue + '".');
			}
			return [name, { signature: 'y', value: n }];
		}
		case 'boolean': {
			const lower = rawValue.trim().toLowerCase();
			let value: boolean;
			if (lower === 'true') value = true;
			else if (lower === 'false') value = false;
			else if (/^[+-]?\d+$/.test(lower)) value = Number(lower) !== 0;
			else throw new NotifySendParseError('Invalid boolean hint value "' + rawValue + '".');
			return [name, { signature: 'b', value }];
		}
		default:
			throw new NotifySendParseError('Invalid hint type "' + rawType + '". Valid types are int, double, string, byte, and boolean.');
	}
}

// g_strcompress subset for notification body text
function unescapeBody(text: string): string {
	let out = '';
	for (let i = 0; i < text.length; i++) {
		if (text[i] !== '\\' || i + 1 >= text.length) {
			out += text[i];
			continue;
		}
		const next = text[++i];
		switch (next) {
			case 'n': out += '\n'; break;
			case 'r': out += '\r'; break;
			case 't': out += '\t'; break;
			case 'b': out += '\b'; break;
			case 'f': out += '\f'; break;
			case 'v': out += '\v'; break;
			case 'a': out += '\x07'; break;
			case '\\': out += '\\'; break;
			case '"': out += '"'; break;
			case "'": out += "'"; break;
			default: out += next; break;
		}
	}
	return out;
}

export function notifySendHelp(): string {
	return [
		'Usage:',
		'  notify-send [OPTION...] <SUMMARY> [BODY] - create a notification',
		'',
		'Help Options:',
		'  -?, --help                        Show help options',
		'',
		'Application Options:',
		'  -u, --urgency=LEVEL               Specifies the urgency level (low, normal, critical).',
		'  -t, --expire-time=TIME            Specifies the timeout in milliseconds at which to expire the notification.',
		'  -a, --app-name=APP_NAME           Specifies the app name for the notification',
		'  -i, --icon=ICON                   Specifies an icon filename or stock icon to display.',
		'  -n, --app-icon=ICON               Specifies the app icon for the notification',
		'  -c, --category=TYPE[,TYPE...]     Specifies the notification category.',
		'  -e, --transient                   Create a transient notification',
		'  -h, --hint=TYPE:NAME:VALUE        Specifies basic extra data to pass. Valid types are boolean, int, double, string, and byte.',
		'  -p, --print-id                    Print the notification ID.',
		'  -r, --replace-id=REPLACE_ID       The ID of the notification to replace.',
		'  -w, --wait                        Wait for the notification to be closed before exiting.',
		'  -A, --action=[NAME=]Text...       Specifies the actions to display to the user.',
		'  -v, --version                     Version of the package.',
		'',
	].join('\n');
}

export function parseNotifySendOptions(argv: readonly string[]): NotifySendOptions {
	const options: NotifySendOptions = {
		urgency: 1,
		expireTime: -1,
		appName: 'notify-send',
		icon: null,
		appIcon: null,
		category: null,
		transient: false,
		hints: [],
		actions: [],
		printId: false,
		replaceId: 0,
		wait: false,
		help: false,
		version: false,
		summary: null,
		body: '',
	};
	const positional: string[] = [];
	let actionIndex = 0;

	const applyOption = (key: string, value: string | undefined, name: string): boolean => {
		switch (key) {
			case 'help':
			case '?':
				options.help = true;
				return false;
			case 'version':
			case 'v':
				options.version = true;
				return false;
			case 'transient':
			case 'e':
				options.transient = true;
				return false;
			case 'print-id':
			case 'p':
				options.printId = true;
				return false;
			case 'wait':
			case 'w':
				options.wait = true;
				return false;
			case 'urgency':
			case 'u': {
				if (value === undefined) throw new NotifySendParseError('Missing argument for ' + name);
				const level = ['low', 'normal', 'critical'].indexOf(value.toLowerCase());
				if (level < 0) {
					throw new NotifySendParseError('Unknown urgency ' + value + ' specified. Known urgency levels: low, normal, critical.');
				}
				options.urgency = level;
				return true;
			}
			case 'expire-time':
			case 't': {
				if (value === undefined) throw new NotifySendParseError('Missing argument for ' + name);
				options.expireTime = parseInt32(value, name);
				return true;
			}
			case 'app-name':
			case 'a': {
				if (value === undefined) throw new NotifySendParseError('Missing argument for ' + name);
				options.appName = value;
				return true;
			}
			case 'icon':
			case 'i': {
				if (value === undefined) throw new NotifySendParseError('Missing argument for ' + name);
				options.icon = value;
				return true;
			}
			case 'app-icon':
			case 'n': {
				if (value === undefined) throw new NotifySendParseError('Missing argument for ' + name);
				options.appIcon = value;
				return true;
			}
			case 'category':
			case 'c': {
				if (value === undefined) throw new NotifySendParseError('Missing argument for ' + name);
				options.category = value;
				return true;
			}
			case 'hint':
			case 'h': {
				if (value === undefined) throw new NotifySendParseError('Missing argument for ' + name);
				options.hints.push(parseHint(value));
				return true;
			}
			case 'replace-id':
			case 'r': {
				if (value === undefined) throw new NotifySendParseError('Missing argument for ' + name);
				const id = parseInt32(value, name);
				if (id < 0) throw new NotifySendParseError('Invalid replace ID "' + value + '".');
				options.replaceId = id >>> 0;
				return true;
			}
			case 'action':
			case 'A': {
				if (value === undefined) throw new NotifySendParseError('Missing argument for ' + name);
				const eq = value.indexOf('=');
				if (eq > 0) {
					options.actions.push(value.slice(0, eq), value.slice(eq + 1));
				} else {
					options.actions.push(String(actionIndex++), value);
				}
				return true;
			}
			default:
				throw new NotifySendParseError('Unknown option ' + name);
		}
	};

	const takesValue = new Set(['urgency', 'u', 'expire-time', 't', 'app-name', 'a', 'icon', 'i', 'app-icon', 'n', 'category', 'c', 'hint', 'h', 'replace-id', 'r', 'action', 'A']);

	for (let i = 1; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--') {
			positional.push(...argv.slice(i + 1));
			break;
		}
		if (arg.startsWith('--')) {
			const eq = arg.indexOf('=');
			const key = eq < 0 ? arg.slice(2) : arg.slice(2, eq);
			const name = '--' + key;
			if (!takesValue.has(key)) {
				if (eq >= 0) throw new NotifySendParseError('Unknown option ' + arg);
				applyOption(key, undefined, name);
			} else if (eq >= 0) {
				applyOption(key, arg.slice(eq + 1), name);
			} else if (i + 1 < argv.length) {
				applyOption(key, argv[++i], name);
			} else {
				throw new NotifySendParseError('Missing argument for ' + name);
			}
			continue;
		}
		if (arg.startsWith('-') && arg.length > 1) {
			// Bare -h with no following argument acts as --help; with a value it is --hint.
			if (arg === '-h' && i + 1 >= argv.length) {
				options.help = true;
				continue;
			}
			for (let j = 1; j < arg.length; j++) {
				const ch = arg[j];
				const name = '-' + ch;
				if (!takesValue.has(ch)) {
					applyOption(ch, undefined, name);
					continue;
				}
				const inline = j + 1 < arg.length ? arg.slice(j + 1) : undefined;
				if (inline !== undefined) {
					applyOption(ch, inline, name);
				} else if (i + 1 < argv.length) {
					applyOption(ch, argv[++i], name);
				} else {
					throw new NotifySendParseError('Missing argument for ' + name);
				}
				break;
			}
			continue;
		}
		positional.push(arg);
	}

	if (positional.length > 0) options.summary = positional[0];
	if (positional.length > 1) options.body = unescapeBody(positional[1]);
	if (positional.length > 2 && !options.help && !options.version) {
		throw new NotifySendParseError('Invalid number of options.');
	}
	return options;
}

export async function runNotifySend(
	io: NativeCliInvocation,
	services: Pick<PlatformServices, 'bus'>,
	process?: NativeCliProcess,
): Promise<NativeCliResult> {
	const writeOut = (text: string) => io.stdout(encoder.encode(text));
	const writeErr = (text: string) => io.stderr(encoder.encode(text));

	let options: NotifySendOptions;
	try {
		options = parseNotifySendOptions(io.argv);
	} catch (error) {
		await writeErr((error instanceof Error ? error.message : String(error)) + '\n');
		return { code: 1 };
	}

	if (options.help) {
		await writeOut(notifySendHelp());
		return { code: 0 };
	}
	if (options.version) {
		await writeOut('notify-send ' + VERSION + '\n');
		return { code: 0 };
	}
	if (options.summary === null || options.summary === '') {
		await writeErr('No summary specified.\n');
		return { code: 1 };
	}

	let ownedBus: (Bus & { dispose(): void }) | undefined;
	let bus: Bus;
	try {
		if (process) {
			ownedBus = await process.connectBus();
			bus = ownedBus;
		} else {
			bus = services.bus;
		}
	} catch (error) {
		await writeErr('Failed to connect to session bus: ' + (error instanceof Error ? error.message : String(error)) + '\n');
		return { code: 1 };
	}

	const unsubs: Unsubscribe[] = [];
	try {
		let specMajor = 1;
		let specMinor = 2;
		try {
			const info = await bus.call(FDO_NAME, FDO_PATH, FDO_NAME, 'GetServerInformation', '', []);
			if (typeof info[3] === 'string') {
				const parts = info[3].split('.').map(part => Number.parseInt(part, 10) || 0);
				specMajor = parts[0] ?? 1;
				specMinor = parts[1] ?? 0;
			}
		} catch {
			// If GetServerInformation fails, proceed to Notify so Notify reports the real D-Bus error.
		}
		const spec11 = specMajor > 1 || (specMajor === 1 && specMinor >= 1);
		const spec12 = specMajor > 1 || (specMajor === 1 && specMinor >= 2);

		const hintMap = new Map<string, Variant>();
		hintMap.set('urgency', { signature: 'y', value: options.urgency });
		if (options.category !== null) hintMap.set('category', { signature: 's', value: options.category });
		if (options.transient) hintMap.set('transient', { signature: 'b', value: true });
		if (options.icon && spec11) {
			hintMap.set(spec12 ? 'image-path' : 'image_path', { signature: 's', value: options.icon });
		}
		for (const [key, variant] of options.hints) hintMap.set(key, variant);
		if (!hintMap.has('sender-pid') && Number.isSafeInteger(io.pid) && io.pid > 0) {
			hintMap.set('sender-pid', { signature: 'x', value: BigInt(io.pid) });
		}

		const appIcon = options.appIcon ?? (!spec11 ? (options.icon ?? '') : '');

		// Subscribe before Notify when --wait is requested so an immediate close is not missed.
		let targetId: number | null = null;
		const closedIds = new Set<number>();
		const actionsById = new Map<number, string>();
		let resolveClosed: (() => void) | undefined;

		if (options.wait) {
			unsubs.push(bus.subscribe(
				{ path: FDO_PATH, interfaceName: FDO_NAME, member: 'NotificationClosed' },
				(signal) => {
					const closedId = Number(signal.args[0]);
					closedIds.add(closedId);
					if (targetId !== null && closedId === targetId) {
						resolveClosed?.();
					}
				},
			));
			if (options.actions.length > 0) {
				unsubs.push(bus.subscribe(
					{ path: FDO_PATH, interfaceName: FDO_NAME, member: 'ActionInvoked' },
					(signal) => {
						const actionId = Number(signal.args[0]);
						if (typeof signal.args[1] === 'string') {
							actionsById.set(actionId, signal.args[1]);
						}
					},
				));
			}
		}

		let id: number;
		try {
			const [reply] = await bus.call(FDO_NAME, FDO_PATH, FDO_NAME, 'Notify', 'susssasa{sv}i', [
				options.appName,
				options.replaceId >>> 0,
				appIcon,
				options.summary,
				options.body,
				options.actions,
				[...hintMap.entries()],
				options.expireTime,
			]);
			id = Number(reply) >>> 0;
		} catch (error) {
			await writeErr('Failed to show notification: ' + (error instanceof Error ? error.message : String(error)) + '\n');
			if (options.printId) await writeOut(String(options.replaceId) + '\n');
			return { code: 1 };
		}

		if (options.printId) {
			await writeOut(String(id) + '\n');
		}

		if (options.wait) {
			targetId = id;
			let caughtSignal = 0;
			if (!closedIds.has(id) && !io.signal.aborted) {
				await new Promise<void>((resolve) => {
					resolveClosed = resolve;
					const onAbort = () => resolve();
					io.signal.addEventListener('abort', onAbort, { once: true });
					const offSig = io.onSignal((sig) => {
						if (sig === 2 || sig === 15 || sig === 1) {
							caughtSignal = sig;
							resolve();
						}
					});
					unsubs.push(() => {
						io.signal.removeEventListener('abort', onAbort);
						offSig();
					});
				});
			}
			const invokedAction = actionsById.get(id);
			if (invokedAction !== undefined) {
				await writeOut(invokedAction + '\n');
			}
			if (caughtSignal) return { signal: caughtSignal };
		}

		return { code: 0 };
	} finally {
		for (const off of unsubs) off();
		ownedBus?.dispose();
	}
}

export const notifySendCli: NativeCliDescriptor = {
	names: ['notify-send'],
	run: (io, services, _view, process) => runNotifySend(io, services, process),
};

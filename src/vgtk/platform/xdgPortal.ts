// XDG Desktop Portal (org.freedesktop.portal.Desktop) D-Bus service,
// GTK3 GtkFileChooserDialog / GtkMessageDialog portal dialogs backed by the guest VFS,
// and browser file-picker interception hooks for top-level and iframe windows.
import type { DesktopAPI, DesktopWindow } from '../../dom/types';
import type * as GuestFsModule from '../../dom/fsPromises';
import type { DBusMessage, DBusPeer } from './nativePorts';
import type { PlatformServices } from './index';
import type { Bus, Unsubscribe, Variant } from './types';
import { NativeBus } from './bus';
import {
	filePathToUri,
	guestPath,
	guessMimeTypeFromName,
	parseAcceptAttribute,
	uriToFilePath,
	type FileChooserFilter,
	type GuestFileEntry,
	type PortalFileChooserOptions,
	type PortalFileChooserResult,
} from './choosers';
import { GtkFileChooserDialog, GtkFileFilter } from '../widgets/chooser';
import { GtkDialog, GtkMessageDialog } from '../widgets/window';
import { GtkCheckButton } from '../widgets/checkButton';
import { measureNaturalClient } from '../widgets/requisition';
import { applyThemeScope, defaultThemeScope } from '../theme/scope';

export const PORTAL_BUS_NAME = 'org.freedesktop.portal.Desktop';
export const PORTAL_OBJECT_PATH = '/org/freedesktop/portal/desktop';
export const PORTAL_FILE_CHOOSER_IFACE = 'org.freedesktop.portal.FileChooser';
export const PORTAL_OPEN_URI_IFACE = 'org.freedesktop.portal.OpenURI';
export const PORTAL_SETTINGS_IFACE = 'org.freedesktop.portal.Settings';
export const PORTAL_NOTIFICATION_IFACE = 'org.freedesktop.portal.Notification';
export const PORTAL_REQUEST_IFACE = 'org.freedesktop.portal.Request';
const DBUS_PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties';

const PORTAL_CHANNEL_NAME = 'vibeos:xdg-portal';
const DEFAULT_HOME = '/home/user';

const PORTAL_VERSIONS: Readonly<Record<string, number>> = {
	[PORTAL_FILE_CHOOSER_IFACE]: 3,
	[PORTAL_OPEN_URI_IFACE]: 4,
	[PORTAL_SETTINGS_IFACE]: 2,
	[PORTAL_NOTIFICATION_IFACE]: 1,
};

export interface PortalMessageBoxOptions {
	type?: 'none' | 'info' | 'error' | 'question' | 'warning';
	title?: string;
	icon?: string;
	message: string;
	detail?: string;
	buttons?: readonly string[];
	defaultId?: number;
	cancelId?: number;
	checkboxLabel?: string;
	checkboxChecked?: boolean;
}

export interface PortalMessageBoxResult {
	response: number;
	checkboxChecked: boolean;
}

export interface XdgDesktopPortalOptions {
	connectDBus: () => Promise<DBusPeer>;
	readDBusBody: (message: DBusMessage) => unknown[];
	services: Pick<PlatformServices, 'launcher' | 'notifications' | 'xfconf'>;
	openChooser?: (options: PortalFileChooserOptions, signal: AbortSignal) => Promise<PortalFileChooserResult>;
}

export interface XdgDesktopPortalHandle {
	readonly bus: Bus;
	dispose(): Promise<void>;
}

interface PortalChannelRequestMessage {
	kind: 'chooser-open';
	id: string;
	options: PortalFileChooserOptions;
}

interface PortalChannelCancelMessage {
	kind: 'chooser-cancel';
	id: string;
}

interface PortalChannelResponseMessage {
	kind: 'chooser-result';
	id: string;
	result: PortalFileChooserResult;
	error?: string;
}

type PortalChannelMessage =
	| PortalChannelRequestMessage
	| PortalChannelCancelMessage
	| PortalChannelResponseMessage;

function makeDBusError(name: string, message: string): Error {
	const error = new Error(message);
	error.name = name;
	return error;
}

function unwrapVariant(raw: unknown): unknown {
	if (raw && typeof raw === 'object' && 'signature' in raw && 'value' in raw) {
		return (raw as Variant).value;
	}
	return raw;
}

function readDBusDict(raw: unknown): Map<string, unknown> {
	const out = new Map<string, unknown>();
	if (!raw) return out;
	if (raw instanceof Map) {
		for (const [k, v] of raw.entries()) {
			out.set(String(k), unwrapVariant(v));
		}
		return out;
	}
	if (Array.isArray(raw)) {
		for (const entry of raw) {
			if (Array.isArray(entry) && entry.length >= 2) {
				out.set(String(entry[0]), unwrapVariant(entry[1]));
			}
		}
		return out;
	}
	if (typeof raw === 'object') {
		for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
			out.set(k, unwrapVariant(v));
		}
	}
	return out;
}

function decodeByteString(raw: unknown): string | undefined {
	if (typeof raw === 'string') {
		return raw.replace(/\0+$/, '');
	}
	if (raw instanceof Uint8Array) {
		let end = raw.length;
		while (end > 0 && raw[end - 1] === 0) end--;
		return new TextDecoder().decode(raw.subarray(0, end));
	}
	if (Array.isArray(raw) && raw.every(v => typeof v === 'number')) {
		const bytes = Uint8Array.from(raw as number[]);
		let end = bytes.length;
		while (end > 0 && bytes[end - 1] === 0) end--;
		return new TextDecoder().decode(bytes.subarray(0, end));
	}
	return undefined;
}

function parsePortalFilters(raw: unknown): FileChooserFilter[] {
	if (!Array.isArray(raw)) return [];
	const filters: FileChooserFilter[] = [];
	for (const item of raw) {
		if (!Array.isArray(item) || item.length < 2) continue;
		const name = String(item[0] ?? 'Files');
		const rules = item[1];
		if (!Array.isArray(rules)) continue;
		const patterns: string[] = [];
		const mimeTypes: string[] = [];
		for (const rule of rules) {
			if (!Array.isArray(rule) || rule.length < 2) continue;
			const kind = Number(rule[0]);
			const value = String(rule[1] ?? '');
			if (!value) continue;
			if (kind === 0) patterns.push(value);
			else if (kind === 1) mimeTypes.push(value);
		}
		if (patterns.length > 0 || mimeTypes.length > 0) {
			filters.push({ name, patterns, mimeTypes });
		}
	}
	return filters;
}

function sanitizeSenderSegment(sender?: string): string {
	if (!sender) return 'unknown';
	const cleaned = sender.replace(/^:/, '').replace(/[^A-Za-z0-9_]/g, '_');
	return cleaned || 'unknown';
}

function sanitizeToken(raw: unknown, fallbackId: number): string {
	const value = typeof raw === 'string' ? raw.replace(/[^A-Za-z0-9_]/g, '_') : '';
	return value || `vibeos_${fallbackId}`;
}

function themeNameIsDark(themeName: string | undefined): boolean {
	if (!themeName) return true;
	const lower = themeName.toLowerCase();
	if (lower.includes('light')) return false;
	if (lower.includes('dark') || lower.includes('black') || lower.includes('night')) return true;
	return false;
}

function detectPageDarkTheme(): boolean {
	try {
		if (typeof document !== 'undefined' && document.documentElement?.dataset?.gtkTheme) {
			return themeNameIsDark(document.documentElement.dataset.gtkTheme);
		}
		if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
			return window.matchMedia('(prefers-color-scheme: dark)').matches;
		}
	} catch {
		// Default to dark theme.
	}
	return true;
}

function namespaceMatchesPattern(namespace: string, pattern: string): boolean {
	if (!pattern || pattern === '*') return true;
	if (pattern === namespace) return true;
	if (pattern.endsWith('.*')) {
		const prefix = pattern.slice(0, -1);
		return namespace.startsWith(prefix);
	}
	return false;
}

// ============================================================================
// Worker / D-Bus XDG Desktop Portal service
// ============================================================================

export async function startXdgDesktopPortal(options: XdgDesktopPortalOptions): Promise<XdgDesktopPortalHandle> {
	const peer = await options.connectDBus();
	const bus = new NativeBus(peer, options.readDBusBody);
	const unexports: Unsubscribe[] = [];
	const activeRequests = new Map<string, { close: () => void }>();
	const activeNotifications = new Map<string, number>();
	let nextRequestId = 1;
	let disposed = false;

	// Track active GTK theme name from xfconf xsettings when available.
	let activeThemeName: string | undefined;
	let themeUnsub: Unsubscribe | undefined;
	try {
		const xsettings = options.services.xfconf?.channel?.('xsettings');
		if (xsettings) {
			void xsettings
				.getProperty('/Net/ThemeName')
				.then(val => {
					if (typeof val === 'string' && val) activeThemeName = val;
				})
				.catch(() => {});
			if (typeof xsettings.connect === 'function') {
				const handlerId = xsettings.connect('property-changed::/Net/ThemeName', (_ch, _prop, val) => {
					if (typeof val === 'string' && val) {
						activeThemeName = val;
						const scheme = themeNameIsDark(activeThemeName) ? 1 : 2;
						if (!disposed) {
							bus.emitSignal(PORTAL_OBJECT_PATH, PORTAL_SETTINGS_IFACE, 'SettingChanged', 'ssv', [
								'org.freedesktop.appearance',
								'color-scheme',
								{ signature: 'u', value: scheme },
							]);
						}
					}
				});
				themeUnsub = () => xsettings.disconnect(handlerId);
			}
		}
	} catch {
		// Xfconf may be unavailable in isolated test fixtures.
	}

	// BroadcastChannel bridge for worker-side D-Bus requests -> page-side chooser UI.
	let channel: BroadcastChannel | undefined;
	const pendingChannelCalls = new Map<
		string,
		{ resolve: (result: PortalFileChooserResult) => void; reject: (error: Error) => void }
	>();
	const openChooserOverChannel = (
		chooserOpts: PortalFileChooserOptions,
		signal: AbortSignal
	): Promise<PortalFileChooserResult> => {
		if (options.openChooser) {
			return options.openChooser(chooserOpts, signal);
		}
		if (typeof document !== 'undefined') {
			return showPortalFileChooser(chooserOpts, signal);
		}
		if (typeof BroadcastChannel === 'undefined') {
			return Promise.resolve({ canceled: true, filePaths: [] });
		}
		if (!channel) {
			channel = new BroadcastChannel(PORTAL_CHANNEL_NAME);
			channel.onmessage = (event: MessageEvent<PortalChannelMessage>) => {
				const msg = event.data;
				if (!msg || msg.kind !== 'chooser-result') return;
				const pending = pendingChannelCalls.get(msg.id);
				if (!pending) return;
				pendingChannelCalls.delete(msg.id);
				if (msg.error) pending.reject(new Error(msg.error));
				else pending.resolve(msg.result);
			};
		}
		const callId = `portal-${Date.now()}-${nextRequestId++}`;
		return new Promise<PortalFileChooserResult>((resolve, reject) => {
			if (signal.aborted) {
				resolve({ canceled: true, filePaths: [] });
				return;
			}
			const onAbort = () => {
				if (pendingChannelCalls.delete(callId)) {
					try {
						channel?.postMessage({ kind: 'chooser-cancel', id: callId } satisfies PortalChannelCancelMessage);
					} catch {
						// Ignore channel post errors during shutdown.
					}
					resolve({ canceled: true, filePaths: [] });
				}
			};
			signal.addEventListener('abort', onAbort, { once: true });
			pendingChannelCalls.set(callId, {
				resolve: result => {
					signal.removeEventListener('abort', onAbort);
					resolve(result);
				},
				reject: err => {
					signal.removeEventListener('abort', onAbort);
					reject(err);
				},
			});
			channel!.postMessage({
				kind: 'chooser-open',
				id: callId,
				options: chooserOpts,
			} satisfies PortalChannelRequestMessage);
		});
	};

	const getColorScheme = (): number => {
		if (activeThemeName !== undefined) {
			return themeNameIsDark(activeThemeName) ? 1 : 2;
		}
		return detectPageDarkTheme() ? 1 : 2;
	};

	const lookupSetting = (namespace: string, key: string): Variant | undefined => {
		if (namespace === 'org.freedesktop.appearance') {
			if (key === 'color-scheme') return { signature: 'u', value: getColorScheme() };
			if (key === 'contrast') return { signature: 'u', value: 0 };
		}
		return undefined;
	};

	const createRequest = (
		sender: string | undefined,
		optsMap: Map<string, unknown>,
		run: (signal: AbortSignal) => Promise<{ code: number; results: Array<[string, Variant]> }>
	): string => {
		const token = sanitizeToken(optsMap.get('handle_token'), nextRequestId++);
		const handlePath = `/org/freedesktop/portal/desktop/request/${sanitizeSenderSegment(sender)}/${token}`;
		const controller = new AbortController();
		let finished = false;
		let unexportReq: Unsubscribe | undefined;

		const cleanup = () => {
			if (finished) return;
			finished = true;
			activeRequests.delete(handlePath);
			unexportReq?.();
			unexportReq = undefined;
		};

		unexportReq = bus.exportObject(
			handlePath,
			PORTAL_REQUEST_IFACE,
			{
				Close: () => {
					if (!finished) {
						controller.abort();
						cleanup();
					}
					return [];
				},
			},
			{
				methods: {
					Close: { inSignature: '', outSignature: '' },
				},
			}
		);

		activeRequests.set(handlePath, {
			close: () => {
				if (!finished) {
					controller.abort();
					cleanup();
				}
			},
		});

		void Promise.resolve()
			.then(() => run(controller.signal))
			.then(
				({ code, results }) => {
					if (finished || disposed) return;
					bus.emitSignal(handlePath, PORTAL_REQUEST_IFACE, 'Response', 'ua{sv}', [code, results]);
					cleanup();
				},
				error => {
					console.error('[xdg-portal] Request failed:', error);
					if (finished || disposed) return;
					bus.emitSignal(handlePath, PORTAL_REQUEST_IFACE, 'Response', 'ua{sv}', [2, []]);
					cleanup();
				}
			);

		return handlePath;
	};

	const handleFileChooser = (
		mode: PortalFileChooserOptions['mode'],
		title: string,
		rawOptions: unknown,
		sender?: string
	): [string] => {
		const opts = readDBusDict(rawOptions);
		const isDir = mode === 'open' && Boolean(opts.get('directory'));
		const effectiveMode: PortalFileChooserOptions['mode'] = isDir ? 'select-folder' : mode;
		const folderStr = decodeByteString(opts.get('current_folder'));
		const currentName = typeof opts.get('current_name') === 'string' ? String(opts.get('current_name')) : undefined;
		const acceptLabel = typeof opts.get('accept_label') === 'string' ? String(opts.get('accept_label')) : undefined;
		const multiple = Boolean(opts.get('multiple'));
		const filters = parsePortalFilters(opts.get('filters'));
		const rawCurrentFilter = opts.get('current_filter');
		if (rawCurrentFilter) {
			const parsedCurrent = parsePortalFilters([rawCurrentFilter])[0];
			if (parsedCurrent) {
				const existingIdx = filters.findIndex(f => f.name === parsedCurrent.name);
				if (existingIdx > 0) {
					filters.splice(existingIdx, 1);
					filters.unshift(parsedCurrent);
				} else if (existingIdx < 0) {
					filters.unshift(parsedCurrent);
				}
			}
		}

		const chooserOptions: PortalFileChooserOptions = {
			mode: effectiveMode,
			title: title || (effectiveMode === 'save' ? 'Save File' : effectiveMode === 'select-folder' ? 'Select Folder' : 'Open File'),
			acceptLabel,
			currentFolder: folderStr && folderStr.startsWith('/') ? guestPath(folderStr) : DEFAULT_HOME,
			currentName,
			multiple,
			filters: filters.length > 0 ? filters : undefined,
			createDirectory: effectiveMode === 'save' || effectiveMode === 'select-folder',
		};

		const handle = createRequest(sender, opts, async signal => {
			const res = await openChooserOverChannel(chooserOptions, signal);
			if (res.canceled || res.filePaths.length === 0) {
				return { code: 1, results: [] };
			}
			const uris = res.filePaths.map(filePathToUri);
			return {
				code: 0,
				results: [['uris', { signature: 'as', value: uris }]],
			};
		});
		return [handle];
	};

	await bus.initialize();

	// 1. org.freedesktop.DBus.Properties
	unexports.push(
		bus.exportObject(
			PORTAL_OBJECT_PATH,
			DBUS_PROPERTIES_IFACE,
			{
				Get: ([ifaceName, propName]) => {
					const iface = String(ifaceName);
					const prop = String(propName);
					if (prop === 'version' && Object.hasOwn(PORTAL_VERSIONS, iface)) {
						return [{ signature: 'u', value: PORTAL_VERSIONS[iface] }];
					}
					throw makeDBusError('org.freedesktop.DBus.Error.InvalidArgs', `No such property ${iface}.${prop}`);
				},
				GetAll: ([ifaceName]) => {
					const iface = String(ifaceName);
					if (Object.hasOwn(PORTAL_VERSIONS, iface)) {
						return [[['version', { signature: 'u', value: PORTAL_VERSIONS[iface] }]]];
					}
					return [[]];
				},
				Set: ([ifaceName, propName]) => {
					throw makeDBusError(
						'org.freedesktop.DBus.Error.PropertyReadOnly',
						`Property ${String(ifaceName)}.${String(propName)} is read-only`
					);
				},
			},
			{
				methods: {
					Get: { inSignature: 'ss', outSignature: 'v' },
					GetAll: { inSignature: 's', outSignature: 'a{sv}' },
					Set: { inSignature: 'ssv', outSignature: '' },
				},
			}
		)
	);

	// 2. org.freedesktop.portal.FileChooser (version 3)
	unexports.push(
		bus.exportObject(
			PORTAL_OBJECT_PATH,
			PORTAL_FILE_CHOOSER_IFACE,
			{
				OpenFile: ([, title, rawOpts], sender) => handleFileChooser('open', String(title ?? ''), rawOpts, sender),
				SaveFile: ([, title, rawOpts], sender) => handleFileChooser('save', String(title ?? ''), rawOpts, sender),
				SaveFiles: ([, title, rawOpts], sender) => handleFileChooser('save-files', String(title ?? ''), rawOpts, sender),
			},
			{
				methods: {
					OpenFile: { inSignature: 'ssa{sv}', outSignature: 'o' },
					SaveFile: { inSignature: 'ssa{sv}', outSignature: 'o' },
					SaveFiles: { inSignature: 'ssa{sv}', outSignature: 'o' },
				},
			}
		)
	);

	// 3. org.freedesktop.portal.OpenURI (version 4)
	unexports.push(
		bus.exportObject(
			PORTAL_OBJECT_PATH,
			PORTAL_OPEN_URI_IFACE,
			{
				OpenURI: ([, rawUri, rawOpts], sender) => {
					const uri = String(rawUri ?? '');
					const opts = readDBusDict(rawOpts);
					const handle = createRequest(sender, opts, async () => {
						if (!uri) return { code: 2, results: [] };
						await options.services.launcher.openUri(uri);
						return { code: 0, results: [] };
					});
					return [handle];
				},
				OpenFile: ([, rawFd, rawOpts], sender) => {
					const opts = readDBusDict(rawOpts);
					const target = typeof rawFd === 'string' ? rawFd : decodeByteString(opts.get('path')) ?? '';
					const handle = createRequest(sender, opts, async () => {
						if (target) {
							const uri = target.startsWith('/') ? filePathToUri(target) : target;
							await options.services.launcher.openUri(uri);
						}
						return { code: 0, results: [] };
					});
					return [handle];
				},
				OpenDirectory: ([, rawFd, rawOpts], sender) => {
					const opts = readDBusDict(rawOpts);
					const target = typeof rawFd === 'string' ? rawFd : decodeByteString(opts.get('path')) ?? DEFAULT_HOME;
					const handle = createRequest(sender, opts, async () => {
						const uri = target.startsWith('/') ? filePathToUri(target) : target;
						await options.services.launcher.openUri(uri);
						return { code: 0, results: [] };
					});
					return [handle];
				},
			},
			{
				methods: {
					OpenURI: { inSignature: 'ssa{sv}', outSignature: 'o' },
					OpenFile: { inSignature: 'sha{sv}', outSignature: 'o' },
					OpenDirectory: { inSignature: 'sha{sv}', outSignature: 'o' },
				},
			}
		)
	);

	// 4. org.freedesktop.portal.Settings (version 2)
	unexports.push(
		bus.exportObject(
			PORTAL_OBJECT_PATH,
			PORTAL_SETTINGS_IFACE,
			{
				Read: ([rawNs, rawKey]) => {
					const ns = String(rawNs ?? '');
					const key = String(rawKey ?? '');
					const value = lookupSetting(ns, key);
					if (!value) {
						throw makeDBusError('org.freedesktop.portal.Error.NotFound', `Setting ${ns}.${key} not found`);
					}
					// XDG Settings v1/v2 Read returns a variant wrapping the value variant.
					return [{ signature: 'v', value }];
				},
				ReadOne: ([rawNs, rawKey]) => {
					const ns = String(rawNs ?? '');
					const key = String(rawKey ?? '');
					const value = lookupSetting(ns, key);
					if (!value) {
						throw makeDBusError('org.freedesktop.portal.Error.NotFound', `Setting ${ns}.${key} not found`);
					}
					return [value];
				},
				ReadAll: ([rawNamespaces]) => {
					const patterns = Array.isArray(rawNamespaces) ? rawNamespaces.map(String) : [];
					const includeAppearance =
						patterns.length === 0 ||
						patterns.some(p => namespaceMatchesPattern('org.freedesktop.appearance', p));
					const all: Array<[string, Array<[string, Variant]>]> = [];
					if (includeAppearance) {
						all.push([
							'org.freedesktop.appearance',
							[
								['color-scheme', { signature: 'u', value: getColorScheme() }],
								['contrast', { signature: 'u', value: 0 }],
							],
						]);
					}
					return [all];
				},
			},
			{
				methods: {
					Read: { inSignature: 'ss', outSignature: 'v' },
					ReadOne: { inSignature: 'ss', outSignature: 'v' },
					ReadAll: { inSignature: 'as', outSignature: 'a{sa{sv}}' },
				},
			}
		)
	);

	// 5. org.freedesktop.portal.Notification (version 1)
	unexports.push(
		bus.exportObject(
			PORTAL_OBJECT_PATH,
			PORTAL_NOTIFICATION_IFACE,
			{
				AddNotification: async ([rawId, rawNotification]) => {
					const id = String(rawId ?? '');
					const dict = readDBusDict(rawNotification);
					const title = String(dict.get('title') ?? '');
					const body = String(dict.get('body') ?? '');
					const iconVal = dict.get('icon');
					const appIcon = typeof iconVal === 'string' ? iconVal : 'dialog-information';
					const existingNumeric = activeNotifications.get(id) ?? 0;
					try {
						const numericId = await options.services.notifications.notify({
							appName: 'vibeOS',
							replacesId: existingNumeric,
							appIcon,
							summary: title || 'Notification',
							body,
							actions: [],
							hints: {},
							expireTimeout: -1,
						});
						if (id) activeNotifications.set(id, numericId);
					} catch (error) {
						console.warn('[xdg-portal] Notification forward failed:', error);
					}
					return [];
				},
				RemoveNotification: async ([rawId]) => {
					const id = String(rawId ?? '');
					const numericId = activeNotifications.get(id);
					if (numericId !== undefined) {
						activeNotifications.delete(id);
						try {
							await options.services.notifications.close(numericId);
						} catch {
							// Notification may already be closed.
						}
					}
					return [];
				},
			},
			{
				methods: {
					AddNotification: { inSignature: 'sa{sv}', outSignature: '' },
					RemoveNotification: { inSignature: 's', outSignature: '' },
				},
			}
		)
	);

	try {
		await bus.requestName(PORTAL_BUS_NAME);
	} catch (error) {
		for (const off of unexports.reverse()) off();
		themeUnsub?.();
		bus.dispose();
		throw error;
	}

	return {
		bus,
		async dispose(): Promise<void> {
			if (disposed) return;
			disposed = true;
			themeUnsub?.();
			for (const req of [...activeRequests.values()]) req.close();
			activeRequests.clear();
			for (const pending of pendingChannelCalls.values()) {
				pending.resolve({ canceled: true, filePaths: [] });
			}
			pendingChannelCalls.clear();
			channel?.close();
			channel = undefined;
			for (const off of unexports.reverse()) off();
			try {
				await bus.releaseName(PORTAL_BUS_NAME);
			} catch {
				// Bus may already be closing.
			}
			bus.dispose();
		},
	};
}

// ============================================================================
// Page-side portal host, GTK3 GtkFileChooserDialog / GtkMessageDialog & guest VFS helpers
// ============================================================================

const GTK_RESPONSE_ACCEPT = -3;

let registeredDesktopApi: DesktopAPI | null = null;
let pagePortalChannel: BroadcastChannel | null = null;
const activeChannelChoosers = new Map<string, AbortController>();

function ensurePortalChannelListener(): void {
	if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
	if (pagePortalChannel) return;
	pagePortalChannel = new BroadcastChannel(PORTAL_CHANNEL_NAME);
	pagePortalChannel.onmessage = (event: MessageEvent<PortalChannelMessage>) => {
		const msg = event.data;
		if (!msg) return;
		if (msg.kind === 'chooser-cancel') {
			const ctrl = activeChannelChoosers.get(msg.id);
			if (ctrl) {
				activeChannelChoosers.delete(msg.id);
				ctrl.abort();
			}
			return;
		}
		if (msg.kind === 'chooser-open') {
			const ctrl = new AbortController();
			activeChannelChoosers.set(msg.id, ctrl);
			void showPortalFileChooser(msg.options, ctrl.signal).then(
				result => {
					activeChannelChoosers.delete(msg.id);
					pagePortalChannel?.postMessage({
						kind: 'chooser-result',
						id: msg.id,
						result,
					} satisfies PortalChannelResponseMessage);
				},
				error => {
					activeChannelChoosers.delete(msg.id);
					pagePortalChannel?.postMessage({
						kind: 'chooser-result',
						id: msg.id,
						result: { canceled: true, filePaths: [] },
						error: error instanceof Error ? error.message : String(error),
					} satisfies PortalChannelResponseMessage);
				}
			);
		}
	};
}

export function registerPortalDesktopApi(api: DesktopAPI): void {
	registeredDesktopApi = api;
	(globalThis as unknown as { __vibeosPortalDesktopApi?: DesktopAPI }).__vibeosPortalDesktopApi = api;
	ensurePortalChannelListener();
}

let registeredGuestFsModule: typeof GuestFsModule | null = null;

export function registerPortalGuestFs(mod: typeof GuestFsModule): void {
	registeredGuestFsModule = mod;
	(globalThis as unknown as { __vibeosPortalGuestFs?: typeof GuestFsModule }).__vibeosPortalGuestFs = mod;
}

async function loadGuestFsModule(): Promise<typeof GuestFsModule> {
	if (!registeredGuestFsModule) {
		const shared = (globalThis as unknown as { __vibeosPortalGuestFs?: typeof GuestFsModule }).__vibeosPortalGuestFs;
		if (shared) {
			registeredGuestFsModule = shared;
		}
	}
	if (!registeredGuestFsModule) {
		throw new Error('Portal guest filesystem module is not registered');
	}
	return registeredGuestFsModule;
}

function getRegisteredDesktopApi(): DesktopAPI | null {
	return (
		registeredDesktopApi ??
		(globalThis as unknown as { __vibeosPortalDesktopApi?: DesktopAPI }).__vibeosPortalDesktopApi ??
		null
	);
}

function mountPortalGtkDialog(dialog: GtkDialog, appId: string, icon?: string): () => void {
	const api = getRegisteredDesktopApi();
	const frame = document.createElement('div');
	frame.className = 'g-window background';
	applyThemeScope(frame, defaultThemeScope);
	frame.append(dialog.element);

	let live = true;
	let win: DesktopWindow | null = null;
	let fallbackOverlay: HTMLElement | null = null;

	const release = () => {
		if (!live) return;
		live = false;
		dialog.disconnect(destroyId);
		if (win) {
			const w = win;
			win = null;
			w.close();
		}
		if (fallbackOverlay) {
			fallbackOverlay.remove();
			fallbackOverlay = null;
		}
		frame.remove();
	};
	const destroyId = dialog.connect('destroy', release);

	// Measure natural GTK requisition in the active vgtk-theme context before mapping,
	// matching sessionPage.ts mountTransient.
	dialog.showAll();
	Object.assign(frame.style, { position: 'absolute', visibility: 'hidden', left: '-100000px', top: '0' });
	document.body.append(frame);
	dialog.getActionArea().requisition();
	const defaultW = Number(dialog.getProperty('default-width'));
	const defaultH = Number(dialog.getProperty('default-height'));
	let { width, height } = measureNaturalClient(dialog.element, defaultW, defaultH);
	if (dialog instanceof GtkMessageDialog && !(defaultW > 0)) {
		const clampedWidth = Math.max(300, Math.min(width, 460));
		if (clampedWidth !== width) {
			const remeasured = measureNaturalClient(dialog.element, clampedWidth, defaultH);
			width = remeasured.width;
			height = remeasured.height;
		}
	}
	frame.remove();
	Object.assign(frame.style, { position: '', visibility: '', left: '', top: '', width: '100%', height: '100%' });
	Object.assign(dialog.element.style, { width: '100%', height: '100%', maxWidth: 'none', boxSizing: 'border-box' });

	if (api) {
		win = api.openWindow({
			title: String(dialog.getProperty('title') ?? ''),
			appId,
			icon: icon || '/tango/places/16/folder.png',
			width: width > 0 ? width : undefined,
			height: height > 0 ? height : undefined,
			position: 'center',
			resizable: Boolean(dialog.getProperty('resizable')),
			beforeClose() {
				if (!live) return true;
				dialog.close();
				return false;
			},
			render(window) {
				window.content.append(frame);
			},
		});
		const outer = win.element.getBoundingClientRect();
		const client = win.content.getBoundingClientRect();
		if (width > 0 && height > 0 && outer.width > 0 && client.width > 0) {
			win.setSize(
				Math.ceil(width + outer.width - client.width),
				Math.ceil(height + outer.height - client.height),
				{ initial: true }
			);
		}
		win.setModal(Boolean(dialog.getProperty('modal')));
		win.focus();
	} else {
		fallbackOverlay = document.createElement('div');
		Object.assign(fallbackOverlay.style, {
			position: 'fixed',
			inset: '0',
			zIndex: '2147483640',
			display: 'flex',
			alignItems: 'center',
			justifyContent: 'center',
		});
		Object.assign(frame.style, {
			width: width > 0 ? width + 'px' : 'auto',
			height: height > 0 ? height + 'px' : 'auto',
			maxWidth: 'calc(100vw - 32px)',
			maxHeight: 'calc(100vh - 48px)',
		});
		fallbackOverlay.append(frame);
		document.body.append(fallbackOverlay);
	}

	dialog.present();
	return release;
}

function buildGtkFileFilter(filter: FileChooserFilter): GtkFileFilter {
	const gf = new GtkFileFilter();
	gf.setName(filter.name || 'Files');
	if (filter.tooltip) gf.setTooltip(filter.tooltip);
	let added = false;
	if (filter.extensions) {
		for (const rawExt of filter.extensions) {
			const ext = rawExt.replace(/^\*?\./, '');
			if (!ext || ext === '*') {
				gf.addPattern('*');
				added = true;
			} else {
				const lower = ext.toLowerCase();
				const upper = ext.toUpperCase();
				gf.addPattern('*.' + lower);
				if (upper !== lower) gf.addPattern('*.' + upper);
				added = true;
			}
		}
	}
	if (filter.patterns) {
		for (const pattern of filter.patterns) {
			if (!pattern) continue;
			gf.addPattern(pattern);
			added = true;
		}
	}
	if (filter.mimeTypes) {
		for (const mime of filter.mimeTypes) {
			if (!mime) continue;
			gf.addMimeType(mime);
			added = true;
		}
	}
	if (!added) gf.addPattern('*');
	return gf;
}

export async function showPortalFileChooser(
	rawOptions: Partial<PortalFileChooserOptions> = {},
	signal?: AbortSignal
): Promise<PortalFileChooserResult> {
	if (typeof document === 'undefined' || signal?.aborted) {
		return { canceled: true, filePaths: [] };
	}
	ensurePortalChannelListener();

	const mode: PortalFileChooserOptions['mode'] = rawOptions.mode ?? 'open';
	const action: 'open' | 'save' | 'select-folder' =
		mode === 'save' ? 'save' : mode === 'select-folder' || mode === 'save-files' ? 'select-folder' : 'open';
	const multiple = Boolean(rawOptions.multiple) && action !== 'save';
	const title =
		rawOptions.title ||
		(action === 'save'
			? 'Save File'
			: mode === 'save-files'
				? 'Save Files'
				: action === 'select-folder'
					? 'Select Folder'
					: multiple
						? 'Open Files'
						: 'Open File');
	const acceptLabel =
		rawOptions.acceptLabel ||
		(action === 'save' || mode === 'save-files' ? '_Save' : action === 'select-folder' ? '_Select' : '_Open');
	const cancelLabel = rawOptions.cancelLabel || '_Cancel';
	const allowMkdir = rawOptions.createDirectory ?? (action === 'save' || action === 'select-folder');
	const showHidden = Boolean(rawOptions.showHidden);
	const filters: FileChooserFilter[] = rawOptions.filters ? [...rawOptions.filters] : [];

	const guestFs = await loadGuestFsModule();

	let currentDir = DEFAULT_HOME;
	if (rawOptions.currentFolder) {
		try {
			const candidate = guestPath(rawOptions.currentFolder);
			const st = await guestFs.stat(candidate);
			if (st.isDirectory()) currentDir = candidate;
		} catch {
			// Fall back to /home/user.
		}
	}
	try {
		const st = await guestFs.stat(currentDir);
		if (!st.isDirectory()) currentDir = '/';
	} catch {
		currentDir = '/';
	}

	return new Promise<PortalFileChooserResult>(resolve => {
		let settled = false;
		let releaseDialog: (() => void) | null = null;

		const dialog = new GtkFileChooserDialog(
			{
				title,
				action,
				modal: true,
				'select-multiple': multiple,
				'do-overwrite-confirmation': action === 'save',
				'create-folders': allowMkdir,
				'accept-label': acceptLabel,
				'cancel-label': cancelLabel,
			},
			{
				mount: childDialog => mountPortalGtkDialog(childDialog, 'xdg-desktop-portal-dialog', '/tango/status/16/dialog-warning.png'),
				queryInfo: async (targetPath: string): Promise<GuestFileEntry | null> => {
					try {
						const normalized = guestPath(targetPath);
						const st = await guestFs.stat(normalized);
						const name = normalized === '/' ? '/' : (normalized.split('/').filter(Boolean).pop() ?? '/');
						const directory = st.isDirectory();
						return {
							name,
							path: normalized,
							directory,
							size: st.size ?? 0,
							mtime: st.mtimeMs ?? null,
							mtimeMs: st.mtimeMs ?? null,
							hidden: name.startsWith('.'),
							mimeType: directory ? 'inode/directory' : guessMimeTypeFromName(name),
						};
					} catch {
						return null;
					}
				},
				makeDirectory: async (targetPath: string) => {
					await guestFs.mkdir(guestPath(targetPath), { recursive: true });
				},
				writeFile: async (targetPath: string, data: Uint8Array) => {
					await guestFs.writeFile(guestPath(targetPath), data);
				},
			}
		);

		const finish = (result: PortalFileChooserResult) => {
			if (settled) return;
			settled = true;
			signal?.removeEventListener('abort', onAbort);
			const release = releaseDialog;
			releaseDialog = null;
			release?.();
			dialog.destroy();
			resolve(result);
		};

		const onAbort = () => finish({ canceled: true, filePaths: [] });
		if (signal) {
			if (signal.aborted) {
				finish({ canceled: true, filePaths: [] });
				return;
			}
			signal.addEventListener('abort', onAbort, { once: true });
		}

		if (filters.length > 0 && action !== 'select-folder') {
			for (const f of filters) {
				dialog.addFilter(buildGtkFileFilter(f));
			}
			const hasAll = filters.some(
				f => f.extensions?.includes('*') || f.patterns?.includes('*') || f.mimeTypes?.includes('*/*')
			);
			if (!hasAll) {
				const allFilter = new GtkFileFilter();
				allFilter.setName('All Files');
				allFilter.addPattern('*');
				dialog.addFilter(allFilter);
			}
		}

		dialog.connect('folder-requested', (_d, rawPath: string, generation: number) => {
			void (async () => {
				try {
					const dirPath = guestPath(rawPath);
					const names = (await guestFs.readdir(dirPath)) as string[];
					const entries: GuestFileEntry[] = [];
					for (const name of names) {
						if (!name || name === '.' || name === '..' || name.includes('/')) continue;
						if (!showHidden && name.startsWith('.')) continue;
						const childPath = guestPath(`${dirPath}/${name}`);
						try {
							const st = await guestFs.stat(childPath);
							const directory = st.isDirectory();
							entries.push({
								name,
								path: childPath,
								directory,
								size: st.size ?? 0,
								mtime: st.mtimeMs ?? null,
								mtimeMs: st.mtimeMs ?? null,
								hidden: name.startsWith('.'),
								mimeType: directory ? 'inode/directory' : guessMimeTypeFromName(name),
							});
						} catch {
							// Skip disappearing or unreadable entries.
						}
					}
					entries.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
					if (!settled) {
						dialog.setDirectory(dirPath, entries, generation);
					}
				} catch (error) {
					if (!settled) {
						dialog.setDirectoryError(
							rawPath,
							error instanceof Error ? error.message : String(error),
							generation
						);
					}
				}
			})();
		});

		dialog.connect('response', (_d, responseId: number) => {
			if (Number(responseId) === GTK_RESPONSE_ACCEPT) {
				const filePaths = dialog.getFilenames();
				if (filePaths.length > 0) {
					finish({ canceled: false, filePaths });
				} else {
					finish({ canceled: true, filePaths: [] });
				}
			} else {
				finish({ canceled: true, filePaths: [] });
			}
		});
		dialog.connect('destroy', () => finish({ canceled: true, filePaths: [] }));

		dialog.setCurrentFolder(currentDir);
		if (action === 'save' && rawOptions.currentName) {
			dialog.setCurrentName(rawOptions.currentName);
		}
		releaseDialog = mountPortalGtkDialog(dialog, 'xdg-desktop-portal', '/tango/places/16/folder.png');
	});
}

export async function showPortalMessageBox(options: PortalMessageBoxOptions): Promise<PortalMessageBoxResult> {
	const buttons = options.buttons && options.buttons.length > 0 ? [...options.buttons] : ['OK'];
	const defaultId =
		typeof options.defaultId === 'number' && options.defaultId >= 0 && options.defaultId < buttons.length
			? options.defaultId
			: 0;
	const cancelId =
		typeof options.cancelId === 'number' && options.cancelId >= 0 && options.cancelId < buttons.length
			? options.cancelId
			: buttons.length - 1;

	if (typeof document === 'undefined') {
		return { response: defaultId, checkboxChecked: Boolean(options.checkboxChecked) };
	}

	const type = options.type ?? 'info';
	const gtkMessageType = type === 'none' ? 'other' : type;
	const title = options.title || (type === 'error' ? 'Error' : 'Message');

	return new Promise<PortalMessageBoxResult>(resolve => {
		let settled = false;
		let checkbox: GtkCheckButton | null = null;
		let releaseDialog: (() => void) | null = null;

		const dialog = new GtkMessageDialog({
			title,
			'message-type': gtkMessageType,
			buttons: 'none',
			modal: true,
			text: options.message || '',
			'secondary-text': options.detail || '',
		});

		if (options.checkboxLabel) {
			checkbox = new GtkCheckButton({
				label: options.checkboxLabel,
				active: Boolean(options.checkboxChecked),
				visible: true,
			});
			dialog.getMessageArea().packStart(checkbox, false, false);
		}

		buttons.forEach((label, idx) => {
			dialog.addButton(label.replace(/&/g, ''), idx);
		});
		dialog.setDefaultResponse(defaultId);

		const finish = (response: number) => {
			if (settled) return;
			settled = true;
			const checked = checkbox ? checkbox.getActive() : Boolean(options.checkboxChecked);
			const release = releaseDialog;
			releaseDialog = null;
			release?.();
			dialog.destroy();
			resolve({ response, checkboxChecked: checked });
		};

		dialog.connect('response', (_d, responseId: number) => {
			const id = Number(responseId);
			if (id >= 0 && id < buttons.length) {
				finish(id);
			} else {
				finish(cancelId);
			}
		});
		dialog.connect('destroy', () => finish(cancelId));

		const fallbackIcon =
			type === 'error'
				? '/tango/status/16/dialog-error.png'
				: type === 'warning'
					? '/tango/status/16/dialog-warning.png'
					: '/tango/status/16/dialog-information.png';
		releaseDialog = mountPortalGtkDialog(dialog, 'xdg-desktop-portal-dialog', options.icon || fallbackIcon);
	});
}

// ============================================================================
// Browser <input type="file"> & File System Access API interception hooks
// ============================================================================

const HOOKED_WINDOWS = new WeakSet<Window>();
const HOOKED_SYMBOL = Symbol.for('vibeos.xdgPortal.fileInputHooks');
const MAX_DIRECTORY_FILES = 2000;

interface PortalFileHandleLike {
	readonly kind: 'file';
	readonly name: string;
	readonly _guestPath: string;
	isSameEntry(other: unknown): Promise<boolean>;
	queryPermission(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<'granted'>;
	requestPermission(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<'granted'>;
	getFile(): Promise<File>;
	createWritable(options?: { keepExistingData?: boolean }): Promise<PortalWritableStreamLike>;
}

interface PortalWritableStreamLike {
	write(data: unknown): Promise<void>;
	seek(position: number): Promise<void>;
	truncate(size: number): Promise<void>;
	close(): Promise<void>;
	abort(): Promise<void>;
}

interface PortalDirectoryHandleLike {
	readonly kind: 'directory';
	readonly name: string;
	readonly _guestPath: string;
	isSameEntry(other: unknown): Promise<boolean>;
	queryPermission(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<'granted'>;
	requestPermission(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<'granted'>;
	getFileHandle(name: string, options?: { create?: boolean }): Promise<PortalFileHandleLike>;
	getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<PortalDirectoryHandleLike>;
	removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
	resolve(possibleDescendant: unknown): Promise<string[] | null>;
	entries(): AsyncIterableIterator<[string, PortalFileHandleLike | PortalDirectoryHandleLike]>;
	keys(): AsyncIterableIterator<string>;
	values(): AsyncIterableIterator<PortalFileHandleLike | PortalDirectoryHandleLike>;
	[Symbol.asyncIterator](): AsyncIterableIterator<[string, PortalFileHandleLike | PortalDirectoryHandleLike]>;
}

type WindowWithBuiltins = Window & {
	DOMException?: typeof DOMException;
	File?: typeof File;
	DataTransfer?: typeof DataTransfer;
	Event?: typeof Event;
	HTMLInputElement?: typeof HTMLInputElement;
	MutationObserver?: typeof MutationObserver;
};

function createAbortError(win: Window): Error {
	const Ctor = (win as WindowWithBuiltins).DOMException ?? DOMException;
	try {
		return new Ctor('The user aborted a request.', 'AbortError');
	} catch {
		const err = new Error('The user aborted a request.');
		err.name = 'AbortError';
		return err;
	}
}

function createNotFoundError(win: Window, message: string): Error {
	const Ctor = (win as WindowWithBuiltins).DOMException ?? DOMException;
	try {
		return new Ctor(message, 'NotFoundError');
	} catch {
		const err = new Error(message);
		err.name = 'NotFoundError';
		return err;
	}
}

async function readGuestFileAsWebFile(win: Window, fullPath: string, relativePath?: string): Promise<File> {
	const guestFs = await loadGuestFsModule();
	const bytes = await guestFs.readFile(fullPath);
	let lastModified = Date.now();
	try {
		const st = await guestFs.stat(fullPath);
		if (st.mtimeMs) lastModified = st.mtimeMs;
	} catch {
		// Keep current timestamp.
	}
	const name = fullPath.split('/').filter(Boolean).pop() ?? 'file';
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	const FileCtor = (win as WindowWithBuiltins).File ?? File;
	const file = new FileCtor([copy], name, {
		type: guessMimeTypeFromName(name),
		lastModified,
	});
	if (relativePath !== undefined) {
		try {
			Object.defineProperty(file, 'webkitRelativePath', {
				value: relativePath,
				configurable: true,
			});
		} catch {
			// Ignore if non-configurable.
		}
	}
	return file;
}

async function collectDirectoryFiles(
	win: Window,
	rootDir: string,
	out: File[],
	prefix = ''
): Promise<void> {
	if (out.length >= MAX_DIRECTORY_FILES) return;
	const guestFs = await loadGuestFsModule();
	const names = (await guestFs.readdir(rootDir)) as string[];
	const rootBase = prefix || (rootDir.split('/').filter(Boolean).pop() ?? 'folder');
	for (const name of names) {
		if (out.length >= MAX_DIRECTORY_FILES) break;
		if (!name || name === '.' || name === '..') continue;
		const childPath = guestPath(`${rootDir}/${name}`);
		try {
			const st = await guestFs.stat(childPath);
			const rel = `${rootBase}/${name}`;
			if (st.isDirectory()) {
				await collectDirectoryFiles(win, childPath, out, rel);
			} else {
				out.push(await readGuestFileAsWebFile(win, childPath, rel));
			}
		} catch {
			// Skip unreadable entries.
		}
	}
}

function createGuestFileHandle(win: Window, fullPath: string): PortalFileHandleLike {
	const normalized = guestPath(fullPath);
	const name = normalized.split('/').filter(Boolean).pop() ?? 'file';

	return {
		kind: 'file',
		name,
		_guestPath: normalized,
		async isSameEntry(other: unknown) {
			return Boolean(
				other &&
					typeof other === 'object' &&
					(other as { _guestPath?: string })._guestPath === normalized
			);
		},
		async queryPermission() {
			return 'granted';
		},
		async requestPermission() {
			return 'granted';
		},
		async getFile() {
			return readGuestFileAsWebFile(win, normalized);
		},
		async createWritable(options?: { keepExistingData?: boolean }) {
			const guestFs = await loadGuestFsModule();
			let buffer = new Uint8Array(0);
			let cursor = 0;
			let closed = false;

			if (options?.keepExistingData) {
				try {
					const existing = await guestFs.readFile(normalized);
					buffer = new Uint8Array(existing);
				} catch {
					buffer = new Uint8Array(0);
				}
			}

			const ensureSize = (size: number) => {
				if (size <= buffer.byteLength) return;
				const next = new Uint8Array(size);
				next.set(buffer);
				buffer = next;
			};

			const toBytes = async (chunk: unknown): Promise<Uint8Array> => {
				if (typeof chunk === 'string') return new TextEncoder().encode(chunk);
				if (chunk instanceof Uint8Array) return chunk;
				if (ArrayBuffer.isView(chunk)) {
					return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
				}
				if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
				if (chunk && typeof chunk === 'object' && 'arrayBuffer' in chunk && typeof (chunk as Blob).arrayBuffer === 'function') {
					return new Uint8Array(await (chunk as Blob).arrayBuffer());
				}
				return new TextEncoder().encode(String(chunk ?? ''));
			};

			return {
				async write(data: unknown) {
					if (closed) throw new Error('Writable stream is closed');
					if (data && typeof data === 'object' && 'type' in data) {
						const cmd = data as { type: string; position?: number; size?: number; data?: unknown };
						if (cmd.type === 'seek' && typeof cmd.position === 'number') {
							cursor = Math.max(0, cmd.position);
							return;
						}
						if (cmd.type === 'truncate' && typeof cmd.size === 'number') {
							const nextSize = Math.max(0, cmd.size);
							const next = new Uint8Array(nextSize);
							next.set(buffer.subarray(0, Math.min(nextSize, buffer.byteLength)));
							buffer = next;
							if (cursor > nextSize) cursor = nextSize;
							return;
						}
						if (cmd.type === 'write') {
							if (typeof cmd.position === 'number') cursor = Math.max(0, cmd.position);
							const bytes = await toBytes(cmd.data);
							ensureSize(cursor + bytes.byteLength);
							buffer.set(bytes, cursor);
							cursor += bytes.byteLength;
							return;
						}
					}
					const bytes = await toBytes(data);
					ensureSize(cursor + bytes.byteLength);
					buffer.set(bytes, cursor);
					cursor += bytes.byteLength;
				},
				async seek(position: number) {
					cursor = Math.max(0, position);
				},
				async truncate(size: number) {
					const nextSize = Math.max(0, size);
					const next = new Uint8Array(nextSize);
					next.set(buffer.subarray(0, Math.min(nextSize, buffer.byteLength)));
					buffer = next;
					if (cursor > nextSize) cursor = nextSize;
				},
				async close() {
					if (closed) return;
					closed = true;
					await guestFs.writeFile(normalized, buffer);
				},
				async abort() {
					closed = true;
				},
			};
		},
	};
}

function createGuestDirectoryHandle(win: Window, fullPath: string): PortalDirectoryHandleLike {
	const normalized = guestPath(fullPath);
	const name = normalized === '/' ? '/' : (normalized.split('/').filter(Boolean).pop() ?? '/');

	const handle: PortalDirectoryHandleLike = {
		kind: 'directory',
		name,
		_guestPath: normalized,
		async isSameEntry(other: unknown) {
			return Boolean(
				other &&
					typeof other === 'object' &&
					(other as { _guestPath?: string })._guestPath === normalized
			);
		},
		async queryPermission() {
			return 'granted';
		},
		async requestPermission() {
			return 'granted';
		},
		async getFileHandle(childName: string, options?: { create?: boolean }) {
			if (!childName || childName.includes('/') || childName === '.' || childName === '..') {
				throw new TypeError(`Invalid file name: ${childName}`);
			}
			const childPath = guestPath(`${normalized}/${childName}`);
			const guestFs = await loadGuestFsModule();
			try {
				const st = await guestFs.stat(childPath);
				if (st.isDirectory()) throw new Error('TypeMismatchError: entry is a directory');
				return createGuestFileHandle(win, childPath);
			} catch (err) {
				if (options?.create) {
					await guestFs.writeFile(childPath, new Uint8Array(0));
					return createGuestFileHandle(win, childPath);
				}
				throw createNotFoundError(win, err instanceof Error ? err.message : String(err));
			}
		},
		async getDirectoryHandle(childName: string, options?: { create?: boolean }) {
			if (!childName || childName.includes('/') || childName === '.' || childName === '..') {
				throw new TypeError(`Invalid directory name: ${childName}`);
			}
			const childPath = guestPath(`${normalized}/${childName}`);
			const guestFs = await loadGuestFsModule();
			try {
				const st = await guestFs.stat(childPath);
				if (!st.isDirectory()) throw new Error('TypeMismatchError: entry is a file');
				return createGuestDirectoryHandle(win, childPath);
			} catch (err) {
				if (options?.create) {
					await guestFs.mkdir(childPath, { recursive: true });
					return createGuestDirectoryHandle(win, childPath);
				}
				throw createNotFoundError(win, err instanceof Error ? err.message : String(err));
			}
		},
		async removeEntry(childName: string, options?: { recursive?: boolean }) {
			if (!childName || childName.includes('/') || childName === '.' || childName === '..') {
				throw new TypeError(`Invalid entry name: ${childName}`);
			}
			const childPath = guestPath(`${normalized}/${childName}`);
			const guestFs = await loadGuestFsModule();
			await guestFs.rm(childPath, { recursive: Boolean(options?.recursive), force: false });
		},
		async resolve(possibleDescendant: unknown) {
			const targetPath =
				possibleDescendant && typeof possibleDescendant === 'object'
					? (possibleDescendant as { _guestPath?: string })._guestPath
					: undefined;
			if (!targetPath) return null;
			if (targetPath === normalized) return [];
			const prefix = normalized === '/' ? '/' : normalized + '/';
			if (!targetPath.startsWith(prefix)) return null;
			return targetPath.slice(prefix.length).split('/').filter(Boolean);
		},
		async *entries() {
			const guestFs = await loadGuestFsModule();
			const names = (await guestFs.readdir(normalized)) as string[];
			for (const entryName of names) {
				if (!entryName || entryName === '.' || entryName === '..') continue;
				const childPath = guestPath(`${normalized}/${entryName}`);
				try {
					const st = await guestFs.stat(childPath);
					const childHandle = st.isDirectory()
						? createGuestDirectoryHandle(win, childPath)
						: createGuestFileHandle(win, childPath);
					yield [entryName, childHandle] as [string, PortalFileHandleLike | PortalDirectoryHandleLike];
				} catch {
					// Skip unreadable entries.
				}
			}
		},
		async *keys() {
			for await (const [k] of handle.entries()) yield k;
		},
		async *values() {
			for await (const [, v] of handle.entries()) yield v;
		},
		[Symbol.asyncIterator]() {
			return handle.entries();
		},
	};
	return handle;
}

function parseFsAccessTypes(types: unknown): FileChooserFilter[] {
	if (!Array.isArray(types)) return [];
	const filters: FileChooserFilter[] = [];
	for (const t of types) {
		if (!t || typeof t !== 'object') continue;
		const item = t as { description?: string; accept?: Record<string, string | string[]> };
		const extensions: string[] = [];
		const mimeTypes: string[] = [];
		if (item.accept && typeof item.accept === 'object') {
			for (const [mime, exts] of Object.entries(item.accept)) {
				if (mime) mimeTypes.push(mime);
				const list = Array.isArray(exts) ? exts : typeof exts === 'string' ? [exts] : [];
				for (const ext of list) {
					extensions.push(ext.replace(/^\./, '').toLowerCase());
				}
			}
		}
		if (extensions.length > 0 || mimeTypes.length > 0) {
			const extTokens = extensions.map(e => `.${e}`);
			const fullTokens = extTokens.length > 0 ? extTokens : mimeTypes;
			const shortList =
				fullTokens.length > 4 ? `${fullTokens.slice(0, 3).join(', ')}, ...` : fullTokens.join(', ');
			const fullList = fullTokens.join(', ');
			filters.push({
				name: item.description || (fullTokens.length > 4 ? `Accepted files (${shortList})` : shortList),
				tooltip:
					item.description && fullTokens.length > 0
						? `${item.description} (${fullList})`
						: fullTokens.length > 4
							? `Accepted files (${fullList})`
							: undefined,
				extensions,
				mimeTypes,
			});
		}
	}
	return filters;
}

function findFileInputFromTarget(target: EventTarget | null, doc: Document): HTMLInputElement | null {
	if (!target || typeof target !== 'object' || (target as Node).nodeType !== 1) return null;
	const el = target as Element;
	if (el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'file') {
		return el as HTMLInputElement;
	}
	const label = typeof el.closest === 'function' ? (el.closest('label') as HTMLLabelElement | null) : null;
	if (label) {
		if (label.htmlFor) {
			const linked = doc.getElementById(label.htmlFor);
			if (linked && linked.tagName === 'INPUT' && (linked as HTMLInputElement).type === 'file') {
				return linked as HTMLInputElement;
			}
		}
		const nested = label.querySelector('input[type="file"]');
		if (nested) return nested as HTMLInputElement;
	}
	return null;
}

async function openPortalForFileInput(win: Window, input: HTMLInputElement): Promise<void> {
	const isDir = Boolean((input as HTMLInputElement & { webkitdirectory?: boolean }).webkitdirectory);
	const multiple = Boolean(input.multiple);
	const filters = input.accept ? parseAcceptAttribute(input.accept) : undefined;

	const result = await showPortalFileChooser({
		mode: isDir ? 'select-folder' : 'open',
		title: isDir ? 'Select Folder' : multiple ? 'Select Files' : 'Select File',
		multiple,
		filters: filters && filters.length > 0 ? filters : undefined,
	});

	const EventCtor = (win as WindowWithBuiltins).Event ?? Event;
	if (result.canceled || result.filePaths.length === 0) {
		try {
			input.dispatchEvent(new EventCtor('cancel', { bubbles: false }));
		} catch {
			// Ignore if cancel event dispatch fails.
		}
		return;
	}

	const files: File[] = [];
	if (isDir) {
		await collectDirectoryFiles(win, result.filePaths[0], files);
	} else {
		for (const filePath of result.filePaths) {
			try {
				files.push(await readGuestFileAsWebFile(win, filePath));
			} catch (err) {
				console.error('[xdg-portal] Failed reading guest file:', filePath, err);
			}
		}
	}

	const DataTransferCtor = (win as WindowWithBuiltins).DataTransfer ?? DataTransfer;
	const dt = new DataTransferCtor();
	for (const file of files) {
		dt.items.add(file);
	}
	try {
		Object.defineProperty(input, 'files', {
			value: dt.files,
			configurable: true,
		});
	} catch {
		input.files = dt.files;
	}
	input.dispatchEvent(new EventCtor('input', { bubbles: true }));
	input.dispatchEvent(new EventCtor('change', { bubbles: true }));
}

export function installPortalFileInputHooks(targetWindow: Window): void {
	if (!targetWindow) return;
	const winRecord = targetWindow as unknown as Record<PropertyKey, unknown>;
	if (HOOKED_WINDOWS.has(targetWindow) || winRecord[HOOKED_SYMBOL]) return;
	HOOKED_WINDOWS.add(targetWindow);
	try {
		winRecord[HOOKED_SYMBOL] = true;
	} catch {
		// Cross-origin or frozen window.
		return;
	}

	let doc: Document;
	try {
		doc = targetWindow.document;
		if (!doc) return;
	} catch {
		return;
	}

	// 1. Capture-phase click listener on document for <input type="file"> and <label>.
	doc.addEventListener(
		'click',
		event => {
			const fileInput = findFileInputFromTarget(event.target, doc);
			if (!fileInput || fileInput.disabled || fileInput.hasAttribute('data-vgtk-native-upload')) return;
			event.preventDefault();
			event.stopImmediatePropagation();
			void openPortalForFileInput(targetWindow, fileInput);
		},
		true
	);

	// 2. Patch HTMLInputElement.prototype.click and .showPicker for programmatic file pickers.
	const winBuiltins = targetWindow as WindowWithBuiltins;
	try {
		const proto = winBuiltins.HTMLInputElement?.prototype as
			| (HTMLInputElement & { showPicker?: () => void })
			| undefined;
		if (proto) {
			const origClick = proto.click;
			proto.click = function (this: HTMLInputElement) {
				if (this.type === 'file' && !this.hasAttribute('data-vgtk-native-upload')) {
					if (!this.disabled) {
						void openPortalForFileInput(targetWindow, this);
					}
					return;
				}
				return origClick.apply(this);
			};

			const origShowPicker = proto.showPicker;
			proto.showPicker = function (this: HTMLInputElement) {
				if (this.type === 'file' && !this.hasAttribute('data-vgtk-native-upload')) {
					if (!this.disabled) {
						void openPortalForFileInput(targetWindow, this);
					}
					return;
				}
				if (typeof origShowPicker === 'function') {
					return origShowPicker.apply(this);
				}
			};
		}
	} catch {
		// Ignore prototype patch errors in restricted frames.
	}

	// 3. Patch File System Access API: showOpenFilePicker, showSaveFilePicker, showDirectoryPicker.
	const fsWin = targetWindow as unknown as Record<string, unknown>;
	try {
		fsWin.showOpenFilePicker = async (pickerOpts?: {
			multiple?: boolean;
			types?: unknown[];
			excludeAcceptAllOption?: boolean;
		}) => {
			const filters = parseFsAccessTypes(pickerOpts?.types);
			const res = await showPortalFileChooser({
				mode: 'open',
				title: pickerOpts?.multiple ? 'Open Files' : 'Open File',
				multiple: Boolean(pickerOpts?.multiple),
				filters: filters.length > 0 ? filters : undefined,
			});
			if (res.canceled || res.filePaths.length === 0) {
				throw createAbortError(targetWindow);
			}
			return res.filePaths.map(p => createGuestFileHandle(targetWindow, p));
		};

		fsWin.showSaveFilePicker = async (pickerOpts?: {
			suggestedName?: string;
			types?: unknown[];
			excludeAcceptAllOption?: boolean;
		}) => {
			const filters = parseFsAccessTypes(pickerOpts?.types);
			const res = await showPortalFileChooser({
				mode: 'save',
				title: 'Save File',
				currentName: pickerOpts?.suggestedName,
				filters: filters.length > 0 ? filters : undefined,
			});
			if (res.canceled || res.filePaths.length === 0) {
				throw createAbortError(targetWindow);
			}
			return createGuestFileHandle(targetWindow, res.filePaths[0]);
		};

		fsWin.showDirectoryPicker = async () => {
			const res = await showPortalFileChooser({
				mode: 'select-folder',
				title: 'Select Folder',
			});
			if (res.canceled || res.filePaths.length === 0) {
				throw createAbortError(targetWindow);
			}
			return createGuestDirectoryHandle(targetWindow, res.filePaths[0]);
		};
	} catch {
		// Ignore if target window forbids redefining globals.
	}

	// 4. Automatically hook same-origin child iframes (e.g. Stomp / openWebApp / Electron).
	const attachIframe = (iframe: HTMLIFrameElement) => {
		const tryHook = () => {
			try {
				if (iframe.contentWindow) {
					installPortalFileInputHooks(iframe.contentWindow);
				}
			} catch {
				// Cross-origin iframe; ignore.
			}
		};
		iframe.addEventListener('load', tryHook);
		tryHook();
	};

	try {
		for (const iframe of Array.from(doc.querySelectorAll('iframe'))) {
			attachIframe(iframe);
		}
		const ObserverCtor = winBuiltins.MutationObserver;
		if (typeof ObserverCtor === 'function' && doc.documentElement) {
			const observer = new ObserverCtor((mutations: MutationRecord[]) => {
				for (const mutation of mutations) {
					for (const node of Array.from(mutation.addedNodes)) {
						if (node && (node as Node).nodeType === 1) {
							const el = node as Element;
							if (el.tagName === 'IFRAME') {
								attachIframe(el as HTMLIFrameElement);
							} else if (typeof el.querySelectorAll === 'function') {
								for (const child of Array.from(el.querySelectorAll('iframe'))) {
									attachIframe(child as HTMLIFrameElement);
								}
							}
						}
					}
				}
			});
			observer.observe(doc.documentElement, { childList: true, subtree: true });
		}
	} catch {
		// Ignore observer failures in synthetic documents.
	}
}

export { uriToFilePath, filePathToUri };

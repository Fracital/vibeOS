// XDG Desktop Portal (org.freedesktop.portal.Desktop) D-Bus service,
// themed vgtk/DOM file and message dialogs backed by the guest VFS,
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
	matchFileChooserFilter,
	parseAcceptAttribute,
	uriToFilePath,
	type FileChooserFilter,
	type PortalFileChooserOptions,
	type PortalFileChooserResult,
} from './choosers';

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
// Page-side portal host, themed vgtk/DOM dialogs & guest VFS helpers
// ============================================================================

let registeredDesktopApi: DesktopAPI | null = null;
let pagePortalChannel: BroadcastChannel | null = null;
const activeChannelChoosers = new Map<string, AbortController>();

function ensurePortalStyles(): void {
	if (typeof document === 'undefined') return;
	if (document.getElementById('vibeos-xdg-portal-styles')) return;
	const style = document.createElement('style');
	style.id = 'vibeos-xdg-portal-styles';
	style.textContent = `
.vo-portal-backdrop {
	position: fixed;
	inset: 0;
	z-index: 2147483640;
	background: rgba(0, 0, 0, 0.45);
	display: flex;
	align-items: center;
	justify-content: center;
	font-family: var(--vo-font, "Inter", "Cantarell", "DejaVu Sans", sans-serif);
}
.vo-portal-shell {
	display: flex;
	flex-direction: column;
	width: 100%;
	height: 100%;
	min-height: 0;
	background: var(--theme_bg_color, #2b2b2b);
	color: var(--theme_fg_color, #ececec);
	font-family: var(--vo-font, "Inter", "Cantarell", "DejaVu Sans", sans-serif);
	font-size: 13px;
	user-select: none;
	box-sizing: border-box;
}
.vo-portal-shell.vo-portal-light {
	background: var(--theme_bg_color, #f2f2f2);
	color: var(--theme_fg_color, #222222);
}
.vo-portal-modal-frame {
	width: min(760px, calc(100vw - 32px));
	height: min(520px, calc(100vh - 48px));
	border-radius: 6px;
	overflow: hidden;
	border: 1px solid rgba(255, 255, 255, 0.14);
	box-shadow: 0 18px 48px rgba(0, 0, 0, 0.55);
	display: flex;
	flex-direction: column;
}
.vo-portal-light .vo-portal-modal-frame,
.vo-portal-modal-frame.vo-portal-light {
	border-color: rgba(0, 0, 0, 0.2);
}
.vo-portal-modal-titlebar {
	height: 32px;
	padding: 0 12px;
	display: flex;
	align-items: center;
	justify-content: space-between;
	background: rgba(0, 0, 0, 0.22);
	border-bottom: 1px solid rgba(128, 128, 128, 0.22);
	font-weight: 600;
	font-size: 13px;
	flex-shrink: 0;
}
.vo-portal-toolbar {
	display: flex;
	align-items: center;
	gap: 6px;
	padding: 8px 10px;
	border-bottom: 1px solid rgba(128, 128, 128, 0.22);
	flex-shrink: 0;
}
.vo-portal-btn {
	padding: 4px 10px;
	border-radius: 4px;
	border: 1px solid rgba(128, 128, 128, 0.35);
	background: rgba(128, 128, 128, 0.14);
	color: inherit;
	font: inherit;
	cursor: pointer;
	white-space: nowrap;
}
.vo-portal-btn:hover:not(:disabled) {
	background: rgba(128, 128, 128, 0.26);
}
.vo-portal-btn:disabled {
	opacity: 0.45;
	cursor: default;
}
.vo-portal-btn.primary {
	background: var(--theme_selected_bg_color, #3584e4);
	border-color: var(--theme_selected_bg_color, #3584e4);
	color: var(--theme_selected_fg_color, #ffffff);
	font-weight: 500;
}
.vo-portal-btn.primary:hover:not(:disabled) {
	filter: brightness(1.08);
}
.vo-portal-input {
	flex: 1;
	min-width: 0;
	padding: 4px 8px;
	border-radius: 4px;
	border: 1px solid rgba(128, 128, 128, 0.35);
	background: var(--theme_base_color, rgba(0, 0, 0, 0.22));
	color: inherit;
	font: inherit;
	outline: none;
}
.vo-portal-light .vo-portal-input {
	background: var(--theme_base_color, #ffffff);
}
.vo-portal-input:focus {
	border-color: var(--theme_selected_bg_color, #3584e4);
}
.vo-portal-body {
	flex: 1;
	min-height: 0;
	display: flex;
	overflow: hidden;
}
.vo-portal-places {
	width: 156px;
	flex-shrink: 0;
	border-right: 1px solid rgba(128, 128, 128, 0.22);
	padding: 6px;
	display: flex;
	flex-direction: column;
	gap: 2px;
	overflow-y: auto;
	background: rgba(0, 0, 0, 0.08);
}
.vo-portal-place-btn {
	display: flex;
	align-items: center;
	gap: 6px;
	width: 100%;
	text-align: left;
	padding: 5px 8px;
	border: none;
	border-radius: 4px;
	background: transparent;
	color: inherit;
	font: inherit;
	cursor: pointer;
}
.vo-portal-place-btn:hover {
	background: rgba(128, 128, 128, 0.18);
}
.vo-portal-place-btn.active {
	background: var(--theme_selected_bg_color, #3584e4);
	color: var(--theme_selected_fg_color, #ffffff);
}
.vo-portal-list-wrap {
	flex: 1;
	min-width: 0;
	display: flex;
	flex-direction: column;
	overflow: hidden;
}
.vo-portal-list-header {
	display: grid;
	grid-template-columns: 1fr 84px 128px;
	padding: 5px 10px;
	font-size: 11px;
	opacity: 0.72;
	border-bottom: 1px solid rgba(128, 128, 128, 0.18);
	flex-shrink: 0;
}
.vo-portal-list {
	flex: 1;
	min-height: 0;
	overflow-y: auto;
	background: var(--theme_base_color, rgba(0, 0, 0, 0.12));
}
.vo-portal-light .vo-portal-list {
	background: var(--theme_base_color, #ffffff);
}
.vo-portal-row {
	display: grid;
	grid-template-columns: 1fr 84px 128px;
	align-items: center;
	padding: 5px 10px;
	cursor: pointer;
	border-bottom: 1px solid rgba(128, 128, 128, 0.08);
}
.vo-portal-row:hover {
	background: rgba(128, 128, 128, 0.14);
}
.vo-portal-row.selected {
	background: var(--theme_selected_bg_color, #3584e4);
	color: var(--theme_selected_fg_color, #ffffff);
}
.vo-portal-row-name {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	padding-right: 8px;
}
.vo-portal-row-meta {
	font-size: 12px;
	opacity: 0.8;
	text-align: right;
}
.vo-portal-empty {
	padding: 28px 16px;
	text-align: center;
	opacity: 0.65;
}
.vo-portal-save-bar {
	display: flex;
	align-items: center;
	gap: 8px;
	padding: 8px 10px;
	border-top: 1px solid rgba(128, 128, 128, 0.22);
	flex-shrink: 0;
}
.vo-portal-footer {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
	padding: 8px 10px;
	border-top: 1px solid rgba(128, 128, 128, 0.22);
	flex-shrink: 0;
}
.vo-portal-footer-left,
.vo-portal-footer-right {
	display: flex;
	align-items: center;
	gap: 8px;
}
.vo-portal-select {
	padding: 4px 8px;
	border-radius: 4px;
	border: 1px solid rgba(128, 128, 128, 0.35);
	background: var(--theme_base_color, rgba(0, 0, 0, 0.22));
	color: inherit;
	font: inherit;
}
.vo-portal-light .vo-portal-select {
	background: var(--theme_base_color, #ffffff);
}
.vo-portal-status {
	padding: 4px 10px;
	font-size: 12px;
	color: #f66151;
	flex-shrink: 0;
}
.vo-portal-msg-frame {
	width: min(460px, calc(100vw - 32px));
	border-radius: 6px;
	overflow: hidden;
	border: 1px solid rgba(255, 255, 255, 0.14);
	box-shadow: 0 18px 48px rgba(0, 0, 0, 0.55);
	display: flex;
	flex-direction: column;
}
.vo-portal-msg-body {
	padding: 18px 18px 14px;
	display: flex;
	gap: 14px;
	align-items: flex-start;
}
.vo-portal-msg-badge {
	width: 34px;
	height: 34px;
	border-radius: 50%;
	display: flex;
	align-items: center;
	justify-content: center;
	font-weight: 700;
	font-size: 18px;
	flex-shrink: 0;
	background: #3584e4;
	color: #ffffff;
}
.vo-portal-msg-badge.error { background: #e01b24; }
.vo-portal-msg-badge.warning { background: #e5a50a; color: #1a1a1a; }
.vo-portal-msg-badge.question { background: #3584e4; }
.vo-portal-msg-text {
	flex: 1;
	min-width: 0;
}
.vo-portal-msg-primary {
	font-weight: 600;
	font-size: 14px;
	line-height: 1.4;
	white-space: pre-wrap;
	word-break: break-word;
}
.vo-portal-msg-detail {
	margin-top: 6px;
	font-size: 12.5px;
	opacity: 0.84;
	line-height: 1.45;
	white-space: pre-wrap;
	word-break: break-word;
}
.vo-portal-msg-checkbox {
	margin-top: 12px;
	display: flex;
	align-items: center;
	gap: 6px;
	font-size: 12.5px;
	cursor: pointer;
}
.vo-portal-msg-actions {
	display: flex;
	justify-content: flex-end;
	gap: 8px;
	padding: 10px 14px 14px;
}
`;
	document.head.appendChild(style);
}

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
	ensurePortalChannelListener();
}

function formatByteSize(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return '';
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function formatModifiedTime(ms: number | null | undefined): string {
	if (!ms || !Number.isFinite(ms)) return '';
	try {
		const d = new Date(ms);
		const pad = (n: number) => String(n).padStart(2, '0');
		return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
	} catch {
		return '';
	}
}

interface PageFsEntry {
	name: string;
	path: string;
	directory: boolean;
	size: number;
	mtimeMs: number | null;
	mimeType?: string;
}

let registeredGuestFsModule: typeof GuestFsModule | null = null;

export function registerPortalGuestFs(mod: typeof GuestFsModule): void {
	registeredGuestFsModule = mod;
}

async function loadGuestFsModule(): Promise<typeof GuestFsModule> {
	if (!registeredGuestFsModule) {
		throw new Error('Portal guest filesystem module is not registered');
	}
	return registeredGuestFsModule;
}

export async function showPortalFileChooser(
	rawOptions: Partial<PortalFileChooserOptions> = {},
	signal?: AbortSignal
): Promise<PortalFileChooserResult> {
	if (typeof document === 'undefined' || signal?.aborted) {
		return { canceled: true, filePaths: [] };
	}
	ensurePortalStyles();
	ensurePortalChannelListener();

	const mode: PortalFileChooserOptions['mode'] = rawOptions.mode ?? 'open';
	const isSave = mode === 'save' || mode === 'save-files';
	const isFolder = mode === 'select-folder';
	const multiple = Boolean(rawOptions.multiple) && !isSave;
	const title =
		rawOptions.title ||
		(isSave ? 'Save File' : isFolder ? 'Select Folder' : multiple ? 'Open Files' : 'Open File');
	const acceptLabel =
		rawOptions.acceptLabel || (isSave ? 'Save' : isFolder ? 'Select Folder' : 'Open');
	const cancelLabel = rawOptions.cancelLabel || 'Cancel';
	const allowMkdir = rawOptions.createDirectory ?? (isSave || isFolder);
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

	let showHidden = Boolean(rawOptions.showHidden);
	let activeFilter: FileChooserFilter | null = filters[0] ?? null;
	let entries: PageFsEntry[] = [];
	const selectedPaths = new Set<string>();
	let lastSelectedIndex = -1;
	let loadGeneration = 0;

	return new Promise<PortalFileChooserResult>(resolve => {
		let settled = false;
		let desktopWin: DesktopWindow | null = null;
		let backdrop: HTMLElement | null = null;

		const finish = (result: PortalFileChooserResult) => {
			if (settled) return;
			settled = true;
			signal?.removeEventListener('abort', onAbort);
			document.removeEventListener('keydown', onKeyDown, true);
			if (desktopWin) {
				const win = desktopWin;
				desktopWin = null;
				win.close();
			}
			if (backdrop) {
				backdrop.remove();
				backdrop = null;
			}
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

		const isDark = detectPageDarkTheme();
		const shell = document.createElement('div');
		shell.className = `vo-portal-shell${isDark ? '' : ' vo-portal-light'}`;

		// Toolbar
		const toolbar = document.createElement('div');
		toolbar.className = 'vo-portal-toolbar';

		const upBtn = document.createElement('button');
		upBtn.type = 'button';
		upBtn.className = 'vo-portal-btn';
		upBtn.textContent = 'Up';
		upBtn.title = 'Parent folder';

		const pathInput = document.createElement('input');
		pathInput.type = 'text';
		pathInput.className = 'vo-portal-input';
		pathInput.value = currentDir;
		pathInput.setAttribute('aria-label', 'Location');

		const newFolderBtn = document.createElement('button');
		newFolderBtn.type = 'button';
		newFolderBtn.className = 'vo-portal-btn';
		newFolderBtn.textContent = '+ Folder';
		newFolderBtn.style.display = allowMkdir ? '' : 'none';

		toolbar.append(upBtn, pathInput, newFolderBtn);
		shell.appendChild(toolbar);

		// Main body (places + file list)
		const body = document.createElement('div');
		body.className = 'vo-portal-body';

		const placesEl = document.createElement('div');
		placesEl.className = 'vo-portal-places';
		const places = [
			{ label: 'Home', path: DEFAULT_HOME },
			{ label: 'Workspace', path: `${DEFAULT_HOME}/workspace` },
			{ label: 'Desktop', path: `${DEFAULT_HOME}/Desktop` },
			{ label: 'Documents', path: `${DEFAULT_HOME}/Documents` },
			{ label: 'Downloads', path: `${DEFAULT_HOME}/Downloads` },
			{ label: 'Root (/)', path: '/' },
		];
		const placeButtons: Array<{ path: string; el: HTMLButtonElement }> = [];
		for (const place of places) {
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'vo-portal-place-btn';
			btn.textContent = place.label;
			btn.addEventListener('click', () => void navigate(place.path));
			placesEl.appendChild(btn);
			placeButtons.push({ path: place.path, el: btn });
		}

		const listWrap = document.createElement('div');
		listWrap.className = 'vo-portal-list-wrap';

		const listHeader = document.createElement('div');
		listHeader.className = 'vo-portal-list-header';
		listHeader.innerHTML = '<span>Name</span><span style="text-align:right">Size</span><span style="text-align:right">Modified</span>';

		const listEl = document.createElement('div');
		listEl.className = 'vo-portal-list';
		listEl.setAttribute('role', 'listbox');

		listWrap.append(listHeader, listEl);
		body.append(placesEl, listWrap);
		shell.appendChild(body);

		// Save name bar
		let nameInput: HTMLInputElement | null = null;
		if (isSave) {
			const saveBar = document.createElement('div');
			saveBar.className = 'vo-portal-save-bar';
			const nameLabel = document.createElement('label');
			nameLabel.textContent = 'Name:';
			nameInput = document.createElement('input');
			nameInput.type = 'text';
			nameInput.className = 'vo-portal-input';
			nameInput.value = rawOptions.currentName ?? '';
			nameInput.placeholder = 'Enter file name';
			nameInput.addEventListener('input', () => updateAcceptState());
			saveBar.append(nameLabel, nameInput);
			shell.appendChild(saveBar);
		}

		const statusEl = document.createElement('div');
		statusEl.className = 'vo-portal-status';
		statusEl.style.display = 'none';
		shell.appendChild(statusEl);

		// Footer
		const footer = document.createElement('div');
		footer.className = 'vo-portal-footer';

		const footerLeft = document.createElement('div');
		footerLeft.className = 'vo-portal-footer-left';

		const hiddenLabel = document.createElement('label');
		hiddenLabel.style.display = 'inline-flex';
		hiddenLabel.style.alignItems = 'center';
		hiddenLabel.style.gap = '5px';
		hiddenLabel.style.cursor = 'pointer';
		const hiddenCheck = document.createElement('input');
		hiddenCheck.type = 'checkbox';
		hiddenCheck.checked = showHidden;
		hiddenCheck.addEventListener('change', () => {
			showHidden = hiddenCheck.checked;
			void navigate(currentDir);
		});
		hiddenLabel.append(hiddenCheck, document.createTextNode('Hidden'));
		footerLeft.appendChild(hiddenLabel);

		if (filters.length > 0 && !isFolder) {
			const select = document.createElement('select');
			select.className = 'vo-portal-select';
			filters.forEach((f, idx) => {
				const opt = document.createElement('option');
				opt.value = String(idx);
				opt.textContent = f.name;
				select.appendChild(opt);
			});
			const hasAll = filters.some(
				f => f.extensions?.includes('*') || f.patterns?.includes('*') || f.mimeTypes?.includes('*/*')
			);
			if (!hasAll) {
				const allOpt = document.createElement('option');
				allOpt.value = '-1';
				allOpt.textContent = 'All Files';
				select.appendChild(allOpt);
			}
			select.addEventListener('change', () => {
				const idx = Number(select.value);
				activeFilter = idx >= 0 ? (filters[idx] ?? null) : null;
				renderEntries();
			});
			footerLeft.appendChild(select);
		}

		const footerRight = document.createElement('div');
		footerRight.className = 'vo-portal-footer-right';

		const cancelBtn = document.createElement('button');
		cancelBtn.type = 'button';
		cancelBtn.className = 'vo-portal-btn';
		cancelBtn.textContent = cancelLabel;
		cancelBtn.addEventListener('click', () => finish({ canceled: true, filePaths: [] }));

		const acceptBtn = document.createElement('button');
		acceptBtn.type = 'button';
		acceptBtn.className = 'vo-portal-btn primary';
		acceptBtn.textContent = acceptLabel;

		footerRight.append(cancelBtn, acceptBtn);
		footer.append(footerLeft, footerRight);
		shell.appendChild(footer);

		const setStatus = (msg: string) => {
			statusEl.textContent = msg;
			statusEl.style.display = msg ? '' : 'none';
		};

		const updateAcceptState = () => {
			if (isFolder) {
				acceptBtn.disabled = false;
			} else if (isSave) {
				acceptBtn.disabled = !(nameInput?.value.trim());
			} else {
				const hasFile = [...selectedPaths].some(p => {
					const found = entries.find(e => e.path === p);
					return found && !found.directory;
				});
				acceptBtn.disabled = !hasFile;
			}
		};

		const visibleEntries = (): PageFsEntry[] =>
			entries.filter(e => {
				if (isFolder && !e.directory) return false;
				return matchFileChooserFilter(e, activeFilter);
			});

		const renderEntries = () => {
			listEl.innerHTML = '';
			const shown = visibleEntries();
			if (shown.length === 0) {
				const empty = document.createElement('div');
				empty.className = 'vo-portal-empty';
				empty.textContent = isFolder ? 'No subfolders' : 'Folder is empty';
				listEl.appendChild(empty);
				updateAcceptState();
				return;
			}
			shown.forEach((entry, index) => {
				const row = document.createElement('div');
				row.className = `vo-portal-row${selectedPaths.has(entry.path) ? ' selected' : ''}`;
				row.setAttribute('role', 'option');
				row.setAttribute('aria-selected', selectedPaths.has(entry.path) ? 'true' : 'false');

				const nameCol = document.createElement('div');
				nameCol.className = 'vo-portal-row-name';
				nameCol.textContent = (entry.directory ? '[Dir] ' : '') + entry.name;

				const sizeCol = document.createElement('div');
				sizeCol.className = 'vo-portal-row-meta';
				sizeCol.textContent = entry.directory ? '--' : formatByteSize(entry.size);

				const mtimeCol = document.createElement('div');
				mtimeCol.className = 'vo-portal-row-meta';
				mtimeCol.textContent = formatModifiedTime(entry.mtimeMs);

				row.append(nameCol, sizeCol, mtimeCol);

				row.addEventListener('click', ev => {
					setStatus('');
					if (multiple && (ev.ctrlKey || ev.metaKey)) {
						if (selectedPaths.has(entry.path)) selectedPaths.delete(entry.path);
						else selectedPaths.add(entry.path);
						lastSelectedIndex = index;
					} else if (multiple && ev.shiftKey && lastSelectedIndex >= 0) {
						const start = Math.min(lastSelectedIndex, index);
						const end = Math.max(lastSelectedIndex, index);
						for (let i = start; i <= end; i++) {
							selectedPaths.add(shown[i].path);
						}
					} else {
						selectedPaths.clear();
						selectedPaths.add(entry.path);
						lastSelectedIndex = index;
					}
					if (isSave && !entry.directory && nameInput) {
						nameInput.value = entry.name;
					}
					renderEntries();
				});

				row.addEventListener('dblclick', () => {
					if (entry.directory) {
						void navigate(entry.path);
					} else if (!isFolder) {
						if (isSave && nameInput) nameInput.value = entry.name;
						selectedPaths.clear();
						selectedPaths.add(entry.path);
						confirmSelection();
					}
				});

				listEl.appendChild(row);
			});
			updateAcceptState();
		};

		const navigate = async (targetPath: string) => {
			const gen = ++loadGeneration;
			setStatus('');
			let normalized: string;
			try {
				normalized = guestPath(targetPath);
			} catch {
				setStatus(`Invalid path: ${targetPath}`);
				return;
			}
			try {
				const names = (await guestFs.readdir(normalized)) as string[];
				if (gen !== loadGeneration || settled) return;
				const list: PageFsEntry[] = [];
				for (const name of names) {
					if (!name || name === '.' || name === '..') continue;
					if (!showHidden && name.startsWith('.')) continue;
					const childPath = guestPath(`${normalized}/${name}`);
					try {
						const st = await guestFs.stat(childPath);
						list.push({
							name,
							path: childPath,
							directory: st.isDirectory(),
							size: st.size ?? 0,
							mtimeMs: st.mtimeMs ?? null,
							mimeType: st.isDirectory() ? 'inode/directory' : guessMimeTypeFromName(name),
						});
					} catch {
						// Skip disappearing or unreadable entries.
					}
				}
				if (gen !== loadGeneration || settled) return;
				list.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
				currentDir = normalized;
				pathInput.value = currentDir;
				entries = list;
				selectedPaths.clear();
				lastSelectedIndex = -1;
				for (const p of placeButtons) {
					p.el.classList.toggle('active', p.path === currentDir);
				}
				renderEntries();
			} catch (error) {
				if (gen !== loadGeneration || settled) return;
				setStatus(error instanceof Error ? error.message : String(error));
			}
		};

		const confirmSelection = () => {
			if (isFolder) {
				const selectedDirs = [...selectedPaths].filter(p => entries.find(e => e.path === p)?.directory);
				if (selectedDirs.length > 0) {
					finish({ canceled: false, filePaths: multiple ? selectedDirs : [selectedDirs[0]] });
				} else {
					finish({ canceled: false, filePaths: [currentDir] });
				}
				return;
			}
			if (isSave) {
				const rawName = (nameInput?.value ?? '').trim();
				if (!rawName) return;
				const fullPath = rawName.startsWith('/') ? guestPath(rawName) : guestPath(`${currentDir}/${rawName}`);
				finish({ canceled: false, filePaths: [fullPath] });
				return;
			}
			const chosenFiles = [...selectedPaths].filter(p => {
				const found = entries.find(e => e.path === p);
				return found && !found.directory;
			});
			if (chosenFiles.length === 0) {
				const singleDir = [...selectedPaths].find(p => entries.find(e => e.path === p)?.directory);
				if (singleDir) {
					void navigate(singleDir);
				}
				return;
			}
			finish({ canceled: false, filePaths: multiple ? chosenFiles : [chosenFiles[0]] });
		};

		upBtn.addEventListener('click', () => void navigate(guestPath(`${currentDir}/..`)));
		pathInput.addEventListener('keydown', ev => {
			if (ev.key === 'Enter') {
				ev.preventDefault();
				void navigate(pathInput.value.trim() || DEFAULT_HOME);
			}
		});
		newFolderBtn.addEventListener('click', () => {
			const folderName = window.prompt('New folder name:');
			if (!folderName || !folderName.trim() || folderName.includes('/')) return;
			const nextDir = guestPath(`${currentDir}/${folderName.trim()}`);
			void guestFs
				.mkdir(nextDir, { recursive: true })
				.then(() => navigate(nextDir))
				.catch(err => setStatus(err instanceof Error ? err.message : String(err)));
		});
		acceptBtn.addEventListener('click', confirmSelection);

		const onKeyDown = (ev: KeyboardEvent) => {
			if (ev.key === 'Escape') {
				ev.preventDefault();
				ev.stopPropagation();
				finish({ canceled: true, filePaths: [] });
			} else if (ev.key === 'Enter' && document.activeElement !== pathInput) {
				if (isSave && document.activeElement === nameInput) {
					ev.preventDefault();
					confirmSelection();
				}
			}
		};
		document.addEventListener('keydown', onKeyDown, true);

		if (registeredDesktopApi) {
			desktopWin = registeredDesktopApi.openWindow({
				title,
				appId: 'xdg-desktop-portal',
				width: 720,
				height: 480,
				minWidth: 480,
				minHeight: 320,
				position: 'center',
				resizable: true,
				beforeClose: () => {
					if (!settled) {
						desktopWin = null;
						finish({ canceled: true, filePaths: [] });
					}
					return true;
				},
				render: win => {
					win.content.style.display = 'flex';
					win.content.style.flexDirection = 'column';
					win.content.appendChild(shell);
				},
			});
			desktopWin.setModal(true);
			desktopWin.focus();
		} else {
			backdrop = document.createElement('div');
			backdrop.className = 'vo-portal-backdrop';
			const frame = document.createElement('div');
			frame.className = `vo-portal-modal-frame${isDark ? '' : ' vo-portal-light'}`;
			const titlebar = document.createElement('div');
			titlebar.className = 'vo-portal-modal-titlebar';
			const titleSpan = document.createElement('span');
			titleSpan.textContent = title;
			const closeX = document.createElement('button');
			closeX.type = 'button';
			closeX.className = 'vo-portal-btn';
			closeX.textContent = 'X';
			closeX.addEventListener('click', () => finish({ canceled: true, filePaths: [] }));
			titlebar.append(titleSpan, closeX);
			frame.append(titlebar, shell);
			backdrop.appendChild(frame);
			document.body.appendChild(backdrop);
		}

		void navigate(currentDir).then(() => {
			if (isSave && nameInput) {
				nameInput.focus();
				nameInput.select();
			}
		});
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

	ensurePortalStyles();
	const isDark = detectPageDarkTheme();

	return new Promise<PortalMessageBoxResult>(resolve => {
		let settled = false;
		let checkboxEl: HTMLInputElement | null = null;
		let desktopWin: DesktopWindow | null = null;
		let backdrop: HTMLElement | null = null;

		const finish = (response: number) => {
			if (settled) return;
			settled = true;
			document.removeEventListener('keydown', onKeyDown, true);
			const checked = checkboxEl ? checkboxEl.checked : Boolean(options.checkboxChecked);
			if (desktopWin) {
				const win = desktopWin;
				desktopWin = null;
				win.close();
			}
			if (backdrop) {
				backdrop.remove();
				backdrop = null;
			}
			resolve({ response, checkboxChecked: checked });
		};

		const shell = document.createElement('div');
		shell.className = `vo-portal-shell${isDark ? '' : ' vo-portal-light'}`;

		const body = document.createElement('div');
		body.className = 'vo-portal-msg-body';

		const type = options.type ?? 'info';
		if (type !== 'none') {
			const badge = document.createElement('div');
			badge.className = `vo-portal-msg-badge ${type}`;
			badge.textContent = type === 'error' ? '!' : type === 'warning' ? '!' : type === 'question' ? '?' : 'i';
			body.appendChild(badge);
		}

		const textWrap = document.createElement('div');
		textWrap.className = 'vo-portal-msg-text';

		const primary = document.createElement('div');
		primary.className = 'vo-portal-msg-primary';
		primary.textContent = options.message || '';
		textWrap.appendChild(primary);

		if (options.detail) {
			const detail = document.createElement('div');
			detail.className = 'vo-portal-msg-detail';
			detail.textContent = options.detail;
			textWrap.appendChild(detail);
		}

		if (options.checkboxLabel) {
			const label = document.createElement('label');
			label.className = 'vo-portal-msg-checkbox';
			checkboxEl = document.createElement('input');
			checkboxEl.type = 'checkbox';
			checkboxEl.checked = Boolean(options.checkboxChecked);
			label.append(checkboxEl, document.createTextNode(options.checkboxLabel));
			textWrap.appendChild(label);
		}

		body.appendChild(textWrap);
		shell.appendChild(body);

		const actions = document.createElement('div');
		actions.className = 'vo-portal-msg-actions';
		let defaultBtn: HTMLButtonElement | null = null;
		buttons.forEach((label, idx) => {
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = `vo-portal-btn${idx === defaultId ? ' primary' : ''}`;
			btn.textContent = label.replace(/&/g, '');
			btn.addEventListener('click', () => finish(idx));
			actions.appendChild(btn);
			if (idx === defaultId) defaultBtn = btn;
		});
		shell.appendChild(actions);

		const onKeyDown = (ev: KeyboardEvent) => {
			if (ev.key === 'Escape') {
				ev.preventDefault();
				ev.stopPropagation();
				finish(cancelId);
			} else if (ev.key === 'Enter') {
				ev.preventDefault();
				ev.stopPropagation();
				finish(defaultId);
			}
		};
		document.addEventListener('keydown', onKeyDown, true);

		const title = options.title || (type === 'error' ? 'Error' : 'Message');
		if (registeredDesktopApi) {
			desktopWin = registeredDesktopApi.openWindow({
				title,
				appId: 'xdg-desktop-portal-dialog',
				width: 440,
				height: options.detail ? 220 : 170,
				minWidth: 340,
				minHeight: 150,
				position: 'center',
				resizable: false,
				beforeClose: () => {
					if (!settled) {
						desktopWin = null;
						finish(cancelId);
					}
					return true;
				},
				render: win => {
					win.content.style.display = 'flex';
					win.content.style.flexDirection = 'column';
					win.content.appendChild(shell);
				},
			});
			desktopWin.setModal(true);
			desktopWin.focus();
		} else {
			backdrop = document.createElement('div');
			backdrop.className = 'vo-portal-backdrop';
			const frame = document.createElement('div');
			frame.className = `vo-portal-msg-frame${isDark ? '' : ' vo-portal-light'}`;
			const titlebar = document.createElement('div');
			titlebar.className = 'vo-portal-modal-titlebar';
			titlebar.textContent = title;
			frame.append(titlebar, shell);
			backdrop.appendChild(frame);
			document.body.appendChild(backdrop);
		}
		(defaultBtn as HTMLButtonElement | null)?.focus();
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
			filters.push({
				name: item.description || extensions.map(e => `.${e}`).join(', ') || mimeTypes.join(', '),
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
			if (!fileInput || fileInput.disabled) return;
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
				if (this.type === 'file') {
					if (!this.disabled) {
						void openPortalForFileInput(targetWindow, this);
					}
					return;
				}
				return origClick.apply(this);
			};

			const origShowPicker = proto.showPicker;
			proto.showPicker = function (this: HTMLInputElement) {
				if (this.type === 'file') {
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

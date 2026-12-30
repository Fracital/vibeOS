import { nativeKernelFeaturesWanted } from './nativeKernelFeatures';
import { defaultNativePortSelected, nativePortSelected } from '../vgtk/platform/nativeDefaults';
import { forwardGlobalNativeSelectors } from './nativeSessionSelectors';
// The vibeOS native session (docs/VIBEOS_NATIVE_SESSION.md): one hidden
// frame runs the session runtime (wasm/xfce/vibeos-session-wasm, staged as
// /native/session/): one broadwayd, one D-Bus session bus, one xfconfd,
// xfce4-notifyd and one process kernel with a shared file system. vibeOS is
// its window manager (?wm=1, src/dom/gtkWm.ts): every GTK toplevel of every
// program is a vibeOS window carrying the identity of the program that owns
// it. The frame is created by the first native launch, reused by every later
// one, and torn down only when the session dies. The session runs on the
// vibeOS kernel (src/dom/nativeHost.ts, docs/UNIFIED_KERNEL.md): one file
// system, one pid space, dsh as the shell, and a native program typed in dsh
// starts here too.
import type { DesktopAPI } from './types';
import type { SessionPortFactory, SessionPortHost } from '../vgtk/platform/sessionContract';
import { BroadwayRootBacking } from './broadwayRootBacking';
// the bridge to the vibeOS kernel (src/dom/nativeHost.ts), loaded with the
// first session; a static import would keep both modules in builds whose
// menus never start a session
let nativeHost: typeof import('./nativeHost') | null = null;
declare const __VIBEOS_NATIVE__: boolean | undefined;
declare const __VIBEOS_EMBED__: boolean | undefined;
import { setGtkWmIdentity } from './gtkWm';
import type { GtkWmIdentity, GtkWmOwner } from './gtkWm';
import { applicationEntries, nativeDataDirs } from './appRegistry';
import { resolveWindowApplication } from './windowIdentity';
import { xfconf } from './xfconf';
import { watchNativeXsettings } from './nativeXsettings';
import {
	nativeAppfinderIcon,
	nativeGtkIcon,
	nativeMousepadIcon,
	nativeNotifydIcon,
	nativeSettingsIcon,
	nativeTerminalIcon,
	nativeThunarIcon,
} from './nativeGtk';

// the folder the session is served from. The build copies /native/session/
// to /native/v/<hash of its bytes>/, served immutable, and names it in
// /native/session.json (tooling/version-native.mjs), so a repeat visit
// revalidates none of the session's files. A live binding: nativeHost.ts and
// nativeApplications.ts read it when they fetch.
const fixedBase = '/native/session/';
export let nativeSessionBase = fixedBase;
const versionedBase = /^\/native\/v\/[0-9a-f]{16}\/$/;
// The protected build stamps the versioned base into the page's head as an
// application/json script (tooling/version-native.mjs, src/pages/index.astro).
// Read it synchronously at module load, so every fetch here and in
// nativeApplications.ts uses the immutable /native/v/<hash>/ URL and no
// /native/session.json round trip gates the session start. The dev build
// leaves the fixed /native/session/ pointer in place, and lookUpBase then
// falls back to the fetch for backwards compatibility.
const inlinePointerBase = ((): string | null => {
	if (typeof document === 'undefined') return null;
	const element = document.getElementById('vibeos-native-pointer');
	if (!element) return null;
	try {
		const parsed = JSON.parse(element.textContent ?? '') as { base?: unknown };
		return typeof parsed.base === 'string' && versionedBase.test(parsed.base) ? parsed.base : null;
	} catch {
		return null;
	}
})();
if (inlinePointerBase) nativeSessionBase = inlinePointerBase;

// Optional early-fetch registry populated by an inline head script
// (window.__vibeosEarlyFetch) so rootfs-light and manifest requests start
// before the main bundle parses, with zero double-fetch.
interface EarlyFetchBag {
	base?: string;
	manifest?: Promise<Response>;
	rootfsDataGz?: Promise<Response>;
	rootfsData?: Promise<Response>;
	data?: Promise<Response>;
	rootfsJson?: Promise<Response>;
	json?: Promise<Response>;
	[key: string]: unknown;
}
interface RootfsCacheShare {
	url: string;
	bytes: Promise<Uint8Array>;
	index?: Promise<unknown>;
}
declare global {
	interface Window {
		__vibeosEarlyFetch?: EarlyFetchBag | Map<string, Promise<Response>> | null;
	}
}

const isResponsePromise = (value: unknown): value is Promise<Response> =>
	typeof value === 'object' && value !== null && typeof (value as PromiseLike<unknown>).then === 'function';

const takeEarlyFetch = (url: string): Promise<Response> | null => {
	if (typeof window === 'undefined') return null;
	const bag = window.__vibeosEarlyFetch;
	if (!bag) return null;
	const absolute = new URL(url, location.href).href;
	const pathname = new URL(url, location.href).pathname;
	const file = pathname.slice(pathname.lastIndexOf('/') + 1);
	if (bag instanceof Map) {
		for (const key of [absolute, url, pathname, file]) {
			const hit = bag.get(key);
			if (isResponsePromise(hit)) {
				bag.delete(key);
				return hit;
			}
		}
		return null;
	}
	for (const key of [absolute, url, pathname, file]) {
		const hit = bag[key];
		if (isResponsePromise(hit)) {
			delete bag[key];
			return hit;
		}
	}
	const baseMatches = !bag.base || pathname.startsWith(bag.base);
	if (!baseMatches) return null;
	const aliases: Record<string, readonly (keyof EarlyFetchBag)[]> = {
		'manifest.json': ['manifest'],
		'rootfs-light.data.gz': ['rootfsDataGz', 'rootfsData', 'data'],
		'rootfs-light.data': ['rootfsData', 'data'],
		'rootfs-light.json': ['rootfsJson', 'json'],
	};
	for (const key of aliases[file] ?? []) {
		const hit = bag[key];
		if (isResponsePromise(hit)) {
			delete bag[key];
			return hit;
		}
	}
	return null;
};

// Persistent IndexedDB cache for decompressed rootfs-light bytes (and parsed
// JSON index when pre-fetched), keyed by immutable versioned URL
// (/native/v/<hash>/rootfs-light.data). Repeat visits skip both the 5.7 MB
// network transfer and gzip decompression; cold-boot writes are deferred until
// after the shell paints so disk IO never contends with first paint.
const rootfsCacheDb = 'vibeos-rootfs-cache';
const rootfsCacheStore = 'entries';
interface RootfsCacheEntry {
	url: string;
	bytes: ArrayBuffer;
	index?: unknown;
}
const openRootfsCache = (): Promise<IDBDatabase | null> =>
	new Promise((resolve) => {
		if (typeof indexedDB === 'undefined') {
			resolve(null);
			return;
		}
		try {
			const req = indexedDB.open(rootfsCacheDb, 1);
			req.onupgradeneeded = () => {
				const db = req.result;
				if (!db.objectStoreNames.contains(rootfsCacheStore)) {
					db.createObjectStore(rootfsCacheStore, { keyPath: 'url' });
				}
			};
			req.onsuccess = () => resolve(req.result);
			req.onerror = () => resolve(null);
		} catch {
			resolve(null);
		}
	});

const readRootfsCache = async (url: string): Promise<RootfsCacheEntry | null> => {
	const db = await openRootfsCache();
	if (!db) return null;
	try {
		return await new Promise<RootfsCacheEntry | null>((resolve) => {
			try {
				const tx = db.transaction(rootfsCacheStore, 'readonly');
				const req = tx.objectStore(rootfsCacheStore).get(url);
				req.onsuccess = () => {
					const val = req.result as RootfsCacheEntry | undefined;
					resolve(val && val.bytes instanceof ArrayBuffer && val.bytes.byteLength > 0 ? val : null);
				};
				req.onerror = () => resolve(null);
			} catch {
				resolve(null);
			}
		});
	} finally {
		db.close();
	}
};

const rootfsCacheKeyStorageKey = 'vibeos.rootfsCacheKey';

const setRootfsCacheKey = (base: string): void => {
	try {
		localStorage.setItem(rootfsCacheKeyStorageKey, base);
	} catch {
		// Safari Private Mode or sandboxed iframes can throw on localStorage access.
	}
};

const clearRootfsCacheKey = (expectedBase?: string): void => {
	try {
		if (!expectedBase || localStorage.getItem(rootfsCacheKeyStorageKey) === expectedBase) {
			localStorage.removeItem(rootfsCacheKeyStorageKey);
		}
	} catch {
		// Ignore localStorage errors.
	}
};

const writeRootfsCache = async (entry: RootfsCacheEntry, base?: string): Promise<void> => {
	const db = await openRootfsCache();
	if (!db) {
		clearRootfsCacheKey(base);
		return;
	}
	try {
		const stored = await new Promise<boolean>((resolve) => {
			try {
				const tx = db.transaction(rootfsCacheStore, 'readwrite');
				const store = tx.objectStore(rootfsCacheStore);
				// Keep only the current versioned rootfs so old deploys do not accumulate.
				store.clear();
				store.put(entry);
				tx.oncomplete = () => resolve(true);
				tx.onerror = () => resolve(false);
				tx.onabort = () => resolve(false);
			} catch {
				resolve(false);
			}
		});
		if (stored && base) setRootfsCacheKey(base);
		else clearRootfsCacheKey(base);
	} finally {
		db.close();
	}
};

const gunzipBuffer = async (buffer: ArrayBuffer): Promise<ArrayBuffer> => {
	const head = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
	if (head[0] !== 0x1f || head[1] !== 0x8b) return buffer;
	const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
	return new Response(stream).arrayBuffer();
};

const primedRootfs = new Set<string>();
const primeRootfsLight = (base: string): void => {
	if (typeof window === 'undefined') return;
	const query = new URLSearchParams(location.search);
	if (query.get('rootfs') === 'full' || query.get('kernel') === 'worker') return;
	const dataUrl = new URL(base + 'rootfs-light.data', location.href).href;
	if (primedRootfs.has(dataUrl)) return;
	primedRootfs.add(dataUrl);
	const existing = window.vibeosNativeRootfs as RootfsCacheShare | null | undefined;
	const earlyBytes = existing && existing.url === dataUrl ? existing.bytes : null;
	const persistable = versionedBase.test(base);
	let pendingIndex: Promise<unknown> | undefined = existing && existing.url === dataUrl ? existing.index : undefined;
	if (!pendingIndex) {
		const earlyJson = takeEarlyFetch(base + 'rootfs-light.json');
		if (earlyJson) {
			pendingIndex = earlyJson
				.then((r) => (r.ok ? r.json() : undefined))
				.catch(() => undefined);
		}
	}
	const bytes = (async (): Promise<Uint8Array> => {
		if (persistable) {
			const cached = await readRootfsCache(dataUrl);
			if (cached) {
				setRootfsCacheKey(base);
				if (cached.index !== undefined && !pendingIndex) {
					pendingIndex = Promise.resolve(cached.index);
				}
				return new Uint8Array(cached.bytes);
			}
			clearRootfsCacheKey(base);
		}
		let result: Uint8Array | null = null;
		if (earlyBytes) {
			try {
				result = await earlyBytes;
			} catch {
				result = null;
			}
		}
		if (!result) {
			let buffer: ArrayBuffer | null = null;
			if (typeof DecompressionStream === 'function') {
				try {
					const gzUrl = base + 'rootfs-light.data.gz';
					const response = await (takeEarlyFetch(gzUrl) ?? fetch(gzUrl));
					if (!response.ok) throw new Error(`HTTP ${response.status}`);
					buffer = await gunzipBuffer(await response.arrayBuffer());
				} catch {
					buffer = null;
				}
			}
			if (!buffer) {
				const rawUrl = base + 'rootfs-light.data';
				const response = await (takeEarlyFetch(rawUrl) ?? fetch(rawUrl));
				if (!response.ok) throw new Error(`rootfs-light.data: HTTP ${response.status}`);
				buffer = await response.arrayBuffer();
			}
			result = new Uint8Array(buffer);
		}
		if (persistable) {
			const toStore =
				result.buffer instanceof ArrayBuffer && result.byteOffset === 0 && result.byteLength === result.buffer.byteLength
					? result.buffer
					: result.slice().buffer;
			const indexPromise = pendingIndex;
			// Defer IndexedDB persistence until after the shell paints so disk
			// writes never contend with the first frame on a cold boot.
			void afterShellStart().then(async () => {
				const index = indexPromise ? await indexPromise.catch(() => undefined) : undefined;
				await writeRootfsCache({ url: dataUrl, bytes: toStore, ...(index !== undefined ? { index } : {}) }, base);
			});
		}
		return result;
	})();
	bytes.catch(() => {
		primedRootfs.delete(dataUrl);
		const cur = window.vibeosNativeRootfs as RootfsCacheShare | null | undefined;
		if (cur?.url === dataUrl) window.vibeosNativeRootfs = null;
	});
	const share: RootfsCacheShare = { url: dataUrl, bytes, ...(pendingIndex ? { index: pendingIndex } : {}) };
	window.vibeosNativeRootfs = share;
};

let baseLookup: Promise<void> | null = null;
const lookUpBase = (): Promise<void> =>
	(baseLookup ??= (async () => {
		if (inlinePointerBase) return;
		try {
			const response = await fetch('/native/session.json', { cache: 'no-cache' });
			// a build without the copy (dev, lite) answers with the page itself
			if (!response.ok || !(response.headers.get('content-type') ?? '').includes('json')) return;
			const { base } = (await response.json()) as { base?: unknown };
			if (typeof base === 'string' && versionedBase.test(base)) nativeSessionBase = base;
		} catch {
			// the fixed folder serves the same files
		}
	})());
if (typeof __VIBEOS_NATIVE__ !== 'undefined' && __VIBEOS_NATIVE__) {
	void lookUpBase().then(() => primeRootfsLight(nativeSessionBase));
}
const sessionRuntime = 'session';
const sessionEntry = 'index.html';
const sessionDocs = 'docs/VIBEOS_SESSION.md';
const isolationMessage = 'The native session needs a cross-origin isolated page (COOP same-origin, COEP).';
const pollMs = 500;

// what vibeos-session.mjs puts on the frame's window (docs/VIBEOS_SESSION.md)
export interface SessionProcess {
	pid: number;
	ppid: number;
	pgid: number;
	sid: number;
	name: string;
	program?: string;
	desktopId?: string;
	argv: string[];
	display: boolean;
	runtime: 'js' | 'wasm';
	// a process of the vibeOS kernel (dsh in a native terminal, ...)
	host: boolean;
}

export interface SessionExit {
	pid: number;
	name: string;
	code: number;
	signal: number;
}

export interface GuestTermios {
	iflag: number;
	oflag: number;
	cflag: number;
	lflag: number;
	line: number;
	cc: Uint8Array;
	ispeed: number;
	ospeed: number;
}
export interface GuestWinsize {
	rows: number;
	columns: number;
	pixelWidth: number;
	pixelHeight: number;
}
export interface GuestSpawnOptions {
	executable?: string;
	cwd?: string;
	env?: Record<string, string>;
	callerPid?: number;
	signal?: AbortSignal;
}
export interface GuestPtyOptions extends GuestSpawnOptions, GuestWinsize {
	termios?: GuestTermios;
}
export interface GuestPtyHandlers {
	onData(bytes: Uint8Array): void | Promise<void>;
	onExit(status: number): void;
	onEnd(): void;
	onWritable(): void;
}
export interface GuestPty {
	pid: number;
	write(bytes: Uint8Array): Promise<number>;
	resize(rows: number, columns: number, pixelWidth: number, pixelHeight: number): Promise<void>;
	tcgetattr(): Promise<GuestTermios>;
	tcsetattr(value: GuestTermios, when?: 'now' | 'drain' | 'flush'): Promise<void>;
	getWinsize(): Promise<GuestWinsize>;
	getEraseChar(): Promise<number>;
	setReadEnabled(enabled: boolean): Promise<void>;
	signal(signum: number): Promise<void>;
	wait(): Promise<number>;
	close(): Promise<void>;
}
export interface GuestMergedPipe {
	waitWritable(): Promise<boolean>;
	pid: number;
	read(max?: number): Promise<Uint8Array | null>;
	write(bytes: Uint8Array): Promise<number>;
	closeInput(): Promise<void>;
	closeOutput(): Promise<void>;
	wait(): Promise<number>;
	signal(signum: number): Promise<void>;
	close(): Promise<void>;
}

export interface GuestStream extends GuestMergedPipe {
	readError(max?: number): Promise<Uint8Array | null>;
}
export interface VibeosSessionApi {
	ready: Promise<VibeosSessionApi>;
	pty: { spawn(argv: readonly string[], options: GuestPtyOptions, handlers: GuestPtyHandlers): Promise<GuestPty> };
	spawnMerged(argv: readonly string[], options?: GuestSpawnOptions): Promise<GuestMergedPipe>;
	spawnStream(argv: readonly string[], options?: GuestSpawnOptions & {fixedPid?:number;leasedDevice?:unknown}): Promise<GuestStream>;
	// pid: the pid to give the process (the pid of its record in the vibeOS
	// kernel); ppid: the parent it reports; nativeOnly: refuse vibeOS commands
	spawn(
		argv: string[],
		options?: {
			cwd?: string;
			env?: Record<string, string>;
			onOutput?: (fd: number, line: string) => void;
			pid?: number;
			ppid?: number;
			nativeOnly?: boolean;
			desktopId?: string;
			// a terminal for stdin, stdout and stderr: ROWS x COLS, its output to onData
			tty?: { rows: number; cols: number; onData: (bytes: Uint8Array) => void };
			// pipes for stdout and stderr (isatty () is 0), their bytes to pipe
			pipe?: (fd: number, bytes: Uint8Array) => void;
		}
	): { pid: number };
	windowIcon(theme:string,name:string):Promise<Uint8Array|null>;
	spawnCapture(argv: string[], options?: {cwd?: string; env?: Record<string,string>; signal?: AbortSignal}): Promise<{stdout:Uint8Array;stderr:Uint8Array;status:number}>;
	fs(op:string,path:string,data?:unknown):Promise<unknown>;
	procAvailable(path: string, field?: string | null, caller?: number): boolean | Promise<boolean>;
	readProc(op: string, path: string, caller?: number): unknown;
	programKind(argv0: string): 'native' | 'host' | null;
	processes(): SessionProcess[];
	registerPageProcess(spec: { argv: string[]; runtime: 'js' | 'wasm'; path?: string; ppid?: number }, callbacks?: {
		onSignal?(signal: number): void;
		onExit?(code: number, signal: number): void;
	}): Promise<number>;
	unregisterPageProcess(pid: number, code?: number, signal?: number): Promise<boolean>;
	kill(pid: number, signal?: number | string): number;
	killAcknowledged(pid:number,signal:number):Promise<number>;
	setPriority(pid:number,nice:number,caller?:number,which?:number):Promise<number>;
	getPriority(pid:number,caller?:number,which?:number):Promise<number>;
	onExit(cb: (exit: SessionExit) => void): () => void;
	// runs xfconf-query ARGS to its end
	xfconfQuery(args: string[]): Promise<{ code: number; stdout: string; stderr: string }>;
	services: { bus?: unknown; xfconfd?: number; notifyd?: number; nativePorts?: {id:string}[] };
	launchNative?(argv: string[], environment?:Record<string,string>): Promise<boolean>;
	replacesNative?(argv0: string): boolean;
	disposeNative?(): Promise<void>;
}

interface SessionKernel {
	procs?: Map<number, { worker?: Worker | null }>;
}

interface SessionFrame extends Window {
	vibeosSession?: VibeosSessionApi & { kernel?: SessionKernel | null };
	vibeosGtkLog?: string[];
	vibeosClients?: Map<string, { worker: Worker; retry?: number }>;
}

// a program of the session as the vibeOS menu starts it, and the identity of
// its windows
export interface NativeSessionApp {
	// the menu label
	title: string;
	genericName: string;
	argv: string[];
	identity: GtkWmIdentity;
}

// pure, so builds without the session drop this module (src/dom/variant.ts)
/* @__NO_SIDE_EFFECTS__ */
const identity = (appId: string, title: string, icon: string): GtkWmIdentity => ({ appId, title, icon });

// the vibeOS identity of each session program's windows, by program name
// (the kernel's process name: the program a descriptor in /usr/bin names, so
// xfrun4 is xfce4-appfinder). GTK replaces the title and icon with its own
// once the program publishes them.
const programIdentities: Record<string, GtkWmIdentity> = {
	thunar: identity('native-thunar', 'Thunar', nativeThunarIcon),
	mousepad: identity('native-mousepad', 'Mousepad', nativeMousepadIcon),
	'xfce4-terminal': identity('native-terminal', 'Terminal', nativeTerminalIcon),
	'xfce4-appfinder': identity('native-appfinder', 'Application Finder', nativeAppfinderIcon),
	'xfce4-settings-manager': identity('native-xfce-settings', 'Settings', nativeSettingsIcon),
	'xfce4-appearance-settings': identity(
		'native-xfce-appearance',
		'Appearance',
		'apps/16/preferences-desktop-theme.png'
	),
	'xfce4-mime-settings': identity(
		'native-xfce-mime-settings',
		'Default Applications',
		'categories/16/preferences-system.png'
	),
	'xfce4-mime-helper': identity(
		'native-xfce-mime-helper',
		'Default Applications',
		'categories/16/preferences-system.png'
	),
	'xfce4-settings-editor': identity(
		'native-xfce-settings-editor',
		'Settings Editor',
		'categories/16/preferences-system.png'
	),
	'xfwm4-settings': identity('native-xfwm4-settings', 'Window Manager', 'apps/16/preferences-system-windows.png'),
	'xfwm4-tweaks-settings': identity(
		'native-xfwm4-tweaks-settings',
		'Window Manager Tweaks',
		'apps/16/preferences-system-windows.png'
	),
	'xfwm4-workspace-settings': identity(
		'native-xfwm4-workspace-settings',
		'Workspaces',
		'categories/16/preferences-desktop.png'
	),
	'xfce4-notifyd-config': identity('native-notifyd', 'Notifications', nativeNotifydIcon),
	'xfce4-notifyd': identity('native-notifyd-daemon', 'Notification Daemon', nativeNotifydIcon),
	'xfce4-about': identity('native-xfce-about', 'About Xfce', 'apps/16/help-browser.png'),
	'xfce4-panel': identity('native-xfce-panel', 'Xfce Panel', 'categories/16/preferences-system.png'),
	xfdesktop: identity('native-xfdesktop', 'Desktop', 'apps/16/preferences-desktop-wallpaper.png'),
	'xfce4-session': identity('native-xfce-session', 'Xfce Session', 'actions/16/system-log-out.png'),
	'xfce4-session-logout': identity('native-xfce-session-logout', 'Log Out', 'actions/16/system-log-out.png'),
	'gtk-client': identity('native-gtk-client', 'GTK demo window', nativeGtkIcon),
};

// The same registered program icon is used by Broadway and page-native
// windows when no desktop entry/explicit GtkIconTheme icon resolves.
export const nativeProgramIcon = (program:string):string|undefined =>
	programIdentities[program.slice(program.lastIndexOf('/')+1)]?.icon;

export const nativeSessionApps = {
	thunar: {
		title: 'Thunar',
		genericName: 'Upstream Thunar file manager in the vibeOS session',
		argv: ['thunar'],
		identity: programIdentities.thunar,
	},
	mousepad: {
		title: 'Mousepad',
		genericName: 'Upstream Mousepad text editor in the vibeOS session',
		argv: ['mousepad'],
		identity: programIdentities.mousepad,
	},
	terminal: {
		title: 'Terminal',
		genericName: 'Upstream xfce4-terminal running dsh in the vibeOS session',
		argv: ['xfce4-terminal'],
		identity: programIdentities['xfce4-terminal'],
	},
	appfinder: {
		title: 'Application Finder',
		genericName: 'Upstream xfce4-appfinder in the vibeOS session',
		argv: ['xfce4-appfinder'],
		identity: programIdentities['xfce4-appfinder'],
	},
	settings: {
		title: 'Xfce Settings',
		genericName: 'Upstream xfce4-settings-manager in the vibeOS session',
		argv: ['xfce4-settings-manager'],
		identity: programIdentities['xfce4-settings-manager'],
	},
	notifications: {
		title: 'Notifications',
		genericName: 'Upstream xfce4-notifyd-config in the vibeOS session',
		argv: ['xfce4-notifyd-config'],
		identity: programIdentities['xfce4-notifyd-config'],
	},
	testNotification: {
		title: 'Test Notification',
		genericName: 'notify-send through the session bus to xfce4-notifyd',
		argv: [
			'notify-send',
			'--icon=dialog-information',
			'Hello from vibeOS',
			'This notification was sent by notify-send over D-Bus and drawn by xfce4-notifyd.',
		],
		identity: programIdentities['xfce4-notifyd'],
	},
} satisfies Record<string, NativeSessionApp>;

interface RunningSession {
	iframe: HTMLIFrameElement;
	hostBacked?: boolean;
	ready: Promise<VibeosSessionApi>;
	timer: number;
	dead: boolean;
	unmirror?: () => void;
	// ends the native xsettings monitor (nativeXsettings.ts)
	stopXsettings: () => void;
	// the page's xfconf-query processes run (afterShellStart)
	helpers?: boolean;
	// page-side handle to the SessionPortHost returned by prepareSessionPorts
	// (sessionPage.ts). Calling .dispose() runs the cleanups chain that
	// clears installNativeSessionDispatch's module-level nativeDispatch and
	// detaches the port worker. The iframe keeps its own reference (through
	// vibeosSession.disposeNative), but a renderer crash (OPFS failure) can
	// leave the iframe's window inaccessible, in which case the page-side
	// handle is the only way to run the cleanups: teardown hits it first,
	// so the next session's attachSessionActions does not throw "Native
	// session dispatch is already installed".
	portHost?: { dispose(): Promise<void> } | null;
}

let current: RunningSession | null = null;
let nativeDesktop: DesktopAPI | null = null;

// The pointer is vibeOS's own (the page's cursors), set in the page's xfconf
// store. The session's xfconfd gets the same values, so a program that reads
// xfconf (fastfetch's Cursor line, xfce4-settings-editor) sees what vibeOS
// shows. One xfconf-query at a time, so the last change is the one that
// stays. Nothing in the session writes these two, so nothing comes back.
//
// The xfwm4 channel, /general/theme included (fastfetch's WM Theme line),
// is xfwmBridge.ts's: it copies native changes into the page's store and
// skips the echoes of its own writes. A second, echo-blind copy of
// /general/theme here made a loop. With /Xfce/SyncThemes on, Appearance
// writes the xfwm4 theme with each GTK theme; the bridge put it in the
// page's store, this mirror wrote it back a process spawn later, after the
// next click had already set a newer one, and the bridge took that stale
// value in again. Three quick clicks cycled /general/theme through the three
// themes every 0.3 s until the page was reloaded.
const mirrored = [
	['xsettings', '/Gtk/CursorThemeName', 'string'],
	['xsettings', '/Gtk/CursorThemeSize', 'int'],
] as const;
// Mirror only when a wasm xfconf-query is still reachable in this boot
// (the session's earlyModules keep it when native-xfconf-query=0). Every
// id in defaultNativePorts is a JS port by default on train-6, so the
// mirror becomes a no-op on the all-JS default.
const xfconfMirrorNeeded = (): boolean => {
	const params = new URLSearchParams(location.search);
	return params.get('native-xfconf-query') === '0' || params.get('native-all') === '0';
};
const mirrorXfconf = (session: VibeosSessionApi): (() => void) => {
	let chain = Promise.resolve();
	const set = (channel: string, path: string, type: string, value: unknown): void => {
		const argv = ['xfconf-query', '-c', channel, '-p', path, '-n', '-t', type, '-s', String(value)];
		chain = chain.then(
			() =>
				new Promise<void>((resolve) => {
					let pid = 0;
					const stop = session.onExit((exit) => {
						if (exit.pid !== pid) return;
						stop();
						resolve();
					});
					try {
						pid = session.spawn(argv, { nativeOnly: true }).pid;
					} catch (error) {
						console.warn('vibeOS session: ' + argv.join(' ') + ' did not start', error);
						stop();
						resolve();
					}
				})
		);
	};
	const current = (channel: string, path: string): unknown =>
		(xfconf.getProperty as (channel: string, path: string) => unknown).call(xfconf, channel, path);
	for (const [channel, path, type] of mirrored) set(channel, path, type, current(channel, path));
	return xfconf.subscribe((change) => {
		const entry = mirrored.find(([channel, path]) => channel === change.channel && path === change.path);
		if (entry) set(entry[0], entry[1], entry[2], change.value);
	});
};

type NativeShellState = 'starting' | 'host' | 'failed' | 'ended';
let shellState: NativeShellState | 'native' | null = null;
const publishShellState = (state: NativeShellState): void => {
	shellState = state;
	window.dispatchEvent(new CustomEvent('vibeos:native-shell-state', { detail: state }));
};
// the takeover (src/dom/desktop.ts maybeTakeOver)
window.addEventListener('vibeos:shell-native', () => {
	if (shellState === 'starting') shellState = 'native';
});

// The page's own xfconf-query processes (mirrorXfconf, the xfwm4 bridge, the
// xsettings monitor: 5 at once, 11 in all, each a Worker with its pthread
// pool and its own copy of the root file system) started with the session
// and ran beside xfdesktop and the panel, the boot's slowest part. None of
// them is needed for the first paint, so while the shell starts they wait
// for the takeover, the shell's end, or shellHelpersMs.
const shellHelpersMs = 10000;
const afterShellStart = (): Promise<void> =>
	shellState !== 'starting'
		? Promise.resolve()
		: new Promise((resolve) => {
				const done = (): void => {
					window.clearTimeout(timer);
					window.removeEventListener('vibeos:shell-native', done);
					window.removeEventListener('vibeos:native-shell-state', done);
					resolve();
				};
				const timer = window.setTimeout(done, shellHelpersMs);
				window.addEventListener('vibeos:shell-native', done);
				// host, failed or ended: nothing left to wait for
				window.addEventListener('vibeos:native-shell-state', done);
			});

interface ShellRun {
	session: VibeosSessionApi;
	pids: Map<number, string>;
	removeExit: () => void;
	ended: boolean;
}
let shellAttempt: Promise<void> | null = null;
let shellRun: ShellRun | null = null;
const stopShell = (run: ShellRun, state: 'failed' | 'ended'): void => {
	if (run.ended) return;
	run.ended = true;
	run.removeExit();
	for (const pid of run.pids.keys()) {
		try {
			run.session.kill(pid, 'SIGKILL');
		} catch {
			// the session may already be gone
		}
	}
	if (shellRun === run) shellRun = null;
	publishShellState(state);
};

const message = (api: DesktopAPI | null, app: { title: string; identity: GtkWmIdentity } | null, text: string) => {
	// a session started from the shell reports there
	if (!api || !app) {
		console.warn('vibeOS session: ' + text);
		return;
	}
	api.openWindow({
		title: app.title,
		appId: app.identity.appId,
		icon: app.identity.icon,
		width: 460,
		height: 140,
		render(win) {
			const paragraph = document.createElement('p');
			paragraph.className = 'vo-native-gtk-message';
			paragraph.textContent = text;
			win.content.append(paragraph);
		},
	});
};

const frameWindow = (iframe: HTMLIFrameElement): SessionFrame | null => {
	try {
		return iframe.contentWindow as SessionFrame | null;
	} catch {
		return null;
	}
};

// the identity of a window from the process that owns it. Its GDK client
// published getpid (), which in the session is the kernel's pid (the
// process runtime's getpid ()); broadway-split.js names that process's
// display client NAME[PID], so a pid that is not a display client of this
// session is not trusted. The program name GDK published is the fallback.
const identify = (iframe: HTMLIFrameElement, owner: GtkWmOwner): GtkWmIdentity | null => {
	const page = frameWindow(iframe);
	let program = '';
	let desktopId: string | undefined;
	const extendedIdentity = nativeKernelFeaturesWanted();
	let pid = 0;
	try {
		const proc = page?.vibeosSession?.processes().find((e) => e.pid === owner.pid);
		if (proc && page?.vibeosClients?.has(`${proc.name}[${proc.pid}]`)) {
			program = extendedIdentity ? proc.program || proc.name : proc.name;
			desktopId = proc.desktopId;
			pid = proc.pid;
		}
	} catch {
		// the session is still starting
	}
	if (!extendedIdentity) {
		if (!program) program = owner.appName || owner.className.toLowerCase();
		if (!program) return null;
		const known = programIdentities[program];
		const base = known ?? identity(`native-${program.replace(/[^a-z0-9._-]+/gi, '-')}`, program, nativeGtkIcon);
		return { ...base, program, ...(pid ? { pid } : {}) };
	}
	// A GDK name is a provisional label, not evidence of an executable.
	const label = program || owner.appName || owner.className;
	if (!label) return null;
	const name = label.slice(label.lastIndexOf('/') + 1);
	const known = programIdentities[name];
	const base = known ?? identity(`native-${name.replace(/[^a-z0-9._-]+/gi, '-')}`, name, nativeGtkIcon);
	const canonical = resolveWindowApplication({desktopId, program: program || undefined}, '', applicationEntries());
	return { ...base, desktopId: canonical.desktopId || undefined, program: program || undefined, ...(pid ? { pid } : {}) };
};

const readManifest = async (signal: AbortSignal): Promise<boolean> => {
	const url = `${nativeSessionBase}manifest.json`;
	const init: RequestInit = versionedBase.test(nativeSessionBase) ? { signal } : { cache: 'no-cache', signal };
	const response = await (takeEarlyFetch(url) ?? fetch(url, init));
	// the SPA fallback answers unknown paths with index.html, so check the type
	if (!response.ok || !(response.headers.get('content-type') ?? '').includes('json')) return false;
	const value: unknown = await response.json().catch(() => null);
	if (typeof value !== 'object' || value == null) return false;
	const manifest = value as { version?: number; runtime?: string; entry?: string };
	return manifest.version === 1 && manifest.runtime === sessionRuntime && manifest.entry === sessionEntry;
};

// ends the session: its windows close (detach), every process worker and
// broadway-split.js client is terminated, the frame goes away
const teardown = (session: RunningSession) => {
	session.dead = true;
	session.unmirror?.();
	session.unmirror = undefined;
	window.clearInterval(session.timer);
	session.stopXsettings();
	const child = frameWindow(session.iframe);
	// Page-side dispose runs independent of the iframe's state. A renderer
	// crash (OPFS failure, out-of-memory) can leave the child window gone
	// by the time we get here; without this call the SessionPortHost's
	// cleanups (and the installNativeSessionDispatch cleanup in particular)
	// never fire, and the next session's attachSessionActions throws
	// "Native session dispatch is already installed" (train 5 live bug,
	// 2026-12-01). The iframe's own dispose call below runs too for the
	// normal path, and the dispose function is idempotent (dead flag).
	const host = session.portHost;
	session.portHost = null;
	if (host) void host.dispose().catch(console.error);
	try {
		if (child) window.vibeosGtkWm?.detach(child);
		void child?.vibeosSession?.disposeNative?.().catch(console.error);
		child?.vibeosSession?.kernel?.procs?.forEach((e) => e.worker?.terminate());
		child?.vibeosClients?.forEach((e) => {
			if (e.retry) child.clearTimeout(e.retry);
			e.worker.terminate();
		});
	} catch {
		// the frame may already be navigating away
	}
	session.iframe.remove();
	if (current === session) {
		current = null;
		readyApi = null;
		if (shellRun) stopShell(shellRun, 'ended');
		shellAttempt = null;
	}
	nativeHost?.nativeSessionEnded();
};

type VibeNativeLaunchResult = { ok: boolean; pid?: number; error?: string };
type VibeNativeHostGlobals = typeof globalThis & {
	__vibeNativeLaunchXfceApp?: (cmd: string, args?: string[], env?: Record<string, string>) => VibeNativeLaunchResult;
	__vibeNativeHasHostApp?: (cmd: string) => boolean;
};

const vibeNativeHost = (): VibeNativeHostGlobals | null => {
	const g = globalThis as VibeNativeHostGlobals;
	return typeof g.__vibeNativeLaunchXfceApp === 'function' ? g : null;
};

// Only genuine host XFCE utilities may be spawned externally through the
// vibeNative host bridge. Built-in desktop apps such as vibeBox always run
// inside the vibeOS desktop window manager and must never escape to a host
// process.
const HOST_XFCE_APPS = new Set([
	'thunar',
	'mousepad',
	'xfce4-terminal',
	'xfce4-taskmanager',
	'xfce4-settings-manager',
	'xfce4-appfinder',
	'xfce4-appearance-settings',
	'xfce4-mime-settings',
	'xfce4-mime-helper',
	'xfce4-settings-editor',
	'xfwm4-settings',
	'xfwm4-tweaks-settings',
	'xfwm4-workspace-settings',
	'xfce4-notifyd-config',
	'xfce4-about',
	'xfce4-screenshooter',
	'xfce4-session-settings',
	'xfce4-keyboard-settings',
	'xfce4-mouse-settings',
	'xfce4-display-settings',
	'xfce4-power-manager-settings',
	'xfce4-session-logout',
	'notify-send',
	'xfrun4',
]);

const commandBasename = (argv0: string): string => argv0.slice(argv0.lastIndexOf('/') + 1);

const isVibeBoxCommand = (argv0: string): boolean => {
	const name = commandBasename(argv0).toLowerCase();
	return name === 'vibebox' || name === 'vibeos-emulator' || name === 'virtualbox';
};

const isAllowedHostXfceApp = (host: VibeNativeHostGlobals, argv0: string): boolean => {
	const name = commandBasename(argv0);
	if (!name || isVibeBoxCommand(name)) return false;
	return HOST_XFCE_APPS.has(name) && Boolean(host.__vibeNativeHasHostApp?.(argv0));
};

const extractVibeBoxProfileArg = (args: string[]): string | undefined => {
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (!arg) continue;
		if (arg === '--vm' && args[i + 1]) return args[i + 1];
		if (arg.startsWith('--vm=')) return arg.slice(5) || undefined;
		if (arg === 'gui' || arg === 'run' || arg.startsWith('-')) continue;
		return arg;
	}
	return undefined;
};

const createHostNativeSession = (host: VibeNativeHostGlobals): VibeosSessionApi => {
	let nextPid = 10000;
	const procs = new Map<number, SessionProcess>();
	const exitListeners = new Set<(exit: SessionExit) => void>();
	const recordProc = (pid: number, argv: string[], runtime: 'js' | 'wasm', isHost: boolean, ppid = 1): void => {
		const cmd = argv[0] ?? 'app';
		const name = commandBasename(cmd);
		procs.set(pid, { pid, ppid, pgid: pid, sid: 1, name, program: name, argv: [...argv], display: true, runtime, host: isHost });
	};
	const launchIntegratedVibeBox = (argv: string[]): { pid: number } | null => {
		if (!isVibeBoxCommand(argv[0] ?? '') || !nativeDesktop) return null;
		nativeDesktop.openEmulator(extractVibeBoxProfileArg(argv.slice(1)));
		const pid = nextPid++;
		recordProc(pid, argv, 'js', false);
		return { pid };
	};
	const spawnHost = (argv: string[], env?: Record<string, string>): { pid: number } => {
		const integrated = launchIntegratedVibeBox(argv);
		if (integrated) return integrated;
		const cmd = argv[0] ?? '';
		if (!isAllowedHostXfceApp(host, cmd)) {
			throw new Error(`Command is not a host XFCE app: ${cmd}`);
		}
		const res = host.__vibeNativeLaunchXfceApp!(cmd, argv.slice(1), env);
		if (!res || !res.ok) {
			throw new Error(res?.error || `Failed to launch native host app: ${cmd}`);
		}
		const pid = typeof res.pid === 'number' && res.pid > 0 ? res.pid : nextPid++;
		recordProc(pid, argv, 'js', true);
		return { pid };
	};
	const unsupported = (op: string) => Promise.reject(new Error(`vibeNative host session does not support ${op}`));
	const api: VibeosSessionApi = {
		ready: Promise.resolve(null as never),
		pty: { spawn: () => unsupported('pty.spawn') },
		spawnMerged: () => unsupported('spawnMerged'),
		spawnStream: () => unsupported('spawnStream'),
		spawn: (argv, options) => spawnHost(argv, options?.env),
		windowIcon: async () => null,
		spawnCapture: async () => ({ stdout: new Uint8Array(0), stderr: new Uint8Array(0), status: 0 }),
		fs: async () => null,
		procAvailable: () => false,
		readProc: () => null,
		programKind: (argv0) => (isAllowedHostXfceApp(host, argv0) ? 'native' : null),
		processes: () => [...procs.values()],
		registerPageProcess: async (spec) => {
			const pid = nextPid++;
			recordProc(pid, spec.argv, spec.runtime, false, spec.ppid ?? 1);
			return pid;
		},
		unregisterPageProcess: async (pid) => procs.delete(pid),
		kill: (pid) => (procs.delete(pid) ? 0 : -1),
		killAcknowledged: async (pid) => (procs.delete(pid) ? 0 : -1),
		setPriority: async () => 0,
		getPriority: async () => 0,
		onExit: (cb) => {
			exitListeners.add(cb);
			return () => exitListeners.delete(cb);
		},
		xfconfQuery: async () => ({ code: 0, stdout: '', stderr: '' }),
		services: { nativePorts: [{ id: 'session' }] },
		replacesNative: (argv0) => isAllowedHostXfceApp(host, argv0),
		launchNative: async (argv, env) => {
			if (launchIntegratedVibeBox(argv)) return true;
			const cmd = argv[0] ?? '';
			if (!isAllowedHostXfceApp(host, cmd)) return false;
			const res = host.__vibeNativeLaunchXfceApp!(cmd, argv.slice(1), env);
			if (!res || !res.ok) return false;
			const pid = typeof res.pid === 'number' && res.pid > 0 ? res.pid : nextPid++;
			recordProc(pid, argv, 'js', true);
			return true;
		},
		disposeNative: async () => {
			procs.clear();
			exitListeners.clear();
		},
	};
	api.ready = Promise.resolve(api);
	return api;
};

// the running session, started on the first call. Rejects with a message
// for the user when the session cannot start or died while starting.
const ensureSession = (api: DesktopAPI | null, app: NativeSessionApp | null): Promise<VibeosSessionApi> => {
	if (api) nativeDesktop = api;
	if (current != null && !current.dead && (current.hostBacked || current.iframe.isConnected)) return current.ready;
	const hostBridge = vibeNativeHost();
	const iframe = document.createElement('iframe');
	iframe.className = 'vo-native-gtk-wm-frame vo-native-session-frame';
	iframe.title = 'vibeOS native session';
	// same origin on purpose: SharedArrayBuffer needs a cross-origin isolated
	// frame, and an opaque sandbox origin is never isolated. Same-origin frames
	// inherit COOP/COEP isolation directly without an allow="cross-origin-isolated" attribute.
	iframe.tabIndex = -1;
	iframe.setAttribute('aria-hidden', 'true');
	iframe.dataset.gtkWmApp = 'native-session';
	iframe.dataset.gtkWmTitle = 'vibeOS session';
	iframe.dataset.gtkWmIcon = nativeGtkIcon;
	setGtkWmIdentity(iframe, (owner) => identify(iframe, owner));
	const session: RunningSession = {
		iframe,
		hostBacked: Boolean(hostBridge),
		ready: Promise.resolve(null as never),
		timer: 0,
		dead: false,
		stopXsettings: () => {},
	};
	current = session;
	const controller = new AbortController();
	session.ready = (async () => {
		performance.mark('native-session:start');
		if (!globalThis.crossOriginIsolated) throw new Error(isolationMessage);
		if (hostBridge) {
			let staged = false;
			try {
				await lookUpBase();
				primeRootfsLight(nativeSessionBase);
				staged = await readManifest(controller.signal);
				if (!staged && nativeSessionBase !== fixedBase) {
					nativeSessionBase = fixedBase;
					primeRootfsLight(nativeSessionBase);
					staged = await readManifest(controller.signal);
				}
			} catch (error) {
				console.warn('vibeOS session: manifest check failed', error);
			}
			const ready = createHostNativeSession(hostBridge);
			performance.mark('native-session:ready');
			readyApi = ready;
			session.helpers = true;
			for (const listener of readyListeners) {
				try {
					listener(ready);
				} catch (error) {
					console.warn('vibeOS session: a ready listener failed', error);
				}
			}
			return ready;
		}
		const pageQuery = new URLSearchParams(location.search);
		const wantPorts =
			pageQuery.has('native-all') ||
			[...pageQuery.keys()].some((key) => key.startsWith('native-')) ||
			defaultNativePortSelected(pageQuery);
		// Kick off manifest verification, nativeHost import, and vgtk port
		// module imports in parallel instead of awaiting each sequentially.
		const manifestPromise = (async () => {
			let staged = false;
			try {
				await lookUpBase();
				primeRootfsLight(nativeSessionBase);
				staged = await readManifest(controller.signal);
				// a tab of an earlier deploy names a folder that deploy took
				// along: start from the fixed one
				if (!staged && nativeSessionBase !== fixedBase) {
					nativeSessionBase = fixedBase;
					primeRootfsLight(nativeSessionBase);
					staged = await readManifest(controller.signal);
				}
			} catch (error) {
				console.warn('vibeOS session: manifest check failed', error);
			}
			return staged;
		})();
		// the session page looks for the vibeOS kernel in its parent at once
		// (an inline guard: the lite build must not see this import at all,
		// or the bundler keeps this module for the chunk it would load)
		const hostPromise =
			typeof __VIBEOS_NATIVE__ !== 'undefined' &&
			__VIBEOS_NATIVE__ &&
			!(typeof __VIBEOS_EMBED__ !== 'undefined' && __VIBEOS_EMBED__) &&
			!nativeHost
				? import('./nativeHost').then((mod) => {
						nativeHost = mod;
					})
				: Promise.resolve();
		const portModulesPromise = wantPorts
			? Promise.all([
					import('../vgtk/platform/nativePorts'),
					import('../vgtk/platform/registry'),
					import('../vgtk/platform/sessionPage'),
				])
			: Promise.resolve(null);
		const [staged, , portModules] = await Promise.all([manifestPromise, hostPromise, portModulesPromise]);
		if (!staged)
			throw new Error(
				`Native runtime not built. Build the session as described in ${sessionDocs}, then run npm run dev or npm run build again to stage it.`
			);
		performance.mark('native-session:manifest');
		nativeHost?.installNativeHost();
		// wm=1 tells the session page to attach to window.parent.vibeosGtkWm
		// and start the vibeOS WM path (one xfwm4 kernel process, one
		// broadwayd daemon on the page via broadway-split.js). On train-6
		// defaults every GTK program is a JS port (src/vgtk/platform/
		// nativeDefaults.ts), no wasm GTK client will ever connect to
		// broadwayd, and the page has no need for the WM attach. Gate wm on
		// "any wasm GTK program reachable in this boot": the same URL switches
		// that keep gtk-shell.wasm in the session's earlyModules (train-6
		// gtk-shell/xfconf-query skip commit d835428ff /
		// wasm/xfce/vibeos-session-wasm/www/vibeos-session.mjs). With wm=0 the
		// session skips both the manager attach and the xfwm4 kernel process,
		// and broadwayd.wasm (4.3 MB) is not loaded on the page.
		const gtkWasmProgramIds = ['panel', 'xfdesktop', 'notifyd', 'taskmanager', 'appfinder', 'session', 'settings', 'xfwm4-settings', 'xfdesktop-settings', 'about', 'notifyd-config', 'thunar', 'terminal', 'mousepad'];
		const anyGtkWasm = gtkWasmProgramIds.some(id => !nativePortSelected(pageQuery, id));
		const sessionQuery = new URLSearchParams(anyGtkWasm ? { wm: '1' } : {});
		forwardGlobalNativeSelectors(pageQuery,sessionQuery);
		// Keep the default path independent of the native shell code and worker.
		if (portModules) {
			const [{ enabledNativePorts, nativePortIds }, { forwardPortOptIns }, { prepareSessionPorts }] = portModules;
			for (const key of ['native-all', ...nativePortIds.map(id => 'native-' + id)]) {
				if (pageQuery.has(key)) sessionQuery.set(key, pageQuery.get(key)!);
			}
			if (enabledNativePorts(sessionQuery.toString()).length) {
				forwardPortOptIns(pageQuery,sessionQuery);
				const eagerSearch = '?' + sessionQuery.toString();
				const eagerBase = new URL(nativeSessionBase, location.href).href;
				// Start loading the page registry and spawning native-port-worker.mjs
				// immediately in parallel with iframe load, rootfs mount, and folder-sync.
				let eagerPorts: Promise<SessionPortHost> | null = prepareSessionPorts(eagerSearch, eagerBase, () => nativeDesktop);
				eagerPorts.then(ports => {
					if (session.dead) void ports.dispose().catch(() => {});
					else if (!session.portHost) session.portHost = ports;
				}, () => {});
				(iframe as HTMLIFrameElement & { vibeosNativePortFactory?: SessionPortFactory }).vibeosNativePortFactory =
					async (search, base) => {
						const normSearch = search.startsWith('?') ? search : '?' + search;
						const normBase = new URL(base, location.href).href;
						let portsPromise: Promise<SessionPortHost>;
						if (eagerPorts && normSearch === eagerSearch && normBase === eagerBase) {
							portsPromise = eagerPorts;
							eagerPorts = null;
						} else {
							if (eagerPorts) {
								const stale = eagerPorts;
								eagerPorts = null;
								void stale.then(p => p.dispose()).catch(() => {});
							}
							portsPromise = prepareSessionPorts(search, base, () => nativeDesktop);
						}
						const ports=await portsPromise;
						if(!ports.metadata.some(port=>port.id==='session')){
							session.portHost=ports;
							return ports;
						}
						const root=new BroadwayRootBacking();
						const wrapped: SessionPortHost={
							...ports,
							initialize(value){
								return ports.initialize({...value,captureRootWindow(){
									// The WM reports the actual logical Broadway root size,
									// not the iframe's 1x1 embedding rectangle.
									if(session.dead||!iframe.isConnected)return;
									const screen=window.vibeosGtkWm?.sessions().find(value=>value.appId==='native-session')?.root;
									const scale=xfconf.getProperty('xsettings','/Vibeos/RenderAtScreenResolution')
										? Math.min(2,Math.max(1,Math.round(window.devicePixelRatio||1))) : 1;
									return root.capture(screen?{...screen,scale}:undefined);
								}});
							},
							async dispose(){try{await ports.dispose();}finally{root.dispose();}},
						};
						session.portHost=wrapped;
						return wrapped;
					};
			}
		}
		performance.mark('native-session:iframe');
		let wakeLoad: (() => void) | null = null;
		const onFrameLoad = () => {
			wakeLoad?.();
			wakeLoad = null;
		};
		iframe.addEventListener('load', onFrameLoad, { once: true });
		iframe.src = `${nativeSessionBase}${sessionEntry}?${sessionQuery}`;
		document.body.append(iframe);
		// the page defines window.vibeosSession synchronously in its module
		const started = Date.now();
		let page: SessionFrame | null = frameWindow(iframe);
		while (page?.vibeosSession?.ready == null) {
			if (session.dead || !iframe.isConnected) throw new Error('The native session was closed while it started.');
			if (Date.now() - started > 120000) throw new Error('The native session page did not load.');
			await new Promise<void>((resolve) => {
				const timer = setTimeout(() => {
					wakeLoad = null;
					resolve();
				}, 16);
				wakeLoad = () => {
					clearTimeout(timer);
					resolve();
				};
			});
			page = frameWindow(iframe);
		}
		iframe.removeEventListener('load', onFrameLoad);
		const ready = await page.vibeosSession.ready;
		performance.mark('native-session:ready');
		readyApi = ready;
		void afterShellStart().then(() => {
			if (session.dead || current !== session) return;
			session.helpers = true;
			// mirrorXfconf writes cursor-theme settings into the session's
			// xfconfd via a wasm xfconf-query spawn, so native wasm programs
			// see the page's values. On train-6 defaults every program is a
			// JS port that reads the page's xfconf directly, so there is no
			// reader in the session to mirror to, and the wasm xfconf-query
			// binary is dropped from the session's earlyModules anyway
			// (wasm/xfce/vibeos-session-wasm/www/vibeos-session.mjs). The
			// spawn would then throw and the catch would swallow it every
			// time the cursor theme changes; skip the whole mirror instead.
			// nativeOnlyXfconfQueryAvailable mirrors the same gate as the
			// session: if any GTK wasm program is reachable, mirror.
			if (xfconfMirrorNeeded()) session.unmirror = mirrorXfconf(ready);
			for (const listener of readyListeners) {
				try {
					listener(ready);
				} catch (error) {
					console.warn('vibeOS session: a ready listener failed', error);
				}
			}
			// the HTML windows follow the native Appearance settings
			session.stopXsettings = watchNativeXsettings(ready);
		});
		// the frame's document went away (it cannot be navigated by the user,
		// but a crashed renderer or a removed frame ends the session)
		session.timer = window.setInterval(() => {
			const child = frameWindow(iframe);
			if (session.dead) return;
			if (!iframe.isConnected || child?.vibeosSession == null) {
				teardown(session);
				message(
					api,
					app,
					'The native session ended. Its programs were closed; the next native launch starts a new session.'
				);
			}
		}, pollMs);
		return ready;
	})();
	session.ready.catch((error: unknown) => {
		const text = error instanceof Error ? error.message : String(error);
		const log = frameWindow(iframe)?.vibeosGtkLog ?? [];
		const failure = log.find((line) => / FAIL /.test(`${line} `));
		if (failure) console.error(`vibeOS session: ${failure}`);
		controller.abort();
		teardown(session);
		message(api, app, failure ? `The native session failed to start: ${failure}` : text);
	});
	return session.ready;
};

// the running session, started when it is not (from the shell: no window
// for its errors)
export const startNativeSession = (api: DesktopAPI | null = null): Promise<VibeosSessionApi> =>
	ensureSession(api, null);

// Starts the native shell immediately in parallel with the applications sync.
// JS panel subscribes to garcon updates; legacy wasm shell programs (when
// native-panel=0 or native-xfdesktop=0) still await appsReady before spawn
// because wasm Garcon has no file monitor.
export const startNativeShell = (api: DesktopAPI, appsReady?: Promise<void>): Promise<void> => {
	if (shellAttempt) return shellAttempt;
	publishShellState('starting');
	let started = false;
	shellAttempt = (async () => {
		const session = await ensureSession(api, null);
		const run: ShellRun = { session, pids: new Map(), removeExit: () => {}, ended: false };
		shellRun = run;
		started = true;
		run.removeExit = session.onExit((exit) => {
			if (!run.pids.has(exit.pid)) return;
			stopShell(run, 'ended');
		});
		try {
			if (vibeNativeHost()) {
				if (appsReady) await appsReady;
				// Reveal the host desktop panel and refresh the Applications menu with
				// the installed XFCE entries while keeping the host session alive.
				publishShellState('host');
				return;
			}
			const wasmShell = ['xfdesktop', 'xfce4-panel'].filter(
				(program) => !(session.services.nativePorts?.some((port) => port.id === 'session') || session.replacesNative?.(program))
			);
			if (wasmShell.length) {
				if (appsReady) await appsReady;
				for (const program of wasmShell) {
					const { pid } = session.spawn([program], { env: { XDG_DATA_DIRS: nativeDataDirs }, nativeOnly: true });
					run.pids.set(pid, program);
				}
			}
		} catch (error) {
			stopShell(run, 'failed');
			throw error;
		}
	})().catch((error: unknown) => {
		console.error('vibeOS: native shell failed to start', error);
		if (!started) publishShellState('failed');
	});
	return shellAttempt;
};

// the session's API when it has started and is alive, else null
let readyApi: VibeosSessionApi | null = null;
// modules that keep state in step with the session's services (xfwmBridge.ts
// mirrors the xfwm4 channel of its xfconfd); each starts once per session
const readyListeners = new Set<(session: VibeosSessionApi) => void>();
export const onNativeSessionReady = (listener: (session: VibeosSessionApi) => void): (() => void) => {
	readyListeners.add(listener);
	if (readyApi && current?.helpers && runningNativeSession()) listener(readyApi);
	return () => readyListeners.delete(listener);
};
export const runningNativeSession = (): VibeosSessionApi | null =>
	current != null && !current.dead && (current.hostBacked || current.iframe.isConnected) ? readyApi : null;

// A page program is registered once per actual window lifetime, also if
// the shared session becomes ready after the window was opened.
export const trackPageWindowProcess = (argv: string[], close: () => void, onPid?: (pid: number) => void): (() => void) => {
	let live = true;
	let registration: { session: VibeosSessionApi; pid: number } | null = null;
	const remove = onNativeSessionReady(async (session) => {
		if (!live || registration?.session === session) return;
		try {
			const pid = await session.registerPageProcess({ argv, runtime: 'js' }, {
				onExit: (_code, signal) => { if (live && signal && runningNativeSession() === session) close(); },
			});
			if (!live || runningNativeSession() !== session) {
				await session.unregisterPageProcess(pid);
				return;
			}
			registration = { session, pid };
			onPid?.(pid);
		} catch (error) { if (live) console.error('Page process registration failed', error); }
	});
	return () => {
		if (!live) return;
		live = false;
		onPid?.(0);
		remove();
		if (registration) void registration.session.unregisterPageProcess(registration.pid).catch(console.error);
	};
};


// starts APP's program in the shared session (the session starts first when
// it is not running). A GtkApplication that already runs handles the launch
// itself over D-Bus, as on XFCE: Thunar and Mousepad open a new window in the
// running instance, the settings manager presents its window.
export async function openNativeSessionApp(api: DesktopAPI, app: NativeSessionApp): Promise<number | true | null> {
	let session: VibeosSessionApi;
	try {
		session = await ensureSession(api, app);
	} catch {
		// ensureSession reported it
		return null;
	}
	try {
		const environment={XDG_DATA_DIRS:nativeDataDirs};
		// The native port inherits the actual guest XDG environment. The
		// extra vibeOS catalog directories belong to the legacy launcher only.
		if (session.replacesNative?.(app.argv[0]) && await session.launchNative?.(app.argv)) return true;
		const { pid } = session.spawn(app.argv, { env: environment, desktopId: nativeKernelFeaturesWanted() ? app.identity.desktopId : undefined });
		// a program that fails at its start says so in a vibeOS window
		const remove = session.onExit((exit) => {
			if (exit.pid !== pid) return;
			remove();
			if (exit.code === 0 && exit.signal === 0) return;
			const how = exit.signal ? `signal ${exit.signal}` : `status ${exit.code}`;
			console.warn(`vibeOS session: ${app.argv.join(' ')} (pid ${pid}) ended with ${how}`);
			message(api, app, `${app.argv[0]} ended with ${how}.`);
		});
		return pid;
	} catch (error) {
		const text = error instanceof Error ? error.message : String(error);
		message(api, app, `${app.argv[0]} could not start: ${text}`);
		return null;
	}
}

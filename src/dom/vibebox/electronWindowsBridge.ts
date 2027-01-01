// Host Electron-in-Windows overlay bridge for vibeBox.
// Mounts bundled Electron apps (public/electron-apps/*) and the real Rust WASM Minecraft/Prism
// Launcher inside era-accurate draggable, resizable, minimizable, maximizable Windows window
// chrome directly over the vibeBox VM viewport across Windows 1.01 through Windows 11.

import type { DesktopAPI, DesktopWindow, WindowSpec } from '../types.ts';
import { RustCursor, resolveSystemCursorCss } from './vibeRustCursor.ts';
import type { HotResumeHandleTable } from './winSnapshotResume.ts';

export type ElectronWindowsBuiltinAppId =
	| 'vscode'
	| 'claude'
	| 'cursor'
	| 'opencode'
	| 'antigravity'
	| 'darkmatter'
	| 'vesktop'
	| 'prism-launcher';

export type VabBundleAppId = `vapp-${string}`;

export type ElectronWindowsAppId = ElectronWindowsBuiltinAppId | VabBundleAppId;

export type ElectronAppLaunchMode =
	| 'vscode-desktop'
	| 'claude-ion-asar'
	| 'cursor-desktop'
	| 'opencode-asar'
	| 'antigravity-jetski'
	| 'darkmatter-web'
	| 'vesktop-asar'
	| 'real-launcher'
	| 'vab-bundle';

export interface ElectronWindowsAppSpec {
	readonly id: ElectronWindowsAppId;
	readonly title: string;
	readonly launchMode: ElectronAppLaunchMode;
	readonly bootUrl: string;
	readonly bootScriptUrl: string | null;
	readonly iframeUrl: string | null;
	readonly swUrl: string | null;
	readonly manifestUrl: string | null;
	readonly payloadUrls: readonly string[];
	readonly sourceUrl: string | null;
	readonly licenseUrl: string | null;
	readonly stampUrls: readonly string[];
	readonly iconUrl: string;
	readonly defaultWidth: number;
	readonly defaultHeight: number;
	readonly minWidth: number;
	readonly minHeight: number;
	readonly guestPath: string;
	readonly backgroundColor: string;
	readonly aliases: readonly string[];
}

export const ELECTRON_WINDOWS_APPS: Readonly<Record<ElectronWindowsBuiltinAppId, ElectronWindowsAppSpec>> = Object.freeze({
	vscode: Object.freeze({
		id: 'vscode',
		title: 'Visual Studio Code',
		launchMode: 'vscode-desktop',
		bootUrl: '/electron-apps/vscode/app/index.html',
		bootScriptUrl: '/electron-apps/vscode/app/boot.js',
		iframeUrl: '/electron-apps/vscode/app/index.html',
		swUrl: '/electron-apps/vscode/app/sw.js',
		manifestUrl: null,
		payloadUrls: Object.freeze([
			'/electron-apps/vscode/bundle.asar.gz',
			'/electron-apps/vscode/desktop.asar.gz',
		]),
		sourceUrl: '/electron-apps/vscode/SOURCE',
		licenseUrl: '/electron-apps/vscode/LICENSE',
		stampUrls: Object.freeze([
			'/electron-apps/vscode/.stamp',
			'/electron-apps/vscode/.desktop-stamp',
		]),
		iconUrl: '/electron-apps/vscode/icon.png',
		defaultWidth: 960,
		defaultHeight: 620,
		minWidth: 420,
		minHeight: 300,
		guestPath: 'C:\\Program Files\\Microsoft VS Code\\Code.exe',
		backgroundColor: '#1e1e1e',
		aliases: ['vscode', 'code', 'code.exe', 'vs code', 'visual studio code'],
	}),
	claude: Object.freeze({
		id: 'claude',
		title: 'Claude',
		launchMode: 'claude-ion-asar',
		bootUrl: '/electron-apps/claude/app/index.html',
		bootScriptUrl: '/electron-apps/claude/app/boot.js',
		iframeUrl: '/electron-apps/claude/app/index.html',
		swUrl: '/electron-apps/claude/app/sw.js',
		manifestUrl: '/electron-apps/claude/ion-manifest.json',
		payloadUrls: Object.freeze([
			'/electron-apps/claude/ion-dist.part00.gz',
			'/electron-apps/claude/ion-dist.part01.gz',
			'/electron-apps/claude/ion-dist.part02.gz',
			'/electron-apps/claude/ion-dist.part03.gz',
			'/electron-apps/claude/ion-dist.part04.gz',
		]),
		sourceUrl: '/electron-apps/claude/SOURCE',
		licenseUrl: '/electron-apps/claude/LICENSE',
		stampUrls: Object.freeze([]),
		iconUrl: '/electron-apps/claude/icon.png',
		defaultWidth: 940,
		defaultHeight: 620,
		minWidth: 420,
		minHeight: 300,
		guestPath: 'C:\\Program Files\\Claude\\Claude.exe',
		backgroundColor: '#151515',
		aliases: ['claude', 'claude.exe', 'claude desktop', 'claude ai', 'claude assistant', 'claude ai assistant'],
	}),
	cursor: Object.freeze({
		id: 'cursor',
		title: 'Cursor',
		launchMode: 'cursor-desktop',
		bootUrl: '/electron-apps/cursor/app/out/vs/code/electron-sandbox/workbench/workbench.html',
		bootScriptUrl: null,
		iframeUrl: '/electron-apps/cursor/app/out/vs/code/electron-sandbox/workbench/workbench.html',
		swUrl: '/electron-apps/cursor/app/sw.js',
		manifestUrl: '/electron-apps/cursor/bundle-manifest.json',
		payloadUrls: Object.freeze(['/electron-apps/cursor/desktop.asar.gz']),
		sourceUrl: '/electron-apps/cursor/SOURCE',
		licenseUrl: '/electron-apps/cursor/LICENSE',
		stampUrls: Object.freeze(['/electron-apps/cursor/.stamp']),
		iconUrl: '/electron-apps/cursor/icon.png',
		defaultWidth: 960,
		defaultHeight: 620,
		minWidth: 420,
		minHeight: 300,
		guestPath: 'C:\\Program Files\\Cursor\\Cursor.exe',
		backgroundColor: '#181818',
		aliases: ['cursor', 'cursor.exe', 'cursor ai', 'cursor ai code editor'],
	}),
	opencode: Object.freeze({
		id: 'opencode',
		title: 'OpenCode',
		launchMode: 'opencode-asar',
		bootUrl: '/electron-apps/opencode/app/boot.html',
		bootScriptUrl: null,
		iframeUrl: '/electron-apps/opencode/app/boot.html',
		swUrl: '/electron-apps/opencode/app/sw.js',
		manifestUrl: null,
		payloadUrls: Object.freeze(['/electron-apps/opencode/renderer.asar.gz']),
		sourceUrl: '/electron-apps/opencode/SOURCE',
		licenseUrl: '/electron-apps/opencode/LICENSE',
		stampUrls: Object.freeze([]),
		iconUrl: '/electron-apps/opencode/icon.png',
		defaultWidth: 940,
		defaultHeight: 620,
		minWidth: 420,
		minHeight: 300,
		guestPath: 'C:\\Program Files\\OpenCode\\OpenCode.exe',
		backgroundColor: '#080808',
		aliases: ['opencode', 'opencode.exe', 'open code', 'opencode ai', 'opencode ai coding agent'],
	}),
	antigravity: Object.freeze({
		id: 'antigravity',
		title: 'Antigravity 2.0',
		launchMode: 'antigravity-jetski',
		bootUrl: '/electron-apps/antigravity/app/index.html',
		bootScriptUrl: '/electron-apps/antigravity/app/boot.js',
		iframeUrl: '/electron-apps/antigravity/app/index.html',
		swUrl: '/electron-apps/antigravity/app/sw.js',
		manifestUrl: null,
		payloadUrls: Object.freeze([
			'/electron-apps/antigravity/app.asar',
			'/electron-apps/antigravity/jetski-web.zip',
		]),
		sourceUrl: '/electron-apps/antigravity/SOURCE',
		licenseUrl: '/electron-apps/antigravity/LICENSE',
		stampUrls: Object.freeze([]),
		iconUrl: '/electron-apps/antigravity/icon.png',
		defaultWidth: 980,
		defaultHeight: 640,
		minWidth: 420,
		minHeight: 300,
		guestPath: 'C:\\Program Files\\Antigravity\\Antigravity.exe',
		backgroundColor: '#131314',
		aliases: ['antigravity', 'antigravity.exe', 'antigravity 2.0', 'antigravity agentic workspace', 'jetski'],
	}),
	darkmatter: Object.freeze({
		id: 'darkmatter',
		title: 'Darkmatter',
		launchMode: 'darkmatter-web',
		bootUrl: 'https://kali.best/',
		bootScriptUrl: null,
		iframeUrl: 'https://kali.best/',
		swUrl: null,
		manifestUrl: null,
		payloadUrls: Object.freeze([]),
		sourceUrl: null,
		licenseUrl: null,
		stampUrls: Object.freeze([]),
		iconUrl: '/electron-apps/darkmatter/icon.png',
		defaultWidth: 1024,
		defaultHeight: 680,
		minWidth: 420,
		minHeight: 300,
		guestPath: 'C:\\Program Files\\Darkmatter\\Darkmatter.exe',
		backgroundColor: '#111113',
		aliases: ['darkmatter', 'darkmatter.exe', 'cantseegravity', 'csg', 'darkmatter ide', 'kali.best'],
	}),
	vesktop: Object.freeze({
		id: 'vesktop',
		title: 'Vesktop',
		launchMode: 'vesktop-asar',
		bootUrl: '/electron-apps/vesktop/app.asar',
		bootScriptUrl: null,
		iframeUrl: null,
		swUrl: null,
		manifestUrl: null,
		payloadUrls: Object.freeze(['/electron-apps/vesktop/app.asar']),
		sourceUrl: '/electron-apps/vesktop/SOURCE',
		licenseUrl: '/electron-apps/vesktop/LICENSE',
		stampUrls: Object.freeze([]),
		iconUrl: '/electron-apps/vesktop/icon.png',
		defaultWidth: 920,
		defaultHeight: 600,
		minWidth: 420,
		minHeight: 300,
		guestPath: 'C:\\Program Files\\Vesktop\\Vesktop.exe',
		backgroundColor: '#313338',
		aliases: ['vesktop', 'vesktop.exe', 'discord', 'discord.exe', 'vesktop discord client'],
	}),
	'prism-launcher': Object.freeze({
		id: 'prism-launcher',
		title: 'Prism Launcher',
		launchMode: 'real-launcher',
		bootUrl: 'internal://prism-launcher',
		bootScriptUrl: null,
		iframeUrl: null,
		swUrl: null,
		manifestUrl: null,
		payloadUrls: Object.freeze([]),
		sourceUrl: null,
		licenseUrl: null,
		stampUrls: Object.freeze([]),
		iconUrl: '/icons/minecraft-1.12.2.png',
		defaultWidth: 960,
		defaultHeight: 600,
		minWidth: 640,
		minHeight: 420,
		guestPath: 'C:\\Program Files\\Prism Launcher\\prismlauncher.exe',
		backgroundColor: '#1e2126',
		aliases: ['prism-launcher', 'prism', 'prismlauncher', 'prismlauncher.exe', 'minecraft', 'minecraft launcher'],
	}),
});

export const ELECTRON_WINDOWS_APP_LIST: readonly ElectronWindowsAppSpec[] = Object.freeze(
	Object.values(ELECTRON_WINDOWS_APPS)
);

export const APP_BUNDLES_INDEX_URL = '/app-bundles/index.json';
export const DRIVE_SOURCES_MANIFEST_URL = '/icons/windows-real/drive-sources.json';

export interface ElectronAppSourceMetadata {
	readonly product: string | null;
	readonly version: string | null;
	readonly release: string | null;
	readonly commit: string | null;
	readonly upstream: string | null;
	readonly license: string | null;
}

export interface ElectronAppRuntimeMetadata {
	readonly appId: ElectronWindowsAppId;
	readonly version: string | null;
	readonly commit: string | null;
	readonly manifest: Record<string, unknown> | null;
	readonly source: ElectronAppSourceMetadata | null;
	readonly licenseText: string | null;
	readonly stamps: readonly string[];
}

export interface AppBundleCatalogRecord {
	readonly url: string;
	readonly bytes?: number;
	readonly sha256?: string;
	readonly title?: string;
	readonly exe?: string;
	readonly [extra: string]: unknown;
}

export interface AppBundleCatalogEntry extends AppBundleCatalogRecord {
	readonly key: string;
}

export interface AppBundleCatalogIndex {
	readonly bundles: Readonly<Record<string, AppBundleCatalogRecord>>;
}

export interface DriveIconSourceEntry {
	readonly module: string;
	readonly groupIndex: number;
	readonly groupId?: number;
	readonly iconId?: number;
	readonly size?: string;
	readonly bitCount?: number;
}

export interface DriveSourcesManifest {
	readonly note?: string;
	readonly sources: Readonly<Record<string, DriveIconSourceEntry>>;
}

export function parseSourceMetadata(text: string): ElectronAppSourceMetadata {
	const fields: Record<string, string> = {};
	for (const line of text.split(/\r?\n/)) {
		const idx = line.indexOf(':');
		if (idx <= 0) continue;
		const key = line.slice(0, idx).trim().toLowerCase();
		const val = line.slice(idx + 1).trim();
		if (key && val && !(key in fields)) {
			fields[key] = val;
		}
	}
	return {
		product: fields['product'] ?? null,
		version: fields['version'] ?? null,
		release: fields['release'] ?? null,
		commit: fields['commit'] ?? null,
		upstream: fields['upstream'] ?? fields['upstream url'] ?? null,
		license: fields['license'] ?? null,
	};
}

const electronMetadataCache = new Map<ElectronWindowsBuiltinAppId, Promise<ElectronAppRuntimeMetadata>>();
let appBundleCatalogPromise: Promise<AppBundleCatalogIndex | null> | null = null;
let driveSourcesPromise: Promise<DriveSourcesManifest | null> | null = null;

async function fetchOptionalText(url: string | null): Promise<string | null> {
	if (!url || typeof fetch !== 'function') return null;
	try {
		const res = await fetch(url);
		return res.ok ? await res.text() : null;
	} catch {
		return null;
	}
}

async function fetchOptionalJson<T>(url: string | null): Promise<T | null> {
	if (!url || typeof fetch !== 'function') return null;
	try {
		const res = await fetch(url);
		return res.ok ? ((await res.json()) as T) : null;
	} catch {
		return null;
	}
}

export function loadElectronAppMetadata(appId: ElectronWindowsBuiltinAppId): Promise<ElectronAppRuntimeMetadata> {
	const hit = electronMetadataCache.get(appId);
	if (hit) return hit;
	const spec = ELECTRON_WINDOWS_APPS[appId];
	const promise = (async (): Promise<ElectronAppRuntimeMetadata> => {
		const [manifest, sourceText, licenseText, stampTexts] = await Promise.all([
			fetchOptionalJson<Record<string, unknown>>(spec.manifestUrl),
			fetchOptionalText(spec.sourceUrl),
			fetchOptionalText(spec.licenseUrl),
			Promise.all(spec.stampUrls.map((u) => fetchOptionalText(u))),
		]);
		const source = sourceText ? parseSourceMetadata(sourceText) : null;
		const manifestVersion =
			(typeof manifest?.releaseTag === 'string' && manifest.releaseTag) ||
			(typeof manifest?.version === 'string' && manifest.version) ||
			null;
		const manifestCommit = typeof manifest?.commit === 'string' ? manifest.commit : null;
		const stamps = stampTexts
			.map((s) => (s ? s.trim() : ''))
			.filter((s) => s.length > 0);
		return {
			appId,
			version: source?.version ?? source?.release ?? manifestVersion,
			commit: source?.commit ?? manifestCommit,
			manifest,
			source,
			licenseText,
			stamps,
		};
	})();
	electronMetadataCache.set(appId, promise);
	return promise;
}

export function loadAppBundleCatalog(): Promise<AppBundleCatalogIndex | null> {
	if (!appBundleCatalogPromise) {
		appBundleCatalogPromise = fetchOptionalJson<AppBundleCatalogIndex>(APP_BUNDLES_INDEX_URL);
	}
	return appBundleCatalogPromise;
}

export async function listAppBundlesForEdition(editionKey: string): Promise<readonly AppBundleCatalogEntry[]> {
	const catalog = await loadAppBundleCatalog();
	if (!catalog?.bundles) return [];
	const needle = editionKey.trim().toLowerCase();
	const out: AppBundleCatalogEntry[] = [];
	for (const [key, meta] of Object.entries(catalog.bundles)) {
		const lower = key.toLowerCase();
		const atIdx = lower.indexOf('@');
		const matches =
			!needle ||
			(atIdx !== -1 ? lower.slice(atIdx + 1).startsWith(needle) : lower.startsWith(`${needle}-`) || !lower.startsWith('win'));
		if (matches) {
			out.push({ key, ...meta });
		}
	}
	return out;
}

export function loadDriveIconProvenance(): Promise<DriveSourcesManifest | null> {
	if (!driveSourcesPromise) {
		driveSourcesPromise = fetchOptionalJson<DriveSourcesManifest>(DRIVE_SOURCES_MANIFEST_URL);
	}
	return driveSourcesPromise;
}

export async function getDriveIconProvenance(relKey: string): Promise<DriveIconSourceEntry | null> {
	const manifest = await loadDriveIconProvenance();
	return manifest?.sources?.[relKey] ?? null;
}

export type WindowsChromeEra =
	| 'win101'
	| 'win31'
	| 'win9x'
	| 'winxp'
	| 'win7'
	| 'win81'
	| 'win10'
	| 'win11';

export interface WindowsEditionChromeMetrics {
	readonly editionId: number;
	readonly editionKey: string;
	readonly editionLabel: string;
	readonly era: WindowsChromeEra;
	readonly chromeClass: string;
	readonly taskbarHeight: number;
	readonly titlebarHeight: number;
	readonly borderWidth: number;
	readonly cornerRadius: number;
	readonly centeredTitle: boolean;
	readonly closeButtonWidth: number;
	readonly closeButtonHeight: number;
}

export interface WindowBounds {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface ElectronWindowsHandle {
	readonly id: string;
	readonly win32Hwnd: number;
	readonly appId: ElectronWindowsAppId;
	readonly editionId: number;
	readonly element: HTMLElement;
	focus(): void;
	minimize(): void;
	restore(): void;
	toggleMaximize(): void;
	close(): void;
	isMinimized(): boolean;
	isMaximized(): boolean;
	getBounds(): WindowBounds;
}

export interface ElectronAppBootPlan {
	readonly appId: ElectronWindowsAppId;
	readonly launchMode: ElectronAppLaunchMode;
	readonly swUrl: string | null;
	readonly swScope: string | null;
	readonly entryUrl: string;
	readonly requiresHostBridge: boolean;
	readonly requiresAsarRuntime: boolean;
}

export function resolveElectronAppBootPlan(
	spec: ElectronWindowsAppSpec,
	sessionId?: string
): ElectronAppBootPlan {
	const swScope = spec.swUrl ? spec.swUrl.slice(0, spec.swUrl.lastIndexOf('/') + 1) : null;
	const baseEntry = spec.iframeUrl ?? spec.bootUrl;
	const needsSessionParam =
		spec.id === 'claude' || spec.id === 'opencode' || spec.id === 'antigravity' || spec.id === 'vscode';
	const entryUrl =
		sessionId && needsSessionParam && baseEntry.startsWith('/')
			? `${baseEntry}${baseEntry.includes('?') ? '&' : '?'}session=${encodeURIComponent(sessionId)}`
			: baseEntry;
	return {
		appId: spec.id,
		launchMode: spec.launchMode,
		swUrl: spec.swUrl,
		swScope,
		entryUrl,
		requiresHostBridge:
			spec.id === 'vscode' ||
			spec.id === 'claude' ||
			spec.id === 'cursor' ||
			spec.id === 'opencode' ||
			spec.id === 'antigravity' ||
			spec.id === 'darkmatter',
		requiresAsarRuntime:
			spec.id === 'vscode' ||
			spec.id === 'claude' ||
			spec.id === 'cursor' ||
			spec.id === 'opencode' ||
			spec.id === 'vesktop',
	};
}

export function waitForServiceWorkerActive(
	reg: ServiceWorkerRegistration,
	timeoutMs = 4000
): Promise<void> {
	if (reg.active && reg.active.state === 'activated') {
		return Promise.resolve();
	}
	const worker = reg.installing ?? reg.waiting ?? reg.active;
	if (!worker || worker.state === 'activated') {
		return Promise.resolve();
	}
	return new Promise<void>((resolve) => {
		let done = false;
		const finish = (): void => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			worker.removeEventListener('statechange', onState);
			resolve();
		};
		const onState = (): void => {
			if (worker.state === 'activated' || worker.state === 'redundant') {
				finish();
			}
		};
		const timer = setTimeout(finish, timeoutMs);
		worker.addEventListener('statechange', onState);
		if (worker.state === 'activated' || worker.state === 'redundant') {
			finish();
		}
	});
}

export type EditionCursorEraSet = 'win31' | 'win9x' | 'nt4' | 'win2k' | 'xp' | 'win7' | 'win81' | 'win10' | 'win11';

export interface EditionCursorCssVars {
	readonly eraSet: EditionCursorEraSet;
	readonly arrow: string;
	readonly ibeam: string;
	readonly hand: string;
	readonly sizens: string;
	readonly sizewe: string;
	readonly sizenwse: string;
	readonly sizenesw: string;
	readonly wait: string;
}

export function cursorEraSetForEdition(editionId: number): EditionCursorEraSet {
	switch (editionId) {
		case 0:
		case 13:
		case 14:
		case 15:
			return 'win31';
		case 1:
		case 2:
		case 3:
			return 'win9x';
		case 4:
			return 'nt4';
		case 5:
			return 'win2k';
		case 6:
			return 'xp';
		case 7:
		case 8:
			return 'win7';
		case 9:
		case 10:
			return 'win81';
		case 12:
			return 'win11';
		case 11:
		default:
			return 'win10';
	}
}

export function isAeroCursorEra(eraSet: EditionCursorEraSet): boolean {
	return eraSet === 'win7' || eraSet === 'win81' || eraSet === 'win10' || eraSet === 'win11';
}

export function defaultEditionCursorCssVars(editionId: number): EditionCursorCssVars {
	const eraSet = cursorEraSetForEdition(editionId);
	// Only win7 and win11 cursor directories ship aero_*.png assets; win81, win10, xp, win2k, and nt4 ship arrow.png / sizens.png / etc.
	const usesAeroFiles = eraSet === 'win7' || eraSet === 'win11';
	const hasHandFile = eraSet !== 'nt4';
	const arrowFile = usesAeroFiles ? 'aero_arrow.png' : 'arrow.png';
	const arrowHotspot = usesAeroFiles || eraSet === 'nt4' ? '0 0' : '10 10';
	const handExpr = usesAeroFiles
		? `url("/vibedos-boot/cursors-${eraSet}/aero_link.png") 6 0, pointer`
		: hasHandFile
			? `url("/vibedos-boot/cursors-${eraSet}/hand.png") 10 10, pointer`
			: `url("/vibedos-boot/cursors-${eraSet}/${arrowFile}") ${arrowHotspot}, pointer`;
	const base = `/vibedos-boot/cursors-${eraSet}`;
	return {
		eraSet,
		arrow: `url("${base}/${arrowFile}") ${arrowHotspot}, default`,
		ibeam: `url("${base}/ibeam.png") 8 9, text`,
		hand: handExpr,
		sizens: `url("${base}/${usesAeroFiles ? 'aero_ns.png' : 'sizens.png'}") ${usesAeroFiles ? '4 11' : '8 8'}, ns-resize`,
		sizewe: `url("${base}/${usesAeroFiles ? 'aero_ew.png' : 'sizewe.png'}") ${usesAeroFiles ? '11 4' : '8 8'}, ew-resize`,
		sizenwse: `url("${base}/${usesAeroFiles ? 'aero_nwse.png' : 'sizenwse.png'}") 8 8, nwse-resize`,
		sizenesw: `url("${base}/${usesAeroFiles ? 'aero_nesw.png' : 'sizenesw.png'}") 8 8, nesw-resize`,
		// aero_busy.png is a 576x32 18-frame sprite strip, which browsers reject or clip as a static CSS cursor URL.
		wait: usesAeroFiles ? 'wait' : `url("${base}/wait.png") 16 16, wait`,
	};
}

const editionCursorVarsCache = new Map<EditionCursorEraSet, Promise<EditionCursorCssVars>>();

export function resolveEditionCursorCssVars(editionId: number): Promise<EditionCursorCssVars> {
	const eraSet = cursorEraSetForEdition(editionId);
	const hit = editionCursorVarsCache.get(eraSet);
	if (hit) return hit;
	const fallback = defaultEditionCursorCssVars(editionId);
	const pending = (async (): Promise<EditionCursorCssVars> => {
		if (typeof fetch !== 'function') return fallback;
		try {
			const [arrow, ibeam, hand, sizens, sizewe, sizenwse, sizenesw, wait] = await Promise.all([
				resolveSystemCursorCss(eraSet, 'arrow', 'default'),
				resolveSystemCursorCss(eraSet, 'ibeam', 'text'),
				resolveSystemCursorCss(eraSet, 'hand', 'pointer'),
				resolveSystemCursorCss(eraSet, 'sizens', 'ns-resize'),
				resolveSystemCursorCss(eraSet, 'sizewe', 'ew-resize'),
				resolveSystemCursorCss(eraSet, 'sizenwse', 'nwse-resize'),
				resolveSystemCursorCss(eraSet, 'sizenesw', 'nesw-resize'),
				resolveSystemCursorCss(eraSet, 'wait', 'wait'),
			]);
			return {
				eraSet,
				arrow: arrow === 'default' ? fallback.arrow : arrow,
				ibeam: ibeam === 'text' ? fallback.ibeam : ibeam,
				hand: hand === 'pointer' ? fallback.hand : hand,
				sizens: sizens === 'ns-resize' ? fallback.sizens : sizens,
				sizewe: sizewe === 'ew-resize' ? fallback.sizewe : sizewe,
				sizenwse: sizenwse === 'nwse-resize' ? fallback.sizenwse : sizenwse,
				sizenesw: sizenesw === 'nesw-resize' ? fallback.sizenesw : sizenesw,
				wait: wait === 'wait' ? fallback.wait : wait,
			};
		} catch {
			return fallback;
		}
	})();
	editionCursorVarsCache.set(eraSet, pending);
	return pending;
}

export const IFRAME_CURSOR_STYLE_ID = 'vbe-windows-cursor-style';
export const VBE_CONTEXT_MENU_CLASS = 'vbe-context-menu';
export const VBE_CONTEXT_MENU_STYLE_ID = 'vbe-context-menu-style';

export interface CustomContextMenuItem {
	readonly label?: string;
	readonly separator?: boolean;
	readonly disabled?: boolean;
	readonly onSelect?: () => void;
}

const VBE_CONTEXT_MENU_CSS = [
	`.${VBE_CONTEXT_MENU_CLASS} {`,
	'  position: fixed;',
	'  z-index: 2147483647;',
	'  min-width: 152px;',
	'  padding: 4px;',
	'  background: #f9f9f9;',
	'  color: #1a1a1a;',
	'  border: 1px solid #c6c6c6;',
	'  border-radius: 6px;',
	'  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.18);',
	'  font-family: "Segoe UI", Tahoma, Arial, sans-serif;',
	'  font-size: 12px;',
	'  line-height: 1.3;',
	'  user-select: none;',
	'  pointer-events: auto;',
	'}',
	`.${VBE_CONTEXT_MENU_CLASS}-item {`,
	'  display: flex;',
	'  align-items: center;',
	'  width: 100%;',
	'  padding: 5px 10px;',
	'  border: 0;',
	'  border-radius: 4px;',
	'  background: transparent;',
	'  color: inherit;',
	'  font: inherit;',
	'  text-align: left;',
	'  cursor: default;',
	'}',
	`.${VBE_CONTEXT_MENU_CLASS}-item:hover:not(:disabled) {`,
	'  background: #0078d7;',
	'  color: #ffffff;',
	'}',
	`.${VBE_CONTEXT_MENU_CLASS}-item:disabled {`,
	'  color: #8c8c8c;',
	'}',
	`.${VBE_CONTEXT_MENU_CLASS}-sep {`,
	'  height: 1px;',
	'  margin: 4px 6px;',
	'  background: #dcdcdc;',
	'}',
	/* Classic Win95/98/NT4/Me/2000 system and edit context menus */
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win9x"],`,
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win31"],`,
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win101"] {`,
	'  padding: 2px;',
	'  background: #c0c0c0;',
	'  color: #000000;',
	'  border: 0;',
	'  border-radius: 0;',
	'  box-shadow: inset -1px -1px #0a0a0a, inset 1px 1px #dfdfdf, inset -2px -2px #808080, inset 2px 2px #ffffff;',
	'  font-family: "MS Sans Serif", Tahoma, Arial, sans-serif;',
	'  font-size: 11px;',
	'}',
	`.${VBE_CONTEXT_MENU_CLASS}[data-era="winme"],`,
	`.${VBE_CONTEXT_MENU_CLASS}[data-era="win2000"] {`,
	'  background: #d4d0c8;',
	'  font-family: Tahoma, "MS Sans Serif", Arial, sans-serif;',
	'}',
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win9x"] .${VBE_CONTEXT_MENU_CLASS}-item,`,
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win31"] .${VBE_CONTEXT_MENU_CLASS}-item,`,
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win101"] .${VBE_CONTEXT_MENU_CLASS}-item {`,
	'  padding: 3px 16px;',
	'  border-radius: 0;',
	'}',
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win9x"] .${VBE_CONTEXT_MENU_CLASS}-item:hover:not(:disabled),`,
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win31"] .${VBE_CONTEXT_MENU_CLASS}-item:hover:not(:disabled),`,
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win101"] .${VBE_CONTEXT_MENU_CLASS}-item:hover:not(:disabled) {`,
	'  background: #000080;',
	'  color: #ffffff;',
	'}',
	`.${VBE_CONTEXT_MENU_CLASS}[data-era="winme"] .${VBE_CONTEXT_MENU_CLASS}-item:hover:not(:disabled),`,
	`.${VBE_CONTEXT_MENU_CLASS}[data-era="win2000"] .${VBE_CONTEXT_MENU_CLASS}-item:hover:not(:disabled) {`,
	'  background: #0a246a;',
	'  color: #ffffff;',
	'}',
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win9x"] .${VBE_CONTEXT_MENU_CLASS}-item:disabled,`,
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win31"] .${VBE_CONTEXT_MENU_CLASS}-item:disabled,`,
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win101"] .${VBE_CONTEXT_MENU_CLASS}-item:disabled {`,
	'  color: #808080;',
	'  text-shadow: 1px 1px 0 #ffffff;',
	'}',
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win9x"] .${VBE_CONTEXT_MENU_CLASS}-sep,`,
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win31"] .${VBE_CONTEXT_MENU_CLASS}-sep,`,
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win101"] .${VBE_CONTEXT_MENU_CLASS}-sep {`,
	'  height: 0;',
	'  margin: 3px 2px;',
	'  background: transparent;',
	'  border-top: 1px solid #808080;',
	'  border-bottom: 1px solid #ffffff;',
	'}',
	/* Windows XP Luna */
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="winxp"] {`,
	'  padding: 2px;',
	'  background: #ffffff;',
	'  color: #000000;',
	'  border: 1px solid #aca899;',
	'  border-radius: 0;',
	'  box-shadow: 2px 2px 3px rgba(0, 0, 0, 0.25);',
	'  font-family: Tahoma, Arial, sans-serif;',
	'  font-size: 11px;',
	'}',
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="winxp"] .${VBE_CONTEXT_MENU_CLASS}-item {`,
	'  padding: 3px 16px;',
	'  border-radius: 0;',
	'}',
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="winxp"] .${VBE_CONTEXT_MENU_CLASS}-item:hover:not(:disabled) {`,
	'  background: #316ac5;',
	'  color: #ffffff;',
	'}',
	/* Windows 7 Aero / Vista */
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win7"] {`,
	'  padding: 2px;',
	'  background: #f0f0f0;',
	'  color: #000000;',
	'  border: 1px solid #979797;',
	'  border-radius: 0;',
	'  box-shadow: 2px 2px 4px rgba(0, 0, 0, 0.22);',
	'  font-family: "Segoe UI", Tahoma, Arial, sans-serif;',
	'  font-size: 12px;',
	'}',
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win7"] .${VBE_CONTEXT_MENU_CLASS}-item {`,
	'  padding: 3px 16px;',
	'  border-radius: 2px;',
	'}',
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win7"] .${VBE_CONTEXT_MENU_CLASS}-item:hover:not(:disabled) {`,
	'  background: #e8f4fc;',
	'  color: #000000;',
	'  box-shadow: inset 0 0 0 1px #a8d8eb;',
	'}',
	/* Windows 8.1 / 10 flat square menus */
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win81"],`,
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win10"] {`,
	'  padding: 2px 0;',
	'  background: #f2f2f2;',
	'  color: #000000;',
	'  border: 1px solid #cccccc;',
	'  border-radius: 0;',
	'  box-shadow: 2px 2px 4px rgba(0, 0, 0, 0.2);',
	'  font-family: "Segoe UI", Tahoma, Arial, sans-serif;',
	'  font-size: 12px;',
	'}',
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win81"] .${VBE_CONTEXT_MENU_CLASS}-item,`,
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win10"] .${VBE_CONTEXT_MENU_CLASS}-item {`,
	'  padding: 4px 16px;',
	'  border-radius: 0;',
	'}',
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win81"] .${VBE_CONTEXT_MENU_CLASS}-item:hover:not(:disabled),`,
	`.${VBE_CONTEXT_MENU_CLASS}[data-vbe-era="win10"] .${VBE_CONTEXT_MENU_CLASS}-item:hover:not(:disabled) {`,
	'  background: #91c9f7;',
	'  color: #000000;',
	'}',
].join('\n');

const guardedContextMenuDocs = new WeakSet<Document>();

function ensureContextMenuStylesInDoc(doc: Document): void {
	if (!doc.head) return;
	const existing =
		typeof doc.getElementById === 'function' ? doc.getElementById(VBE_CONTEXT_MENU_STYLE_ID) : null;
	if (existing) return;
	const style = doc.createElement('style');
	style.id = VBE_CONTEXT_MENU_STYLE_ID;
	style.textContent = VBE_CONTEXT_MENU_CSS;
	doc.head.appendChild(style);
}

export function dismissCustomContextMenu(doc: Document): void {
	if (typeof doc.querySelectorAll === 'function') {
		const existing = doc.querySelectorAll(`.${VBE_CONTEXT_MENU_CLASS}`);
		for (let i = 0; i < existing.length; i++) {
			existing[i]?.remove();
		}
	}
}

export function showCustomContextMenu(
	doc: Document,
	clientX: number,
	clientY: number,
	items: readonly CustomContextMenuItem[],
	eraMeta?: { readonly era?: WindowsChromeEra; readonly editionKey?: string }
): HTMLElement | null {
	const host = doc.body ?? doc.documentElement;
	if (!host) return null;
	ensureContextMenuStylesInDoc(doc);
	dismissCustomContextMenu(doc);

	const menu = doc.createElement('div');
	menu.className = VBE_CONTEXT_MENU_CLASS;
	menu.setAttribute('role', 'menu');
	if (eraMeta?.era) {
		menu.dataset.vbeEra = eraMeta.era;
	}
	if (eraMeta?.editionKey) {
		menu.dataset.era = eraMeta.editionKey;
	}

	const close = (): void => {
		menu.remove();
		doc.removeEventListener('pointerdown', onOutside, true);
		doc.removeEventListener('mousedown', onOutside, true);
		doc.removeEventListener('keydown', onKeyDown, true);
		doc.removeEventListener('scroll', close, true);
		const win = doc.defaultView;
		if (win && typeof win.removeEventListener === 'function') {
			win.removeEventListener('blur', close);
		}
	};

	const onOutside = (ev: Event): void => {
		const t = ev.target as Node | null;
		if (t && typeof menu.contains === 'function' && menu.contains(t)) return;
		close();
	};

	const onKeyDown = (ev: KeyboardEvent): void => {
		if (ev.key === 'Escape') {
			ev.preventDefault();
			close();
		}
	};

	for (const item of items) {
		if (item.separator) {
			const sep = doc.createElement('div');
			sep.className = `${VBE_CONTEXT_MENU_CLASS}-sep`;
			menu.appendChild(sep);
			continue;
		}
		const btn = doc.createElement('button');
		btn.type = 'button';
		btn.className = `${VBE_CONTEXT_MENU_CLASS}-item`;
		btn.setAttribute('role', 'menuitem');
		btn.textContent = item.label ?? '';
		if (item.disabled) {
			btn.disabled = true;
		} else {
			btn.addEventListener('click', (ev) => {
				ev.preventDefault();
				ev.stopPropagation();
				close();
				try {
					item.onSelect?.();
				} catch {
					// Ignore command failures on restricted frames.
				}
			});
		}
		menu.appendChild(btn);
	}

	const win = doc.defaultView;
	const vw = win?.innerWidth ?? 1024;
	const vh = win?.innerHeight ?? 640;
	const x = Math.max(4, Math.min(Math.round(clientX), Math.max(4, vw - 168)));
	const y = Math.max(4, Math.min(Math.round(clientY), Math.max(4, vh - 160)));
	menu.style.left = `${x}px`;
	menu.style.top = `${y}px`;
	host.appendChild(menu);

	doc.addEventListener('pointerdown', onOutside, true);
	doc.addEventListener('mousedown', onOutside, true);
	doc.addEventListener('keydown', onKeyDown, true);
	doc.addEventListener('scroll', close, true);
	if (win && typeof win.addEventListener === 'function') {
		win.addEventListener('blur', close);
	}
	return menu;
}

export function buildStandardEditContextMenuItems(
	doc: Document,
	target: EventTarget | null
): CustomContextMenuItem[] {
	const win = doc.defaultView;
	const el =
		target && typeof target === 'object' && 'tagName' in target ? (target as HTMLElement) : null;
	const isEditable = Boolean(
		el &&
			(el.tagName === 'INPUT' ||
				el.tagName === 'TEXTAREA' ||
				el.isContentEditable ||
				(typeof el.closest === 'function' && el.closest('[contenteditable="true"]')))
	);
	const selectedText =
		(typeof win?.getSelection === 'function' ? win.getSelection()?.toString() : '') || '';
	const hasSelection = selectedText.length > 0;

	const exec = (cmd: string): void => {
		try {
			if (typeof doc.execCommand === 'function') {
				doc.execCommand(cmd);
			}
		} catch {
			// Ignore unsupported execCommand calls.
		}
	};

	return [
		{ label: 'Cut', disabled: !isEditable || !hasSelection, onSelect: () => exec('cut') },
		{
			label: 'Copy',
			disabled: !hasSelection,
			onSelect: () => {
				if (selectedText && typeof win?.navigator?.clipboard?.writeText === 'function') {
					void win.navigator.clipboard.writeText(selectedText).catch(() => exec('copy'));
				} else {
					exec('copy');
				}
			},
		},
		{
			label: 'Paste',
			disabled: !isEditable,
			onSelect: () => {
				if (typeof win?.navigator?.clipboard?.readText === 'function' && el) {
					void win.navigator.clipboard
						.readText()
						.then((txt) => {
							if (!txt) return;
							if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
								const inp = el as HTMLInputElement | HTMLTextAreaElement;
								const start = inp.selectionStart ?? inp.value.length;
								const end = inp.selectionEnd ?? inp.value.length;
								inp.value = inp.value.slice(0, start) + txt + inp.value.slice(end);
								inp.dispatchEvent(new Event('input', { bubbles: true }));
							} else {
								exec('insertText');
							}
						})
						.catch(() => exec('paste'));
				} else {
					exec('paste');
				}
			},
		},
		{ separator: true },
		{ label: 'Select All', onSelect: () => exec('selectAll') },
	];
}

export function installCustomContextMenuGuard(
	targetDoc: Document,
	eraMeta?: { readonly era?: WindowsChromeEra; readonly editionKey?: string }
): () => void {
	if (guardedContextMenuDocs.has(targetDoc)) {
		return () => {};
	}
	guardedContextMenuDocs.add(targetDoc);
	const onContextMenu = (ev: Event): void => {
		if (ev.defaultPrevented) return;
		ev.preventDefault();
		const me = ev as MouseEvent;
		const items = buildStandardEditContextMenuItems(targetDoc, ev.target);
		showCustomContextMenu(targetDoc, me.clientX ?? 8, me.clientY ?? 8, items, eraMeta);
	};
	targetDoc.addEventListener('contextmenu', onContextMenu);
	return () => {
		targetDoc.removeEventListener('contextmenu', onContextMenu);
		dismissCustomContextMenu(targetDoc);
		guardedContextMenuDocs.delete(targetDoc);
	};
}

export function buildEditionCursorStylesheet(vars: EditionCursorCssVars): string {
	return [
		':root {',
		`  --vbe-cursor-arrow: ${vars.arrow};`,
		`  --vbe-cursor-ibeam: ${vars.ibeam};`,
		`  --vbe-cursor-hand: ${vars.hand};`,
		`  --vbe-cursor-sizens: ${vars.sizens};`,
		`  --vbe-cursor-sizewe: ${vars.sizewe};`,
		`  --vbe-cursor-sizenwse: ${vars.sizenwse};`,
		`  --vbe-cursor-sizenesw: ${vars.sizenesw};`,
		`  --vbe-cursor-wait: ${vars.wait};`,
		'}',
		'html, body, button, [role="button"], select, label {',
		'  cursor: var(--vbe-cursor-arrow, default) !important;',
		'}',
		'input[type="text"], input[type="search"], input[type="url"], input[type="email"], input[type="password"], input[type="number"], input:not([type]), textarea, [contenteditable="true"], .monaco-editor .view-lines, .xterm-screen {',
		'  cursor: var(--vbe-cursor-ibeam, text) !important;',
		'}',
		'a, a *, [role="link"] {',
		'  cursor: var(--vbe-cursor-hand, pointer) !important;',
		'}',
		'.monaco-sash.vertical {',
		'  cursor: var(--vbe-cursor-sizewe, ew-resize) !important;',
		'}',
		'.monaco-sash.horizontal {',
		'  cursor: var(--vbe-cursor-sizens, ns-resize) !important;',
		'}',
	].join('\n');
}

export function injectWindowsCursorIntoIframe(
	iframe: HTMLIFrameElement,
	editionId: number,
	vars?: EditionCursorCssVars | null
): boolean {
	try {
		const doc = iframe.contentDocument;
		if (!doc || !doc.head) return false;
		const resolvedVars = vars ?? defaultEditionCursorCssVars(editionId);
		const cssText = buildEditionCursorStylesheet(resolvedVars);
		let styleEl =
			typeof doc.getElementById === 'function' ? doc.getElementById(IFRAME_CURSOR_STYLE_ID) : null;
		if (!styleEl) {
			styleEl = doc.createElement('style');
			styleEl.id = IFRAME_CURSOR_STYLE_ID;
			doc.head.appendChild(styleEl);
		}
		styleEl.textContent = cssText;
		return true;
	} catch {
		return false;
	}
}

export type ElectronWindowsSoundEventKind =
	| 'open'
	| 'close'
	| 'minimize'
	| 'maximize'
	| 'restore'
	| 'error';

export interface ElectronWindowsSoundEvent {
	readonly kind: ElectronWindowsSoundEventKind;
	readonly appId: ElectronWindowsAppId;
	readonly editionId: number;
}

export interface ElectronWindowsHostOptions {
	onWindowChange?: (windows: readonly ElectronWindowsHandle[]) => void;
	onWindowCreated?: (handle: ElectronWindowsHandle) => void;
	onWindowFocused?: (winId: string) => void;
	onSoundEvent?: (event: ElectronWindowsSoundEvent) => void;
	onClipboardCopy?: (text: string, appId: ElectronWindowsAppId) => void;
	cursor?: RustCursor | null;
	hotResumeTable?: HotResumeHandleTable | null;
	launchElectronApp?: (
		appId: ElectronWindowsAppId,
		api: DesktopAPI,
		spec: ElectronWindowsAppSpec
	) => Promise<void>;
}

const EXTRA_WINDOWS_EDITION_IDS: Readonly<Record<string, number>> = {
	winnt31: 16,
	reactos: 17,
	wince100: 18,
	wince200: 19,
	wince211: 20,
	wince3: 21,
	wince300: 21,
	wince420: 22,
	wince500: 23,
	wince600: 24,
	wince700: 25,
	wince800: 26,
};

function makeWinCeChrome(editionId: number, editionKey: string, editionLabel: string): WindowsEditionChromeMetrics {
	return {
		editionId,
		editionKey,
		editionLabel,
		era: 'win9x',
		chromeClass: 'vbe-era-win9x vbe-era-wince',
		taskbarHeight: 26,
		titlebarHeight: 20,
		borderWidth: 2,
		cornerRadius: 0,
		centeredTitle: false,
		closeButtonWidth: 16,
		closeButtonHeight: 14,
	};
}

// Matches edition_with_sub_from_id(id: u32) in rust/crates/vibe-wasm/src/native_win.rs,
// plus explicit entries for winnt31, reactos, and wince100..wince800 so they do not fall back to win10.
export function resolveWindowsEditionChrome(editionId: number | string): WindowsEditionChromeMetrics {
	const resolvedId =
		typeof editionId === 'string'
			? (EXTRA_WINDOWS_EDITION_IDS[editionId.trim().toLowerCase().replace(/^vibedos-/, '')] ?? 11)
			: editionId;
	switch (resolvedId) {
		case 13:
			return {
				editionId: 13,
				editionKey: 'win101',
				editionLabel: 'Windows 1.01',
				era: 'win101',
				chromeClass: 'vbe-era-win101',
				taskbarHeight: 0,
				titlebarHeight: 20,
				borderWidth: 2,
				cornerRadius: 0,
				centeredTitle: true,
				closeButtonWidth: 18,
				closeButtonHeight: 18,
			};
		case 14:
			return {
				editionId: 14,
				editionKey: 'win203',
				editionLabel: 'Windows 2.03',
				era: 'win101',
				chromeClass: 'vbe-era-win101',
				taskbarHeight: 0,
				titlebarHeight: 20,
				borderWidth: 2,
				cornerRadius: 0,
				centeredTitle: true,
				closeButtonWidth: 18,
				closeButtonHeight: 18,
			};
		case 15:
			return {
				editionId: 15,
				editionKey: 'win30',
				editionLabel: 'Windows 3.0',
				era: 'win31',
				chromeClass: 'vbe-era-win31',
				taskbarHeight: 0,
				titlebarHeight: 20,
				borderWidth: 3,
				cornerRadius: 0,
				centeredTitle: true,
				closeButtonWidth: 18,
				closeButtonHeight: 18,
			};
		case 0:
			return {
				editionId: 0,
				editionKey: 'win31',
				editionLabel: 'Windows 3.1',
				era: 'win31',
				chromeClass: 'vbe-era-win31',
				taskbarHeight: 0,
				titlebarHeight: 20,
				borderWidth: 3,
				cornerRadius: 0,
				centeredTitle: true,
				closeButtonWidth: 18,
				closeButtonHeight: 18,
			};
		case 1:
			return {
				editionId: 1,
				editionKey: 'win95',
				editionLabel: 'Windows 95',
				era: 'win9x',
				chromeClass: 'vbe-era-win9x',
				taskbarHeight: 28,
				titlebarHeight: 20,
				borderWidth: 3,
				cornerRadius: 0,
				centeredTitle: false,
				closeButtonWidth: 16,
				closeButtonHeight: 14,
			};
		case 2:
			return {
				editionId: 2,
				editionKey: 'win98',
				editionLabel: 'Windows 98',
				era: 'win9x',
				chromeClass: 'vbe-era-win9x',
				taskbarHeight: 28,
				titlebarHeight: 20,
				borderWidth: 3,
				cornerRadius: 0,
				centeredTitle: false,
				closeButtonWidth: 16,
				closeButtonHeight: 14,
			};
		case 3:
			return {
				editionId: 3,
				editionKey: 'winme',
				editionLabel: 'Windows Me',
				era: 'win9x',
				chromeClass: 'vbe-era-win9x',
				taskbarHeight: 28,
				titlebarHeight: 20,
				borderWidth: 3,
				cornerRadius: 0,
				centeredTitle: false,
				closeButtonWidth: 16,
				closeButtonHeight: 14,
			};
		case 4:
			return {
				editionId: 4,
				editionKey: 'winnt4',
				editionLabel: 'Windows NT 4.0',
				era: 'win9x',
				chromeClass: 'vbe-era-win9x',
				taskbarHeight: 28,
				titlebarHeight: 20,
				borderWidth: 3,
				cornerRadius: 0,
				centeredTitle: false,
				closeButtonWidth: 16,
				closeButtonHeight: 14,
			};
		case 5:
			return {
				editionId: 5,
				editionKey: 'win2000',
				editionLabel: 'Windows 2000',
				era: 'win9x',
				chromeClass: 'vbe-era-win9x',
				taskbarHeight: 28,
				titlebarHeight: 20,
				borderWidth: 3,
				cornerRadius: 0,
				centeredTitle: false,
				closeButtonWidth: 16,
				closeButtonHeight: 14,
			};
		case 6:
			return {
				editionId: 6,
				editionKey: 'winxp',
				editionLabel: 'Windows XP',
				era: 'winxp',
				chromeClass: 'vbe-era-winxp',
				taskbarHeight: 30,
				titlebarHeight: 28,
				borderWidth: 3,
				cornerRadius: 8,
				centeredTitle: false,
				closeButtonWidth: 21,
				closeButtonHeight: 21,
			};
		case 7:
			return {
				editionId: 7,
				editionKey: 'winvista',
				editionLabel: 'Windows Vista',
				era: 'win7',
				chromeClass: 'vbe-era-win7 vbe-era-winvista',
				taskbarHeight: 30,
				titlebarHeight: 30,
				borderWidth: 6,
				cornerRadius: 6,
				centeredTitle: false,
				closeButtonWidth: 47,
				closeButtonHeight: 20,
			};
		case 8:
			return {
				editionId: 8,
				editionKey: 'win7',
				editionLabel: 'Windows 7',
				era: 'win7',
				chromeClass: 'vbe-era-win7',
				taskbarHeight: 40,
				titlebarHeight: 28,
				borderWidth: 5,
				cornerRadius: 7,
				centeredTitle: false,
				closeButtonWidth: 49,
				closeButtonHeight: 20,
			};
		case 9:
			return {
				editionId: 9,
				editionKey: 'win8',
				editionLabel: 'Windows 8',
				era: 'win81',
				chromeClass: 'vbe-era-win81',
				taskbarHeight: 40,
				titlebarHeight: 28,
				borderWidth: 4,
				cornerRadius: 0,
				centeredTitle: true,
				closeButtonWidth: 45,
				closeButtonHeight: 20,
			};
		case 10:
			return {
				editionId: 10,
				editionKey: 'win81',
				editionLabel: 'Windows 8.1',
				era: 'win81',
				chromeClass: 'vbe-era-win81',
				taskbarHeight: 40,
				titlebarHeight: 28,
				borderWidth: 4,
				cornerRadius: 0,
				centeredTitle: true,
				closeButtonWidth: 45,
				closeButtonHeight: 20,
			};
		case 12:
			return {
				editionId: 12,
				editionKey: 'win11',
				editionLabel: 'Windows 11',
				era: 'win11',
				chromeClass: 'vbe-era-win11',
				taskbarHeight: 48,
				titlebarHeight: 32,
				borderWidth: 1,
				cornerRadius: 8,
				centeredTitle: false,
				closeButtonWidth: 46,
				closeButtonHeight: 32,
			};
		case 16:
			return {
				editionId: 16,
				editionKey: 'winnt31',
				editionLabel: 'Windows NT 3.1',
				era: 'win31',
				chromeClass: 'vbe-era-win31',
				taskbarHeight: 0,
				titlebarHeight: 18,
				borderWidth: 3,
				cornerRadius: 0,
				centeredTitle: true,
				closeButtonWidth: 18,
				closeButtonHeight: 18,
			};
		case 17:
			return {
				editionId: 17,
				editionKey: 'reactos',
				editionLabel: 'ReactOS',
				era: 'win9x',
				chromeClass: 'vbe-era-win9x',
				taskbarHeight: 28,
				titlebarHeight: 20,
				borderWidth: 3,
				cornerRadius: 0,
				centeredTitle: false,
				closeButtonWidth: 16,
				closeButtonHeight: 14,
			};
		case 18:
			return makeWinCeChrome(18, 'wince100', 'Windows CE 1.00');
		case 19:
			return makeWinCeChrome(19, 'wince200', 'Windows CE 2.0');
		case 20:
			return makeWinCeChrome(20, 'wince211', 'Windows CE 2.11');
		case 21:
			return makeWinCeChrome(21, 'wince3', 'Windows CE 3.0');
		case 22:
			return makeWinCeChrome(22, 'wince420', 'Windows CE .NET 4.20');
		case 23:
			return makeWinCeChrome(23, 'wince500', 'Windows CE 5.00');
		case 24:
			return makeWinCeChrome(24, 'wince600', 'Windows Embedded CE 6.00');
		case 25:
			return makeWinCeChrome(25, 'wince700', 'Windows Embedded Compact 7');
		case 26:
			return makeWinCeChrome(26, 'wince800', 'Windows Embedded Compact 2013');
		case 11:
		default:
			return {
				editionId: 11,
				editionKey: 'win10',
				editionLabel: 'Windows 10',
				era: 'win10',
				chromeClass: 'vbe-era-win10',
				taskbarHeight: 40,
				titlebarHeight: 32,
				borderWidth: 1,
				cornerRadius: 0,
				centeredTitle: false,
				closeButtonWidth: 46,
				closeButtonHeight: 32,
			};
	}
}

interface KnownVabBundlePreset {
	readonly id: VabBundleAppId;
	readonly title: string;
	readonly iconUrl: string;
	readonly defaultWidth: number;
	readonly defaultHeight: number;
	readonly guestPath: string;
	readonly aliases: readonly string[];
}

const KNOWN_VAB_BUNDLE_PRESETS: readonly KnownVabBundlePreset[] = Object.freeze([
	Object.freeze({
		id: 'vapp-dev-cpp',
		title: 'Dev-C++',
		iconUrl: '/icons/windows-real/apps/vapp-dev-cpp.png',
		defaultWidth: 960,
		defaultHeight: 640,
		guestPath: 'C:\\Dev-Cpp\\devcpp.exe',
		aliases: ['vapp-dev-cpp', 'dev-c++', 'dev-cpp', 'devcpp', 'devcpp.exe'],
	}),
	Object.freeze({
		id: 'vapp-notepadpp',
		title: 'Notepad++',
		iconUrl: '/icons/windows-real/apps/vapp-notepadpp.png',
		defaultWidth: 900,
		defaultHeight: 620,
		guestPath: 'C:\\Program Files\\Notepad++\\notepad++.exe',
		aliases: ['vapp-notepadpp', 'notepad++', 'notepadpp', 'notepad++.exe'],
	}),
	Object.freeze({
		id: 'vapp-idafree',
		title: 'IDA Free',
		iconUrl: '/icons/windows-real/apps/vapp-idafree.png',
		defaultWidth: 980,
		defaultHeight: 660,
		guestPath: 'C:\\Program Files\\IDA Free\\idag.exe',
		aliases: ['vapp-idafree', 'ida free', 'idafree', 'idag', 'idag.exe'],
	}),
	Object.freeze({
		id: 'vapp-audacity',
		title: 'Audacity',
		iconUrl: '/icons/windows-real/apps/vapp-audacity.png',
		defaultWidth: 940,
		defaultHeight: 620,
		guestPath: 'C:\\Program Files\\Audacity\\audacity.exe',
		aliases: ['vapp-audacity', 'audacity', 'audacity.exe'],
	}),
	Object.freeze({
		id: 'vapp-doom',
		title: 'DOOM',
		iconUrl: '/icons/windows-real/apps/vapp-doom.png',
		defaultWidth: 642,
		defaultHeight: 432,
		guestPath: 'C:\\doom\\doom.exe',
		aliases: ['vapp-doom', 'game-doom-win32', 'doom', 'doom.exe', 'freedoom'],
	}),
]);

function formatVabBundleTitle(bundleId: string): string {
	const withoutPrefix = bundleId.startsWith('vapp-') ? bundleId.slice('vapp-'.length) : bundleId;
	const base = withoutPrefix.split('@')[0] ?? withoutPrefix;
	const words = base
		.split(/[-_]+/)
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1));
	return words.length > 0 ? words.join(' ') : bundleId;
}

function buildVabBundleSpec(id: VabBundleAppId, preset?: KnownVabBundlePreset): ElectronWindowsAppSpec {
	const title = preset?.title ?? formatVabBundleTitle(id);
	const baseSlug = id.slice('vapp-'.length).split('@')[0] ?? 'app';
	return Object.freeze({
		id,
		title,
		launchMode: 'vab-bundle',
		bootUrl: `vab://${id}`,
		bootScriptUrl: null,
		iframeUrl: null,
		swUrl: null,
		manifestUrl: null,
		payloadUrls: Object.freeze([]),
		sourceUrl: null,
		licenseUrl: null,
		stampUrls: Object.freeze([]),
		iconUrl: preset?.iconUrl ?? `/icons/windows-real/apps/vapp-${baseSlug}.png`,
		defaultWidth: preset?.defaultWidth ?? 860,
		defaultHeight: preset?.defaultHeight ?? 580,
		minWidth: 360,
		minHeight: 240,
		guestPath: preset?.guestPath ?? `C:\\Program Files\\${title}\\${baseSlug}.exe`,
		backgroundColor: '#d4d0c8',
		aliases: preset ? Object.freeze([...preset.aliases]) : Object.freeze([id, baseSlug]),
	});
}

function normalizeElectronLookupToken(appIdOrCommand: string): string {
	return appIdOrCommand
		.replace(/[\u0000-\u001f\u007f]+/g, '')
		.trim()
		.replace(/^["']|["']$/g, '')
		.trim()
		.toLowerCase()
		.replace(/\s*\((vibeos(?:\s+suite)?|vibebox|vibedos(?:\s+suite)?)\)\s*$/i, '')
		.trim();
}

export function resolveVabBundleApp(appIdOrAlias: string): ElectronWindowsAppSpec | null {
	const lower = normalizeElectronLookupToken(appIdOrAlias);
	if (!lower) return null;
	const basename = lower.split(/[\\/]/).pop() ?? lower;
	const baseWithoutVer = lower.includes('@') ? lower.slice(0, lower.indexOf('@')) : lower;

	for (const preset of KNOWN_VAB_BUNDLE_PRESETS) {
		if (
			preset.id === lower ||
			preset.id === baseWithoutVer ||
			preset.guestPath.toLowerCase() === lower ||
			preset.aliases.includes(lower) ||
			preset.aliases.includes(basename)
		) {
			const resolvedId: VabBundleAppId = lower.startsWith('vapp-') ? (lower as VabBundleAppId) : preset.id;
			return buildVabBundleSpec(resolvedId, preset);
		}
	}

	if (lower.startsWith('vapp-') && lower.length > 'vapp-'.length) {
		return buildVabBundleSpec(lower as VabBundleAppId);
	}

	return null;
}

export function resolveElectronWindowsApp(appIdOrCommand: string): ElectronWindowsAppSpec | null {
	const lower = normalizeElectronLookupToken(appIdOrCommand);
	if (!lower) return null;
	if (lower in ELECTRON_WINDOWS_APPS) {
		return ELECTRON_WINDOWS_APPS[lower as ElectronWindowsBuiltinAppId];
	}
	const electronAppsMatch = lower.match(/[\\/]electron-apps[\\/](claude|vscode|cursor|opencode|antigravity|darkmatter|vesktop)(?:[\\/]|$)/);
	if (electronAppsMatch) {
		return ELECTRON_WINDOWS_APPS[electronAppsMatch[1] as ElectronWindowsBuiltinAppId];
	}
	const basename = lower.split(/[\\/]/).pop() ?? lower;
	for (const spec of ELECTRON_WINDOWS_APP_LIST) {
		if (spec.guestPath.toLowerCase() === lower) return spec;
		for (const alias of spec.aliases) {
			if (alias === lower || alias === basename) return spec;
		}
	}
	return resolveVabBundleApp(lower);
}

export function computeElectronResizeBounds(
	start: WindowBounds,
	dir: ResizeDirection,
	dx: number,
	dy: number,
	viewportWidth: number,
	viewportHeight: number,
	taskbarHeight: number,
	minWidth: number,
	minHeight: number
): WindowBounds {
	const anchorLeft = Math.round(start.x);
	const anchorTop = Math.round(start.y);
	const startW = Math.max(1, Math.round(start.width));
	const startH = Math.max(1, Math.round(start.height));
	const anchorRight = anchorLeft + startW;
	const anchorBottom = anchorTop + startH;

	const effMinW = Math.min(startW, Math.max(1, Math.round(minWidth)));
	const effMinH = Math.min(startH, Math.max(1, Math.round(minHeight)));
	const vpW = Math.max(effMinW, Math.round(viewportWidth));
	const maxBottom = Math.max(effMinH, Math.round(viewportHeight - taskbarHeight));

	const minLeft = Math.min(0, anchorLeft);
	const minTop = Math.min(0, anchorTop);
	const maxRight = Math.max(vpW, anchorRight);
	const maxBottomLimit = Math.max(maxBottom, anchorBottom);

	let left = anchorLeft;
	let top = anchorTop;
	let right = anchorRight;
	let bottom = anchorBottom;

	if (dir.includes('e')) {
		right = Math.min(maxRight, Math.max(anchorLeft + effMinW, Math.round(anchorRight + dx)));
	}
	if (dir.includes('s')) {
		bottom = Math.min(maxBottomLimit, Math.max(anchorTop + effMinH, Math.round(anchorBottom + dy)));
	}
	if (dir.includes('w')) {
		left = Math.max(minLeft, Math.min(anchorRight - effMinW, Math.round(anchorLeft + dx)));
	}
	if (dir.includes('n')) {
		top = Math.max(minTop, Math.min(anchorBottom - effMinH, Math.round(anchorTop + dy)));
	}

	return {
		x: left,
		y: top,
		width: right - left,
		height: bottom - top,
	};
}

export function clampWindowBounds(
	bounds: WindowBounds,
	viewportWidth: number,
	viewportHeight: number,
	metrics: Pick<WindowsEditionChromeMetrics, 'taskbarHeight' | 'titlebarHeight'>,
	minWidth = 360,
	minHeight = 240
): WindowBounds {
	const usableW = Math.max(minWidth, Math.floor(viewportWidth));
	const usableH = Math.max(minHeight, Math.floor(viewportHeight - metrics.taskbarHeight));
	const width = Math.min(usableW, Math.max(minWidth, Math.round(bounds.width)));
	const height = Math.min(usableH, Math.max(minHeight, Math.round(bounds.height)));
	const minVisibleX = Math.min(80, width);
	const minX = -(width - minVisibleX);
	const maxX = Math.max(0, usableW - minVisibleX);
	const maxY = Math.max(0, usableH - Math.max(metrics.titlebarHeight, 20));
	const x = Math.min(maxX, Math.max(minX, Math.round(bounds.x)));
	const y = Math.min(maxY, Math.max(0, Math.round(bounds.y)));
	return { x, y, width, height };
}

const STYLE_ELEMENT_ID = 'vbe-electron-windows-style';

const OVERLAY_CSS = `
.vbe-overlay-layer {
	position: absolute;
	inset: 0;
	pointer-events: none;
	overflow: hidden;
	z-index: 40;
	user-select: none;
	font-family: "Segoe UI", Tahoma, "MS Sans Serif", Arial, sans-serif;
}
.vbe-overlay-layer.vbe-dragging iframe {
	pointer-events: none !important;
}
.vbe-win,
.vbe-window {
	position: absolute;
	pointer-events: auto;
	display: flex;
	flex-direction: column;
	box-sizing: border-box;
	overflow: hidden;
	cursor: var(--vbe-cursor-arrow, default);
}
.vbe-win.vbe-minimized {
	display: none !important;
}
.vbe-win.vbe-maximized {
	border-radius: 0 !important;
}
.vbe-titlebar {
	position: relative;
	display: flex;
	align-items: center;
	flex-shrink: 0;
	box-sizing: border-box;
	cursor: var(--vbe-cursor-arrow, default);
	user-select: none;
	overflow: hidden;
}
.vbe-titlebar-icon {
	width: 16px;
	height: 16px;
	object-fit: contain;
	flex-shrink: 0;
	margin-right: 6px;
	pointer-events: auto;
	cursor: var(--vbe-cursor-arrow, default);
}
.vbe-titlebar-title {
	flex: 1 1 auto;
	min-width: 0;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
	font-size: 12px;
	line-height: 1;
	pointer-events: none;
}
.vbe-caption-buttons {
	display: flex;
	align-items: center;
	flex-shrink: 0;
	margin-left: auto;
}
.vbe-cap-btn {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	box-sizing: border-box;
	padding: 0;
	margin: 0;
	border: 0;
	background: transparent;
	color: inherit;
	font-family: inherit;
	font-size: 11px;
	line-height: 1;
	cursor: var(--vbe-cursor-arrow, default) !important;
	outline: none;
}
.vbe-cap-svg {
	display: block;
	pointer-events: none;
	flex-shrink: 0;
}
.vbe-body {
	position: relative;
	flex: 1 1 auto;
	min-height: 0;
	overflow: hidden;
	display: flex;
	flex-direction: column;
	cursor: var(--vbe-cursor-arrow, default);
}
.vbe-iframe,
.vbe-frame {
	position: absolute;
	inset: 0;
	width: 100%;
	height: 100%;
	border: 0;
	display: block;
	cursor: var(--vbe-cursor-arrow, default);
}
.vbe-boot-status {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: 8px;
	width: 100%;
	height: 100%;
	color: #d8dee9;
	font-size: 12px;
	text-align: center;
	padding: 16px;
	box-sizing: border-box;
}

/* 8-edge resize handles */
.vbe-resize {
	position: absolute;
	z-index: 10;
	pointer-events: auto;
}
.vbe-win.vbe-maximized .vbe-resize {
	display: none;
}
.vbe-resize-n { top: 0; left: 6px; right: 6px; height: 5px; cursor: var(--vbe-cursor-sizens, ns-resize) !important; }
.vbe-resize-s { bottom: 0; left: 6px; right: 6px; height: 5px; cursor: var(--vbe-cursor-sizens, ns-resize) !important; }
.vbe-resize-w { left: 0; top: 6px; bottom: 6px; width: 5px; cursor: var(--vbe-cursor-sizewe, ew-resize) !important; }
.vbe-resize-e { right: 0; top: 6px; bottom: 6px; width: 5px; cursor: var(--vbe-cursor-sizewe, ew-resize) !important; }
.vbe-resize-nw { top: 0; left: 0; width: 8px; height: 8px; cursor: var(--vbe-cursor-sizenwse, nwse-resize) !important; }
.vbe-resize-ne { top: 0; right: 0; width: 8px; height: 8px; cursor: var(--vbe-cursor-sizenesw, nesw-resize) !important; }
.vbe-resize-sw { bottom: 0; left: 0; width: 8px; height: 8px; cursor: var(--vbe-cursor-sizenesw, nesw-resize) !important; }
.vbe-resize-se { bottom: 0; right: 0; width: 8px; height: 8px; cursor: var(--vbe-cursor-sizenwse, nwse-resize) !important; }

/* Minimized tray strip (bottom-left above taskbar) */
.vbe-min-tray {
	position: absolute;
	left: 8px;
	display: flex;
	flex-wrap: wrap;
	gap: 4px;
	pointer-events: none;
	z-index: 9999;
}
.vbe-min-pill {
	pointer-events: auto;
	display: inline-flex;
	align-items: center;
	gap: 6px;
	padding: 3px 8px;
	font-size: 11px;
	font-family: inherit;
	color: #f0f0f0;
	background: rgba(24, 28, 36, 0.9);
	border: 1px solid rgba(255, 255, 255, 0.22);
	border-radius: 3px;
	cursor: var(--vbe-cursor-arrow, default) !important;
}
.vbe-min-pill:hover {
	background: rgba(44, 52, 66, 0.95);
}
.vbe-min-pill img {
	width: 14px;
	height: 14px;
	object-fit: contain;
}

/* Windows 1.01 / 2.03 classic blue titlebar */
.vbe-era-win101 {
	background: #ffffff;
	border: 2px solid #000000;
	box-shadow: 2px 2px 0 rgba(0, 0, 0, 0.35);
}
.vbe-era-win101 .vbe-titlebar {
	height: 20px;
	padding: 0 2px;
	background: #0000a8;
	color: #ffffff;
	border-bottom: 1px solid #000000;
}
.vbe-era-win101.vbe-inactive .vbe-titlebar {
	background: #ffffff;
	color: #000000;
}
.vbe-era-win101 .vbe-titlebar-title {
	text-align: center;
	font-family: "Courier New", monospace;
	font-weight: 700;
	font-size: 12px;
}
.vbe-era-win101 .vbe-cap-btn {
	width: 18px;
	height: 18px;
	background: #c0c0c0;
	color: #000000;
	border: 1px solid #000000;
	margin-left: 1px;
}

/* Windows 3.0 / 3.1 classic 1px #000 border, #C0C0C0 frame, solid #000080 titlebar */
.vbe-era-win31 {
	background: #c0c0c0;
	padding: 2px;
	border: 1px solid #000000;
	box-shadow: inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080;
}
.vbe-era-win31 .vbe-titlebar {
	height: 20px;
	padding: 0 1px;
	background: #000080;
	color: #ffffff;
	border-bottom: 1px solid #000000;
}
.vbe-era-win31.vbe-inactive .vbe-titlebar {
	background: #ffffff;
	color: #000000;
}
.vbe-era-win31 .vbe-titlebar-title {
	text-align: center;
	font-family: "MS Sans Serif", Tahoma, Arial, sans-serif;
	font-weight: 700;
	font-size: 11px;
}
.vbe-era-win31 .vbe-cap-btn {
	width: 18px;
	height: 18px;
	background: #c0c0c0;
	color: #000000;
	border: 1px solid #000000;
	margin-left: 1px;
}
.vbe-era-win31 .vbe-cap-btn:active {
	background: #808080;
	color: #ffffff;
}
.vbe-era-win31 .vbe-body {
	border: 1px solid #000000;
	border-top: 0;
}

/* Windows 95 / 98 / Me / NT 4.0 / 2000 (98.css 2-layer 3D bevel) */
.vbe-era-win9x {
	background: #c0c0c0;
	padding: 3px;
	border: 0;
	box-shadow: inset -1px -1px #0a0a0a, inset 1px 1px #dfdfdf, inset -2px -2px #808080, inset 2px 2px #ffffff;
}
.vbe-era-win9x[data-vbe-edition-key="winme"],
.vbe-era-win9x[data-vbe-edition-key="win2000"] {
	background: #d4d0c8;
	box-shadow: inset -1px -1px #404040, inset 1px 1px #d4d0c8, inset -2px -2px #808080, inset 2px 2px #ffffff;
}
.vbe-era-win9x .vbe-titlebar {
	height: 20px;
	padding: 0 2px 0 3px;
	margin-bottom: 2px;
	background: linear-gradient(90deg, #000080 0%, #1084d0 100%);
	color: #ffffff;
}
.vbe-era-win9x[data-vbe-edition-key="win95"] .vbe-titlebar,
.vbe-era-win9x[data-vbe-edition-key="winnt4"] .vbe-titlebar {
	background: #000080;
	color: #ffffff;
}
.vbe-era-win9x[data-vbe-edition-key="winme"] .vbe-titlebar,
.vbe-era-win9x[data-vbe-edition-key="win2000"] .vbe-titlebar {
	background: linear-gradient(90deg, #0a246a 0%, #a6caf0 100%);
	color: #ffffff;
}
.vbe-era-win9x.vbe-inactive .vbe-titlebar {
	background: linear-gradient(90deg, #808080 0%, #b5b5b5 100%);
	color: #d4d0c8;
}
.vbe-era-win9x.vbe-inactive[data-vbe-edition-key="win95"] .vbe-titlebar,
.vbe-era-win9x.vbe-inactive[data-vbe-edition-key="winnt4"] .vbe-titlebar {
	background: #808080;
	color: #c0c0c0;
}
.vbe-era-win9x.vbe-inactive[data-vbe-edition-key="winme"] .vbe-titlebar,
.vbe-era-win9x.vbe-inactive[data-vbe-edition-key="win2000"] .vbe-titlebar {
	background: linear-gradient(90deg, #808080 0%, #c0c0c0 100%);
	color: #d4d0c8;
}
.vbe-era-win9x .vbe-titlebar-title {
	font-family: "MS Sans Serif", Tahoma, Arial, sans-serif;
	font-weight: 700;
	font-size: 11px;
	letter-spacing: 0;
}
.vbe-era-win9x[data-vbe-edition-key="win2000"] .vbe-titlebar-title {
	font-family: Tahoma, "MS Sans Serif", Arial, sans-serif;
}
.vbe-era-win9x .vbe-cap-btn {
	width: 16px;
	height: 14px;
	background: #c0c0c0;
	color: #000000;
	border: 0;
	box-shadow: inset -1px -1px #0a0a0a, inset 1px 1px #ffffff, inset -2px -2px #808080, inset 2px 2px #dfdfdf;
	margin-left: 0;
}
.vbe-era-win9x[data-vbe-edition-key="winme"] .vbe-cap-btn,
.vbe-era-win9x[data-vbe-edition-key="win2000"] .vbe-cap-btn {
	background: #d4d0c8;
	box-shadow: inset -1px -1px #404040, inset 1px 1px #ffffff, inset -2px -2px #808080, inset 2px 2px #d4d0c8;
}
.vbe-era-win9x .vbe-cap-close {
	margin-left: 2px;
}
.vbe-era-win9x .vbe-cap-btn:active {
	box-shadow: inset -1px -1px #ffffff, inset 1px 1px #0a0a0a, inset -2px -2px #dfdfdf, inset 2px 2px #808080;
	padding: 1px 0 0 1px;
}
.vbe-era-win9x .vbe-body {
	border-top: 1px solid #808080;
	border-left: 1px solid #808080;
	border-right: 1px solid #ffffff;
	border-bottom: 1px solid #ffffff;
}

/* Windows XP Luna (XP.css 8px top-rounded Luna Blue + 5-stop glossy titlebar + 21x21 buttons) */
.vbe-era-winxp {
	background: #ece9d8;
	border: 3px solid #0054e3;
	border-top-width: 0;
	border-radius: 8px 8px 0 0;
	box-shadow: inset -1px -1px #00138c, inset 1px 1px #0831d9, 0 4px 16px rgba(0, 0, 0, 0.44);
}
.vbe-era-winxp.vbe-inactive {
	border-color: #7a96df;
	box-shadow: inset -1px -1px #526ab0, inset 1px 1px #9db9eb, 0 4px 12px rgba(0, 0, 0, 0.3);
}
.vbe-era-winxp .vbe-titlebar {
	height: 28px;
	padding: 0 5px 0 6px;
	background: linear-gradient(180deg, #0058ee 0%, #3593ff 4%, #288eff 18%, #127dff 44%, #036ffc 100%);
	color: #ffffff;
	border-top: 1px solid #0831d9;
	border-bottom: 1px solid #003599;
	border-radius: 6px 6px 0 0;
}
.vbe-era-winxp.vbe-inactive .vbe-titlebar {
	background: linear-gradient(180deg, #7697e7 0%, #9eb8f3 4%, #8aa7eb 18%, #7b96e0 44%, #6a86d6 100%);
	color: #d8e4f8;
	border-top-color: #6b86d4;
	border-bottom-color: #5b75c4;
}
.vbe-era-winxp .vbe-titlebar-title {
	font-family: "Trebuchet MS", Tahoma, "Segoe UI", Arial, sans-serif;
	font-weight: 700;
	font-size: 13px;
	text-shadow: 1px 1px #0a1883;
}
.vbe-era-winxp.vbe-inactive .vbe-titlebar-title {
	text-shadow: none;
}
.vbe-era-winxp .vbe-cap-btn {
	width: 21px;
	height: 21px;
	margin-left: 2px;
	border-radius: 3px;
	border: 1px solid #ffffff;
	color: #ffffff;
	background: linear-gradient(135deg, #62a5ff 0%, #2468ec 46%, #1449c7 100%);
	box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.55), inset -1px -1px 2px rgba(0, 20, 110, 0.55);
}
.vbe-era-winxp .vbe-cap-btn:hover {
	filter: brightness(1.14);
}
.vbe-era-winxp .vbe-cap-btn:active {
	filter: brightness(0.9);
}
.vbe-era-winxp .vbe-cap-close {
	background: linear-gradient(135deg, #f39583 0%, #e0432d 48%, #c22814 100%);
	box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.55), inset -1px -1px 2px rgba(120, 15, 5, 0.55);
}
.vbe-era-winxp.vbe-inactive .vbe-cap-btn {
	opacity: 0.72;
}

/* Windows Vista / 7 Aero (7.css glass outer frame, specular highlight, streaks, unified caption pill) */
.vbe-era-win7 {
	background-color: rgba(185, 214, 240, 0.52);
	background-image:
		linear-gradient(
			135deg,
			rgba(255, 255, 255, 0.36) 0%,
			rgba(255, 255, 255, 0.06) 24%,
			rgba(255, 255, 255, 0.28) 38%,
			rgba(255, 255, 255, 0.04) 52%,
			rgba(255, 255, 255, 0.22) 72%,
			rgba(255, 255, 255, 0.04) 100%
		),
		linear-gradient(180deg, rgba(255, 255, 255, 0.35) 0%, rgba(165, 204, 238, 0.22) 28px, rgba(165, 204, 238, 0.14) 100%);
	backdrop-filter: blur(5px);
	-webkit-backdrop-filter: blur(5px);
	padding: 0 6px 6px 6px;
	border: 1px solid rgba(0, 0, 0, 0.68);
	border-radius: 6px;
	box-shadow:
		inset 0 0 0 1px rgba(255, 255, 255, 0.65),
		0 0 0 1px rgba(0, 0, 0, 0.16),
		0 8px 24px rgba(0, 0, 0, 0.42),
		0 2px 6px rgba(0, 0, 0, 0.26);
}
.vbe-era-win7.vbe-inactive {
	background-color: rgba(215, 228, 242, 0.42);
	border-color: rgba(0, 0, 0, 0.46);
	box-shadow:
		inset 0 0 0 1px rgba(255, 255, 255, 0.52),
		0 4px 14px rgba(0, 0, 0, 0.26);
}
.vbe-era-win7.vbe-inactive .vbe-titlebar-title {
	color: rgba(0, 0, 0, 0.68);
	text-shadow: 0 0 6px rgba(255, 255, 255, 0.72);
}
.vbe-era-win7 .vbe-titlebar {
	height: 30px;
	padding: 0 0 0 2px;
	color: #000000;
	overflow: visible;
}
.vbe-era-win7 .vbe-titlebar-title {
	font-family: "Segoe UI", Tahoma, Arial, sans-serif;
	font-size: 12px;
	font-weight: 400;
	color: #000000;
	text-shadow: 0 0 8px #ffffff, 0 0 4px #ffffff, 0 0 2px #ffffff;
}
.vbe-era-win7 .vbe-caption-buttons {
	align-self: flex-start;
	margin-top: 0;
	border: 1px solid rgba(0, 0, 0, 0.56);
	border-top: 0;
	border-radius: 0 0 5px 5px;
	overflow: hidden;
	box-shadow: 0 1px 0 rgba(255, 255, 255, 0.6), inset 0 0 0 1px rgba(255, 255, 255, 0.35);
}
.vbe-era-win7 .vbe-cap-btn {
	height: 20px;
	color: #ffffff;
	background: linear-gradient(
		180deg,
		rgba(255, 255, 255, 0.52) 0%,
		rgba(195, 218, 240, 0.32) 48%,
		rgba(86, 118, 148, 0.44) 50%,
		rgba(128, 162, 194, 0.38) 100%
	);
	border-right: 1px solid rgba(0, 0, 0, 0.42);
	box-shadow: inset 1px 0 0 rgba(255, 255, 255, 0.32), inset -1px 0 0 rgba(255, 255, 255, 0.18);
	transition: background 120ms ease, box-shadow 120ms ease;
}
.vbe-era-win7 .vbe-cap-btn .vbe-cap-svg {
	filter: drop-shadow(0 1px 1px rgba(0, 0, 0, 0.72));
}
.vbe-era-win7 .vbe-cap-min {
	width: 29px;
}
.vbe-era-win7 .vbe-cap-max {
	width: 27px;
}
.vbe-era-win7 .vbe-cap-min:hover,
.vbe-era-win7 .vbe-cap-max:hover {
	background: linear-gradient(
		180deg,
		rgba(218, 244, 255, 0.92) 0%,
		rgba(116, 206, 255, 0.85) 48%,
		rgba(32, 142, 224, 0.92) 50%,
		rgba(76, 192, 252, 0.92) 100%
	);
	box-shadow: inset 0 0 6px rgba(170, 240, 255, 0.95), 0 0 8px rgba(72, 195, 255, 0.75);
}
.vbe-era-win7 .vbe-cap-close {
	width: 47px;
	border-right: 0;
	background: linear-gradient(
		180deg,
		#eca196 0%,
		#d74b3e 48%,
		#b42014 50%,
		#ce3729 100%
	);
	box-shadow: inset 1px 0 0 rgba(255, 255, 255, 0.35), inset 0 -1px 2px rgba(255, 190, 175, 0.35);
}
.vbe-era-win7 .vbe-cap-close:hover {
	background: linear-gradient(
		180deg,
		#ffb4a8 0%,
		#f24c3c 48%,
		#c9150a 50%,
		#e83222 100%
	);
	box-shadow: inset 0 0 6px rgba(255, 190, 178, 0.95), 0 0 10px rgba(235, 45, 25, 0.85);
}
.vbe-era-win7.vbe-inactive .vbe-cap-close {
	background: linear-gradient(
		180deg,
		rgba(255, 255, 255, 0.45) 0%,
		rgba(185, 200, 215, 0.3) 48%,
		rgba(110, 126, 142, 0.35) 50%,
		rgba(145, 162, 178, 0.32) 100%
	);
}
.vbe-era-win7 .vbe-body {
	border: 1px solid rgba(35, 58, 82, 0.72);
	box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.45);
}
/* Windows 7 exact metrics from rust/crates/vibe-box/src/win_exact_metrics.rs (leaves Vista unchanged). */
.vbe-era-win7:not(.vbe-era-winvista) {
	padding: 0 5px 5px 5px;
	border-radius: 7px;
}
.vbe-era-win7:not(.vbe-era-winvista) .vbe-titlebar {
	height: 28px;
}
.vbe-era-win7:not(.vbe-era-winvista) .vbe-cap-max {
	width: 29px;
}
.vbe-era-win7:not(.vbe-era-winvista) .vbe-cap-close {
	width: 49px;
}

/* Windows 8 / 8.1 Metro square 1px border, flat titlebar, centered title, 28x20 + 45x20 #C75050 Close */
.vbe-era-win81 {
	background: #6da4d6;
	padding: 0 4px 4px 4px;
	border: 1px solid #4878a4;
	border-radius: 0;
	box-shadow: 0 6px 20px rgba(0, 0, 0, 0.32);
}
.vbe-era-win81.vbe-inactive {
	background: #ebebeb;
	border-color: #b8b8b8;
}
.vbe-era-win81 .vbe-titlebar {
	height: 28px;
	padding: 0 2px;
	background: #6da4d6;
	color: #111111;
}
.vbe-era-win81.vbe-inactive .vbe-titlebar {
	background: #ebebeb;
	color: #666666;
}
.vbe-era-win81.vbe-inactive .vbe-cap-btn {
	color: #666666;
}
.vbe-era-win81 .vbe-titlebar-title {
	position: absolute;
	left: 28px;
	right: 108px;
	text-align: center;
	font-family: "Segoe UI", Tahoma, Arial, sans-serif;
	font-size: 12px;
	font-weight: 400;
}
.vbe-era-win81 .vbe-caption-buttons {
	align-self: flex-start;
}
.vbe-era-win81 .vbe-cap-btn {
	width: 28px;
	height: 20px;
	color: #111111;
}
.vbe-era-win81 .vbe-cap-btn:hover {
	background: #3665b3;
	color: #ffffff;
}
.vbe-era-win81 .vbe-cap-close {
	width: 45px;
	height: 20px;
	background: #c75050;
	color: #ffffff;
}
.vbe-era-win81 .vbe-cap-close:hover {
	background: #e04343;
}
.vbe-era-win81.vbe-inactive .vbe-cap-close {
	background: #bcbcbc;
	color: #ffffff;
}
.vbe-era-win81 .vbe-body {
	border: 1px solid #4f7ea8;
}

/* Windows 10 Fluent square 1px border, 32px white titlebar, 46x32 Segoe MDL2 buttons */
.vbe-era-win10 {
	background: #ffffff;
	border: 1px solid #1883d7;
	border-radius: 0;
	box-shadow: 0 8px 28px rgba(0, 0, 0, 0.3);
}
.vbe-era-win10.vbe-inactive {
	border-color: #aaaaaa;
}
.vbe-era-win10 .vbe-titlebar {
	height: 32px;
	padding-left: 8px;
	background: #ffffff;
	color: #000000;
	border-bottom: 1px solid #e5e5e5;
}
.vbe-era-win10.vbe-inactive .vbe-titlebar {
	color: #999999;
}
.vbe-era-win10 .vbe-titlebar-title {
	font-family: "Segoe UI", Tahoma, Arial, sans-serif;
	font-size: 12px;
	font-weight: 400;
}
.vbe-era-win10 .vbe-cap-btn {
	width: 46px;
	height: 32px;
	color: #000000;
	transition: background-color 80ms ease, color 80ms ease;
}
.vbe-era-win10.vbe-inactive .vbe-cap-btn {
	color: #999999;
}
.vbe-era-win10 .vbe-cap-btn:hover {
	background: #e5e5e5;
	color: #000000;
}
.vbe-era-win10 .vbe-cap-close:hover {
	background: #e81123;
	color: #ffffff;
}

/* Windows 11 WinUI 3 8px rounded Mica frame, 1px hairline, 32px titlebar, 46x32 Fluent buttons */
.vbe-era-win11 {
	background: rgba(243, 243, 243, 0.94);
	backdrop-filter: blur(20px) saturate(1.2);
	-webkit-backdrop-filter: blur(20px) saturate(1.2);
	border: 1px solid rgba(0, 0, 0, 0.09);
	border-radius: 8px;
	box-shadow: 0 8px 32px rgba(0, 0, 0, 0.18);
}
.vbe-era-win11.vbe-inactive {
	background: rgba(248, 248, 248, 0.96);
	box-shadow: 0 4px 18px rgba(0, 0, 0, 0.12);
}
.vbe-era-win11 .vbe-titlebar {
	height: 32px;
	padding-left: 10px;
	background: rgba(243, 243, 243, 0.96);
	color: #1c1c1c;
	border-bottom: 1px solid rgba(0, 0, 0, 0.06);
}
.vbe-era-win11.vbe-inactive .vbe-titlebar {
	background: rgba(248, 248, 248, 0.98);
	color: #888888;
}
.vbe-era-win11 .vbe-titlebar-title {
	font-family: "Segoe UI Variable", "Segoe UI", Tahoma, Arial, sans-serif;
	font-size: 12px;
	font-weight: 400;
}
.vbe-era-win11 .vbe-cap-btn {
	width: 46px;
	height: 32px;
	color: #1c1c1c;
	transition: background-color 80ms ease, color 80ms ease;
}
.vbe-era-win11.vbe-inactive .vbe-cap-btn {
	color: #888888;
}
.vbe-era-win11 .vbe-cap-btn:hover {
	background: rgba(0, 0, 0, 0.05);
	color: #000000;
}
.vbe-era-win11 .vbe-cap-close {
	border-top-right-radius: 7px;
}
.vbe-era-win11.vbe-maximized .vbe-cap-close {
	border-top-right-radius: 0;
}
.vbe-era-win11 .vbe-cap-close:hover {
	background: #c42b1c;
	color: #ffffff;
}
`;

export type CaptionGlyphKind = 'min' | 'max' | 'restore' | 'close';

export function buildCaptionButtonSvg(era: WindowsChromeEra, kind: CaptionGlyphKind): string {
	switch (era) {
		case 'win101':
		case 'win31': {
			switch (kind) {
				case 'min':
					return '<svg class="vbe-cap-svg" width="9" height="9" viewBox="0 0 9 9" aria-hidden="true" focusable="false" shape-rendering="crispEdges"><polygon points="1,3 8,3 4.5,7" fill="currentColor"/></svg>';
				case 'max':
					return '<svg class="vbe-cap-svg" width="9" height="9" viewBox="0 0 9 9" aria-hidden="true" focusable="false" shape-rendering="crispEdges"><polygon points="4.5,2 8,6 1,6" fill="currentColor"/></svg>';
				case 'restore':
					return '<svg class="vbe-cap-svg" width="9" height="9" viewBox="0 0 9 9" aria-hidden="true" focusable="false" shape-rendering="crispEdges"><polygon points="4.5,1 7.5,4 1.5,4" fill="currentColor"/><polygon points="1.5,5 7.5,5 4.5,8" fill="currentColor"/></svg>';
				case 'close':
					return '<svg class="vbe-cap-svg" width="9" height="9" viewBox="0 0 9 9" aria-hidden="true" focusable="false" shape-rendering="crispEdges"><rect x="1" y="4" width="7" height="1.5" fill="currentColor"/></svg>';
			}
		}
		case 'win9x': {
			switch (kind) {
				case 'min':
					return '<svg class="vbe-cap-svg" width="9" height="9" viewBox="0 0 9 9" aria-hidden="true" focusable="false" shape-rendering="crispEdges"><rect x="1" y="6" width="6" height="2" fill="currentColor"/></svg>';
				case 'max':
					return '<svg class="vbe-cap-svg" width="9" height="9" viewBox="0 0 9 9" aria-hidden="true" focusable="false" shape-rendering="crispEdges"><path d="M0 0h9v9H0V0zm1 2v6h7V2H1z" fill="currentColor" fill-rule="evenodd"/></svg>';
				case 'restore':
					return '<svg class="vbe-cap-svg" width="9" height="9" viewBox="0 0 9 9" aria-hidden="true" focusable="false" shape-rendering="crispEdges"><path d="M2 0h7v6H7v3H0V3h2V0zm1 2v1h4v2h1V2H3zM1 5v3h5V5H1z" fill="currentColor" fill-rule="evenodd"/></svg>';
				case 'close':
					return '<svg class="vbe-cap-svg" width="8" height="7" viewBox="0 0 8 7" aria-hidden="true" focusable="false" shape-rendering="crispEdges"><path d="M0 0h2v1h1v1h2V1h1V0h2v1H7v1H6v1H5v1h1v1h1v1h1v1H6V6H5V5H3v1H2v1H0V6h1V5h1V4h1V3H2V2H1V1H0V0z" fill="currentColor"/></svg>';
			}
		}
		case 'winxp': {
			switch (kind) {
				case 'min':
					return '<svg class="vbe-cap-svg" width="13" height="13" viewBox="0 0 13 13" aria-hidden="true" focusable="false"><rect x="2" y="9" width="7" height="2.2" rx="0.4" fill="currentColor"/></svg>';
				case 'max':
					return '<svg class="vbe-cap-svg" width="13" height="13" viewBox="0 0 13 13" aria-hidden="true" focusable="false"><path d="M2 2h9v9H2V2zm1.5 2.5v5h6v-5h-6z" fill="currentColor" fill-rule="evenodd"/></svg>';
				case 'restore':
					return '<svg class="vbe-cap-svg" width="13" height="13" viewBox="0 0 13 13" aria-hidden="true" focusable="false"><path d="M4.5 1.5h7v7h-2v3h-7v-7h2v-3zm1.5 2v1h3.5v2.5H10V3.5H6zM3.5 6.5V10H8V6.5H3.5z" fill="currentColor" fill-rule="evenodd"/></svg>';
				case 'close':
					return '<svg class="vbe-cap-svg" width="13" height="13" viewBox="0 0 13 13" aria-hidden="true" focusable="false"><path d="M2.6 2.6l7.8 7.8M10.4 2.6l-7.8 7.8" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/></svg>';
			}
		}
		case 'win7': {
			switch (kind) {
				case 'min':
					return '<svg class="vbe-cap-svg" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><rect x="1" y="7" width="8" height="2" rx="0.4" fill="currentColor" stroke="rgba(0,0,0,0.45)" stroke-width="0.5"/></svg>';
				case 'max':
					return '<svg class="vbe-cap-svg" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M1 1h8v8H1V1zm1.5 2v4.5h5V3h-5z" fill="currentColor" fill-rule="evenodd" stroke="rgba(0,0,0,0.45)" stroke-width="0.5"/></svg>';
				case 'restore':
					return '<svg class="vbe-cap-svg" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M3 1h6v6H7v2H1V3h2V1zm1.2 1.8V3h3v2.5h.6V2.8H4.2zM2.2 4.8v3h3.6v-3H2.2z" fill="currentColor" fill-rule="evenodd" stroke="rgba(0,0,0,0.45)" stroke-width="0.4"/></svg>';
				case 'close':
					return '<svg class="vbe-cap-svg" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"/></svg>';
			}
		}
		case 'win81': {
			switch (kind) {
				case 'min':
					return '<svg class="vbe-cap-svg" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><rect x="1" y="7" width="8" height="1.5" fill="currentColor"/></svg>';
				case 'max':
					return '<svg class="vbe-cap-svg" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M1 1h8v8H1V1zm1 2v5h6V3H2z" fill="currentColor" fill-rule="evenodd"/></svg>';
				case 'restore':
					return '<svg class="vbe-cap-svg" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M3 1h6v6H7v2H1V3h2V1zm1 2v1h3v2h1V3H4zM2 5v3h4V5H2z" fill="currentColor" fill-rule="evenodd"/></svg>';
				case 'close':
					return '<svg class="vbe-cap-svg" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" stroke-width="1.5"/></svg>';
			}
		}
		case 'win11': {
			switch (kind) {
				case 'min':
					return '<svg class="vbe-cap-svg" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><line x1="0" y1="5.5" x2="10" y2="5.5" stroke="currentColor" stroke-width="1"/></svg>';
				case 'max':
					return '<svg class="vbe-cap-svg" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><rect x="0.5" y="0.5" width="9" height="9" rx="1" ry="1" fill="none" stroke="currentColor" stroke-width="1"/></svg>';
				case 'restore':
					return '<svg class="vbe-cap-svg" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M2.5 2.5V1.2A0.7 0.7 0 0 1 3.2 0.5h5.6a0.7 0.7 0 0 1 0.7 0.7v5.6a0.7 0.7 0 0 1-0.7 0.7H7.5" fill="none" stroke="currentColor" stroke-width="1"/><rect x="0.5" y="2.5" width="7" height="7" rx="0.8" ry="0.8" fill="none" stroke="currentColor" stroke-width="1"/></svg>';
				case 'close':
					return '<svg class="vbe-cap-svg" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M0.5 0.5l9 9M9.5 0.5l-9 9" stroke="currentColor" stroke-width="1"/></svg>';
			}
		}
		case 'win10':
		default: {
			switch (kind) {
				case 'min':
					return '<svg class="vbe-cap-svg" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><line x1="0" y1="5.5" x2="10" y2="5.5" stroke="currentColor" stroke-width="1"/></svg>';
				case 'max':
					return '<svg class="vbe-cap-svg" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><rect x="0.5" y="0.5" width="9" height="9" fill="none" stroke="currentColor" stroke-width="1"/></svg>';
				case 'restore':
					return '<svg class="vbe-cap-svg" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M2.5 2.5V0.5h7v7h-2M0.5 2.5h7v7h-7z" fill="none" stroke="currentColor" stroke-width="1"/></svg>';
				case 'close':
					return '<svg class="vbe-cap-svg" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M0.5 0.5l9 9M9.5 0.5l-9 9" stroke="currentColor" stroke-width="1"/></svg>';
			}
		}
	}
}

function ensureOverlayStyles(doc: Document): void {
	if (!doc.head || typeof doc.getElementById !== 'function') return;
	if (doc.getElementById(STYLE_ELEMENT_ID)) return;
	const style = doc.createElement('style');
	style.id = STYLE_ELEMENT_ID;
	style.textContent = OVERLAY_CSS;
	doc.head.appendChild(style);
}

export type ResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export function cursorShapeForResizeDir(
	dir: ResizeDirection
): 'sizens' | 'sizewe' | 'sizenwse' | 'sizenesw' {
	switch (dir) {
		case 'n':
		case 's':
			return 'sizens';
		case 'e':
		case 'w':
			return 'sizewe';
		case 'nw':
		case 'se':
			return 'sizenwse';
		case 'ne':
		case 'sw':
			return 'sizenesw';
	}
}

function setCssCustomProperty(el: HTMLElement, name: string, value: string): void {
	if (!el.style) return;
	if (typeof el.style.setProperty === 'function') {
		el.style.setProperty(name, value);
	} else {
		(el.style as unknown as Record<string, string>)[name] = value;
	}
}

function applyEditionCursorVarsToElement(el: HTMLElement, vars: EditionCursorCssVars): void {
	setCssCustomProperty(el, '--vbe-cursor-arrow', vars.arrow);
	setCssCustomProperty(el, '--vbe-cursor-ibeam', vars.ibeam);
	setCssCustomProperty(el, '--vbe-cursor-hand', vars.hand);
	setCssCustomProperty(el, '--vbe-cursor-sizens', vars.sizens);
	setCssCustomProperty(el, '--vbe-cursor-sizewe', vars.sizewe);
	setCssCustomProperty(el, '--vbe-cursor-sizenwse', vars.sizenwse);
	setCssCustomProperty(el, '--vbe-cursor-sizenesw', vars.sizenesw);
	setCssCustomProperty(el, '--vbe-cursor-wait', vars.wait);
}

function isTextInputTarget(target: EventTarget | null): boolean {
	if (!target || typeof target !== 'object') return false;
	const el = target as Partial<HTMLElement> & { type?: string };
	const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
	if (tag === 'TEXTAREA') return true;
	if (tag === 'INPUT') {
		const t = typeof el.type === 'string' ? el.type.toLowerCase() : 'text';
		return (
			t === '' ||
			t === 'text' ||
			t === 'search' ||
			t === 'url' ||
			t === 'email' ||
			t === 'password' ||
			t === 'number'
		);
	}
	if (typeof el.getAttribute === 'function' && el.getAttribute('contenteditable') === 'true') {
		return true;
	}
	return false;
}

function isLinkTarget(target: EventTarget | null): boolean {
	if (!target || typeof target !== 'object') return false;
	const el = target as Partial<HTMLElement>;
	const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
	if (tag === 'A') return true;
	if (typeof el.getAttribute === 'function' && el.getAttribute('role') === 'link') {
		return true;
	}
	return false;
}

const ELECTRON_IFRAME_ALLOW = 'clipboard-read; clipboard-write; fullscreen';

/**
 * Returns true if `url` resolves to the host vibeOS shell root (for example `/` or `/index.html`),
 * which would embed a recursive vibeOS-inside-vibeOS desktop inside an Electron app window.
 */
export function isRecursiveVibeOsUrl(url: string, baseHref?: string): boolean {
	const raw = url.trim();
	if (!raw) return false;
	const lower = raw.toLowerCase();
	if (
		lower === 'about:blank' ||
		lower.startsWith('about:') ||
		lower.startsWith('blob:') ||
		lower.startsWith('data:') ||
		lower.startsWith('javascript:') ||
		lower.startsWith('internal://') ||
		lower.startsWith('vab://')
	) {
		return false;
	}
	const fallbackBase =
		baseHref ?? (typeof location !== 'undefined' && location?.href ? location.href : 'https://vibeos.local/');
	try {
		const hostUrl = new URL(fallbackBase);
		const target = new URL(raw, hostUrl);
		if (target.origin !== hostUrl.origin) return false;
		const path = target.pathname.replace(/\/+$/, '') || '/';
		if (path === '/' || path === '/index.html' || path === '/index.htm') {
			return true;
		}
		const hostPath = hostUrl.pathname.replace(/\/+$/, '') || '/';
		if (
			path === hostPath &&
			!path.startsWith('/electron-apps/') &&
			!path.startsWith('/appfiles/')
		) {
			return true;
		}
		return false;
	} catch {
		return false;
	}
}

/**
 * Detects whether a same-origin iframe document loaded the vibeOS host desktop shell
 * (for example via SPA fallback when an app service worker is not yet controlling the frame).
 */
export function isRecursiveVibeOsDocument(doc: Document | null | undefined): boolean {
	if (!doc) return false;
	try {
		if (typeof doc.getElementById === 'function') {
			if (doc.getElementById('vibeos-root') || doc.getElementById('vibeos-native-pointer')) {
				return true;
			}
		}
		if (typeof doc.querySelector === 'function') {
			if (doc.querySelector('[data-electron-windows-overlay="true"]')) {
				return true;
			}
		}
		if (typeof doc.title === 'string' && doc.title.trim().toLowerCase() === 'vibeos') {
			return true;
		}
		const win = doc.defaultView as
			| (Window & { __vibeosDismissSplash?: unknown; __vibeosEarlyFetch?: unknown })
			| null
			| undefined;
		if (win && (win.__vibeosDismissSplash !== undefined || win.__vibeosEarlyFetch !== undefined)) {
			return true;
		}
		return false;
	} catch {
		return false;
	}
}

export type ElectronWindowsLauncherDelegate = (
	appId: ElectronWindowsAppId,
	api: DesktopAPI,
	spec: ElectronWindowsAppSpec
) => Promise<void>;

let electronWindowsLauncherDelegate: ElectronWindowsLauncherDelegate | null = null;

/**
 * Registers the host Electron launcher delegate from `src/dom/apps.ts` so
 * `electronWindowsBridge` stays strictly acyclic with the lazy `electron` chunk.
 */
export function registerElectronWindowsLauncherDelegate(fn: ElectronWindowsLauncherDelegate): void {
	electronWindowsLauncherDelegate = fn;
}

async function launchRealElectronApp(
	appId: ElectronWindowsAppId,
	api: DesktopAPI,
	spec: ElectronWindowsAppSpec
): Promise<void> {
	if (electronWindowsLauncherDelegate) {
		await electronWindowsLauncherDelegate(appId, api, spec);
		return;
	}
	throw new Error(`Electron launcher delegate not registered for ${appId}`);
}

interface ManagedWindow {
	readonly id: string;
	readonly win32Hwnd: number;
	readonly spec: ElectronWindowsAppSpec;
	readonly editionId: number;
	readonly metrics: WindowsEditionChromeMetrics;
	readonly el: HTMLElement;
	readonly titleEl: HTMLElement;
	readonly iconEl: HTMLImageElement;
	readonly body: HTMLElement;
	readonly capButtons: HTMLElement;
	readonly maxBtn: HTMLButtonElement;
	readonly handle: ElectronWindowsHandle;
	bounds: WindowBounds;
	restoreBounds: WindowBounds | null;
	minimized: boolean;
	maximized: boolean;
	keepAbove: boolean;
	zIndex: number;
	minPill: HTMLButtonElement | null;
	cursorVars: EditionCursorCssVars;
	stateListeners: Set<(state: { maximized: boolean; focused: boolean }) => void>;
	trackedIframes: Set<HTMLIFrameElement>;
	cleanupFns: Array<() => void>;
}

const RESIZE_DIRECTIONS: readonly ResizeDirection[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

export class ElectronWindowsHost {
	private static readonly hostsByContainer = new WeakMap<HTMLElement, ElectronWindowsHost>();

	static openApp(
		appId: string,
		editionId: number,
		container?: HTMLElement | null,
		options?: ElectronWindowsHostOptions
	): ElectronWindowsHandle | null {
		if (!container) return null;
		let host = ElectronWindowsHost.hostsByContainer.get(container);
		if (!host || host.disposed) {
			host = new ElectronWindowsHost(container, options);
			ElectronWindowsHost.hostsByContainer.set(container, host);
		} else {
			if (options?.cursor && !host.externalCursor) {
				host.setCursor(options.cursor);
			}
			if (options?.hotResumeTable && !host.hotResumeTable) {
				host.setHotResumeHandleTable(options.hotResumeTable);
			}
			if (options?.onWindowCreated) {
				host.onWindowCreated = options.onWindowCreated;
			}
			if (options?.onWindowFocused) {
				host.onWindowFocused = options.onWindowFocused;
			}
		}
		return host.openApp(appId, editionId);
	}

	static openVabBundleApp(
		bundleId: string,
		editionId: number,
		container?: HTMLElement | null,
		options?: ElectronWindowsHostOptions
	): ElectronWindowsHandle | null {
		if (!container) return null;
		let host = ElectronWindowsHost.hostsByContainer.get(container);
		if (!host || host.disposed) {
			host = new ElectronWindowsHost(container, options);
			ElectronWindowsHost.hostsByContainer.set(container, host);
		} else {
			if (options?.cursor && !host.externalCursor) {
				host.setCursor(options.cursor);
			}
			if (options?.hotResumeTable && !host.hotResumeTable) {
				host.setHotResumeHandleTable(options.hotResumeTable);
			}
			if (options?.onWindowCreated) {
				host.onWindowCreated = options.onWindowCreated;
			}
			if (options?.onWindowFocused) {
				host.onWindowFocused = options.onWindowFocused;
			}
		}
		return host.openVabBundleApp(bundleId, editionId);
	}

	static getHandles(container?: HTMLElement | null): ElectronWindowsHandle[] {
		if (!container) return [];
		const host = ElectronWindowsHost.hostsByContainer.get(container);
		if (!host || host.disposed) return [];
		return host.getHandles();
	}

	static closeAll(container?: HTMLElement | null): void {
		if (!container) return;
		const host = ElectronWindowsHost.hostsByContainer.get(container);
		if (!host) return;
		host.dispose();
		ElectronWindowsHost.hostsByContainer.delete(container);
	}

	private readonly container: HTMLElement;
	private readonly doc: Document;
	private readonly overlay: HTMLElement;
	private readonly minTray: HTMLElement;
	private readonly windows = new Map<string, ManagedWindow>();
	private readonly onWindowChange?: (windows: readonly ElectronWindowsHandle[]) => void;
	private onWindowCreated?: (handle: ElectronWindowsHandle) => void;
	private onWindowFocused?: (winId: string) => void;
	private readonly onSoundEvent?: (event: ElectronWindowsSoundEvent) => void;
	private readonly onClipboardCopy?: (text: string, appId: ElectronWindowsAppId) => void;
	private readonly launchElectronAppOverride?: ElectronWindowsHostOptions['launchElectronApp'];
	private hotResumeTable: HotResumeHandleTable | null = null;
	private nextWin32Hwnd = 0x00020000;
	private externalCursor: RustCursor | null = null;
	private ownedCursor: RustCursor | null = null;
	private ownedCursorEraSet: EditionCursorEraSet | null = null;
	private activeCursorTarget: HTMLElement | null = null;
	private activeCursorShape: string | null = null;
	private pointerOpActive = false;
	private activeEditionId = 11;
	private nextZ = 10;
	private nextSeq = 1;
	private activeId: string | null = null;
	private disposed = false;

	constructor(container: HTMLElement, options: ElectronWindowsHostOptions = {}) {
		this.container = container;
		this.doc = container.ownerDocument ?? document;
		this.onWindowChange = options.onWindowChange;
		this.onWindowCreated = options.onWindowCreated;
		this.onWindowFocused = options.onWindowFocused;
		this.onSoundEvent = options.onSoundEvent;
		this.onClipboardCopy = options.onClipboardCopy;
		this.launchElectronAppOverride = options.launchElectronApp;
		this.externalCursor = options.cursor ?? null;
		this.hotResumeTable = options.hotResumeTable ?? null;
		if (typeof globalThis !== 'undefined') {
			(globalThis as unknown as { __vibeosActiveWindowsHost?: ElectronWindowsHost }).__vibeosActiveWindowsHost = this;
		}

		ensureOverlayStyles(this.doc);

		const computedPos =
			typeof getComputedStyle === 'function' && container.style
				? container.style.position || getComputedStyle(container).position
				: container.style?.position || '';
		if (!computedPos || computedPos === 'static') {
			container.style.position = 'relative';
		}

		this.overlay = this.doc.createElement('div');
		this.overlay.className = 'vbe-overlay-layer';
		this.overlay.dataset.electronWindowsOverlay = 'true';

		this.minTray = this.doc.createElement('div');
		this.minTray.className = 'vbe-min-tray';
		this.minTray.addEventListener('contextmenu', (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
		});
		this.overlay.appendChild(this.minTray);

		container.appendChild(this.overlay);
	}

	setCursor(cursor: RustCursor | null): void {
		this.externalCursor = cursor;
	}

	setHotResumeHandleTable(table: HotResumeHandleTable | null): void {
		this.hotResumeTable = table;
	}

	getHandles(): ElectronWindowsHandle[] {
		return [...this.windows.values()].map((m) => m.handle);
	}

	private allocateWin32Hwnd(spec: ElectronWindowsAppSpec, bounds: WindowBounds): number {
		if (this.hotResumeTable) {
			try {
				const allocated = this.hotResumeTable.allocateNextHwnd(
					'Chrome_WidgetWin_1',
					spec.title,
					'0x00000000',
					{ x: bounds.x, y: bounds.y, w: bounds.width, h: bounds.height }
				);
				const parsed = parseInt(allocated.hwnd, 16);
				if (Number.isFinite(parsed) && parsed > 0) {
					if (parsed >= this.nextWin32Hwnd) {
						this.nextWin32Hwnd = parsed + 2;
					}
					return parsed >>> 0;
				}
			} catch {
				// Fall back to monotonic synthetic Win32 HWND allocation.
			}
		}
		const hwnd = this.nextWin32Hwnd >>> 0;
		this.nextWin32Hwnd += 2;
		return hwnd;
	}

	private mountIframeUrl(
		iframe: HTMLIFrameElement,
		targetUrl: string,
		isAlive: () => boolean
	): () => void {
		const isExternalHttp =
			/^https?:\/\//i.test(targetUrl) &&
			(typeof window === 'undefined' || !targetUrl.startsWith(window.location.origin));
		const mountProxied = (
			globalThis as unknown as {
				__vibeosMountProxiedWebview?: (
					frame: HTMLIFrameElement,
					url: string,
					active: () => boolean
				) => Promise<() => void>;
			}
		).__vibeosMountProxiedWebview;
		if (isExternalHttp && typeof mountProxied === 'function') {
			let active = true;
			let proxyTeardown: (() => void) | null = null;
			void Promise.resolve(mountProxied(iframe, targetUrl, () => active && isAlive()))
				.then((teardown) => {
					if (!active || !isAlive()) {
						if (typeof teardown === 'function') {
							try {
								teardown();
							} catch {
								// Ignore teardown errors after window close.
							}
						}
						return;
					}
					proxyTeardown = typeof teardown === 'function' ? teardown : null;
				})
				.catch((err) => {
					if (active && isAlive()) {
						const msg = err instanceof Error ? err.message : String(err);
						console.error(`[electronWindowsBridge] proxied webview failed for ${targetUrl}:`, err);
						iframe.srcdoc = `<pre style="font-family:monospace;padding:12px;margin:0;color:#fca5a5;background:#1e1f22;white-space:pre-wrap">Failed to mount proxied view: ${msg.replace(/</g, '&lt;')}</pre>`;
					}
				});
			return () => {
				active = false;
				if (proxyTeardown) {
					const fn = proxyTeardown;
					proxyTeardown = null;
					try {
						fn();
					} catch {
						// Ignore proxy teardown errors.
					}
				}
			};
		}
		iframe.src = targetUrl;
		return () => {};
	}

	getActiveCursor(): RustCursor | null {
		return this.externalCursor ?? this.ownedCursor;
	}

	getActiveCursorShape(): string | null {
		return this.activeCursorShape;
	}

	private ensureCursorForEdition(editionId: number, targetEl: HTMLElement): RustCursor {
		this.activeEditionId = editionId;
		this.activeCursorTarget = targetEl;
		if (this.externalCursor) {
			return this.externalCursor;
		}
		const eraSet = cursorEraSetForEdition(editionId);
		if (!this.ownedCursor || this.ownedCursorEraSet !== eraSet) {
			this.ownedCursorEraSet = eraSet;
			this.ownedCursor = new RustCursor(
				() => this.activeCursorTarget ?? this.overlay,
				true,
				isAeroCursorEra(eraSet),
				false,
				eraSet
			);
		}
		return this.ownedCursor;
	}

	private setWindowCursorShape(win: ManagedWindow, shape: string): void {
		if (this.disposed) return;
		const eraSet = cursorEraSetForEdition(win.editionId);
		this.activeCursorShape = shape;
		const cursor = this.ensureCursorForEdition(win.editionId, win.el);
		cursor.shape(eraSet, shape, false);
	}

	private resetWindowCursor(win?: ManagedWindow): void {
		const editionId = win ? win.editionId : this.activeEditionId;
		const eraSet = cursorEraSetForEdition(editionId);
		this.activeCursorShape = 'arrow';
		this.activeCursorTarget = this.container;
		const cursor = this.externalCursor ?? this.ownedCursor;
		if (cursor) {
			cursor.shape(eraSet, 'arrow', false);
		}
		if (win?.el.style) {
			if (typeof win.el.style.removeProperty === 'function') {
				win.el.style.removeProperty('cursor');
			} else {
				win.el.style.cursor = '';
			}
		}
	}

	private blockRecursiveVibeOsIframe(win: ManagedWindow, iframe: HTMLIFrameElement, reason: string): void {
		iframe.dataset.vbeRecursionBlocked = 'true';
		try {
			iframe.src = 'about:blank';
		} catch {
			// Ignore navigation errors while neutralizing a recursive frame.
		}
		iframe.remove();
		win.trackedIframes.delete(iframe);
		win.body.innerHTML = '';
		const notice = this.doc.createElement('div');
		notice.className = 'vbe-boot-status';
		notice.dataset.vbeRecursionBlocked = 'true';
		notice.textContent = `${win.spec.title}: ${reason}`;
		win.body.appendChild(notice);
		this.setWindowCursorShape(win, 'arrow');
	}

	private configureElectronIframe(win: ManagedWindow, iframe: HTMLIFrameElement): void {
		if (win.trackedIframes.has(iframe)) return;
		win.trackedIframes.add(iframe);
		iframe.classList.add('vbe-iframe', 'vbe-frame');
		if (typeof iframe.removeAttribute === 'function') {
			iframe.removeAttribute('sandbox');
		}
		iframe.setAttribute('allow', ELECTRON_IFRAME_ALLOW);
		iframe.dataset.electronApp = win.spec.id;
		const applyIframeCursor = (): void => {
			if (iframe.dataset.vbeRecursionBlocked === 'true') return;
			const currentSrc = typeof iframe.src === 'string' ? iframe.src : '';
			if (currentSrc && isRecursiveVibeOsUrl(currentSrc)) {
				this.blockRecursiveVibeOsIframe(win, iframe, 'Blocked recursive vibeOS embed.');
				return;
			}
			let loadedDoc: Document | null = null;
			try {
				loadedDoc = iframe.contentDocument;
			} catch {
				loadedDoc = null;
			}
			if (isRecursiveVibeOsDocument(loadedDoc)) {
				this.blockRecursiveVibeOsIframe(win, iframe, 'Blocked recursive vibeOS shell fallback.');
				return;
			}
			injectWindowsCursorIntoIframe(iframe, win.editionId, win.cursorVars);
			if (loadedDoc) {
				const cleanupCtx = installCustomContextMenuGuard(loadedDoc, {
					era: win.metrics.era,
					editionKey: win.metrics.editionKey,
				});
				win.cleanupFns.push(cleanupCtx);
			}
		};
		iframe.addEventListener('load', applyIframeCursor);
		win.cleanupFns.push(() => {
			iframe.removeEventListener('load', applyIframeCursor);
			win.trackedIframes.delete(iframe);
		});
		applyIframeCursor();
	}

	private attachBodyIframeObserver(win: ManagedWindow): void {
		const scan = (): void => {
			if (typeof win.body.querySelectorAll === 'function') {
				const frames = win.body.querySelectorAll('iframe');
				for (let i = 0; i < frames.length; i++) {
					this.configureElectronIframe(win, frames[i] as HTMLIFrameElement);
				}
			} else {
				const walk = (node: HTMLElement): void => {
					if (node.tagName === 'IFRAME') {
						this.configureElectronIframe(win, node as HTMLIFrameElement);
					}
					const kids = node.children ?? [];
					for (let i = 0; i < kids.length; i++) {
						walk(kids[i] as HTMLElement);
					}
				};
				walk(win.body);
			}
		};
		scan();
		if (typeof MutationObserver === 'function' && win.body instanceof Node) {
			const observer = new MutationObserver(() => scan());
			observer.observe(win.body, { childList: true, subtree: true });
			win.cleanupFns.push(() => observer.disconnect());
		}
	}

	private createDesktopWindowAdapter(managed: ManagedWindow): DesktopWindow {
		const winId = managed.id;
		const self = this;
		const desktopWin: DesktopWindow & { restore?: () => void; win32Hwnd?: number } = {
			element: managed.el,
			content: managed.body,
			controls: managed.capButtons,
			win32Hwnd: managed.win32Hwnd,
			setTitle(title: string): void {
				const clean = title.trim() || managed.spec.title;
				managed.titleEl.textContent = clean;
				if (managed.minPill) {
					const span = managed.minPill.children?.[1];
					if (span) span.textContent = clean;
				}
			},
			setIcon(iconUrl: string): void {
				if (iconUrl) {
					managed.iconEl.src = iconUrl;
					if (managed.minPill) {
						const img = managed.minPill.children?.[0] as HTMLImageElement | undefined;
						if (img) img.src = iconUrl;
					}
				}
			},
			setAppId(): void {},
			setSize(width: number, height: number): void {
				if (managed.maximized) return;
				const { width: vpW, height: vpH } = self.getViewportSize();
				managed.bounds = clampWindowBounds(
					{ ...managed.bounds, width, height },
					vpW,
					vpH,
					managed.metrics,
					managed.spec.minWidth,
					managed.spec.minHeight
				);
				self.applyBounds(managed);
			},
			setGeometryHints(): void {},
			attachClientPaint() {
				return {
					beginFrame() {
						return undefined;
					},
					presentComplete() {
						return false;
					},
					invalidate() {},
					dispose() {},
				};
			},
			focus(): void {
				self.focusWindow(winId);
			},
			minimize(): void {
				self.minimizeWindow(winId);
			},
			restore(): void {
				self.restoreWindow(winId);
			},
			toggleMaximize(): void {
				self.toggleMaximizeWindow(winId);
			},
			isMaximized(): boolean {
				return managed.maximized;
			},
			isFocused(): boolean {
				return self.activeId === winId && !managed.minimized;
			},
			onStateChange(listener: (state: { maximized: boolean; focused: boolean }) => void): () => void {
				managed.stateListeners.add(listener);
				return () => {
					managed.stateListeners.delete(listener);
				};
			},
			bindDrag(handleEl: HTMLElement): () => void {
				const onDown = (ev: PointerEvent): void => {
					if (ev.button !== 0) return;
					ev.preventDefault();
					self.focusWindow(winId);
					self.beginDrag(managed, ev);
				};
				handleEl.addEventListener('pointerdown', onDown);
				return () => handleEl.removeEventListener('pointerdown', onDown);
			},
			beginMoveResize(): void {},
			setKeepAbove(above: boolean): void {
				managed.keepAbove = Boolean(above);
				managed.el.dataset.keepAbove = managed.keepAbove ? 'true' : 'false';
				self.enforceZOrder();
			},
			isKeepAbove(): boolean {
				return managed.keepAbove;
			},
			bindTitlebar(handleEl: HTMLElement): () => void {
				const stopDrag = desktopWin.bindDrag(handleEl);
				const onDbl = (ev: MouseEvent): void => {
					ev.preventDefault();
					self.toggleMaximizeWindow(winId);
				};
				handleEl.addEventListener('dblclick', onDbl);
				return () => {
					stopDrag();
					handleEl.removeEventListener('dblclick', onDbl);
				};
			},
			close(): void {
				self.closeWindow(winId);
			},
			setBounds(left: number, top: number, width: number, height: number): void {
				if (managed.maximized) return;
				const { width: vpW, height: vpH } = self.getViewportSize();
				managed.bounds = clampWindowBounds(
					{ x: left, y: top, width, height },
					vpW,
					vpH,
					managed.metrics,
					managed.spec.minWidth,
					managed.spec.minHeight
				);
				self.applyBounds(managed);
			},
			moveBy(dx: number, dy: number): void {
				if (managed.maximized) return;
				desktopWin.setBounds(
					managed.bounds.x + dx,
					managed.bounds.y + dy,
					managed.bounds.width,
					managed.bounds.height
				);
			},
			setTransientFor(): void {},
			setModal(): void {},
		};
		return desktopWin;
	}

	private emitSoundEvent(kind: ElectronWindowsSoundEventKind, appId: ElectronWindowsAppId, editionId: number): void {
		if (!this.onSoundEvent) return;
		try {
			this.onSoundEvent({ kind, appId, editionId });
		} catch {
			// A failing sound listener must not disrupt window lifecycle actions.
		}
	}

	private createClosedDesktopWindowStub(managed: ManagedWindow): DesktopWindow {
		return {
			element: managed.el,
			content: managed.body,
			controls: managed.capButtons,
			setTitle(): void {},
			setIcon(): void {},
			setAppId(): void {},
			setSize(): void {},
			setGeometryHints(): void {},
			attachClientPaint() {
				return {
					beginFrame() {
						return undefined;
					},
					presentComplete() {
						return false;
					},
					invalidate() {},
					dispose() {},
				};
			},
			focus(): void {},
			minimize(): void {},
			toggleMaximize(): void {},
			isMaximized(): boolean {
				return false;
			},
			isFocused(): boolean {
				return false;
			},
			onStateChange(): () => void {
				return () => {};
			},
			bindDrag(): () => void {
				return () => {};
			},
			beginMoveResize(): void {},
			setKeepAbove(): void {},
			isKeepAbove(): boolean {
				return false;
			},
			bindTitlebar(): () => void {
				return () => {};
			},
			close(): void {},
			setBounds(): void {},
			moveBy(): void {},
			setTransientFor(): void {},
			setModal(): void {},
		};
	}

	private createEmbeddedDesktopApi(primary: ManagedWindow): DesktopAPI {
		let primaryUsed = false;
		const mountSpecIntoWindow = (target: ManagedWindow, winSpec: WindowSpec): DesktopWindow => {
			if (winSpec.title) {
				target.titleEl.textContent = winSpec.title;
			}
			if (winSpec.icon) {
				target.iconEl.src = winSpec.icon;
			}
			target.body.innerHTML = '';
			const desktopWin = this.createDesktopWindowAdapter(target);
			const cleanup = winSpec.render(desktopWin);
			if (typeof cleanup === 'function') {
				target.cleanupFns.push(() => {
					try {
						cleanup();
					} catch {
						// Ignore launcher cleanup errors during teardown.
					}
				});
			}
			this.attachBodyIframeObserver(target);
			this.setWindowCursorShape(target, 'arrow');
			return desktopWin;
		};

		const api: DesktopAPI = {
			openWindow: (winSpec: WindowSpec): DesktopWindow => {
				if (this.disposed || (!primaryUsed && !this.windows.has(primary.id))) {
					// Primary window was closed or host was disposed before launcher mounted.
					return this.createClosedDesktopWindowStub(primary);
				}
				if (!primaryUsed && this.windows.has(primary.id)) {
					primaryUsed = true;
					return mountSpecIntoWindow(primary, winSpec);
				}
				const child = this.createWindowShell(
					{
						...primary.spec,
						title: winSpec.title || primary.spec.title,
						iconUrl: winSpec.icon || primary.spec.iconUrl,
						defaultWidth: winSpec.width ?? primary.spec.defaultWidth,
						defaultHeight: winSpec.height ?? primary.spec.defaultHeight,
						minWidth: winSpec.minWidth ?? primary.spec.minWidth,
						minHeight: winSpec.minHeight ?? primary.spec.minHeight,
					},
					primary.editionId
				);
				return mountSpecIntoWindow(child, winSpec);
			},
			openWebApp: (title: string, url: string, icon?: string, width?: number, height?: number): DesktopWindow => {
				return api.openWindow({
					title,
					icon,
					width,
					height,
					render: (win) => {
						if (isRecursiveVibeOsUrl(url)) {
							const notice = this.doc.createElement('div');
							notice.className = 'vbe-boot-status';
							notice.dataset.vbeRecursionBlocked = 'true';
							notice.textContent = `Blocked recursive vibeOS embed for ${title}.`;
							win.content.appendChild(notice);
							return () => {
								notice.remove();
							};
						}
						const iframe = this.doc.createElement('iframe');
						iframe.className = 'vbe-iframe vbe-frame';
						iframe.setAttribute('allow', ELECTRON_IFRAME_ALLOW);
						iframe.title = title;
						let open = true;
						const stopProxy = this.mountIframeUrl(iframe, url, () => open && !this.disposed);
						win.content.appendChild(iframe);
						return () => {
							open = false;
							stopProxy();
							iframe.src = 'about:blank';
							iframe.remove();
						};
					},
				});
			},
			openBrowser: (url?: string): void => {
				if (!url || isRecursiveVibeOsUrl(url)) return;
				let label = url;
				try {
					label = new URL(url).hostname || url;
				} catch {
					// Keep raw URL as title fallback.
				}
				api.openWebApp(label, url);
			},
			openEmulator(): void {},
			openAppManager(): void {},
			changeWallpaper(): void {},
			getWallpaper(): string {
				return '';
			},
		};
		return api;
	}

	private createWindowShell(spec: ElectronWindowsAppSpec, editionId: number): ManagedWindow {
		const metrics = resolveWindowsEditionChrome(editionId);
		const { width: vpW, height: vpH } = this.getViewportSize();
		const cascade = (this.windows.size % 6) * 24;
		const initW = Math.min(spec.defaultWidth, Math.max(spec.minWidth, vpW - 48));
		const initH = Math.min(spec.defaultHeight, Math.max(spec.minHeight, vpH - metrics.taskbarHeight - 36));
		const initBounds = clampWindowBounds(
			{
				x: Math.max(12, Math.floor((vpW - initW) / 2) + cascade - 24),
				y: Math.max(12, Math.floor((vpH - metrics.taskbarHeight - initH) / 2) + cascade - 24),
				width: initW,
				height: initH,
			},
			vpW,
			vpH,
			metrics,
			spec.minWidth,
			spec.minHeight
		);

		const winId = `${spec.id}-${this.nextSeq++}`;
		const win32Hwnd = this.allocateWin32Hwnd(spec, initBounds);
		const el = this.doc.createElement('div');
		el.className = `vbe-win vbe-window ${metrics.chromeClass} vbe-active`;
		el.dataset.vbeWinId = winId;
		el.dataset.win32Hwnd = String(win32Hwnd);
		el.dataset.win32HwndHex = `0x${win32Hwnd.toString(16).padStart(8, '0')}`;
		el.dataset.vbeAppId = spec.id;
		el.dataset.vbeEdition = String(metrics.editionId);
		el.dataset.vbeEditionKey = metrics.editionKey;
		el.dataset.vbeEra = metrics.era;
		el.dataset.era = metrics.editionKey;
		this.overlay.dataset.era = metrics.editionKey;
		this.overlay.dataset.vbeEra = metrics.era;

		const initialCursorVars = defaultEditionCursorCssVars(metrics.editionId);
		applyEditionCursorVarsToElement(el, initialCursorVars);
		applyEditionCursorVarsToElement(this.overlay, initialCursorVars);

		const titlebar = this.doc.createElement('div');
		titlebar.className = 'vbe-titlebar';

		const icon = this.doc.createElement('img');
		icon.className = 'vbe-titlebar-icon';
		icon.src = spec.iconUrl;
		icon.alt = '';
		icon.draggable = false;

		const titleEl = this.doc.createElement('div');
		titleEl.className = 'vbe-titlebar-title';
		titleEl.textContent = spec.title;

		const capButtons = this.doc.createElement('div');
		capButtons.className = 'vbe-caption-buttons';

		const minBtn = this.doc.createElement('button');
		minBtn.type = 'button';
		minBtn.className = 'vbe-cap-btn vbe-cap-min';
		minBtn.title = 'Minimize';
		minBtn.setAttribute('aria-label', 'Minimize');
		minBtn.innerHTML = buildCaptionButtonSvg(metrics.era, 'min');

		const maxBtn = this.doc.createElement('button');
		maxBtn.type = 'button';
		maxBtn.className = 'vbe-cap-btn vbe-cap-max';
		maxBtn.title = 'Maximize';
		maxBtn.setAttribute('aria-label', 'Maximize');
		maxBtn.innerHTML = buildCaptionButtonSvg(metrics.era, 'max');

		const closeBtn = this.doc.createElement('button');
		closeBtn.type = 'button';
		closeBtn.className = 'vbe-cap-btn vbe-cap-close';
		closeBtn.title = 'Close';
		closeBtn.setAttribute('aria-label', 'Close');
		closeBtn.innerHTML = buildCaptionButtonSvg(metrics.era, 'close');

		capButtons.appendChild(minBtn);
		capButtons.appendChild(maxBtn);
		capButtons.appendChild(closeBtn);

		titlebar.appendChild(icon);
		titlebar.appendChild(titleEl);
		titlebar.appendChild(capButtons);

		const body = this.doc.createElement('div');
		body.className = 'vbe-body';
		body.style.background = spec.backgroundColor;

		el.appendChild(titlebar);
		el.appendChild(body);

		const managed: ManagedWindow = {
			id: winId,
			win32Hwnd,
			spec,
			editionId: metrics.editionId,
			metrics,
			el,
			titleEl,
			iconEl: icon,
			body,
			capButtons,
			maxBtn,
			handle: null as unknown as ElectronWindowsHandle,
			bounds: initBounds,
			restoreBounds: null,
			minimized: false,
			maximized: false,
			keepAbove: false,
			zIndex: this.nextZ++,
			minPill: null,
			cursorVars: initialCursorVars,
			stateListeners: new Set(),
			trackedIframes: new Set(),
			cleanupFns: [],
		};

		const handle: ElectronWindowsHandle = {
			id: winId,
			win32Hwnd,
			appId: spec.id,
			editionId: metrics.editionId,
			element: el,
			focus: () => this.focusWindow(winId),
			minimize: () => this.minimizeWindow(winId),
			restore: () => this.restoreWindow(winId),
			toggleMaximize: () => this.toggleMaximizeWindow(winId),
			close: () => this.closeWindow(winId),
			isMinimized: () => managed.minimized,
			isMaximized: () => managed.maximized,
			getBounds: () => ({ ...managed.bounds }),
		};
		(managed as { handle: ElectronWindowsHandle }).handle = handle;

		// Resolve haloed + shadowed edition cursor bitmaps asynchronously and update chrome + iframes.
		void resolveEditionCursorCssVars(metrics.editionId)
			.then((resolved) => {
				if (this.disposed || !this.windows.has(winId)) return;
				managed.cursorVars = resolved;
				applyEditionCursorVarsToElement(el, resolved);
				applyEditionCursorVarsToElement(this.overlay, resolved);
				for (const frame of managed.trackedIframes) {
					injectWindowsCursorIntoIframe(frame, managed.editionId, resolved);
				}
			})
			.catch(() => {
				// Fallback edition cursor vars are already applied synchronously.
			});

		// Suppress native browser context menus on .vbe-window (show Titlebar or Edit menu).
		const buildSystemMenuItems = (): CustomContextMenuItem[] => [
			{
				label: 'Restore',
				disabled: !managed.maximized && !managed.minimized,
				onSelect: () => this.restoreWindow(winId),
			},
			{
				label: 'Minimize',
				disabled: managed.minimized,
				onSelect: () => this.minimizeWindow(winId),
			},
			{
				label: 'Maximize',
				disabled: managed.maximized,
				onSelect: () => this.toggleMaximizeWindow(winId),
			},
			{ separator: true },
			{ label: 'Close', onSelect: () => this.closeWindow(winId) },
		];
		const eraMenuMeta = { era: metrics.era, editionKey: metrics.editionKey };
		const onWindowContextMenu = (ev: Event): void => {
			if (ev.defaultPrevented) return;
			ev.preventDefault();
			const me = ev as MouseEvent;
			const target = ev.target as Node | null;
			const inTitlebar = Boolean(
				target && typeof titlebar.contains === 'function' && titlebar.contains(target)
			);
			const items: CustomContextMenuItem[] = inTitlebar
				? buildSystemMenuItems()
				: buildStandardEditContextMenuItems(this.doc, ev.target);
			showCustomContextMenu(this.doc, me.clientX ?? 8, me.clientY ?? 8, items, eraMenuMeta);
		};
		el.addEventListener('contextmenu', onWindowContextMenu);
		managed.cleanupFns.push(() => {
			el.removeEventListener('contextmenu', onWindowContextMenu);
			dismissCustomContextMenu(this.doc);
		});

		// Clicking the 16x16 app icon on the left opens the era-authentic system menu; double-clicking closes.
		const onIconPointerDown = (ev: PointerEvent): void => {
			ev.stopPropagation();
			this.focusWindow(winId);
		};
		const onIconClick = (ev: MouseEvent): void => {
			ev.stopPropagation();
			ev.preventDefault();
			const rect = typeof icon.getBoundingClientRect === 'function'
				? icon.getBoundingClientRect()
				: { left: managed.bounds.x + 4, bottom: managed.bounds.y + metrics.titlebarHeight };
			showCustomContextMenu(this.doc, rect.left, rect.bottom, buildSystemMenuItems(), eraMenuMeta);
		};
		const onIconDblClick = (ev: MouseEvent): void => {
			ev.stopPropagation();
			ev.preventDefault();
			dismissCustomContextMenu(this.doc);
			this.closeWindow(winId);
		};
		icon.addEventListener('pointerdown', onIconPointerDown);
		icon.addEventListener('click', onIconClick);
		icon.addEventListener('dblclick', onIconDblClick);
		managed.cleanupFns.push(() => {
			icon.removeEventListener('pointerdown', onIconPointerDown);
			icon.removeEventListener('click', onIconClick);
			icon.removeEventListener('dblclick', onIconDblClick);
		});

		// Add 8-edge resize handles with edition-authentic resize cursor shapes.
		for (const dir of RESIZE_DIRECTIONS) {
			const edge = this.doc.createElement('div');
			edge.className = `vbe-resize vbe-resize-${dir}`;
			edge.dataset.resizeDir = dir;
			const resizeShape = cursorShapeForResizeDir(dir);
			const onEdgeDown = (ev: PointerEvent): void => {
				if (ev.button !== 0 || managed.maximized) return;
				ev.preventDefault();
				ev.stopPropagation();
				this.focusWindow(winId);
				this.beginResize(managed, dir, ev);
			};
			const onEdgeEnter = (): void => {
				if (!managed.maximized && !this.pointerOpActive) {
					this.setWindowCursorShape(managed, resizeShape);
				}
			};
			const onEdgeLeave = (): void => {
				if (!this.pointerOpActive) {
					this.setWindowCursorShape(managed, 'arrow');
				}
			};
			edge.addEventListener('pointerdown', onEdgeDown);
			edge.addEventListener('pointerenter', onEdgeEnter);
			edge.addEventListener('pointerleave', onEdgeLeave);
			managed.cleanupFns.push(() => {
				edge.removeEventListener('pointerdown', onEdgeDown);
				edge.removeEventListener('pointerenter', onEdgeEnter);
				edge.removeEventListener('pointerleave', onEdgeLeave);
			});
			el.appendChild(edge);
		}

		// Sync Windows edition cursor across window chrome, inputs, links, and clean reset on pointerleave.
		// Capture phase ensures clicking inner widgets/canvases that call stopPropagation still raises this window.
		const onWinPointerDown = (ev: PointerEvent): void => {
			const target = ev.target as Partial<Element> | null;
			if (typeof target?.closest === 'function' && target.closest('.vbe-caption-buttons')) {
				return;
			}
			this.focusWindow(winId);
		};
		const onWinPointerMove = (ev: PointerEvent): void => {
			if (this.pointerOpActive) return;
			const target = ev.target as Partial<HTMLElement> | null;
			const resizeDir = target?.dataset?.resizeDir as ResizeDirection | undefined;
			if (resizeDir && !managed.maximized) {
				this.setWindowCursorShape(managed, cursorShapeForResizeDir(resizeDir));
			} else if (isTextInputTarget(ev.target)) {
				this.setWindowCursorShape(managed, 'ibeam');
			} else if (isLinkTarget(ev.target)) {
				this.setWindowCursorShape(managed, 'hand');
			} else {
				this.setWindowCursorShape(managed, 'arrow');
			}
		};
		const onWinPointerLeave = (): void => {
			if (!this.pointerOpActive) {
				this.resetWindowCursor(managed);
			}
		};
		const onWinCopy = (ev: Event): void => {
			if (!this.onClipboardCopy) return;
			const clipEv = ev as ClipboardEvent;
			const text =
				clipEv.clipboardData?.getData('text/plain') ||
				this.doc.defaultView?.getSelection?.()?.toString() ||
				'';
			if (!text) return;
			try {
				this.onClipboardCopy(text, spec.id);
			} catch {
				// A failing clipboard bridge listener must not disrupt copy operations.
			}
		};
		el.addEventListener('pointerdown', onWinPointerDown, true);
		el.addEventListener('pointermove', onWinPointerMove);
		el.addEventListener('pointerleave', onWinPointerLeave);
		el.addEventListener('copy', onWinCopy);
		managed.cleanupFns.push(() => {
			el.removeEventListener('pointerdown', onWinPointerDown, true);
			el.removeEventListener('pointermove', onWinPointerMove);
			el.removeEventListener('pointerleave', onWinPointerLeave);
			el.removeEventListener('copy', onWinCopy);
		});

		// Caption button actions (prevent drag from starting on caption buttons).
		const stopProp = (ev: Event): void => ev.stopPropagation();
		capButtons.addEventListener('pointerdown', stopProp);
		managed.cleanupFns.push(() => capButtons.removeEventListener('pointerdown', stopProp));

		const onMinClick = (ev: MouseEvent): void => {
			ev.stopPropagation();
			this.minimizeWindow(winId);
		};
		const onMaxClick = (ev: MouseEvent): void => {
			ev.stopPropagation();
			this.toggleMaximizeWindow(winId);
		};
		const onCloseClick = (ev: MouseEvent): void => {
			ev.stopPropagation();
			this.closeWindow(winId);
		};
		minBtn.addEventListener('click', onMinClick);
		maxBtn.addEventListener('click', onMaxClick);
		closeBtn.addEventListener('click', onCloseClick);
		managed.cleanupFns.push(() => {
			minBtn.removeEventListener('click', onMinClick);
			maxBtn.removeEventListener('click', onMaxClick);
			closeBtn.removeEventListener('click', onCloseClick);
		});

		// Titlebar drag and double-click maximize/restore.
		const onTitlePointerDown = (ev: PointerEvent): void => {
			if (ev.button !== 0) return;
			ev.preventDefault();
			this.focusWindow(winId);
			this.beginDrag(managed, ev);
		};
		const onTitleDblClick = (ev: MouseEvent): void => {
			ev.preventDefault();
			this.toggleMaximizeWindow(winId);
		};
		titlebar.addEventListener('pointerdown', onTitlePointerDown);
		titlebar.addEventListener('dblclick', onTitleDblClick);
		managed.cleanupFns.push(() => {
			titlebar.removeEventListener('pointerdown', onTitlePointerDown);
			titlebar.removeEventListener('dblclick', onTitleDblClick);
		});

		this.windows.set(winId, managed);
		this.overlay.appendChild(el);
		this.updateMinTrayPosition(metrics.taskbarHeight);
		this.applyBounds(managed);
		this.onWindowCreated?.(managed.handle);
		this.focusWindow(winId);
		this.setWindowCursorShape(managed, 'arrow');

		if ((spec.sourceUrl || spec.manifestUrl) && spec.id in ELECTRON_WINDOWS_APPS) {
			void loadElectronAppMetadata(spec.id as ElectronWindowsBuiltinAppId)
				.then((meta) => {
					if (this.disposed || !this.windows.has(winId)) return;
					if (meta.version) {
						el.dataset.appVersion = meta.version;
						titlebar.title = `${spec.title} (${meta.version})`;
					}
					if (meta.commit) {
						el.dataset.appCommit = meta.commit;
					}
				})
				.catch(() => {
					// Metadata provenance is optional and must not produce unhandled rejections.
				});
		}

		return managed;
	}

	openApp(appId: string, editionId: number): ElectronWindowsHandle | null {
		if (this.disposed) return null;
		const spec = resolveElectronWindowsApp(appId);
		if (!spec) return null;

		const managed = this.createWindowShell(spec, editionId);
		const { body } = managed;

		if (
			this.launchElectronAppOverride ||
			(typeof window !== 'undefined' && typeof document !== 'undefined' && this.doc === document)
		) {
			const status = this.doc.createElement('div');
			status.className = 'vbe-boot-status';
			status.textContent = `Starting ${spec.title}...`;
			body.appendChild(status);
			this.setWindowCursorShape(managed, 'wait');

			const embeddedApi = this.createEmbeddedDesktopApi(managed);
			const launcher = this.launchElectronAppOverride ?? launchRealElectronApp;
			void launcher(spec.id, embeddedApi, spec)
				.then(() => {
					if (!this.disposed && this.windows.has(managed.id)) {
						managed.el.style.opacity = '';
						this.setWindowCursorShape(managed, 'arrow');
					}
				})
				.catch((err: unknown) => {
					if (this.disposed || !this.windows.has(managed.id)) return;
					managed.el.style.opacity = '';
					this.setWindowCursorShape(managed, 'arrow');
					this.emitSoundEvent('error', spec.id, managed.editionId);
					const msg = err instanceof Error ? err.message : String(err);
					body.innerHTML = '';
					const errBox = this.doc.createElement('div');
					errBox.className = 'vbe-boot-status';
					errBox.textContent = `Failed to start ${spec.title}: ${msg}`;
					body.appendChild(errBox);
				});
		} else if (spec.launchMode === 'real-launcher' || spec.launchMode === 'vab-bundle') {
			const status = this.doc.createElement('div');
			status.className = 'vbe-boot-status';
			status.textContent = `Starting ${spec.title}...`;
			body.appendChild(status);
		} else {
			const iframe = this.doc.createElement('iframe');
			iframe.className = 'vbe-iframe vbe-frame';
			iframe.setAttribute('allow', ELECTRON_IFRAME_ALLOW);
			iframe.style.background = spec.backgroundColor;
			iframe.dataset.electronApp = spec.id;
			iframe.title = spec.title;
			const plan = resolveElectronAppBootPlan(spec);
			this.configureElectronIframe(managed, iframe);
			this.ensureServiceWorkerAndLoad(spec, iframe, plan.entryUrl, managed);
			body.appendChild(iframe);
		}

		this.emitSoundEvent('open', spec.id, managed.editionId);
		this.emitChange();
		return managed.handle;
	}

	openVabBundleApp(bundleId: string, editionId: number): ElectronWindowsHandle | null {
		if (this.disposed) return null;
		const trimmed = bundleId.trim();
		if (!trimmed) return null;
		const spec = resolveVabBundleApp(trimmed) ?? resolveVabBundleApp(`vapp-${trimmed}`);
		if (!spec) return null;
		return this.openApp(spec.id, editionId);
	}

	getWindows(): readonly ElectronWindowsHandle[] {
		return [...this.windows.values()].map((m) => m.handle);
	}

	closeAll(): void {
		for (const id of [...this.windows.keys()]) {
			this.closeWindow(id, false);
		}
		this.activeId = null;
		this.resetWindowCursor();
		this.emitChange();
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.closeAll();
		this.ownedCursor = null;
		this.ownedCursorEraSet = null;
		this.activeCursorTarget = null;
		this.pointerOpActive = false;
		this.overlay.remove();
		if (typeof globalThis !== 'undefined') {
			const g = globalThis as unknown as { __vibeosActiveWindowsHost?: ElectronWindowsHost };
			if (g.__vibeosActiveWindowsHost === this) {
				delete g.__vibeosActiveWindowsHost;
			}
		}
	}

	private ensureServiceWorkerAndLoad(
		spec: ElectronWindowsAppSpec,
		iframe: HTMLIFrameElement,
		targetUrl: string,
		win?: ManagedWindow
	): void {
		if (isRecursiveVibeOsUrl(targetUrl)) {
			iframe.dataset.vbeRecursionBlocked = 'true';
			iframe.src = 'about:blank';
			return;
		}
		const loadFrame = (): void => {
			if (this.disposed || (win && !this.windows.has(win.id)) || iframe.dataset.vbeRecursionBlocked === 'true') {
				return;
			}
			const stopProxy = this.mountIframeUrl(
				iframe,
				targetUrl,
				() => !this.disposed && (!win || this.windows.has(win.id))
			);
			if (win) {
				win.cleanupFns.push(stopProxy);
			}
		};
		const nav = typeof navigator !== 'undefined' ? navigator : undefined;
		if (spec.swUrl && nav?.serviceWorker && typeof nav.serviceWorker.register === 'function') {
			const scope = spec.swUrl.slice(0, spec.swUrl.lastIndexOf('/') + 1);
			void nav.serviceWorker
				.register(spec.swUrl, { scope, updateViaCache: 'none' })
				.then((reg) => waitForServiceWorkerActive(reg))
				.then(() => {
					loadFrame();
				})
				.catch((err) => {
					const msg = err instanceof Error ? err.message : String(err);
					console.error(`[electronWindowsBridge] service worker failed for ${spec.id}:`, err);
					iframe.srcdoc = `<pre style="font-family:monospace;padding:12px;margin:0;color:#fca5a5;background:#1e1f22;white-space:pre-wrap">Service worker required for ${spec.title}: ${msg.replace(/</g, '&lt;')}</pre>`;
				});
			return;
		}
		loadFrame();
	}

	private getViewportSize(): { width: number; height: number } {
		const w = this.container.clientWidth || 1024;
		const h = this.container.clientHeight || 768;
		return { width: w, height: h };
	}

	private updateMinTrayPosition(taskbarHeight: number): void {
		this.minTray.style.bottom = `${Math.max(4, taskbarHeight + 4)}px`;
	}

	private applyBounds(win: ManagedWindow): void {
		win.el.style.left = `${win.bounds.x}px`;
		win.el.style.top = `${win.bounds.y}px`;
		win.el.style.width = `${win.bounds.width}px`;
		win.el.style.height = `${win.bounds.height}px`;
		win.el.style.zIndex = String(win.zIndex);
	}

	private enforceZOrder(): void {
		const TOPMOST_Z_OFFSET = 10000;
		for (const m of this.windows.values()) {
			const base = m.zIndex >= TOPMOST_Z_OFFSET ? m.zIndex - TOPMOST_Z_OFFSET : m.zIndex;
			m.zIndex = m.keepAbove ? TOPMOST_Z_OFFSET + base : base;
			m.el.style.zIndex = String(m.zIndex);
		}
	}

	private focusWindow(winId: string): void {
		const target = this.windows.get(winId);
		if (!target) return;
		const TOPMOST_Z_OFFSET = 10000;
		const seq = this.nextZ++;
		target.zIndex = target.keepAbove ? TOPMOST_Z_OFFSET + seq : seq;
		this.activeId = winId;
		for (const m of this.windows.values()) {
			const isActive = m.id === winId && !m.minimized;
			m.el.classList.toggle('vbe-active', isActive);
			m.el.classList.toggle('vbe-inactive', !isActive);
			if (m.keepAbove && m.zIndex < TOPMOST_Z_OFFSET) {
				m.zIndex += TOPMOST_Z_OFFSET;
				m.el.style.zIndex = String(m.zIndex);
			}
			for (const listener of [...m.stateListeners]) {
				try {
					listener({ maximized: m.maximized, focused: isActive });
				} catch {
					// A failing state listener must not disrupt window focus transitions.
				}
			}
		}
		target.el.style.zIndex = String(target.zIndex);
		this.onWindowFocused?.(winId);
	}

	private minimizeWindow(winId: string): void {
		const win = this.windows.get(winId);
		if (!win || win.minimized) return;
		win.minimized = true;
		win.el.classList.add('vbe-minimized');
		win.el.classList.remove('vbe-active');
		win.el.classList.add('vbe-inactive');

		if (!win.minPill) {
			const pill = this.doc.createElement('button');
			pill.type = 'button';
			pill.className = 'vbe-min-pill';
			pill.dataset.restoreWinId = win.id;
			const img = this.doc.createElement('img');
			img.src = win.iconEl.src || win.spec.iconUrl;
			img.alt = '';
			const label = this.doc.createElement('span');
			label.textContent = win.titleEl.textContent || win.spec.title;
			pill.appendChild(img);
			pill.appendChild(label);
			pill.addEventListener('click', () => this.restoreWindow(win.id));
			win.minPill = pill;
			this.minTray.appendChild(pill);
		}

		for (const listener of [...win.stateListeners]) {
			try {
				listener({ maximized: win.maximized, focused: false });
			} catch {
				// Ignore state listener errors on minimize.
			}
		}

		if (this.activeId === winId) {
			this.focusTopVisibleWindow();
		}
		this.emitSoundEvent('minimize', win.spec.id, win.editionId);
		this.emitChange();
	}

	private restoreWindow(winId: string): void {
		const win = this.windows.get(winId);
		if (!win) return;
		let changed = false;
		if (win.minimized) {
			win.minimized = false;
			win.el.classList.remove('vbe-minimized');
			if (win.minPill) {
				win.minPill.remove();
				win.minPill = null;
			}
			changed = true;
		} else if (win.maximized && win.restoreBounds) {
			win.maximized = false;
			win.el.classList.remove('vbe-maximized');
			win.maxBtn.innerHTML = buildCaptionButtonSvg(win.metrics.era, 'max');
			win.maxBtn.title = 'Maximize';
			const { width: vpW, height: vpH } = this.getViewportSize();
			win.bounds = clampWindowBounds(
				win.restoreBounds,
				vpW,
				vpH,
				win.metrics,
				win.spec.minWidth,
				win.spec.minHeight
			);
			win.restoreBounds = null;
			this.applyBounds(win);
			changed = true;
		}
		this.focusWindow(winId);
		if (changed) {
			this.emitSoundEvent('restore', win.spec.id, win.editionId);
		}
		this.emitChange();
	}

	private toggleMaximizeWindow(winId: string): void {
		const win = this.windows.get(winId);
		if (!win) return;
		if (win.minimized) {
			this.restoreWindow(winId);
		}
		if (win.maximized) {
			this.restoreWindow(winId);
			return;
		}
		const { width: vpW, height: vpH } = this.getViewportSize();
		win.restoreBounds = { ...win.bounds };
		win.maximized = true;
		win.el.classList.add('vbe-maximized');
		win.maxBtn.innerHTML = buildCaptionButtonSvg(win.metrics.era, 'restore');
		win.maxBtn.title = 'Restore';
		win.bounds = {
			x: 0,
			y: 0,
			width: Math.max(win.spec.minWidth, vpW),
			height: Math.max(win.spec.minHeight, vpH - win.metrics.taskbarHeight),
		};
		this.applyBounds(win);
		this.focusWindow(winId);
		this.emitSoundEvent('maximize', win.spec.id, win.editionId);
		this.emitChange();
	}

	private closeWindow(winId: string, emit = true): void {
		const win = this.windows.get(winId);
		if (!win) return;
		this.resetWindowCursor(win);
		const cleanups = win.cleanupFns.splice(0, win.cleanupFns.length);
		for (const fn of cleanups) {
			try {
				fn();
			} catch {
				// One failing cleanup must not skip remaining teardown callbacks.
			}
		}
		win.stateListeners.clear();
		win.trackedIframes.clear();
		if (win.minPill) {
			win.minPill.remove();
			win.minPill = null;
		}
		win.el.remove();
		this.windows.delete(winId);
		if (this.activeId === winId) {
			this.focusTopVisibleWindow();
		}
		this.emitSoundEvent('close', win.spec.id, win.editionId);
		if (emit) {
			this.emitChange();
		}
	}

	private focusTopVisibleWindow(): void {
		let best: ManagedWindow | null = null;
		for (const m of this.windows.values()) {
			if (m.minimized) continue;
			if (!best || m.zIndex > best.zIndex) {
				best = m;
			}
		}
		if (best) {
			this.focusWindow(best.id);
		} else {
			this.activeId = null;
		}
	}

	private applyAeroSnap(
		win: ManagedWindow,
		ev: PointerEvent,
		overlayRect: DOMRect,
		startBounds: WindowBounds
	): void {
		const { width: vpW, height: vpH } = this.getViewportSize();
		const localX = ev.clientX - overlayRect.left;
		const localY = ev.clientY - overlayRect.top;
		const snapHeight = Math.max(win.spec.minHeight, vpH - win.metrics.taskbarHeight);
		const halfWidth = Math.max(win.spec.minWidth, Math.floor(vpW / 2));
		let snapZone: 'top' | 'left' | 'right' | null = null;
		if (localY <= 6) {
			snapZone = 'top';
		} else if (localX <= 12) {
			snapZone = 'left';
		} else if (localX >= vpW - 12) {
			snapZone = 'right';
		}
		if (snapZone === 'top') {
			this.toggleMaximizeWindow(win.id);
		} else if (snapZone === 'left') {
			win.restoreBounds = win.restoreBounds ?? { ...startBounds };
			win.bounds = { x: 0, y: 0, width: halfWidth, height: snapHeight };
			this.applyBounds(win);
		} else if (snapZone === 'right') {
			win.restoreBounds = win.restoreBounds ?? { ...startBounds };
			win.bounds = { x: vpW - halfWidth, y: 0, width: halfWidth, height: snapHeight };
			this.applyBounds(win);
		}
	}

	private beginDrag(win: ManagedWindow, startEv: PointerEvent): void {
		let originClientX = startEv.clientX;
		let originClientY = startEv.clientY;
		let startBounds = { ...win.bounds };
		let tearingFromMax = win.maximized;
		const overlayRect = this.overlay.getBoundingClientRect();

		this.pointerOpActive = true;
		this.overlay.classList.add('vbe-dragging');

		const onMove = (ev: PointerEvent): void => {
			const dx = ev.clientX - originClientX;
			const dy = ev.clientY - originClientY;

			// Tear-off drag from a maximized titlebar restores normal size proportionally under cursor.
			if (tearingFromMax) {
				if (Math.abs(dx) < 5 && Math.abs(dy) < 5) return;
				tearingFromMax = false;
				const restored = win.restoreBounds ?? {
					x: 40,
					y: 40,
					width: win.spec.defaultWidth,
					height: win.spec.defaultHeight,
				};
				const ratioX =
					win.bounds.width > 0
						? Math.max(0.1, Math.min(0.9, (originClientX - overlayRect.left) / win.bounds.width))
						: 0.5;
				const pointerLocalX = ev.clientX - overlayRect.left;
				const pointerLocalY = ev.clientY - overlayRect.top;
				win.maximized = false;
				win.el.classList.remove('vbe-maximized');
				win.maxBtn.innerHTML = buildCaptionButtonSvg(win.metrics.era, 'max');
				win.maxBtn.title = 'Maximize';
				win.restoreBounds = null;
				startBounds = {
					x: Math.round(pointerLocalX - restored.width * ratioX),
					y: Math.round(pointerLocalY - Math.floor(win.metrics.titlebarHeight / 2)),
					width: restored.width,
					height: restored.height,
				};
				originClientX = ev.clientX;
				originClientY = ev.clientY;
				const { width: vpW, height: vpH } = this.getViewportSize();
				win.bounds = clampWindowBounds(
					startBounds,
					vpW,
					vpH,
					win.metrics,
					win.spec.minWidth,
					win.spec.minHeight
				);
				startBounds = { ...win.bounds };
				this.applyBounds(win);
				for (const listener of [...win.stateListeners]) {
					try {
						listener({ maximized: false, focused: this.activeId === win.id && !win.minimized });
					} catch {
						// Ignore state listener errors during tear-off restore.
					}
				}
				this.emitChange();
				return;
			}

			const { width: vpW, height: vpH } = this.getViewportSize();
			win.bounds = clampWindowBounds(
				{
					x: startBounds.x + dx,
					y: startBounds.y + dy,
					width: startBounds.width,
					height: startBounds.height,
				},
				vpW,
				vpH,
				win.metrics,
				win.spec.minWidth,
				win.spec.minHeight
			);
			this.applyBounds(win);
		};

		let cleanedUp = false;
		const cleanupDrag = (): void => {
			if (cleanedUp) return;
			cleanedUp = true;
			this.pointerOpActive = false;
			this.overlay.classList.remove('vbe-dragging');
			this.resetWindowCursor(win);
			this.doc.removeEventListener('pointermove', onMove);
			this.doc.removeEventListener('pointerup', onUp);
			this.doc.removeEventListener('pointercancel', onUp);
			const idx = win.cleanupFns.indexOf(cleanupDrag);
			if (idx >= 0) win.cleanupFns.splice(idx, 1);
		};

		const onUp = (ev?: PointerEvent): void => {
			if (ev && !tearingFromMax && !win.maximized) {
				this.applyAeroSnap(win, ev, overlayRect, startBounds);
			}
			cleanupDrag();
		};

		win.cleanupFns.push(cleanupDrag);
		this.doc.addEventListener('pointermove', onMove);
		this.doc.addEventListener('pointerup', onUp);
		this.doc.addEventListener('pointercancel', onUp);
	}

	private beginResize(win: ManagedWindow, dir: ResizeDirection, startEv: PointerEvent): void {
		const startClientX = startEv.clientX;
		const startClientY = startEv.clientY;
		const start = { ...win.bounds };
		this.pointerOpActive = true;
		this.overlay.classList.add('vbe-dragging');
		this.setWindowCursorShape(win, cursorShapeForResizeDir(dir));

		const onMove = (ev: PointerEvent): void => {
			const dx = ev.clientX - startClientX;
			const dy = ev.clientY - startClientY;
			const { width: vpW, height: vpH } = this.getViewportSize();
			win.bounds = computeElectronResizeBounds(
				start,
				dir,
				dx,
				dy,
				vpW,
				vpH,
				win.metrics.taskbarHeight,
				win.spec.minWidth,
				win.spec.minHeight
			);
			this.applyBounds(win);
		};

		let cleanedUp = false;
		const cleanupResize = (): void => {
			if (cleanedUp) return;
			cleanedUp = true;
			this.pointerOpActive = false;
			this.overlay.classList.remove('vbe-dragging');
			this.resetWindowCursor(win);
			this.doc.removeEventListener('pointermove', onMove);
			this.doc.removeEventListener('pointerup', onUp);
			this.doc.removeEventListener('pointercancel', onUp);
			const idx = win.cleanupFns.indexOf(cleanupResize);
			if (idx >= 0) win.cleanupFns.splice(idx, 1);
		};

		const onUp = (): void => {
			cleanupResize();
		};

		win.cleanupFns.push(cleanupResize);
		this.doc.addEventListener('pointermove', onMove);
		this.doc.addEventListener('pointerup', onUp);
		this.doc.addEventListener('pointercancel', onUp);
	}

	private emitChange(): void {
		this.onWindowChange?.(this.getWindows());
	}
}

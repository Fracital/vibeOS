// Host Electron-in-Windows overlay bridge for vibeBox.
// Mounts bundled Electron apps (public/electron-apps/*) and an interactive Prism Launcher
// inside era-accurate draggable, resizable, minimizable, maximizable Windows window chrome
// directly over the vibeBox VM viewport across Windows 1.01 through Windows 11.

import type { DesktopAPI, DesktopWindow, WindowSpec } from '../types.ts';
import { RustCursor, resolveSystemCursorCss } from './vibeRustCursor.ts';

export type ElectronWindowsAppId =
	| 'vscode'
	| 'claude'
	| 'cursor'
	| 'opencode'
	| 'antigravity'
	| 'vesktop'
	| 'prism-launcher';

export type ElectronAppLaunchMode =
	| 'vscode-desktop'
	| 'claude-ion-asar'
	| 'cursor-desktop'
	| 'opencode-asar'
	| 'antigravity-jetski'
	| 'vesktop-asar'
	| 'prism-builtin';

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

export const ELECTRON_WINDOWS_APPS: Readonly<Record<ElectronWindowsAppId, ElectronWindowsAppSpec>> = Object.freeze({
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
		aliases: ['vscode', 'code', 'code.exe', 'visual studio code'],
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
		aliases: ['claude', 'claude.exe', 'claude desktop'],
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
		aliases: ['cursor', 'cursor.exe'],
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
		aliases: ['opencode', 'opencode.exe', 'open code'],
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
		aliases: ['antigravity', 'antigravity.exe', 'antigravity 2.0', 'jetski'],
	}),
	vesktop: Object.freeze({
		id: 'vesktop',
		title: 'Vesktop',
		launchMode: 'vesktop-asar',
		bootUrl: '/electron-apps/vesktop/app.asar',
		bootScriptUrl: null,
		iframeUrl: 'https://discord.com/app',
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
		aliases: ['vesktop', 'vesktop.exe', 'discord', 'discord.exe'],
	}),
	'prism-launcher': Object.freeze({
		id: 'prism-launcher',
		title: 'Prism Launcher',
		launchMode: 'prism-builtin',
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
		defaultWidth: 860,
		defaultHeight: 560,
		minWidth: 520,
		minHeight: 380,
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

const electronMetadataCache = new Map<ElectronWindowsAppId, Promise<ElectronAppRuntimeMetadata>>();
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

export function loadElectronAppMetadata(appId: ElectronWindowsAppId): Promise<ElectronAppRuntimeMetadata> {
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
			spec.id === 'antigravity',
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

export type EditionCursorEraSet = 'nt4' | 'win2k' | 'xp' | 'win7' | 'win81' | 'win10' | 'win11';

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
		case 1:
		case 2:
		case 3:
		case 4:
		case 13:
		case 14:
		case 15:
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
	const aero = isAeroCursorEra(eraSet);
	const arrowFile = aero ? 'aero_arrow.png' : 'arrow.png';
	const base = `/vibedos-boot/cursors-${eraSet}`;
	return {
		eraSet,
		arrow: `url("${base}/${arrowFile}") 0 0, default`,
		ibeam: `url("${base}/ibeam.png") 8 9, text`,
		hand: aero ? `url("${base}/aero_link.png") 6 0, pointer` : `url("${base}/${arrowFile}") 0 0, pointer`,
		sizens: `url("${base}/${aero ? 'aero_ns.png' : 'sizens.png'}") 8 8, ns-resize`,
		sizewe: `url("${base}/${aero ? 'aero_ew.png' : 'sizewe.png'}") 8 8, ew-resize`,
		sizenwse: `url("${base}/${aero ? 'aero_nwse.png' : 'sizenwse.png'}") 8 8, nwse-resize`,
		sizenesw: `url("${base}/${aero ? 'aero_nesw.png' : 'sizenesw.png'}") 8 8, nesw-resize`,
		wait: `url("${base}/${aero ? 'aero_busy.png' : 'wait.png'}") 16 16, wait`,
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
	})();
	editionCursorVarsCache.set(eraSet, pending);
	return pending;
}

export const IFRAME_CURSOR_STYLE_ID = 'vbe-windows-cursor-style';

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

export interface ElectronWindowsHostOptions {
	onWindowChange?: (windows: readonly ElectronWindowsHandle[]) => void;
	cursor?: RustCursor | null;
	launchElectronApp?: (
		appId: ElectronWindowsAppId,
		api: DesktopAPI,
		spec: ElectronWindowsAppSpec
	) => Promise<void>;
}

// Matches edition_with_sub_from_id(id: u32) in rust/crates/vibe-wasm/src/native_win.rs.
export function resolveWindowsEditionChrome(editionId: number): WindowsEditionChromeMetrics {
	switch (editionId) {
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
				chromeClass: 'vbe-era-win7',
				taskbarHeight: 40,
				titlebarHeight: 30,
				borderWidth: 6,
				cornerRadius: 6,
				centeredTitle: false,
				closeButtonWidth: 45,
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
				titlebarHeight: 30,
				borderWidth: 6,
				cornerRadius: 6,
				centeredTitle: false,
				closeButtonWidth: 45,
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
		case 11:
		default:
			return {
				editionId: 11,
				editionKey: 'win10',
				editionLabel: 'Windows 10',
				era: 'win10',
				chromeClass: 'vbe-era-win10',
				taskbarHeight: 40,
				titlebarHeight: 30,
				borderWidth: 1,
				cornerRadius: 0,
				centeredTitle: false,
				closeButtonWidth: 46,
				closeButtonHeight: 30,
			};
	}
}

export function resolveElectronWindowsApp(appIdOrCommand: string): ElectronWindowsAppSpec | null {
	const raw = appIdOrCommand.trim().replace(/^["']|["']$/g, '');
	if (!raw) return null;
	const lower = raw.toLowerCase();
	if (lower in ELECTRON_WINDOWS_APPS) {
		return ELECTRON_WINDOWS_APPS[lower as ElectronWindowsAppId];
	}
	const basename = lower.split(/[\\/]/).pop() ?? lower;
	for (const spec of ELECTRON_WINDOWS_APP_LIST) {
		if (spec.guestPath.toLowerCase() === lower) return spec;
		for (const alias of spec.aliases) {
			if (alias === lower || alias === basename) return spec;
		}
	}
	return null;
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
	pointer-events: none;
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
	font-weight: 700;
}

/* Windows 3.0 / 3.1 classic blue titlebar */
.vbe-era-win31 {
	background: #c0c0c0;
	border: 3px solid #c0c0c0;
	outline: 1px solid #000000;
	box-shadow: inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080;
}
.vbe-era-win31 .vbe-titlebar {
	height: 20px;
	padding: 0 2px;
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
	font-weight: 700;
	font-size: 11px;
}
.vbe-era-win31 .vbe-cap-btn {
	width: 18px;
	height: 18px;
	background: #c0c0c0;
	color: #000000;
	border: 1px solid #000000;
	box-shadow: inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080;
	margin-left: 1px;
}

/* Windows 95 / 98 / Me / NT 4.0 / 2000 3D bevel */
.vbe-era-win9x {
	background: #c0c0c0;
	padding: 3px;
	border-top: 2px solid #ffffff;
	border-left: 2px solid #ffffff;
	border-right: 2px solid #404040;
	border-bottom: 2px solid #404040;
	box-shadow: inset 1px 1px 0 #dfdfdf, inset -1px -1px 0 #808080, 2px 2px 6px rgba(0, 0, 0, 0.35);
}
.vbe-era-win9x .vbe-titlebar {
	height: 20px;
	padding: 0 3px;
	margin-bottom: 2px;
	background: linear-gradient(90deg, #000080 0%, #1084d0 100%);
	color: #ffffff;
}
.vbe-era-win9x.vbe-inactive .vbe-titlebar {
	background: linear-gradient(90deg, #808080 0%, #b5b5b5 100%);
	color: #d4d0c8;
}
.vbe-era-win9x .vbe-titlebar-title {
	font-weight: 700;
	font-size: 11px;
}
.vbe-era-win9x .vbe-cap-btn {
	width: 16px;
	height: 14px;
	background: #c0c0c0;
	color: #000000;
	border-top: 1px solid #ffffff;
	border-left: 1px solid #ffffff;
	border-right: 1px solid #404040;
	border-bottom: 1px solid #404040;
	box-shadow: inset -1px -1px 0 #808080;
	margin-left: 2px;
	font-size: 10px;
	font-weight: 700;
}
.vbe-era-win9x .vbe-cap-btn:active {
	border-top: 1px solid #404040;
	border-left: 1px solid #404040;
	border-right: 1px solid #ffffff;
	border-bottom: 1px solid #ffffff;
}
.vbe-era-win9x .vbe-body {
	border-top: 1px solid #808080;
	border-left: 1px solid #808080;
	border-right: 1px solid #ffffff;
	border-bottom: 1px solid #ffffff;
}

/* Windows XP Luna blue gradient + red Close */
.vbe-era-winxp {
	background: #ece9d8;
	border: 3px solid #0054e3;
	border-top-width: 0;
	border-radius: 8px 8px 0 0;
	box-shadow: 0 4px 14px rgba(0, 0, 0, 0.42);
}
.vbe-era-winxp.vbe-inactive {
	border-color: #7a96df;
}
.vbe-era-winxp .vbe-titlebar {
	height: 28px;
	padding: 0 5px 0 6px;
	background: linear-gradient(180deg, #3593ff 0%, #0058ee 14%, #0054e3 82%, #003db3 100%);
	color: #ffffff;
	text-shadow: 1px 1px 0 rgba(0, 0, 0, 0.45);
	border-bottom: 1px solid #003599;
}
.vbe-era-winxp.vbe-inactive .vbe-titlebar {
	background: linear-gradient(180deg, #9db9eb 0%, #7a96df 18%, #7693d9 85%, #6580c7 100%);
	color: #e6eefc;
}
.vbe-era-winxp .vbe-titlebar-title {
	font-weight: 700;
	font-size: 12px;
}
.vbe-era-winxp .vbe-cap-btn {
	width: 21px;
	height: 21px;
	margin-left: 2px;
	border-radius: 3px;
	border: 1px solid #ffffff;
	color: #ffffff;
	font-weight: 700;
	background: linear-gradient(180deg, #4b8dff 0%, #1c5de0 52%, #134bc4 100%);
	box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.45);
}
.vbe-era-winxp .vbe-cap-btn:hover {
	filter: brightness(1.12);
}
.vbe-era-winxp .vbe-cap-close {
	background: linear-gradient(180deg, #f37b67 0%, #e04335 52%, #c4281c 100%);
}

/* Windows Vista / 7 Aero translucent glass + crimson Close */
.vbe-era-win7 {
	background: rgba(185, 214, 240, 0.56);
	backdrop-filter: blur(12px) saturate(1.3);
	-webkit-backdrop-filter: blur(12px) saturate(1.3);
	padding: 0 6px 6px 6px;
	border: 1px solid rgba(35, 65, 95, 0.72);
	border-radius: 6px;
	box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.78), 0 8px 26px rgba(0, 0, 0, 0.45);
}
.vbe-era-win7.vbe-inactive {
	background: rgba(215, 228, 242, 0.46);
}
.vbe-era-win7 .vbe-titlebar {
	height: 30px;
	padding: 0 2px;
	color: #111820;
	text-shadow: 0 0 8px rgba(255, 255, 255, 0.95), 0 0 4px rgba(255, 255, 255, 0.95);
}
.vbe-era-win7 .vbe-titlebar-title {
	font-size: 12px;
	font-weight: 400;
}
.vbe-era-win7 .vbe-caption-buttons {
	align-self: flex-start;
	border: 1px solid rgba(40, 60, 80, 0.55);
	border-top: 0;
	border-radius: 0 0 4px 4px;
	overflow: hidden;
	box-shadow: 0 1px 0 rgba(255, 255, 255, 0.55);
}
.vbe-era-win7 .vbe-cap-btn {
	width: 28px;
	height: 20px;
	color: #ffffff;
	text-shadow: 0 1px 2px rgba(0, 0, 0, 0.7);
	background: linear-gradient(180deg, rgba(255, 255, 255, 0.55) 0%, rgba(160, 185, 210, 0.35) 50%, rgba(90, 120, 150, 0.48) 51%, rgba(120, 150, 180, 0.42) 100%);
	border-right: 1px solid rgba(40, 60, 80, 0.4);
}
.vbe-era-win7 .vbe-cap-btn:hover {
	background: linear-gradient(180deg, rgba(190, 232, 255, 0.85) 0%, rgba(65, 165, 235, 0.78) 50%, rgba(25, 118, 200, 0.85) 51%, rgba(60, 160, 230, 0.85) 100%);
}
.vbe-era-win7 .vbe-cap-close {
	width: 45px;
	border-right: 0;
	background: linear-gradient(180deg, #e89186 0%, #d74336 50%, #b52418 51%, #cc3628 100%);
}
.vbe-era-win7 .vbe-cap-close:hover {
	background: linear-gradient(180deg, #ff9e92 0%, #f04b3c 50%, #c81e12 51%, #e83828 100%);
}
.vbe-era-win7 .vbe-body {
	border: 1px solid rgba(40, 62, 84, 0.65);
	box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.45);
}

/* Windows 8 / 8.1 centered title + 45x20 red Close */
.vbe-era-win81 {
	background: #6da4d6;
	padding: 0 4px 4px 4px;
	border: 1px solid #4878a4;
	box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
}
.vbe-era-win81.vbe-inactive {
	background: #ebebeb;
	border-color: #b8b8b8;
}
.vbe-era-win81 .vbe-titlebar {
	height: 28px;
	padding: 0 2px;
	color: #111111;
}
.vbe-era-win81 .vbe-titlebar-title {
	position: absolute;
	left: 28px;
	right: 108px;
	text-align: center;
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
	background: rgba(54, 101, 179, 0.85);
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
.vbe-era-win81 .vbe-body {
	border: 1px solid #4f7ea8;
}

/* Windows 10 flat Fluent */
.vbe-era-win10 {
	background: #ffffff;
	border: 1px solid #1883d7;
	box-shadow: 0 8px 28px rgba(0, 0, 0, 0.32);
}
.vbe-era-win10.vbe-inactive {
	border-color: #aaaaaa;
}
.vbe-era-win10 .vbe-titlebar {
	height: 30px;
	padding-left: 8px;
	background: #ffffff;
	color: #111111;
	border-bottom: 1px solid #e5e5e5;
}
.vbe-era-win10.vbe-inactive .vbe-titlebar {
	color: #777777;
}
.vbe-era-win10 .vbe-cap-btn {
	width: 46px;
	height: 30px;
	color: #111111;
	font-size: 11px;
}
.vbe-era-win10 .vbe-cap-btn:hover {
	background: #e5e5e5;
}
.vbe-era-win10 .vbe-cap-close:hover {
	background: #e81123;
	color: #ffffff;
}

/* Windows 11 8px rounded Mica */
.vbe-era-win11 {
	background: rgba(243, 243, 243, 0.94);
	backdrop-filter: blur(20px) saturate(1.2);
	-webkit-backdrop-filter: blur(20px) saturate(1.2);
	border: 1px solid rgba(0, 0, 0, 0.14);
	border-radius: 8px;
	box-shadow: 0 12px 34px rgba(0, 0, 0, 0.34), 0 1px 2px rgba(0, 0, 0, 0.12);
}
.vbe-era-win11.vbe-inactive {
	background: rgba(247, 247, 247, 0.96);
}
.vbe-era-win11 .vbe-titlebar {
	height: 32px;
	padding-left: 10px;
	color: #1c1c1c;
	border-bottom: 1px solid rgba(0, 0, 0, 0.06);
}
.vbe-era-win11.vbe-inactive .vbe-titlebar {
	color: #707070;
}
.vbe-era-win11 .vbe-cap-btn {
	width: 46px;
	height: 32px;
	color: #1c1c1c;
	font-size: 11px;
}
.vbe-era-win11 .vbe-cap-btn:hover {
	background: rgba(0, 0, 0, 0.06);
}
.vbe-era-win11 .vbe-cap-close:hover {
	background: #c42b1c;
	color: #ffffff;
}

/* Prism Launcher built-in interactive UI */
.vbe-prism {
	display: flex;
	flex-direction: column;
	width: 100%;
	height: 100%;
	background: #1e2126;
	color: #e6e9ef;
	font-family: "Segoe UI", Tahoma, Arial, sans-serif;
	font-size: 12px;
	cursor: var(--vbe-cursor-arrow, default);
}
.vbe-prism button {
	cursor: var(--vbe-cursor-arrow, default) !important;
	font-family: inherit;
	font-size: 12px;
}
.vbe-prism input,
.vbe-prism textarea {
	cursor: var(--vbe-cursor-ibeam, text) !important;
}
.vbe-prism-toolbar {
	display: flex;
	align-items: center;
	gap: 4px;
	padding: 6px 8px;
	background: #272b33;
	border-bottom: 1px solid #14161a;
}
.vbe-prism-tb-btn {
	padding: 5px 10px;
	background: #323844;
	color: #eef1f6;
	border: 1px solid #444c5c;
	border-radius: 3px;
}
.vbe-prism-tb-btn:hover {
	background: #3d4554;
}
.vbe-prism-tb-btn.vbe-prism-active {
	background: #2e6fd9;
	border-color: #4f8cf0;
}
.vbe-prism-account {
	margin-left: auto;
	display: inline-flex;
	align-items: center;
	gap: 6px;
	padding: 4px 10px;
	background: #22262e;
	border: 1px solid #3c4352;
	border-radius: 3px;
	color: #d8dee9;
}
.vbe-prism-dot {
	width: 8px;
	height: 8px;
	border-radius: 50%;
	background: #43b581;
}
.vbe-prism-main {
	flex: 1 1 auto;
	min-height: 0;
	display: flex;
	overflow: hidden;
}
.vbe-prism-content {
	flex: 1 1 auto;
	padding: 12px;
	overflow-y: auto;
}
.vbe-prism-grid {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(136px, 1fr));
	gap: 10px;
}
.vbe-prism-card {
	display: flex;
	flex-direction: column;
	align-items: center;
	text-align: center;
	gap: 6px;
	padding: 12px 8px;
	background: #262a33;
	border: 1px solid #353b47;
	border-radius: 5px;
}
.vbe-prism-card:hover {
	background: #2d323d;
}
.vbe-prism-card.vbe-prism-selected {
	background: #273a57;
	border-color: #5294e2;
	box-shadow: inset 0 0 0 1px #5294e2;
}
.vbe-prism-cube {
	width: 40px;
	height: 40px;
	border-radius: 6px;
	display: flex;
	align-items: center;
	justify-content: center;
	font-weight: 700;
	font-size: 13px;
	color: #ffffff;
	box-shadow: inset 0 2px 0 rgba(255, 255, 255, 0.25), 0 2px 4px rgba(0, 0, 0, 0.35);
}
.vbe-prism-name {
	font-weight: 600;
	color: #f3f5f8;
}
.vbe-prism-meta {
	font-size: 11px;
	color: #9ba5b8;
}
.vbe-prism-sidebar {
	width: 176px;
	flex-shrink: 0;
	padding: 10px;
	background: #23272f;
	border-left: 1px solid #14161a;
	display: flex;
	flex-direction: column;
	gap: 6px;
}
.vbe-prism-side-title {
	font-weight: 700;
	font-size: 13px;
	margin-bottom: 2px;
	color: #ffffff;
}
.vbe-prism-side-sub {
	font-size: 11px;
	color: #9ba5b8;
	margin-bottom: 6px;
}
.vbe-prism-side-btn {
	width: 100%;
	padding: 6px 10px;
	text-align: left;
	background: #303642;
	color: #edf1f7;
	border: 1px solid #414959;
	border-radius: 3px;
}
.vbe-prism-side-btn:hover {
	background: #3b4250;
}
.vbe-prism-side-btn.vbe-prism-launch {
	background: #2f8f4e;
	border-color: #3fae63;
	font-weight: 700;
	text-align: center;
}
.vbe-prism-side-btn.vbe-prism-launch:hover {
	background: #37a35a;
}
.vbe-prism-panel {
	background: #252932;
	border: 1px solid #383f4d;
	border-radius: 4px;
	padding: 12px;
	display: flex;
	flex-direction: column;
	gap: 10px;
}
.vbe-prism-row {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 10px;
	padding: 6px 8px;
	background: #1f232b;
	border: 1px solid #323846;
	border-radius: 3px;
}
.vbe-prism-input {
	background: #181b21;
	color: #edf1f7;
	border: 1px solid #444d5e;
	border-radius: 3px;
	padding: 5px 8px;
	font-family: inherit;
	font-size: 12px;
}
.vbe-prism-status {
	display: flex;
	align-items: center;
	justify-content: space-between;
	padding: 5px 10px;
	background: #181a1f;
	border-top: 1px solid #101216;
	font-size: 11px;
	color: #a6b0c3;
}
`;

function ensureOverlayStyles(doc: Document): void {
	if (!doc.head || typeof doc.getElementById !== 'function') return;
	if (doc.getElementById(STYLE_ELEMENT_ID)) return;
	const style = doc.createElement('style');
	style.id = STYLE_ELEMENT_ID;
	style.textContent = OVERLAY_CSS;
	doc.head.appendChild(style);
}

interface PrismInstance {
	id: string;
	name: string;
	mcVersion: string;
	loader: string;
	color: string;
	badge: string;
	mods: Array<{ name: string; version: string; enabled: boolean }>;
}

function defaultPrismInstances(): PrismInstance[] {
	return [
		{
			id: 'fabric-1214',
			name: '1.21.4 Fabric',
			mcVersion: '1.21.4',
			loader: 'Fabric Loader 0.16.10',
			color: '#3c8527',
			badge: '1.21',
			mods: [
				{ name: 'Fabric API', version: '0.115.0+1.21.4', enabled: true },
				{ name: 'Sodium', version: '0.6.5+mc1.21.4', enabled: true },
				{ name: 'Lithium', version: '0.14.7+mc1.21.4', enabled: true },
				{ name: 'Mod Menu', version: '13.0.1', enabled: true },
			],
		},
		{
			id: 'forge-1204',
			name: '1.20.4 Forge',
			mcVersion: '1.20.4',
			loader: 'Forge 49.1.0',
			color: '#3b6ea5',
			badge: '1.20',
			mods: [
				{ name: 'JEI', version: '17.3.0.49', enabled: true },
				{ name: 'JourneyMap', version: '5.9.20', enabled: true },
				{ name: 'AppleSkin', version: '2.5.1+mc1.20.3', enabled: true },
			],
		},
		{
			id: 'modpack-1122',
			name: '1.12.2 Modpack',
			mcVersion: '1.12.2',
			loader: 'Forge 14.23.5.2860 (142 mods)',
			color: '#7e4a9b',
			badge: '1.12',
			mods: [
				{ name: 'Applied Energistics 2', version: 'rv6-stable-7', enabled: true },
				{ name: 'Thermal Expansion', version: '5.5.7.1', enabled: true },
				{ name: 'Tinkers Construct', version: '2.13.0.183', enabled: true },
				{ name: 'OptiFine HD U G5', version: 'G5', enabled: false },
			],
		},
		{
			id: 'beta-173',
			name: 'Beta 1.7.3',
			mcVersion: 'b1.7.3',
			loader: 'Classic Vanilla',
			color: '#8f6538',
			badge: 'b1.7',
			mods: [{ name: 'Betacraft Proxy', version: '1.09', enabled: true }],
		},
	];
}

function buildPrismLauncherView(doc: Document): HTMLElement {
	const instances = defaultPrismInstances();
	let selectedId = instances[0].id;
	let activeView: 'instances' | 'add' | 'mods' | 'settings' = 'instances';
	let runningId: string | null = null;
	const minMemoryMb = 1024;
	let maxMemoryMb = 4096;
	let javaPath = 'C:\\Program Files\\Eclipse Adoptium\\jdk-21\\bin\\javaw.exe';
	let statusText = 'Ready - Account: Darcy Reed (Microsoft)';

	const root = doc.createElement('div');
	root.className = 'vbe-prism';
	root.dataset.prismApp = 'true';

	const toolbar = doc.createElement('div');
	toolbar.className = 'vbe-prism-toolbar';

	const btnInstances = doc.createElement('button');
	btnInstances.type = 'button';
	btnInstances.className = 'vbe-prism-tb-btn';
	btnInstances.textContent = 'Instances';

	const btnAdd = doc.createElement('button');
	btnAdd.type = 'button';
	btnAdd.className = 'vbe-prism-tb-btn';
	btnAdd.textContent = 'Add Instance';

	const btnMods = doc.createElement('button');
	btnMods.type = 'button';
	btnMods.className = 'vbe-prism-tb-btn';
	btnMods.textContent = 'Mods';

	const btnSettings = doc.createElement('button');
	btnSettings.type = 'button';
	btnSettings.className = 'vbe-prism-tb-btn';
	btnSettings.textContent = 'Settings';

	const account = doc.createElement('div');
	account.className = 'vbe-prism-account';
	const dot = doc.createElement('span');
	dot.className = 'vbe-prism-dot';
	const accountLabel = doc.createElement('span');
	accountLabel.textContent = 'Darcy Reed';
	account.appendChild(dot);
	account.appendChild(accountLabel);

	toolbar.appendChild(btnInstances);
	toolbar.appendChild(btnAdd);
	toolbar.appendChild(btnMods);
	toolbar.appendChild(btnSettings);
	toolbar.appendChild(account);

	const main = doc.createElement('div');
	main.className = 'vbe-prism-main';

	const content = doc.createElement('div');
	content.className = 'vbe-prism-content';

	const sidebar = doc.createElement('div');
	sidebar.className = 'vbe-prism-sidebar';

	const statusBar = doc.createElement('div');
	statusBar.className = 'vbe-prism-status';
	const statusLeft = doc.createElement('span');
	const statusRight = doc.createElement('span');
	statusRight.textContent = 'Prism Launcher 9.2';
	statusBar.appendChild(statusLeft);
	statusBar.appendChild(statusRight);

	main.appendChild(content);
	main.appendChild(sidebar);
	root.appendChild(toolbar);
	root.appendChild(main);
	root.appendChild(statusBar);

	const getSelected = (): PrismInstance =>
		instances.find((inst) => inst.id === selectedId) ?? instances[0];

	const render = (): void => {
		const sel = getSelected();
		btnInstances.classList.toggle('vbe-prism-active', activeView === 'instances');
		btnAdd.classList.toggle('vbe-prism-active', activeView === 'add');
		btnMods.classList.toggle('vbe-prism-active', activeView === 'mods');
		btnSettings.classList.toggle('vbe-prism-active', activeView === 'settings');
		statusLeft.textContent = statusText;

		content.innerHTML = '';
		if (activeView === 'instances') {
			const grid = doc.createElement('div');
			grid.className = 'vbe-prism-grid';
			for (const inst of instances) {
				const card = doc.createElement('div');
				card.className = 'vbe-prism-card';
				if (inst.id === sel.id) card.classList.add('vbe-prism-selected');
				card.dataset.instanceId = inst.id;

				const cube = doc.createElement('div');
				cube.className = 'vbe-prism-cube';
				cube.style.background = inst.color;
				cube.textContent = inst.badge;

				const nameEl = doc.createElement('div');
				nameEl.className = 'vbe-prism-name';
				nameEl.textContent = inst.name;

				const metaEl = doc.createElement('div');
				metaEl.className = 'vbe-prism-meta';
				metaEl.textContent = inst.loader;

				card.appendChild(cube);
				card.appendChild(nameEl);
				card.appendChild(metaEl);
				card.addEventListener('click', () => {
					selectedId = inst.id;
					statusText = `Selected ${inst.name} (${inst.loader})`;
					render();
				});
				card.addEventListener('dblclick', () => {
					selectedId = inst.id;
					runningId = inst.id;
					statusText = `Launched ${inst.name} as Darcy Reed (${maxMemoryMb} MiB heap)`;
					render();
				});
				grid.appendChild(card);
			}
			content.appendChild(grid);
		} else if (activeView === 'add') {
			const panel = doc.createElement('div');
			panel.className = 'vbe-prism-panel';

			const heading = doc.createElement('div');
			heading.style.fontWeight = '700';
			heading.textContent = 'Create New Minecraft Instance';

			const nameInput = doc.createElement('input');
			nameInput.className = 'vbe-prism-input';
			nameInput.placeholder = 'Instance name (e.g. 1.21.4 Vanilla)';
			nameInput.value = '1.21.4 NeoForge';

			const verInput = doc.createElement('input');
			verInput.className = 'vbe-prism-input';
			verInput.placeholder = 'Minecraft version';
			verInput.value = '1.21.4';

			const createBtn = doc.createElement('button');
			createBtn.type = 'button';
			createBtn.className = 'vbe-prism-side-btn vbe-prism-launch';
			createBtn.textContent = 'Create Instance';
			createBtn.addEventListener('click', () => {
				const cleanName = nameInput.value.trim() || 'Custom Instance';
				const cleanVer = verInput.value.trim() || '1.21.4';
				const id = `custom-${Date.now().toString(36)}`;
				instances.push({
					id,
					name: cleanName,
					mcVersion: cleanVer,
					loader: `Custom (${cleanVer})`,
					color: '#2d7d9a',
					badge: cleanVer.slice(0, 4),
					mods: [],
				});
				selectedId = id;
				activeView = 'instances';
				statusText = `Created instance ${cleanName}`;
				render();
			});

			panel.appendChild(heading);
			panel.appendChild(nameInput);
			panel.appendChild(verInput);
			panel.appendChild(createBtn);
			content.appendChild(panel);
		} else if (activeView === 'mods') {
			const panel = doc.createElement('div');
			panel.className = 'vbe-prism-panel';
			const heading = doc.createElement('div');
			heading.style.fontWeight = '700';
			heading.textContent = `Mods for ${sel.name}`;
			panel.appendChild(heading);

			if (sel.mods.length === 0) {
				const empty = doc.createElement('div');
				empty.className = 'vbe-prism-meta';
				empty.textContent = 'No mods installed in this instance.';
				panel.appendChild(empty);
			} else {
				for (const mod of sel.mods) {
					const row = doc.createElement('div');
					row.className = 'vbe-prism-row';
					const left = doc.createElement('span');
					left.textContent = `${mod.name} (${mod.version})`;
					const toggle = doc.createElement('button');
					toggle.type = 'button';
					toggle.className = 'vbe-prism-tb-btn';
					toggle.textContent = mod.enabled ? 'Enabled' : 'Disabled';
					toggle.addEventListener('click', () => {
						mod.enabled = !mod.enabled;
						statusText = `${mod.name} ${mod.enabled ? 'enabled' : 'disabled'} in ${sel.name}`;
						render();
					});
					row.appendChild(left);
					row.appendChild(toggle);
					panel.appendChild(row);
				}
			}
			content.appendChild(panel);
		} else {
			const panel = doc.createElement('div');
			panel.className = 'vbe-prism-panel';
			const heading = doc.createElement('div');
			heading.style.fontWeight = '700';
			heading.textContent = 'Prism Launcher Settings';

			const javaRow = doc.createElement('div');
			javaRow.className = 'vbe-prism-row';
			const javaLabel = doc.createElement('span');
			javaLabel.textContent = 'Java Runtime';
			const javaInput = doc.createElement('input');
			javaInput.className = 'vbe-prism-input';
			javaInput.style.flex = '1';
			javaInput.value = javaPath;
			javaInput.addEventListener('change', () => {
				javaPath = javaInput.value.trim() || javaPath;
				statusText = 'Updated Java runtime path';
			});
			javaRow.appendChild(javaLabel);
			javaRow.appendChild(javaInput);

			const memRow = doc.createElement('div');
			memRow.className = 'vbe-prism-row';
			const memLabel = doc.createElement('span');
			memLabel.textContent = `Memory Allocation: ${minMemoryMb} MiB - ${maxMemoryMb} MiB`;
			const memBtn = doc.createElement('button');
			memBtn.type = 'button';
			memBtn.className = 'vbe-prism-tb-btn';
			memBtn.textContent = 'Cycle Max RAM';
			memBtn.addEventListener('click', () => {
				maxMemoryMb = maxMemoryMb === 4096 ? 8192 : maxMemoryMb === 8192 ? 2048 : 4096;
				statusText = `Max JVM memory set to ${maxMemoryMb} MiB`;
				render();
			});
			memRow.appendChild(memLabel);
			memRow.appendChild(memBtn);

			panel.appendChild(heading);
			panel.appendChild(javaRow);
			panel.appendChild(memRow);
			content.appendChild(panel);
		}

		sidebar.innerHTML = '';
		const sideTitle = doc.createElement('div');
		sideTitle.className = 'vbe-prism-side-title';
		sideTitle.textContent = sel.name;

		const sideSub = doc.createElement('div');
		sideSub.className = 'vbe-prism-side-sub';
		sideSub.textContent = `Minecraft ${sel.mcVersion} - ${sel.loader}`;

		const launchBtn = doc.createElement('button');
		launchBtn.type = 'button';
		launchBtn.className = 'vbe-prism-side-btn vbe-prism-launch';
		launchBtn.textContent = runningId === sel.id ? 'Kill Instance' : 'Launch';
		launchBtn.addEventListener('click', () => {
			if (runningId === sel.id) {
				runningId = null;
				statusText = `Stopped ${sel.name}`;
			} else {
				runningId = sel.id;
				statusText = `Launching ${sel.name} as Darcy Reed (${maxMemoryMb} MiB)...`;
			}
			render();
		});

		const sideModsBtn = doc.createElement('button');
		sideModsBtn.type = 'button';
		sideModsBtn.className = 'vbe-prism-side-btn';
		sideModsBtn.textContent = `Mods (${sel.mods.length})`;
		sideModsBtn.addEventListener('click', () => {
			activeView = 'mods';
			render();
		});

		const sideSettingsBtn = doc.createElement('button');
		sideSettingsBtn.type = 'button';
		sideSettingsBtn.className = 'vbe-prism-side-btn';
		sideSettingsBtn.textContent = 'Settings';
		sideSettingsBtn.addEventListener('click', () => {
			activeView = 'settings';
			render();
		});

		const sideAddBtn = doc.createElement('button');
		sideAddBtn.type = 'button';
		sideAddBtn.className = 'vbe-prism-side-btn';
		sideAddBtn.textContent = 'Add Instance';
		sideAddBtn.addEventListener('click', () => {
			activeView = 'add';
			render();
		});

		sidebar.appendChild(sideTitle);
		sidebar.appendChild(sideSub);
		sidebar.appendChild(launchBtn);
		sidebar.appendChild(sideModsBtn);
		sidebar.appendChild(sideSettingsBtn);
		sidebar.appendChild(sideAddBtn);
	};

	btnInstances.addEventListener('click', () => {
		activeView = 'instances';
		render();
	});
	btnAdd.addEventListener('click', () => {
		activeView = 'add';
		render();
	});
	btnMods.addEventListener('click', () => {
		activeView = 'mods';
		render();
	});
	btnSettings.addEventListener('click', () => {
		activeView = 'settings';
		render();
	});

	render();
	return root;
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

const ELECTRON_IFRAME_ALLOW = 'clipboard-read; clipboard-write; fullscreen; cross-origin-isolated';

async function launchRealElectronApp(
	appId: ElectronWindowsAppId,
	api: DesktopAPI,
	spec: ElectronWindowsAppSpec
): Promise<void> {
	switch (appId) {
		case 'vscode': {
			const { launchVSCode } = await import('../../electron/vscodeLauncher');
			await launchVSCode(api, { icon: spec.iconUrl });
			return;
		}
		case 'claude': {
			const { launchClaudeDesktop } = await import('../../electron/claudeDesktopShim');
			await launchClaudeDesktop(api, []);
			return;
		}
		case 'cursor': {
			const { launchCursor } = await import('../../electron/cursorLauncher');
			await launchCursor(api, { icon: spec.iconUrl });
			return;
		}
		case 'opencode': {
			const { launchOpenCodeDesktop } = await import('../../electron/opencodeLauncher');
			await launchOpenCodeDesktop(api, []);
			return;
		}
		case 'antigravity': {
			const { launchAntigravityNative } = await import('../../electron/antigravityLauncher');
			await launchAntigravityNative(api, []);
			return;
		}
		case 'vesktop': {
			const { launchAsarApp } = await import('../../electron/loader');
			await launchAsarApp(api, spec.bootUrl, {
				appId: 'vesktop',
				name: spec.title,
				icon: spec.iconUrl,
				fallbackUrl: 'https://discord.com/app',
				width: spec.defaultWidth,
				height: spec.defaultHeight,
			});
			return;
		}
		default:
			return;
	}
}

interface ManagedWindow {
	readonly id: string;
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
		} else if (options?.cursor && !host.externalCursor) {
			host.setCursor(options.cursor);
		}
		return host.openApp(appId, editionId);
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
	private readonly launchElectronAppOverride?: ElectronWindowsHostOptions['launchElectronApp'];
	private externalCursor: RustCursor | null = null;
	private ownedCursor: RustCursor | null = null;
	private ownedCursorEraSet: EditionCursorEraSet | null = null;
	private activeCursorTarget: HTMLElement | null = null;
	private activeCursorShape: string | null = null;
	private activeEditionId = 11;
	private nextZ = 10;
	private nextSeq = 1;
	private activeId: string | null = null;
	private disposed = false;

	constructor(container: HTMLElement, options: ElectronWindowsHostOptions = {}) {
		this.container = container;
		this.doc = container.ownerDocument ?? document;
		this.onWindowChange = options.onWindowChange;
		this.launchElectronAppOverride = options.launchElectronApp;
		this.externalCursor = options.cursor ?? null;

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
		this.overlay.appendChild(this.minTray);

		container.appendChild(this.overlay);
	}

	setCursor(cursor: RustCursor | null): void {
		this.externalCursor = cursor;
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
			injectWindowsCursorIntoIframe(iframe, win.editionId, win.cursorVars);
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
		const desktopWin: DesktopWindow = {
			element: managed.el,
			content: managed.body,
			controls: managed.capButtons,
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
						const iframe = this.doc.createElement('iframe');
						iframe.className = 'vbe-iframe vbe-frame';
						iframe.setAttribute('allow', ELECTRON_IFRAME_ALLOW);
						iframe.title = title;
						iframe.src = url;
						win.content.appendChild(iframe);
						return () => {
							iframe.src = 'about:blank';
							iframe.remove();
						};
					},
				});
			},
			openBrowser: (url?: string): void => {
				if (!url) return;
				if (typeof window !== 'undefined' && typeof window.open === 'function') {
					window.open(url, '_blank', 'noopener');
				}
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
		const el = this.doc.createElement('div');
		el.className = `vbe-win vbe-window ${metrics.chromeClass} vbe-active`;
		el.dataset.vbeWinId = winId;
		el.dataset.vbeAppId = spec.id;
		el.dataset.vbeEdition = String(metrics.editionId);
		el.dataset.vbeEra = metrics.era;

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
		minBtn.textContent = '_';

		const maxBtn = this.doc.createElement('button');
		maxBtn.type = 'button';
		maxBtn.className = 'vbe-cap-btn vbe-cap-max';
		maxBtn.title = 'Maximize';
		maxBtn.setAttribute('aria-label', 'Maximize');
		maxBtn.textContent = '[]';

		const closeBtn = this.doc.createElement('button');
		closeBtn.type = 'button';
		closeBtn.className = 'vbe-cap-btn vbe-cap-close';
		closeBtn.title = 'Close';
		closeBtn.setAttribute('aria-label', 'Close');
		closeBtn.textContent = 'X';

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
		void resolveEditionCursorCssVars(metrics.editionId).then((resolved) => {
			if (this.disposed || !this.windows.has(winId)) return;
			managed.cursorVars = resolved;
			applyEditionCursorVarsToElement(el, resolved);
			applyEditionCursorVarsToElement(this.overlay, resolved);
			for (const frame of managed.trackedIframes) {
				injectWindowsCursorIntoIframe(frame, managed.editionId, resolved);
			}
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
				if (!managed.maximized) {
					this.setWindowCursorShape(managed, resizeShape);
				}
			};
			const onEdgeLeave = (): void => {
				this.setWindowCursorShape(managed, 'arrow');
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

		// Sync Windows edition cursor across window chrome, inputs, and clean reset on pointerleave.
		const onWinPointerDown = (): void => {
			this.focusWindow(winId);
		};
		const onWinPointerMove = (ev: PointerEvent): void => {
			const target = ev.target as Partial<HTMLElement> | null;
			const resizeDir = target?.dataset?.resizeDir as ResizeDirection | undefined;
			if (resizeDir && !managed.maximized) {
				this.setWindowCursorShape(managed, cursorShapeForResizeDir(resizeDir));
			} else if (isTextInputTarget(ev.target)) {
				this.setWindowCursorShape(managed, 'ibeam');
			} else {
				this.setWindowCursorShape(managed, 'arrow');
			}
		};
		const onWinPointerLeave = (): void => {
			this.resetWindowCursor(managed);
		};
		el.addEventListener('pointerdown', onWinPointerDown);
		el.addEventListener('pointermove', onWinPointerMove);
		el.addEventListener('pointerleave', onWinPointerLeave);
		managed.cleanupFns.push(() => {
			el.removeEventListener('pointerdown', onWinPointerDown);
			el.removeEventListener('pointermove', onWinPointerMove);
			el.removeEventListener('pointerleave', onWinPointerLeave);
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
		this.focusWindow(winId);
		this.setWindowCursorShape(managed, 'arrow');

		if (spec.sourceUrl || spec.manifestUrl) {
			void loadElectronAppMetadata(spec.id).then((meta) => {
				if (this.disposed || !this.windows.has(winId)) return;
				if (meta.version) {
					el.dataset.appVersion = meta.version;
					titlebar.title = `${spec.title} (${meta.version})`;
				}
				if (meta.commit) {
					el.dataset.appCommit = meta.commit;
				}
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

		if (spec.id === 'prism-launcher') {
			body.appendChild(buildPrismLauncherView(this.doc));
		} else if (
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
					const msg = err instanceof Error ? err.message : String(err);
					body.innerHTML = '';
					const errBox = this.doc.createElement('div');
					errBox.className = 'vbe-boot-status';
					errBox.textContent = `Failed to start ${spec.title}: ${msg}`;
					body.appendChild(errBox);
				});
		} else {
			const iframe = this.doc.createElement('iframe');
			iframe.className = 'vbe-iframe vbe-frame';
			iframe.setAttribute('allow', ELECTRON_IFRAME_ALLOW);
			iframe.style.background = spec.backgroundColor;
			iframe.dataset.electronApp = spec.id;
			iframe.title = spec.title;
			const plan = resolveElectronAppBootPlan(spec);
			this.configureElectronIframe(managed, iframe);
			this.ensureServiceWorkerAndLoad(spec, iframe, plan.entryUrl);
			body.appendChild(iframe);
		}

		this.emitChange();
		return managed.handle;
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
		this.overlay.remove();
	}

	private ensureServiceWorkerAndLoad(
		spec: ElectronWindowsAppSpec,
		iframe: HTMLIFrameElement,
		targetUrl: string
	): void {
		const nav = typeof navigator !== 'undefined' ? navigator : undefined;
		if (spec.swUrl && nav?.serviceWorker && typeof nav.serviceWorker.register === 'function') {
			const scope = spec.swUrl.slice(0, spec.swUrl.lastIndexOf('/') + 1);
			void nav.serviceWorker
				.register(spec.swUrl, { scope, updateViaCache: 'none' })
				.then((reg) => waitForServiceWorkerActive(reg))
				.catch(() => {
					// Load iframe even if SW registration fails in non-secure or test contexts.
				})
				.finally(() => {
					if (!this.disposed) {
						iframe.src = targetUrl;
					}
				});
			return;
		}
		iframe.src = targetUrl;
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

	private focusWindow(winId: string): void {
		const target = this.windows.get(winId);
		if (!target) return;
		target.zIndex = this.nextZ++;
		this.activeId = winId;
		for (const m of this.windows.values()) {
			const isActive = m.id === winId && !m.minimized;
			m.el.classList.toggle('vbe-active', isActive);
			m.el.classList.toggle('vbe-inactive', !isActive);
			for (const listener of m.stateListeners) {
				listener({ maximized: m.maximized, focused: isActive });
			}
		}
		target.el.style.zIndex = String(target.zIndex);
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
			img.src = win.spec.iconUrl;
			img.alt = '';
			const label = this.doc.createElement('span');
			label.textContent = win.spec.title;
			pill.appendChild(img);
			pill.appendChild(label);
			pill.addEventListener('click', () => this.restoreWindow(win.id));
			win.minPill = pill;
			this.minTray.appendChild(pill);
		}

		if (this.activeId === winId) {
			this.focusTopVisibleWindow();
		}
		this.emitChange();
	}

	private restoreWindow(winId: string): void {
		const win = this.windows.get(winId);
		if (!win) return;
		if (win.minimized) {
			win.minimized = false;
			win.el.classList.remove('vbe-minimized');
			if (win.minPill) {
				win.minPill.remove();
				win.minPill = null;
			}
		} else if (win.maximized && win.restoreBounds) {
			win.maximized = false;
			win.el.classList.remove('vbe-maximized');
			win.maxBtn.textContent = '[]';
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
		}
		this.focusWindow(winId);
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
		win.maxBtn.textContent = '][';
		win.maxBtn.title = 'Restore';
		win.bounds = {
			x: 0,
			y: 0,
			width: Math.max(win.spec.minWidth, vpW),
			height: Math.max(win.spec.minHeight, vpH - win.metrics.taskbarHeight),
		};
		this.applyBounds(win);
		this.focusWindow(winId);
		this.emitChange();
	}

	private closeWindow(winId: string, emit = true): void {
		const win = this.windows.get(winId);
		if (!win) return;
		this.resetWindowCursor(win);
		for (const fn of win.cleanupFns) {
			fn();
		}
		win.cleanupFns.length = 0;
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

	private beginDrag(win: ManagedWindow, startEv: PointerEvent): void {
		let originClientX = startEv.clientX;
		let originClientY = startEv.clientY;
		let startBounds = { ...win.bounds };
		let tearingFromMax = win.maximized;
		const overlayRect = this.overlay.getBoundingClientRect();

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
				win.maxBtn.textContent = '[]';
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

		const onUp = (): void => {
			this.overlay.classList.remove('vbe-dragging');
			this.resetWindowCursor(win);
			this.doc.removeEventListener('pointermove', onMove);
			this.doc.removeEventListener('pointerup', onUp);
			this.doc.removeEventListener('pointercancel', onUp);
		};

		this.doc.addEventListener('pointermove', onMove);
		this.doc.addEventListener('pointerup', onUp);
		this.doc.addEventListener('pointercancel', onUp);
	}

	private beginResize(win: ManagedWindow, dir: ResizeDirection, startEv: PointerEvent): void {
		const startClientX = startEv.clientX;
		const startClientY = startEv.clientY;
		const start = { ...win.bounds };
		this.overlay.classList.add('vbe-dragging');
		this.setWindowCursorShape(win, cursorShapeForResizeDir(dir));

		const onMove = (ev: PointerEvent): void => {
			const dx = ev.clientX - startClientX;
			const dy = ev.clientY - startClientY;
			const { width: vpW, height: vpH } = this.getViewportSize();
			const maxBottom = Math.max(win.spec.minHeight, vpH - win.metrics.taskbarHeight);

			let left = start.x;
			let top = start.y;
			let right = start.x + start.width;
			let bottom = start.y + start.height;

			if (dir.includes('e')) {
				right = Math.min(vpW, Math.max(left + win.spec.minWidth, start.x + start.width + dx));
			}
			if (dir.includes('s')) {
				bottom = Math.min(maxBottom, Math.max(top + win.spec.minHeight, start.y + start.height + dy));
			}
			if (dir.includes('w')) {
				left = Math.max(0, Math.min(right - win.spec.minWidth, start.x + dx));
			}
			if (dir.includes('n')) {
				top = Math.max(0, Math.min(bottom - win.spec.minHeight, start.y + dy));
			}

			win.bounds = {
				x: Math.round(left),
				y: Math.round(top),
				width: Math.round(right - left),
				height: Math.round(bottom - top),
			};
			this.applyBounds(win);
		};

		const onUp = (): void => {
			this.overlay.classList.remove('vbe-dragging');
			this.resetWindowCursor(win);
			this.doc.removeEventListener('pointermove', onMove);
			this.doc.removeEventListener('pointerup', onUp);
			this.doc.removeEventListener('pointercancel', onUp);
		};

		this.doc.addEventListener('pointermove', onMove);
		this.doc.addEventListener('pointerup', onUp);
		this.doc.addEventListener('pointercancel', onUp);
	}

	private emitChange(): void {
		this.onWindowChange?.(this.getWindows());
	}
}

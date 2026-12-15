// Real-EXE .vab Co-Executor for VibeNativeWinSession.
// Runs real Windows x86 PE executables from /app-bundles/index.json alongside the native
// Rust desktop in background Win32SessionWorker isolates and pushes their live RGBA32
// GDI framebuffers into WASM via setExeSurface(winId, rgba, width, height).

import type { AppBundleIndex, AppBundleIndexEntry } from '../../nt/appBundles';
import type { NtFsLike } from '../../nt/types';
import type { HleSessionToPage } from '../../nt/x86hle/hleSessionProtocol';
import type { X86HleMouseKind } from '../../nt/x86hle/runner';
import type { Win32CompatProfile } from '../../nt/x86hle/win32Hle';
import type { Win32SessionWorker } from '../win32SessionWorker';

export type CoExecEventType = 'open' | 'pointer' | 'key' | 'resize' | 'close';

export interface CoExecOpenEvent {
	type: 'open';
	winId: number;
	exe: string;
	bundleId?: string;
	edition?: string;
	width?: number;
	height?: number;
	args?: string[];
	commandLine?: string;
}

export interface CoExecPointerEvent {
	type: 'pointer';
	winId: number;
	kind?: X86HleMouseKind | 'down' | 'up';
	x: number;
	y: number;
	buttons?: number;
	button?: number;
}

export interface CoExecKeyEvent {
	type: 'key';
	winId: number;
	kind?: 'down' | 'up' | 'char';
	keyCode?: number;
	scancode?: number;
	vk?: number;
	pressed?: boolean;
	char?: string;
	lParam?: number;
}

export interface CoExecResizeEvent {
	type: 'resize';
	winId: number;
	width: number;
	height: number;
}

export interface CoExecCloseEvent {
	type: 'close';
	winId: number;
}

export type CoExecEvent =
	| CoExecOpenEvent
	| CoExecPointerEvent
	| CoExecKeyEvent
	| CoExecResizeEvent
	| CoExecCloseEvent;

export interface CoExecResolvedBundle {
	bundleKey: string;
	entry: AppBundleIndexEntry;
	exeName: string;
	stem: string;
	targetEdition: string;
	isVapp: boolean;
}

export type CoExecSessionStatus = 'resolving' | 'booting' | 'running' | 'fallback' | 'error' | 'closed';

export interface CoExecBackendHandle {
	sendPointer(ev: CoExecPointerEvent): void;
	sendKey(ev: CoExecKeyEvent): void;
	resize(width: number, height: number): void;
	dispose(): void;
}

export interface CoExecBackendSpawnRequest {
	winId: number;
	resolved: CoExecResolvedBundle;
	event: CoExecOpenEvent;
	onFrame: (rgba: Uint8Array, width: number, height: number) => void;
	onExit: (code: number) => void;
	onError: (message: string) => void;
}

export interface CoExecExeSession {
	readonly winId: number;
	readonly exe: string;
	readonly edition: string;
	readonly requestedBundleId?: string;
	bundleKey: string | null;
	status: CoExecSessionStatus;
	width: number;
	height: number;
	framesReceived: number;
	lastError: string | null;
	disposed: boolean;
}

export interface VibeExeCoExecutorOptions {
	enabled?: boolean;
	edition?: string;
	onSurface: (winId: number, rgba: Uint8Array, width: number, height: number) => void;
	onClearSurface?: (winId: number) => void;
	onError?: (winId: number, exe: string, message: string) => void;
	loadBundleIndex?: () => Promise<AppBundleIndex | null>;
	openBundle?: (bundleKey: string) => Promise<boolean>;
	spawnBackend?: (req: CoExecBackendSpawnRequest) => Promise<CoExecBackendHandle | null>;
}

interface InternalCoExecSession extends CoExecExeSession {
	backend: CoExecBackendHandle | null;
	pendingInputs: Array<CoExecPointerEvent | CoExecKeyEvent | CoExecResizeEvent>;
	bootPromise: Promise<void> | null;
}

const MAX_PENDING_INPUTS = 64;

// Canonical stem aliases from common Windows executable names to /app-bundles/index.json stems.
const EXE_STEM_ALIASES: Readonly<Record<string, string>> = {
	devcpp: 'dev-cpp',
	'dev-c++': 'dev-cpp',
	'notepad++': 'notepadpp',
	npp: 'notepadpp',
	iexplore: 'internet-explorer',
	wmplayer: 'windows-media-player',
	write: 'wordpad',
	doukutsu: 'cavestory',
	ski32: 'skifree',
	ida: 'idafree',
	idaq: 'idafree',
	idag: 'idafree',
	winzip32: 'winzip',
	foxitreader: 'foxit',
	sndvol: 'sndvol32',
	paint: 'mspaint',
	pbrush: 'mspaint',
	winhlp32: 'help',
	msimn: 'outlook-express',
	conf: 'netmeeting',
	hypertrm: 'hypertrm',
	msmsgs: 'messenger',
};

const EDITION_FALLBACK_ORDER: readonly string[] = [
	'winxp',
	'win2k',
	'win7',
	'win10',
	'win11',
	'winme',
	'win98',
	'win95',
	'winnt4',
	'winnt351',
];

function normalizeEditionSlug(raw: string | undefined): string {
	const s = (raw ?? '').trim().toLowerCase();
	if (!s) return 'winxp';
	if (s.includes('win11') || s.includes('tiny11')) return 'win11';
	if (s.includes('win10') || s.includes('tiny10')) return 'win10';
	if (s.includes('win81') || s.includes('tiny81') || s.includes('win8')) return 'win7';
	if (s.includes('win7') || s.includes('tiny7') || s.includes('vista')) return 'win7';
	if (s.includes('winxp') || s === 'xp') return 'winxp';
	if (s.includes('win2k') || s.includes('2000')) return 'win2k';
	if (s.includes('winme')) return 'winme';
	if (s.includes('win98')) return 'win98';
	if (s.includes('win95')) return 'win95';
	if (s.includes('winnt4') || s.includes('nt4')) return 'winnt4';
	return s;
}

function buildEditionFallbackList(edition?: string): string[] {
	const primary = normalizeEditionSlug(edition);
	const list: string[] = [primary];
	for (const ed of EDITION_FALLBACK_ORDER) {
		if (!list.includes(ed)) list.push(ed);
	}
	return list;
}

function extractExeBaseAndStem(rawExe: string): { exeName: string; stem: string } {
	const cleaned = rawExe.trim().replace(/^["']|["']$/g, '');
	const base = (cleaned.split(/[\\/]/).pop() ?? cleaned).toLowerCase();
	const rawStem = base.replace(/\.(exe|com|msc|cpl|bat|cmd)$/i, '');
	const stem = EXE_STEM_ALIASES[rawStem] ?? rawStem;
	const exeName = base.includes('.') ? base : `${rawStem || stem}.exe`;
	return { exeName, stem };
}

function editionFromBundleKey(bundleKey: string, fallback: string): string {
	const at = bundleKey.indexOf('@');
	if (at < 0) return fallback;
	const suffix = bundleKey.slice(at + 1).toLowerCase();
	const match = /^(win\d+[a-z0-9]*|winxp|win2k|winme|winnt\d+)/.exec(suffix);
	return match ? match[1]! : fallback;
}

/**
 * Resolves a Windows executable name, optional explicit bundleId, and guest edition
 * against `/app-bundles/index.json` with deterministic edition fallbacks
 * (requested edition -> winxp -> win2k -> win7 -> ...).
 */
export function resolveExeBundle(
	exe: string,
	bundleId: string | undefined,
	edition: string | undefined,
	index: AppBundleIndex | null
): CoExecResolvedBundle | null {
	const bundles = index?.bundles;
	if (!bundles) return null;

	const keys = Object.keys(bundles);
	const keyByLower = new Map<string, string>();
	for (const k of keys) keyByLower.set(k.toLowerCase(), k);

	const { exeName, stem } = extractExeBaseAndStem(exe);

	// 1. Explicit bundleId takes precedence if present in the index.
	if (bundleId && bundleId.trim()) {
		const trimmedId = bundleId.trim();
		const exactKey = bundles[trimmedId] ? trimmedId : keyByLower.get(trimmedId.toLowerCase());
		if (exactKey && bundles[exactKey]) {
			return {
				bundleKey: exactKey,
				entry: bundles[exactKey]!,
				exeName,
				stem,
				targetEdition: editionFromBundleKey(exactKey, normalizeEditionSlug(edition)),
				isVapp: exactKey.toLowerCase().startsWith('vapp-'),
			};
		}
	}

	if (!stem) return null;

	// If exe itself is already a bundle key (e.g. "vapp-dev-cpp@win2k" or "win7-calc@win7").
	const directKey = keyByLower.get(exe.trim().toLowerCase());
	if (directKey && bundles[directKey]) {
		return {
			bundleKey: directKey,
			entry: bundles[directKey]!,
			exeName,
			stem,
			targetEdition: editionFromBundleKey(directKey, normalizeEditionSlug(edition)),
			isVapp: directKey.toLowerCase().startsWith('vapp-'),
		};
	}

	const editions = buildEditionFallbackList(edition);

	// 2. Edition-ordered match: exact inbox bundle -> cross-edition inbox -> vapp bundle.
	for (const ed of editions) {
		const exactInbox = keyByLower.get(`${ed}-${stem}@${ed}`);
		if (exactInbox && bundles[exactInbox]) {
			return {
				bundleKey: exactInbox,
				entry: bundles[exactInbox]!,
				exeName,
				stem,
				targetEdition: editionFromBundleKey(exactInbox, ed),
				isVapp: false,
			};
		}
		const prefixInbox = `${ed}-${stem}@`;
		const crossInbox = keys.find((k) => k.toLowerCase().startsWith(prefixInbox));
		if (crossInbox && bundles[crossInbox]) {
			return {
				bundleKey: crossInbox,
				entry: bundles[crossInbox]!,
				exeName,
				stem,
				targetEdition: editionFromBundleKey(crossInbox, ed),
				isVapp: false,
			};
		}
		const exactVapp = keyByLower.get(`vapp-${stem}@${ed}`);
		if (exactVapp && bundles[exactVapp]) {
			return {
				bundleKey: exactVapp,
				entry: bundles[exactVapp]!,
				exeName,
				stem,
				targetEdition: editionFromBundleKey(exactVapp, ed),
				isVapp: true,
			};
		}
	}

	// 3. Versioned vapp bundle fallback (e.g. vapp-blender@win2k-1.60, vapp-skifree@win32-freeware).
	const vappPrefix = `vapp-${stem}@`;
	const anyVapp = keys.find((k) => k.toLowerCase().startsWith(vappPrefix));
	if (anyVapp && bundles[anyVapp]) {
		return {
			bundleKey: anyVapp,
			entry: bundles[anyVapp]!,
			exeName,
			stem,
			targetEdition: editionFromBundleKey(anyVapp, normalizeEditionSlug(edition)),
			isVapp: true,
		};
	}

	// 4. Any remaining inbox bundle for this stem across editions.
	const suffixToken = `-${stem}@`;
	const anyInbox = keys.find((k) => {
		const lower = k.toLowerCase();
		return !lower.startsWith('vapp-') && lower.includes(suffixToken);
	});
	if (anyInbox && bundles[anyInbox]) {
		return {
			bundleKey: anyInbox,
			entry: bundles[anyInbox]!,
			exeName,
			stem,
			targetEdition: editionFromBundleKey(anyInbox, normalizeEditionSlug(edition)),
			isVapp: false,
		};
	}

	return null;
}

function asFiniteInt(value: unknown, fallback = 0): number {
	return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback;
}

/**
 * Normalizes raw event objects polled from WASM (accepting either camelCase or snake_case fields).
 */
export function normalizeCoExecEvent(raw: unknown): CoExecEvent | null {
	if (!raw || typeof raw !== 'object') return null;
	const rec = raw as Record<string, unknown>;
	const typeRaw = typeof rec.type === 'string' ? rec.type.trim().toLowerCase() : '';
	const winId = asFiniteInt(rec.winId ?? rec.win_id, -1);
	if (winId < 0) return null;

	switch (typeRaw) {
		case 'open': {
			const exe = typeof rec.exe === 'string' ? rec.exe.trim() : '';
			if (!exe) return null;
			const bundleId =
				typeof rec.bundleId === 'string'
					? rec.bundleId
					: typeof rec.bundle_id === 'string'
						? rec.bundle_id
						: undefined;
			const edition = typeof rec.edition === 'string' ? rec.edition : undefined;
			const width = typeof rec.width === 'number' && rec.width > 0 ? Math.trunc(rec.width) : undefined;
			const height = typeof rec.height === 'number' && rec.height > 0 ? Math.trunc(rec.height) : undefined;
			const commandLine =
				typeof rec.commandLine === 'string'
					? rec.commandLine
					: typeof rec.command_line === 'string'
						? rec.command_line
						: undefined;
			const args = Array.isArray(rec.args) ? rec.args.map((a) => String(a)) : undefined;
			return { type: 'open', winId, exe, bundleId, edition, width, height, args, commandLine };
		}
		case 'pointer': {
			const x = asFiniteInt(rec.x, 0);
			const y = asFiniteInt(rec.y, 0);
			const buttons = typeof rec.buttons === 'number' ? rec.buttons | 0 : undefined;
			const button = typeof rec.button === 'number' ? rec.button | 0 : undefined;
			const kind = typeof rec.kind === 'string' ? (rec.kind as CoExecPointerEvent['kind']) : undefined;
			return { type: 'pointer', winId, kind, x, y, buttons, button };
		}
		case 'key': {
			const kind =
				rec.kind === 'down' || rec.kind === 'up' || rec.kind === 'char'
					? rec.kind
					: typeof rec.pressed === 'boolean'
						? rec.pressed
							? 'down'
							: 'up'
						: 'down';
			const keyCode =
				typeof rec.keyCode === 'number'
					? rec.keyCode | 0
					: typeof rec.key_code === 'number'
						? rec.key_code | 0
						: typeof rec.vk === 'number'
							? rec.vk | 0
							: undefined;
			const scancode = typeof rec.scancode === 'number' ? rec.scancode | 0 : undefined;
			const pressed = typeof rec.pressed === 'boolean' ? rec.pressed : kind !== 'up';
			const char = typeof rec.char === 'string' ? rec.char : undefined;
			const lParam =
				typeof rec.lParam === 'number'
					? rec.lParam | 0
					: typeof rec.l_param === 'number'
						? rec.l_param | 0
						: undefined;
			return { type: 'key', winId, kind, keyCode, scancode, vk: keyCode, pressed, char, lParam };
		}
		case 'resize': {
			const width = asFiniteInt(rec.width, 0);
			const height = asFiniteInt(rec.height, 0);
			if (width <= 0 || height <= 0) return null;
			return { type: 'resize', winId, width, height };
		}
		case 'close':
			return { type: 'close', winId };
		default:
			return null;
	}
}

export function parseCoExecEventsJson(eventsJson: string | null | undefined): CoExecEvent[] {
	if (!eventsJson) return [];
	const trimmed = eventsJson.trim();
	if (!trimmed) return [];
	try {
		const parsed = JSON.parse(trimmed) as unknown;
		const rawList = Array.isArray(parsed)
			? parsed
			: parsed && typeof parsed === 'object' && Array.isArray((parsed as { events?: unknown[] }).events)
				? (parsed as { events: unknown[] }).events
				: [parsed];
		const out: CoExecEvent[] = [];
		for (const item of rawList) {
			const ev = normalizeCoExecEvent(item);
			if (ev) out.push(ev);
		}
		return out;
	} catch {
		return [];
	}
}

function compatProfileForEdition(edition: string): Win32CompatProfile {
	switch (normalizeEditionSlug(edition)) {
		case 'win95':
		case 'win98':
		case 'winme':
			return 'win95';
		case 'win2k':
		case 'winnt4':
			return 'win2k';
		case 'win7':
			return 'win7';
		case 'win10':
		case 'win11':
			return 'win10';
		case 'winxp':
		default:
			return 'winxp';
	}
}

function pointerEventToMouseKind(ev: CoExecPointerEvent): X86HleMouseKind {
	if (
		ev.kind === 'move' ||
		ev.kind === 'ldown' ||
		ev.kind === 'lup' ||
		ev.kind === 'rdown' ||
		ev.kind === 'rup' ||
		ev.kind === 'mdown' ||
		ev.kind === 'mup'
	) {
		return ev.kind;
	}
	if (ev.kind === 'down') {
		if (ev.button === 2) return 'rdown';
		if (ev.button === 1) return 'mdown';
		if (ev.button === undefined && typeof ev.buttons === 'number') {
			if ((ev.buttons & 4) !== 0) return 'mdown';
			if ((ev.buttons & 2) !== 0) return 'rdown';
		}
		return 'ldown';
	}
	if (ev.kind === 'up') {
		if (ev.button === 2) return 'rup';
		if (ev.button === 1) return 'mup';
		return 'lup';
	}
	return 'move';
}

// Minimal Set-1 scancode to Win32 VK translation for keys forwarded without a VK code.
const SCANCODE_TO_VK: Readonly<Record<number, number>> = {
	0x01: 0x1b, // Escape
	0x0e: 0x08, // Backspace
	0x0f: 0x09, // Tab
	0x1c: 0x0d, // Enter
	0x1d: 0x11, // Control
	0x2a: 0x10, // Shift
	0x36: 0x10, // Right Shift
	0x38: 0x12, // Alt
	0x39: 0x20, // Space
	0x3b: 0x70, // F1
	0x3c: 0x71, // F2
	0x3d: 0x72, // F3
	0x3e: 0x73, // F4
	0x3f: 0x74, // F5
	0x40: 0x75, // F6
	0x41: 0x76, // F7
	0x42: 0x77, // F8
	0x43: 0x78, // F9
	0x44: 0x79, // F10
	0x47: 0x24, // Home
	0x48: 0x26, // Up
	0x49: 0x21, // PageUp
	0x4b: 0x25, // Left
	0x4d: 0x27, // Right
	0x4f: 0x23, // End
	0x50: 0x28, // Down
	0x51: 0x22, // PageDown
	0x52: 0x2d, // Insert
	0x53: 0x2e, // Delete
	0x57: 0x7a, // F11
	0x58: 0x7b, // F12
};

function resolveWin32KeyCode(ev: CoExecKeyEvent): number {
	if (typeof ev.keyCode === 'number' && ev.keyCode > 0) return ev.keyCode;
	if (typeof ev.vk === 'number' && ev.vk > 0) return ev.vk;
	if (ev.char && ev.char.length > 0) return ev.char.charCodeAt(0);
	if (typeof ev.scancode === 'number') {
		const low = ev.scancode & 0x7f;
		if (SCANCODE_TO_VK[low] !== undefined) return SCANCODE_TO_VK[low]!;
	}
	return 0;
}

async function collectDirFiles(fs: NtFsLike, dirPath: string, out: Record<string, ArrayBuffer>): Promise<void> {
	let names: string[];
	try {
		names = await fs.readdir(dirPath);
	} catch {
		return;
	}
	for (const name of names) {
		const full = dirPath.endsWith('/') ? `${dirPath}${name}` : `${dirPath}/${name}`;
		try {
			const st = await fs.stat(full);
			if (st.isDirectory) continue;
			const bytes = await fs.readFileBytes(full);
			out[name] = bytes.slice().buffer;
		} catch {
			// Skip unreadable entries.
		}
	}
}

let nextCoExecPid = 4100;

async function spawnDefaultWin32WorkerBackend(
	req: CoExecBackendSpawnRequest,
	openBundleFn: (bundleKey: string) => Promise<boolean>
): Promise<CoExecBackendHandle | null> {
	const [appBundlesMod, workerMod] = await Promise.all([
		import('../../nt/appBundles'),
		import('../win32SessionWorker'),
	]);
	if (!workerMod.win32SessionWorkersEnabled()) {
		return null;
	}

	const opened = await openBundleFn(req.resolved.bundleKey);
	if (!opened) return null;

	const [{ MemoryNtFs }, { NtRegistry }] = await Promise.all([
		import('../../nt/ntdll/syscalls'),
		import('../../nt/registry'),
	]);
	const memFs = new MemoryNtFs();
	const registry = new NtRegistry();

	const files: Record<string, ArrayBuffer> = {};
	let exeName = req.resolved.exeName;
	let cwd = 'C:\\';
	let commandLine = req.event.commandLine ?? exeName;

	if (req.resolved.isVapp) {
		const { installPortableAppPackage } = await import('../../nt/appPackageManager');
		const versionId = req.resolved.bundleKey.includes('@')
			? req.resolved.bundleKey.slice(req.resolved.bundleKey.indexOf('@') + 1)
			: undefined;
		const result = await installPortableAppPackage(req.resolved.stem, req.resolved.targetEdition, memFs, registry, {
			versionId,
			fetchImpl: (url, init) => appBundlesMod.fetchWithAppBundle(String(url), init),
		});
		const epParts = result.entrypointVfsPath.split('/');
		exeName = epParts[epParts.length - 1] || exeName;
		const epDir = epParts.slice(0, -1).join('/') || '/';
		await collectDirFiles(memFs, epDir, files);
		if (!files[exeName]) {
			const epBytes = await memFs.readFileBytes(result.entrypointVfsPath);
			files[exeName] = epBytes.slice().buffer;
		}
		cwd = result.installDirWinPath || 'C:\\';
		commandLine = req.event.commandLine ?? result.entrypointWinPath ?? exeName;
	} else {
		const searchEditions = buildEditionFallbackList(req.resolved.targetEdition);
		let bin = null;
		for (const ed of searchEditions) {
			bin = await appBundlesMod.waitBundledCatalogBinary(ed, exeName, 'x86');
			if (bin) break;
		}
		if (!bin) return null;
		files[exeName] = bin.bytes.slice().buffer;
		cwd = 'C:\\WINDOWS\\system32';
		commandLine = req.event.commandLine ?? `C:\\WINDOWS\\system32\\${exeName}`;
	}

	const mainBuf = files[exeName];
	if (!mainBuf) return null;
	// Keep console-only subsystems (3) on the native host until GUI framebuffers are present.
	if (workerMod.peSubsystem(new Uint8Array(mainBuf)) === 3) {
		return null;
	}

	let primaryHwnd = 0;
	let lastButtons = 0;
	let disposed = false;

	const worker: Win32SessionWorker = new workerMod.Win32SessionWorker(
		{
			compatProfile: compatProfileForEdition(req.resolved.targetEdition),
			hives: [],
			exeName,
			files,
			commandLine,
			args: req.event.args,
			cwd,
			pid: nextCoExecPid++,
			resolvesDlls: true,
			maxWallMs: 12,
		},
		{
			fs: { kernel: memFs, vibe: memFs },
			fileDialog: async () => null,
			fontDialog: async () => null,
			colorDialog: async () => null,
			shellExecute: () => false,
			runDialog: async () => null,
			browseFolder: async () => null,
			resolveDll: async (name: string) => {
				for (const ed of buildEditionFallbackList(req.resolved.targetEdition)) {
					const hit = await appBundlesMod.waitBundledCatalogBinary(ed, name, 'x86');
					if (hit) return hit.bytes;
				}
				return null;
			},
			fetch: (url, init) => appBundlesMod.fetchWithAppBundle(url, init),
			listProcesses: () => [],
			terminateProcess: () => {},
		},
		(msg: HleSessionToPage) => {
			if (disposed) return;
			switch (msg.type) {
				case 'window-tree': {
					const tree = msg.tree as { primaryHwnd?: number; windows?: Array<{ hwnd: number; visible?: boolean }> };
					if (typeof tree.primaryHwnd === 'number' && tree.primaryHwnd > 0) {
						primaryHwnd = tree.primaryHwnd;
					} else if (Array.isArray(tree.windows)) {
						const firstVisible = tree.windows.find((w) => w.visible !== false) ?? tree.windows[0];
						if (firstVisible && firstVisible.hwnd > 0) {
							primaryHwnd = firstVisible.hwnd;
						}
					}
					return;
				}
				case 'framebuffer': {
					if (primaryHwnd === 0 && msg.hwnd > 0) {
						primaryHwnd = msg.hwnd;
					}
					if (msg.width > 0 && msg.height > 0 && msg.rgba.byteLength >= msg.width * msg.height * 4) {
						req.onFrame(new Uint8Array(msg.rgba), msg.width, msg.height);
					}
					return;
				}
				case 'guest-exit':
					req.onExit(msg.exitCode);
					return;
				case 'loop-exit':
					req.onExit(msg.result.exitCode);
					return;
				case 'error':
					req.onError(msg.message);
					return;
				default:
					return;
			}
		}
	);

	if (req.event.width && req.event.height) {
		void worker.resizePrimaryWindow(req.event.width, req.event.height);
	}

	return {
		sendPointer(ev: CoExecPointerEvent): void {
			if (disposed) return;
			const kind = pointerEventToMouseKind(ev);
			const buttons = typeof ev.buttons === 'number' ? ev.buttons : lastButtons;
			lastButtons = buttons;
			worker.post({
				type: 'mouse-event',
				hwnd: primaryHwnd,
				kind,
				x: ev.x,
				y: ev.y,
				buttons,
			});
		},
		sendKey(ev: CoExecKeyEvent): void {
			if (disposed) return;
			const keyCode = resolveWin32KeyCode(ev);
			if (keyCode <= 0) return;
			const kind = ev.kind ?? (ev.pressed === false ? 'up' : 'down');
			worker.post({
				type: 'key-event',
				hwnd: primaryHwnd,
				kind,
				keyCode,
				lParam: ev.lParam ?? 0,
			});
		},
		resize(width: number, height: number): void {
			if (disposed || width <= 0 || height <= 0) return;
			void worker.resizePrimaryWindow(width, height);
		},
		dispose(): void {
			if (disposed) return;
			disposed = true;
			worker.stop();
		},
	};
}

export class VibeExeCoExecutor {
	enabled: boolean;
	readonly exeReplacementDefault = true;

	private readonly defaultEdition: string;
	private readonly onSurface: (winId: number, rgba: Uint8Array, width: number, height: number) => void;
	private readonly onClearSurface?: (winId: number) => void;
	private readonly onError?: (winId: number, exe: string, message: string) => void;
	private readonly loadBundleIndexFn: () => Promise<AppBundleIndex | null>;
	private readonly openBundleFn: (bundleKey: string) => Promise<boolean>;
	private readonly spawnBackendFn: (req: CoExecBackendSpawnRequest) => Promise<CoExecBackendHandle | null>;

	private readonly sessions = new Map<number, InternalCoExecSession>();
	private cachedIndexPromise: Promise<AppBundleIndex | null> | null = null;
	private disposed = false;

	constructor(options: VibeExeCoExecutorOptions) {
		this.enabled = options.enabled ?? true;
		this.defaultEdition = normalizeEditionSlug(options.edition);
		this.onSurface = options.onSurface;
		this.onClearSurface = options.onClearSurface;
		this.onError = options.onError;
		this.loadBundleIndexFn =
			options.loadBundleIndex ??
			(() => import('../../nt/appBundles').then((m) => m.loadAppBundleIndex()).catch(() => null));
		this.openBundleFn =
			options.openBundle ??
			((bundleKey: string) => import('../../nt/appBundles').then((m) => m.openAppBundle(bundleKey)).catch(() => false));
		this.spawnBackendFn =
			options.spawnBackend ??
			((req: CoExecBackendSpawnRequest) => spawnDefaultWin32WorkerBackend(req, this.openBundleFn));
	}

	setEnabled(enabled: boolean): void {
		this.enabled = enabled;
		if (!enabled) {
			this.closeAllSessions();
		}
	}

	getActiveSessions(): ReadonlyMap<number, CoExecExeSession> {
		return this.sessions;
	}

	getSession(winId: number): CoExecExeSession | undefined {
		return this.sessions.get(winId);
	}

	pollAndProcess(eventsJson: string | null | undefined): number {
		if (this.disposed || !this.enabled) return 0;
		const events = parseCoExecEventsJson(eventsJson);
		let processed = 0;
		for (const ev of events) {
			if (this.handleEvent(ev)) {
				processed++;
			}
		}
		return processed;
	}

	handleEvent(ev: CoExecEvent): boolean {
		if (this.disposed) return false;
		if (!this.enabled && ev.type !== 'close') return false;

		switch (ev.type) {
			case 'open':
				this.handleOpen(ev);
				return true;
			case 'pointer':
				return this.handlePointer(ev);
			case 'key':
				return this.handleKey(ev);
			case 'resize':
				return this.handleResize(ev);
			case 'close':
				return this.handleClose(ev);
			default:
				return false;
		}
	}

	private getBundleIndex(): Promise<AppBundleIndex | null> {
		if (!this.cachedIndexPromise) {
			this.cachedIndexPromise = this.loadBundleIndexFn().catch(() => null);
		}
		return this.cachedIndexPromise;
	}

	private handleOpen(ev: CoExecOpenEvent): void {
		// Replace any stale session sharing the same winId.
		if (this.sessions.has(ev.winId)) {
			this.closeSession(ev.winId);
		}

		const edition = normalizeEditionSlug(ev.edition ?? this.defaultEdition);
		const session: InternalCoExecSession = {
			winId: ev.winId,
			exe: ev.exe,
			edition,
			requestedBundleId: ev.bundleId,
			bundleKey: null,
			status: 'resolving',
			width: ev.width ?? 640,
			height: ev.height ?? 480,
			framesReceived: 0,
			lastError: null,
			disposed: false,
			backend: null,
			pendingInputs: [],
			bootPromise: null,
		};
		this.sessions.set(ev.winId, session);

		session.bootPromise = this.bootSession(session, ev);
	}

	private async bootSession(session: InternalCoExecSession, ev: CoExecOpenEvent): Promise<void> {
		try {
			const index = await this.getBundleIndex();
			if (this.disposed || session.disposed || this.sessions.get(session.winId) !== session) return;

			const resolved = resolveExeBundle(ev.exe, ev.bundleId, session.edition, index);
			if (!resolved) {
				session.status = 'fallback';
				session.pendingInputs.length = 0;
				return;
			}

			session.bundleKey = resolved.bundleKey;
			session.status = 'booting';

			const backend = await this.spawnBackendFn({
				winId: session.winId,
				resolved,
				event: ev,
				onFrame: (rgba, width, height) => {
					if (this.disposed || session.disposed || this.sessions.get(session.winId) !== session) return;
					if (width <= 0 || height <= 0 || rgba.byteLength < width * height * 4) return;
					session.width = width;
					session.height = height;
					session.framesReceived++;
					session.status = 'running';
					this.onSurface(session.winId, rgba, width, height);
				},
				onExit: () => {
					if (session.disposed) return;
					this.closeSession(session.winId);
				},
				onError: (message) => {
					if (session.disposed) return;
					session.status = 'error';
					session.lastError = message;
					this.onError?.(session.winId, session.exe, message);
				},
			});

			if (this.disposed || session.disposed || this.sessions.get(session.winId) !== session) {
				backend?.dispose();
				return;
			}

			if (!backend) {
				session.status = 'fallback';
				session.pendingInputs.length = 0;
				return;
			}

			session.backend = backend;
			if (session.status === 'booting') {
				session.status = 'running';
			}

			// Replay any lockstep inputs that arrived while the .vab bundle was booting.
			const queued = session.pendingInputs.splice(0);
			for (const pending of queued) {
				if (session.disposed || this.disposed) break;
				this.dispatchToBackend(backend, pending);
			}
		} catch (err) {
			if (session.disposed || this.disposed) return;
			const msg = err instanceof Error ? err.message : String(err);
			session.status = 'error';
			session.lastError = msg;
			session.pendingInputs.length = 0;
			this.onError?.(session.winId, session.exe, msg);
		}
	}

	private dispatchToBackend(
		backend: CoExecBackendHandle,
		ev: CoExecPointerEvent | CoExecKeyEvent | CoExecResizeEvent
	): void {
		if (ev.type === 'pointer') {
			backend.sendPointer(ev);
		} else if (ev.type === 'key') {
			backend.sendKey(ev);
		} else if (ev.type === 'resize') {
			backend.resize(ev.width, ev.height);
		}
	}

	private handlePointer(ev: CoExecPointerEvent): boolean {
		const session = this.sessions.get(ev.winId);
		if (!session || session.disposed || session.status === 'fallback' || session.status === 'error') {
			return false;
		}
		if (session.backend) {
			session.backend.sendPointer(ev);
			return true;
		}
		if (session.pendingInputs.length < MAX_PENDING_INPUTS) {
			session.pendingInputs.push(ev);
		}
		return true;
	}

	private handleKey(ev: CoExecKeyEvent): boolean {
		const session = this.sessions.get(ev.winId);
		if (!session || session.disposed || session.status === 'fallback' || session.status === 'error') {
			return false;
		}
		if (session.backend) {
			session.backend.sendKey(ev);
			return true;
		}
		if (session.pendingInputs.length < MAX_PENDING_INPUTS) {
			session.pendingInputs.push(ev);
		}
		return true;
	}

	private handleResize(ev: CoExecResizeEvent): boolean {
		const session = this.sessions.get(ev.winId);
		if (!session || session.disposed || session.status === 'fallback' || session.status === 'error') {
			return false;
		}
		session.width = ev.width;
		session.height = ev.height;
		if (session.backend) {
			session.backend.resize(ev.width, ev.height);
			return true;
		}
		if (session.pendingInputs.length < MAX_PENDING_INPUTS) {
			session.pendingInputs.push(ev);
		}
		return true;
	}

	private handleClose(ev: CoExecCloseEvent): boolean {
		return this.closeSession(ev.winId);
	}

	private closeSession(winId: number): boolean {
		const session = this.sessions.get(winId);
		if (!session) return false;
		session.disposed = true;
		session.status = 'closed';
		session.pendingInputs.length = 0;
		this.sessions.delete(winId);
		const backend = session.backend;
		session.backend = null;
		try {
			backend?.dispose();
		} catch {
			// Ignore worker teardown errors during close.
		}
		try {
			this.onClearSurface?.(winId);
		} catch {
			// Ignore surface clear errors during close.
		}
		return true;
	}

	private closeAllSessions(): void {
		for (const winId of [...this.sessions.keys()]) {
			this.closeSession(winId);
		}
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.closeAllSessions();
	}
}

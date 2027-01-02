// Standalone 32-bit x86-to-WASM Win32 HRT kernel runner.
// Designed to run directly beside NtKernel OR inside a dedicated Web Worker
// or separate-origin iframe via a typed postMessage protocol (framebuffer blits,
// structured Win32 window/control tree snapshots, stdout/stderr, audio PCM,
// input, WM_COMMAND, WM_TIMER, and VFS RPC).

import type { NtFsLike, NtFsStat } from '../types';
import type { NtKernel } from '../ntoskrnl';
import { GuestMemory, GuestMemoryError, PAGE_READWRITE, PAGE_SIZE, PEB_ADDR, TEB_ADDR } from './memory';
import {
	HLE_OVERRIDE_DLLS,
	HleImportRegistry,
	ModuleLoader,
	type DllMainEntry,
	type LoadedPeImage,
	type LoadPeOptions,
	mapResourceDataFile,
} from './peLoader';
import { X86Cpu, X86DecodeError } from './cpu';
import { X64Fault } from '../../dos/x64';
import { X64HleCpu } from './x64Hle';
import { classifyX64FaultStatus } from './guestException';
import {
	installCompanionSystemModules64,
	installSyntheticSystemModules64,
	neutralizeHyperionCrashSite,
} from './hyperionBypass';
import { WasmJitCache, type WasmJitStats } from './wasmJit';
import { prefetchImportClosure, wantsRealImportDll } from './importPrefetch';
import type { ResourceTable } from './resources';
import { SharedGuestMemory, Win32ThreadManager, type CooperativeCpuContext, type ManagedThread } from './threading';
import type { WinNetTransport } from './winNet';
import type { LiberNtSystemProvider } from './liberntDlls';
import type { WebView2HostAdapter } from './webview2';
import type { PipeWriteResult } from './winPipes';
import {
	selectPrimaryWin32Window,
	Win32HleSubsystem,
	type Win32CompatProfile,
	WM_CHAR,
	WM_CLOSE,
	WM_COMMAND,
	WM_KEYDOWN,
	WM_KEYUP,
	WM_LBUTTONDOWN,
	WM_LBUTTONUP,
	WM_MOUSEMOVE,
	WM_MOUSEWHEEL,
	type Win32HelpRequest,
	type Win32HleCallbacks,
	type Win32MessageBoxEvent,
	type Win32ModuleLookup,
	type Win32WindowTreeSnapshot,
} from './win32Hle';

export type { Win32HelpRequest };

const WNDPROC_RETURN_SENTINEL = 0xf0ff_fffc;
const DLL_PROCESS_ATTACH = 1;

// Additional Win32 message constants used by the runner and HTML renderer
export const WM_TIMER = 0x0113;
export const WM_RBUTTONDOWN = 0x0204;
export const WM_RBUTTONUP = 0x0205;
export const WM_MBUTTONDOWN = 0x0207;
export const WM_MBUTTONUP = 0x0208;

// Mouse key state flags (wParam for WM_MOUSE*)
export const MK_LBUTTON = 0x0001;
export const MK_RBUTTON = 0x0002;
export const MK_SHIFT = 0x0004;
export const MK_CONTROL = 0x0008;
export const MK_MBUTTON = 0x0010;

export type X86HleMouseKind = 'move' | 'ldown' | 'lup' | 'rdown' | 'rup' | 'mdown' | 'mup' | 'wheel';

export interface X86HleBundle {
	exeName: string;
	files: Record<string, Uint8Array>;
	args?: string[];
	env?: Record<string, string>;
	cwd?: string;
}

export interface X86HleMountedBundle {
	cwdPosix: string;
	cwdWin: string;
	exePosixPath: string;
	exeWinPath: string;
	mountedFiles: string[];
	exeBytes?: Uint8Array;
}

export interface X86HleDemoRecipe {
	id: string;
	title: string;
	os: 'win2k' | 'win95';
	exeName: string;
	requiredFiles: readonly string[];
	optionalFiles?: readonly string[];
	defaultDir: string;
	description: string;
	retrowin32Query: string;
	recommendedWindowSize: { width: number; height: number };
}

// Clean descriptors for classic retrowin32-style Win2k/Win95 demos.
// No Microsoft binaries are bundled in git; callers supply user-provided files
// or fetch from a configured archive base URL using fetchDemoBundle().
export const RETROWIN32_DEMO_RECIPES: readonly X86HleDemoRecipe[] = [
	{
		id: 'winmine',
		title: 'Minesweeper (Windows 2000)',
		os: 'win2k',
		exeName: 'winmine.exe',
		requiredFiles: ['winmine.exe', 'msvcrt.dll'],
		defaultDir: 'archive/win2k/',
		description: 'Windows 2000 Minesweeper with custom GDI tile blits, timer LEDs, and right-click flagging.',
		retrowin32Query: 'exe=winmine.exe&dir=archive%2fwin2k%2f&file=msvcrt.dll',
		recommendedWindowSize: { width: 164, height: 248 },
	},
	{
		id: 'sol',
		title: 'Solitaire (Windows 2000)',
		os: 'win2k',
		exeName: 'sol.exe',
		requiredFiles: ['sol.exe', 'cards.dll'],
		defaultDir: 'archive/win2k/',
		description: 'Windows 2000 Solitaire loading card face bitmaps from companion cards.dll.',
		retrowin32Query: 'exe=sol.exe&dir=archive%2fwin2k%2f&file=cards.dll',
		recommendedWindowSize: { width: 640, height: 480 },
	},
	{
		id: 'freecell',
		title: 'FreeCell (Windows 2000)',
		os: 'win2k',
		exeName: 'freecell.exe',
		requiredFiles: ['freecell.exe', 'cards.dll'],
		defaultDir: 'archive/win2k/',
		description: 'Windows 2000 FreeCell using cards.dll card rendering and Win32 menu commands.',
		retrowin32Query: 'exe=freecell.exe&dir=archive%2fwin2k%2f&file=cards.dll',
		recommendedWindowSize: { width: 640, height: 480 },
	},
	{
		id: 'calc',
		title: 'Calculator (Windows 2000)',
		os: 'win2k',
		exeName: 'calc.exe',
		requiredFiles: ['calc.exe'],
		optionalFiles: ['msvcrt.dll'],
		defaultDir: 'archive/win2k/',
		description: 'Windows 2000 Calculator using standard Win32 BUTTON and EDIT controls.',
		retrowin32Query: 'exe=calc.exe&dir=archive%2fwin2k%2f',
		recommendedWindowSize: { width: 260, height: 260 },
	},
	{
		id: 'notepad',
		title: 'Notepad (Windows 2000)',
		os: 'win2k',
		exeName: 'notepad.exe',
		requiredFiles: ['notepad.exe'],
		optionalFiles: ['msvcrt.dll'],
		defaultDir: 'archive/win2k/',
		description: 'Windows 2000 Notepad with multiline EDIT control, menubar, and status bar.',
		retrowin32Query: 'exe=notepad.exe&dir=archive%2fwin2k%2f',
		recommendedWindowSize: { width: 520, height: 380 },
	},
];

export function getDemoRecipeById(id: string): X86HleDemoRecipe | undefined {
	const needle = id.trim().toLowerCase();
	return RETROWIN32_DEMO_RECIPES.find((r) => r.id === needle || r.exeName.toLowerCase() === needle);
}

export function createBundleFromFileMap(
	recipe: X86HleDemoRecipe,
	files: Record<string, Uint8Array>,
	options: { args?: string[]; env?: Record<string, string>; cwd?: string } = {},
): X86HleBundle {
	const lowerLookup = new Map<string, string>();
	for (const name of Object.keys(files)) {
		lowerLookup.set(name.toLowerCase(), name);
	}
	const missing: string[] = [];
	for (const req of recipe.requiredFiles) {
		if (!lowerLookup.has(req.toLowerCase())) {
			missing.push(req);
		}
	}
	if (missing.length > 0) {
		throw new Error(`Demo bundle "${recipe.id}" is missing required files: ${missing.join(', ')}`);
	}
	return {
		exeName: recipe.exeName,
		files: { ...files },
		args: options.args,
		env: options.env,
		cwd: options.cwd ?? `C:\\Demos\\${recipe.id}`,
	};
}

export async function fetchDemoBundle(
	recipe: X86HleDemoRecipe,
	archiveBaseUrl: string,
	options: {
		fetcher?: typeof fetch;
		args?: string[];
		env?: Record<string, string>;
		cwd?: string;
	} = {},
): Promise<X86HleBundle> {
	const doFetch = options.fetcher ?? globalThis.fetch;
	if (typeof doFetch !== 'function') {
		throw new Error('fetch is not available in this environment');
	}
	const base = archiveBaseUrl.replace(/\/+$/, '');
	const dir = recipe.defaultDir.replace(/^\/+|\/+$/g, '');
	const prefix = dir ? `${base}/${dir}` : base;

	const files: Record<string, Uint8Array> = {};
	for (const fileName of recipe.requiredFiles) {
		const url = `${prefix}/${encodeURIComponent(fileName)}`;
		const res = await doFetch(url);
		if (!res.ok) {
			throw new Error(`Failed to fetch required demo file ${fileName} from ${url} (HTTP ${res.status})`);
		}
		files[fileName] = new Uint8Array(await res.arrayBuffer());
	}
	if (recipe.optionalFiles) {
		for (const fileName of recipe.optionalFiles) {
			const url = `${prefix}/${encodeURIComponent(fileName)}`;
			try {
				const res = await doFetch(url);
				if (res.ok) {
					files[fileName] = new Uint8Array(await res.arrayBuffer());
				}
			} catch {
				// Optional companion DLLs are best-effort.
			}
		}
	}

	return createBundleFromFileMap(recipe, files, {
		args: options.args,
		env: options.env,
		cwd: options.cwd,
	});
}

export interface X86HleAudioPacket {
	sampleRate: number;
	channels: number;
	format: 'f32' | 'i16';
	pcm: ArrayBuffer;
}

export interface X86HleKernelCallbacks extends Omit<Win32HleCallbacks, 'onInvokeWndProc' | 'onInvokeStdcall'> {
	onAudioPcm?: (packet: X86HleAudioPacket) => void;
}

export interface X86HleRunOptions {
	kernel: NtKernel;
	commandLine?: string;
	env?: Record<string, string>;
	stdin?: string | Uint8Array;
	memoryMb?: number;
	maxMemoryMb?: number;
	sharedMemory?: boolean;
	enableJit?: boolean;
	// 'background': both JITs and the AOT modules are on from the first instruction.
	// Wasm modules over 4 KiB (regions, long blocks) compile with WebAssembly.compile off the
	// main thread and install when it resolves while the interpreter keeps running the block;
	// small blocks compile synchronously (about 0.1 ms with Liftoff, cheaper than an async job);
	// the first slice waits up to aotWaitMs for the image's AOT modules. 'first-window' interprets until the guest has
	// a visible top-level window and blocks for messages (or keeps busy 500 ms past it, or
	// retires 50M instructions), then turns the JITs on. 'eager' compiles synchronously from
	// the first instruction. 'interp-only' never compiles, for differential runs. 'aot-first'
	// runs AOT modules from the first instruction and interprets what they do not cover; the
	// JS JIT compiles only blocks that reach 64 executions and the wasm JIT starts once
	// start-up is over (the first-window rule), so run-once start-up code is never compiled.
	// 'aot-first' is the default (see the constructor).
	jitTiering?: 'background' | 'first-window' | 'eager' | 'interp-only' | 'aot-first';
	// Set false to skip AOT shard/index manifest lookups and prefetching for images with no AOT blobs.
	enableAot?: boolean;
	// how long the first slice waits for the exe's and its DLLs' AOT modules before running
	// (default 250 ms): warm modules come from CacheStorage and bind within it, so the image
	// starts on AOT code instead of interpreting until the bind lands
	aotWaitMs?: number;
	// jitTiering 'background' only: queue JS JIT blocks and build them between frames instead
	// of when they reach the threshold (default off, see the constructor)
	jitDeferJs?: boolean;
	jitThreshold?: number;
	maxSteps?: number;
	loadOptions?: LoadPeOptions;
	callbacks?: X86HleKernelCallbacks;
	netTransport?: WinNetTransport;
	systemProvider?: LiberNtSystemProvider;
	pid?: number;
	cpuCount?: number;
	compatProfile?: Win32CompatProfile;
	screenWidth?: number;
	screenHeight?: number;
	resolveDllBytes?: (dllName: string) => Promise<Uint8Array | null>;
	webView2HostAdapter?: WebView2HostAdapter;
	// Enable mid-frame host event-loop macrotask yields during long slices (default true).
	// Set false (or globalThis.__vibeDisableMacrotaskYield = true) for A/B comparison.
	enableMacrotaskYield?: boolean;
}

/**
 * Adaptive idle backoff (16ms -> 50ms -> 100ms) for Win32 message pumps so idle
 * apps (especially explorer.exe) drop to near-0% CPU while still waking
 * immediately on any incoming pointer, keyboard, resize, or IPC event.
 */
export function computeAdaptiveIdleBackoffMs(consecutiveIdleFrames: number, baseIntervalMs = 16): number {
	const base = Math.max(8, baseIntervalMs);
	if (consecutiveIdleFrames <= 2) return base;
	if (consecutiveIdleFrames <= 8) return Math.max(base, 50);
	return Math.max(base, 100);
}

/**
 * Fast O(1) FNV-1a sampling hash over an RGBA32 framebuffer + dimensions to skip
 * redundant copy/normalize/postMessage transfers when nothing visually changed.
 */
export function computeFramebufferHash(
	rgba: Uint8Array | Uint8ClampedArray,
	width: number,
	height: number,
): number {
	let h = 0x811c_9dc5;
	h = Math.imul(h ^ (width & 0xffff), 0x0100_0193);
	h = Math.imul(h ^ (height & 0xffff), 0x0100_0193);
	const len = rgba.length;
	if (len === 0) return h >>> 0;
	// Sample ~1024 evenly spaced bytes (stride >= 4 aligned to pixel start) plus exact tail.
	const stride = len <= 4096 ? 4 : Math.max(4, ((len >> 10) & ~3));
	for (let i = 0; i + 3 < len; i += stride) {
		const px = (rgba[i] | (rgba[i + 1] << 8) | (rgba[i + 2] << 16) | (rgba[i + 3] << 24)) >>> 0;
		h = Math.imul(h ^ px, 0x0100_0193);
	}
	// Always include the last pixel so bottom-right status/clock updates never collide.
	const tail = len - 4;
	if (tail >= 0) {
		const px = (rgba[tail] | (rgba[tail + 1] << 8) | (rgba[tail + 2] << 16) | (rgba[tail + 3] << 24)) >>> 0;
		h = Math.imul(h ^ px, 0x0100_0193);
	}
	return h >>> 0;
}

/**
 * Normalizes a Win32 GDI RGBX/BGRX framebuffer in place so non-transparent pixels
 * painted with alpha=0 (common on 32bpp DIBSections and StretchDIBits) become opaque
 * RGBA32 (`alpha = 255`). Leaves genuine all-zero uninitialized buffers untouched.
 * Returns `true` if any pixel has non-zero RGB or alpha.
 */
export function normalizeOpaqueRgbaInPlace(rgba: Uint8ClampedArray): boolean {
	let hasAnyAlpha = false;
	let hasAnyRgb = false;
	for (let i = 0; i + 3 < rgba.length; i += 4) {
		const r = rgba[i];
		const g = rgba[i + 1];
		const b = rgba[i + 2];
		const a = rgba[i + 3];
		if (a !== 0) {
			hasAnyAlpha = true;
		} else if (r !== 0 || g !== 0 || b !== 0) {
			rgba[i + 3] = 255;
			hasAnyRgb = true;
		}
	}
	if (!hasAnyAlpha && hasAnyRgb) {
		for (let i = 3; i < rgba.length; i += 4) {
			rgba[i] = 255;
		}
	}
	return hasAnyAlpha || hasAnyRgb;
}

export interface X86HleRunResult {
	exitCode: number;
	exited: boolean;
	stdout: string;
	stderr: string;
	steps: number;
	instructions: number;
	jitStats: WasmJitStats;
	loadedImage: LoadedPeImage;
	windowTree: Win32WindowTreeSnapshot;
	messageBoxes: Win32MessageBoxEvent[];
}

export interface X86HleFrameResult {
	steps: number;
	instructions: number;
	exited: boolean;
	exitCode: number;
	halted: boolean;
	dirtyWindows: number[];
}

export interface X86HleStepLoopOptions {
	maxInstructionsPerFrame?: number;
	maxWallMs?: number;
	// Optional cold-boot allowance used only while no visible top-level window
	// (visible, parentHwnd === 0, width > 0, height > 0) exists yet.
	bootMaxInstructionsPerFrame?: number;
	bootMaxWallMs?: number;
	frameIntervalMs?: number;
	onFrame?: (result: X86HleFrameResult) => void;
	onExit?: (result: X86HleRunResult) => void;
	onError?: (error: unknown) => void;
}

export const LARGE_PE_IMAGE_BYTES = 16 * 1024 * 1024;
export const INTERACTIVE_STEADY_MAX_WALL_MS = 14;
export const INTERACTIVE_STEADY_MAX_INSNS_PER_FRAME = 8_000_000;
export const INTERACTIVE_BOOT_MAX_WALL_MS = 250;
export const INTERACTIVE_BOOT_MAX_INSNS_PER_FRAME = 20_000_000;
export const INTERACTIVE_SPLASH_MAX_WALL_MS = 100;
export const SPLASH_WINDOW_MAX_WIDTH = 640;
export const SPLASH_WINDOW_MAX_HEIGHT = 360;

export function isLikelySplashWindow(w: { visible: boolean; parentHwnd: number; width: number; height: number }): boolean {
	return (
		w.visible &&
		w.parentHwnd === 0 &&
		w.width > 0 &&
		w.height > 0 &&
		w.width <= SPLASH_WINDOW_MAX_WIDTH &&
		w.height <= SPLASH_WINDOW_MAX_HEIGHT
	);
}

export interface InteractiveBootConfig {
	jitTiering: 'aot-first' | 'eager';
	maxInstructionsPerFrame: number;
	maxWallMs: number;
	bootMaxInstructionsPerFrame: number;
	bootMaxWallMs: number;
	frameIntervalMs: number;
}

// Large C++ PE32 bundles (>= 16 MiB, such as RobloxStudioBeta.exe) have no AOT
// coverage and stall on aot-first's hotThreshold=64 plus the 14 ms rAF budget.
// Enable eager JS JIT and a 250 ms pre-window boot slice that drops back to
// 14 ms / rAF as soon as the guest creates a visible top-level window.
export function getInteractiveBootConfig(exeByteLength: number): InteractiveBootConfig {
	const isLarge = exeByteLength >= LARGE_PE_IMAGE_BYTES;
	return {
		jitTiering: isLarge ? 'eager' : 'aot-first',
		maxInstructionsPerFrame: INTERACTIVE_STEADY_MAX_INSNS_PER_FRAME,
		maxWallMs: INTERACTIVE_STEADY_MAX_WALL_MS,
		bootMaxInstructionsPerFrame: isLarge
			? INTERACTIVE_BOOT_MAX_INSNS_PER_FRAME
			: INTERACTIVE_STEADY_MAX_INSNS_PER_FRAME,
		bootMaxWallMs: isLarge ? INTERACTIVE_BOOT_MAX_WALL_MS : INTERACTIVE_STEADY_MAX_WALL_MS,
		frameIntervalMs: 16,
	};
}

export interface X86HleStepLoopHandle {
	stop: () => void;
	isRunning: () => boolean;
}

interface RegisteredTimer {
	hwnd: number;
	timerId: number;
	intervalMs: number;
	lastFiredMs: number;
}

interface SyncDispatchCapable {
	tryDispatchSync?: (cpu: X86Cpu, thunkAddr: number) => boolean;
}

function sanitizeRelativeBundlePath(name: string): string {
	const parts = name
		.replace(/\\/g, '/')
		.split('/')
		.filter((p) => p.length > 0 && p !== '.' && p !== '..');
	if (parts.length === 0) {
		throw new Error(`Invalid bundle file path: ${name}`);
	}
	return parts.join('/');
}

function quoteWinArg(arg: string): string {
	if (!/[\s"]/.test(arg)) return arg;
	return `"${arg.replace(/"/g, '\\"')}"`;
}

// One macrotask turn: setImmediate in node, a MessageChannel round trip in browsers and
// workers, setTimeout(0) as the last resort.
function yieldMacrotask(): Promise<void> {
	const g = globalThis as unknown as { setImmediate?: (cb: () => void) => void };
	if (typeof g.setImmediate === 'function') return new Promise((res) => g.setImmediate!(res));
	if (typeof MessageChannel === 'function') {
		return new Promise((res) => {
			const ch = new MessageChannel();
			ch.port1.onmessage = () => {
				ch.port1.close();
				res();
			};
			ch.port2.postMessage(null);
		});
	}
	return new Promise((res) => setTimeout(res, 0));
}

function createEnoentError(posixPath: string): Error {
	const err = new Error(`ENOENT: no such file or directory, ${posixPath}`) as Error & { code?: string };
	err.code = 'ENOENT';
	return err;
}

function normalizePosixKey(p: string): string {
	const norm = p.replace(/\\/g, '/').replace(/\/+/g, '/');
	if (norm.length > 1 && norm.endsWith('/')) return norm.slice(0, -1).toLowerCase();
	return (norm.startsWith('/') ? norm : `/${norm}`).toLowerCase();
}

function normalizePosixDisplay(p: string): string {
	const norm = p.replace(/\\/g, '/').replace(/\/+/g, '/');
	if (norm.length > 1 && norm.endsWith('/')) return norm.slice(0, -1);
	return norm.startsWith('/') ? norm : `/${norm}`;
}

function parentPosixOf(p: string): string {
	const idx = p.lastIndexOf('/');
	return idx > 0 ? p.slice(0, idx) : '/';
}

function basePosixOf(p: string): string {
	const idx = p.lastIndexOf('/');
	return idx >= 0 ? p.slice(idx + 1) : p;
}

interface BundleOverlayFileEntry {
	posixPath: string;
	data: Uint8Array;
	mtimeMs: number;
}

interface BundleOverlayDirEntry {
	name: string;
	isDirectory: boolean;
	size: number;
	mtimeMs: number;
}

/**
 * In-memory O(1) read-only overlay for static app bundles placed in front of
 * the backing NtFsLike (Dusk LiveEncryptedFs / CatalogShadowFs). Mounting
 * thousands of immutable bundle files runs synchronously in a few milliseconds
 * without hitting IndexedDB, OPFS, encryption, SHA-256 hashing, or overlay
 * journal persistence. All guest writes (AppData, logs, cookies, temp files)
 * pass straight through to the backing FS.
 */
export class BundleOverlayFs implements NtFsLike {
	readonly backing: NtFsLike;
	private readonly files = new Map<string, BundleOverlayFileEntry>();
	private readonly dirs = new Map<string, Map<string, BundleOverlayDirEntry>>();
	private readonly deleted = new Set<string>();
	private readonly textDecoder = new TextDecoder();

	constructor(backing: NtFsLike) {
		this.backing = backing;
	}

	get fileCount(): number {
		return this.files.size;
	}

	private ensureDirEntry(posixDir: string, mtimeMs: number): Map<string, BundleOverlayDirEntry> {
		const display = normalizePosixDisplay(posixDir);
		const key = display.toLowerCase();
		let children = this.dirs.get(key);
		if (!children) {
			children = new Map();
			this.dirs.set(key, children);
			this.deleted.delete(key);
			if (key !== '/') {
				const parentDisplay = parentPosixOf(display);
				const parentChildren = this.ensureDirEntry(parentDisplay, mtimeMs);
				const name = basePosixOf(display);
				parentChildren.set(name.toLowerCase(), {
					name,
					isDirectory: true,
					size: 0,
					mtimeMs,
				});
			}
		}
		return children;
	}

	mountBatch(
		entries: ReadonlyArray<{ path: string; data: Uint8Array }>,
		dirs: ReadonlyArray<string> = [],
	): number {
		const now = Date.now();
		for (let i = 0; i < dirs.length; i++) {
			this.ensureDirEntry(dirs[i], now);
		}
		for (let i = 0; i < entries.length; i++) {
			const entry = entries[i];
			const display = normalizePosixDisplay(entry.path);
			const key = display.toLowerCase();
			this.deleted.delete(key);
			this.files.set(key, {
				posixPath: display,
				data: entry.data,
				mtimeMs: now,
			});
			const parentDisplay = parentPosixOf(display);
			const parentChildren = this.ensureDirEntry(parentDisplay, now);
			const name = basePosixOf(display);
			parentChildren.set(name.toLowerCase(), {
				name,
				isDirectory: false,
				size: entry.data.byteLength,
				mtimeMs: now,
			});
		}
		return entries.length;
	}

	private unshadowForWrite(key: string): void {
		this.deleted.delete(key);
		if (this.files.delete(key)) {
			const parentKey = parentPosixOf(key);
			const parentChildren = this.dirs.get(parentKey);
			if (parentChildren) {
				parentChildren.delete(basePosixOf(key));
			}
		}
	}

	async readFile(path: string): Promise<string> {
		const key = normalizePosixKey(path);
		const hit = this.files.get(key);
		if (hit) return this.textDecoder.decode(hit.data);
		if (this.deleted.has(key)) throw createEnoentError(path);
		return this.backing.readFile(path);
	}

	async readFileBytes(path: string): Promise<Uint8Array> {
		const key = normalizePosixKey(path);
		const hit = this.files.get(key);
		if (hit) return hit.data;
		if (this.deleted.has(key)) throw createEnoentError(path);
		return this.backing.readFileBytes(path);
	}

	async writeFile(path: string, data: string): Promise<void> {
		this.unshadowForWrite(normalizePosixKey(path));
		return this.backing.writeFile(path, data);
	}

	async writeFileBytes(path: string, data: Uint8Array): Promise<void> {
		this.unshadowForWrite(normalizePosixKey(path));
		return this.backing.writeFileBytes(path, data);
	}

	async exists(path: string): Promise<boolean> {
		const key = normalizePosixKey(path);
		if (this.files.has(key) || this.dirs.has(key)) return true;
		if (this.deleted.has(key)) return false;
		return this.backing.exists(path);
	}

	async stat(path: string): Promise<NtFsStat> {
		const key = normalizePosixKey(path);
		const file = this.files.get(key);
		if (file) {
			return {
				isFile: true,
				isDirectory: false,
				size: file.data.byteLength,
				mtimeMs: file.mtimeMs,
			};
		}
		if (this.dirs.has(key)) {
			return {
				isFile: false,
				isDirectory: true,
				size: 0,
				mtimeMs: 0,
			};
		}
		if (this.deleted.has(key)) throw createEnoentError(path);
		return this.backing.stat(path);
	}

	async readdir(path: string): Promise<string[]> {
		const key = normalizePosixKey(path);
		const overlayDir = this.dirs.get(key);
		let backingNames: string[] | null = null;
		if (!this.deleted.has(key)) {
			try {
				backingNames = await this.backing.readdir(path);
			} catch {
				backingNames = null;
			}
		}
		if (!overlayDir) {
			if (backingNames !== null) {
				if (this.deleted.size === 0) return backingNames;
				const prefix = key === '/' ? '/' : `${key}/`;
				return backingNames.filter((n) => !this.deleted.has(`${prefix}${n.toLowerCase()}`));
			}
			throw createEnoentError(path);
		}
		const merged = new Map<string, string>();
		for (const [lowerName, entry] of overlayDir) {
			merged.set(lowerName, entry.name);
		}
		if (backingNames !== null) {
			const prefix = key === '/' ? '/' : `${key}/`;
			for (const name of backingNames) {
				const lower = name.toLowerCase();
				if (!merged.has(lower) && !this.deleted.has(`${prefix}${lower}`)) {
					merged.set(lower, name);
				}
			}
		}
		return Array.from(merged.values());
	}

	async listDirWithStats(posixDir: string): Promise<BundleOverlayDirEntry[]> {
		const key = normalizePosixKey(posixDir);
		const overlayDir = this.dirs.get(key);
		const backingAny = this.backing as Partial<{ listDirWithStats(d: string): Promise<BundleOverlayDirEntry[]> }>;
		let backingEntries: BundleOverlayDirEntry[] | null = null;
		if (!this.deleted.has(key)) {
			try {
				if (typeof backingAny.listDirWithStats === 'function') {
					backingEntries = await backingAny.listDirWithStats(posixDir);
				} else {
					const names = await this.backing.readdir(posixDir);
					const display = normalizePosixDisplay(posixDir);
					const sep = display === '/' ? '' : '/';
					backingEntries = await Promise.all(
						names.map(async (name) => {
							try {
								const st = await this.backing.stat(`${display}${sep}${name}`);
								return { name, isDirectory: st.isDirectory, size: st.size, mtimeMs: st.mtimeMs ?? 0 };
							} catch {
								return { name, isDirectory: false, size: 0, mtimeMs: 0 };
							}
						}),
					);
				}
			} catch {
				backingEntries = null;
			}
		}
		if (!overlayDir) {
			if (backingEntries !== null) {
				if (this.deleted.size === 0) return backingEntries;
				const prefix = key === '/' ? '/' : `${key}/`;
				return backingEntries.filter((e) => !this.deleted.has(`${prefix}${e.name.toLowerCase()}`));
			}
			throw createEnoentError(posixDir);
		}
		const merged = new Map<string, BundleOverlayDirEntry>();
		for (const [lowerName, entry] of overlayDir) {
			merged.set(lowerName, entry);
		}
		if (backingEntries !== null) {
			const prefix = key === '/' ? '/' : `${key}/`;
			for (const e of backingEntries) {
				const lower = e.name.toLowerCase();
				if (!merged.has(lower) && !this.deleted.has(`${prefix}${lower}`)) {
					merged.set(lower, e);
				}
			}
		}
		return Array.from(merged.values());
	}

	async mkdir(path: string, opts?: { recursive?: boolean }): Promise<void> {
		this.deleted.delete(normalizePosixKey(path));
		return this.backing.mkdir(path, opts);
	}

	async rm(path: string, opts?: { recursive?: boolean }): Promise<void> {
		const key = normalizePosixKey(path);
		const hadFile = this.files.delete(key);
		const hadDir = this.dirs.delete(key);
		const parentChildren = this.dirs.get(parentPosixOf(key));
		if (parentChildren) {
			parentChildren.delete(basePosixOf(key));
		}
		if (opts?.recursive) {
			const prefix = key === '/' ? '/' : `${key}/`;
			for (const k of this.files.keys()) {
				if (k.startsWith(prefix)) this.files.delete(k);
			}
			for (const k of this.dirs.keys()) {
				if (k.startsWith(prefix)) this.dirs.delete(k);
			}
		}
		if (hadFile || hadDir) {
			this.deleted.add(key);
		}
		try {
			await this.backing.rm(path, opts);
		} catch (err) {
			if (!hadFile && !hadDir) throw err;
		}
	}

	async rename(from: string, to: string): Promise<void> {
		const fromKey = normalizePosixKey(from);
		const toKey = normalizePosixKey(to);
		const hit = this.files.get(fromKey);
		if (hit) {
			await this.backing.writeFileBytes(to, hit.data);
			this.files.delete(fromKey);
			this.deleted.add(fromKey);
			this.deleted.delete(toKey);
			const parentChildren = this.dirs.get(parentPosixOf(fromKey));
			if (parentChildren) parentChildren.delete(basePosixOf(fromKey));
			return;
		}
		this.deleted.delete(toKey);
		return this.backing.rename(from, to);
	}

	clear(): void {
		this.files.clear();
		this.dirs.clear();
		this.deleted.clear();
	}
}

// Module-level reentrancy guard: tracks X86HleKernel instances currently inside
// an active guest execution region (including while suspended across an await or
// macrotask yield) so no nested entry can execute guest instructions concurrently.
const activeGuestKernels = new Set<X86HleKernel>();

export class X86HleKernel {
	readonly kernel: NtKernel;
	readonly mem: GuestMemory;
	readonly imports: HleImportRegistry;
	readonly moduleLoader: ModuleLoader;
	readonly threads: Win32ThreadManager;
	readonly cpu: X86Cpu;
	x64Cpu: X64HleCpu | null = null;
	jit: WasmJitCache | null;
	// set while JIT tiering waits for the first window (see X86HleRunOptions.jitTiering)
	private jitTierPending: { threshold: number; firstVisibleAt: number; aotFirst: boolean } | null = null;
	// jitTiering 'background': the JS JIT queues blocks and drainBackgroundCompiles builds them
	private backgroundJit = false;
	// AOT modules requested by loadExe; the first frame waits up to aotWaitMs for them
	private aotPending: Promise<void>[] = [];
	private readonly enableAot: boolean;
	private readonly aotWaitMs: number;

	get is64Bit(): boolean {
		return this.x64Cpu !== null;
	}
	readonly win32: Win32HleSubsystem;
	loadedImage: LoadedPeImage | null = null;
	readonly mountedBundleFiles = new Map<string, Uint8Array>();
	private readonly mountedBundleByBase = new Map<string, Uint8Array>();
	private bundleOverlay: BundleOverlayFs | null = null;
	private readonly modulePaths = new Map<number, string>();
	private readonly peb64LdrEntries = new Map<number, number>();
	// module base -> resources of its en-US\<name>.mui satellite (Vista and later keep string
	// tables, menus and dialogs there; the module itself has only a 'MUI' configuration resource)
	private readonly muiResources = new Map<number, { base: number; resources: ResourceTable }>();
	private readonly muiChecked = new Set<number>();
	private readonly initializedDlls = new Set<number>();
	private readonly pendingDllMains: DllMainEntry[] = [];
	private readonly initializedTlsModules = new Set<number>();
	private readonly pendingTlsCallbacks: Array<{ hModule: number; callbackAddr: number; name: string }> = [];
	private tlsArrayAddr = 0;
	private tlsArrayCapacity = 0;
	private nextStaticTlsIndex = 0;
	private staticTlsTemplates: Array<{
		index: number;
		dataStart: number;
		rawSize: number;
		totalSize: number;
	}> = [];
	private mountedCwdPosix: string | null = null;
	private mountedCwdWin: string | null = null;
	private readonly maxSteps: number;
	private readonly callbacks: X86HleKernelCallbacks;
	private readonly customDllResolver?: (dllName: string) => Promise<Uint8Array | null>;
	// DLL names the VFS search and host resolver already failed to find; a miss
	// costs a catalog lookup (a network fetch in the browser) and apps retry
	// LoadLibrary on the same optional DLL (riched32, msftedit) many times
	private readonly missingDlls = new Set<string>();
	private readonly timers = new Map<string, RegisteredTimer>();
	private lastRenderedTreeVersion = -1;
	private activeCoopMaxGuard = 2_000_000;
	private activeCoopDeadlineMs = Number.POSITIVE_INFINITY;
	private coopRoundRobinCursor = 0;
	private coopPriorityRoundRobinCursor = 0;
	private coopExpiredRoundRobinCursor = 0;
	private coopExecInProgress = false;
	macrotaskYieldEnabled: boolean;
	private readonly eipRing = new Uint32Array(32);
	private eipRingIdx = 0;
	private eipRingCount = 0;
	private lastWildJumpTraceInsn = -1;
	private wildJumpTraceCount = 0;
	private runawayLoopEip = 0;
	private runawayStartEsi = 0;
	private runawayLastEsi = 0;
	private runawaySweptBytes = 0;
	private readonly x64CoopContexts = new Map<
		number,
		{
			regs: BigUint64Array;
			rip: bigint;
			rflags: bigint;
			gsBase: bigint;
			fsBase: number;
			xmm: Uint8Array;
			mxcsr: number;
		}
	>();
	private readonly suspendedGuiThreads = new Map<
		number,
		{
			thread: ManagedThread;
			ctx: CooperativeCpuContext;
			waitingForMessage: boolean;
			msgOnlyWait?: boolean;
		}
	>();

	private syncHasSuspendedGuiThread(): void {
		this.win32.hasSuspendedGuiThread = this.suspendedGuiThreads.size > 0;
	}

	// Compatible accessor for callers (such as wasmHleEngine) that read or clear
	// suspendedGuiThread directly, backed by the per-TID suspendedGuiThreads map.
	get suspendedGuiThread(): {
		thread: ManagedThread;
		ctx: CooperativeCpuContext;
	} | null {
		const first = this.suspendedGuiThreads.values().next().value;
		return first ?? null;
	}

	set suspendedGuiThread(
		value: {
			thread: ManagedThread;
			ctx: CooperativeCpuContext;
		} | null,
	) {
		if (value === null) {
			this.suspendedGuiThreads.clear();
			this.syncHasSuspendedGuiThread();
			return;
		}
		const tid = value.thread.tid >>> 0;
		this.suspendedGuiThreads.set(tid, {
			thread: value.thread,
			ctx: value.ctx,
			waitingForMessage: true,
		});
		value.thread.savedContext = value.ctx;
		value.thread.contextInitialized = true;
		this.syncHasSuspendedGuiThread();
	}

	exportSuspendedGuiThreads(): Array<{
		tid: number;
		ctx: CooperativeCpuContext;
		waitingForMessage: boolean;
	}> {
		const out: Array<{
			tid: number;
			ctx: CooperativeCpuContext;
			waitingForMessage: boolean;
		}> = [];
		for (const [tid, entry] of this.suspendedGuiThreads.entries()) {
			if (entry.thread.terminated) continue;
			out.push({
				tid: tid >>> 0,
				ctx: entry.ctx,
				waitingForMessage: entry.waitingForMessage,
			});
		}
		return out;
	}

	restoreSuspendedGuiThreads(
		entries: Array<{
			tid: number;
			ctx: CooperativeCpuContext;
			waitingForMessage?: boolean;
		}>,
	): void {
		this.suspendedGuiThreads.clear();
		for (const entry of entries) {
			const tid = entry.tid >>> 0;
			const thread = this.threads.getThreadByTid(tid);
			if (!thread || thread.terminated) continue;
			this.suspendedGuiThreads.set(tid, {
				thread,
				ctx: entry.ctx,
				waitingForMessage: entry.waitingForMessage ?? true,
			});
			thread.savedContext = entry.ctx;
			thread.contextInitialized = true;
		}
		this.syncHasSuspendedGuiThread();
	}

	private captureCpuContext(): CooperativeCpuContext {
		return {
			regs: new Uint32Array(this.cpu.regs),
			eip: this.cpu.eip,
			eflags: this.cpu.eflags,
			fsBase: this.cpu.fsBase,
			xmmU32: new Uint32Array(this.cpu.xmmU32),
			mxcsr: this.cpu.mxcsr,
			mmU32: new Uint32Array(this.cpu.mmU32),
			st: new Float64Array(this.cpu.st),
			fpuTop: this.cpu.fpuTop,
			fpuStatusWord: this.cpu.fpuStatusWord,
			fpuControlWord: this.cpu.fpuControlWord,
			fpuTagWord: this.cpu.fpuTagWord,
		};
	}

	private restoreCpuContext(ctx: CooperativeCpuContext): void {
		this.cpu.regs.set(ctx.regs);
		this.cpu.eip = ctx.eip;
		this.cpu.eflags = ctx.eflags;
		this.cpu.fsBase = ctx.fsBase;
		this.cpu.xmmU32.set(ctx.xmmU32);
		this.cpu.mxcsr = ctx.mxcsr;
		this.cpu.mmU32.set(ctx.mmU32);
		this.cpu.st.set(ctx.st);
		this.cpu.fpuTop = ctx.fpuTop;
		this.cpu.fpuStatusWord = ctx.fpuStatusWord;
		this.cpu.fpuControlWord = ctx.fpuControlWord;
		this.cpu.fpuTagWord = ctx.fpuTagWord;
	}

	private resetCpuFpuSseState(): void {
		this.cpu.xmmU32.fill(0);
		this.cpu.mxcsr = 0x1f80;
		this.cpu.mmU32.fill(0);
		this.cpu.st.fill(0);
		this.cpu.fpuTop = 0;
		this.cpu.fpuStatusWord = 0;
		this.cpu.fpuControlWord = 0x037f;
		this.cpu.fpuTagWord = 0xffff;
	}
	// Serializes top-level CPU work (runFrame, runLoaded, host-triggered WndProc
	// calls) so re-entrant callbacks like onWindowTreeUpdate -> resizePrimaryWindow
	// or async DOM events never interleave on the shared X86Cpu instance.
	private cpuQueue: Promise<void> = Promise.resolve();
	private activeStepLoopWake: (() => void) | null = null;
	private activeStepLoopStop: (() => void) | null = null;
	private disposed = false;

	private enqueueCpuTask<T>(task: () => Promise<T>): Promise<T> {
		const run = this.cpuQueue.then(task, task);
		this.cpuQueue = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}

	private getSyncHleHook(
		stopCheck?: () => boolean,
	): ((cpu: X86Cpu, thunkAddr: number) => boolean) | undefined {
		const trySync = (this.win32 as unknown as SyncDispatchCapable).tryDispatchSync;
		if (typeof trySync !== 'function') return undefined;
		return (cpu: X86Cpu, thunkAddr: number): boolean => {
			this.recordEipTrace(thunkAddr);
			if (!trySync.call(this.win32, cpu, thunkAddr)) return false;
			this.recordEipTrace(cpu.eip);
			if (this.win32.exited || this.win32.waitingForMessage || this.win32.waitingForConsoleInput || cpu.halted) return false;
			if (stopCheck && stopCheck()) return false;
			return true;
		};
	}

	constructor(options: X86HleRunOptions) {
		this.kernel = options.kernel;
		this.macrotaskYieldEnabled = options.enableMacrotaskYield ?? true;
		this.mem = options.sharedMemory
			? new SharedGuestMemory(options.memoryMb ?? 16, options.maxMemoryMb ?? 1024)
			: new GuestMemory(options.memoryMb ?? 16, options.maxMemoryMb ?? 1024);
		this.mem.onHeapDiagnostic = (line) => {
			this.callbacks.onStderr?.(line);
		};
		this.imports = new HleImportRegistry();
		this.moduleLoader = new ModuleLoader(this.mem, this.imports);
		this.threads = new Win32ThreadManager(this.mem, {
			cooperativeRunner: (thread, stopWhen) => this.runGuestThreadCooperative(thread, stopWhen),
			onDiagnostic: (line) => {
				if ((globalThis as { __VIBE_TRACE_EVENTS__?: boolean }).__VIBE_TRACE_EVENTS__) {
					options.callbacks?.onStderr?.(line);
				}
			},
		});
		this.cpu = new X86Cpu(this.mem);
		// 2026-12-12, 8 catalog targets, 3 paired rotated rounds with the full AOT build (load
		// 31 to 48): sum of median time to first window aot-first 7.45 s, first-window 7.71 s,
		// background 9.02 s, background without AOT 8.45 s; MIPS 9.8, 8.7, 7.7, 6.8; AOT ran 77%
		// of instructions under aot-first
		const tiering = options.jitTiering ?? 'aot-first';
		const jitEnabled = (options.enableJit ?? true) && tiering !== 'interp-only';
		if (options.jitThreshold !== undefined) {
			this.cpu.jit.hotThreshold = options.jitThreshold;
		}
		// synchronous compiles of start-up code that runs once made time to first window 1.3x
		// slower at the median on the 2026-12-11 catalog bench, so no mode compiles start-up code
		// on the hot path except 'eager'
		const deferJit = jitEnabled && (tiering === 'first-window' || tiering === 'aot-first');
		const aotFirst = jitEnabled && tiering === 'aot-first';
		const eagerDeferWasm = jitEnabled && tiering === 'eager';
		this.backgroundJit = jitEnabled && tiering === 'background';
		this.enableAot = options.enableAot ?? true;
		this.aotWaitMs = this.enableAot ? (options.aotWaitMs ?? 250) : 0;
		if (this.backgroundJit) {
			// the JS JIT compiles inline at its own threshold (8 executions) unless jitDeferJs:
			// queueing its blocks for the between-frame drain left them to the slower small wasm
			// blocks and cost 14% time to first window on paired catalog rounds, and queueing on
			// the first or second execution also queued every address stepped through once
			this.cpu.jit.deferCompile = options.jitDeferJs ?? false;
		}
		// aot-first keeps the CPU's JIT path on (it is where AOT modules run) with a high
		// threshold so only hot uncovered blocks compile before promotion.
		// eager runs the JS JIT from instruction 0 and defers WasmJitCache until the first
		// visible window so large C++ binaries (e.g. Qt5/Roblox Studio) do not stall compiling
		// thousands of one-shot static initializer blocks into WebAssembly modules.
		this.cpu.jitEnabled = jitEnabled && (!deferJit || aotFirst);
		if (aotFirst) this.cpu.jit.hotThreshold = Math.max(this.cpu.jit.hotThreshold, 64);
		this.jit =
			jitEnabled && !deferJit && !eagerDeferWasm
				? new WasmJitCache(options.jitThreshold ?? 2, undefined, { background: this.backgroundJit })
				: null;
		if (deferJit || eagerDeferWasm) {
			this.jitTierPending = { threshold: options.jitThreshold ?? 2, firstVisibleAt: 0, aotFirst };
		}
		this.maxSteps = options.maxSteps ?? 10_000_000;
		this.callbacks = options.callbacks ?? {};
		this.customDllResolver = options.resolveDllBytes;

		const userOnAudioPlay = options.callbacks?.onAudioPlay;
		const userOnAudioPcm = options.callbacks?.onAudioPcm;
		const bridgedAudioPlay =
			userOnAudioPlay || userOnAudioPcm
				? (pcm: Float32Array, sampleRate: number, channels: number) => {
						if (userOnAudioPlay) {
							userOnAudioPlay(pcm, sampleRate, channels);
						}
						if (userOnAudioPcm) {
							const copy = new Float32Array(pcm);
							userOnAudioPcm({
								sampleRate,
								channels,
								format: 'f32',
								pcm: copy.buffer,
							});
						}
				  }
				: undefined;

		this.win32 = new Win32HleSubsystem(this.kernel, this.mem, this.imports, {
			commandLine: options.commandLine,
			env: options.env,
			stdin: options.stdin,
			threadManager: this.threads,
			netTransport: options.netTransport,
			systemProvider: options.systemProvider,
			pid: options.pid,
			cpuCount: options.cpuCount,
			compatProfile: options.compatProfile,
			screenWidth: options.screenWidth,
			screenHeight: options.screenHeight,
			webView2HostAdapter: options.webView2HostAdapter,
			callbacks: {
				...options.callbacks,
				onAudioPlay: bridgedAudioPlay,
				onInvokeWndProc: (wndProc, hwnd, msg, wParam, lParam) =>
					this.invokeGuestStdcall(wndProc, [hwnd, msg, wParam, lParam]),
				onInvokeStdcall: (fnAddr, args) => this.invokeGuestStdcall(fnAddr, [...args]),
				onPumpPeerThreads: async (excludeTid, maxWallMs) => {
					const savedCtx = this.captureCpuContext();
					const savedHalted = this.cpu.halted;
					const savedWaiting = this.win32.waitingForMessage;
					const savedWaitHandles = this.win32.waitHandleCount;
					const savedSleep = this.win32.sleepUntilMs;
					const savedTid = this.threads.getCurrentTid();
					const savedInCoop = this.win32.inCooperativeThread;
					const savedYield = this.win32.yieldCooperativeThread;
					const savedDepth = this.win32.callbackDepth;
					const savedCoopInProgress = this.coopExecInProgress;
					try {
						// Reset callbackDepth and coopExecInProgress so peer threads run at
						// top-level depth instead of returning STILL_ACTIVE immediately.
						this.win32.callbackDepth = 0;
						this.coopExecInProgress = false;
						this.threads.setCurrentTid(excludeTid);
						// Never re-enter the main thread (tid=mainTid) from a nested cooperative wait.
						const mainTid = (this.threads as { mainTid?: number }).mainTid ?? 0;
						const peers = this.threads.getRunnableCooperativeThreads(excludeTid, performance.now()).filter((ct) => ct.tid !== mainTid && !ct.terminated && !ct.running);
						const prevMax = this.activeCoopMaxGuard;
						const prevDl = this.activeCoopDeadlineMs;
						try {
							const dl = performance.now() + maxWallMs;
							for (const ct of peers) {
								if (this.win32.exited || performance.now() >= dl) break;
								this.activeCoopMaxGuard = 200_000;
								this.activeCoopDeadlineMs = dl;
								ct.recentlySignaled = false;
								await this.threads.runThreadCooperative(ct);
							}
						} finally {
							this.activeCoopMaxGuard = prevMax;
							this.activeCoopDeadlineMs = prevDl;
						}
					} finally {
						this.restoreCpuContext(savedCtx);
						this.cpu.halted = savedHalted;
						this.win32.waitingForMessage = savedWaiting;
						this.win32.waitHandleCount = savedWaitHandles;
						this.win32.sleepUntilMs = savedSleep;
						this.threads.setCurrentTid(savedTid);
						this.win32.inCooperativeThread = savedInCoop;
						this.win32.yieldCooperativeThread = savedYield;
						this.win32.callbackDepth = savedDepth;
						this.coopExecInProgress = savedCoopInProgress;
					}
				},
			},
		});
		this.win32.setModuleLookup(this.createModuleLookup());
		this.win32.setWakeCallback(() => this.activeStepLoopWake?.());
		this.win32.pipes.setSignalEventCallback((eventHandle) => {
			if (this.win32.threads.setEvent(eventHandle)) {
				this.activeStepLoopWake?.();
			}
		});
		this.win32.webview2.enableAsyncComCallbacks({
			onQueued: () => this.activeStepLoopWake?.(),
			invokeSync: (fnAddr, args) => this.invokeGuestStdcallSync(fnAddr, args),
		});
	}

	listListeningNamedPipes(): string[] {
		return this.win32.pipes.listListeningNamedPipes();
	}

	writeNamedPipe(
		pipeName: string,
		data: Uint8Array | string,
		options?: { closeAfterWrite?: boolean },
	): PipeWriteResult {
		const payload = typeof data === 'string' ? new TextEncoder().encode(data) : data;
		const res = this.win32.pipes.writeToNamedPipeAsClient(pipeName, payload, options);
		if (res.ok) {
			this.activeStepLoopWake?.();
		}
		return res;
	}

	clearKeyState(emitKeyUp = true): void {
		this.win32.clearKeyState(emitKeyUp);
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.activeStepLoopStop?.();
		this.activeStepLoopStop = null;
		this.activeStepLoopWake = null;
		this.timers.clear();
		this.mountedBundleFiles.clear();
		this.mountedBundleByBase.clear();
		this.bundleOverlay?.clear();
		this.muiResources.clear();
		this.muiChecked.clear();
		this.pendingDllMains.length = 0;
		this.pendingTlsCallbacks.length = 0;
		this.aotPending.length = 0;
		this.suspendedGuiThreads.clear();
		this.syncHasSuspendedGuiThread();
		this.jit?.invalidateAll();
		this.cpu.jit.clear();
		this.win32.dispose();
	}

	setScreenSize(width: number, height: number): void {
		this.win32.setScreenSize(width, height);
		this.activeStepLoopWake?.();
	}

	private setMountedBundleFile(keyLower: string, data: Uint8Array): void {
		this.mountedBundleFiles.set(keyLower, data);
		const slash = keyLower.lastIndexOf('/');
		const base = slash >= 0 ? keyLower.slice(slash + 1) : keyLower;
		if (base && !this.mountedBundleByBase.has(base)) {
			this.mountedBundleByBase.set(base, data);
		}
	}

	private resolveDllBytesSync(dllName: string): Uint8Array | null {
		const slashIdx = Math.max(dllName.lastIndexOf('/'), dllName.lastIndexOf('\\'));
		const base = (slashIdx >= 0 ? dllName.slice(slashIdx + 1) : dllName).trim().toLowerCase();
		if (!base) return null;
		const candidates = base.includes('.') ? [base] : [base, `${base}.dll`];
		for (const cand of candidates) {
			const direct = this.mountedBundleFiles.get(cand);
			if (direct) return direct;
			const byBase = this.mountedBundleByBase.get(cand);
			if (byBase) return byBase;
		}
		return null;
	}

	private async resolveDllBytesAsync(dllName: string): Promise<Uint8Array | null> {
		const fromBundle = this.resolveDllBytesSync(dllName);
		if (fromBundle) return fromBundle;

		const slashIdx = Math.max(dllName.lastIndexOf('/'), dllName.lastIndexOf('\\'));
		const base = (slashIdx >= 0 ? dllName.slice(slashIdx + 1) : dllName).trim();
		if (!base) return null;
		const names = base.includes('.') ? [base] : [base, `${base}.dll`];
		const missKey = base.toLowerCase();
		if (this.missingDlls.has(missKey)) return null;
		// a full path names the file itself (uxtheme loads the visual style with
		// LoadLibraryEx("C:\\...\\Mizu.msstyles", LOAD_LIBRARY_AS_DATAFILE)); strip
		// Win32 extended-length prefixes (\\?\ or \??\) before checking for a drive path
		const trimmedDll = dllName.trim().replace(/^(?:\\\\\?\\|\\\?\?\\)/, '');
		if (/^[a-z]:[\\/]/i.test(trimmedDll)) {
			try {
				const posix = this.kernel.objectManager.windowsToPosix(trimmedDll);
				if (await this.kernel.fs.exists(posix)) return await this.kernel.fs.readFileBytes(posix);
			} catch {
				// fall back to the search by base name
			}
		}
		const searchDirs: string[] = [];
		if (this.mountedCwdPosix) searchDirs.push(this.mountedCwdPosix);
		const driveC = this.kernel.objectManager.getDrive('C');
		if (driveC) {
			searchDirs.push(
				`${driveC}/Windows/System32`,
				`${driveC}/WINDOWS/system32`,
				`${driveC}/WINNT/system32`,
				`${driveC}/Windows`,
				`${driveC}/WINDOWS`,
				`${driveC}/WINNT`,
			);
		}
		searchDirs.push('/Windows/System32', '/Windows');

		for (const dir of searchDirs) {
			for (const name of names) {
				const candidatePath = `${dir}/${name}`;
				try {
					if (await this.kernel.fs.exists(candidatePath)) {
						return await this.kernel.fs.readFileBytes(candidatePath);
					}
				} catch {
					// Ignore unreadable VFS paths during DLL search.
				}
			}
		}
		if (this.customDllResolver) {
			try {
				const resolved = await this.customDllResolver(dllName);
				if (resolved && resolved.length > 0) {
					this.setMountedBundleFile(base.toLowerCase(), resolved);
					return resolved;
				}
			} catch {
				// Fall through to null if custom DLL resolver fails.
			}
		}
		this.missingDlls.add(missKey);
		return null;
	}

	private recordLoadedModules(cwdWin: string | null): void {
		const dirPrefix = (cwdWin ?? 'C:\\Windows\\System32').replace(/\\+$/, '');
		for (const mod of this.moduleLoader.listModules()) {
			this.win32.msvcrt.patchDataImports(mod.resolvedImports);
			this.win32.loadedModules.set(mod.name, mod.loadBase);
			this.win32.moduleNamesByHandle.set(mod.loadBase, mod.name);
			if (!this.modulePaths.has(mod.loadBase)) {
				this.modulePaths.set(mod.loadBase, `${dirPrefix}\\${mod.name}`);
			}
		}
		if (this.x64Cpu !== null || this.loadedImage?.info.isPe32Plus) {
			this.syncPeb64LdrModules();
		}
	}

	private syncPeb64LdrModules(): void {
		const ldrAddr = Number(this.mem.readU64(PEB_ADDR + 0x18) & 0xffff_ffffn) >>> 0;
		if (ldrAddr === 0 || ldrAddr + 0x58 > this.mem.byteLength) return;

		const loadHead = (ldrAddr + 0x10) >>> 0;
		const memHead = (ldrAddr + 0x20) >>> 0;
		const initHead = (ldrAddr + 0x30) >>> 0;

		const resetList = (head: number): void => {
			this.mem.writeU64(head, BigInt(head));
			this.mem.writeU64((head + 8) >>> 0, BigInt(head));
		};
		const appendList = (head: number, node: number): void => {
			const tail = Number(this.mem.readU64((head + 8) >>> 0) & 0xffff_ffffn) >>> 0;
			this.mem.writeU64(node, BigInt(head));
			this.mem.writeU64((node + 8) >>> 0, BigInt(tail));
			this.mem.writeU64(tail, BigInt(node));
			this.mem.writeU64((head + 8) >>> 0, BigInt(node));
		};
		const writeUnicodeString = (usAddr: number, text: string): void => {
			const bytesLen = text.length * 2;
			const bufAddr = this.mem.allocStaticStringW(text);
			this.mem.writeU16(usAddr, bytesLen);
			this.mem.writeU16(usAddr + 2, bytesLen + 2);
			this.mem.writeU32(usAddr + 4, 0);
			this.mem.writeU64(usAddr + 8, BigInt(bufAddr >>> 0));
		};

		resetList(loadHead);
		resetList(memHead);
		resetList(initHead);

		for (const mod of this.moduleLoader.listModules()) {
			const fullPath = this.modulePaths.get(mod.loadBase) ?? `C:\\Windows\\System32\\${mod.name}`;
			const slashIdx = fullPath.lastIndexOf('\\');
			const baseName = slashIdx >= 0 ? fullPath.slice(slashIdx + 1) : mod.name;
			let entry = this.peb64LdrEntries.get(mod.loadBase);
			if (entry === undefined) {
				entry = this.mem.heapAlloc(0x100, true);
				if (entry === 0) continue;
				this.peb64LdrEntries.set(mod.loadBase, entry);
				this.mem.writeU64((entry + 0x30) >>> 0, BigInt(mod.loadBase >>> 0)); // DllBase
				this.mem.writeU64((entry + 0x38) >>> 0, BigInt(mod.entryPoint >>> 0)); // EntryPoint
				this.mem.writeU32((entry + 0x40) >>> 0, mod.sizeOfImage >>> 0); // SizeOfImage
				writeUnicodeString((entry + 0x48) >>> 0, fullPath); // FullDllName
				writeUnicodeString((entry + 0x58) >>> 0, baseName); // BaseDllName
				this.mem.writeU32((entry + 0x68) >>> 0, mod.isDll ? 0x000c_0004 : 0x0008_0000); // Flags
				this.mem.writeU16((entry + 0x6c) >>> 0, 0xffff); // LoadCount
			} else {
				writeUnicodeString((entry + 0x48) >>> 0, fullPath);
				writeUnicodeString((entry + 0x58) >>> 0, baseName);
			}
			appendList(loadHead, entry);
			appendList(memHead, (entry + 0x10) >>> 0);
			if (mod.isDll) {
				appendList(initHead, (entry + 0x20) >>> 0);
			}
		}
	}

	// Maps the en-US\<name>.mui satellite of every loaded module that has a 'MUI' configuration
	// resource, from the module's own directory and then System32. Win7 WordPad has no string
	// table of its own: without this every LoadString failed and it quit with MFC's
	// AFX_IDP_FAILED_TO_CREATE_DOC box. Fetches go through the VFS, then the host resolver.
	private async attachMuiSatellites(dirHints: Map<number, string> = new Map()): Promise<void> {
		for (const mod of this.moduleLoader.listModules()) {
			if (this.muiChecked.has(mod.loadBase)) continue;
			this.muiChecked.add(mod.loadBase);
			if (!mod.resources?.findResource('MUI', 1)) continue;
			const name = `${mod.name.replace(/^.*[/\\]/, '')}.mui`;
			const dirs = [dirHints.get(mod.loadBase), mod.isDll ? null : this.mountedCwdWin, 'C:\\Windows\\System32'];
			const seen = new Set<string>();
			for (const dir of dirs) {
				if (!dir) continue;
				const winPath = `${dir.replace(/\\+$/, '')}\\en-US\\${name}`;
				if (seen.has(winPath.toLowerCase())) continue;
				seen.add(winPath.toLowerCase());
				const bytes = await this.readMuiBytes(winPath);
				if (!bytes) continue;
				const mapped = mapResourceDataFile(bytes, this.mem);
				if (mapped) this.muiResources.set(mod.loadBase, mapped);
				break;
			}
		}
	}

	private async readMuiBytes(winPath: string): Promise<Uint8Array | null> {
		try {
			const posix = this.kernel.objectManager.windowsToPosix(winPath);
			if (await this.kernel.fs.exists(posix)) return await this.kernel.fs.readFileBytes(posix);
		} catch {
			// not in the prefix
		}
		if (!this.customDllResolver) return null;
		try {
			// catalog paths are drive-relative with forward slashes
			const bytes = await this.customDllResolver(winPath.replace(/^[a-zA-Z]:\\/, '').replace(/\\/g, '/'));
			return bytes && bytes.byteLength >= 0x40 ? bytes : null;
		} catch {
			return null;
		}
	}

	private enqueueDllMains(dllMains: DllMainEntry[]): void {
		for (const entry of dllMains) {
			if (entry.entryPoint !== 0 && !this.initializedDlls.has(entry.hModule)) {
				this.pendingDllMains.push(entry);
			}
		}
	}

	private ensureStaticTlsArray(minSlots: number, is64Bit = false): number {
		const slotSize = is64Bit ? 8 : 4;
		if (this.tlsArrayAddr !== 0 && this.tlsArrayCapacity >= minSlots) {
			return this.tlsArrayAddr;
		}
		const newCap = Math.max(64, this.tlsArrayCapacity * 2, minSlots);
		const newAddr = this.mem.heapAlloc(newCap * slotSize, true);
		if (newAddr === 0) return 0;
		if (this.tlsArrayAddr !== 0 && this.tlsArrayCapacity > 0) {
			const prevBytes = this.mem.readBytes(this.tlsArrayAddr, this.tlsArrayCapacity * slotSize);
			this.mem.writeBytes(newAddr, prevBytes);
		}
		this.tlsArrayAddr = newAddr;
		this.tlsArrayCapacity = newCap;
		if (is64Bit) {
			this.mem.writeU64(TEB_ADDR + 0x58, BigInt(newAddr >>> 0));
		} else {
			this.mem.writeU32(TEB_ADDR + 0x2c, newAddr);
		}
		return newAddr;
	}

	private reconstructStaticTlsFromLoadedModules(): void {
		if (this.initializedTlsModules.size > 0) return;
		const is64Bit = this.x64Cpu !== null;
		const existingMainArr = is64Bit
			? Number(this.mem.readU64(TEB_ADDR + 0x58) & 0xffff_ffffn) >>> 0
			: this.mem.readU32(TEB_ADDR + 0x2c) >>> 0;
		if (existingMainArr === 0) return;
		let maxIdx = 0;
		for (const mod of this.moduleLoader.listModules()) {
			const tls = mod.tls;
			if (!tls) continue;
			this.initializedTlsModules.add(mod.loadBase);
			const tlsIndex =
				tls.tlsIndexAddr !== 0 && this.mem.isMapped(tls.tlsIndexAddr, 4)
					? this.mem.readU32(tls.tlsIndexAddr) >>> 0
					: maxIdx;
			const rawSize =
				tls.tlsDataEnd > tls.tlsDataStart ? (tls.tlsDataEnd - tls.tlsDataStart) >>> 0 : 0;
			const totalSize = Math.max(16, rawSize + (tls.tlsZeroFillSize >>> 0));
			this.staticTlsTemplates.push({
				index: tlsIndex,
				dataStart: tls.tlsDataStart,
				rawSize,
				totalSize,
			});
			if (tlsIndex + 1 > maxIdx) maxIdx = tlsIndex + 1;
		}
		if (maxIdx > 0) {
			this.tlsArrayAddr = existingMainArr;
			this.tlsArrayCapacity = Math.max(64, maxIdx);
			this.nextStaticTlsIndex = maxIdx;
		}
	}

	private setupStaticTlsForLoadedModules(): void {
		this.reconstructStaticTlsFromLoadedModules();
		const is64Bit = this.x64Cpu !== null;
		const slotSize = is64Bit ? 8 : 4;
		for (const mod of this.moduleLoader.listModules()) {
			const tls = mod.tls;
			if (!tls || this.initializedTlsModules.has(mod.loadBase)) {
				continue;
			}
			this.initializedTlsModules.add(mod.loadBase);

			const tlsIndex = this.nextStaticTlsIndex++;
			const arrayAddr = this.ensureStaticTlsArray(tlsIndex + 1, is64Bit);
			if (arrayAddr === 0) continue;

			if (tls.tlsIndexAddr !== 0 && this.mem.isMapped(tls.tlsIndexAddr, 4)) {
				this.mem.writeU32(tls.tlsIndexAddr, tlsIndex >>> 0);
			}

			const rawSize =
				tls.tlsDataEnd > tls.tlsDataStart ? (tls.tlsDataEnd - tls.tlsDataStart) >>> 0 : 0;
			const totalSize = Math.max(16, rawSize + (tls.tlsZeroFillSize >>> 0));
			this.staticTlsTemplates.push({
				index: tlsIndex,
				dataStart: tls.tlsDataStart,
				rawSize,
				totalSize,
			});
			const blockAddr = this.mem.heapAlloc(totalSize, true);
			if (
				blockAddr !== 0 &&
				rawSize > 0 &&
				tls.tlsDataStart !== 0 &&
				this.mem.isMapped(tls.tlsDataStart, rawSize)
			) {
				const rawBytes = this.mem.readBytes(tls.tlsDataStart, rawSize);
				this.mem.writeBytes(blockAddr, rawBytes);
			}
			if (is64Bit) {
				this.mem.writeU64((arrayAddr + tlsIndex * 8) >>> 0, BigInt(blockAddr >>> 0));
				this.mem.writeU64(TEB_ADDR + 0x58, BigInt(arrayAddr >>> 0));
			} else {
				this.mem.writeU32((arrayAddr + tlsIndex * 4) >>> 0, blockAddr);
				this.mem.writeU32(TEB_ADDR + 0x2c, arrayAddr);
				// Also populate the newly loaded DLL's TLS slot on the active worker thread TEB.
				const curTeb = this.cpu.fsBase >>> 0;
				if (curTeb !== 0 && curTeb !== TEB_ADDR && this.mem.isMapped((curTeb + 0x2c) >>> 0, 4)) {
					this.initializeThreadStaticTls(curTeb);
				}
			}

			if (tls.tlsCallbacksAddr !== 0) {
				for (let i = 0; i < 64; i++) {
					const ptrAddr = (tls.tlsCallbacksAddr + i * slotSize) >>> 0;
					if (!this.mem.isMapped(ptrAddr, slotSize)) break;
					const cbAddr = is64Bit
						? Number(this.mem.readU64(ptrAddr) & 0xffff_ffffn) >>> 0
						: this.mem.readU32(ptrAddr);
					if (cbAddr === 0) break;
					this.pendingTlsCallbacks.push({
						hModule: mod.loadBase,
						callbackAddr: cbAddr,
						name: mod.name,
					});
				}
			}
		}
		if (this.tlsArrayAddr !== 0) {
			if (is64Bit) {
				this.mem.writeU64(TEB_ADDR + 0x58, BigInt(this.tlsArrayAddr >>> 0));
			} else {
				this.mem.writeU32(TEB_ADDR + 0x2c, this.tlsArrayAddr);
			}
		}
	}

	private initializeThreadStaticTls(tebAddr: number): void {
		this.reconstructStaticTlsFromLoadedModules();
		if (tebAddr === 0 || this.staticTlsTemplates.length === 0) return;
		const is64Bit = this.x64Cpu !== null;
		const slotSize = is64Bit ? 8 : 4;
		const tlsOffset = is64Bit ? 0x58 : 0x2c;
		const cap = Math.max(64, this.nextStaticTlsIndex);
		let arr = is64Bit
			? Number(this.mem.readU64((tebAddr + tlsOffset) >>> 0) & 0xffff_ffffn) >>> 0
			: this.mem.readU32((tebAddr + tlsOffset) >>> 0) >>> 0;
		if (arr === 0) {
			arr = this.mem.heapAlloc(cap * slotSize, true);
			if (arr === 0) return;
			if (is64Bit) {
				this.mem.writeU64((tebAddr + tlsOffset) >>> 0, BigInt(arr >>> 0));
			} else {
				this.mem.writeU32((tebAddr + tlsOffset) >>> 0, arr);
			}
		}
		for (const tmpl of this.staticTlsTemplates) {
			if (tmpl.index >= cap) continue;
			const slotAddr = (arr + tmpl.index * slotSize) >>> 0;
			if (!this.mem.isMapped(slotAddr, slotSize)) continue;
			const existing = is64Bit
				? this.mem.readU64(slotAddr)
				: BigInt(this.mem.readU32(slotAddr) >>> 0);
			if (existing !== 0n) continue;
			const block = this.mem.heapAlloc(tmpl.totalSize, true);
			if (
				block !== 0 &&
				tmpl.rawSize > 0 &&
				tmpl.dataStart !== 0 &&
				this.mem.isMapped(tmpl.dataStart, tmpl.rawSize)
			) {
				const rawBytes = this.mem.readBytes(tmpl.dataStart, tmpl.rawSize);
				this.mem.writeBytes(block, rawBytes);
			}
			if (is64Bit) {
				this.mem.writeU64(slotAddr, BigInt(block >>> 0));
			} else {
				this.mem.writeU32(slotAddr, block);
			}
		}
	}

	private async runX64InitCallback(
		activeX64: X64HleCpu,
		entryAddr: number,
		hModule: number,
	): Promise<void> {
		const savedRip = activeX64.rip;
		const savedRsp = activeX64.rsp;
		const onHle = async (thunkAddr: number): Promise<void> => {
			const cpuProxy = activeX64 as unknown as X86Cpu;
			if (this.win32.tryDispatchSync(cpuProxy, thunkAddr)) return;
			const pending: Promise<void> | void = this.win32.dispatch(cpuProxy, thunkAddr);
			if (pending !== undefined) await pending;
		};
		const dispatchX64Fault = async (err: X64Fault): Promise<boolean> => {
			const faultRip = Number(activeX64.rip & 0xffff_ffffn) >>> 0;
			const isPf = err.vector === 14 && err.cr2 !== undefined;
			const info0 = isPf
				? ((err.errorCode ?? 0) & 0x10 ? 8n : (err.errorCode ?? 0) & 0x02 ? 1n : 0n)
				: (err.cr2 ?? 0n);
			const info1 = isPf ? (err.cr2 ?? 0n) : 0n;
			return this.win32.dispatchException64(
				activeX64,
				classifyX64FaultStatus(this.mem, err.vector, err.errorCode, faultRip),
				faultRip,
				info0,
				err.cr2 !== undefined ? 2 : 1,
				info1,
			);
		};
		try {
			await activeX64.callGuestX64Async(
				entryAddr,
				[hModule, DLL_PROCESS_ATTACH, 0],
				onHle,
				40_000_000,
				dispatchX64Fault,
			);
		} catch (err) {
			activeX64.rip = savedRip;
			activeX64.rsp = savedRsp;
			throw err;
		}
	}

	private async flushPendingDllMains(): Promise<void> {
		const activeX64 = this.x64Cpu;
		while (this.pendingTlsCallbacks.length > 0) {
			const entry = this.pendingTlsCallbacks.shift()!;
			if (entry.callbackAddr === 0) continue;
			if (activeX64) {
				await this.runX64InitCallback(activeX64, entry.callbackAddr, entry.hModule);
				continue;
			}
			const savedEip = this.cpu.eip;
			const savedEsp = this.cpu.regs[4];
			try {
				await this.cpu.callGuestStdcallAsync(
					entry.callbackAddr,
					[entry.hModule, DLL_PROCESS_ATTACH, 0],
					async (thunkAddr) => {
						if (this.win32.tryDispatchSync(this.cpu, thunkAddr)) return;
						const pending: Promise<void> | void = this.win32.dispatch(this.cpu, thunkAddr);
						if (pending !== undefined) await pending;
					},
					2_000_000,
				);
			} catch {
				this.cpu.eip = savedEip;
				this.cpu.regs[4] = savedEsp;
			}
		}

		while (this.pendingDllMains.length > 0) {
			const entry = this.pendingDllMains.shift()!;
			if (entry.entryPoint === 0 || this.initializedDlls.has(entry.hModule)) {
				continue;
			}
			this.initializedDlls.add(entry.hModule);
			if (activeX64) {
				await this.runX64InitCallback(activeX64, entry.entryPoint, entry.hModule);
				continue;
			}
			const savedEip = this.cpu.eip;
			const savedEsp = this.cpu.regs[4];
			try {
				await this.cpu.callGuestStdcallAsync(
					entry.entryPoint,
					[entry.hModule, DLL_PROCESS_ATTACH, 0],
					async (thunkAddr) => {
						if (this.win32.tryDispatchSync(this.cpu, thunkAddr)) return;
						const pending: Promise<void> | void = this.win32.dispatch(this.cpu, thunkAddr);
						if (pending !== undefined) await pending;
					},
					2_000_000,
				);
			} catch {
				// Restore CPU stack/IP if a heavy runtime DLL aborts in DllMain
				// so the desktop UI never hangs or crashes.
				this.cpu.eip = savedEip;
				this.cpu.regs[4] = savedEsp;
			}
		}
	}

	private createModuleLookup(): Win32ModuleLookup {
		return {
			fetchSystemFile: async (fileName: string) => {
				if (!this.customDllResolver) return null;
				try {
					return await this.customDllResolver(fileName);
				} catch {
					return null;
				}
			},
			findModule: (name: string) => {
				const mod = this.moduleLoader.getModule(name);
				return mod ? mod.loadBase : null;
			},
			loadModule: async (name: string) => {
				const slashIdx = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
				const norm = (slashIdx >= 0 ? name.slice(slashIdx + 1) : name).trim().toLowerCase();
				const normWithExt = norm.includes('.') ? norm : `${norm}.dll`;
				if (HLE_OVERRIDE_DLLS.has(norm) || HLE_OVERRIDE_DLLS.has(normWithExt)) {
					return null;
				}
				const existing = this.moduleLoader.getModule(name);
				if (existing) return existing.loadBase;
				// LoadLibrary("kernel32.dll"), ("comctl32.dll") and the other
				// HRT-native DLLs used to search the VFS and the OS catalog, map the
				// real system image (2 s of catalog fetches across the catalog run)
				// and hand GetProcAddress real code that bypasses the HRT; return
				// null so the caller falls back to the HRT pseudo-module
				if (!wantsRealImportDll(normWithExt)) return null;
				const bytes = await this.resolveDllBytesAsync(name);
				if (!bytes || bytes.byteLength < 0x40) return null;
				// loadDll binds imports synchronously from the bundle map; without
				// prefetching the import closure from VFS/customDllResolver, a dynamically
				// loaded plugin (such as Qt QML plugins importing Qt5QmlWorkerScript.dll)
				// or COM server binds unloaded real DLLs to stub thunks and faults.
				const prefetched = await prefetchImportClosure(
					bytes,
					(lowerBase) =>
						Boolean(this.moduleLoader.getModule(lowerBase)) ||
						this.resolveDllBytesSync(lowerBase) !== null,
					(dllName) => this.resolveDllBytesAsync(dllName),
				);
				for (const [dll, dllBytes] of prefetched.files) this.setMountedBundleFile(dll, dllBytes);
				const res = this.moduleLoader.loadDll(name, bytes, (dep) => this.resolveDllBytesSync(dep));
				if (this.enableAot) {
					this.cpu.prefetchAotForPe(bytes, res.module.loadBase);
				}
				this.setupStaticTlsForLoadedModules();
				this.recordLoadedModules(this.mountedCwdWin);
				await this.attachMuiSatellites(slashIdx >= 0 ? new Map([[res.module.loadBase, name.slice(0, slashIdx)]]) : undefined);
				this.enqueueDllMains(res.dllMains);
				await this.flushPendingDllMains();
				return res.module.loadBase;
			},
			getProcAddress: (hModule: number, nameOrOrdinal: string | number) => {
				const mod = this.moduleLoader.getModule(hModule);
				if (!mod) return null;
				const resolved = this.moduleLoader.resolveExport(hModule, nameOrOrdinal, (dep) => this.resolveDllBytesSync(dep));
				return resolved ?? 0;
			},
			getModuleFileName: (hModule: number) => {
				const recorded = this.modulePaths.get(hModule >>> 0);
				if (recorded) return recorded;
				const mod = this.moduleLoader.getModule(hModule);
				if (!mod) return null;
				const dir = (this.mountedCwdWin ?? 'C:\\Windows\\System32').replace(/\\+$/, '');
				return `${dir}\\${mod.name}`;
			},
			findResource: (hModule: number, type: number | string, name: number | string) => {
				const targetHandle = hModule !== 0 ? hModule >>> 0 : (this.loadedImage?.loadBase ?? 0);
				const mod = this.moduleLoader.getModule(targetHandle);
				if (!mod) return null;
				const res = mod.resources?.findResource(type, name);
				if (res) {
					return {
						data: res.data,
						guestAddr: (mod.loadBase + res.dataRva) >>> 0,
					};
				}
				const mui = this.muiResources.get(mod.loadBase);
				const muiRes = mui?.resources.findResource(type, name);
				if (!mui || !muiRes) return null;
				return { data: muiRes.data, guestAddr: (mui.base + muiRes.dataRva) >>> 0 };
			},
			loadString: (hModule: number, id: number) => {
				const targetHandle = hModule !== 0 ? hModule >>> 0 : (this.loadedImage?.loadBase ?? 0);
				const mod = this.moduleLoader.getModule(targetHandle);
				if (!mod) return null;
				return mod.resources?.loadString(id) ?? this.muiResources.get(mod.loadBase)?.resources.loadString(id) ?? null;
			},
			hasMuiSatellite: (hModule: number) => {
				const targetHandle = hModule !== 0 ? hModule >>> 0 : (this.loadedImage?.loadBase ?? 0);
				return this.muiResources.has(targetHandle);
			},
			loadMessage: (hModule: number, messageId: number) => {
				const targetHandle = hModule !== 0 ? hModule >>> 0 : (this.loadedImage?.loadBase ?? 0);
				const mod = this.moduleLoader.getModule(targetHandle);
				if (!mod) return null;
				return mod.resources?.loadMessage(messageId) ?? this.muiResources.get(mod.loadBase)?.resources.loadMessage(messageId) ?? null;
			},
		};
	}

	async mountBundle(bundle: X86HleBundle): Promise<X86HleMountedBundle> {
		await this.kernel.init();

		const cwdInput = bundle.cwd ?? 'C:\\Users\\user\\app';
		const cwdPosix = this.kernel.objectManager.windowsToPosix(cwdInput);
		await this.kernel.fs.mkdir(cwdPosix, { recursive: true });

		if (bundle.env) {
			for (const [k, v] of Object.entries(bundle.env)) {
				this.win32.env.set(k.toUpperCase(), v);
			}
		}

		const mountedFiles: string[] = [];
		const pendingWrites: Array<{ path: string; data: Uint8Array }> = [];
		const createdDirs = new Set<string>();
		const dirsToCreate: string[] = [];
		const recordDirChain = (dir: string) => {
			let cur = dir;
			while (cur.length > 0 && !createdDirs.has(cur)) {
				createdDirs.add(cur);
				const slash = cur.lastIndexOf('/');
				if (slash <= 0) break;
				cur = cur.slice(0, slash);
			}
		};
		const queueDir = (dir: string) => {
			if (dir.length === 0 || createdDirs.has(dir)) return;
			recordDirChain(dir);
			dirsToCreate.push(dir);
		};
		recordDirChain(cwdPosix);

		let matchedExeKey: string | null = null;
		let matchedExeBytes: Uint8Array | undefined;
		const wantedExeLower = sanitizeRelativeBundlePath(bundle.exeName).toLowerCase();

		for (const [rawName, data] of Object.entries(bundle.files)) {
			if (/^[A-Za-z]:[\\/]/.test(rawName)) {
				const fullPosix = this.kernel.objectManager.windowsToPosix(rawName);
				const slashIdx = fullPosix.lastIndexOf('/');
				if (slashIdx > 0) queueDir(fullPosix.slice(0, slashIdx));
				pendingWrites.push({ path: fullPosix, data });
				mountedFiles.push(fullPosix);
				continue;
			}
			const rel = sanitizeRelativeBundlePath(rawName);
			const fullPosix = `${cwdPosix}/${rel}`;
			const slashIdx = fullPosix.lastIndexOf('/');
			if (slashIdx > 0) queueDir(fullPosix.slice(0, slashIdx));
			pendingWrites.push({ path: fullPosix, data });
			this.setMountedBundleFile(rel.toLowerCase(), data);
			mountedFiles.push(fullPosix);

			if (rel.toLowerCase() === wantedExeLower || rel.toLowerCase().endsWith(`/${wantedExeLower}`)) {
				matchedExeKey = rel;
				matchedExeBytes = data;
			}
		}

		// Mount static read-only bundle assets into an O(1) in-memory overlay so
		// large bundles (thousands of files, hundreds of MB) mount in milliseconds
		// instead of triggering thousands of persistent IndexedDB/OPFS writes,
		// SHA-256 hashes, and overlay journal flushes. Writable guest paths
		// (AppData, logs, cookies, temp files) pass through to the backing FS.
		if (!this.bundleOverlay) {
			if (this.kernel.fs instanceof BundleOverlayFs) {
				this.bundleOverlay = this.kernel.fs;
			} else {
				const overlay = new BundleOverlayFs(this.kernel.fs);
				(this.kernel as { fs: NtFsLike }).fs = overlay;
				this.bundleOverlay = overlay;
			}
		}
		this.bundleOverlay.mountBatch(pendingWrites, dirsToCreate);

		if (!matchedExeKey) {
			throw new Error(`Bundle is missing executable "${bundle.exeName}"`);
		}

		const exePosixPath = `${cwdPosix}/${matchedExeKey}`;
		const cwdWin = cwdInput.includes(':') ? cwdInput : `C:\\Users\\user\\app`;
		const exeWinPath = `${cwdWin.replace(/\\+$/, '')}\\${matchedExeKey.replace(/\//g, '\\')}`;
		this.mountedCwdPosix = cwdPosix;
		this.mountedCwdWin = cwdWin;

		// Ensure the working directory is first in PATH so LoadLibrary finds companion DLLs
		const prevPath = this.win32.env.get('PATH') ?? 'C:\\Windows\\System32;C:\\Windows';
		if (!prevPath.toLowerCase().startsWith(cwdWin.toLowerCase())) {
			this.win32.env.set('PATH', `${cwdWin};${prevPath}`);
		}

		return {
			cwdPosix,
			cwdWin,
			exePosixPath,
			exeWinPath,
			mountedFiles,
			exeBytes: matchedExeBytes,
		};
	}

	async loadBundle(bundle: X86HleBundle, loadOptions: LoadPeOptions = {}): Promise<{
		mounted: X86HleMountedBundle;
		loaded: LoadedPeImage;
	}> {
		const mounted = await this.mountBundle(bundle);
		await this.win32.gdi.fontsReady();
		const exeBytes = mounted.exeBytes ?? await this.kernel.fs.readFileBytes(mounted.exePosixPath);
		if (this.customDllResolver) {
			const prefetched = await prefetchImportClosure(
				exeBytes,
				(lowerBase) => this.resolveDllBytesSync(lowerBase) !== null,
				(dllName) => this.resolveDllBytesAsync(dllName),
			);
			for (const [name, bytes] of prefetched.files) this.setMountedBundleFile(name, bytes);
		}
		const loaded = this.loadExe(bundle.exeName, exeBytes, loadOptions);
		this.modulePaths.set(loaded.loadBase, mounted.exeWinPath);
		if (this.x64Cpu !== null || this.loadedImage?.info.isPe32Plus) {
			this.syncPeb64LdrModules();
		}
		await this.attachMuiSatellites();
		await this.flushPendingDllMains();

		if (bundle.args && bundle.args.length > 0) {
			const cmdLine = [quoteWinArg(mounted.exeWinPath), ...bundle.args.map(quoteWinArg)].join(' ');
			this.win32.env.set('VIBEOS_CMDLINE', cmdLine);
		}

		return { mounted, loaded };
	}

	async runBundle(
		bundle: X86HleBundle,
		loadOptions: LoadPeOptions = {},
		maxSteps = this.maxSteps,
	): Promise<X86HleRunResult> {
		await this.loadBundle(bundle, loadOptions);
		return this.runLoaded(maxSteps);
	}

	loadExe(exeName: string, bytes: Uint8Array, loadOptions: LoadPeOptions = {}): LoadedPeImage {
		const res = this.moduleLoader.loadExe(
			exeName,
			bytes,
			(dep) => this.resolveDllBytesSync(dep),
			loadOptions,
		);
		const loaded = res.loadedImage;
		this.win32.msvcrt.patchDataImports(loaded.resolvedImports);
		this.loadedImage = loaded;
		this.win32.setImageBase(loaded.loadBase);
		// Push synthetic return thunk on top of the initial stack so EXEs whose entry point
		// ends with `ret` (like Windows XP winver.exe) exit cleanly with exitCode = EAX/RAX.
		const processReturnThunk = this.imports.register('kernel32.dll', '__ProcessReturn', null);
		if (loaded.info.isPe32Plus) {
			this.x64Cpu = new X64HleCpu(this.mem);
			const sysMods = installSyntheticSystemModules64(this.moduleLoader, this.imports, this.modulePaths);
			this.x64Cpu.setSyscallTable(sysMods.ssnToZwName);
			const robloxDll = this.moduleLoader.modulesByName.get('robloxplayerbeta.dll');
			if (robloxDll) {
				neutralizeHyperionCrashSite(this.mem, robloxDll.loadBase);
				installCompanionSystemModules64(this.moduleLoader, this.imports, this.modulePaths);
			}
			const sp64 = ((loaded.stackTop & ~0xf) - 8) >>> 0;
			this.x64Cpu.rip = BigInt(loaded.entryPoint >>> 0);
			this.x64Cpu.rsp = BigInt(sp64);
			this.mem.writeU64(sp64, BigInt(processReturnThunk.thunkAddr >>> 0));
			this.x64Cpu.halted = false;
			this.cpu.halted = true;
		} else {
			this.x64Cpu = null;
			this.cpu.eip = loaded.entryPoint;
			this.cpu.esp = loaded.stackTop;
			this.mem.writeU32(loaded.stackTop, processReturnThunk.thunkAddr);
			this.cpu.halted = false;
			if (this.jit) this.jit.invalidateAll();
			this.cpu.jit.clear();
			if (this.enableAot) {
				this.aotPending.push(this.cpu.prefetchAotForPe(bytes, loaded.loadBase));
				// the real DLLs the exe imports statically (mfc42, the app's own DLLs) run guest code
				// from the first instruction too, so their AOT modules are fetched with the exe's
				for (const mod of this.moduleLoader.listModules()) {
					if (!mod.isDll) continue;
					const dllBytes = this.resolveDllBytesSync(mod.name);
					if (dllBytes) this.aotPending.push(this.cpu.prefetchAotForPe(dllBytes, mod.loadBase));
				}
			}
		}

		this.setupStaticTlsForLoadedModules();
		this.recordLoadedModules(this.mountedCwdWin);
		this.enqueueDllMains(res.dllMains);
		return loaded;
	}

	loadPe(bytes: Uint8Array, loadOptions: LoadPeOptions = {}): LoadedPeImage {
		return this.loadExe('app.exe', bytes, loadOptions);
	}

	async runLoaded(maxSteps = this.maxSteps): Promise<X86HleRunResult> {
		return this.enqueueCpuTask(() => this.runLoadedInternal(maxSteps));
	}

	private recordEipTrace(eip: number): void {
		const u = eip >>> 0;
		const prevIdx = (this.eipRingIdx - 1) & 31;
		if (this.eipRingCount > 0 && this.eipRing[prevIdx] === u) return;
		this.eipRing[this.eipRingIdx] = u;
		this.eipRingIdx = (this.eipRingIdx + 1) & 31;
		if (this.eipRingCount < 32) this.eipRingCount++;
	}

	private getRecentEipTrace(): number[] {
		const out: number[] = [];
		const count = this.eipRingCount;
		const start = count < 32 ? 0 : this.eipRingIdx;
		for (let i = 0; i < count; i++) {
			out.push(this.eipRing[(start + i) & 31] >>> 0);
		}
		return out;
	}

	private emitWildJumpTrace(reason: string, faultEip: number, isFatal = false): void {
		const insns = this.cpu.instructionCount;
		if (this.lastWildJumpTraceInsn === insns) return;
		if (!isFatal && this.wildJumpTraceCount >= 8) return;
		this.lastWildJumpTraceInsn = insns;
		this.wildJumpTraceCount++;
		const r = this.cpu.regs;
		const esp = r[4] >>> 0;
		const stackWords: string[] = [];
		for (let i = 0; i < 8; i++) {
			const addr = (esp + i * 4) >>> 0;
			if (!this.mem.isMapped(addr, 4)) break;
			stackWords.push(`0x${this.mem.readU32(addr).toString(16)}`);
		}
		const recent = this.getRecentEipTrace().map((e) => `0x${e.toString(16)}`);
		const tid = this.threads.getCurrentTid() >>> 0;
		const line =
			`[x86hle] wild-jump trace: reason=${reason} tid=0x${tid.toString(16)} ` +
			`faultEip=0x${(faultEip >>> 0).toString(16)} insns=${insns} ` +
			`callbackDepth=${this.win32.callbackDepth} inCoop=${this.win32.inCooperativeThread} ` +
			`regs(eax=0x${(r[0] >>> 0).toString(16)} ecx=0x${(r[1] >>> 0).toString(16)} ` +
			`edx=0x${(r[2] >>> 0).toString(16)} ebx=0x${(r[3] >>> 0).toString(16)} ` +
			`esp=0x${esp.toString(16)} ebp=0x${(r[5] >>> 0).toString(16)} ` +
			`esi=0x${(r[6] >>> 0).toString(16)} edi=0x${(r[7] >>> 0).toString(16)} ` +
			`eip=0x${(this.cpu.eip >>> 0).toString(16)} eflags=0x${(this.cpu.eflags >>> 0).toString(16)} ` +
			`fsBase=0x${(this.cpu.fsBase >>> 0).toString(16)}) ` +
			`stack=[${stackWords.join(',')}] ` +
			`lastEips=[${recent.join(',')}]`;
		this.callbacks.onStderr?.(line + '\n');
		console.error(line);
	}

	private checkWildJumpBeforeStep(): void {
		const eip = this.cpu.eip >>> 0;
		if (eip === WNDPROC_RETURN_SENTINEL || this.mem.isHleThunk(eip)) return;
		if (eip < PAGE_SIZE) {
			this.emitWildJumpTrace('eip-null-page', eip, true);
			throw new GuestMemoryError(
				`Non-executable instruction fetch on page 0 (protect=0x${PAGE_READWRITE.toString(16)})`,
				eip,
			);
		}
		if (this.isEipInLoadedModule(eip)) return;
		if (!this.mem.isMapped(eip, 1)) {
			this.emitWildJumpTrace('eip-unmapped', eip);
			return;
		}
		const prot = this.mem.getPageProtect(eip);
		if (prot !== undefined && (prot & 0xf0) === 0) {
			this.emitWildJumpTrace(`eip-non-executable(protect=0x${prot.toString(16)})`, eip);
		}
	}

	private emitVectorCrashWindow(label: string, baseAddr: number): void {
		const base = baseAddr >>> 0;
		const readWord = (addr: number): string =>
			addr >= PAGE_SIZE && this.mem.isMapped(addr, 4)
				? `0x${this.mem.readU32(addr).toString(16)}`
				: 'unmapped';
		const hdr =
			`-0x20=${readWord((base - 0x20) >>> 0)} -0x18=${readWord((base - 0x18) >>> 0)} ` +
			`-0x10=${readWord((base - 0x10) >>> 0)} -0x08=${readWord((base - 0x08) >>> 0)}`;
		const beforeWords: string[] = [];
		const afterWords: string[] = [];
		for (let off = -128; off < 0; off += 4) {
			beforeWords.push(readWord((base + off) >>> 0));
		}
		for (let off = 0; off < 128; off += 4) {
			afterWords.push(readWord((base + off) >>> 0));
		}
		const line =
			`[x86hle] vector-crash-window: ${label}=0x${base.toString(16)} ` +
			`header(${hdr}) before128=[${beforeWords.join(',')}] after128=[${afterWords.join(',')}]`;
		this.callbacks.onStderr?.(line + '\n');
		console.error(line);
	}

	private emitHeapAuditDiagnostic(context: string): void {
		const report = this.mem.auditHeapConsistency();
		const broken = this.mem.getFirstBrokenCanary();
		const line =
			`[x86hle] heap-audit(${context}): ok=${report.ok} checked=${report.checkedBlocks} ` +
			`live=${report.liveBlocks} free=${report.freeBlocks}` +
			(report.violation ? ` violation=${report.violation.kind}:${report.violation.message}` : '') +
			(broken
				? ` firstBrokenCanary=0x${broken.addr.toString(16)}(${broken.side},size=${broken.size},allocSeq=${broken.allocSeq},freeCount=${broken.freeCount},lastTouchedSeq=${broken.lastTouchedSeq})`
				: '');
		this.callbacks.onStderr?.(line + '\n');
		console.error(line);
	}

	private checkRunawayMonotonicWrite(): void {
		const eip = this.cpu.eip >>> 0;
		const esi = this.cpu.esi >>> 0;
		if (
			this.runawayLoopEip !== 0 &&
			Math.abs(eip - this.runawayLoopEip) <= 64 &&
			esi > this.runawayLastEsi &&
			esi - this.runawayLastEsi <= 0x0100_0000
		) {
			this.runawaySweptBytes += esi - this.runawayLastEsi;
			this.runawayLastEsi = esi;
			if (this.runawaySweptBytes >= 32 * 1024 * 1024) {
				const swept = this.runawaySweptBytes;
				const line =
					`[x86hle] runaway-write-detected: eip=0x${eip.toString(16)} ` +
					`startAddr=0x${this.runawayStartEsi.toString(16)} endAddr=0x${esi.toString(16)} ` +
					`bytes=${swept} insns=${this.cpu.instructionCount} ` +
					`ecx=0x${(this.cpu.ecx >>> 0).toString(16)} edi=0x${(this.cpu.edi >>> 0).toString(16)}`;
				this.callbacks.onStderr?.(line + '\n');
				console.error(line);
				this.emitVectorCrashWindow('esi', esi);
				this.emitVectorCrashWindow('ecx', this.cpu.ecx >>> 0);
				this.emitHeapAuditDiagnostic('runaway-write');
				this.runawaySweptBytes = 0;
				throw new GuestMemoryError(
					`Runaway monotonic write sweep detected (eip=0x${eip.toString(16)}, bytes=${swept})`,
					esi,
				);
			}
		} else {
			this.runawayLoopEip = eip;
			this.runawayStartEsi = esi;
			this.runawayLastEsi = esi;
			this.runawaySweptBytes = 0;
		}
	}

	private handleGuestExecutionError(err: unknown): never {
		if (err instanceof X86DecodeError) {
			this.emitWildJumpTrace(`X86DecodeError(${err.message},op=0x${(err.opcode >>> 0).toString(16)})`, err.eip, true);
		} else if (err instanceof GuestMemoryError) {
			this.emitWildJumpTrace(`GuestMemoryError(${err.message})`, this.cpu.eip, true);
			this.emitVectorCrashWindow('esi', this.cpu.esi >>> 0);
			this.emitVectorCrashWindow('ecx', this.cpu.ecx >>> 0);
			this.emitHeapAuditDiagnostic('crash');
		}
		throw err;
	}

	/**
	 * Deliver a 32-bit hardware GuestMemoryError as a Win32 EXCEPTION_ACCESS_VIOLATION
	 * (0xc0000005) down the faulting thread's FS:[0] SEH registration chain using the
	 * standard x86 EXCEPTION_RECORD (80B) + CONTEXT (716B, CONTEXT_FULL=0x1003f) layout.
	 * Returns true if a handler returned ExceptionContinueExecution (0) and restored
	 * execution context; returns false if unhandled.
	 */
	private async tryDeliverGuestAccessViolationSeh(
		err: GuestMemoryError,
		thread: ManagedThread | null,
	): Promise<boolean> {
		const faultEip = this.cpu.eip >>> 0;
		const origEsp = this.cpu.esp >>> 0;
		const faultAddr = err.addr >>> 0;
		const accessType = /non-executable|fetch/i.test(err.message)
			? 8
			: /write/i.test(err.message)
				? 1
				: 0;

		const fsBase = this.cpu.fsBase >>> 0;
		if (fsBase < PAGE_SIZE || !this.mem.isMapped(fsBase, 4)) return false;
		let node = this.mem.readU32(fsBase) >>> 0;
		if (node === 0 || node === 0xffff_ffff) return false;

		const scratchTop = origEsp > 0x2000 ? ((origEsp - 0x400) & ~0xf) >>> 0 : 0;
		if (scratchTop < PAGE_SIZE || !this.mem.isMapped(scratchTop, 0x380)) return false;
		if (thread && thread.stackLimit > 0 && scratchTop < (thread.stackLimit >>> 0)) return false;

		const pExceptRec = scratchTop;
		const pContext = (pExceptRec + 80) >>> 0;
		const pDispCtx = (pContext + 716) >>> 0;
		const pExceptPtrs = (pDispCtx + 16) >>> 0;

		for (let i = 0; i < 0x340; i += 4) {
			this.mem.writeU32((scratchTop + i) >>> 0, 0);
		}

		// EXCEPTION_RECORD (80 bytes)
		this.mem.writeU32(pExceptRec, 0xc000_0005); // EXCEPTION_ACCESS_VIOLATION
		this.mem.writeU32((pExceptRec + 4) >>> 0, 0); // ExceptionFlags
		this.mem.writeU32((pExceptRec + 8) >>> 0, 0); // ExceptionRecord
		this.mem.writeU32((pExceptRec + 12) >>> 0, faultEip); // ExceptionAddress
		this.mem.writeU32((pExceptRec + 16) >>> 0, 2); // NumberParameters
		this.mem.writeU32((pExceptRec + 20) >>> 0, accessType); // ExceptionInformation[0]
		this.mem.writeU32((pExceptRec + 24) >>> 0, faultAddr); // ExceptionInformation[1]

		// Real Win32 x86 CONTEXT (716 bytes = 0x2cc, CONTEXT_ALL = 0x0001_003f):
		// 0x00 ContextFlags, 0x04..0x18 Dr0..Dr7, 0x1c..0x8b FloatSave (112B),
		// 0x8c..0x98 SegGs..SegDs, 0x9c..0xb0 Edi..Eax, 0xb4 Ebp, 0xb8 Eip,
		// 0xbc SegCs, 0xc0 EFlags, 0xc4 Esp, 0xc8 SegSs, 0xcc..0x2cb ExtendedRegisters (512B FXSAVE).
		this.mem.writeU32(pContext, 0x0001_003f);
		const fpuStatus =
			((this.cpu.fpuStatusWord & ~0x3800) | ((this.cpu.fpuTop & 7) << 11)) & 0xffff;
		const fpuControl = this.cpu.fpuControlWord & 0xffff;
		const fpuTag = this.cpu.fpuTagWord & 0xffff;
		// FloatSave (FLOATING_SAVE_AREA at pContext + 0x1c)
		this.mem.writeU32((pContext + 0x1c) >>> 0, fpuControl); // ControlWord
		this.mem.writeU32((pContext + 0x20) >>> 0, fpuStatus); // StatusWord
		this.mem.writeU32((pContext + 0x24) >>> 0, fpuTag); // TagWord
		this.mem.writeU32((pContext + 0x8c) >>> 0, 0x23); // SegGs
		this.mem.writeU32((pContext + 0x90) >>> 0, 0x3b); // SegFs
		this.mem.writeU32((pContext + 0x94) >>> 0, 0x23); // SegEs
		this.mem.writeU32((pContext + 0x98) >>> 0, 0x23); // SegDs
		this.mem.writeU32((pContext + 0x9c) >>> 0, this.cpu.edi >>> 0);
		this.mem.writeU32((pContext + 0xa0) >>> 0, this.cpu.esi >>> 0);
		this.mem.writeU32((pContext + 0xa4) >>> 0, this.cpu.ebx >>> 0);
		this.mem.writeU32((pContext + 0xa8) >>> 0, this.cpu.edx >>> 0);
		this.mem.writeU32((pContext + 0xac) >>> 0, this.cpu.ecx >>> 0);
		this.mem.writeU32((pContext + 0xb0) >>> 0, this.cpu.eax >>> 0);
		this.mem.writeU32((pContext + 0xb4) >>> 0, this.cpu.ebp >>> 0);
		this.mem.writeU32((pContext + 0xb8) >>> 0, faultEip);
		this.mem.writeU32((pContext + 0xbc) >>> 0, 0x1b); // SegCs
		this.mem.writeU32((pContext + 0xc0) >>> 0, this.cpu.eflags >>> 0);
		this.mem.writeU32((pContext + 0xc4) >>> 0, origEsp);
		this.mem.writeU32((pContext + 0xc8) >>> 0, 0x23); // SegSs
		// ExtendedRegisters (512-byte FXSAVE area at pContext + 0xcc)
		this.mem.writeU16((pContext + 0xcc) >>> 0, fpuControl); // FCW
		this.mem.writeU16((pContext + 0xce) >>> 0, fpuStatus); // FSW
		let ftw = 0;
		for (let i = 0; i < 8; i++) {
			if (((fpuTag >>> (i * 2)) & 3) !== 3) ftw |= 1 << i;
		}
		this.mem.writeU8((pContext + 0xd0) >>> 0, ftw); // abridged FTW
		this.mem.writeU32((pContext + 0xe4) >>> 0, this.cpu.mxcsr >>> 0); // MXCSR
		this.mem.writeU32((pContext + 0xe8) >>> 0, 0x0000_ffff); // MXCSR_MASK
		for (let i = 0; i < 32; i++) {
			this.mem.writeU32((pContext + 0x16c + i * 4) >>> 0, this.cpu.xmmU32[i] >>> 0); // XMM0..XMM7
		}

		this.mem.writeU32(pExceptPtrs, pExceptRec);
		this.mem.writeU32((pExceptPtrs + 4) >>> 0, pContext);

		for (let depth = 0; depth < 64 && node !== 0 && node !== 0xffff_ffff; depth++) {
			if (node < PAGE_SIZE || !this.mem.isMapped(node, 8)) break;
			const next = this.mem.readU32(node) >>> 0;
			const handler = this.mem.readU32((node + 4) >>> 0) >>> 0;
			if (handler !== 0 && this.validateCooperativeEntryAddress(handler) === null) {
				this.cpu.esp = scratchTop;
				try {
					const disp = await this.cpu.callGuestCdeclAsync(
						handler,
						[pExceptRec, node, pContext, pDispCtx],
						async (t) => {
							if (!this.win32.tryDispatchSync(this.cpu, t)) {
								const pending: Promise<void> | void = this.win32.dispatch(this.cpu, t);
								if (pending !== undefined) await pending;
							}
						},
						200_000,
					);
					if ((disp >>> 0) === 0) {
						// ExceptionContinueExecution: restore general, FPU, and SSE state from CONTEXT.
						this.cpu.edi = this.mem.readU32((pContext + 0x9c) >>> 0);
						this.cpu.esi = this.mem.readU32((pContext + 0xa0) >>> 0);
						this.cpu.ebx = this.mem.readU32((pContext + 0xa4) >>> 0);
						this.cpu.edx = this.mem.readU32((pContext + 0xa8) >>> 0);
						this.cpu.ecx = this.mem.readU32((pContext + 0xac) >>> 0);
						this.cpu.eax = this.mem.readU32((pContext + 0xb0) >>> 0);
						this.cpu.ebp = this.mem.readU32((pContext + 0xb4) >>> 0);
						this.cpu.eip = this.mem.readU32((pContext + 0xb8) >>> 0);
						this.cpu.eflags = this.mem.readU32((pContext + 0xc0) >>> 0) | 0;
						this.cpu.esp = this.mem.readU32((pContext + 0xc4) >>> 0);
						this.cpu.fpuControlWord = this.mem.readU32((pContext + 0x1c) >>> 0) & 0xffff;
						const nextFsw = this.mem.readU32((pContext + 0x20) >>> 0) & 0xffff;
						this.cpu.fpuStatusWord = nextFsw;
						this.cpu.fpuTop = (nextFsw >>> 11) & 7;
						this.cpu.fpuTagWord = this.mem.readU32((pContext + 0x24) >>> 0) & 0xffff;
						this.cpu.mxcsr = this.mem.readU32((pContext + 0xe4) >>> 0) >>> 0;
						for (let i = 0; i < 32; i++) {
							this.cpu.xmmU32[i] = this.mem.readU32((pContext + 0x16c + i * 4) >>> 0);
						}
						return true;
					}
					if ((disp >>> 0) !== 1) {
						break;
					}
				} catch {
					break;
				}
			}
			if (next <= node) break;
			node = next;
		}
		this.cpu.esp = origEsp;
		return false;
	}

	private isEipInLoadedModule(eip: number): boolean {
		if (this.loadedImage) {
			const base = this.loadedImage.loadBase >>> 0;
			const size = this.loadedImage.sizeOfImage >>> 0;
			if (size > 0 && eip >= base && eip < base + size) {
				return true;
			}
		}
		for (const mod of this.moduleLoader.modulesByHandle.values()) {
			const base = mod.loadBase >>> 0;
			const size = mod.sizeOfImage >>> 0;
			if (size > 0 && eip >= base && eip < base + size) {
				return true;
			}
		}
		return false;
	}

	private validateCooperativeEntryAddress(entryEip: number): string | null {
		const eip = entryEip >>> 0;
		if (eip === WNDPROC_RETURN_SENTINEL || this.mem.isHleThunk(eip)) {
			return null;
		}
		if (eip < PAGE_SIZE) {
			return `eip-null-page (eip=0x${eip.toString(16)})`;
		}
		if (!this.mem.isMapped(eip, 1)) {
			return `eip-unmapped (eip=0x${eip.toString(16)})`;
		}
		if (this.isEipInLoadedModule(eip)) {
			return null;
		}
		const prot = this.mem.getPageProtect(eip);
		if (prot !== undefined && (prot & 0xf0) === 0) {
			return `eip-non-executable (eip=0x${eip.toString(16)}, protect=0x${prot.toString(16)})`;
		}
		return null;
	}

	private validateCooperativeResumeContext(
		thread: ManagedThread,
		ctx: CooperativeCpuContext,
	): string | null {
		const esp = ctx.regs[4] >>> 0;
		const stackMin = thread.stackLimit >>> 0;
		const stackMax = (thread.stackBase + 0x100) >>> 0;
		if (stackMin > 0 && stackMax >= stackMin && (esp < stackMin || esp > stackMax)) {
			return `esp-out-of-stack (esp=0x${esp.toString(16)}, range=0x${stackMin.toString(16)}..0x${stackMax.toString(16)})`;
		}
		return this.validateCooperativeEntryAddress(ctx.eip >>> 0);
	}

	private shouldYieldMacrotask(): boolean {
		if (!this.macrotaskYieldEnabled) return false;
		const g = globalThis as { __vibeDisableMacrotaskYield?: boolean };
		return !g.__vibeDisableMacrotaskYield;
	}

	private async runLoadedInternal(maxSteps = this.maxSteps): Promise<X86HleRunResult> {
		if (!this.loadedImage) {
			throw new Error('No PE32 image loaded into X86HleKernel');
		}
		if (activeGuestKernels.has(this)) {
			return this.buildRunResult(0);
		}
		activeGuestKernels.add(this);
		try {
		if (this.pendingTlsCallbacks.length > 0 || this.pendingDllMains.length > 0) {
			await this.flushPendingDllMains();
		}
		this.win32.waitingForConsoleInput = false;
		this.win32.yieldMainThread = false;
		const pumpCooperativeThreads = async (): Promise<void> => {
			if (this.win32.exited || this.win32.inCooperativeThread) return;
			if (this.win32.mainSignaledEventGraceFrames > 0) return;
			if (this.suspendedGuiThreads.size > 0) {
				await this.pumpSuspendedGuiThread(100_000, Number.POSITIVE_INFINITY);
			}
			const coopThreads = this.threads.getRunnableCooperativeThreads(
				this.threads.getCurrentTid(),
				performance.now(),
			);
			for (const ct of coopThreads) {
				if (this.win32.exited) break;
				if (this.suspendedGuiThreads.has(ct.tid)) continue;
				ct.recentlySignaled = false;
				await this.threads.runThreadCooperative(ct);
			}
		};
		if (this.x64Cpu) {
			const x64 = this.x64Cpu;
			const cpuProxy = x64 as unknown as X86Cpu;
			let steps = 0;
			let nextCoopPump = 100_000;
			while (!x64.halted && !this.win32.exited && !this.win32.waitingForConsoleInput && steps < maxSteps) {
				if (this.win32.yieldMainThread || steps >= nextCoopPump) {
					this.win32.yieldMainThread = false;
					await pumpCooperativeThreads();
					nextCoopPump = steps + 100_000;
					if (x64.halted || this.win32.exited || this.win32.waitingForConsoleInput) break;
				}
				const curRip = x64.eip;
				if (this.mem.isHleThunk(curRip)) {
					steps++;
					if (!this.win32.tryDispatchSync(cpuProxy, curRip)) {
						const pending: Promise<void> | void = this.win32.dispatch(cpuProxy, curRip);
						if (pending !== undefined) await pending;
					}
					continue;
				}
				if (x64.jitEnabled) {
					const burst = x64.runBurst(Math.min(50_000, maxSteps - steps));
					if (burst > 0) {
						steps += burst;
						continue;
					}
				}
				steps++;
				let res;
				try {
					res = x64.step();
				} catch (err) {
					if (err instanceof X64Fault) {
						const faultRip = Number(x64.rip & 0xffff_ffffn) >>> 0;
						const status = classifyX64FaultStatus(this.mem, err.vector, err.errorCode, faultRip);
						const isPf = err.vector === 14 && err.cr2 !== undefined;
						const info0 = isPf
							? ((err.errorCode ?? 0) & 0x10 ? 8n : (err.errorCode ?? 0) & 0x02 ? 1n : 0n)
							: (err.cr2 ?? 0n);
						const info1 = isPf ? (err.cr2 ?? 0n) : 0n;
						if (await this.win32.dispatchException64(x64, status, faultRip, info0, err.cr2 !== undefined ? 2 : 1, info1)) {
							continue;
						}
						x64.halted = true;
					}
					throw err;
				}
				if (res.kind === 'hle') {
					if (!this.win32.tryDispatchSync(cpuProxy, res.thunkAddr)) {
						const pending: Promise<void> | void = this.win32.dispatch(cpuProxy, res.thunkAddr);
						if (pending !== undefined) await pending;
					}
				} else if (res.kind === 'int3') {
					if (await this.win32.dispatchBreakpointException64(x64, res.eip)) continue;
					// Halt on unhandled INT 3 so subsequent calls never slide past 0xCC padding into data.
					x64.halted = true;
					break;
				} else if (res.kind === 'halted') {
					break;
				}
			}
			return this.buildRunResult(steps);
		}
		await this.awaitInitialAot();
		const onSyncHle = this.getSyncHleHook(() => this.win32.yieldMainThread);
		let steps = 0;
		// batch runs (console tools) have no frames to promote the JITs from
		let nextTierCheck = this.jitTierPending ? 1_000_000 : Number.POSITIVE_INFINITY;
		let nextDrain = this.backgroundJit ? 100_000 : Number.POSITIVE_INFINITY;
		let nextCoopPump = 100_000;
		while (!this.cpu.halted && !this.win32.exited && !this.win32.waitingForConsoleInput && steps < maxSteps) {
			if (this.win32.yieldMainThread || steps >= nextCoopPump) {
				this.win32.yieldMainThread = false;
				await pumpCooperativeThreads();
				nextCoopPump = steps + 100_000;
				if (this.cpu.halted || this.win32.exited || this.win32.waitingForConsoleInput) break;
			}
			if (steps >= nextTierCheck) {
				this.maybePromoteJit();
				nextTierCheck = this.jitTierPending ? steps + 1_000_000 : Number.POSITIVE_INFINITY;
			}
			if (steps >= nextDrain) {
				this.drainBackgroundCompiles(2);
				nextDrain = steps + 100_000;
			}
			if (this.mem.isHleThunk(this.cpu.eip)) {
				this.recordEipTrace(this.cpu.eip);
				steps++;
				if (!this.win32.tryDispatchSync(this.cpu, this.cpu.eip)) {
					const pending: Promise<void> | void = this.win32.dispatch(this.cpu, this.cpu.eip);
					if (pending !== undefined) await pending;
				}
				this.recordEipTrace(this.cpu.eip);
				continue;
			}
			this.recordEipTrace(this.cpu.eip);
			this.checkWildJumpBeforeStep();
			const hasCoop = Number.isFinite(
				this.threads.getNextCooperativeWakeDelayMs(this.threads.getCurrentTid()),
			);
			const burstBudget = hasCoop ? Math.min(maxSteps - steps, 100_000) : maxSteps - steps;
			if (this.jit && !this.cpu.jit.aotCovers(this.cpu.eip >>> 0)) {
				const burst = this.jit.tryExecuteBurst(this.cpu, burstBudget, undefined, onSyncHle);
				if (burst > 0) {
					this.recordEipTrace(this.cpu.eip);
					steps += burst;
					continue;
				}
			}
			if (this.cpu.jitEnabled) {
				const burst = this.cpu.stepBurst(burstBudget, onSyncHle);
				if (burst > 0) {
					this.recordEipTrace(this.cpu.eip);
					steps += burst;
					continue;
				}
			}
			steps++;
			const res = this.cpu.step();
			if (res.kind === 'hle') {
				if (!this.win32.tryDispatchSync(this.cpu, res.thunkAddr)) {
					const pending: Promise<void> | void = this.win32.dispatch(this.cpu, res.thunkAddr);
					if (pending !== undefined) await pending;
				}
			} else if (res.kind === 'int3' || res.kind === 'halted') {
				break;
			}
		}

		return this.buildRunResult(steps);
		} catch (err) {
			this.handleGuestExecutionError(err);
		} finally {
			activeGuestKernels.delete(this);
		}
	}

	async runPe(bytes: Uint8Array, loadOptions: LoadPeOptions = {}, maxSteps = this.maxSteps): Promise<X86HleRunResult> {
		this.loadPe(bytes, loadOptions);
		return this.runLoaded(maxSteps);
	}

	// Execute a bounded instruction slice, tick WM_TIMER timers, and flush dirty
	// framebuffers and window tree updates without blocking the browser UI thread.
	async runFrame(maxInstructions = 50_000, maxWallMs = 10): Promise<X86HleFrameResult> {
		return this.enqueueCpuTask(() => this.runFrameInternal(maxInstructions, maxWallMs));
	}

	// Waits once, at most aotWaitMs, for the AOT modules loadExe requested.
	private async awaitInitialAot(): Promise<void> {
		if (this.aotPending.length === 0) return;
		const pending = this.aotPending;
		this.aotPending = [];
		if (this.aotWaitMs <= 0) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		await Promise.race([
			Promise.allSettled(pending),
			new Promise<void>((res) => {
				timer = setTimeout(res, this.aotWaitMs);
			}),
		]);
		if (timer !== undefined) clearTimeout(timer);
	}

	// Builds JS JIT blocks queued since the last call for up to budgetMs. The wasm JIT needs no
	// call here: its WebAssembly.compile promises install their blocks on their own.
	private drainBackgroundCompiles(budgetMs: number): void {
		if (this.cpu.jit.pendingCompiles > 0) this.cpu.jit.drainCompileQueue(this.mem, budgetMs);
	}

	// promotes to the JITs once start-up is over; checked once per frame, before the frame
	// clears waitingForMessage, so it sees whether the previous frame ended blocked
	private maybePromoteJit(): void {
		const pending = this.jitTierPending;
		if (!pending || this.x64Cpu) return;
		const now = performance.now();
		if (pending.firstVisibleAt === 0 && this.win32.getAllWindows().some((w) => w.visible && w.parentHwnd === 0)) {
			pending.firstVisibleAt = now;
		}
		const windowUp = pending.firstVisibleAt !== 0;
		const smallImage = (this.loadedImage?.sizeOfImage ?? 0) < 16 * 1024 * 1024;
		const promote =
			(windowUp && (this.win32.waitingForMessage || now - pending.firstVisibleAt > 500)) ||
			(smallImage && this.cpu.instructionCount > 50_000_000);
		if (!promote) return;
		this.jitTierPending = null;
		this.cpu.jitEnabled = true;
		if (pending.aotFirst) this.cpu.jit.hotThreshold = 8;
		// For large C++ binaries (>= 16 MiB), post-splash startup still executes thousands
		// of 2-to-5-hit initialization blocks. Use a higher hot threshold and background
		// WebAssembly.compile so promotion neither stalls the main thread nor fills the
		// 4,096-block Wasm cache with cold startup code.
		const wasmThreshold = smallImage ? pending.threshold : Math.max(pending.threshold, 32);
		this.jit = new WasmJitCache(wasmThreshold, undefined, { background: this.backgroundJit || !smallImage });
	}

	private async runFrameInternal(maxInstructions = 50_000, maxWallMs = 10): Promise<X86HleFrameResult> {
		if (!this.loadedImage) {
			throw new Error('No PE32 image loaded into X86HleKernel');
		}
		if (activeGuestKernels.has(this)) {
			return {
				steps: 0,
				instructions: this.x64Cpu ? this.x64Cpu.instructionCount : this.cpu.instructionCount,
				exited: this.win32.exited,
				exitCode: this.win32.exitCode,
				halted: this.x64Cpu ? this.x64Cpu.halted : this.cpu.halted,
				dirtyWindows: [],
			};
		}
		activeGuestKernels.add(this);
		try {
		if (this.pendingTlsCallbacks.length > 0 || this.pendingDllMains.length > 0) {
			await this.flushPendingDllMains();
		}

		this.maybePromoteJit();
		await this.awaitInitialAot();
		const mainWasWaiting =
			this.win32.waitingForMessage || this.win32.waitingForConsoleInput || this.cpu.halted;
		const hadQueuedInput = this.win32.hasQueuedMessages();
		this.win32.interactiveMode = true;
		this.win32.waitingForMessage = false;
		this.win32.waitingForConsoleInput = false;
		this.win32.sleepUntilMs = 0;
		this.win32.waitHandleCount = 0;
		this.tickTimers(Date.now());

		let steps = 0;
		const startInsns = this.x64Cpu ? this.x64Cpu.instructionCount : this.cpu.instructionCount;
		const deadline = maxWallMs > 0 ? performance.now() + maxWallMs : Number.POSITIVE_INFINITY;
		// During cold startup before any visible window exists, large C++ binaries (e.g. Qt5/Roblox Studio)
		// run >12M static initializer instructions before reaching main() and CreateWindowExW. Even after a
		// splash window becomes visible (e.g. Studio's 600x300 splash at frame 4), startup still needs ~900M
		// instructions before the main IDE window opens. Interactive browser frames pass maxWallMs=14 (< 100)
		// and stay strictly at maxInstructions / deadline; headless callers that pass maxWallMs >= 100 get a
		// wall-clock-bounded slice (up to 20M pre-window, up to 4M post-window) that still exits immediately
		// on waitingForMessage, yieldMainThread, deadline, or halt.
		const hasVisibleWindow = this.win32.getAllWindows().some((w) => w.visible);
		const effectiveMaxInsns =
			maxWallMs >= 100
				? Math.max(
						maxInstructions,
						Math.min(
							hasVisibleWindow ? 4_000_000 : 20_000_000,
							Math.floor(maxWallMs * (hasVisibleWindow ? 4_000 : 20_000)),
						),
					)
				: maxInstructions;

		this.win32.beginWindowTreeBatch();
		const prevFrameCoopDeadlineMs = this.activeCoopDeadlineMs;
		this.activeCoopDeadlineMs = deadline;
		const eventLoopYieldIntervalMs = 12;
		let nextEventLoopYieldMs = performance.now() + eventLoopYieldIntervalMs;
		try {
			if (this.win32.activeModalDialog) {
				const ended = await this.win32.pumpModalDialogMessages();
				if (!ended) {
					this.win32.waitingForMessage = true;
				}
			}

			if (this.suspendedGuiThreads.size > 0 && !this.win32.exited && !this.win32.inCooperativeThread) {
				await this.pumpSuspendedGuiThread(maxInstructions, deadline);
			}

			const deferCoopUntilAfterMain =
				hasVisibleWindow && maxWallMs < 100 && (!mainWasWaiting || hadQueuedInput);
			if (!deferCoopUntilAfterMain && !this.win32.exited && !this.win32.inCooperativeThread) {
				if (this.win32.mainSignaledEventGraceFrames > 0) {
					this.win32.mainSignaledEventGraceFrames--;
				} else {
					await this.pumpRunnableCooperativeThreads(hasVisibleWindow && maxWallMs < 100, false, deadline);
				}
			}

			this.win32.yieldMainThread = false;
			if (this.x64Cpu) {
				const x64 = this.x64Cpu;
				const cpuProxy = x64 as unknown as X86Cpu;
				while (
					!x64.halted &&
					!this.win32.exited &&
					!this.win32.waitingForMessage &&
					!this.win32.waitingForConsoleInput &&
					!this.win32.yieldMainThread &&
					steps < maxInstructions &&
					x64.instructionCount - startInsns < maxInstructions
				) {
					if ((steps & 0x1fff) === 0 && steps > 0 && performance.now() >= deadline) {
						break;
					}
					const curRip = x64.eip;
					if (this.mem.isHleThunk(curRip)) {
						steps++;
						if (!this.win32.tryDispatchSync(cpuProxy, curRip)) {
							const pending: Promise<void> | void = this.win32.dispatch(cpuProxy, curRip);
							if (pending !== undefined) await pending;
						}
						if ((steps & 0x3f) === 0 && performance.now() >= deadline) {
							break;
						}
						continue;
					}
					steps++;
					let res;
					try {
						res = x64.step();
					} catch (err) {
						if (err instanceof X64Fault) {
							const faultRip = Number(x64.rip & 0xffff_ffffn) >>> 0;
							const status = classifyX64FaultStatus(this.mem, err.vector, err.errorCode, faultRip);
							const isPf = err.vector === 14 && err.cr2 !== undefined;
							const info0 = isPf
								? ((err.errorCode ?? 0) & 0x10 ? 8n : (err.errorCode ?? 0) & 0x02 ? 1n : 0n)
								: (err.cr2 ?? 0n);
							const info1 = isPf ? (err.cr2 ?? 0n) : 0n;
							if (await this.win32.dispatchException64(x64, status, faultRip, info0, err.cr2 !== undefined ? 2 : 1, info1)) {
								continue;
							}
							x64.halted = true;
						}
						throw err;
					}
					if (res.kind === 'hle') {
						if (!this.win32.tryDispatchSync(cpuProxy, res.thunkAddr)) {
							const pending: Promise<void> | void = this.win32.dispatch(cpuProxy, res.thunkAddr);
							if (pending !== undefined) await pending;
						}
					} else if (res.kind === 'int3') {
						if (await this.win32.dispatchBreakpointException64(x64, res.eip)) continue;
						// Halt on unhandled INT 3 so subsequent frames never slide past 0xCC padding into data.
						x64.halted = true;
						break;
					} else if (res.kind === 'halted') {
						break;
					}
				}
			} else {
			const onSyncHle = this.getSyncHleHook(() => this.win32.yieldMainThread);
			while (
				!this.cpu.halted &&
				!this.win32.exited &&
				!this.win32.waitingForMessage &&
				!this.win32.waitingForConsoleInput &&
				!this.win32.yieldMainThread &&
				steps < effectiveMaxInsns &&
				this.cpu.instructionCount - startInsns < effectiveMaxInsns
			) {
				if ((steps & 0x1fff) === 0 && steps > 0) {
					const nowMs = performance.now();
					if (nowMs >= deadline) {
						break;
					}
					if (this.shouldYieldMacrotask() && this.win32.callbackDepth === 0 && nowMs >= nextEventLoopYieldMs) {
						await yieldMacrotask();
						nextEventLoopYieldMs = performance.now() + eventLoopYieldIntervalMs;
						if (performance.now() >= deadline) break;
					}
				}
				if (this.mem.isHleThunk(this.cpu.eip)) {
					steps++;
					if (!this.win32.tryDispatchSync(this.cpu, this.cpu.eip)) {
						const pending: Promise<void> | void = this.win32.dispatch(this.cpu, this.cpu.eip);
						if (pending !== undefined) await pending;
					}
					if ((steps & 0x3f) === 0 && performance.now() >= deadline) {
						break;
					}
					continue;
				}
				if (this.jit && !this.cpu.jit.aotCovers(this.cpu.eip >>> 0)) {
					const remaining = Math.min(effectiveMaxInsns - steps, effectiveMaxInsns - (this.cpu.instructionCount - startInsns));
					const burst = this.jit.tryExecuteBurst(this.cpu, Math.min(remaining, 25_000), undefined, onSyncHle);
					if (burst > 0) {
						steps += burst;
						const nowMs = performance.now();
						if (nowMs >= deadline) {
							break;
						}
						if (this.shouldYieldMacrotask() && this.win32.callbackDepth === 0 && nowMs >= nextEventLoopYieldMs) {
							await yieldMacrotask();
							nextEventLoopYieldMs = performance.now() + eventLoopYieldIntervalMs;
							if (performance.now() >= deadline) break;
						}
						continue;
					}
				}
				if (this.cpu.jitEnabled) {
					this.recordEipTrace(this.cpu.eip);
					this.checkWildJumpBeforeStep();
					const remaining = Math.min(effectiveMaxInsns - steps, effectiveMaxInsns - (this.cpu.instructionCount - startInsns));
					const burst = this.cpu.stepBurst(Math.min(remaining, 25_000), onSyncHle);
					if (burst > 0) {
						this.recordEipTrace(this.cpu.eip);
						this.checkRunawayMonotonicWrite();
						steps += burst;
						const nowMs = performance.now();
						if (nowMs >= deadline) {
							break;
						}
						if (this.shouldYieldMacrotask() && this.win32.callbackDepth === 0 && nowMs >= nextEventLoopYieldMs) {
							await yieldMacrotask();
							nextEventLoopYieldMs = performance.now() + eventLoopYieldIntervalMs;
							if (performance.now() >= deadline) break;
						}
						continue;
					}
				}
				this.recordEipTrace(this.cpu.eip);
				this.checkWildJumpBeforeStep();
				steps++;
				const res = this.cpu.step();
				if (res.kind === 'hle') {
					if (!this.win32.tryDispatchSync(this.cpu, res.thunkAddr)) {
						const pending: Promise<void> | void = this.win32.dispatch(this.cpu, res.thunkAddr);
						if (pending !== undefined) await pending;
					}
				} else if (res.kind === 'int3' || res.kind === 'halted') {
					break;
				}
			}
			}

			// When the main thread yields into a message wait, pump parked cooperative GUI
			// threads (such as Qt QQmlThread) so messages or events posted before waiting
			// are processed in the same frame instead of starving behind waitingForMessage.
			if (
				this.win32.waitingForMessage &&
				!this.win32.exited &&
				!this.win32.inCooperativeThread &&
				this.suspendedGuiThreads.size > 0 &&
				performance.now() < deadline
			) {
				await this.pumpSuspendedGuiThread(maxInstructions, deadline);
			}

			if (deferCoopUntilAfterMain && !this.win32.exited && !this.win32.inCooperativeThread) {
				if (this.win32.mainSignaledEventGraceFrames > 0) {
					this.win32.mainSignaledEventGraceFrames--;
				} else {
					const mainBusy = !this.win32.waitingForMessage && !this.cpu.halted;
					await this.pumpRunnableCooperativeThreads(true, mainBusy, deadline);
				}
			}
		} catch (err) {
			this.handleGuestExecutionError(err);
		} finally {
			this.activeCoopDeadlineMs = prevFrameCoopDeadlineMs;
			this.win32.endWindowTreeBatch();
		}

		// a guest blocked in its message loop leaves the rest of the frame idle; a busy one gets
		// a quarter of the frame budget for compiles
		if (this.backgroundJit) {
			this.drainBackgroundCompiles(this.win32.waitingForMessage ? Math.max(2, maxWallMs) : Math.max(1, maxWallMs / 4));
			// WebAssembly.compile results arrive as macrotasks; a host that runs frames back to
			// back on microtasks would never see them, so give them one turn per frame
			if (this.jit && this.jit.pendingCompiles > 0) await yieldMacrotask();
		}

		const dirtyWindows: number[] = [];
		for (const win of this.win32.getAllWindows()) {
			if (win.dirty || win.surface.dirty) {
				// Hold back emission of a freshly-reallocated resized child surface
				// until the guest actually paints into it (resizeWindowSurface sets
				// win.dirty=true + win.needsPaint=true while surface.dirty is still false).
				if (win.parentHwnd !== 0 && win.wndProc !== 0 && win.needsPaint && !win.surface.dirty) {
					continue;
				}
				win.dirty = false;
				win.surface.dirty = false;
				dirtyWindows.push(win.hwnd);
				if (this.callbacks.onFramebufferUpdate) {
					this.callbacks.onFramebufferUpdate(win.hwnd, win.width, win.height, win.framebuffer);
				}
			}
		}

		this.lastRenderedTreeVersion = this.win32.windowTreeVersion;

		return {
			steps,
			instructions: this.x64Cpu ? this.x64Cpu.instructionCount : this.cpu.instructionCount,
			exited: this.win32.exited,
			exitCode: this.win32.exitCode,
			halted: this.x64Cpu ? this.x64Cpu.halted : this.cpu.halted,
			dirtyWindows,
		};
		} finally {
			activeGuestKernels.delete(this);
		}
	}

	// Returns -1 when the guest still has active CPU work to do this frame,
	// a non-negative delay in ms when it is blocked waiting for a timer/sleep,
	// or Infinity when completely idle until an external event arrives.
	getNextIdleDelayMs(now = Date.now()): number {
		if (this.disposed || this.win32.exited || (this.x64Cpu ? this.x64Cpu.halted : this.cpu.halted)) {
			return Number.POSITIVE_INFINITY;
		}
		if (!this.win32.waitingForMessage && !this.win32.waitingForConsoleInput) {
			return -1;
		}
		if (this.win32.webview2.hasPendingComCallbacks()) {
			return -1;
		}
		if (this.backgroundJit && (this.cpu.jit.pendingCompiles > 0 || (this.jit && this.jit.pendingCompiles > 0))) {
			return -1;
		}
		let delay = this.win32.getNextWakeDelayMs(now);
		if (!this.win32.inCooperativeThread) {
			let idleSuspendedTids: Set<number> | null = null;
			for (const [tid, entry] of this.suspendedGuiThreads.entries()) {
				if (entry.thread.terminated || entry.thread.suspended) continue;
				if (!entry.waitingForMessage) {
					return -1;
				}
				if (!idleSuspendedTids) idleSuspendedTids = new Set<number>();
				idleSuspendedTids.add(tid);
			}
			const coopDelay = this.threads.getNextCooperativeWakeDelayMs(
				this.threads.getCurrentTid(),
				idleSuspendedTids,
			);
			if (coopDelay < 0) return -1;
			if (coopDelay < delay) delay = coopDelay;
		}
		for (const timer of this.timers.values()) {
			const rem = Math.max(0, timer.lastFiredMs + timer.intervalMs - now);
			if (rem < delay) delay = rem;
		}
		return delay;
	}

	// Cooperative browser/worker frame loop interleaving guest execution,
	// WM_TIMER ticks, queued mouse/keyboard/WM_COMMAND events, and renders.
	// Sleeps with zero rAF/timer churn when the guest is idle in GetMessage/WaitMessage.
	stepLoop(options: X86HleStepLoopOptions = {}): X86HleStepLoopHandle {
		const maxPerFrame = options.maxInstructionsPerFrame ?? 50_000;
		const maxWallMs = options.maxWallMs ?? 12;
		const bootMaxPerFrame = options.bootMaxInstructionsPerFrame;
		const bootMaxWallMs = options.bootMaxWallMs;
		const intervalMs = options.frameIntervalMs ?? 16;
		const hasVisibleTopLevelWindow = (): boolean =>
			this.win32
				.getAllWindows()
				.some((w) => w.visible && w.parentHwnd === 0 && w.width > 0 && w.height > 0);
		const isLargeBootImage = (): boolean =>
			(this.loadedImage?.sizeOfImage ?? 0) >= LARGE_PE_IMAGE_BYTES;
		// Large C++ binaries (e.g. Qt5/Roblox Studio) display a compact splash screen
		// (600x300) long before MainWindow or Login finishes initializing. Keep yielding
		// via macrotask with a 100ms slice while only a splash window is visible, then
		// drop to the 14ms rAF budget once a real non-splash window opens.
		const hasVisibleMainWindow = (): boolean =>
			this.win32.getAllWindows().some((w) => {
				if (!w.visible || w.parentHwnd !== 0 || w.width <= 0 || w.height <= 0) return false;
				return isLargeBootImage() ? !isLikelySplashWindow(w) : true;
			});
		const getBootBudgetPhase = (): 'cold' | 'splash' | 'steady' => {
			if (bootMaxWallMs === undefined && bootMaxPerFrame === undefined) return 'steady';
			if (hasVisibleMainWindow()) return 'steady';
			return hasVisibleTopLevelWindow() && isLargeBootImage() ? 'splash' : 'cold';
		};
		const isResizeSettling = (): boolean => {
			if (this.resizeSettleUntilMs <= 0) return false;
			if (performance.now() >= this.resizeSettleUntilMs) {
				this.resizeSettleUntilMs = 0;
				return false;
			}
			const hasPendingPaint = this.win32
				.getAllWindows()
				.some((w) => w.visible && w.needsPaint && !w.domBacked && w.wndProc !== 0);
			if (this.win32.waitingForMessage && !hasPendingPaint && !this.win32.hasQueuedMessages()) {
				this.resizeSettleUntilMs = 0;
				return false;
			}
			return true;
		};
		const isInputPriority = (): boolean => {
			if (this.inputPriorityUntilMs <= 0) return false;
			if (performance.now() >= this.inputPriorityUntilMs) {
				this.inputPriorityUntilMs = 0;
				return false;
			}
			return true;
		};
		let running = true;
		let tickInFlight = false;
		let wakeQueued = false;
		let wakeMicrotaskQueued = false;
		let consecutiveIdleFrames = 0;
		let totalSteps = 0;
		let frameCount = 0;
		const loopStartMs = performance.now();
		let lastTelemetryMs = loopStartMs;
		let lastTelemetryInsns = this.x64Cpu ? this.x64Cpu.instructionCount : this.cpu.instructionCount;
		let currentMips = 0;
		let rafId: number | null = null;
		let timeoutId: ReturnType<typeof setTimeout> | null = null;

		const cancelPending = () => {
			const g = globalThis as unknown as {
				cancelAnimationFrame?: (id: number) => void;
			};
			if (rafId !== null && typeof g.cancelAnimationFrame === 'function') {
				g.cancelAnimationFrame(rafId);
				rafId = null;
			}
			if (timeoutId !== null) {
				clearTimeout(timeoutId);
				timeoutId = null;
			}
		};

		const scheduleNext = () => {
			if (!running) return;
			cancelPending();
			const idleDelay = this.getNextIdleDelayMs();
			if (idleDelay >= 0) {
				if (!Number.isFinite(idleDelay)) {
					// Completely idle: wait for wakeNow() from input, resize, or network event.
					return;
				}
				const adaptiveBackoff = computeAdaptiveIdleBackoffMs(consecutiveIdleFrames, intervalMs);
				// Honor explicit finite timer/cooperative wake deadlines instead of
				// stretching short wakes up to 100ms under adaptive idle backoff.
				const backedOff =
					idleDelay > 0 && idleDelay < adaptiveBackoff
						? idleDelay
						: Math.max(idleDelay, adaptiveBackoff);
				if (backedOff > intervalMs) {
					timeoutId = setTimeout(() => {
						timeoutId = null;
						void tick();
					}, Math.min(backedOff, 60_000));
					return;
				}
			}
			// During pre-window cold boot, large-image splash startup, an active
			// post-resize settle burst, or while the guest is actively working / has
			// queued messages, yield via macrotask instead of waiting on a 16.67 ms
			// vsync callback that cuts interactive throughput in half and stalls in
			// headless or backgrounded tabs.
			if (
				(bootMaxWallMs !== undefined && bootMaxWallMs > maxWallMs && getBootBudgetPhase() !== 'steady') ||
				isResizeSettling() ||
				isInputPriority() ||
				!this.win32.waitingForMessage ||
				(this.win32.hasQueuedMessages() && this.win32.waitHandleCount === 0)
			) {
				yieldThenTick();
				return;
			}
			const g = globalThis as unknown as {
				requestAnimationFrame?: (cb: () => void) => number;
			};
			if (typeof g.requestAnimationFrame === 'function' && intervalMs <= 20) {
				rafId = g.requestAnimationFrame(() => {
					rafId = null;
					void tick();
				});
			} else {
				timeoutId = setTimeout(() => {
					timeoutId = null;
					void tick();
				}, intervalMs);
			}
		};

		const wakeNow = () => {
			if (!running) return;
			consecutiveIdleFrames = 0;
			if (tickInFlight) {
				wakeQueued = true;
				return;
			}
			cancelPending();
			if (wakeMicrotaskQueued) return;
			wakeMicrotaskQueued = true;
			queueMicrotask(() => {
				wakeMicrotaskQueued = false;
				if (running && !tickInFlight) {
					void tick();
				}
			});
		};

		const yieldChannel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
		if (yieldChannel) {
			yieldChannel.port1.onmessage = () => {
				if (running && !tickInFlight) void tick();
			};
		}
		const yieldThenTick = () => {
			if (yieldChannel) {
				yieldChannel.port2.postMessage(null);
				return;
			}
			timeoutId = setTimeout(() => {
				timeoutId = null;
				if (running && !tickInFlight) void tick();
			}, 0);
		};

		const onHostBlur = () => {
			if (running) this.clearKeyState(true);
		};
		const onVisibilityChange = () => {
			if (running && typeof document !== 'undefined' && document.hidden) {
				this.clearKeyState(true);
			}
		};
		if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
			window.addEventListener('blur', onHostBlur);
		}
		if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
			document.addEventListener('visibilitychange', onVisibilityChange);
		}

		const cleanup = (stopAudio: boolean) => {
			running = false;
			wakeQueued = false;
			wakeMicrotaskQueued = false;
			cancelPending();
			if (yieldChannel) {
				yieldChannel.port1.onmessage = null;
				yieldChannel.port1.close();
				yieldChannel.port2.close();
			}
			if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
				window.removeEventListener('blur', onHostBlur);
			}
			if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
				document.removeEventListener('visibilitychange', onVisibilityChange);
			}
			if (this.activeStepLoopWake === wakeNow) {
				this.activeStepLoopWake = null;
			}
			if (this.activeStepLoopStop === stopLoop) {
				this.activeStepLoopStop = null;
			}
			this.win32.clearKeyState(false);
			if (stopAudio) {
				this.win32.audio.stopAll();
			}
		};

		const stopLoop = () => {
			cleanup(true);
		};

		const tick = async () => {
			if (!running || tickInFlight || activeGuestKernels.has(this)) {
				if (running && activeGuestKernels.has(this)) wakeQueued = true;
				return;
			}
			tickInFlight = true;
			wakeQueued = false;
			try {
				if (this.win32.webview2.hasPendingComCallbacks() && this.win32.callbackDepth === 0) {
					await this.win32.webview2.drainPendingComCallbacks((fnAddr, args) =>
						this.invokeGuestStdcall(fnAddr, args),
					);
				}
				const bootPhase = getBootBudgetPhase();
				const resizeSettling = bootPhase === 'steady' && isResizeSettling();
				const frameMaxPerFrame =
					bootPhase !== 'steady' && bootMaxPerFrame !== undefined ? Math.max(maxPerFrame, bootMaxPerFrame) : maxPerFrame;
				const frameMaxWallMs =
					bootPhase === 'cold' && bootMaxWallMs !== undefined
						? Math.max(maxWallMs, bootMaxWallMs)
						: bootPhase === 'splash' && bootMaxWallMs !== undefined
							? Math.max(maxWallMs, Math.min(bootMaxWallMs, INTERACTIVE_SPLASH_MAX_WALL_MS))
							: resizeSettling
								? Math.max(maxWallMs, 50)
								: maxWallMs;
				const frame = await this.runFrame(frameMaxPerFrame, frameMaxWallMs);
				totalSteps += frame.steps;
				frameCount++;
				const nowMs = performance.now();
				if (nowMs - lastTelemetryMs >= 1000) {
					const dtSec = (nowMs - lastTelemetryMs) / 1000;
					currentMips = dtSec > 0 ? ((frame.instructions - lastTelemetryInsns) / 1e6) / dtSec : 0;
					lastTelemetryMs = nowMs;
					lastTelemetryInsns = frame.instructions;
				}
				const g = globalThis as { __vibeWin32Debug?: Record<string, unknown> };
				g.__vibeWin32Debug = {
					frame: frameCount,
					totalInsns: frame.instructions,
					mips: Number(currentMips.toFixed(2)),
					bootPhase,
					frameMaxWallMs,
					waitingForMessage: this.win32.waitingForMessage,
					jsJitEnabled: this.cpu.jitEnabled,
					jsJitPending: this.cpu.jit.pendingCompiles,
					wasmJitActive: this.jit !== null,
					wasmJitPending: this.jit?.pendingCompiles ?? 0,
					windows: this.win32
						.getAllWindows()
						.filter((w) => w.visible && w.parentHwnd === 0)
						.map((w) => ({ hwnd: w.hwnd, title: w.text, cls: w.className, w: w.width, h: w.height })),
				};
				if (this.win32.waitingForMessage && frame.dirtyWindows.length === 0) {
					consecutiveIdleFrames = Math.min(consecutiveIdleFrames + 1, 100);
				} else {
					consecutiveIdleFrames = 0;
				}
				if (!running) return;
				if (options.onFrame) options.onFrame(frame);
				if (frame.exited || frame.halted) {
					cleanup(true);
					if (options.onExit && this.loadedImage) {
						options.onExit(this.buildRunResult(totalSteps));
					}
					return;
				}
				if (wakeQueued) {
					// a macrotask, not a microtask: chained microtask ticks gave the page no
					// chance to paint, so a guest that kept waking itself froze every other
					// window's chrome until it went idle
					wakeQueued = false;
					yieldThenTick();
				} else {
					scheduleNext();
				}
			} catch (err) {
				cleanup(true);
				if (options.onError) {
					options.onError(err);
				}
			} finally {
				tickInFlight = false;
			}
		};

		this.activeStepLoopStop?.();
		this.activeStepLoopWake = wakeNow;
		this.activeStepLoopStop = stopLoop;
		scheduleNext();

		return {
			stop: stopLoop,
			isRunning: () => running,
		};
	}

	private buildRunResult(steps: number): X86HleRunResult {
		if (!this.loadedImage) {
			throw new Error('No PE32 image loaded into X86HleKernel');
		}
		return {
			exitCode: this.win32.exitCode,
			exited: this.win32.exited,
			stdout: this.win32.stdout,
			stderr: this.win32.stderr,
			steps,
			instructions: this.x64Cpu ? this.x64Cpu.instructionCount : this.cpu.instructionCount,
			jitStats: this.jit
				? this.jit.getStats()
				: { compiledBlocks: 0, jitExecutions: 0, jitInstructionsExecuted: 0 },
			loadedImage: this.loadedImage,
			windowTree: this.win32.getWindowTreeSnapshot(),
			messageBoxes: [...this.win32.messageBoxes],
		};
	}

	private invokeGuestStdcallSync(entryAddr: number, args: number[], maxInstructions = 8192): number {
		if (this.x64Cpu) {
			const x64 = this.x64Cpu;
			const cpuProxy = x64 as unknown as X86Cpu;
			this.win32.callbackDepth++;
			try {
				return x64.callGuestX64Sync(
					entryAddr,
					args,
					(thunkAddr) => this.win32.tryDispatchSync(cpuProxy, thunkAddr),
					maxInstructions,
				);
			} catch (err) {
				this.handleGuestExecutionError(err);
				return 0;
			} finally {
				this.win32.callbackDepth--;
			}
		}
		const savedCtx = this.captureCpuContext();
		this.win32.callbackDepth++;
		for (let i = args.length - 1; i >= 0; i--) {
			this.cpu.push32(args[i]);
		}
		this.cpu.push32(WNDPROC_RETURN_SENTINEL);
		this.cpu.eip = entryAddr >>> 0;
		let guard = 0;
		let retVal = 0;
		try {
			while (!this.cpu.halted && !this.win32.exited && this.cpu.eip !== WNDPROC_RETURN_SENTINEL && guard < maxInstructions) {
				if (this.mem.isHleThunk(this.cpu.eip)) {
					guard++;
					if (!this.win32.tryDispatchSync(this.cpu, this.cpu.eip)) {
						break;
					}
					continue;
				}
				guard++;
				const res = this.cpu.step();
				if (res.kind === 'hle') {
					if (!this.win32.tryDispatchSync(this.cpu, res.thunkAddr)) {
						break;
					}
				} else if (res.kind === 'halted' || res.kind === 'int3') {
					break;
				}
			}
			retVal = this.cpu.regs[0] >>> 0;
		} catch (err) {
			this.handleGuestExecutionError(err);
		} finally {
			this.win32.callbackDepth--;
			this.restoreCpuContext(savedCtx);
		}
		return retVal;
	}

	private async invokeGuestStdcall(entryAddr: number, args: number[]): Promise<number> {
		if (this.x64Cpu) {
			const x64 = this.x64Cpu;
			const cpuProxy = x64 as unknown as X86Cpu;
			this.win32.callbackDepth++;
			try {
				return await x64.callGuestX64Async(
					entryAddr,
					args,
					async (thunkAddr) => {
						if (this.win32.tryDispatchSync(cpuProxy, thunkAddr)) return;
						const pending: Promise<void> | void = this.win32.dispatch(cpuProxy, thunkAddr);
						if (pending !== undefined) await pending;
					},
					10_000_000,
				);
			} finally {
				this.win32.callbackDepth--;
			}
		}
		const savedCtx = this.captureCpuContext();
		this.win32.callbackDepth++;
		// Push arguments right-to-left (stdcall) and then sentinel return address
		for (let i = args.length - 1; i >= 0; i--) {
			this.cpu.push32(args[i]);
		}
		this.cpu.push32(WNDPROC_RETURN_SENTINEL);
		this.cpu.eip = entryAddr >>> 0;

		const maxGuard = 10_000_000;
		// Never abort a nested synchronous WndProc/WM_CREATE callback mid-function when
		// a cross-process IPC wait pushes wall time past activeCoopDeadlineMs.
		const coopDeadline = Number.POSITIVE_INFINITY;
		const onSyncHle = this.getSyncHleHook();
		let guard = 0;
		let retVal = 0;
		try {
			while (!this.cpu.halted && !this.win32.exited && this.cpu.eip !== WNDPROC_RETURN_SENTINEL && guard < maxGuard) {
				if (this.mem.isHleThunk(this.cpu.eip)) {
					guard++;
					if (!this.win32.tryDispatchSync(this.cpu, this.cpu.eip)) {
						const pending: Promise<void> | void = this.win32.dispatch(this.cpu, this.cpu.eip);
						if (pending !== undefined) await pending;
					}
					if ((guard & 0x3f) === 0 && performance.now() >= coopDeadline) {
						break;
					}
					continue;
				}
				if (this.jit) {
					const burst = this.jit.tryExecuteBurst(
						this.cpu,
						Math.min(maxGuard - guard, 25_000),
						WNDPROC_RETURN_SENTINEL,
						onSyncHle,
					);
					if (burst > 0) {
						guard += burst;
						if (performance.now() >= coopDeadline) break;
						continue;
					}
				}
				if (this.cpu.jitEnabled) {
					this.recordEipTrace(this.cpu.eip);
					this.checkWildJumpBeforeStep();
					const burst = this.cpu.stepBurst(Math.min(maxGuard - guard, 25_000), onSyncHle);
					if (burst > 0) {
						this.recordEipTrace(this.cpu.eip);
						guard += burst;
						if (performance.now() >= coopDeadline) break;
						continue;
					}
				}
				this.recordEipTrace(this.cpu.eip);
				this.checkWildJumpBeforeStep();
				guard++;
				const res = this.cpu.step();
				if (res.kind === 'hle') {
					if (!this.win32.tryDispatchSync(this.cpu, res.thunkAddr)) {
						const pending: Promise<void> | void = this.win32.dispatch(this.cpu, res.thunkAddr);
						if (pending !== undefined) await pending;
					}
				} else if (res.kind === 'int3' || res.kind === 'halted') {
					break;
				}
			}
			retVal = this.cpu.eax;
		} catch (err) {
			this.handleGuestExecutionError(err);
		} finally {
			this.win32.callbackDepth--;
			// Restore full CPU context so host-initiated callbacks between frames
			// never clobber caller-saved registers, EFLAGS, ESP, XMM, MMX, or x87 state.
			this.restoreCpuContext(savedCtx);
		}

		return retVal;
	}

	private captureX64CpuContext(x64: X64HleCpu) {
		return {
			regs: new BigUint64Array(x64.regs),
			rip: x64.rip,
			rflags: x64.rflags,
			gsBase: x64.gsBase,
			fsBase: x64.fsBase,
			xmm: new Uint8Array(x64.xmm),
			mxcsr: x64.engine.mxcsr ?? 0x1f80,
		};
	}

	private restoreX64CpuContext(
		x64: X64HleCpu,
		ctx: {
			regs: BigUint64Array;
			rip: bigint;
			rflags: bigint;
			gsBase: bigint;
			fsBase: number;
			xmm: Uint8Array;
			mxcsr: number;
		},
	): void {
		x64.regs.set(ctx.regs);
		x64.rip = ctx.rip;
		x64.rflags = ctx.rflags;
		x64.gsBase = ctx.gsBase;
		x64.fsBase = ctx.fsBase;
		x64.xmm.set(ctx.xmm);
		x64.engine.mxcsr = ctx.mxcsr;
	}

	private ensureWorkerTeb64(thread: ManagedThread): void {
		const tebAddr = thread.tebAddr >>> 0;
		if (tebAddr === 0 || !this.mem.isMapped(tebAddr, 0x70)) return;
		const selfPtr = Number(this.mem.readU64(tebAddr + 0x30) & 0xffff_ffffn) >>> 0;
		if (selfPtr === tebAddr) return;
		this.mem.writeU64(tebAddr + 0x00, 0xffff_ffff_ffff_ffffn); // ExceptionList
		this.mem.writeU64(tebAddr + 0x08, BigInt(thread.stackBase >>> 0)); // StackBase
		this.mem.writeU64(tebAddr + 0x10, BigInt(thread.stackLimit >>> 0)); // StackLimit
		this.mem.writeU64(tebAddr + 0x30, BigInt(tebAddr)); // Self pointer (GS:[0x30])
		this.mem.writeU64(tebAddr + 0x40, BigInt(this.threads.pid >>> 0)); // ClientId.UniqueProcess
		this.mem.writeU64(tebAddr + 0x48, BigInt(thread.tid >>> 0)); // ClientId.UniqueThread
		this.mem.writeU64(tebAddr + 0x60, BigInt(PEB_ADDR >>> 0)); // ProcessEnvironmentBlock (GS:[0x60])
		this.mem.writeU32(tebAddr + 0x68, thread.lastError >>> 0); // LastErrorValue
	}

	private async runGuestThreadCooperativeX64(
		x64: X64HleCpu,
		thread: ManagedThread,
		stopWhen?: () => boolean,
	): Promise<number> {
		if (this.coopExecInProgress) {
			return 259 /* STILL_ACTIVE */;
		}
		this.coopExecInProgress = true;
		const savedCtx = this.captureX64CpuContext(x64);
		const savedHalted = x64.halted;
		const savedWaitingForMessage = this.win32.waitingForMessage;
		const savedWaitHandleCount = this.win32.waitHandleCount;
		const savedSleepUntilMs = this.win32.sleepUntilMs;
		const sentinel64 = x64.getCallbackReturnSentinel();
		const cpuProxy = x64 as unknown as X86Cpu;

		try {
			const existing = this.x64CoopContexts.get(thread.tid);
			if (existing) {
				this.restoreX64CpuContext(x64, existing);
				x64.halted = false;
				this.x64CoopContexts.delete(thread.tid);
			} else if (thread.contextInitialized) {
				const msg = `[x86hle] Cooperative x64 thread tid=0x${thread.tid.toString(16)} (start=0x${thread.startAddr.toString(16)}) lost savedContext after initialization; terminating with STATUS_UNSUCCESSFUL\n`;
				this.callbacks.onStderr?.(msg);
				console.error(msg.trimEnd());
				const exitCode = 0xc000_0001;
				this.threads.exitThread(thread.tid, exitCode);
				return exitCode;
			} else {
				const invalidEntry = this.validateCooperativeEntryAddress(thread.startAddr);
				if (invalidEntry !== null) {
					const msg = `[x86hle] Refusing to start cooperative x64 worker tid=0x${thread.tid.toString(16)}: ${invalidEntry}\n`;
					this.callbacks.onStderr?.(msg);
					console.error(msg.trimEnd());
					const exitCode = 0xc000_0005;
					this.threads.exitThread(thread.tid, exitCode);
					return exitCode;
				}
				this.ensureWorkerTeb64(thread);
				this.initializeThreadStaticTls(thread.tebAddr);
				x64.regs.fill(0n);
				x64.xmm.fill(0);
				x64.engine.mxcsr = 0x1f80;
				x64.rflags = 0x202n;
				x64.gsBase = BigInt(thread.tebAddr >>> 0);
				x64.fsBase = thread.tebAddr >>> 0;
				x64.halted = false;
				thread.contextInitialized = true;

				// Windows x64 ThreadProc ABI: DWORD WINAPI ThreadProc(LPVOID lpParameter)
				// RCX = lpParameter, 16-byte-aligned RSP with 32-byte shadow space,
				// and 8-byte return sentinel pushed so RSP % 16 === 8 on entry.
				const alignedSp = ((thread.stackBase - 0x20) & ~0xf) >>> 0;
				const entrySp = (alignedSp - 8) >>> 0;
				this.mem.writeU64(entrySp, sentinel64);
				x64.rsp = BigInt(entrySp);
				x64.rcx = BigInt(thread.param >>> 0);
				x64.rip = BigInt(thread.startAddr >>> 0);
			}

			this.win32.callbackDepth++;
			const prevInThread = this.win32.inCooperativeThread;
			const prevYield = this.win32.yieldCooperativeThread;
			this.win32.inCooperativeThread = true;
			this.win32.yieldCooperativeThread = false;
			this.win32.waitingForMessage = false;
			const gCoop = globalThis as { __vibeNoCoopPreempt?: boolean };
			const noCoopPreempt = Boolean(gCoop.__vibeNoCoopPreempt);
			const maxGuard = noCoopPreempt ? Number.POSITIVE_INFINITY : this.activeCoopMaxGuard;
			const coopDeadline = noCoopPreempt ? Number.POSITIVE_INFINITY : this.activeCoopDeadlineMs;
			const burstCap = Number.isFinite(coopDeadline) ? 25_000 : 100_000;
			let guard = 0;
			let yielded = false;
			let retVal = 259 /* STILL_ACTIVE */;
			let workerAborted = false;

			try {
				while (
					!x64.halted &&
					!thread.terminated &&
					!this.win32.exited &&
					!this.win32.waitingForMessage &&
					!this.win32.yieldCooperativeThread &&
					!(stopWhen !== undefined && stopWhen()) &&
					x64.rip !== sentinel64 &&
					guard < maxGuard
				) {
					const curRip = x64.eip;
					if (this.mem.isHleThunk(curRip)) {
						guard++;
						if (!this.win32.tryDispatchSync(cpuProxy, curRip)) {
							const pending: Promise<void> | void = this.win32.dispatch(cpuProxy, curRip);
							if (pending !== undefined) await pending;
						}
						if ((guard & 0x3f) === 0 && performance.now() >= coopDeadline) {
							break;
						}
						continue;
					}
					if (x64.jitEnabled) {
						const burst = x64.runBurst(Math.min(maxGuard - guard, burstCap));
						if (burst > 0) {
							guard += burst;
							if (performance.now() >= coopDeadline) break;
							continue;
						}
					}
					if (performance.now() >= coopDeadline) break;
					guard++;
					let res;
					try {
						res = x64.step();
					} catch (err) {
						if (err instanceof X64Fault) {
							const faultRip = Number(x64.rip & 0xffff_ffffn) >>> 0;
							const status = classifyX64FaultStatus(this.mem, err.vector, err.errorCode, faultRip);
							const isPf = err.vector === 14 && err.cr2 !== undefined;
							const info0 = isPf
								? ((err.errorCode ?? 0) & 0x10 ? 8n : (err.errorCode ?? 0) & 0x02 ? 1n : 0n)
								: (err.cr2 ?? 0n);
							const info1 = isPf ? (err.cr2 ?? 0n) : 0n;
							if (await this.win32.dispatchException64(x64, status, faultRip, info0, err.cr2 !== undefined ? 2 : 1, info1)) {
								continue;
							}
							const msg = `[x86hle] Cooperative x64 worker tid=0x${thread.tid.toString(16)} terminated on unhandled fault (0x${status.toString(16)}) at rip=0x${faultRip.toString(16)} cr2=0x${(err.cr2 ?? 0n).toString(16)}\n`;
							this.callbacks.onStderr?.(msg);
							console.error(msg.trimEnd());
							this.x64CoopContexts.delete(thread.tid);
							this.threads.exitThread(thread.tid, status);
							retVal = status;
							workerAborted = true;
							break;
						}
						throw err;
					}
					if (res.kind === 'hle') {
						if (!this.win32.tryDispatchSync(cpuProxy, res.thunkAddr)) {
							const pending: Promise<void> | void = this.win32.dispatch(cpuProxy, res.thunkAddr);
							if (pending !== undefined) await pending;
						}
					} else if (res.kind === 'int3') {
						if (await this.win32.dispatchBreakpointException64(x64, res.eip)) continue;
						x64.halted = true;
						break;
					} else if (res.kind === 'halted') {
						break;
					}
				}

				if (!workerAborted) {
					if (
						!thread.terminated &&
						!this.win32.exited &&
						!x64.halted &&
						x64.rip !== sentinel64
					) {
						this.x64CoopContexts.set(thread.tid, this.captureX64CpuContext(x64));
						yielded = true;
					} else if (!thread.terminated && (x64.rip === sentinel64 || x64.halted)) {
						this.x64CoopContexts.delete(thread.tid);
						if ((x64.eax >>> 0) === 259 /* STILL_ACTIVE */) {
							this.threads.exitThread(thread.tid, 259);
						}
					}
					retVal = yielded
						? 259 /* STILL_ACTIVE */
						: thread.terminated
							? thread.exitCode
							: (x64.eax >>> 0);
				}
			} finally {
				this.win32.inCooperativeThread = prevInThread;
				this.win32.yieldCooperativeThread = prevYield;
				this.win32.waitingForMessage = savedWaitingForMessage;
				this.win32.waitHandleCount = savedWaitHandleCount;
				this.win32.sleepUntilMs = savedSleepUntilMs;
				this.win32.callbackDepth--;
			}
			return retVal;
		} finally {
			this.restoreX64CpuContext(x64, savedCtx);
			x64.halted = savedHalted || this.win32.exited;
			this.coopExecInProgress = false;
		}
	}

	private async runGuestThreadCooperative(
		thread: ManagedThread,
		stopWhen?: () => boolean,
	): Promise<number> {
		if (this.x64Cpu) {
			return this.runGuestThreadCooperativeX64(this.x64Cpu, thread, stopWhen);
		}
		if (this.coopExecInProgress) {
			return 259 /* STILL_ACTIVE */;
		}
		this.coopExecInProgress = true;
		const savedCtx = this.captureCpuContext();
		const savedHalted = this.cpu.halted;
		const savedWaitingForMessage = this.win32.waitingForMessage;
		const savedWaitHandleCount = this.win32.waitHandleCount;
		const savedSleepUntilMs = this.win32.sleepUntilMs;

		try {
		const suspended = this.suspendedGuiThreads.get(thread.tid);
		if (suspended) {
			if (
				!stopWhen &&
				suspended.msgOnlyWait &&
				thread.tid !== this.threads.mainTid &&
				!this.win32.hasWakeableMessageForThread(thread.tid)
			) {
				// Avoid waking Qt worker dispatchers parked in MsgWaitForMultipleObjectsEx(0, NULL, INFINITE)
				// when no message, timer, or paint event is pending for that thread.
				return 259 /* STILL_ACTIVE */;
			}
			const invalidReason = this.validateCooperativeResumeContext(thread, suspended.ctx);
			if (invalidReason !== null) {
				const msg = `[x86hle] Refusing to resume suspended worker tid=0x${thread.tid.toString(16)}: ${invalidReason}\n`;
				this.callbacks.onStderr?.(msg);
				console.error(msg.trimEnd());
				this.suspendedGuiThreads.delete(thread.tid);
				this.syncHasSuspendedGuiThread();
				thread.savedContext = undefined;
				const exitCode = 0xc000_0005; // STATUS_ACCESS_VIOLATION
				this.threads.exitThread(thread.tid, exitCode);
				this.restoreCpuContext(savedCtx);
				this.cpu.halted = savedHalted || this.win32.exited;
				return exitCode;
			}
			this.restoreCpuContext(suspended.ctx);
			this.cpu.halted = false;
			this.suspendedGuiThreads.delete(thread.tid);
			this.syncHasSuspendedGuiThread();
			thread.savedContext = undefined;
		} else if (thread.savedContext) {
			const invalidReason = this.validateCooperativeResumeContext(thread, thread.savedContext);
			if (invalidReason !== null) {
				const msg = `[x86hle] Refusing to resume cooperative worker tid=0x${thread.tid.toString(16)}: ${invalidReason}\n`;
				this.callbacks.onStderr?.(msg);
				console.error(msg.trimEnd());
				thread.savedContext = undefined;
				const exitCode = 0xc000_0005; // STATUS_ACCESS_VIOLATION
				this.threads.exitThread(thread.tid, exitCode);
				this.restoreCpuContext(savedCtx);
				this.cpu.halted = savedHalted || this.win32.exited;
				return exitCode;
			}
			this.restoreCpuContext(thread.savedContext);
			this.cpu.halted = false;
			thread.savedContext = undefined;
		} else if (thread.contextInitialized) {
			// A thread should never reach this branch because every non-terminal yield
			// stores a restorable copy on thread.savedContext. If external state corruption
			// or an older broken snapshot drops savedContext, do not return STILL_ACTIVE
			// forever: report the lost context and terminate the thread so waiters unblock.
			const msg = `[x86hle] Cooperative thread tid=0x${thread.tid.toString(16)} (start=0x${thread.startAddr.toString(16)}) lost savedContext after initialization; terminating with STATUS_UNSUCCESSFUL\n`;
			this.callbacks.onStderr?.(msg);
			console.error(msg.trimEnd());
			const exitCode = 0xc000_0001; // STATUS_UNSUCCESSFUL
			this.threads.exitThread(thread.tid, exitCode);
			this.restoreCpuContext(savedCtx);
			this.cpu.halted = savedHalted || this.win32.exited;
			return exitCode;
		} else {
			const invalidEntry = this.validateCooperativeEntryAddress(thread.startAddr);
			if (invalidEntry !== null) {
				const msg = `[x86hle] Refusing to start cooperative worker tid=0x${thread.tid.toString(16)}: ${invalidEntry}\n`;
				this.callbacks.onStderr?.(msg);
				console.error(msg.trimEnd());
				const exitCode = 0xc000_0005; // STATUS_ACCESS_VIOLATION
				this.threads.exitThread(thread.tid, exitCode);
				this.restoreCpuContext(savedCtx);
				this.cpu.halted = savedHalted || this.win32.exited;
				return exitCode;
			}
			this.initializeThreadStaticTls(thread.tebAddr);
			this.cpu.regs.fill(0);
			this.resetCpuFpuSseState();
			this.cpu.esp = thread.stackBase;
			this.cpu.fsBase = thread.tebAddr;
			this.cpu.halted = false;
			thread.contextInitialized = true;

			// Win32 ThreadProc is stdcall: DWORD WINAPI ThreadProc(LPVOID lpParameter)
			this.cpu.push32(thread.param);
			this.cpu.push32(WNDPROC_RETURN_SENTINEL);
			this.cpu.eip = thread.startAddr;
		}

		this.win32.callbackDepth++;
		const prevInThread = this.win32.inCooperativeThread;
		const prevYield = this.win32.yieldCooperativeThread;
		this.win32.inCooperativeThread = true;
		this.win32.yieldCooperativeThread = false;
		this.win32.waitingForMessage = false;
		const gCoop = globalThis as {
			__vibeLegacyCoopPreemption?: boolean;
			__vibeNoCoopPreempt?: boolean;
		};
		// __vibeLegacyCoopPreemption is kept as a no-op alias since the pre-Commit-T
		// 2,000,000-insn guard with no wall-clock preemption is now the default.
		void gCoop.__vibeLegacyCoopPreemption;
		const noCoopPreempt = Boolean(gCoop.__vibeNoCoopPreempt);
		const maxGuard = noCoopPreempt ? Number.POSITIVE_INFINITY : this.activeCoopMaxGuard;
		const coopDeadline = noCoopPreempt ? Number.POSITIVE_INFINITY : this.activeCoopDeadlineMs;
		const burstCap = Number.isFinite(coopDeadline) ? 25_000 : 100_000;
		const onSyncHle = this.getSyncHleHook(
			() =>
				thread.terminated ||
				this.win32.yieldCooperativeThread ||
				(stopWhen !== undefined && stopWhen()),
		);
		let guard = 0;
		let yielded = false;
		let retVal = 259 /* STILL_ACTIVE */;
		try {
			let sehRecoveries = 0;
			let workerAborted = false;
			while (!workerAborted) {
				try {
					while (
						!this.cpu.halted &&
						!thread.terminated &&
						!this.win32.exited &&
						!this.win32.waitingForMessage &&
						!this.win32.yieldCooperativeThread &&
						!(stopWhen !== undefined && stopWhen()) &&
						this.cpu.eip !== WNDPROC_RETURN_SENTINEL &&
						guard < maxGuard
					) {
						if (this.mem.isHleThunk(this.cpu.eip)) {
							guard++;
							if (!this.win32.tryDispatchSync(this.cpu, this.cpu.eip)) {
								const pending: Promise<void> | void = this.win32.dispatch(this.cpu, this.cpu.eip);
								if (pending !== undefined) await pending;
							}
							if ((guard & 0x3f) === 0 && performance.now() >= coopDeadline) {
								break;
							}
							continue;
						}
						if (this.jit) {
							const burst = this.jit.tryExecuteBurst(
								this.cpu,
								Math.min(maxGuard - guard, burstCap),
								WNDPROC_RETURN_SENTINEL,
								onSyncHle,
							);
							if (burst > 0) {
								guard += burst;
								if (performance.now() >= coopDeadline) break;
								continue;
							}
						}
						if (this.cpu.jitEnabled) {
							this.recordEipTrace(this.cpu.eip);
							this.checkWildJumpBeforeStep();
							const burst = this.cpu.stepBurst(Math.min(maxGuard - guard, burstCap), onSyncHle);
							if (burst > 0) {
								this.recordEipTrace(this.cpu.eip);
								guard += burst;
								if (performance.now() >= coopDeadline) break;
								continue;
							}
						}
						if (performance.now() >= coopDeadline) break;
						this.recordEipTrace(this.cpu.eip);
						this.checkWildJumpBeforeStep();
						guard++;
						const res = this.cpu.step();
						if (res.kind === 'hle') {
							if (!this.win32.tryDispatchSync(this.cpu, res.thunkAddr)) {
								const pending: Promise<void> | void = this.win32.dispatch(this.cpu, res.thunkAddr);
								if (pending !== undefined) await pending;
							}
						} else if (res.kind === 'int3' || res.kind === 'halted') {
							break;
						}
					}
					break;
				} catch (err) {
					if (err instanceof GuestMemoryError) {
						if (sehRecoveries < 4 && (await this.tryDeliverGuestAccessViolationSeh(err, thread))) {
							sehRecoveries++;
							continue;
						}
						this.emitWildJumpTrace(`GuestMemoryError(${err.message})`, this.cpu.eip, true);
						const faultEip = this.cpu.eip >>> 0;
						let faultMod = 'none';
						for (const mod of this.moduleLoader.modulesByHandle.values()) {
							if (faultEip >= mod.loadBase && faultEip < mod.loadBase + mod.sizeOfImage) {
								faultMod = `${mod.name}+0x${(faultEip - mod.loadBase).toString(16)}`;
								break;
							}
						}
						let codeHex = '';
						const dumpStart = (faultEip - 16) >>> 0;
						for (let i = 0; i < 32; i++) {
							if (!this.mem.isMapped((dumpStart + i) >>> 0, 1)) break;
							codeHex += this.mem.readU8((dumpStart + i) >>> 0).toString(16).padStart(2, '0');
						}
						const msg = `[x86hle] Cooperative worker tid=0x${thread.tid.toString(16)} terminated on unhandled access violation (0xc0000005) at eip=0x${faultEip.toString(16)} (${faultMod}) addr=0x${(err.addr >>> 0).toString(16)} code[-16..+16]=${codeHex}\n`;
						this.callbacks.onStderr?.(msg);
						console.error(msg.trimEnd());
						thread.savedContext = undefined;
						this.suspendedGuiThreads.delete(thread.tid);
						this.syncHasSuspendedGuiThread();
						this.threads.exitThread(thread.tid, 0xc000_0005);
						retVal = 0xc000_0005;
						workerAborted = true;
						break;
					}
					this.handleGuestExecutionError(err);
				}
			}
			if (!workerAborted) {
				if (this.win32.waitingForMessage && !thread.terminated && !this.win32.exited) {
					const parkedCtx = this.captureCpuContext();
					const msgOnlyWait = this.win32.waitHandleCount === 0 && this.win32.sleepUntilMs === 0;
					this.win32.waitHandleCount = 0;
					this.win32.sleepUntilMs = 0;
					this.suspendedGuiThreads.set(thread.tid, {
						thread,
						ctx: parkedCtx,
						waitingForMessage: true,
						msgOnlyWait,
					});
					// Keep a restorable copy on the thread itself so thread.savedContext is
					// never undefined while thread.contextInitialized is true.
					thread.savedContext = parkedCtx;
					this.syncHasSuspendedGuiThread();
					yielded = true;
				} else if (
					!thread.terminated &&
					!this.win32.exited &&
					!this.cpu.halted &&
					this.cpu.eip !== WNDPROC_RETURN_SENTINEL
				) {
					// Save cooperative thread state so it can resume from here on the next slice
					// (whether yielded by stopWhen, a blocking WaitForSingleObject, or quantum limit).
					thread.savedContext = this.captureCpuContext();
					yielded = true;
				} else if (!thread.terminated && (this.cpu.eip === WNDPROC_RETURN_SENTINEL || this.cpu.halted)) {
					thread.savedContext = undefined;
					if ((this.cpu.eax >>> 0) === 259 /* STILL_ACTIVE */) {
						this.threads.exitThread(thread.tid, 259);
					}
				}
				retVal =
					yielded || this.suspendedGuiThreads.has(thread.tid)
						? 259 /* STILL_ACTIVE */
						: thread.terminated
							? thread.exitCode
							: (this.cpu.eax >>> 0);
			}
		} finally {
			this.win32.inCooperativeThread = prevInThread;
			this.win32.yieldCooperativeThread = prevYield;
			this.win32.waitingForMessage = savedWaitingForMessage;
			this.win32.waitHandleCount = savedWaitHandleCount;
			this.win32.sleepUntilMs = savedSleepUntilMs;
			this.win32.callbackDepth--;
			// Always restore the caller's CPU context (even on worker throw) so a
			// crashing cooperative worker never leaks its stack/EIP onto the main thread.
			this.restoreCpuContext(savedCtx);
			this.cpu.halted = savedHalted || this.win32.exited;
		}

		return retVal;
		} finally {
			this.coopExecInProgress = false;
		}
	}

	private async pumpRunnableCooperativeThreads(
		interactiveBounded: boolean,
		mainBusy = false,
		deadline = Number.POSITIVE_INFINITY,
	): Promise<void> {
		this.threads.getTimerHooks()?.poll();
		const nowMs = performance.now();
		if (nowMs >= deadline) return;
		const coopThreads = this.threads.getRunnableCooperativeThreads(
			this.threads.getCurrentTid(),
			nowMs,
		);
		if (coopThreads.length === 0) return;
		const eligible =
			this.suspendedGuiThreads.size === 0
				? coopThreads
				: coopThreads.filter((ct) => !this.suspendedGuiThreads.has(ct.tid));
		const count = eligible.length;
		if (count === 0) return;

		const prevMaxGuard = this.activeCoopMaxGuard;
		const prevDeadline = this.activeCoopDeadlineMs;
		try {
			if (!interactiveBounded || (!mainBusy && count === 1)) {
				this.activeCoopMaxGuard = 2_000_000;
				this.activeCoopDeadlineMs = Number.isFinite(deadline) ? deadline : Number.POSITIVE_INFINITY;
				for (const ct of eligible) {
					if (this.win32.exited) break;
					if (performance.now() >= deadline) break;
					ct.recentlySignaled = false;
					await this.threads.runThreadCooperative(ct);
				}
				return;
			}

			// In interactive GUI frames, strictly prevent starvation across all runnable
			// cooperative threads:
			// 1. Expired finite waits run first (round-robin) so a timed-out waiter
			//    always wakes promptly to return WAIT_TIMEOUT.
			// 2. Priority threads (recentlySignaled or owning an active WGL/EGL context)
			//    rotate via coopPriorityRoundRobinCursor and are bounded when mainBusy
			//    so 12+ signaled workers cannot starve normal or expired threads.
			// 3. Normal background workers rotate via coopRoundRobinCursor.
			const isPriorityThread = (ct: typeof eligible[number]): boolean => {
				if (ct.recentlySignaled) return true;
				if (this.win32.hasActiveWglContext(ct.tid)) return true;
				const eglOwner = this.win32.libernt?.win3d?.getEglStats?.();
				if (eglOwner && (eglOwner as { currentContextTid?: number }).currentContextTid === ct.tid) {
					return true;
				}
				return false;
			};
			const expiredThreads: typeof eligible = [];
			const priorityThreads: typeof eligible = [];
			const normalThreads: typeof eligible = [];
			for (const ct of eligible) {
				if (this.threads.isCooperativeWaitExpired(ct, nowMs)) expiredThreads.push(ct);
				else if (isPriorityThread(ct)) priorityThreads.push(ct);
				else normalThreads.push(ct);
			}
			const pumpStartMs = performance.now();
			const remainingBudgetMs = Number.isFinite(deadline)
				? Math.max(0, deadline - pumpStartMs)
				: Number.POSITIVE_INFINITY;
			const frameCoopWallBudgetMs = Math.min(mainBusy ? 6 : 16, remainingBudgetMs);
			if (expiredThreads.length > 0 && !this.win32.exited) {
				const startIdx = this.coopExpiredRoundRobinCursor % expiredThreads.length;
				const maxExpired = mainBusy ? Math.min(2, expiredThreads.length) : expiredThreads.length;
				const perThreadMaxGuard = mainBusy ? 40_000 : 200_000;
				const perThreadWallMs = mainBusy ? 2 : 6;
				let ran = 0;
				for (let i = 0; i < maxExpired; i++) {
					if (this.win32.exited) break;
					if (performance.now() >= deadline) break;
					if (ran > 0 && performance.now() - pumpStartMs >= frameCoopWallBudgetMs) break;
					const ct = expiredThreads[(startIdx + i) % expiredThreads.length];
					ct.recentlySignaled = false;
					this.activeCoopMaxGuard = perThreadMaxGuard;
					this.activeCoopDeadlineMs = Math.min(performance.now() + perThreadWallMs, deadline);
					await this.threads.runThreadCooperative(ct);
					ran++;
				}
				this.coopExpiredRoundRobinCursor = (startIdx + Math.max(1, ran)) % expiredThreads.length;
			}
			if (priorityThreads.length > 0 && !this.win32.exited) {
				const startIdx = this.coopPriorityRoundRobinCursor % priorityThreads.length;
				const maxPriority = mainBusy ? Math.min(4, priorityThreads.length) : priorityThreads.length;
				const perThreadMaxGuard = mainBusy ? 150_000 : 250_000;
				const perThreadWallMs = mainBusy ? 3 : 8;
				let ran = 0;
				for (let i = 0; i < maxPriority; i++) {
					if (this.win32.exited) break;
					if (performance.now() >= deadline) break;
					if (ran > 0 && performance.now() - pumpStartMs >= frameCoopWallBudgetMs) break;
					const ct = priorityThreads[(startIdx + i) % priorityThreads.length];
					ct.recentlySignaled = false;
					this.activeCoopMaxGuard = perThreadMaxGuard;
					this.activeCoopDeadlineMs = Math.min(performance.now() + perThreadWallMs, deadline);
					await this.threads.runThreadCooperative(ct);
					ran++;
				}
				this.coopPriorityRoundRobinCursor = (startIdx + Math.max(1, ran)) % priorityThreads.length;
			}
			if (normalThreads.length > 0 && !this.win32.exited) {
				const perThreadMaxGuard = mainBusy ? 40_000 : 200_000;
				const perThreadWallMs = mainBusy ? 2 : 8;
				const startIdx = this.coopRoundRobinCursor % normalThreads.length;
				let ran = 0;
				for (let i = 0; i < normalThreads.length; i++) {
					if (this.win32.exited) break;
					if (performance.now() >= deadline) break;
					if (ran > 0 && performance.now() - pumpStartMs >= frameCoopWallBudgetMs) break;
					const ct = normalThreads[(startIdx + i) % normalThreads.length];
					ct.recentlySignaled = false;
					this.activeCoopMaxGuard = perThreadMaxGuard;
					this.activeCoopDeadlineMs = Math.min(performance.now() + perThreadWallMs, deadline);
					await this.threads.runThreadCooperative(ct);
					ran++;
					if (mainBusy) break;
				}
				this.coopRoundRobinCursor = (startIdx + Math.max(1, ran)) % normalThreads.length;
			}
		} finally {
			this.activeCoopMaxGuard = prevMaxGuard;
			this.activeCoopDeadlineMs = prevDeadline;
		}
	}

	private async pumpSuspendedGuiThread(maxInstructions: number, deadline: number): Promise<void> {
		if (this.suspendedGuiThreads.size === 0 || this.win32.exited) return;
		const entries = Array.from(this.suspendedGuiThreads.entries());
		const perThreadBudget = Math.max(1, Math.floor(maxInstructions / entries.length));

		for (const [tid, state] of entries) {
			if (this.win32.exited) break;
			if (this.suspendedGuiThreads.get(tid) !== state) continue;
			if (state.thread.running || state.thread.terminated || state.thread.suspended) {
				if (state.thread.terminated) {
					state.thread.savedContext = undefined;
					this.suspendedGuiThreads.delete(tid);
					this.syncHasSuspendedGuiThread();
				}
				continue;
			}
			if (performance.now() >= deadline) break;
			if (
				state.msgOnlyWait &&
				state.thread.tid !== this.threads.mainTid &&
				!this.win32.hasWakeableMessageForThread(tid)
			) {
				// Avoid waking Qt worker dispatchers parked in MsgWaitForMultipleObjectsEx(0, NULL, INFINITE)
				// when no message, timer, or paint event is pending for that thread.
				continue;
			}

			const invalidReason = this.validateCooperativeResumeContext(state.thread, state.ctx);
			if (invalidReason !== null) {
				const msg = `[x86hle] Refusing to pump suspended worker tid=0x${state.thread.tid.toString(16)}: ${invalidReason}\n`;
				this.callbacks.onStderr?.(msg);
				console.error(msg.trimEnd());
				state.thread.savedContext = undefined;
				this.suspendedGuiThreads.delete(tid);
				this.syncHasSuspendedGuiThread();
				this.threads.exitThread(state.thread.tid, 0xc000_0005);
				continue;
			}

			const savedCtx = this.captureCpuContext();
			const savedHalted = this.cpu.halted;
			const savedWaitingForMessage = this.win32.waitingForMessage;
			const savedWaitHandleCount = this.win32.waitHandleCount;
			const savedSleepUntilMs = this.win32.sleepUntilMs;
			const prevTid = this.threads.getCurrentTid();
			const prevInThread = this.win32.inCooperativeThread;
			const prevYield = this.win32.yieldCooperativeThread;

			state.thread.running = true;
			this.restoreCpuContext(state.ctx);
			this.threads.setCurrentTid(state.thread.tid);
			this.cpu.halted = false;
			// Clear waitingForMessage for this child thread's slice while preserving the
			// caller's waitingForMessage state (for example modal dialogs or main-thread wait).
			this.win32.waitingForMessage = false;
			this.win32.yieldCooperativeThread = false;
			this.win32.callbackDepth++;
			this.win32.inCooperativeThread = true;
			const onSyncHle = this.getSyncHleHook(
				() => state.thread.terminated || this.win32.yieldCooperativeThread,
			);
			let steps = 0;
			try {
				let sehRecoveries = 0;
				let workerAborted = false;
				while (!workerAborted) {
					try {
						while (
							!this.cpu.halted &&
							!state.thread.terminated &&
							!this.win32.exited &&
							!this.win32.waitingForMessage &&
							!this.win32.yieldCooperativeThread &&
							this.cpu.eip !== WNDPROC_RETURN_SENTINEL &&
							steps < perThreadBudget
						) {
							if ((steps & 0x1fff) === 0 && steps > 0 && performance.now() >= deadline) {
								break;
							}
							if (this.mem.isHleThunk(this.cpu.eip)) {
								steps++;
								if (!this.win32.tryDispatchSync(this.cpu, this.cpu.eip)) {
									const pending: Promise<void> | void = this.win32.dispatch(this.cpu, this.cpu.eip);
									if (pending !== undefined) await pending;
								}
								continue;
							}
							if (this.jit) {
								const burst = this.jit.tryExecuteBurst(
									this.cpu,
									Math.min(perThreadBudget - steps, 25_000),
									WNDPROC_RETURN_SENTINEL,
									onSyncHle,
								);
								if (burst > 0) {
									steps += burst;
									if (performance.now() >= deadline) {
										break;
									}
									continue;
								}
							}
							if (this.cpu.jitEnabled) {
								this.recordEipTrace(this.cpu.eip);
								this.checkWildJumpBeforeStep();
								const burst = this.cpu.stepBurst(Math.min(perThreadBudget - steps, 25_000), onSyncHle);
								if (burst > 0) {
									this.recordEipTrace(this.cpu.eip);
									steps += burst;
									if (performance.now() >= deadline) {
										break;
									}
									continue;
								}
							}
							this.recordEipTrace(this.cpu.eip);
							this.checkWildJumpBeforeStep();
							steps++;
							const res = this.cpu.step();
							if (res.kind === 'hle') {
								if (!this.win32.tryDispatchSync(this.cpu, res.thunkAddr)) {
									const pending: Promise<void> | void = this.win32.dispatch(this.cpu, res.thunkAddr);
									if (pending !== undefined) await pending;
								}
							} else if (res.kind === 'int3' || res.kind === 'halted') {
								break;
							}
						}
						break;
					} catch (err) {
						if (err instanceof GuestMemoryError) {
							if (sehRecoveries < 4 && (await this.tryDeliverGuestAccessViolationSeh(err, state.thread))) {
								sehRecoveries++;
								continue;
							}
							this.emitWildJumpTrace(`GuestMemoryError(${err.message})`, this.cpu.eip, true);
							const msg = `[x86hle] Suspended cooperative worker tid=0x${state.thread.tid.toString(16)} terminated on unhandled access violation (0xc0000005) at eip=0x${(this.cpu.eip >>> 0).toString(16)} addr=0x${(err.addr >>> 0).toString(16)}\n`;
							this.callbacks.onStderr?.(msg);
							console.error(msg.trimEnd());
							state.thread.savedContext = undefined;
							this.suspendedGuiThreads.delete(tid);
							this.syncHasSuspendedGuiThread();
							this.threads.exitThread(state.thread.tid, 0xc000_0005);
							workerAborted = true;
							break;
						}
						this.handleGuestExecutionError(err);
					}
				}

				if (!workerAborted) {
					if (this.cpu.eip === WNDPROC_RETURN_SENTINEL || state.thread.terminated || this.win32.exited) {
						if (!state.thread.terminated) {
							this.threads.exitThread(state.thread.tid, this.cpu.eax >>> 0);
						}
						state.thread.savedContext = undefined;
						this.suspendedGuiThreads.delete(tid);
						this.syncHasSuspendedGuiThread();
					} else if (this.win32.yieldCooperativeThread && !this.win32.waitingForMessage) {
						// The thread blocked on a non-message cooperative wait (e.g. WaitForSingleObject);
						// hand it back to the cooperative wait scheduler with its context saved.
						state.thread.savedContext = this.captureCpuContext();
						this.suspendedGuiThreads.delete(tid);
						this.syncHasSuspendedGuiThread();
					} else {
						const parkedCtx = this.captureCpuContext();
						state.ctx = parkedCtx;
						state.waitingForMessage = this.win32.waitingForMessage;
						if (this.win32.waitingForMessage) {
							state.msgOnlyWait = this.win32.waitHandleCount === 0 && this.win32.sleepUntilMs === 0;
							this.win32.waitHandleCount = 0;
							this.win32.sleepUntilMs = 0;
						}
						state.thread.savedContext = parkedCtx;
					}
				}
			} finally {
				this.win32.inCooperativeThread = prevInThread;
				this.win32.yieldCooperativeThread = prevYield;
				this.win32.waitingForMessage = savedWaitingForMessage;
				this.win32.waitHandleCount = savedWaitHandleCount;
				this.win32.sleepUntilMs = savedSleepUntilMs;
				this.win32.callbackDepth--;
				state.thread.running = false;
				this.threads.setCurrentTid(prevTid);
				this.restoreCpuContext(savedCtx);
				this.cpu.halted = savedHalted || this.win32.exited;
			}
		}
	}

	injectKeyEvent(hwnd: number, kind: 'down' | 'up' | 'char', keyCode: number, lParam = 0): void {
		// Keys pressed with Alt held (context code, lParam bit 29), Alt itself and F10
		// arrive as WM_SYSKEYDOWN/WM_SYSKEYUP, and Alt+character as WM_SYSCHAR; DefWindowProc
		// turns those into WM_SYSCOMMAND (Alt+F4, menu mnemonics) and FALT accelerators
		// match only the SYS messages
		const altContext = (lParam & 0x2000_0000) !== 0;
		const sys = altContext || keyCode === 0x12 /* VK_MENU */ || keyCode === 0x79 /* VK_F10 */;
		const message =
			kind === 'down'
				? sys
					? 0x0104 /* WM_SYSKEYDOWN */
					: WM_KEYDOWN
				: kind === 'up'
					? sys
						? 0x0105 /* WM_SYSKEYUP */
						: WM_KEYUP
					: altContext
						? 0x0106 /* WM_SYSCHAR */
						: WM_CHAR;
		this.win32.postMessage({
			hwnd,
			message,
			wParam: keyCode >>> 0,
			lParam: lParam >>> 0,
			time: Date.now() >>> 0,
			ptX: 0,
			ptY: 0,
		});
		this.inputPriorityUntilMs = performance.now() + 250;
		this.win32.yieldMainThread = true;
		this.activeStepLoopWake?.();
	}

	injectMouseEvent(hwnd: number, kind: X86HleMouseKind, x: number, y: number, buttons?: number, wheelDelta?: number): void {
		let message: number;
		let defaultButtons = 0;
		switch (kind) {
			case 'move':
				message = WM_MOUSEMOVE;
				break;
			case 'ldown':
				message = WM_LBUTTONDOWN;
				defaultButtons = MK_LBUTTON;
				break;
			case 'lup':
				message = WM_LBUTTONUP;
				break;
			case 'rdown':
				message = WM_RBUTTONDOWN;
				defaultButtons = MK_RBUTTON;
				break;
			case 'rup':
				message = WM_RBUTTONUP;
				break;
			case 'mdown':
				message = WM_MBUTTONDOWN;
				defaultButtons = MK_MBUTTON;
				break;
			case 'mup':
				message = WM_MBUTTONUP;
				break;
			case 'wheel':
				message = WM_MOUSEWHEEL;
				break;
		}
		const ix = Math.trunc(x);
		const iy = Math.trunc(y);
		const lParam = ((iy & 0xffff) << 16) | (ix & 0xffff);
		message = this.toDoubleClick(hwnd, message, ix, iy);
		const keyBits = (buttons !== undefined ? buttons : defaultButtons) & 0xffff;
		const wParam =
			message === WM_MOUSEWHEEL
				? ((((Math.trunc(wheelDelta ?? 0) & 0xffff) << 16) | keyBits) >>> 0)
				: keyBits >>> 0;
		this.win32.postMessage({
			hwnd,
			message,
			wParam,
			lParam: lParam >>> 0,
			time: Date.now() >>> 0,
			ptX: ix,
			ptY: iy,
		});
		this.inputPriorityUntilMs = performance.now() + 250;
		this.win32.yieldMainThread = true;
		this.activeStepLoopWake?.();
	}

	// calls an export of a guest DLL loaded in the process as stdcall; null when the module or
	// export is not loaded. The ReactOS session starts uxtheme's visual style through it.
	async callGuestExport(moduleName: string, exportName: string, args: number[]): Promise<number | null> {
		const mod = this.moduleLoader.getModule(moduleName);
		if (!mod) return null;
		const fn = this.moduleLoader.resolveExport(mod.loadBase, exportName, (dep) => this.resolveDllBytesSync(dep));
		if (!fn) return null;
		return this.enqueueCpuTask(() => this.invokeGuestStdcall(fn, args));
	}

	/**
	 * Safely invoke a guest PE32 __thiscall method on the GUI thread, serialized
	 * through enqueueCpuTask so it never interleaves with runFrame or stepLoop.
	 * Saves and restores EAX, ECX, EDX and the full CooperativeCpuContext so the
	 * caller's idle frame (for example MsgWaitForMultipleObjectsEx) stays intact.
	 */
	async invokeGuestThiscall(
		entryAddr: number,
		thisPtr: number,
		args: number[] = [],
		maxSteps = 5_000_000,
	): Promise<{
		retVal: number;
		returnedNormally: boolean;
		instructions: number;
		espDelta: number;
	}> {
		const result = await this.enqueueCpuTask(async () => {
			const savedCtx = this.captureCpuContext();
			const savedEax = this.cpu.regs[0] >>> 0;
			const savedEcx = this.cpu.regs[1] >>> 0;
			const savedEdx = this.cpu.regs[2] >>> 0;
			const savedEsp = this.cpu.regs[4] >>> 0;
			const insnsBefore = this.cpu.instructionCount;
			this.win32.callbackDepth++;
			this.cpu.regs[1] = thisPtr >>> 0;
			try {
				const retVal = await this.cpu.callGuestStdcallAsync(
					entryAddr >>> 0,
					args,
					async (thunkAddr) => {
						if (!this.win32.tryDispatchSync(this.cpu, thunkAddr)) {
							const pending: Promise<void> | void = this.win32.dispatch(this.cpu, thunkAddr);
							if (pending !== undefined) await pending;
						}
					},
					maxSteps,
				);
				const espDelta = ((this.cpu.regs[4] >>> 0) - savedEsp) | 0;
				const instructions = this.cpu.instructionCount - insnsBefore;
				return {
					retVal: retVal >>> 0,
					returnedNormally: espDelta === 0,
					instructions,
					espDelta,
				};
			} catch (err) {
				this.handleGuestExecutionError(err);
			} finally {
				this.win32.callbackDepth--;
				this.cpu.regs[0] = savedEax;
				this.cpu.regs[1] = savedEcx;
				this.cpu.regs[2] = savedEdx;
				this.restoreCpuContext(savedCtx);
			}
		});
		this.activeStepLoopWake?.();
		return result;
	}

	private lastButtonDown: { hwnd: number; message: number; x: number; y: number; time: number } | null = null;

	// user32 turns a second button press on the same CS_DBLCLKS window within the double-click
	// time (500 ms) and rectangle (SM_CXDOUBLECLK 4) into WM_xBUTTONDBLCLK; a real listview
	// opens the item under the pointer only on WM_LBUTTONDBLCLK
	private toDoubleClick(hwnd: number, message: number, x: number, y: number): number {
		if (message !== WM_LBUTTONDOWN && message !== WM_RBUTTONDOWN && message !== WM_MBUTTONDOWN) return message;
		const now = performance.now();
		const last = this.lastButtonDown;
		if (
			last &&
			last.hwnd === hwnd &&
			last.message === message &&
			now - last.time <= 500 &&
			Math.abs(last.x - x) <= 2 &&
			Math.abs(last.y - y) <= 2 &&
			(this.win32.getClassStyle(hwnd) & 0x0008) !== 0 // CS_DBLCLKS
		) {
			this.lastButtonDown = null;
			return message + 2; // WM_LBUTTONDBLCLK, WM_RBUTTONDBLCLK, WM_MBUTTONDBLCLK
		}
		this.lastButtonDown = { hwnd, message, x, y, time: now };
		return message;
	}

	injectCommand(hwnd: number, id: number, notifyCode = 0, controlHwnd = 0): void {
		const wParam = (((notifyCode & 0xffff) << 16) | (id & 0xffff)) >>> 0;
		this.win32.postMessage({
			hwnd,
			message: WM_COMMAND,
			wParam,
			lParam: controlHwnd >>> 0,
			time: Date.now() >>> 0,
			ptX: 0,
			ptY: 0,
		});
		this.activeStepLoopWake?.();
	}

	injectTimer(hwnd: number, timerId = 1, nowMs = Date.now()): void {
		this.win32.postMessage({
			hwnd,
			message: WM_TIMER,
			wParam: timerId >>> 0,
			lParam: 0,
			time: nowMs >>> 0,
			ptX: 0,
			ptY: 0,
		});
		this.activeStepLoopWake?.();
	}

	injectClose(hwnd: number): void {
		this.win32.postMessage({
			hwnd,
			message: WM_CLOSE,
			wParam: 0,
			lParam: 0,
			time: Date.now() >>> 0,
			ptX: 0,
			ptY: 0,
		});
		this.activeStepLoopWake?.();
	}

	async injectTabSelect(tabHwnd: number, index: number): Promise<void> {
		await this.enqueueCpuTask(() => this.win32.selectTabControlItem(tabHwnd, index));
		this.activeStepLoopWake?.();
	}

	private resizeSettleUntilMs = 0;
	private inputPriorityUntilMs = 0;

	async resizeWindow(hwnd: number, width: number, height: number): Promise<void> {
		this.resizeSettleUntilMs = performance.now() + 1500;
		this.inputPriorityUntilMs = performance.now() + 250;
		this.win32.yieldMainThread = true;
		await this.enqueueCpuTask(() => this.win32.resizeWindowFromHost(hwnd, width, height));
		this.activeStepLoopWake?.();
	}

	async resizePrimaryWindow(width: number, height: number): Promise<void> {
		this.resizeSettleUntilMs = performance.now() + 1500;
		this.inputPriorityUntilMs = performance.now() + 250;
		this.win32.yieldMainThread = true;
		await this.enqueueCpuTask(async () => {
			const primary = selectPrimaryWin32Window(this.win32.getWindowTreeSnapshot().windows);
			if (!primary) return;
			await this.win32.resizeWindowFromHost(primary.hwnd, width, height);
		});
		this.activeStepLoopWake?.();
	}

	registerTimer(hwnd: number, timerId: number, intervalMs: number): void {
		const key = `${hwnd >>> 0}:${timerId >>> 0}`;
		this.timers.set(key, {
			hwnd: hwnd >>> 0,
			timerId: timerId >>> 0,
			intervalMs: Math.max(10, Math.trunc(intervalMs)),
			lastFiredMs: Date.now(),
		});
		this.activeStepLoopWake?.();
	}

	unregisterTimer(hwnd: number, timerId: number): void {
		this.timers.delete(`${hwnd >>> 0}:${timerId >>> 0}`);
	}

	tickTimers(nowMs = Date.now()): number {
		let fired = 0;
		for (const timer of this.timers.values()) {
			if (nowMs - timer.lastFiredMs >= timer.intervalMs) {
				timer.lastFiredMs = nowMs;
				this.injectTimer(timer.hwnd, timer.timerId, nowMs);
				fired++;
			}
		}
		return fired;
	}

	emitAudioPcm(packet: X86HleAudioPacket): void {
		if (this.callbacks.onAudioPcm) {
			this.callbacks.onAudioPcm(packet);
		}
	}

	getWindowFramebuffer(hwnd: number): { width: number; height: number; rgba: Uint8ClampedArray } | null {
		const win = this.win32.getWindow(hwnd);
		if (!win) return null;
		return { width: win.width, height: win.height, rgba: win.framebuffer };
	}

	getWindowTreeSnapshot(): Win32WindowTreeSnapshot {
		return this.win32.getWindowTreeSnapshot();
	}
}

// -----------------------------------------------------------------------------
// Dedicated Web Worker / Separate-Origin Iframe postMessage Protocol
// -----------------------------------------------------------------------------

export type X86HleHostMessage =
	| { type: 'run-pe'; peBytes: ArrayBuffer; commandLine?: string; env?: Record<string, string>; stepMode?: 'run' | 'loop' }
	| {
			type: 'run-bundle';
			exeName: string;
			files: Record<string, ArrayBuffer>;
			args?: string[];
			env?: Record<string, string>;
			cwd?: string;
			stepMode?: 'run' | 'loop';
	  }
	| { type: 'key-event'; hwnd: number; kind: 'down' | 'up' | 'char'; keyCode: number; lParam?: number }
	| { type: 'mouse-event'; hwnd: number; kind: X86HleMouseKind; x: number; y: number; buttons?: number; wheelDelta?: number }
	| { type: 'command'; hwnd: number; id: number; notifyCode?: number; controlHwnd?: number }
	| { type: 'timer'; hwnd?: number; timerId?: number; nowMs?: number }
	| { type: 'close-window'; hwnd: number }
	| { type: 'tab-select'; hwnd: number; index: number }
	| { type: 'resize-window'; hwnd: number; width: number; height: number }
	| { type: 'step-frame'; maxInstructions?: number }
	| { type: 'clear-keys' }
	| { type: 'stop' }
	| { type: 'vfs-response'; reqId: number; ok: boolean; data?: unknown; error?: string };

export type X86HleWorkerMessage =
	| { type: 'ready'; origin?: string; exeName?: string }
	| { type: 'stdout'; text: string }
	| { type: 'stderr'; text: string }
	| { type: 'framebuffer'; hwnd: number; width: number; height: number; rgba: ArrayBuffer }
	| { type: 'window-tree'; tree: Win32WindowTreeSnapshot }
	| { type: 'message-box'; event: Win32MessageBoxEvent }
	| { type: 'open-help'; req: Win32HelpRequest }
	| { type: 'shutdown'; flags: number }
	| { type: 'audio'; sampleRate: number; channels: number; format: 'f32' | 'i16'; pcm: ArrayBuffer }
	| { type: 'frame-done'; steps: number; instructions: number; exited: boolean; exitCode: number }
	| { type: 'exit'; exitCode: number; instructions: number; jitStats: WasmJitStats }
	| { type: 'error'; message: string }
	| { type: 'vfs-request'; reqId: number; op: string; args: unknown[] };

export interface X86HleMessagePortLike {
	postMessage(message: X86HleWorkerMessage, transfer?: Transferable[]): void;
	addEventListener?(type: 'message', listener: (ev: { data: X86HleHostMessage }) => void): void;
}

export interface X86HleVfsRpcClient {
	call<T = unknown>(op: string, args: unknown[]): Promise<T>;
	resolveResponse(msg: Extract<X86HleHostMessage, { type: 'vfs-response' }>): void;
	rejectAll(reason: Error): void;
}

export function createX86HleVfsRpcClient(port: X86HleMessagePortLike): X86HleVfsRpcClient {
	let nextReqId = 1;
	const pending = new Map<number, { resolve: (val: unknown) => void; reject: (err: Error) => void }>();

	return {
		call<T = unknown>(op: string, args: unknown[]): Promise<T> {
			const reqId = nextReqId++;
			return new Promise<T>((resolve, reject) => {
				pending.set(reqId, {
					resolve: resolve as (val: unknown) => void,
					reject,
				});
				port.postMessage({ type: 'vfs-request', reqId, op, args });
			});
		},
		resolveResponse(msg): void {
			const entry = pending.get(msg.reqId);
			if (!entry) return;
			pending.delete(msg.reqId);
			if (msg.ok) {
				entry.resolve(msg.data);
			} else {
				entry.reject(new Error(msg.error ?? 'VFS RPC failed'));
			}
		},
		rejectAll(reason: Error): void {
			for (const entry of pending.values()) {
				entry.reject(reason);
			}
			pending.clear();
		},
	};
}

export function attachX86HleWorkerPort(
	port: X86HleMessagePortLike,
	kernel: NtKernel,
): (msg: X86HleHostMessage) => Promise<void> {
	let activeRunner: X86HleKernel | null = null;
	let activeLoop: X86HleStepLoopHandle | null = null;
	const vfsRpc = createX86HleVfsRpcClient(port);

	const stopActiveLoop = (disposeRunner = false) => {
		if (activeLoop) {
			activeLoop.stop();
			activeLoop = null;
		}
		if (disposeRunner && activeRunner) {
			activeRunner.dispose();
			activeRunner = null;
		}
	};

	const makeCallbacks = (): X86HleKernelCallbacks => ({
		onStdout: (text) => port.postMessage({ type: 'stdout', text }),
		onStderr: (text) => port.postMessage({ type: 'stderr', text }),
		onWindowTreeUpdate: (tree) => port.postMessage({ type: 'window-tree', tree }),
		onMessageBox: (event) => {
			port.postMessage({ type: 'message-box', event });
			return 1;
		},
		onOpenHelp: (req) => port.postMessage({ type: 'open-help', req }),
		onShutdown: (flags) => port.postMessage({ type: 'shutdown', flags }),
		onFramebufferUpdate: (hwnd, width, height, rgba) => {
			const copy = new Uint8ClampedArray(rgba);
			normalizeOpaqueRgbaInPlace(copy);
			port.postMessage(
				{ type: 'framebuffer', hwnd, width, height, rgba: copy.buffer },
				[copy.buffer],
			);
		},
		onAudioPcm: (packet) => {
			const copy = packet.pcm.slice(0);
			port.postMessage(
				{
					type: 'audio',
					sampleRate: packet.sampleRate,
					channels: packet.channels,
					format: packet.format,
					pcm: copy,
				},
				[copy],
			);
		},
	});

	const handleMessage = async (msg: X86HleHostMessage): Promise<void> => {
		if (!msg || typeof msg !== 'object') return;

		if (msg.type === 'vfs-response') {
			vfsRpc.resolveResponse(msg);
			return;
		}
		if (msg.type === 'key-event') {
			activeRunner?.injectKeyEvent(msg.hwnd, msg.kind, msg.keyCode, msg.lParam ?? 0);
			return;
		}
		if (msg.type === 'mouse-event') {
			activeRunner?.injectMouseEvent(msg.hwnd, msg.kind, msg.x, msg.y, msg.buttons, msg.wheelDelta);
			return;
		}
		if (msg.type === 'command') {
			activeRunner?.injectCommand(msg.hwnd, msg.id, msg.notifyCode ?? 0, msg.controlHwnd ?? 0);
			return;
		}
		if (msg.type === 'timer') {
			if (!activeRunner) return;
			if (msg.hwnd !== undefined) {
				activeRunner.injectTimer(msg.hwnd, msg.timerId ?? 1, msg.nowMs ?? Date.now());
			} else {
				activeRunner.tickTimers(msg.nowMs ?? Date.now());
			}
			return;
		}
		if (msg.type === 'close-window') {
			activeRunner?.injectClose(msg.hwnd);
			return;
		}
		if (msg.type === 'tab-select') {
			if (activeRunner) {
				await activeRunner.injectTabSelect(msg.hwnd, msg.index);
			}
			return;
		}
		if (msg.type === 'resize-window') {
			if (activeRunner) {
				await activeRunner.resizeWindow(msg.hwnd, msg.width, msg.height);
			}
			return;
		}
		if (msg.type === 'clear-keys') {
			activeRunner?.clearKeyState(true);
			return;
		}
		if (msg.type === 'stop') {
			stopActiveLoop(true);
			return;
		}
		if (msg.type === 'step-frame') {
			if (!activeRunner) return;
			try {
				const frame = await activeRunner.runFrame(msg.maxInstructions);
				port.postMessage({
					type: 'frame-done',
					steps: frame.steps,
					instructions: frame.instructions,
					exited: frame.exited,
					exitCode: frame.exitCode,
				});
			} catch (err) {
				port.postMessage({
					type: 'error',
					message: err instanceof Error ? err.message : String(err),
				});
			}
			return;
		}
		if (msg.type === 'run-bundle') {
			stopActiveLoop(true);
			try {
				const files: Record<string, Uint8Array> = {};
				for (const [name, buf] of Object.entries(msg.files)) {
					files[name] = new Uint8Array(buf);
				}
				const cmdLine = msg.args && msg.args.length > 0
					? [msg.exeName, ...msg.args.map(quoteWinArg)].join(' ')
					: msg.exeName;
				activeRunner = new X86HleKernel({
					kernel,
					commandLine: cmdLine,
					env: msg.env,
					callbacks: makeCallbacks(),
				});
				await activeRunner.loadBundle({
					exeName: msg.exeName,
					files,
					args: msg.args,
					env: msg.env,
					cwd: msg.cwd,
				});
				port.postMessage({ type: 'ready', exeName: msg.exeName });

				if (msg.stepMode === 'loop') {
					activeLoop = activeRunner.stepLoop({
						onExit: (res) => {
							port.postMessage({
								type: 'exit',
								exitCode: res.exitCode,
								instructions: res.instructions,
								jitStats: res.jitStats,
							});
						},
						onError: (err) => {
							port.postMessage({
								type: 'error',
								message: err instanceof Error ? err.message : String(err),
							});
						},
					});
				} else {
					const res = await activeRunner.runLoaded();
					port.postMessage({
						type: 'exit',
						exitCode: res.exitCode,
						instructions: res.instructions,
						jitStats: res.jitStats,
					});
				}
			} catch (err) {
				port.postMessage({
					type: 'error',
					message: err instanceof Error ? err.message : String(err),
				});
			}
			return;
		}
		if (msg.type === 'run-pe') {
			stopActiveLoop(true);
			try {
				activeRunner = new X86HleKernel({
					kernel,
					commandLine: msg.commandLine,
					env: msg.env,
					callbacks: makeCallbacks(),
				});
				if (msg.stepMode === 'loop') {
					activeRunner.loadPe(new Uint8Array(msg.peBytes));
					port.postMessage({ type: 'ready' });
					activeLoop = activeRunner.stepLoop({
						onExit: (res) => {
							port.postMessage({
								type: 'exit',
								exitCode: res.exitCode,
								instructions: res.instructions,
								jitStats: res.jitStats,
							});
						},
						onError: (err) => {
							port.postMessage({
								type: 'error',
								message: err instanceof Error ? err.message : String(err),
							});
						},
					});
				} else {
					const res = await activeRunner.runPe(new Uint8Array(msg.peBytes));
					port.postMessage({
						type: 'exit',
						exitCode: res.exitCode,
						instructions: res.instructions,
						jitStats: res.jitStats,
					});
				}
			} catch (err) {
				port.postMessage({
					type: 'error',
					message: err instanceof Error ? err.message : String(err),
				});
			}
		}
	};

	if (port.addEventListener) {
		port.addEventListener('message', (ev) => {
			void handleMessage(ev.data);
		});
	}

	return handleMessage;
}

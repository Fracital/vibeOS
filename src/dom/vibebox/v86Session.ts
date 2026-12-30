// vibeBox v86 VM Session: integrates the vendored v86 WASM x86 emulator with vibeBox's
// VmSession interface, Wisp guest networking, snapshot save/restore, and V86HleBridge
// (direct attachment to v86's WASM linear memory and I/O hooks for host HRT integration).

import { assetUrl } from '../types';
import { V86WorkerEmulator, canUseV86Worker, type V86WorkerEmulatorInit } from './v86WorkerClient';
import { isValidV86StateBuffer, type V86Backend } from './v86WorkerProtocol';
import { getRelayUrl, isRelayAvailable } from '../relayEndpoints';
import {
	V86VextBlockBuffer,
	createV86VextBuffer,
	isVextDiskUrl,
	type V86AsyncBufferLike,
} from './v86Vext';

export {
	V86VextBlockBuffer,
	createV86VextBuffer,
	isVextDiskUrl,
	isValidV86StateBuffer,
	type V86AsyncBufferLike,
	type V86Backend,
};
import { vibeBoxStore, type VmConfig, type VmStorageSlot } from './model';
import type { NetworkTelemetry } from './network';
import {
	activeVmSessions,
	type VmSession,
	type VmSessionCallbacks,
	type VmSessionStats,
} from './session';

export const V86_LIB_URL = '/scripts/v86/libv86.js';
export const V86_WASM_URL = '/scripts/v86/v86.wasm';
export const V86_BIOS_URL = '/scripts/v86/bios/seabios.bin';
export const V86_VGA_BIOS_URL = '/scripts/v86/bios/vgabios.bin';
export const V86_MAX_MEMORY_MB = 512;
export const V86_64_LIB_URL = '/scripts/v86_64/libv86.js';
export const V86_64_WASM_URL = '/scripts/v86_64/v86.wasm';
export const V86_64_MAX_MEMORY_MB = 3072;
export const V64_LIB_URL = '/scripts/v64/libv64.js';
export const V64_WASM_URL = '/scripts/v64/v64.wasm';
export const V64_MAX_LOW_MEMORY_MB = 3072;
export const V64_MAX_MEMORY_MB = 16384;
const V86_SCRIPT_LOAD_TIMEOUT_MS = 15_000;
const V86_BOOT_READY_TIMEOUT_MS = 30_000;

export interface V86DiskSpec {
	url: string;
	async?: boolean;
	size?: number;
	fixed_chunk_size?: number;
	use_parts?: boolean;
}

export type V86DriveOption = V86DiskSpec | V86AsyncBufferLike;

export interface V86Options {
	wasm_path: string;
	memory_size: number;
	extended_memory_size?: number;
	long_mode?: boolean;
	vga_memory_size: number;
	bios: { url: string };
	vga_bios: { url: string };
	boot_order: number;
	acpi: boolean;
	fastboot: boolean;
	disable_speaker: boolean;
	autostart: boolean;
	screen_container?: HTMLElement;
	hda?: V86DriveOption;
	cdrom?: V86DriveOption;
	fda?: V86DriveOption;
	network_relay_url?: string;
	initial_state?: { buffer: ArrayBuffer } | { url: string };
}

export interface V86CpuLike {
	wasm_memory?: WebAssembly.Memory;
	mem8?: Uint8Array;
	memory_size?: number;
	instruction_counter?: number;
}

export interface V86InternalLike {
	cpu?: V86CpuLike;
}

export interface V86InstanceLike {
	v86?: V86InternalLike;
	add_listener(event: string, listener: (...args: unknown[]) => void): void;
	remove_listener?(event: string, listener: (...args: unknown[]) => void): void;
	run(): void;
	stop(): Promise<void> | void;
	restart(): void;
	destroy(): Promise<void> | void;
	is_running?(): boolean;
	save_state(): Promise<ArrayBuffer>;
	restore_state(state: ArrayBuffer): Promise<void>;
	keyboard_send_scancodes(codes: number[]): void;
	keyboard_send_text(text: string): void;
	keyboard_set_status(enabled: boolean): void;
	mouse_set_status(enabled: boolean): void;
	lock_mouse(): void;
	serial0_send?(data: string): void;
	speaker_adapter?: { mixer?: { set_volume?: (vol: number) => void } };
	screen_adapter?: { make_screenshot?: () => HTMLImageElement | null };
	network_adapter?: { destroy?: () => void };
	get_instruction_counter?(): number;
}

export type V86Constructor = new (options: V86Options) => V86InstanceLike;

export interface V86SessionDeps {
	createV86?: (options: V86Options) => V86InstanceLike;
	backend?: V86Backend;
	/** Resolves true when the v64 wasm is vendored. Defaults to a HEAD request. */
	probeAsset?: (url: string) => Promise<boolean>;
	/** Session used when the v64 backend is not vendored. */
	createFallback?: () => VmSession;
	/** Run the emulator in a Web Worker (default true outside tests). */
	useWorker?: boolean;
	/** Test hook: build the worker emulator. */
	createWorkerEmulator?: (init: V86WorkerEmulatorInit) => V86WorkerEmulator;
}

export async function probeV64Assets(url: string = V64_WASM_URL): Promise<boolean> {
	if (typeof fetch !== 'function') return false;
	try {
		const res = await fetch(assetUrl(url), { method: 'HEAD' });
		if (!res.ok) return false;
		const type = res.headers.get('content-type') ?? '';
		return !/text\/html/i.test(type);
	} catch {
		return false;
	}
}

export interface V86HleCursorState {
	x: number;
	y: number;
	visible: boolean;
	mouseIntegration: boolean;
}

export function resolveV86RelayUrl(vm: Pick<VmConfig, 'adapters'>): string | undefined {
	const adapters = Array.isArray(vm.adapters) ? vm.adapters : [];
	const active = adapters.find(
		(a) => a && a.enabled && a.attachment !== 'none' && a.cableConnected !== false,
	);
	if (!active) return undefined;
	const raw = active.relayUrl?.trim();
	if (raw) return raw;
	return isRelayAvailable() ? getRelayUrl() : undefined;
}

export function is64BitOnlyV86Preset(vm: Pick<VmConfig, 'osFamily' | 'presetKey' | 'name'>): boolean {
	if (vm.osFamily === 'win81' || vm.osFamily === 'win10' || vm.osFamily === 'win11') {
		return true;
	}
	const key = `${vm.presetKey ?? ''} ${vm.name ?? ''}`.toLowerCase();
	return /\b(tiny81|tiny10|tiny11|x64|amd64|64-?bit)\b/.test(key);
}


export function mapStorageSlotToV86(
	slot?: VmStorageSlot,
	opts?: { onError?: (msg: string) => void },
): V86DriveOption | undefined {
	if (!slot || slot.source === 'none') return undefined;
	const rawUrl = slot.url?.trim() || (slot.image?.trim() ? assetUrl(slot.image.trim()) : '');
	if (!rawUrl) return undefined;
	if (isVextDiskUrl(rawUrl)) {
		return createV86VextBuffer(rawUrl, slot.size ?? 0, { onError: opts?.onError });
	}
	const spec: V86DiskSpec = {
		url: rawUrl,
		async: slot.async ?? Boolean(slot.useParts || slot.fixedChunkSize),
	};
	if (typeof slot.size === 'number' && slot.size > 0) {
		spec.size = slot.size;
	}
	if (typeof slot.fixedChunkSize === 'number' && slot.fixedChunkSize > 0) {
		spec.fixed_chunk_size = slot.fixedChunkSize;
	}
	if (slot.useParts) {
		spec.use_parts = true;
	}
	return spec;
}

export function computeV86BootOrder(order?: ('fda' | 'cdrom' | 'hda')[]): number {
	const codeFor = (dev: 'fda' | 'cdrom' | 'hda'): number => {
		if (dev === 'hda') return 1;
		if (dev === 'fda') return 2;
		return 3; // cdrom
	};
	const list = Array.isArray(order) && order.length > 0 ? order : (['hda', 'cdrom', 'fda'] as const);
	let packed = 0;
	for (let i = 0; i < Math.min(3, list.length); i++) {
		packed |= (codeFor(list[i]) & 0xF) << ((2 - i) * 4);
	}
	return packed || 0x132;
}

function isV86StateUrl(url?: string): boolean {
	if (!url) return false;
	const clean = url.split('?')[0].toLowerCase();
	return (
		clean.endsWith('.bin') ||
		clean.endsWith('.bin.zst') ||
		clean.endsWith('.v86state') ||
		clean.endsWith('.state')
	);
}

export function resolveV86Backend(
	vm?: Pick<VmConfig, 'vibeDosEngine'>,
	explicit?: V86Backend,
): V86Backend {
	if (explicit) return explicit;
	if (vm?.vibeDosEngine === 'v86_64') return 'v86_64';
	if (vm?.vibeDosEngine === 'v64') return 'v64';
	return 'v86';
}

export function resolveV86StateUrl(
	vm: Pick<VmConfig, 'stateImageUrl' | 'v86StateUrl' | 'v86_64StateUrl'>,
	backend: V86Backend,
): string | undefined {
	if (backend === 'v86_64') {
		const dedicated = vm.v86_64StateUrl?.trim();
		if (dedicated) return dedicated;
		return isV86StateUrl(vm.stateImageUrl) ? vm.stateImageUrl!.trim() : undefined;
	}
	if (backend === 'v86') {
		const dedicated = vm.v86StateUrl?.trim();
		if (dedicated) return dedicated;
		return isV86StateUrl(vm.stateImageUrl) ? vm.stateImageUrl!.trim() : undefined;
	}
	return isV86StateUrl(vm.stateImageUrl) ? vm.stateImageUrl!.trim() : undefined;
}

export function buildV86Config(
	vm: VmConfig,
	opts?: {
		screenContainer?: HTMLElement;
		initialState?: ArrayBuffer | { url: string };
		relayUrl?: string | null;
		cold?: boolean;
		onDiskError?: (msg: string) => void;
		backend?: V86Backend;
	},
): V86Options {
	const backend = resolveV86Backend(vm, opts?.backend);
	if (backend === 'v64') return applyV64Config(buildV86Config(vm, { ...opts, backend: 'v86' }), vm);
	if (backend === 'v86_64') return applyV86_64Config(buildV86Config(vm, { ...opts, backend: 'v86' }), vm, opts);
	// v86 runs in 32-bit WebAssembly linear memory; clamp RAM to <= 512 MB so WASM allocation
	// never hangs or OOMs on presets configured for 1024-2048 MB.
	const memMb = Math.max(16, Math.min(V86_MAX_MEMORY_MB, Math.round(vm.memoryMb || 128)));
	const vgaMb = Math.max(2, Math.min(64, Math.round(vm.vgaMemoryMb || 8)));
	const options: V86Options = {
		wasm_path: assetUrl(V86_WASM_URL),
		memory_size: memMb * 1024 * 1024,
		vga_memory_size: vgaMb * 1024 * 1024,
		bios: { url: assetUrl(V86_BIOS_URL) },
		vga_bios: { url: assetUrl(V86_VGA_BIOS_URL) },
		boot_order: computeV86BootOrder(vm.bootOrder),
		acpi: vm.acpi !== false,
		fastboot: Boolean(vm.fastBoot),
		disable_speaker: !vm.audioEnabled,
		autostart: true,
	};

	if (opts?.screenContainer) {
		options.screen_container = opts.screenContainer;
	}

	const hda = mapStorageSlotToV86(vm.storage?.hda, { onError: opts?.onDiskError });
	const cdrom = mapStorageSlotToV86(vm.storage?.cdrom, { onError: opts?.onDiskError });
	const fda = mapStorageSlotToV86(vm.storage?.fda, { onError: opts?.onDiskError });
	if (hda) options.hda = hda;
	if (cdrom) options.cdrom = cdrom;
	if (fda) options.fda = fda;

	const relay = opts?.relayUrl !== undefined ? (opts.relayUrl || undefined) : resolveV86RelayUrl(vm);
	if (relay) {
		options.network_relay_url = relay;
	}

	if (opts?.initialState instanceof ArrayBuffer) {
		options.initial_state = { buffer: opts.initialState };
	} else if (opts?.initialState && 'url' in opts.initialState && opts.initialState.url) {
		options.initial_state = { url: opts.initialState.url };
	} else if (!opts?.cold) {
		const stateUrl = resolveV86StateUrl(vm, 'v86');
		if (stateUrl && isV86StateUrl(stateUrl)) {
			options.initial_state = { url: stateUrl };
		}
	}

	return options;
}

// portlandhodl/v86_64: 64-bit x86-64 WASM JIT + 32-bit JIT chaining, up to 3072 MiB with v86.wasm.
function applyV86_64Config(
	options: V86Options,
	vm: VmConfig,
	opts?: { initialState?: ArrayBuffer | { url: string }; cold?: boolean },
): V86Options {
	const memMb = Math.max(16, Math.min(V86_64_MAX_MEMORY_MB, Math.round(vm.memoryMb || 512)));
	options.wasm_path = assetUrl(V86_64_WASM_URL);
	options.memory_size = memMb * 1024 * 1024;
	if (!opts?.initialState && !opts?.cold) {
		const stateUrl = resolveV86StateUrl(vm, 'v86_64');
		if (stateUrl && isV86StateUrl(stateUrl)) {
			options.initial_state = { url: stateUrl };
		} else {
			delete options.initial_state;
		}
	}
	return options;
}

// v64 (github.com/debugdoctor/v64) is the v86 x86-64 fork: same option surface, a 64-bit
// Long Mode CPU and RAM above 4 GiB through extended_memory_size.
function applyV64Config(options: V86Options, vm: VmConfig): V86Options {
	const memMb = Math.max(64, Math.min(V64_MAX_MEMORY_MB, Math.round(vm.memoryMb || 2048)));
	const lowMb = Math.min(memMb, V64_MAX_LOW_MEMORY_MB);
	options.wasm_path = assetUrl(V64_WASM_URL);
	options.memory_size = lowMb * 1024 * 1024;
	options.long_mode = true;
	if (memMb > lowMb) options.extended_memory_size = (memMb - lowMb) * 1024 * 1024;
	return options;
}

export const V64_MISSING_MESSAGE =
	'The v64 (x86-64) engine is not vendored: /scripts/v64/v64.wasm and libv64.js are missing. Build github.com/debugdoctor/v64 and copy libv64.js and v64.wasm into scripts/v64/.';

/**
 * Direct WASM-memory + host HRT bridge for v86.
 * Attaches to v86's `cpu.wasm_memory` and `cpu.mem8` linear memory views plus
 * event hooks so vibeBox HRT features (cursor sync, clipboard bridge, Wisp network
 * telemetry, and bulk guest RAM operations) run cleanly alongside v86's WASM JIT.
 */
export class V86HleBridge {
	private emulator: V86InstanceLike | null = null;
	private wasmMemory: WebAssembly.Memory | null = null;
	private guestMem8: Uint8Array | null = null;
	private attached = false;
	private cursor: V86HleCursorState = {
		x: 0,
		y: 0,
		visible: true,
		mouseIntegration: false,
	};
	private clipboardText = '';
	private readonly net: NetworkTelemetry = {
		txPackets: 0,
		rxPackets: 0,
		txBytes: 0,
		rxBytes: 0,
	};
	private readonly boundListeners: Array<{ event: string; fn: (...args: unknown[]) => void }> = [];

	attach(emulator: V86InstanceLike): boolean {
		this.detach();
		this.emulator = emulator;
		this.refreshMemoryViews();
		this.attached = true;

		const add = (event: string, fn: (...args: unknown[]) => void): void => {
			emulator.add_listener(event, fn);
			this.boundListeners.push({ event, fn });
		};

		add('emulator-loaded', () => {
			this.refreshMemoryViews();
		});
		add('emulator-ready', () => {
			this.refreshMemoryViews();
		});
		add('mouse-enable', (enabled: unknown) => {
			this.cursor.mouseIntegration = Boolean(enabled);
		});
		add('net0-send', (data: unknown) => {
			const len = data instanceof Uint8Array ? data.byteLength : 0;
			this.net.txPackets++;
			this.net.txBytes += len;
		});
		add('eth-receive-end', (args: unknown) => {
			const len = Array.isArray(args) && typeof args[0] === 'number' ? args[0] : 0;
			this.net.rxPackets++;
			this.net.rxBytes += len;
		});

		return this.guestMem8 !== null;
	}

	refreshMemoryViews(): void {
		const cpu = this.emulator?.v86?.cpu;
		if (!cpu) {
			this.wasmMemory = null;
			this.guestMem8 = null;
			return;
		}
		this.wasmMemory = cpu.wasm_memory ?? null;
		if (cpu.mem8 instanceof Uint8Array) {
			this.guestMem8 = cpu.mem8;
		} else if (this.wasmMemory) {
			const size = typeof cpu.memory_size === 'number' && cpu.memory_size > 0
				? Math.min(cpu.memory_size, this.wasmMemory.buffer.byteLength)
				: this.wasmMemory.buffer.byteLength;
			this.guestMem8 = new Uint8Array(this.wasmMemory.buffer, 0, size);
		} else {
			this.guestMem8 = null;
		}
	}

	isAttached(): boolean {
		return this.attached;
	}

	getWasmMemory(): WebAssembly.Memory | null {
		if (!this.wasmMemory && this.emulator) this.refreshMemoryViews();
		return this.wasmMemory;
	}

	getGuestRamView(): Uint8Array | null {
		if (this.emulator && (!this.guestMem8 || this.guestMem8.buffer.byteLength === 0)) {
			this.refreshMemoryViews();
		}
		return this.guestMem8;
	}

	readGuestBytes(physAddr: number, length: number): Uint8Array | null {
		const ram = this.getGuestRamView();
		if (!ram || physAddr < 0 || length < 0 || physAddr + length > ram.byteLength) return null;
		return ram.slice(physAddr, physAddr + length);
	}

	writeGuestBytes(physAddr: number, data: Uint8Array): boolean {
		const ram = this.getGuestRamView();
		if (!ram || physAddr < 0 || physAddr + data.byteLength > ram.byteLength) return false;
		ram.set(data, physAddr);
		return true;
	}

	copyGuestMemory(dstPhys: number, srcPhys: number, length: number): boolean {
		const ram = this.getGuestRamView();
		if (
			!ram ||
			length < 0 ||
			dstPhys < 0 ||
			srcPhys < 0 ||
			dstPhys + length > ram.byteLength ||
			srcPhys + length > ram.byteLength
		) {
			return false;
		}
		ram.copyWithin(dstPhys, srcPhys, srcPhys + length);
		return true;
	}

	fillGuestMemory(dstPhys: number, value: number, length: number): boolean {
		const ram = this.getGuestRamView();
		if (!ram || length < 0 || dstPhys < 0 || dstPhys + length > ram.byteLength) return false;
		ram.fill(value & 0xFF, dstPhys, dstPhys + length);
		return true;
	}

	updateCursorPosition(x: number, y: number, visible = true): void {
		this.cursor.x = Math.round(x);
		this.cursor.y = Math.round(y);
		this.cursor.visible = visible;
	}

	getCursorState(): V86HleCursorState {
		return { ...this.cursor };
	}

	syncHostClipboard(text: string): void {
		this.clipboardText = String(text);
	}

	getLastClipboardText(): string {
		return this.clipboardText;
	}

	getNetworkStats(): NetworkTelemetry {
		return { ...this.net };
	}

	detach(): void {
		if (this.emulator && typeof this.emulator.remove_listener === 'function') {
			for (const { event, fn } of this.boundListeners) {
				try {
					this.emulator.remove_listener(event, fn);
				} catch {
					// ignore listener cleanup errors
				}
			}
		}
		this.boundListeners.length = 0;
		this.emulator = null;
		this.wasmMemory = null;
		this.guestMem8 = null;
		this.attached = false;
	}
}

let v86ScriptPromise: Promise<V86Constructor> | null = null;

async function loadV86Constructor(backend: V86Backend = 'v86'): Promise<V86Constructor> {
	if (backend === 'v64') return loadV64Constructor();
	if (backend === 'v86_64') return loadV86_64Constructor();
	const g = globalThis as unknown as { V86?: V86Constructor; V86Starter?: V86Constructor };
	const getGlobalCtor = (): V86Constructor | null =>
		typeof g.V86 === 'function' ? g.V86 : typeof g.V86Starter === 'function' ? g.V86Starter : null;

	const immediate = getGlobalCtor();
	if (immediate) return immediate;
	if (v86ScriptPromise) return v86ScriptPromise;
	if (typeof document === 'undefined') {
		throw new Error('v86 script loader requires a browser DOM or injected createV86');
	}

	v86ScriptPromise = new Promise<V86Constructor>((resolve, reject) => {
		let settled = false;
		let pollTimer: ReturnType<typeof setInterval> | null = null;
		let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

		const cleanup = (): void => {
			if (pollTimer !== null) {
				clearInterval(pollTimer);
				pollTimer = null;
			}
			if (timeoutTimer !== null) {
				clearTimeout(timeoutTimer);
				timeoutTimer = null;
			}
		};
		const finishOk = (ctor: V86Constructor): void => {
			if (settled) return;
			settled = true;
			cleanup();
			resolve(ctor);
		};
		const finishErr = (msg: string): void => {
			if (settled) return;
			settled = true;
			cleanup();
			v86ScriptPromise = null;
			reject(new Error(msg));
		};

		// Reuse existing <script src=".../libv86.js"> (e.g. index.astro defer script) if present.
		const existingScript =
			typeof document.querySelector === 'function'
				? (document.querySelector('script[src*="libv86.js"]') as HTMLScriptElement | null)
				: null;

		const onLoad = (): void => {
			const ctor = getGlobalCtor();
			if (ctor) finishOk(ctor);
			else finishErr('libv86.js loaded without exposing window.V86');
		};
		const onError = (): void => {
			finishErr(`Failed to load ${V86_LIB_URL}`);
		};

		// Poll every 50ms in case the defer script already completed before listener attachment.
		pollTimer = setInterval(() => {
			const ctor = getGlobalCtor();
			if (ctor) finishOk(ctor);
		}, 50);
		(pollTimer as unknown as { unref?: () => void }).unref?.();

		timeoutTimer = setTimeout(() => {
			const ctor = getGlobalCtor();
			if (ctor) finishOk(ctor);
			else finishErr(`Timed out waiting for ${V86_LIB_URL} to initialize`);
		}, V86_SCRIPT_LOAD_TIMEOUT_MS);
		(timeoutTimer as unknown as { unref?: () => void }).unref?.();

		if (existingScript) {
			existingScript.addEventListener('load', onLoad, { once: true });
			existingScript.addEventListener('error', onError, { once: true });
			const already = getGlobalCtor();
			if (already) finishOk(already);
			return;
		}

		const script = document.createElement('script');
		script.src = assetUrl(V86_LIB_URL);
		script.async = true;
		script.onload = onLoad;
		script.onerror = onError;
		document.head.appendChild(script);
	});
	return v86ScriptPromise;
}

function absoluteUrl(url: string): string {
	try {
		return new URL(url, globalThis.location?.href).href;
	} catch {
		return url;
	}
}

let v86_64ScriptPromise: Promise<V86Constructor> | null = null;

function loadV86_64Constructor(): Promise<V86Constructor> {
	if (v86_64ScriptPromise) return v86_64ScriptPromise;
	if (typeof fetch !== 'function') {
		return Promise.reject(new Error('v86_64 script loader requires fetch or Worker support'));
	}
	v86_64ScriptPromise = (async () => {
		const url = assetUrl(V86_64_LIB_URL);
		const res = await fetch(url);
		if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
		const source = await res.text();
		// Evaluate in an isolated module object so v86_64 never collides with window.V86 from v86.
		const mod: { exports: Record<string, unknown> } = { exports: {} };
		new Function('module', 'exports', source)(mod, mod.exports);
		const ctor = mod.exports.V86;
		if (typeof ctor !== 'function') throw new Error(`${V86_64_LIB_URL} loaded without exposing V86`);
		return ctor as V86Constructor;
	})().catch((err) => {
		v86_64ScriptPromise = null;
		throw err;
	});
	return v86_64ScriptPromise;
}

let v64ScriptPromise: Promise<V86Constructor> | null = null;

function loadV64Constructor(): Promise<V86Constructor> {
	const g = globalThis as unknown as { V64?: V86Constructor };
	if (typeof g.V64 === 'function') return Promise.resolve(g.V64);
	if (v64ScriptPromise) return v64ScriptPromise;
	if (typeof document === 'undefined') return Promise.reject(new Error('v64 script loader requires a browser DOM'));
	v64ScriptPromise = new Promise<V86Constructor>((resolve, reject) => {
		const script = document.createElement('script');
		script.src = assetUrl(V64_LIB_URL);
		script.async = true;
		const fail = (msg: string): void => {
			v64ScriptPromise = null;
			reject(new Error(msg));
		};
		const timer = setTimeout(() => fail(`Timed out waiting for ${V64_LIB_URL}`), V86_SCRIPT_LOAD_TIMEOUT_MS);
		script.onload = () => {
			clearTimeout(timer);
			const ctor = g.V64 ?? (globalThis as unknown as { V86?: V86Constructor }).V86;
			if (typeof ctor === 'function') resolve(ctor);
			else fail('libv64.js loaded without exposing V64');
		};
		script.onerror = () => {
			clearTimeout(timer);
			fail(`Failed to load ${V64_LIB_URL}`);
		};
		document.head.appendChild(script);
	});
	return v64ScriptPromise;
}

/**
 * Session for the v64 backend. When the v64 build is not vendored it hands the VM to the
 * fallback session (vibeDOS WASM JIT) so the machine still boots, and logs why.
 */
export function createV64Session(config: VmConfig, deps: V86SessionDeps = {}): V86Session {
	const session = new V86Session(config, { ...deps, backend: 'v64' });
	let fallback: VmSession | null = null;
	const origStart = session.start.bind(session);
	return new Proxy(session, {
		get(target, prop, receiver) {
			if (prop === 'start') {
				return async (el: HTMLElement, cb: VmSessionCallbacks = {}, o?: { cold?: boolean; initialState?: ArrayBuffer }) => {
					const probe = deps.probeAsset ?? probeV64Assets;
					const ok = deps.createV86 ? true : await probe(V64_WASM_URL);
					if (!ok && deps.createFallback) {
						console.warn(V64_MISSING_MESSAGE);
						cb.onProgress?.('v64 not vendored, using vibeDOS WASM JIT...', 0.1);
						fallback = deps.createFallback();
						return fallback.start(el, cb, o);
					}
					if (!ok) {
						cb.onError?.(V64_MISSING_MESSAGE);
						throw new Error(V64_MISSING_MESSAGE);
					}
					return origStart(el, cb, o);
				};
			}
			if (prop === 'isV64Fallback') return () => fallback !== null;
			if (fallback) {
				const v = (fallback as unknown as Record<string | symbol, unknown>)[prop];
				return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(fallback) : v;
			}
			const v = Reflect.get(target, prop, receiver === undefined ? target : target);
			return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
		},
	});
}

export class V86Session implements VmSession {
	readonly vmId: string;
	readonly config: VmConfig;
	readonly engine = 'vibedos' as const;

	private readonly deps: V86SessionDeps;
	private readonly backend: V86Backend;
	private readonly hleBridge = new V86HleBridge();
	private emulator: V86InstanceLike | null = null;
	private callbacks: VmSessionCallbacks = {};
	private screenRoot: HTMLElement | null = null;
	private screenEl: HTMLElement | null = null;
	private canvasEl: HTMLCanvasElement | null = null;
	private running = false;
	private paused = false;
	private startedAt: number | null = null;
	private audioMuted = false;
	private cableConnected = true;
	private pointerLocked = false;
	private nativeWidth = 720;
	private nativeHeight = 400;
	private isGraphical = false;
	private diskReads = 0;
	private diskWrites = 0;
	private onPointerLockListener: (() => void) | null = null;
	private readyWatchdog: ReturnType<typeof setTimeout> | null = null;
	private readyFired = false;
	private usingWorker = false;

	constructor(config: VmConfig, deps: V86SessionDeps = {}) {
		this.config = config;
		this.vmId = config.id;
		this.deps = deps;
		this.backend = resolveV86Backend(config, deps.backend);
		this.audioMuted = !config.audioEnabled;
		this.cableConnected = Boolean(resolveV86RelayUrl(config));
	}

	getActiveEngine(): V86Backend {
		return this.backend;
	}

	/** True when the emulator runs in a Web Worker and the page thread only paints frames. */
	isRunningInWorker(): boolean {
		return this.usingWorker;
	}

	getHleBridge(): V86HleBridge {
		return this.hleBridge;
	}

	async start(
		screenContainer: HTMLElement,
		callbacks: VmSessionCallbacks = {},
		options?: { cold?: boolean; initialState?: ArrayBuffer },
	): Promise<void> {
		if (this.emulator) {
			await this.destroy();
		}
		this.callbacks = callbacks;
		this.screenRoot = screenContainer;
		this.readyFired = false;

		// v86 is strictly 32-bit IA-32; fail fast on 64-bit presets instead of hanging silently.
		if (this.backend === 'v86' && is64BitOnlyV86Preset(this.config)) {
			const msg = `${this.config.name} requires a 64-bit x86-64 CPU. v86 only supports 32-bit x86 guests; switch Execution Engine to v86_64 (x86-64 WASM JIT), vibeDOS WASM JIT, or vibeDOS Rust in Settings -> Processor.`;
			callbacks.onError?.(msg);
			throw new Error(msg);
		}
		if (options?.initialState instanceof ArrayBuffer && !isValidV86StateBuffer(options.initialState)) {
			const msg = 'Invalid v86/v86_64 snapshot format: expected v86 state header or zstd .bin.zst image.';
			callbacks.onError?.(msg);
			throw new Error(msg);
		}

		// Build v86's expected child structure (text <div> + graphical <canvas>).
		let v86Container = screenContainer;
		if (typeof document !== 'undefined' && typeof screenContainer.appendChild === 'function') {
			screenContainer.innerHTML = '';
			const host = document.createElement('div');
			host.className = 'vb-v86-screen';
			host.style.width = '100%';
			host.style.height = '100%';
			host.style.position = 'relative';
			host.style.display = 'flex';
			host.style.alignItems = 'center';
			host.style.justifyContent = 'center';
			const textDiv = document.createElement('div');
			textDiv.style.whiteSpace = 'pre';
			textDiv.style.fontFamily = 'monospace';
			textDiv.style.fontSize = '14px';
			textDiv.style.lineHeight = '16px';
			textDiv.style.color = '#d0d0d0';
			textDiv.style.background = '#000';
			textDiv.style.padding = '4px 6px';
			textDiv.style.overflow = 'visible';
			const canvas = document.createElement('canvas');
			canvas.style.display = 'none';
			canvas.style.width = '100%';
			canvas.style.height = '100%';
			canvas.style.objectFit = 'contain';
			host.appendChild(textDiv);
			host.appendChild(canvas);
			screenContainer.appendChild(host);
			v86Container = host;
			this.screenEl = host;
			this.canvasEl = canvas;
		}

		callbacks.onProgress?.(
			this.backend === 'v86_64'
				? 'Loading v86_64 x86-64 WASM JIT engine...'
				: this.backend === 'v64'
					? 'Loading v64 x86-64 WASM engine...'
					: 'Loading v86 WASM engine...',
			0.2,
		);

		const reportError = (msg: string): void => {
			if (this.readyWatchdog !== null) {
				clearTimeout(this.readyWatchdog);
				this.readyWatchdog = null;
			}
			callbacks.onError?.(msg);
		};

		const v86Options = buildV86Config(this.config, {
			screenContainer: v86Container,
			cold: options?.cold,
			initialState: options?.initialState,
			relayUrl: this.cableConnected ? resolveV86RelayUrl(this.config) : null,
			onDiskError: reportError,
			backend: this.backend,
		});

		let emu: V86InstanceLike;
		let workerEmu: V86InstanceLike | null = null;
		const wantWorker =
			!this.deps.createV86 &&
			this.deps.useWorker !== false &&
			(this.deps.createWorkerEmulator !== undefined || canUseV86Worker()) &&
			this.canvasEl !== null;
		if (wantWorker) {
			try {
				const backend = this.backend;
				const libUrl =
					backend === 'v86_64' ? V86_64_LIB_URL : backend === 'v64' ? V64_LIB_URL : V86_LIB_URL;
				const { screen_container: _unused, ...headless } = v86Options;
				const init: V86WorkerEmulatorInit = {
					options: headless as V86Options,
					canvas: this.canvasEl!,
					libUrl: absoluteUrl(assetUrl(libUrl)),
					backend,
				};
				const we = this.deps.createWorkerEmulator ? this.deps.createWorkerEmulator(init) : new V86WorkerEmulator(init);
				await we.start();
				workerEmu = we;
				this.usingWorker = true;
			} catch (err) {
				console.warn(`${this.backend} worker unavailable, running on the main thread:`, err);
			}
		}
		try {
			if (workerEmu) {
				emu = workerEmu;
			} else if (this.deps.createV86) {
				emu = this.deps.createV86(v86Options);
			} else {
				const V86Ctor = await loadV86Constructor(this.backend);
				emu = new V86Ctor(v86Options);
			}
		} catch (err) {
			const msg = `v86 failed to initialize: ${String((err as Error)?.message ?? err)}`;
			reportError(msg);
			throw err;
		}

		this.emulator = emu;
		this.running = true;
		this.paused = false;
		this.startedAt = Date.now();
		activeVmSessions.set(this.vmId, this);
		vibeBoxStore.setState(this.vmId, 'running');

		this.hleBridge.attach(emu);

		this.readyWatchdog = setTimeout(() => {
			this.readyWatchdog = null;
			if (!this.readyFired && this.emulator === emu) {
				callbacks.onError?.('v86 timed out waiting for WASM engine / disk images to finish loading.');
			}
		}, V86_BOOT_READY_TIMEOUT_MS);

		emu.add_listener('download-progress', (ev: unknown) => {
			if (!ev || typeof ev !== 'object') return;
			const e = ev as { file_name?: string; loaded?: number; total?: number };
			const frac = e.total && e.total > 0 ? Math.min(0.95, Math.max(0.2, (e.loaded ?? 0) / e.total)) : 0.5;
			const file = e.file_name ? e.file_name.split('/').pop() : 'v86 assets';
			callbacks.onProgress?.(`Loading ${file}...`, frac);
		});
		emu.add_listener('download-error', (ev: unknown) => {
			const e = (ev && typeof ev === 'object' ? ev : {}) as { file_name?: string; request?: { status?: number } };
			const status = e.request?.status ? ` (HTTP ${e.request.status})` : '';
			reportError(`v86 failed to download ${e.file_name ?? 'asset'}${status}`);
		});
		emu.add_listener('emulator-ready', () => {
			this.readyFired = true;
			if (this.readyWatchdog !== null) {
				clearTimeout(this.readyWatchdog);
				this.readyWatchdog = null;
			}
			this.hleBridge.refreshMemoryViews();
			callbacks.onProgress?.('v86 ready', 1);
			callbacks.onReady?.();
		});
		emu.add_listener('screen-set-size-graphical', (dims: unknown) => {
			if (Array.isArray(dims) && typeof dims[0] === 'number' && typeof dims[1] === 'number') {
				this.nativeWidth = Math.max(1, dims[0]);
				this.nativeHeight = Math.max(1, dims[1]);
				this.isGraphical = true;
				callbacks.onScreenSize?.(this.nativeWidth, this.nativeHeight, true);
			}
		});
		emu.add_listener('screen-set-size-text', (dims: unknown) => {
			if (Array.isArray(dims) && typeof dims[0] === 'number' && typeof dims[1] === 'number') {
				this.nativeWidth = Math.max(1, dims[0] * 9);
				this.nativeHeight = Math.max(1, dims[1] * 16);
				this.isGraphical = false;
				callbacks.onScreenSize?.(this.nativeWidth, this.nativeHeight, false);
			}
		});
		emu.add_listener('serial0-output-byte', (byte: unknown) => {
			if (typeof byte === 'number') {
				callbacks.onSerialChar?.(0, byte & 0xFF);
			}
		});
		emu.add_listener('mouse-enable', (enabled: unknown) => {
			callbacks.onMouseIntegration?.(Boolean(enabled));
		});
		emu.add_listener('ide-read-start', () => {
			this.diskReads++;
			callbacks.onDiskActivity?.('hd', 'read');
		});
		emu.add_listener('ide-write-end', () => {
			this.diskWrites++;
			callbacks.onDiskActivity?.('hd', 'write');
		});
		emu.add_listener('net0-send', () => {
			callbacks.onNetActivity?.('tx');
		});
		emu.add_listener('eth-receive-end', () => {
			callbacks.onNetActivity?.('rx');
		});

		if (typeof document !== 'undefined') {
			this.onPointerLockListener = () => {
				const locked =
					document.pointerLockElement !== null &&
					(document.pointerLockElement === this.canvasEl ||
						document.pointerLockElement === this.screenEl ||
						document.pointerLockElement === this.screenRoot);
				if (locked !== this.pointerLocked) {
					this.pointerLocked = locked;
					this.callbacks.onPointerLockChange?.(locked);
				}
			};
			document.addEventListener('pointerlockchange', this.onPointerLockListener);
		}
	}

	async stop(): Promise<void> {
		if (!this.emulator) return;
		this.running = false;
		this.paused = false;
		await this.emulator.stop();
		if (activeVmSessions.get(this.vmId) === this) {
			vibeBoxStore.setState(this.vmId, 'powered-off');
		}
		this.callbacks.onStopped?.();
	}

	async pause(): Promise<void> {
		if (!this.emulator || this.paused) return;
		this.paused = true;
		await this.emulator.stop();
		if (activeVmSessions.get(this.vmId) === this) {
			vibeBoxStore.setState(this.vmId, 'paused');
		}
	}

	resume(): void {
		if (!this.emulator) return;
		this.paused = false;
		this.running = true;
		this.emulator.run();
		if (activeVmSessions.get(this.vmId) === this) {
			vibeBoxStore.setState(this.vmId, 'running');
		}
	}

	reset(): void {
		this.emulator?.restart();
	}

	restart(): void {
		this.emulator?.restart();
	}

	acpiShutdown(): void {
		// Send ACPI power-button scancode sequence or cleanly stop if unavailable.
		void this.stop();
	}

	focus(): void {
		this.canvasEl?.focus?.();
	}

	async sendCtrlAltDel(): Promise<void> {
		// Left Ctrl (0x1D) + Left Alt (0x38) + Delete (0xE0 0x53) down, then break codes.
		await this.sendScancodes([0x1D, 0x38, 0xE0, 0x53, 0xE0, 0xD3, 0xB8, 0x9D]);
	}

	async sendCtrlAltBackspace(): Promise<void> {
		await this.sendScancodes([0x1D, 0x38, 0x0E, 0x8E, 0xB8, 0x9D]);
	}

	async sendScancodes(codes: number[]): Promise<void> {
		if (!this.emulator || codes.length === 0) return;
		this.emulator.keyboard_send_scancodes(codes);
	}

	async sendText(text: string): Promise<void> {
		if (!this.emulator || !text) return;
		this.emulator.keyboard_send_text(text);
	}

	sendSerial(data: string): void {
		if (!this.emulator || !data) return;
		this.emulator.serial0_send?.(data);
	}

	getInstructionCounter(): number {
		if (typeof this.emulator?.get_instruction_counter === 'function') {
			return this.emulator.get_instruction_counter();
		}
		return this.emulator?.v86?.cpu?.instruction_counter ?? 0;
	}

	setKeyboardEnabled(enabled: boolean): void {
		this.emulator?.keyboard_set_status(enabled);
	}

	setMouseEnabled(enabled: boolean): void {
		this.emulator?.mouse_set_status(enabled);
	}

	setMouseIntegration(enabled: boolean): void {
		this.emulator?.mouse_set_status(enabled);
	}

	lockMouse(): void {
		this.emulator?.lock_mouse();
	}

	unlockMouse(): void {
		if (typeof document !== 'undefined' && document.pointerLockElement) {
			try {
				document.exitPointerLock?.();
			} catch {
				// ignore pointer lock release errors
			}
		}
	}

	isPointerLocked(): boolean {
		return this.pointerLocked;
	}

	setAudioMuted(muted: boolean): void {
		this.audioMuted = muted;
		this.emulator?.speaker_adapter?.mixer?.set_volume?.(muted ? 0 : 1);
	}

	setCableConnected(connected: boolean): void {
		this.cableConnected = connected;
		if (!connected) {
			this.emulator?.network_adapter?.destroy?.();
		}
	}

	setFocused(focused: boolean): void {
		this.emulator?.keyboard_set_status(focused);
	}

	setVisible(_visible: boolean): void {
		// v86 renders directly to its attached DOM canvas; visibility is controlled by container CSS.
	}

	setScale(mode: 'fit' | 'fill' | 'fixed', scale = 1): void {
		if (!this.canvasEl) return;
		if (mode === 'fill') {
			this.canvasEl.style.width = '100%';
			this.canvasEl.style.height = '100%';
			this.canvasEl.style.objectFit = 'fill';
		} else if (mode === 'fixed') {
			this.canvasEl.style.width = `${Math.round(this.nativeWidth * scale)}px`;
			this.canvasEl.style.height = `${Math.round(this.nativeHeight * scale)}px`;
			this.canvasEl.style.objectFit = 'contain';
		} else {
			this.canvasEl.style.width = '100%';
			this.canvasEl.style.height = '100%';
			this.canvasEl.style.objectFit = 'contain';
		}
	}

	getNativeDisplaySize(): { width: number; height: number; isGraphical: boolean } {
		return {
			width: this.nativeWidth,
			height: this.nativeHeight,
			isGraphical: this.isGraphical,
		};
	}

	getInstance(): unknown {
		return this.emulator;
	}

	isRunning(): boolean {
		return this.running;
	}

	isPaused(): boolean {
		return this.paused;
	}

	isAudioMuted(): boolean {
		return this.audioMuted;
	}

	isCableConnected(): boolean {
		return this.cableConnected;
	}

	isRemote(): boolean {
		return false;
	}

	capturePreview(): string | null {
		return this.captureScreenshot();
	}

	captureScreenshot(): string | null {
		if (!this.canvasEl || this.canvasEl.width === 0 || this.canvasEl.height === 0) {
			return null;
		}
		try {
			return this.canvasEl.toDataURL('image/png');
		} catch {
			return null;
		}
	}

	async saveState(): Promise<ArrayBuffer> {
		if (!this.emulator) {
			throw new Error('v86 session is not started');
		}
		return await this.emulator.save_state();
	}

	async restoreState(buf: ArrayBuffer): Promise<void> {
		if (!this.emulator) {
			throw new Error('v86 session is not started');
		}
		if (!isValidV86StateBuffer(buf)) {
			throw new Error('Invalid v86/v86_64 snapshot format: expected v86 state header or zstd .bin.zst image.');
		}
		await this.emulator.restore_state(buf.slice(0));
		this.hleBridge.refreshMemoryViews();
	}

	getStats(): VmSessionStats {
		return {
			running: this.running,
			paused: this.paused,
			startedAt: this.startedAt,
			uptimeMs: this.startedAt !== null ? Math.max(0, Date.now() - this.startedAt) : 0,
			memoryMb: this.config.memoryMb,
			cpuCount: 1,
			engine: this.engine,
			net: this.hleBridge.getNetworkStats(),
			diskReads: this.diskReads,
			diskWrites: this.diskWrites,
		};
	}

	async destroy(): Promise<void> {
		if (this.readyWatchdog !== null) {
			clearTimeout(this.readyWatchdog);
			this.readyWatchdog = null;
		}
		if (this.onPointerLockListener && typeof document !== 'undefined') {
			document.removeEventListener('pointerlockchange', this.onPointerLockListener);
			this.onPointerLockListener = null;
		}
		this.hleBridge.detach();
		const emu = this.emulator;
		this.emulator = null;
		this.usingWorker = false;
		this.running = false;
		this.paused = false;
		const wasActive = activeVmSessions.get(this.vmId) === this;
		if (wasActive) {
			activeVmSessions.delete(this.vmId);
		}
		if (emu) {
			try {
				await emu.destroy();
			} catch {
				// ignore teardown errors
			}
		}
		if (wasActive && !activeVmSessions.has(this.vmId)) {
			vibeBoxStore.setState(this.vmId, 'powered-off');
		}
		if (this.screenEl && this.screenEl.parentElement) {
			this.screenEl.parentElement.removeChild(this.screenEl);
		}
		this.screenEl = null;
		this.canvasEl = null;
		this.screenRoot = null;
		this.callbacks.onKilled?.();
	}
}

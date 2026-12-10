// v86 emulator bridge for vibeBox (https://github.com/copy/v86, BSD 2-Clause; vendored in scripts/v86/).
// Supports multiple concurrent independent V86Session instances with per-VM network, audio, disk and state controls.
import type { BrowserHost } from '../types';
import { assetUrl } from '../types';
import { stompFetch } from '../browser';
import { pinnedFile, v86Core, v86Images } from '../v86files';
import type { HostFetch } from '../v86files';
import { DEFAULT_WISP_RELAY, vibeBoxStore } from './model';
import type { VirtualNetwork, VmConfig, VmNetworkAdapter, VmStorageSlot } from './model';
import { attachV86Network } from './network';
import type { AttachedV86Network, NetworkTelemetry, V86Bus } from './network';
import { activeVmSessions } from './session';
import type { VmProcessMeta, VmSession } from './session';
import {
	registerHostProcess,
	unregisterHostProcess,
	type HostProcessTelemetry,
} from '../hostProcessRegistry';

export interface V86DiskOption {
	url?: string;
	buffer?: ArrayBuffer;
	size?: number;
	async?: boolean;
	fixed_chunk_size?: number;
	use_parts?: boolean;
}

export interface V86Options {
	wasm_path?: string;
	wasm_fn?: (imports: WebAssembly.Imports) => Promise<WebAssembly.Exports>;
	bios: { url: string } | { buffer: ArrayBuffer };
	vga_bios: { url: string } | { buffer: ArrayBuffer };
	screen_container: HTMLElement;
	screen: { use_graphical_text: boolean; scale: number };
	memory_size: number;
	vga_memory_size: number;
	boot_order?: number;
	acpi?: boolean;
	fastboot?: boolean;
	bootmenu?: boolean;
	disable_speaker?: boolean;
	uart1?: boolean;
	uart2?: boolean;
	uart3?: boolean;
	fda?: V86DiskOption;
	hda?: V86DiskOption;
	cdrom?: V86DiskOption;
	initial_state?: { url: string };
	network_relay_url?: string;
	net_device?: { type: 'ne2k' | 'virtio'; relay_url?: string };
	preserve_mac_from_state_image?: boolean;
	autostart: boolean;
}

export interface V86InternalRunner {
	cpu?: { mem8?: Uint8Array };
	yield?: (delay: number, tick: number) => void;
	yield_callback?: (tick: number) => void;
}

export interface V86Instance {
	bus?: V86Bus;
	v86?: V86InternalRunner;
	add_listener(name: string, listener: (event: unknown) => void): void;
	remove_listener?(name: string, listener: (event: unknown) => void): void;
	stop(): void | Promise<void>;
	run(): void;
	restart(): void;
	destroy(): void | Promise<void>;
	speaker_adapter?: {
		audio_context?: AudioContext | null;
		dac?: { node_processor?: AudioWorkletNode | null } | null;
	};
	is_running(): boolean;
	get_instruction_counter?(): number;
	keyboard_set_status(enabled: boolean): void;
	keyboard_send_text(text: string): Promise<void>;
	keyboard_send_scancodes(scancodes: number[]): Promise<void>;
	serial0_send?(data: string): void;
	serial_send_bytes?(port: number, data: Uint8Array): void;
	mouse_set_status(enabled: boolean): void;
	lock_mouse(): void | Promise<void>;
	read_memory?(offset: number, length: number): Uint8Array;
	write_memory?(data: Uint8Array, offset: number): void;
	save_state(): Promise<ArrayBuffer>;
	restore_state(buffer: ArrayBuffer): Promise<void>;
}

export type V86Constructor = new (options: V86Options) => V86Instance;

export type ClockKind = 'day1980' | 'sec' | 'negsec' | 'ns' | 'negns';

export interface MachineState {
	file: string;
	integrity: string;
	image: string;
	imageSha256: string;
	disk: 'fda' | 'hda' | 'cdrom';
	savedAt: number;
	clock: Partial<Record<ClockKind, number[]>>;
	bda: boolean;
}

interface StateManifest {
	core: Record<string, string>;
	options: { memory_size: number; vga_memory_size: number };
	machines: Record<string, MachineState>;
}

interface StreamedState {
	file: string;
	integrity: string;
	url: string;
	size: number;
	savedAt: number;
}

type StreamedManifest = Omit<StateManifest, 'machines'> & { machines: Record<string, StreamedState> };

const v86Base = (): string => assetUrl('/scripts/v86/');
const SANDBOX_ORIGIN = 'https://vibeos.yeetahyeetah.workers.dev';
const SANDBOX_RUNNER_URL = `${SANDBOX_ORIGIN}/vm-runner`;
const SANDBOX_READY_TIMEOUT_MS = 4000;
const SANDBOXP_MOUSE_OFFSET = 0x02320008;
const SANDBOXP_MOUSE_BUFFER_SIZE = 9;
const SANDBOXP_CURSOR_OFFSET = 0x023243e4;
const SANDBOXP_CURSOR_BUFFER_SIZE = 10;
const V86_UNACCEL_STEP = 3;
const V86_STATE_MAGIC = 0x86768676;
const ZSTD_STATE_MAGIC = 0xfd2fb528;
const VIBEDOS_SNAPSHOT_ERROR =
	'Cannot restore a vibeDOS snapshot into the v86 backend. Switch the VM backend to vibeDOS in Settings or cold boot.';

function isVibeDosStateUrl(url?: string): boolean {
	return Boolean(url && /\.vds(\.br)?(\?|$)/i.test(url));
}

function isStateImageFile(fileName: string | undefined, stateUrl: string | undefined): boolean {
	if (!fileName || !stateUrl) return false;
	if (fileName === stateUrl) return true;
	const tail = stateUrl.split('/').pop();
	return Boolean(tail && (fileName === tail || fileName.endsWith(`/${tail}`)));
}

function hasVds1Magic(buf: ArrayBuffer): boolean {
	if (buf.byteLength < 4) return false;
	const hdr = new Uint8Array(buf, 0, 4);
	return hdr[0] === 0x56 && hdr[1] === 0x44 && hdr[2] === 0x53 && hdr[3] === 0x31;
}

function hasV86OrZstdMagic(buf: ArrayBuffer): boolean {
	if (buf.byteLength < 4) return false;
	const magic = new DataView(buf, 0, 4).getUint32(0, true);
	return magic === V86_STATE_MAGIC || magic === ZSTD_STATE_MAGIC;
}

async function rejectIfVibeDosSnapshot(buf: ArrayBuffer): Promise<void> {
	if (hasVds1Magic(buf)) {
		throw new Error(VIBEDOS_SNAPSHOT_ERROR);
	}
	if (!hasV86OrZstdMagic(buf) && buf.byteLength >= 4) {
		try {
			const { brotliDecode } = await import('../../dos/brotliDecode');
			const decoded = brotliDecode(new Uint8Array(buf));
			if (
				decoded.byteLength >= 4 &&
				decoded[0] === 0x56 &&
				decoded[1] === 0x44 &&
				decoded[2] === 0x53 &&
				decoded[3] === 0x31
			) {
				throw new Error(VIBEDOS_SNAPSHOT_ERROR);
			}
		} catch (error) {
			if (error instanceof Error && error.message === VIBEDOS_SNAPSHOT_ERROR) {
				throw error;
			}
		}
	}
}

function hasSandboXpMouseBuffer(bytes: Uint8Array, offset = 0): boolean {
	if (bytes.length < offset + SANDBOXP_MOUSE_BUFFER_SIZE) return false;
	let i = 0;
	let xDigits = 0;
	while (i < SANDBOXP_MOUSE_BUFFER_SIZE) {
		const c = bytes[offset + i];
		if (c >= 0x30 && c <= 0x39) {
			xDigits++;
			i++;
		} else {
			break;
		}
	}
	if (xDigits < 1 || xDigits > 4 || i >= SANDBOXP_MOUSE_BUFFER_SIZE) return false;
	if (bytes[offset + i] !== 0x78) return false; // ASCII 'x'
	i++;
	let yDigits = 0;
	while (i < SANDBOXP_MOUSE_BUFFER_SIZE) {
		const c = bytes[offset + i];
		if (c >= 0x30 && c <= 0x39) {
			yDigits++;
			i++;
		} else {
			break;
		}
	}
	if (yDigits < 1 || yDigits > 4) return false;
	while (i < SANDBOXP_MOUSE_BUFFER_SIZE) {
		if (bytes[offset + i] !== 0) return false;
		i++;
	}
	return true;
}

function encodeSandboXpMouseCoords(gx: number, gy: number): Uint8Array {
	const x = Math.max(0, Math.min(9999, Math.round(gx)));
	const y = Math.max(0, Math.min(9999, Math.round(gy)));
	const str = `${x}x${y}`;
	const buf = new Uint8Array(SANDBOXP_MOUSE_BUFFER_SIZE);
	const len = Math.min(str.length, SANDBOXP_MOUSE_BUFFER_SIZE);
	for (let i = 0; i < len; i++) {
		buf[i] = str.charCodeAt(i) & 0x7f;
	}
	return buf;
}

function shouldUseCrossOriginRunner(): boolean {
	if (hostNetwork) return false;
	return location.hostname === 'vibeos.fracit.al';
}

let v86ScriptPromise: Promise<void> | null = null;
let relayInstalled = false;
let hostNetwork: HostFetch | null = null;
let hostRelay: string | null = null;
let stateManifest: Promise<StateManifest | null> | null = null;
let streamedManifest: Promise<StreamedManifest | null> | null = null;

export const quietAudio = new WeakSet<AudioContext>();

export const setEmulatorHost = (host: BrowserHost): void => {
	hostNetwork = host.fetch ?? null;
	hostRelay = host.relay ?? null;
};

// v86's speaker loads its DAC's AudioWorklet module with addModule().then() and no rejection
// handler, and v86's destroy() closes the AudioContext. A context closed while the module is
// still loading rejects that promise uncaught, so wait until node_processor is set (at most 5 s).
export const speakerLoaded = async (vm: V86Instance): Promise<void> => {
	const dac = vm.speaker_adapter?.dac;
	if (!dac || !('node_processor' in dac) || !vm.speaker_adapter?.audio_context) return;
	const end = Date.now() + 5000;
	while (!dac.node_processor && Date.now() < end) {
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
};

function getV86(): V86Constructor | undefined {
	return (window as Window & { V86?: V86Constructor }).V86;
}

function appendScript(url: string): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		const script = document.createElement('script');
		script.src = url;
		script.onload = () => resolve();
		script.onerror = () => reject(new Error(`Could not load ${url}`));
		document.head.appendChild(script);
	});
}

async function appendPinnedCore(network: HostFetch): Promise<void> {
	const bytes = await pinnedFile(v86Core.script, network);
	const url = URL.createObjectURL(new Blob([bytes], { type: 'text/javascript' }));
	try {
		await appendScript(url);
	} finally {
		URL.revokeObjectURL(url);
	}
}

export async function ensureV86(): Promise<V86Constructor> {
	if (!getV86()) {
		v86ScriptPromise ??= (hostNetwork ? appendPinnedCore(hostNetwork) : appendScript(`${v86Base()}libv86.js`)).catch(
			(error: unknown) => {
				v86ScriptPromise = null;
				throw error;
			}
		);
		await v86ScriptPromise;
	}
	const constructor = getV86();
	if (!constructor) throw new Error('The v86 emulator core is missing');
	return constructor;
}

async function remoteFetch(): Promise<(url: string, init: RequestInit) => Promise<Response>> {
	const network = hostNetwork;
	if (network) {
		return (url, init) =>
			network(url, {
				method: init.method,
				headers: init.headers as Record<string, string> | undefined,
				signal: init.signal ?? undefined,
			});
	}
	return (url, init) =>
		stompFetch(url, {
			method: init.method,
			headers: init.headers as Record<string, string> | undefined,
			body: init.body,
			signal: init.signal ?? undefined,
		});
}

export function installCopyShRelay(): void {
	if (relayInstalled) return;
	const NativeXHR = window.XMLHttpRequest;
	const matchesRelayedHost = (url: string): boolean => {
		try {
			return ['copy.sh', 'i.copy.sh', 'c.copy.sh', 'pixelsuft.github.io'].includes(
				new URL(url, location.href).hostname
			);
		} catch {
			return false;
		}
	};
	// SandboXP hosts sparse partfiles at xp_out/xp-<start>.img (trailing zeros stripped),
	// whereas v86's AsyncXHRPartfileBuffer requests xp-<start>-<end>.img.
	// Route through Wisp (remoteFetch) so it works under COEP and behind network filters.
	const parseSandboXpChunk = (url: string): { chunkUrl: string; padToBytes: number } | null => {
		try {
			const parsed = new URL(url, location.href);
			if (parsed.hostname !== 'pixelsuft.github.io') return null;
			const m = parsed.pathname.match(/^(.*\/xp)-(\d+)-(\d+)(\.img)$/i);
			if (!m) return null;
			const start = Number(m[2]);
			const end = Number(m[3]);
			const padToBytes = Math.max(0, end - start);
			parsed.pathname = `${m[1]}-${m[2]}${m[4]}`;
			return { chunkUrl: parsed.href, padToBytes };
		} catch {
			return null;
		}
	};
	const setState = (xhr: XMLHttpRequest, values: Record<string, unknown>) => {
		for (const [name, value] of Object.entries(values)) {
			Object.defineProperty(xhr, name, { value, configurable: true, writable: true });
		}
	};
	const trigger = (xhr: XMLHttpRequest, name: string, progress?: ProgressEventInit) => {
		xhr.dispatchEvent(progress ? new ProgressEvent(name, progress) : new Event(name));
	};
	const PatchedXHR = function (): XMLHttpRequest {
		const xhr = new NativeXHR();
		const originalOpen = xhr.open.bind(xhr) as (...args: unknown[]) => void;
		const originalHeader = xhr.setRequestHeader.bind(xhr);
		const originalSend = xhr.send.bind(xhr);
		const originalAbort = xhr.abort.bind(xhr);
		const originalResponseHeader = xhr.getResponseHeader.bind(xhr);
		const originalResponseHeaders = xhr.getAllResponseHeaders.bind(xhr);
		const origResponseTypeDesc = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'responseType');
		let customResponseType = '';
		let request: {
			method: string;
			url: string;
			padToBytes: number;
			headers: Record<string, string>;
			abort: AbortController;
			response?: Response;
		} | null = null;
		Object.defineProperty(xhr, 'responseType', {
			configurable: true,
			get: () => (request ? customResponseType : origResponseTypeDesc?.get?.call(xhr) ?? customResponseType),
			set: (val: unknown) => {
				customResponseType = String(val ?? '');
				if (!request && origResponseTypeDesc?.set) {
					try {
						origResponseTypeDesc.set.call(xhr, val);
					} catch {
						// Ignore if native XHR state disallows setting responseType.
					}
				}
			},
		});
		(xhr as XMLHttpRequest & { open: (...args: unknown[]) => void }).open = (
			method: unknown,
			url: unknown,
			...args: unknown[]
		) => {
			const rawUrl = String(url);
			const sandboXp = parseSandboXpChunk(rawUrl);
			const isRelayed = Boolean(sandboXp) || matchesRelayedHost(rawUrl);
			if (!isRelayed) {
				request = null;
				originalOpen(method, url, ...args);
				return;
			}
			if (args[0] === false) throw new Error('Synchronous requests are unavailable for streamed VM disks');
			request = {
				method: String(method).toUpperCase(),
				url: sandboXp ? sandboXp.chunkUrl : new URL(rawUrl, location.href).href,
				padToBytes: sandboXp ? sandboXp.padToBytes : 0,
				headers: {},
				abort: new AbortController(),
			};
			setState(xhr, { readyState: 1, status: 0, response: null, responseURL: request.url });
			trigger(xhr, 'readystatechange');
		};
		xhr.setRequestHeader = (name, value) => {
			if (!request) return originalHeader(name, value);
			if (name.toLowerCase() !== 'x-accept-encoding') request.headers[name] = value;
		};
		xhr.getResponseHeader = (name) =>
			request ? request.response?.headers.get(name) ?? null : originalResponseHeader(name);
		xhr.getAllResponseHeaders = () =>
			request
				? [...(request.response?.headers.entries() ?? [])].map(([key, value]) => `${key}: ${value}`).join('\r\n')
				: originalResponseHeaders();
		xhr.abort = () => {
			if (!request) return originalAbort();
			request.abort.abort();
			trigger(xhr, 'abort');
			trigger(xhr, 'loadend');
		};
		xhr.send = (body) => {
			if (!request) return originalSend(body);
			const item = request;
			void (async () => {
				try {
					const relayed = await remoteFetch();
					if (item.abort.signal.aborted) return;
					const requestBody = body instanceof Document ? new XMLSerializer().serializeToString(body) : body;
					const response = await relayed(item.url, {
						method: item.method,
						headers: { 'Accept-Encoding': 'identity', ...item.headers },
						body: requestBody ?? undefined,
						signal: item.abort.signal,
					});
					item.response = response;
					setState(xhr, { readyState: 2, status: response.status, statusText: response.statusText });
					trigger(xhr, 'readystatechange');
					const total = Number(response.headers.get('content-length')) || 0;
					const chunks: Uint8Array[] = [];
					let loaded = 0;
					if (response.body) {
						const reader = response.body.getReader();
						for (;;) {
							const part = await reader.read();
							if (part.done) break;
							chunks.push(part.value);
							loaded += part.value.byteLength;
							trigger(xhr, 'progress', { lengthComputable: total > 0, loaded, total });
						}
					}
					if (item.abort.signal.aborted) return;
					const outLen = item.padToBytes > loaded ? item.padToBytes : loaded;
					const bytes = new Uint8Array(outLen);
					let offset = 0;
					for (const chunk of chunks) {
						bytes.set(chunk, offset);
						offset += chunk.byteLength;
					}
					const text = () => new TextDecoder().decode(bytes);
					const rtype = customResponseType || '';
					const result: unknown =
						rtype === 'json'
							? JSON.parse(text())
							: rtype === 'text' || rtype === ''
								? text()
								: rtype === 'blob'
									? new Blob([bytes])
									: bytes.buffer;
					setState(xhr, {
						readyState: 4,
						response: result,
						responseText: typeof result === 'string' ? result : undefined,
					});
					trigger(xhr, 'readystatechange');
					trigger(xhr, 'load');
					trigger(xhr, 'loadend');
				} catch (error) {
					if (item.abort.signal.aborted) return;
					console.error('v86 disk relay:', item.url, error);
					setState(xhr, { readyState: 4, status: 0 });
					trigger(xhr, 'readystatechange');
					trigger(xhr, 'error');
					trigger(xhr, 'loadend');
				}
			})();
		};
		return xhr;
	} as unknown as typeof XMLHttpRequest;
	PatchedXHR.prototype = NativeXHR.prototype;
	window.XMLHttpRequest = PatchedXHR;
	relayInstalled = true;
}

export const guestRelay = (url?: string): string | undefined => {
	const relay = hostNetwork ? hostRelay : url || DEFAULT_WISP_RELAY;
	return relay && /^wss?:/i.test(relay)
		? relay.replace(/^wss:/i, 'wisps:').replace(/^ws:/i, 'wisp:')
		: undefined;
};

// SeaBIOS CMOS boot order encoding: 1 = fda, 2 = hda, 3 = cdrom (nibble 0 = first, 1 = second, 2 = third).
export function computeBootOrder(order: ('fda' | 'cdrom' | 'hda')[]): number {
	const codeOf = (dev: 'fda' | 'cdrom' | 'hda'): number => (dev === 'fda' ? 1 : dev === 'hda' ? 2 : 3);
	const list: ('fda' | 'cdrom' | 'hda')[] = order.length > 0 ? order : ['fda', 'hda', 'cdrom'];
	let value = 0;
	for (let i = 0; i < Math.min(3, list.length); i++) {
		value |= codeOf(list[i]) << (i * 4);
	}
	return value;
}

async function resolveStorageSlot(slot: VmStorageSlot | undefined): Promise<V86DiskOption | undefined> {
	if (!slot || slot.source === 'none') return undefined;
	if (slot.source === 'upload' && slot.uploadId) {
		const entry = vibeBoxStore.uploadedFiles.get(slot.uploadId);
		if (!entry) throw new Error(`Uploaded disk image "${slot.label}" is no longer in memory`);
		return { buffer: entry.buffer.slice(0), size: entry.buffer.byteLength };
	}
	if (slot.source === 'remote' && slot.url) {
		return {
			url: slot.url,
			...(slot.size !== undefined ? { size: slot.size } : {}),
			...(slot.async !== undefined ? { async: slot.async } : {}),
			...(slot.fixedChunkSize !== undefined ? { fixed_chunk_size: slot.fixedChunkSize } : {}),
			...(slot.useParts !== undefined ? { use_parts: slot.useParts } : {}),
		};
	}
	if (slot.source === 'preset') {
		const imageName = slot.image || slot.label;
		if (!imageName) return undefined;
		if (!hostNetwork) {
			return {
				url: `${v86Base()}images/${imageName}`,
				...(slot.size !== undefined ? { size: slot.size } : {}),
			};
		}
		const pinned = v86Images[imageName];
		if (!pinned) throw new Error(`${imageName} is not a pinned image`);
		return {
			buffer: await pinnedFile(pinned, hostNetwork),
			...(slot.size !== undefined ? { size: slot.size } : {}),
		};
	}
	return undefined;
}

export async function machineFiles(
	config: VmConfig
): Promise<Pick<V86Options, 'bios' | 'vga_bios' | 'wasm_path' | 'wasm_fn' | 'fda' | 'hda' | 'cdrom'>> {
	const [fda, hda, cdrom] = await Promise.all([
		resolveStorageSlot(config.storage.fda),
		resolveStorageSlot(config.storage.hda),
		resolveStorageSlot(config.storage.cdrom),
	]);
	const disks = { ...(fda && { fda }), ...(hda && { hda }), ...(cdrom && { cdrom }) };
	if (!hostNetwork) {
		const base = v86Base();
		return {
			wasm_path: `${base}v86.wasm`,
			bios: { url: `${base}bios/seabios.bin` },
			vga_bios: { url: `${base}bios/vgabios.bin` },
			...disks,
		};
	}
	const [wasm, bios, vgaBios] = await Promise.all([
		pinnedFile(v86Core.wasm, hostNetwork),
		pinnedFile(v86Core.bios, hostNetwork),
		pinnedFile(v86Core.vgaBios, hostNetwork),
	]);
	return {
		wasm_fn: async (imports) => (await WebAssembly.instantiate(wasm, imports)).instance.exports,
		bios: { buffer: bios },
		vga_bios: { buffer: vgaBios },
		...disks,
	};
}

function isStreamedConfig(config: VmConfig): boolean {
	return (
		config.storage.fda?.source === 'remote' ||
		config.storage.hda?.source === 'remote' ||
		config.storage.cdrom?.source === 'remote' ||
		Boolean(config.stateImageUrl)
	);
}

export async function machineState(
	presetKey: string,
	config: VmConfig
): Promise<{ entry: MachineState; data: ArrayBuffer } | null> {
	if (hostNetwork || isStreamedConfig(config)) return null;
	stateManifest ??= fetch(`${v86Base()}states/states.json`)
		.then((response) => (response.ok ? (response.json() as Promise<StateManifest>) : null))
		.catch(() => null);
	const manifest = await stateManifest;
	const entry = manifest?.machines[presetKey];
	if (!manifest || !entry) return null;
	const pinned = v86Images[entry.image];
	const diskSlot = config.storage[entry.disk];
	const diskImage = diskSlot?.source === 'preset' ? diskSlot.image || diskSlot.label : undefined;
	const matches =
		manifest.core['libv86.js'] === v86Core.script.sha256 &&
		manifest.core['v86.wasm'] === v86Core.wasm.sha256 &&
		manifest.core['seabios.bin'] === v86Core.bios.sha256 &&
		manifest.core['vgabios.bin'] === v86Core.vgaBios.sha256 &&
		manifest.options.memory_size === config.memoryMb * 1024 * 1024 &&
		manifest.options.vga_memory_size === config.vgaMemoryMb * 1024 * 1024 &&
		diskImage === entry.image &&
		pinned?.sha256 === entry.imageSha256;
	if (!matches) {
		console.warn(`v86: the saved state of ${config.name} was made with other files, starting it cold`);
		return null;
	}
	try {
		const response = await fetch(`${v86Base()}states/${entry.file}`, { integrity: entry.integrity });
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		return { entry, data: await response.arrayBuffer() };
	} catch (error) {
		console.warn(`v86: cannot fetch the saved state of ${config.name}, starting it cold`, error);
		return null;
	}
}

export async function streamedState(presetKey: string, config: VmConfig): Promise<ArrayBuffer | null> {
	if (hostNetwork || !isStreamedConfig(config)) return null;
	streamedManifest ??= fetch(`${v86Base()}states/streamed.json`)
		.then((response) => (response.ok ? (response.json() as Promise<StreamedManifest>) : null))
		.catch(() => null);
	const manifest = await streamedManifest;
	const entry = manifest?.machines[presetKey];
	if (!manifest || !entry) return null;
	const hda = config.storage.hda;
	const matches =
		manifest.core['libv86.js'] === v86Core.script.sha256 &&
		manifest.core['v86.wasm'] === v86Core.wasm.sha256 &&
		manifest.core['seabios.bin'] === v86Core.bios.sha256 &&
		manifest.core['vgabios.bin'] === v86Core.vgaBios.sha256 &&
		manifest.options.memory_size === config.memoryMb * 1024 * 1024 &&
		manifest.options.vga_memory_size === config.vgaMemoryMb * 1024 * 1024 &&
		hda?.source === 'remote' &&
		hda.url === entry.url &&
		hda.size === entry.size;
	if (!matches) {
		console.warn(`v86: the saved state of ${config.name} was made with other files, starting it cold`);
		return null;
	}
	try {
		const response = await fetch(`${v86Base()}states/${entry.file}`, { integrity: entry.integrity });
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		return await response.arrayBuffer();
	} catch (error) {
		console.warn(`v86: cannot fetch the saved state of ${config.name}, starting it cold`, error);
		return null;
	}
}

export function correctClock(vm: V86Instance, state: MachineState): void {
	const memory = vm.v86?.cpu?.mem8;
	if (!memory) return;
	const view = new DataView(memory.buffer, memory.byteOffset, memory.byteLength);
	const now = Date.now();
	const seconds = Math.round((now - state.savedAt) / 1000);
	const days = Math.floor(now / 86400000) - Math.floor(state.savedAt / 86400000);
	const ns = BigInt(seconds) * 1000000000n;
	const words = (kind: ClockKind): number[] =>
		(state.clock[kind] ?? []).filter((at) => at >= 0 && at + 8 <= memory.byteLength);
	for (const at of words('day1980')) view.setUint16(at, view.getUint16(at, true) + days, true);
	for (const at of words('sec')) view.setUint32(at, view.getUint32(at, true) + seconds, true);
	for (const at of words('negsec')) view.setInt32(at, view.getInt32(at, true) - seconds, true);
	for (const at of words('ns')) view.setBigInt64(at, view.getBigInt64(at, true) + ns, true);
	for (const at of words('negns')) view.setBigInt64(at, view.getBigInt64(at, true) - ns, true);
	if (state.bda) {
		view.setUint32(0x46c, Math.floor((((now / 1000) % 86400) * 1193180) / 65536), true);
		memory[0x470] = 0;
	}
}

export interface V86SessionCallbacks {
	onProgress?: (label: string, fraction: number) => void;
	onReady?: () => void;
	onError?: (msg: string) => void;
	onDiskActivity?: (drive: 'hd' | 'cd' | 'fd', kind: 'read' | 'write') => void;
	onNetActivity?: (dir: 'tx' | 'rx') => void;
	onMouseIntegration?: (enabled: boolean) => void;
	onScreenSize?: (width: number, height: number, isGraphical: boolean) => void;
	onSerialChar?: (port: number, byte: number) => void;
	onStopped?: () => void;
	onKilled?: () => void;
}

export interface V86SessionStats {
	running: boolean;
	paused: boolean;
	startedAt: number | null;
	uptimeMs: number;
	memoryMb: number;
	net: NetworkTelemetry;
	diskReads: number;
	diskWrites: number;
}

export class V86Session implements VmSession {
	readonly vmId: string;
	readonly config: VmConfig;
	readonly engine = 'v86' as const;

	private instance: V86Instance | null = null;
	private loadPromise: Promise<void> | null = null;
	private screenContainer: HTMLElement | null = null;
	private attachedNet: AttachedV86Network | null = null;
	private callbacks: V86SessionCallbacks = {};
	private generation = 0;
	private destroyed = false;
	private paused = false;
	private audioMuted = false;
	private startedAt: number | null = null;
	private diskReads = 0;
	private diskWrites = 0;
	private focused = true;
	private visible = true;
	private nativeWidth = 720;
	private nativeHeight = 400;
	private isGraphicalMode = false;
	private previewCanvas: HTMLCanvasElement | null = null;
	private previewCtx: CanvasRenderingContext2D | null = null;
	private pacerCleanup: (() => void) | null = null;
	private mouseBridgeCleanup: (() => void) | null = null;
	private vmwareAbsoluteMouse = false;
	private sandboXpMouseActive = false;
	private mouseEnabled = true;
	private syncedGuestX = 320;
	private syncedGuestY = 240;
	private lastUnlockedX: number | null = null;
	private lastUnlockedY: number | null = null;
	private lockedSubX = 0;
	private lockedSubY = 0;
	private remoteIframe: HTMLIFrameElement | null = null;
	private remoteActive = false;
	private remoteRunning = false;
	private remoteMessageHandler: ((event: MessageEvent) => void) | null = null;
	private remoteBusListeners = new Map<string, Set<(data: unknown) => void>>();
	private remoteReqId = 1;
	private pendingSaveState = new Map<number, { resolve: (buf: ArrayBuffer) => void; reject: (err: Error) => void }>();
	private pendingRestoreState = new Map<number, { resolve: () => void; reject: (err: Error) => void }>();
	private pendingRelayAborts = new Map<number, AbortController>();
	private lastPreviewDataUrl: string | null = null;
	private lastScreenshotDataUrl: string | null = null;
	private hostPid: number | null = null;
	private cpuUserMicros = 0;
	private cpuSystemMicros = 0;
	private lastCpuSampleMs = 0;
	private lastInsnCount = 0;
	private pacerBusyMs = 0;
	private lastActivityMs = 0;
	private readonly processMeta?: VmProcessMeta;

	constructor(config: VmConfig, processMeta?: VmProcessMeta) {
		this.vmId = config.id;
		this.config = config;
		this.processMeta = processMeta;
		this.audioMuted = !config.audioEnabled;
	}

	getInstance(): V86Instance | null {
		return this.instance;
	}

	isRunning(): boolean {
		return Boolean(this.instance?.is_running());
	}

	isPaused(): boolean {
		return this.paused;
	}

	isAudioMuted(): boolean {
		return this.audioMuted;
	}

	isCableConnected(): boolean {
		return this.attachedNet?.isCableConnected() ?? false;
	}

	isRemote(): boolean {
		return this.remoteActive;
	}

	async start(
		screenContainer: HTMLElement,
		callbacks: V86SessionCallbacks,
		options?: { cold?: boolean }
	): Promise<void> {
		this.callbacks = callbacks;
		this.screenContainer = screenContainer;
		this.destroyed = false;
		this.paused = false;
		const sequence = ++this.generation;

		if (this.instance) {
			await this.teardownInstance();
			if (this.destroyed || sequence !== this.generation) return;
		}

		runningSessions.set(this.vmId, this);
		vibeBoxStore.setState(this.vmId, 'running');
		this.registerProcess();
		this.callbacks.onProgress?.(`Loading ${this.config.name}...`, 0);

		try {
			const streamed = isStreamedConfig(this.config);
			if (streamed) {
				this.callbacks.onProgress?.(`Connecting to relay for ${this.config.name}...`, 0.05);
				await remoteFetch();
				installCopyShRelay();
			}

			const presetKey = this.config.presetKey;
			const cold = Boolean(options?.cold);
			const tryRemote = shouldUseCrossOriginRunner();
			const [remoteFrame, files, localState, streamedStateBuf] = await Promise.all([
				tryRemote ? this.mountRemoteRunner(screenContainer, sequence) : Promise.resolve(null),
				machineFiles(this.config),
				!cold && presetKey ? machineState(presetKey, this.config) : Promise.resolve(null),
				!cold && presetKey ? streamedState(presetKey, this.config) : Promise.resolve(null),
			]);
			if (this.destroyed || sequence !== this.generation) {
				if (remoteFrame) this.unmountRemoteIframe(remoteFrame, screenContainer);
				return;
			}

			const primaryAdapter = this.config.adapters[0];
			const adapterEnabled = Boolean(primaryAdapter?.enabled && primaryAdapter.attachment !== 'none');
			const networkDef =
				primaryAdapter && primaryAdapter.networkName
					? vibeBoxStore.getNetwork(primaryAdapter.networkName)
					: undefined;

			let relayUrl: string | undefined;
			if (adapterEnabled && primaryAdapter) {
				if (primaryAdapter.attachment === 'wisp-nat') {
					relayUrl = guestRelay(primaryAdapter.relayUrl);
				} else if (primaryAdapter.attachment === 'wisp-nat-network') {
					relayUrl = guestRelay(networkDef?.relayUrl || primaryAdapter.relayUrl);
				}
			}

			const diskForState = localState ? this.config.storage[localState.entry.disk] : undefined;
			const serialEnabled = (portNum: number): boolean =>
				Boolean(this.config.serialPorts.find((p) => p.port === portNum)?.enabled);

			const v86Options: V86Options = {
				...files,
				...(localState &&
					diskForState?.size && {
						[localState.entry.disk]: { buffer: new ArrayBuffer(diskForState.size), size: diskForState.size },
					}),
				screen_container: screenContainer,
				screen: {
					use_graphical_text: true,
					scale: Math.max(0.5, (this.config.scalePercent || 100) / 100),
				},
				memory_size: this.config.memoryMb * 1024 * 1024,
				vga_memory_size: this.config.vgaMemoryMb * 1024 * 1024,
				boot_order: computeBootOrder(this.config.bootOrder),
				acpi: this.config.acpi,
				fastboot: this.config.fastBoot,
				bootmenu: this.config.bootMenu,
				disable_speaker: !this.config.audioEnabled,
				uart1: serialEnabled(2),
				uart2: serialEnabled(3),
				uart3: serialEnabled(4),
				...(relayUrl ? { network_relay_url: relayUrl } : {}),
				...(adapterEnabled && primaryAdapter
					? {
							net_device: {
								type: primaryAdapter.type,
								...(relayUrl ? { relay_url: relayUrl } : {}),
							},
						}
					: {}),
				...(!cold &&
				this.config.stateImageUrl &&
				!isVibeDosStateUrl(this.config.stateImageUrl) &&
				!localState &&
				!streamedStateBuf
					? { initial_state: { url: this.config.stateImageUrl } }
					: {}),
				preserve_mac_from_state_image: this.config.preserveMacFromState ?? !streamed,
				autostart: !localState && !streamedStateBuf,
			};

			if (remoteFrame) {
				this.startRemoteSession(
					remoteFrame,
					screenContainer,
					callbacks,
					sequence,
					v86Options,
					primaryAdapter,
					networkDef,
					localState,
					streamedStateBuf
				);
				return;
			}

			const Constructor = await ensureV86();
			if (this.destroyed || sequence !== this.generation) return;

			const vm = new Constructor(v86Options);
			this.instance = vm;
			this.startedAt = Date.now();
			this.diskReads = 0;
			this.diskWrites = 0;
			this.vmwareAbsoluteMouse = false;
			this.sandboXpMouseActive = false;
			this.installMainThreadPacer(vm);
			this.installMouseBridge(vm, screenContainer);

			if (primaryAdapter) {
				this.attachedNet = attachV86Network(this.vmId, vm, primaryAdapter, networkDef, {
					onActivity: (dir) => {
						if (sequence === this.generation && !this.destroyed) {
							this.callbacks.onNetActivity?.(dir);
						}
					},
				});
			}

			this.loadPromise = new Promise<void>((resolve) => {
				vm.add_listener('emulator-loaded', () => resolve());
				vm.add_listener('download-error', () => resolve());
				setTimeout(resolve, 60000);
			});

			if (localState || streamedStateBuf) {
				let pendingState: ArrayBuffer | null = localState?.data ?? streamedStateBuf;
				vm.add_listener('emulator-loaded', () => {
					const saved = pendingState;
					pendingState = null;
					if (!saved || vm !== this.instance || sequence !== this.generation || this.destroyed) return;
					void (async () => {
						try {
							await vm.restore_state(saved);
							if (localState) correctClock(vm, localState.entry);
							vm.run();
						} catch (error) {
							console.warn(`v86: saved state of ${this.config.name} did not load, starting cold`, error);
							if (vm === this.instance && sequence === this.generation && !this.destroyed) {
								await this.start(screenContainer, callbacks, { cold: true });
							}
						}
					})();
				});
			}

			const syncCanvasSizeFromDom = (): void => {
				if (sequence !== this.generation || this.destroyed) return;
				const canvas = screenContainer.querySelector('canvas');
				if (canvas && canvas.style.display !== 'none' && canvas.width > 0 && canvas.height > 0) {
					if (this.nativeWidth !== canvas.width || this.nativeHeight !== canvas.height || !this.isGraphicalMode) {
						this.nativeWidth = canvas.width;
						this.nativeHeight = canvas.height;
						this.isGraphicalMode = true;
						this.callbacks.onScreenSize?.(canvas.width, canvas.height, true);
					}
				}
			};

			vm.add_listener('emulator-started', () => {
				if (sequence !== this.generation || this.destroyed) return;
				const audio = vm.speaker_adapter?.audio_context;
				if (audio && !quietAudio.has(audio)) {
					quietAudio.add(audio);
					const origResume = audio.resume.bind(audio);
					const origSuspend = audio.suspend.bind(audio);
					audio.resume = () => origResume().catch(() => {});
					audio.suspend = () => origSuspend().catch(() => {});
				}
				if (this.audioMuted && audio) {
					void audio.suspend();
				}
				this.paused = false;
				vibeBoxStore.setState(this.vmId, 'running');
				syncCanvasSizeFromDom();
				if (this.isSandboXp()) this.detectSandboXpMouseDriver(vm);
				this.callbacks.onReady?.();
			});

			vm.add_listener('emulator-ready', () => {
				if (sequence !== this.generation || this.destroyed) return;
				syncCanvasSizeFromDom();
				if (this.isSandboXp()) this.detectSandboXpMouseDriver(vm);
				this.callbacks.onReady?.();
			});

			vm.add_listener('emulator-stopped', () => {
				if (sequence !== this.generation || this.destroyed) return;
				this.paused = true;
				vibeBoxStore.setState(this.vmId, 'paused');
				this.callbacks.onStopped?.();
			});

			vm.add_listener('download-progress', (raw) => {
				if (sequence !== this.generation || this.destroyed) return;
				const event = raw as { total?: number; loaded?: number; file_name?: string };
				if (event.total && event.total > 0) {
					const fraction = Math.max(0, Math.min(1, (event.loaded ?? 0) / event.total));
					this.callbacks.onProgress?.(event.file_name ?? 'disk', fraction);
				}
			});

			vm.add_listener('download-error', (raw) => {
				if (sequence !== this.generation || this.destroyed) return;
				const event = raw as { file_name?: string };
				const fileName = event.file_name ?? 'disk';
				if (v86Options.initial_state?.url && isStateImageFile(event.file_name, v86Options.initial_state.url)) {
					console.warn(
						`v86: failed to download saved state ${fileName} for ${this.config.name}, falling back to cold boot`
					);
					this.callbacks.onProgress?.(`Saved state unavailable (${fileName}), falling back to cold boot...`, 0);
					void this.start(screenContainer, callbacks, { cold: true });
					return;
				}
				this.callbacks.onError?.(`Failed to download ${fileName}`);
			});

			const resolveIdeDrive = (raw: unknown): 'hd' | 'cd' => {
				if (Array.isArray(raw) && typeof raw[0] === 'number' && raw[0] === 1) return 'cd';
				if (!this.config.storage.hda && this.config.storage.cdrom) return 'cd';
				return 'hd';
			};

			vm.add_listener('ide-read-start', (raw) => {
				if (sequence !== this.generation || this.destroyed) return;
				this.diskReads++;
				this.callbacks.onDiskActivity?.(resolveIdeDrive(raw), 'read');
			});

			vm.add_listener('ide-read-end', (raw) => {
				if (sequence !== this.generation || this.destroyed) return;
				this.callbacks.onDiskActivity?.(resolveIdeDrive(raw), 'read');
			});

			vm.add_listener('ide-write-start', () => {
				if (sequence !== this.generation || this.destroyed) return;
				this.callbacks.onDiskActivity?.('hd', 'write');
			});

			vm.add_listener('ide-write-end', () => {
				if (sequence !== this.generation || this.destroyed) return;
				this.diskWrites++;
				this.callbacks.onDiskActivity?.('hd', 'write');
			});

			const handleGraphicalSize = (w: number, h: number): void => {
				this.nativeWidth = w;
				this.nativeHeight = h;
				this.isGraphicalMode = true;
				if (this.isSandboXp()) this.detectSandboXpMouseDriver(vm);
				this.callbacks.onScreenSize?.(w, h, true);
			};

			const handleTextSize = (cols: number, rows: number): void => {
				const canvas = screenContainer.querySelector('canvas');
				if (canvas && canvas.style.display !== 'none' && canvas.width > 0 && canvas.height > 0) {
					handleGraphicalSize(canvas.width, canvas.height);
					return;
				}
				this.nativeWidth = Math.max(320, cols * 9);
				this.nativeHeight = Math.max(200, rows * 16);
				this.isGraphicalMode = false;
				this.callbacks.onScreenSize?.(this.nativeWidth, this.nativeHeight, false);
			};

			// Current vendored libv86.js emits 'screen-set-size' with [w, h, bpp] (bpp === 0 means text mode).
			vm.add_listener('screen-set-size', (raw) => {
				if (sequence !== this.generation || this.destroyed) return;
				if (Array.isArray(raw) && typeof raw[0] === 'number' && typeof raw[1] === 'number' && raw[0] > 0 && raw[1] > 0) {
					const bpp = typeof raw[2] === 'number' ? raw[2] : 0;
					if (bpp > 0) {
						handleGraphicalSize(raw[0], raw[1]);
					} else {
						handleTextSize(raw[0], raw[1]);
					}
				}
			});

			vm.add_listener('screen-set-size-graphical', (raw) => {
				if (sequence !== this.generation || this.destroyed) return;
				if (Array.isArray(raw) && typeof raw[0] === 'number' && typeof raw[1] === 'number' && raw[0] > 0 && raw[1] > 0) {
					handleGraphicalSize(raw[0], raw[1]);
				}
			});

			vm.add_listener('screen-set-size-text', (raw) => {
				if (sequence !== this.generation || this.destroyed) return;
				if (Array.isArray(raw) && typeof raw[0] === 'number' && typeof raw[1] === 'number' && raw[0] > 0 && raw[1] > 0) {
					handleTextSize(raw[0], raw[1]);
				}
			});

			vm.add_listener('mouse-enable', (enabled) => {
				if (sequence !== this.generation || this.destroyed) return;
				this.callbacks.onMouseIntegration?.(Boolean(enabled));
			});

			vm.add_listener('vmware-absolute-mouse', (enabled) => {
				if (sequence !== this.generation || this.destroyed) return;
				this.vmwareAbsoluteMouse = Boolean(enabled);
			});

			for (let port = 0; port < 4; port++) {
				vm.add_listener(`serial${port}-output-byte`, (byte) => {
					if (sequence !== this.generation || this.destroyed) return;
					if (typeof byte === 'number') this.callbacks.onSerialChar?.(port, byte);
				});
			}
		} catch (error) {
			if (sequence === this.generation && !this.destroyed) {
				vibeBoxStore.setState(this.vmId, 'aborted');
				runningSessions.delete(this.vmId);
				this.unregisterProcess();
				const msg = error instanceof Error ? error.message : String(error);
				this.callbacks.onError?.(msg);
			}
		}
	}

	private postRemote(msg: Record<string, unknown>, transfer?: Transferable[]): void {
		const win = this.remoteIframe?.contentWindow;
		if (!win) return;
		try {
			if (transfer && transfer.length > 0) {
				win.postMessage(msg, SANDBOX_ORIGIN, transfer);
			} else {
				win.postMessage(msg, SANDBOX_ORIGIN);
			}
		} catch {
			// Ignore postMessage failures during teardown.
		}
	}

	private unmountRemoteIframe(iframe: HTMLIFrameElement, container: HTMLElement | null): void {
		if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
		if (!container) return;
		for (const child of Array.from(container.children)) {
			if (child instanceof HTMLElement && child.dataset.remoteHidden === 'true') {
				child.style.display = child.dataset.remotePrevDisplay ?? '';
				delete child.dataset.remoteHidden;
				delete child.dataset.remotePrevDisplay;
			}
		}
	}

	private mountRemoteRunner(screenContainer: HTMLElement, sequence: number): Promise<HTMLIFrameElement | null> {
		return new Promise<HTMLIFrameElement | null>((resolve) => {
			for (const child of Array.from(screenContainer.children)) {
				if (child instanceof HTMLElement && !child.classList.contains('vibebox-runner-frame')) {
					if (child.dataset.remoteHidden !== 'true') {
						child.dataset.remotePrevDisplay = child.style.display;
						child.dataset.remoteHidden = 'true';
						child.style.display = 'none';
					}
				}
			}

			const iframe = document.createElement('iframe');
			iframe.className = 'vibebox-runner-frame';
			iframe.src = SANDBOX_RUNNER_URL;
			iframe.setAttribute('allow', 'fullscreen');
			iframe.style.width = '100%';
			iframe.style.height = '100%';
			iframe.style.border = '0';
			iframe.style.display = 'block';
			iframe.style.background = '#000000';

			let settled = false;
			const finish = (ready: boolean): void => {
				if (settled) return;
				settled = true;
				window.clearTimeout(timer);
				window.removeEventListener('message', onReady);
				if (!ready || this.destroyed || sequence !== this.generation) {
					this.unmountRemoteIframe(iframe, screenContainer);
					resolve(null);
					return;
				}
				resolve(iframe);
			};

			const onReady = (event: MessageEvent): void => {
				if (event.origin !== SANDBOX_ORIGIN || event.source !== iframe.contentWindow) return;
				const data = event.data as { type?: string } | null;
				if (data && data.type === 'runner-ready') {
					finish(true);
				}
			};

			const timer = window.setTimeout(() => {
				console.warn('v86: sandbox VM runner timed out after 4s, falling back to in-process v86');
				finish(false);
			}, SANDBOX_READY_TIMEOUT_MS);

			iframe.addEventListener('error', () => finish(false), { once: true });
			window.addEventListener('message', onReady);
			screenContainer.style.width = '100%';
			screenContainer.style.height = '100%';
			screenContainer.style.transform = '';
			screenContainer.appendChild(iframe);
		});
	}

	private handleRemoteRelayFetch(msg: {
		reqId: number;
		method?: string;
		url?: string;
		headers?: Record<string, string>;
		body?: string | ArrayBuffer | null;
	}): void {
		const reqId = msg.reqId;
		if (typeof reqId !== 'number' || typeof msg.url !== 'string') return;
		const abort = new AbortController();
		this.pendingRelayAborts.set(reqId, abort);

		void (async () => {
			try {
				const relayed = await remoteFetch();
				if (abort.signal.aborted) return;
				const response = await relayed(msg.url!, {
					method: msg.method || 'GET',
					headers: { 'Accept-Encoding': 'identity', ...(msg.headers ?? {}) },
					body: msg.body ?? undefined,
					signal: abort.signal,
				});
				const total = Number(response.headers.get('content-length')) || 0;
				const chunks: Uint8Array[] = [];
				let loaded = 0;
				let lastProgressAt = 0;
				if (response.body) {
					const reader = response.body.getReader();
					for (;;) {
						const part = await reader.read();
						if (part.done) break;
						chunks.push(part.value);
						loaded += part.value.byteLength;
						const now = performance.now();
						if (now - lastProgressAt >= 120 || (total > 0 && loaded >= total)) {
							lastProgressAt = now;
							this.postRemote({ type: 'relay-fetch-progress', reqId, loaded, total });
						}
					}
				}
				if (abort.signal.aborted) return;
				const bytes = new Uint8Array(loaded);
				let offset = 0;
				for (const chunk of chunks) {
					bytes.set(chunk, offset);
					offset += chunk.byteLength;
				}
				this.pendingRelayAborts.delete(reqId);
				this.postRemote(
					{
						type: 'relay-fetch-result',
						reqId,
						ok: true,
						status: response.status,
						statusText: response.statusText,
						headers: [...response.headers.entries()],
						body: bytes.buffer,
					},
					[bytes.buffer]
				);
			} catch (error) {
				this.pendingRelayAborts.delete(reqId);
				if (abort.signal.aborted) return;
				console.error('v86 sandbox disk relay:', msg.url, error);
				this.postRemote({
					type: 'relay-fetch-result',
					reqId,
					ok: false,
					status: 0,
					statusText: '',
					headers: [],
					error: error instanceof Error ? error.message : String(error),
				});
			}
		})();
	}

	private requestRemoteSaveState(): Promise<ArrayBuffer> {
		if (!this.remoteActive) return Promise.reject(new Error('VM is not running'));
		const reqId = this.remoteReqId++;
		return new Promise<ArrayBuffer>((resolve, reject) => {
			this.pendingSaveState.set(reqId, { resolve, reject });
			this.postRemote({ type: 'saveState', reqId });
		});
	}

	private requestRemoteRestoreState(buf: ArrayBuffer): Promise<void> {
		if (!this.remoteActive) return Promise.reject(new Error('VM is not running'));
		const reqId = this.remoteReqId++;
		const copy = buf.slice(0);
		return new Promise<void>((resolve, reject) => {
			this.pendingRestoreState.set(reqId, { resolve, reject });
			this.postRemote({ type: 'restoreState', reqId, buffer: copy }, [copy]);
		});
	}

	private startRemoteSession(
		iframe: HTMLIFrameElement,
		screenContainer: HTMLElement,
		callbacks: V86SessionCallbacks,
		sequence: number,
		v86Options: V86Options,
		primaryAdapter: VmNetworkAdapter | undefined,
		networkDef: VirtualNetwork | undefined,
		localState: { entry: MachineState; data: ArrayBuffer } | null,
		streamedStateBuf: ArrayBuffer | null
	): void {
		this.remoteIframe = iframe;
		this.remoteActive = true;
		this.remoteRunning = true;
		this.remoteBusListeners.clear();
		this.lastPreviewDataUrl = null;
		this.lastScreenshotDataUrl = null;

		const bus: V86Bus = {
			register: (name: string, fn: (data: unknown) => void): void => {
				let set = this.remoteBusListeners.get(name);
				if (!set) {
					set = new Set();
					this.remoteBusListeners.set(name, set);
				}
				set.add(fn);
			},
			unregister: (name: string, fn: (data: unknown) => void): void => {
				this.remoteBusListeners.get(name)?.delete(fn);
			},
			send: (name: string, data?: unknown): void => {
				if (!this.remoteActive) return;
				if (name === 'net0-send') {
					// Originated from the iframe; attachV86Network already handled stats and VirtualLanSwitch.
					return;
				}
				if (name === 'net0-receive') {
					if (data instanceof Uint8Array) {
						const copy = data.slice();
						this.postRemote({ type: 'netRx', frame: copy.buffer }, [copy.buffer]);
					}
					return;
				}
				if (name === 'acpi-power-button') {
					this.postRemote({ type: 'shutdown' });
					return;
				}
				this.postRemote({ type: 'busSend', name, data });
			},
		};

		const proxyVm: V86Instance = {
			bus,
			add_listener: () => {},
			stop: () => {
				this.remoteRunning = false;
				this.postRemote({ type: 'pause' });
			},
			run: () => {
				this.remoteRunning = true;
				this.postRemote({ type: 'resume' });
			},
			restart: () => {
				this.remoteRunning = true;
				this.postRemote({ type: 'restart' });
			},
			destroy: () => {
				this.remoteRunning = false;
				this.postRemote({ type: 'stop' });
			},
			is_running: () => this.remoteRunning,
			keyboard_set_status: (enabled: boolean) => {
				this.postRemote({ type: 'setKeyboard', enabled });
			},
			keyboard_send_text: async (text: string) => {
				this.postRemote({ type: 'sendKeys', text });
			},
			keyboard_send_scancodes: async (scancodes: number[]) => {
				this.postRemote({ type: 'sendKeys', scancodes });
			},
			mouse_set_status: (enabled: boolean) => {
				this.postRemote({ type: 'setMouse', enabled });
			},
			lock_mouse: () => {
				this.postRemote({ type: 'lockMouse' });
			},
			save_state: () => this.requestRemoteSaveState(),
			restore_state: (buf: ArrayBuffer) => this.requestRemoteRestoreState(buf),
		};

		this.instance = proxyVm;
		this.startedAt = Date.now();
		this.diskReads = 0;
		this.diskWrites = 0;

		if (primaryAdapter) {
			this.attachedNet = attachV86Network(this.vmId, proxyVm, primaryAdapter, networkDef, {
				onActivity: (dir) => {
					if (sequence === this.generation && !this.destroyed) {
						this.callbacks.onNetActivity?.(dir);
					}
				},
			});
		}

		let resolveLoad: (() => void) | null = null;
		this.loadPromise = new Promise<void>((resolve) => {
			resolveLoad = resolve;
			window.setTimeout(resolve, 60000);
		});

		const resolveIdeDrive = (raw: unknown): 'hd' | 'cd' => {
			if (Array.isArray(raw) && typeof raw[0] === 'number' && raw[0] === 1) return 'cd';
			if (!this.config.storage.hda && this.config.storage.cdrom) return 'cd';
			return 'hd';
		};

		const onMessage = (event: MessageEvent): void => {
			if (event.origin !== SANDBOX_ORIGIN || event.source !== iframe.contentWindow) return;
			if (sequence !== this.generation || this.destroyed) return;
			const msg = event.data as Record<string, unknown> | null;
			if (!msg || typeof msg.type !== 'string') return;

			switch (msg.type) {
				case 'emulator-loaded':
					resolveLoad?.();
					resolveLoad = null;
					break;
				case 'emulator-started':
					this.paused = false;
					this.remoteRunning = true;
					vibeBoxStore.setState(this.vmId, 'running');
					this.callbacks.onReady?.();
					window.setTimeout(() => {
						if (sequence === this.generation && !this.destroyed && this.remoteActive) {
							this.capturePreview();
						}
					}, 1500);
					break;
				case 'emulator-ready':
					this.callbacks.onReady?.();
					break;
				case 'emulator-stopped':
					this.paused = true;
					this.remoteRunning = false;
					vibeBoxStore.setState(this.vmId, 'paused');
					this.callbacks.onStopped?.();
					break;
				case 'state-restore-failed':
					console.warn(`v86: saved state of ${this.config.name} did not load, starting cold`, msg.error);
					if (sequence === this.generation && !this.destroyed) {
						void this.start(screenContainer, callbacks, { cold: true });
					}
					break;
				case 'download-progress': {
					const total = typeof msg.total === 'number' ? msg.total : 0;
					const loaded = typeof msg.loaded === 'number' ? msg.loaded : 0;
					const fileName = typeof msg.file_name === 'string' ? msg.file_name : 'disk';
					if (total > 0) {
						const fraction = Math.max(0, Math.min(1, loaded / total));
						this.callbacks.onProgress?.(fileName, fraction);
					}
					break;
				}
				case 'download-error': {
					resolveLoad?.();
					resolveLoad = null;
					const fileName = typeof msg.file_name === 'string' ? msg.file_name : 'disk';
					if (v86Options.initial_state?.url && isStateImageFile(fileName, v86Options.initial_state.url)) {
						console.warn(
							`v86: failed to download saved state ${fileName} for ${this.config.name}, falling back to cold boot`
						);
						this.callbacks.onProgress?.(`Saved state unavailable (${fileName}), falling back to cold boot...`, 0);
						if (sequence === this.generation && !this.destroyed) {
							void this.start(screenContainer, callbacks, { cold: true });
						}
						break;
					}
					this.callbacks.onError?.(`Failed to download ${fileName}`);
					break;
				}
				case 'error':
					resolveLoad?.();
					resolveLoad = null;
					this.remoteRunning = false;
					vibeBoxStore.setState(this.vmId, 'aborted');
					runningSessions.delete(this.vmId);
					this.unregisterProcess();
					this.callbacks.onError?.(typeof msg.message === 'string' ? msg.message : 'VM runner error');
					break;
				case 'ide-read-start':
					this.diskReads++;
					this.lastActivityMs = performance.now();
					this.callbacks.onDiskActivity?.(resolveIdeDrive(msg.raw), 'read');
					break;
				case 'ide-read-end':
					this.callbacks.onDiskActivity?.(resolveIdeDrive(msg.raw), 'read');
					break;
				case 'ide-write-start':
					this.callbacks.onDiskActivity?.('hd', 'write');
					break;
				case 'ide-write-end':
					this.diskWrites++;
					this.callbacks.onDiskActivity?.('hd', 'write');
					break;
				case 'screen-set-size-graphical':
					if (typeof msg.width === 'number' && typeof msg.height === 'number' && msg.width > 0 && msg.height > 0) {
						this.nativeWidth = msg.width;
						this.nativeHeight = msg.height;
						this.isGraphicalMode = true;
						this.callbacks.onScreenSize?.(msg.width, msg.height, true);
					}
					break;
				case 'screen-set-size-text':
					if (typeof msg.cols === 'number' && typeof msg.rows === 'number' && msg.cols > 0 && msg.rows > 0) {
						this.nativeWidth = Math.max(320, msg.cols * 9);
						this.nativeHeight = Math.max(200, msg.rows * 16);
						this.isGraphicalMode = false;
						this.callbacks.onScreenSize?.(this.nativeWidth, this.nativeHeight, false);
					}
					break;
				case 'mouse-enable':
					this.callbacks.onMouseIntegration?.(Boolean(msg.enabled));
					break;
				case 'serial-output-byte':
					if (typeof msg.port === 'number' && typeof msg.byte === 'number') {
						this.callbacks.onSerialChar?.(msg.port, msg.byte);
					}
					break;
				case 'net0-send':
					if (msg.frame instanceof ArrayBuffer) {
						proxyVm.bus?.send('net0-send', new Uint8Array(msg.frame));
					}
					break;
				case 'eth-receive-end':
					if (typeof msg.length === 'number' && msg.length > 0) {
						const listeners = this.remoteBusListeners.get('eth-receive-end');
						if (listeners) {
							for (const fn of listeners) fn([msg.length]);
						}
					}
					break;
				case 'capturePreview-result':
					if (typeof msg.dataUrl === 'string' && msg.dataUrl) {
						this.lastPreviewDataUrl = msg.dataUrl;
						vibeBoxStore.setPreview(this.vmId, msg.dataUrl);
					}
					break;
				case 'captureScreenshot-result':
					if (typeof msg.dataUrl === 'string' && msg.dataUrl) {
						this.lastScreenshotDataUrl = msg.dataUrl;
						vibeBoxStore.setPreview(this.vmId, msg.dataUrl);
					}
					break;
				case 'saveState-result': {
					const reqId = typeof msg.reqId === 'number' ? msg.reqId : -1;
					const pending = this.pendingSaveState.get(reqId);
					if (pending) {
						this.pendingSaveState.delete(reqId);
						if (msg.buffer instanceof ArrayBuffer) pending.resolve(msg.buffer);
						else pending.reject(new Error(typeof msg.error === 'string' ? msg.error : 'Failed to save state'));
					}
					break;
				}
				case 'restoreState-result': {
					const reqId = typeof msg.reqId === 'number' ? msg.reqId : -1;
					const pending = this.pendingRestoreState.get(reqId);
					if (pending) {
						this.pendingRestoreState.delete(reqId);
						if (typeof msg.error === 'string' && msg.error) pending.reject(new Error(msg.error));
						else pending.resolve();
					}
					break;
				}
				case 'runner-focus':
					this.focused = Boolean(msg.focused);
					break;
				case 'relay-fetch':
					this.handleRemoteRelayFetch(
						msg as unknown as {
							reqId: number;
							method?: string;
							url?: string;
							headers?: Record<string, string>;
							body?: string | ArrayBuffer | null;
						}
					);
					break;
				case 'relay-fetch-abort':
					if (typeof msg.reqId === 'number') {
						const ac = this.pendingRelayAborts.get(msg.reqId);
						if (ac) {
							ac.abort();
							this.pendingRelayAborts.delete(msg.reqId);
						}
					}
					break;
			}
		};

		this.remoteMessageHandler = onMessage;
		window.addEventListener('message', onMessage);

		// Build cloneable options payload and collect transferable ArrayBuffers.
		const { screen_container: _sc, wasm_fn: _wf, ...serializableOptions } = v86Options;
		const transferSet = new Set<ArrayBuffer>();
		const collectBuffer = (opt: unknown): void => {
			if (opt && typeof opt === 'object' && 'buffer' in opt) {
				const buf = (opt as { buffer?: unknown }).buffer;
				if (buf instanceof ArrayBuffer) transferSet.add(buf);
			}
		};
		collectBuffer(serializableOptions.bios);
		collectBuffer(serializableOptions.vga_bios);
		collectBuffer(serializableOptions.fda);
		collectBuffer(serializableOptions.hda);
		collectBuffer(serializableOptions.cdrom);

		const initialStateBuffer = localState?.data ?? streamedStateBuf ?? null;
		if (initialStateBuffer instanceof ArrayBuffer) {
			transferSet.add(initialStateBuffer);
		}

		this.postRemote(
			{
				type: 'start',
				options: serializableOptions,
				initialStateBuffer,
				clockState: localState?.entry ?? null,
				audioMuted: this.audioMuted,
				cableConnected: this.attachedNet?.isCableConnected() ?? true,
			},
			Array.from(transferSet)
		);
	}

	async stop(): Promise<void> {
		await this.pause();
	}

	async pause(): Promise<void> {
		if (!this.instance || this.paused) return;
		this.paused = true;
		await this.instance.stop();
		vibeBoxStore.setState(this.vmId, 'paused');
	}

	resume(): void {
		if (!this.instance) return;
		this.paused = false;
		this.instance.run();
		vibeBoxStore.setState(this.vmId, 'running');
	}

	reset(): void {
		if (!this.instance) return;
		this.paused = false;
		this.sandboXpMouseActive = false;
		this.instance.restart();
		vibeBoxStore.setState(this.vmId, 'running');
	}

	restart(): void {
		this.reset();
	}

	acpiShutdown(): void {
		if (this.remoteActive) {
			this.postRemote({ type: 'shutdown' });
			return;
		}
		try {
			this.instance?.bus?.send('acpi-power-button');
		} catch {
			// Guest may not support ACPI power button.
		}
	}

	focus(): void {
		if (this.remoteActive && this.remoteIframe) {
			this.remoteIframe.focus({ preventScroll: true });
			this.postRemote({ type: 'focus' });
			return;
		}
		this.screenContainer?.focus({ preventScroll: true });
	}

	async sendCtrlAltDel(): Promise<void> {
		if (!this.instance) return;
		if (this.remoteActive) {
			this.postRemote({ type: 'ctrlAltDel' });
			return;
		}
		await this.instance.keyboard_send_scancodes([0x1d, 0x38, 0x53, 0xd3, 0xb8, 0x9d]);
	}

	async sendCtrlAltBackspace(): Promise<void> {
		if (!this.instance) return;
		await this.instance.keyboard_send_scancodes([0x1d, 0x38, 0x0e, 0x8e, 0xb8, 0x9d]);
	}

	async sendScancodes(codes: number[]): Promise<void> {
		if (!this.instance || codes.length === 0) return;
		await this.instance.keyboard_send_scancodes(codes);
	}

	async sendText(text: string): Promise<void> {
		if (!this.instance || !text) return;
		await this.instance.keyboard_send_text(text);
	}

	setKeyboardEnabled(enabled: boolean): void {
		// Moving focus from the parent screen container into the cross-origin iframe or a child
		// element inside the screen container fires blur on the container; keep guest keyboard active.
		if (!enabled) {
			const active = document.activeElement;
			if (
				(this.remoteActive && active === this.remoteIframe) ||
				(this.screenContainer && active && this.screenContainer.contains(active))
			) {
				return;
			}
		}
		this.instance?.keyboard_set_status(enabled);
	}

	setMouseEnabled(enabled: boolean): void {
		this.mouseEnabled = enabled;
		this.instance?.mouse_set_status(enabled);
		if (!enabled && this.screenContainer) {
			this.screenContainer.style.cursor = '';
		}
	}

	sendSerial(data: string): void {
		if (!data) return;
		if (this.remoteActive) {
			this.postRemote({ type: 'serial0-send', data });
			return;
		}
		if (this.instance?.serial0_send) {
			this.instance.serial0_send(data);
		} else if (this.instance?.bus) {
			for (let i = 0; i < data.length; i++) {
				this.instance.bus.send('serial0-input', data.charCodeAt(i) & 0xff);
			}
		}
	}

	getInstructionCounter(): number {
		const insns = !this.remoteActive ? this.instance?.get_instruction_counter?.() : undefined;
		return typeof insns === 'number' && Number.isFinite(insns) ? insns : 0;
	}

	getHostPid(): number | null {
		return this.hostPid;
	}

	lockMouse(): void {
		if (this.remoteActive) {
			this.postRemote({ type: 'lockMouse' });
			return;
		}
		const target = this.screenContainer?.querySelector('canvas') ?? this.screenContainer;
		if (target && typeof target.requestPointerLock === 'function') {
			if (document.pointerLockElement === target) return;
			try {
				const res = target.requestPointerLock() as unknown as Promise<void> | undefined;
				if (res && typeof res.catch === 'function') res.catch(() => undefined);
				return;
			} catch {
				// Fall back to v86's built-in lock_mouse if direct canvas lock fails.
			}
		}
		void this.instance?.lock_mouse();
	}

	setAudioMuted(muted: boolean): void {
		this.audioMuted = muted;
		if (this.remoteActive) {
			this.postRemote({ type: 'setAudioMuted', muted });
			return;
		}
		const audio = this.instance?.speaker_adapter?.audio_context;
		if (!audio) return;
		if (muted) void audio.suspend();
		else if (this.instance?.is_running()) void audio.resume();
	}

	setCableConnected(connected: boolean): void {
		this.attachedNet?.setCableConnected(connected);
		if (this.remoteActive) {
			this.postRemote({ type: 'setCable', connected });
		}
	}

	setFocused(focused: boolean): void {
		const active = document.activeElement;
		if (!focused) {
			if (
				(this.remoteActive && active === this.remoteIframe) ||
				(this.screenContainer && active && this.screenContainer.contains(active))
			) {
				this.focused = true;
				return;
			}
		}
		this.focused = focused;
		if (focused && this.remoteActive && this.remoteIframe) {
			const isHostInput =
				active instanceof HTMLElement &&
				(active.tagName === 'INPUT' ||
					active.tagName === 'TEXTAREA' ||
					active.tagName === 'SELECT' ||
					active.isContentEditable);
			if (!isHostInput) {
				this.remoteIframe.focus({ preventScroll: true });
				this.postRemote({ type: 'focus' });
			}
		}
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
	}

	setScale(mode: 'fit' | 'fill' | 'fixed', scale?: number): void {
		if (this.remoteActive) {
			this.postRemote({ type: 'setScale', mode: mode === 'fixed' ? 'fixed' : 'fit', scale });
		}
	}

	getNativeDisplaySize(): { width: number; height: number; isGraphical: boolean } {
		if (this.remoteActive) {
			return { width: this.nativeWidth, height: this.nativeHeight, isGraphical: this.isGraphicalMode };
		}
		if (this.screenContainer) {
			const canvas = this.screenContainer.querySelector('canvas');
			if (canvas && canvas.style.display !== 'none' && canvas.width > 0 && canvas.height > 0) {
				return { width: canvas.width, height: canvas.height, isGraphical: true };
			}
			const textEl = this.screenContainer.querySelector<HTMLElement>('.vibebox-text-screen, div');
			if (textEl && textEl.style.display !== 'none') {
				const textW = Math.max(textEl.offsetWidth, textEl.scrollWidth);
				const textH = Math.max(textEl.offsetHeight, textEl.scrollHeight);
				if (textW > 64 && textH > 64) {
					return { width: textW, height: textH, isGraphical: false };
				}
			}
		}
		return { width: this.nativeWidth, height: this.nativeHeight, isGraphical: this.isGraphicalMode };
	}

	// Cooperative frame-budget pacer for v86's main-thread CPU loop.
	// Without this, a busy guest invokes main_loop() back-to-back via a 0ms worker ping-pong
	// and starves desktop rendering, pointer events, and other open windows.
	private installMainThreadPacer(vm: V86Instance): void {
		this.pacerCleanup?.();
		this.pacerCleanup = null;

		const runner = vm.v86;
		if (!runner || typeof runner.yield !== 'function' || typeof runner.yield_callback !== 'function') return;

		const origYield = runner.yield.bind(runner);
		let sliceStart = 0;
		let pendingRaf = 0;
		let pendingTimeout = 0;
		let disposed = false;

		const cancelPending = (): void => {
			if (pendingRaf) {
				cancelAnimationFrame(pendingRaf);
				pendingRaf = 0;
			}
			if (pendingTimeout) {
				window.clearTimeout(pendingTimeout);
				pendingTimeout = 0;
			}
		};

		runner.yield = (delay: number, tick: number): void => {
			if (disposed) return;

			// Guest CPU is halted/idling: let v86's native timer wake it on schedule.
			if (delay >= 1) {
				if (sliceStart > 0) {
					this.pacerBusyMs += Math.min(25, Math.max(0, performance.now() - sliceStart));
				}
				sliceStart = 0;
				origYield(delay, tick);
				return;
			}

			const hidden =
				!this.visible || document.hidden || !this.screenContainer || this.screenContainer.offsetParent === null;
			if (hidden) {
				if (sliceStart > 0) {
					this.pacerBusyMs += Math.min(25, Math.max(0, performance.now() - sliceStart));
				}
				sliceStart = 0;
				cancelPending();
				pendingTimeout = window.setTimeout(() => {
					pendingTimeout = 0;
					if (!disposed) runner.yield_callback?.(tick);
				}, 40);
				return;
			}

			const now = performance.now();
			if (sliceStart === 0) sliceStart = now;

			// Reserve headroom in each 16.6ms frame for desktop paint and input handling.
			const budgetMs = this.focused ? 10 : 5;
			if (now - sliceStart >= budgetMs) {
				this.pacerBusyMs += Math.min(25, Math.max(0, now - sliceStart));
				cancelPending();
				const resume = (): void => {
					cancelPending();
					sliceStart = performance.now();
					if (!disposed) runner.yield_callback?.(tick);
				};
				pendingRaf = requestAnimationFrame(resume);
				pendingTimeout = window.setTimeout(resume, 24);
				return;
			}

			origYield(delay, tick);
		};

		this.pacerCleanup = () => {
			disposed = true;
			cancelPending();
			runner.yield = origYield;
		};
	}

	private isSandboXp(): boolean {
		if (this.config.presetKey === 'windowsxp') return true;
		const hdaUrl = this.config.storage.hda?.url;
		return Boolean(hdaUrl && /pixelsuft\.github\.io\/SandboXP\//i.test(hdaUrl));
	}

	private detectSandboXpMouseDriver(vm: V86Instance): boolean {
		if (this.sandboXpMouseActive) return true;
		try {
			if (typeof vm.read_memory === 'function') {
				const slice = vm.read_memory(SANDBOXP_MOUSE_OFFSET, SANDBOXP_MOUSE_BUFFER_SIZE);
				if (hasSandboXpMouseBuffer(slice, 0)) {
					this.sandboXpMouseActive = true;
					return true;
				}
				return false;
			}
		} catch {
			// Fall back to direct mem8 inspection if read_memory rejects an unmapped offset.
		}
		const mem8 = vm.v86?.cpu?.mem8;
		if (mem8 && hasSandboXpMouseBuffer(mem8, SANDBOXP_MOUSE_OFFSET)) {
			this.sandboXpMouseActive = true;
			return true;
		}
		return false;
	}

	// Pointer-lock-free mouse bridge for v86 guests:
	// - SandboXP (Windows XP): writes exact 1:1 guest coordinates as NUL-padded 9-byte ASCII "<x>x<y>"
	//   to guest RAM at 0x02320008 (matching SandboXP drivers/mouse.c) and polls cursor handle at 0x023243E4.
	// - Other legacy Windows/DOS guests (Win95/98/2k/etc.): maps unlocked hover coordinates into
	//   guest-space micro-stepped deltas (<= 3px) so PS/2 tracking works without pointer lock or
	//   acceleration drift, while keeping native movementX/Y working when pointer lock is active.
	private installMouseBridge(vm: V86Instance, screenContainer: HTMLElement): void {
		this.mouseBridgeCleanup?.();
		this.mouseBridgeCleanup = null;

		const isSandboXp = this.isSandboXp();
		let cursorPollTimer = 0;

		const getDisplayTarget = (): HTMLElement =>
			screenContainer.querySelector('canvas') ?? screenContainer;

		const getGuestDims = (): { w: number; h: number } => {
			const size = this.getNativeDisplaySize();
			return {
				w: Math.max(1, size.width),
				h: Math.max(1, size.height),
			};
		};

		const isLockedToVm = (): boolean => {
			const lockEl = document.pointerLockElement;
			return Boolean(lockEl && (screenContainer.contains(lockEl) || lockEl === document.body));
		};

		const mapClientToGuest = (clientX: number, clientY: number): { gx: number; gy: number } | null => {
			const target = getDisplayTarget();
			const rect = target.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0) return null;
			const { w, h } = getGuestDims();
			const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
			const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
			return {
				gx: Math.max(0, Math.min(w - 1, Math.round(nx * (w - 1)))),
				gy: Math.max(0, Math.min(h - 1, Math.round(ny * (h - 1)))),
			};
		};

		const writeSandboXpCoords = (gx: number, gy: number): boolean => {
			if (!this.detectSandboXpMouseDriver(vm)) return false;
			const packet = encodeSandboXpMouseCoords(gx, gy);
			if (typeof vm.write_memory === 'function') {
				try {
					vm.write_memory(packet, SANDBOXP_MOUSE_OFFSET);
					return true;
				} catch {
					// Fall back to direct mem8 write below.
				}
			}
			const mem8 = vm.v86?.cpu?.mem8;
			if (!mem8 || mem8.length < SANDBOXP_MOUSE_OFFSET + SANDBOXP_MOUSE_BUFFER_SIZE) return false;
			mem8.set(packet, SANDBOXP_MOUSE_OFFSET);
			return true;
		};

		const sendMicroSteppedDelta = (dx: number, dy: number): void => {
			const bus = vm.bus;
			if (!bus) return;
			let remX = Math.trunc(dx);
			let remY = Math.trunc(dy);
			while (remX !== 0 || remY !== 0) {
				const stepX = remX > V86_UNACCEL_STEP ? V86_UNACCEL_STEP : remX < -V86_UNACCEL_STEP ? -V86_UNACCEL_STEP : remX;
				const stepY = remY > V86_UNACCEL_STEP ? V86_UNACCEL_STEP : remY < -V86_UNACCEL_STEP ? -V86_UNACCEL_STEP : remY;
				remX -= stepX;
				remY -= stepY;
				bus.send('mouse-delta', [stepX, -stepY]);
			}
		};

		const onMouseEnter = (event: MouseEvent): void => {
			if (!this.mouseEnabled || this.paused || !vm.is_running()) return;
			vm.mouse_set_status(true);
			if (isLockedToVm()) return;
			const pos = mapClientToGuest(event.clientX, event.clientY);
			if (!pos) return;
			this.lastUnlockedX = pos.gx;
			this.lastUnlockedY = pos.gy;
			this.syncedGuestX = pos.gx;
			this.syncedGuestY = pos.gy;
			if (isSandboXp && writeSandboXpCoords(pos.gx, pos.gy)) {
				screenContainer.style.cursor = 'none';
			}
		};

		const onMouseLeave = (): void => {
			this.lastUnlockedX = null;
			this.lastUnlockedY = null;
			if (isSandboXp && this.sandboXpMouseActive) {
				screenContainer.style.cursor = '';
			}
		};

		const onMouseMove = (event: MouseEvent): void => {
			if (!this.mouseEnabled || this.paused || !vm.is_running()) return;
			if (this.vmwareAbsoluteMouse) return;

			const locked = isLockedToVm();
			if (isSandboXp) {
				if (locked) {
					const { w, h } = getGuestDims();
					this.lockedSubX += event.movementX || 0;
					this.lockedSubY += event.movementY || 0;
					const stepX = Math.trunc(this.lockedSubX);
					const stepY = Math.trunc(this.lockedSubY);
					this.lockedSubX -= stepX;
					this.lockedSubY -= stepY;
					this.syncedGuestX = Math.max(0, Math.min(w - 1, this.syncedGuestX + stepX));
					this.syncedGuestY = Math.max(0, Math.min(h - 1, this.syncedGuestY + stepY));
					if (writeSandboXpCoords(this.syncedGuestX, this.syncedGuestY)) {
						event.stopPropagation();
						return;
					}
				} else {
					const pos = mapClientToGuest(event.clientX, event.clientY);
					if (pos) {
						this.syncedGuestX = pos.gx;
						this.syncedGuestY = pos.gy;
						if (writeSandboXpCoords(pos.gx, pos.gy)) {
							screenContainer.style.cursor = 'none';
							event.stopPropagation();
							return;
						}
					}
				}
			}

			if (locked) {
				// Let v86's mouse_adapter consume native movementX/movementY while pointer-locked.
				return;
			}

			const pos = mapClientToGuest(event.clientX, event.clientY);
			if (!pos) return;
			if (this.lastUnlockedX === null || this.lastUnlockedY === null) {
				this.lastUnlockedX = pos.gx;
				this.lastUnlockedY = pos.gy;
				this.syncedGuestX = pos.gx;
				this.syncedGuestY = pos.gy;
				event.stopPropagation();
				return;
			}
			const dx = pos.gx - this.lastUnlockedX;
			const dy = pos.gy - this.lastUnlockedY;
			this.lastUnlockedX = pos.gx;
			this.lastUnlockedY = pos.gy;
			this.syncedGuestX = pos.gx;
			this.syncedGuestY = pos.gy;
			if (dx !== 0 || dy !== 0) {
				sendMicroSteppedDelta(dx, dy);
			}
			// Prevent v86's window listener from double-sending unscaled raw movementX/Y.
			event.stopPropagation();
		};

		const onMouseDownOrUp = (event: MouseEvent): void => {
			if (!this.mouseEnabled || this.paused || !vm.is_running()) return;
			vm.mouse_set_status(true);
			if (event.type === 'mousedown') {
				vm.keyboard_set_status(true);
			}
			if (isSandboXp && !isLockedToVm()) {
				const pos = mapClientToGuest(event.clientX, event.clientY);
				if (pos) {
					this.syncedGuestX = pos.gx;
					this.syncedGuestY = pos.gy;
					writeSandboXpCoords(pos.gx, pos.gy);
				}
			}
		};

		const onPointerLockChange = (): void => {
			this.lockedSubX = 0;
			this.lockedSubY = 0;
			this.lastUnlockedX = null;
			this.lastUnlockedY = null;
		};

		screenContainer.addEventListener('mouseenter', onMouseEnter);
		screenContainer.addEventListener('mouseleave', onMouseLeave);
		screenContainer.addEventListener('mousemove', onMouseMove);
		screenContainer.addEventListener('mousedown', onMouseDownOrUp);
		screenContainer.addEventListener('mouseup', onMouseDownOrUp);
		document.addEventListener('pointerlockchange', onPointerLockChange);

		if (isSandboXp) {
			cursorPollTimer = window.setInterval(() => {
				if (this.destroyed || this.paused || !vm.is_running()) return;
				if (!this.detectSandboXpMouseDriver(vm)) return;
				const mem8 = vm.v86?.cpu?.mem8;
				if (mem8 && mem8.length >= SANDBOXP_CURSOR_OFFSET + SANDBOXP_CURSOR_BUFFER_SIZE) {
					// Read ASCII decimal cursor handle written by drivers/mouse.c (itoa into mouse_buffer).
					let digits = 0;
					for (let i = 0; i < SANDBOXP_CURSOR_BUFFER_SIZE; i++) {
						const c = mem8[SANDBOXP_CURSOR_OFFSET + i];
						if (c === 0) break;
						if (c >= 0x30 && c <= 0x39) digits++;
					}
					// Windows XP renders its own cursor in the framebuffer; hide host cursor while synced.
					if (digits > 0 && !isLockedToVm()) {
						screenContainer.style.cursor = 'none';
					}
				}
			}, 120);
		}

		this.mouseBridgeCleanup = () => {
			if (cursorPollTimer) window.clearInterval(cursorPollTimer);
			screenContainer.removeEventListener('mouseenter', onMouseEnter);
			screenContainer.removeEventListener('mouseleave', onMouseLeave);
			screenContainer.removeEventListener('mousemove', onMouseMove);
			screenContainer.removeEventListener('mousedown', onMouseDownOrUp);
			screenContainer.removeEventListener('mouseup', onMouseDownOrUp);
			document.removeEventListener('pointerlockchange', onPointerLockChange);
			screenContainer.style.cursor = '';
		};
	}

	// Lightweight downscaled JPEG preview for vibeBox Manager (avoids 40-80ms main-thread PNG encodes).
	capturePreview(): string | null {
		if (this.remoteActive) {
			const reqId = this.remoteReqId++;
			this.postRemote({ type: 'capturePreview', reqId });
			return this.lastPreviewDataUrl;
		}
		if (!this.screenContainer) return null;
		const canvas = this.screenContainer.querySelector('canvas');
		if (!canvas || canvas.width === 0 || canvas.height === 0) return null;
		try {
			if (!this.previewCanvas) {
				this.previewCanvas = document.createElement('canvas');
				this.previewCanvas.width = 240;
				this.previewCanvas.height = 180;
				this.previewCtx = this.previewCanvas.getContext('2d', { alpha: false });
			}
			if (!this.previewCtx) return null;
			this.previewCtx.fillStyle = '#000000';
			this.previewCtx.fillRect(0, 0, 240, 180);
			const scale = Math.min(240 / canvas.width, 180 / canvas.height);
			const dw = Math.round(canvas.width * scale);
			const dh = Math.round(canvas.height * scale);
			const dx = Math.round((240 - dw) / 2);
			const dy = Math.round((180 - dh) / 2);
			this.previewCtx.drawImage(canvas, dx, dy, dw, dh);
			const dataUrl = this.previewCanvas.toDataURL('image/jpeg', 0.65);
			vibeBoxStore.setPreview(this.vmId, dataUrl);
			return dataUrl;
		} catch {
			return null;
		}
	}

	captureScreenshot(): string | null {
		if (this.remoteActive) {
			const reqId = this.remoteReqId++;
			this.postRemote({ type: 'captureScreenshot', reqId });
			return this.lastScreenshotDataUrl ?? this.lastPreviewDataUrl;
		}
		if (!this.screenContainer) return null;
		const canvas = this.screenContainer.querySelector('canvas');
		if (!canvas || canvas.width === 0 || canvas.height === 0) return null;
		try {
			const dataUrl = canvas.toDataURL('image/png');
			vibeBoxStore.setPreview(this.vmId, dataUrl);
			return dataUrl;
		} catch {
			return null;
		}
	}

	async saveState(): Promise<ArrayBuffer> {
		if (!this.instance) throw new Error('VM is not running');
		return await this.instance.save_state();
	}

	async restoreState(buf: ArrayBuffer): Promise<void> {
		if (!this.instance) throw new Error('VM is not running');
		await rejectIfVibeDosSnapshot(buf);
		if (this.remoteActive) {
			try {
				await this.requestRemoteRestoreState(buf);
			} catch (error) {
				const detail = error instanceof Error ? error.message : String(error);
				throw new Error(
					`Failed to restore v86 state (${detail}). The snapshot may be incompatible with this VM's v86 configuration; try a cold boot.`
				);
			}
			if (!this.paused) {
				this.remoteRunning = true;
				vibeBoxStore.setState(this.vmId, 'running');
			}
			return;
		}
		const wasRunning = this.instance.is_running();
		if (wasRunning) await this.instance.stop();
		this.sandboXpMouseActive = false;
		try {
			await this.instance.restore_state(buf);
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			throw new Error(
				`Failed to restore v86 state (${detail}). The snapshot may be incompatible with this VM's v86 configuration; try a cold boot.`
			);
		}
		if (this.isSandboXp()) this.detectSandboXpMouseDriver(this.instance);
		if (wasRunning) {
			this.paused = false;
			this.instance.run();
			vibeBoxStore.setState(this.vmId, 'running');
		}
	}

	get stats(): V86SessionStats {
		return this.getStats();
	}

	getStats(): V86SessionStats {
		const running = this.isRunning();
		return {
			running,
			paused: this.paused,
			startedAt: this.startedAt,
			uptimeMs: this.startedAt ? Date.now() - this.startedAt : 0,
			memoryMb: this.config.memoryMb,
			net: this.attachedNet?.getStats() ?? { txPackets: 0, rxPackets: 0, txBytes: 0, rxBytes: 0 },
			diskReads: this.diskReads,
			diskWrites: this.diskWrites,
		};
	}

	private async teardownInstance(): Promise<void> {
		this.pacerCleanup?.();
		this.pacerCleanup = null;
		this.mouseBridgeCleanup?.();
		this.mouseBridgeCleanup = null;
		this.vmwareAbsoluteMouse = false;
		this.sandboXpMouseActive = false;
		const vm = this.instance;
		const load = this.loadPromise;
		this.instance = null;
		this.loadPromise = null;
		if (this.attachedNet) {
			this.attachedNet.detach();
			this.attachedNet = null;
		}
		if (this.remoteActive) {
			for (const ac of this.pendingRelayAborts.values()) ac.abort();
			this.pendingRelayAborts.clear();
			for (const pending of this.pendingSaveState.values()) {
				pending.reject(new Error('VM session closed'));
			}
			this.pendingSaveState.clear();
			for (const pending of this.pendingRestoreState.values()) {
				pending.reject(new Error('VM session closed'));
			}
			this.pendingRestoreState.clear();
			this.postRemote({ type: 'stop' });
			if (this.remoteMessageHandler) {
				window.removeEventListener('message', this.remoteMessageHandler);
				this.remoteMessageHandler = null;
			}
			if (this.remoteIframe) {
				this.unmountRemoteIframe(this.remoteIframe, this.screenContainer);
				this.remoteIframe = null;
			}
			this.remoteActive = false;
			this.remoteRunning = false;
			this.remoteBusListeners.clear();
			return;
		}
		if (!vm) return;
		if (load) await load;
		if (!vm.v86) return;
		await speakerLoaded(vm);
		try {
			await vm.stop();
		} catch (error) {
			console.error('v86 stop:', error);
		}
		try {
			await vm.destroy();
		} catch (error) {
			console.error('v86 destroy:', error);
		}
	}

	private registerProcess(): void {
		this.unregisterProcess();
		const now = performance.now();
		this.cpuUserMicros = 0;
		this.cpuSystemMicros = 0;
		this.lastCpuSampleMs = now;
		this.lastInsnCount = 0;
		this.pacerBusyMs = 0;
		this.lastActivityMs = now;
		this.hostPid = registerHostProcess({
			comm: 'v86',
			cmdline: this.processMeta?.cmdline?.length
				? [...this.processMeta.cmdline]
				: [
					'v86',
					'--vm',
					this.config.name,
					'--ram',
					`${this.config.memoryMb}M`,
					'--vram',
					`${this.config.vgaMemoryMb}M`,
				],
			execPath: this.processMeta?.execPath ?? '/bin/v86',
			cwd: this.processMeta?.cwd,
			runtime: 'wasm',
			startTime: this.startedAt ?? Date.now(),
			getTelemetry: () => this.sampleProcessTelemetry(),
			onSignal: (signal) => this.handleHostSignal(signal),
		});
	}

	private unregisterProcess(): void {
		if (this.hostPid !== null) {
			unregisterHostProcess(this.hostPid);
			this.hostPid = null;
		}
	}

	private sampleProcessTelemetry(): HostProcessTelemetry {
		const mem8Bytes = this.instance?.v86?.cpu?.mem8?.byteLength;
		const ramBytes = mem8Bytes && mem8Bytes > 0 ? mem8Bytes : this.config.memoryMb * 1024 * 1024;
		const vgaBytes = this.config.vgaMemoryMb * 1024 * 1024;
		const wasmOverheadBytes = 16 * 1024 * 1024;
		const fullBytes = ramBytes + vgaBytes + wasmOverheadBytes;
		const rssBytes = this.paused
			? Math.round(ramBytes * 0.85 + vgaBytes + wasmOverheadBytes * 0.5)
			: fullBytes;

		const now = performance.now();
		const dtMs = this.lastCpuSampleMs > 0 ? Math.max(0, now - this.lastCpuSampleMs) : 0;
		this.lastCpuSampleMs = now;
		const running = !this.destroyed && !this.paused && (this.remoteActive ? this.remoteRunning : this.isRunning());

		if (!running) {
			this.pacerBusyMs = 0;
			const insns = !this.remoteActive ? this.instance?.get_instruction_counter?.() : undefined;
			if (typeof insns === 'number' && Number.isFinite(insns)) this.lastInsnCount = insns;
			return {
				state: this.paused ? 'T' : 'S',
				rssBytes,
				vsizeBytes: fullBytes,
				userMicros: this.cpuUserMicros,
				systemMicros: this.cpuSystemMicros,
				threadCount: 1,
			};
		}

		if (dtMs > 0) {
			let activeMs = 0;
			if (!this.remoteActive) {
				const insns = this.instance?.get_instruction_counter?.();
				let deltaInsns = 0;
				if (typeof insns === 'number' && Number.isFinite(insns)) {
					deltaInsns = Math.max(0, insns - this.lastInsnCount);
					this.lastInsnCount = insns;
				}
				const pacerMs = Math.min(dtMs, this.pacerBusyMs);
				this.pacerBusyMs = 0;
				const ipsFraction = deltaInsns > 0 ? Math.min(1, deltaInsns / (dtMs * 60000)) : 0;
				const pacerFraction = pacerMs / dtMs;
				let busyFraction = Math.min(1, Math.max(pacerFraction, ipsFraction));
				if (deltaInsns > 0 && busyFraction < 0.02) busyFraction = 0.02;
				activeMs = dtMs * busyFraction;
			} else {
				const busyFraction = now - this.lastActivityMs < 2000 ? 0.6 : 0.35;
				activeMs = dtMs * busyFraction;
			}
			const totalUs = Math.round(activeMs * 1000);
			const sysUs = Math.round(totalUs * 0.12);
			this.cpuUserMicros += totalUs - sysUs;
			this.cpuSystemMicros += sysUs;
		}

		return {
			state: 'R',
			rssBytes,
			vsizeBytes: fullBytes,
			userMicros: this.cpuUserMicros,
			systemMicros: this.cpuSystemMicros,
			threadCount: 1,
		};
	}

	private handleHostSignal(signal: string): boolean {
		if (signal === 'SIGTERM' || signal === 'SIGKILL' || signal === 'SIGINT' || signal === 'SIGHUP') {
			this.callbacks.onKilled?.();
			void this.destroy();
			return true;
		}
		if (signal === 'SIGSTOP' || signal === 'SIGTSTP') {
			void this.pause();
			return true;
		}
		if (signal === 'SIGCONT') {
			this.resume();
			return true;
		}
		return true;
	}

	async destroy(): Promise<void> {
		if (this.destroyed) return;
		this.destroyed = true;
		this.generation++;
		this.unregisterProcess();
		await this.teardownInstance();
		if (runningSessions.get(this.vmId) === this) {
			runningSessions.delete(this.vmId);
		}
		vibeBoxStore.setState(this.vmId, 'powered-off');
		this.callbacks.onStopped?.();
	}
}

export const runningSessions = activeVmSessions;

// v86 emulator bridge for vibeBox (https://github.com/copy/v86, BSD 2-Clause; vendored in scripts/v86/).
// Supports multiple concurrent independent V86Session instances with per-VM network, audio, disk and state controls.
import type { BrowserHost } from '../types';
import { assetUrl } from '../types';
import { stompFetch } from '../browser';
import { pinnedFile, v86Core, v86Images } from '../v86files';
import type { HostFetch } from '../v86files';
import { DEFAULT_WISP_RELAY, vibeBoxStore } from './model';
import type { VmConfig, VmStorageSlot } from './model';
import { attachV86Network } from './network';
import type { AttachedV86Network, NetworkTelemetry, V86Bus } from './network';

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
	keyboard_set_status(enabled: boolean): void;
	keyboard_send_text(text: string): Promise<void>;
	keyboard_send_scancodes(scancodes: number[]): Promise<void>;
	mouse_set_status(enabled: boolean): void;
	lock_mouse(): void | Promise<void>;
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
	const matches = (url: string): boolean => {
		try {
			return ['copy.sh', 'i.copy.sh', 'c.copy.sh'].includes(new URL(url, location.href).hostname);
		} catch {
			return false;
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
		let request: {
			method: string;
			url: string;
			headers: Record<string, string>;
			abort: AbortController;
			response?: Response;
		} | null = null;
		(xhr as XMLHttpRequest & { open: (...args: unknown[]) => void }).open = (
			method: unknown,
			url: unknown,
			...args: unknown[]
		) => {
			if (!matches(String(url))) {
				request = null;
				originalOpen(method, url, ...args);
				return;
			}
			if (args[0] === false) throw new Error('Synchronous requests are unavailable for streamed VM disks');
			request = {
				method: String(method).toUpperCase(),
				url: new URL(String(url), location.href).href,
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
					const bytes = new Uint8Array(loaded);
					let offset = 0;
					for (const chunk of chunks) {
						bytes.set(chunk, offset);
						offset += chunk.byteLength;
					}
					const text = () => new TextDecoder().decode(bytes);
					const result: unknown =
						xhr.responseType === 'json'
							? JSON.parse(text())
							: xhr.responseType === 'text' || xhr.responseType === ''
								? text()
								: xhr.responseType === 'blob'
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

export class V86Session {
	readonly vmId: string;
	readonly config: VmConfig;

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
	private nativeWidth = 640;
	private nativeHeight = 400;
	private isGraphicalMode = false;
	private previewCanvas: HTMLCanvasElement | null = null;
	private previewCtx: CanvasRenderingContext2D | null = null;
	private pacerCleanup: (() => void) | null = null;

	constructor(config: VmConfig) {
		this.vmId = config.id;
		this.config = config;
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
			const [Constructor, files, localState, streamedStateBuf] = await Promise.all([
				ensureV86(),
				machineFiles(this.config),
				!cold && presetKey ? machineState(presetKey, this.config) : Promise.resolve(null),
				!cold && presetKey ? streamedState(presetKey, this.config) : Promise.resolve(null),
			]);
			if (this.destroyed || sequence !== this.generation) return;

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
				...(this.config.stateImageUrl && !localState && !streamedStateBuf
					? { initial_state: { url: this.config.stateImageUrl } }
					: {}),
				preserve_mac_from_state_image: this.config.preserveMacFromState ?? !streamed,
				autostart: !localState && !streamedStateBuf,
			};

			const vm = new Constructor(v86Options);
			this.instance = vm;
			this.startedAt = Date.now();
			this.diskReads = 0;
			this.diskWrites = 0;
			this.installMainThreadPacer(vm);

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
				this.callbacks.onReady?.();
			});

			vm.add_listener('emulator-ready', () => {
				if (sequence !== this.generation || this.destroyed) return;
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
				this.callbacks.onError?.(`Failed to download ${event.file_name ?? 'disk'}`);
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

			vm.add_listener('screen-set-size-graphical', (raw) => {
				if (sequence !== this.generation || this.destroyed) return;
				if (Array.isArray(raw) && typeof raw[0] === 'number' && typeof raw[1] === 'number' && raw[0] > 0 && raw[1] > 0) {
					this.nativeWidth = raw[0];
					this.nativeHeight = raw[1];
					this.isGraphicalMode = true;
					this.callbacks.onScreenSize?.(raw[0], raw[1], true);
				}
			});

			vm.add_listener('screen-set-size-text', (raw) => {
				if (sequence !== this.generation || this.destroyed) return;
				if (Array.isArray(raw) && typeof raw[0] === 'number' && typeof raw[1] === 'number' && raw[0] > 0 && raw[1] > 0) {
					this.nativeWidth = Math.max(320, raw[0] * 9);
					this.nativeHeight = Math.max(200, raw[1] * 16);
					this.isGraphicalMode = false;
					this.callbacks.onScreenSize?.(this.nativeWidth, this.nativeHeight, false);
				}
			});

			vm.add_listener('mouse-enable', (enabled) => {
				if (sequence !== this.generation || this.destroyed) return;
				this.callbacks.onMouseIntegration?.(Boolean(enabled));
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
				const msg = error instanceof Error ? error.message : String(error);
				this.callbacks.onError?.(msg);
			}
		}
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
		this.instance.restart();
		vibeBoxStore.setState(this.vmId, 'running');
	}

	async sendCtrlAltDel(): Promise<void> {
		if (!this.instance) return;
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
		this.instance?.keyboard_set_status(enabled);
	}

	setMouseEnabled(enabled: boolean): void {
		this.instance?.mouse_set_status(enabled);
	}

	lockMouse(): void {
		void this.instance?.lock_mouse();
	}

	setAudioMuted(muted: boolean): void {
		this.audioMuted = muted;
		const audio = this.instance?.speaker_adapter?.audio_context;
		if (!audio) return;
		if (muted) void audio.suspend();
		else if (this.instance?.is_running()) void audio.resume();
	}

	setCableConnected(connected: boolean): void {
		this.attachedNet?.setCableConnected(connected);
	}

	setFocused(focused: boolean): void {
		this.focused = focused;
	}

	getNativeDisplaySize(): { width: number; height: number; isGraphical: boolean } {
		if (this.screenContainer) {
			const canvas = this.screenContainer.querySelector('canvas');
			if (this.isGraphicalMode && canvas && canvas.width > 0 && canvas.height > 0) {
				return { width: canvas.width, height: canvas.height, isGraphical: true };
			}
			const textEl = this.screenContainer.querySelector<HTMLElement>('.vibebox-text-screen, div');
			if (!this.isGraphicalMode && textEl && textEl.offsetWidth > 64 && textEl.offsetHeight > 64) {
				return { width: textEl.offsetWidth, height: textEl.offsetHeight, isGraphical: false };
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
				sliceStart = 0;
				origYield(delay, tick);
				return;
			}

			const hidden = document.hidden || !this.screenContainer || this.screenContainer.offsetParent === null;
			if (hidden) {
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

	// Lightweight downscaled JPEG preview for vibeBox Manager (avoids 40-80ms main-thread PNG encodes).
	capturePreview(): string | null {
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
		const wasRunning = this.instance.is_running();
		if (wasRunning) await this.instance.stop();
		await this.instance.restore_state(buf);
		if (wasRunning) {
			this.paused = false;
			this.instance.run();
			vibeBoxStore.setState(this.vmId, 'running');
		}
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
		const vm = this.instance;
		const load = this.loadPromise;
		this.instance = null;
		this.loadPromise = null;
		if (this.attachedNet) {
			this.attachedNet.detach();
			this.attachedNet = null;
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

	async destroy(): Promise<void> {
		if (this.destroyed) return;
		this.destroyed = true;
		this.generation++;
		await this.teardownInstance();
		if (runningSessions.get(this.vmId) === this) {
			runningSessions.delete(this.vmId);
		}
		vibeBoxStore.setState(this.vmId, 'powered-off');
		this.callbacks.onStopped?.();
	}
}

export const runningSessions = new Map<string, V86Session>();

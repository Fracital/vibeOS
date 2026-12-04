// v86 virtual machine, using the vendored core, BIOS and images in scripts/v86/ on the site, and
// the same files from their pinned sources through the host's proxy when the desktop is embedded
// (src/dom/v86files.ts).
import './emulator.css';
import type { BrowserHost, DesktopAPI, DesktopWindow } from './types';
import { assetUrl } from './types';
import { stompFetch } from './browser';
import { createGtkMenubar } from './gtkMenubar';
import type { GtkMenuRow } from './gtkMenubar';
import { pinnedFile, v86Core, v86Images } from './v86files';
import type { HostFetch } from './v86files';

// a disk is one of the images vibeOS carries (`image`) or streams from a URL
type Disk = { url?: string; image?: string; buffer?: ArrayBuffer; size: number; async?: boolean; fixed_chunk_size?: number; use_parts?: boolean };
type Profile = {
	name: string;
	// the menu group a guest is in; 'Games' sits under a separator at the bottom of the Systems menu
	category: 'Systems' | 'Games';
	streamed?: boolean;
	fda?: Disk;
	hda?: Disk;
	cdrom?: Disk;
	initial_state?: { url: string };
	memory_size?: number;
	preserve_mac_from_state_image?: boolean;
};

type V86Options = {
	wasm_path?: string;
	wasm_fn?: (imports: WebAssembly.Imports) => Promise<WebAssembly.Exports>;
	bios: { url: string } | { buffer: ArrayBuffer };
	vga_bios: { url: string } | { buffer: ArrayBuffer };
	screen_container: HTMLElement;
	screen: { use_graphical_text: boolean; scale: number };
	memory_size: number;
	vga_memory_size: number;
	network_relay_url?: string;
	autostart: boolean;
} & Partial<Profile>;

interface V86Instance {
	add_listener(name: string, listener: (event: { total?: number; loaded?: number; file_name?: string }) => void): void;
	stop(): void | Promise<void>;
	run(): void;
	restart(): void;
	destroy(): void | Promise<void>;
	speaker_adapter?: { audio_context?: AudioContext | null; dac?: { node_processor?: AudioWorkletNode | null } | null };
	is_running(): boolean;
	keyboard_set_status(enabled: boolean): void;
	keyboard_send_text(text: string): Promise<void>;
	keyboard_send_scancodes(scancodes: number[]): Promise<void>;
	mouse_set_status(enabled: boolean): void;
	lock_mouse(): void | Promise<void>;
	save_state(): Promise<ArrayBuffer>;
	restore_state(buffer: ArrayBuffer): Promise<void>;
}

type V86Constructor = new (options: V86Options) => V86Instance;

// a state image (scripts/v86/states/, made by tooling/make-v86-states.mjs): a local machine saved
// at its prompt or desktop, with its disk, and the memory words that hold the guest's clock
type ClockKind = 'day1980' | 'sec' | 'negsec' | 'ns' | 'negns';
type MachineState = {
	file: string;
	integrity: string;
	image: string;
	imageSha256: string;
	disk: 'fda' | 'hda' | 'cdrom';
	savedAt: number;
	clock: Partial<Record<ClockKind, number[]>>;
	bda: boolean;
};
type StateManifest = {
	core: Record<string, string>;
	options: { memory_size: number; vga_memory_size: number };
	machines: Record<string, MachineState>;
};
// a streamed machine's state (scripts/v86/states/streamed.json, made by
// tooling/make-v86-windows95-state.mjs): only the blocks the guest wrote, over the disk at URL
type StreamedState = { file: string; integrity: string; url: string; size: number; savedAt: number };
type StreamedManifest = Omit<StateManifest, 'machines'> & { machines: Record<string, StreamedState> };

const v86Base = (): string => assetUrl('/scripts/v86/');
const memorySize = 64 * 1024 * 1024;
const vgaMemorySize = 8 * 1024 * 1024;
const remote = (name: string): string => `https://i.copy.sh/${name}`;
const wispEndpoint = 'wss://holywisp.fracit.al/';

const profiles: Record<string, Profile> = {
	freedos: { name: 'FreeDOS', category: 'Systems', fda: { image: 'freedos722.img', size: 737280 } },
	msdos4: { name: 'MS-DOS 4', category: 'Systems', fda: { image: 'msdos4.img', size: 1474560 } },
	windows1: { name: 'Windows 1.01', category: 'Systems', fda: { image: 'windows101.img', size: 1474560 } },
	kolibri: { name: 'KolibriOS', category: 'Systems', fda: { image: 'kolibri.img', size: 1474560 } },
	linux: { name: 'Linux 2.6', category: 'Systems', cdrom: { image: 'linux.iso', size: 5666816 } },
	linux3: { name: 'Linux 3', category: 'Systems', cdrom: { image: 'linux3.iso', size: 8638464 } },
	msdos622: { name: 'MS-DOS 6.22', category: 'Systems', streamed: true, hda: { url: remote('msdos622/.img'), size: 67108864, async: true, fixed_chunk_size: 262144, use_parts: true } },
	windows31: { name: 'Windows 3.1', category: 'Systems', streamed: true, hda: { url: remote('win31.img'), size: 34463744, async: false } },
	// opens from a state saved with "Automatically adjust clock for daylight saving changes" off
	// (streamedState): a cold boot after a changeover stops at a "New clock settings" box
	windows95: { name: 'Windows 95', category: 'Systems', streamed: true, preserve_mac_from_state_image: true, hda: { url: remote('windows95-v3/.img'), size: 471859200, async: true, fixed_chunk_size: 262144, use_parts: true } },
	windows98: { name: 'Windows 98', category: 'Systems', streamed: true, preserve_mac_from_state_image: true, memory_size: 128 * 1024 * 1024, hda: { url: remote('windows98/.img'), size: 314572800, async: true, fixed_chunk_size: 262144, use_parts: true }, initial_state: { url: remote('windows98_state-v2.bin.zst') } },
	windows2000: { name: 'Windows 2000', category: 'Systems', streamed: true, preserve_mac_from_state_image: true, memory_size: 512 * 1024 * 1024, hda: { url: remote('windows2k-v2/.img'), size: 2147483648, async: true, fixed_chunk_size: 262144, use_parts: true }, initial_state: { url: remote('windows2k_state-v4.bin.zst') } },
	floppybird: { name: 'Floppy Bird', category: 'Games', fda: { image: 'floppybird.img', size: 1474560 } },
	tetros: { name: 'TetrOS', category: 'Games', fda: { image: 'tetros.img', size: 512 } },
	invaders: { name: 'Invaders', category: 'Games', fda: { image: 'invaders.img', size: 512 } },
	pillman: { name: 'Pillman', category: 'Games', fda: { image: 'pillman.img', size: 512 } },
	bootrogue: { name: 'bootRogue', category: 'Games', fda: { image: 'bootrogue.img', size: 512 } },
	dino: { name: 'dino', category: 'Games', fda: { image: 'bootdino.img', size: 512 } },
	bootchess: { name: 'BootChess', category: 'Games', fda: { image: 'bootchess.img', size: 1474560 } },
	doof: { name: 'DOOF', category: 'Games', fda: { image: 'doof-1440.img', size: 1474560 } },
};

let active: { window: DesktopWindow; load(profile: string): void } | null = null;
let v86ScriptPromise: Promise<void> | null = null;
let relayInstalled = false;

const quietAudio = new WeakSet<AudioContext>();

// v86's speaker loads its DAC's AudioWorklet module with addModule().then() and no rejection
// handler, and v86's destroy () closes the AudioContext. A context closed while the module is
// still loading rejects that promise, uncaught, as "AbortError: Unable to load a worklet's
// module." (check-production's chromium.console.emulator, about 1 run in 3 on 2026-12-01, when
// the window closed right after the machine loaded). The module loads in about 10 ms, and the
// DAC sets node_processor once it has, so the machine is torn down after that. v86's DAC for
// browsers without AudioWorklet has no node_processor and is torn down at once, and a module that
// never loads holds the teardown for 5 s at most.
const speakerLoaded = async (vm: V86Instance): Promise<void> => {
	const dac = vm.speaker_adapter?.dac;
	if (!dac || !('node_processor' in dac) || !vm.speaker_adapter?.audio_context) return;
	const end = Date.now() + 5000;
	while (!dac.node_processor && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 10));
};

// the embedding host's network and relay (BrowserHost.fetch, BrowserHost.relay): with them the
// emulator's files come from their pinned sources and its streamed disks through the host's proxy,
// and the guest's network uses the host's relay or none
let hostNetwork: HostFetch | null = null;
let hostRelay: string | null = null;
export const setEmulatorHost = (host: BrowserHost): void => {
	hostNetwork = host.fetch ?? null;
	hostRelay = host.relay ?? null;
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

// the pinned core as a script of this page's own (a blob: URL, so no request leaves the page)
async function appendPinnedCore(network: HostFetch): Promise<void> {
	const bytes = await pinnedFile(v86Core.script, network);
	const url = URL.createObjectURL(new Blob([bytes], { type: 'text/javascript' }));
	try {
		await appendScript(url);
	} finally {
		URL.revokeObjectURL(url);
	}
}

async function ensureV86(): Promise<V86Constructor> {
	if (!getV86()) {
		v86ScriptPromise ??= (hostNetwork ? appendPinnedCore(hostNetwork) : appendScript(`${v86Base()}libv86.js`)).catch((error: unknown) => {
			v86ScriptPromise = null;
			throw error;
		});
		await v86ScriptPromise;
	}
	const constructor = getV86();
	if (!constructor) throw new Error('The v86 emulator core is missing');
	return constructor;
}

// what fetches a streamed disk or state: the host's proxy, else the transport of the page's Stomp
// controller (the one vibeBrowser's tabs use)
async function remoteFetch(): Promise<(url: string, init: RequestInit) => Promise<Response>> {
	const network = hostNetwork;
	if (network) {
		return (url, init) => network(url, {
			method: init.method,
			headers: init.headers as Record<string, string> | undefined,
			signal: init.signal ?? undefined,
		});
	}
	return (url, init) => stompFetch(url, {
		method: init.method,
		headers: init.headers as Record<string, string> | undefined,
		body: init.body,
		signal: init.signal ?? undefined,
	});
}

// the core, BIOS and image options of a launch: the site's own files, or the pinned ones
async function machineFiles(item: Profile): Promise<Pick<V86Options, 'bios' | 'vga_bios'> & Partial<V86Options>> {
	const network = hostNetwork;
	const diskOf = async (value: Disk | undefined): Promise<Disk | undefined> => {
		if (!value?.image) return value;
		const { image, ...rest } = value;
		if (!network) return { ...rest, url: `${v86Base()}images/${image}` };
		const pinned = v86Images[image];
		if (!pinned) throw new Error(`${image} is not a pinned image`);
		return { ...rest, buffer: await pinnedFile(pinned, network) };
	};
	const [fda, hda, cdrom] = await Promise.all([diskOf(item.fda), diskOf(item.hda), diskOf(item.cdrom)]);
	const disks = { ...(fda && { fda }), ...(hda && { hda }), ...(cdrom && { cdrom }) };
	if (!network) {
		const base = v86Base();
		return { wasm_path: `${base}v86.wasm`, bios: { url: `${base}bios/seabios.bin` }, vga_bios: { url: `${base}bios/vgabios.bin` }, ...disks };
	}
	const [wasm, bios, vgaBios] = await Promise.all([pinnedFile(v86Core.wasm, network), pinnedFile(v86Core.bios, network), pinnedFile(v86Core.vgaBios, network)]);
	return {
		wasm_fn: async (imports) => (await WebAssembly.instantiate(wasm, imports)).instance.exports,
		bios: { buffer: bios },
		vga_bios: { buffer: vgaBios },
		...disks,
	};
}

// the saved state of a local machine, when one was made with this core and this image; null
// (start it cold) for anything else. The embedded desktop reads only pinned files, and the
// states are not pinned, so it always starts cold
let stateManifest: Promise<StateManifest | null> | null = null;
async function machineState(key: string, item: Profile): Promise<{ entry: MachineState; data: ArrayBuffer } | null> {
	if (hostNetwork || item.streamed) return null;
	stateManifest ??= fetch(`${v86Base()}states/states.json`)
		.then((response) => (response.ok ? (response.json() as Promise<StateManifest>) : null))
		.catch(() => null);
	const manifest = await stateManifest;
	const entry = manifest?.machines[key];
	if (!manifest || !entry) return null;
	const pinned = v86Images[entry.image];
	const matches =
		manifest.core['libv86.js'] === v86Core.script.sha256 &&
		manifest.core['v86.wasm'] === v86Core.wasm.sha256 &&
		manifest.core['seabios.bin'] === v86Core.bios.sha256 &&
		manifest.core['vgabios.bin'] === v86Core.vgaBios.sha256 &&
		manifest.options.memory_size === (item.memory_size ?? memorySize) &&
		manifest.options.vga_memory_size === vgaMemorySize &&
		item[entry.disk]?.image === entry.image &&
		pinned?.sha256 === entry.imageSha256;
	if (!matches) {
		console.warn(`v86: the saved state of ${item.name} was made with other files, starting it cold`);
		return null;
	}
	try {
		const response = await fetch(`${v86Base()}states/${entry.file}`, { integrity: entry.integrity });
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		return { entry, data: await response.arrayBuffer() };
	} catch (error) {
		console.warn(`v86: cannot fetch the saved state of ${item.name}, starting it cold`, error);
		return null;
	}
}

// the saved state of a streamed machine, when one was made with this core over this disk; null
// (start it cold) otherwise. Like the local states, it is not pinned, so the embedded desktop
// starts it cold
let streamedManifest: Promise<StreamedManifest | null> | null = null;
async function streamedState(key: string, item: Profile): Promise<ArrayBuffer | null> {
	if (hostNetwork || !item.streamed) return null;
	streamedManifest ??= fetch(`${v86Base()}states/streamed.json`)
		.then((response) => (response.ok ? (response.json() as Promise<StreamedManifest>) : null))
		.catch(() => null);
	const manifest = await streamedManifest;
	const entry = manifest?.machines[key];
	if (!manifest || !entry) return null;
	const matches =
		manifest.core['libv86.js'] === v86Core.script.sha256 &&
		manifest.core['v86.wasm'] === v86Core.wasm.sha256 &&
		manifest.core['seabios.bin'] === v86Core.bios.sha256 &&
		manifest.core['vgabios.bin'] === v86Core.vgaBios.sha256 &&
		manifest.options.memory_size === (item.memory_size ?? memorySize) &&
		manifest.options.vga_memory_size === vgaMemorySize &&
		item.hda?.url === entry.url &&
		item.hda.size === entry.size;
	if (!matches) {
		console.warn(`v86: the saved state of ${item.name} was made with other files, starting it cold`);
		return null;
	}
	try {
		const response = await fetch(`${v86Base()}states/${entry.file}`, { integrity: entry.integrity });
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		return await response.arrayBuffer();
	} catch (error) {
		console.warn(`v86: cannot fetch the saved state of ${item.name}, starting it cold`, error);
		return null;
	}
}

// a restored guest still has the clock of the moment its state was saved: move its clock words
// forward by the state's age, and give a DOS its BIOS tick count (the time of day, UTC like the
// real time clock v86 emulates). The real time clock itself catches up by itself
function correctClock(vm: V86Instance, state: MachineState): void {
	const memory = (vm as V86Instance & { v86?: { cpu?: { mem8?: Uint8Array } } }).v86?.cpu?.mem8;
	if (!memory) return;
	const view = new DataView(memory.buffer, memory.byteOffset, memory.byteLength);
	const now = Date.now();
	const seconds = Math.round((now - state.savedAt) / 1000);
	const days = Math.floor(now / 86400000) - Math.floor(state.savedAt / 86400000);
	const ns = BigInt(seconds) * 1000000000n;
	const words = (kind: ClockKind): number[] => (state.clock[kind] ?? []).filter((at) => at >= 0 && at + 8 <= memory.byteLength);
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

// the guest network's relay, as v86 names a wisp server
const guestRelay = (): string | undefined => {
	const relay = hostNetwork ? hostRelay : wispEndpoint;
	return relay && /^wss?:/i.test(relay) ? relay.replace(/^wss:/i, 'wisps:').replace(/^ws:/i, 'wisp:') : undefined;
};

function installCopyShRelay(): void {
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
		let request: { method: string; url: string; headers: Record<string, string>; abort: AbortController; response?: Response } | null = null;
		(xhr as XMLHttpRequest & { open: (...args: unknown[]) => void }).open = (method: unknown, url: unknown, ...args: unknown[]) => {
			if (!matches(String(url))) {
				request = null;
				originalOpen(method, url, ...args);
				return;
			}
			if (args[0] === false) throw new Error('Synchronous requests are unavailable for streamed VM disks');
			request = { method: String(method).toUpperCase(), url: new URL(String(url), location.href).href, headers: {}, abort: new AbortController() };
			setState(xhr, { readyState: 1, status: 0, response: null, responseURL: request.url });
			trigger(xhr, 'readystatechange');
		};
		xhr.setRequestHeader = (name, value) => {
			if (!request) return originalHeader(name, value);
			if (name.toLowerCase() !== 'x-accept-encoding') request.headers[name] = value;
		};
		xhr.getResponseHeader = (name) => request ? request.response?.headers.get(name) ?? null : originalResponseHeader(name);
		xhr.getAllResponseHeaders = () => request ? [...(request.response?.headers.entries() ?? [])].map(([key, value]) => `${key}: ${value}`).join('\r\n') : originalResponseHeaders();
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
					const response = await relayed(item.url, { method: item.method, headers: { 'Accept-Encoding': 'identity', ...item.headers }, body: requestBody ?? undefined, signal: item.abort.signal });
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
					const result: unknown = xhr.responseType === 'json' ? JSON.parse(text()) : xhr.responseType === 'text' || xhr.responseType === '' ? text() : xhr.responseType === 'blob' ? new Blob([bytes]) : bytes.buffer;
					setState(xhr, { readyState: 4, response: result, responseText: typeof result === 'string' ? result : undefined });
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

function labeledButton(label: string, title?: string): HTMLButtonElement {
	const button = document.createElement('button');
	button.type = 'button';
	button.textContent = label;
	if (title) button.title = title;
	return button;
}

export function launchEmulator(api: DesktopAPI, profile = 'freedos'): void {
	if (active) {
		if (profiles[profile]) active.load(profile);
		active.window.focus();
		return;
	}
	const initial = profiles[profile] ? profile : 'freedos';
	api.openWindow({
		title: 'Emulator',
		appId: 'emulator',
		icon: 'apps/24/bash.png',
			width: 640,
			height: 435,
		y: 26,
		minWidth: 380,
		minHeight: 260,
			resizable: false,
		render: (win) => {
			const root = document.createElement('div');
			root.className = 'vibe-emulator';
			// xfwm4 lays out no maximize button for a window that cannot be resized (frame.c
			// frameButtonOffset skips 'M' unless CLIENT_CAN_MAXIMIZE_WINDOW, which needs
			// XFWM_FLAG_IS_RESIZABLE, cleared in client.c when min size equals max size), and
			// keeps minimize; the Emulator sizes itself to the guest screen
			win.controls.querySelector<HTMLElement>('.vo-window-maximize')?.style.setProperty('display', 'none');
			// the running profile: the checked radio item of the Systems and Online menus
			let current = initial;
			let savedState: ArrayBuffer | null = null;
			const stateFile = document.createElement('input');
			stateFile.type = 'file';
			stateFile.accept = '.bin,application/octet-stream';
			stateFile.hidden = true;
			const icon = (name: string): { icon: string; icon2x: string } => ({ icon: assetUrl(`/tango/actions/16/${name}.png`), icon2x: assetUrl(`/tango/actions/32/${name}.png`) });
			const profileRows = (category: Profile['category']): GtkMenuRow[] =>
				Object.entries(profiles)
					.filter(([, item]) => item.category === category)
					.map(([key, item]) => ({ label: item.name.replaceAll('_', '__'), kind: 'radio' as const, checked: key === current, activate: () => loadProfile(key) }));
			// a GTK application's menubar: the machine's actions, its state, what is shown, and the
			// systems to run, built when a menu opens so sensitivity and checks follow the machine
			const menubar = createGtkMenubar([
				{ label: '_Machine', rows: () => [
					{ label: '_Run', ...icon('media-playback-start'), sensitive: !instance?.is_running(), activate: () => runMachine() },
					{ label: '_Pause', ...icon('media-playback-pause'), sensitive: !!instance?.is_running(), activate: () => instance?.stop() },
					{ label: 'Re_boot', ...icon('view-refresh'), sensitive: !!instance, activate: () => instance?.restart() },
					'separator',
					{ label: 'Send Ctrl+Alt+_Delete', sensitive: !!instance, activate: () => sendCtrlAltDel() },
					{ label: '_Lock Cursor', sensitive: !!instance, activate: () => lockCursor() },
				] },
				{ label: '_State', rows: () => [
					{ label: '_Save State', ...icon('document-save'), sensitive: !!instance, activate: () => void saveState() },
					{ label: '_Restore State', sensitive: !!instance && !!savedState, activate: () => void restoreState() },
					'separator',
					{ label: 'Save to _File...', ...icon('document-save-as'), sensitive: !!instance, activate: () => void saveStateFile() },
					{ label: '_Load from File...', ...icon('document-open'), sensitive: !!instance, activate: () => stateFile.click() },
				] },
				{ label: '_View', rows: () => [
					{ label: '_Keyboard Input', kind: 'check', checked: root.classList.contains('vibe-emulator-keyboard-open'), activate: () => root.classList.toggle('vibe-emulator-keyboard-open') },
				] },
				// Systems holds local and streamed operating systems together, followed by the
				// boot sector and floppy games under a separator
				{ label: 'S_ystems', rows: () => [...profileRows('Systems'), 'separator', ...profileRows('Games')] },
			], { label: 'Emulator', onClose: () => enableKeys() });
			menubar.element.classList.add('vibe-emulator-menubar');
			const viewport = document.createElement('div');
			viewport.className = 'vibe-emulator-viewport';
			const screen = document.createElement('div');
			screen.className = 'vibe-emulator-screen';
			screen.tabIndex = 0;
			screen.setAttribute('aria-label', 'Emulator display. Click to type into the guest.');
			viewport.appendChild(screen);
			// View > Keyboard Input: text and keys the browser cannot type into the guest
			const keybar = document.createElement('div');
			keybar.className = 'vibe-emulator-keybar';
			const keyText = document.createElement('input');
			keyText.type = 'text';
			keyText.className = 'vibe-emulator-text';
			keyText.placeholder = 'Type text into VM';
			keyText.setAttribute('aria-label', 'Text to send to emulator');
			const send = labeledButton('Send');
			const ctrlAltDel = labeledButton('Ctrl+Alt+Del');
			keybar.append(keyText, send, ctrlAltDel);
			// GtkStatusbar: what the machine is doing
			const statusbar = document.createElement('div');
			statusbar.className = 'vibe-emulator-statusbar';
			const status = document.createElement('span');
			status.className = 'vibe-emulator-status';
			status.setAttribute('role', 'status');
			const lockHint = document.createElement('span');
			lockHint.className = 'vibe-emulator-hint';
			lockHint.textContent = 'Cursor locked (Right Alt to release)';
			lockHint.hidden = true;
			statusbar.append(status, lockHint);
			root.append(menubar.element, viewport, keybar, statusbar, stateFile);
			win.content.appendChild(root);

			let instance: V86Instance | null = null;
			let closed = false;
			let generation = 0;
			let operation = Promise.resolve();
			// the statusbar holds the machine's state (Running X, X paused, a load or start
			// failure); the result of an action shows over it for 4 s and then gives way to it,
			// as an application pops the message it pushed on a GtkStatusbar
			let state = '';
			let noteTimer = 0;
			const tell = (text: string) => {
				if (closed) return;
				window.clearTimeout(noteTimer);
				noteTimer = 0;
				state = text;
				status.textContent = text;
			};
			const note = (text: string) => {
				if (closed) return;
				window.clearTimeout(noteTimer);
				status.textContent = text;
				noteTimer = window.setTimeout(() => {
					noteTimer = 0;
					if (!closed) status.textContent = state;
				}, 4000);
			};
			const enableKeys = () => {
				if (instance) instance.keyboard_set_status(document.activeElement === screen && instance.is_running());
			};
			const resetScreen = () => {
				const text = document.createElement('div');
				text.className = 'vibe-emulator-text-screen';
				const canvas = document.createElement('canvas');
				canvas.width = 640;
				canvas.height = 400;
				screen.replaceChildren(text, canvas);
			};
				const resizeToScreen = () => {
					if(closed)return;
					const canvas = screen.querySelector('canvas');
					if(!canvas)return;
					const sw = canvas.width || 640;
					const sh = canvas.height || 400;
					const maxW = Math.max(1, window.innerWidth - 20);
					// the menubar and statusbar as the GTK theme lays them out (52 px for Adwaita and
					// for Arc at 1x), so a 640x400 text screen stays 1:1 under every theme
					const bars = menubar.element.offsetHeight + statusbar.offsetHeight;
					const maxH = Math.max(1, window.innerHeight - 26 - 30 - bars - 20);
					const scale = Math.min(sw <= 400 && sh <= 300 ? 2 : 1, maxW / sw, maxH / sh);
					const drawW = Math.max(1, Math.round(sw * scale));
					const drawH = Math.max(1, Math.round(sh * scale));
					win.setSize(Math.max(640, drawW), drawH + bars + 10 + 20);
				};
				const screenObserver = new MutationObserver(resizeToScreen);
				screenObserver.observe(screen, {attributes: true, attributeFilter: ['width', 'height'], childList: true, subtree: true});
				const onViewportResize = () => resizeToScreen();
				window.addEventListener('resize', onViewportResize);
				// a theme, font or DPI change resizes the bars, and the window follows
				const barsObserver = new ResizeObserver(() => resizeToScreen());
				barsObserver.observe(menubar.element);
				barsObserver.observe(statusbar);
			// v86 builds a machine asynchronously: its wasm core first (until then
			// destroy () throws a TypeError on the missing core), then the devices
			// and disks, then emulator-loaded, and with autostart it runs. A machine
			// stopped before that would go on to start after its window closed, so
			// destroy waits for the load to end (loaded, or a disk that did not
			// download) and stops what it built
			const loads = new WeakMap<V86Instance, Promise<void>>();
			const destroy = async () => {
				const old = instance;
				instance = null;
				if (!old) return;
				await loads.get(old);
				if (!(old as V86Instance & { v86?: unknown }).v86) return;
				await speakerLoaded(old);
				try { await old.stop(); } catch (error) { console.error('v86 stop:', error); }
				try { await old.destroy(); } catch (error) { console.error('v86 destroy:', error); }
			};
			// a local machine opens from its saved state (machineState) when there is one; COLD
			// boots it from its disk, which is also what happens when the state does not load
			const loadProfile = (selected: string, cold = false) => {
				const item = profiles[selected];
				if (!item) return;
				current = selected;
				const sequence = ++generation;
				operation = operation.catch(() => {}).then(async () => {
					await destroy();
					if (closed || sequence !== generation) return;
					tell(`Loading ${item.name}...`);
					try {
						if (item.streamed) {
							tell(`Connecting to relay for ${item.name}...`);
							await remoteFetch();
							installCopyShRelay();
						}
						if (hostNetwork) tell(`Fetching the emulator for ${item.name}...`);
						const [Constructor, files, state, streamed] = await Promise.all([ensureV86(), machineFiles(item), cold ? null : machineState(selected, item), cold ? null : streamedState(selected, item)]);
						if (closed || sequence !== generation) return;
						resetScreen();
							resizeToScreen();
						const { name: _name, category: _category, streamed: _streamed, fda: _fda, hda: _hda, cdrom: _cdrom, ...options } = item;
						const relay = guestRelay();
						// a state carries its disk, so the disk starts as zeros of its size and the
						// image is not downloaded. A local guest keeps the network card's address
						// from any state it restores (this one or one from the State menu), the
						// address its driver already uses
						const disk = state && item[state.entry.disk];
						const vm = new Constructor({
							...files,
							...(state && disk && { [state.entry.disk]: { buffer: new ArrayBuffer(disk.size), size: disk.size } }),
							screen_container: screen,
							screen: { use_graphical_text: true, scale: 1 },
							memory_size: memorySize,
							vga_memory_size: vgaMemorySize,
							...(relay && { network_relay_url: relay }),
							autostart: !state && !streamed,
							...(!item.streamed && { preserve_mac_from_state_image: true }),
							...options,
						});
						instance = vm;
						loads.set(vm, new Promise<void>((resolve) => {
							vm.add_listener('emulator-loaded', () => resolve());
							vm.add_listener('download-error', () => resolve());
							// a core that never instantiated sends neither event
							setTimeout(resolve, 60000);
						}));
						// a streamed machine's state holds the blocks its guest wrote and keeps
						// the streamed disk under them
						if (state || streamed) {
							let data: ArrayBuffer | null = state?.data ?? streamed;
							vm.add_listener('emulator-loaded', () => {
								const saved = data;
								data = null;
								if (!saved || vm !== instance || generation !== sequence || closed) return;
								void (async () => {
									try {
										await vm.restore_state(saved);
										if (state) correctClock(vm, state.entry);
										vm.run();
									} catch (error) {
										console.warn(`v86: the saved state of ${item.name} did not load, starting it cold`, error);
										if (vm === instance && generation === sequence && !closed) loadProfile(selected, true);
									}
								})();
							});
						}
						// v86's speaker calls audio_context.resume() on every start and
						// suspend() on every stop without handling the promises; a resume
						// still waiting for a user gesture is rejected when destroy()
						// closes the context, as an uncaught "AudioContext is closed".
						// This listener is registered before the speaker's own (created
						// later in continue_init), so it runs first and handles them.
						vm.add_listener('emulator-started', () => {
							const audio = vm.speaker_adapter?.audio_context;
							if (!audio || quietAudio.has(audio)) return;
							quietAudio.add(audio);
							const resume = audio.resume.bind(audio);
							const suspend = audio.suspend.bind(audio);
							audio.resume = () => resume().catch(() => {});
							audio.suspend = () => suspend().catch(() => {});
						});
						vm.add_listener('download-progress', (event) => {
							if (generation === sequence && event.total) tell(`Downloading ${event.file_name ?? 'disk'} ${Math.round((event.loaded ?? 0) / event.total * 100)}%`);
						});
						vm.add_listener('download-error', (event) => { if (generation === sequence) tell(`Failed to download ${event.file_name ?? 'disk'}`); });
						vm.add_listener('emulator-ready', () => { if (generation === sequence) tell(`${item.name} ready`); });
						vm.add_listener('emulator-started', () => { if (generation === sequence) tell(`Running ${item.name}`); });
						vm.add_listener('emulator-stopped', () => {
							if (generation === sequence) {
								releasePointerLock();
								tell(`${item.name} paused`);
							}
						});
					} catch (error) {
						if (generation === sequence && !closed) tell(`Cannot start ${item.name}: ${String(error instanceof Error ? error.message : error)}`);
					}
				});
			};
			active = { window: win, load: loadProfile };
			const runMachine = () => { if (instance) instance.run(); else loadProfile(current); };
			const isPointerLocked = (): boolean => document.pointerLockElement === screen || (document.pointerLockElement === document.body && document.activeElement === screen);
			const syncPointerLockUi = (): void => {
				const locked = isPointerLocked();
				screen.classList.toggle('vibe-emulator-locked', locked);
				lockHint.hidden = !locked;
			};
			const releasePointerLock = (): void => {
				if (isPointerLocked() && typeof document.exitPointerLock === 'function') document.exitPointerLock();
				syncPointerLockUi();
			};
			const lockCursor = () => {
				if (!instance) return;
				screen.focus({ preventScroll: true });
				enableKeys();
				instance.mouse_set_status(true);
				if (isPointerLocked()) {
					syncPointerLockUi();
					return;
				}
				const target = screen as HTMLElement & {
					requestPointerLock(options?: { unadjustedMovement?: boolean }): Promise<void> | void;
				};
				const tryPlainLock = (): void => {
					try {
						const fallback = target.requestPointerLock();
						if (fallback && typeof fallback.then === 'function') void fallback.then(syncPointerLockUi, () => {});
						else syncPointerLockUi();
					} catch {}
				};
				try {
					const lock = target.requestPointerLock({ unadjustedMovement: true });
					if (lock && typeof lock.then === 'function') void lock.then(syncPointerLockUi, tryPlainLock);
					else syncPointerLockUi();
				} catch {
					tryPlainLock();
				}
			};
			let swallowAltRightUp = false;
			const onWindowKeyDown = (event: KeyboardEvent): void => {
				if (event.code !== 'AltRight') return;
				if (!isPointerLocked() && !swallowAltRightUp) return;
				swallowAltRightUp = true;
				event.preventDefault();
				event.stopPropagation();
				event.stopImmediatePropagation();
				releasePointerLock();
			};
			const onWindowKeyUp = (event: KeyboardEvent): void => {
				if (event.code !== 'AltRight' || !swallowAltRightUp) return;
				swallowAltRightUp = false;
				event.preventDefault();
				event.stopPropagation();
				event.stopImmediatePropagation();
			};
			document.addEventListener('pointerlockchange', syncPointerLockUi);
			window.addEventListener('keydown', onWindowKeyDown, true);
			window.addEventListener('keyup', onWindowKeyUp, true);
			screen.addEventListener('pointerdown', () => {
				screen.focus({ preventScroll: true });
				enableKeys();
			});
			screen.addEventListener('click', () => {
				if (closed || !instance || !instance.is_running() || isPointerLocked()) return;
				lockCursor();
			});
			screen.addEventListener('focus', enableKeys);
			screen.addEventListener('blur', () => {
				swallowAltRightUp = false;
				if (instance) instance.keyboard_set_status(false);
			});
			const sendText = async () => {
				if (!instance || !keyText.value) return;
				try { await instance.keyboard_send_text(keyText.value); keyText.value = ''; } catch (error) { note(`Keyboard input failed: ${String(error)}`); }
			};
			send.addEventListener('click', () => void sendText());
			keyText.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); void sendText(); } });
			const sendCtrlAltDel = () => {
				if (instance) void instance.keyboard_send_scancodes([0x1d, 0x38, 0x53, 0xd3, 0xb8, 0x9d]);
			};
			ctrlAltDel.addEventListener('click', sendCtrlAltDel);
			const saveState = async () => {
				if(!instance)return;
				try{
					savedState = await instance.save_state();
					note('Saved state (' + Math.round(savedState.byteLength / 1024) + ' KB)');
				}catch(error){note('Save failed: ' + String(error));}
			};
			const restoreState = async () => {
				if(!instance || !savedState){note('Nothing saved yet');return;}
				try{
					await instance.stop();
					await instance.restore_state(savedState);
					instance.run();
					note('State restored');
				}catch(error){note('Restore failed: ' + String(error));}
			};
			const saveStateFile = async () => {
				if (!instance) return;
				try {
					const data = await instance.save_state();
					if (closed) return;
					const objectURL = URL.createObjectURL(new Blob([data]));
					const anchor = document.createElement('a');
					anchor.href = objectURL;
					anchor.download = `${current}.v86state.bin`;
					anchor.click();
					URL.revokeObjectURL(objectURL);
					note('State saved');
				} catch (error) { note(`Save failed: ${String(error)}`); }
			};
			stateFile.addEventListener('change', async () => {
					const file = stateFile.files?.[0];
					stateFile.value = '';
					if (!file || !instance) return;
					const vm = instance;
					try {
						const data = await file.arrayBuffer();
						if (vm !== instance || closed) return;
						await vm.stop();
						await vm.restore_state(data);
						vm.run();
						note('State restored');
					} catch (error) { note(`Restore failed: ${String(error)}`); }
			});
			resetScreen();
			resizeToScreen();
			loadProfile(initial);
			return () => {
				closed = true;
				swallowAltRightUp = false;
				releasePointerLock();
				document.removeEventListener('pointerlockchange', syncPointerLockUi);
				window.removeEventListener('keydown', onWindowKeyDown, true);
				window.removeEventListener('keyup', onWindowKeyUp, true);
				window.clearTimeout(noteTimer);
				screenObserver.disconnect();
				barsObserver.disconnect();
				menubar.dispose();
				window.removeEventListener('resize', onViewportResize);
				generation++;
				if (active?.window === win) active = null;
				void operation.then(destroy, destroy);
			};
		},
	});
}

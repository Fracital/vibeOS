// The v86 Worker: runs libv86.js + v86.wasm (v86, v86_64, or v64) completely off the page thread.
//
// v86 normally draws into a DOM screen_container. Here it gets none, so it builds its headless
// text-only screen adapter; this file replaces that adapter's methods in place, which is the object
// the VGA device holds, and turns every screen call into a message: changed rectangles of the RGBA
// framebuffer as transferable ArrayBuffers in graphical mode, and the text cell grid in text mode.
// The page (v86WorkerClient.ts) paints them and forwards keyboard and mouse input back.
//
// Frames are throttled with an ack from the page, so a slow page never queues up frames here.
import { V86VextBlockBuffer } from './v86Vext';
import {
	V86_FORWARDED_EVENTS,
	isValidV86StateBuffer,
	type V86Backend,
	type V86WorkerMethod,
	type V86WorkerOptions,
	type V86WorkerRequest,
	type V86WorkerResponse,
} from './v86WorkerProtocol';

interface WorkerEmulator {
	bus: { send(event: string, data?: unknown): void };
	v86?: { cpu?: { instruction_counter?: number; devices?: { vga?: { screen_fill_buffer(): void } } } };
	screen_adapter: Record<string, unknown>;
	add_listener(event: string, fn: (...args: unknown[]) => void): void;
	[key: string]: unknown;
}

type WorkerScope = {
	postMessage(message: V86WorkerResponse, transfer?: Transferable[]): void;
	onmessage: ((ev: MessageEvent<V86WorkerRequest>) => void) | null;
};
const scope = self as unknown as WorkerScope;

let emu: WorkerEmulator | null = null;
let frameInFlight = false;
let graphical = false;
let cols = 80;
let rows = 25;
let cells = new Int32Array(cols * rows * 4);
let textDirty = false;
let cursorRow = 0;
let cursorCol = 0;
let cursorVisible = true;
let timer: ReturnType<typeof setInterval> | null = null;
let statsTick = 0;

function post(message: V86WorkerResponse, transfer: Transferable[] = []): void {
	scope.postMessage(message, transfer);
}

let loadedLibUrl: string | null = null;
let loadedLibCtor: (new (options: V86WorkerOptions) => WorkerEmulator) | null = null;

async function loadLibrary(url: string, backend: V86Backend): Promise<new (options: V86WorkerOptions) => WorkerEmulator> {
	if (loadedLibCtor && loadedLibUrl === url) return loadedLibCtor;
	const g = globalThis as unknown as Record<string, unknown>;
	const existing = backend === 'v64' ? g.V64 : undefined;
	if (typeof existing === 'function') return existing as never;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
	const source = await res.text();
	// libv86.js assigns module.exports.V86 when a module object exists. A module Worker has no
	// importScripts, so evaluate it with a private module object instead.
	const mod: { exports: Record<string, unknown> } = { exports: {} };
	new Function('module', 'exports', source)(mod, mod.exports);
	const ctor = backend === 'v64' ? (mod.exports.V64 ?? mod.exports.V86) : mod.exports.V86;
	if (typeof ctor !== 'function') throw new Error(`${url} loaded without exposing a constructor`);
	loadedLibUrl = url;
	loadedLibCtor = ctor as never;
	return loadedLibCtor;
}

function hydrateDrive(drive: unknown): unknown {
	const d = drive as { __vext?: boolean; url?: string; size?: number } | undefined;
	if (d && d.__vext && typeof d.url === 'string') {
		return new V86VextBlockBuffer(d.url, d.size ?? 0, {
			onError: (msg) => post({ type: 'event', event: 'download-error', data: { file_name: d.url, message: msg } }),
		});
	}
	return drive;
}

function flushText(): void {
	if (!textDirty) return;
	textDirty = false;
	post({
		type: 'text',
		cols,
		rows,
		cells: cells.slice(),
		cursorRow,
		cursorCol,
		cursorVisible,
	});
}

function installScreen(e: WorkerEmulator): void {
	const s = e.screen_adapter;
	const emit = (event: string, data: unknown): void => post({ type: 'event', event, data });
	s.set_mode = (isGraphical: boolean): void => {
		graphical = Boolean(isGraphical);
		if (!graphical) textDirty = true;
	};
	s.set_size_text = (c: number, r: number): void => {
		if (c === cols && r === rows && cells.length === c * r * 4) return;
		cols = c;
		rows = r;
		cells = new Int32Array(c * r * 4);
		textDirty = true;
		post({ type: 'size', graphical: false, w: c * 9, h: r * 16, cols: c, rows: r });
		emit('screen-set-size-text', [c, r]);
	};
	s.set_size_graphical = (w: number, h: number): void => {
		graphical = true;
		post({ type: 'size', graphical: true, w, h });
		emit('screen-set-size-graphical', [w, h]);
	};
	s.put_char = (row: number, col: number, chr: number, flags: number, bg: number, fg: number): void => {
		const i = 4 * (row * cols + col);
		if (i < 0 || i + 3 >= cells.length) return;
		cells[i] = chr;
		cells[i + 1] = flags;
		cells[i + 2] = bg;
		cells[i + 3] = fg;
		textDirty = true;
	};
	s.update_cursor = (row: number, col: number): void => {
		cursorRow = row;
		cursorCol = col;
		textDirty = true;
	};
	s.update_cursor_scanline = (start: number, end: number): void => {
		cursorVisible = !(start & 0x20);
		void end;
		textDirty = true;
	};
	s.clear_screen = (): void => {
		cells.fill(0);
		textDirty = true;
	};
	s.clear_text_state = (): void => {
		cells.fill(0);
		textDirty = true;
	};
	s.update_buffer = (layers: Array<{ image_data: ImageData; screen_x: number; screen_y: number; buffer_x: number; buffer_y: number; buffer_width: number; buffer_height: number }>): void => {
		for (const l of layers) {
			const w = l.buffer_width;
			const h = l.buffer_height;
			if (w <= 0 || h <= 0) continue;
			const stride = l.image_data.width * 4;
			const src = l.image_data.data;
			const out = new Uint8ClampedArray(w * h * 4);
			for (let y = 0; y < h; y++) {
				const from = (l.buffer_y + y) * stride + l.buffer_x * 4;
				out.set(src.subarray(from, from + w * 4), y * w * 4);
			}
			post({ type: 'frame', x: l.screen_x, y: l.screen_y, w, h, data: out.buffer }, [out.buffer]);
		}
		frameInFlight = true;
	};
	s.set_font_bitmap = (): void => {};
	s.set_font_page = (): void => {};
	s.set_scale = (): void => {};
	s.destroy = (): void => {};
	s.pause = (): void => {};
	s.continue = (): void => {};
	(s.set_size_text as (c: number, r: number) => void)(80, 25);
}

function startPump(e: WorkerEmulator): void {
	timer = setInterval(() => {
		const vga = e.v86?.cpu?.devices?.vga;
		if (graphical && vga && !frameInFlight) {
			try {
				vga.screen_fill_buffer();
			} catch (err) {
				post({ type: 'event', event: 'download-error', data: { message: String(err) } });
			}
		}
		if (!graphical) flushText();
		if (++statsTick % 30 === 0) {
			post({ type: 'stats', instructions: e.v86?.cpu?.instruction_counter ?? 0 });
		}
	}, 16);
}

function sanitize(event: string, args: unknown[]): unknown {
	const first = args[0];
	if (event === 'download-error') {
		const ev = (first ?? {}) as { file_name?: string; request?: { status?: number } };
		return { file_name: ev.file_name, request: { status: ev.request?.status } };
	}
	return first;
}

async function init(req: Extract<V86WorkerRequest, { type: 'init' }>): Promise<void> {
	const Ctor = await loadLibrary(req.libUrl, req.backend);
	const options = { ...req.options } as V86WorkerOptions;
	for (const key of ['hda', 'cdrom', 'fda']) {
		if (options[key]) options[key] = hydrateDrive(options[key]);
	}
	const e = new Ctor(options);
	emu = e;
	installScreen(e);
	for (const event of V86_FORWARDED_EVENTS) {
		if (event === 'screen-set-size-graphical' || event === 'screen-set-size-text') continue;
		e.add_listener(event, (...args: unknown[]) => post({ type: 'event', event, data: sanitize(event, args) }));
	}
	startPump(e);
}

async function call(method: V86WorkerMethod, args: unknown[]): Promise<unknown> {
	const e = emu;
	if (!e) throw new Error('v86 worker is not initialized');
	const fn = (name: string): ((...a: unknown[]) => unknown) => {
		const f = e[name];
		if (typeof f !== 'function') throw new Error(`v86 has no ${name}`);
		return (f as (...a: unknown[]) => unknown).bind(e);
	};
	switch (method) {
		case 'destroy': {
			if (timer !== null) clearInterval(timer);
			timer = null;
			emu = null;
			await fn('destroy')();
			return undefined;
		}
		case 'save_state':
			return await fn('save_state')();
		case 'restore_state': {
			const stateBuf = args[0];
			if (!isValidV86StateBuffer(stateBuf)) {
				throw new Error('Invalid v86/v86_64 snapshot buffer.');
			}
			const result = await fn('restore_state')(stateBuf);
			frameInFlight = false;
			if (graphical) {
				try {
					e.v86?.cpu?.devices?.vga?.screen_fill_buffer?.();
				} catch {
					// screen pump will paint the restored frame on the next tick
				}
			} else {
				textDirty = true;
				flushText();
			}
			return result;
		}
		case 'set_volume': {
			const sp = e.speaker_adapter as { mixer?: { set_volume?: (v: number) => void } } | undefined;
			sp?.mixer?.set_volume?.(Number(args[0]));
			return undefined;
		}
		case 'destroy_network': {
			(e.network_adapter as { destroy?: () => void } | undefined)?.destroy?.();
			return undefined;
		}
		default:
			return await fn(method)(...args);
	}
}

scope.onmessage = (ev: MessageEvent<V86WorkerRequest>): void => {
	const msg = ev.data;
	switch (msg.type) {
		case 'init':
			init(msg).then(
				() => post({ type: 'result', id: msg.id, ok: true }),
				(err) => post({ type: 'result', id: msg.id, ok: false, error: String((err as Error)?.message ?? err) }),
			);
			break;
		case 'call':
			call(msg.method, msg.args).then(
				(value) => {
					const transfer = value instanceof ArrayBuffer ? [value] : [];
					post({ type: 'result', id: msg.id, ok: true, value }, transfer);
				},
				(err) => post({ type: 'result', id: msg.id, ok: false, error: String((err as Error)?.message ?? err) }),
			);
			break;
		case 'scancodes':
			(emu as unknown as { keyboard_send_scancodes?: (c: number[]) => void } | null)?.keyboard_send_scancodes?.(msg.codes);
			break;
		case 'bus':
			emu?.bus.send(msg.event, msg.data);
			break;
		case 'ackFrame':
			frameInFlight = false;
			break;
	}
};

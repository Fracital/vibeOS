// Page side of the v86 Worker: V86WorkerEmulator implements V86InstanceLike on top of a Worker, so
// V86Session drives it exactly like an in-page v86. It paints frames the worker sends onto a
// canvas and turns keyboard, mouse, wheel and pointer lock events into messages. The page thread
// never runs guest code.
import type { V86InstanceLike, V86Options } from './v86Session';
import {
	scancodesForKey,
	scancodesForText,
	serializeV86Options,
	type V86Backend,
	type V86WorkerMethod,
	type V86WorkerRequest,
	type V86WorkerResponse,
} from './v86WorkerProtocol';

type Listener = (...args: unknown[]) => void;

export interface V86WorkerLike {
	postMessage(message: V86WorkerRequest, transfer?: Transferable[]): void;
	terminate(): void;
	onmessage: ((ev: MessageEvent<V86WorkerResponse>) => void) | null;
	onerror: ((ev: ErrorEvent) => void) | null;
}

export interface V86WorkerEmulatorInit {
	options: V86Options;
	canvas: HTMLCanvasElement;
	libUrl: string;
	backend: V86Backend;
	/** Test hook: supply a fake worker. */
	createWorker?: () => V86WorkerLike;
	initTimeoutMs?: number;
}

export function canUseV86Worker(): boolean {
	return typeof Worker !== 'undefined' && typeof document !== 'undefined' && typeof OffscreenCanvas !== 'undefined';
}

function createDefaultWorker(): V86WorkerLike {
	// keep new URL(...) inline inside new Worker(...) so Vite bundles the worker
	return new Worker(new URL('./v86Worker.ts', import.meta.url), { type: 'module' }) as unknown as V86WorkerLike;
}

export class V86WorkerEmulator implements V86InstanceLike {
	private worker: V86WorkerLike | null = null;
	private readonly listeners = new Map<string, Set<Listener>>();
	private readonly earlyEvents: Array<{ event: string; data: unknown }> = [];
	private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
	private nextId = 1;
	private instructions = 0;
	private running = true;
	private keyboardEnabled = false;
	private mouseEnabled = true;
	private absoluteMouse = false;
	private ctx: CanvasRenderingContext2D | null = null;
	private lastText: Extract<V86WorkerResponse, { type: 'text' }> | null = null;
	private readonly cleanups: Array<() => void> = [];
	private buttons = 0;

	constructor(private readonly init: V86WorkerEmulatorInit) {
		this.ctx = init.canvas.getContext('2d', { alpha: false });
	}

	/** Spawns the worker, loads the library and builds the emulator inside it. */
	async start(): Promise<void> {
		const worker = (this.init.createWorker ?? createDefaultWorker)();
		this.worker = worker;
		worker.onmessage = (ev) => this.onMessage(ev.data);
		worker.onerror = (ev) => {
			const err = new Error(ev.message || 'v86 worker crashed');
			for (const p of this.pending.values()) p.reject(err);
			this.pending.clear();
			this.emit('download-error', { file_name: 'v86 worker', message: err.message });
		};
		const { options, transfer } = serializeV86Options(this.init.options);
		const id = this.nextId++;
		const ack = new Promise<unknown>((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
		});
		worker.postMessage({ type: 'init', id, libUrl: this.init.libUrl, backend: this.init.backend, options }, transfer);
		const timeoutMs = this.init.initTimeoutMs ?? 20_000;
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				ack,
				new Promise<never>((_, reject) => {
					timer = setTimeout(() => reject(new Error('v86 worker init timed out')), timeoutMs);
				}),
			]);
		} catch (err) {
			this.pending.delete(id);
			this.terminate();
			throw err;
		} finally {
			if (timer !== undefined) clearTimeout(timer);
		}
		this.bindInput();
	}

	private terminate(): void {
		for (const c of this.cleanups.splice(0)) c();
		this.worker?.terminate();
		this.worker = null;
	}

	private emit(event: string, data: unknown): void {
		const set = this.listeners.get(event);
		if (!set || set.size === 0) {
			if (
				event === 'emulator-ready' ||
				event === 'download-error' ||
				event === 'screen-set-size-graphical' ||
				event === 'screen-set-size-text' ||
				event === 'mouse-enable'
			) {
				this.earlyEvents.push({ event, data });
			}
			return;
		}
		for (const fn of [...set]) fn(data);
	}

	private onMessage(msg: V86WorkerResponse): void {
		switch (msg.type) {
			case 'result': {
				const p = this.pending.get(msg.id);
				if (!p) return;
				this.pending.delete(msg.id);
				if (msg.ok) p.resolve(msg.value);
				else p.reject(new Error(msg.error));
				return;
			}
			case 'event':
				if (msg.event === 'vmware-absolute-mouse') this.absoluteMouse = Boolean(msg.data);
				this.emit(msg.event, msg.data);
				return;
			case 'size': {
				const c = this.init.canvas;
				c.width = msg.w;
				c.height = msg.h;
				c.style.display = 'block';
				if (!msg.graphical) this.lastText = null;
				return;
			}
			case 'frame': {
				if (this.ctx) {
					const img = new ImageData(new Uint8ClampedArray(msg.data), msg.w, msg.h);
					this.ctx.putImageData(img, msg.x, msg.y);
				}
				this.worker?.postMessage({ type: 'ackFrame' });
				return;
			}
			case 'text':
				this.lastText = msg;
				this.paintText(msg);
				return;
			case 'stats':
				this.instructions = msg.instructions;
				return;
		}
	}

	// Text mode is painted onto the same canvas with 9x16 cells; the worker sends the cell grid.
	private paintText(t: Extract<V86WorkerResponse, { type: 'text' }>): void {
		const ctx = this.ctx;
		if (!ctx) return;
		const cw = 9;
		const ch = 16;
		const css = (v: number): string => `#${(v & 0xffffff).toString(16).padStart(6, '0')}`;
		ctx.font = '15px monospace';
		ctx.textBaseline = 'top';
		for (let r = 0; r < t.rows; r++) {
			for (let c = 0; c < t.cols; c++) {
				const i = 4 * (r * t.cols + c);
				ctx.fillStyle = css(t.cells[i + 2]);
				ctx.fillRect(c * cw, r * ch, cw, ch);
				const code = t.cells[i];
				if (code > 32) {
					ctx.fillStyle = css(t.cells[i + 3]);
					ctx.fillText(String.fromCharCode(code), c * cw, r * ch);
				}
			}
		}
		if (t.cursorVisible) {
			ctx.fillStyle = '#ccc';
			ctx.fillRect(t.cursorCol * cw, t.cursorRow * ch + ch - 2, cw, 2);
		}
	}

	private bindInput(): void {
		const canvas = this.init.canvas;
		const on = (el: HTMLElement | Document, type: string, fn: (e: never) => void, opts?: AddEventListenerOptions): void => {
			el.addEventListener(type, fn as EventListener, opts);
			this.cleanups.push(() => el.removeEventListener(type, fn as EventListener, opts));
		};
		const key = (down: boolean) => (e: KeyboardEvent): void => {
			if (!this.keyboardEnabled) return;
			const codes = scancodesForKey(e.code, down);
			if (!codes) return;
			e.preventDefault();
			this.worker?.postMessage({ type: 'scancodes', codes });
		};
		on(document, 'keydown', key(true));
		on(document, 'keyup', key(false));
		const locked = (): boolean => typeof document !== 'undefined' && document.pointerLockElement === canvas;
		on(canvas, 'mousemove', (e: MouseEvent) => {
			if (!this.mouseEnabled) return;
			if (this.absoluteMouse && !locked()) {
				const r = canvas.getBoundingClientRect();
				this.bus('mouse-absolute', [e.clientX - r.left, e.clientY - r.top, r.width, r.height]);
			} else {
				this.bus('mouse-delta', [e.movementX, -e.movementY]);
			}
		});
		const button = (down: boolean) => (e: MouseEvent): void => {
			if (!this.mouseEnabled) return;
			const bit = e.button === 0 ? 1 : e.button === 2 ? 2 : e.button === 1 ? 4 : 0;
			if (!bit) return;
			this.buttons = down ? this.buttons | bit : this.buttons & ~bit;
			this.bus('mouse-click', [!!(this.buttons & 1), !!(this.buttons & 4), !!(this.buttons & 2)]);
			e.preventDefault();
		};
		on(canvas, 'mousedown', button(true));
		on(document, 'mouseup', button(false));
		on(canvas, 'contextmenu', (e: Event) => e.preventDefault());
		on(
			canvas,
			'wheel',
			(e: WheelEvent) => {
				if (!this.mouseEnabled) return;
				this.bus('mouse-wheel', [-Math.sign(e.deltaX), -Math.sign(e.deltaY)]);
				e.preventDefault();
			},
			{ passive: false },
		);
	}

	private bus(event: string, data: unknown): void {
		this.worker?.postMessage({ type: 'bus', event, data });
	}

	private call(method: V86WorkerMethod, args: unknown[] = []): Promise<unknown> {
		const worker = this.worker;
		if (!worker) return Promise.reject(new Error('v86 worker is not running'));
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			const transfer = args.filter((a): a is ArrayBuffer => a instanceof ArrayBuffer);
			worker.postMessage({ type: 'call', id, method, args }, transfer);
		});
	}

	private fire(method: V86WorkerMethod, args: unknown[] = []): void {
		this.call(method, args).catch(() => {});
	}

	add_listener(event: string, listener: Listener): void {
		let set = this.listeners.get(event);
		if (!set) this.listeners.set(event, (set = new Set()));
		set.add(listener);
		if (this.earlyEvents.length > 0) {
			const remaining: Array<{ event: string; data: unknown }> = [];
			for (const queued of this.earlyEvents) {
				if (queued.event === event) {
					listener(queued.data);
				} else {
					remaining.push(queued);
				}
			}
			this.earlyEvents.length = 0;
			this.earlyEvents.push(...remaining);
		}
	}

	remove_listener(event: string, listener: Listener): void {
		this.listeners.get(event)?.delete(listener);
	}

	run(): void {
		this.running = true;
		this.fire('run');
	}

	stop(): Promise<void> {
		this.running = false;
		return this.call('stop').then(() => undefined);
	}

	restart(): void {
		this.fire('restart');
	}

	async destroy(): Promise<void> {
		try {
			await Promise.race([this.call('destroy'), new Promise((r) => setTimeout(r, 1000))]);
		} catch {
			// worker may already be gone
		}
		this.running = false;
		this.terminate();
	}

	is_running(): boolean {
		return this.running;
	}

	async save_state(): Promise<ArrayBuffer> {
		return (await this.call('save_state')) as ArrayBuffer;
	}

	async restore_state(state: ArrayBuffer): Promise<void> {
		// Copy before transferring so caller-held snapshot buffers stay intact for repeat restores.
		await this.call('restore_state', [state.slice(0)]);
	}

	keyboard_send_scancodes(codes: number[]): void {
		this.worker?.postMessage({ type: 'scancodes', codes });
	}

	keyboard_send_text(text: string): void {
		const codes = scancodesForText(text);
		if (codes.length) this.worker?.postMessage({ type: 'scancodes', codes });
	}

	keyboard_set_status(enabled: boolean): void {
		this.keyboardEnabled = enabled;
	}

	mouse_set_status(enabled: boolean): void {
		this.mouseEnabled = enabled;
	}

	lock_mouse(): void {
		const c = this.init.canvas as HTMLCanvasElement & { requestPointerLock?: () => void };
		c.requestPointerLock?.();
	}

	serial0_send(data: string): void {
		this.fire('serial0_send', [data]);
	}

	get speaker_adapter(): { mixer: { set_volume: (v: number) => void } } {
		return { mixer: { set_volume: (v: number) => this.fire('set_volume', [v]) } };
	}

	get network_adapter(): { destroy: () => void } {
		return { destroy: () => this.fire('destroy_network') };
	}

	get_instruction_counter(): number {
		return this.instructions;
	}
}

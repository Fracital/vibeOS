// Page side of a Win32 HLE session that runs in its own worker
// (src/nt/x86hle/hleSessionWorker.ts). One worker per program: the guest CPU, JITs and
// Win32 subsystem execute on their own core while this thread keeps the desktop, the
// window chrome and the renderer. The page answers the worker's requests for what only
// it holds (the file systems, dialogs, ShellExecute, the network transport, the process
// list) and hands every window tree, framebuffer and audio packet to the caller.

import type { NtFsLike } from '../nt/types';
import type { HleSnapshot } from '../nt/x86hle/hleSnapshot';
import type {
	HleSessionFsTarget,
	HleSessionHostInput,
	HleSessionInit,
	HleSessionToPage,
	HleSessionToWorker,
} from '../nt/x86hle/hleSessionProtocol';
import type { LiveWin32ProcessInfo } from '../nt/x86hle/liberntDlls';
import { computeFramebufferHash } from '../nt/x86hle/runner';

/**
 * Coalesces rapid back-to-back `mouse-event` (`kind: 'move'`) and `resize-window`
 * messages targeting the same HWND so a Win32 worker only processes the latest
 * pointer coordinates or window dimensions per batch instead of churning stale floods.
 */
export function coalesceHostInputs(
	queue: HleSessionHostInput[],
	incoming: HleSessionHostInput,
): HleSessionHostInput[] {
	if (queue.length > 0) {
		const prev = queue[queue.length - 1];
		if (
			incoming.type === 'mouse-event' &&
			incoming.kind === 'move' &&
			prev.type === 'mouse-event' &&
			prev.kind === 'move' &&
			prev.hwnd === incoming.hwnd
		) {
			queue[queue.length - 1] = incoming;
			return queue;
		}
		if (
			incoming.type === 'resize-window' &&
			prev.type === 'resize-window' &&
			prev.hwnd === incoming.hwnd
		) {
			queue[queue.length - 1] = incoming;
			return queue;
		}
	}
	queue.push(incoming);
	return queue;
}

export interface Win32SessionWorkerInit extends Omit<HleSessionInit, 'type' | 'processes'> {
	env?: Record<string, string>;
	hleSnapshot?: HleSnapshot;
	bootExeByteLength?: number;
}

/**
 * Collects uniquely owned, exact-sized ArrayBuffers from an HleSnapshot so they can
 * be transferred zero-copy to the session worker without detaching shared backing buffers.
 */
export function prepareHleSnapshotTransfer(snapshot: HleSnapshot): {
	snapshot: HleSnapshot;
	transfer: Transferable[];
} {
	const counts = new Map<ArrayBuffer, number>();
	const countView = (view: Uint8Array | undefined): void => {
		if (!view || !(view.buffer instanceof ArrayBuffer)) return;
		counts.set(view.buffer, (counts.get(view.buffer) ?? 0) + 1);
	};
	countView(snapshot.pageBlob);
	countView(snapshot.bitmapBlob);
	countView(snapshot.heapBlob);
	if (snapshot.pageChunks) {
		for (const chunk of snapshot.pageChunks) countView(chunk);
	}

	const transfer: Transferable[] = [];
	const seen = new Set<ArrayBuffer>();
	const tryTransfer = (view: Uint8Array | undefined): void => {
		if (!view || !(view.buffer instanceof ArrayBuffer)) return;
		if (
			view.byteOffset === 0 &&
			view.byteLength === view.buffer.byteLength &&
			(counts.get(view.buffer) ?? 0) === 1 &&
			!seen.has(view.buffer)
		) {
			seen.add(view.buffer);
			transfer.push(view.buffer);
		}
	};
	tryTransfer(snapshot.pageBlob);
	tryTransfer(snapshot.bitmapBlob);
	tryTransfer(snapshot.heapBlob);
	if (snapshot.pageChunks) {
		for (const chunk of snapshot.pageChunks) tryTransfer(chunk);
	}
	return { snapshot, transfer };
}

export interface Win32SessionWorkerServices {
	fs: Record<HleSessionFsTarget, NtFsLike>;
	fileDialog(req: unknown): Promise<string | null>;
	fontDialog(req: unknown): Promise<unknown>;
	colorDialog(req: unknown): Promise<number | null>;
	shellExecute(req: unknown): boolean | Promise<boolean>;
	runDialog(req: unknown): Promise<string | null>;
	browseFolder(req: unknown): Promise<string | null>;
	messageBox?(event: unknown): number | Promise<number>;
	resolveDll(name: string): Promise<Uint8Array | null>;
	fetch(url: string, init: RequestInit): Promise<Response>;
	listProcesses(): LiveWin32ProcessInfo[];
	terminateProcess(pid: number): void;
}

// ?hleWorker=0 or localStorage vibeos.hleWorker=0 keeps sessions on the page thread
// (debugging with breakpoints in the kernel, differential runs)
export function win32SessionWorkersEnabled(): boolean {
	if (typeof Worker === 'undefined') return false;
	try {
		if (new URLSearchParams(globalThis.location?.search ?? '').get('hleWorker') === '0') return false;
		if (globalThis.localStorage?.getItem('vibeos.hleWorker') === '0') return false;
	} catch {
		// storage blocked: keep the default
	}
	return true;
}

// the process list taskmgr and the PSAPI calls read inside the worker
const PROCESS_PUSH_MS = 2000;

export class Win32SessionWorker {
	private worker: Worker;
	private stopped = false;
	private nextResizeId = 1;
	private resizeWaiters = new Map<number, () => void>();
	private processTimer: ReturnType<typeof setInterval> | null = null;
	private startedAt = 0;
	private exeName = '';
	private pendingInputs: HleSessionHostInput[] = [];
	private inputFlushScheduled = false;
	private lastFrameHashes = new Map<number, number>();

	constructor(
		init: Win32SessionWorkerInit,
		private services: Win32SessionWorkerServices,
		private onEvent: (msg: HleSessionToPage) => void,
	) {
		// keep new URL(...) inline inside new Worker(...) so Vite bundles the worker
		this.worker = new Worker(new URL('../nt/x86hle/hleSessionWorker.ts', import.meta.url), {
			type: 'module',
			name: `win32:${init.exeName}`,
		});
		console.info('[win32] %s runs in its own worker', init.exeName);
		this.startedAt = performance.now();
		this.exeName = init.exeName;
		this.worker.onmessage = (ev: MessageEvent<HleSessionToPage>) => this.handle(ev.data);
		this.worker.onerror = (ev) => {
			if (this.stopped) return;
			ev.preventDefault();
			this.onEvent({ type: 'error', message: `Win32 worker for ${init.exeName} failed: ${ev.message}`, stage: 'boot' });
		};
		const transfer: Transferable[] = [];
		for (const buf of Object.values(init.files)) transfer.push(buf);
		let payloadInit: HleSessionInit & { env?: Record<string, string>; hleSnapshot?: HleSnapshot; bootExeByteLength?: number } = {
			...init,
			type: 'init',
			processes: services.listProcesses(),
		};
		if (init.hleSnapshot) {
			const prepared = prepareHleSnapshotTransfer(init.hleSnapshot);
			payloadInit = { ...payloadInit, hleSnapshot: prepared.snapshot };
			for (const t of prepared.transfer) transfer.push(t);
		}
		this.send(payloadInit, transfer);
		this.processTimer = setInterval(() => {
			this.send({ type: 'processes', list: services.listProcesses() });
		}, PROCESS_PUSH_MS);
	}

	post(msg: HleSessionHostInput): void {
		if (this.stopped) return;
		if (msg.type === 'mouse-event' && msg.kind === 'move') {
			coalesceHostInputs(this.pendingInputs, msg);
			this.scheduleInputFlush();
			return;
		}
		if (msg.type === 'resize-window') {
			this.lastFrameHashes.delete(msg.hwnd);
			coalesceHostInputs(this.pendingInputs, msg);
			this.scheduleInputFlush();
			return;
		}
		// Non-coalesceable event (click, key, command, close): flush any coalesced
		// moves first to preserve strict causal ordering, then send immediately.
		this.flushPendingInputs();
		this.send({ type: 'host', msg });
	}

	private scheduleInputFlush(): void {
		if (this.inputFlushScheduled || this.stopped) return;
		this.inputFlushScheduled = true;
		queueMicrotask(() => {
			this.inputFlushScheduled = false;
			this.flushPendingInputs();
		});
	}

	private flushPendingInputs(): void {
		if (this.stopped || this.pendingInputs.length === 0) return;
		const batch = this.pendingInputs.splice(0);
		for (const msg of batch) {
			this.send({ type: 'host', msg });
		}
	}

	resizePrimaryWindow(width: number, height: number): Promise<void> {
		if (this.stopped) return Promise.resolve();
		const id = this.nextResizeId++;
		return new Promise((resolve) => {
			this.resizeWaiters.set(id, resolve);
			this.send({ type: 'resize-primary', id, width, height });
		});
	}

	// terminate() also ends a program stuck in a loop that never reaches its message pump
	stop(): void {
		if (this.stopped) return;
		this.stopped = true;
		this.pendingInputs.length = 0;
		this.lastFrameHashes.clear();
		if (this.processTimer !== null) clearInterval(this.processTimer);
		this.processTimer = null;
		for (const done of this.resizeWaiters.values()) done();
		this.resizeWaiters.clear();
		this.worker.terminate();
	}

	private send(msg: HleSessionToWorker, transfer: Transferable[] = []): void {
		if (this.stopped && msg.type !== 'stop') return;
		this.worker.postMessage(msg, transfer);
	}

	private handle(msg: HleSessionToPage): void {
		if (this.stopped) return;
		if (msg.type === 'rpc') {
			void this.answer(msg.id, msg.op, msg.args);
			return;
		}
		if (msg.type === 'resize-done') {
			const done = this.resizeWaiters.get(msg.id);
			this.resizeWaiters.delete(msg.id);
			done?.();
			return;
		}
		if (msg.type === 'loaded') {
			console.info(
				'[win32] %s loaded in its worker after %d ms (kernel and image %d ms)',
				this.exeName,
				Math.round(performance.now() - this.startedAt),
				Math.round(msg.loadMs),
			);
		}
		if (msg.type === 'terminate-process') {
			this.services.terminateProcess(msg.pid);
			return;
		}
		if (msg.type === 'framebuffer' && msg.width > 0 && msg.height > 0) {
			const normalized = normalizeWin32FramebufferRgba(new Uint8Array(msg.rgba), msg.width, msg.height, true);
			if (!normalized) return;
			const hash = computeFramebufferHash(normalized, msg.width, msg.height);
			if (this.lastFrameHashes.get(msg.hwnd) === hash) return;
			this.lastFrameHashes.set(msg.hwnd, hash);
			this.onEvent({
				...msg,
				rgba: normalized.buffer as ArrayBuffer,
			});
			return;
		}
		this.onEvent(msg);
	}

	private async answer(id: number, op: string, args: unknown[]): Promise<void> {
		try {
			const transfer: Transferable[] = [];
			const value = await this.serve(op, args, transfer);
			this.send({ type: 'rpc-result', id, ok: true, value }, transfer);
		} catch (err) {
			this.send({ type: 'rpc-result', id, ok: false, error: err instanceof Error ? err.message : String(err) });
		}
	}

	private async serve(op: string, args: unknown[], transfer: Transferable[]): Promise<unknown> {
		const s = this.services;
		switch (op) {
			case 'fs': {
				const [target, method, ...rest] = args as [HleSessionFsTarget, keyof NtFsLike, ...unknown[]];
				const fs = s.fs[target];
				const fn = fs[method] as (...a: unknown[]) => Promise<unknown>;
				const value = await fn.apply(fs, rest);
				if (value instanceof Uint8Array) {
					// a view into the page's own file cache must not be detached, so send a copy
					const copy = value.slice();
					transfer.push(copy.buffer);
					return copy;
				}
				return value;
			}
			case 'file-dialog':
				return s.fileDialog(args[0]);
			case 'font-dialog':
				return s.fontDialog(args[0]);
			case 'color-dialog':
				return s.colorDialog(args[0]);
			case 'shell-execute':
				return s.shellExecute(args[0]);
			case 'run-dialog':
				return s.runDialog(args[0]);
			case 'browse-folder':
				return s.browseFolder(args[0]);
			case 'message-box':
				return s.messageBox ? s.messageBox(args[0]) : 1;
			case 'resolve-dll': {
				const bytes = await s.resolveDll(String(args[0]));
				if (!bytes) return null;
				const copy = bytes.slice();
				transfer.push(copy.buffer);
				return copy;
			}
			case 'net-fetch': {
				const [url, init] = args as [string, { method: string; headers: Record<string, string>; body?: ArrayBuffer | string }];
				const res = await s.fetch(url, { method: init.method, headers: init.headers, body: init.body });
				const body = await res.arrayBuffer();
				const headers: Record<string, string> = {};
				res.headers.forEach((v, k) => {
					headers[k] = v;
				});
				transfer.push(body);
				return { status: res.status, statusText: res.statusText, headers, body };
			}
			default:
				throw new Error(`unknown session request ${op}`);
		}
	}
}

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

// Normalize Win32 GDI DIB framebuffers so opaque RGBX pixels (a === 0 with non-zero RGB)
// are promoted to a = 255 before compositing into vibe-wasm's set_exe_surface.
// Returns null only if the entire frame is 100% blank (all bytes zero).
// When inPlace is true (safe for freshly transferred worker buffers), exact-sized
// aligned buffers are scanned and updated directly without allocating a copy.
export function normalizeWin32FramebufferRgba(
	rgba: Uint8Array,
	width: number,
	height: number,
	inPlace = false,
): Uint8Array | null {
	const byteLen = width * height * 4;
	if (width <= 0 || height <= 0 || rgba.byteLength < byteLen) return null;
	const pixelCount = width * height;
	let hasAnyRgb = false;
	let hasZeroAlphaOnRgb = false;
	let hasAnyAlpha = false;
	if (IS_LITTLE_ENDIAN && (rgba.byteOffset & 3) === 0) {
		const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, pixelCount);
		for (let i = 0; i < pixelCount; i++) {
			const px = u32[i]!;
			if (px === 0) continue;
			if ((px & 0xff00_0000) !== 0) {
				hasAnyAlpha = true;
				if ((px & 0x00ff_ffff) !== 0) hasAnyRgb = true;
			} else {
				hasAnyRgb = true;
				hasZeroAlphaOnRgb = true;
			}
			// Once both conditions are known, no remaining pixel can change the decision.
			if (hasZeroAlphaOnRgb) break;
		}
		if (!hasAnyRgb && !hasAnyAlpha) return null;
		const out =
			inPlace && rgba.byteLength === byteLen
				? rgba
				: rgba.byteLength === byteLen
					? rgba.slice()
					: rgba.slice(0, byteLen);
		if (hasZeroAlphaOnRgb || !hasAnyAlpha) {
			const out32 = new Uint32Array(out.buffer, out.byteOffset, pixelCount);
			for (let i = 0; i < pixelCount; i++) {
				out32[i] = (out32[i]! | 0xff00_0000) >>> 0;
			}
		}
		return out;
	}
	for (let i = 0; i < byteLen; i += 4) {
		const r = rgba[i]!;
		const g = rgba[i + 1]!;
		const b = rgba[i + 2]!;
		const a = rgba[i + 3]!;
		if (a !== 0) hasAnyAlpha = true;
		if (r !== 0 || g !== 0 || b !== 0) {
			hasAnyRgb = true;
			if (a === 0) {
				hasZeroAlphaOnRgb = true;
				break;
			}
		}
	}
	if (!hasAnyRgb && !hasAnyAlpha) return null;
	const out =
		inPlace && rgba.byteLength === byteLen
			? rgba
			: rgba.byteLength === byteLen
				? rgba.slice()
				: rgba.slice(0, byteLen);
	if (hasZeroAlphaOnRgb || !hasAnyAlpha) {
		for (let i = 3; i < byteLen; i += 4) {
			out[i] = 255;
		}
	}
	return out;
}

// PE optional header subsystem (2 GUI, 3 console) without a full parse, so the page can
// keep console programs (which mount conhost on this thread) out of the worker path
export function peSubsystem(bytes: Uint8Array): number {
	if (bytes.length < 0x40 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return 0;
	const lfanew = bytes[0x3c] | (bytes[0x3d] << 8) | (bytes[0x3e] << 16) | (bytes[0x3f] << 24);
	const off = lfanew + 24 + 68;
	if (lfanew < 0 || off + 2 > bytes.length) return 0;
	if (bytes[lfanew] !== 0x50 || bytes[lfanew + 1] !== 0x45) return 0;
	return bytes[off] | (bytes[off + 1] << 8);
}

// Live browser and vibeNative HMR controller for WASM hot-swaps and VM snapshot-restore reloads.

export const VIBE_WASM_HOT_RELOAD_EVENT = 'vibeos:wasm-hot-reload';
export const VIBE_KERNEL_HMR_EVENT = 'vibeos:kernel-hmr';

export type KernelHmrKind = 'core-wasm' | 'dos-ts' | 'nt-ts';

export interface WasmHotReloadEvent {
	module: string;
	url?: string;
	bytes?: Uint8Array | ArrayBuffer;
	timestamp?: number;
}

export interface KernelHmrEvent {
	kind: KernelHmrKind;
	file: string;
	timestamp?: number;
}

export interface KernelHmrSession {
	saveSnapshot(): Uint8Array | Promise<Uint8Array>;
	reloadAndRestore(snapshot: Uint8Array, cacheBust: number): void | Promise<void>;
}

export type WasmReloaderFn = (
	event: WasmHotReloadEvent,
) => boolean | void | Promise<boolean | void>;

export interface KernelHmrStatus {
	type: 'wasm-swap' | 'kernel-swap' | 'error';
	ok: boolean;
	module?: string;
	kind?: KernelHmrKind;
	file?: string;
	sessionId?: string;
	durationMs: number;
	wasmSwapCount: number;
	kernelSwapCount: number;
	errorCount: number;
	timestamp: number;
	error?: string;
}

export type KernelHmrStatusListener = (status: KernelHmrStatus) => void;

export interface WasmHotReloadResult {
	ok: boolean;
	module: string;
	durationMs: number;
	wasmSwapCount: number;
	error?: string;
}

export interface KernelHmrSessionError {
	sessionId: string;
	error: string;
}

export interface KernelHmrResult {
	ok: boolean;
	kind: KernelHmrKind;
	file: string;
	reloadedSessions: string[];
	failedSessions: KernelHmrSessionError[];
	durationMs: number;
	kernelSwapCount: number;
}

export interface KernelHmrStats {
	wasmSwapCount: number;
	kernelSwapCount: number;
	errorCount: number;
	lastDurationMs: number;
	activeSessions: string[];
	registeredWasmModules: string[];
	lastStatus: KernelHmrStatus | null;
}

export interface ViteHotContext {
	on(event: string, cb: (data: unknown) => void): void;
	off?(event: string, cb: (data: unknown) => void): void;
}

export type NativeHotReloadPayload =
	| WasmHotReloadEvent
	| KernelHmrEvent
	| { event: typeof VIBE_WASM_HOT_RELOAD_EVENT; data: WasmHotReloadEvent }
	| { event: typeof VIBE_KERNEL_HMR_EVENT; data: KernelHmrEvent };

export type NativeHotReloadBridge = (
	payload: NativeHotReloadPayload,
) => Promise<WasmHotReloadResult | KernelHmrResult | null>;

export interface KernelHmrAttachOptions {
	hot?: ViteHotContext | null;
	targetGlobal?: Record<string, unknown>;
}

interface GlobalWithNativeHmr {
	__vibeNativeWasmHotReload?: NativeHotReloadBridge;
}

function nowMs(): number {
	if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
		return performance.now();
	}
	return Date.now();
}

function formatError(err: unknown): string {
	if (err instanceof Error) return err.message || err.name;
	return String(err);
}

function getDefaultViteHot(): ViteHotContext | null {
	const meta = import.meta as ImportMeta & { hot?: ViteHotContext };
	return meta && meta.hot && typeof meta.hot.on === 'function' ? meta.hot : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

export class KernelHmrController {
	private readonly sessions = new Map<string, KernelHmrSession>();
	private readonly wasmReloaders = new Map<string, WasmReloaderFn>();
	private readonly statusListeners = new Set<KernelHmrStatusListener>();

	private _wasmSwapCount = 0;
	private _kernelSwapCount = 0;
	private _errorCount = 0;
	private _lastDurationMs = 0;
	private _lastStatus: KernelHmrStatus | null = null;

	private attached = false;
	private attachedHot: ViteHotContext | null = null;
	private attachedGlobal: GlobalWithNativeHmr | null = null;
	private nativeBridge: NativeHotReloadBridge | null = null;
	private hotWasmListener: ((data: unknown) => void) | null = null;
	private hotKernelListener: ((data: unknown) => void) | null = null;
	private kernelReloadQueue: Promise<void> = Promise.resolve();

	get wasmSwapCount(): number {
		return this._wasmSwapCount;
	}

	get kernelSwapCount(): number {
		return this._kernelSwapCount;
	}

	get errorCount(): number {
		return this._errorCount;
	}

	get lastDurationMs(): number {
		return this._lastDurationMs;
	}

	get lastStatus(): KernelHmrStatus | null {
		return this._lastStatus;
	}

	get isAttached(): boolean {
		return this.attached;
	}

	registerSession(id: string, session: KernelHmrSession): () => void {
		this.sessions.set(id, session);
		return () => {
			if (this.sessions.get(id) === session) {
				this.sessions.delete(id);
			}
		};
	}

	unregisterSession(id: string): boolean {
		return this.sessions.delete(id);
	}

	hasSession(id: string): boolean {
		return this.sessions.has(id);
	}

	registerWasmReloader(moduleName: string, reloader: WasmReloaderFn): () => void {
		this.wasmReloaders.set(moduleName, reloader);
		return () => {
			if (this.wasmReloaders.get(moduleName) === reloader) {
				this.wasmReloaders.delete(moduleName);
			}
		};
	}

	unregisterWasmReloader(moduleName: string): boolean {
		return this.wasmReloaders.delete(moduleName);
	}

	onStatus(listener: KernelHmrStatusListener): () => void {
		this.statusListeners.add(listener);
		return () => {
			this.statusListeners.delete(listener);
		};
	}

	getStats(): KernelHmrStats {
		return {
			wasmSwapCount: this._wasmSwapCount,
			kernelSwapCount: this._kernelSwapCount,
			errorCount: this._errorCount,
			lastDurationMs: this._lastDurationMs,
			activeSessions: Array.from(this.sessions.keys()),
			registeredWasmModules: Array.from(this.wasmReloaders.keys()),
			lastStatus: this._lastStatus,
		};
	}

	attach(options: KernelHmrAttachOptions = {}): boolean {
		if (this.attached) return true;

		const hot = options.hot !== undefined ? options.hot : getDefaultViteHot();
		if (hot && typeof hot.on === 'function') {
			this.hotWasmListener = (data: unknown) => {
				if (isRecord(data) && typeof data.module === 'string') {
					void this.handleWasmHotReload(data as unknown as WasmHotReloadEvent);
				}
			};
			this.hotKernelListener = (data: unknown) => {
				if (isRecord(data) && typeof data.kind === 'string' && typeof data.file === 'string') {
					void this.handleKernelHmr(data as unknown as KernelHmrEvent);
				}
			};
			hot.on(VIBE_WASM_HOT_RELOAD_EVENT, this.hotWasmListener);
			hot.on(VIBE_KERNEL_HMR_EVENT, this.hotKernelListener);
			this.attachedHot = hot;
		}

		const target = (options.targetGlobal ?? (globalThis as unknown as Record<string, unknown>)) as GlobalWithNativeHmr;
		if (target) {
			const bridge: NativeHotReloadBridge = async (payload: NativeHotReloadPayload) => {
				if (!isRecord(payload)) return null;
				if ('event' in payload && 'data' in payload && isRecord(payload.data)) {
					if (payload.event === VIBE_WASM_HOT_RELOAD_EVENT && typeof payload.data.module === 'string') {
						return this.handleWasmHotReload(payload.data as unknown as WasmHotReloadEvent);
					}
					if (payload.event === VIBE_KERNEL_HMR_EVENT && typeof payload.data.kind === 'string' && typeof payload.data.file === 'string') {
						return this.handleKernelHmr(payload.data as unknown as KernelHmrEvent);
					}
					return null;
				}
				if ('module' in payload && typeof payload.module === 'string') {
					return this.handleWasmHotReload(payload as WasmHotReloadEvent);
				}
				if ('kind' in payload && typeof payload.kind === 'string' && 'file' in payload && typeof payload.file === 'string') {
					return this.handleKernelHmr(payload as KernelHmrEvent);
				}
				return null;
			};
			target.__vibeNativeWasmHotReload = bridge;
			this.attachedGlobal = target;
			this.nativeBridge = bridge;
		}

		this.attached = true;
		return true;
	}

	detach(): void {
		if (!this.attached) return;

		if (this.attachedHot && typeof this.attachedHot.off === 'function') {
			if (this.hotWasmListener) {
				this.attachedHot.off(VIBE_WASM_HOT_RELOAD_EVENT, this.hotWasmListener);
			}
			if (this.hotKernelListener) {
				this.attachedHot.off(VIBE_KERNEL_HMR_EVENT, this.hotKernelListener);
			}
		}
		this.attachedHot = null;
		this.hotWasmListener = null;
		this.hotKernelListener = null;

		if (this.attachedGlobal && this.attachedGlobal.__vibeNativeWasmHotReload === this.nativeBridge) {
			delete this.attachedGlobal.__vibeNativeWasmHotReload;
		}
		this.attachedGlobal = null;
		this.nativeBridge = null;
		this.attached = false;
	}

	async handleWasmHotReload(event: WasmHotReloadEvent): Promise<WasmHotReloadResult> {
		const moduleName = event.module || 'vibe-hot';
		const timestamp = event.timestamp ?? Date.now();
		const start = nowMs();
		const reloader = this.wasmReloaders.get(moduleName);

		if (!reloader) {
			const durationMs = Math.max(0, nowMs() - start);
			const error = `No WASM reloader registered for ${moduleName}`;
			this._errorCount++;
			this._lastDurationMs = durationMs;
			this.emitStatus({
				type: 'error',
				ok: false,
				module: moduleName,
				durationMs,
				wasmSwapCount: this._wasmSwapCount,
				kernelSwapCount: this._kernelSwapCount,
				errorCount: this._errorCount,
				timestamp,
				error,
			});
			return {
				ok: false,
				module: moduleName,
				durationMs,
				wasmSwapCount: this._wasmSwapCount,
				error,
			};
		}

		try {
			const result = await reloader({ ...event, module: moduleName, timestamp });
			const durationMs = Math.max(0, nowMs() - start);
			this._lastDurationMs = durationMs;

			if (result === false) {
				const error = `WASM reloader for ${moduleName} returned false`;
				this._errorCount++;
				this.emitStatus({
					type: 'error',
					ok: false,
					module: moduleName,
					durationMs,
					wasmSwapCount: this._wasmSwapCount,
					kernelSwapCount: this._kernelSwapCount,
					errorCount: this._errorCount,
					timestamp,
					error,
				});
				return {
					ok: false,
					module: moduleName,
					durationMs,
					wasmSwapCount: this._wasmSwapCount,
					error,
				};
			}

			this._wasmSwapCount++;
			this.emitStatus({
				type: 'wasm-swap',
				ok: true,
				module: moduleName,
				durationMs,
				wasmSwapCount: this._wasmSwapCount,
				kernelSwapCount: this._kernelSwapCount,
				errorCount: this._errorCount,
				timestamp,
			});
			return {
				ok: true,
				module: moduleName,
				durationMs,
				wasmSwapCount: this._wasmSwapCount,
			};
		} catch (err) {
			const durationMs = Math.max(0, nowMs() - start);
			const error = formatError(err);
			this._errorCount++;
			this._lastDurationMs = durationMs;
			this.emitStatus({
				type: 'error',
				ok: false,
				module: moduleName,
				durationMs,
				wasmSwapCount: this._wasmSwapCount,
				kernelSwapCount: this._kernelSwapCount,
				errorCount: this._errorCount,
				timestamp,
				error,
			});
			return {
				ok: false,
				module: moduleName,
				durationMs,
				wasmSwapCount: this._wasmSwapCount,
				error,
			};
		}
	}

	async handleKernelHmr(event: KernelHmrEvent): Promise<KernelHmrResult> {
		let resolveResult!: (value: KernelHmrResult) => void;
		const resultPromise = new Promise<KernelHmrResult>((resolve) => {
			resolveResult = resolve;
		});

		// Serialize snapshot/restore passes so overlapping saves cannot corrupt VM state.
		this.kernelReloadQueue = this.kernelReloadQueue.then(async () => {
			const result = await this.runKernelHmr(event);
			resolveResult(result);
		});

		return resultPromise;
	}

	private async runKernelHmr(event: KernelHmrEvent): Promise<KernelHmrResult> {
		const cacheBust = event.timestamp ?? Date.now();
		const totalStart = nowMs();
		const reloadedSessions: string[] = [];
		const failedSessions: KernelHmrSessionError[] = [];

		// Copy entries so a session re-registering during restore does not alter iteration.
		const entries = Array.from(this.sessions.entries());

		for (const [sessionId, session] of entries) {
			const sessionStart = nowMs();
			try {
				const snapshot = await session.saveSnapshot();
				if (!(snapshot instanceof Uint8Array)) {
					throw new Error(`Session ${sessionId} saveSnapshot did not return a Uint8Array`);
				}
				await session.reloadAndRestore(snapshot, cacheBust);
				const durationMs = Math.max(0, nowMs() - sessionStart);
				this._kernelSwapCount++;
				this._lastDurationMs = durationMs;
				reloadedSessions.push(sessionId);
				this.emitStatus({
					type: 'kernel-swap',
					ok: true,
					kind: event.kind,
					file: event.file,
					sessionId,
					durationMs,
					wasmSwapCount: this._wasmSwapCount,
					kernelSwapCount: this._kernelSwapCount,
					errorCount: this._errorCount,
					timestamp: cacheBust,
				});
			} catch (err) {
				// Keep the previous session registered and alive when save or restore fails.
				const durationMs = Math.max(0, nowMs() - sessionStart);
				const error = formatError(err);
				this._errorCount++;
				this._lastDurationMs = durationMs;
				failedSessions.push({ sessionId, error });
				this.emitStatus({
					type: 'error',
					ok: false,
					kind: event.kind,
					file: event.file,
					sessionId,
					durationMs,
					wasmSwapCount: this._wasmSwapCount,
					kernelSwapCount: this._kernelSwapCount,
					errorCount: this._errorCount,
					timestamp: cacheBust,
					error,
				});
			}
		}

		const totalDurationMs = Math.max(0, nowMs() - totalStart);
		if (entries.length === 0) {
			this._lastDurationMs = totalDurationMs;
		}

		return {
			ok: failedSessions.length === 0,
			kind: event.kind,
			file: event.file,
			reloadedSessions,
			failedSessions,
			durationMs: totalDurationMs,
			kernelSwapCount: this._kernelSwapCount,
		};
	}

	private emitStatus(status: KernelHmrStatus): void {
		this._lastStatus = status;
		for (const listener of Array.from(this.statusListeners)) {
			try {
				listener(status);
			} catch {
				// Ignore telemetry listener failures so hot-reloads never abort.
			}
		}
	}
}

let singletonController: KernelHmrController | null = null;

export function getKernelHmr(): KernelHmrController {
	if (!singletonController) {
		singletonController = new KernelHmrController();
		singletonController.attach();
	}
	return singletonController;
}

export function resetKernelHmrSingleton(): void {
	if (singletonController) {
		singletonController.detach();
		singletonController = null;
	}
}

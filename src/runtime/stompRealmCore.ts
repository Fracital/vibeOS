// Core StompRealm (TC39 ShadowRealm), StompVM (node:vm), and Electron preload
// callable membrane implementation for vibeOS.
// This module has zero side effects on import: no timers, no workers, no DOM writes,
// and no host prototype mutations.

export type StompPrimitive = undefined | null | boolean | number | string | symbol | bigint;

export type StompBoundaryValue = StompPrimitive | ((...args: StompBoundaryValue[]) => StompBoundaryValue);

export interface StompRealmNetworkOptions {
	fetch?: (input: string | URL, init?: RequestInit) => Promise<Response>;
	WebSocket?: new (url: string, protocols?: string | string[]) => { close(code?: number, reason?: string): void };
	WebTransport?: unknown;
	wispEndpoint?: string;
}

export interface StompRealmCspOptions {
	allowEval?: boolean;
	connectSrc?: string[];
}

export interface StompRealmOptions {
	name?: string;
	origin?: string;
	network?: StompRealmNetworkOptions;
	csp?: StompRealmCspOptions;
	rewriter?: (source: string, specifier?: string) => string;
	moduleLoader?: (specifier: string) => Promise<Record<string, unknown> | string>;
}

export interface StompObserverHandle {
	pause?(): void;
	resume?(): void;
	disconnect(): void;
}

export interface StompCoreStats {
	activeRealms: number;
	activeContexts: number;
	activeTimers: number;
	activeWorkers: number;
	activeSockets: number;
	scriptCacheSize: number;
}

interface NodeVmModuleLike {
	createContext(sandbox?: Record<string, unknown>, options?: Record<string, unknown>): Record<string, unknown>;
	runInContext(code: string, context: Record<string, unknown>, options?: Record<string, unknown>): unknown;
}

interface TrackedTimer {
	id: number;
	kind: 'timeout' | 'interval';
	callback: () => void;
	delayMs: number;
	remainingMs: number;
	scheduledAt: number;
	hostHandle: ReturnType<typeof setTimeout> | null;
	paused: boolean;
}

interface TrackedAnimationFrame {
	id: number;
	callback: (timestamp: number) => void;
	hostHandle: number | ReturnType<typeof setTimeout> | null;
	usesNativeRaf: boolean;
	paused: boolean;
}

export interface RealmPrimordials {
	Object: ObjectConstructor;
	Array: ArrayConstructor;
	Error: ErrorConstructor;
	TypeError: TypeErrorConstructor;
	Promise: PromiseConstructor;
	Function: FunctionConstructor;
	ObjectPrototype: object;
	ArrayPrototype: object;
	ErrorPrototype: object;
	FunctionPrototype: object;
	ObjectFreeze: <T>(o: T) => T;
	ObjectDefineProperty: typeof Object.defineProperty;
	ObjectCreate: typeof Object.create;
	wrapGuestCallable: (bridgeCall: (args: unknown[]) => unknown) => (...args: unknown[]) => unknown;
}

interface VirtualStorage {
	readonly length: number;
	key(index: number): string | null;
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
	clear(): void;
}

const activeRealmsSet = new Set<StompRealm>();
const activeContextsSet = new Set<object>();
const scriptRewriteCache = new Map<string, string>();
let totalActiveTimers = 0;
let totalActiveSockets = 0;
let cachedNodeVm: NodeVmModuleLike | null | undefined;

function getNodeVmModule(): NodeVmModuleLike | null {
	if (cachedNodeVm !== undefined) {
		return cachedNodeVm;
	}
	try {
		const proc = (globalThis as unknown as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
		if (proc && typeof proc.getBuiltinModule === 'function') {
			const mod = proc.getBuiltinModule('node:vm') as NodeVmModuleLike | undefined;
			if (mod && typeof mod.createContext === 'function' && typeof mod.runInContext === 'function') {
				cachedNodeVm = mod;
				return cachedNodeVm;
			}
		}
	} catch {
		// Fall back to compartment execution when node:vm is unavailable.
	}
	cachedNodeVm = null;
	return null;
}

function isPrimitive(value: unknown): value is StompPrimitive {
	return value === null || (typeof value !== 'object' && typeof value !== 'function');
}

function safeErrorMessage(err: unknown): string {
	try {
		if (err instanceof Error) {
			return typeof err.message === 'string' ? err.message : 'Error';
		}
		if (err !== null && typeof err === 'object') {
			const msg = (err as { message?: unknown }).message;
			if (typeof msg === 'string') return msg;
		}
		if (typeof err === 'string') return err;
		if (typeof err === 'number' || typeof err === 'boolean' || typeof err === 'bigint') {
			return String(err);
		}
		if (err === null) return 'null';
		if (err === undefined) return 'undefined';
		return String(err);
	} catch {
		return 'Unknown error';
	}
}

function createVirtualStorage(): VirtualStorage {
	const store = new Map<string, string>();
	return {
		get length(): number {
			return store.size;
		},
		key(index: number): string | null {
			const keys = Array.from(store.keys());
			return index >= 0 && index < keys.length ? keys[index] : null;
		},
		getItem(key: string): string | null {
			const k = String(key);
			return store.has(k) ? (store.get(k) ?? null) : null;
		},
		setItem(key: string, value: string): void {
			store.set(String(key), String(value));
		},
		removeItem(key: string): void {
			store.delete(String(key));
		},
		clear(): void {
			store.clear();
		},
	};
}

function createVirtualCookieJar(): { get(): string; set(raw: string): void; clear(): void } {
	const cookies = new Map<string, string>();
	return {
		get(): string {
			return Array.from(cookies.entries())
				.map(([k, v]) => `${k}=${v}`)
				.join('; ');
		},
		set(raw: string): void {
			const firstPart = String(raw).split(';')[0] ?? '';
			const eqIdx = firstPart.indexOf('=');
			if (eqIdx <= 0) return;
			const name = firstPart.slice(0, eqIdx).trim();
			const val = firstPart.slice(eqIdx + 1).trim();
			if (!name) return;
			if (/max-age\s*=\s*0/i.test(String(raw))) {
				cookies.delete(name);
				return;
			}
			cookies.set(name, val);
		},
		clear(): void {
			cookies.clear();
		},
	};
}

function parseVirtualOrigin(originStr: string): {
	href: string;
	origin: string;
	protocol: string;
	host: string;
	hostname: string;
	port: string;
	pathname: string;
	search: string;
	hash: string;
} {
	try {
		const u = new URL(originStr);
		return {
			href: u.href,
			origin: u.origin,
			protocol: u.protocol,
			host: u.host,
			hostname: u.hostname,
			port: u.port,
			pathname: u.pathname,
			search: u.search,
			hash: u.hash,
		};
	} catch {
		return {
			href: 'https://app.vibeos.local/',
			origin: 'https://app.vibeos.local',
			protocol: 'https:',
			host: 'app.vibeos.local',
			hostname: 'app.vibeos.local',
			port: '',
			pathname: '/',
			search: '',
			hash: '',
		};
	}
}

function hashSource(source: string): string {
	let h = 2166136261;
	for (let i = 0; i < source.length; i++) {
		h ^= source.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return `${source.length}:${(h >>> 0).toString(16)}`;
}

// Wrap a value across a strict TC39 ShadowRealm callable boundary:
// only primitives and wrapped callable functions may cross.
function wrapBoundaryValue(
	value: unknown,
	primordials: RealmPrimordials,
	direction: 'to-host' | 'to-realm',
	isDisposed: () => boolean,
): StompBoundaryValue {
	const makeError = (message: string): Error =>
		direction === 'to-host' ? new TypeError(message) : new primordials.TypeError(message);

	if (isPrimitive(value)) {
		return value;
	}
	if (typeof value === 'function') {
		const targetFn = value as (...args: unknown[]) => unknown;
		const nextDirection = direction === 'to-host' ? 'to-realm' : 'to-host';
		const bridgeCall = (rawArgs: unknown[]): StompBoundaryValue => {
			if (isDisposed()) {
				throw makeError('Cannot invoke wrapped function on a disposed StompRealm');
			}
			let convertedArgs: StompBoundaryValue[];
			try {
				convertedArgs = rawArgs.map((arg) => wrapBoundaryValue(arg, primordials, nextDirection, isDisposed));
			} catch (argErr) {
				throw makeError(safeErrorMessage(argErr));
			}
			let result: unknown;
			try {
				result = targetFn(...convertedArgs);
			} catch (err) {
				throw makeError(`Cross-realm call threw: ${safeErrorMessage(err)}`);
			}
			try {
				return wrapBoundaryValue(result, primordials, direction, isDisposed);
			} catch (resErr) {
				throw makeError(safeErrorMessage(resErr));
			}
		};
		if (direction === 'to-realm') {
			return primordials.ObjectFreeze(
				primordials.wrapGuestCallable(bridgeCall),
			) as unknown as StompBoundaryValue;
		}
		return function (...args: StompBoundaryValue[]): StompBoundaryValue {
			return bridgeCall(args);
		};
	}
	throw makeError('ShadowRealm boundary only permits primitive values and callable functions');
}

export class StompRealm {
	public readonly name: string;
	public readonly origin: string;
	public readonly wispEndpoint: string | null;

	private readonly options: StompRealmOptions;
	private readonly nodeVm: NodeVmModuleLike | null;
	private readonly vmContext: Record<string, unknown> | null;
	private readonly compartmentScope: Record<string, unknown> | null;
	private readonly abortController: AbortController;
	private readonly timers = new Map<number, TrackedTimer>();
	private readonly animationFrames = new Map<number, TrackedAnimationFrame>();
	private readonly observers = new Set<StompObserverHandle>();
	private readonly sockets = new Set<{ close(code?: number, reason?: string): void }>();
	private readonly localStorageStore: VirtualStorage;
	private readonly sessionStorageStore: VirtualStorage;
	private readonly cookieJar: { get(): string; set(raw: string): void; clear(): void };
	private readonly cleanupCallbacks = new Set<() => void>();
	private readonly primordials: RealmPrimordials;
	private nextTimerId = 1;
	private nextRafId = 1;
	private frozen = false;
	private disposed = false;

	public constructor(options: StompRealmOptions = {}) {
		this.options = options;
		this.name = options.name ?? `stomp-realm-${activeRealmsSet.size + 1}`;
		this.origin = options.origin ?? 'https://app.vibeos.local';
		this.wispEndpoint = options.network?.wispEndpoint ?? null;
		this.abortController = new AbortController();
		this.localStorageStore = createVirtualStorage();
		this.sessionStorageStore = createVirtualStorage();
		this.cookieJar = createVirtualCookieJar();

		const bindings = this.createRealmBindings();
		this.nodeVm = getNodeVmModule();
		if (this.nodeVm) {
			const sandbox: Record<string, unknown> = Object.create(null);
			Object.assign(sandbox, bindings);
			this.vmContext = this.nodeVm.createContext(sandbox, {
				name: this.name,
				codeGeneration: {
					strings: options.csp?.allowEval !== false,
					wasm: true,
				},
			});
			this.compartmentScope = null;
			// Wire realm-local globalThis/self/window inside the V8 context without leaking host globals.
			this.nodeVm.runInContext(
				'globalThis.self = globalThis; globalThis.window = globalThis; globalThis.top = globalThis; globalThis.parent = globalThis;',
				this.vmContext,
			);
		} else {
			this.vmContext = null;
			const scope: Record<string, unknown> = Object.create(null);
			Object.assign(scope, bindings);
			scope.globalThis = scope;
			scope.self = scope;
			scope.window = scope;
			scope.top = scope;
			scope.parent = scope;
			// Shadow host globals so guest code cannot reach vibeOS host desktop globals.
			scope.document = bindings.document;
			scope.frames = undefined;
			scope.opener = null;
			scope.process = undefined;
			scope.require = undefined;
			scope.global = undefined;
			this.compartmentScope = scope;
		}

		this.primordials = this.capturePrimordials();
		activeRealmsSet.add(this);
	}

	private capturePrimordials(): RealmPrimordials {
		const bootstrap = `(() => {
			'use strict';
			const O = Object;
			const A = Array;
			const E = Error;
			const TE = TypeError;
			const P = Promise;
			const F = Function;
			const freeze = O.freeze;
			const defineProperty = O.defineProperty;
			const create = O.create;
			const wrapGuestCallable = function(bridgeCall) {
				'use strict';
				return function() {
					'use strict';
					const len = arguments.length;
					const args = new A(len);
					for (let i = 0; i < len; i++) {
						args[i] = arguments[i];
					}
					return bridgeCall(args);
				};
			};
			return {
				Object: O,
				Array: A,
				Error: E,
				TypeError: TE,
				Promise: P,
				Function: F,
				ObjectPrototype: O.prototype,
				ArrayPrototype: A.prototype,
				ErrorPrototype: E.prototype,
				FunctionPrototype: F.prototype,
				ObjectFreeze: freeze,
				ObjectDefineProperty: defineProperty,
				ObjectCreate: create,
				wrapGuestCallable,
			};
		})()`;
		if (this.nodeVm && this.vmContext) {
			return this.nodeVm.runInContext(bootstrap, this.vmContext) as RealmPrimordials;
		}
		return this.evaluateRaw(bootstrap) as RealmPrimordials;
	}

	private createRealmBindings(): Record<string, unknown> {
		const locationObj = parseVirtualOrigin(this.origin);
		const cookieJar = this.cookieJar;
		const virtualDocument = {
			get cookie(): string {
				return cookieJar.get();
			},
			set cookie(value: string) {
				cookieJar.set(value);
			},
			URL: locationObj.href,
			domain: locationObj.hostname,
		};

		const realmFetch = (input: string | URL, init?: RequestInit): Promise<Response> => {
			if (this.disposed) {
				return Promise.reject(new TypeError('StompRealm has been disposed'));
			}
			const urlStr = typeof input === 'string' ? input : input.toString();
			if (this.options.csp?.connectSrc && this.options.csp.connectSrc.length > 0) {
				const allowed = this.options.csp.connectSrc.some(
					(src) => src === '*' || urlStr.startsWith(src) || (src === "'self'" && urlStr.startsWith(this.origin)),
				);
				if (!allowed) {
					return Promise.reject(new TypeError(`CSP connect-src blocked fetch to ${urlStr}`));
				}
			}
			const baseFetch = this.options.network?.fetch ?? globalThis.fetch;
			if (typeof baseFetch !== 'function') {
				return Promise.reject(new TypeError('No fetch implementation configured for StompRealm'));
			}
			const signal = init?.signal
				? AbortSignal.any
					? AbortSignal.any([this.abortController.signal, init.signal])
					: this.abortController.signal
				: this.abortController.signal;
			return baseFetch(input, { ...init, signal });
		};

		const BaseWebSocket = this.options.network?.WebSocket;
		const selfRealm = this;
		let RealmWebSocket: (new (url: string, protocols?: string | string[]) => { close(code?: number, reason?: string): void }) | undefined;
		if (BaseWebSocket) {
			const SocketCtor = BaseWebSocket;
			RealmWebSocket = class TrackedRealmWebSocket {
				private readonly inner: { close(code?: number, reason?: string): void };
				public constructor(url: string, protocols?: string | string[]) {
					if (selfRealm.disposed) {
						throw new TypeError('StompRealm has been disposed');
					}
					this.inner = new SocketCtor(url, protocols);
					selfRealm.sockets.add(this.inner);
					totalActiveSockets++;
				}
				public close(code?: number, reason?: string): void {
					if (selfRealm.sockets.delete(this.inner)) {
						totalActiveSockets = Math.max(0, totalActiveSockets - 1);
					}
					this.inner.close(code, reason);
				}
			};
		}

		const scheduleTimer = (
			kind: 'timeout' | 'interval',
			fn: unknown,
			delay?: number,
			...args: unknown[]
		): number => {
			if (this.disposed) return 0;
			if (typeof fn !== 'function') {
				throw new TypeError('StompRealm timer callback must be a function');
			}
			const id = this.nextTimerId++;
			const delayMs = Math.max(0, Number(delay) || 0);
			const callback = () => {
				(fn as (...a: unknown[]) => unknown)(...args);
			};
			const entry: TrackedTimer = {
				id,
				kind,
				callback,
				delayMs,
				remainingMs: delayMs,
				scheduledAt: Date.now(),
				hostHandle: null,
				paused: this.frozen,
			};
			this.timers.set(id, entry);
			if (!this.frozen) {
				this.armTimer(entry);
			}
			return id;
		};

		const clearTrackedTimer = (id?: number): void => {
			if (id == null) return;
			const entry = this.timers.get(Number(id));
			if (!entry) return;
			this.disarmTimer(entry);
			this.timers.delete(entry.id);
		};

		return {
			location: locationObj,
			document: virtualDocument,
			localStorage: this.localStorageStore,
			sessionStorage: this.sessionStorageStore,
			fetch: realmFetch,
			WebSocket: RealmWebSocket,
			WebTransport: this.options.network?.WebTransport,
			setTimeout: (fn: unknown, delay?: number, ...args: unknown[]) => scheduleTimer('timeout', fn, delay, ...args),
			clearTimeout: clearTrackedTimer,
			setInterval: (fn: unknown, delay?: number, ...args: unknown[]) => scheduleTimer('interval', fn, delay, ...args),
			clearInterval: clearTrackedTimer,
			requestAnimationFrame: (fn: unknown): number => {
				if (this.disposed) return 0;
				if (typeof fn !== 'function') {
					throw new TypeError('StompRealm requestAnimationFrame callback must be a function');
				}
				const id = this.nextRafId++;
				const entry: TrackedAnimationFrame = {
					id,
					callback: fn as (timestamp: number) => void,
					hostHandle: null,
					usesNativeRaf: false,
					paused: this.frozen,
				};
				this.animationFrames.set(id, entry);
				if (!this.frozen) {
					this.armAnimationFrame(entry);
				}
				return id;
			},
			cancelAnimationFrame: (id?: number): void => {
				if (id == null) return;
				const entry = this.animationFrames.get(Number(id));
				if (!entry) return;
				this.disarmAnimationFrame(entry);
				this.animationFrames.delete(entry.id);
			},
			console: {
				log: () => undefined,
				warn: () => undefined,
				error: () => undefined,
				info: () => undefined,
				debug: () => undefined,
			},
			URL,
			URLSearchParams,
			TextEncoder,
			TextDecoder,
			AbortController,
			AbortSignal,
		};
	}

	private armTimer(entry: TrackedTimer): void {
		if (entry.hostHandle !== null || this.disposed) return;
		entry.paused = false;
		entry.scheduledAt = Date.now();
		totalActiveTimers++;
		entry.hostHandle = setTimeout(() => {
			entry.hostHandle = null;
			totalActiveTimers = Math.max(0, totalActiveTimers - 1);
			if (this.disposed || !this.timers.has(entry.id)) return;
			if (entry.kind === 'timeout') {
				this.timers.delete(entry.id);
				entry.callback();
				return;
			}
			entry.callback();
			if (!this.disposed && !this.frozen && this.timers.has(entry.id)) {
				entry.remainingMs = entry.delayMs;
				this.armTimer(entry);
			}
		}, entry.remainingMs);
	}

	private disarmTimer(entry: TrackedTimer): void {
		if (entry.hostHandle === null) return;
		clearTimeout(entry.hostHandle);
		entry.hostHandle = null;
		totalActiveTimers = Math.max(0, totalActiveTimers - 1);
	}

	private armAnimationFrame(entry: TrackedAnimationFrame): void {
		if (entry.hostHandle !== null || this.disposed) return;
		entry.paused = false;
		totalActiveTimers++;
		const nativeRaf = (globalThis as { requestAnimationFrame?: (cb: (ts: number) => void) => number })
			.requestAnimationFrame;
		const fire = (ts: number) => {
			entry.hostHandle = null;
			totalActiveTimers = Math.max(0, totalActiveTimers - 1);
			if (this.disposed || this.frozen || !this.animationFrames.has(entry.id)) return;
			this.animationFrames.delete(entry.id);
			entry.callback(ts);
		};
		if (typeof nativeRaf === 'function') {
			entry.usesNativeRaf = true;
			entry.hostHandle = nativeRaf(fire);
		} else {
			entry.usesNativeRaf = false;
			entry.hostHandle = setTimeout(() => {
				const ts = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
				fire(ts);
			}, 16);
		}
	}

	private disarmAnimationFrame(entry: TrackedAnimationFrame): void {
		if (entry.hostHandle === null) return;
		const handle = entry.hostHandle;
		entry.hostHandle = null;
		totalActiveTimers = Math.max(0, totalActiveTimers - 1);
		if (entry.usesNativeRaf) {
			const nativeCancel = (globalThis as { cancelAnimationFrame?: (id: number) => void }).cancelAnimationFrame;
			if (typeof nativeCancel === 'function') {
				nativeCancel(handle as number);
			}
		} else {
			clearTimeout(handle as ReturnType<typeof setTimeout>);
		}
	}

	public getAbortSignal(): AbortSignal {
		return this.abortController.signal;
	}

	public isFrozen(): boolean {
		return this.frozen;
	}

	public isDisposed(): boolean {
		return this.disposed;
	}

	public getActiveTimerCount(): number {
		let count = 0;
		for (const entry of this.timers.values()) {
			if (entry.hostHandle !== null) count++;
		}
		for (const entry of this.animationFrames.values()) {
			if (entry.hostHandle !== null) count++;
		}
		return count;
	}

	public getActiveAnimationFrameCount(): number {
		let count = 0;
		for (const entry of this.animationFrames.values()) {
			if (entry.hostHandle !== null) count++;
		}
		return count;
	}

	public getTrackedTimerCount(): number {
		return this.timers.size + this.animationFrames.size;
	}

	public registerObserver(observer: StompObserverHandle): () => void {
		if (this.disposed) {
			try {
				observer.disconnect();
			} catch {
				// Ignore observer teardown errors on disposed realm.
			}
			return () => undefined;
		}
		this.observers.add(observer);
		if (this.frozen) {
			try {
				observer.pause?.();
			} catch {
				// Ignore observer pause errors.
			}
		}
		return () => {
			this.observers.delete(observer);
		};
	}

	public getObserverCount(): number {
		return this.observers.size;
	}

	public registerCleanup(fn: () => void): void {
		if (this.disposed) {
			fn();
			return;
		}
		this.cleanupCallbacks.add(fn);
	}

	public freeze(): void {
		if (this.disposed || this.frozen) return;
		this.frozen = true;
		const now = Date.now();
		for (const entry of this.timers.values()) {
			if (entry.hostHandle !== null) {
				const elapsed = now - entry.scheduledAt;
				entry.remainingMs = Math.max(0, entry.remainingMs - elapsed);
				this.disarmTimer(entry);
				entry.paused = true;
			}
		}
		for (const entry of this.animationFrames.values()) {
			if (entry.hostHandle !== null) {
				this.disarmAnimationFrame(entry);
				entry.paused = true;
			}
		}
		for (const observer of [...this.observers]) {
			try {
				observer.pause?.();
			} catch {
				// Ignore observer pause errors during freeze.
			}
		}
	}

	public unfreeze(): void {
		if (this.disposed || !this.frozen) return;
		this.frozen = false;
		for (const entry of this.timers.values()) {
			if (entry.paused) {
				this.armTimer(entry);
			}
		}
		for (const entry of this.animationFrames.values()) {
			if (entry.paused) {
				this.armAnimationFrame(entry);
			}
		}
		for (const observer of [...this.observers]) {
			try {
				observer.resume?.();
			} catch {
				// Ignore observer resume errors during unfreeze.
			}
		}
	}

	// Internal raw evaluation used by StompVM and membrane helpers.
	public evaluateRaw(sourceText: string, filename?: string): unknown {
		if (this.disposed) {
			throw new TypeError('Cannot evaluate code in a disposed StompRealm');
		}
		const src = this.options.rewriter ? this.options.rewriter(String(sourceText), filename) : String(sourceText);
		if (this.nodeVm && this.vmContext) {
			return this.nodeVm.runInContext(src, this.vmContext, filename ? { filename } : undefined);
		}
		const scope = this.compartmentScope!;
		const proxy = new Proxy(scope, {
			has: () => true,
			get: (target, prop) => {
				if (prop === Symbol.unscopables) return undefined;
				if (prop in target) return target[prop as string];
				return undefined;
			},
			set: (target, prop, value) => {
				target[prop as string] = value;
				return true;
			},
		});
		const runner = new Function(
			'__stompScope__',
			`with (__stompScope__) { return eval(${JSON.stringify(src)}); }`,
		) as (s: Record<string, unknown>) => unknown;
		return runner(proxy);
	}

	// TC39 ShadowRealm.prototype.evaluate(sourceText)
	public evaluate(sourceText: string): StompBoundaryValue {
		if (this.disposed) {
			throw new TypeError('Cannot evaluate code in a disposed StompRealm');
		}
		let raw: unknown;
		try {
			raw = this.evaluateRaw(sourceText);
		} catch (err) {
			throw new TypeError(`StompRealm.evaluate failed: ${safeErrorMessage(err)}`);
		}
		return wrapBoundaryValue(
			raw,
			this.primordials,
			'to-host',
			() => this.disposed,
		);
	}

	// TC39 ShadowRealm.prototype.importValue(specifier, bindingName)
	public async importValue(specifier: string, bindingName: string): Promise<StompBoundaryValue> {
		if (this.disposed) {
			throw new TypeError('Cannot importValue in a disposed StompRealm');
		}
		if (typeof specifier !== 'string' || typeof bindingName !== 'string') {
			throw new TypeError('importValue requires string specifier and bindingName');
		}
		let modExports: Record<string, unknown>;
		if (this.options.moduleLoader) {
			const loaded = await this.options.moduleLoader(specifier);
			if (typeof loaded === 'string') {
				const evaluated = this.evaluateRaw(`(function() { const exports = {}; ${loaded}\nreturn exports; })()`, specifier);
				modExports = (evaluated && typeof evaluated === 'object' ? evaluated : {}) as Record<string, unknown>;
			} else {
				modExports = loaded;
			}
		} else {
			throw new TypeError(`No moduleLoader configured for StompRealm specifier '${specifier}'`);
		}
		if (!(bindingName in modExports)) {
			throw new TypeError(`Binding '${bindingName}' not found in module '${specifier}'`);
		}
		return wrapBoundaryValue(
			modExports[bindingName],
			this.primordials,
			'to-host',
			() => this.disposed,
		);
	}

	public setGlobalProperty(key: string, value: unknown): void {
		if (this.disposed) {
			throw new TypeError('Cannot set global property on a disposed StompRealm');
		}
		if (this.vmContext) {
			this.vmContext[key] = value;
			return;
		}
		if (this.compartmentScope) {
			this.compartmentScope[key] = value;
		}
	}

	public getGlobalProperty(key: string): unknown {
		if (this.disposed) return undefined;
		if (this.vmContext) {
			return this.vmContext[key];
		}
		return this.compartmentScope?.[key];
	}

	public getRealmConstructors(): RealmPrimordials {
		return this.primordials;
	}

	public dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.frozen = false;

		for (const entry of this.timers.values()) {
			this.disarmTimer(entry);
		}
		this.timers.clear();

		for (const entry of this.animationFrames.values()) {
			this.disarmAnimationFrame(entry);
		}
		this.animationFrames.clear();

		for (const observer of [...this.observers]) {
			try {
				observer.disconnect();
			} catch {
				// Ignore observer disconnect errors during teardown.
			}
		}
		this.observers.clear();

		for (const sock of this.sockets) {
			try {
				sock.close(1000, 'realm disposed');
			} catch {
				// Ignore socket close errors during teardown.
			}
			totalActiveSockets = Math.max(0, totalActiveSockets - 1);
		}
		this.sockets.clear();

		this.abortController.abort('StompRealm disposed');
		this.localStorageStore.clear();
		this.sessionStorageStore.clear();
		this.cookieJar.clear();

		for (const cleanup of [...this.cleanupCallbacks]) {
			try {
				cleanup();
			} catch {
				// Cleanup must be deterministic and never throw during dispose.
			}
		}
		this.cleanupCallbacks.clear();
		activeRealmsSet.delete(this);
	}
}

// StompVM: node:vm compatible context and Script runner backed by StompRealm.

export interface StompVMContextOptions extends StompRealmOptions {
	contextName?: string;
}

export interface StompVMScriptOptions {
	filename?: string;
	rewriter?: (source: string, filename?: string) => string;
}

const contextToRealm = new WeakMap<object, StompRealm>();

function syncSandboxToRealm(sandbox: Record<string, unknown>, realm: StompRealm): string[] {
	const keys = Object.keys(sandbox);
	for (const key of keys) {
		realm.setGlobalProperty(key, sandbox[key]);
	}
	return keys;
}

function syncRealmToSandbox(sandbox: Record<string, unknown>, realm: StompRealm, initialKeys: string[]): void {
	const keySet = new Set(initialKeys);
	try {
		const realmKeys = realm.evaluateRaw('Object.keys(globalThis)') as string[];
		if (Array.isArray(realmKeys)) {
			for (const k of realmKeys) {
				if (
					k !== 'globalThis' &&
					k !== 'self' &&
					k !== 'window' &&
					k !== 'top' &&
					k !== 'parent' &&
					k !== 'location' &&
					k !== 'document' &&
					k !== 'localStorage' &&
					k !== 'sessionStorage' &&
					k !== 'fetch' &&
					k !== 'WebSocket' &&
					k !== 'WebTransport' &&
					k !== 'setTimeout' &&
					k !== 'clearTimeout' &&
					k !== 'setInterval' &&
					k !== 'clearInterval' &&
					k !== 'requestAnimationFrame' &&
					k !== 'cancelAnimationFrame' &&
					k !== 'console' &&
					k !== 'URL' &&
					k !== 'URLSearchParams' &&
					k !== 'TextEncoder' &&
					k !== 'TextDecoder' &&
					k !== 'AbortController' &&
					k !== 'AbortSignal'
				) {
					keySet.add(k);
				}
			}
		}
	} catch {
		// Fall back to initial keys if realm enumeration fails.
	}
	for (const key of keySet) {
		const val = realm.getGlobalProperty(key);
		if (val !== undefined || Object.prototype.hasOwnProperty.call(sandbox, key)) {
			sandbox[key] = val;
		}
	}
}

export class StompScript {
	private readonly source: string;
	private readonly filename?: string;

	public constructor(code: string, options: StompVMScriptOptions = {}) {
		const raw = String(code);
		this.filename = options.filename;
		const cacheKey = `${options.filename ?? ''}:${hashSource(raw)}`;
		const cached = scriptRewriteCache.get(cacheKey);
		if (cached !== undefined) {
			this.source = cached;
		} else {
			const prepared = options.rewriter ? options.rewriter(raw, options.filename) : raw;
			scriptRewriteCache.set(cacheKey, prepared);
			this.source = prepared;
		}
	}

	public runInContext(contextifiedObject: Record<string, unknown>): unknown {
		const realm = contextToRealm.get(contextifiedObject);
		if (!realm) {
			throw new TypeError('Argument must be a contextified object created by createContext()');
		}
		const initialKeys = syncSandboxToRealm(contextifiedObject, realm);
		try {
			return realm.evaluateRaw(this.source, this.filename);
		} finally {
			if (!realm.isDisposed()) {
				syncRealmToSandbox(contextifiedObject, realm, initialKeys);
			}
		}
	}

	public runInNewContext(
		contextObject?: Record<string, unknown>,
		options?: StompVMContextOptions,
	): unknown {
		const ctx = createVMContext(contextObject, options);
		try {
			return this.runInContext(ctx);
		} finally {
			disposeVMContext(ctx);
		}
	}

	public runInThisContext(): unknown {
		return (0, eval)(this.source);
	}

	public createCachedData(): Uint8Array {
		return new TextEncoder().encode(this.source);
	}
}

export function createVMContext<T extends Record<string, unknown> = Record<string, unknown>>(
	contextObject?: T,
	options?: StompVMContextOptions,
): T {
	const target = (contextObject && typeof contextObject === 'object' ? contextObject : {}) as T;
	if (contextToRealm.has(target)) {
		return target;
	}
	const realm = new StompRealm({
		...options,
		name: options?.contextName ?? options?.name ?? `stomp-vm-ctx-${activeContextsSet.size + 1}`,
	});
	syncSandboxToRealm(target, realm);
	contextToRealm.set(target, realm);
	activeContextsSet.add(target);
	return target;
}

export function isVMContext(obj: unknown): boolean {
	return typeof obj === 'object' && obj !== null && contextToRealm.has(obj);
}

export function disposeVMContext(contextifiedObject: object): void {
	const realm = contextToRealm.get(contextifiedObject);
	if (!realm) return;
	contextToRealm.delete(contextifiedObject);
	activeContextsSet.delete(contextifiedObject);
	realm.dispose();
}

export function getVMContextRealm(contextifiedObject: object): StompRealm | null {
	return contextToRealm.get(contextifiedObject) ?? null;
}

export interface StompVMInterface {
	Script: typeof StompScript;
	createContext: typeof createVMContext;
	isContext: typeof isVMContext;
	disposeContext: typeof disposeVMContext;
	getContextRealm: typeof getVMContextRealm;
	runInContext(code: string, contextifiedObject: Record<string, unknown>, options?: StompVMScriptOptions): unknown;
	runInNewContext(
		code: string,
		contextObject?: Record<string, unknown>,
		options?: StompVMContextOptions & StompVMScriptOptions,
	): unknown;
	runInThisContext(code: string): unknown;
	compileFunction(code: string, params?: string[]): (...args: unknown[]) => unknown;
	constants: {
		USE_MAIN_CONTEXT_DEFAULT_LOADER: symbol;
	};
}

export function createStompVMInstance(defaultOptions?: StompRealmOptions): StompVMInterface {
	return {
		Script: StompScript,
		createContext: <T extends Record<string, unknown> = Record<string, unknown>>(
			contextObject?: T,
			options?: StompVMContextOptions,
		): T => createVMContext(contextObject, { ...defaultOptions, ...options }),
		isContext: isVMContext,
		disposeContext: disposeVMContext,
		getContextRealm: getVMContextRealm,
		runInContext: (code: string, contextifiedObject: Record<string, unknown>, options?: StompVMScriptOptions) =>
			new StompScript(code, options).runInContext(contextifiedObject),
		runInNewContext: (
			code: string,
			contextObject?: Record<string, unknown>,
			options?: StompVMContextOptions & StompVMScriptOptions,
		) => new StompScript(code, options).runInNewContext(contextObject, { ...defaultOptions, ...options }),
		runInThisContext: (code: string) => new StompScript(code).runInThisContext(),
		compileFunction: (code: string, params: string[] = []) =>
			new Function(...params, String(code)) as (...args: unknown[]) => unknown,
		constants: {
			USE_MAIN_CONTEXT_DEFAULT_LOADER: Symbol.for('vm.USE_MAIN_CONTEXT_DEFAULT_LOADER'),
		},
	};
}

// Electron contextBridge / preload callable membrane.
// Marshals primitives, frozen plain-data clones built with target-realm constructors,
// and callable wrappers. Never leaks host Object/Array/Function/Error prototypes.

function isPlainObject(value: unknown, guestObjectPrototype: object): value is Record<string, unknown> {
	if (value === null || typeof value !== 'object') return false;
	const proto = Object.getPrototypeOf(value);
	return proto === null || proto === Object.prototype || proto === guestObjectPrototype;
}

function isArrayLikeRealmSafe(value: unknown): value is unknown[] {
	return Array.isArray(value);
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
	if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return false;
	try {
		return typeof (value as PromiseLike<unknown>).then === 'function';
	} catch {
		return false;
	}
}

function marshalToGuest(
	value: unknown,
	guestCtors: RealmPrimordials,
	realm: StompRealm,
	seen: WeakSet<object>,
): unknown {
	if (isPrimitive(value)) {
		return value;
	}
	if (typeof value === 'function') {
		const hostFn = value as (...args: unknown[]) => unknown;
		// Create the strict wrapper function via primordial guest factory so its
		// .constructor is always the guest Function and never the host Function.
		const invoker = (rawGuestArgs: unknown[]): unknown => {
			if (realm.isDisposed()) {
				throw new guestCtors.TypeError('Cannot invoke bridged API on a disposed Electron preload sandbox');
			}
			let hostArgs: unknown[];
			try {
				hostArgs = rawGuestArgs.map((arg) => marshalToHost(arg, realm, new WeakSet()));
			} catch (argErr) {
				throw new guestCtors.TypeError(safeErrorMessage(argErr));
			}
			let out: unknown;
			try {
				out = hostFn(...hostArgs);
			} catch (err) {
				throw new guestCtors.Error(safeErrorMessage(err));
			}
			if (isThenable(out)) {
				return new guestCtors.Promise((resolve, reject) => {
					out.then(
						(resolved) => {
							try {
								resolve(marshalToGuest(resolved, guestCtors, realm, new WeakSet()));
							} catch (marshalErr) {
								reject(new guestCtors.TypeError(safeErrorMessage(marshalErr)));
							}
						},
						(rejected) => {
							reject(new guestCtors.Error(safeErrorMessage(rejected)));
						},
					);
				});
			}
			try {
				return marshalToGuest(out, guestCtors, realm, new WeakSet());
			} catch (retErr) {
				throw new guestCtors.TypeError(safeErrorMessage(retErr));
			}
		};
		return guestCtors.ObjectFreeze(guestCtors.wrapGuestCallable(invoker));
	}
	if (typeof value === 'object' && value !== null) {
		if (isThenable(value)) {
			return new guestCtors.Promise((resolve, reject) => {
				value.then(
					(resolved) => {
						try {
							resolve(marshalToGuest(resolved, guestCtors, realm, new WeakSet()));
						} catch (marshalErr) {
							reject(new guestCtors.TypeError(safeErrorMessage(marshalErr)));
						}
					},
					(rejected) => {
						reject(new guestCtors.Error(safeErrorMessage(rejected)));
					},
				);
			});
		}
		if (seen.has(value)) {
			throw new TypeError('Circular reference cannot cross Electron contextBridge membrane');
		}
		seen.add(value);
		if (isArrayLikeRealmSafe(value)) {
			const guestArr = new guestCtors.Array(value.length);
			for (let i = 0; i < value.length; i++) {
				const item = marshalToGuest(value[i], guestCtors, realm, seen);
				guestCtors.ObjectDefineProperty(guestArr, i, {
					value: item,
					writable: false,
					enumerable: true,
					configurable: false,
				});
			}
			return guestCtors.ObjectFreeze(guestArr);
		}
		if (isPlainObject(value, guestCtors.ObjectPrototype)) {
			const guestObj = new guestCtors.Object() as Record<string, unknown>;
			for (const key of Object.keys(value)) {
				const propVal = marshalToGuest(value[key], guestCtors, realm, seen);
				guestCtors.ObjectDefineProperty(guestObj, key, {
					value: propVal,
					writable: false,
					enumerable: true,
					configurable: false,
				});
			}
			return guestCtors.ObjectFreeze(guestObj);
		}
		throw new TypeError(
			`Cannot expose non-plain host object across contextBridge membrane (${Object.prototype.toString.call(value)})`,
		);
	}
	throw new TypeError('Unsupported value across contextBridge membrane');
}

function marshalToHost(value: unknown, realm: StompRealm, seen: WeakSet<object>): unknown {
	if (isPrimitive(value)) {
		return value;
	}
	const guestCtors = realm.getRealmConstructors();
	if (typeof value === 'function') {
		const guestFn = value as (...args: unknown[]) => unknown;
		return (...hostArgs: unknown[]): unknown => {
			if (realm.isDisposed()) {
				throw new TypeError('Cannot invoke guest callback on a disposed Electron preload sandbox');
			}
			const marshaledArgs = hostArgs.map((arg) => marshalToGuest(arg, guestCtors, realm, new WeakSet()));
			try {
				const res = guestFn(...marshaledArgs);
				if (isThenable(res)) {
					return new Promise((resolve, reject) => {
						res.then(
							(resolved) => {
								try {
									resolve(marshalToHost(resolved, realm, new WeakSet()));
								} catch (marshalErr) {
									reject(new TypeError(safeErrorMessage(marshalErr)));
								}
							},
							(rejected) => {
								reject(new Error(safeErrorMessage(rejected)));
							},
						);
					});
				}
				return marshalToHost(res, realm, new WeakSet());
			} catch (err) {
				throw new TypeError(`Guest callback threw: ${safeErrorMessage(err)}`);
			}
		};
	}
	if (typeof value === 'object' && value !== null) {
		if (seen.has(value)) {
			throw new TypeError('Circular reference cannot cross Electron contextBridge membrane');
		}
		seen.add(value);
		if (Array.isArray(value)) {
			return value.map((item) => marshalToHost(item, realm, seen));
		}
		if (isPlainObject(value, guestCtors.ObjectPrototype)) {
			const hostObj: Record<string, unknown> = {};
			for (const key of Object.keys(value)) {
				Object.defineProperty(hostObj, key, {
					value: marshalToHost((value as Record<string, unknown>)[key], realm, seen),
					writable: true,
					enumerable: true,
					configurable: true,
				});
			}
			return hostObj;
		}
		throw new TypeError('Cannot pass non-plain guest object across contextBridge membrane');
	}
	throw new TypeError('Unsupported guest value across contextBridge membrane');
}

export interface MembraneContextBridge {
	exposeInMainWorld(apiKey: string, api: unknown): void;
	getExposedKeys(): string[];
}

export interface ElectronIpcLike {
	invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T>;
	send(channel: string, ...args: unknown[]): void;
	on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
	once(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
	removeListener(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
}

export interface ElectronPreloadSandboxOptions extends StompRealmOptions {
	ipcRenderer?: ElectronIpcLike;
}

export interface ElectronPreloadSandbox {
	readonly realm: StompRealm;
	readonly contextBridge: MembraneContextBridge;
	readonly ipcRenderer: ElectronIpcLike | null;
	evaluateInMainWorld(sourceText: string): StompBoundaryValue;
	evaluateRaw(sourceText: string): unknown;
	freeze(): void;
	unfreeze(): void;
	isDisposed(): boolean;
	dispose(): void;
}

export function createMembraneContextBridge(realm: StompRealm): MembraneContextBridge {
	const exposedKeys = new Set<string>();
	return {
		exposeInMainWorld(apiKey: string, api: unknown): void {
			if (!apiKey || typeof apiKey !== 'string') {
				throw new TypeError('contextBridge.exposeInMainWorld requires a non-empty string key');
			}
			if (realm.isDisposed()) {
				throw new TypeError('Cannot expose API on a disposed StompRealm');
			}
			const guestCtors = realm.getRealmConstructors();
			const bridged = marshalToGuest(api, guestCtors, realm, new WeakSet());
			realm.setGlobalProperty(apiKey, bridged);
			exposedKeys.add(apiKey);
		},
		getExposedKeys(): string[] {
			return Array.from(exposedKeys);
		},
	};
}

export function createElectronPreloadSandboxInstance(
	options: ElectronPreloadSandboxOptions = {},
): ElectronPreloadSandbox {
	const realm = new StompRealm({
		...options,
		name: options.name ?? 'electron-preload-sandbox',
	});
	const contextBridge = createMembraneContextBridge(realm);

	let trackedIpc: ElectronIpcLike | null = null;
	if (options.ipcRenderer) {
		const rawIpc = options.ipcRenderer;
		const registered = new Map<string, Set<(event: unknown, ...args: unknown[]) => void>>();

		const removeTracked = (channel: string, listener: (event: unknown, ...args: unknown[]) => void): void => {
			rawIpc.removeListener(channel, listener);
			const set = registered.get(channel);
			if (set) {
				set.delete(listener);
				if (set.size === 0) registered.delete(channel);
			}
		};

		trackedIpc = {
			invoke: <T = unknown>(channel: string, ...args: unknown[]): Promise<T> => {
				if (realm.isDisposed()) {
					return Promise.reject(new TypeError('Electron preload sandbox disposed'));
				}
				return rawIpc.invoke<T>(String(channel), ...args);
			},
			send: (channel: string, ...args: unknown[]): void => {
				if (realm.isDisposed()) return;
				rawIpc.send(String(channel), ...args);
			},
			on: (channel: string, listener: (event: unknown, ...args: unknown[]) => void) => {
				if (realm.isDisposed()) return trackedIpc;
				const ch = String(channel);
				let set = registered.get(ch);
				if (!set) {
					set = new Set();
					registered.set(ch, set);
				}
				set.add(listener);
				rawIpc.on(ch, listener);
				return trackedIpc;
			},
			once: (channel: string, listener: (event: unknown, ...args: unknown[]) => void) => {
				if (realm.isDisposed()) return trackedIpc;
				const ch = String(channel);
				const wrapper = (event: unknown, ...args: unknown[]) => {
					removeTracked(ch, wrapper);
					listener(event, ...args);
				};
				return trackedIpc!.on(ch, wrapper);
			},
			removeListener: (channel: string, listener: (event: unknown, ...args: unknown[]) => void) => {
				removeTracked(String(channel), listener);
				return trackedIpc;
			},
		};

		realm.registerCleanup(() => {
			for (const [ch, set] of registered) {
				for (const listener of [...set]) {
					rawIpc.removeListener(ch, listener);
				}
				set.clear();
			}
			registered.clear();
		});
	}

	return {
		realm,
		contextBridge,
		ipcRenderer: trackedIpc,
		evaluateInMainWorld: (sourceText: string) => realm.evaluate(sourceText),
		evaluateRaw: (sourceText: string) => realm.evaluateRaw(sourceText),
		freeze: () => realm.freeze(),
		unfreeze: () => realm.unfreeze(),
		isDisposed: () => realm.isDisposed(),
		dispose: () => realm.dispose(),
	};
}

export function getCoreStats(): StompCoreStats {
	return {
		activeRealms: activeRealmsSet.size,
		activeContexts: activeContextsSet.size,
		activeTimers: totalActiveTimers,
		activeWorkers: 0,
		activeSockets: totalActiveSockets,
		scriptCacheSize: scriptRewriteCache.size,
	};
}

export default {
	StompRealm,
	StompScript,
	createVMContext,
	isVMContext,
	disposeVMContext,
	getVMContextRealm,
	createStompVMInstance,
	createMembraneContextBridge,
	createElectronPreloadSandboxInstance,
	getCoreStats,
};

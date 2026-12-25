// Real loader and hook bridge for the unkernel WASM runtime.
// Probes and loads /unkernel/unkernel.wasm + /unkernel/web.mjs when staged.
// Never synthesizes, mocks, or stubs a kernel when artifacts are missing.

export const UNKERNEL_DEFAULT_VERSION = '0.3.0-261208-e33fa0c';
export const UNKERNEL_DEFAULT_WASM_URL = '/unkernel/unkernel.wasm';
export const UNKERNEL_DEFAULT_SDK_URL = '/unkernel/web.mjs';

export type UnkernelErrorReason =
	| 'not-staged'
	| 'fetch-failed'
	| 'import-failed'
	| 'invalid-sdk'
	| 'no-runtime'
	| 'not-loaded';

export class UnkernelArtifactMissingError extends Error {
	readonly artifactPath: string;
	readonly wasmUrl: string;
	readonly sdkUrl: string;
	readonly reason: UnkernelErrorReason;

	constructor(
		message: string,
		details: {
			artifactPath: string;
			wasmUrl: string;
			sdkUrl: string;
			reason: UnkernelErrorReason;
			cause?: unknown;
		},
	) {
		super(message, details.cause !== undefined ? { cause: details.cause } : undefined);
		this.name = 'UnkernelArtifactMissingError';
		this.artifactPath = details.artifactPath;
		this.wasmUrl = details.wasmUrl;
		this.sdkUrl = details.sdkUrl;
		this.reason = details.reason;
	}
}

export interface UnkernelSyscallResult {
	status: number;
	value: number;
	detail?: string;
}

export interface UnkernelMemoryInfo {
	byteLength: number;
	pages: number;
	buffer?: ArrayBufferLike;
}

export interface UnkernelProcessInfo {
	pid: number;
	parentPid: number;
	command: string;
	state?: string;
}

export interface UnkernelRuntimeInitOptions {
	wasmUrl: string;
	wasmBytes: ArrayBuffer;
	sdkUrl: string;
}

export interface UnkernelRuntimeHandle {
	version?: string;
	syscall?(nr: number, args: readonly number[]): Promise<UnkernelSyscallResult> | UnkernelSyscallResult;
	readMemory?(offset: number, length: number): Uint8Array;
	writeMemory?(offset: number, data: Uint8Array): void;
	memoryInfo?(): UnkernelMemoryInfo;
	listProcesses?(): Promise<UnkernelProcessInfo[]> | UnkernelProcessInfo[];
	dispose?(): Promise<void> | void;
}

export type UnkernelRuntimeFactory = (
	opts: UnkernelRuntimeInitOptions,
) => Promise<UnkernelRuntimeHandle>;

export interface UnkernelSdkModule {
	version?: string;
	createRuntime?: UnkernelRuntimeFactory;
	boot?: UnkernelRuntimeFactory;
	default?: UnkernelSdkModule | UnkernelRuntimeFactory;
}

export type UnkernelBridgeState = 'unprobed' | 'missing-artifact' | 'ready' | 'error';

export interface UnkernelBridgeStatus {
	state: UnkernelBridgeState;
	version: string;
	wasmUrl: string;
	sdkUrl: string;
	wasmPresent: boolean;
	sdkPresent: boolean;
	ntKernelWasmBuilt: boolean;
	missingArtifacts: string[];
	error: string | null;
	loadedAt: number | null;
	mode: 'unkernel-wasm' | 'nt-compat-ts';
	detail: string;
}

export type UnkernelFetchFn = (
	input: string,
	init?: { method?: string },
) => Promise<{
	ok: boolean;
	status: number;
	statusText?: string;
	arrayBuffer(): Promise<ArrayBuffer>;
}>;

export type UnkernelImportFn = (specifier: string) => Promise<unknown>;

export interface UnkernelBridgeOptions {
	wasmUrl?: string;
	sdkUrl?: string;
	version?: string;
	fetchImpl?: UnkernelFetchFn | null;
	importImpl?: UnkernelImportFn;
}

function resolveDefaultFetch(): UnkernelFetchFn | null {
	const g = globalThis as unknown as { fetch?: UnkernelFetchFn };
	return typeof g.fetch === 'function' ? g.fetch.bind(globalThis) : null;
}

function extractFactory(mod: unknown): { factory: UnkernelRuntimeFactory; version?: string } | null {
	if (!mod || (typeof mod !== 'object' && typeof mod !== 'function')) {
		return null;
	}
	const sdk = mod as UnkernelSdkModule;
	if (typeof sdk.createRuntime === 'function') {
		return { factory: sdk.createRuntime, version: sdk.version };
	}
	if (typeof sdk.boot === 'function') {
		return { factory: sdk.boot, version: sdk.version };
	}
	if (typeof sdk.default === 'function') {
		return { factory: sdk.default, version: sdk.version };
	}
	if (sdk.default && typeof sdk.default === 'object') {
		const nested = sdk.default as UnkernelSdkModule;
		if (typeof nested.createRuntime === 'function') {
			return { factory: nested.createRuntime, version: nested.version ?? sdk.version };
		}
		if (typeof nested.boot === 'function') {
			return { factory: nested.boot, version: nested.version ?? sdk.version };
		}
	}
	return null;
}

export class UnkernelBridge {
	readonly wasmUrl: string;
	readonly sdkUrl: string;
	readonly configuredVersion: string;
	private readonly fetchImpl: UnkernelFetchFn | null;
	private readonly importImpl: UnkernelImportFn;
	private handle: UnkernelRuntimeHandle | null = null;
	private status: UnkernelBridgeStatus;

	constructor(options: UnkernelBridgeOptions = {}) {
		this.wasmUrl = options.wasmUrl ?? UNKERNEL_DEFAULT_WASM_URL;
		this.sdkUrl = options.sdkUrl ?? UNKERNEL_DEFAULT_SDK_URL;
		this.configuredVersion = options.version ?? UNKERNEL_DEFAULT_VERSION;
		this.fetchImpl = options.fetchImpl === undefined ? resolveDefaultFetch() : options.fetchImpl;
		this.importImpl = options.importImpl ?? ((specifier: string) => import(/* @vite-ignore */ specifier));
		this.status = {
			state: 'unprobed',
			version: this.configuredVersion,
			wasmUrl: this.wasmUrl,
			sdkUrl: this.sdkUrl,
			wasmPresent: false,
			sdkPresent: false,
			ntKernelWasmBuilt: false,
			missingArtifacts: [],
			error: null,
			loadedAt: null,
			mode: 'nt-compat-ts',
			detail: `unkernel bridge not yet probed (expected ${this.wasmUrl} and ${this.sdkUrl})`,
		};
	}

	getStatus(): UnkernelBridgeStatus {
		return {
			...this.status,
			missingArtifacts: [...this.status.missingArtifacts],
		};
	}

	isReady(): boolean {
		return this.status.state === 'ready' && this.handle !== null;
	}

	getHandle(): UnkernelRuntimeHandle | null {
		return this.handle;
	}

	private async checkArtifactPresent(url: string): Promise<boolean> {
		if (!this.fetchImpl) return false;
		try {
			let res = await this.fetchImpl(url, { method: 'HEAD' });
			if (res.status === 405) {
				res = await this.fetchImpl(url, { method: 'GET' });
			}
			return res.ok;
		} catch {
			return false;
		}
	}

	async probe(): Promise<UnkernelBridgeStatus> {
		if (this.handle !== null && this.status.state === 'ready') {
			return this.getStatus();
		}

		if (!this.fetchImpl) {
			const missing = [this.wasmUrl, this.sdkUrl];
			const msg = `unkernel probe unavailable: no fetch implementation in this runtime (expected ${missing.join(', ')})`;
			this.status = {
				state: 'missing-artifact',
				version: this.configuredVersion,
				wasmUrl: this.wasmUrl,
				sdkUrl: this.sdkUrl,
				wasmPresent: false,
				sdkPresent: false,
				ntKernelWasmBuilt: false,
				missingArtifacts: missing,
				error: msg,
				loadedAt: null,
				mode: 'nt-compat-ts',
				detail: msg,
			};
			return this.getStatus();
		}

		const [wasmPresent, sdkPresent] = await Promise.all([
			this.checkArtifactPresent(this.wasmUrl),
			this.checkArtifactPresent(this.sdkUrl),
		]);

		const missingArtifacts: string[] = [];
		if (!wasmPresent) missingArtifacts.push(this.wasmUrl);
		if (!sdkPresent) missingArtifacts.push(this.sdkUrl);

		if (missingArtifacts.length > 0) {
			const msg = `unkernel artifact(s) not staged: ${missingArtifacts.join(', ')} (running TS NT compatibility layer)`;
			this.status = {
				state: 'missing-artifact',
				version: this.configuredVersion,
				wasmUrl: this.wasmUrl,
				sdkUrl: this.sdkUrl,
				wasmPresent,
				sdkPresent,
				ntKernelWasmBuilt: false,
				missingArtifacts,
				error: msg,
				loadedAt: null,
				mode: 'nt-compat-ts',
				detail: msg,
			};
			return this.getStatus();
		}

		this.status = {
			state: 'unprobed',
			version: this.configuredVersion,
			wasmUrl: this.wasmUrl,
			sdkUrl: this.sdkUrl,
			wasmPresent: true,
			sdkPresent: true,
			ntKernelWasmBuilt: false,
			missingArtifacts: [],
			error: null,
			loadedAt: null,
			mode: 'nt-compat-ts',
			detail: `unkernel artifacts present (${this.wasmUrl}, ${this.sdkUrl}); call load() to initialize`,
		};
		return this.getStatus();
	}

	async load(): Promise<UnkernelRuntimeHandle> {
		if (this.handle !== null && this.status.state === 'ready') {
			return this.handle;
		}

		if (!this.fetchImpl) {
			const err = new UnkernelArtifactMissingError(
				`unkernel load failed: no fetch implementation available for ${this.wasmUrl}`,
				{
					artifactPath: this.wasmUrl,
					wasmUrl: this.wasmUrl,
					sdkUrl: this.sdkUrl,
					reason: 'no-runtime',
				},
			);
			this.status = {
				state: 'missing-artifact',
				version: this.configuredVersion,
				wasmUrl: this.wasmUrl,
				sdkUrl: this.sdkUrl,
				wasmPresent: false,
				sdkPresent: false,
				ntKernelWasmBuilt: false,
				missingArtifacts: [this.wasmUrl, this.sdkUrl],
				error: err.message,
				loadedAt: null,
				mode: 'nt-compat-ts',
				detail: err.message,
			};
			throw err;
		}

		let wasmBytes: ArrayBuffer;
		try {
			const res = await this.fetchImpl(this.wasmUrl, { method: 'GET' });
			if (!res.ok) {
				throw new UnkernelArtifactMissingError(
					`unkernel WASM artifact missing at ${this.wasmUrl} (HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''})`,
					{
						artifactPath: this.wasmUrl,
						wasmUrl: this.wasmUrl,
						sdkUrl: this.sdkUrl,
						reason: 'fetch-failed',
					},
				);
			}
			wasmBytes = await res.arrayBuffer();
			if (wasmBytes.byteLength === 0) {
				throw new UnkernelArtifactMissingError(
					`unkernel WASM artifact at ${this.wasmUrl} is empty`,
					{
						artifactPath: this.wasmUrl,
						wasmUrl: this.wasmUrl,
						sdkUrl: this.sdkUrl,
						reason: 'fetch-failed',
					},
				);
			}
		} catch (rawErr) {
			const err =
				rawErr instanceof UnkernelArtifactMissingError
					? rawErr
					: new UnkernelArtifactMissingError(
							`failed to fetch unkernel WASM artifact at ${this.wasmUrl}: ${String(rawErr)}`,
							{
								artifactPath: this.wasmUrl,
								wasmUrl: this.wasmUrl,
								sdkUrl: this.sdkUrl,
								reason: 'fetch-failed',
								cause: rawErr,
							},
						);
			this.status = {
				state: 'missing-artifact',
				version: this.configuredVersion,
				wasmUrl: this.wasmUrl,
				sdkUrl: this.sdkUrl,
				wasmPresent: false,
				sdkPresent: this.status.sdkPresent,
				ntKernelWasmBuilt: false,
				missingArtifacts: [this.wasmUrl],
				error: err.message,
				loadedAt: null,
				mode: 'nt-compat-ts',
				detail: err.message,
			};
			throw err;
		}

		let sdkMod: unknown;
		try {
			sdkMod = await this.importImpl(this.sdkUrl);
		} catch (rawErr) {
			const err = new UnkernelArtifactMissingError(
				`unkernel SDK module missing or failed to import at ${this.sdkUrl}: ${String(rawErr)}`,
				{
					artifactPath: this.sdkUrl,
					wasmUrl: this.wasmUrl,
					sdkUrl: this.sdkUrl,
					reason: 'import-failed',
					cause: rawErr,
				},
			);
			this.status = {
				state: 'missing-artifact',
				version: this.configuredVersion,
				wasmUrl: this.wasmUrl,
				sdkUrl: this.sdkUrl,
				wasmPresent: true,
				sdkPresent: false,
				ntKernelWasmBuilt: false,
				missingArtifacts: [this.sdkUrl],
				error: err.message,
				loadedAt: null,
				mode: 'nt-compat-ts',
				detail: err.message,
			};
			throw err;
		}

		const extracted = extractFactory(sdkMod);
		if (!extracted) {
			const err = new UnkernelArtifactMissingError(
				`unkernel SDK at ${this.sdkUrl} does not export createRuntime(), boot(), or a default factory`,
				{
					artifactPath: this.sdkUrl,
					wasmUrl: this.wasmUrl,
					sdkUrl: this.sdkUrl,
					reason: 'invalid-sdk',
				},
			);
			this.status = {
				state: 'error',
				version: this.configuredVersion,
				wasmUrl: this.wasmUrl,
				sdkUrl: this.sdkUrl,
				wasmPresent: true,
				sdkPresent: true,
				ntKernelWasmBuilt: false,
				missingArtifacts: [],
				error: err.message,
				loadedAt: null,
				mode: 'nt-compat-ts',
				detail: err.message,
			};
			throw err;
		}

		let handle: UnkernelRuntimeHandle;
		try {
			handle = await extracted.factory({
				wasmUrl: this.wasmUrl,
				wasmBytes,
				sdkUrl: this.sdkUrl,
			});
			if (!handle || typeof handle !== 'object') {
				throw new Error('factory returned non-object runtime handle');
			}
		} catch (rawErr) {
			const msg = `unkernel runtime initialization failed for ${this.wasmUrl}: ${String(rawErr)}`;
			this.status = {
				state: 'error',
				version: extracted.version ?? this.configuredVersion,
				wasmUrl: this.wasmUrl,
				sdkUrl: this.sdkUrl,
				wasmPresent: true,
				sdkPresent: true,
				ntKernelWasmBuilt: false,
				missingArtifacts: [],
				error: msg,
				loadedAt: null,
				mode: 'nt-compat-ts',
				detail: msg,
			};
			throw rawErr;
		}

		const version = handle.version ?? extracted.version ?? this.configuredVersion;
		this.handle = handle;
		this.status = {
			state: 'ready',
			version,
			wasmUrl: this.wasmUrl,
			sdkUrl: this.sdkUrl,
			wasmPresent: true,
			sdkPresent: true,
			ntKernelWasmBuilt: false,
			missingArtifacts: [],
			error: null,
			loadedAt: Date.now(),
			mode: 'unkernel-wasm',
			detail: `unkernel ${version} WASM runtime loaded from ${this.wasmUrl} via ${this.sdkUrl}`,
		};
		return handle;
	}

	private requireHandle(): UnkernelRuntimeHandle {
		if (!this.handle || this.status.state !== 'ready') {
			throw new UnkernelArtifactMissingError(
				`unkernel runtime is not loaded (${this.status.detail})`,
				{
					artifactPath: this.status.missingArtifacts[0] ?? this.wasmUrl,
					wasmUrl: this.wasmUrl,
					sdkUrl: this.sdkUrl,
					reason: this.status.state === 'missing-artifact' ? 'not-staged' : 'not-loaded',
				},
			);
		}
		return this.handle;
	}

	async invokeSyscall(nr: number, args: readonly number[] = []): Promise<UnkernelSyscallResult> {
		const handle = this.requireHandle();
		if (typeof handle.syscall !== 'function') {
			throw new Error('unkernel runtime handle does not implement syscall()');
		}
		return handle.syscall(nr, args);
	}

	readMemory(offset: number, length: number): Uint8Array {
		const handle = this.requireHandle();
		if (typeof handle.readMemory !== 'function') {
			throw new Error('unkernel runtime handle does not implement readMemory()');
		}
		return handle.readMemory(offset, length);
	}

	writeMemory(offset: number, data: Uint8Array): void {
		const handle = this.requireHandle();
		if (typeof handle.writeMemory !== 'function') {
			throw new Error('unkernel runtime handle does not implement writeMemory()');
		}
		handle.writeMemory(offset, data);
	}

	getMemoryInfo(): UnkernelMemoryInfo {
		const handle = this.requireHandle();
		if (typeof handle.memoryInfo !== 'function') {
			throw new Error('unkernel runtime handle does not implement memoryInfo()');
		}
		return handle.memoryInfo();
	}

	async listProcesses(): Promise<UnkernelProcessInfo[]> {
		const handle = this.requireHandle();
		if (typeof handle.listProcesses !== 'function') {
			throw new Error('unkernel runtime handle does not implement listProcesses()');
		}
		return handle.listProcesses();
	}

	async dispose(): Promise<void> {
		const handle = this.handle;
		this.handle = null;
		this.status = {
			state: 'unprobed',
			version: this.configuredVersion,
			wasmUrl: this.wasmUrl,
			sdkUrl: this.sdkUrl,
			wasmPresent: this.status.wasmPresent,
			sdkPresent: this.status.sdkPresent,
			ntKernelWasmBuilt: false,
			missingArtifacts: [...this.status.missingArtifacts],
			error: null,
			loadedAt: null,
			mode: 'nt-compat-ts',
			detail: `unkernel bridge disposed (expected ${this.wasmUrl} and ${this.sdkUrl})`,
		};
		if (handle && typeof handle.dispose === 'function') {
			await handle.dispose();
		}
	}
}

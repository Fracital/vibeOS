// Streaming multi-module loader and linker for sharded vibe-exe2c WASM builds.
//
// Each .partXX.wasm listed in a .shards.json manifest is an individually valid
// WebAssembly binary, never a raw byte-split chunk. Two topologies exist:
// 1. Standalone independent-dispatch (e.g. vista/shell32, win81/twinui): each part
//    exports its own vibe_dispatch[64], vibe_exec[64], vibe_get_entry_va[64] and
//    imports only env.memory, env.vibe_hle_call[64], env.vibe_fallback[64].
// 2. Cross-linked function-shard (e.g. win7/shell32, win81/shell32, win10/ntoskrnl,
//    win10/win32kfull, win11/shell32, win11/twinui): parts export fn_* / fn64_* and
//    import sibling functions plus env.vibe_dispatch[64] from the final shard.

import {
	loadWasmManifest,
	loadWasmShardsManifest,
	resolveShardedWasmUrls,
	type WasmShardEntry,
	type WasmShardsManifest,
} from './wasmManifest.ts';

export type ShardedWasmTopology = 'standalone' | 'cross-linked';

export interface ShardLoadProgress {
	shardIndex: number;
	shardCount: number;
	file: string;
	bytes: number;
	loadedBytes: number;
	totalBytes: number;
}

export interface LoadAndLinkShardedWasmOptions {
	wasmUrl: string;
	memory: WebAssembly.Memory;
	is64Bit: boolean;
	hleCall?: (...args: unknown[]) => unknown;
	fallback?: (...args: unknown[]) => unknown;
	shardsManifest?: WasmShardsManifest;
	wasmManifest?: Readonly<Record<string, string>>;
	resolveUrl?: (path: string) => string;
	fetchFn?: typeof fetch;
	concurrency?: number;
	verifySha256?: boolean;
	strictLinks?: boolean;
	onProgress?: (progress: ShardLoadProgress) => void;
}

export interface LinkedShardedWasmModule {
	readonly stem: string;
	readonly topology: ShardedWasmTopology;
	readonly is64Bit: boolean;
	readonly shardCount: number;
	readonly totalBytes: number;
	readonly shardUrls: readonly string[];
	readonly memory: WebAssembly.Memory;
	readonly instances: readonly WebAssembly.Instance[];
	readonly entryVa: bigint | number;
	readonly hasHleCallImport: boolean;
	readonly hasFallbackImport: boolean;
	readonly unresolvedSymbols: readonly string[];
	readonly dispatch: (target: bigint | number, cpuPtr: number, memPtr: number) => number;
	readonly exec: (cpuPtr: number, memPtr: number) => number;
	readonly fnTable: Readonly<Record<string, (...args: unknown[]) => unknown>>;
}

const SHARD_CACHE_NAME = 'vibeos-wasm-shards-v1';
const compiledModuleCache = new Map<string, Promise<WebAssembly.Module>>();
const moduleMemoryImportInfo = new WeakMap<WebAssembly.Module, { flags: number; initial: number; maximum?: number }>();

function readWasmEnvMemoryImport(bytes: ArrayBuffer): { flags: number; initial: number; maximum?: number } | null {
	const buf = new Uint8Array(bytes);
	if (buf.length < 8 || buf[0] !== 0x00 || buf[1] !== 0x61 || buf[2] !== 0x73 || buf[3] !== 0x6d) {
		return null;
	}
	let pos = 8;
	const readUleb = (): number => {
		let result = 0;
		let shift = 0;
		while (pos < buf.length) {
			const b = buf[pos++];
			result |= (b & 0x7f) << shift;
			if ((b & 0x80) === 0) return result >>> 0;
			shift += 7;
		}
		return result >>> 0;
	};
	while (pos < buf.length) {
		const id = buf[pos++];
		const size = readUleb();
		const end = pos + size;
		if (end > buf.length) break;
		if (id === 2) {
			const count = readUleb();
			for (let i = 0; i < count && pos < end; i++) {
				const modLen = readUleb();
				let modName = '';
				for (let j = 0; j < modLen && pos < end; j++) modName += String.fromCharCode(buf[pos++]);
				const fieldLen = readUleb();
				let fieldName = '';
				for (let j = 0; j < fieldLen && pos < end; j++) fieldName += String.fromCharCode(buf[pos++]);
				const kind = buf[pos++];
				if (kind === 0) {
					readUleb();
				} else if (kind === 1) {
					pos++;
					const tf = readUleb();
					readUleb();
					if (tf & 1) readUleb();
				} else if (kind === 2) {
					const flags = readUleb();
					const initial = readUleb();
					const maximum = (flags & 1) !== 0 ? readUleb() : undefined;
					if (modName === 'env' && fieldName === 'memory') {
						return { flags, initial, maximum };
					}
				} else if (kind === 3) {
					pos += 2;
				}
			}
			break;
		}
		pos = end;
	}
	return null;
}

function isSharedWasmMemory(mem: WebAssembly.Memory): boolean {
	return typeof SharedArrayBuffer === 'function' && mem.buffer instanceof SharedArrayBuffer;
}

function selectMemoryForModule(
	mod: WebAssembly.Module,
	defaultMemory: WebAssembly.Memory,
	unsharedCache: { mem: WebAssembly.Memory | null },
): WebAssembly.Memory {
	const info = moduleMemoryImportInfo.get(mod);
	if (info && (info.flags & 0x02) === 0 && isSharedWasmMemory(defaultMemory)) {
		if (!unsharedCache.mem) {
			const initial = Math.max(info.initial, defaultMemory.buffer.byteLength >>> 16);
			const desc: WebAssembly.MemoryDescriptor =
				info.maximum !== undefined
					? { initial, maximum: Math.max(initial, info.maximum), shared: false }
					: { initial, shared: false };
			unsharedCache.mem = new WebAssembly.Memory(desc);
		}
		return unsharedCache.mem;
	}
	return defaultMemory;
}

export function resetShardedWasmCacheForTest(): void {
	compiledModuleCache.clear();
}

const RESERVED_ENV_IMPORTS = new Set<string>([
	'memory',
	'vibe_hle_call',
	'vibe_hle_call64',
	'vibe_fallback',
	'vibe_fallback64',
]);

async function sha256Hex(bytes: ArrayBuffer): Promise<string | null> {
	if (typeof crypto === 'undefined' || !crypto.subtle || typeof crypto.subtle.digest !== 'function') {
		return null;
	}
	const digest = await crypto.subtle.digest('SHA-256', bytes);
	const view = new Uint8Array(digest);
	let hex = '';
	for (let i = 0; i < view.length; i++) {
		hex += view[i].toString(16).padStart(2, '0');
	}
	return hex;
}

async function fetchShardBytes(
	url: string,
	shard: WasmShardEntry,
	doFetch: typeof fetch,
	verifySha256: boolean,
	preFetched?: Response,
): Promise<ArrayBuffer> {
	let cache: Cache | null = null;
	if (typeof caches !== 'undefined' && typeof caches.open === 'function') {
		try {
			cache = await caches.open(SHARD_CACHE_NAME);
			const hit = preFetched ? undefined : await cache.match(url);
			if (hit && hit.ok) {
				const cachedBytes = await hit.arrayBuffer();
				if (cachedBytes.byteLength === shard.bytes) {
					return cachedBytes;
				}
			}
		} catch {
			cache = null;
		}
	}

	const res = preFetched ?? (await doFetch(url));
	if (!res || !res.ok) {
		throw new Error(`Failed to fetch WASM shard ${shard.file} (${url}): HTTP ${res?.status ?? 0}`);
	}
	const bytes = await res.arrayBuffer();
	if (bytes.byteLength !== shard.bytes) {
		throw new Error(
			`WASM shard size mismatch for ${shard.file}: expected ${shard.bytes} bytes, got ${bytes.byteLength}`,
		);
	}
	if (verifySha256) {
		const digest = await sha256Hex(bytes);
		if (digest && digest !== shard.sha256.toLowerCase()) {
			throw new Error(
				`WASM shard SHA-256 mismatch for ${shard.file}: expected ${shard.sha256}, got ${digest}`,
			);
		}
	}
	if (cache) {
		// Write to CacheStorage asynchronously so compilation starts without waiting on disk I/O.
		void cache
			.put(url, new Response(bytes.slice(0), { headers: { 'content-type': 'application/wasm' } }))
			.catch(() => {
				// Ignore quota or opaque-storage errors.
			});
	}
	return bytes;
}

async function compileShardModule(
	url: string,
	shard: WasmShardEntry,
	doFetch: typeof fetch,
	verifySha256: boolean,
	useMemoryCache: boolean,
): Promise<WebAssembly.Module> {
	const key = `${shard.sha256}:${url}`;
	if (useMemoryCache) {
		const cached = compiledModuleCache.get(key);
		if (cached) return cached;
	}
	const promise = (async (): Promise<WebAssembly.Module> => {
		let preFetched: Response | undefined;
		// compileStreaming does not expose raw bytes reliably under crossOriginIsolated
		// (SharedArrayBuffer memory); skip it there so unshared shards do not LinkError.
		const mayUseSharedMemory =
			typeof globalThis !== 'undefined' && Boolean((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated);
		if (!verifySha256 && !mayUseSharedMemory && typeof WebAssembly.compileStreaming === 'function') {
			const res = await doFetch(url);
			if (!res || !res.ok) {
				throw new Error(`Failed to fetch WASM shard ${shard.file} (${url}): HTTP ${res?.status ?? 0}`);
			}
			const ct = res.headers?.get?.('content-type') ?? '';
			if (ct.toLowerCase().includes('application/wasm')) {
				// Clone before compileStreaming so env.memory shared/unshared flags can still be
				// recorded for selectMemoryForModule() and reused if compileStreaming throws.
				const cloned = typeof res.clone === 'function' ? res.clone() : null;
				const bytesPromise = cloned ? cloned.arrayBuffer().catch(() => null) : Promise.resolve(null);
				try {
					const mod = await WebAssembly.compileStreaming(res);
					const streamedBytes = await bytesPromise;
					if (streamedBytes) {
						const memInfo = readWasmEnvMemoryImport(streamedBytes);
						if (memInfo) moduleMemoryImportInfo.set(mod, memInfo);
					}
					return mod;
				} catch {
					const fallbackBytes = await bytesPromise;
					if (fallbackBytes && fallbackBytes.byteLength === shard.bytes) {
						const memInfo = readWasmEnvMemoryImport(fallbackBytes);
						const mod = await WebAssembly.compile(fallbackBytes);
						if (memInfo) moduleMemoryImportInfo.set(mod, memInfo);
						return mod;
					}
				}
			} else {
				// Reuse the already-fetched response instead of issuing a second HTTP request.
				preFetched = res;
			}
		}
		const bytes = await fetchShardBytes(url, shard, doFetch, verifySha256, preFetched);
		const memInfo = readWasmEnvMemoryImport(bytes);
		const mod = await WebAssembly.compile(bytes);
		if (memInfo) moduleMemoryImportInfo.set(mod, memInfo);
		return mod;
	})();
	if (useMemoryCache) {
		compiledModuleCache.set(key, promise);
		promise.catch(() => {
			compiledModuleCache.delete(key);
		});
	}
	return promise;
}

export function detectShardedWasmTopology(modules: readonly WebAssembly.Module[]): ShardedWasmTopology {
	for (const mod of modules) {
		const imports = WebAssembly.Module.imports(mod);
		for (const imp of imports) {
			if (imp.module === 'env' && imp.kind === 'function' && !RESERVED_ENV_IMPORTS.has(imp.name)) {
				return 'cross-linked';
			}
		}
	}
	return 'standalone';
}

async function mapWithConcurrency<T, R>(
	items: readonly T[],
	concurrency: number,
	fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
	const limit = Math.max(1, Math.min(concurrency, items.length));
	const results = new Array<R>(items.length);
	let nextIndex = 0;
	const workers: Promise<void>[] = [];
	for (let w = 0; w < limit; w++) {
		workers.push(
			(async () => {
				while (nextIndex < items.length) {
					const idx = nextIndex++;
					results[idx] = await fn(items[idx], idx);
				}
			})(),
		);
	}
	await Promise.all(workers);
	return results;
}

export async function linkCompiledShardedWasm(
	modules: readonly WebAssembly.Module[],
	shardsManifest: WasmShardsManifest,
	shardUrls: readonly string[],
	options: {
		memory: WebAssembly.Memory;
		is64Bit: boolean;
		hleCall?: (...args: unknown[]) => unknown;
		fallback?: (...args: unknown[]) => unknown;
		strictLinks?: boolean;
	},
): Promise<LinkedShardedWasmModule> {
	const { memory, is64Bit, strictLinks = true } = options;
	const unsharedMemoryCache: { mem: WebAssembly.Memory | null } = { mem: null };
	const moduleImports = modules.map((mod) => WebAssembly.Module.imports(mod));
	let topology: ShardedWasmTopology = 'standalone';
	outer: for (const imps of moduleImports) {
		for (const imp of imps) {
			if (imp.module === 'env' && imp.kind === 'function' && !RESERVED_ENV_IMPORTS.has(imp.name)) {
				topology = 'cross-linked';
				break outer;
			}
		}
	}
	const hleName = is64Bit ? 'vibe_hle_call64' : 'vibe_hle_call';
	const fallbackName = is64Bit ? 'vibe_fallback64' : 'vibe_fallback';
	const dispatchName = is64Bit ? 'vibe_dispatch64' : 'vibe_dispatch';
	const execName = is64Bit ? 'vibe_exec64' : 'vibe_exec';
	const entryName = is64Bit ? 'vibe_get_entry_va64' : 'vibe_get_entry_va';

	let hasHleCallImport = false;
	let hasFallbackImport = false;
	for (const imps of moduleImports) {
		for (const imp of imps) {
			if (imp.module !== 'env') continue;
			if (imp.name === hleName || imp.name === 'vibe_hle_call' || imp.name === 'vibe_hle_call64') {
				hasHleCallImport = true;
			}
			if (imp.name === fallbackName || imp.name === 'vibe_fallback' || imp.name === 'vibe_fallback64') {
				hasFallbackImport = true;
			}
		}
	}

	const userHleCall = options.hleCall ?? (() => 0);
	const userFallback = options.fallback ?? (() => {});

	if (topology === 'standalone') {
		let suppressFallback = false;
		let suppressedFallbackArgs: unknown[] | null = null;
		const shardFallback = (...args: unknown[]) => {
			if (suppressFallback) {
				suppressedFallbackArgs = args;
				return;
			}
			return userFallback(...args);
		};
		const env: Record<string, unknown> = {
			memory,
			[hleName]: userHleCall,
			[fallbackName]: shardFallback,
		};
		const instances: WebAssembly.Instance[] = [];
		const dispatches: Array<(target: bigint | number, cpuPtr: number, memPtr: number) => number> = [];
		let execFn: ((cpuPtr: number, memPtr: number) => number) | null = null;
		let entryFn: (() => bigint | number) | null = null;

		for (const mod of modules) {
			env.memory = selectMemoryForModule(mod, memory, unsharedMemoryCache);
			const inst = await WebAssembly.instantiate(mod, { env } as WebAssembly.Imports);
			instances.push(inst);
			const exp = inst.exports as Record<string, unknown>;
			if (typeof exp[dispatchName] === 'function') {
				dispatches.push(exp[dispatchName] as (target: bigint | number, cpuPtr: number, memPtr: number) => number);
			}
			if (!execFn && typeof exp[execName] === 'function') {
				execFn = exp[execName] as (cpuPtr: number, memPtr: number) => number;
			}
			if (!entryFn && typeof exp[entryName] === 'function') {
				entryFn = exp[entryName] as () => bigint | number;
			}
		}
		for (const inst of instances) {
			const ctors = (inst.exports as Record<string, unknown>).__wasm_call_ctors;
			if (typeof ctors === 'function') ctors();
		}

		const dispatch = (target: bigint | number, cpuPtr: number, memPtr: number): number => {
			if (dispatches.length === 0) {
				userFallback(target);
				return 2;
			}
			if (dispatches.length === 1) {
				return dispatches[0](target, cpuPtr, memPtr) | 0;
			}
			let lastResult = 0;
			for (let i = 0; i < dispatches.length; i++) {
				const isLast = i === dispatches.length - 1;
				suppressedFallbackArgs = null;
				suppressFallback = !isLast;
				try {
					lastResult = dispatches[i](target, cpuPtr, memPtr) | 0;
				} finally {
					suppressFallback = false;
				}
				if (isLast || suppressedFallbackArgs === null) {
					return lastResult;
				}
			}
			return lastResult;
		};

		const entryVa = entryFn ? entryFn() : is64Bit ? 0n : 0;
		const exec = execFn ?? ((cpuPtr: number, memPtr: number) => dispatch(entryVa, cpuPtr, memPtr));
		return {
			stem: shardsManifest.stem,
			topology,
			is64Bit,
			shardCount: instances.length,
			totalBytes: shardsManifest.totalBytes,
			shardUrls,
			memory,
			instances,
			entryVa,
			hasHleCallImport,
			hasFallbackImport,
			unresolvedSymbols: [],
			dispatch,
			exec,
			fnTable: Object.create(null),
		};
	}

	// Cross-linked topology: bind already-exported functions directly into env when
	// instantiating shards sequentially, and install lazy trampolines only for forward
	// or cyclic sibling imports. Avoids creating tens of thousands of wrapper closures
	// for the final dispatcher shard (e.g. win10/ntoskrnl.part05 imports 45,861 fn_*).
	const fnTable: Record<string, (...args: unknown[]) => unknown> = Object.create(null);
	const trampolineSyms = new Set<string>();
	const instances: WebAssembly.Instance[] = [];
	let dispatchFn: ((target: bigint | number, cpuPtr: number, memPtr: number) => number) | null = null;
	let execFn: ((cpuPtr: number, memPtr: number) => number) | null = null;
	let entryFn: (() => bigint | number) | null = null;

	const env: Record<string, unknown> = {
		memory,
		[hleName]: userHleCall,
		[fallbackName]: userFallback,
	};

	for (let modIdx = 0; modIdx < modules.length; modIdx++) {
		const mod = modules[modIdx];
		const imports = moduleImports[modIdx];
		for (const imp of imports) {
			if (imp.module !== 'env' || imp.kind !== 'function') continue;
			if (RESERVED_ENV_IMPORTS.has(imp.name)) continue;
			if (fnTable[imp.name]) {
				if (env[imp.name] !== fnTable[imp.name]) {
					env[imp.name] = fnTable[imp.name];
				}
				continue;
			}
			if (!trampolineSyms.has(imp.name)) {
				const sym = imp.name;
				trampolineSyms.add(sym);
				env[sym] = (...args: unknown[]) => {
					const target = fnTable[sym];
					if (!target) {
						throw new Error(`Unresolved sharded WASM symbol: env.${sym}`);
					}
					return target(...args);
				};
			}
		}

		env.memory = selectMemoryForModule(mod, memory, unsharedMemoryCache);
		const inst = await WebAssembly.instantiate(mod, { env } as WebAssembly.Imports);
		instances.push(inst);
		const exp = inst.exports as Record<string, unknown>;
		for (const name in exp) {
			const value = exp[name];
			if (typeof value === 'function') {
				fnTable[name] = value as (...args: unknown[]) => unknown;
				if (!RESERVED_ENV_IMPORTS.has(name)) {
					env[name] = value;
				}
			}
		}
		if (!dispatchFn && typeof exp[dispatchName] === 'function') {
			dispatchFn = exp[dispatchName] as (target: bigint | number, cpuPtr: number, memPtr: number) => number;
		}
		if (!execFn && typeof exp[execName] === 'function') {
			execFn = exp[execName] as (cpuPtr: number, memPtr: number) => number;
		}
		if (!entryFn && typeof exp[entryName] === 'function') {
			entryFn = exp[entryName] as () => bigint | number;
		}
	}

	const unresolvedSymbols: string[] = [];
	for (const sym of trampolineSyms) {
		if (typeof fnTable[sym] !== 'function') {
			unresolvedSymbols.push(sym);
		}
	}
	if (strictLinks && unresolvedSymbols.length > 0) {
		const preview = unresolvedSymbols.slice(0, 8).join(', ');
		throw new Error(
			`Sharded WASM module ${shardsManifest.stem} has ${unresolvedSymbols.length} unresolved symbols: ${preview}`,
		);
	}

	for (const inst of instances) {
		const ctors = (inst.exports as Record<string, unknown>).__wasm_call_ctors;
		if (typeof ctors === 'function') ctors();
	}

	const entryVa = entryFn ? entryFn() : is64Bit ? 0n : 0;
	const dispatch =
		dispatchFn ??
		((target: bigint | number) => {
			userFallback(target);
			return 2;
		});
	const exec = execFn ?? ((cpuPtr: number, memPtr: number) => dispatch(entryVa, cpuPtr, memPtr));

	return {
		stem: shardsManifest.stem,
		topology,
		is64Bit,
		shardCount: instances.length,
		totalBytes: shardsManifest.totalBytes,
		shardUrls,
		memory,
		instances,
		entryVa,
		hasHleCallImport,
		hasFallbackImport,
		unresolvedSymbols,
		dispatch,
		exec,
		fnTable,
	};
}

export async function loadAndLinkShardedWasm(
	options: LoadAndLinkShardedWasmOptions,
): Promise<LinkedShardedWasmModule | null> {
	const doFetch = options.fetchFn ?? (typeof fetch === 'function' ? fetch : null);
	if (!doFetch) return null;
	const resolve = options.resolveUrl ?? ((p: string) => p);
	const useMemoryCache = !options.fetchFn;

	const [shardsManifest, wasmManifest] = await Promise.all([
		options.shardsManifest
			? Promise.resolve(options.shardsManifest)
			: loadWasmShardsManifest(options.wasmUrl, { resolveUrl: resolve, fetchFn: doFetch }),
		options.wasmManifest
			? Promise.resolve(options.wasmManifest)
			: loadWasmManifest(resolve),
	]);
	if (!shardsManifest) return null;

	const shardUrls = resolveShardedWasmUrls(options.wasmUrl, wasmManifest, shardsManifest).map(resolve);
	const concurrency = options.concurrency ?? Math.min(6, Math.max(1, shardsManifest.shards.length));
	const verifySha256 = options.verifySha256 ?? false;
	let loadedBytes = 0;

	const modules = await mapWithConcurrency(shardsManifest.shards, concurrency, async (shard, idx) => {
		const mod = await compileShardModule(
			shardUrls[idx],
			shard,
			doFetch,
			verifySha256,
			useMemoryCache,
		);
		loadedBytes += shard.bytes;
		options.onProgress?.({
			shardIndex: idx,
			shardCount: shardsManifest.shards.length,
			file: shard.file,
			bytes: shard.bytes,
			loadedBytes,
			totalBytes: shardsManifest.totalBytes,
		});
		return mod;
	});

	return linkCompiledShardedWasm(modules, shardsManifest, shardUrls, {
		memory: options.memory,
		is64Bit: options.is64Bit,
		hleCall: options.hleCall,
		fallback: options.fallback,
		strictLinks: options.strictLinks,
	});
}

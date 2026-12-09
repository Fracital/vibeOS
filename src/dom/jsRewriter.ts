// Portable JavaScript AST rewriter bridge backed by @sysce/stomp
// (scripts/stomp/rewriter.mjs and scripts/stomp/core.wasm).
import { assetUrl } from './types';

export interface RewriterNames {
	access?: string;
	client?: string;
	api?: string;
	globalProxy?: string;
	globalName?: string;
	temps?: readonly [string, string, string];
}

export interface RewriterPasses {
	imports?: boolean;
	bareImports?: boolean;
	globals?: boolean;
	eval?: boolean;
	postMessage?: boolean;
	memberAccess?: boolean;
	functionMarks?: boolean;
	stripDebugger?: boolean;
	cjs?: boolean;
	importMeta?: boolean;
	safeGlobals?: boolean;
}

export interface ImportResolveContext {
	moduleType?: string;
	url?: string;
}

export type ImportResolver = (specifier: string, context: ImportResolveContext) => string | null | undefined;
export type SourceMapResolver = (url: string) => string | null | undefined;

export interface RewriterOptions {
	names?: RewriterNames;
	routedGlobals?: string[];
	passes?: RewriterPasses;
	memoryLimit?: number;
	resolveImport?: ImportResolver;
	resolveSourceMap?: SourceMapResolver;
}

export type SourceMapMode = false | 'external' | 'inline';

export interface RewriteOptions {
	url?: string;
	preamble?: string;
	module?: boolean;
	embedSource?: boolean;
	sourceMap?: SourceMapMode;
	file?: string;
	sourceRoot?: string;
	sourceFile?: string;
	includeSourcesContent?: boolean;
	resolveImport?: ImportResolver;
	resolveSourceMap?: SourceMapResolver;
}

export interface SourceMapV3 {
	version: 3;
	file?: string;
	sourceRoot?: string;
	sources: string[];
	sourcesContent?: string[];
	names: string[];
	mappings: string;
}

export interface RewriteResult {
	code: string;
	map?: SourceMapV3;
	marks: number;
	key: string;
}

export interface StompRewriter {
	rewrite(code: string, options?: RewriteOptions): RewriteResult;
	rewriteBytes(bytes: Uint8Array, options?: Omit<RewriteOptions, 'sourceMap' | 'file' | 'sourceRoot' | 'sourceFile' | 'includeSourcesContent'>): Uint8Array;
	parses(code: string, isModule?: boolean): boolean;
	link(parts: string[]): string[] | null;
	dispose(): void;
}

export interface StompRewriterModule {
	createRewriter(source: WebAssembly.Module | BufferSource | Response | string | URL | Promise<WebAssembly.Module | BufferSource | Response | string | URL>, options?: RewriterOptions): Promise<StompRewriter>;
	createRewriterSync(source: WebAssembly.Module | BufferSource, options?: RewriterOptions): StompRewriter;
}

export interface GuestModuleRewriteOptions {
	url?: string;
	module?: boolean;
	sourceMap?: SourceMapMode;
	sourceFile?: string;
	sourceRoot?: string;
	file?: string;
	includeSourcesContent?: boolean;
	preamble?: string;
	embedSource?: boolean;
	resolveImport?: ImportResolver;
	resolveSourceMap?: SourceMapResolver;
}

export interface JsRewriterBridge {
	isReady(): boolean;
	prewarm(): Promise<boolean>;
	createNodeRewriter(options?: RewriterOptions): Promise<StompRewriter>;
	createReplRewriter(options?: RewriterOptions): Promise<StompRewriter>;
	rewriteGuestModule(code: string, options?: GuestModuleRewriteOptions): Promise<RewriteResult>;
	rewriteGuestModuleSync(code: string, options?: GuestModuleRewriteOptions): RewriteResult | null;
	rewriteReplInputSync(code: string, options?: GuestModuleRewriteOptions): RewriteResult | null;
}

export const DEFAULT_NODE_ROUTED_GLOBALS: readonly string[] = [
	'process',
	'globalThis',
	'Buffer',
	'window',
	'location',
	'eval',
	'Function',
];

export const DEFAULT_NODE_PASSES: Readonly<RewriterPasses> = {
	imports: true,
	bareImports: true,
	globals: true,
	eval: true,
	postMessage: false,
	memberAccess: false,
	functionMarks: false,
	stripDebugger: false,
	cjs: true,
	importMeta: true,
	safeGlobals: true,
};

export const DEFAULT_REPL_PASSES: Readonly<RewriterPasses> = {
	imports: true,
	bareImports: true,
	globals: false,
	eval: false,
	postMessage: false,
	memberAccess: false,
	functionMarks: false,
	stripDebugger: false,
	cjs: false,
	importMeta: true,
	safeGlobals: false,
};

const REWRITER_MODULE_PATH = '/scripts/stomp/rewriter.mjs';
const REWRITER_WASM_PATH = '/scripts/stomp/core.wasm';

let rewriterModulePromise: Promise<StompRewriterModule> | null = null;
let wasmModulePromise: Promise<WebAssembly.Module> | null = null;
let cachedRewriterModule: StompRewriterModule | null = null;
let cachedWasmModule: WebAssembly.Module | null = null;
let defaultNodeRewriter: StompRewriter | null = null;
let defaultReplRewriter: StompRewriter | null = null;

const buildNodeOptions = (options?: RewriterOptions): RewriterOptions => ({
	...options,
	names: {
		api: '__vibeApi',
		...options?.names,
	},
	routedGlobals: options?.routedGlobals ? [...options.routedGlobals] : [...DEFAULT_NODE_ROUTED_GLOBALS],
	passes: {
		...DEFAULT_NODE_PASSES,
		...options?.passes,
	},
});

const buildReplOptions = (options?: RewriterOptions): RewriterOptions => ({
	...options,
	names: {
		api: '__vibeRepl',
		...options?.names,
	},
	passes: {
		...DEFAULT_REPL_PASSES,
		...options?.passes,
	},
});

const loadRewriterModule = (): Promise<StompRewriterModule> => {
	if (cachedRewriterModule) return Promise.resolve(cachedRewriterModule);
	rewriterModulePromise ??= (async () => {
		const url = assetUrl(REWRITER_MODULE_PATH);
		const loaded = (await import(/* @vite-ignore */ url)) as StompRewriterModule;
		cachedRewriterModule = loaded;
		return loaded;
	})().catch((error: unknown) => {
		rewriterModulePromise = null;
		throw error;
	});
	return rewriterModulePromise;
};

const compileWasmFromUrl = async (url: string): Promise<WebAssembly.Module> => {
	const responsePromise = fetch(url, { credentials: 'omit' });
	if (typeof WebAssembly.compileStreaming === 'function') {
		try {
			return await WebAssembly.compileStreaming(responsePromise);
		} catch {
			// Fall back to ArrayBuffer compilation when the host serves a non-wasm MIME type.
		}
	}
	const response = await fetch(url, { credentials: 'omit' });
	if (!response.ok) throw new Error(`Failed to fetch ${url} (${response.status})`);
	return WebAssembly.compile(await response.arrayBuffer());
};

// Compile core.wasm once and share the WebAssembly.Module across all rewriter profiles.
const loadWasmModule = (): Promise<WebAssembly.Module> => {
	if (cachedWasmModule) return Promise.resolve(cachedWasmModule);
	wasmModulePromise ??= compileWasmFromUrl(assetUrl(REWRITER_WASM_PATH))
		.then((compiled) => {
			cachedWasmModule = compiled;
			return compiled;
		})
		.catch((error: unknown) => {
			wasmModulePromise = null;
			throw error;
		});
	return wasmModulePromise;
};

// Node and test entry point: inject a pre-read WebAssembly.Module or WASM bytes
// (and optionally the imported rewriter.mjs module) without fetching over HTTP.
export const initJsRewriterFromModule = (
	wasmSource: WebAssembly.Module | BufferSource,
	rewriterModule?: StompRewriterModule
): WebAssembly.Module => {
	const compiled = wasmSource instanceof WebAssembly.Module ? wasmSource : new WebAssembly.Module(wasmSource);
	cachedWasmModule = compiled;
	wasmModulePromise = Promise.resolve(compiled);
	if (rewriterModule) {
		cachedRewriterModule = rewriterModule;
		rewriterModulePromise = Promise.resolve(rewriterModule);
	}
	defaultNodeRewriter?.dispose();
	defaultNodeRewriter = null;
	defaultReplRewriter?.dispose();
	defaultReplRewriter = null;
	return compiled;
};

export const isJsRewriterReady = (): boolean => cachedWasmModule !== null && cachedRewriterModule !== null;

// Kick off background loading and WASM compilation without blocking boot.
export const prewarmJsRewriter = (): Promise<boolean> =>
	Promise.all([loadRewriterModule(), loadWasmModule()])
		.then(() => true)
		.catch(() => false);

export const createNodeRewriter = async (options?: RewriterOptions): Promise<StompRewriter> => {
	const [rewriterModule, wasmModule] = await Promise.all([loadRewriterModule(), loadWasmModule()]);
	return rewriterModule.createRewriterSync(wasmModule, buildNodeOptions(options));
};

export const createReplRewriter = async (options?: RewriterOptions): Promise<StompRewriter> => {
	const [rewriterModule, wasmModule] = await Promise.all([loadRewriterModule(), loadWasmModule()]);
	return rewriterModule.createRewriterSync(wasmModule, buildReplOptions(options));
};

const getDefaultNodeRewriterSync = (): StompRewriter | null => {
	if (!cachedRewriterModule || !cachedWasmModule) return null;
	defaultNodeRewriter ??= cachedRewriterModule.createRewriterSync(cachedWasmModule, buildNodeOptions());
	return defaultNodeRewriter;
};

const getDefaultReplRewriterSync = (): StompRewriter | null => {
	if (!cachedRewriterModule || !cachedWasmModule) return null;
	defaultReplRewriter ??= cachedRewriterModule.createRewriterSync(cachedWasmModule, buildReplOptions());
	return defaultReplRewriter;
};

export const rewriteGuestModule = async (
	code: string,
	options: GuestModuleRewriteOptions = {}
): Promise<RewriteResult> => {
	const existing = getDefaultNodeRewriterSync();
	const rewriter = existing ?? (defaultNodeRewriter = await createNodeRewriter());
	return rewriter.rewrite(code, {
		...options,
		sourceMap: options.sourceMap ?? 'inline',
	});
};

export const rewriteGuestModuleSync = (
	code: string,
	options: GuestModuleRewriteOptions = {}
): RewriteResult | null => {
	const rewriter = getDefaultNodeRewriterSync();
	if (!rewriter) return null;
	return rewriter.rewrite(code, {
		...options,
		sourceMap: options.sourceMap ?? 'inline',
	});
};

export const rewriteReplInputSync = (
	code: string,
	options: GuestModuleRewriteOptions = {}
): RewriteResult | null => {
	const rewriter = getDefaultReplRewriterSync();
	if (!rewriter) return null;
	const isModule = options.module ?? false;
	if (!isModule && !rewriter.parses(code, false)) return null;
	return rewriter.rewrite(code, {
		url: options.url ?? 'repl:///session',
		...options,
		module: isModule,
	});
};

export const createJsRewriterBridge = (): JsRewriterBridge => ({
	isReady: isJsRewriterReady,
	prewarm: prewarmJsRewriter,
	createNodeRewriter,
	createReplRewriter,
	rewriteGuestModule,
	rewriteGuestModuleSync,
	rewriteReplInputSync,
});

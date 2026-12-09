// Electron guest module rewriter backed by @sysce/stomp (vendored in scripts/stomp/).
import { assetUrl } from '../dom/types';

export const STOMP_REWRITER_MODULE_PATH = '/scripts/stomp/rewriter.mjs';
export const STOMP_REWRITER_WASM_PATH = '/scripts/stomp/core.wasm';
export const DEFAULT_SOURCE_ROOT = 'electron://app';
export const DEFAULT_API_NAME = '__electron_rt';

export type StompImportResolver = (
	specifier: string,
	context: { moduleType?: string; url?: string }
) => string | null | undefined;

export interface StompRewriterPasses {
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

export interface StompRewriterOptions {
	names?: {
		access?: string;
		client?: string;
		api?: string;
		globalProxy?: string;
		globalName?: string;
		temps?: [string, string, string];
	};
	routedGlobals?: string[];
	passes?: StompRewriterPasses;
	resolveImport?: StompImportResolver;
	resolveSourceMap?: (url: string) => string | null | undefined;
	memoryLimit?: number;
}

export interface StompRewriteOptions {
	module?: boolean;
	embedSource?: boolean;
	url?: string;
	preamble?: string;
	sourceMap?: 'external' | 'inline' | false;
	file?: string;
	sourceRoot?: string;
	sourceFile?: string;
	includeSourcesContent?: boolean;
	resolveImport?: StompImportResolver;
	resolveSourceMap?: (url: string) => string | null | undefined;
}

export interface StompRewriteResult {
	code: string;
	map?: Record<string, unknown>;
	marks: number;
	key: string;
}

export interface StompRewriterInstance {
	rewrite(code: string, options?: StompRewriteOptions): StompRewriteResult;
	parses(code: string, isModule?: boolean): boolean;
	dispose(): void;
}

export interface StompRewriterModule {
	createRewriter(
		wasmSource: string | URL | Response | BufferSource | WebAssembly.Module | Promise<unknown>,
		options?: StompRewriterOptions
	): Promise<StompRewriterInstance>;
	createRewriterSync(
		wasmSource: BufferSource | WebAssembly.Module,
		options?: StompRewriterOptions
	): StompRewriterInstance;
}

export interface RewriteElectronModuleOptions {
	filename: string;
	isModule?: boolean;
	wrappedCjs?: boolean;
	apiName?: string;
	resolveImport?: StompImportResolver;
	sourceRoot?: string;
	appendSourceUrl?: boolean;
}

let compiledWasmModule: WebAssembly.Module | null = null;
let createRewriterSyncFn: StompRewriterModule['createRewriterSync'] | null = null;
let prewarmPromise: Promise<boolean> | null = null;
const rewriterCache = new Map<string, StompRewriterInstance>();

function toVirtualFileUrl(filename: string): string {
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(filename)) return filename;
	const normalized = filename.replace(/\\/g, '/');
	const withLeadingSlash = normalized.startsWith('/') ? normalized : `/${normalized}`;
	return `file://${encodeURI(withLeadingSlash)}`;
}

async function compileWasmFromUrl(url: string): Promise<WebAssembly.Module> {
	const responsePromise = fetch(url);
	if (typeof WebAssembly.compileStreaming === 'function') {
		try {
			return await WebAssembly.compileStreaming(responsePromise);
		} catch {
			// Fall back to ArrayBuffer compilation when servers omit application/wasm MIME type.
			const fallbackRes = await fetch(url);
			if (!fallbackRes.ok) {
				throw new Error(`Failed to fetch ${url}: HTTP ${fallbackRes.status}`);
			}
			return WebAssembly.compile(await fallbackRes.arrayBuffer());
		}
	}
	const res = await responsePromise;
	if (!res.ok) {
		throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
	}
	return WebAssembly.compile(await res.arrayBuffer());
}

export function isElectronRewriterReady(): boolean {
	return compiledWasmModule !== null && createRewriterSyncFn !== null;
}

export function prewarmElectronRewriter(): Promise<boolean> {
	if (isElectronRewriterReady()) {
		return Promise.resolve(true);
	}
	if (prewarmPromise) {
		return prewarmPromise;
	}
	// Skip network prewarm in headless unit tests where fetch or browser location is unavailable.
	if (typeof WebAssembly !== 'object' || typeof fetch !== 'function' || typeof location === 'undefined') {
		return Promise.resolve(false);
	}

	const rewriterUrl = assetUrl(STOMP_REWRITER_MODULE_PATH);
	const wasmUrl = assetUrl(STOMP_REWRITER_WASM_PATH);

	prewarmPromise = (async () => {
		try {
			const [rewriterMod, wasmMod] = await Promise.all([
				import(/* @vite-ignore */ rewriterUrl) as Promise<StompRewriterModule>,
				compileWasmFromUrl(wasmUrl),
			]);
			if (typeof rewriterMod?.createRewriterSync !== 'function') {
				return false;
			}
			createRewriterSyncFn = rewriterMod.createRewriterSync;
			compiledWasmModule = wasmMod;
			return true;
		} catch (err) {
			console.warn('[electron/rewriter] Failed to prewarm Stomp WASM rewriter:', err);
			prewarmPromise = null;
			return false;
		}
	})();

	return prewarmPromise;
}

export function initElectronRewriterSync(
	rewriterMod: StompRewriterModule,
	wasmSource: BufferSource | WebAssembly.Module
): void {
	compiledWasmModule =
		wasmSource instanceof WebAssembly.Module ? wasmSource : new WebAssembly.Module(wasmSource);
	createRewriterSyncFn = rewriterMod.createRewriterSync;
	rewriterCache.clear();
	prewarmPromise = Promise.resolve(true);
}

export function resetElectronRewriter(): void {
	for (const instance of rewriterCache.values()) {
		instance.dispose();
	}
	rewriterCache.clear();
	compiledWasmModule = null;
	createRewriterSyncFn = null;
	prewarmPromise = null;
}

function getOrCreateRewriter(useCjsPass: boolean, isModule: boolean, apiName: string): StompRewriterInstance | null {
	if (!compiledWasmModule || !createRewriterSyncFn) {
		return null;
	}
	const key = `${useCjsPass ? 1 : 0}|${isModule ? 1 : 0}|${apiName}`;
	const existing = rewriterCache.get(key);
	if (existing) {
		return existing;
	}
	const instance = createRewriterSyncFn(compiledWasmModule, {
		names: { api: apiName },
		passes: {
			imports: isModule,
			bareImports: isModule,
			globals: false,
			eval: false,
			postMessage: false,
			memberAccess: false,
			functionMarks: false,
			stripDebugger: false,
			cjs: useCjsPass,
			importMeta: true,
			safeGlobals: false,
		},
	});
	rewriterCache.set(key, instance);
	return instance;
}

export function rewriteElectronModule(code: string, options: RewriteElectronModuleOptions): string {
	const appendSourceUrl = options.appendSourceUrl !== false;
	const sourceUrlSuffix = appendSourceUrl && options.filename ? `\n//# sourceURL=${options.filename}` : '';

	const isModule = Boolean(options.isModule);
	const wrappedCjs = options.wrappedCjs ?? !isModule;
	const useCjsPass = !wrappedCjs;
	const apiName = options.apiName || DEFAULT_API_NAME;
	const sourceRoot = options.sourceRoot ?? DEFAULT_SOURCE_ROOT;

	const rewriter = getOrCreateRewriter(useCjsPass, isModule, apiName);
	if (!rewriter) {
		return `${code}${sourceUrlSuffix}`;
	}

	try {
		const result = rewriter.rewrite(code, {
			module: isModule,
			url: toVirtualFileUrl(options.filename),
			sourceMap: 'inline',
			sourceFile: options.filename,
			sourceRoot,
			resolveImport: options.resolveImport,
		});
		return `${result.code}${sourceUrlSuffix}`;
	} catch (err) {
		console.warn(`[electron/rewriter] Rewrite fallback for '${options.filename}':`, err);
		return `${code}${sourceUrlSuffix}`;
	}
}

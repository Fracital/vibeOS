// Real Electron ASAR CommonJS main.js / preload.js loader for vibeOS.
import { assetUrl, type DesktopAPI } from '../dom/types';
import { parseAsar, type AsarArchive } from './asar';
import { BrowserWindow } from './browserWindow';
import { createNodeShims, type NodeShimRegistry } from './nodeShims';
import { createElectronRuntime, type ElectronAppRuntime } from './runtime';
import { wispFetch } from './wispNet';

export interface LaunchAsarAppOptions {
	appId: string;
	name: string;
	icon?: string;
	fallbackUrl?: string;
	width?: number;
	height?: number;
}

export interface AsarPackageManifest {
	name?: string;
	productName?: string;
	version?: string;
	main?: string;
}

export interface BootedAsarSession {
	manifest: AsarPackageManifest;
	asar: AsarArchive;
	runtime: ElectronAppRuntime;
	shims: NodeShimRegistry;
	mainExports: unknown;
	bootError: unknown | null;
}

function normalizePosix(p: string): string {
	const cleaned = p.replace(/\\/g, '/');
	const isAbs = cleaned.startsWith('/');
	const parts: string[] = [];
	for (const seg of cleaned.split('/')) {
		if (!seg || seg === '.') continue;
		if (seg === '..') parts.pop();
		else parts.push(seg);
	}
	return (isAbs ? '/' : '') + parts.join('/');
}

function dirnamePosix(p: string): string {
	const norm = normalizePosix(p);
	const idx = norm.lastIndexOf('/');
	if (idx === -1) return '.';
	if (idx === 0) return '/';
	return norm.slice(0, idx);
}

function resolveAsarEntry(asar: AsarArchive, baseDirRel: string, request: string, appPath: string): string | null {
	let candidate = request.replace(/\\/g, '/');
	if (candidate.startsWith(`${appPath}/`)) {
		candidate = candidate.slice(appPath.length + 1);
	} else if (candidate.startsWith('./') || candidate.startsWith('../') || candidate === '.' || candidate === '..') {
		candidate = baseDirRel ? `${baseDirRel}/${candidate}` : candidate;
	} else if (candidate.startsWith('/')) {
		candidate = candidate.slice(1);
	} else {
		return null;
	}

	const norm = normalizePosix(candidate).replace(/^\/+/, '');
	const probes = [norm, `${norm}.js`, `${norm}.cjs`, `${norm}.json`, `${norm}/index.js`, `${norm}/index.cjs`];
	for (const probe of probes) {
		if (asar.exists(probe) && asar.stat(probe).isFile()) {
			return probe;
		}
	}
	return null;
}

export function bootAsarBytes(
	api: DesktopAPI,
	bytes: Uint8Array,
	options: LaunchAsarAppOptions
): BootedAsarSession {
	return bootAsarArchive(api, parseAsar(bytes), options);
}

export function bootAsarArchive(
	api: DesktopAPI,
	asar: AsarArchive,
	options: LaunchAsarAppOptions
): BootedAsarSession {
	const manifest: AsarPackageManifest = asar.exists('package.json')
		? (JSON.parse(asar.readText('package.json')) as AsarPackageManifest)
		: {};

	const appPath = `/opt/${options.appId}/resources/app.asar`;
	const resolvedName = options.name || manifest.productName || manifest.name || options.appId;
	const resolvedVersion = manifest.version ?? '1.0.0';

	BrowserWindow.setDesktopAPI(api);
	const shims = createNodeShims({
		appId: options.appId,
		appPath,
		asar,
	});
	const runtime = createElectronRuntime(api, {
		appId: options.appId,
		name: resolvedName,
		version: resolvedVersion,
		appPath,
		icon: options.icon,
		asar,
		fs: shims.fs,
		deferReady: true,
	});

	const electronModule = {
		...runtime,
		default: runtime,
	};

	const moduleCache: Record<string, { exports: unknown; id: string; filename: string; loaded: boolean }> = {};

	const setImmediateShim = (cb: (...args: unknown[]) => void, ...args: unknown[]): number =>
		globalThis.setTimeout(() => cb(...args), 0) as unknown as number;
	const clearImmediateShim = (id: number): void => {
		globalThis.clearTimeout(id);
	};

	const sandboxFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const urlStr =
			typeof input === 'string'
				? input
				: input instanceof URL
					? input.href
					: input && typeof input === 'object' && 'url' in input
						? String(input.url)
						: '';

		if (urlStr.startsWith('file://')) {
			try {
				const filePath = decodeURIComponent(new URL(urlStr).pathname);
				const norm = filePath.replace(/\\/g, '/');
				const rel = norm.startsWith(`${appPath}/`) ? norm.slice(appPath.length + 1) : norm.replace(/^\/+/, '');
				if (rel && asar.exists(rel) && asar.stat(rel).isFile()) {
					const bytes = asar.readFile(rel);
					return new Response(new Uint8Array(bytes), { status: 200 });
				}
				if (shims.fs.existsSync(filePath)) {
					const data = shims.fs.readFileSync(filePath);
					const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
					return new Response(bytes, { status: 200 });
				}
			} catch {
				// Fall through to 404 response.
			}
			return new Response(null, { status: 404 });
		}

		const schemeMatch = urlStr.match(/^([a-z][a-z0-9+.-]*):\/\//i);
		if (schemeMatch) {
			const scheme = schemeMatch[1].toLowerCase();
			if (scheme !== 'http' && scheme !== 'https' && runtime.protocol.isProtocolHandled(scheme)) {
				const hit = await runtime._resolveProtocolUrl(urlStr);
				if (hit) {
					return new Response(new Uint8Array(hit.bytes), {
						status: 200,
						headers: { 'Content-Type': hit.mimeType },
					});
				}
				return new Response(null, { status: 404 });
			}
		}

		return wispFetch(input, init);
	};

	const loadModule = (relPath: string): unknown => {
		const normRel = normalizePosix(relPath).replace(/^\/+/, '');
		if (Object.prototype.hasOwnProperty.call(moduleCache, normRel)) {
			return moduleCache[normRel].exports;
		}

		const fullFilename = `${appPath}/${normRel}`;
		const fullDirname = dirnamePosix(fullFilename);
		const relDir = dirnamePosix(normRel);
		const modRecord = {
			id: fullFilename,
			filename: fullFilename,
			exports: {} as Record<string, unknown>,
			loaded: false,
		};
		moduleCache[normRel] = modRecord;

		if (normRel.endsWith('.json')) {
			modRecord.exports = JSON.parse(asar.readText(normRel)) as Record<string, unknown>;
			modRecord.loaded = true;
			return modRecord.exports;
		}

		const source = asar.readText(normRel);
		const localRequire = Object.assign(
			(request: string): unknown => {
				if (
					request === 'electron' ||
					request === 'electron/main' ||
					request === 'electron/common' ||
					request === 'electron/renderer'
				) {
					return electronModule;
				}
				const builtin = shims.resolveBuiltin(request);
				if (builtin !== undefined) {
					return builtin;
				}
				const resolvedRel = resolveAsarEntry(asar, relDir === '.' ? '' : relDir, request, appPath);
				if (resolvedRel) {
					return loadModule(resolvedRel);
				}
				// Graceful empty stub for optional/native modules not bundled in the ASAR.
				console.warn(`[electron/loader] Stubbing unresolved module '${request}' requested by '${normRel}'`);
				return {};
			},
			{
				resolve: (request: string): string => {
					const resolvedRel = resolveAsarEntry(asar, relDir === '.' ? '' : relDir, request, appPath);
					return resolvedRel ? `${appPath}/${resolvedRel}` : request;
				},
				cache: moduleCache,
			}
		);

		const wrapper = new Function(
			'exports',
			'require',
			'module',
			'__filename',
			'__dirname',
			'process',
			'Buffer',
			'global',
			'setImmediate',
			'clearImmediate',
			'fetch',
			`${source}\n//# sourceURL=${fullFilename}`
		);

		wrapper(
			modRecord.exports,
			localRequire,
			modRecord,
			fullFilename,
			fullDirname,
			shims.process,
			shims.Buffer,
			globalThis,
			setImmediateShim,
			clearImmediateShim,
			sandboxFetch
		);
		modRecord.loaded = true;
		return modRecord.exports;
	};

	const mainEntry = (manifest.main ?? 'index.js').replace(/^\.\//, '');
	let mainExports: unknown = undefined;
	let bootError: unknown | null = null;

	try {
		console.info(
			`[electron/loader] Booting ${resolvedName} v${resolvedVersion} (${mainEntry}) from ${appPath}`
		);
		mainExports = loadModule(mainEntry);
		runtime._triggerReady();
	} catch (err) {
		bootError = err;
		console.warn(`[electron/loader] Upstream main.js exited early for ${resolvedName}:`, err);
	}

	return {
		manifest,
		asar,
		runtime,
		shims,
		mainExports,
		bootError,
	};
}

const ASAR_CACHE_NAME = 'vibeos-electron-asar-v1';
const asarMemoryCache = new Map<string, AsarArchive>();

async function loadCachedAsar(resolvedUrl: string): Promise<AsarArchive> {
	const memHit = asarMemoryCache.get(resolvedUrl);
	if (memHit) {
		return memHit;
	}

	if (typeof caches !== 'undefined') {
		try {
			const cache = await caches.open(ASAR_CACHE_NAME);
			const cached = await cache.match(resolvedUrl);
			if (cached && cached.ok) {
				const bytes = new Uint8Array(await cached.arrayBuffer());
				const archive = parseAsar(bytes);
				asarMemoryCache.set(resolvedUrl, archive);
				return archive;
			}
		} catch {
			// CacheStorage may be unavailable in opaque origins or restricted contexts.
		}
	}

	const response = await fetch(resolvedUrl);
	if (!response.ok) {
		throw new Error(`Failed to fetch ASAR archive '${resolvedUrl}': HTTP ${response.status}`);
	}
	if (typeof caches !== 'undefined') {
		try {
			const cache = await caches.open(ASAR_CACHE_NAME);
			await cache.put(resolvedUrl, response.clone());
		} catch {
			// Ignore CacheStorage quota or security errors.
		}
	}
	const bytes = new Uint8Array(await response.arrayBuffer());
	const archive = parseAsar(bytes);
	asarMemoryCache.set(resolvedUrl, archive);
	return archive;
}

export async function launchAsarApp(
	api: DesktopAPI,
	asarUrl: string,
	options: LaunchAsarAppOptions
): Promise<void> {
	const resolvedUrl = asarUrl.startsWith('/') ? assetUrl(asarUrl) : asarUrl;
	let booted: BootedAsarSession | null = null;

	try {
		const archive = await loadCachedAsar(resolvedUrl);
		booted = bootAsarArchive(api, archive, options);
	} catch (err) {
		console.warn(`[electron/loader] Failed to load ASAR '${resolvedUrl}':`, err);
	}

	// Give async app.whenReady() callbacks a brief window to create a main BrowserWindow.
	if (booted && booted.runtime._ownedWindows.size === 0) {
		await new Promise<void>((resolve) => {
			globalThis.setTimeout(resolve, 450);
		});
	}

	const hasOpenWindow = Boolean(booted && booted.runtime._ownedWindows.size > 0);
	if (!hasOpenWindow && options.fallbackUrl) {
		console.info(
			`[electron/loader] Opening fallback BrowserWindow for ${options.name} -> ${options.fallbackUrl}`
		);
		const runtime =
			booted?.runtime ??
			createElectronRuntime(api, {
				appId: options.appId,
				name: options.name,
				icon: options.icon,
			});
		const win = new runtime.BrowserWindow({
			title: options.name,
			appId: options.appId,
			icon: options.icon,
			width: options.width ?? 1080,
			height: options.height ?? 720,
			backgroundColor: '#313338',
		});
		await win.loadURL(options.fallbackUrl);
	}
}

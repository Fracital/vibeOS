// Isolated WASM application loader. Executable app JavaScript only runs in a
// sandboxed, opaque-origin frame, never in the vibeOS window manager context.
import type { AppEntry, DesktopAPI, DesktopWindow } from './types';
import { assetUrl, iconUrl } from './types';
import { installUserApplication, removeUserApplication, vibeosDesktopId, vibeosDesktopText } from './appRegistry';
import './wasmApps.css';

export type WasmRuntime = 'module' | 'emscripten' | 'wasm';

export interface WasmAppManifest {
	version: 1;
	id: string;
	title: string;
	description: string;
	runtime: WasmRuntime;
	js?: string;
	wasm?: string;
	assets?: Array<{ name: string; path: string; type?: string }>;
	icon?: string;
	width: number;
	height: number;
}

export interface InstalledWasmApp {
	id: string;
	title: string;
	description: string;
	manifestUrl: string;
	icon: string;
	installedAt: number;
}

interface WasmAsset {
	name: string;
	type: string;
	bytes: ArrayBuffer;
}

interface LoadedWasmPackage {
	manifest: WasmAppManifest;
	url: string;
	icon: string;
	js?: ArrayBuffer;
	wasm?: ArrayBuffer;
	assets: WasmAsset[];
	modules: WasmAsset[];
}

const storageKey = 'vibeos.wasm.apps.v1';
const maxManifestSize = 64 * 1024;
const maxFileSize = 24 * 1024 * 1024;
const maxPackageSize = 48 * 1024 * 1024;
const maxAssets = 12;
const maxModules = 24;
const maxModuleSourceSize = 1024 * 1024;
// (functions: an embedding host names its files only once it boots the desktop, assetUrl)
const runtimeUrl = (): string => assetUrl('/wasm-apps/runtime.html');
const fallbackIcon = (): string => assetUrl('/tango/mimetypes/24/gnome-package.png');

export const builtinWasmApps = [
	{ title: 'WASM Counter', manifestUrl: '/wasm-apps/counter/manifest.json' },
	{ title: 'Emscripten Console', manifestUrl: '/wasm-apps/hello/manifest.json' },
] as const;

const safeText = (input: unknown, limit = 160): string =>
	typeof input === 'string' && input.length <= limit && !/[\u0000-\u001f\u007f]/.test(input) ? input.trim() : '';

const resolveManifestUrl = (input: string): URL => {
	const url = new URL(input.startsWith('/') && !input.startsWith('//') ? assetUrl(input) : input, location.href);
	if (
		!['http:', 'https:'].includes(url.protocol) ||
		url.username ||
		url.password ||
		url.hash ||
		url.href.length > 2048
	)
		throw new Error('WASM app manifest needs a valid HTTP or HTTPS URL');
	if (location.protocol === 'https:' && url.protocol !== 'https:')
		throw new Error('WASM app manifest must use HTTPS');
	return url;
};

const resolvePackageFile = (path: string, manifestUrl: URL): URL => {
	if (
		!path ||
		path.length > 256 ||
		/[\u0000-\u001f\u007f\\?#]/.test(path) ||
		path.startsWith('/') ||
		/^[a-z][\w+.-]*:/i.test(path)
	)
		throw new Error('Invalid WASM package file path');
	const result = new URL(path, manifestUrl);
	const directory = manifestUrl.pathname.slice(0, manifestUrl.pathname.lastIndexOf('/') + 1);
	if (
		result.origin !== manifestUrl.origin ||
		!result.pathname.startsWith(directory) ||
		!result.pathname.startsWith('/')
	)
		throw new Error('WASM package files must stay inside their manifest directory');
	return result;
};

const fetchLimited = async (url: URL, max: number, signal?: AbortSignal): Promise<ArrayBuffer> => {
	const response = await fetch(url, {
		mode: 'cors',
		credentials: 'omit',
		redirect: 'error',
		signal,
	});
	if (!response.ok) throw new Error('WASM package HTTP ' + response.status + ': ' + url.href);
	if (Number(response.headers.get('content-length') || 0) > max)
		throw new Error('WASM package file exceeds its size limit');
	const reader = response.body?.getReader();
	if (!reader) {
		const bytes = await response.arrayBuffer();
		if (bytes.byteLength > max) throw new Error('WASM package file exceeds its size limit');
		return bytes;
	}
	let total = 0;
	const chunks: Uint8Array[] = [];
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > max) throw new Error('WASM package file exceeds its size limit');
			chunks.push(value);
		}
	} catch (error) {
		await reader.cancel().catch(() => {});
		throw error;
	}
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes.buffer;
};

const validatedManifest = (input: unknown, manifestUrl: URL): WasmAppManifest => {
	if (!input || typeof input !== 'object' || Array.isArray(input))
		throw new TypeError('Invalid WASM manifest document');
	const entry = input as Record<string, unknown>;
	const id = safeText(entry.id, 48);
	const title = safeText(entry.title, 100);
	const description = safeText(entry.description ?? '', 300);
	const runtime = entry.runtime;
	if (
		entry.version !== 1 ||
		!/^[a-z][a-z\d_-]{1,47}$/.test(id) ||
		!title ||
		!['module', 'emscripten', 'wasm'].includes(String(runtime))
	)
		throw new TypeError('Unsupported WASM manifest version, id, title or runtime');
	if (runtime === 'emscripten' && (!entry.js || !entry.wasm))
		throw new TypeError('Emscripten apps require both .mjs and .wasm files');
	if (runtime === 'module' && !entry.js) throw new TypeError('Module apps need JavaScript');
	if (runtime === 'wasm' && !entry.wasm) throw new TypeError('WASM apps need a .wasm binary');
	const js = typeof entry.js === 'string' ? entry.js : undefined;
	const wasm = typeof entry.wasm === 'string' ? entry.wasm : undefined;
	if (js) {
		if (!/\.m?js$/i.test(js)) throw new TypeError('WASM JavaScript entry must be .js or .mjs');
		resolvePackageFile(js, manifestUrl);
	}
	if (wasm) {
		if (!/\.wasm$/i.test(wasm)) throw new TypeError('WASM binary must end in .wasm');
		resolvePackageFile(wasm, manifestUrl);
	}
	if (entry.assets !== undefined && (!Array.isArray(entry.assets) || entry.assets.length > maxAssets))
		throw new TypeError('Too many WASM app assets');
	const assets: NonNullable<WasmAppManifest['assets']> = [];
	for (const candidate of (entry.assets ?? []) as unknown[]) {
		if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate))
			throw new TypeError('Invalid WASM app asset');
		const asset = candidate as Record<string, unknown>;
		const name = safeText(asset.name, 100);
		if (
				!/^[a-z\d][\w./-]{0,99}$/i.test(name) ||
				name.split('/').some((part) => !part || part === '.' || part === '..') ||
			assets.some((other) => other.name === name) ||
			typeof asset.path !== 'string'
		)
			throw new TypeError('Invalid or duplicate WASM app asset');
		resolvePackageFile(asset.path, manifestUrl);
		const type = safeText(asset.type ?? 'application/octet-stream', 100);
		if (!type || !/^[a-z\d!#$&^_.+-]+\/[a-z\d!#$&^_.+-]+$/i.test(type))
			throw new TypeError('Invalid WASM app asset content type');
		assets.push({ name, path: asset.path, type });
	}
	const width =
		typeof entry.width === 'number' && Number.isFinite(entry.width)
			? Math.round(Math.min(1600, Math.max(360, entry.width)))
			: 690;
	const height =
		typeof entry.height === 'number' && Number.isFinite(entry.height)
			? Math.round(Math.min(1100, Math.max(260, entry.height)))
			: 510;
	let icon: string | undefined;
	if (typeof entry.icon === 'string') {
		if (entry.icon.startsWith('/tango/') && /^\/tango\/[\w./-]+\.png$/.test(entry.icon)) icon = assetUrl(entry.icon);
		else icon = resolvePackageFile(entry.icon, manifestUrl).href;
	}
	return {
		version: 1,
		id,
		title,
		description,
		runtime: runtime as WasmRuntime,
		...(js ? { js } : {}),
		...(wasm ? { wasm } : {}),
		...(assets.length ? { assets } : {}),
		...(icon ? { icon } : {}),
		width,
		height,
	};
};

export const loadWasmManifest = async (
	input: string,
	signal?: AbortSignal
): Promise<{
	manifest: WasmAppManifest;
	url: string;
	icon: string;
}> => {
	const url = resolveManifestUrl(input);
	const bytes = await fetchLimited(url, maxManifestSize, signal);
	const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	const manifest = validatedManifest(JSON.parse(decoded) as unknown, url);
	return { manifest, url: url.href, icon: manifest.icon ?? fallbackIcon() };
};

const loadWasmPackage = async (input: string, signal?: AbortSignal): Promise<LoadedWasmPackage> => {
	const metadata = await loadWasmManifest(input, signal);
	const base = new URL(metadata.url);
	const manifest = metadata.manifest;
	let remaining = maxPackageSize;
	const fetchFile = async (url: URL): Promise<ArrayBuffer> => {
		if (remaining <= 0) throw new Error('WASM application package exceeds 48 MiB');
		const bytes = await fetchLimited(url, Math.min(maxFileSize, remaining), signal);
		remaining -= bytes.byteLength;
		return bytes;
	};
	const js = manifest.js ? await fetchFile(resolvePackageFile(manifest.js, base)) : undefined;
	const wasm = manifest.wasm ? await fetchFile(resolvePackageFile(manifest.wasm, base)) : undefined;
	const assets: WasmAsset[] = [];
	for (const asset of manifest.assets ?? []) {
		assets.push({ name: asset.name, type: asset.type ?? 'application/octet-stream', bytes: await fetchFile(resolvePackageFile(asset.path, base)) });
	}
	const modules: WasmAsset[] = [];
	if (manifest.js) {
		const sources = new Map<string, ArrayBuffer>([[resolvePackageFile(manifest.js, base).href, js!]]);
		const visited = new Set<string>();
		const collectModules = async (url: URL): Promise<void> => {
			if (visited.has(url.href)) return;
			visited.add(url.href);
			if (visited.size > maxModules) throw new Error('WASM app imports too many JavaScript modules');
			const bytes = sources.get(url.href)!;
			if (bytes.byteLength > maxModuleSourceSize)
				throw new Error('WASM JavaScript module exceeds 1 MiB source limit');
			const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
			const matches = [...source.matchAll(/(?:\b(?:import|export)\s+(?:[^'";]*?\s+from\s*)?|\bimport\s*\(\s*)['"](\.{1,2}\/[^'"\s]+)['"]/g)];
			for (const match of matches) {
				const specifier = match[1];
				if (!specifier) continue;
				const target = new URL(specifier, url);
				if (!/\.m?js$/i.test(target.pathname) || target.search || target.hash)
					throw new TypeError('JavaScript module imports must name .js or .mjs package files');
				if (target.origin !== base.origin || !target.pathname.startsWith(base.pathname.slice(0, base.pathname.lastIndexOf('/') + 1)))
					throw new Error('JavaScript module import escapes the WASM package');
				if (!sources.has(target.href)) sources.set(target.href, await fetchFile(target));
				await collectModules(target);
			}
		};
		await collectModules(resolvePackageFile(manifest.js, base));
		for (const [url, bytes] of sources)
			modules.push({ name: url, type: 'text/javascript', bytes });
	}
	return {
		...metadata,
		js,
		wasm,
		assets,
		modules,
	};
};

const dispatchChange = (): void => {
	window.dispatchEvent(new Event('vibeos:apps-changed'));
};

export const installedWasmApps = (): InstalledWasmApp[] => {
	try {
		const data: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
		if (!Array.isArray(data)) return [];
		return data.slice(0, 32).flatMap((candidate) => {
			if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return [];
			const item = candidate as Record<string, unknown>;
			if (
				typeof item.manifestUrl !== 'string' ||
				!safeText(item.title, 100) ||
				!/^[a-z][a-z\d_-]{1,47}$/.test(String(item.id))
			)
				return [];
			try {
				const url = resolveManifestUrl(item.manifestUrl);
				const installedAt =
					typeof item.installedAt === 'number' && Number.isFinite(item.installedAt) ? item.installedAt : 0;
				return [
					{
						id: String(item.id),
						title: String(item.title),
						description: safeText(item.description, 300),
						manifestUrl: url.href,
						icon:
							typeof item.icon === 'string' &&
							(/^\/tango\/[\w./-]+\.png$/.test(item.icon) || item.icon.startsWith(url.origin + '/'))
								? item.icon
								: fallbackIcon(),
						installedAt,
					},
				];
			} catch {
				return [];
			}
		});
	} catch {
		return [];
	}
};

// the application id and desktop file of a WASM application in the user's
// applications folder (src/dom/appRegistry.ts)
export const wasmAppId = (id: string): string => 'wasm-' + id;
export const wasmDesktopFile = (app: InstalledWasmApp): { name: string; text: string } => ({
	name: vibeosDesktopId(wasmAppId(app.id)),
	text: vibeosDesktopText({
		id: wasmAppId(app.id),
		name: app.title,
		comment: app.description || undefined,
		icon: app.icon,
		categories: ['X-vibeOS-WebAssembly'],
	}),
});

export const installWasmApp = async (input: string): Promise<InstalledWasmApp> => {
	const metadata = await loadWasmManifest(input, AbortSignal.timeout(15000));
	const installed: InstalledWasmApp = {
		id: metadata.manifest.id,
		title: metadata.manifest.title,
		description: metadata.manifest.description,
		manifestUrl: metadata.url,
		icon: metadata.icon,
		installedAt: Date.now(),
	};
	const prior = installedWasmApps().filter((entry) => entry.id !== installed.id);
	prior.push(installed);
	if (prior.length > 32) throw new Error('Maximum 32 installed WASM applications');
	try {
		localStorage.setItem(storageKey, JSON.stringify(prior));
	} catch (error) {
		const isQuota =
			error instanceof DOMException &&
			(error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED');
		if (isQuota) {
			console.warn('vibeOS: storage quota exceeded while persisting WASM app registration; continuing in-memory', error);
		} else {
			console.warn('vibeOS: cannot persist WASM application registration; continuing in-memory', error);
		}
	}
	const file = wasmDesktopFile(installed);
	void installUserApplication(file.name, file.text).catch((error: unknown) => console.warn('vibeOS: could not write ' + file.name, error));
	dispatchChange();
	return installed;
};

export const uninstallWasmApp = (id: string): void => {
	const name = vibeosDesktopId(wasmAppId(id));
	void removeUserApplication(name).catch((error: unknown) => console.warn('vibeOS: could not remove ' + name, error));
	try {
		localStorage.setItem(storageKey, JSON.stringify(installedWasmApps().filter((item) => item.id !== id)));
		dispatchChange();
	} catch {
		/* storage unavailable */
	}
};

const node = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
	const item = document.createElement(tag);
	if (className) item.className = className;
	if (text) item.textContent = text;
	return item;
};

const runPackage = async (win: DesktopWindow, input: string, signal: AbortSignal): Promise<() => void> => {
	const packageData = await loadWasmPackage(input, signal);
	if (signal.aborted) return () => {};
	win.setTitle(packageData.manifest.title);
	win.setIcon(packageData.icon);
	const frame = node('iframe', 'vo-wasm-frame');
	frame.title = packageData.manifest.title + ' WASM sandbox';
	frame.referrerPolicy = 'no-referrer';
	frame.setAttribute('sandbox', 'allow-scripts');
	frame.src = runtimeUrl();
	const indicator = node('div', 'vo-wasm-runtime-status', 'Loading isolated WebAssembly runtime...');
	win.content.replaceChildren(frame, indicator);
	const channel = new MessageChannel();
	let disposed = false;
	const teardown = (): void => {
		if (disposed) return;
		disposed = true;
		try {
			channel.port1.postMessage({ type: 'vibeos:wasm:stop' });
		} catch {
			/* frame gone */
		}
		channel.port1.close();
		frame.remove();
	};
	channel.port1.onmessage = (event) => {
		if (disposed) return;
		const message = event.data as { type?: unknown; message?: unknown; title?: unknown };
		if (!message || typeof message.type !== 'string') return;
		if (message.type === 'vibeos:wasm:loaded') {
			frame.dataset.wasmLoaded = 'true';
			indicator.remove();
		} else if (message.type === 'vibeos:wasm:status' && typeof message.message === 'string') {
			frame.dataset.wasmStatus = message.message.slice(0, 300);
			indicator.textContent = message.message.slice(0, 300);
		} else if (message.type === 'vibeos:wasm:error') {
			frame.dataset.wasmError = String(message.message ?? 'Unknown error').slice(0, 300);
			indicator.textContent = 'WASM app error: ' + String(message.message ?? 'Unknown error').slice(0, 300);
		} else if (message.type === 'vibeos:wasm:log' && typeof message.message === 'string')
			frame.dataset.wasmLog = (frame.dataset.wasmLog ?? '').slice(-1800) + message.message.slice(0, 1000) + '\n';
		else if (message.type === 'vibeos:wasm:title' && typeof message.title === 'string')
			win.setTitle(message.title.slice(0, 100));
	};
	frame.addEventListener(
		'load',
		() => {
			if (disposed || signal.aborted) return;
			const transfer = [channel.port2] as Transferable[];
			if (packageData.js) transfer.push(packageData.js);
			if (packageData.wasm) transfer.push(packageData.wasm);
			for (const asset of packageData.assets) transfer.push(asset.bytes);
			for (const module of packageData.modules) {
				if (module.bytes !== packageData.js) transfer.push(module.bytes);
			}
			frame.contentWindow?.postMessage(
				{
					type: 'vibeos:wasm:boot',
					manifest: packageData.manifest,
						manifestUrl: packageData.url,
					js: packageData.js,
					wasm: packageData.wasm,
					assets: packageData.assets,
						modules: packageData.modules,
				},
				'*',
				transfer
			);
		},
		{ once: true }
	);
	return teardown;
};

export const openWasmApp = (api: DesktopAPI, manifestUrl: string): DesktopWindow => {
	const cancel = new AbortController();
	let teardown = () => {};
	return api.openWindow({
		title: 'Loading WASM application',
		appId: 'wasm:' + manifestUrl.replace(/[^a-z\d]+/gi, '-').slice(-50),
		icon: fallbackIcon(),
		width: 700,
		height: 535,
		minWidth: 370,
		minHeight: 260,
		position: 'center',
		render(win) {
			win.content.classList.add('vo-wasm-window');
			win.content.append(node('div', 'vo-wasm-runtime-status', 'Fetching WASM application package...'));
			void runPackage(win, manifestUrl, cancel.signal)
				.then((cleanup) => {
					if (cancel.signal.aborted) cleanup();
					else teardown = cleanup;
				})
				.catch((error) => {
					if (cancel.signal.aborted) return;
					win.content.replaceChildren(
						node('div', 'vo-wasm-error', error instanceof Error ? error.message : String(error))
					);
				});
			return () => {
				cancel.abort();
				teardown();
			};
		},
	});
};

export const openWasmAppManager = (api: DesktopAPI): DesktopWindow =>
	api.openWindow({
		title: 'WebAssembly Applications',
		appId: 'wasm-manager',
		icon: fallbackIcon(),
		width: 720,
		height: 535,
		minWidth: 400,
		minHeight: 310,
		position: 'center',
		render(win) {
			const root = node('div', 'vo-wasm-manager vo-app-root');
			const title = node('h2', '', 'WebAssembly Applications');
			const introduction = node(
				'p',
				'vo-wasm-catalog-note',
				'Run standalone WebAssembly, paired JS + WASM modules, and Emscripten ES modules in vibeOS windows. Every package gets a separate opaque-origin sandbox.'
			);
			const warning = node(
				'p',
				'vo-wasm-catalog-warning',
				'Only install packages you trust. Package code can consume CPU and memory. Browser sandboxes block direct access to the parent desktop, but they do not make arbitrary code safe.'
			);
			const form = node('form', 'vo-wasm-install-form');
			const label = node('label', '', 'Manifest URL');
			const address = node('input', 'vo-app-input');
			address.type = 'url';
			address.required = true;
			address.placeholder = 'https://example.com/app/manifest.json';
			address.autocomplete = 'off';
			label.append(address);
			const install = node('button', 'vo-app-button', 'Install');
			install.type = 'submit';
			const status = node('p', 'vo-wasm-manager-status');
			status.setAttribute('role', 'status');
			form.append(label, install);
			const list = node('div', 'vo-wasm-manager-list');
			const listTitle = node('h3', '', 'Available applications');
			const draw = (): void => {
				list.replaceChildren();
				const registrations = installedWasmApps();
				const builtins = builtinWasmApps.map((item) => ({
					id: item.manifestUrl,
					title: item.title,
					description: 'Bundled WebAssembly example',
					icon: fallbackIcon(),
					manifestUrl: item.manifestUrl,
					builtin: true,
					registrationId: registrations.find(
						(installed) => installed.manifestUrl === resolveManifestUrl(item.manifestUrl).href
					)?.id,
				}));
				const installed = registrations
					.filter(
						(item) =>
							!builtins.some(
								(other) => resolveManifestUrl(other.manifestUrl).href === item.manifestUrl
							)
					)
					.map((item) => ({
						...item,
						builtin: false,
						registrationId: item.id,
					}));
				for (const item of [...builtins, ...installed]) {
					const card = node('article', 'vo-wasm-manager-entry');
					card.dataset.appId = item.id;
					const image = node('img');
					image.src = item.icon;
					image.alt = '';
					const details = node('div', 'vo-wasm-manager-info');
					details.append(
						node('strong', '', item.title),
						node('small', '', item.builtin ? 'Bundled' : 'Installed manifest'),
						node('p', '', item.description)
					);
					const actions = node('div', 'vo-wasm-manager-actions');
					const open = node('button', 'vo-app-button', 'Open');
					open.type = 'button';
					open.addEventListener('click', () => openWasmApp(api, item.manifestUrl));
					actions.append(open);
					if (item.registrationId) {
						const uninstall = node('button', 'vo-wasm-remove', 'Uninstall');
						uninstall.type = 'button';
						uninstall.addEventListener('click', () => {
							uninstallWasmApp(item.registrationId!);
							draw();
						});
						actions.append(uninstall);
					}
					card.append(image, details, actions);
					list.append(card);
				}
			};
			form.addEventListener('submit', async (event) => {
				event.preventDefault();
				install.disabled = true;
				status.textContent = 'Inspecting WebAssembly manifest...';
				try {
					const result = await installWasmApp(address.value);
					status.textContent = 'Installed ' + result.title;
					address.value = '';
					draw();
				} catch (error) {
					status.textContent =
						'Cannot install WASM app: ' + (error instanceof Error ? error.message : String(error));
				} finally {
					install.disabled = false;
				}
			});
			window.addEventListener('vibeos:apps-changed', draw);
			root.append(title, introduction, warning, form, status, listTitle, list);
			win.content.append(root);
			draw();
			return () => window.removeEventListener('vibeos:apps-changed', draw);
		},
	});

export const wasmAppMenuEntries = (api: DesktopAPI): AppEntry[] => [
	...builtinWasmApps.map((item) => ({
		label: item.title,
		icon: fallbackIcon(),
		action: () => openWasmApp(api, item.manifestUrl),
	})),
	...installedWasmApps().map((item) => ({
		label: item.title,
		icon: item.icon,
		action: () => openWasmApp(api, item.manifestUrl),
	})),
];

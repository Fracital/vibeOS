import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');

// In-memory VFS & WASM mock state shared with the module hook below.
const mockFs = new Map();
const mockStorage = new Map();
const mockWasmState = {
	settings: {
		mode: 'offline',
		username: 'Player',
		account: null,
		ramMb: 2048,
		gameDir: '/home/user/.minecraft',
		selectedVersion: '1.12.2',
		showSnapshots: false,
	},
	accounts: [],
	installed: ['1.12.2'],
	serversDat: new Map(),
	manifest: [
		{ id: '1.12.2', type: 'release', url: 'https://example.test/1.12.2.json', sha1: 'aaa', releaseTime: '2017-09-18T00:00:00Z' },
		{ id: '1.20.4', type: 'release', url: 'https://example.test/1.20.4.json', sha1: 'bbb', releaseTime: '2023-12-07T00:00:00Z' },
		{ id: '24w14a', type: 'snapshot', url: 'https://example.test/24w14a.json', sha1: 'ccc', releaseTime: '2024-04-03T00:00:00Z' },
	],
	installCalls: [],
	signOutCalls: [],
	signInAccount: { uuid: 'uuid-ms-1', name: 'DarcyMC' },
};

globalThis.__mcProbeMock = { mockFs, mockStorage, mockWasmState };

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.')) {
			const parentDir = context.parentURL ? dirname(fileURLToPath(context.parentURL)) : process.cwd();
			if (specifier.endsWith('.js')) {
				const tsPath = resolve(parentDir, specifier.slice(0, -3) + '.ts');
				if (existsSync(tsPath)) {
					return next(specifier.slice(0, -3) + '.ts', context);
				}
			}
			if (!/\.[a-z]+$/i.test(specifier)) {
				const tsPath = resolve(parentDir, specifier + '.ts');
				if (existsSync(tsPath)) {
					return next(specifier + '.ts', context);
				}
				const indexTsPath = resolve(parentDir, specifier, 'index.ts');
				if (existsSync(indexTsPath)) {
					return next(specifier + '/index.ts', context);
				}
			}
		}
		return next(specifier, context);
	},
	load(url, context, next) {
		const clean = url.split('?')[0];
		if (clean.endsWith('.css')) {
			return { format: 'module', shortCircuit: true, source: 'export default "";' };
		}
		if (clean.endsWith('/dom/mcLauncherWasm/vibe_mc_launcher.js')) {
			return {
				format: 'module',
				shortCircuit: true,
				source: `
const st = () => globalThis.__mcProbeMock.mockWasmState;
export default async function init() { return {}; }
export function loadSettings(host) {
	const raw = host.storageGet('settings');
	return raw ?? JSON.stringify(st().settings);
}
export function saveSettings(host, json) {
	const parsed = JSON.parse(json);
	st().settings = { ...st().settings, ...parsed };
	host.storageSet('settings', JSON.stringify(st().settings));
	return JSON.stringify(st().settings);
}
export function validateUsername(name) {
	if (!/^[A-Za-z0-9_]{3,16}$/.test(name)) throw new Error('Username must be 3-16 letters, numbers, or _');
}
export function offlineUuid(name) {
	return 'offline-' + name.toLowerCase();
}
export function parseAddress(ip) {
	const trimmed = String(ip || '').trim();
	if (!trimmed || /\\s/.test(trimmed)) throw new Error('Invalid server address');
	const [host, portStr] = trimmed.split(':');
	const port = portStr ? Number(portStr) : null;
	if (portStr && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('Invalid port');
	return JSON.stringify({ host, port });
}
export function readServersDat(bytes) {
	return new TextDecoder().decode(bytes);
}
export function writeServersDat(json) {
	return new TextEncoder().encode(json);
}
export async function installedVersions(_host, _gameDir) {
	return JSON.stringify(st().installed);
}
export async function versionManifest(_host) {
	return JSON.stringify({ versions: st().manifest });
}
export async function installVersion(host, versionJson, gameDir) {
	const v = JSON.parse(versionJson);
	st().installCalls.push({ id: v.id, gameDir });
	host.progress('Downloading ' + v.id, 1, 2);
	if (!st().installed.includes(v.id)) st().installed.push(v.id);
	host.progress('Finished ' + v.id, 2, 2);
	return JSON.stringify({ files: 4, bytes: 2 * 1048576, skipped: 1 });
}
export function skinFromJar(_jar, slim) {
	return new Uint8Array([0x89, 0x50, 0x4e, 0x47, slim ? 2 : 1]);
}
export function headFromSkin(bytes) {
	if (!(bytes instanceof Uint8Array) || bytes.length < 4 || bytes[0] !== 0x89 || bytes[1] !== 0x50) {
		throw new Error('not a PNG');
	}
	return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d]);
}
export async function playerSkin(_host, _uuid) {
	return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x09]);
}
export function msAccounts(_host) {
	return JSON.stringify({ accounts: st().accounts });
}
export async function msDeviceCode(_host) {
	return JSON.stringify({ user_code: 'ABCD-1234', verification_uri: 'https://microsoft.com/link' });
}
export async function msWaitForSignIn(host, _codeJson) {
	if (host.isCancelled()) throw new Error('Cancelled');
	return JSON.stringify({ access_token: 'tok-1' });
}
export async function msAddAccount(_host, _tokens) {
	const acc = st().signInAccount;
	if (!st().accounts.some((a) => a.uuid === acc.uuid)) st().accounts.push(acc);
	return JSON.stringify(acc);
}
export async function msPrepareLaunch(_host, uuid) {
	const acc = st().accounts.find((a) => a.uuid === uuid) ?? { uuid, name: 'OnlineUser' };
	return JSON.stringify({ name: acc.name, uuid: acc.uuid, access_token: 'msa-token' });
}
export function msSignOut(_host, uuid) {
	st().signOutCalls.push(uuid);
	st().accounts = st().accounts.filter((a) => a.uuid !== uuid);
}
`,
			};
		}
		if (clean.endsWith('/dom/fsPromises.ts')) {
			return {
				format: 'module',
				shortCircuit: true,
				source: `
const fsMap = () => globalThis.__mcProbeMock.mockFs;
export async function readFile(path) {
	if (!fsMap().has(path)) throw new Error('ENOENT: ' + path);
	return fsMap().get(path);
}
export async function writeFile(path, bytes) {
	fsMap().set(path, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
}
export async function mkdir(_path, _opts) {}
export async function readdir(dir) {
	const prefix = dir.endsWith('/') ? dir : dir + '/';
	const out = new Set();
	for (const key of fsMap().keys()) {
		if (key.startsWith(prefix)) {
			const rest = key.slice(prefix.length);
			if (rest && !rest.includes('/')) out.add(rest);
		}
	}
	return [...out];
}
`,
			};
		}
		if (clean.endsWith('/dom/mcAssets.ts')) {
			return {
				format: 'module',
				shortCircuit: true,
				source: `
export async function loadMinecraftAssets() { return null; }
export async function fetchMinecraftObject() { return new Uint8Array(); }
`,
			};
		}
		if (clean.endsWith('/dom/javaAudioOutput.ts')) {
			return {
				format: 'module',
				shortCircuit: true,
				source: `
export const JavaAudioOutput = { create: () => ({ sampleRate: 44100, resume() {}, push() {}, close() {} }) };
`,
			};
		}
		return next(url, context);
	},
});

// Minimal interactive DOM shim for probing mcLauncher.ts, javaRunner.ts, and loader.ts.
class MockClassList {
	constructor(el) {
		this._el = el;
		this._set = new Set();
	}
	add(...names) {
		for (const n of names) if (n) this._set.add(n);
		this._el._syncClass();
	}
	remove(...names) {
		for (const n of names) this._set.delete(n);
		this._el._syncClass();
	}
	toggle(name, force) {
		if (force === undefined) {
			if (this._set.has(name)) this._set.delete(name);
			else this._set.add(name);
		} else if (force) {
			this._set.add(name);
		} else {
			this._set.delete(name);
		}
		this._el._syncClass();
		return this._set.has(name);
	}
	contains(name) {
		return this._set.has(name);
	}
}

class MockElement {
	constructor(tagName) {
		this.tagName = tagName.toUpperCase();
		this.children = [];
		this.parentNode = null;
		this.style = {};
		this.dataset = {};
		this.attributes = new Map();
		this.listeners = new Map();
		this.classList = new MockClassList(this);
		this._textContent = '';
		this.value = '';
		this.checked = false;
		this.disabled = false;
		this.hidden = false;
		this.type = '';
		this.name = '';
		this.placeholder = '';
		this.title = '';
		this.width = 0;
		this.height = 0;
		this.tabIndex = -1;
		this.files = null;
		this.focused = false;
		this.selected = false;
	}
	_syncClass() {
		this._className = [...this.classList._set].join(' ');
	}
	get className() {
		return this._className ?? '';
	}
	set className(v) {
		this.classList._set = new Set(String(v || '').split(/\s+/).filter(Boolean));
		this._syncClass();
	}
	get textContent() {
		if (this.children.length === 0) return this._textContent;
		return this.children.map((c) => c.textContent ?? '').join('');
	}
	set textContent(v) {
		this.children = [];
		this._textContent = String(v ?? '');
	}
	append(...nodes) {
		for (const n of nodes) {
			const child = typeof n === 'string' ? { nodeType: 3, textContent: n, parentNode: this } : n;
			child.parentNode = this;
			this.children.push(child);
		}
	}
	appendChild(n) {
		this.append(n);
		return n;
	}
	replaceChildren(...nodes) {
		this.children = [];
		this._textContent = '';
		this.append(...nodes);
	}
	remove() {
		if (!this.parentNode) return;
		const idx = this.parentNode.children.indexOf(this);
		if (idx >= 0) this.parentNode.children.splice(idx, 1);
		this.parentNode = null;
	}
	setAttribute(k, v) {
		this.attributes.set(k, String(v));
	}
	getAttribute(k) {
		return this.attributes.get(k) ?? null;
	}
	addEventListener(type, fn) {
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
	}
	removeEventListener(type, fn) {
		const list = this.listeners.get(type);
		if (!list) return;
		const idx = list.indexOf(fn);
		if (idx >= 0) list.splice(idx, 1);
	}
	dispatchEvent(ev) {
		const event = {
			defaultPrevented: false,
			preventDefault() {
				this.defaultPrevented = true;
			},
			...ev,
			target: this,
		};
		for (const fn of [...(this.listeners.get(event.type) ?? [])]) {
			fn(event);
		}
		return !event.defaultPrevented;
	}
	click() {
		if (this.disabled) return;
		this.dispatchEvent({ type: 'click' });
	}
	focus() {
		this.focused = true;
	}
	select() {
		this.selected = true;
	}
	getBoundingClientRect() {
		return { left: 0, top: 0, width: this.width || 854, height: this.height || 480 };
	}
	getContext(kind) {
		if (kind !== '2d') return null;
		return {
			fillStyle: '',
			imageSmoothingEnabled: true,
			clearRect() {},
			fillRect() {},
			save() {},
			restore() {},
			translate() {},
			scale() {},
			drawImage() {},
		};
	}
	requestPointerLock() {
		if (this._rejectPointerLock) {
			return Promise.reject(new Error('NotAllowedError'));
		}
		document.pointerLockElement = this;
		return Promise.resolve();
	}
	findAll(pred) {
		const out = [];
		const walk = (node) => {
			if (node instanceof MockElement && pred(node)) out.push(node);
			if (Array.isArray(node.children)) {
				for (const c of node.children) walk(c);
			}
		};
		walk(this);
		return out;
	}
}

const docListeners = new Map();
globalThis.window ??= globalThis;
globalThis.self ??= globalThis;
globalThis.document = {
	pointerLockElement: null,
	exitPointerLock() {
		this.pointerLockElement = null;
	},
	createElement: (tag) => new MockElement(tag),
	createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
	addEventListener(type, fn) {
		const list = docListeners.get(type) ?? [];
		list.push(fn);
		docListeners.set(type, list);
	},
	removeEventListener(type, fn) {
		const list = docListeners.get(type);
		if (!list) return;
		const idx = list.indexOf(fn);
		if (idx >= 0) list.splice(idx, 1);
	},
};
globalThis.localStorage = {
	getItem: (k) => (mockStorage.has(k) ? mockStorage.get(k) : null),
	setItem: (k, v) => {
		mockStorage.set(k, String(v));
	},
	removeItem: (k) => {
		mockStorage.delete(k);
	},
	clear: () => {
		mockStorage.clear();
	},
};
globalThis.URL.createObjectURL ??= () => 'blob:mock-skin';
globalThis.URL.revokeObjectURL ??= () => {};
globalThis.Image = class MockImage {
	constructor() {
		this.complete = true;
		this.naturalWidth = 64;
		this.naturalHeight = 64;
	}
	set src(val) {
		this._src = val;
		queueMicrotask(() => this.onload?.());
	}
	get src() {
		return this._src ?? '';
	}
};

const spawnedWorkers = [];
globalThis.Worker = class MockWorker {
	constructor(url) {
		this.url = String(url);
		this.messages = [];
		this.terminated = false;
		this.onmessage = null;
		this.onerror = null;
		spawnedWorkers.push(this);
	}
	postMessage(msg) {
		this.messages.push(msg);
	}
	terminate() {
		this.terminated = true;
	}
};
globalThis.ResizeObserver = class MockResizeObserver {
	constructor(cb) {
		this.cb = cb;
	}
	observe() {}
	disconnect() {}
};

function createMockDesktopApi() {
	const windows = [];
	const api = {
		openWindow(opts) {
			const content = new MockElement('div');
			const controls = new MockElement('div');
			const element = new MockElement('div');
			element.append(controls, content);
			let currentTitle = opts.title ?? '';
			let disposed = false;
			let focused = false;
			let maximized = false;
			let minimized = false;
			let keepAbove = false;
			let bounds = { x: opts.x ?? 40, y: opts.y ?? 40, width: opts.width ?? 800, height: opts.height ?? 600 };
			let cleanup = null;
			const win = {
				id: `win-${windows.length + 1}`,
				element,
				content,
				controls,
				get title() {
					return currentTitle;
				},
				setTitle(t) {
					currentTitle = t;
				},
				setIcon() {},
				setAppId() {},
				setSize(w, h) {
					bounds.width = w;
					bounds.height = h;
				},
				setGeometryHints() {},
				attachClientPaint: () => ({ destroy() {} }),
				focus() {
					focused = true;
				},
				get focused() {
					return focused;
				},
				isFocused: () => focused,
				isMaximized: () => maximized,
				isMinimized: () => minimized,
				toggleMaximize() {
					maximized = !maximized;
				},
				maximize() {
					maximized = true;
				},
				unmaximize() {
					maximized = false;
				},
				minimize() {
					minimized = true;
				},
				restore() {
					minimized = false;
					maximized = false;
				},
				bindDrag: () => () => {},
				beginMoveResize() {},
				setKeepAbove(v) {
					keepAbove = Boolean(v);
				},
				isKeepAbove: () => keepAbove,
				bindTitlebar: () => () => {},
				setTransientFor() {},
				setModal() {},
				getBounds: () => ({ ...bounds }),
				setBounds(left, top, width, height) {
					bounds = { x: left, y: top, width, height };
				},
				onStateChange: () => () => {},
				close() {
					if (disposed) return;
					disposed = true;
					cleanup?.();
					opts.onClose?.();
				},
				get closed() {
					return disposed;
				},
			};
			if (typeof opts.render === 'function') {
				cleanup = opts.render(win) ?? null;
			}
			windows.push({ opts, win });
			return win;
		},
		openWebApp(title, _url, icon, width, height) {
			return api.openWindow({ title, icon, width, height });
		},
		openUrl() {},
		focusWindow() {},
		closeWindow() {},
	};
	return { api, windows };
}

const flush = async (ticks = 6) => {
	for (let i = 0; i < ticks; i++) {
		await new Promise((r) => setTimeout(r, 0));
	}
};

const { openMinecraftLauncher } = await import('../mcLauncher.ts');
const { openMinecraft1122, runJavaJar } = await import('../javaRunner.ts');
const { bootAsarBytes, launchAsarApp, transformEsmToCjs } = await import('../../electron/loader.ts');

test('Minecraft Launcher probes every tab, button, modal/form, account switcher, skin upload, and JVM launch arg', async () => {
	mockFs.clear();
	mockStorage.clear();
	mockWasmState.accounts = [];
	mockWasmState.installed = ['1.12.2'];
	mockWasmState.installCalls = [];
	mockWasmState.signOutCalls = [];
	spawnedWorkers.length = 0;

	// Seed default skins in mock VFS so ensureDefaultSkins succeeds without network.
	mockFs.set('/home/user/.minecraft/skins/Steve.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1]));
	mockFs.set('/home/user/.minecraft/skins/Alex.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 2]));

	const { api, windows } = createMockDesktopApi();
	const launcherWin = openMinecraftLauncher(api);
	await flush(8);

	const root = launcherWin.content;
	const findButton = (label) =>
		root.findAll((e) => e.tagName === 'BUTTON' && e.textContent.trim() === label)[0];
	const navBtn = (label) =>
		root.findAll((e) => e.tagName === 'BUTTON' && e.classList.contains('mclauncher-nav') && e.textContent.trim() === label)[0];

	// 1. Play tab: inline username edit with Save/Cancel buttons + validation.
	const editBtn = root.findAll((e) => e.tagName === 'BUTTON' && e.title === 'Change name')[0];
	assert.ok(editBtn, 'Play tab must render Change name button');
	editBtn.click();
	const nameInput = root.findAll((e) => e.tagName === 'INPUT' && e.getAttribute('aria-label') === 'Player name')[0];
	assert.ok(nameInput, 'Clicking Change name opens inline username input');
	const saveBtn = findButton('Save');
	const cancelBtn = findButton('Cancel');
	assert.ok(saveBtn && cancelBtn, 'Inline rename must render Save and Cancel buttons');

	nameInput.value = 'x';
	saveBtn.click();
	const hint = root.findAll((e) => e.classList.contains('mclauncher-hint'))[0];
	assert.ok(hint.textContent.includes('3-16'), 'Invalid username must show validation hint');

	nameInput.value = 'DarcyMiner';
	saveBtn.click();
	assert.equal(mockWasmState.settings.username, 'DarcyMiner');
	assert.equal(root.findAll((e) => e.classList.contains('mclauncher-profile-name'))[0].textContent, 'DarcyMiner');

	// Change Skin button navigates directly to Skins tab.
	const changeSkinBtn = findButton('Change Skin');
	assert.ok(changeSkinBtn);
	changeSkinBtn.click();
	assert.ok(navBtn('Skins').classList.contains('mclauncher-nav-active'));

	// 2. Skins tab: Slim arms toggle persists & re-renders, PNG upload validates & saves.
	await flush(6);
	const slimCheckbox = root.findAll((e) => e.tagName === 'INPUT' && e.type === 'checkbox')[0];
	assert.ok(slimCheckbox, 'Skins tab must render Slim arms checkbox');
	slimCheckbox.checked = true;
	slimCheckbox.dispatchEvent({ type: 'change' });
	assert.equal(JSON.parse(mockStorage.get('vibeos.mcLauncher.prefs')).slim, true);

	const fileInput = root.findAll((e) => e.tagName === 'INPUT' && e.type === 'file')[0];
	assert.ok(fileInput, 'Skins tab must render hidden PNG file input');
	fileInput.files = [{ name: 'bad.png', async arrayBuffer() { return new Uint8Array([1, 2, 3, 4]).buffer; } }];
	fileInput.dispatchEvent({ type: 'change' });
	await flush(4);
	assert.equal(fileInput.value, '', 'Upload input must reset value after invalid PNG');

	fileInput.files = [{ name: 'CustomHero.png', async arrayBuffer() { return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9]).buffer; } }];
	fileInput.dispatchEvent({ type: 'change' });
	await flush(4);
	assert.ok(mockFs.has('/home/user/.minecraft/skins/CustomHero.png'));
	assert.equal(JSON.parse(mockStorage.get('vibeos.mcLauncher.prefs')).skinFile, 'CustomHero.png');

	// 3. Installations tab: Snapshots checkbox + Install version button.
	navBtn('Installations').click();
	await flush(6);
	let rows = root.findAll((e) => e.classList.contains('mclauncher-row-title')).map((e) => e.textContent);
	assert.deepEqual(rows, ['1.12.2', '1.20.4']);

	const snapBox = root.findAll((e) => e.tagName === 'INPUT' && e.type === 'checkbox')[0];
	snapBox.checked = true;
	snapBox.dispatchEvent({ type: 'change' });
	rows = root.findAll((e) => e.classList.contains('mclauncher-row-title')).map((e) => e.textContent);
	assert.deepEqual(rows, ['1.12.2', '1.20.4', '24w14a']);

	const installBtn = findButton('Install');
	assert.ok(installBtn, 'Uninstalled version must show Install button');
	installBtn.click();
	await flush(6);
	assert.equal(mockWasmState.installCalls.length, 1);
	assert.equal(mockWasmState.installCalls[0].id, '1.20.4');

	// 4. Servers tab: Add Server validation, persistence, Join, Remove.
	navBtn('Servers').click();
	const form = root.findAll((e) => e.tagName === 'FORM')[0];
	const [srvName, srvIp] = form.findAll((e) => e.tagName === 'INPUT');
	srvName.value = 'SMP';
	srvIp.value = 'bad host';
	form.dispatchEvent({ type: 'submit' });
	await flush(4);
	assert.ok(form.findAll((e) => e.classList.contains('mclauncher-hint'))[0].textContent.includes('Invalid'));

	srvName.value = 'SMP';
	srvIp.value = 'play.example.net:25566';
	form.dispatchEvent({ type: 'submit' });
	await flush(4);
	const savedServers = JSON.parse(new TextDecoder().decode(mockFs.get('/home/user/.minecraft/servers.dat')));
	assert.equal(savedServers.length, 2);
	assert.equal(savedServers[1].ip, 'play.example.net:25566');

	const removeBtns = root.findAll((e) => e.tagName === 'BUTTON' && e.textContent === 'Remove');
	assert.equal(removeBtns.length, 2);
	removeBtns[1].click();
	await flush(4);
	const afterRemove = JSON.parse(new TextDecoder().decode(mockFs.get('/home/user/.minecraft/servers.dat')));
	assert.equal(afterRemove.length, 1);

	// 5. Settings tab: RAM slider (-Xmx), gameDir, Wisp relay, Microsoft sign-in, multi-account Use switcher, Sign Out.
	navBtn('Settings').click();
	const ramSlider = root.findAll((e) => e.tagName === 'INPUT' && e.type === 'range')[0];
	ramSlider.value = '4096';
	ramSlider.dispatchEvent({ type: 'input' });
	ramSlider.dispatchEvent({ type: 'change' });
	assert.equal(mockWasmState.settings.ramMb, 4096);

	const relayInput = root.findAll((e) => e.tagName === 'INPUT' && e.placeholder.includes('://'))[0];
	relayInput.value = 'wss://relay.example.test/';
	relayInput.dispatchEvent({ type: 'change' });
	assert.equal(JSON.parse(mockStorage.get('vibeos.mcLauncher.prefs')).relayUrl, 'wss://relay.example.test/');

	// Sign in first Microsoft account, then add a second and verify Use switcher works.
	const signInBtn = findButton('Sign In with Microsoft');
	signInBtn.click();
	await flush(6);
	assert.equal(mockWasmState.settings.mode, 'microsoft');
	assert.equal(mockWasmState.settings.account, 'uuid-ms-1');

	mockWasmState.signInAccount = { uuid: 'uuid-ms-2', name: 'AltBuilder' };
	findButton('Sign In with Microsoft').click();
	await flush(6);
	assert.equal(mockWasmState.settings.account, 'uuid-ms-2');

	const useBtn = findButton('Use');
	assert.ok(useBtn, 'Inactive Microsoft account must render a Use button');
	useBtn.click();
	await flush(6);
	assert.equal(mockWasmState.settings.account, 'uuid-ms-1');

	// 6. Launch Minecraft via PLAY button and verify -Xmx4096M + launch profile reach javaRunner worker.
	const playBtn = root.findAll((e) => e.classList.contains('mclauncher-play'))[0];
	playBtn.click();
	await flush(6);
	assert.equal(windows.length, 2, 'PLAY must open Minecraft 1.12.2 window');
	assert.equal(spawnedWorkers.length, 1);
	const bootMsg = spawnedWorkers[0].messages[0];
	assert.equal(bootMsg.mode, 'minecraft');
	assert.deepEqual(bootMsg.extraArgs, ['-Xmx4096M']);
	assert.equal(bootMsg.launch.username, 'DarcyMC');

	// Sign Out falls back cleanly and dispose cleans up.
	const signOutBtns = root.findAll((e) => e.tagName === 'BUTTON' && e.textContent === 'Sign Out');
	signOutBtns[0].click();
	await flush(4);
	assert.deepEqual(mockWasmState.signOutCalls, ['uuid-ms-1']);

	launcherWin.close();
	windows[1].win.close();
	assert.equal(spawnedWorkers[0].terminated, true);
});

test('JavaRunner handles grab pointerLock rejection, Rust->TS JVM fallback, and clean post-dispose guard', async () => {
	spawnedWorkers.length = 0;
	const { api } = createMockDesktopApi();
	const mcWin = openMinecraft1122(api, ['-Xmx2048M']);
	assert.equal(spawnedWorkers.length, 1);
	const rustWorker = spawnedWorkers[0];
	assert.ok(rustWorker.url.includes('rustJavaWorker.ts'));

	// Simulate grab when requestPointerLock rejects (must NOT throw unhandled rejection).
	const canvas = mcWin.content.findAll((e) => e.tagName === 'CANVAS')[0];
	canvas._rejectPointerLock = true;
	rustWorker.onmessage({ data: { type: 'grab', grabbed: true } });
	rustWorker.onmessage({ data: { type: 'title', title: 'Minecraft 1.12.2 - In Game' } });
	assert.equal(mcWin.title, 'Minecraft 1.12.2 - In Game');

	// Simulate Rust JVM boot error before first frame -> must fall back to TS JVM worker.
	rustWorker.onmessage({ data: { type: 'error', message: 'rust init failed' } });
	assert.equal(rustWorker.terminated, true);
	assert.equal(spawnedWorkers.length, 2);
	const tsWorker = spawnedWorkers[1];
	assert.ok(tsWorker.url.includes('javaWorker.ts'));

	// Closing the window terminates worker and prevents any late error/fallback from spawning another worker.
	mcWin.close();
	assert.equal(tsWorker.terminated, true);
	tsWorker.onmessage({ data: { type: 'error', message: 'late error after close' } });
	assert.equal(spawnedWorkers.length, 2);

	// Also verify runJavaJar opens a JAR window cleanly.
	const jarWin = runJavaJar(api, 'https://example.test/demo.jar', 'DemoMain', ['--flag']);
	assert.equal(jarWin.title, 'DemoMain');
	assert.equal(spawnedWorkers.length, 3);
	assert.equal(spawnedWorkers[2].messages[0].mode, 'jar');
	jarWin.close();
	assert.equal(spawnedWorkers[2].terminated, true);
});

test('Vesktop launchAsarApp & bootAsarBytes lifecycle: protocol registration, menu, focus, and fallback window', async () => {
	const asarPath = resolve(repoRoot, 'public/electron-apps/vesktop/app.asar');
	assert.ok(existsSync(asarPath), 'Vesktop app.asar must exist');
	const asarBytes = new Uint8Array(readFileSync(asarPath));

	const { api } = createMockDesktopApi();
	const booted = bootAsarBytes(api, asarBytes, {
		appId: 'vesktop',
		name: 'Vesktop',
		icon: '/electron-apps/vesktop/icon.png',
	});
	try {
		assert.equal(booted.manifest.name, 'vesktop');
		await flush(4);
		assert.equal(
			booted.runtime.protocol.isProtocolHandled('vesktop'),
			true,
			'Vesktop main.js must register vesktop:// protocol handler'
		);
		const splash = await booted.runtime._resolveProtocolUrl('vesktop://assets/splash');
		assert.ok(splash && splash.bytes.byteLength > 0, 'vesktop://assets/splash must resolve');

		// Verify launchAsarApp fallback window creates default ApplicationMenu and focuses window cleanly.
		const origFetch = globalThis.fetch;
		globalThis.fetch = async () => new Response(null, { status: 404 });
		try {
			const { api: fbApi, windows: fbWindows } = createMockDesktopApi();
			await launchAsarApp(fbApi, 'https://example.test/missing-vesktop.asar', {
				appId: 'vesktop-fallback-test',
				name: 'Vesktop',
				icon: '/electron-apps/vesktop/icon.png',
				fallbackUrl: 'https://discord.com/app',
			});
			assert.equal(fbWindows.length, 1, 'Fallback BrowserWindow must open when ASAR cannot load');
			assert.equal(fbWindows[0].win.title, 'Vesktop');
			assert.equal(fbWindows[0].win.focused, true, 'Opened fallback BrowserWindow must be focused');
			fbWindows[0].win.close();
		} finally {
			globalThis.fetch = origFetch;
		}

		// Verify transformEsmToCjs handles Vesktop-style ESM imports/exports cleanly.
		const cjs = transformEsmToCjs('import { app, BrowserWindow } from "electron"; export const ver = import.meta.url;');
		assert.ok(cjs.includes('__esm_require("electron")'));
		assert.ok(cjs.includes('__import_meta.url'));
	} finally {
		// Tear down any windows created by Vesktop main.js during boot.
		for (const w of [...booted.runtime._ownedWindows]) {
			if (!w.isDestroyed()) w.destroy();
		}
		// Ensure any timers created by Vesktop's background auto-updater do not hold Node open.
		if (typeof process !== 'undefined' && typeof process._getActiveHandles === 'function') {
			for (const h of process._getActiveHandles()) {
				if (h && typeof h.unref === 'function') h.unref();
			}
		}
	}
});

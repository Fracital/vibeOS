import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const {
	APP_BUNDLES_INDEX_URL,
	DRIVE_SOURCES_MANIFEST_URL,
	ELECTRON_WINDOWS_APPS,
	ELECTRON_WINDOWS_APP_LIST,
	ElectronWindowsHost,
	IFRAME_CURSOR_STYLE_ID,
	buildCaptionButtonSvg,
	buildEditionCursorStylesheet,
	clampWindowBounds,
	cursorEraSetForEdition,
	cursorShapeForResizeDir,
	defaultEditionCursorCssVars,
	injectWindowsCursorIntoIframe,
	parseSourceMetadata,
	resolveElectronAppBootPlan,
	resolveElectronWindowsApp,
	resolveVabBundleApp,
	resolveWindowsEditionChrome,
	waitForServiceWorkerActive,
} = await import('./electronWindowsBridge.ts');
const { RustCursor } = await import('./vibeRustCursor.ts');

const publicDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../public');

function createMockClassList(el) {
	const set = new Set();
	const sync = () => {
		el._className = [...set].join(' ');
	};
	return {
		add(...names) {
			for (const n of names) {
				if (n) set.add(n);
			}
			sync();
		},
		remove(...names) {
			for (const n of names) set.delete(n);
			sync();
		},
		toggle(name, force) {
			if (force === undefined) {
				if (set.has(name)) {
					set.delete(name);
					sync();
					return false;
				}
				set.add(name);
				sync();
				return true;
			}
			if (force) set.add(name);
			else set.delete(name);
			sync();
			return Boolean(force);
		},
		contains(name) {
			return set.has(name);
		},
		setFromString(val) {
			set.clear();
			for (const part of String(val).split(/\s+/)) {
				if (part) set.add(part);
			}
			sync();
		},
	};
}

function createMockDocument() {
	const elementsById = new Map();
	const docListeners = new Map();

	function makeElement(tagName) {
		const listeners = new Map();
		const attrs = new Map();
		const el = {
			tagName: tagName.toUpperCase(),
			ownerDocument: null,
			parentNode: null,
			children: [],
			style: {},
			dataset: {},
			textContent: '',
			_className: '',
			_innerHTML: '',
			clientWidth: 1280,
			clientHeight: 800,
			get className() {
				return this._className;
			},
			set className(val) {
				this.classList.setFromString(val);
			},
			get innerHTML() {
				return this._innerHTML;
			},
			set innerHTML(val) {
				this._innerHTML = String(val);
				if (val === '') this.children.length = 0;
			},
			set id(val) {
				this._id = val;
				if (val) elementsById.set(val, this);
			},
			get id() {
				return this._id ?? '';
			},
			appendChild(child) {
				child.parentNode = this;
				this.children.push(child);
				return child;
			},
			remove() {
				if (!this.parentNode) return;
				const idx = this.parentNode.children.indexOf(this);
				if (idx >= 0) this.parentNode.children.splice(idx, 1);
				this.parentNode = null;
			},
			setAttribute(name, value) {
				attrs.set(name, String(value));
			},
			getAttribute(name) {
				return attrs.get(name) ?? null;
			},
			removeAttribute(name) {
				attrs.delete(name);
			},
			addEventListener(type, fn) {
				const list = listeners.get(type) ?? [];
				list.push(fn);
				listeners.set(type, list);
			},
			removeEventListener(type, fn) {
				const list = listeners.get(type);
				if (!list) return;
				const idx = list.indexOf(fn);
				if (idx >= 0) list.splice(idx, 1);
			},
			dispatch(type, ev = {}) {
				const list = listeners.get(type) ?? [];
				for (const fn of [...list]) {
					fn({
						preventDefault() {},
						stopPropagation() {},
						button: 0,
						...ev,
					});
				}
			},
			getBoundingClientRect() {
				return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight };
			},
		};
		el.classList = createMockClassList(el);
		el.ownerDocument = doc;
		return el;
	}

	const doc = {
		head: null,
		createElement(tag) {
			return makeElement(tag);
		},
		getElementById(id) {
			return elementsById.get(id) ?? null;
		},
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
	doc.head = makeElement('head');
	return doc;
}

function collectText(node) {
	let out = node.textContent ?? '';
	for (const child of node.children ?? []) {
		out += ' ' + collectText(child);
	}
	return out;
}

function findAll(node, predicate, out = []) {
	if (predicate(node)) out.push(node);
	for (const child of node.children ?? []) {
		findAll(child, predicate, out);
	}
	return out;
}

test('ELECTRON_WINDOWS_APPS defines all 8 apps with valid public assets and Windows paths', () => {
	const expectedIds = [
		'vscode',
		'claude',
		'cursor',
		'opencode',
		'antigravity',
		'darkmatter',
		'vesktop',
		'prism-launcher',
	];
	assert.deepEqual(
		ELECTRON_WINDOWS_APP_LIST.map((a) => a.id),
		expectedIds
	);

	for (const id of expectedIds) {
		const spec = ELECTRON_WINDOWS_APPS[id];
		assert.ok(spec, `missing app ${id}`);
		assert.ok(spec.title.length > 0);
		assert.ok(spec.guestPath.startsWith('C:\\Program Files\\'), `${id} guestPath must be under Program Files`);
		assert.ok(spec.defaultWidth >= spec.minWidth);
		assert.ok(spec.defaultHeight >= spec.minHeight);

		const iconPath = join(publicDir, spec.iconUrl.replace(/^\//, ''));
		assert.ok(existsSync(iconPath), `icon missing on disk for ${id}: ${iconPath}`);

		if (spec.swUrl) {
			const swPath = join(publicDir, spec.swUrl.replace(/^\//, ''));
			assert.ok(existsSync(swPath), `service worker missing on disk for ${id}: ${swPath}`);
		}
	}

	assert.equal(ELECTRON_WINDOWS_APPS['prism-launcher'].launchMode, 'real-launcher');
	assert.equal(ELECTRON_WINDOWS_APPS.vscode.bootUrl, '/electron-apps/vscode/app/index.html');
	assert.equal(ELECTRON_WINDOWS_APPS.opencode.bootUrl, '/electron-apps/opencode/app/boot.html');
	assert.equal(ELECTRON_WINDOWS_APPS.vesktop.bootUrl, '/electron-apps/vesktop/app.asar');
	assert.ok(existsSync(join(publicDir, 'electron-apps/vscode/app/index.html')));
	assert.ok(existsSync(join(publicDir, 'electron-apps/opencode/app/boot.html')));
	assert.ok(existsSync(join(publicDir, 'electron-apps/vesktop/app.asar')));
});

test('resolveElectronWindowsApp resolves IDs, aliases, and C:\\Program Files\\ paths', () => {
	assert.equal(resolveElectronWindowsApp('vscode')?.id, 'vscode');
	assert.equal(resolveElectronWindowsApp('Code.exe')?.id, 'vscode');
	assert.equal(
		resolveElectronWindowsApp('"C:\\Program Files\\Microsoft VS Code\\Code.exe"')?.id,
		'vscode'
	);
	assert.equal(resolveElectronWindowsApp('claude')?.id, 'claude');
	assert.equal(resolveElectronWindowsApp('cursor.exe')?.id, 'cursor');
	assert.equal(resolveElectronWindowsApp('opencode')?.id, 'opencode');
	assert.equal(resolveElectronWindowsApp('antigravity')?.id, 'antigravity');
	assert.equal(resolveElectronWindowsApp('discord')?.id, 'vesktop');
	assert.equal(resolveElectronWindowsApp('vesktop.exe')?.id, 'vesktop');
	assert.equal(resolveElectronWindowsApp('prism-launcher')?.id, 'prism-launcher');
	assert.equal(resolveElectronWindowsApp('prismlauncher.exe')?.id, 'prism-launcher');
	assert.equal(resolveElectronWindowsApp('minecraft')?.id, 'prism-launcher');
	assert.equal(resolveElectronWindowsApp('unknown-app'), null);
	assert.equal(resolveElectronWindowsApp(''), null);
});

test('resolveWindowsEditionChrome maps all 15 Windows editions (0..=14) to exact era chrome and metrics', () => {
	const expected = [
		[0, 'win31', 'vbe-era-win31', 0, 20, 0, true],
		[1, 'win9x', 'vbe-era-win9x', 28, 20, 0, false],
		[2, 'win9x', 'vbe-era-win9x', 28, 20, 0, false],
		[3, 'win9x', 'vbe-era-win9x', 28, 20, 0, false],
		[4, 'win9x', 'vbe-era-win9x', 28, 20, 0, false],
		[5, 'win9x', 'vbe-era-win9x', 28, 20, 0, false],
		[6, 'winxp', 'vbe-era-winxp', 30, 28, 8, false],
		[7, 'win7', 'vbe-era-win7 vbe-era-winvista', 30, 30, 6, false],
		[8, 'win7', 'vbe-era-win7', 40, 28, 7, false],
		[9, 'win81', 'vbe-era-win81', 40, 28, 0, true],
		[10, 'win81', 'vbe-era-win81', 40, 28, 0, true],
		[11, 'win10', 'vbe-era-win10', 40, 32, 0, false],
		[12, 'win11', 'vbe-era-win11', 48, 32, 8, false],
		[13, 'win101', 'vbe-era-win101', 0, 20, 0, true],
		[14, 'win101', 'vbe-era-win101', 0, 20, 0, true],
	];

	for (const [id, era, chromeClass, taskbarHeight, titlebarHeight, cornerRadius, centeredTitle] of expected) {
		const m = resolveWindowsEditionChrome(id);
		assert.equal(m.editionId, id, `editionId mismatch for ${id}`);
		assert.equal(m.era, era, `era mismatch for ${id}`);
		assert.equal(m.chromeClass, chromeClass, `chromeClass mismatch for ${id}`);
		assert.equal(m.taskbarHeight, taskbarHeight, `taskbarHeight mismatch for ${id}`);
		assert.equal(m.titlebarHeight, titlebarHeight, `titlebarHeight mismatch for ${id}`);
		assert.equal(m.cornerRadius, cornerRadius, `cornerRadius mismatch for ${id}`);
		assert.equal(m.centeredTitle, centeredTitle, `centeredTitle mismatch for ${id}`);
	}

	// Win 7 Aero uses 49x20 Close button matching win_exact_metrics.rs.
	const win7 = resolveWindowsEditionChrome(8);
	assert.equal(win7.closeButtonWidth, 49);
	assert.equal(win7.closeButtonHeight, 20);

	// Win 8.1 specifically uses 45x20 red Close button.
	const win81 = resolveWindowsEditionChrome(10);
	assert.equal(win81.closeButtonWidth, 45);
	assert.equal(win81.closeButtonHeight, 20);
});

test('resolveWindowsEditionChrome returns explicit specs for winnt31, reactos, and wince100..wince800 without win10 fallback', () => {
	const winnt31 = resolveWindowsEditionChrome('winnt31');
	assert.equal(winnt31.editionKey, 'winnt31');
	assert.equal(winnt31.era, 'win31');
	assert.equal(winnt31.chromeClass, 'vbe-era-win31');
	assert.equal(winnt31.taskbarHeight, 0);
	assert.equal(winnt31.centeredTitle, true);
	assert.deepEqual(resolveWindowsEditionChrome(16), winnt31);
	assert.deepEqual(resolveWindowsEditionChrome('vibedos-winnt31'), winnt31);

	const reactos = resolveWindowsEditionChrome('reactos');
	assert.equal(reactos.editionKey, 'reactos');
	assert.equal(reactos.era, 'win9x');
	assert.equal(reactos.chromeClass, 'vbe-era-win9x');
	assert.equal(reactos.taskbarHeight, 28);
	assert.deepEqual(resolveWindowsEditionChrome(17), reactos);
	assert.deepEqual(resolveWindowsEditionChrome('vibedos-reactos'), reactos);

	const winceCases = [
		[18, 'wince100'],
		[19, 'wince200'],
		[20, 'wince211'],
		[21, 'wince3'],
		[22, 'wince420'],
		[23, 'wince500'],
		[24, 'wince600'],
		[25, 'wince700'],
		[26, 'wince800'],
	];
	for (const [id, key] of winceCases) {
		const byKey = resolveWindowsEditionChrome(key);
		const byId = resolveWindowsEditionChrome(id);
		assert.deepEqual(byKey, byId, `wince mismatch for ${key}`);
		assert.equal(byKey.editionKey, key);
		assert.equal(byKey.era, 'win9x');
		assert.equal(byKey.chromeClass, 'vbe-era-win9x vbe-era-wince');
		assert.equal(byKey.taskbarHeight, 26);
		assert.equal(byKey.titlebarHeight, 20);
		assert.equal(byKey.borderWidth, 2);
		assert.notEqual(byKey.editionKey, 'win10');
	}
	assert.deepEqual(resolveWindowsEditionChrome('wince300'), resolveWindowsEditionChrome('wince3'));
	assert.deepEqual(resolveWindowsEditionChrome('vibedos-wince500'), resolveWindowsEditionChrome('wince500'));
});

test('clampWindowBounds keeps titlebar reachable and above guest taskbar', () => {
	const win11 = resolveWindowsEditionChrome(12);
	const clamped = clampWindowBounds(
		{ x: 50, y: 900, width: 900, height: 600 },
		1280,
		800,
		win11
	);
	assert.ok(clamped.y <= 800 - win11.taskbarHeight - win11.titlebarHeight);
	assert.ok(clamped.y >= 0);
	assert.equal(clamped.width, 900);
	assert.equal(clamped.height, 600);
});

test('ElectronWindowsHost opens all 7 apps across all 15 editions with SVG caption buttons, era chrome, and real Prism Launcher routing', async () => {
	const doc = createMockDocument();
	const screen = doc.createElement('div');
	screen.className = 'vibebox-screen';
	screen.clientWidth = 1280;
	screen.clientHeight = 800;

	const host = new ElectronWindowsHost(screen);
	assert.equal(screen.children.length, 1);
	assert.equal(screen.children[0].dataset.electronWindowsOverlay, 'true');
	const styleEl = doc.getElementById('vbe-electron-windows-style');
	assert.ok(styleEl);
	assert.equal(styleEl.textContent.includes('.vbe-prism'), false, 'fake .vbe-prism CSS must be removed');
	assert.equal(styleEl.textContent.includes('.vbe-prism-dot'), false, 'fake green .vbe-prism-dot CSS must be removed');

	// Verify opening every app across every edition 0..=14.
	for (let editionId = 0; editionId <= 14; editionId++) {
		const expectedChrome = resolveWindowsEditionChrome(editionId);
		const appSpec = ELECTRON_WINDOWS_APP_LIST[editionId % ELECTRON_WINDOWS_APP_LIST.length];
		const handle = host.openApp(appSpec.id, editionId);
		assert.ok(handle, `failed to open ${appSpec.id} on edition ${editionId}`);
		assert.equal(handle.appId, appSpec.id);
		assert.equal(handle.editionId, editionId);
		for (const cls of expectedChrome.chromeClass.split(/\s+/).filter(Boolean)) {
			assert.ok(handle.element.classList.contains(cls), `expected class ${cls} for edition ${editionId}`);
		}
		assert.equal(handle.element.dataset.vbeEditionKey, expectedChrome.editionKey);

		const resizeHandles = findAll(handle.element, (n) => Boolean(n.dataset?.resizeDir));
		assert.equal(resizeHandles.length, 8, 'expected 8-edge resize handles');

		// Caption buttons must render crisp inline SVG glyphs, never raw text placeholders.
		const capBtns = findAll(handle.element, (n) => n.classList.contains('vbe-cap-btn'));
		assert.equal(capBtns.length, 3);
		for (const btn of capBtns) {
			assert.ok(btn.innerHTML.includes('<svg'), `expected inline SVG in caption button for edition ${editionId}`);
			assert.equal(btn.textContent, '', 'caption button must not use raw text glyphs');
		}

		if (appSpec.id === 'prism-launcher') {
			const fakePrism = findAll(handle.element, (n) => n.classList.contains('vbe-prism'));
			assert.equal(fakePrism.length, 0, 'fake .vbe-prism HTML stub must be removed');
			const text = collectText(handle.element);
			assert.equal(text.includes('Darcy Reed'), false, 'fake hardcoded Prism UI must be removed');
		} else {
			const iframes = findAll(handle.element, (n) => n.tagName === 'IFRAME');
			assert.equal(iframes.length, 1);
			assert.equal(iframes[0].getAttribute('sandbox'), null);
			assert.equal(
				iframes[0].getAttribute('allow'),
				'clipboard-read; clipboard-write; fullscreen'
			);
			assert.ok(iframes[0].classList.contains('vbe-iframe'));
			assert.ok(iframes[0].classList.contains('vbe-frame'));
			assert.equal(iframes[0].src, appSpec.iframeUrl ?? appSpec.bootUrl);
		}
		handle.close();
	}

	// Verify prism-launcher delegates to the real launcher hook (same path as vscode/claude/etc.).
	let prismLaunchedId = null;
	let prismMounted = false;
	const delegatedHost = new ElectronWindowsHost(screen, {
		launchElectronApp: async (appId, api) => {
			prismLaunchedId = appId;
			api.openWindow({
				title: 'Minecraft Launcher',
				render(win) {
					const el = doc.createElement('div');
					el.className = 'mclauncher';
					win.content.appendChild(el);
					prismMounted = true;
					return () => el.remove();
				},
			});
		},
	});
	const prismHandle = delegatedHost.openApp('prism-launcher', 8);
	assert.ok(prismHandle);
	await Promise.resolve();
	await Promise.resolve();
	assert.equal(prismLaunchedId, 'prism-launcher');
	assert.equal(prismMounted, true);
	assert.equal(findAll(prismHandle.element, (n) => n.classList.contains('mclauncher')).length, 1);
	prismHandle.close();
	delegatedHost.dispose();

	// Verify Z-order focus, minimize/restore, maximize/restore SVG glyph swap, closeAll, dispose.
	const w1 = host.openApp('vscode', 12);
	const w2 = host.openApp('prism-launcher', 12);
	assert.ok(w1 && w2);
	assert.equal(host.getWindows().length, 2);
	assert.ok(Number(w2.element.style.zIndex) > Number(w1.element.style.zIndex));

	w1.focus();
	assert.ok(Number(w1.element.style.zIndex) > Number(w2.element.style.zIndex));

	const maxBtn = findAll(w1.element, (n) => n.classList.contains('vbe-cap-max'))[0];
	assert.ok(maxBtn);
	assert.equal(maxBtn.innerHTML, buildCaptionButtonSvg('win11', 'max'));

	w1.toggleMaximize();
	assert.equal(w1.isMaximized(), true);
	assert.deepEqual(w1.getBounds(), { x: 0, y: 0, width: 1280, height: 800 - 48 });
	assert.equal(maxBtn.innerHTML, buildCaptionButtonSvg('win11', 'restore'));

	w1.toggleMaximize();
	assert.equal(w1.isMaximized(), false);
	assert.equal(maxBtn.innerHTML, buildCaptionButtonSvg('win11', 'max'));

	w2.minimize();
	assert.equal(w2.isMinimized(), true);
	assert.ok(w2.element.classList.contains('vbe-minimized'));
	w2.restore();
	assert.equal(w2.isMinimized(), false);
	assert.ok(!w2.element.classList.contains('vbe-minimized'));

	host.closeAll();
	assert.equal(host.getWindows().length, 0);

	host.dispose();
	assert.equal(screen.children.length, 0);
	assert.equal(host.openApp('vscode', 11), null);
});

test('buildCaptionButtonSvg generates crisp inline SVGs for every Windows era and caption state', () => {
	const eras = ['win101', 'win31', 'win9x', 'winxp', 'win7', 'win81', 'win10', 'win11'];
	const kinds = ['min', 'max', 'restore', 'close'];
	for (const era of eras) {
		for (const kind of kinds) {
			const svg = buildCaptionButtonSvg(era, kind);
			assert.ok(svg.startsWith('<svg '), `expected <svg> for ${era}/${kind}`);
			assert.ok(svg.endsWith('</svg>'), `expected </svg> for ${era}/${kind}`);
			assert.ok(svg.includes('class="vbe-cap-svg"'), `expected vbe-cap-svg class for ${era}/${kind}`);
		}
	}
});

test('ELECTRON_WINDOWS_APPS payload, manifest, source, license, and stamp URLs exist and parse', (t) => {
	assert.equal(APP_BUNDLES_INDEX_URL, '/app-bundles/index.json');
	assert.ok(existsSync(join(publicDir, DRIVE_SOURCES_MANIFEST_URL.slice(1))));

	let skippedMissing = 0;
	for (const spec of ELECTRON_WINDOWS_APP_LIST) {
		if (spec.id === 'prism-launcher') continue;
		for (const url of [
			spec.bootScriptUrl,
			spec.manifestUrl,
			spec.sourceUrl,
			spec.licenseUrl,
			...spec.payloadUrls,
			...spec.stampUrls,
		]) {
			if (!url) continue;
			const abs = join(publicDir, url.slice(1));
			if (!existsSync(abs)) {
				// Gitignored payload/stamp artifacts are absent in clean CI worktrees.
				if (spec.payloadUrls.includes(url) || spec.stampUrls.includes(url)) {
					skippedMissing++;
					continue;
				}
				assert.fail(`missing asset for ${spec.id}: ${url}`);
			}
		}
		if (spec.sourceUrl) {
			const raw = readFileSync(join(publicDir, spec.sourceUrl.slice(1)), 'utf8');
			const meta = parseSourceMetadata(raw);
			assert.ok(
				meta.version || meta.release || meta.upstream,
				`expected parsed provenance from ${spec.sourceUrl}`
			);
		}
	}
	if (skippedMissing > 0) {
		t.skip(`${skippedMissing} gitignored payload artifact(s) absent in this worktree`);
	}
});

test('resolveElectronAppBootPlan and waitForServiceWorkerActive handle all 6 Electron apps and SW activation', async () => {
	const vscodePlan = resolveElectronAppBootPlan(ELECTRON_WINDOWS_APPS.vscode, 's-vs');
	assert.equal(vscodePlan.launchMode, 'vscode-desktop');
	assert.equal(vscodePlan.swUrl, '/electron-apps/vscode/app/sw.js');
	assert.equal(vscodePlan.swScope, '/electron-apps/vscode/app/');
	assert.equal(vscodePlan.entryUrl, '/electron-apps/vscode/app/index.html?session=s-vs');
	assert.equal(vscodePlan.requiresHostBridge, true);
	assert.equal(vscodePlan.requiresAsarRuntime, true);

	const claudePlan = resolveElectronAppBootPlan(ELECTRON_WINDOWS_APPS.claude, 's-cl');
	assert.equal(claudePlan.launchMode, 'claude-ion-asar');
	assert.equal(claudePlan.swUrl, '/electron-apps/claude/app/sw.js');
	assert.equal(claudePlan.entryUrl, '/electron-apps/claude/app/index.html?session=s-cl');
	assert.equal(claudePlan.requiresAsarRuntime, true);

	const cursorPlan = resolveElectronAppBootPlan(ELECTRON_WINDOWS_APPS.cursor);
	assert.equal(cursorPlan.launchMode, 'cursor-desktop');
	assert.equal(
		cursorPlan.entryUrl,
		'/electron-apps/cursor/app/out/vs/code/electron-sandbox/workbench/workbench.html'
	);
	assert.equal(cursorPlan.requiresHostBridge, true);

	const opencodePlan = resolveElectronAppBootPlan(ELECTRON_WINDOWS_APPS.opencode, 's-oc');
	assert.equal(opencodePlan.launchMode, 'opencode-asar');
	assert.equal(opencodePlan.entryUrl, '/electron-apps/opencode/app/boot.html?session=s-oc');
	assert.equal(opencodePlan.requiresAsarRuntime, true);

	const agPlan = resolveElectronAppBootPlan(ELECTRON_WINDOWS_APPS.antigravity, 's-ag');
	assert.equal(agPlan.launchMode, 'antigravity-jetski');
	assert.equal(agPlan.entryUrl, '/electron-apps/antigravity/app/index.html?session=s-ag');
	assert.equal(agPlan.requiresHostBridge, true);

	const vesktopPlan = resolveElectronAppBootPlan(ELECTRON_WINDOWS_APPS.vesktop);
	assert.equal(vesktopPlan.launchMode, 'vesktop-asar');
	assert.equal(vesktopPlan.swUrl, null);
	assert.equal(vesktopPlan.requiresAsarRuntime, true);

	// Verify waitForServiceWorkerActive waits for installing -> activated transition.
	const listeners = new Set();
	const fakeWorker = {
		state: 'installing',
		addEventListener(_type, fn) {
			listeners.add(fn);
		},
		removeEventListener(_type, fn) {
			listeners.delete(fn);
		},
	};
	let resolved = false;
	const waitPromise = waitForServiceWorkerActive({ installing: fakeWorker, waiting: null, active: null }, 1000).then(
		() => {
			resolved = true;
		}
	);
	await Promise.resolve();
	assert.equal(resolved, false);
	fakeWorker.state = 'activated';
	for (const fn of [...listeners]) fn();
	await waitPromise;
	assert.equal(resolved, true);
	assert.equal(listeners.size, 0);
});

test('ElectronWindowsHost wires RustCursor across chrome, resize handles, inputs, pointerleave, close, and same-origin iframes', async () => {
	const doc = createMockDocument();
	const screen = doc.createElement('div');
	screen.className = 'vibebox-screen';
	screen.clientWidth = 1280;
	screen.clientHeight = 800;

	const shapeCalls = [];
	const rustCursor = new RustCursor(() => screen, true, true, false, 'win11');
	const origShape = rustCursor.shape.bind(rustCursor);
	rustCursor.shape = (set, name, hidden) => {
		shapeCalls.push({ set, name, hidden });
		return origShape(set, name, hidden);
	};

	const iframeDoc = createMockDocument();
	let launchedAppId = null;
	let mountedIframe = null;
	const host = new ElectronWindowsHost(screen, {
		cursor: rustCursor,
		launchElectronApp: async (appId, api, spec) => {
			launchedAppId = appId;
			api.openWindow({
				title: spec.title,
				render(win) {
					const frame = doc.createElement('iframe');
					frame.setAttribute('sandbox', 'allow-scripts');
					frame.contentDocument = iframeDoc;
					win.content.appendChild(frame);
					mountedIframe = frame;
					return () => {
						frame.remove();
					};
				},
			});
		},
	});

	const handle = host.openApp('claude', 12);
	assert.ok(handle);
	await Promise.resolve();
	await Promise.resolve();

	assert.equal(launchedAppId, 'claude');
	assert.ok(mountedIframe);
	assert.equal(mountedIframe.getAttribute('sandbox'), null);
	assert.equal(
		mountedIframe.getAttribute('allow'),
		'clipboard-read; clipboard-write; fullscreen'
	);
	assert.ok(handle.element.classList.contains('vbe-window'));

	// Edition cursor CSS custom properties are populated on the window element.
	const expectedVars = defaultEditionCursorCssVars(12);
	assert.equal(cursorEraSetForEdition(12), 'win11');
	assert.equal(cursorEraSetForEdition(6), 'xp');
	assert.equal(cursorEraSetForEdition(0), 'win31');
	assert.equal(cursorEraSetForEdition(1), 'win9x');
	assert.equal(cursorEraSetForEdition(4), 'nt4');
	assert.equal(handle.element.style['--vbe-cursor-arrow'], expectedVars.arrow);
	assert.equal(handle.element.style['--vbe-cursor-sizenwse'], expectedVars.sizenwse);

	// Same-origin iframe receives injected Windows edition cursor stylesheet on load.
	mountedIframe.dispatch('load');
	const injectedStyle = iframeDoc.getElementById(IFRAME_CURSOR_STYLE_ID);
	assert.ok(injectedStyle, 'expected Windows cursor stylesheet injected into same-origin iframe');
	assert.ok(injectedStyle.textContent.includes('--vbe-cursor-arrow:'));
	assert.ok(injectedStyle.textContent.includes('/vibedos-boot/cursors-win11/'));

	// Resize handle hover switches RustCursor to exact Windows resize shape and resets on leave.
	const seHandle = findAll(handle.element, (n) => n.dataset?.resizeDir === 'se')[0];
	assert.ok(seHandle);
	assert.equal(cursorShapeForResizeDir('se'), 'sizenwse');
	assert.equal(cursorShapeForResizeDir('ne'), 'sizenesw');
	assert.equal(cursorShapeForResizeDir('e'), 'sizewe');
	assert.equal(cursorShapeForResizeDir('n'), 'sizens');

	seHandle.dispatch('pointerenter');
	assert.equal(host.getActiveCursorShape(), 'sizenwse');
	assert.equal(shapeCalls.at(-1)?.set, 'win11');
	assert.equal(shapeCalls.at(-1)?.name, 'sizenwse');

	// Text input hover switches RustCursor to ibeam.
	const fakeInput = doc.createElement('input');
	fakeInput.type = 'text';
	handle.element.dispatch('pointermove', { target: fakeInput });
	assert.equal(host.getActiveCursorShape(), 'ibeam');
	assert.equal(shapeCalls.at(-1)?.name, 'ibeam');

	// pointerleave resets cleanly to arrow (never stuck on resize or ibeam).
	handle.element.dispatch('pointerleave');
	assert.equal(host.getActiveCursorShape(), 'arrow');
	assert.equal(shapeCalls.at(-1)?.name, 'arrow');

	// Closing a window while hovered on a resize handle also resets cursor cleanly.
	seHandle.dispatch('pointerenter');
	assert.equal(host.getActiveCursorShape(), 'sizenwse');
	handle.close();
	assert.equal(host.getActiveCursorShape(), 'arrow');
	assert.equal(shapeCalls.at(-1)?.name, 'arrow');

	// Verify helper stylesheet builder and direct injection helper.
	const xpCss = buildEditionCursorStylesheet(defaultEditionCursorCssVars(6));
	assert.ok(xpCss.includes('/vibedos-boot/cursors-xp/'));
	const xpDoc = createMockDocument();
	assert.equal(injectWindowsCursorIntoIframe({ contentDocument: xpDoc }, 6), true);
	assert.ok(xpDoc.getElementById(IFRAME_CURSOR_STYLE_ID)?.textContent.includes('cursors-xp'));

	host.dispose();
});

test('vapp-* bundles (vapp-dev-cpp, vapp-notepadpp, vapp-idafree, aliases, and catalog entries) route to real launcher delegate', async () => {
	assert.equal(resolveElectronWindowsApp('vapp-dev-cpp')?.id, 'vapp-dev-cpp');
	assert.equal(resolveElectronWindowsApp('dev-c++')?.id, 'vapp-dev-cpp');
	assert.equal(resolveElectronWindowsApp('dev-cpp')?.id, 'vapp-dev-cpp');
	assert.equal(resolveElectronWindowsApp('vapp-notepadpp')?.id, 'vapp-notepadpp');
	assert.equal(resolveElectronWindowsApp('notepad++')?.id, 'vapp-notepadpp');
	assert.equal(resolveElectronWindowsApp('notepadpp')?.id, 'vapp-notepadpp');
	assert.equal(resolveElectronWindowsApp('vapp-idafree')?.id, 'vapp-idafree');
	assert.equal(resolveElectronWindowsApp('ida free')?.id, 'vapp-idafree');
	assert.equal(resolveElectronWindowsApp('idafree')?.id, 'vapp-idafree');
	assert.equal(resolveVabBundleApp('vapp-winrar')?.id, 'vapp-winrar');
	assert.equal(resolveVabBundleApp('vapp-dev-cpp@win2k')?.id, 'vapp-dev-cpp@win2k');
	assert.equal(resolveElectronWindowsApp('vapp-everything')?.launchMode, 'vab-bundle');

	// Verify real .vab bundle entries exist when public/app-bundles/index.json is present.
	const catalogPath = join(publicDir, 'app-bundles/index.json');
	if (existsSync(catalogPath)) {
		const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
		assert.ok(catalog.bundles['vapp-dev-cpp@win2k'], 'missing vapp-dev-cpp@win2k in app-bundles/index.json');
		assert.ok(catalog.bundles['vapp-notepadpp@win2k'], 'missing vapp-notepadpp@win2k in app-bundles/index.json');
		assert.ok(catalog.bundles['vapp-idafree@win2k'], 'missing vapp-idafree@win2k in app-bundles/index.json');
	}

	const doc = createMockDocument();
	const screen = doc.createElement('div');
	screen.className = 'vibebox-screen';
	screen.clientWidth = 1280;
	screen.clientHeight = 800;

	const launches = [];
	const host = new ElectronWindowsHost(screen, {
		launchElectronApp: async (appId, api, spec) => {
			launches.push({ appId, title: spec.title, launchMode: spec.launchMode });
			api.openWindow({
				title: spec.title,
				render(win) {
					const runner = doc.createElement('div');
					runner.className = 'vo-win32-runner';
					runner.dataset.vabAppId = appId;
					win.content.appendChild(runner);
					return () => runner.remove();
				},
			});
		},
	});

	const cases = [
		['vapp-dev-cpp', 'vapp-dev-cpp', 'Dev-C++', 6, 'vbe-era-winxp'],
		['dev-c++', 'vapp-dev-cpp', 'Dev-C++', 2, 'vbe-era-win9x'],
		['vapp-notepadpp', 'vapp-notepadpp', 'Notepad++', 8, 'vbe-era-win7'],
		['notepad++', 'vapp-notepadpp', 'Notepad++', 11, 'vbe-era-win10'],
		['vapp-idafree', 'vapp-idafree', 'IDA Free', 12, 'vbe-era-win11'],
		['ida free', 'vapp-idafree', 'IDA Free', 6, 'vbe-era-winxp'],
	];

	for (const [input, expectedId, expectedTitle, editionId, expectedChromeClass] of cases) {
		const handle = host.openApp(input, editionId);
		assert.ok(handle, `failed to open ${input}`);
		assert.equal(handle.appId, expectedId);
		assert.ok(handle.element.classList.contains(expectedChromeClass));
		await Promise.resolve();
		await Promise.resolve();
		const last = launches.at(-1);
		assert.equal(last?.appId, expectedId);
		assert.equal(last?.title, expectedTitle);
		assert.equal(last?.launchMode, 'vab-bundle');
		assert.notEqual(last?.title.toLowerCase(), 'notepad');
		assert.equal(findAll(handle.element, (n) => n.classList.contains('vo-win32-runner')).length, 1);
		assert.equal(findAll(handle.element, (n) => n.tagName === 'IFRAME').length, 0);
		handle.close();
	}

	const viaHelper = host.openVabBundleApp('vapp-winrar', 8);
	assert.ok(viaHelper);
	assert.equal(viaHelper.appId, 'vapp-winrar');
	await Promise.resolve();
	await Promise.resolve();
	assert.equal(launches.at(-1)?.appId, 'vapp-winrar');
	viaHelper.close();

	host.dispose();
});

test('ElectronWindowsHost prevents zombie windows on early close and bridges sound + clipboard events safely', async () => {
	const doc = createMockDocument();
	const screen = doc.createElement('div');
	screen.className = 'vibebox-screen';
	screen.clientWidth = 1280;
	screen.clientHeight = 800;

	const sounds = [];
	const copied = [];
	let releaseLauncher = null;
	let renderCalledAfterClose = false;

	const host = new ElectronWindowsHost(screen, {
		onSoundEvent: (ev) => {
			sounds.push(ev);
			if (ev.kind === 'minimize') {
				throw new Error('simulated sound listener error');
			}
		},
		onClipboardCopy: (text, appId) => {
			copied.push({ text, appId });
			if (text === 'boom') {
				throw new Error('simulated clipboard listener error');
			}
		},
		launchElectronApp: async (appId, api, spec) => {
			if (appId === 'vscode') {
				await new Promise((r) => {
					releaseLauncher = r;
				});
				api.openWindow({
					title: spec.title,
					render() {
						renderCalledAfterClose = true;
					},
				});
				return;
			}
			if (appId === 'cursor') {
				throw new Error('simulated launch failure');
			}
			api.openWindow({
				title: spec.title,
				render(win) {
					win.setTitle('Claude Dynamic Title');
					return () => {};
				},
			});
		},
	});

	// 1. Closing a window before async launcher calls api.openWindow must not spawn a zombie window.
	const earlyWin = host.openApp('vscode', 12);
	assert.ok(earlyWin);
	earlyWin.close();
	assert.equal(host.getWindows().length, 0);
	assert.ok(releaseLauncher);
	releaseLauncher();
	await Promise.resolve();
	await Promise.resolve();
	assert.equal(renderCalledAfterClose, false, 'render() must not run for a window closed before mount');
	assert.equal(host.getWindows().length, 0, 'closed window must not respawn as a zombie');

	// 2. Failing launcher resets cursor to arrow, shows error box, and emits error sound event.
	const failWin = host.openApp('cursor', 11);
	assert.ok(failWin);
	await Promise.resolve();
	await Promise.resolve();
	assert.equal(host.getActiveCursorShape(), 'arrow');
	assert.ok(collectText(failWin.element).includes('Failed to start Cursor: simulated launch failure'));
	assert.ok(sounds.some((s) => s.kind === 'error' && s.appId === 'cursor'));
	failWin.close();

	// 3. Sound events, clipboard copy bridging, dynamic minimized pill title, and state notifications.
	const okWin = host.openApp('claude', 12);
	assert.ok(okWin);
	await Promise.resolve();
	await Promise.resolve();

	okWin.element.dispatch('copy', {
		clipboardData: {
			getData(type) {
				return type === 'text/plain' ? 'copied from claude' : '';
			},
		},
	});
	okWin.element.dispatch('copy', {
		clipboardData: {
			getData() {
				return 'boom';
			},
		},
	});
	assert.deepEqual(copied, [
		{ text: 'copied from claude', appId: 'claude' },
		{ text: 'boom', appId: 'claude' },
	]);

	okWin.toggleMaximize();
	okWin.toggleMaximize();
	okWin.minimize();
	const pill = findAll(screen, (n) => n.classList.contains('vbe-min-pill'))[0];
	assert.ok(pill);
	assert.ok(collectText(pill).includes('Claude Dynamic Title'), 'minimized pill should use updated window title');
	okWin.restore();
	okWin.close();

	const kinds = sounds.filter((s) => s.appId === 'claude').map((s) => s.kind);
	assert.deepEqual(kinds, ['open', 'maximize', 'restore', 'minimize', 'restore', 'close']);

	host.dispose();
});

test('ElectronWindowsHost preserves resize cursor during pointer drag, supports link hand cursor, and runs all cleanups on mid-drag close', async () => {
	const doc = createMockDocument();
	const screen = doc.createElement('div');
	screen.className = 'vibebox-screen';
	screen.clientWidth = 1280;
	screen.clientHeight = 800;

	let launcherCleanupRan = false;
	let stateFocusedOnMin = null;
	const host = new ElectronWindowsHost(screen, {
		launchElectronApp: async (_appId, api, spec) => {
			api.openWindow({
				title: spec.title,
				render(win) {
					win.onStateChange((st) => {
						stateFocusedOnMin = st.focused;
					});
					return () => {
						launcherCleanupRan = true;
					};
				},
			});
		},
	});

	const handle = host.openApp('opencode', 12);
	assert.ok(handle);
	await Promise.resolve();
	await Promise.resolve();

	// Hovering a link element switches cursor to hand.
	const fakeLink = doc.createElement('a');
	handle.element.dispatch('pointermove', { target: fakeLink });
	assert.equal(host.getActiveCursorShape(), 'hand');

	// Minimizing notifies state listeners with focused=false even when no other window exists.
	handle.minimize();
	assert.equal(stateFocusedOnMin, false);
	handle.restore();

	// Starting a resize locks cursor shape against body pointermove until resize finishes.
	const seHandle = findAll(handle.element, (n) => n.dataset?.resizeDir === 'se')[0];
	assert.ok(seHandle);
	seHandle.dispatch('pointerdown', { button: 0, clientX: 500, clientY: 500 });
	assert.equal(host.getActiveCursorShape(), 'sizenwse');
	handle.element.dispatch('pointermove', { target: handle.element });
	assert.equal(host.getActiveCursorShape(), 'sizenwse', 'body pointermove must not clobber active resize cursor');

	// Closing mid-resize must run BOTH cleanupResize AND launcherCleanup without skipping due to array splice.
	handle.close();
	assert.equal(launcherCleanupRan, true, 'launcher cleanup must run even when closing mid-resize');
	assert.equal(host.getActiveCursorShape(), 'arrow');

	host.dispose();
});

test('ElectronWindowsHost notifies onWindowCreated and onWindowFocused for child windows (e.g. Minecraft 1.12.2 spawned by Prism Launcher) so z-order switches cleanly', async () => {
	const doc = createMockDocument();
	const screen = doc.createElement('div');
	screen.className = 'vibebox-screen';
	screen.clientWidth = 1280;
	screen.clientHeight = 800;

	const createdIds = [];
	const focusedIds = [];
	let launchGameFn = null;

	const host = new ElectronWindowsHost(screen, {
		onWindowCreated: (handle) => {
			createdIds.push(handle.id);
		},
		onWindowFocused: (winId) => {
			focusedIds.push(winId);
		},
		launchElectronApp: async (_appId, api) => {
			api.openWindow({
				title: 'Minecraft Launcher',
				render: () => {
					launchGameFn = () =>
						api.openWindow({
							title: 'Minecraft 1.12.2',
							render: () => () => {},
						});
					return () => {};
				},
			});
		},
	});

	const launcher = host.openApp('prism-launcher', 12);
	assert.ok(launcher);
	await Promise.resolve();
	await Promise.resolve();
	assert.equal(typeof launchGameFn, 'function');

	// Spawn child window (Minecraft 1.12.2) from the launcher's embedded DesktopAPI.
	const mcWin = launchGameFn();
	assert.ok(mcWin);
	assert.equal(createdIds.length, 2, 'both launcher and child Minecraft 1.12.2 must fire onWindowCreated');
	const handles = host.getHandles();
	assert.equal(handles.length, 2);
	const mcHandle = handles.find((h) => h.id !== launcher.id);
	assert.ok(mcHandle);
	assert.equal(focusedIds.at(-1), mcHandle.id);

	// Initially Minecraft 1.12.2 is on top of the launcher.
	assert.ok(
		Number(mcHandle.element.style.zIndex) > Number(launcher.element.style.zIndex),
		'newly spawned Minecraft 1.12.2 should start above launcher'
	);

	// Focusing the launcher MUST notify onWindowFocused and raise launcher strictly above Minecraft 1.12.2.
	launcher.focus();
	assert.equal(focusedIds.at(-1), launcher.id);
	assert.ok(
		Number(launcher.element.style.zIndex) > Number(mcHandle.element.style.zIndex),
		`expected launcher z (${launcher.element.style.zIndex}) > mc z (${mcHandle.element.style.zIndex}) after focusing launcher`
	);

	// Focusing Minecraft 1.12.2 again raises it back above the launcher.
	mcHandle.focus();
	assert.equal(focusedIds.at(-1), mcHandle.id);
	assert.ok(
		Number(mcHandle.element.style.zIndex) > Number(launcher.element.style.zIndex),
		'focusing Minecraft 1.12.2 must raise it back above launcher'
	);

	host.dispose();
});

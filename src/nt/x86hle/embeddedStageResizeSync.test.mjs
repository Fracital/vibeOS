import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import test from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		const clean = specifier.split('?')[0];
		if (clean.endsWith('.css') || specifier.includes('?raw') || specifier.includes('?inline')) {
			return { shortCircuit: true, url: 'data:text/javascript,export default "";' };
		}
		if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
			const dir = path.dirname(new URL(context.parentURL).pathname);
			if (clean.endsWith('.js')) {
				const jsPath = path.resolve(dir, clean);
				const tsPath = path.resolve(dir, clean.slice(0, -3) + '.ts');
				if (!fs.existsSync(jsPath) && fs.existsSync(tsPath)) {
					return next(clean.slice(0, -3) + '.ts', context);
				}
			}
			if (!/\.[a-z0-9]+$/i.test(clean)) {
				const base = path.resolve(dir, clean);
				if (fs.existsSync(base + '.ts')) {
					return next(clean + '.ts', context);
				}
				if (fs.existsSync(path.join(base, 'index.ts'))) {
					return next(clean + '/index.ts', context);
				}
			}
		}
		return next(specifier, context);
	},
});

const {
	createEmbeddedStageResizeSync,
	getVibeStudioThemePalette,
	resolveHostStudioTheme,
} = await import('./htmlRenderer.ts');

function createMockStyle() {
	const props = new Map();
	return {
		colorScheme: '',
		setProperty(name, value) {
			props.set(name, String(value));
		},
		getPropertyValue(name) {
			return props.get(name) ?? '';
		},
	};
}

function createMockMediaQuery(query) {
	const listeners = new Set();
	return {
		media: query,
		matches: false,
		addEventListener(type, fn) {
			if (type === 'change') listeners.add(fn);
		},
		removeEventListener(type, fn) {
			if (type === 'change') listeners.delete(fn);
		},
		fire() {
			for (const fn of [...listeners]) fn({ matches: this.matches, media: query });
		},
		listenerCount() {
			return listeners.size;
		},
	};
}

test('createEmbeddedStageResizeSync tracks devicePixelRatio, re-arms resolution media queries, and hooks __vibeStudioResize', async () => {
	const prevRO = globalThis.ResizeObserver;
	const prevMO = globalThis.MutationObserver;
	const prevWin = globalThis.window;

	const winListeners = new Map();
	const mediaQueries = new Map();
	const priorHostResizeCalls = [];
	const priorHostResize = (w, h, dpr) => {
		priorHostResizeCalls.push([w, h, dpr]);
	};

	let roDisconnected = false;
	globalThis.ResizeObserver = class FakeResizeObserver {
		observe() {}
		disconnect() {
			roDisconnected = true;
		}
	};
	globalThis.MutationObserver = class FakeMutationObserver {
		observe() {}
		disconnect() {}
	};

	const mockWin = {
		devicePixelRatio: 2,
		__vibeStudioResize: priorHostResize,
		addEventListener(type, fn) {
			if (!winListeners.has(type)) winListeners.set(type, new Set());
			winListeners.get(type).add(fn);
		},
		removeEventListener(type, fn) {
			winListeners.get(type)?.delete(fn);
		},
		matchMedia(query) {
			const mq = createMockMediaQuery(query);
			mediaQueries.set(query, mq);
			return mq;
		},
	};
	globalThis.window = mockWin;

	try {
		let stageRect = { left: 0, top: 0, width: 1440, height: 900 };
		const stage = {
			dataset: {},
			style: createMockStyle(),
			getBoundingClientRect: () => ({ ...stageRect, right: stageRect.width, bottom: stageRect.height }),
			ownerDocument: {
				defaultView: mockWin,
				documentElement: { dataset: {} },
			},
		};

		let mainW = 1024;
		let mainH = 708;
		const resizeCalls = [];
		const applied = [];

		const kernel = {
			async resizePrimaryWindow(w, h) {
				resizeCalls.push([w, h]);
				mainW = w;
				mainH = h;
			},
			getWindowTreeSnapshot() {
				return {
					windows: [
						{
							hwnd: 0x10024,
							parentHwnd: 0,
							className: 'Qt5159QWindowIcon',
							text: 'Roblox Studio',
							visible: true,
							style: 0x9ecf0000,
							rect: { left: 0, top: 0, right: mainW, bottom: mainH },
							clientRect: { left: 0, top: 0, right: mainW, bottom: mainH },
							children: [],
						},
					],
				};
			},
		};

		const renderer = {
			renderWindowTree() {},
			recenterEmbeddedWindows() {},
		};

		const sync = createEmbeddedStageResizeSync({
			stage,
			kernel,
			renderer,
			onResizeApplied: (res) => applied.push(res),
		});

		const mq2 = mediaQueries.get('(resolution: 2dppx)');
		assert.ok(mq2, 'resolution media query armed for initial DPR=2');
		assert.equal(mq2.listenerCount(), 1);

		sync.syncNow();
		await new Promise((r) => setTimeout(r, 10));

		assert.deepEqual(resizeCalls, [[1440, 900]]);
		assert.equal(applied.length, 1);
		assert.equal(applied[0].devicePixelRatio, 2);
		assert.equal(applied[0].pixelWidth, 2880);
		assert.equal(applied[0].pixelHeight, 1800);
		assert.equal(stage.dataset.dpr, '2');
		assert.equal(stage.dataset.pixelWidth, '2880');
		assert.equal(stage.dataset.pixelHeight, '1800');
		assert.equal(stage.style.getPropertyValue('--w32-dpr'), '2');

		// Change DPR to 1.5 without changing CSS stage dimensions.
		mockWin.devicePixelRatio = 1.5;
		mq2.fire();
		await new Promise((r) => setTimeout(r, 10));

		assert.equal(mq2.listenerCount(), 0, 'previous resolution listener detached on DPR change');
		const mq15 = mediaQueries.get('(resolution: 1.5dppx)');
		assert.ok(mq15, 'resolution media query re-armed for DPR=1.5');
		assert.equal(mq15.listenerCount(), 1);
		assert.equal(resizeCalls.length, 2, 'DPR change triggers resync even with identical CSS size');
		assert.equal(applied[1].devicePixelRatio, 1.5);
		assert.equal(applied[1].pixelWidth, 2160);
		assert.equal(applied[1].pixelHeight, 1350);
		assert.equal(stage.dataset.dpr, '1.5');

		// Host studio.astro window.__vibeStudioResize hook chains prior handler and syncs stage.
		stageRect = { left: 0, top: 0, width: 1280, height: 720 };
		mockWin.devicePixelRatio = 1.25;
		mockWin.__vibeStudioResize(1280, 720, 1.25);
		await new Promise((r) => setTimeout(r, 10));

		assert.deepEqual(priorHostResizeCalls, [[1280, 720, 1.25]]);
		assert.deepEqual(resizeCalls[2], [1280, 720]);
		assert.equal(applied[2].devicePixelRatio, 1.25);
		assert.equal(applied[2].pixelWidth, 1600);
		assert.equal(applied[2].pixelHeight, 900);

		sync.dispose();
		assert.equal(roDisconnected, true);
		assert.equal(mockWin.__vibeStudioResize, priorHostResize, 'prior __vibeStudioResize restored on dispose');
		assert.equal(mediaQueries.get('(resolution: 1.25dppx)')?.listenerCount(), 0);
	} finally {
		globalThis.ResizeObserver = prevRO;
		globalThis.MutationObserver = prevMO;
		globalThis.window = prevWin;
	}
});

test('createEmbeddedStageResizeSync syncs __vibeStudioTheme dark/light palette on init and live changes', () => {
	const prevRO = globalThis.ResizeObserver;
	const prevMO = globalThis.MutationObserver;
	const prevWin = globalThis.window;
	const prevGlobalTheme = globalThis.__vibeStudioTheme;

	let moCallback = null;
	let moDisconnected = false;
	const mediaQueries = new Map();

	globalThis.ResizeObserver = class FakeResizeObserver {
		observe() {}
		disconnect() {}
	};
	globalThis.MutationObserver = class FakeMutationObserver {
		constructor(cb) {
			moCallback = cb;
		}
		observe() {}
		disconnect() {
			moDisconnected = true;
		}
	};

	const mockWin = {
		devicePixelRatio: 1,
		__vibeStudioTheme: 'dark',
		addEventListener() {},
		removeEventListener() {},
		matchMedia(query) {
			const mq = createMockMediaQuery(query);
			mediaQueries.set(query, mq);
			return mq;
		},
	};
	globalThis.window = mockWin;

	try {
		const docEl = { dataset: { studioTheme: 'dark' } };
		const stage = {
			dataset: {},
			style: createMockStyle(),
			getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 }),
			ownerDocument: {
				defaultView: mockWin,
				documentElement: docEl,
			},
		};

		const rendererThemes = [];
		const themeEvents = [];
		const sync = createEmbeddedStageResizeSync({
			stage,
			kernel: {
				async resizePrimaryWindow() {},
				getWindowTreeSnapshot: () => ({ windows: [] }),
			},
			renderer: {
				renderWindowTree() {},
				recenterEmbeddedWindows() {},
				setStudioTheme(theme) {
					rendererThemes.push(theme);
				},
			},
			onThemeChange: (palette) => themeEvents.push(palette),
		});

		assert.equal(stage.dataset.studioTheme, 'dark');
		assert.equal(stage.style.colorScheme, 'dark');
		assert.equal(stage.style.getPropertyValue('--studio-bg'), '#2E2E2E');
		assert.equal(stage.style.getPropertyValue('--studio-fg'), '#FFFFFF');
		assert.equal(stage.style.getPropertyValue('--studio-muted'), '#AAAAAA');
		assert.equal(stage.style.getPropertyValue('--w32-face'), '#2E2E2E');
		assert.deepEqual(rendererThemes, ['dark']);
		assert.deepEqual(themeEvents, [getVibeStudioThemePalette('dark')]);

		// Simulate studio.astro switching live to light theme.
		mockWin.__vibeStudioTheme = 'light';
		docEl.dataset.studioTheme = 'light';
		moCallback();

		assert.equal(stage.dataset.studioTheme, 'light');
		assert.equal(stage.style.colorScheme, 'light');
		assert.equal(stage.style.getPropertyValue('--studio-bg'), '#FFFFFF');
		assert.equal(stage.style.getPropertyValue('--studio-fg'), '#191919');
		assert.equal(stage.style.getPropertyValue('--studio-muted'), '#B8B8B8');
		assert.equal(stage.style.getPropertyValue('--w32-face'), '#FFFFFF');
		assert.deepEqual(rendererThemes, ['dark', 'light']);
		assert.deepEqual(themeEvents[1], getVibeStudioThemePalette('light'));

		// Simulate prefers-color-scheme media query toggling back to dark.
		mockWin.__vibeStudioTheme = 'dark';
		docEl.dataset.studioTheme = 'dark';
		const schemeMq = mediaQueries.get('(prefers-color-scheme: dark)');
		assert.ok(schemeMq, 'prefers-color-scheme watcher registered');
		schemeMq.fire();
		assert.equal(stage.dataset.studioTheme, 'dark');
		assert.deepEqual(rendererThemes, ['dark', 'light', 'dark']);

		sync.dispose();
		assert.equal(moDisconnected, true);
		assert.equal(schemeMq.listenerCount(), 0);
	} finally {
		globalThis.ResizeObserver = prevRO;
		globalThis.MutationObserver = prevMO;
		globalThis.window = prevWin;
		if (prevGlobalTheme === undefined) {
			delete globalThis.__vibeStudioTheme;
		} else {
			globalThis.__vibeStudioTheme = prevGlobalTheme;
		}
	}
});

test('resolveHostStudioTheme falls back from window to globalThis to documentElement dataset', () => {
	const prevGlobalTheme = globalThis.__vibeStudioTheme;
	try {
		delete globalThis.__vibeStudioTheme;
		assert.equal(resolveHostStudioTheme(null, null), null);
		assert.equal(
			resolveHostStudioTheme(
				{ __vibeStudioTheme: 'DARK' },
				{ documentElement: { dataset: { studioTheme: 'light' } } },
			),
			'dark',
		);
		globalThis.__vibeStudioTheme = 'light';
		assert.equal(
			resolveHostStudioTheme({}, { documentElement: { dataset: { studioTheme: 'dark' } } }),
			'light',
		);
		delete globalThis.__vibeStudioTheme;
		assert.equal(
			resolveHostStudioTheme({}, { documentElement: { dataset: { studioTheme: 'dark' } } }),
			'dark',
		);
	} finally {
		if (prevGlobalTheme === undefined) {
			delete globalThis.__vibeStudioTheme;
		} else {
			globalThis.__vibeStudioTheme = prevGlobalTheme;
		}
	}
});

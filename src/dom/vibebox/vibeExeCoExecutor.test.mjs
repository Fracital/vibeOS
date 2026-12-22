import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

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
		if (url.split('?')[0].endsWith('.css')) {
			return { format: 'module', shortCircuit: true, source: 'export default "";' };
		}
		return next(url, context);
	},
});

globalThis.window ??= globalThis;
globalThis.document ??= { createElement: () => ({}), addEventListener: () => {}, removeEventListener: () => {} };
if (typeof globalThis.localStorage === 'undefined') {
	const store = new Map();
	globalThis.localStorage = {
		getItem: (k) => (store.has(k) ? store.get(k) : null),
		setItem: (k, v) => {
			store.set(String(k), String(v));
		},
		removeItem: (k) => {
			store.delete(k);
		},
		clear: () => {
			store.clear();
		},
	};
}

function withForcedX86(fn) {
	const prev = globalThis.localStorage.getItem('vibebox.forceX86Emulation');
	globalThis.localStorage.setItem('vibebox.forceX86Emulation', '1');
	const restore = () => {
		if (prev === null) globalThis.localStorage.removeItem('vibebox.forceX86Emulation');
		else globalThis.localStorage.setItem('vibebox.forceX86Emulation', prev);
	};
	return Promise.resolve()
		.then(fn)
		.finally(restore);
}

const {
	VibeExeCoExecutor,
	CORE_LOCKSTEP_EXE_TARGETS,
	RUST_PORT_PRIMARY_SHELL_EXES,
	PROVISIONAL_FAKE_IMPL,
	VIBEDOS_BUGCHECK_STOP_CODE,
	VIBEDOS_BUGCHECK_NAME,
	getExeLockstepTarget,
	isRustPortPrimaryExe,
	isProvisionalFakeImpl,
	normalizeExeFrameRgba,
	resolveWin32KeyCode,
	resolveExeBundle,
	compatProfileForEdition,
	parseCoExecEventsJson,
} = await import('./vibeExeCoExecutor.ts');
const { VibeNativeWinSession } = await import('./vibeNativeWinSession.ts');

const publicDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../public');
const realBundleIndexPath = join(publicDir, 'app-bundles', 'index.json');
const realBundleIndex = existsSync(realBundleIndexPath)
	? JSON.parse(readFileSync(realBundleIndexPath, 'utf8'))
	: null;

test('VibeExeCoExecutor and VibeNativeWinSession enable real-EXE co-execution by default', () => {
	const coExec = new VibeExeCoExecutor({
		onSurface: () => {},
		loadBundleIndex: async () => realBundleIndex,
	});
	assert.equal(coExec.enabled, true);
	assert.equal(coExec.exeReplacementDefault, true);
	assert.equal(coExec.getActiveSessions().size, 0);
	coExec.dispose();

	const session = new VibeNativeWinSession({
		id: 'test-coexec-default',
		name: 'Windows XP',
		presetKey: 'vibedos-winxp',
		osFamily: 'winxp',
		memoryMb: 512,
		cpuCount: 2,
		audioEnabled: false,
	});
	assert.equal(session.exeReplacementDefault, true);
	assert.equal(session.getExeCoExecutor().enabled, true);
	assert.equal(session.getExeCoExecutor().exeReplacementDefault, true);
});

test('resolveExeBundle resolves real .vab bundles for inbox and 3rd-party EXEs with edition fallbacks', (t) => {
	if (!realBundleIndex) {
		t.skip('public/app-bundles/index.json is gitignored and absent in this worktree');
		return;
	}
	const targets = [
		{ exe: 'notepad.exe', edition: 'winxp', expectMatch: /notepad@/ },
		{ exe: 'notepad.exe', edition: 'win10', expectMatch: /^win10-notepad@win10$/ },
		{ exe: 'calc.exe', edition: 'winxp', expectMatch: /calc@/ },
		{ exe: 'calc.exe', edition: 'win7', expectMatch: /^win7-calc@win7$/ },
		{ exe: 'mspaint.exe', edition: 'winxp', expectMatch: /mspaint@winxp$/ },
		{ exe: 'taskmgr.exe', edition: 'winxp', expectMatch: /taskmgr@winxp$/ },
		{ exe: 'devcpp.exe', edition: 'winxp', expectMatch: /^vapp-dev-cpp@win2k$/ },
		{ exe: 'notepad++.exe', edition: 'winxp', expectMatch: /^vapp-notepadpp@win2k$/ },
		{ exe: 'audacity.exe', edition: 'winxp', expectMatch: /^vapp-audacity@win2k$/ },
		{ exe: 'winmine.exe', edition: 'winxp', expectMatch: /winmine@winxp$/ },
	];

	for (const tc of targets) {
		const resolved = resolveExeBundle(tc.exe, undefined, tc.edition, realBundleIndex);
		assert.ok(resolved, `expected real .vab bundle for ${tc.exe} (${tc.edition})`);
		assert.match(
			resolved.bundleKey,
			tc.expectMatch,
			`unexpected bundle key ${resolved.bundleKey} for ${tc.exe} (${tc.edition})`
		);
		assert.ok(resolved.entry.url.endsWith('.vab'), `expected .vab URL for ${resolved.bundleKey}`);
		const diskPath = join(publicDir, resolved.entry.url.replace(/^\/+/, ''));
		assert.equal(existsSync(diskPath), true, `missing .vab file on disk: ${diskPath}`);
	}

	// Explicit bundleId takes precedence.
	const explicit = resolveExeBundle('notepad.exe', 'win7-notepad@win7', 'winxp', realBundleIndex);
	assert.equal(explicit?.bundleKey, 'win7-notepad@win7');

	// Full Windows path normalization works.
	const fullPath = resolveExeBundle('C:\\WINDOWS\\system32\\MSPAINT.EXE', undefined, 'win10', realBundleIndex);
	assert.ok(fullPath);
	assert.match(fullPath.bundleKey, /mspaint@winxp$/);
});

test('lockstep open -> frame callback -> setExeSurface -> pointer/key/resize forwarding -> close cleanup', async (t) => {
	if (!realBundleIndex) {
		t.skip('public/app-bundles/index.json is gitignored and absent in this worktree');
		return;
	}
	const surfaces = [];
	const cleared = [];
	if (!realBundleIndex) {
		return;
	}
	const spawned = [];

	let releaseBoot = null;
	const bootGate = new Promise((resolve) => {
		releaseBoot = resolve;
	});

	const executor = new VibeExeCoExecutor({
		edition: 'winxp',
		loadBundleIndex: async () => realBundleIndex,
		onSurface: (winId, rgba, width, height) => {
			surfaces.push({ winId, width, height, byteLength: rgba.byteLength, firstPixel: Array.from(rgba.slice(0, 4)) });
		},
		onClearSurface: (winId) => {
			cleared.push(winId);
		},
		spawnBackend: async (req) => {
			await bootGate;
			const pointerLog = [];
			const keyLog = [];
			const resizeLog = [];
			let disposed = false;

			const record = {
				req,
				pointerLog,
				keyLog,
				resizeLog,
				isDisposed: () => disposed,
				emitFrame: (w, h, rgbaFill) => {
					const rgba = new Uint8Array(w * h * 4);
					for (let i = 0; i < rgba.length; i += 4) {
						rgba[i] = rgbaFill[0];
						rgba[i + 1] = rgbaFill[1];
						rgba[i + 2] = rgbaFill[2];
						rgba[i + 3] = rgbaFill[3];
					}
					req.onFrame(rgba, w, h);
				},
			};
			spawned.push(record);

			return {
				sendPointer: (ev) => pointerLog.push(ev),
				sendKey: (ev) => keyLog.push(ev),
				resize: (width, height) => resizeLog.push({ width, height }),
				dispose: () => {
					disposed = true;
				},
			};
		},
	});

	// Poll open + early pointer event (buffered while async boot is in flight).
	const initialCount = executor.pollAndProcess(
		JSON.stringify([
			{ type: 'open', win_id: 7, exe: 'devcpp.exe', edition: 'winxp', width: 640, height: 480 },
			{ type: 'pointer', win_id: 7, kind: 'move', x: 12, y: 34, buttons: 0 },
		])
	);
	assert.equal(initialCount, 2);
	assert.equal(executor.getActiveSessions().size, 1);

	// Complete async boot and flush microtasks.
	releaseBoot();
	await new Promise((r) => setTimeout(r, 10));

	assert.equal(spawned.length, 1);
	assert.equal(spawned[0].req.resolved.bundleKey, 'vapp-dev-cpp@win2k');
	// Buffered early pointer event was replayed in lockstep once booted.
	assert.equal(spawned[0].pointerLog.length, 1);
	assert.deepEqual(
		{ x: spawned[0].pointerLog[0].x, y: spawned[0].pointerLog[0].y, kind: spawned[0].pointerLog[0].kind },
		{ x: 12, y: 34, kind: 'move' }
	);

	// Emit a real .exe GDI framebuffer frame -> triggers onSurface(winId, rgba, w, h).
	spawned[0].emitFrame(4, 3, [0x11, 0x22, 0x33, 0xff]);
	assert.equal(surfaces.length, 1);
	assert.deepEqual(surfaces[0], {
		winId: 7,
		width: 4,
		height: 3,
		byteLength: 48,
		firstPixel: [0x11, 0x22, 0x33, 0xff],
	});
	assert.equal(executor.getSession(7)?.framesReceived, 1);
	assert.equal(executor.getSession(7)?.status, 'running');

	// Forward live pointer, key, and resize events in lockstep.
	const liveCount = executor.pollAndProcess(
		JSON.stringify({
			events: [
				{ type: 'pointer', winId: 7, kind: 'ldown', x: 100, y: 80, buttons: 1 },
				{ type: 'key', winId: 7, kind: 'down', keyCode: 0x41, pressed: true },
				{ type: 'resize', winId: 7, width: 800, height: 600 },
			],
		})
	);
	assert.equal(liveCount, 3);
	assert.equal(spawned[0].pointerLog.length, 2);
	assert.equal(spawned[0].keyLog.length, 1);
	assert.equal(spawned[0].keyLog[0].keyCode, 0x41);
	assert.deepEqual(spawned[0].resizeLog, [{ width: 800, height: 600 }]);

	// Close deterministically disposes the backend, clears surface, and removes session.
	assert.equal(executor.pollAndProcess(JSON.stringify([{ type: 'close', winId: 7 }])), 1);
	assert.equal(spawned[0].isDisposed(), true);
	assert.deepEqual(cleared, [7]);
	assert.equal(executor.getActiveSessions().size, 0);

	// Late frames after close are ignored.
	spawned[0].emitFrame(4, 3, [0xff, 0x00, 0x00, 0xff]);
	assert.equal(surfaces.length, 1);

	executor.dispose();
});

test('VibeNativeWinSession wires WASM poll_exe_events and set_exe_surface into repaint and disposes on stop/destroy', async (t) => {
	if (!realBundleIndex) {
		t.skip('public/app-bundles/index.json is gitignored and absent in this worktree');
		return;
	}
	const session = new VibeNativeWinSession({
		id: 'test-wasm-coexec',
		name: 'Windows XP',
		presetKey: 'vibedos-winxp',
		osFamily: 'winxp',
		memoryMb: 512,
		cpuCount: 2,
		audioEnabled: false,
	});

	const mem = new WebAssembly.Memory({ initial: 64 });
	let allocCursor = 1024;
	const setSurfaceCalls = [];
	const clearSurfaceCalls = [];
	let renderCalls = 0;
	let putImageCalls = 0;
	let pendingEventsJson = JSON.stringify([{ type: 'open', winId: 3, exe: 'notepad.exe', edition: 'winxp' }]);

	const prevImageData = globalThis.ImageData;
	globalThis.ImageData = class FakeImageData {
		constructor(data, width, height) {
			this.data = data;
			this.width = width;
			this.height = height;
		}
	};

	try {
		session.wasm = {
			memory: mem,
			vibe_alloc: (len) => {
				const ptr = allocCursor;
				allocCursor += Math.max(16, (len + 15) & ~15);
				return ptr;
			},
			vibe_free: () => {},
			vibe_native_win_width: () => 320,
			vibe_native_win_height: () => 240,
			vibe_native_win_render: () => {
				renderCalls++;
				return 16;
			},
			vibe_native_win_launch: () => 101,
			vibe_native_win_destroy: () => {},
			vibe_native_win_poll_exe_events: (_h, outPtr, maxLen) => {
				if (!pendingEventsJson) return 0;
				const enc = new TextEncoder().encode(pendingEventsJson);
				pendingEventsJson = '';
				const n = Math.min(enc.byteLength, maxLen);
				new Uint8Array(mem.buffer, outPtr, n).set(enc.subarray(0, n));
				return n;
			},
			vibe_native_win_set_exe_surface: (_h, winId, ptr, w, h) => {
				const slice = new Uint8Array(mem.buffer, ptr, w * h * 4).slice();
				setSurfaceCalls.push({ winId, w, h, firstPixel: Array.from(slice.slice(0, 4)) });
				return 0;
			},
			vibe_native_win_clear_exe_surface: (_h, winId) => {
				clearSurfaceCalls.push(winId);
				return 0;
			},
		};
		session.handle = 1;
		session.canvas = { width: 320, height: 240 };
		session.ctx = {
			putImageData: () => {
				putImageCalls++;
			},
		};

		// Inject a deterministic co-exec backend onto the session's default exeCoExecutor.
		let emitFrame = null;
		let backendDisposed = false;
		const coExec = session.getExeCoExecutor();
		coExec.loadBundleIndexFn = async () => realBundleIndex;
		coExec.spawnBackendFn = async (req) => {
			emitFrame = (rgba, w, h) => req.onFrame(rgba, w, h);
			return {
				sendPointer: () => {},
				sendKey: () => {},
				resize: () => {},
				dispose: () => {
					backendDisposed = true;
				},
			};
		};

		await withForcedX86(async () => {
			const pid = await session.launchNativeCommand('notepad.exe');
			assert.equal(pid, 101);
			await new Promise((r) => setTimeout(r, 10));

			assert.equal(typeof emitFrame, 'function');
			const frame = new Uint8Array(2 * 2 * 4);
			frame.set([0xde, 0xad, 0xbe, 0xff], 0);
			emitFrame(frame, 2, 2);

			assert.equal(setSurfaceCalls.length, 1);
			assert.deepEqual(setSurfaceCalls[0], {
				winId: 3,
				w: 2,
				h: 2,
				firstPixel: [0xde, 0xad, 0xbe, 0xff],
			});
			assert.ok(renderCalls >= 2, 'expected repaint after setExeSurface');
			assert.ok(putImageCalls >= 2, 'expected canvas putImageData after setExeSurface');
		});

		await session.stop();
		assert.equal(backendDisposed, true);
		assert.deepEqual(clearSurfaceCalls, [3]);
		assert.equal(coExec.getActiveSessions().size, 0);
	} finally {
		globalThis.ImageData = prevImageData;
	}
});

test('parseCoExecEventsJson handles malformed input gracefully', () => {
	assert.deepEqual(parseCoExecEventsJson(''), []);
	assert.deepEqual(parseCoExecEventsJson(null), []);
	assert.deepEqual(parseCoExecEventsJson('{not json'), []);
	assert.deepEqual(parseCoExecEventsJson('[{"type":"unknown","winId":1}]'), []);
});

test('msedge.exe and all core Windows EXEs are registered as PROVISIONAL_FAKE_IMPL lockstep targets', () => {
	const requiredExes = [
		'msedge.exe',
		'explorer.exe',
		'notepad.exe',
		'calc.exe',
		'mspaint.exe',
		'taskmgr.exe',
		'cmd.exe',
		'control.exe',
		'regedit.exe',
		'wordpad.exe',
	];
	for (const exe of requiredExes) {
		const target = getExeLockstepTarget(exe);
		assert.ok(target, `expected lockstep target registration for ${exe}`);
		assert.equal(target.implementationStatus, PROVISIONAL_FAKE_IMPL);
		assert.equal(isProvisionalFakeImpl(exe), true);
	}
	// Every entry in CORE_LOCKSTEP_EXE_TARGETS must start as PROVISIONAL_FAKE_IMPL.
	for (const target of CORE_LOCKSTEP_EXE_TARGETS) {
		assert.equal(target.implementationStatus, PROVISIONAL_FAKE_IMPL);
	}
	// Unknown Windows EXEs are also assumed provisional fake until verified.
	assert.equal(isProvisionalFakeImpl('some_unverified_app.exe'), true);

	// Built-in Windows EXEs (such as msedge.exe) must never be hijacked into fake vapp-* replacement bundles.
	if (realBundleIndex) {
		const edgeResolved = resolveExeBundle('msedge.exe', undefined, 'win10', realBundleIndex);
		assert.equal(edgeResolved, null, 'msedge.exe must not be hijacked into vapp-internet-explorer@win2k');
	}
});

test('strict-parity mode fires VibeDosBugCheck 0x000000E7 on UI/API/state divergence, supports push-past, and ranks routines', () => {
	const emitted = [];
	const pushed = [];
	const coExec = new VibeExeCoExecutor({
		edition: 'win10',
		strictParityMode: true,
		onSurface: () => {},
		onBugCheck: (bc) => emitted.push(bc),
		onBugCheckPushedPast: (bc) => pushed.push(bc),
	});

	// 1. UI surface divergence on msedge.exe chrome
	const realSurface = {
		width: 4,
		height: 4,
		rgba: new Uint8Array(4 * 4 * 4).fill(240),
		routineName: 'EdgeChrome::PaintTitleBarAndTabStrip',
	};
	const fakeSurface = {
		width: 4,
		height: 4,
		rgba: new Uint8Array(4 * 4 * 4).fill(20),
		routineName: 'EdgeChrome::PaintTitleBarAndTabStrip',
	};
	const uiBc = coExec.checkUiSurfaceParity(1, realSurface, fakeSurface, 'msedge.exe');
	assert.ok(uiBc);
	assert.equal(uiBc.stopCode, VIBEDOS_BUGCHECK_STOP_CODE);
	assert.equal(uiBc.bugCheckName, VIBEDOS_BUGCHECK_NAME);
	assert.equal(uiBc.exeName, 'msedge.exe');
	assert.equal(uiBc.divergenceKind, 'ui');
	assert.equal(uiBc.implementationStatus, PROVISIONAL_FAKE_IMPL);
	assert.ok(uiBc.divergenceScore > 50);

	// 2. Win32 API sequence divergence on msedge.exe omnibox/window creation
	const apiBc = coExec.checkApiSequenceParity(1, 'msedge.exe', {
		routineName: 'Win32::CreateWindowExW',
		expectedCalls: ['RegisterClassExW', 'CreateWindowExW', 'DwmExtendFrameIntoClientArea'],
		actualCalls: ['RegisterClassExW', 'StubPaintChrome'],
	});
	assert.ok(apiBc);
	assert.equal(apiBc.stopCode, '0x000000E7');
	assert.equal(apiBc.divergenceKind, 'api');

	// 3. Repeat UI divergence so EdgeChrome ranks #1
	const uiBc2 = coExec.checkUiSurfaceParity(1, realSurface, fakeSurface, 'msedge.exe');
	assert.ok(uiBc2);

	// 4. State divergence on notepad.exe
	const stateBc = coExec.checkStateParity(2, 'notepad.exe', {
		routineName: 'NotepadMenu::DispatchMenuCommand',
		expectedState: 'menu=File',
		actualState: 'menu=none',
		divergenceScore: 40,
	});
	assert.ok(stateBc);
	assert.equal(stateBc.divergenceKind, 'state');

	assert.equal(emitted.length, 4);
	assert.equal(coExec.getBugCheckHistory().length, 4);

	// Push past active bugcheck without losing session
	const dismissed = coExec.pushPastBugCheck();
	assert.ok(dismissed);
	assert.equal(dismissed.pushedPast, true);
	assert.equal(pushed.length, 1);

	// Ranked diverging routines should sort highest totalScore first
	const ranked = coExec.getRankedDivergingRoutines();
	assert.equal(ranked.length, 3);
	assert.equal(ranked[0].exeName, 'msedge.exe');
	assert.equal(ranked[0].routineName, 'EdgeChrome::PaintTitleBarAndTabStrip');
	assert.equal(ranked[0].count, 2);

	coExec.dispose();
});

test('VibeNativeWinSession renders authentic vibeDOS BSOD overlay on parity divergence and clears it on push-past', () => {
	const makeMockEl = (tag) => {
		const attrs = {};
		const listeners = {};
		const children = [];
		const el = {
			tagName: tag.toUpperCase(),
			className: '',
			textContent: '',
			type: '',
			style: {},
			children,
			parentNode: null,
			setAttribute(k, v) {
				attrs[k] = String(v);
			},
			getAttribute(k) {
				return attrs[k] ?? null;
			},
			appendChild(child) {
				child.parentNode = el;
				children.push(child);
				return child;
			},
			removeChild(child) {
				const idx = children.indexOf(child);
				if (idx >= 0) children.splice(idx, 1);
				child.parentNode = null;
				return child;
			},
			remove() {
				if (el.parentNode) el.parentNode.removeChild(el);
			},
			addEventListener(type, fn) {
				listeners[type] = listeners[type] || [];
				listeners[type].push(fn);
			},
			click() {
				for (const fn of listeners.click || []) fn();
			},
		};
		return el;
	};

	const prevDoc = globalThis.document;
	globalThis.document = {
		createElement: (tag) => makeMockEl(tag),
		addEventListener: () => {},
		removeEventListener: () => {},
	};

	try {
		const session = new VibeNativeWinSession({
			id: 'test-bsod-overlay',
			name: 'Windows 10',
			presetKey: 'vibedos-win10',
			osFamily: 'win10',
			memoryMb: 1024,
			cpuCount: 2,
			audioEnabled: false,
		});
		const hostContainer = makeMockEl('div');
		session.container = hostContainer;

		const coExec = session.getExeCoExecutor();
		coExec.checkApiSequenceParity(9, 'msedge.exe', {
			routineName: 'EdgeOmnibox::LayoutAndRenderAddressBar',
			expectedCalls: ['CreateWindowExW', 'SendMessageW(WM_SETTEXT)'],
			actualCalls: ['FakeOmniboxPaint'],
		});

		assert.ok(session.getActiveParityBugCheck());
		assert.equal(session.getActiveParityBugCheck().stopCode, '0x000000E7');
		assert.equal(hostContainer.children.length, 1);

		const overlay = hostContainer.children[0];
		assert.equal(overlay.getAttribute('data-stop-code'), '0x000000E7');
		assert.equal(overlay.getAttribute('data-exe-name'), 'msedge.exe');
		assert.match(overlay.children[0].textContent, /EXE_PARITY_DIVERGENCE/);
		assert.match(overlay.children[0].textContent, /PROVISIONAL_FAKE_IMPL/);

		const pushBtn = overlay.children[1].children[0];
		assert.equal(pushBtn.textContent, 'Push past bugcheck & log routine');
		pushBtn.click();

		assert.equal(session.getActiveParityBugCheck(), null);
		assert.equal(hostContainer.children.length, 0);
		const ranked = session.getRankedParityDivergences();
		assert.equal(ranked.length, 1);
		assert.equal(ranked[0].pushedPastCount, 1);
	} finally {
		globalThis.document = prevDoc;
	}
});

test('real-EXE primary path normalizes Rust pointer action, Set-1 scancodes, and GDI RGBX alpha=0 frames', async () => {
	// 1. Rust native_win.rs emits "action" on pointer events (not "kind").
	const parsed = parseCoExecEventsJson(
		JSON.stringify([
			{ type: 'pointer', action: 'down', winId: 4, x: 50, y: 12, buttons: 1 },
			{ type: 'pointer', action: 'up', winId: 4, x: 50, y: 12, buttons: 0 },
			{ type: 'pointer', action: 'dblclick', winId: 4, x: 50, y: 12, buttons: 1 },
			{ type: 'key', winId: 4, scancode: 0x1e, pressed: true, char: 'a' },
			{ type: 'key', winId: 4, scancode: 0x1e, pressed: false, char: null },
		])
	);
	assert.equal(parsed.length, 5);
	assert.equal(parsed[0].kind, 'down');
	assert.equal(parsed[1].kind, 'up');
	assert.equal(parsed[2].kind, 'dblclick');
	assert.equal(resolveWin32KeyCode(parsed[3]), 0x41); // VK_A on key-down
	assert.equal(resolveWin32KeyCode(parsed[4]), 0x41); // VK_A on key-up (even with char=null)

	// 2. GDI RGBX frames (a === 0 with non-zero RGB) promote alpha to 255; all-zero blank frames are skipped.
	const blank = new Uint8Array(2 * 2 * 4);
	assert.equal(normalizeExeFrameRgba(blank, 2, 2), null);

	const gdiRgbx = new Uint8Array([
		0xf0, 0xf0, 0xf0, 0x00,
		0x10, 0x20, 0x30, 0x00,
	]);
	const opaque = normalizeExeFrameRgba(gdiRgbx, 2, 1);
	assert.ok(opaque);
	assert.deepEqual(Array.from(opaque), [
		0xf0, 0xf0, 0xf0, 0xff,
		0x10, 0x20, 0x30, 0xff,
	]);

	// 3. Every core bundled Windows EXE resolves to a real .vab bundle on disk.
	if (!realBundleIndex) {
		return;
	}
	const coreExes = [
		'notepad.exe',
		'calc.exe',
		'mspaint.exe',
		'wordpad.exe',
		'regedit.exe',
		'winmine.exe',
		'sol.exe',
		'charmap.exe',
		'sndvol32.exe',
		'taskmgr.exe',
		'explorer.exe',
		'winver.exe',
		'dxdiag.exe',
		'iexplore.exe',
		'cmd.exe',
	];
	const unbundledBuiltins = new Set(['explorer.exe', 'iexplore.exe', 'msedge.exe']);
	for (const exe of coreExes) {
		const res = resolveExeBundle(exe, undefined, 'winxp', realBundleIndex);
		if (unbundledBuiltins.has(exe)) {
			assert.equal(res, null, `${exe} must not be hijacked into a vapp-* bundle`);
			continue;
		}
		assert.ok(res, `expected real .vab bundle for ${exe}`);
		const diskPath = join(publicDir, res.entry.url.replace(/^\/+/, ''));
		assert.equal(existsSync(diskPath), true, `missing .vab on disk for ${exe}: ${diskPath}`);
	}
});

test('dwm.exe stays Rust compositor primary while explorer.exe and all user EXEs run as real-EXE primary', async () => {
	assert.equal(RUST_PORT_PRIMARY_SHELL_EXES.has('dwm.exe'), true);
	assert.equal(RUST_PORT_PRIMARY_SHELL_EXES.has('explorer.exe'), false);

	assert.equal(isRustPortPrimaryExe('dwm.exe'), true);
	assert.equal(isRustPortPrimaryExe('C:\\Windows\\System32\\DWM.EXE'), true);
	assert.equal(isRustPortPrimaryExe('explorer.exe'), false);
	assert.equal(isRustPortPrimaryExe('C:\\Windows\\EXPLORER.EXE'), false);

	for (const userExe of [
		'explorer.exe',
		'notepad.exe',
		'calc.exe',
		'mspaint.exe',
		'wordpad.exe',
		'regedit.exe',
		'winmine.exe',
		'sol.exe',
		'charmap.exe',
		'sndvol32.exe',
		'taskmgr.exe',
		'winver.exe',
		'dxdiag.exe',
		'iexplore.exe',
		'msedge.exe',
		'cmd.exe',
	]) {
		assert.equal(isRustPortPrimaryExe(userExe), false, `${userExe} must remain real-EXE primary`);
	}

	if (!realBundleIndex) {
		return;
	}
	const spawned = [];
	const coExec = new VibeExeCoExecutor({
		onSurface: () => {},
		loadBundleIndex: async () => realBundleIndex,
		spawnBackend: async (opts) => {
			spawned.push(opts.event.exe);
			return {
				sendPointer: () => {},
				sendKey: () => {},
				resize: () => {},
				dispose: () => {},
			};
		},
	});

	await withForcedX86(async () => {
		// Open event for dwm.exe must NOT spawn an x86 worker.
		coExec.handleEvent({ type: 'open', winId: 102, exe: 'dwm.exe', edition: 'win11', width: 1024, height: 768 });
		await new Promise((r) => setTimeout(r, 10));
		assert.deepEqual(spawned, []);
		assert.equal(coExec.getActiveSessions().size, 0);

		// Open events for inbox-bundled notepad.exe and calc.exe spawn real x86 workers when forced.
		// explorer.exe has no inbox bundle and is never hijacked into vapp-explorer@winxp.
		coExec.handleEvent({ type: 'open', winId: 101, exe: 'explorer.exe', edition: 'winxp', width: 800, height: 560 });
		coExec.handleEvent({ type: 'open', winId: 103, exe: 'notepad.exe', edition: 'winxp', width: 640, height: 480 });
		coExec.handleEvent({ type: 'open', winId: 104, exe: 'calc.exe', edition: 'winxp', width: 320, height: 300 });
		await new Promise((r) => setTimeout(r, 20));
		assert.deepEqual(spawned, ['notepad.exe', 'calc.exe']);
		assert.equal(coExec.getActiveSessions().size, 3);
	});

	coExec.dispose();
});

test('explorer CPU optimizations: adaptive idle backoff, framebuffer dedup hash, and WM_MOUSEMOVE/WM_SIZE coalescing', async () => {
	const { computeAdaptiveIdleBackoffMs, computeFramebufferHash } = await import('../../nt/x86hle/runner.ts');
	const { coalesceHostInputs } = await import('../win32SessionWorker.ts');

	// 1. Adaptive idle backoff: 16ms -> 50ms -> 100ms, resetting immediately on wake (0 idle frames).
	assert.equal(computeAdaptiveIdleBackoffMs(0, 16), 16);
	assert.equal(computeAdaptiveIdleBackoffMs(2, 16), 16);
	assert.equal(computeAdaptiveIdleBackoffMs(3, 16), 50);
	assert.equal(computeAdaptiveIdleBackoffMs(8, 16), 50);
	assert.equal(computeAdaptiveIdleBackoffMs(9, 16), 100);
	assert.equal(computeAdaptiveIdleBackoffMs(50, 16), 100);

	// 2. Framebuffer FNV-1a dedup hash: unchanged frame matches; pixel or size change differs.
	const fb1 = new Uint8ClampedArray(64 * 64 * 4);
	fb1.fill(0xff);
	const fb2 = new Uint8ClampedArray(fb1);
	assert.equal(computeFramebufferHash(fb1, 64, 64), computeFramebufferHash(fb2, 64, 64));
	fb2[fb2.length - 4] = 0x10; // mutate bottom-right pixel
	assert.notEqual(computeFramebufferHash(fb1, 64, 64), computeFramebufferHash(fb2, 64, 64));
	assert.notEqual(computeFramebufferHash(fb1, 64, 64), computeFramebufferHash(fb1, 64, 63));

	// 3. Input coalescing collapses consecutive moves & resizes on same HWND while preserving clicks.
	const q = [];
	coalesceHostInputs(q, { type: 'mouse-event', hwnd: 1, kind: 'move', x: 10, y: 10, buttons: 0 });
	coalesceHostInputs(q, { type: 'mouse-event', hwnd: 1, kind: 'move', x: 20, y: 25, buttons: 0 });
	coalesceHostInputs(q, { type: 'mouse-event', hwnd: 1, kind: 'move', x: 30, y: 40, buttons: 0 });
	assert.equal(q.length, 1);
	assert.equal(q[0].x, 30);
	assert.equal(q[0].y, 40);

	coalesceHostInputs(q, { type: 'mouse-event', hwnd: 1, kind: 'down', x: 30, y: 40, buttons: 1 });
	coalesceHostInputs(q, { type: 'resize-window', hwnd: 1, width: 700, height: 500 });
	coalesceHostInputs(q, { type: 'resize-window', hwnd: 1, width: 820, height: 610 });
	assert.equal(q.length, 3);
	assert.equal(q[1].kind, 'down');
	assert.equal(q[2].width, 820);
	assert.equal(q[2].height, 610);
});

test('all 22 core Windows EXEs resolve to real .vab bundles cross-compatible across all 5 editions', (t) => {
	if (!realBundleIndex) {
		t.skip('public/app-bundles/index.json is gitignored and absent in this worktree');
		return;
	}
	const all22 = [
		'explorer.exe',
		'iexplore.exe',
		'msedge.exe',
		'notepad.exe',
		'calc.exe',
		'mspaint.exe',
		'wordpad.exe',
		'regedit.exe',
		'taskmgr.exe',
		'cmd.exe',
		'powershell.exe',
		'winmine.exe',
		'sol.exe',
		'charmap.exe',
		'sndvol32.exe',
		'winver.exe',
		'dxdiag.exe',
		'snippingtool.exe',
		'osk.exe',
		'mplay32.exe',
		'spider.exe',
		'freecell.exe',
	];
	const unbundledBuiltins = new Set(['explorer.exe', 'iexplore.exe', 'msedge.exe']);
	for (const edition of ['winxp', 'win7', 'win81', 'win10', 'win11']) {
		for (const exe of all22) {
			const resolved = resolveExeBundle(exe, undefined, edition, realBundleIndex);
			if (unbundledBuiltins.has(exe)) {
				assert.equal(resolved, null, `${exe} on ${edition} must not be hijacked into a vapp-* bundle`);
				continue;
			}
			assert.ok(resolved, `expected real .vab bundle for ${exe} on ${edition}`);
			const diskPath = join(publicDir, resolved.entry.url.replace(/^\/+/, ''));
			assert.equal(existsSync(diskPath), true, `missing .vab on disk for ${exe} on ${edition}: ${diskPath}`);
		}
	}
	assert.equal(
		resolveExeBundle('msedge.exe', undefined, 'win11', realBundleIndex),
		null,
	);
	assert.equal(
		resolveExeBundle('powershell.exe', undefined, 'win10', realBundleIndex)?.bundleKey,
		'win11-powershell@win11',
	);
	assert.equal(
		resolveExeBundle('snippingtool.exe', undefined, 'win11', realBundleIndex)?.bundleKey,
		'win7-snippingtool@win7',
	);
});

test('Audacity routes to real vapp-audacity@win2k and compositeWin32TreeFrame composites child HWNDs without stretching', async () => {
	const { compositeWin32TreeFrame } = await import('./vibeExeCoExecutor.ts');
	const { resolveVabBundleApp } = await import('./electronWindowsBridge.ts');

	// Audacity resolves to real vapp-audacity in electronWindowsBridge and vapp-audacity@win2k in co-executor.
	const vabSpec = resolveVabBundleApp('audacity.exe');
	assert.ok(vabSpec, 'audacity.exe must resolve in resolveVabBundleApp');
	assert.equal(vabSpec.id, 'vapp-audacity');
	assert.equal(vabSpec.launchMode, 'vab-bundle');
	if (realBundleIndex) {
		for (const ed of ['winxp', 'win7', 'win81', 'win10', 'win11']) {
			assert.equal(
				resolveExeBundle('audacity.exe', undefined, ed, realBundleIndex)?.bundleKey,
				'vapp-audacity@win2k',
			);
		}
	}

	// Primary 40x20 frame (gray #D4D0C8) + child 10x6 toolbar at (5, 4) (blue #0078D7).
	const primaryRgba = new Uint8Array(40 * 20 * 4);
	for (let i = 0; i < primaryRgba.length; i += 4) {
		primaryRgba[i] = 0xd4;
		primaryRgba[i + 1] = 0xd0;
		primaryRgba[i + 2] = 0xc8;
		primaryRgba[i + 3] = 255;
	}
	const childRgba = new Uint8Array(10 * 6 * 4);
	for (let i = 0; i < childRgba.length; i += 4) {
		childRgba[i] = 0x00;
		childRgba[i + 1] = 0x78;
		childRgba[i + 2] = 0xd7;
		childRgba[i + 3] = 255;
	}

	const tree = [
		{
			hwnd: 0x1001,
			width: 40,
			height: 20,
			visible: true,
			children: [
				{ hwnd: 0x1002, parentHwnd: 0x1001, x: 5, y: 4, width: 10, height: 6, visible: true },
			],
		},
	];
	const frames = new Map([
		[0x1001, { width: 40, height: 20, rgba: primaryRgba }],
		[0x1002, { width: 10, height: 6, rgba: childRgba }],
	]);

	const composited = compositeWin32TreeFrame(0x1001, tree, frames);
	assert.ok(composited);
	// Output dimensions MUST stay primary window 40x20 (never overwritten by 10x6 child).
	assert.equal(composited.width, 40);
	assert.equal(composited.height, 20);
	// Pixel outside child (0, 0) remains primary gray #D4D0C8.
	assert.deepEqual([...composited.rgba.subarray(0, 4)], [0xd4, 0xd0, 0xc8, 255]);
	// Pixel inside child (7, 6) is composited blue #0078D7.
	const hitOff = (6 * 40 + 7) * 4;
	assert.deepEqual([...composited.rgba.subarray(hitOff, hitOff + 4)], [0x00, 0x78, 0xd7, 255]);
});

test('cross-edition fallback .vab propagates active guest edition and GetSysColor matches every Windows era', async () => {
	// 1. compatProfileForEdition preserves distinct Windows eras without collapsing Win8.1/Win11/Win98/Win3.1.
	assert.equal(compatProfileForEdition('win31'), 'win95');
	assert.equal(compatProfileForEdition('win95'), 'win95');
	assert.equal(compatProfileForEdition('win98'), 'win98');
	assert.equal(compatProfileForEdition('winme'), 'winme');
	assert.equal(compatProfileForEdition('winnt4'), 'winnt4');
	assert.equal(compatProfileForEdition('win2k'), 'win2k');
	assert.equal(compatProfileForEdition('winxp'), 'winxp');
	assert.equal(compatProfileForEdition('win7'), 'win7');
	assert.equal(compatProfileForEdition('win81'), 'win81');
	assert.equal(compatProfileForEdition('win10'), 'win10');
	assert.equal(compatProfileForEdition('win11'), 'win11');

	// 2. Booting a WinXP inbox bundle (winxp-mspaint@winxp) inside Win11/Win8.1/Win7/Win98/Win3.1
	// passes the ACTIVE guest edition (not the bundle's winxp targetEdition) to spawnBackend.
	const mockIndex = {
		version: 1,
		bundles: {
			'winxp-mspaint@winxp': {
				id: 'winxp-mspaint',
				os: 'winxp',
				exe: 'mspaint.exe',
				url: '/app-bundles/winxp-mspaint@winxp.vab',
				size: 1024,
			},
		},
	};
	await withForcedX86(async () => {
		for (const guestEd of ['win31', 'win95', 'win98', 'win7', 'win81', 'win10', 'win11']) {
			let captured = null;
			const coexec = new VibeExeCoExecutor({
				edition: guestEd,
				onSurface: () => {},
				loadBundleIndex: async () => mockIndex,
				spawnBackend: async (req) => {
					captured = req;
					return { sendPointer() {}, sendKey() {}, resize() {}, dispose() {} };
				},
			});
			coexec.handleEvent({ type: 'open', winId: 77, exe: 'mspaint.exe' });
			await new Promise((r) => setTimeout(r, 15));
			assert.ok(captured, `spawnBackend must fire for ${guestEd}`);
			assert.equal(captured.resolved.bundleKey, 'winxp-mspaint@winxp');
			assert.equal(captured.resolved.targetEdition, 'winxp');
			assert.equal(captured.guestEdition, guestEd, `guestEdition must stay ${guestEd}`);
			assert.equal(captured.event.edition, guestEd, `event.edition must stay ${guestEd}`);
			coexec.dispose();
		}
	});

	// 3. GdiEngine.setCompatProfile emits era-authentic GetSysColor values for every Windows era.
	const { GdiEngine } = await import('../../nt/x86hle/gdi.ts');
	const gdi = new GdiEngine();

	gdi.setCompatProfile('win31');
	assert.equal(gdi.getSysColor(15), 0x00c0_c0c0); // COLOR_3DFACE #c0c0c0
	assert.equal(gdi.getSysColor(2), 0x0080_0000); // COLOR_ACTIVECAPTION #000080
	assert.equal(gdi.getSysColor(13), 0x0080_0000); // COLOR_HIGHLIGHT #000080

	gdi.setCompatProfile('win98');
	assert.equal(gdi.getSysColor(15), 0x00c0_c0c0);
	assert.equal(gdi.getSysColor(27), 0x00d0_8410); // COLOR_GRADIENTACTIVECAPTION #1084d0

	gdi.setCompatProfile('win2k');
	assert.equal(gdi.getSysColor(15), 0x00c8_d0d4); // #d4d0c8

	gdi.setCompatProfile('winxp');
	assert.equal(gdi.getSysColor(15), 0x00d8_e9ec); // #ece9d8
	assert.equal(gdi.getSysColor(2), 0x00e3_5400); // #0054e3 Luna blue
	assert.equal(gdi.getSysColor(13), 0x00c5_6a31); // #316ac5

	gdi.setCompatProfile('win7');
	assert.equal(gdi.getSysColor(15), 0x00f0_f0f0);
	assert.equal(gdi.getSysColor(13), 0x00ff_9933); // #3399ff

	gdi.setCompatProfile('win81');
	assert.equal(gdi.getSysColor(15), 0x00f0_f0f0);
	assert.equal(gdi.getSysColor(13), 0x00ff_9933);

	gdi.setCompatProfile('win10');
	assert.equal(gdi.getSysColor(15), 0x00f0_f0f0);
	assert.equal(gdi.getSysColor(13), 0x00d7_7800); // #0078d7

	gdi.setCompatProfile('win11');
	assert.equal(gdi.getSysColor(15), 0x00f3_f3f3); // #f3f3f3 Mica
	assert.equal(gdi.getSysColor(13), 0x00c0_6700); // #0067c0
});

test('prepareWin32CoExecLaunchArgs adds /e,C:\\ for explorer.exe and compositeWin32TreeFrame rasterizes standard Win32 child controls with era palette', async () => {
	const {
		prepareWin32CoExecLaunchArgs,
		compositeWin32TreeFrame,
		getEraCompositePalette,
	} = await import('./vibeExeCoExecutor.ts');

	// 1. explorer.exe without explicit args gets /e,C:\ so it opens CabinetWClass instead of Shell_TrayWnd
	const expDefault = prepareWin32CoExecLaunchArgs('explorer.exe', 'C:\\WINDOWS\\explorer.exe');
	assert.equal(expDefault.commandLine, 'C:\\WINDOWS\\explorer.exe /e,C:\\');
	assert.deepEqual(expDefault.args, ['/e,C:\\']);

	const expExplicit = prepareWin32CoExecLaunchArgs('explorer.exe', 'explorer.exe /root,D:\\', ['/root,D:\\']);
	assert.equal(expExplicit.commandLine, 'explorer.exe /root,D:\\');
	assert.deepEqual(expExplicit.args, ['/root,D:\\']);

	const notepadSpec = prepareWin32CoExecLaunchArgs('notepad.exe', 'notepad.exe');
	assert.equal(notepadSpec.commandLine, 'notepad.exe');
	assert.equal(notepadSpec.args, undefined);

	// 2. compositeWin32TreeFrame rasterizes DOM-backed standard controls (calc.exe / sndvol32 / dxdiag)
	const w = 260;
	const h = 180;
	const makeBg = (r, g, b) => {
		const rgba = new Uint8Array(w * h * 4);
		for (let i = 0; i < w * h; i++) {
			rgba[i * 4] = r;
			rgba[i * 4 + 1] = g;
			rgba[i * 4 + 2] = b;
			rgba[i * 4 + 3] = 255;
		}
		return rgba;
	};

	const tree = [
		{
			hwnd: 100,
			className: 'SciCalc',
			visible: true,
			rect: { left: 0, top: 0, right: w, bottom: h },
			children: [
				{
					hwnd: 101,
					className: 'EDIT',
					text: '0.',
					style: 0x0002, // ES_RIGHT
					visible: true,
					rect: { left: 10, top: 10, right: 240, bottom: 34 },
				},
				{
					hwnd: 102,
					className: 'BUTTON',
					text: '7',
					style: 0x0000,
					visible: true,
					rect: { left: 10, top: 44, right: 50, bottom: 72 },
				},
				{
					hwnd: 103,
					className: 'msctls_trackbar32',
					style: 0x0002, // TBS_VERT
					visible: true,
					rect: { left: 60, top: 44, right: 92, bottom: 130 },
					trackbar: { min: 0, max: 100, pos: 50 },
				},
				{
					hwnd: 104,
					className: 'SysTabControl32',
					visible: true,
					rect: { left: 100, top: 44, right: 246, bottom: 140 },
					tabs: { items: ['System', 'Display'], selectedIndex: 0 },
				},
				{
					hwnd: 105,
					className: 'msctls_statusbar32',
					visible: true,
					rect: { left: 0, top: 158, right: w, bottom: h },
					statusParts: ['Ready', '100%'],
					statusPartWidths: [140, -1],
				},
			],
		},
	];

	for (const edition of ['win95', 'winxp', 'win11']) {
		const pal = getEraCompositePalette(edition);
		const hwndFrames = new Map([
			[100, { width: w, height: h, rgba: makeBg(pal.face[0], pal.face[1], pal.face[2]) }],
		]);
		const composited = compositeWin32TreeFrame(100, tree, hwndFrames, edition);
		assert.ok(composited);
		const uniqueColors = new Set();
		for (let i = 0; i < composited.rgba.length; i += 4) {
			uniqueColors.add(
				(composited.rgba[i] << 16) | (composited.rgba[i + 1] << 8) | composited.rgba[i + 2],
			);
		}
		assert.ok(
			uniqueColors.size >= 4,
			`Expected multi-color rasterized Win32 controls on ${edition}, got ${uniqueColors.size} colors`,
		);
		// Verify EDIT interior at (20, 20) is white (#ffffff)
		const editOff = (20 * w + 20) * 4;
		assert.equal(composited.rgba[editOff], 255);
		assert.equal(composited.rgba[editOff + 1], 255);
		assert.equal(composited.rgba[editOff + 2], 255);
	}
});

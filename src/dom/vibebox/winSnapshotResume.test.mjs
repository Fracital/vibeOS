import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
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

const {
	HotResumeHandleTable,
	clearSnapshotJsonCache,
	editionSlugForVm,
	loadEditionSnapshotJson,
	renderSnapshotPreviewFromJson,
} = await import('./winSnapshotResume.ts');

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const PUBLIC_REPLAYS_DIR = join(REPO_ROOT, 'public', 'replays');

const ALL_EDITIONS = [
	'win31',
	'win95',
	'win98',
	'winme',
	'winnt4',
	'win2k',
	'winxp',
	'win7',
	'win81',
	'win10',
	'win11',
];

const SHELL_HANDLE_KEYS = [
	'trayHwnd',
	'startBtnHwnd',
	'taskBandHwnd',
	'trayNotifyHwnd',
	'trayClockHwnd',
	'progmanHwnd',
	'defViewHwnd',
	'listViewHwnd',
];

function createMockCanvas(width = 320, height = 180) {
	const ops = [];
	const ctx = {
		fillStyle: '',
		strokeStyle: '',
		lineWidth: 1,
		font: '',
		textBaseline: 'alphabetic',
		save() {
			ops.push({ op: 'save' });
		},
		restore() {
			ops.push({ op: 'restore' });
		},
		clearRect(x, y, w, h) {
			ops.push({ op: 'clearRect', x, y, w, h });
		},
		fillRect(x, y, w, h) {
			ops.push({ op: 'fillRect', x, y, w, h, fillStyle: this.fillStyle });
		},
		strokeRect(x, y, w, h) {
			ops.push({ op: 'strokeRect', x, y, w, h, strokeStyle: this.strokeStyle });
		},
		fillText(text, x, y) {
			ops.push({ op: 'fillText', text, x, y, fillStyle: this.fillStyle });
		},
		drawImage(img, x, y, w, h) {
			ops.push({ op: 'drawImage', img, x, y, w, h });
		},
		createLinearGradient(x0, y0, x1, y1) {
			const stops = [];
			const grad = {
				x0,
				y0,
				x1,
				y1,
				stops,
				addColorStop(offset, color) {
					stops.push([offset, color]);
				},
			};
			ops.push({ op: 'createLinearGradient', grad });
			return grad;
		},
	};
	return {
		width,
		height,
		ops,
		getContext(kind) {
			return kind === '2d' ? ctx : null;
		},
	};
}

test('all 11 generated public/replays/<edition>.snapshot.json files exist, are valid, and total under 500 KB', () => {
	const indexPath = join(PUBLIC_REPLAYS_DIR, 'index.json');
	assert.equal(existsSync(indexPath), true, 'public/replays/index.json must exist');
	const indexDoc = JSON.parse(readFileSync(indexPath, 'utf8'));
	assert.equal(indexDoc.editionCount, 11);
	assert.equal(indexDoc.editions.length, 11);

	let totalBytes = statSync(indexPath).size;

	for (const ed of ALL_EDITIONS) {
		const snapPath = join(PUBLIC_REPLAYS_DIR, `${ed}.snapshot.json`);
		assert.equal(existsSync(snapPath), true, `Missing snapshot JSON for ${ed}`);
		totalBytes += statSync(snapPath).size;

		const doc = JSON.parse(readFileSync(snapPath, 'utf8'));
		assert.equal(doc.schemaVersion, '1.0.0');
		assert.equal(doc.edition.id, ed);
		assert.ok(doc.edition.taskbarHeight >= 28);
		assert.ok(doc.edition.titlebarHeight >= 18);
		assert.equal(doc.edition.viewport.width, 1280);
		assert.equal(doc.edition.viewport.height, 720);
		assert.ok(Array.isArray(doc.edition.wallpaperPreview.previewPalette));
		assert.ok(doc.edition.wallpaperPreview.previewPalette.length >= 2);

		for (const key of SHELL_HANDLE_KEYS) {
			assert.match(doc.shellHandles[key], /^0x[0-9a-f]{8}$/, `${ed} shellHandles.${key} must be 32-bit hex`);
		}
		assert.match(doc.nextHwnd, /^0x[0-9a-f]{8}$/);
		assert.ok(Array.isArray(doc.windows) && doc.windows.length >= 10);
		assert.ok(Array.isArray(doc.hotResumeApps) && doc.hotResumeApps.length >= 10);

		let prevHwnd = 0;
		for (const win of doc.windows) {
			const h = Number.parseInt(win.hwnd, 16);
			assert.ok(h > prevHwnd, `${ed} windows HWNDs must be strictly monotonic`);
			prevHwnd = h;
		}
		assert.ok(Number.parseInt(doc.nextHwnd, 16) > prevHwnd, `${ed} nextHwnd must exceed max boot HWND`);
	}

	assert.ok(totalBytes < 500 * 1024, `Expected public/replays total bytes < 500 KB, got ${totalBytes}`);
});

test('editionSlugForVm maps all 11 Windows editions and returns null for non-Windows VMs', () => {
	const cases = [
		['tiny7', 'win7'],
		['vibedos-tiny7', 'win7'],
		['tiny81', 'win81'],
		['vibedos-tiny81', 'win81'],
		['tiny10', 'win10'],
		['vibedos-tiny10', 'win10'],
		['tiny11', 'win11'],
		['vibedos-tiny11', 'win11'],
		['winxp', 'winxp'],
		['win2k', 'win2k'],
		['win98', 'win98'],
		['win95', 'win95'],
		['winme', 'winme'],
		['winnt4', 'winnt4'],
		['win31', 'win31'],
		['msdos', null],
		['freedos', null],
		['alpine', null],
		['linux', null],
		['', null],
	];
	for (const [input, expected] of cases) {
		assert.equal(editionSlugForVm(input), expected, `editionSlugForVm("${input}")`);
	}
});

test('HotResumeHandleTable preserves shellHandles, allocates strictly monotonic HWNDs (+= 2), and hot-resumes apps with zero collisions', () => {
	for (const ed of ALL_EDITIONS) {
		const snapshot = JSON.parse(readFileSync(join(PUBLIC_REPLAYS_DIR, `${ed}.snapshot.json`), 'utf8'));
		const table = new HotResumeHandleTable(snapshot);

		for (const key of SHELL_HANDLE_KEYS) {
			const hwnd = table.getShellHandle(key);
			assert.equal(hwnd, snapshot.shellHandles[key], `${ed} shellHandle ${key}`);
			assert.ok(table.getWindowByHwnd(hwnd), `${ed} shellHandle ${key} should resolve in window map`);
		}

		const startNext = Number.parseInt(snapshot.nextHwnd, 16);
		const w1 = table.allocateNextHwnd('TestClass', 'Test Window 1', '0x00000000', { x: 40, y: 40, w: 400, h: 300 });
		const w2 = table.allocateNextHwnd('TestClass', 'Test Window 2', w1.hwnd, { x: 60, y: 60, w: 400, h: 300 });
		assert.equal(Number.parseInt(w1.hwnd, 16), startNext);
		assert.equal(Number.parseInt(w2.hwnd, 16), startNext + 2);
		assert.equal(table.getWindowByHwnd(w1.hwnd)?.title, 'Test Window 1');
		assert.equal(table.getWindowByHwnd(w2.hwnd)?.parentHwnd, w1.hwnd);

		const notepad = table.resumeAppHandle('notepad.exe');
		const notepadAgain = table.resumeAppHandle('notepad');
		assert.deepEqual(notepadAgain, notepad, 'Resuming the same app should return the deterministic handle');
		assert.equal(notepad.resumedFromSnapshot, true);
		assert.ok(notepad.pid > 0 && notepad.tid === notepad.pid + 4);

		const calc = table.resumeAppHandle('calc.exe');
		const custom = table.resumeAppHandle('my-custom-tool');
		assert.equal(custom.resumedFromSnapshot, false);

		const w3 = table.allocateNextHwnd('PostResumeClass', 'After App Resume');
		const allHwnds = table.getWindows().map((w) => w.hwnd);
		assert.equal(new Set(allHwnds).size, allHwnds.length, `${ed} must have zero HWND collisions`);
		assert.ok(Number.parseInt(w3.hwnd, 16) > Number.parseInt(calc.hwnd, 16));

		const summary = table.toSummary();
		assert.equal(summary.edition, ed);
		assert.equal(summary.shellHandleCount, 8);
		assert.equal(summary.windowCount, allHwnds.length);
		assert.equal(summary.nextHwnd, table.getNextHwnd());
		assert.equal(summary.resumedApps.length, 3);
	}
});

test('loadEditionSnapshotJson fetches and caches snapshot JSONs', async () => {
	clearSnapshotJsonCache();
	const origFetch = globalThis.fetch;
	let fetchCalls = 0;
	const win7Doc = JSON.parse(readFileSync(join(PUBLIC_REPLAYS_DIR, 'win7.snapshot.json'), 'utf8'));

	globalThis.fetch = async (url) => {
		fetchCalls++;
		assert.match(String(url), /\/replays\/win7\.snapshot\.json$/);
		return {
			ok: true,
			async json() {
				return win7Doc;
			},
		};
	};

	try {
		const first = await loadEditionSnapshotJson('tiny7');
		const second = await loadEditionSnapshotJson('win7');
		assert.ok(first);
		assert.equal(first.edition.id, 'win7');
		assert.equal(second, first);
		assert.equal(fetchCalls, 1);

		const nonWin = await loadEditionSnapshotJson('msdos');
		assert.equal(nonWin, null);
		assert.equal(fetchCalls, 1);
	} finally {
		globalThis.fetch = origFetch;
		clearSnapshotJsonCache();
	}
});

test('renderSnapshotPreviewFromJson draws wallpaper/gradient, visible app windows, taskbar, Start button, and clock', () => {
	const baseSnap = JSON.parse(readFileSync(join(PUBLIC_REPLAYS_DIR, 'winxp.snapshot.json'), 'utf8'));
	const snapshotWithApp = {
		...baseSnap,
		windows: [
			...baseSnap.windows,
			{
				hwnd: '0x00010018',
				order: baseSnap.windows.length + 1,
				className: 'Notepad',
				title: 'Untitled - Notepad',
				parentHwnd: '0x00000000',
				pid: 800,
				tid: 804,
				x: 120,
				y: 80,
				w: 600,
				h: 400,
				style: 'WS_OVERLAPPEDWINDOW|WS_VISIBLE',
				exStyle: 'WS_EX_APPWINDOW',
			},
		],
	};

	// 1. Gradient fallback path
	const canvas1 = createMockCanvas(320, 180);
	renderSnapshotPreviewFromJson(canvas1, snapshotWithApp, null);
	assert.ok(canvas1.ops.some((o) => o.op === 'createLinearGradient'), 'Should draw previewPalette gradient fallback');
	assert.ok(
		canvas1.ops.some((o) => o.op === 'fillText' && o.text === 'Untitled - Notepad'),
		'Should render visible non-LogonUI app window title',
	);
	assert.ok(
		canvas1.ops.some((o) => o.op === 'fillText' && o.text === '12:00 PM'),
		'Should render tray clock from snapshot',
	);
	assert.ok(
		canvas1.ops.some((o) => o.op === 'fillText' && o.text.toLowerCase() === 'start'),
		'Should render Start button label',
	);
	assert.ok(
		!canvas1.ops.some((o) => o.op === 'fillText' && o.text.includes('Logon')),
		'Must not render LogonUIHost window',
	);

	// 2. Wallpaper image path
	const canvas2 = createMockCanvas(320, 180);
	const fakeImg = { naturalWidth: 1280, naturalHeight: 720 };
	renderSnapshotPreviewFromJson(canvas2, snapshotWithApp, fakeImg);
	assert.ok(canvas2.ops.some((o) => o.op === 'drawImage' && o.img === fakeImg), 'Should draw wallpaper image');
});

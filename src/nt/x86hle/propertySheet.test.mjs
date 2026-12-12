import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { PropertySheetEngine } = await import('./propertySheet.ts');

const WM_NOTIFY = 0x4e;
const WM_INITDIALOG = 0x110;
const WM_COMMAND = 0x111;
const PSN_SETACTIVE = -200;
const PSN_KILLACTIVE = -201;
const PSN_APPLY = -202;
const PSN_WIZNEXT = -207;
const PSN_WIZFINISH = -208;
const PSN_QUERYCANCEL = -209;

// flat guest memory with a bump heap, page dialog procedures as JS functions keyed by address
function makeHost(pageProcs) {
	const bytes = new Uint8Array(1 << 20);
	const dv = new DataView(bytes.buffer);
	let heap = 0x10000;
	const mem = {
		readU32: (a) => dv.getUint32(a, true),
		readI32: (a) => dv.getInt32(a, true),
		writeU32: (a, v) => dv.setUint32(a, v >>> 0, true),
		heapAlloc: (n, zero) => {
			const p = heap;
			heap += (n + 15) & ~15;
			if (zero) bytes.fill(0, p, p + n);
			return p;
		},
		heapFree: () => {},
		copyBlock: (d, s, n) => bytes.copyWithin(d, s, s + n),
	};
	const windows = new Map();
	let nextHwnd = 0x100;
	const log = [];
	let ended = null;
	const host = {
		mem,
		windows,
		frameProc: 0xf0000000,
		readStr: () => '',
		loadString: () => '',
		loadTemplate: (_h, id) => ({ isExtended: false, title: `Page ${id}`, className: '', menuName: null, x: 0, y: 0, width: 200, height: 100, style: 0, exStyle: 0, helpId: 0, fontName: '', fontSize: 8, controls: [] }),
		parseTemplateAt: () => null,
		createDialog: (_h, tpl, parent, dlgProc) => {
			const hwnd = nextHwnd;
			nextHwnd += 4;
			const win = { hwnd, parentHwnd: parent, text: tpl.title, x: 0, y: 0, width: 300, height: 200, style: tpl.style, visible: true, enabled: true, controlId: 0, wndProc: dlgProc, extraBytes: new Map() };
			windows.set(hwnd, win);
			for (const c of tpl.controls) {
				const ch = nextHwnd;
				nextHwnd += 4;
				windows.set(ch, { hwnd: ch, parentHwnd: hwnd, text: c.title, x: c.x, y: c.y, width: c.width, height: c.height, style: c.style, visible: true, enabled: true, controlId: c.id, wndProc: 0, extraBytes: new Map() });
			}
			return win;
		},
		center: () => {},
		invoke: async (proc, hwnd, msg, wParam, lParam) => {
			const fn = pageProcs[proc];
			if (!fn) return 0;
			const code = msg === WM_NOTIFY ? dv.getInt32(lParam + 8, true) : 0;
			log.push([proc, msg, code]);
			const res = fn(msg, code, hwnd, wParam, lParam);
			if (msg === WM_NOTIFY && res !== undefined) windows.get(hwnd).extraBytes.set(0, res);
			return 1;
		},
		post: () => {},
		end: (frame, result) => {
			ended = { frame, result };
		},
		emit: () => {},
	};
	return { host, mem, windows, log, ended: () => ended };
}

// PROPSHEETHEADER with PSH_PROPSHEETPAGE and one PROPSHEETPAGE per dialog procedure
function writeSheet(mem, flags, procs) {
	const pages = mem.heapAlloc(40 * procs.length, true);
	procs.forEach((proc, i) => {
		const p = pages + 40 * i;
		mem.writeU32(p, 40);
		mem.writeU32(p + 12, 100 + i); // pszTemplate as a resource id
		mem.writeU32(p + 24, proc);
	});
	const psh = mem.heapAlloc(40, true);
	mem.writeU32(psh, 40);
	mem.writeU32(psh + 4, flags | 0x8);
	mem.writeU32(psh + 24, procs.length);
	mem.writeU32(psh + 32, pages);
	return psh;
}

const visiblePage = (windows, frame) => [...windows.values()].find((w) => w.parentHwnd === frame && w.visible && w.text.startsWith('Page'));
const button = (windows, frame, id) => [...windows.values()].find((w) => w.parentHwnd === frame && w.controlId === id);

test('a wizard walks forward, skips a page that refuses PSN_SETACTIVE, and Finish returns 1', async () => {
	const procs = {
		1: () => 0,
		2: (msg, code) => (code === PSN_SETACTIVE ? -1 : 0), // skipped
		3: () => 0,
	};
	const { host, mem, windows, log, ended } = makeHost(procs);
	const engine = new PropertySheetEngine(host);
	const frame = await engine.create(writeSheet(mem, 0x20, [1, 2, 3]), false);
	assert.ok(frame);
	assert.equal(visiblePage(windows, frame).text, 'Page 100');
	assert.ok(log.some(([p, m]) => p === 1 && m === WM_INITDIALOG));
	assert.equal(button(windows, frame, 0x3025).visible, false, 'Finish starts hidden');

	await engine.frameProc(frame, WM_COMMAND, 0x3024, 0);
	assert.ok(log.some(([p, , c]) => p === 1 && c === PSN_WIZNEXT));
	assert.equal(visiblePage(windows, frame).text, 'Page 102', 'page 101 refused activation');

	await engine.frameProc(frame, 0x470, 0, 1 | 4); // PSM_SETWIZBUTTONS back | finish
	assert.equal(button(windows, frame, 0x3025).visible, true);
	assert.equal(button(windows, frame, 0x3024).visible, false);

	await engine.frameProc(frame, WM_COMMAND, 0x3025, 0);
	assert.ok(log.some(([p, , c]) => p === 3 && c === PSN_WIZFINISH));
	assert.deepEqual(ended(), { frame, result: 1 });
	assert.equal(engine.takeResult(frame, 1), 1);
});

test('Cancel asks PSN_QUERYCANCEL and returns 0 once the page allows it', async () => {
	let veto = true;
	const { host, mem, ended } = makeHost({ 1: (msg, code) => (code === PSN_QUERYCANCEL ? (veto ? 1 : 0) : 0) });
	const engine = new PropertySheetEngine(host);
	const frame = await engine.create(writeSheet(mem, 0x20, [1]), false);
	await engine.frameProc(frame, WM_COMMAND, 2, 0);
	assert.equal(ended(), null, 'vetoed');
	veto = false;
	await engine.frameProc(frame, WM_COMMAND, 2, 0);
	assert.deepEqual(ended(), { frame, result: 0 });
	assert.equal(engine.takeResult(frame, 2), 0);
});

test('a property sheet switches tabs unless PSN_KILLACTIVE refuses; OK applies every created page', async () => {
	let holdFirst = true;
	const procs = {
		1: (msg, code) => (code === PSN_KILLACTIVE ? (holdFirst ? 1 : 0) : 0),
		2: () => 0,
	};
	const { host, mem, windows, log, ended } = makeHost(procs);
	const engine = new PropertySheetEngine(host);
	const frame = await engine.create(writeSheet(mem, 0, [1, 2]), false);
	const tab = button(windows, frame, 0x3020);
	assert.deepEqual(tab.tabs.items, ['Page 100', 'Page 101']);
	assert.equal(button(windows, frame, 0x3021).enabled, false, 'Apply starts disabled');

	const nm = mem.heapAlloc(12, true);
	mem.writeU32(nm + 8, -551 >>> 0); // TCN_SELCHANGE
	tab.tabs.selectedIndex = 1;
	await engine.frameProc(frame, WM_NOTIFY, 0x3020, nm);
	assert.equal(tab.tabs.selectedIndex, 0, 'refused');
	assert.equal(visiblePage(windows, frame).text, 'Page 100');

	holdFirst = false;
	tab.tabs.selectedIndex = 1;
	await engine.frameProc(frame, WM_NOTIFY, 0x3020, nm);
	assert.equal(visiblePage(windows, frame).text, 'Page 101');

	await engine.frameProc(frame, 0x468, 0, 0); // PSM_CHANGED
	assert.equal(button(windows, frame, 0x3021).enabled, true);

	await engine.frameProc(frame, WM_COMMAND, 1, 0);
	assert.equal(log.filter(([, , c]) => c === PSN_APPLY).length, 2);
	assert.deepEqual(ended(), { frame, result: 1 });
});

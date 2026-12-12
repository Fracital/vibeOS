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

const { NtKernel } = await import('../ntoskrnl.ts');
const { GuestMemory, STACK_TOP } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { Win32HleSubsystem } = await import('./win32Hle.ts');

const WM_DESTROY = 0x0002;
const WM_CLOSE = 0x0010;
const WM_NCDESTROY = 0x0082;
const GUEST_PROC = 0x0040_1000;

function createHarness(onMessage) {
	const kernel = new NtKernel();
	const mem = new GuestMemory();
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	let depth = 0;
	const hle = new Win32HleSubsystem(kernel, mem, imports, {
		callbacks: {
			onInvokeWndProc: async (proc, hwnd, msg, wParam, lParam) => (proc === GUEST_PROC ? onMessage(hwnd, msg, wParam, lParam) : 0),
		},
	});

	// nested calls (a handler calling DestroyWindow) get their own stack frame below the caller's
	async function callApi(dll, fn, args = []) {
		const entry = imports.register(dll, fn);
		const savedEsp = cpu.esp;
		cpu.esp = (STACK_TOP - 0x400 - depth * 0x200) >>> 0;
		depth++;
		for (let i = args.length - 1; i >= 0; i--) cpu.push32(args[i] >>> 0);
		cpu.push32(0x0040_9999);
		try {
			await hle.dispatch(cpu, entry.thunkAddr);
			return cpu.eax >>> 0;
		} finally {
			depth--;
			if (depth > 0) cpu.esp = savedEsp;
		}
	}

	const wstr = (s) => {
		const p = mem.heapAlloc((s.length + 1) * 2, true);
		mem.writeWString(p, s);
		return p;
	};
	async function create(parent, style) {
		const hwnd = await callApi('user32.dll', 'CreateWindowExW', [0, wstr('STATIC'), wstr(''), style, 0, 0, 100, 100, parent, 0, 0, 0]);
		hle.getWindow(hwnd).wndProc = GUEST_PROC;
		return hwnd;
	}
	return { hle, callApi, create };
}

test('DestroyWindow sends WM_DESTROY top-down and WM_NCDESTROY bottom-up, window valid in both', async () => {
	const log = [];
	let h;
	const { hle, callApi, create } = createHarness(async (hwnd, msg) => {
		if (msg !== WM_DESTROY && msg !== WM_NCDESTROY) return 0;
		const name = Object.keys(h).find((k) => h[k] === hwnd);
		log.push(`${msg === WM_DESTROY ? 'D' : 'N'} ${name}`);
		// GetParent still answers inside the handler, as CWnd::OnNcDestroy relies on
		const parent = await callApi('user32.dll', 'GetParent', [hwnd]);
		if (name === 'c1') assert.equal(parent, h.p);
		// a second DestroyWindow on a window already being destroyed resends nothing
		if (name === 'p' && msg === WM_DESTROY) assert.equal(await callApi('user32.dll', 'DestroyWindow', [h.p]), 1);
		return 0;
	});
	h = {};
	h.p = await create(0, 0x10cf_0000);
	h.c1 = await create(h.p, 0x5000_0000);
	h.g = await create(h.c1, 0x5000_0000);
	h.c2 = await create(h.p, 0x5000_0000);

	assert.equal(await callApi('user32.dll', 'DestroyWindow', [h.p]), 1);
	assert.deepEqual(log, ['D p', 'D c1', 'D g', 'D c2', 'N g', 'N c1', 'N c2', 'N p']);
	for (const k of Object.keys(h)) assert.equal(hle.getWindow(h[k]), undefined, k);
	assert.equal(await callApi('user32.dll', 'DestroyWindow', [h.p]), 0);
});

test('DefWindowProc(WM_CLOSE) destroys the window with its messages', async () => {
	const log = [];
	let top = 0;
	const { hle, callApi, create } = createHarness((hwnd, msg) => {
		if (msg === WM_DESTROY || msg === WM_NCDESTROY) log.push(msg);
		return 0;
	});
	top = await create(0, 0x10cf_0000);
	await callApi('user32.dll', 'DefWindowProcW', [top, WM_CLOSE, 0, 0]);
	assert.deepEqual(log, [WM_DESTROY, WM_NCDESTROY]);
	assert.equal(hle.getWindow(top), undefined);
});

test('GetClassInfo of a built-in control class reports a callable proc, not 0', async () => {
	const { callApi, hle } = createHarness(() => 0);
	const mem = hle.mem;
	const wc = mem.heapAlloc(40, true);
	const name = mem.heapAlloc(16, true);
	mem.writeWString(name, 'BUTTON');
	assert.equal(await callApi('user32.dll', 'GetClassInfoW', [0, name, wc]), 1);
	const proc = mem.readU32(wc + 4);
	assert.notEqual(proc, 0);
	// a superclass forwarding to it (Task Manager's DavesFrameClass) lands in DefWindowProcW
	assert.equal(proc, hle.imports.register('user32.dll', 'DefWindowProcW').thunkAddr);
});

test('GetAncestor(GA_PARENT) of a top-level window is the desktop, of a child its parent', async () => {
	const { callApi, create } = createHarness(() => 0);
	const top = await create(0, 0x10cf_0000);
	const owned = await create(top, 0x80c8_0000); // WS_POPUP owned by top
	const child = await create(top, 0x5000_0000);
	assert.equal(await callApi('user32.dll', 'GetAncestor', [top, 1]), 0x0001_0000);
	assert.equal(await callApi('user32.dll', 'GetAncestor', [owned, 1]), 0x0001_0000);
	assert.equal(await callApi('user32.dll', 'GetAncestor', [child, 1]), top);
	assert.equal(await callApi('user32.dll', 'GetAncestor', [owned, 2]), owned);
	assert.equal(await callApi('user32.dll', 'GetAncestor', [owned, 3]), top);
});

test('status bar answers SB_GETBORDERS and keeps its place under CCS_NORESIZE', async () => {
	const { callApi, hle } = createHarness(() => 0);
	const mem = hle.mem;
	const wstr = (s) => {
		const p = mem.heapAlloc((s.length + 1) * 2, true);
		mem.writeWString(p, s);
		return p;
	};
	const top = await callApi('user32.dll', 'CreateWindowExW', [0, wstr('STATIC'), wstr(''), 0x10cf_0000, 0, 0, 400, 300, 0, 0, 0, 0]);
	// MFC's CStatusBar: WS_CHILD | WS_VISIBLE | CCS_NORESIZE | CBRS_BOTTOM bits
	const sb = await callApi('user32.dll', 'CreateWindowExW', [0, wstr('msctls_statusbar32'), wstr(''), 0x5000_0004, 0, 0, 0, 0, top, 0xe801, 0, 0]);
	const borders = mem.heapAlloc(12, true);
	mem.writeU32(borders + 4, 0xdead);
	assert.equal(await callApi('user32.dll', 'SendMessageW', [sb, 0x0407, 0, borders]), 1);
	assert.deepEqual([0, 4, 8].map((o) => mem.readU32(borders + o)), [0, 2, 2]);
	await callApi('user32.dll', 'MoveWindow', [sb, 0, 260, 400, 20, 1]);
	await callApi('user32.dll', 'SendMessageW', [sb, 0x0005, 0, (300 << 16) | 400]);
	const w = hle.getWindow(sb);
	assert.deepEqual([w.y, w.height], [260, 20]);
});

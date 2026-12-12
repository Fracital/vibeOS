import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	HwndDomBridge,
	HDOM_BN_CLICKED,
	HDOM_EN_CHANGE,
	HDOM_EN_SETFOCUS,
	HDOM_LBN_SELCHANGE,
	HDOM_WM_COMMAND,
	HDOM_WM_LBUTTONDOWN,
	HDOM_WM_LBUTTONUP,
	HDOM_WM_SETFOCUS,
	getEraSystemMetrics,
	isHwndDomEligible,
	resolveEraFamily,
	resolveHwndDomKind,
	snapPixel,
} = await import('./hwndDomBridge.ts');
const { NtKernel } = await import('../ntoskrnl.ts');
const { GuestMemory, STACK_TOP } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const {
	BM_SETCHECK,
	WM_PAINT,
	WS_CHILD,
	WS_VISIBLE,
	Win32HleSubsystem,
} = await import('./win32Hle.ts');
const { Win32HtmlRenderer } = await import('./htmlRenderer.ts');
const { KernelDesktopSession } = await import('./kernelDesktop.ts');

class MockClassList {
	constructor(el) {
		this._el = el;
		this._set = new Set();
	}
	_syncFromString(str) {
		this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
	}
	_toString() {
		return [...this._set].join(' ');
	}
	add(...names) {
		for (const n of names) if (n) this._set.add(n);
	}
	remove(...names) {
		for (const n of names) this._set.delete(n);
	}
	contains(name) {
		return this._set.has(name);
	}
	toggle(name, force) {
		if (force === true) {
			this._set.add(name);
			return true;
		}
		if (force === false) {
			this._set.delete(name);
			return false;
		}
		if (this._set.has(name)) {
			this._set.delete(name);
			return false;
		}
		this._set.add(name);
		return true;
	}
}

class MockElement {
	constructor(tagName, ownerDocument) {
		this.tagName = String(tagName || 'div').toUpperCase();
		this.ownerDocument = ownerDocument;
		this.children = [];
		this.parentNode = null;
		this.style = {
			setProperty: (k, v) => {
				this.style[k] = v;
			},
			getPropertyValue: (k) => this.style[k] ?? '',
			removeProperty: (k) => {
				delete this.style[k];
			},
		};
		this.attributes = new Map();
		this.listeners = new Map();
		this.classList = new MockClassList(this);
		this._textContent = '';
		this.hidden = false;
		this.disabled = false;
		this.readOnly = false;
		this.checked = false;
		this.indeterminate = false;
		this.multiple = false;
		this.selected = false;
		this.selectedIndex = -1;
		this.size = 0;
		this.type = '';
		this.name = '';
		this.value = '';
		this.title = '';
		this.tabIndex = 0;
		this.dataset = {};
		this.clientWidth = 1024;
		this.clientHeight = 768;
		this.scrollWidth = 0;
		this.scrollHeight = 0;
		this.offsetWidth = 0;
		this.offsetHeight = 0;
	}
	get className() {
		return this.classList._toString();
	}
	set className(val) {
		this.classList._syncFromString(val);
	}
	get textContent() {
		return this._textContent;
	}
	set textContent(val) {
		this._textContent = String(val ?? '');
		if (this._textContent === '') {
			for (const ch of this.children) ch.parentNode = null;
			this.children = [];
		}
	}
	get innerHTML() {
		return this._textContent;
	}
	set innerHTML(val) {
		this._textContent = String(val ?? '');
		if (this._textContent === '') {
			for (const ch of this.children) ch.parentNode = null;
			this.children = [];
		}
	}
	appendChild(child) {
		if (!child) return child;
		if (child.parentNode) child.remove();
		child.parentNode = this;
		this.children.push(child);
		return child;
	}
	append(...nodes) {
		for (const n of nodes) {
			if (typeof n === 'string') {
				this._textContent += n;
			} else if (n) {
				this.appendChild(n);
			}
		}
	}
	removeChild(child) {
		const idx = this.children.indexOf(child);
		if (idx >= 0) {
			this.children.splice(idx, 1);
			child.parentNode = null;
		}
		return child;
	}
	remove() {
		if (!this.parentNode) return;
		const idx = this.parentNode.children.indexOf(this);
		if (idx >= 0) this.parentNode.children.splice(idx, 1);
		this.parentNode = null;
	}
	setAttribute(k, v) {
		this.attributes.set(k, String(v));
		if (k === 'title') this.title = String(v);
	}
	getAttribute(k) {
		return this.attributes.has(k) ? this.attributes.get(k) : null;
	}
	removeAttribute(k) {
		this.attributes.delete(k);
	}
	addEventListener(type, fn) {
		if (!this.listeners.has(type)) this.listeners.set(type, new Set());
		this.listeners.get(type).add(fn);
	}
	removeEventListener(type, fn) {
		this.listeners.get(type)?.delete(fn);
	}
	dispatchEvent(ev) {
		const fns = this.listeners.get(ev.type);
		if (fns) {
			for (const fn of [...fns]) fn(ev);
		}
		return true;
	}
	click() {
		this.dispatchEvent({
			type: 'click',
			target: this,
			preventDefault() {},
			stopPropagation() {},
			stopImmediatePropagation() {},
		});
	}
	focus() {
		this.dispatchEvent({ type: 'focus', target: this });
	}
	contains(node) {
		let cur = node;
		while (cur) {
			if (cur === this) return true;
			cur = cur.parentNode;
		}
		return false;
	}
	getBoundingClientRect() {
		return { left: 0, top: 0, right: 1024, bottom: 768, width: 1024, height: 768 };
	}
	_matches(sel) {
		if (sel.startsWith('.')) {
			const parts = sel.split('.');
			for (let i = 1; i < parts.length; i++) {
				const part = parts[i];
				const attrIdx = part.indexOf('[');
				if (attrIdx >= 0) {
					const cls = part.slice(0, attrIdx);
					if (cls && !this.classList.contains(cls)) return false;
					const m = part.slice(attrIdx).match(/^\[([^=\]]+)="([^"]*)"\]$/);
					if (m && this.getAttribute(m[1]) !== m[2]) return false;
				} else if (!this.classList.contains(part)) {
					return false;
				}
			}
			return true;
		}
		return this.tagName === sel.toUpperCase();
	}
	querySelectorAll(selector) {
		const selectors = selector.split(',').map((s) => s.trim()).filter(Boolean);
		const out = [];
		const walk = (el) => {
			for (const ch of el.children) {
				if (selectors.some((s) => ch._matches(s))) out.push(ch);
				walk(ch);
			}
		};
		walk(this);
		return out;
	}
	querySelector(selector) {
		return this.querySelectorAll(selector)[0] ?? null;
	}
}

function createMockDocument() {
	const doc = {
		head: null,
		body: null,
		defaultView: null,
		createElement(tag) {
			return new MockElement(tag, doc);
		},
		createElementNS(_ns, tag) {
			return new MockElement(tag, doc);
		},
		createTextNode(text) {
			const el = new MockElement('#text', doc);
			el.textContent = text;
			return el;
		},
		getElementById() {
			return null;
		},
		addEventListener() {},
		removeEventListener() {},
	};
	doc.head = new MockElement('head', doc);
	doc.body = new MockElement('body', doc);
	return doc;
}

function installMockDom() {
	const doc = createMockDocument();
	const prevDoc = globalThis.document;
	const prevWin = globalThis.window;
	globalThis.document = doc;
	globalThis.window = {
		document: doc,
		addEventListener() {},
		removeEventListener() {},
		getComputedStyle: () => ({}),
		devicePixelRatio: 1,
	};
	doc.defaultView = globalThis.window;
	return {
		doc,
		restore() {
			globalThis.document = prevDoc;
			globalThis.window = prevWin;
		},
	};
}

async function callStdcall(hle, cpu, imports, dll, fn, args) {
	const entry = imports.register(dll, fn);
	cpu.esp = (STACK_TOP - 0x400) >>> 0;
	for (let i = args.length - 1; i >= 0; i--) cpu.push32(args[i] >>> 0);
	cpu.push32(0x0040_9999);
	await hle.dispatch(cpu, entry.thunkAddr);
	return cpu.eax >>> 0;
}

function allocWide(mem, str) {
	const ptr = mem.heapAlloc((str.length + 1) * 2, true);
	for (let i = 0; i < str.length; i++) {
		mem.writeU16(ptr + i * 2, str.charCodeAt(i));
	}
	mem.writeU16(ptr + str.length * 2, 0);
	return ptr;
}

test('HwndDomBridge maps buttons, edits, labels, listboxes, progress bars, menus, and windows across all eras', () => {
	const env = installMockDom();
	try {
		const host = env.doc.createElement('div');
		const eras = ['win95', 'win98', 'winme', 'winnt4', 'win2k', 'winxp', 'win7', 'win81', 'win10', 'win11'];
		const expectedFamilies = {
			win95: 'classic',
			win98: 'classic',
			winme: 'classic',
			winnt4: 'classic',
			win2k: 'classic',
			winxp: 'luna',
			win7: 'aero',
			win81: 'metro',
			win10: 'fluent',
			win11: 'mica',
		};

		const bridge = new HwndDomBridge(host, { era: 'win95', mapTopLevelWindows: true });
		for (const era of eras) {
			bridge.setEra(era);
			assert.equal(resolveEraFamily(era), expectedFamilies[era]);
			assert.equal(bridge.getLayerElement().getAttribute('data-era'), era);
			assert.equal(bridge.getLayerElement().getAttribute('data-era-family'), expectedFamilies[era]);
		}

		// Top-level dialog (#32770)
		assert.equal(
			bridge.syncCreate({
				hwnd: 0x100,
				parentHwnd: 0,
				className: '#32770',
				text: 'Settings',
				x: 40,
				y: 50,
				width: 360,
				height: 240,
				style: WS_VISIBLE,
				exStyle: 0,
				controlId: 0,
				visible: true,
				enabled: true,
			}),
			true,
		);
		const dlgEl = bridge.getElement(0x100);
		assert.ok(dlgEl);
		assert.equal(dlgEl.getAttribute('role'), 'dialog');
		assert.equal(dlgEl.style.transform, 'translate3d(40px, 50px, 0)');

		// Push button, checkbox, static label, edit, textarea, listbox, progress bar, menu
		const controls = [
			{ hwnd: 0x101, className: 'Button', style: WS_CHILD | WS_VISIBLE, text: '&OK', kind: 'button', tag: 'BUTTON' },
			{ hwnd: 0x102, className: 'Button', style: WS_CHILD | WS_VISIBLE | 0x0003, text: 'Enable GPU', kind: 'checkbox', tag: 'LABEL' },
			{ hwnd: 0x103, className: 'Static', style: WS_CHILD | WS_VISIBLE, text: 'Status:', kind: 'static', tag: 'DIV' },
			{ hwnd: 0x104, className: 'Edit', style: WS_CHILD | WS_VISIBLE, text: 'hello', kind: 'edit', tag: 'INPUT' },
			{ hwnd: 0x105, className: 'Edit', style: WS_CHILD | WS_VISIBLE | 0x0004, text: 'line1', kind: 'textarea', tag: 'TEXTAREA' },
			{ hwnd: 0x106, className: 'ListBox', style: WS_CHILD | WS_VISIBLE, text: '', kind: 'listbox', tag: 'SELECT' },
			{ hwnd: 0x107, className: 'msctls_progress32', style: WS_CHILD | WS_VISIBLE, text: '', kind: 'progress', tag: 'DIV' },
			{ hwnd: 0x108, className: '#32768', style: WS_VISIBLE, text: '', kind: 'menu', tag: 'DIV' },
		];

		for (let i = 0; i < controls.length; i++) {
			const c = controls[i];
			assert.equal(resolveHwndDomKind(c.className, c.style), c.kind);
			const ok = bridge.syncCreate({
				hwnd: c.hwnd,
				parentHwnd: c.hwnd === 0x108 ? 0 : 0x100,
				className: c.className,
				text: c.text,
				x: 10 + i * 12,
				y: 20 + i * 8,
				width: 120,
				height: 24,
				style: c.style,
				exStyle: 0,
				controlId: 1000 + i,
				visible: true,
				enabled: true,
				listItems: c.kind === 'listbox' ? ['Alpha', 'Beta', 'Gamma'] : undefined,
				selectedIndex: c.kind === 'listbox' ? 1 : undefined,
				progress: c.kind === 'progress' ? { min: 0, max: 200, pos: 50 } : undefined,
			});
			assert.equal(ok, true, `expected ${c.className} to map`);
			const el = bridge.getElement(c.hwnd);
			assert.ok(el);
			assert.equal(el.tagName, c.tag);
			assert.equal(el.style.transform, `translate3d(${10 + i * 12}px, ${20 + i * 8}px, 0)`);
		}

		// Verify progress bar GPU scaleX transform
		const progRecord = bridge.getRecord(0x107);
		assert.equal(progRecord.progressFillEl.style.transform, 'scaleX(0.2500)');
		bridge.syncProgress(0x107, 150, 0, 200);
		assert.equal(progRecord.progressFillEl.style.transform, 'scaleX(0.7500)');

		// Owner-draw button must NOT be eligible for DOM offload
		assert.equal(isHwndDomEligible({ className: 'Button', style: WS_CHILD | 0x000b, parentHwnd: 0x100 }), false);

		bridge.dispose();
		assert.equal(bridge.getStats().mappedCount, 0);
	} finally {
		env.restore();
	}
});

test('Win32HleSubsystem suppresses guest WM_PAINT and GDI rasterization for DOM-backed HWNDs', async () => {
	const env = installMockDom();
	try {
		const kernel = new NtKernel();
		const mem = new GuestMemory();
		const cpu = new X86Cpu(mem);
		const imports = new HleImportRegistry();

		let fbUpdates = 0;
		const invokedMsgs = [];
		const hle = new Win32HleSubsystem(kernel, mem, imports, {
			onFramebufferUpdate: () => {
				fbUpdates++;
			},
			onInvokeWndProc: async (_proc, hwnd, msg, wParam, lParam) => {
				invokedMsgs.push({ hwnd, msg, wParam, lParam });
				return 0;
			},
		});

		const host = env.doc.createElement('div');
		const bridge = new HwndDomBridge(host, { era: 'win10' });
		hle.attachHwndDomBridge(bridge);

		// Create a DOM-backed Button and Progress bar via CreateWindowExW
		const btnClassPtr = allocWide(mem, 'Button');
		const btnTextPtr = allocWide(mem, 'Click Me');
		const btnHwnd = await callStdcall(hle, cpu, imports, 'user32.dll', 'CreateWindowExW', [
			0, btnClassPtr, btnTextPtr, WS_CHILD | WS_VISIBLE, 12, 18, 100, 28, 0, 42, 0, 0,
		]);
		assert.ok(btnHwnd > 0);
		assert.equal(bridge.has(btnHwnd), true);

		const progClassPtr = allocWide(mem, 'msctls_progress32');
		const progHwnd = await callStdcall(hle, cpu, imports, 'user32.dll', 'CreateWindowExW', [
			0, progClassPtr, 0, WS_CHILD | WS_VISIBLE, 12, 60, 200, 18, 0, 43, 0, 0,
		]);
		assert.equal(bridge.has(progHwnd), true);

		// Trigger InvalidateRect, RedrawWindow, UpdateWindow, MoveWindow, SetWindowPos, SetWindowTextW, ShowWindow, EnableWindow
		await callStdcall(hle, cpu, imports, 'user32.dll', 'InvalidateRect', [btnHwnd, 0, 1]);
		await callStdcall(hle, cpu, imports, 'user32.dll', 'RedrawWindow', [btnHwnd, 0, 0, 0x0105]);
		await callStdcall(hle, cpu, imports, 'user32.dll', 'UpdateWindow', [btnHwnd]);
		await callStdcall(hle, cpu, imports, 'user32.dll', 'MoveWindow', [btnHwnd, 32, 44, 140, 32, 1]);
		await callStdcall(hle, cpu, imports, 'user32.dll', 'SetWindowPos', [btnHwnd, 0, 50, 60, 150, 34, 0x0040]);

		const newTextPtr = allocWide(mem, 'Updated Label');
		await callStdcall(hle, cpu, imports, 'user32.dll', 'SetWindowTextW', [btnHwnd, newTextPtr]);
		await callStdcall(hle, cpu, imports, 'user32.dll', 'EnableWindow', [btnHwnd, 0]);
		await callStdcall(hle, cpu, imports, 'user32.dll', 'ShowWindow', [btnHwnd, 0]);
		await callStdcall(hle, cpu, imports, 'user32.dll', 'ShowWindow', [btnHwnd, 5]);

		// Send BM_SETCHECK and PBM_SETPOS via SendMessageW
		await callStdcall(hle, cpu, imports, 'user32.dll', 'SendMessageW', [btnHwnd, BM_SETCHECK, 1, 0]);
		await callStdcall(hle, cpu, imports, 'user32.dll', 'SendMessageW', [progHwnd, 0x0402 /* PBM_SETPOS */, 65, 0]);

		// Call BeginPaint + EndPaint on DOM-backed button: must skip WM_ERASEBKGND and emitFramebuffer
		const psPtr = mem.heapAlloc(64, true);
		const hdc = await callStdcall(hle, cpu, imports, 'user32.dll', 'BeginPaint', [btnHwnd, psPtr]);
		assert.ok(hdc !== 0);
		assert.equal(mem.readU32(psPtr + 4), 0, 'fErase must be 0 for DOM-backed HWND');
		assert.equal(mem.readU32(psPtr + 16), 0, 'rcPaint.right must be 0 for DOM-backed HWND');
		assert.equal(mem.readU32(psPtr + 20), 0, 'rcPaint.bottom must be 0 for DOM-backed HWND');
		await callStdcall(hle, cpu, imports, 'user32.dll', 'EndPaint', [btnHwnd, psPtr]);

		// PeekMessage must report 0 pending WM_PAINT for DOM-backed HWNDs
		const msgPtr = mem.heapAlloc(32, true);
		const peekResult = await callStdcall(hle, cpu, imports, 'user32.dll', 'PeekMessageW', [msgPtr, 0, WM_PAINT, WM_PAINT, 1]);
		assert.equal(peekResult, 0, 'PeekMessageW must synthesize 0 WM_PAINT messages for DOM-backed HWNDs');

		// Assert 0 software paint cycles and 0 framebuffer updates
		const paintCallbacks = invokedMsgs.filter((m) => m.msg === WM_PAINT);
		assert.equal(paintCallbacks.length, 0, '0 guest WM_PAINT callbacks for DOM-backed HWNDs');
		assert.equal(fbUpdates, 0, '0 software framebuffer emits for DOM-backed HWNDs');
		assert.ok(hle.getSuppressedPaintCount() >= 4, 'suppressed paint counter incremented');
		assert.ok(bridge.getStats().skippedFramebufferEmits >= 1, 'skipped framebuffer emit recorded');

		// Verify DOM reflects all Win32 mutations directly
		const btnEl = bridge.getElement(btnHwnd);
		assert.equal(btnEl.textContent, 'Updated Label');
		assert.equal(btnEl.style.transform, 'translate3d(50px, 60px, 0)');
		assert.equal(btnEl.style.width, '150px');
		assert.equal(btnEl.style.height, '34px');
		assert.equal(btnEl.disabled, true);
		assert.equal(btnEl.hidden, false);

		const progRecord = bridge.getRecord(progHwnd);
		assert.equal(progRecord.progressFillEl.style.transform, 'scaleX(0.6500)');

		// DestroyWindow removes DOM element
		await callStdcall(hle, cpu, imports, 'user32.dll', 'DestroyWindow', [btnHwnd]);
		assert.equal(bridge.has(btnHwnd), false);
	} finally {
		env.restore();
	}
});

test('HwndDomBridge forwards DOM click, input, selection, focus, and menu events back to guest HWND', () => {
	const env = installMockDom();
	try {
		const host = env.doc.createElement('div');
		const received = [];
		const textUpdates = [];
		const focused = [];

		const bridge = new HwndDomBridge(host, {
			era: 'win11',
			mapTopLevelWindows: true,
			dispatchMessage: (m) => received.push(m),
			onTextInput: (hwnd, text) => textUpdates.push({ hwnd, text }),
			onFocusChange: (hwnd) => focused.push(hwnd),
		});

		bridge.syncCreate({
			hwnd: 0x200,
			parentHwnd: 0,
			className: '#32770',
			text: 'Dialog',
			x: 0,
			y: 0,
			width: 300,
			height: 200,
			style: WS_VISIBLE,
			exStyle: 0,
			controlId: 0,
			visible: true,
			enabled: true,
		});
		bridge.syncCreate({
			hwnd: 0x201,
			parentHwnd: 0x200,
			className: 'Button',
			text: 'Save',
			x: 10,
			y: 10,
			width: 80,
			height: 26,
			style: WS_CHILD | WS_VISIBLE,
			exStyle: 0,
			controlId: 501,
			visible: true,
			enabled: true,
		});
		bridge.syncCreate({
			hwnd: 0x202,
			parentHwnd: 0x200,
			className: 'Edit',
			text: '',
			x: 10,
			y: 44,
			width: 180,
			height: 24,
			style: WS_CHILD | WS_VISIBLE,
			exStyle: 0,
			controlId: 502,
			visible: true,
			enabled: true,
		});
		bridge.syncCreate({
			hwnd: 0x203,
			parentHwnd: 0x200,
			className: 'ListBox',
			text: '',
			x: 10,
			y: 78,
			width: 180,
			height: 60,
			style: WS_CHILD | WS_VISIBLE,
			exStyle: 0,
			controlId: 503,
			visible: true,
			enabled: true,
			listItems: ['One', 'Two'],
		});
		bridge.syncCreate({
			hwnd: 0x204,
			parentHwnd: 0x200,
			className: '#32768',
			text: '',
			x: 50,
			y: 50,
			width: 120,
			height: 60,
			style: WS_VISIBLE,
			exStyle: 0,
			controlId: 0,
			visible: true,
			enabled: true,
		});
		bridge.setMenuItems(0x204, [{ id: 9001, label: '&Copy' }]);

		// Button mousedown + mouseup + click
		const btnEl = bridge.getElement(0x201);
		btnEl.dispatchEvent({ type: 'mousedown', offsetX: 15, offsetY: 9 });
		btnEl.dispatchEvent({ type: 'mouseup', offsetX: 15, offsetY: 9 });
		btnEl.click();

		assert.ok(received.some((m) => m.hwnd === 0x201 && m.message === HDOM_WM_LBUTTONDOWN));
		assert.ok(received.some((m) => m.hwnd === 0x201 && m.message === HDOM_WM_LBUTTONUP));
		assert.ok(
			received.some(
				(m) =>
					m.hwnd === 0x200 &&
					m.message === HDOM_WM_COMMAND &&
					m.wParam === (((HDOM_BN_CLICKED << 16) | 501) >>> 0) &&
					m.lParam === 0x201,
			),
		);

		// Edit focus + input -> WM_SETFOCUS + EN_SETFOCUS + EN_CHANGE
		const editEl = bridge.getElement(0x202);
		editEl.focus();
		editEl.value = 'typed text';
		editEl.dispatchEvent({ type: 'input', target: editEl });

		assert.deepEqual(focused, [0x202]);
		assert.deepEqual(textUpdates, [{ hwnd: 0x202, text: 'typed text' }]);
		assert.ok(received.some((m) => m.hwnd === 0x202 && m.message === HDOM_WM_SETFOCUS));
		assert.ok(
			received.some(
				(m) =>
					m.hwnd === 0x200 &&
					m.message === HDOM_WM_COMMAND &&
					m.wParam === (((HDOM_EN_SETFOCUS << 16) | 502) >>> 0),
			),
		);
		assert.ok(
			received.some(
				(m) =>
					m.hwnd === 0x200 &&
					m.message === HDOM_WM_COMMAND &&
					m.wParam === (((HDOM_EN_CHANGE << 16) | 502) >>> 0),
			),
		);

		// ListBox change -> LBN_SELCHANGE
		const lbEl = bridge.getElement(0x203);
		lbEl.selectedIndex = 1;
		lbEl.dispatchEvent({ type: 'change', target: lbEl });
		assert.ok(
			received.some(
				(m) =>
					m.hwnd === 0x200 &&
					m.message === HDOM_WM_COMMAND &&
					m.wParam === (((HDOM_LBN_SELCHANGE << 16) | 503) >>> 0),
			),
		);

		// Menu item click -> WM_COMMAND(9001)
		const menuItemBtn = bridge.getElement(0x204).children[0];
		menuItemBtn.click();
		assert.ok(received.some((m) => m.hwnd === 0x200 && m.message === HDOM_WM_COMMAND && m.wParam === 9001));
	} finally {
		env.restore();
	}
});

test('Start Menu transitions are 100% pure CSS with 0 rAF/timer ticks across all 10 Windows eras', () => {
	const env = installMockDom();
	const prevRaf = globalThis.requestAnimationFrame;
	const prevSetTimeout = globalThis.setTimeout;
	const prevSetInterval = globalThis.setInterval;

	let rafCalls = 0;
	let timeoutCalls = 0;
	let intervalCalls = 0;

	try {
		const profiles = ['win95', 'win98', 'winme', 'winnt4', 'win2k', 'winxp', 'win7', 'win81', 'win10', 'win11'];
		assert.equal(profiles.length, 10);

		for (const profile of profiles) {
			const container = env.doc.createElement('div');
			const session = new KernelDesktopSession({ container, profile });
			try {
				session.mount();

				// Reset counters after initial mount (clock/process intervals)
				rafCalls = 0;
				timeoutCalls = 0;
				intervalCalls = 0;

				globalThis.requestAnimationFrame = () => {
					rafCalls++;
					return 1;
				};
				globalThis.setTimeout = () => {
					timeoutCalls++;
					return 1;
				};
				globalThis.setInterval = () => {
					intervalCalls++;
					return 1;
				};

				const startMenuEl = container.querySelector('.w32-kdesk-startmenu');
				assert.ok(startMenuEl, `${profile}: startMenuEl exists`);
				assert.equal(startMenuEl.getAttribute('data-open'), 'false');

				session.openStartMenu();
				assert.equal(startMenuEl.hidden, false);
				assert.equal(startMenuEl.classList.contains('start-menu--open'), true);
				assert.equal(startMenuEl.getAttribute('data-open'), 'true');

				session.closeStartMenu();
				assert.equal(startMenuEl.hidden, true);
				assert.equal(startMenuEl.classList.contains('start-menu--open'), false);
				assert.equal(startMenuEl.getAttribute('data-open'), 'false');

				session.toggleStartMenu();
				assert.equal(startMenuEl.getAttribute('data-open'), 'true');
				session.toggleStartMenu();
				assert.equal(startMenuEl.getAttribute('data-open'), 'false');

				assert.equal(rafCalls, 0, `${profile}: KernelDesktopSession Start Menu uses 0 requestAnimationFrame calls`);
				assert.equal(timeoutCalls, 0, `${profile}: KernelDesktopSession Start Menu uses 0 setTimeout calls`);
				assert.equal(intervalCalls, 0, `${profile}: KernelDesktopSession Start Menu uses 0 setInterval calls`);
			} finally {
				globalThis.requestAnimationFrame = prevRaf;
				globalThis.setTimeout = prevSetTimeout;
				globalThis.setInterval = prevSetInterval;
				session.dispose();
			}

			// Also verify Win32HtmlRenderer flagship Start Menu across all 10 eras
			const host = env.doc.createElement('div');
			const renderer = new Win32HtmlRenderer(host, {
				desktopShell: true,
				osProfile: profile,
				autoInjectStyles: false,
				onHostMessage: () => {},
			});
			try {
				const trayH =
					profile === 'win11'
						? 48
						: profile === 'win7' || profile === 'win81' || profile === 'win10'
							? 40
							: profile === 'winxp'
								? 30
								: 28;
				renderer.renderWindowTree({
					windows: [
						{
							hwnd: 0x100,
							parentHwnd: 0,
							className: 'Shell_TrayWnd',
							text: '',
							visible: true,
							enabled: true,
							style: 0x90000000,
							exStyle: 0,
							controlId: 0,
							rect: { left: 0, top: 768 - trayH, right: 1024, bottom: 768 },
							clientRect: { left: 0, top: 0, right: 1024, bottom: trayH },
							menu: null,
							children: [
								{
									hwnd: 0x104,
									parentHwnd: 0x100,
									className: 'Button',
									text: 'Start',
									visible: true,
									enabled: true,
									style: 0x50000000,
									exStyle: 0,
									controlId: 0x130,
									rect: { left: 2, top: 2, right: 64, bottom: trayH - 2 },
									clientRect: { left: 0, top: 0, right: 62, bottom: trayH - 4 },
									menu: null,
									children: [],
								},
							],
						},
					],
				});

				const smEl = host.querySelector('.w32-start-menu');
				assert.ok(smEl, `${profile}: Win32HtmlRenderer prewarmed Start Menu exists`);
				assert.equal(smEl.getAttribute('data-open'), 'false');

				rafCalls = 0;
				timeoutCalls = 0;
				intervalCalls = 0;
				globalThis.requestAnimationFrame = () => {
					rafCalls++;
					return 1;
				};
				globalThis.setTimeout = () => {
					timeoutCalls++;
					return 1;
				};
				globalThis.setInterval = () => {
					intervalCalls++;
					return 1;
				};

				const startBtn = host.querySelector('.w32-shell-start-btn, .w32-tb-win81-start, .w32-tb-win11-btn[title="Start"]');
				assert.ok(startBtn, `${profile}: Start button present`);
				startBtn.click();
				assert.equal(smEl.hidden, false);
				assert.equal(smEl.classList.contains('start-menu--open'), true);
				assert.equal(smEl.getAttribute('data-open'), 'true');

				startBtn.click();
				assert.equal(smEl.hidden, true);
				assert.equal(smEl.classList.contains('start-menu--open'), false);
				assert.equal(smEl.getAttribute('data-open'), 'false');

				assert.equal(rafCalls, 0, `${profile}: Win32HtmlRenderer Start Menu uses 0 requestAnimationFrame calls`);
				assert.equal(timeoutCalls, 0, `${profile}: Win32HtmlRenderer Start Menu uses 0 setTimeout calls`);
				assert.equal(intervalCalls, 0, `${profile}: Win32HtmlRenderer Start Menu uses 0 setInterval calls`);
			} finally {
				globalThis.requestAnimationFrame = prevRaf;
				globalThis.setTimeout = prevSetTimeout;
				globalThis.setInterval = prevSetInterval;
				renderer.destroy();
			}
		}

		// Verify pure-CSS guarantees in stylesheets
		const kdeskCss = fs.readFileSync(new URL('./kernelDesktop.css', import.meta.url), 'utf8');
		const htmlRendererSrc = fs.readFileSync(new URL('./htmlRenderer.ts', import.meta.url), 'utf8');
		const bridgeCss = fs.readFileSync(new URL('./hwndDomBridge.css', import.meta.url), 'utf8');

		assert.match(kdeskCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
		assert.match(kdeskCss, /\.w32-kdesk-startmenu--mica11[\s\S]*translate3d\(-50%,\s*0,\s*0\)/);
		assert.match(kdeskCss, /will-change:\s*transform,\s*opacity/);
		assert.doesNotMatch(kdeskCss, /\.w32-kdesk-metro-tile\s*\{[^}]*transition:[^;]*border-color/);

		assert.match(htmlRendererSrc, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
		assert.match(htmlRendererSrc, /\.w32-start-menu\.w32-sm-win11[\s\S]*translate3d\(-50%,\s*0,\s*0\)/);
		assert.match(htmlRendererSrc, /contain:\s*layout style paint/);

		assert.match(bridgeCss, /contain:\s*strict/);
		assert.match(bridgeCss, /content-visibility:\s*auto/);
		assert.match(bridgeCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
	} finally {
		globalThis.requestAnimationFrame = prevRaf;
		globalThis.setTimeout = prevSetTimeout;
		globalThis.setInterval = prevSetInterval;
		env.restore();
	}
});

test('DOM renderer enforces strict 1:1 pixel parity across all Windows eras (win31 through win11)', () => {
	const env = installMockDom();
	try {
		const expectedMetrics = [
			{ era: 'win31', family: 'win31', taskbarHeight: 0, titlebarHeight: 18, menuRowHeight: 16, progressHeight: 15, controlRadius: 0, windowRadius: 0 },
			{ era: 'win95', family: 'classic', taskbarHeight: 28, titlebarHeight: 18, menuRowHeight: 16, progressHeight: 15, controlRadius: 0, windowRadius: 0 },
			{ era: 'win98', family: 'classic', taskbarHeight: 28, titlebarHeight: 18, menuRowHeight: 16, progressHeight: 15, controlRadius: 0, windowRadius: 0 },
			{ era: 'winme', family: 'classic', taskbarHeight: 28, titlebarHeight: 18, menuRowHeight: 16, progressHeight: 15, controlRadius: 0, windowRadius: 0 },
			{ era: 'winnt4', family: 'classic', taskbarHeight: 28, titlebarHeight: 18, menuRowHeight: 16, progressHeight: 15, controlRadius: 0, windowRadius: 0 },
			{ era: 'win2k', family: 'classic', taskbarHeight: 28, titlebarHeight: 18, menuRowHeight: 16, progressHeight: 15, controlRadius: 0, windowRadius: 0 },
			{ era: 'winxp', family: 'luna', taskbarHeight: 30, titlebarHeight: 26, menuRowHeight: 16, progressHeight: 15, controlRadius: 3, windowRadius: 6 },
			{ era: 'win7', family: 'aero', taskbarHeight: 40, titlebarHeight: 28, menuRowHeight: 22, progressHeight: 17, controlRadius: 3, windowRadius: 6 },
			{ era: 'win81', family: 'metro', taskbarHeight: 40, titlebarHeight: 28, menuRowHeight: 22, progressHeight: 17, controlRadius: 0, windowRadius: 0 },
			{ era: 'win10', family: 'fluent', taskbarHeight: 40, titlebarHeight: 30, menuRowHeight: 22, progressHeight: 17, controlRadius: 0, windowRadius: 0 },
			{ era: 'win11', family: 'mica', taskbarHeight: 48, titlebarHeight: 32, menuRowHeight: 22, progressHeight: 17, controlRadius: 4, windowRadius: 8 },
		];

		const host = env.doc.createElement('div');
		const bridge = new HwndDomBridge(host, { era: 'win31', mapTopLevelWindows: true });

		for (const exp of expectedMetrics) {
			bridge.setEra(exp.era);
			const m = getEraSystemMetrics(exp.era);
			assert.equal(resolveEraFamily(exp.era), exp.family, `${exp.era}: family`);
			assert.equal(m.taskbarHeight, exp.taskbarHeight, `${exp.era}: taskbarHeight`);
			assert.equal(m.titlebarHeight, exp.titlebarHeight, `${exp.era}: titlebarHeight`);
			assert.equal(m.menuRowHeight, exp.menuRowHeight, `${exp.era}: menuRowHeight`);
			assert.equal(m.progressHeight, exp.progressHeight, `${exp.era}: progressHeight`);
			assert.equal(m.checkboxSize, 13, `${exp.era}: checkboxSize`);
			assert.equal(m.checkboxGap, 6, `${exp.era}: checkboxGap`);
			assert.equal(m.menuCheckGutter, 18, `${exp.era}: menuCheckGutter`);
			assert.equal(m.controlRadius, exp.controlRadius, `${exp.era}: controlRadius`);
			assert.equal(m.windowRadius, exp.windowRadius, `${exp.era}: windowRadius`);

			const layer = bridge.getLayerElement();
			assert.equal(layer.getAttribute('data-era'), exp.era);
			assert.equal(layer.getAttribute('data-era-family'), exp.family);
			assert.equal(layer.style.getPropertyValue('--hdom-taskbar-h'), `${exp.taskbarHeight}px`);
			assert.equal(layer.style.getPropertyValue('--hdom-titlebar-h'), `${exp.titlebarHeight}px`);
			assert.equal(layer.style.getPropertyValue('--hdom-menu-row-h'), `${exp.menuRowHeight}px`);
			assert.equal(layer.style.getPropertyValue('--hdom-progress-h'), `${exp.progressHeight}px`);
		}

		// Integer translate3d pixel snapping with fractional and non-finite inputs
		assert.equal(snapPixel(12.7), 13);
		assert.equal(snapPixel(44.3), 44);
		assert.equal(snapPixel(Number.NaN), 0);
		assert.equal(snapPixel(Number.POSITIVE_INFINITY), 0);

		bridge.syncCreate({
			hwnd: 0x301,
			parentHwnd: 0,
			className: 'Button',
			text: 'OK',
			x: 12.7,
			y: 44.3,
			width: 99.6,
			height: 23.4,
			style: WS_CHILD | WS_VISIBLE | 0x0001 /* BS_DEFPUSHBUTTON */,
			exStyle: 0,
			controlId: 1,
			visible: true,
			enabled: true,
		});
		const defBtn = bridge.getElement(0x301);
		assert.ok(defBtn);
		assert.equal(defBtn.style.transform, 'translate3d(13px, 44px, 0)');
		assert.equal(defBtn.style.width, '100px');
		assert.equal(defBtn.style.height, '23px');
		assert.equal(defBtn.getAttribute('data-default'), 'true');
		assert.equal(defBtn.classList.contains('w32-hdom-button--default'), true);

		// Subpixel move via syncBounds snaps cleanly to integers
		bridge.syncBounds(0x301, 100.49, 200.51, 88.2, 24.8);
		assert.equal(defBtn.style.transform, 'translate3d(100px, 201px, 0)');
		assert.equal(defBtn.style.width, '88px');
		assert.equal(defBtn.style.height, '25px');

		// Popup menu renders 18px checkmark gutter and 1px etched separator
		bridge.syncCreate({
			hwnd: 0x302,
			parentHwnd: 0,
			className: '#32768',
			text: '',
			x: 10.2,
			y: 20.8,
			width: 140.4,
			height: 64.6,
			style: WS_VISIBLE,
			exStyle: 0,
			controlId: 0,
			visible: true,
			enabled: true,
		});
		bridge.setMenuItems(0x302, [
			{ id: 1, label: '&Status Bar', checked: true },
			{ id: 0, label: '', separator: true },
			{ id: 2, label: 'E&xit' },
		]);
		const menuEl = bridge.getElement(0x302);
		assert.equal(menuEl.style.transform, 'translate3d(10px, 21px, 0)');
		assert.equal(menuEl.children.length, 3);
		assert.equal(menuEl.children[0].querySelector('.w32-hdom-menuitem-check').textContent, '\u2713');
		assert.equal(menuEl.children[0].querySelector('.w32-hdom-menuitem-label').textContent, 'Status Bar');
		assert.equal(menuEl.children[1].classList.contains('w32-hdom-menusep'), true);
		assert.equal(menuEl.children[1].getAttribute('role'), 'separator');

		bridge.dispose();

		// Verify strict CSS pixel-parity rules across hwndDomBridge.css, kernelDesktop.css, htmlRenderer.ts
		const bridgeCss = fs.readFileSync(new URL('./hwndDomBridge.css', import.meta.url), 'utf8');
		const kdeskCss = fs.readFileSync(new URL('./kernelDesktop.css', import.meta.url), 'utf8');
		const bridgeTs = fs.readFileSync(new URL('./hwndDomBridge.ts', import.meta.url), 'utf8');
		const htmlRendererTs = fs.readFileSync(new URL('./htmlRenderer.ts', import.meta.url), 'utf8');

		// Active bundle stylesheet import wiring
		assert.match(kdeskCss, /@import\s+['"]\.\/hwndDomBridge\.css['"];/);
		assert.match(bridgeTs, /import\(['"]\.\/hwndDomBridge\.css['"]\)/);
		assert.match(htmlRendererTs, /import\(['"]\.\/hwndDomBridge\.css['"]\)/);

		// Box-sizing everywhere
		assert.match(bridgeCss, /\.w32-hdom-layer\s*\*\s*,[\s\S]*box-sizing:\s*border-box/);

		// Classic 2px asymmetric EDGE_RAISED & EDGE_SUNKEN bevels + focus frame + dotted inner rect + 1px press shift
		assert.match(bridgeCss, /\.w32-hdom-button\s*\{[^}]*border-top:\s*1px solid #ffffff[^}]*border-right:\s*1px solid #000000[^}]*box-shadow:\s*inset 1px 1px 0 #dfdfdf,\s*inset -1px -1px 0 #808080/);
		assert.match(bridgeCss, /\.w32-hdom-button--default[\s\S]*outline:\s*1px solid #000000/);
		assert.match(bridgeCss, /\.w32-hdom-button:focus-visible::after[\s\S]*border:\s*1px dotted #000000/);
		assert.match(bridgeCss, /\.w32-hdom-button:active:not\(:disabled\)\s*\{[^}]*padding:\s*3px 7px 1px 9px/);
		assert.match(bridgeCss, /\.w32-hdom-edit\s*\{[^}]*padding:\s*2px 3px[^}]*border-top:\s*1px solid #808080[^}]*border-right:\s*1px solid #ffffff[^}]*box-shadow:\s*inset 1px 1px 0 #000000,\s*inset -1px -1px 0 #dfdfdf/);

		// Classic & Win 3.1 bitmap font-smoothing
		assert.match(bridgeCss, /\[data-era-family="win31"\][\s\S]*-webkit-font-smoothing:\s*none;\s*font-smooth:\s*never/);
		assert.match(bridgeCss, /\[data-era-family="win31"\]\s*\.w32-hdom-window-titlebar\s*\{[^}]*height:\s*18px[^}]*background:\s*#000080/);
		assert.match(bridgeCss, /\[data-era-family="win31"\]\s*\.w32-hdom-button\s*\{[^}]*border:\s*1px solid #000000[^}]*box-shadow:\s*inset 1px 1px 0 #ffffff,\s*inset -1px -1px 0 #808080/);
		assert.match(kdeskCss, /-webkit-font-smoothing:\s*none;\s*font-smooth:\s*never/);
		assert.match(htmlRendererTs, /data-w32-os="win31"[\s\S]*font-family:\s*"System",\s*"MS Sans Serif"/);

		// Win XP Luna exact fidelity
		assert.match(bridgeCss, /\[data-era-family="luna"\]\s*\.w32-hdom-window\s*\{[^}]*background:\s*#ece9d8/);
		assert.match(bridgeCss, /\[data-era-family="luna"\]\s*\.w32-hdom-button\s*\{[^}]*#ffffff 0%,\s*#f3f2eb 50%,\s*#e5e3d8 100%[^}]*border:\s*1px solid #003c74[^}]*border-radius:\s*3px/);
		assert.match(bridgeCss, /\[data-era-family="luna"\]\s*\.w32-hdom-button:hover:not\(:disabled\)\s*\{[^}]*#fdd889[^}]*#e59700/);
		assert.match(bridgeCss, /\[data-era-family="luna"\]\s*\.w32-hdom-taskbar\s*\{[^}]*height:\s*30px/);

		// Win 7 Aero exact fidelity (45%/50% split sheen, #707070 -> #3c7fb1, 40px taskbar, 13x13 check)
		assert.match(bridgeCss, /\[data-era-family="aero"\]\s*\.w32-hdom-button\s*\{[^}]*#f2f2f2 0%,\s*#ebebeb 45%,\s*#dddddd 50%,\s*#cfcfcf 100%[^}]*border:\s*1px solid #707070[^}]*border-radius:\s*3px/);
		assert.match(bridgeCss, /\[data-era-family="aero"\]\s*\.w32-hdom-button:hover:not\(:disabled\)\s*\{[^}]*border-color:\s*#3c7fb1/);
		assert.match(bridgeCss, /\[data-era-family="aero"\]\s*\.w32-hdom-taskbar\s*\{[^}]*height:\s*40px/);
		assert.match(bridgeCss, /\.w32-hdom-check > input,\s*\.w32-hdom-radio > input\s*\{[^}]*width:\s*13px;\s*height:\s*13px/);
		assert.match(bridgeCss, /\.w32-hdom-check,\s*\.w32-hdom-radio\s*\{[^}]*gap:\s*6px/);

		// Win 8.1 Metro, Win 10 Fluent, Win 11 Mica exact fidelity
		assert.match(bridgeCss, /\[data-era-family="metro"\]\s*\.w32-hdom-button\s*\{[^}]*background:\s*#f0f0f0[^}]*border:\s*1px solid #acacac[^}]*border-radius:\s*0/);
		assert.match(bridgeCss, /\[data-era-family="metro"\]\s*\.w32-hdom-button:hover:not\(:disabled\)\s*\{[^}]*border-color:\s*#7eb4ea/);
		assert.match(bridgeCss, /\[data-era-family="fluent"\]\s*\.w32-hdom-button\s*\{[^}]*background:\s*#e1e1e1[^}]*border:\s*1px solid #adadad[^}]*border-radius:\s*0/);
		assert.match(bridgeCss, /\[data-era-family="fluent"\]\s*\.w32-hdom-button:hover:not\(:disabled\)\s*\{[^}]*border-color:\s*#0078d7/);
		assert.match(bridgeCss, /\[data-era-family="mica"\]\s*\.w32-hdom-window\s*\{[^}]*border:\s*1px solid rgba\(0, 0, 0, 0\.08\)[^}]*border-radius:\s*8px/);
		assert.match(bridgeCss, /\[data-era-family="mica"\]\s*\.w32-hdom-button\s*\{[^}]*background:\s*#fbfbfb[^}]*border:\s*1px solid rgba\(0, 0, 0, 0\.08\)[^}]*border-radius:\s*4px/);
		assert.match(bridgeCss, /\[data-era-family="mica"\]\s*\.w32-hdom-button--default[\s\S]*background:\s*#0067c0/);
		assert.match(bridgeCss, /\[data-era-family="mica"\]\s*\.w32-hdom-taskbar\s*\{[^}]*height:\s*48px[^}]*justify-content:\s*center/);

		// Menu & Progress metrics
		assert.match(bridgeCss, /\.w32-hdom-menuitem-check\s*\{[^}]*width:\s*18px/);
		assert.match(bridgeCss, /\.w32-hdom-menusep\s*\{[^}]*border-top:\s*1px solid #808080[^}]*border-bottom:\s*1px solid #ffffff/);
		assert.match(bridgeCss, /\.w32-hdom-progress\s*\{[^}]*min-height:\s*15px/);
		assert.match(bridgeCss, /\.w32-hdom-progress-fill\s*\{[^}]*repeating-linear-gradient\(90deg,\s*#000080/);
		assert.match(bridgeCss, /\[data-era-family="aero"\]\s*\.w32-hdom-progress\s*\{[^}]*height:\s*17px/);
	} finally {
		env.restore();
	}
});

test('Framework parity: per-era caption buttons, DrawFocusRect, disabled etching, scrollbars, menubars, and fonts', () => {
	const env = installMockDom();
	try {
		const captionSpecs = [
			{ era: 'win31', btnW: 18, maxW: 18, closeW: 18, btnH: 18, closeGap: 0, sbW: 16, mbH: 19, selBg: '#000080', font: '"System", "MS Sans Serif", sans-serif', fontSize: 11 },
			{ era: 'win95', btnW: 16, maxW: 16, closeW: 16, btnH: 14, closeGap: 2, sbW: 16, mbH: 19, selBg: '#000080', font: '"MS Sans Serif", Tahoma, sans-serif', fontSize: 11 },
			{ era: 'win98', btnW: 16, maxW: 16, closeW: 16, btnH: 14, closeGap: 2, sbW: 16, mbH: 19, selBg: '#000080', font: '"MS Sans Serif", Tahoma, sans-serif', fontSize: 11 },
			{ era: 'winme', btnW: 16, maxW: 16, closeW: 16, btnH: 14, closeGap: 2, sbW: 16, mbH: 19, selBg: '#000080', font: '"MS Sans Serif", Tahoma, sans-serif', fontSize: 11 },
			{ era: 'winnt4', btnW: 16, maxW: 16, closeW: 16, btnH: 14, closeGap: 2, sbW: 16, mbH: 19, selBg: '#000080', font: '"MS Sans Serif", Tahoma, sans-serif', fontSize: 11 },
			{ era: 'win2k', btnW: 16, maxW: 16, closeW: 16, btnH: 14, closeGap: 2, sbW: 16, mbH: 19, selBg: '#0a246a', font: 'Tahoma, "MS Sans Serif", sans-serif', fontSize: 11 },
			{ era: 'winxp', btnW: 21, maxW: 21, closeW: 21, btnH: 21, closeGap: 2, sbW: 17, mbH: 20, selBg: '#316ac5', font: 'Tahoma, "MS Sans Serif", sans-serif', fontSize: 11 },
			{ era: 'win7', btnW: 29, maxW: 27, closeW: 49, btnH: 20, closeGap: 0, sbW: 17, mbH: 20, selBg: '#3399ff', font: '"Segoe UI", Tahoma, sans-serif', fontSize: 12 },
			{ era: 'win81', btnW: 45, maxW: 45, closeW: 45, btnH: 26, closeGap: 0, sbW: 17, mbH: 22, selBg: '#0078d7', font: '"Segoe UI", Tahoma, sans-serif', fontSize: 12 },
			{ era: 'win10', btnW: 46, maxW: 46, closeW: 46, btnH: 32, closeGap: 0, sbW: 17, mbH: 22, selBg: '#0078d7', font: '"Segoe UI", Tahoma, sans-serif', fontSize: 12 },
			{ era: 'win11', btnW: 46, maxW: 46, closeW: 46, btnH: 32, closeGap: 0, sbW: 12, mbH: 26, selBg: 'rgba(0, 0, 0, 0.04)', font: '"Segoe UI Variable", "Segoe UI", sans-serif', fontSize: 12 },
		];

		const host = env.doc.createElement('div');
		const bridge = new HwndDomBridge(host, { era: 'win95' });

		for (const s of captionSpecs) {
			bridge.setEra(s.era);
			const m = getEraSystemMetrics(s.era);
			assert.equal(m.captionButtonWidth, s.btnW, `${s.era}: captionButtonWidth`);
			assert.equal(m.captionMaxButtonWidth, s.maxW, `${s.era}: captionMaxButtonWidth`);
			assert.equal(m.captionCloseWidth, s.closeW, `${s.era}: captionCloseWidth`);
			assert.equal(m.captionButtonHeight, s.btnH, `${s.era}: captionButtonHeight`);
			assert.equal(m.captionCloseGap, s.closeGap, `${s.era}: captionCloseGap`);
			assert.equal(m.scrollbarWidth, s.sbW, `${s.era}: scrollbarWidth`);
			assert.equal(m.menubarHeight, s.mbH, `${s.era}: menubarHeight`);
			assert.equal(m.menuSelectionBg, s.selBg, `${s.era}: menuSelectionBg`);
			assert.equal(m.fontFamily, s.font, `${s.era}: fontFamily`);
			assert.equal(m.fontSize, s.fontSize, `${s.era}: fontSize`);

			const layer = bridge.getLayerElement();
			assert.equal(layer.style.getPropertyValue('--hdom-caption-btn-w'), `${s.btnW}px`);
			assert.equal(layer.style.getPropertyValue('--hdom-caption-btn-h'), `${s.btnH}px`);
			assert.equal(layer.style.getPropertyValue('--hdom-caption-close-w'), `${s.closeW}px`);
			assert.equal(layer.style.getPropertyValue('--hdom-scrollbar-w'), `${s.sbW}px`);
			assert.equal(layer.style.getPropertyValue('--hdom-menubar-h'), `${s.mbH}px`);
			assert.equal(layer.style.getPropertyValue('--hdom-menu-sel-bg'), s.selBg);
		}
		bridge.dispose();

		const bridgeCss = fs.readFileSync(new URL('./hwndDomBridge.css', import.meta.url), 'utf8');
		const kdeskCss = fs.readFileSync(new URL('./kernelDesktop.css', import.meta.url), 'utf8');
		const htmlRendererTs = fs.readFileSync(new URL('./htmlRenderer.ts', import.meta.url), 'utf8');

		// 1. Disabled control etching (#808080 with 1px 1px 0 #ffffff highlight on classic)
		assert.match(bridgeCss, /\.w32-hdom-node\[data-disabled="true"\][\s\S]*color:\s*#808080;\s*text-shadow:\s*1px 1px 0 #ffffff/);
		assert.match(htmlRendererTs, /\.w32-btn:disabled\s*\{[^}]*color:\s*#808080;\s*text-shadow:\s*1px 1px 0 #ffffff/);
		assert.match(kdeskCss, /\.w32-kdesk-btn:disabled\s*\{[^}]*color:\s*#808080;\s*text-shadow:\s*1px 1px 0 #ffffff/);

		// 2. DrawFocusRect dotted focus (inset 3px inside push buttons + around checkbox/radio label) and browser outline suppression
		assert.match(bridgeCss, /\.w32-hdom-button:focus-visible::after,\s*\.w32-hdom-button:focus::after\s*\{[^}]*inset:\s*3px;[^}]*border:\s*1px dotted #000000/);
		assert.match(bridgeCss, /\.w32-hdom-check:focus-within > span,\s*\.w32-hdom-radio:focus-within > span\s*\{[^}]*outline:\s*1px dotted #000000/);
		assert.match(htmlRendererTs, /\.w32-btn:focus-visible::after,\s*\.w32-btn:focus::after\s*\{[^}]*inset:\s*3px;[^}]*border:\s*1px dotted #000000/);
		assert.match(htmlRendererTs, /\.w32-check-label:focus-within > span\s*\{[^}]*outline:\s*1px dotted #000000/);
		assert.match(kdeskCss, /\.w32-kdesk-btn:focus-visible::after,\s*\.w32-kdesk-btn:focus::after\s*\{[^}]*inset:\s*3px;[^}]*border:\s*1px dotted #000000/);

		// 3. Per-era caption button geometry in htmlRenderer.ts and hwndDomBridge.css
		assert.match(htmlRendererTs, /data-w32-os="win31"\]\s*\.w32-caption-btn\s*\{[^}]*width:\s*18px;[^}]*height:\s*18px;[^}]*border:\s*1px solid #000000/);
		assert.match(htmlRendererTs, /\.w32-caption-btn\s*\{[^}]*width:\s*16px;\s*height:\s*14px/);
		assert.match(htmlRendererTs, /\.w32-caption-btn-close\s*\{\s*margin-left:\s*2px/);
		assert.match(htmlRendererTs, /data-w32-os="winxp"\]\s*\.w32-caption-btn\s*\{[^}]*width:\s*21px;[^}]*height:\s*21px;[^}]*border-radius:\s*3px/);
		assert.match(htmlRendererTs, /data-w32-os="winxp"\]\s*\.w32-caption-btn-close\s*\{[^}]*#e4583c 0%,\s*#c42b1c 100%[^}]*border:\s*1px solid #ffffff/);
		assert.match(htmlRendererTs, /data-w32-os="win7"\]\s*\.w32-caption-btns\s*\{[^}]*border-radius:\s*0 0 4px 4px/);
		assert.match(htmlRendererTs, /data-w32-os="win7"\]\s*\.w32-caption-btn\s*\{[^}]*width:\s*29px;[^}]*height:\s*20px/);
		assert.match(htmlRendererTs, /data-w32-os="win7"\]\s*\.w32-caption-btn-max\s*\{[^}]*width:\s*27px/);
		assert.match(htmlRendererTs, /data-w32-os="win7"\]\s*\.w32-caption-btn-close\s*\{[^}]*width:\s*49px/);
		assert.match(htmlRendererTs, /data-w32-os="win7"\]\s*\.w32-caption-btn-close:hover\s*\{[^}]*#e85a47[^}]*#c5221f/);
		assert.match(htmlRendererTs, /data-w32-os="win81"\]\s*\.w32-caption-btn\s*\{[^}]*width:\s*45px;[^}]*height:\s*26px/);
		assert.match(htmlRendererTs, /data-w32-os="win10"\]\s*\.w32-caption-btn\s*\{[^}]*width:\s*46px;[^}]*height:\s*32px/);
		assert.match(htmlRendererTs, /data-w32-os="win11"\]\s*\.w32-caption-btn\s*\{[^}]*width:\s*46px;[^}]*height:\s*32px/);
		assert.match(htmlRendererTs, /data-w32-os="win10"\]\s*\.w32-caption-btn-close:hover\s*\{[^}]*background:\s*#e81123;[^}]*color:\s*#ffffff/);
		assert.match(htmlRendererTs, /data-w32-os="win11"\]\s*\.w32-caption-btn-close:hover\s*\{[^}]*background:\s*#e81123;[^}]*color:\s*#ffffff/);

		// 4. Exact menu selection colors & menubar heights
		assert.match(bridgeCss, /\[data-era="win2k"\]\s*\.w32-hdom-menuitem:hover\s*\{[^}]*background:\s*#0a246a/);
		assert.match(bridgeCss, /\[data-era-family="luna"\]\s*\.w32-hdom-menuitem:hover\s*\{[^}]*background:\s*#316ac5/);
		assert.match(bridgeCss, /\[data-era-family="aero"\]\s*\.w32-hdom-menuitem:hover\s*\{[^}]*#3399ff/);
		assert.match(bridgeCss, /\[data-era-family="fluent"\]\s*\.w32-hdom-menuitem:hover\s*\{[^}]*background:\s*#0078d7/);
		assert.match(bridgeCss, /\[data-era-family="mica"\]\s*\.w32-hdom-menuitem:hover\s*\{[^}]*background:\s*rgba\(0, 0, 0, 0\.04\)/);
		assert.match(htmlRendererTs, /data-w32-os="winxp"\]\s*\.w32-menubar\s*\{[^}]*height:\s*20px/);
		assert.match(htmlRendererTs, /data-w32-os="win7"\]\s*\.w32-menubar\s*\{[^}]*height:\s*20px/);
		assert.match(htmlRendererTs, /data-w32-os="win10"\]\s*\.w32-menu-item:hover:not\(\.w32-disabled\)\s*\{[^}]*background:\s*#0078d7;[^}]*color:\s*#ffffff/);
		assert.match(htmlRendererTs, /data-w32-os="win11"\]\s*\.w32-menu-item:hover:not\(\.w32-disabled\)\s*\{[^}]*background:\s*rgba\(0, 0, 0, 0\.04\)/);

		// 5. Exact scrollbar widths (16px classic, 17px XP/7/10, 12px Win 11)
		assert.match(htmlRendererTs, /data-win-theme="classic"\]\s*\.w32-client::-webkit-scrollbar\s*\{[^}]*width:\s*16px;\s*height:\s*16px/);
		assert.match(htmlRendererTs, /data-win-theme="fluent10"\]\s*\.w32-client::-webkit-scrollbar\s*\{[^}]*width:\s*17px;\s*height:\s*17px/);
		assert.match(htmlRendererTs, /data-w32-os="win11"\]\s*\.w32-client::-webkit-scrollbar\s*\{[^}]*width:\s*12px;\s*height:\s*12px/);

		// 6. Exact era font stacks & smoothing
		assert.match(bridgeCss, /\[data-era="win2k"\]\s*\.w32-hdom-node\s*\{[^}]*font-family:\s*Tahoma,\s*"MS Sans Serif"/);
		assert.match(bridgeCss, /\[data-era-family="luna"\]\s*\.w32-hdom-node\s*\{[^}]*font-family:\s*Tahoma[^}]*-webkit-font-smoothing:\s*none;\s*font-smooth:\s*never/);
		assert.match(kdeskCss, /\.w32-kdesk--mica11\s*\{[^}]*font-family:\s*'Segoe UI Variable',\s*'Segoe UI'/);
	} finally {
		env.restore();
	}
});

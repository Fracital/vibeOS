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

const { GuestMemory } = await import('../x86hle/memory.ts');
const { X86Cpu } = await import('../x86hle/cpu.ts');
const { HleImportRegistry } = await import('../x86hle/peLoader.ts');
const {
	S_OK,
	IID_IActivationFactory,
	writeGuid,
} = await import('./winrtCore.ts');
const { WinRtEvent } = await import('./uwpAppModel.ts');
const {
	Button,
	Grid,
	ListView,
	Page,
	ScrollViewer,
	Slider,
	SolidColorBrush,
	StackPanel,
	TextBlock,
	TextBox,
	ToggleSwitch,
	IID_IApplicationStatics,
	IID_IWindowStatics,
} = await import('./xamlHost.ts');
const {
	UwpRuntimeHost,
	tryDispatchUwpDll,
} = await import('./uwpDlls.ts');
const {
	WebView2Engine,
	WEBVIEW2_IIDS,
} = await import('../x86hle/webview2.ts');
const { Win32GraphicsEngine } = await import('../x86hle/winGraphics.ts');

// Minimal DOM mock for testing live DOM mounting & event dispatch in Node.js.
function createMockDocument() {
	class MockElement {
		constructor(tagName, ownerDocument) {
			this.tagName = tagName.toUpperCase();
			this.ownerDocument = ownerDocument;
			this.children = [];
			this.parentElement = null;
			this.dataset = {};
			this.style = {};
			this.attributes = new Map();
			this.listeners = new Map();
			this._textContent = '';
			this.value = '';
			this.placeholder = '';
			this.readOnly = false;
			this.disabled = false;
			this.checked = false;
			this.type = '';
			this.min = '';
			this.max = '';
			this.step = '';
			this.selected = false;
			this.src = '';
			this.srcdoc = '';
			this.contentWindow = null;
		}
		get innerHTML() {
			return this._textContent;
		}
		set innerHTML(v) {
			this._textContent = String(v);
			if (v === '') {
				for (const c of this.children) c.parentElement = null;
				this.children.length = 0;
			}
		}
		get textContent() {
			return this._textContent;
		}
		set textContent(v) {
			this._textContent = String(v);
		}
		appendChild(child) {
			child.parentElement = this;
			this.children.push(child);
			return child;
		}
		removeChild(child) {
			const idx = this.children.indexOf(child);
			if (idx >= 0) {
				this.children.splice(idx, 1);
				child.parentElement = null;
			}
			return child;
		}
		remove() {
			if (this.parentElement) this.parentElement.removeChild(this);
		}
		setAttribute(name, value) {
			this.attributes.set(name, String(value));
		}
		getAttribute(name) {
			return this.attributes.get(name) ?? null;
		}
		removeAttribute(name) {
			this.attributes.delete(name);
			if (name === 'srcdoc') this.srcdoc = '';
		}
		addEventListener(type, fn) {
			let arr = this.listeners.get(type);
			if (!arr) {
				arr = [];
				this.listeners.set(type, arr);
			}
			arr.push(fn);
		}
		dispatchEvent(type, event = {}) {
			const arr = this.listeners.get(type) ?? [];
			for (const fn of arr) fn(event);
		}
		findAll(predicate, out = []) {
			if (predicate(this)) out.push(this);
			for (const c of this.children) c.findAll(predicate, out);
			return out;
		}
	}

	const doc = {
		createElement(tag) {
			const el = new MockElement(tag, doc);
			if (tag.toLowerCase() === 'iframe') {
				const posted = [];
				el.contentWindow = {
					posted,
					eval(script) {
						return Function(`"use strict"; return (${script});`)();
					},
					postMessage(msg, targetOrigin) {
						posted.push({ msg, targetOrigin });
					},
				};
			}
			return el;
		},
	};
	return doc;
}

function createStdcallHarness() {
	const mem = new GuestMemory(16, 64);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const readArg = (c, index) => mem.readU32((c.esp + 4 + index * 4) >>> 0);
	const returnStdcall = (c, retVal, argCount) => {
		const retAddr = mem.readU32(c.esp);
		c.eax = retVal >>> 0;
		c.esp = (c.esp + 4 + argCount * 4) >>> 0;
		c.eip = retAddr;
	};
	const returnCdecl = (c, retVal) => {
		const retAddr = mem.readU32(c.esp);
		c.eax = retVal >>> 0;
		c.esp = (c.esp + 4) >>> 0;
		c.eip = retAddr;
	};
	return { mem, cpu, imports, readArg, returnStdcall, returnCdecl };
}

function f32Bits(v) {
	const b = new ArrayBuffer(4);
	new Float32Array(b)[0] = v;
	return new Uint32Array(b)[0];
}

// Build a minimal valid 2x2 24bpp bottom-up BMP:
// top-left=(255,0,0), top-right=(0,255,0), bottom-left=(0,0,255), bottom-right=(255,255,0)
function buildTestBmp2x2() {
	const rowStride = 8; // 2 * 3 = 6 padded to 4-byte boundary -> 8
	const fileSize = 54 + rowStride * 2;
	const buf = new Uint8Array(fileSize);
	const dv = new DataView(buf.buffer);
	buf[0] = 0x42; // 'B'
	buf[1] = 0x4d; // 'M'
	dv.setUint32(2, fileSize, true);
	dv.setUint32(10, 54, true); // pixel offset
	dv.setUint32(14, 40, true); // DIB header size
	dv.setInt32(18, 2, true); // width
	dv.setInt32(22, 2, true); // height (positive = bottom-up)
	dv.setUint16(26, 1, true); // planes
	dv.setUint16(28, 24, true); // bpp
	// Bottom row (y=1): (0,0,255) BGR=[255,0,0], (255,255,0) BGR=[0,255,255]
	buf.set([255, 0, 0, 0, 255, 255], 54);
	// Top row (y=0): (255,0,0) BGR=[0,0,255], (0,255,0) BGR=[0,255,0]
	buf.set([0, 0, 255, 0, 255, 0], 54 + rowStride);
	return buf;
}

// Build a minimal valid 2x1 RGBA PNG using an uncompressed zlib DEFLATE stored block.
function buildTestPng2x1() {
	const crcTable = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
		crcTable[n] = c >>> 0;
	}
	const crc32 = (data) => {
		let c = 0xffffffff;
		for (let i = 0; i < data.length; i++) c = crcTable[(c ^ data[i]) & 0xff] ^ (c >>> 8);
		return (c ^ 0xffffffff) >>> 0;
	};
	const adler32 = (data) => {
		let s1 = 1;
		let s2 = 0;
		for (let i = 0; i < data.length; i++) {
			s1 = (s1 + data[i]) % 65521;
			s2 = (s2 + s1) % 65521;
		}
		return ((s2 << 16) | s1) >>> 0;
	};
	const makeChunk = (type, payload) => {
		const out = new Uint8Array(12 + payload.length);
		const dv = new DataView(out.buffer);
		dv.setUint32(0, payload.length, false);
		for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
		out.set(payload, 8);
		dv.setUint32(8 + payload.length, crc32(out.subarray(4, 8 + payload.length)), false);
		return out;
	};

	const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const ihdr = new Uint8Array(13);
	const ihdrDv = new DataView(ihdr.buffer);
	ihdrDv.setUint32(0, 2, false); // width=2
	ihdrDv.setUint32(4, 1, false); // height=1
	ihdr[8] = 8; // bit depth
	ihdr[9] = 6; // color type RGBA

	// Raw scanline: filter=0 (None), pixel0=(10,20,30,255), pixel1=(200,150,100,255)
	const raw = new Uint8Array([0, 10, 20, 30, 255, 200, 150, 100, 255]);
	const zlib = new Uint8Array(2 + 5 + raw.length + 4);
	zlib[0] = 0x78;
	zlib[1] = 0x01;
	zlib[2] = 0x01; // BFINAL=1, BTYPE=0 (stored)
	zlib[3] = raw.length & 0xff;
	zlib[4] = (raw.length >> 8) & 0xff;
	zlib[5] = (~raw.length) & 0xff;
	zlib[6] = ((~raw.length) >> 8) & 0xff;
	zlib.set(raw, 7);
	new DataView(zlib.buffer).setUint32(7 + raw.length, adler32(raw), false);

	const c1 = makeChunk('IHDR', ihdr);
	const c2 = makeChunk('IDAT', zlib);
	const c3 = makeChunk('IEND', new Uint8Array(0));
	const full = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
	let p = 0;
	for (const part of [sig, c1, c2, c3]) {
		full.set(part, p);
		p += part.length;
	}
	return full;
}

test('XamlHost live DOM mounting renders WinUI controls and dispatches events back to UWP handlers', () => {
	const doc = createMockDocument();
	const container = doc.createElement('div');
	const host = new UwpRuntimeHost({ theme: 'dark' });

	const emittedTrees = [];
	host.xaml.visualTreeChanged.add((ev) => emittedTrees.push(ev));
	const unmount = host.mountXamlToContainer(container);
	assert.equal(host.xaml.mountedContainer, container);

	const vm = {
		status: 'Ready',
		note: 'Hello',
		propertyChanged: new WinRtEvent(),
		setStatus(s) {
			this.status = s;
			this.propertyChanged.emit('status');
		},
	};

	const page = new Page();
	page.name = 'SettingsPage';
	const scroll = new ScrollViewer();
	const stack = new StackPanel();
	stack.spacing = 8;

	const header = new TextBlock();
	header.name = 'StatusText';
	header.foreground = new SolidColorBrush('#FFFFFFFF');
	header.setBinding(TextBlock.TextProperty, { source: vm, path: 'status', mode: 'OneWay' });

	const editor = new TextBox();
	editor.name = 'NoteEditor';
	editor.setBinding(TextBox.TextProperty, { source: vm, path: 'note', mode: 'TwoWay' });

	const toggle = new ToggleSwitch('Dark Mode', false);
	toggle.name = 'DarkModeSwitch';
	let toggledState = false;
	toggle.toggled.add((ev) => { toggledState = ev.isOn; });

	const slider = new Slider(0, 100, 25);
	slider.name = 'VolumeSlider';
	let lastSliderVal = 25;
	slider.valueChanged.add((ev) => { lastSliderVal = ev.newValue; });

	const list = new ListView();
	list.items.push('General', 'Display', 'Sound');
	let clickedItem = '';
	list.itemClick.add((ev) => { clickedItem = String(ev.item); });

	const btn = new Button('Apply');
	btn.name = 'ApplyButton';
	btn.click.add(() => vm.setStatus('Applied'));

	const grid = new Grid();
	grid.addChild(btn);

	stack.addChild(header);
	stack.addChild(editor);
	stack.addChild(toggle);
	stack.addChild(slider);
	stack.addChild(list);
	stack.addChild(grid);
	scroll.content = stack;
	page.content = scroll;

	host.xaml.application.start(() => {
		host.xaml.currentWindow.setContent(page);
		host.xaml.currentWindow.activate();
	});

	assert.ok(emittedTrees.length >= 2);
	assert.equal(container.children.length, 1);
	assert.equal(container.children[0].dataset.xaml, 'Window');

	const btnEl = container.findAll((el) => el.dataset.name === 'ApplyButton')[0];
	const textEl = container.findAll((el) => el.dataset.name === 'StatusText')[0];
	const inputEl = container.findAll((el) => el.dataset.name === 'NoteEditor')[0];
	const switchInput = container.findAll((el) => el.tagName === 'INPUT' && el.type === 'checkbox')[0];
	const rangeInput = container.findAll((el) => el.tagName === 'INPUT' && el.type === 'range')[0];
	const listItems = container.findAll((el) => el.tagName === 'LI');

	assert.ok(btnEl && textEl && inputEl && switchInput && rangeInput);
	assert.equal(listItems.length, 3);
	assert.equal(textEl.textContent, 'Ready');

	// Trigger live DOM events and verify UWP handlers + live DOM binding sync
	btnEl.dispatchEvent('click');
	assert.equal(vm.status, 'Applied');
	assert.equal(textEl.textContent, 'Applied');

	inputEl.value = 'Updated from DOM';
	inputEl.dispatchEvent('input');
	assert.equal(vm.note, 'Updated from DOM');
	assert.equal(editor.text, 'Updated from DOM');

	switchInput.checked = true;
	switchInput.dispatchEvent('change');
	assert.equal(toggle.isOn, true);
	assert.equal(toggledState, true);

	rangeInput.value = '80';
	rangeInput.dispatchEvent('input');
	assert.equal(slider.value, 80);
	assert.equal(lastSliderVal, 80);

	listItems[2].dispatchEvent('click');
	assert.equal(list.selectedIndex, 2);
	assert.equal(clickedItem, 'Sound');

	unmount();
	assert.equal(host.xaml.mountedContainer, null);
	assert.equal(container.children.length, 0);
});

test('WinRT COM Application.Start, CoreWindow.Activate, Window.SetContent & Window.Activate emit visual tree', () => {
	const { mem, cpu, imports, readArg, returnStdcall } = createStdcallHarness();
	const host = new UwpRuntimeHost({ imports });

	const callStdcall = (dll, fn, args = []) => {
		const espBefore = cpu.esp;
		for (let i = args.length - 1; i >= 0; i--) {
			cpu.esp = (cpu.esp - 4) >>> 0;
			mem.writeU32(cpu.esp, args[i] >>> 0);
		}
		cpu.esp = (cpu.esp - 4) >>> 0;
		mem.writeU32(cpu.esp, 0x0040_1000);
		assert.equal(tryDispatchUwpDll(dll, fn, cpu, mem, readArg, returnStdcall, host), true);
		assert.equal(cpu.esp, espBefore);
		return cpu.eax >>> 0;
	};
	const callCom = (objAddr, slotIndex, extraArgs = []) => {
		const vtable = mem.readU32(objAddr);
		const thunk = mem.readU32((vtable + slotIndex * 4) >>> 0);
		const key = host.winrt.com.resolveThunkKey(thunk);
		assert.ok(key);
		return callStdcall('winrt_com.dll', key, [objAddr, ...extraArgs]);
	};

	const trees = [];
	host.xaml.visualTreeChanged.add((ev) => trees.push(ev));

	const WINRT = 'api-ms-win-core-winrt-l1-1-0.dll';
	const iidBuf = mem.heapAlloc(16, true);
	const outPtr = mem.heapAlloc(4, true);

	// Windows.UI.Xaml.Application::Start (factory slot 8)
	const hApp = host.winrt.hstrings.createFromJs(mem, 'Windows.UI.Xaml.Application');
	writeGuid(mem, iidBuf, IID_IApplicationStatics);
	assert.equal(callStdcall(WINRT, 'RoGetActivationFactory', [hApp, iidBuf, outPtr]), S_OK);
	const appFactory = mem.readU32(outPtr);
	assert.equal(callCom(appFactory, 8, [0]), S_OK);
	assert.equal(host.xaml.application.isStarted, true);

	// Activate a Page instance and pass it to Window.Current.put_Content (slot 9) + Activate (slot 12)
	const hPage = host.winrt.hstrings.createFromJs(mem, 'Windows.UI.Xaml.Controls.Page');
	assert.equal(callStdcall(WINRT, 'RoActivateInstance', [hPage, outPtr]), S_OK);
	const pageComAddr = mem.readU32(outPtr);
	assert.notEqual(pageComAddr, 0);

	const hWin = host.winrt.hstrings.createFromJs(mem, 'Windows.UI.Xaml.Window');
	writeGuid(mem, iidBuf, IID_IWindowStatics);
	assert.equal(callStdcall(WINRT, 'RoGetActivationFactory', [hWin, iidBuf, outPtr]), S_OK);
	const winFactory = mem.readU32(outPtr);
	assert.equal(callCom(winFactory, 7, [outPtr]), S_OK); // get_Current
	const winComAddr = mem.readU32(outPtr);

	assert.equal(callCom(winComAddr, 9, [pageComAddr]), S_OK); // put_Content
	assert.ok(host.xaml.currentWindow.content instanceof Page);
	assert.equal(callCom(winComAddr, 12, []), S_OK); // Activate
	assert.equal(host.xaml.currentWindow.visible, true);

	// CoreWindow.GetForCurrentThread -> CoreWindow::Activate (slot 6)
	const hCw = host.winrt.hstrings.createFromJs(mem, 'Windows.UI.Core.CoreWindow');
	writeGuid(mem, iidBuf, IID_IActivationFactory);
	assert.equal(callStdcall(WINRT, 'RoGetActivationFactory', [hCw, iidBuf, outPtr]), S_OK);
	const cwFactory = mem.readU32(outPtr);
	assert.equal(callCom(cwFactory, 7, [outPtr]), S_OK); // GetForCurrentThread
	const cwComAddr = mem.readU32(outPtr);
	assert.equal(callCom(cwComAddr, 6, []), S_OK); // Activate
	assert.equal(host.appModel.coreWindow.visible, true);

	assert.ok(trees.length >= 3);
	assert.ok(trees[trees.length - 1].html.includes('data-xaml="Page"'));
});

test('WebView2Engine DOM mounting attaches iframe in browser mode and safely no-ops in headless Node.js', () => {
	const { mem, cpu, imports, readArg, returnStdcall } = createStdcallHarness();
	const doc = createMockDocument();
	const container = doc.createElement('div');

	const callbacks = [];
	const createCallbackObj = (handler) => {
		const id = callbacks.length + 1;
		callbacks.push({ id, handler });
		const vt = mem.heapAlloc(16, true);
		mem.writeU32(vt + 12, 0x0050_0000 + id * 4);
		const obj = mem.heapAlloc(4, true);
		mem.writeU32(obj, vt);
		return obj;
	};

	const engine = new WebView2Engine(imports, {
		invokeGuestStdcall(funcAddr, args) {
			const idx = ((funcAddr - 0x0050_0000) / 4) - 1;
			const cb = callbacks[idx];
			if (cb) cb.handler(args);
			return S_OK;
		},
	});

	const callDll = (dll, fn, args = []) => {
		const espBefore = cpu.esp;
		for (let i = args.length - 1; i >= 0; i--) {
			cpu.esp = (cpu.esp - 4) >>> 0;
			mem.writeU32(cpu.esp, args[i] >>> 0);
		}
		cpu.esp = (cpu.esp - 4) >>> 0;
		mem.writeU32(cpu.esp, 0x0040_2000);
		assert.equal(engine.dispatch(dll, fn, cpu, mem, readArg, returnStdcall), true);
		assert.equal(cpu.esp, espBefore);
		return cpu.eax >>> 0;
	};
	const callCom = (objAddr, slot, args = []) => {
		const vt = mem.readU32(objAddr);
		const thunk = mem.readU32((vt + slot * 4) >>> 0);
		const imp = imports.resolve(thunk);
		assert.ok(imp);
		return callDll(imp.dllName, imp.funcName, [objAddr, ...args]);
	};

	// 1. Headless mode (no hostAdapter / no container): CreateCoreWebView2Controller works without throwing
	let envAddr = 0;
	const envCb = createCallbackObj((args) => { envAddr = args[2]; });
	assert.equal(callDll('WebView2Loader.dll', 'CreateCoreWebView2EnvironmentWithOptions', [0, 0, 0, envCb]), S_OK);
	assert.notEqual(envAddr, 0);

	let ctrlAddr = 0;
	const ctrlCb = createCallbackObj((args) => { ctrlAddr = args[2]; });
	assert.equal(callCom(envAddr, 3, [0x1001, ctrlCb]), S_OK); // CreateCoreWebView2Controller
	assert.notEqual(ctrlAddr, 0);
	assert.equal(engine.getControllerIframe(1), null);

	// 2. Attach DOM container via mountToContainer -> retroactively mounts iframe and routes all APIs
	engine.mountToContainer(container);
	const iframe = engine.getControllerIframe(1);
	assert.ok(iframe);
	assert.equal(container.children.length, 1);
	assert.equal(iframe.tagName, 'IFRAME');

	const outWv = mem.heapAlloc(4, true);
	assert.equal(callCom(ctrlAddr, 25, [outWv]), S_OK); // get_CoreWebView2
	const wvAddr = mem.readU32(outWv);
	assert.notEqual(wvAddr, 0);

	// Navigate
	assert.equal(callCom(wvAddr, 5, [mem.allocStaticStringW('https://example.com/app')]), S_OK);
	assert.equal(iframe.src, 'https://example.com/app');

	// NavigateToString
	assert.equal(callCom(wvAddr, 6, [mem.allocStaticStringW('<h1>Hello WebView2</h1>')]), S_OK);
	assert.ok(iframe.srcdoc.includes('<h1>Hello WebView2</h1>'));

	// ExecuteScript (slot 29)
	let scriptResult = '';
	const scriptCb = createCallbackObj((args) => { scriptResult = mem.readWString(args[2]); });
	assert.equal(callCom(wvAddr, 29, [mem.allocStaticStringW('21 * 2'), scriptCb]), S_OK);
	assert.equal(scriptResult, '42');

	// PostWebMessageAsJson (slot 32)
	assert.equal(callCom(wvAddr, 32, [mem.allocStaticStringW('{"ping":true}')]), S_OK);
	assert.equal(iframe.contentWindow.posted.length, 1);
	assert.equal(iframe.contentWindow.posted[0].msg.message, '{"ping":true}');
	assert.equal(iframe.contentWindow.posted[0].msg.isJson, true);
	assert.ok(WEBVIEW2_IIDS.ICoreWebView2.length > 0);
});

test('windowscodecs.dll (WIC) decodes BMP and PNG + D2D1/DirectWrite paints real RGBA pixels', () => {
	const { mem, cpu, imports, readArg, returnStdcall, returnCdecl } = createStdcallHarness();
	const gfx = new Win32GraphicsEngine(imports, { defaultWidth: 64, defaultHeight: 64 });

	const callDll = (dll, fn, args = []) => {
		const espBefore = cpu.esp;
		for (let i = args.length - 1; i >= 0; i--) {
			cpu.esp = (cpu.esp - 4) >>> 0;
			mem.writeU32(cpu.esp, args[i] >>> 0);
		}
		cpu.esp = (cpu.esp - 4) >>> 0;
		mem.writeU32(cpu.esp, 0x0040_3000);
		assert.equal(gfx.dispatch(dll, fn, cpu, mem, readArg, returnStdcall, returnCdecl), true);
		assert.equal(cpu.esp, espBefore);
		return cpu.eax >>> 0;
	};
	const callCom = (objAddr, slot, args = []) => {
		const vt = mem.readU32(objAddr);
		const thunk = mem.readU32((vt + slot * 4) >>> 0);
		const imp = imports.resolve(thunk);
		assert.ok(imp);
		return callDll(imp.dllName, imp.funcName, [objAddr, ...args]);
	};

	// --- 1. WIC BMP decode via IWICStream::InitializeFromMemory ---
	const outFactory = mem.heapAlloc(4, true);
	assert.equal(callDll('windowscodecs.dll', 'WICCreateImagingFactory_Proxy', [0x236, outFactory]), S_OK);
	const wicFactory = mem.readU32(outFactory);
	assert.notEqual(wicFactory, 0);

	const outStream = mem.heapAlloc(4, true);
	assert.equal(callCom(wicFactory, 14, [outStream]), S_OK); // CreateStream
	const wicStream = mem.readU32(outStream);

	const bmpBytes = buildTestBmp2x2();
	const bmpGuest = mem.heapAlloc(bmpBytes.length, true);
	for (let i = 0; i < bmpBytes.length; i++) mem.writeU8(bmpGuest + i, bmpBytes[i]);
	assert.equal(callCom(wicStream, 16, [bmpGuest, bmpBytes.length]), S_OK); // InitializeFromMemory

	const outDec = mem.heapAlloc(4, true);
	assert.equal(callCom(wicFactory, 4, [wicStream, 0, 0, outDec]), S_OK); // CreateDecoderFromStream
	const bmpDec = mem.readU32(outDec);

	const outFrame = mem.heapAlloc(4, true);
	assert.equal(callCom(bmpDec, 13, [0, outFrame]), S_OK); // GetFrame
	const bmpFrame = mem.readU32(outFrame);

	const pW = mem.heapAlloc(4, true);
	const pH = mem.heapAlloc(4, true);
	assert.equal(callCom(bmpFrame, 3, [pW, pH]), S_OK); // GetSize
	assert.equal(mem.readU32(pW), 2);
	assert.equal(mem.readU32(pH), 2);

	const bmpPixels = mem.heapAlloc(16, true);
	assert.equal(callCom(bmpFrame, 7, [0, 8, 16, bmpPixels]), S_OK); // CopyPixels (RGBA)
	// Top-left (255,0,0,255), top-right (0,255,0,255)
	assert.deepEqual(
		[mem.readU8(bmpPixels), mem.readU8(bmpPixels + 1), mem.readU8(bmpPixels + 2), mem.readU8(bmpPixels + 3)],
		[255, 0, 0, 255],
	);
	assert.deepEqual(
		[mem.readU8(bmpPixels + 4), mem.readU8(bmpPixels + 5), mem.readU8(bmpPixels + 6), mem.readU8(bmpPixels + 7)],
		[0, 255, 0, 255],
	);

	// --- 2. WIC PNG decode + IWICFormatConverter (RGBA -> BGRA) ---
	const pngBytes = buildTestPng2x1();
	gfx.registerWicFile('C:\\sprite.png', pngBytes);
	const outPngDec = mem.heapAlloc(4, true);
	assert.equal(
		callCom(wicFactory, 3, [mem.allocStaticStringW('C:\\sprite.png'), 0, 0x80000000, 0, outPngDec]),
		S_OK,
	);
	const outPngFrame = mem.heapAlloc(4, true);
	assert.equal(callCom(mem.readU32(outPngDec), 13, [0, outPngFrame]), S_OK);
	const pngFrame = mem.readU32(outPngFrame);

	const outConv = mem.heapAlloc(4, true);
	assert.equal(callCom(wicFactory, 10, [outConv]), S_OK); // CreateFormatConverter
	const conv = mem.readU32(outConv);
	const bgraGuid = mem.heapAlloc(16, true);
	mem.writeU32(bgraGuid, 0x6fdd_c324); // GUID_WICPixelFormat32bppBGRA
	assert.equal(callCom(conv, 8, [pngFrame, bgraGuid, 0, 0, 0, 0, 0]), S_OK); // Initialize

	const pngPixels = mem.heapAlloc(8, true);
	assert.equal(callCom(conv, 7, [0, 8, 8, pngPixels]), S_OK);
	// Pixel 0 was RGBA(10,20,30,255) -> BGRA(30,20,10,255)
	assert.deepEqual(
		[mem.readU8(pngPixels), mem.readU8(pngPixels + 1), mem.readU8(pngPixels + 2), mem.readU8(pngPixels + 3)],
		[30, 20, 10, 255],
	);

	// --- 3. D2D1 + DirectWrite real RGBA framebuffer drawing ---
	const outD2dF = mem.heapAlloc(4, true);
	assert.equal(callDll('d2d1.dll', 'D2D1CreateFactory', [0, 0, 0, outD2dF]), S_OK);
	const d2dFactory = mem.readU32(outD2dF);

	const hwndProps = mem.heapAlloc(16, true);
	mem.writeU32(hwndProps, 0x2002); // hwnd
	mem.writeU32(hwndProps + 4, 64); // width
	mem.writeU32(hwndProps + 8, 64); // height
	const outRt = mem.heapAlloc(4, true);
	assert.equal(callCom(d2dFactory, 14, [0, hwndProps, outRt]), S_OK); // CreateHwndRenderTarget
	const rt = mem.readU32(outRt);

	const allocColor = (r, g, b, a) => {
		const p = mem.heapAlloc(16, true);
		mem.writeF32(p, r);
		mem.writeF32(p + 4, g);
		mem.writeF32(p + 8, b);
		mem.writeF32(p + 12, a);
		return p;
	};
	const allocRect = (l, t, r, b) => {
		const p = mem.heapAlloc(16, true);
		mem.writeF32(p, l);
		mem.writeF32(p + 4, t);
		mem.writeF32(p + 8, r);
		mem.writeF32(p + 12, b);
		return p;
	};

	const outRedBrush = mem.heapAlloc(4, true);
	assert.equal(callCom(rt, 8, [allocColor(1, 0, 0, 1), 0, outRedBrush]), S_OK);
	const redBrush = mem.readU32(outRedBrush);

	const outGreenBrush = mem.heapAlloc(4, true);
	assert.equal(callCom(rt, 8, [allocColor(0, 1, 0, 1), 0, outGreenBrush]), S_OK);
	const greenBrush = mem.readU32(outGreenBrush);

	const outWhiteBrush = mem.heapAlloc(4, true);
	assert.equal(callCom(rt, 8, [allocColor(1, 1, 1, 1), 0, outWhiteBrush]), S_OK);
	const whiteBrush = mem.readU32(outWhiteBrush);

	// DirectWrite factory + text format
	const outDwF = mem.heapAlloc(4, true);
	assert.equal(callDll('dwrite.dll', 'DWriteCreateFactory', [0, 0, outDwF]), S_OK);
	const dwFactory = mem.readU32(outDwF);
	const outFmt = mem.heapAlloc(4, true);
	assert.equal(
		callCom(dwFactory, 15, [mem.allocStaticStringW('Segoe UI'), 0, 400, 0, 5, f32Bits(10), 0, outFmt]),
		S_OK,
	);
	const textFmt = mem.readU32(outFmt);

	// Create D2D1 bitmap from decoded WIC BMP frame
	const outD2dBmp = mem.heapAlloc(4, true);
	assert.equal(callCom(rt, 5, [bmpFrame, 0, outD2dBmp]), S_OK); // CreateBitmapFromWicBitmap
	const d2dBmp = mem.readU32(outD2dBmp);

	// Render frame: Clear(blue), FillRectangle(red), DrawRectangle(green), DrawLine(white), DrawBitmap, DrawText("HI")
	callCom(rt, 48, []); // BeginDraw
	callCom(rt, 47, [allocColor(0, 0, 1, 1)]); // Clear blue
	callCom(rt, 17, [allocRect(4, 4, 14, 14), redBrush]); // FillRectangle red
	callCom(rt, 16, [allocRect(20, 4, 30, 14), greenBrush, f32Bits(1), 0]); // DrawRectangle green
	callCom(rt, 15, [f32Bits(4), f32Bits(20), f32Bits(20), f32Bits(20), whiteBrush, f32Bits(1), 0]); // DrawLine white
	callCom(rt, 26, [d2dBmp, allocRect(40, 4, 42, 6), f32Bits(1), 0, 0]); // DrawBitmap (WIC BMP 2x2)
	callCom(rt, 27, [mem.allocStaticStringW('HI'), 2, textFmt, allocRect(4, 32, 60, 56), whiteBrush, 0, 0]); // DrawText
	assert.equal(callCom(rt, 49, [0, 0]), S_OK); // EndDraw

	const fb = gfx.getFramebuffer();
	assert.equal(fb.api, 'd2d1');
	assert.equal(fb.width, 64);
	assert.equal(fb.height, 64);
	// Clear background pixel at (0, 0) -> blue
	assert.deepEqual(gfx.getPixel(0, 0), [0, 0, 255, 255]);
	// Filled rectangle interior at (8, 8) -> red
	assert.deepEqual(gfx.getPixel(8, 8), [255, 0, 0, 255]);
	// DrawRectangle border at (20, 4) -> green
	assert.deepEqual(gfx.getPixel(20, 4), [0, 255, 0, 255]);
	// DrawLine at (10, 20) -> white
	assert.deepEqual(gfx.getPixel(10, 20), [255, 255, 255, 255]);
	// Blitted WIC BMP top-left at (40, 4) -> red, top-right at (41, 4) -> green
	assert.deepEqual(gfx.getPixel(40, 4), [255, 0, 0, 255]);
	assert.deepEqual(gfx.getPixel(41, 4), [0, 255, 0, 255]);
	// DrawText("HI") at (4..20, 32..40) painted white glyph pixels
	let whiteTextPixels = 0;
	for (let y = 32; y < 40; y++) {
		for (let x = 4; x < 20; x++) {
			const [r, g, b] = gfx.getPixel(x, y);
			if (r === 255 && g === 255 && b === 255) whiteTextPixels++;
		}
	}
	assert.ok(whiteTextPixels >= 15, `Expected >= 15 white glyph pixels from DrawText, got ${whiteTextPixels}`);
});

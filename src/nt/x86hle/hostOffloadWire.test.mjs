import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { createKernelDesktop } = await import('./kernelDesktop.ts');
const { NtKernel } = await import('../ntoskrnl.ts');
const { RegValueType } = await import('../types.ts');
const { GuestMemory, STACK_TOP } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { WM_ERASEBKGND, Win32HleSubsystem } = await import('./win32Hle.ts');
const { IDC_CURSOR, SIF_ALL } = await import('./hostOffloadPack.ts');

class MockElement {
	constructor(tagName) {
		this.tagName = tagName.toUpperCase();
		this.className = '';
		this.dataset = {};
		this.attributes = new Map();
		this.children = [];
		this.parentNode = null;
		this.textContent = '';
		this.hidden = false;
		this.type = '';
		this.title = '';
		this.src = '';
		this.alt = '';
		this.srcdoc = '';
		this.draggable = false;
		this.disabled = false;
		this.offsetWidth = 220;
		this.offsetHeight = 200;
		this.listeners = new Map();
		const props = new Map();
		const self = this;
		this.style = {
			cursor: '',
			setProperty(k, v) {
				props.set(k, String(v));
			},
			removeProperty(k) {
				props.delete(k);
			},
			getPropertyValue(k) {
				return props.get(k) ?? '';
			},
		};
		this.classList = {
			add(...cls) {
				const set = new Set(self.className.split(/\s+/).filter(Boolean));
				for (const c of cls) set.add(c);
				self.className = Array.from(set).join(' ');
			},
			remove(...cls) {
				const set = new Set(self.className.split(/\s+/).filter(Boolean));
				for (const c of cls) set.delete(c);
				self.className = Array.from(set).join(' ');
			},
			toggle(c, force) {
				const set = new Set(self.className.split(/\s+/).filter(Boolean));
				const has = force === undefined ? !set.has(c) : Boolean(force);
				if (has) set.add(c);
				else set.delete(c);
				self.className = Array.from(set).join(' ');
				return has;
			},
			contains(c) {
				return self.className.split(/\s+/).filter(Boolean).includes(c);
			},
		};
	}
	get innerHTML() {
		return '';
	}
	set innerHTML(_v) {
		for (const c of this.children) c.parentNode = null;
		this.children = [];
	}
	get childElementCount() {
		return this.children.length;
	}
	appendChild(child) {
		if (child.parentNode) child.parentNode.removeChild(child);
		child.parentNode = this;
		this.children.push(child);
		return child;
	}
	append(...nodes) {
		for (const n of nodes) this.appendChild(n);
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
		if (this.parentNode) this.parentNode.removeChild(this);
	}
	setAttribute(k, v) {
		this.attributes.set(k, String(v));
	}
	getAttribute(k) {
		return this.attributes.get(k) ?? null;
	}
	removeAttribute(k) {
		this.attributes.delete(k);
	}
	addEventListener(type, fn) {
		if (!this.listeners.has(type)) this.listeners.set(type, []);
		this.listeners.get(type).push(fn);
	}
	removeEventListener() {}
	querySelector(sel) {
		const matches = this.querySelectorAll(sel);
		return matches[0] ?? null;
	}
	querySelectorAll(sel) {
		const out = [];
		const walk = (node) => {
			for (const c of node.children) {
				if (sel.startsWith('.') && c.classList.contains(sel.slice(1))) {
					out.push(c);
				} else if (sel.startsWith('[data-role="') && sel.endsWith('"]')) {
					const role = sel.slice('[data-role="'.length, -2);
					if (c.getAttribute('data-role') === role) out.push(c);
				} else if (c.tagName.toLowerCase() === sel.toLowerCase()) {
					out.push(c);
				}
				walk(c);
			}
		};
		walk(this);
		return out;
	}
	closest() {
		return null;
	}
	contains(other) {
		if (other === this) return true;
		for (const c of this.children) {
			if (c.contains(other)) return true;
		}
		return false;
	}
	getBoundingClientRect() {
		return { left: 0, top: 0, width: 1024, height: 768, right: 1024, bottom: 768 };
	}
	focus() {}
}

function installMockDom() {
	const prevDoc = globalThis.document;
	const prevWin = globalThis.window;
	globalThis.document = {
		createElement(tag) {
			return new MockElement(tag);
		},
		addEventListener() {},
		removeEventListener() {},
	};
	globalThis.window = {
		addEventListener() {},
		removeEventListener() {},
	};
	return () => {
		globalThis.document = prevDoc;
		globalThis.window = prevWin;
	};
}

async function callWin32(hle, imports, mem, cpu, dll, fn, args) {
	const entry = imports.register(dll, fn);
	const esp = (STACK_TOP - 0x4000) >>> 0;
	cpu.regs[4] = esp;
	mem.writeU32(esp, 0x0040_1234);
	for (let i = 0; i < args.length; i++) {
		mem.writeU32((esp + 4 + i * 4) >>> 0, args[i] >>> 0);
	}
	await hle.dispatch(cpu, entry.thunkAddr);
	return cpu.regs[0] >>> 0;
}

function createHleRig(compatProfile = 'win7') {
	const kernel = new NtKernel();
	kernel.registry.save = () => {};
	const mem = new GuestMemory();
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry(mem);
	const hle = new Win32HleSubsystem(kernel, mem, imports, { compatProfile });
	return { kernel, mem, cpu, imports, hle };
}

test('bindWin32Hle wires CssWallpaperLayer live for SPI_SETDESKWALLPAPER, registry updates, and PaintDesktop suppression', async () => {
	const restore = installMockDom();
	let desktop = null;
	try {
		const container = new MockElement('div');
		desktop = createKernelDesktop({ container, profile: 'win7' });
		const { kernel, mem, cpu, imports, hle } = createHleRig('win7');
		const unbind = desktop.bindWin32Hle(hle);

		// Backdrop is mounted as first child of desktop root
		const root = container.children[0];
		assert.equal(root.children[0], desktop.wallpaperLayer.element);
		assert.equal(hle.isCssWallpaperOffloadEnabled(), true);

		// 1. SPI_SETDESKWALLPAPER forwards live to desktop.wallpaperLayer
		kernel.registry.setValue('HKCU\\Control Panel\\Desktop', 'WallpaperStyle', {
			type: RegValueType.REG_SZ,
			data: '10',
		});
		kernel.registry.setValue('HKCU\\Control Panel\\Desktop', 'TileWallpaper', {
			type: RegValueType.REG_SZ,
			data: '0',
		});
		const pathPtr = mem.heapAlloc(256, true);
		mem.writeWString(pathPtr, '/wallpapers/win7-img0.jpg');
		const spiOk = await callWin32(hle, imports, mem, cpu, 'user32.dll', 'SystemParametersInfoW', [
			0x0014,
			0,
			pathPtr,
			3,
		]);
		assert.equal(spiOk, 1);
		assert.equal(desktop.wallpaperLayer.currentMode, 'fill');
		assert.equal(desktop.wallpaperLayer.currentCss.backgroundImage, 'url("/wallpapers/win7-img0.jpg")');

		// 2. RegSetValueExW on WallpaperStyle and TileWallpaper forwards live to CssWallpaperLayer
		const desktopSubKeyPtr = mem.heapAlloc(128, true);
		mem.writeWString(desktopSubKeyPtr, 'Control Panel\\Desktop');
		const phkResult = mem.heapAlloc(8, true);
		const openRes = await callWin32(hle, imports, mem, cpu, 'advapi32.dll', 'RegOpenKeyExW', [
			0x8000_0001, // HKEY_CURRENT_USER
			desktopSubKeyPtr,
			0,
			0x0002_0006, // KEY_WRITE
			phkResult,
		]);
		assert.equal(openRes, 0);
		const hDeskKey = mem.readU32(phkResult);

		const styleNamePtr = mem.heapAlloc(64, true);
		mem.writeWString(styleNamePtr, 'WallpaperStyle');
		const styleValPtr = mem.heapAlloc(16, true);
		mem.writeWString(styleValPtr, '6'); // Fit
		const setStyleRes = await callWin32(hle, imports, mem, cpu, 'advapi32.dll', 'RegSetValueExW', [
			hDeskKey,
			styleNamePtr,
			0,
			RegValueType.REG_SZ,
			styleValPtr,
			4,
		]);
		assert.equal(setStyleRes, 0);
		assert.equal(desktop.wallpaperLayer.currentMode, 'fit');
		assert.equal(desktop.wallpaperLayer.currentCss.backgroundSize, 'contain');

		const tileNamePtr = mem.heapAlloc(64, true);
		mem.writeWString(tileNamePtr, 'TileWallpaper');
		const tileValPtr = mem.heapAlloc(16, true);
		mem.writeWString(tileValPtr, '1'); // Tile
		const setTileRes = await callWin32(hle, imports, mem, cpu, 'advapi32.dll', 'RegSetValueExW', [
			hDeskKey,
			tileNamePtr,
			0,
			RegValueType.REG_SZ,
			tileValPtr,
			4,
		]);
		assert.equal(setTileRes, 0);
		assert.equal(desktop.wallpaperLayer.currentMode, 'tile');
		assert.equal(desktop.wallpaperLayer.currentCss.backgroundRepeat, 'repeat');

		// 3. PaintDesktop & WM_ERASEBKGND on Progman/WorkerW are suppressed
		const beforeSuppressed = hle.getSuppressedDesktopPaints();
		const paintRes = await callWin32(hle, imports, mem, cpu, 'user32.dll', 'PaintDesktop', [0x1001]);
		assert.equal(paintRes, 1);
		assert.equal(hle.getSuppressedDesktopPaints(), beforeSuppressed + 1);

		const clsPtr = mem.heapAlloc(64, true);
		mem.writeWString(clsPtr, 'WorkerW');
		const titlePtr = mem.heapAlloc(16, true);
		mem.writeWString(titlePtr, '');
		const workerHwnd = await callWin32(hle, imports, mem, cpu, 'user32.dll', 'CreateWindowExW', [
			0, clsPtr, titlePtr, 0x1000_0000, 0, 0, 1024, 768, 0, 0, 0, 0,
		]);
		assert.ok(workerHwnd > 0);
		const eraseRes = await callWin32(hle, imports, mem, cpu, 'user32.dll', 'DefWindowProcW', [
			workerHwnd,
			WM_ERASEBKGND,
			0x2001,
			0,
		]);
		assert.equal(eraseRes, 1);
		assert.equal(hle.getSuppressedDesktopPaints(), beforeSuppressed + 2);

		unbind();
		assert.equal(hle.isCssWallpaperOffloadEnabled(), false);
	} finally {
		desktop?.dispose();
		restore();
	}
});

test('HostOffloadPack Cursor offload maps LoadCursor + SetCursor to CSS cursor and era stylesheet', async () => {
	const restore = installMockDom();
	let desktop = null;
	try {
		const container = new MockElement('div');
		desktop = createKernelDesktop({ container, profile: 'win7' });
		const { mem, cpu, imports, hle } = createHleRig('win7');
		desktop.bindWin32Hle(hle);

		const root = container.children[0];
		const styleEl = root.querySelector('[data-role="host-cursor-offload"]');
		assert.ok(styleEl, 'era cursor stylesheet should be mounted in desktop root');
		assert.match(styleEl.textContent, /@keyframes vibe-cur-aero-wait/);

		const hIbeam = await callWin32(hle, imports, mem, cpu, 'user32.dll', 'LoadCursorW', [0, IDC_CURSOR.IBEAM]);
		const hWait = await callWin32(hle, imports, mem, cpu, 'user32.dll', 'LoadCursorW', [0, IDC_CURSOR.WAIT]);
		const hHand = await callWin32(hle, imports, mem, cpu, 'user32.dll', 'LoadCursorW', [0, IDC_CURSOR.HAND]);
		const hResize = await callWin32(hle, imports, mem, cpu, 'user32.dll', 'LoadCursorW', [0, IDC_CURSOR.SIZENWSE]);

		await callWin32(hle, imports, mem, cpu, 'user32.dll', 'SetCursor', [hIbeam]);
		assert.equal(root.getAttribute('data-vibe-cursor'), 'ibeam');
		assert.equal(root.getAttribute('data-vibe-era'), 'aero');
		assert.match(root.style.cursor, /, text$/);

		await callWin32(hle, imports, mem, cpu, 'user32.dll', 'SetCursor', [hWait]);
		assert.equal(root.getAttribute('data-vibe-cursor'), 'wait');
		assert.match(root.style.cursor, /, wait$/);
		assert.equal(hle.hostOffload.cursor.getTelemetry().guestTimerTicks, 0);
		assert.ok(hle.hostOffload.cursor.getTelemetry().guestTimerWakeupsAvoided >= 1);

		await callWin32(hle, imports, mem, cpu, 'user32.dll', 'SetCursor', [hHand]);
		assert.equal(root.getAttribute('data-vibe-cursor'), 'hand');
		assert.match(root.style.cursor, /, pointer$/);

		await callWin32(hle, imports, mem, cpu, 'user32.dll', 'SetCursor', [hResize]);
		assert.equal(root.getAttribute('data-vibe-cursor'), 'sizenwse');
		assert.match(root.style.cursor, /, nwse-resize$/);

		desktop.setProfile('win11');
		const nextRoot = container.children[0];
		assert.equal(nextRoot.getAttribute('data-vibe-era'), 'mica');
		assert.equal(desktop.hostOffload.cursor.getEra(), 'mica');

		desktop.dispose();
	} finally {
		restore();
	}
});

test('HostOffloadPack Scroll offload routes ScrollWindowEx, SetScrollInfo, and GetScrollInfo to DOM with 0 guest blits', async () => {
	const { mem, cpu, imports, hle } = createHleRig('win7');

	const clsPtr = mem.heapAlloc(64, true);
	mem.writeWString(clsPtr, 'SysListView32');
	const titlePtr = mem.heapAlloc(16, true);
	mem.writeWString(titlePtr, '');
	const hwnd = await callWin32(hle, imports, mem, cpu, 'user32.dll', 'CreateWindowExW', [
		0, clsPtr, titlePtr, 0x1000_0000, 0, 0, 300, 200, 0, 0, 0, 0,
	]);
	assert.ok(hwnd > 0);

	const domEl = {
		scrollTop: 0,
		scrollLeft: 0,
		clientHeight: 200,
		clientWidth: 300,
		scrollHeight: 1200,
		scrollWidth: 600,
		style: {},
	};
	assert.equal(hle.registerHostScrollableHwnd(hwnd, 'SysListView32', domEl), true);

	// SetScrollInfo updates DOM scrollTop
	const siPtr = mem.heapAlloc(28, true);
	mem.writeU32(siPtr + 0, 28);
	mem.writeU32(siPtr + 4, SIF_ALL);
	mem.writeU32(siPtr + 8, 0);
	mem.writeU32(siPtr + 12, 1199);
	mem.writeU32(siPtr + 16, 200);
	mem.writeU32(siPtr + 20, 50);
	await callWin32(hle, imports, mem, cpu, 'user32.dll', 'SetScrollInfo', [hwnd, 1, siPtr, 1]);
	assert.equal(domEl.scrollTop, 50);

	// ScrollWindowEx(hwnd, -10, -40, ...) scrolls DOM without CPU framebuffer blit
	const prcUpdate = mem.heapAlloc(16, true);
	mem.writeU32(prcUpdate + 0, 99);
	mem.writeU32(prcUpdate + 4, 99);
	mem.writeU32(prcUpdate + 8, 99);
	mem.writeU32(prcUpdate + 12, 99);
	const res = await callWin32(hle, imports, mem, cpu, 'user32.dll', 'ScrollWindowEx', [
		hwnd,
		-10,
		-40,
		0,
		0,
		0,
		prcUpdate,
		0,
	]);
	assert.equal(res, 2);
	assert.equal(domEl.scrollTop, 90);
	assert.equal(domEl.scrollLeft, 10);
	assert.equal(mem.readU32(prcUpdate + 8), 0);
	assert.equal(mem.readU32(prcUpdate + 12), 0);

	// GetScrollInfo reads back the DOM-scrolled position
	const outSi = mem.heapAlloc(28, true);
	mem.writeU32(outSi + 0, 28);
	mem.writeU32(outSi + 4, SIF_ALL);
	const getOk = await callWin32(hle, imports, mem, cpu, 'user32.dll', 'GetScrollInfo', [hwnd, 1, outSi]);
	assert.equal(getOk, 1);
	assert.equal(mem.readU32(outSi + 20), 90);

	const scrollTelemetry = hle.hostOffload.scroll.getTelemetry();
	assert.equal(scrollTelemetry.guestBitBlts, 0);
	assert.equal(scrollTelemetry.guestWmPaints, 0);
	assert.ok(scrollTelemetry.scrollBlitsAvoided >= 1);
});

test('HostOffloadPack Ambient offload drives tray clock and Shell_NotifyIconW tooltips', async () => {
	const restore = installMockDom();
	let desktop = null;
	try {
		const container = new MockElement('div');
		desktop = createKernelDesktop({ container, profile: 'win7' });
		const { mem, cpu, imports, hle } = createHleRig('win7');
		desktop.bindWin32Hle(hle);

		// Ambient tray clock poll telemetry recorded on initial mount
		assert.ok(desktop.hostOffload.ambient.getTelemetry().idleWakeupsAvoided >= 1);
		assert.equal(desktop.hostOffload.ambient.getTelemetry().guestTrayPollTimersActive, 0);

		// Shell_NotifyIconW NIM_ADD with tooltip
		const nidPtr = mem.heapAlloc(512, true);
		mem.writeU32(nidPtr + 0, 512); // cbSize
		mem.writeU32(nidPtr + 4, 0x1001); // hWnd
		mem.writeU32(nidPtr + 8, 1); // uID
		mem.writeU32(nidPtr + 12, 0x04); // NIF_TIP
		mem.writeWString(nidPtr + 24, 'Network Connected');

		const addOk = await callWin32(hle, imports, mem, cpu, 'shell32.dll', 'Shell_NotifyIconW', [
			0, // NIM_ADD
			nidPtr,
		]);
		assert.equal(addOk, 1);
		assert.equal(hle.getTrayIcons().length, 1);
		assert.equal(hle.getTrayIcons()[0].tooltip, 'Network Connected');
		assert.ok(hle.hostOffload.ambient.getTelemetry().idleWakeupsAvoided >= 1);

		const root = container.children[0];
		const clockEl = root.querySelector('.w32-kdesk-clock');
		assert.ok(clockEl);
		assert.equal(clockEl.getAttribute('data-tray-tooltip'), 'Network Connected');

		// NIM_DELETE removes tray icon and clears tooltip attribute
		const delOk = await callWin32(hle, imports, mem, cpu, 'shell32.dll', 'Shell_NotifyIconW', [
			2, // NIM_DELETE
			nidPtr,
		]);
		assert.equal(delOk, 1);
		assert.equal(hle.getTrayIcons().length, 0);
		assert.equal(clockEl.getAttribute('data-tray-tooltip'), null);

		desktop.dispose();
	} finally {
		restore();
	}
});

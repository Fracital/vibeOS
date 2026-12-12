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

const {
	CssWallpaperLayer,
	WINDOWS_WALLPAPER_FIT_MODES,
	WINDOWS_WALLPAPER_MODES,
	formatCssBackgroundImage,
	parseWindowsRgbColor,
	resolveWallpaperModeFromRegistry,
	wallpaperModeToCss,
	wallpaperModeToRegistry,
} = await import('./cssWallpaperLayer.ts');
const { createKernelDesktop } = await import('./kernelDesktop.ts');
const { NtKernel } = await import('../ntoskrnl.ts');
const { RegValueType } = await import('../types.ts');
const { GuestMemory, STACK_TOP } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { WM_ERASEBKGND, Win32HleSubsystem } = await import('./win32Hle.ts');
const { createSurface } = await import('./gdi.ts');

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
	removeEventListener(type, fn) {
		const list = this.listeners.get(type);
		if (!list) return;
		const idx = list.indexOf(fn);
		if (idx >= 0) list.splice(idx, 1);
	}
	contains(node) {
		if (node === this) return true;
		for (const c of this.children) {
			if (c.contains(node)) return true;
		}
		return false;
	}
	closest() {
		return null;
	}
	getBoundingClientRect() {
		return { left: 0, top: 0, right: 1024, bottom: 768, width: 1024, height: 768 };
	}
	querySelector(selector) {
		const stack = [...this.children];
		while (stack.length > 0) {
			const node = stack.shift();
			if (selector.startsWith('.')) {
				const cls = selector.slice(1);
				if (node.className.split(/\s+/).filter(Boolean).includes(cls)) return node;
			}
			stack.unshift(...node.children);
		}
		return null;
	}
	querySelectorAll(selector) {
		const out = [];
		const stack = [...this.children];
		while (stack.length > 0) {
			const node = stack.shift();
			if (selector.startsWith('.')) {
				const cls = selector.slice(1);
				if (node.className.split(/\s+/).filter(Boolean).includes(cls)) out.push(node);
			}
			stack.unshift(...node.children);
		}
		return out;
	}
}

function withMockDom(fn) {
	const prevDoc = globalThis.document;
	const prevWin = globalThis.window;
	globalThis.document = {
		createElement(tag) {
			return new MockElement(tag);
		},
		addEventListener() {},
		removeEventListener() {},
		body: new MockElement('body'),
	};
	globalThis.window = {
		addEventListener() {},
		removeEventListener() {},
	};
	try {
		return fn();
	} finally {
		globalThis.document = prevDoc;
		globalThis.window = prevWin;
	}
}

function createHleHarness(callbacks = {}) {
	const kernel = new NtKernel();
	const mem = new GuestMemory();
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const hle = new Win32HleSubsystem(kernel, mem, imports, { callbacks });

	async function callApi(dll, fn, args = []) {
		const entry = imports.register(dll, fn);
		cpu.esp = (STACK_TOP - 0x400) >>> 0;
		for (let i = args.length - 1; i >= 0; i--) {
			cpu.push32(args[i] >>> 0);
		}
		cpu.push32(0x0040_9999);
		await hle.dispatch(cpu, entry.thunkAddr);
		return cpu.eax >>> 0;
	}

	function allocWStr(str) {
		const ptr = mem.heapAlloc((str.length + 1) * 2, true);
		mem.writeWString(ptr, str);
		return ptr;
	}

	function allocAStr(str) {
		const ptr = mem.heapAlloc(str.length + 1, true);
		mem.writeCString(ptr, str);
		return ptr;
	}

	return { kernel, mem, cpu, hle, callApi, allocWStr, allocAStr };
}

test('exact 1:1 Windows registry WallpaperStyle and TileWallpaper round-trips for all 6 fit modes', () => {
	assert.deepEqual(WINDOWS_WALLPAPER_FIT_MODES, ['fill', 'fit', 'stretch', 'tile', 'center', 'span']);
	assert.deepEqual(WINDOWS_WALLPAPER_MODES, ['fill', 'fit', 'stretch', 'tile', 'center', 'span', 'solid', 'slideshow']);

	const expected = [
		{ mode: 'fill', wallpaperStyle: '10', tileWallpaper: '0' },
		{ mode: 'fit', wallpaperStyle: '6', tileWallpaper: '0' },
		{ mode: 'stretch', wallpaperStyle: '2', tileWallpaper: '0' },
		{ mode: 'tile', wallpaperStyle: '0', tileWallpaper: '1' },
		{ mode: 'center', wallpaperStyle: '0', tileWallpaper: '0' },
		{ mode: 'span', wallpaperStyle: '22', tileWallpaper: '0' },
	];

	for (const row of expected) {
		const reg = wallpaperModeToRegistry(row.mode);
		assert.deepEqual(reg, {
			wallpaperStyle: row.wallpaperStyle,
			tileWallpaper: row.tileWallpaper,
		});
		assert.equal(
			resolveWallpaperModeFromRegistry(row.wallpaperStyle, row.tileWallpaper),
			row.mode,
			`string round-trip for ${row.mode}`,
		);
		assert.equal(
			resolveWallpaperModeFromRegistry(Number(row.wallpaperStyle), Number(row.tileWallpaper)),
			row.mode,
			`numeric round-trip for ${row.mode}`,
		);
	}
});

test('parseWindowsRgbColor parses HKCU Control Panel Colors Background strings and CSS colors', () => {
	assert.equal(parseWindowsRgbColor('0 128 128'), '#008080');
	assert.equal(parseWindowsRgbColor('58 110 165'), '#3a6ea5');
	assert.equal(parseWindowsRgbColor('255 0 15'), '#ff000f');
	assert.equal(parseWindowsRgbColor('300 -10 128'), '#ff0080');
	assert.equal(parseWindowsRgbColor('#3A6EA5'), '#3a6ea5');
	assert.equal(parseWindowsRgbColor('#08f'), '#0088ff');
	assert.equal(parseWindowsRgbColor('rgb(10, 20, 30)'), 'rgb(10, 20, 30)');
	assert.equal(parseWindowsRgbColor('', '#123456'), '#123456');
	assert.equal(parseWindowsRgbColor('not a color', '#abcdef'), '#abcdef');
	assert.equal(formatCssBackgroundImage('/wallpapers/bliss.jpg'), 'url("/wallpapers/bliss.jpg")');
	assert.equal(formatCssBackgroundImage('url("/wallpapers/bliss.jpg")'), 'url("/wallpapers/bliss.jpg")');
	assert.equal(formatCssBackgroundImage(''), 'none');
});

test('wallpaperModeToCss produces exact CSS properties for all 8 Windows background modes', () => {
	const img = '/wallpapers/winxp-bliss.jpg';

	const fill = wallpaperModeToCss({ mode: 'fill', imageUrl: img, backgroundColor: '58 110 165' });
	assert.equal(fill.mode, 'fill');
	assert.equal(fill.backgroundColor, '#3a6ea5');
	assert.equal(fill.backgroundImage, 'url("/wallpapers/winxp-bliss.jpg")');
	assert.equal(fill.backgroundSize, 'cover');
	assert.equal(fill.backgroundPosition, 'center');
	assert.equal(fill.backgroundRepeat, 'no-repeat');

	const fit = wallpaperModeToCss({ mode: 'fit', imageUrl: img, backgroundColor: '#102030' });
	assert.equal(fit.backgroundSize, 'contain');
	assert.equal(fit.backgroundPosition, 'center');
	assert.equal(fit.backgroundRepeat, 'no-repeat');

	const stretch = wallpaperModeToCss({ mode: 'stretch', imageUrl: img });
	assert.equal(stretch.backgroundSize, '100% 100%');
	assert.equal(stretch.backgroundPosition, '0 0');
	assert.equal(stretch.backgroundRepeat, 'no-repeat');

	const tile = wallpaperModeToCss({ mode: 'tile', imageUrl: img });
	assert.equal(tile.backgroundSize, 'auto');
	assert.equal(tile.backgroundPosition, '0 0');
	assert.equal(tile.backgroundRepeat, 'repeat');

	const center = wallpaperModeToCss({ mode: 'center', imageUrl: img });
	assert.equal(center.backgroundSize, 'auto');
	assert.equal(center.backgroundPosition, 'center');
	assert.equal(center.backgroundRepeat, 'no-repeat');

	const span = wallpaperModeToCss({
		mode: 'span',
		imageUrl: img,
		virtualWidthPx: 3840,
		virtualHeightPx: 1080,
		monitorOffsetXPx: 1920,
		monitorOffsetYPx: 0,
	});
	assert.equal(span.mode, 'span');
	assert.equal(span.backgroundSize, 'cover');
	assert.equal(span.backgroundPosition, 'center');
	assert.equal(span.backgroundRepeat, 'no-repeat');
	assert.equal(span.width, '3840px');
	assert.equal(span.height, '1080px');
	assert.equal(span.transform, 'translate3d(-1920px, 0px, 0)');

	const solid = wallpaperModeToCss({ mode: 'solid', imageUrl: '', backgroundColor: '0 128 128' });
	assert.equal(solid.mode, 'solid');
	assert.equal(solid.backgroundImage, 'none');
	assert.equal(solid.backgroundColor, '#008080');

	const slideshow = wallpaperModeToCss({
		mode: 'slideshow',
		fitMode: 'fit',
		slideshowUrls: ['/wallpapers/a.jpg', '/wallpapers/b.jpg'],
		backgroundColor: '#000000',
	});
	assert.equal(slideshow.mode, 'slideshow');
	assert.equal(slideshow.backgroundImage, 'url("/wallpapers/a.jpg")');
	assert.equal(slideshow.backgroundSize, 'contain');
	assert.equal(slideshow.backgroundPosition, 'center');
	assert.equal(slideshow.backgroundRepeat, 'no-repeat');
});

test('CssWallpaperLayer manages strict containment DOM and dual-layer slideshow opacity crossfade', () => {
	withMockDom(() => {
		const layer = new CssWallpaperLayer();
		const el = layer.element;

		assert.equal(el.style.getPropertyValue('contain'), 'strict');
		assert.equal(el.style.getPropertyValue('pointer-events'), 'none');
		assert.equal(el.style.getPropertyValue('will-change'), 'opacity');
		assert.equal(el.children.length, 2, 'dual GPU-promoted slot layers exist');

		layer.setFromRegistry({
			wallpaperPath: '/wallpapers/win7-img0.jpg',
			wallpaperStyle: '22',
			tileWallpaper: '0',
			backgroundRgb: '27 94 158',
			virtualWidthPx: 2560,
			virtualHeightPx: 1440,
		});
		assert.equal(layer.currentMode, 'span');
		assert.equal(el.classList.contains('w32-kdesk-wallpaper--span'), true);
		assert.equal(layer.activeSlotElement.style.getPropertyValue('background-size'), 'cover');
		assert.equal(layer.activeSlotElement.style.getPropertyValue('width'), '2560px');
		assert.equal(layer.activeSlotElement.style.getPropertyValue('background-color'), '#1b5e9e');

		layer.setWallpaper({
			mode: 'slideshow',
			slideshowUrls: ['/wallpapers/slide1.jpg', '/wallpapers/slide2.jpg', '/wallpapers/slide3.jpg'],
			slideshowIntervalMs: 60_000,
			slideshowTransitionMs: 450,
		});
		assert.equal(layer.currentMode, 'slideshow');
		assert.equal(layer.slideIndex, 0);
		assert.equal(el.style.getPropertyValue('--kdesk-wallpaper-fade-ms'), '450ms');
		assert.equal(layer.activeSlotElement.style.getPropertyValue('background-image'), 'url("/wallpapers/slide1.jpg")');
		assert.equal(layer.activeSlotElement.style.getPropertyValue('opacity'), '1');
		assert.equal(layer.inactiveSlotElement.style.getPropertyValue('opacity'), '0');

		const prevActive = layer.activeSlotElement;
		assert.equal(layer.advanceSlide(), true);
		assert.equal(layer.slideIndex, 1);
		assert.notEqual(layer.activeSlotElement, prevActive, 'active slot swaps for pure opacity crossfade');
		assert.equal(layer.activeSlotElement.style.getPropertyValue('background-image'), 'url("/wallpapers/slide2.jpg")');
		assert.equal(layer.activeSlotElement.style.getPropertyValue('opacity'), '1');
		assert.equal(prevActive.style.getPropertyValue('opacity'), '0');

		layer.dispose();
	});
});

test('KernelDesktopSession mounts CssWallpaperLayer and exposes setWallpaper and setWallpaperFromRegistry', () => {
	withMockDom(() => {
		const host = new MockElement('div');
		const session = createKernelDesktop({
			container: host,
			profile: 'winxp',
		});

		const wpEl = host.querySelector('.w32-kdesk-wallpaper');
		assert.ok(wpEl, 'CSS wallpaper layer is mounted in desktop root');
		assert.equal(session.wallpaperLayer.currentMode, 'fill');
		assert.match(session.wallpaperLayer.currentCss.backgroundImage, /winxp-bliss\.jpg/);

		session.setWallpaper({
			mode: 'tile',
			imageUrl: '/wallpapers/pattern.png',
			backgroundColor: '#224466',
		});
		assert.equal(session.wallpaperLayer.currentMode, 'tile');
		assert.equal(session.wallpaperLayer.activeSlotElement.style.getPropertyValue('background-repeat'), 'repeat');
		assert.equal(session.wallpaperLayer.activeSlotElement.style.getPropertyValue('background-size'), 'auto');

		session.setWallpaperFromRegistry({
			wallpaperPath: '',
			wallpaperStyle: '0',
			tileWallpaper: '0',
			backgroundRgb: '0 128 128',
		});
		assert.equal(session.wallpaperLayer.currentMode, 'solid');
		assert.equal(session.wallpaperLayer.activeSlotElement.style.getPropertyValue('background-image'), 'none');
		assert.equal(session.wallpaperLayer.activeSlotElement.style.getPropertyValue('background-color'), '#008080');

		session.dispose();
	});
});

test('Win32HleSubsystem suppresses PaintDesktop and desktop WM_ERASEBKGND and forwards SPI_SETDESKWALLPAPER to CSS', async () => {
	const events = [];
	const { kernel, mem, hle, callApi, allocWStr } = createHleHarness();
	hle.setCssWallpaperOffload(true, (ev) => events.push(ev));

	// 1. PaintDesktop must return TRUE (1) immediately with zero pixels written
	const surf = createSurface(32, 32, 0x0000_0000);
	const hdc = hle.gdi.createWindowDc(0x0001_0000, surf);
	const paintRet = await callApi('user32.dll', 'PaintDesktop', [hdc]);
	assert.equal(paintRet, 1, 'PaintDesktop returns TRUE');
	assert.equal(hle.getSuppressedDesktopPaints(), 1, 'suppressedDesktopPaints incremented');
	assert.equal(surf.rgba[0], 0, 'zero pixels blitted to guest surface');
	assert.equal(surf.rgba[1], 0);
	assert.equal(surf.rgba[2], 0);

	// 2. Desktop HWND WM_ERASEBKGND via DefWindowProcW is suppressed and returns 1
	const eraseRet = await callApi('user32.dll', 'DefWindowProcW', [0x0001_0000, WM_ERASEBKGND, hdc, 0]);
	assert.equal(eraseRet, 1, 'desktop WM_ERASEBKGND returns 1 immediately');
	assert.equal(hle.getSuppressedDesktopPaints(), 2, 'suppressedDesktopPaints incremented for desktop WM_ERASEBKGND');

	// 3. SPI_SETDESKWALLPAPER reads registry fit mode + background color and forwards to CSS callback
	kernel.registry.setValue('HKCU\\Control Panel\\Desktop', 'WallpaperStyle', {
		type: RegValueType.REG_SZ,
		data: '22',
	});
	kernel.registry.setValue('HKCU\\Control Panel\\Desktop', 'TileWallpaper', {
		type: RegValueType.REG_SZ,
		data: '0',
	});
	kernel.registry.setValue('HKCU\\Control Panel\\Colors', 'Background', {
		type: RegValueType.REG_SZ,
		data: '14 74 143',
	});

	const pathPtr = allocWStr('C:\\Windows\\Web\\Wallpaper\\Windows\\img0.jpg');
	const spiRet = await callApi('user32.dll', 'SystemParametersInfoW', [
		0x0014, // SPI_SETDESKWALLPAPER
		0,
		pathPtr,
		0x0003, // SPIF_UPDATEINIFILE | SPIF_SENDCHANGE
	]);
	assert.equal(spiRet, 1, 'SPI_SETDESKWALLPAPER returns TRUE');
	assert.equal(events.length, 1, 'onWallpaperChange callback fired once');
	assert.equal(events[0].wallpaperPath, 'C:\\Windows\\Web\\Wallpaper\\Windows\\img0.jpg');
	assert.equal(events[0].mode, 'span');
	assert.equal(events[0].wallpaperStyle, '22');
	assert.equal(events[0].tileWallpaper, '0');
	assert.equal(events[0].backgroundColor, '#0e4a8f');
	assert.equal(events[0].css.backgroundSize, 'cover');
	assert.equal(events[0].css.backgroundPosition, 'center');
	assert.equal(events[0].css.backgroundRepeat, 'no-repeat');
	assert.equal(hle.getCurrentWallpaperPath(), 'C:\\Windows\\Web\\Wallpaper\\Windows\\img0.jpg');

	// Verify SPI_GETDESKWALLPAPER reflects the updated wallpaper path
	const outBuf = mem.heapAlloc(520, true);
	const getRet = await callApi('user32.dll', 'SystemParametersInfoW', [0x0073, 260, outBuf, 0]);
	assert.equal(getRet, 1);
	assert.equal(mem.readWString(outBuf, 260), 'C:\\Windows\\Web\\Wallpaper\\Windows\\img0.jpg');
});

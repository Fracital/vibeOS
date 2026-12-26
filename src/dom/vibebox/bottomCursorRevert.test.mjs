import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { RustCursor } from './vibeRustCursor.ts';

const root = path.resolve(import.meta.dirname, '../../..');

function readCssRule(css, selector) {
	const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const re = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, 'g');
	const matches = [...css.matchAll(re)];
	assert.ok(matches.length > 0, `missing CSS rule for ${selector}`);
	return matches[matches.length - 1][1];
}

function readPx(body, prop) {
	const m = body.match(new RegExp(`${prop}\\s*:\\s*(-?\\d+)px`));
	assert.ok(m, `missing ${prop} in CSS rule`);
	return Number(m[1]);
}

test('desktop.css bottom and side resize handles stay strictly exterior (0px intrusion)', () => {
	const css = fs.readFileSync(path.join(root, 'src/dom/desktop.css'), 'utf8');

	const bottom = readCssRule(css, '.vo-resize-bottom');
	assert.ok(
		readPx(bottom, 'height') + readPx(bottom, 'bottom') <= 0,
		'.vo-resize-bottom must not intrude inside the bottom of the window'
	);

	const bottomLeft = readCssRule(css, '.vo-resize-bottom-left');
	assert.ok(
		readPx(bottomLeft, 'height') + readPx(bottomLeft, 'bottom') <= 0 &&
			readPx(bottomLeft, 'width') + readPx(bottomLeft, 'left') <= 0,
		'.vo-resize-bottom-left must not intrude over the Start button corner'
	);

	const bottomRight = readCssRule(css, '.vo-resize-bottom-right');
	assert.ok(
		readPx(bottomRight, 'height') + readPx(bottomRight, 'bottom') <= 0 &&
			readPx(bottomRight, 'width') + readPx(bottomRight, 'right') <= 0,
		'.vo-resize-bottom-right must not intrude over the system tray corner'
	);

	const left = readCssRule(css, '.vo-resize-left');
	assert.ok(readPx(left, 'width') + readPx(left, 'left') <= 0, '.vo-resize-left must stay exterior');

	const right = readCssRule(css, '.vo-resize-right');
	assert.ok(readPx(right, 'width') + readPx(right, 'right') <= 0, '.vo-resize-right must stay exterior');
});

test('vibebox.css protects the bottom of the VM viewport from mini-toolbar and cursor overrides', () => {
	const css = fs.readFileSync(path.join(root, 'src/dom/vibebox/vibebox.css'), 'utf8');

	assert.match(
		css,
		/\.vibebox-mini-toolbar-wrap\[hidden\],\s*\.vibebox-mini-toolbar-wrap\[hidden\] \* \{[\s\S]*?display:\s*none !important;[\s\S]*?pointer-events:\s*none !important;/
	);
	assert.match(
		css,
		/\.vibebox-mini-toolbar-wrap:not\(:hover\):not\(\.is-pinned\):not\(\.is-menu-open\) \.vibebox-mini-toolbar[\s\S]*?cursor:\s*inherit !important;/
	);
	assert.match(css, /\.vibebox-runtime-central \{[\s\S]*?cursor:\s*inherit;/);
	assert.match(css, /\.vibebox-viewport \{[\s\S]*?cursor:\s*inherit;/);
	assert.match(css, /\.vibebox-screen \{[\s\S]*?cursor:\s*inherit;/);
	assert.match(css, /\.vibebox-runner-frame \{[\s\S]*?cursor:\s*inherit;/);
	assert.match(css, /\.vibebox-led \{[\s\S]*?cursor:\s*inherit;/);
	assert.match(css, /\.vibebox-led\.vibebox-led-clickable \{[\s\S]*?cursor:\s*inherit;/);
	assert.match(css, /\.vo-window:has\(\.vibebox-runtime\) > \.vo-resize-bottom \{[\s\S]*?bottom:\s*-9px;[\s\S]*?height:\s*9px;/);
});

test('RustCursor mirrors the guest cursor with !important onto screen, viewport, and central containers', () => {
	const makeEl = (classes) => {
		const props = new Map();
		return {
			classes,
			parent: null,
			style: {
				setProperty(name, value, priority) {
					props.set(name, { value, priority });
				},
				getProperty(name) {
					return props.get(name);
				},
			},
			closest(selector) {
				const cls = selector.startsWith('.') ? selector.slice(1) : selector;
				let cur = this;
				while (cur) {
					if (cur.classes.includes(cls)) return cur;
					cur = cur.parent;
				}
				return null;
			},
		};
	};

	const central = makeEl(['vibebox-runtime-central']);
	const viewport = makeEl(['vibebox-viewport']);
	viewport.parent = central;
	const screen = makeEl(['vibebox-screen']);
	screen.parent = viewport;
	const canvas = makeEl(['vibebox-canvas']);
	canvas.parent = screen;

	const cursor = new RustCursor(() => canvas, true, false);
	// Force a synchronous 1:1 data URL cursor image so apply() writes immediately without Image decode.
	const rgba = new Uint8Array(4 * 4 * 4);
	rgba.fill(255);
	globalThis.document = {
		createElement() {
			return {
				width: 0,
				height: 0,
				getContext() {
					return { putImageData() {} };
				},
				toDataURL() {
					return 'data:image/png;base64,AAAA';
				},
			};
		},
	};
	globalThis.ImageData = class {
		constructor(data, width, height) {
			this.data = data;
			this.width = width;
			this.height = height;
		}
	};
	try {
		cursor.image(1, 4, 4, 1, 1, rgba);
	} finally {
		delete globalThis.document;
		delete globalThis.ImageData;
	}

	const expected = 'url("data:image/png;base64,AAAA") 1 1, default';
	for (const [name, el] of [
		['canvas', canvas],
		['screen', screen],
		['viewport', viewport],
		['central', central],
	]) {
		const entry = el.style.getProperty('cursor');
		assert.ok(entry, `${name} should receive guest cursor`);
		assert.equal(entry.value, expected, `${name} cursor should match active guest cursor`);
		assert.equal(entry.priority, 'important', `${name} cursor should use !important`);
	}
});

test('vibeDosHost.ts preserves guest cursor on bottom edge moves and transient null shapes', () => {
	const src = fs.readFileSync(path.join(root, 'src/dom/vibebox/vibeDosHost.ts'), 'utf8');
	assert.match(
		src,
		/if \(edge === 'enter' \|\| edge === 'move' \|\| edge === 'down'\) \{\s*(?:const wasInsideContainer = this\.pointerInsideContainer;\s*)?this\.pointerInsideContainer = true;/
	);
	assert.match(src, /this\.canvas\.style\.setProperty\('cursor', cursor, 'important'\)/);
	assert.match(src, /this\.container\.style\.setProperty\('cursor', cursor, 'important'\)/);
	assert.match(
		src,
		/live && this\.hostDomCursorActive && \(over \|\| this\.mouseIntegration\) && picked && !locked/
	);
	assert.match(
		src,
		/this\.container\.addEventListener\('pointermove',[\s\S]*?this\.pointerInsideContainer = true;/
	);
});

test('vibebox.css does not clobber .vibebox-screen cursor and hides keybar pointer events when hidden', () => {
	const css = fs.readFileSync(path.join(root, 'src/dom/vibebox/vibebox.css'), 'utf8');
	assert.match(css, /\.vibebox-viewport \*:not\(canvas\.vibebox-canvas\):not\(\.vibebox-screen\),/);
	assert.match(
		css,
		/\.vibebox-keybar\[hidden\],\s*\.vibebox-keybar\[hidden\] \* \{[\s\S]*?display:\s*none !important;[\s\S]*?pointer-events:\s*none !important;/
	);
});

test('runtime.ts mirrors guest cursor with !important onto screen, viewport, and centralWrap and filters 720x400 resize status', () => {
	const src = fs.readFileSync(path.join(root, 'src/dom/vibebox/runtime.ts'), 'utf8');
	assert.match(src, /el\.style\.setProperty\('cursor', cur, 'important'\)/);
	assert.match(src, /setImportantCursor\(screenEl, cur\);/);
	assert.match(src, /setImportantCursor\(viewport, cur\);/);
	assert.match(src, /setImportantCursor\(centralWrap, cur\);/);
	assert.match(
		src,
		/export function shouldReportGuestDisplayResize\([\s\S]*?if \(!native\.isGraphical\) return false;[\s\S]*?if \(native\.width === 720 && native\.height === 400\) return false;/
	);
	assert.match(src, /if \(pendingGuestResize && shouldReportGuestDisplayResize\(native, pendingGuestResize\)\)/);
	assert.match(src, /if \(shouldReportGuestDisplayResize\(cur, req\)\)/);
});

test('nativeSession.ts mirrors guest cursor with !important across canvas, screen, viewport, and central containers', () => {
	const src = fs.readFileSync(path.join(root, 'rust/crates/vibe-box/ui-js/shims/nativeSession.ts'), 'utf8');
	assert.match(src, /el\.style\.setProperty\('cursor', value, 'important'\)/);
	assert.match(src, /anchor\.closest<HTMLElement>\('\.vibebox-screen'\)/);
	assert.match(src, /anchor\.closest<HTMLElement>\('\.vibebox-viewport'\)/);
	assert.match(src, /anchor\.closest<HTMLElement>\('\.vibebox-runtime-central'\)/);
	assert.match(src, /container\.addEventListener\('mousemove', onContainerMove\)/);
	assert.match(src, /viewport\?\.addEventListener\('mousemove', onContainerMove\)/);
});

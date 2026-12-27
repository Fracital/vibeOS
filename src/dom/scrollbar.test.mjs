import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '../..');

test('desktop.css resize handles stay exterior and do not cover window scrollbars', () => {
	const css = fs.readFileSync(path.join(root, 'src/dom/desktop.css'), 'utf8');
	const block = (sel) => {
		const re = new RegExp(`(?:^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'g');
		const matches = [...css.matchAll(re)];
		assert.ok(matches.length > 0, `missing CSS rule for ${sel}`);
		return matches[matches.length - 1][1];
	};
	const px = (body, prop) => {
		const m = body.match(new RegExp(`${prop}\\s*:\\s*(-?\\d+)px`));
		assert.ok(m, `missing ${prop} in rule`);
		return Number(m[1]);
	};

	const rightBody = block('.vo-resize-right');
	const rightIntrusion = px(rightBody, 'width') + px(rightBody, 'right');
	assert.ok(rightIntrusion <= 2, `.vo-resize-right intrudes ${rightIntrusion}px over vertical scrollbars`);

	const bottomBody = block('.vo-resize-bottom');
	const bottomIntrusion = px(bottomBody, 'height') + px(bottomBody, 'bottom');
	assert.ok(bottomIntrusion <= 2, `.vo-resize-bottom intrudes ${bottomIntrusion}px over horizontal scrollbars`);

	const brBody = block('.vo-resize-bottom-right');
	const brIntrusionX = px(brBody, 'width') + px(brBody, 'right');
	const brIntrusionY = px(brBody, 'height') + px(brBody, 'bottom');
	assert.ok(brIntrusionX <= 4 && brIntrusionY <= 4, `.vo-resize-bottom-right intrudes ${brIntrusionX}x${brIntrusionY}px over scrollbar corner`);
});

test('vibeDosHost.ts captures pointer for guest scrollbar drags and falls back on wheel hit-test', () => {
	const src = fs.readFileSync(path.join(root, 'src/dom/vibebox/vibeDosHost.ts'), 'utf8');
	assert.match(src, /this\.canvas\.setPointerCapture\(event\.pointerId\)/);
	assert.match(src, /this\.canvas\.releasePointerCapture\(event\.pointerId\)/);
	assert.match(src, /canvas\.addEventListener\('pointercancel', this\.onCanvasPointerCancel\)/);
	assert.match(src, /if \(!this\.pointerInsideVideo\)[\s\S]*?mapClientToGuestCoords\(\s*event\.clientX,\s*event\.clientY/);
});

test('OverlayScrollbar falls back to draggable cross/thumb minimums when unthemed', () => {
	const src = fs.readFileSync(path.join(root, 'src/vgtk/widgets/overlayScrollbar.ts'), 'utf8');
	assert.match(src, /return Math\.ceil\(minimum>0\?minimum:8\)/);
	assert.match(src, /const minCross=other\.minimum>0\?other\.minimum:8/);
	assert.match(src, /const minMain=main\.minimum>0\?main\.minimum:24/);
});

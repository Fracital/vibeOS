import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const src = readFileSync(new URL('./inVmAppHost.ts', import.meta.url), 'utf8');

test('inVmAppHost prevents native contextmenu and preserves window-level keyboard/pointer propagation', () => {
	assert.ok(src.includes('ev.preventDefault()'), 'calls preventDefault on contextmenu');
	const bleedMatch = src.match(/function stopGuestEventBleed[\s\S]*?^\}/m);
	assert.ok(bleedMatch, 'stopGuestEventBleed exists');
	const bleedBody = bleedMatch[0];
	for (const evt of ['keydown', 'keyup', 'pointermove', 'pointerup', 'mousemove', 'mouseup']) {
		assert.ok(!bleedBody.includes(`'${evt}'`), `stopGuestEventBleed must not block ${evt}`);
	}
	assert.ok(
		bleedBody.includes('ev.preventDefault()'),
		'stopGuestEventBleed calls ev.preventDefault() on contextmenu',
	);
	assert.ok(
		src.includes('focusWindow(!insideContent)'),
		'does not steal focus on pointerdown inside contentEl',
	);
});

test('inVmAppHost contains zero fabricated window chrome', () => {
	assert.ok(!src.includes('inVmOverlayChrome'), 'must not reference inVmOverlayChrome');
	assert.ok(!src.includes('OVERLAY_ERA_CHROME_CSS'), 'must not include OVERLAY_ERA_CHROME_CSS');
	assert.ok(!src.includes('resolveOverlayEra'), 'must not call resolveOverlayEra');
	assert.ok(!src.includes('getOverlayChromeSpec'), 'must not call getOverlayChromeSpec');
	assert.ok(!src.includes('mountOverlaySystemMenu'), 'must not call mountOverlaySystemMenu');
	assert.ok(!src.includes('sysMenuHandle'), 'must not reference sysMenuHandle');
	assert.ok(!src.toLowerCase().includes('#c0c0c0'), 'must not contain Win95 #c0c0c0 chrome color');
	assert.ok(!src.toLowerCase().includes('#000080'), 'must not contain Win95 #000080 titlebar color');
	assert.ok(!src.includes('vibebox-invm-titlebar'), 'must not include fake titlebar DOM/CSS');
	assert.ok(!src.includes('vibebox-invm-resize-handle'), 'must not include fake resize handle DOM/CSS');
	assert.ok(!src.includes('vibebox-invm-ctrl-btn'), 'must not include fake titlebar control buttons');
});

test('inVmAppHost routes non-HWND surfaces to parentApi and preserves core hooks', () => {
	assert.ok(
		src.includes('parentApi.openWebApp(title, url, icon, width, height)'),
		'openWebApp delegates to parentApi.openWebApp',
	);
	assert.ok(
		src.includes('parentApi.openWindow({'),
		'launch failure dialog delegates to parentApi.openWindow',
	);
	assert.ok(src.includes('syncGuestHwnd('), 'preserves syncGuestHwnd');
	assert.ok(src.includes('reconcileAliveHwnds('), 'preserves reconcileAliveHwnds');
	assert.ok(src.includes('applyOcclusionForGuestWindows('), 'preserves applyOcclusionForGuestWindows');
	assert.ok(src.includes('attachClientPaint()'), 'preserves attachClientPaint');
});

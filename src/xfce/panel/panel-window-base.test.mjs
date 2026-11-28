import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	PanelBaseWindow, PanelBorders, PanelBgStyle, rgbaToString, formatG, commandlineArgUri, marchingAntsDashed, marchingAntsDotted,
} from './panel-base-window.ts';

function host({ composited = true } = {}) {
	let now = 0, counter = 0;
	const pending = new Map(), css = [], external = [];
	const h = {
		opacity: 1, classes: new Set(), resizes: 0, draws: 0, scale: 1,
		setOpacity(o) { this.opacity = o; }, getOpacity() { return this.opacity; },
		setStyleClass(c, on) { if (on) this.classes.add(c); else this.classes.delete(c); }, hasStyleClass(c) { return this.classes.has(c); },
		setBackgroundCss(value) { css.push(value); }, themeBackgroundColor: () => ({ red: 1, green: 1, blue: 1, alpha: 1 }),
		queueResize() { this.resizes++; }, queueDraw() { this.draws++; }, hasRgbaVisual: () => true, screenIsComposited: () => composited,
		scaleFactor() { return this.scale; }, realTime: () => now * 1000,
		schedule(fn, delay) { const id = ++counter; pending.set(id, { fn, time: now + delay }); return id; }, cancel(id) { pending.delete(id); },
		externalPlugins: () => external,
	};
	const advance = ms => {
		const end = now + ms;
		for (;;) {
			const next = [...pending].sort((a, b) => a[1].time - b[1].time)[0];
			if (!next || next[1].time > end) break;
			pending.delete(next[0]); now = next[1].time; next[1].fn();
		}
		now = end;
	};
	return { h, css, external, advance, pending };
}

test('init adds the panel classes and reads compositing from the screen', () => {
	const { h } = host();
	const window = new PanelBaseWindow(h);
	assert.ok(h.classes.has('panel') && h.classes.has('xfce4-panel'));
	assert.equal(window.getIsComposited(), true);
	assert.equal(window.getBaseProperty('enter-opacity'), 100);
	assert.equal(window.getBaseProperty('composited'), true);
});

test('opacity follows enter and leave only when composited and different', () => {
	const { h, external } = host();
	const seen = [];
	external.push({ setOpacity: o => seen.push(o), setBackgroundColor() {}, setBackgroundImage() {} });
	const window = new PanelBaseWindow(h);
	window.setBaseProperty('leave-opacity', 30);
	assert.equal(h.opacity, 0.3);
	window.setBaseProperty('enter-opacity', 80);
	window.opacityEnter(true);
	assert.equal(h.opacity, 0.8);
	window.opacityEnter(false);
	assert.equal(h.opacity, 0.3);
	assert.deepEqual(seen, [0.3, 0.8, 0.3]);
	const off = host({ composited: false });
	const plain = new PanelBaseWindow(off.h);
	plain.setBaseProperty('leave-opacity', 30);
	plain.opacityEnter(true);
	assert.equal(off.h.opacity, 1);
	assert.equal(plain.getOpacityIsEnter(), false);
});

test('background styles load the provider strings of panel-base-window.c', () => {
	const { h, css } = host();
	const window = new PanelBaseWindow(h);
	window.setBorders(PanelBorders.Top | PanelBorders.Left);
	assert.deepEqual(css.at(-1), { kind: 'borders', top: true, right: false, bottom: false, left: true, color: { red: 1, green: 1, blue: 1, alpha: 1 } });
	window.setBaseProperty('background-rgba', { red: 0, green: 0.5, blue: 1, alpha: 0.5 });
	window.setBaseProperty('background-style', PanelBgStyle.Color);
	assert.deepEqual(css.at(-1), { kind: 'color', color: { red: 0, green: 0.5, blue: 1, alpha: 0.5 } });
	// a background style hides the borders from the size request
	assert.equal(window.getBorders(), PanelBorders.None);
	window.setBaseProperty('background-image', '/usr/share/backgrounds/a b.png');
	assert.equal(window.getBackgroundImage(), 'file:///usr/share/backgrounds/a%20b.png');
	window.setBaseProperty('background-style', PanelBgStyle.Image);
	h.scale = 2;
	window.scaleFactorChanged();
	assert.deepEqual(css.at(-1), { kind: 'image', uri: 'file:///usr/share/backgrounds/a%20b.png', scale: 2 });
	window.setBaseProperty('background-style', PanelBgStyle.None);
	assert.equal(css.at(-1).kind, 'borders');
	window.setBorders(PanelBorders.None);
	assert.deepEqual(css.at(-1), { kind: 'base' });
});

test('active selection shows all borders and cycles the marching ants', () => {
	const { h, advance } = host();
	const window = new PanelBaseWindow(h);
	window.setBaseProperty('active', true);
	assert.equal(window.getBorders(), PanelBorders.Top | PanelBorders.Bottom | PanelBorders.Left | PanelBorders.Right);
	advance(1000);
	assert.ok(h.classes.has(marchingAntsDotted));
	advance(1000);
	assert.ok(h.classes.has(marchingAntsDashed) && !h.classes.has(marchingAntsDotted));
	window.setBaseProperty('active', false);
	assert.ok(!h.classes.has(marchingAntsDashed) && !h.classes.has(marchingAntsDotted));
	assert.equal(window.getBaseProperty('active'), false);
});

test('orientation classes and composited-changed', () => {
	const { h } = host();
	const window = new PanelBaseWindow(h);
	window.orientationChanged(2);
	assert.ok(h.classes.has('deskbar'));
	window.orientationChanged(0);
	assert.ok(h.classes.has('horizontal') && !h.classes.has('deskbar'));
	assert.equal(window.compositedChanged(), false);
});

test('gdk_rgba_to_string and GFile URIs', () => {
	assert.equal(rgbaToString({ red: 1, green: 0, blue: 0.5, alpha: 1 }), 'rgb(255,0,128)');
	assert.equal(rgbaToString({ red: 0, green: 0, blue: 0, alpha: 0.25 }), 'rgba(0,0,0,0.25)');
	assert.equal(formatG(1 / 3), '0.333333');
	assert.equal(commandlineArgUri('file:///x'), 'file:///x');
	assert.equal(commandlineArgUri('/a/../b/c+d@e'), 'file:///b/c+d@e');
});

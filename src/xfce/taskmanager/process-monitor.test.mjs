import { test } from 'node:test';
import assert from 'node:assert/strict';
import { XtmProcessMonitor, widgetIsDarkMode } from './process-monitor.ts';
import { statusbarLabels } from './process-statusbar.ts';

test('Cairo graph preserves upstream path and logical source surface with dark inversion', () => {
	const calls = [];
	const surfaces = [];
	const create = (width, height, scale = 1) => {
		const id = surfaces.length;
		const surface = new Proxy({ width, height, scale }, {
			get(target, name) {
				if (name === 'readRgba') return () => new Uint8ClampedArray(width * height * scale * scale * 4);
				return target[name] ?? ((...args) => calls.push([id, name, ...args]));
			},
		});
		surfaces.push(surface);
		return surface;
	};
	const monitor = new XtmProcessMonitor();
	monitor.setType(1);
	monitor.setStepSize(0.75);
	monitor.draw(create, 100, 30, 2);
	monitor.addPeak(0.5, 0.25);
	monitor.onNotifyThemeName(true);
	calls.length = surfaces.length = 0;
	const pixels = monitor.draw(create, 100, 30, 2);
	assert.equal(pixels.length, 100 * 30 * 4 * 4);
	assert.deepEqual(surfaces.map(s => [s.width,s.height,s.scale]), [[100,30,2],[99,29,1]]);
	assert.ok(calls.some(c => c[0] === 1 && c[1] === 'lineTo' && c[2] === 99 && c[3] === 14.5));
	assert.ok(calls.some(c => c[0] === 1 && c[1] === 'lineTo' && c[2] === 99 && c[3] === 21.75));
	assert.ok(calls.some(c => c[0] === 0 && c[1] === 'setDash' && c[2][0] === 1.5));
	assert.equal(calls.filter(c => c[0] === 1 && c[1] === 'fillPreserve').length, 2);
	assert.ok(calls.some(c => c[0] === 1 && c[1] === 'translate' && c[2] === 0.75 && c[3] === 0));
	assert.ok(calls.some(c => c[0] === 0 && c[1] === 'setSourceSurface' && c[2] === surfaces[1] && c[3] === 0 && c[4] === 0));
	assert.deepEqual(calls.filter(c => c[1] === 'dispose').map(c => c[0]), [1,0]);
	assert.equal(widgetIsDarkMode(0.1, 0.1, 0.1), true);
	assert.equal(widgetIsDarkMode(1, 1, 1), false);
});

test('statusbar uses the upstream precise CPU and whole memory percentages', () => {
	const labels = statusbarLabels({ cpu: 12.345, numProcesses: 3, memoryUsed: 512, memoryTotal: 1024, swapUsed: 0, swapTotal: 0 }, true);
	assert.equal(labels.cpu, 'CPU: 12.35%');
	assert.equal(labels.processes, 'Processes: 3');
	assert.equal(labels.memory, 'Memory: 50% (512 bytes / 1.0 KiB)');
	assert.equal(labels.showSwap, false);
});

test('monitor construction, property access, clear and dispose retain no graph history',()=>{
 const m=new XtmProcessMonitor();assert.equal(m.getType(),0);assert.equal(m.getStepSize(),1);
 m.setStepSize(0);assert.equal(m.getStepSize(),Math.fround(.1));m.setType(1);assert.equal(m.getType(),1);
 m.addPeak(.5,.2);m.clear();m.dispose();assert.equal(m.draw(()=>{throw Error('must not allocate')},0,0,1),undefined);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { XtmProcessMonitor, widgetIsDarkMode } from './process-monitor.ts';
import { statusbarLabels } from './process-statusbar.ts';

test('manual graph renders upstream grid, memory and swap with dark theme inversion', () => {
	const calls = [];
	const context = () => new Proxy({}, {
		get(target, name) {
			return target[name] ?? ((...args) => calls.push([name, ...args]));
		},
		set(target, name, value) {
			calls.push([name, value]);
			target[name] = value;
			return true;
		},
	});
	const cr = context();
	const graph = context();
	const surface = { width: 0, height: 0, getContext: () => graph };
	cr.canvas = { ownerDocument: { createElement: tag => {
		assert.equal(tag, 'canvas');
		return surface;
	} } };
	const monitor = new XtmProcessMonitor();
	monitor.setType(1);
	monitor.setStepSize(0.75);
	monitor.draw(cr, 100, 30);
	monitor.addPeak(0.5, 0.25);
	monitor.onNotifyThemeName(true);
	calls.length = 0;
	monitor.draw(cr, 100, 30);
	assert.ok(calls.some(c => c[0] === 'lineTo' && c[1] === 99 && c[2] === 14.5));
	assert.ok(calls.some(c => c[0] === 'lineTo' && c[1] === 99 && c[2] === 21.75));
	assert.ok(calls.some(c => c[0] === 'setLineDash' && c[1][0] === 1.5));
	assert.equal(calls.filter(c => c[0] === 'fill').length, 2);
	assert.deepEqual([surface.width, surface.height], [101,31]);
	assert.ok(calls.some(c => c[0] === 'translate' && c[1] === 1 && c[2] === 1));
	assert.ok(calls.some(c => c[0] === 'rect' && c[3] === 99 && c[4] === 29));
	assert.ok(calls.some(c => c[0] === 'drawImage' && c[1] === surface && c[2] === -1 && c[3] === -1));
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

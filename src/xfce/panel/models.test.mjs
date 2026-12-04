import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PanelItembar, ChildOption } from './panel-itembar.ts';
import { PanelPluginMetrics, PanelPluginMode } from './vgtk-panel/panel-plugin.ts';
import { Fuzziness, fuzzyUpdate } from './plugins/clock/clock-fuzzy.ts';
import { BinaryMode, drawBinary, drawTrueBinary, drawBinaryTime, getRows, getCols } from './plugins/clock/clock-binary.ts';
import { loadReal } from './panel-application.ts';

const child = (id, option, naturalLength, minimumLength = naturalLength, visible = true) =>
	({ id, option, visible, minimumLength, naturalLength, row: 0 });

test('itembar expands proportionally and excludes invisible plugins', () => {
	const bar = new PanelItembar();
	bar.size = 26;
	bar.children = [
		child(1, ChildOption.None, 50),
		child(2, ChildOption.Expand, 10),
		child(3, ChildOption.Expand, 30),
		child(4, ChildOption.None, 300, 300, false),
	];
	assert.deepEqual(bar.getPreferredLength(), { minimum: 90, natural: 90 });
	const result = bar.sizeAllocate({ x: 2, y: 3, width: 250, height: 26 });
	assert.deepEqual(result.children.map(({ rect }) => rect.width), [50, 50, 150]);
	assert.deepEqual(result.children.map(({ rect }) => rect.x), [2, 52, 102]);
});

test('itembar shrinks proportional to natural-minus-minimum request', () => {
	const bar = new PanelItembar();
	bar.children = [
		child(1, ChildOption.Shrink, 80, 40),
		child(2, ChildOption.Shrink, 60, 40),
		child(3, ChildOption.Expand, 30),
	];
	const result = bar.sizeAllocate({ x: 0, y: 0, width: 140, height: 48 });
	assert.deepEqual(result.children.map(({ rect }) => rect.width), [60, 50, 30]);
});

test('itembar caps shrink reclaim at shrinkLenAvail and shrinks expand items to fit', () => {
	const bar = new PanelItembar();
	bar.children = [
		child(1, ChildOption.None, 100, 100),
		child(2, ChildOption.Shrink, 80, 40),
		child(3, ChildOption.Expand, 300),
	];
	const result = bar.sizeAllocate({ x: 0, y: 0, width: 300, height: 48 });
	assert.deepEqual(result.children.map(({ rect }) => rect.width), [100, 40, 160]);
});

test('itembar small items pack across rows in both orientations', () => {
	const bar = new PanelItembar();
	bar.size = 24;
	bar.nrows = 2;
	bar.children = [
		child(1, ChildOption.Small, 20),
		child(2, ChildOption.Small, 30),
		child(3, ChildOption.None, 40),
	];
	assert.deepEqual(bar.getPreferredWidth(), { minimum: 70, natural: 70 });
	assert.deepEqual(bar.getPreferredHeight(), { minimum: 48, natural: 48 });
	let result = bar.sizeAllocate({ x: 0, y: 0, width: 70, height: 48 });
	assert.deepEqual(result.children.map(({ rect }) => rect), [
		{ x: 0, y: 0, width: 20, height: 24 },
		{ x: 0, y: 24, width: 30, height: 24 },
		{ x: 30, y: 0, width: 40, height: 48 },
	]);
	bar.mode = PanelPluginMode.Deskbar;
	result = bar.sizeAllocate({ x: 0, y: 0, width: 48, height: 70 });
	assert.deepEqual(result.children.map(({ rect }) => rect), [
		{ x: 0, y: 0, width: 24, height: 20 },
		{ x: 24, y: 0, width: 24, height: 30 },
		{ x: 0, y: 30, width: 48, height: 40 },
	]);
});

test('automatic icon sizes match upstream thresholds', () => {
	for (const [size, expected] of [[16, 12], [20, 16], [27, 16], [28, 24], [36, 32], [42, 38], [48, 44]]) {
		const plugin = new PanelPluginMetrics(size, 1, 0, PanelPluginMode.Horizontal);
		assert.equal(plugin.getIconSize(), expected);
	}
	const plugin = new PanelPluginMetrics(26, 2, 16, PanelPluginMode.Deskbar);
	assert.equal(plugin.getSize(), 52);
	assert.equal(plugin.getIconSize(), 16);
	assert.equal(plugin.getOrientation(), 'vertical');
});

test('fuzzy clock minute boundaries and midnight wrap', () => {
	const five = Fuzziness.FiveMinutes;
	assert.equal(fuzzyUpdate(12, 2, five), "twelve o'clock");
	assert.equal(fuzzyUpdate(12, 3, five), 'five past twelve');
	assert.equal(fuzzyUpdate(12, 33, five), 'twenty five to one');
	assert.equal(fuzzyUpdate(23, 58, five), "twelve o'clock");
	assert.equal(fuzzyUpdate(1, 6, Fuzziness.FifteenMinutes), "one o'clock");
	assert.equal(fuzzyUpdate(1, 7, Fuzziness.FifteenMinutes), 'quarter past one');
	assert.equal(fuzzyUpdate(9, 0, Fuzziness.Day), 'Almost noon');
	assert.equal(fuzzyUpdate(23, 59, five, (text, context) => context === 'am' ? 'AM ' + text : text), "AM twelve o'clock");
});

test('binary clock preserves decimal, sexagesimal and day fraction modes', () => {
	const time = { hour: 12, minute: 34, second: 56 };
	assert.equal(drawTrueBinary(time, true, 3, 6), 56 | (34 << 6) | (12 << 12));
	assert.equal(drawBinary({ hour: 0, minute: 12, second: 0 }, false, 4, 4), 0b10010);
	assert.equal(drawBinaryTime({ hour: 12, minute: 0, second: 0 }, true), 32768);
	assert.equal(drawBinaryTime({ hour: 12, minute: 0, second: 0 }, false), 128);
	assert.equal(getRows(BinaryMode.Sexagesimal, false), 2);
	assert.equal(getCols(BinaryMode.Decimal, true), 6);
});

test('panel config uses persistent IDs and preserves plugin order and invalid names', () => {
	const config = loadReal({
		'/panels': [7, 2],
		'/panels/dark-mode': true,
		'/panels/panel-7/size': 26,
		'/panels/panel-7/plugin-ids': [9, 3, 1],
		'/plugins/plugin-9': 'separator',
		'/plugins/plugin-9/expand': true,
		'/plugins/plugin-3': 'clock',
		'/plugins/plugin-90': 'not-this-panel',
	});
	assert.deepEqual(config.panels.map((panel) => panel.id), [7, 2]);
	assert.deepEqual(config.panels[0].plugins.map((plugin) => plugin.name), ['separator', 'clock', null]);
	assert.deepEqual(config.panels[0].plugins[0].properties, { expand: true });
	assert.deepEqual(loadReal({ '/panels': 2 }).panels.map((panel) => panel.id), [0, 1]);
	assert.equal(config.darkMode, true);
});

// the panel window geometry, drag and size request tests are in panel-window.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { ImageStyle, CyclePeriod, ColorStyle } from './backdrop/types.ts';
import { XfdesktopBackdropCycler } from './backdrop/xfdesktop-backdrop-cycler.ts';
import { loaderClosed, loaderSizePrepared } from './backdrop/xfdesktop-backdrop-renderer.ts';
import { buildPropertyPrefix, createBackdrop } from './backdrop/xfdesktop-backdrop-manager.ts';
import { buildGridParams, Gravity, XfdesktopIconView } from './icon-view.ts';
import { XfdesktopFileIconModelFilter } from './file-icons/xfdesktop-file-icon-model-filter.ts';

test('backdrop prefix respects single workspace and first monitor spanning', () => {
	const values = new Map([
		['/backdrop/single-workspace-mode', true],
		['/backdrop/single-workspace-number', 2],
		['/backdrop/screen0/monitorBroadway-0/workspace2/image-style', ImageStyle.SpanningScreens],
	]);
	const channel = { getCached: (path, fallback) => values.get(path) ?? fallback };
	assert.deepEqual(buildPropertyPrefix(channel, 0, 'other', 'Broadway-0', 4), {
		prefix: '/backdrop/screen0/monitorBroadway-0/workspace2',
		isSpanning: true,
	});
	assert.deepEqual(createBackdrop(channel, '/missing'), {
		colorStyle: ColorStyle.Transparent, color1: [1, 1, 1, 1], color2: [1, 1, 1, 1],
		imageStyle: ImageStyle.Zoomed, imageFilename: null,
	});
});

test('image modes use upstream geometry, including integer cropping and tiling origin', () => {
	assert.equal(loaderClosed(ImageStyle.None, 200, 100, 100, 100), null);
	assert.deepEqual(loaderClosed(ImageStyle.Centered, 200, 100, 100, 100), { x: -50, y: 0, width: 200, height: 100, repeat: false });
	assert.deepEqual(loaderClosed(ImageStyle.Tiled, 20, 30, 100, 100), { x: 0, y: 0, width: 20, height: 30, repeat: true });
	assert.deepEqual(loaderClosed(ImageStyle.Stretched, 200, 100, 100, 100), { x: 0, y: 0, width: 100, height: 100, repeat: false });
	assert.deepEqual(loaderClosed(ImageStyle.Scaled, 200, 100, 100, 100), { x: 0, y: 25, width: 100, height: 50, repeat: false });
	assert.deepEqual(loaderClosed(ImageStyle.Zoomed, 200, 100, 100, 100), { x: -50, y: 0, width: 200, height: 100, repeat: false });
	assert.deepEqual(loaderSizePrepared(ImageStyle.SpanningScreens, 100, 200, 100, 100), [100, 200]);
});

function cycler() {
	const c = new XfdesktopBackdropCycler();
	c.setImageFilename('/wall/1.png');
	c.setEnabled(true);
	c.loadImageFiles(['/wall/10.png', '/wall/2.png', '/wall/1.png']);
	return c;
}

test('sequential cycling wraps in numeric filename order and drops deleted images', () => {
	const c = cycler();
	assert.equal(c.doCycle(), '/wall/2.png');
	assert.equal(c.doCycle(), '/wall/10.png');
	c.fileDeleted('/wall/1.png');
	assert.equal(c.doCycle(), '/wall/2.png');
	c.fileCreated('/wall/3.png', true);
	c.fileCreated('/wall/not-image', false);
	assert.equal(c.doCycle(), '/wall/3.png');
	c.setImageFilename('/other/a.png');
	assert.equal(c.doCycle(), null);
});

test('random cycling exhausts pool before repeating and can return to sorted order', () => {
	const c = cycler();
	c.setRandomOrder(true);
	const selected = [c.doCycle(undefined, () => 0), c.doCycle(undefined, () => 0), c.doCycle(undefined, () => 0)];
	assert.equal(new Set(selected).size, 3);
	assert.ok(c.doCycle(undefined, () => 0));
	c.setRandomOrder(false);
	assert.equal(c.chooseNext(), '/wall/1.png');
});

test('chronological and timer modes follow local wall clock', () => {
	const c = cycler();
	const now = new Date(2026, 10, 25, 17, 30, 15);
	c.setPeriod(CyclePeriod.Chronological);
	assert.equal(c.doCycle(now), '/wall/10.png');
	assert.equal(c.setTimer(10, now), 1);
	assert.equal(c.timerIntervalAfterCycle(now), 1785);
	c.setPeriod(CyclePeriod.Daily);
	assert.equal(c.setTimer(10, now), 23385);
	c.setPeriod(CyclePeriod.Startup);
	assert.equal(c.timerIntervalAfterCycle(now), 0);
	c.setPeriod(CyclePeriod.Hours);
	assert.equal(c.setTimer(70000), 65535 * 3600);
	c.setImageStyle(ImageStyle.None);
	assert.equal(c.setTimer(10), 0);
});

test('grid preserves positions and assigns collisions to next free column-major slot', () => {
	const grid = buildGridParams(216, 316, 100);
	assert.deepEqual(grid, { nrows: 3, ncols: 2, xspacing: 0, yspacing: 0, xmargin: 8, ymargin: 8, slotSize: 100 });
	const view = new XfdesktopIconView(grid);
	const items = [{ id: 'a', row: 1, col: 0, placed: false }, { id: 'b', row: 1, col: 0, placed: false }, { id: 'c', row: -1, col: -1, placed: false }];
	view.placeItems(items);
	assert.deepEqual(items.map(({ row, col }) => [row, col]), [[1, 0], [0, 0], [2, 0]]);
	assert.deepEqual(view.slotCoordsToWidgetCoords(1, 1), { x: 108, y: 108 });
	assert.deepEqual(view.widgetCoordsToSlotCoords(108, 108), { row: 1, col: 1 });
	view.clearGridLayout();
	assert.equal(items[0].placed, false);
	assert.equal(buildGridParams(10, 10, 100), null);
});

test('every gravity visits all slots exactly once', () => {
	const grid = buildGridParams(216, 316, 100);
	for (let gravity = 0; gravity < 8; gravity++) {
		const view = new XfdesktopIconView(grid, gravity);
		let slot = view.nextPos(-1, -1);
		const seen = new Set();
		assert.equal(slot.row, gravity & Gravity.Bottom ? 2 : 0);
		assert.equal(slot.col, gravity & Gravity.Right ? 1 : 0);
		while (slot) {
			seen.add(slot.row + ':' + slot.col);
			slot = view.nextPos(slot.row, slot.col);
		}
		assert.equal(seen.size, 6);
	}
});

test('file filter respects primary monitor, assigned monitor and hidden settings', () => {
	const filter = new XfdesktopFileIconModelFilter('primary', true, (id) => id === 'remote' ? 'other' : undefined);
	assert.equal(filter.visible({ id: 'remote', kind: 'regular', hidden: false }), false);
	assert.equal(filter.visible({ id: 'local', kind: 'regular', hidden: true }), false);
	filter.showHiddenFiles = true;
	assert.equal(filter.visible({ id: 'local', kind: 'regular', hidden: true }), true);
	filter.showSpecialTrash = false;
	assert.equal(filter.visible({ id: 'trash', kind: 'special', iconType: 'trash' }), false);
	assert.equal(filter.visible(null), false);
});

import { XfdesktopIconPositionConfigs, PositionLevel, newPositionConfig, setIconPosition } from './icon-positions.ts';

test('position configs prioritize assigned higher levels and remove duplicate positions', () => {
	let saves = 0;
	const configs = new XfdesktopIconPositionConfigs(() => saves++);
	const primary = newPositionConfig(PositionLevel.Primary);
	const secondary = newPositionConfig(PositionLevel.Secondary);
	const a = { id: 'a', displayName: 'A', geometry: { x: 0, y: 0, width: 100, height: 100 } };
	const b = { id: 'b', displayName: 'B', geometry: { x: 100, y: 0, width: 100, height: 100 } };
	configs.assignMonitor(primary, a);
	configs.assignMonitor(secondary, b);
	setIconPosition(primary, 'file', 1, 2);
	setIconPosition(secondary, 'file', 2, 3);
	assert.deepEqual(configs.lookup('file'), { monitor: b, row: 2, col: 3 });
	configs.setIconPosition(primary, 'file', 4, 5, 123456789012345n);
	assert.equal(secondary.iconPositions.has('file'), false);
	assert.equal(primary.iconPositions.get('file').lastSeen, 123456789012345n);
	assert.deepEqual(configs.lookup('file'), { monitor: a, row: 4, col: 5 });
	configs.unassignMonitor(a);
	assert.equal(configs.lookup('file'), null);
	configs.removeIconFromAll('file');
	assert.equal(primary.iconPositions.has('file'), false);
	assert.equal(saves, 4);
});

test('position configs match monitor ID, then unique size, then exact geometry', () => {
	const configs = new XfdesktopIconPositionConfigs(() => {});
	const a = newPositionConfig(PositionLevel.Primary);
	const b = newPositionConfig(PositionLevel.Secondary);
	const first = { id: 'a', displayName: 'A', geometry: { x: 0, y: 0, width: 100, height: 100 } };
	const second = { id: 'b', displayName: 'B', geometry: { x: 100, y: 0, width: 100, height: 100 } };
	a.monitors.set(first.id, first);
	b.monitors.set(second.id, second);
	configs.load([a, b]);
	assert.deepEqual(configs.addMonitor({ ...first, geometry: second.geometry }, PositionLevel.Secondary), { config: a, candidates: [] });
	const exact = { ...second, id: 'changed' };
	assert.deepEqual(configs.addMonitor(exact, PositionLevel.Secondary), { config: b, candidates: [] });
	configs.load([a, b]);
	const ambiguous = { id: 'new', displayName: 'New', geometry: { x: 200, y: 0, width: 100, height: 100 } };
	assert.deepEqual(configs.addMonitor(ambiguous, PositionLevel.Primary), { config: null, candidates: [a, b] });
});

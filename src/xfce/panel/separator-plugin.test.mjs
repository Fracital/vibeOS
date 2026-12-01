import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SeparatorPlugin, SeparatorStyle } from './plugins/separator/separator.ts';

test('separator construct binds stored properties and rewrites the 4.8 wrap style', () => {
	const separator = new SeparatorPlugin();
	assert.deepEqual(separator.construct({ style: 4, expand: true, size: 12 }), [{ key: 'style', value: 1, type: 'u' }]);
	assert.equal(separator.style, SeparatorStyle.Separator);
	assert.equal(separator.expand, true);
	assert.equal(separator.size, 12);
	// an unset size is written as the default, as the shadowed notify::size does
	assert.deepEqual(new SeparatorPlugin().construct({ style: 'x', size: true }), [{ key: 'size', value: 8, type: 'u' }]);
	const fresh = new SeparatorPlugin();
	assert.deepEqual([fresh.getProperty('style'), fresh.getProperty('expand'), fresh.getProperty('size')], [1, false, 8]);
});

test('separator set_property queues a redraw for style and a resize for expand and size', () => {
	const calls = [];
	const separator = new SeparatorPlugin(() => calls.push('draw'), () => calls.push('resize'));
	separator.setProperty('style', SeparatorStyle.Dots);
	separator.setProperty('expand', true);
	separator.setProperty('size', 3);
	assert.deepEqual(calls, ['draw', 'resize', 'resize']);
	assert.deepEqual(separator.sizeChanged(30, true), { width: 1, height: 30 });
	separator.setProperty('expand', false);
	assert.deepEqual(separator.sizeChanged(30, false), { width: 30, height: 3 });
});

test('separator handle and dots follow the C integer arithmetic', () => {
	const separator = new SeparatorPlugin();
	separator.setStyle(SeparatorStyle.Handle);
	// x = (9 - 4) / 2 = 2 in int, y = (27 - 4) / 2 = 11
	assert.deepEqual(separator.draw(9, 27, true), [
		{ x: 2, y: 8.25, width: 4, height: 1.5 },
		{ x: 2, y: 12.25, width: 4, height: 1.5 },
		{ x: 2, y: 16.25, width: 4, height: 1.5 },
	]);
	separator.setStyle(SeparatorStyle.Dots);
	// dotcount = 28 / 7 = 4, y = (28 / 4 - 3) / 2 = 2, x = (9 - 3) / 2 = 3,
	// arc centre (3, 2 + i * 7 + 1) with radius 1
	assert.deepEqual(separator.draw(9, 28, true).map(m => [m.x, m.y, m.width, m.round]), [
		[2, 2, 2, true], [2, 9, 2, true], [2, 16, 2, true], [2, 23, 2, true],
	]);
	// vertical: dotcount = 6 / 7 clamps to 1, x = (6 - 3) / 2 = 1.5, y = (9 - 3) / 2 = 3
	assert.deepEqual(separator.draw(6, 9, false).map(m => [m.x, m.y]), [[1.5, 2]]);
});

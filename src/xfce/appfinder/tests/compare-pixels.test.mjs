import { test } from 'node:test';
import assert from 'node:assert/strict';
import { comparePixels, readScreenshot } from './compare-pixels.mjs';

const image = (width, height, data) => ({ width, height, data: Buffer.from(data) });

test('RGBA parity compares channels including alpha and reports exact bounds', () => {
	const a = image(2, 1, [10,20,30,255, 40,50,60,255]);
	const b = image(2, 1, [10,20,30,255, 40,50,60,254]);
	assert.equal(comparePixels(a, a).result.identical, true);
	const changed = comparePixels(a, b);
	assert.equal(changed.result.identical, false);
	assert.equal(changed.result.differentPixels, 1);
	assert.deepEqual(changed.result.mismatchBounds, {left:1,top:0,right:1,bottom:0});
	assert.deepEqual([...changed.diff.subarray(-6)], [0,0,0,255,0,0]);
});

test('dimensions may not be normalized; nonoverlap counts as different', () => {
	const a = image(1, 2, [0,0,0,255, 0,0,0,255]);
	const b = image(2, 1, [0,0,0,255, 0,0,0,255]);
	const changed = comparePixels(a, b);
	assert.equal(changed.result.sameDimensions, false);
	assert.equal(changed.result.differentPixels, 2);
	assert.equal(changed.result.nonoverlapPixels, 2);
	assert.equal(changed.result.identical, false);
	assert.throws(() => readScreenshot(Buffer.from('not a PNG')));
});

// Pixel-for-pixel comparison against the pinned, unmodified GTK decoder.
// Run with the upstream broadway.js path and the patched broadway.js path.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const [originalPath, patchedPath] = process.argv.slice(2);
assert.ok(originalPath && patchedPath, 'provide upstream and patched broadway.js');
const source = readFileSync(originalPath, 'utf8');
const patched = readFileSync(patchedPath, 'utf8');
const functions = text => text.slice(text.indexOf('function copyRect('), text.indexOf('function cmdPutBuffer('));
const original = {}, candidate = {};
runInNewContext(functions(source), original);
runInNewContext(functions(patched), candidate);

const context = {
	createImageData(width, height) {
		return { width, height, data: new Uint8ClampedArray(width * height * 4) };
	},
};
const clone = image => image && { width: image.width, height: image.height, data: image.data.slice() };
const op = (code, count) => [count & 255, count >> 8 & 255, code | count >> 16, 0];
const pixel = (r, g, b, a) => [b, g, r, a];
const ref = (block, x, y) => [...op(0x20, block), y & 255, y >> 8, x & 255, x >> 8];
const color = (len, r, g, b, a) => [...op(0x30, len), ...pixel(r, g, b, a)];
const delta = (len, r, g, b, a) => [...op(0x40, len), ...pixel(r, g, b, a)];
let seed = 0x2395f00d;
const random = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
let checks = 0;
function check(old, w, h, bytes, label) {
	const data = Uint8Array.from(bytes);
	const baseline = original.decodeBuffer(context, clone(old), w, h, data, false);
	const previous = clone(old);
	const input = clone(old);
	const result = candidate.decodeDamageBuffer(context, input, w, h, data);
	const sameSize = old != null && old.width === w && old.height === h;
	assert.deepEqual(result.imageData.data, baseline.data, label);
	if (sameSize) assert.equal(result.imageData, input, label + ': persistent buffer');
	if (sameSize) {
		const rect = result.damage;
		const [x, y, width, height] = rect ?? [0, 0, 0, 0];
		for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
			const at = (j * w + i) * 4;
			const changed = previous.data.subarray(at, at + 4).some((v, k) => v !== baseline.data[at + k]);
			if (changed) assert.ok(i >= x && i < x + width && j >= y && j < y + height, label + ': damage missed a pixel');
		}
	} else assert.deepEqual(Array.from(result.damage), [0, 0, w, h], label + ': full resize paint');
	checks++;
	return result;
}
const w = 67, h = 49, size = w * h;
const initial = context.createImageData(w, h);
for (let i = 0; i < initial.data.length; i++) initial.data[i] = random(256);
let old = check(null, w, h, color(size, 1, 2, 3, 255), 'initial color').imageData;
const sparse = check(old, w, h, [...op(0x10, 9 * w + 12), ...color(3, 90, 10, 70, 255), ...op(0x10, size - 9 * w - 15)], 'small damage');
assert.deepEqual(Array.from(sparse.damage), [12, 9, 3, 1]);
assert.equal(check(old, w, h, op(0x10, size), 'unchanged').damage, null);
check(initial, w, h, [...color(32, 255, 0, 0, 255), ...ref(0, 32, 0), ...op(0x10, size - 32)], 'old block read after overwrite');
check(initial, w, h, [...ref(2, 0, 0), ...ref(0, 32, 0), ...ref(3, 0, 32), ...op(0x10, size)], 'overlapping and clipped old block references');
check(initial, 52, 33, [...ref(2, 1, 0), ...op(0x10, 52 * 33)], 'resize and clipped references');
for (let iteration = 0; iteration < 120; iteration++) {
	let bytes = [];
	let dest = 0;
	while (dest < size) {
		if (random(8) === 0) bytes.push(...ref(random(6), random(w), random(h)));
		const len = Math.min(size - dest, 1 + random(40));
		switch (random(5)) {
			case 0: bytes.push(...op(0x10, len)); break;
			case 1: bytes.push(...color(len, random(256), random(256), random(256), random(256))); break;
			case 2: bytes.push(...delta(len, random(256), random(256), random(256), random(256))); break;
			case 3: for (let i = 0; i < len; i++) bytes.push(...pixel(random(256), random(256), random(256), 1 + random(255))); break;
			case 4: for (let i = 0; i < len; i++) bytes.push(0, 0, 0, 0); break;
		}
		dest += len;
	}
	old = check(old, w, h, bytes, 'mixed frame ' + iteration).imageData;
}
console.log('PASS ' + checks + ' frames match upstream RGBA exactly; all changed pixels covered, persistent buffers and no-op updates verified');

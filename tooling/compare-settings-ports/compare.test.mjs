import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare, equal } from './compare.mjs';

test('equal values produce no differences', () => {
	assert.deepEqual(compare({ a: 1, b: [1, 2], c: 'x' }, { a: 1, b: [1, 2], c: 'x' }), []);
	assert.ok(equal({ nested: { ok: true } }, { nested: { ok: true } }));
});

test('a scalar difference reports a dotted path', () => {
	const diffs = compare({ exit: { code: 0 } }, { exit: { code: 1 } });
	assert.deepEqual(diffs, [{ path: 'exit.code', reference: 0, candidate: 1 }]);
});

test('array index and length differences are reported', () => {
	const diffs = compare({ argv: ['xfwm4-settings'] }, { argv: ['xfwm4-settings', '--extra'] });
	assert.deepEqual(diffs, [{ path: 'argv[1]', reference: undefined, candidate: '--extra' }]);
});

test('a key present on one side only shows undefined on the other', () => {
	const diffs = compare({ a: 1 }, { a: 1, b: 2 });
	assert.deepEqual(diffs, [{ path: 'b', reference: undefined, candidate: 2 }]);
});

test('a type mismatch is one difference at that path', () => {
	const diffs = compare({ v: '1' }, { v: 1 });
	assert.deepEqual(diffs, [{ path: 'v', reference: '1', candidate: 1 }]);
});

test('null is distinguished from an object', () => {
	const diffs = compare({ child: null }, { child: { argv: [] } });
	assert.equal(diffs.length, 1);
	assert.equal(diffs[0].path, 'child');
});

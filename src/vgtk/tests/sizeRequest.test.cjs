const assert = require('node:assert/strict');
const { test } = require('node:test');
const { distributeNaturalAllocation } = require('../../../.parity/vgtk-tests/sizeRequest.js');
test('natural distribution saturates short requests then shares the rest', () => {
	const sizes = [{ minimum: 10, natural: 12 }, { minimum: 10, natural: 20 }, { minimum: 10, natural: 20 }];
	assert.equal(distributeNaturalAllocation(9, sizes), 0);
	assert.deepEqual(sizes.map(s => s.minimum), [12, 14, 13]);
	assert.equal(distributeNaturalAllocation(20, sizes), 7);
	assert.deepEqual(sizes.map(s => s.minimum), [12, 20, 20]);
});
test('stable tie order and no children', () => {
	const sizes = [{ minimum: 1, natural: 10 }, { minimum: 1, natural: 10 }];
	assert.equal(distributeNaturalAllocation(1, sizes), 0);
	assert.deepEqual(sizes.map(s => s.minimum), [2, 1]);
	assert.equal(distributeNaturalAllocation(3, []), 3);
});

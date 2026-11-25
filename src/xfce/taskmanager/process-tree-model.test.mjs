import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProcessTree } from './process-tree-model.ts';

test('tree promotes filtered orphans and reparents when their parent is found later', () => {
	const rows = [{ pid: 3, ppid: 2 }, { pid: 2, ppid: 1 }, { pid: 1, ppid: 0 }, { pid: 4, ppid: 1 }, { pid: 5, ppid: 8 }];
	const tree = createProcessTree(rows);
	assert.deepEqual(tree.map(n => n.row.pid), [1, 5]);
	assert.deepEqual(tree[0].children.map(n => n.row.pid), [2, 4]);
	assert.equal(tree[0].children[0].children[0].row.pid, 3);
	assert.deepEqual(createProcessTree([{ pid: 1, ppid: 2 }, { pid: 2, ppid: 1 }]).map(n => n.row.pid), [1]);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { GtkTreeStore, GtkListStore } = require('../../../.parity/vgtk-tests/widgets/treeStore.js');
test('stable iterators and current paths after insertion and deletion', () => {
	const model = new GtkTreeStore(['string']);
	const events = [];
	for (const name of ['row-inserted', 'row-deleted', 'row-changed']) model.connect(name, (_, path) => events.push([name, path]));
	const root = model.append(['root']);
	const child = model.append(['child'], root);
	const before = model.insert(0, ['before']);
	assert.deepEqual(model.getPath(child), [1, 0]);
	model.set(child, 0, 'updated');
	assert.equal(model.get(child, 0), 'updated');
	assert.equal(model.getIter([1, 0]), child);
	assert.equal(model.remove(before), true);
	assert.deepEqual(model.getPath(child), [0, 0]);
	assert.equal(model.remove(root), false);
	assert.throws(() => model.get(child, 0), /Invalid/);
	assert.deepEqual(events, [['row-inserted',[0]],['row-inserted',[0,0]],['row-inserted',[0]],['row-changed',[1,0]],['row-deleted',[0]],['row-deleted',[0]]]);
});
test('list store rejects children and clears roots', () => {
	const model = new GtkListStore();
	const root = model.append([1]);
	assert.throws(() => model.append([2], root), /children/);
	model.append([3]);
	model.clear();
	assert.deepEqual(model.getRows(), []);
});
test('reorder and move preserve iterator identity and emit current permutation',()=>{
	const model=new GtkListStore();
	const a=model.append(['a']),b=model.append(['b']),c=model.append(['c']);
	let changed;model.connect('rows-reordered',(_,path,parent,order)=>changed={path,parent,order});
	model.reorder([2,0,1]);
	assert.deepEqual(model.getRows(),[c,a,b]);assert.deepEqual(changed,{path:[],parent:null,order:[2,0,1]});
	model.moveBefore(b,c);assert.deepEqual(model.getRows(),[b,c,a]);
	model.moveAfter(a);assert.deepEqual(model.getRows(),[a,b,c]);
	assert.throws(()=>model.reorder([0,0,1]),/permutation/);
});

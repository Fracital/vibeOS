import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProcessTree, ProcessTreeModel, processModelColumns } from './process-tree-model.ts';

test('tree promotes filtered orphans and reparents when their parent is found later', () => {
	const rows = [{ pid: 3, ppid: 2 }, { pid: 2, ppid: 1 }, { pid: 1, ppid: 0 }, { pid: 4, ppid: 1 }, { pid: 5, ppid: 8 }];
	const tree = createProcessTree(rows.map(r=>({...r,id:r.pid})));
	assert.deepEqual(tree.map(n => n.row.pid), [1, 5]);
	assert.deepEqual(tree[0].children.map(n => n.row.pid), [2, 4]);
	assert.equal(tree[0].children[0].children[0].row.pid, 3);
	assert.deepEqual(createProcessTree([{ id:1,pid: 1, ppid: 2 }, { id:2,pid: 2, ppid: 1 }]).map(n => n.row.pid), [1]);
});

test('persistent model iterators, columns, paths, insertion, change, reparent, deletion, reorder and disposal',()=>{
    const events=[],m=new ProcessTreeModel(e=>events.push(e));
    const row=(id,ppid=0,command='p'+id)=>({id,pid:id,ppid,command});
    m.sync([row(3,2),row(2,1),row(1),row(4,1),row(5)]);
    assert.equal(m.flags,'iters-persist');
    assert.equal(m.nColumns,23);
    assert.equal(m.columnType(2),'uint');
    assert.equal(m.columnType(23),undefined);
    assert.equal(processModelColumns[0][0],'command');
    const a=m.getIter([0]), b=m.getIter([0,0]), c=m.getIter([0,0,0]), d=m.getIter([0,1]), e=m.getIter([1]);
    assert.equal(m.getValue(c,2),3);assert.equal(m.getValue(c,0),'p3');
    assert.deepEqual(m.getPath(c),[0,0,0]);assert.equal(m.getIter([]),undefined);
    assert.equal(m.getIter([0,2]),undefined);assert.equal(m.iterChildren(),a);
    assert.equal(m.iterChildren(a),b);assert.equal(m.iterNext(b),d);assert.equal(m.iterNext(d),undefined);
    assert.equal(m.iterNthChild(a,1),d);assert.equal(m.iterParent(c),b);
    assert.equal(m.iterParent(a),undefined);assert.equal(m.iterHasChild(b),true);
    assert.equal(m.iterHasChild(c),false);assert.equal(m.iterNChildren(a),2);
    assert.equal(m.iterNChildren(),2);
    assert.ok(events.some(x=>x.type==='row-inserted'&&x.node===c));
    assert.ok(events.some(x=>x.type==='row-has-child-toggled'&&x.node===b));
    events.length=0;m.rowChanged(c,row(3,2,'changed'));assert.equal(m.getIter([0,0,0]),c);
    assert.deepEqual(events.map(x=>x.type),['row-changed']);
    m.rowChanged(c,row(3,5));assert.equal(m.iterParent(c),e);assert.deepEqual(m.getPath(c),[1,0]);
    assert.ok(events.some(x=>x.type==='row-deleted'&&x.path.join('.')==='0.0.0'));
    m.rowDeleted(a);assert.throws(()=>m.getPath(a),/Invalid/);
    assert.equal(m.iterParent(b),undefined);assert.equal(m.iterParent(d),undefined);
    events.length=0;m.rowsReordered([3,2,1,0]);assert.deepEqual(m.model.map(r=>r.id),[5,4,2,3]);
    assert.deepEqual(m.roots.map(n=>n.row.id),[5,4,2]);assert.equal(m.getIter([0,0]),c);
    assert.ok(events.some(x=>x.type==='rows-reordered'&&x.path.length===0));
    events.length=0;m.sync(m.model);assert.deepEqual(events,[]);
    assert.throws(()=>m.rowsReordered([0,0,1,2]),/Invalid/);
    m.dispose();assert.equal(m.iterNChildren(),0);assert.throws(()=>m.getPath(c),/Invalid/);
});

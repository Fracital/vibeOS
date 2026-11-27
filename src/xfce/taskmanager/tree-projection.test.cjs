const {test}=require('node:test');
const assert=require('node:assert/strict');
const {GtkTreeStore}=require('../../../.parity/taskmanager-tests/vgtk/widgets/treeStore.js');
const {TreeProjection}=require('../../../.parity/taskmanager-tests/xfce/taskmanager/tree-projection.js');
test('projection updates actual GtkTreeStore incrementally, preserves iterators and updates paths',()=>{
 const store=new GtkTreeStore(['string']), p=new TreeProjection(store), leaf=id=>({id,children:[]}), values=id=>['row'+id];
 let deleted=0, inserted=0;store.connect('row-deleted',()=>deleted++);store.connect('row-inserted',()=>inserted++);
 assert.deepEqual(p.sync([{id:1,children:[leaf(2)]},leaf(3)],values).parentsGainingChildren,[1]);
 const a=p.iters.get(1).iter,b=p.iters.get(2).iter,c=p.iters.get(3).iter;
 inserted=deleted=0;
 p.sync([leaf(3),{id:1,children:[leaf(2)]}],id=>['updated'+id]);
 assert.equal(p.iters.get(1).iter,a);assert.equal(p.iters.get(2).iter,b);assert.equal(p.iters.get(3).iter,c);
 assert.equal(p.paths.get('1.0'),2);assert.equal(store.get(b,0),'updated2');
 assert.equal(inserted,0);assert.equal(deleted,0);
 p.sync([leaf(3),leaf(2)],values);
 assert.equal(p.iters.get(3).iter,c);assert.notEqual(p.iters.get(2).iter,b);
 assert.equal(p.iters.has(1),false);assert.equal(p.paths.get('1'),2);
 assert.equal(store.getRows().length,2);assert.ok(deleted>0&&inserted>0);
});

// GtkSourceView 4.8.4, testsuite/test-undo-manager.c.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {GtkSourceBuffer}=require('../../../../.parity/mousepad-tests/xfce/mousepad/gtksourceview/gtksourcebuffer.js');
const {GtkSourceUndoManagerDefault}=require('../../../../.parity/mousepad-tests/xfce/mousepad/gtksourceview/gtksourceundomanagerdefault.js');
function fixture(fn) {
	const b=new GtkSourceBuffer(),m=b.getUndoManager();
	try { fn(b,m); } finally { b.dispose(); }
}
function insert(b,t) { b.beginUserAction();b.insertAtCursor(t);b.endUserAction(); }
function del(b,at,forward=false) {
	b.placeCursor(b.getIterAtOffset(at+(forward?0:1)));
	b.beginUserAction();b.delete(b.getIterAtOffset(at),b.getIterAtOffset(at+1));b.endUserAction();
}
function firstLine(b) { b.beginUserAction();b.delete(b.getStartIter(),b.getIterAtLine(1));b.endUserAction(); }
function check(b,m,history) {
	while(m.canRedo())m.redo();
	for(let i=history.length-1;i>=0;i--) {
		assert.equal(b.getText(),history[i]);assert.equal(m.canUndo(),i>0);
		if(i>0)m.undo();
	}
	for(let i=0;i<history.length;i++) {
		assert.equal(b.getText(),history[i]);assert.equal(m.canRedo(),i<history.length-1);
		if(i<history.length-1)m.redo();
	}
}
test('upstream contents',()=>fixture((b,m)=>{
	const h=[''];for(const op of [()=>insert(b,'hello\n'),()=>insert(b,'world\n'),()=>firstLine(b),()=>firstLine(b)]) {
		op();h.push(b.getText());check(b,m,h);
	}
}));
test('upstream merge actions',()=>fixture((b,m)=>{
	const h=[''],push=()=>h.push(b.getText());
	insert(b,'a');push();del(b,0);push();check(b,m,h);
	insert(b,'b');insert(b,'c');push();check(b,m,h);
	del(b,1);del(b,0);push();check(b,m,h);
	insert(b,'def');push();del(b,2);push();del(b,0,true);del(b,0,true);push();check(b,m,h);
	insert(b,'g');insert(b,'h');push();insert(b,' ');insert(b,'i');push();check(b,m,h);
	del(b,3);del(b,2);push();del(b,1);del(b,0);push();check(b,m,h);
	insert(b,'jk l');push();del(b,0,true);del(b,0,true);push();del(b,0,true);del(b,0,true);push();check(b,m,h);
}));
test('upstream several user actions',()=>fixture((b,m)=>{
	const h=[''];
	for(const op of [()=>{insert(b,'hello\n');insert(b,'world\n');},()=>{b.insert(b.getStartIter(),'a');b.insert(b.getIterAtOffset(2),'b');},()=>{del(b,2);del(b,0);},()=>{firstLine(b);firstLine(b);},()=>{b.setText('ahbello\n');del(b,2);del(b,0);insert(b,'world\n');}]) {
		b.beginUserAction();op();b.endUserAction();h.push(b.getText());check(b,m,h);
	}
}));
test('upstream modified and redo branch',()=>fixture((b,m)=>{
	b.setModified(false);insert(b,'foo\n');assert.equal(b.getModified(),true);
	m.undo();assert.equal(b.getModified(),false);m.redo();assert.equal(b.getModified(),true);
	b.setModified(false);m.undo();assert.equal(b.getModified(),true);m.redo();assert.equal(b.getModified(),false);
	m.undo();insert(b,'bar\n');assert.equal(b.getModified(),true);assert.equal(m.canRedo(),false);
	m.undo();assert.equal(b.getModified(),true);
}));
test('upstream not undoable saved state',()=>fixture((b,m)=>{
	b.setModified(true);m.beginNotUndoableAction();insert(b,'a\n');b.setModified(false);m.endNotUndoableAction();
	insert(b,'b\n');m.undo();assert.equal(b.getModified(),false);
}));
test('upstream empty user actions',()=>fixture((b,m)=>{
	const empty=n=>{for(let i=0;i<n;i++){b.beginUserAction();b.endUserAction();}};
	empty(3);check(b,m,['']);insert(b,'foo\n');check(b,m,['','foo\n']);empty(1);check(b,m,['','foo\n']);
	insert(b,'bar\n');const h=['','foo\n','foo\nbar\n'];check(b,m,h);m.undo();empty(1);check(b,m,h);
}));
test('upstream selection restoring bug 672893',()=>fixture((b,m)=>{
	b.setText("What if it's just all green cheese.");
	b.selectRange(b.getStartIter(),b.getIterAtOffset(8));b.deleteSelection(true,true);
	assert.equal(b.getHasSelection(),false);m.undo();
	assert.deepEqual(b.getSelectionBounds().map(i=>i.getOffset()),[0,8]);
	b.placeCursor(b.getEndIter());m.redo();assert.equal(b.getHasSelection(),false);
	m.undo();assert.deepEqual(b.getSelectionBounds().map(i=>i.getOffset()),[0,8]);
}));
test('upstream mixed not undoable action cases',()=>fixture((b,m)=>{
	for(const [ops,h] of [
		[['B','N','n','a','b'],['','a\n']],
		[['B','N','b','n','a'],['','a\n']],
		[['N','B','a','b','n'],['a\n']],
		[['N','B','a','n','b','c'],['a\n','a\nb\n']],
		[['N','B','n','a','b'],['','a\n']],
		[['B','a','N','n','b','c'],['a\n','a\nb\n']],
		[['B','a','N','n','b','c'],['a\n','a\nb\n']],
	]) {
		b.setText('');
		for(const op of ops) ({B:()=>b.beginUserAction(),b:()=>b.endUserAction(),N:()=>m.beginNotUndoableAction(),n:()=>m.endNotUndoableAction(),a:()=>b.insertAtCursor('a\n'),c:()=>b.insertAtCursor('b\n')})[op]();
		check(b,m,h);
	}
}));
test('maximum history and nested not undoable actions',()=>fixture((b,m)=>{
	m.setMaxUndoLevels(2);insert(b,'one\n');insert(b,'two\n');insert(b,'three\n');
	m.undo();m.undo();assert.equal(b.getText(),'one\n');assert.equal(m.canUndo(),false);
	m.redo();m.setMaxUndoLevels(1);assert.equal(m.canRedo(),false);
	m.beginNotUndoableAction();m.beginNotUndoableAction();insert(b,'four\n');m.endNotUndoableAction();m.endNotUndoableAction();
	assert.equal(m.canUndo(),false);insert(b,'five\n');assert.equal(m.canUndo(),true);
	m.setMaxUndoLevels(0);insert(b,'six\n');assert.equal(m.canUndo(),false);
	m.setMaxUndoLevels(-1);insert(b,'seven\n');assert.equal(m.canUndo(),true);
}));

test('source buffer default manager wiring and notifications',()=>fixture((b,m)=>{
	const notifications=[];
	b.connect('notify::can-undo',()=>notifications.push(b.canUndo()));
	insert(b,'a');assert.equal(b.canUndo(),true);assert.equal(b.getProperty('can-undo'),true);
	b.undo();assert.equal(b.getText(),'');assert.equal(b.canRedo(),true);
	b.redo();assert.equal(b.getText(),'a');
	b.setMaxUndoLevels(0);assert.equal(b.isUndoRedoEnabled(),false);assert.equal(b.canUndo(),false);
	assert.ok(notifications.includes(true));assert.ok(notifications.includes(false));
	const external=new GtkSourceUndoManagerDefault(b);
	b.setUndoManager(external);assert.equal(b.getUndoManager(),external);
	b.setUndoManager(null);assert.notEqual(b.getUndoManager(),external);
	external.dispose();
}));

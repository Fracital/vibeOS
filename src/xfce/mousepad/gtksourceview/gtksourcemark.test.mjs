// GtkSourceView 4.8.4, testsuite/test-mark.c.
// SPDX-License-Identifier: LGPL-2.1-or-later
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const base='../../../../.parity/mousepad-tests/xfce/mousepad/gtksourceview/';
const {GtkSourceMark}=require(base+'gtksourcemark.js');
const {GtkSourceBuffer}=require(base+'gtksourcebuffer.js');
function fixture(fn){
	const b=new GtkSourceBuffer({text:'text'});
	try{fn(b);}finally{b.dispose();}
}
test('upstream mark/create',()=>{
	const mark=new GtkSourceMark('Mark 1','test');
	assert.equal(mark.getName(),'Mark 1');assert.equal(mark.getCategory(),'test');
	assert.equal(mark.getBuffer(),null);assert.equal(mark.next(),null);assert.equal(mark.prev(),null);
});
test('upstream mark/prev-next',()=>fixture(b=>{
	const a=b.createSourceMark(null,'cat1',b.getStartIter());
	const c=b.createSourceMark(null,'cat2',b.getIterAtOffset(1));
	const d=b.createSourceMark(null,'cat1',b.getIterAtOffset(2));
	assert.equal(a.next(),c);assert.equal(a.next('cat1'),d);assert.equal(c.next('cat2'),null);assert.equal(d.next(),null);
	assert.equal(c.prev(),a);assert.equal(d.prev('cat1'),a);assert.equal(c.prev('cat2'),null);assert.equal(a.prev(),null);
}));
test('upstream mark/forward-backward-iter',()=>fixture(b=>{
	b.createSourceMark(null,'cat1',b.getStartIter());b.createSourceMark(null,'cat2',b.getIterAtOffset(1));b.createSourceMark(null,'cat1',b.getIterAtOffset(2));
	for(const [forward,category,offset] of [[true,null,1],[true,'cat1',2],[false,null,2],[false,'cat2',1]]){
		const i=forward?b.getStartIter():b.getEndIter();
		assert.equal(forward?b.forwardIterToSourceMark(i,category):b.backwardIterToSourceMark(i,category),true);
		assert.equal(i.getOffset(),offset);
	}
}));
test('upstream mark/get-source-marks-at-iter',()=>fixture(b=>{
	const a=b.createSourceMark(null,'cat1',b.getStartIter()),c=b.createSourceMark(null,'cat2',b.getStartIter()),d=b.createSourceMark(null,'cat1',b.getStartIter());
	assert.deepEqual(new Set(b.getSourceMarksAtIter(b.getStartIter(),'cat1')),new Set([a,d]));
	assert.deepEqual(new Set(b.getSourceMarksAtIter(b.getStartIter())),new Set([a,c,d]));
}));
test('mark gravity, sorted movement, inclusive range and detach',()=>fixture(b=>{
	const a=b.createSourceMark('a','cat1',b.getIterAtOffset(1)),c=b.createSourceMark('c','cat1',b.getIterAtOffset(3));
	b.insert(b.getIterAtOffset(1),'X');assert.equal(b.getIterAtMark(a).getOffset(),1);assert.equal(b.getIterAtMark(c).getOffset(),4);
	b.moveMark(c,b.getStartIter());assert.equal(c.next(),a);assert.equal(a.prev(),c);
	assert.equal(b.getSourceMarksAtLine(0).length,2);
	b.removeSourceMarks(b.getIterAtOffset(1),b.getStartIter(),'cat1');
	assert.equal(b.hasSourceMarks(),false);assert.equal(a.getBuffer(),null);assert.equal(c.getBuffer(),null);
	b.addMark(a,b.getEndIter());assert.equal(a.getBuffer(),b);assert.equal(b.getMark('a'),a);
}));
test('shared mark ownership survives subclass and detaches on buffer disposal',()=>{
	const b=new GtkSourceBuffer({text:'abc'}),other=new GtkSourceBuffer();
	const mark=b.createSourceMark('retained','cat',b.getStartIter());
	assert.equal(mark.getBuffer(),b);
	assert.throws(()=>other.addMark(mark,other.getStartIter()),/already exists/);
	b.dispose();
	assert.equal(mark.getBuffer(),null);assert.equal(mark.getDeleted(),true);
	assert.equal(mark.next(),null);assert.equal(mark.prev(),null);
	other.addMark(mark,other.getStartIter());assert.equal(mark.getBuffer(),other);
	other.dispose();assert.equal(mark.getBuffer(),null);
});

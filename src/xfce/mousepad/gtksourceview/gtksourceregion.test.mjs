// GtkSourceView 4.8.4, testsuite/test-region.c.
// SPDX-License-Identifier: LGPL-2.1-or-later
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const base='../../../../.parity/mousepad-tests/';
const {GtkTextBuffer}=require(base+'vgtk/widgets/textBuffer.js');
const {GtkSourceRegion}=require(base+'xfce/mousepad/gtksourceview/gtksourceregion.js');
const add=(r,a,b)=>r.addSubregion(r.getBuffer().getIterAtOffset(a),r.getBuffer().getIterAtOffset(b));
const sub=(r,a,b)=>r.subtractSubregion(r.getBuffer().getIterAtOffset(a),r.getBuffer().getIterAtOffset(b));
const check=(r,expected)=>expected===null?assert.ok(!r||r.isEmpty()):assert.equal(r.toString(),'Subregions: '+expected);
const fixture=()=>new GtkTextBuffer({text:'This is a test of GtkSourceRegion'});
test('upstream region/weak-ref',()=>{
	const b=new GtkTextBuffer({text:'test_weak_ref'}),r=new GtkSourceRegion(b);
	r.addSubregion(...b.getBounds());assert.equal(r.isEmpty(),false);b.dispose();
	assert.equal(r.isEmpty(),true);assert.equal(r.getBounds(),null);assert.equal(r.getStartRegionIter().getSubregion(),null);r.dispose();
});
test('upstream region/add-subtract-subregion',()=>{
	const b=fixture(),r=new GtkSourceRegion(b);
	try{
		check(r,null);add(r,5,5);check(r,null);sub(r,5,5);check(r,null);
		for(const [op,a,z,expected] of [
			[add,5,10,'5-10'],[add,3,5,'3-10'],[add,10,12,'3-12'],[sub,1,15,null],
			[add,5,10,'5-10'],[add,15,20,'5-10 15-20'],[add,7,17,'5-20'],
			[sub,10,15,'5-10 15-20'],[sub,15,20,'5-10'],[sub,10,20,'5-10'],[sub,0,5,'5-10'],
			[add,15,20,'5-10 15-20'],[add,0,25,'0-25'],[sub,5,10,'0-5 10-25'],[sub,15,20,'0-5 10-15 20-25'],
			[sub,8,22,'0-5 22-25'],[add,10,15,'0-5 10-15 22-25'],[sub,3,17,'0-3 22-25'],
			[add,10,15,'0-3 10-15 22-25'],[sub,2,23,'0-2 23-25'],[add,10,15,'0-2 10-15 23-25'],
		]){op(r,a,z);check(r,expected);}
	}finally{b.dispose();r.dispose();}
});
test('upstream region/intersect-subregion',()=>{
	const b=fixture(),r=new GtkSourceRegion(b);
	try{
		add(r,0,2);add(r,10,15);add(r,23,25);check(r,'0-2 10-15 23-25');
		for(const [a,z,expected] of [[0,25,'0-2 10-15 23-25'],[10,15,'10-15'],[8,17,'10-15'],[1,24,'1-2 10-15 23-24'],[3,7,null]]){
			const part=r.intersectSubregion(b.getIterAtOffset(a),b.getIterAtOffset(z));check(part,expected);part?.dispose();
		}
	}finally{b.dispose();r.dispose();}
});
test('upstream region/add-subtract-intersect-region',()=>{
	const b=fixture(),r=new GtkSourceRegion(b),toAdd=new GtkSourceRegion(b),toSub=new GtkSourceRegion(b);
	try{
		add(toAdd,0,5);add(toAdd,10,15);r.addRegion(toAdd);check(r,'0-5 10-15');
		add(toSub,2,3);add(toSub,10,15);r.subtractRegion(toSub);check(r,'0-2 3-5');
		add(r,20,25);check(r,'0-2 3-5 20-25');check(toAdd,'0-5 10-15');
		const both=r.intersectRegion(toAdd);check(both,'0-2 3-5');both.dispose();
	}finally{b.dispose();r.dispose();toAdd.dispose();toSub.dispose();}
});
test('mark gravity through edits, ordered bounds and stale region iterator',()=>{
	const b=fixture(),r=new GtkSourceRegion(b);
	try{
		add(r,10,5);const i=r.getStartRegionIter();
		b.insert(b.getIterAtOffset(5),'X');b.insert(b.getIterAtOffset(11),'Y');
		check(r,'5-12');assert.deepEqual(i.getSubregion().map(x=>x.getOffset()),[5,12]);
		sub(r,7,9);assert.equal(i.getSubregion(),null);check(r,'5-7 9-12');
		assert.deepEqual(r.getBounds().map(x=>x.getOffset()),[5,12]);
		b.delete(b.getIterAtOffset(5),b.getIterAtOffset(12));assert.equal(r.isEmpty(),true);
	}finally{r.dispose();b.dispose();}
});

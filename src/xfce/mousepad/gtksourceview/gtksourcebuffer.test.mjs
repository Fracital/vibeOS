// GtkSourceView 4.8.4, testsuite/test-buffer.c.
// Copyright (C) 2010 Krzesimir Nowak; 2012-2015 Sebastien Wilmet;
// Copyright (C) 2013, 2015 Paolo Borelli
// SPDX-License-Identifier: LGPL-2.1-or-later
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {GtkSourceBuffer,SortFlags}=require('../../../../.parity/mousepad-tests/xfce/mousepad/gtksourceview/gtksourcebuffer.js');

const checkCase=(mode,text,expected)=>test('changeCase '+JSON.stringify([mode,text]),()=>{
	const b=new GtkSourceBuffer({text});
	try {
		b.changeCase(mode,...b.getBounds());
		assert.equal(b.getText().normalize('NFD'),expected.normalize('NFD'));
	} finally { b.dispose(); }
});
const checkJoin=(text,expected,start,end)=>test('joinLines '+JSON.stringify([text,start,end]),()=>{
	const b=new GtkSourceBuffer({text});
	try {
		b.joinLines(b.getIterAtOffset(start),b.getIterAtOffset(end));
		assert.equal(b.getText(),expected);
	} finally { b.dispose(); }
});
const checkSort=(text,expected,start,end,flags,column)=>test('sortLines '+JSON.stringify([text,start,end,flags,column]),()=>{
	const b=new GtkSourceBuffer({text});
	try {
		b.sortLines(b.getIterAtOffset(start),b.getIterAtOffset(end),flags,column);
		assert.equal(b.getText(),expected);
	} finally { b.dispose(); }
});
const checkBracket=(text,offset,bracket,match,state,classes=[])=>test('findBracketMatch '+JSON.stringify([text,offset]),()=>{
	const b=new GtkSourceBuffer({text});
	try {
		// Explicit test tags isolate matching from the not-yet-ported C language engine.
		for (const [name,ranges] of classes) {
			const tag=b.createTag('gtksourceview:context-classes:'+name);
			for (const [start,end] of ranges) b.applyTag(tag,b.getIterAtOffset(start),b.getIterAtOffset(end));
		}
		const result=b.findBracketMatch(b.getIterAtOffset(offset));
		assert.equal(result.state,state);
		assert.equal(result.bracket?.getOffset()??-1,bracket);
		assert.equal(result.match?.getOffset()??-1,match);
	} finally { b.dispose(); }
});
checkCase("lower","some TEXT","some text");
checkCase("upper","some TEXT","SOME TEXT");
checkCase("toggle","some TEXT","SOME text");
checkCase("title","some TEXT","Some Text");
checkCase("lower","T\u0308OME","\u1e97ome");
checkCase("upper","\u1e97ome","T\u0308OME");
checkCase("toggle","\u1e97ome","T\u0308OME");
checkCase("toggle","T\u0308OME","\u1e97ome");
checkCase("title","\u1e97ome","T\u0308ome");
checkCase("lower","\u01f1adz\u00edki","\u01f3adz\u00edki");
checkCase("lower","\u01f2adz\u00edki","\u01f3adz\u00edki");
checkCase("lower","\u01f3adz\u00edki","\u01f3adz\u00edki");
checkCase("upper","\u01f3adz\u00edki","\u01f1ADZ\u00cdKI");
checkCase("upper","\u01f2adz\u00edki","\u01f1ADZ\u00cdKI");
checkCase("toggle","\u01f3adz\u00edki","\u01f1ADZ\u00cdKI");
checkCase("title","\u01f3adz\u00edki","\u01f2adz\u00edki");
checkCase("title","\u01f1ADZ\u00cdKI","\u01f2adz\u00edki");
checkCase("title","\u01f2ADZ\u00cdKI","\u01f2adz\u00edki");
checkJoin("some text","some text",0,-1);
checkJoin("some\ntext","some text",0,-1);
checkJoin("some\t  \n\t  text","some text",0,-1);
checkJoin("some\n\n\ntext","some text",0,-1);
checkJoin("some\ntext","some\ntext",0,1);
checkJoin("some\ntext","some\ntext",6,-1);
checkJoin("some\ntext\nmore","some text\nmore",0,6);
checkJoin("some\ntext\nmore","some\ntext more",6,-1);
checkJoin("some\n   text\nmore","some text\nmore",0,5);
checkJoin("some\ntext\n\n\nmore","some text\n\nmore",0,10);
checkSort("aaa\nbbb\n","aaa\nbbb\n",0,-1,0,0);
checkSort("bbb\naaa\n","aaa\nbbb\n",0,-1,0,0);
checkSort("bbb\naaa\n","aaa\nbbb\n",1,-1,0,0);
checkSort("bbb\naaa\n","aaa\nbbb\n",0,5,0,0);
checkSort("ccc\nbbb\naaa\n","bbb\nccc\naaa\n",0,7,0,0);
checkSort("ccc\nbbb\naaa\n","bbb\nccc\naaa\n",0,8,0,0);
checkSort("ccc\nbbb\naaa\n","aaa\nbbb\nccc\n",0,9,0,0);
checkSort("aaa\nbbb\n","bbb\naaa\n",0,-1,SortFlags.REVERSE_ORDER,0);
checkSort("aaa\nbbb\naaa\n","aaa\nbbb\n",0,-1,SortFlags.REMOVE_DUPLICATES,0);
checkSort("bbb\naaa\nCCC\n","CCC\naaa\nbbb\n",0,-1,SortFlags.CASE_SENSITIVE,0);
checkSort("aaabbb\nbbbaaa\n","bbbaaa\naaabbb\n",0,-1,0,3);
checkSort("abcdefghijk\n","abcdefghijk\n",2,6,0,0);
checkBracket("(ab)",0,0,3,"found",[]);
checkBracket("(ab)",1,0,3,"found",[]);
checkBracket("(ab)",2,-1,-1,"none",[]);
checkBracket("(ab)",3,3,0,"found",[]);
checkBracket("(ab)",4,3,0,"found",[]);
checkBracket("(ab))",0,0,3,"found",[]);
checkBracket("(ab))",1,0,3,"found",[]);
checkBracket("(ab))",2,-1,-1,"none",[]);
checkBracket("(ab))",3,3,0,"found",[]);
checkBracket("(ab))",4,3,0,"found",[]);
checkBracket("(ab))",5,-1,-1,"not-found",[]);
checkBracket("((ab)",0,-1,-1,"not-found",[]);
checkBracket("((ab)",1,1,4,"found",[]);
checkBracket("((ab)",2,1,4,"found",[]);
checkBracket("((ab)",3,-1,-1,"none",[]);
checkBracket("((ab)",4,4,1,"found",[]);
checkBracket("((ab)",5,4,1,"found",[]);
checkBracket("(\"(ab))\")",0,0,8,"found",[["string", [[1, 8]]]]);
checkBracket("(\"(ab))\")",1,0,8,"found",[["string", [[1, 8]]]]);
checkBracket("(\"(ab))\")",2,2,5,"found",[["string", [[1, 8]]]]);
checkBracket("(\"(ab))\")",3,2,5,"found",[["string", [[1, 8]]]]);
checkBracket("(\"(ab))\")",4,-1,-1,"none",[["string", [[1, 8]]]]);
checkBracket("(\"(ab))\")",5,5,2,"found",[["string", [[1, 8]]]]);
checkBracket("(\"(ab))\")",6,5,2,"found",[["string", [[1, 8]]]]);
checkBracket("(\"(ab))\")",7,-1,-1,"not-found",[["string", [[1, 8]]]]);
checkBracket("(\"(ab))\")",8,8,0,"found",[["string", [[1, 8]]]]);
checkBracket("(\"(ab))\")",9,8,0,"found",[["string", [[1, 8]]]]);
checkBracket("((\"(ab))\")",0,-1,-1,"not-found",[["string", [[2, 9]]]]);
checkBracket("\"(\"a\")\"",0,-1,-1,"none",[["string", [[0, 3], [4, 7]]]]);
checkBracket("\"(\"a\")\"",1,-1,-1,"not-found",[["string", [[0, 3], [4, 7]]]]);
checkBracket("\"(\"a\")\"",2,-1,-1,"not-found",[["string", [[0, 3], [4, 7]]]]);
checkBracket("\"(\"a\")\"",3,-1,-1,"none",[["string", [[0, 3], [4, 7]]]]);
checkBracket("\"(\"a\")\"",4,-1,-1,"none",[["string", [[0, 3], [4, 7]]]]);
checkBracket("\"(\"a\")\"",5,-1,-1,"not-found",[["string", [[0, 3], [4, 7]]]]);
checkBracket("\"(\"a\")\"",6,-1,-1,"not-found",[["string", [[0, 3], [4, 7]]]]);
checkBracket("\"(\"a\")\"",7,-1,-1,"none",[["string", [[0, 3], [4, 7]]]]);
checkBracket("/*(*/ /*)*/",2,-1,-1,"not-found",[["comment", [[0, 5], [6, 11]]]]);
checkBracket("/*(*/ /*)*/",8,-1,-1,"not-found",[["comment", [[0, 5], [6, 11]]]]);
checkBracket("\"(\"/*a*/\")\"",1,-1,-1,"not-found",[["string", [[0, 3], [8, 11]]], ["comment", [[3, 8]]]]);
checkBracket("\"(\"/*a*/\")\"",9,-1,-1,"not-found",[["string", [[0, 3], [8, 11]]], ["comment", [[3, 8]]]]);
checkBracket("/*(*/\"a\"/*)*/",2,-1,-1,"not-found",[["string", [[5, 8]]], ["comment", [[0, 5], [8, 13]]]]);
checkBracket("/*(*/\"a\"/*)*/",10,-1,-1,"not-found",[["string", [[5, 8]]], ["comment", [[0, 5], [8, 13]]]]);
checkBracket("'(' ')'",1,-1,-1,"not-found",[["string", [[0, 3], [4, 7]]]]);
checkBracket("'(' ')'",5,-1,-1,"not-found",[["string", [[0, 3], [4, 7]]]]);

test('source context class transitions and selection mark gravity',()=>{
	const b=new GtkSourceBuffer({text:'abcdef'});
	try {
		const tag=b.createTag('gtksourceview:context-classes:comment');
		b.applyTag(tag,b.getIterAtOffset(2),b.getIterAtOffset(4));
		const i=b.getStartIter();
		assert.equal(b.iterForwardToContextClassToggle(i,'comment'),true);
		assert.equal(i.getOffset(),2);
		assert.deepEqual(b.getContextClassesAtIter(i),['comment']);
		assert.equal(b.iterForwardToContextClassToggle(i,'comment'),true);
		assert.equal(i.getOffset(),4);
		assert.equal(b.iterBackwardToContextClassToggle(i,'comment'),true);
		assert.equal(i.getOffset(),2);
		b.selectRange(b.getIterAtOffset(4),b.getIterAtOffset(2));
		b.saveAndClearSelection();
		assert.equal(b.getHasSelection(),false);
		b.insert(b.getStartIter(),'X');
		b.restoreSelection();
		assert.deepEqual(b.getSelectionBounds().map(i=>i.getOffset()),[3,5]);
		assert.equal(b.getIterAtMark(b.getInsert()).getOffset(),5);
	} finally { b.dispose(); }
});
test('bracket highlights are actual tags, disable removes them',()=>{
	const b=new GtkSourceBuffer({text:'(ab)'});
	try {
		b.placeCursor(b.getStartIter());
		const observed=[];
		b.connect('bracket-matched',(_b,i,state)=>observed.push([i?.getOffset(),state]));
		b.updateBracketHighlighting();
		assert.deepEqual(observed,[[3,'found']]);
		const tag=b.peekBracketMatchTag();
		assert.ok(tag);
		assert.ok(b.getStartIter().getTags().includes(tag));
		assert.ok(b.getIterAtOffset(3).getTags().includes(tag));
		b.setHighlightMatchingBrackets(false);
		assert.equal(b.peekBracketMatchTag(),null);
		assert.deepEqual(b.getStartIter().getTags(),[]);
	} finally { b.dispose(); }
});

// GtkSourceView 4.8.4, testsuite/test-search-context.c.
// Copyright (C) 2013-2016 Sebastien Wilmet
// SPDX-License-Identifier: LGPL-2.1-or-later
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {GtkSourceBuffer}=require('../../../../.parity/mousepad-tests/xfce/mousepad/gtksourceview/gtksourcebuffer.js');
const {GtkSourceSearchSettings}=require('../../../../.parity/mousepad-tests/xfce/mousepad/gtksourceview/gtksourcesearchsettings.js');
const {GtkSourceSearchContext}=require('../../../../.parity/mousepad-tests/xfce/mousepad/gtksourceview/gtksourcesearchcontext.js');
const tuple=r=>[r.matchStart?.getOffset()??0,r.matchEnd?.getOffset()??0,r.found,r.hasWrappedAround];
const flush=(b,c)=>c.updateHighlight(...b.getBounds(),true);
const fixture=(text,properties={})=>{
	const b=new GtkSourceBuffer({text});
	const s=new GtkSourceSearchSettings(properties);
	const c=new GtkSourceSearchContext(b,s);
	return {b,s,c,close(){c.dispose();b.dispose();s.dispose();}};
};

test('search settings normalize empty text and notify only on changes',()=>{
	const s=new GtkSourceSearchSettings();
	const events=[];
	s.connect('notify',(_s,name)=>events.push(name));
	s.setSearchText('');
	s.setSearchText('abc');
	s.setSearchText('abc');
	s.setCaseSensitive(true);
	s.setAtWordBoundaries(true);
	s.setWrapAround(true);
	s.setRegexEnabled(true);
	s.setSearchText(null);
	assert.deepEqual(events,['search-text','case-sensitive','at-word-boundaries','wrap-around','regex-enabled','search-text']);
	assert.equal(s.getSearchText(),null);
});
test('upstream occurrences-count/simple',()=>{
	const {b,s,c,close}=fixture('Some foo\nSome bar\n');
	try {
		for (const [text,count] of [[null,0],['world',0],['Some',2],['foo',1],['world',0]]) {
			s.setSearchText(text);
			flush(b,c);
			assert.equal(c.getOccurrencesCount(),count);
		}
	} finally { close(); }
});
test('upstream at-word-boundaries, edits, underscores',()=>{
	const {b,s,c,close}=fixture('AtWordBoundaries AtWord',{'search-text':'AtWord','at-word-boundaries':true});
	try {
		flush(b,c); assert.equal(c.getOccurrencesCount(),1);
		b.insert(b.getIterAtOffset(16),' AtWord');
		flush(b,c); assert.equal(c.getOccurrencesCount(),2);
		b.insert(b.getIterAtOffset(23),'d');
		flush(b,c); assert.equal(c.getOccurrencesCount(),1);
		s.setAtWordBoundaries(false);
		flush(b,c); assert.equal(c.getOccurrencesCount(),3);
		b.setText('_hello_world_ _hello_');s.setSearchText('_hello_');s.setAtWordBoundaries(true);
		flush(b,c);assert.equal(c.getOccurrencesCount(),1);
		s.setAtWordBoundaries(false);flush(b,c);assert.equal(c.getOccurrencesCount(),2);
	} finally { close(); }
});
const forwardWrap=[[0,2,true,false],[2,4,true,false],[2,4,true,false],[0,2,true,true],[0,2,true,true]];
const forwardNormal=[[0,2,true,false],[2,4,true,false],[2,4,true,false],[0,0,false,false],[0,0,false,false]];
const backwardWrap=[[2,4,true,true],[2,4,true,true],[0,2,true,false],[0,2,true,false],[2,4,true,false]];
const backwardNormal=[[0,0,false,false],[0,0,false,false],[0,2,true,false],[0,2,true,false],[2,4,true,false]];
for (const [forward,wrap,expected] of [[true,true,forwardWrap],[true,false,forwardNormal],[false,true,backwardWrap],[false,false,backwardNormal]]) {
	for (const regex of [false,true]) {
		test('upstream navigation '+JSON.stringify([forward,wrap,regex]),async()=>{
			const {b,c,close}=fixture('aaaa',{'search-text':'aa','wrap-around':wrap,'regex-enabled':regex});
			try {
				for (let i=0;i<expected.length;i++) {
					const iter=b.getIterAtOffset(i);
					assert.deepEqual(tuple(forward?c.forward(iter):c.backward(iter)),expected[i]);
					assert.deepEqual(tuple(await (forward?c.forwardAsync(iter):c.backwardAsync(iter))),expected[i]);
				}
			} finally { close(); }
		});
	}
}
test('upstream occurrence position and replace non-overlap',()=>{
	const {b,c,close}=fixture('aaaa',{'search-text':'aa'});
	try {
		flush(b,c);
		assert.equal(c.getOccurrencePosition(b.getStartIter(),b.getIterAtOffset(2)),1);
		assert.equal(c.getOccurrencePosition(b.getIterAtOffset(1),b.getIterAtOffset(3)),0);
		assert.equal(c.getOccurrencePosition(b.getIterAtOffset(2),b.getEndIter()),2);
		assert.equal(c.replace(b.getIterAtOffset(1),b.getIterAtOffset(3),'bbb'),false);
		const start=b.getIterAtOffset(2),end=b.getEndIter();
		assert.equal(c.replace(start,end,'bbb'),true);
		assert.deepEqual([start.getOffset(),end.getOffset(),b.getText()],[2,5,'aabbb']);
		b.setText('aaaa');
		assert.equal(c.replaceAll('bb',2),2);
		assert.equal(b.getText(),'bbbb');
	} finally { close(); }
});
test('upstream regex basics, capture replacement, partial match fixture',()=>{
	const {b,s,c,close}=fixture('hello\nworld\n',{'regex-enabled':true,'search-text':'\\w+'});
	try {
		flush(b,c);assert.equal(c.getOccurrencesCount(),2);
		s.setSearchText('(.*\n)*');flush(b,c);assert.equal(c.getOccurrencesCount(),1);
		b.setText('aa#bb');s.setSearchText('(\\w+)#(\\w+)');
		const start=b.getStartIter(),end=b.getEndIter();
		assert.equal(c.replace(start,end,'\\2#\\1'),true);
		assert.equal(b.getText(),'bb#aa');
		assert.equal(start.isStart(),true);assert.equal(end.isEnd(),true);
		b.setText('aa#bb cc#dd');assert.equal(c.replaceAll('\\2#\\1'),2);
		assert.equal(b.getText(),'bb#aa dd#cc');
	} finally { close(); }
});
test('upstream regex word boundaries, multibyte replacement',()=>{
	const {b,s,c,close}=fixture('1234\n12345\n1234',{'regex-enabled':true,'at-word-boundaries':true,'search-text':'\\d{4}'});
	try {
		assert.deepEqual(tuple(c.forward(b.getStartIter())),[0,4,true,false]);
		assert.deepEqual(tuple(c.forward(b.getIterAtOffset(4))),[11,15,true,false]);
		for (const prefix of ['&','\u2013']) {
			b.setText(prefix+'aa');s.setSearchText('aa');
			const start=b.getIterAtOffset(1),end=b.getEndIter();
			assert.equal(c.replace(start,end,'bbb'),true);
			assert.equal(b.getText(),prefix+'bbb');
			assert.equal(start.getOffset(),1);assert.equal(end.isEnd(),true);
		}
	} finally { close(); }
});
for (const [pattern,start,end,replaced,replacedAll] of [
	['(?<=1)23',7,9,'12\n23\n1R\n23\n12','12\n23\n1R 1R\n23\n12'],
	['12(?=3)',6,8,'12\n23\nR3\n23\n12','12\n23\nR3 R3\n23\n12'],
]) {
	test('upstream regex lookaround '+pattern,()=>{
		const {b,c,close}=fixture('12\n23\n123\n23\n12',{'regex-enabled':true,'search-text':pattern});
		try {
			flush(b,c);assert.equal(c.getOccurrencesCount(),1);
			const result=c.forward(b.getStartIter());
			assert.deepEqual(tuple(result),[start,end,true,false]);
			assert.deepEqual(tuple(c.backward(b.getEndIter())),[start,end,true,false]);
			assert.equal(c.getOccurrencePosition(result.matchStart,result.matchEnd),1);
			assert.equal(c.replace(result.matchStart,result.matchEnd,'R'),true);
			assert.equal(b.getText(),replaced);
			b.setText('12\n23\n123 123\n23\n12');
			assert.equal(c.replaceAll('R'),2);assert.equal(b.getText(),replacedAll);
		} finally { close(); }
	});
}
test('pending scan count, cancellation, dispose with pending work',async()=>{
	const {b,s,c,close}=fixture('a '.repeat(300),{'search-text':'a'});
	try {
		assert.equal(c.getOccurrencesCount(),-1);
		const abort=new AbortController();
		const cancelled=c.forwardAsync(b.getStartIter(),abort.signal);
		abort.abort();
		await assert.rejects(cancelled,{name:'AbortError'});
		const stale=c.forwardAsync(b.getStartIter());
		s.setSearchText('b');
		await assert.rejects(stale,{name:'AbortError'});
		const pending=c.forwardAsync(b.getStartIter());
		b.dispose();
		await assert.rejects(pending,{name:'AbortError'});
		assert.equal(c.getBuffer(),null);
	} finally { c.dispose();s.dispose(); }
});
test('search highlight tags and invalid regex error',()=>{
	const {b,s,c,close}=fixture('a a',{'search-text':'a'});
	try {
		c.setMatchStyle({background:'#ff0000'});
		flush(b,c);
		assert.equal(b.getStartIter().getTags()[0].getProperty('background'),'#ff0000');
		c.setHighlight(false);
		assert.equal(b.getStartIter().getTags()[0].getProperty('background'),undefined);
		assert.equal(c.getOccurrencesCount(),2);
		s.setRegexEnabled(true);s.setSearchText('[');
		assert.ok(c.getRegexError());assert.equal(c.getOccurrencesCount(),0);
	} finally { close(); }
});

test('mark-backed visible priority and incremental literal edits retain unrelated tags',()=>{
	const {b,c,close}=fixture(Array.from({length:320},(_,i)=>'hit '+i+'\n').join(''),{'search-text':'hit'});
	try{
		assert.equal(c.getOccurrencesCount(),-1);
		const target=b.getIterAtLine(250),unscanned=b.getIterAtLine(0);
		c.updateHighlight(target,b.getIterAtLineOffset(250,3),true);
		assert.equal(target.getTags().length,1);
		assert.equal(unscanned.getTags().length,0);
		assert.equal(c.getOccurrencesCount(),-1);
		flush(b,c);
		assert.equal(c.getOccurrencesCount(),320);
		const tag=target.getTags()[0],removed=[];
		b.connect('remove-tag',(_b,t,a,z)=>{if(t===tag)removed.push([a.getOffset(),z.getOffset()]);});
		const where=b.getIterAtLine(150);
		b.insert(where,'hit ');
		assert.equal(b.getIterAtLine(250).getTags()[0],tag);
		assert.equal(b.getStartIter().getTags()[0],tag);
		assert.equal(c.getOccurrencesCount(),-1);
		flush(b,c);
		assert.equal(c.getOccurrencesCount(),321);
		assert.ok(removed.length>0);
		assert.ok(removed.every(([a,z])=>a>0&&z<b.getCharCount()));
		assert.equal(c.getOccurrencePosition(b.getIterAtLine(250),b.getIterAtLineOffset(250,3)),252);
	}finally{close();}
});
test('dirty regions merge and track insertions/deletions spanning line boundaries',()=>{
	const {b,c,close}=fixture('aa\naa\naaaa\naa\n',{'search-text':'aa'});
	try{
		flush(b,c);assert.equal(c.getOccurrencesCount(),5);
		b.delete(b.getIterAtOffset(2),b.getIterAtOffset(3));
		b.insert(b.getIterAtOffset(4),'a\n');
		b.delete(b.getIterAtOffset(0),b.getIterAtOffset(1));
		flush(b,c);
		const fresh=fixture(b.getText(),{'search-text':'aa'});
		try{
			flush(fresh.b,fresh.c);
			assert.equal(c.getOccurrencesCount(),fresh.c.getOccurrencesCount());
			for(let i=0;i<=b.getCharCount();i++)assert.deepEqual(tuple(c.forward(b.getIterAtOffset(i))),tuple(fresh.c.forward(fresh.b.getIterAtOffset(i))));
		}finally{fresh.close();}
		b.setText('');assert.equal(c.getOccurrencesCount(),0);
	}finally{close();}
});
test('invisible and multiline matching fall back to ordered full-subject search',()=>{
	const {b,s,c,close}=fixture('a\na',{'search-text':'aa'});
	try{
		flush(b,c);assert.equal(c.getOccurrencesCount(),0);
		const hidden=b.createTag('hidden',{invisible:true});
		b.applyTag(hidden,b.getIterAtOffset(1),b.getIterAtOffset(2));
		flush(b,c);assert.equal(c.getOccurrencesCount(),1);
		assert.deepEqual(tuple(c.forward(b.getStartIter())),[0,3,true,false]);
		b.removeTag(hidden,...b.getBounds());
		s.setSearchText('a\na');flush(b,c);assert.equal(c.getOccurrencesCount(),1);
	}finally{close();}
});

import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const {parseMarkup,styledDescription}=await import(pathToFileURL(resolve(process.argv[2],'pango/markup.js')).href);
const p=parseMarkup('<b>é<i>&amp;中</i></b>&#x1f642;');
assert.equal(p.text,'é&中🙂');
assert.deepEqual(p.attributes.map(a=>[a.start,a.end]),[[0,2],[2,6],[6,10]]);
const base={families:['Sans'],size:10,absolute:false,weight:400,style:'normal',stretch:'normal',unsupported:[]};
assert.deepEqual(p.attributes.map(a=>{const d=styledDescription(base,a.style);return [d.weight,d.style,d.size];}),[[700,'normal',10],[700,'italic',10],[400,'normal',10]]);
// pango-markup.c size levels: an outer scale applies to an inner absolute
// size, and a relative level below a font description scales its size as
// points (absolute pixel sizes become point sizes).
const sized=(m,i)=>{const a=parseMarkup(m).attributes[i];const d=styledDescription(base,a.style);return [d.size,d.absolute,d.families];};
assert.deepEqual(sized('<big>a <span size="8pt">b</span></big>',1),[Math.trunc(1.2*8192)/1024,false,['Sans']]);
assert.deepEqual(sized('<span font="20px">a <big>b</big></span>',1),[Math.trunc(1.2*20480)/1024,false,['Sans']]);
assert.deepEqual(sized('<span font="Bold">a</span>',0),[10,false,['Sans']]);
assert.deepEqual(sized('<span weight="bold" font="Serif 9">a</span>',0),[9,false,['Serif']]);
for(const s of ['<span>','<b></i>','&broken;','<span weight="bold" weight="light"/>','<unknown/>','<!DOCTYPE a>'])assert.throws(()=>parseMarkup(s));
console.log('UTF-8 byte ranges, scoped attributes, entities and invalid input exact');

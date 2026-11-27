import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const {parseMarkup}=await import(pathToFileURL(resolve(process.argv[2],'pango/markup.js')).href);
const p=parseMarkup('<b>é<i>&amp;中</i></b>&#x1f642;');
assert.equal(p.text,'é&中🙂');
assert.deepEqual(p.attributes,[{start:0,end:2,style:{weight:700}},{start:2,end:6,style:{weight:700,style:'italic'}},{start:6,end:10,style:{}}]);
for(const s of ['<span>','<b></i>','&broken;','<span weight="bold" weight="light"/>','<unknown/>','<!DOCTYPE a>'])assert.throws(()=>parseMarkup(s));
console.log('UTF-8 byte ranges, scoped attributes, entities and invalid input exact');

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { Tabstops } from '../../../../.parity/ring-oracle/js/tabstops.js';
import { ECMA, Private } from '../../../../.parity/ring-oracle/js/modes.js';
import { unicharWidth } from '../../../../.parity/ring-oracle/js/unicode-width.js';

test('width table over all Unicode codepoints, mode state and tab stops vs upstream wasm',()=>{
	const tabs=new Tabstops(),ecma=new ECMA(),dec=new Private();
	const ops=[],actual=[];
	function run(op,...args){
		const [p,a,b,c]=args;
		let prefix='';
		switch(op){
			case 'w': {
				let hash=2166136261;
				for(let cp=0;cp<=0x10ffff;cp++)hash=Math.imul(hash^unicharWidth(cp,p),16777619)>>>0;
				prefix=String(hash);break;
			}
			case 'z':tabs.resize(p,Boolean(a),b);break;
			case 's':tabs.set(p);break;
			case 'u':tabs.unset(p);break;
			case 'r':tabs.reset(p);break;
			case 'c':tabs.clear();break;
			case 'n':prefix=String(tabs.getNext(p,a,b));break;
			case 'p':prefix=String(tabs.getPrevious(p,a,b));break;
			case 'm': {
				const modes=p?dec:ecma,bit=modes.modeFromParam(a);
				if(bit>=0){
					if(b===0)modes.set(bit,Boolean(c));
					else if(p&&b===1)dec.pushSaved(bit);
					else if(p&&b===2)dec.set(bit,dec.popSaved(bit));
				}
				prefix=bit+','+(bit>=0?Number(modes.get(bit)):-1);break;
			}
			case 'x':ecma.reset();dec.reset();dec.clearSaved();break;
		}
		ops.push([op,...args].join(' '));
		actual.push(prefix+'|'+ecma.getModes()+','+dec.getModes()+'|'+Array.from({length:tabs.size()},(_,i)=>Number(tabs.get(i))).join(''));
	}
	run('w',1);run('w',2);
	for(const x of [0,7,8,15,31,32,63,64,79]){
		run('n',x,1,79);run('p',x,1,0);
	}
	run('z',131,1,8);run('u',64);run('s',63);run('n',62,2,130);run('p',120,5,0);
	run('z',33,0,8);run('z',257,1,8);run('r',7);run('c');run('s',256);
	run('p',256,1,0);run('n',0,1,256);
	for(let p=0;p<=3000;p++){
		run('m',1,p,0,1);run('m',1,p,1,0);run('m',1,p,0,0);run('m',1,p,2,0);
		if(p<100)run('m',0,p,0,1);
	}
	run('x');
	const input=resolve('.parity/ring-oracle/screen-input.txt');
	writeFileSync(input,ops.join('\n')+'\n');
	const r=spawnSync(process.execPath,[resolve('.parity/ring-oracle/screen-oracle.cjs'),input],{encoding:'utf8',maxBuffer:20*1024*1024});
	assert.equal(r.status,0,String(r.stderr));
	const expected=r.stdout.trimEnd().split('\n');
	assert.equal(actual.length,expected.length);
	for(let i=0;i<ops.length;i++)assert.equal(actual[i],expected[i],`step ${i}: ${ops[i]}`);
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {keymapMap} from '../../../../.parity/ring-oracle/js/keymap.js';
import {gdkKeyvals} from '../../../../.parity/ring-oracle/js/keymap-tables.js';
test('all mapped GDK keys, all modifier combinations, cursor/keypad modes against original WASM',()=>{
	const cases=[],input=[];
	for(const [key,value] of Object.entries(gdkKeyvals))for(let m=0;m<16;m++)for(let c=0;c<2;c++)for(let p=0;p<2;p++){
		cases.push([key,m,Boolean(c),Boolean(p)]);input.push([value,m,c,p].join(' '));
	}
	const path='.parity/ring-oracle/keymap-input.txt';writeFileSync(path,input.join('\n')+'\n');
	const r=spawnSync(process.execPath,['.parity/ring-oracle/keymap-oracle.cjs',path],{encoding:'utf8'});
	assert.equal(r.status,0,r.stderr);
	const expected=r.stdout.trimEnd().split('\n');assert.equal(expected.length,cases.length);
	for(let i=0;i<cases.length;i++){
		const got=keymapMap(...cases[i]);
		assert.equal(got===undefined?'-':Buffer.from(got,'utf8').toString('hex'),expected[i],cases[i].join(' '));
	}
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {ffParseFormatString}=require('../../../../.parity/fastfetch-js/common/impl/format.js');
const args={name:'vibeOS',release:'0.1.0',zero:0,empty:'',list:['a','b']};
const opts={pipe:true,env:{TERM:'xterm'},constants:['one','two']};
const f=s=>ffParseFormatString(s,args,opts);
test('named, numbered, sequential, list and invalid arguments',()=>{
	assert.equal(f('{NAME}:{2}:{}:{}:{list}:{missing}:{{'), 'vibeOS:0.1.0:vibeOS:0.1.0:a, b:{missing}:{');
});
test('nested conditional scopes, false values and stop marker',()=>{
	assert.equal(f('{?name}yes{?zero}bad{?}{?release}!{?}{?}{/empty} no{/}{-}discard'), 'yes! no');
	assert.equal(f('{?zero}bad{?name}bad{?}{?}{/name}bad{/}ok'), 'ok');
	assert.equal(f('{?missing}x{?}'),'{?missing}x{?}');
});
test('alignment, trim, ellipsis and substring',()=>{
	assert.equal(f('{name<8}|{name>8}|{name|9}|{name:4}|{name<-4}|{name~1,-1}'),'vibeOS  |  vibeOS| vibeOS  |vibe|vib\u2026|ibeO');
});
test('environment, constants, escape and ANSI preservation',()=>{
	assert.equal(f('{$TERM}/{$1}/{$-1}/{$UNSET}/{#red}R{#}'),'xterm/one/two/{$UNSET}/R');
	assert.equal(ffParseFormatString('{#red}{name}{#}',args,{...opts,pipe:false}),'\x1b[31mvibeOS\x1b[m\x1b[m');
	assert.equal(ffParseFormatString('{value>5}',{value:'\x1b[31mX\x1b[m'},opts),'\x1b[31m    X\x1b[m');
});

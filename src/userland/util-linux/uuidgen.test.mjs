import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){try{return n(s,c);}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e;}}});
const {main}=await import('./uuidgen.ts');
const native=args=>{const r=spawnSync('/usr/bin/uuidgen',args,{env:{LC_ALL:'C',PATH:'/usr/bin:/bin'},encoding:'utf8'});return {stdout:r.stdout,stderr:r.stderr,status:r.status};};
const run=async(args,io={})=>{let stdout='';const r=await main(args,{random:b=>crypto.getRandomValues(b),now:()=>Date.now(),write:async s=>{stdout+=s;},...io});return {...r,stdout:stdout+r.stdout};};
test('uuidgen hash, help, error and option permutation bytes',async()=>{
 const cases=[['--help'],['--version'],['-C','0'],['-C','-1'],['-C','4294967296'],['-C','x'],['-m','-r'],['-r','-n','@dns'],['-s','-C','2'],['-m'],['-n','@dns'],['-N','a'],['-s','-n','@DNS','-N','a'],['-m','-n','bad','-N','a'],['-s','-n','@dns','-N','a','-x'],['-7','-n','@dns','-N','abc'],['-s','-n','@dns','-N',''],['foo','-m','-n','@dns','-N','abc']];
 for(const hash of ['-m','-s'])for(const ns of ['@dns','@url','@oid','@x500','6BA7B810-9DAD-11D1-80B4-00C04FD430C8'])for(const name of ['abc','a b',''])cases.push([hash,'-n',ns,'-N',name]);
 cases.push(['-m','-n','@dns','-N','0001ff','-x'],['-s','-n','@url','-N','c3a9','-x']);
 for(const args of cases)assert.deepEqual(await run(args),native(args),args.join(' '));
});
test('random and v7 use entropy and actual clock, native format and count',async()=>{
 for(const flag of ['-r','-7']){
  const before=Date.now(),r=await run([flag,'-C','12']),after=Date.now(),n=native([flag,'-C','12']);
  const a=r.stdout.trim().split('\n'),b=n.stdout.trim().split('\n');
  assert.equal(r.status,0);assert.equal(a.length,b.length);assert.equal(new Set(a).size,a.length);
  for(const id of [...a,...b])assert.match(id,new RegExp('^[0-9a-f]{8}-[0-9a-f]{4}-'+(flag==='-r'?'4':'7')+'[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'));
  if(flag==='-7')for(const id of a){const ms=parseInt(id.replace(/-/g,'').slice(0,12),16);assert.ok(ms>=before&&ms<=after);}
 }
 for(const flag of ['-t','-6'])assert.equal((await run([flag])).status,1);
 assert.equal((await run(['-7'],{random:b=>b.fill(0xff),now:()=>0x123456789abc})).stdout,'12345678-9abc-7fff-bfff-ffffffffffff\n');
});

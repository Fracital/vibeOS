import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir, symlink, stat, access, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { main } from './whereis.ts';
test('whereis util-linux 2.41.5 native byte oracle',async t=>{
 const root=await mkdtemp(join(tmpdir(),'vibe-whereis-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const bin=join(root,'bin'),man=join(root,'man'),src=join(root,'src'),alias=join(root,'alias');
 for(const p of [bin,man,src])await mkdir(p);await symlink(bin,alias);
 for(const [dir,names] of [[bin,['foo','foo.bar','foobar','bar','foo2']],[man,['foo.1.gz','foo.2.xz','foo.3.zst','foo.4.bz2','foo.5.Z','foo.6.C','foo.7','bar.1.gz','foo.bar.1.gz']],[src,['foo.c','s.foo.c','foo.h','bar.c','foo.1.C','foo.1.d']]])for(const name of names)await writeFile(join(dir,name),'');
 const cache=new Map();
 // os.listdir retains getdents order, unlike libuv's sorted scandir.
 const readdir=async p=>{if(!cache.has(p)){const r=spawnSync('python3',['-c','import json,os,sys;print(json.dumps(os.listdir(sys.argv[1])))',p],{encoding:'utf8'});if(r.status!==0)throw Error('readdir');cache.set(p,JSON.parse(r.stdout));}return cache.get(p);};
 const io={access:p=>access(p,constants.R_OK),stat:async p=>{const s=await stat(p,{bigint:true});return {dev:s.dev,ino:s.ino,isDirectory:s.isDirectory()};},canonicalize:realpath,readdir,multiarch:'x86_64-linux-gnu',fnmatch:(p,n)=>new RegExp('^'+p.replace(/[.+^$(){}|\\]/g,'\\$&').replace(/\*/g,'.*').replace(/\?/g,'.')+'$').test(n)};
 const env={LC_ALL:'C',PATH:bin,MANPATH:man};const custom=['-B',bin,alias,'-M',man,'-S',src,'-f'];
 const cases=[[],['--help'],['--version'],['-h'],['-V'],['--bad'],['-B',bin],['-Bb',bin],['-l'],['-b','sh'],['-m','sh'],['-s','sh'],['-l',...custom,'-l'],[...custom,'foo','bar','missing'],[...custom,'-b','foo','bar','-m','foo','-s','foo'],[...custom,'-bm','foo'],[...custom,'-u','foo','bar','missing'],[...custom,'-b','-u','foo','bar'],[...custom,'-g','foo*'],[...custom,'-g','foo?'],[...custom,'-g','[fb]oo'],[...custom,'/bin/foo'],[...custom,'foo.bar'],[...custom,'foo.1'],[...custom,'-l'],['-B',bin,'-b','foo'],['-B',bin,'-u','foo'],['-B',bin,'-f','-b','foo','--version']];
 for(const argv of cases)await t.test(JSON.stringify(argv),async()=>{
  const native=spawnSync('/usr/bin/whereis',argv,{env});const actual=await main(argv,io,env);
  assert.deepEqual(actual,{stdout:native.stdout.toString(),stderr:native.stderr.toString(),status:native.status});
 });
});

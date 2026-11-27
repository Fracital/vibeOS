import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){try{return n(s,c);}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e;}}});
const {main:logger}=await import('./logger.ts'),{main:replay}=await import('./scriptreplay.ts');
const env={LC_ALL:'C',TZ:'UTC',PATH:'/usr/bin:/bin'};
const native=(name,args,input)=>{const r=spawnSync(name,args,{env,encoding:'utf8',input});return {stdout:r.stdout,stderr:r.stderr,status:r.status};};
test('logger native no-act RFC5424 bytes and priority/header/line splitting',async()=>{
 const base=['--no-act','-s','--rfc5424=notime,nohost','-t','demo'];
 const run=async(args,input='')=>{let stderr='',done=false;const r=await logger(args,{readFile:async p=>readFile(p),read:async()=>{if(done)return new Uint8Array();done=true;return Buffer.from(input);},now:()=>new Date(0),hostname:async()=>null,login:async()=>null,pid:()=>123,error:async b=>{stderr+=Buffer.from(b).toString();}});return {...r,stderr:stderr+r.stderr};};
 for(const args of [['--help'],['--version'],['-p','bad'],['-p','bad.info'],['--msgid','bad id'],[...base,'-p','local0.info','hello','world'],[...base,'-p','kern.err','hello'],[...base,'--id=123','--msgid','TEST','--octet-count','hello'],[...base,'--sd-id','foo@123','--sd-param','a="b"','hello'],[...base,'-S','5','1234567','abc','def'],[...base,'--prio-prefix','-p','local0.notice'],[...base,'-e'],[...base]]){
  const input='one\n\n<3>two\n<134>three\n';assert.deepEqual(await run(args,input),native('logger',args,input),args.join(' '));
 }
 assert.equal((await run(['-t','demo','message'])).status,1);
});
test('logger transport bytes sent to explicitly supplied guest socket only',async()=>{
 const sent=[];let closed=false;
 const result=await logger(['-n','log.local','-P','1234','-T','--rfc5424=notime,nohost','-t','demo','hello'],{readFile:async()=>new Uint8Array(),read:async()=>new Uint8Array(),now:()=>new Date(0),hostname:async()=>null,login:async()=>null,pid:()=>1,error:async()=>{},connect:async t=>{assert.equal(t.server,'log.local');assert.equal(t.port,'1234');assert.equal(t.type,'tcp');return {tcp:true,send:async b=>sent.push(Buffer.from(b).toString()),close:async()=>{closed=true;}};}});
 assert.equal(result.status,0);assert.deepEqual(sent,['<13>1 - - demo - - - hello\n']);assert.equal(closed,true);
});
test('scriptreplay native classic and advanced binary log comparisons',async t=>{
 const root=await mkdtemp(tmpdir()+'/vibe-replay-');t.after(()=>rm(root,{recursive:true,force:true}));
 const time=root+'/timing',file=root+'/out',advanced=root+'/advanced',both=root+'/both';
 await writeFile(time,'0.000000 4\n0.000010 4\n');await writeFile(file,'Script started\nA\r\nBfoo\r\nScript done\n');
 await writeFile(advanced,'H 0.000000 START_TIME test\nI 0.000000 2\nO 0.000000 4\nS 0.000000 SIGWINCH 80 24\nO 0.000000 2\nH 0.000000 EXIT_CODE 0\n');
 await writeFile(both,'Script started\na\rfoo\rZ\n\nScript done\n');
 for(const args of [['--help'],['--version'],[],['-c','bad'],['-x','bad'],['--summary',time],['-d','100000',time,file],['-c','always','-d','100000',time,file],['--summary',advanced],['-d','100000','-t',advanced,'-B',both],['-d','100000','-t',advanced,'-B',both,'-x','in'],['-d','100000','-t',advanced,'-B',both,'-x','out','-x','signal','-x','info']]){
  let stdout='';const r=await replay(args,{readFile,write:async b=>{stdout+=typeof b==='string'?b:Buffer.from(b).toString();},sleep:async()=>{}});assert.deepEqual({...r,stdout:stdout+r.stdout},native('scriptreplay',args,''),args.join(' '));
 }
});
const {main:script}=await import('./script.ts');
test('script recording model consumes real native PTY bytes and formats replay logs',async t=>{
 const root=await mkdtemp(tmpdir()+'/vibe-script-');t.after(()=>rm(root,{recursive:true,force:true}));
 const path=root+'/typescript',timing=root+'/timing',command='printf "hello\\n"; exit 7';
 const r=native('script',['-q','-e','-c',command,'-T',timing,path],'');
 assert.equal(r.status,7);assert.equal(r.stdout,'hello\r\n');
 const nativeLog=await readFile(path,'utf8'),nativeTiming=await readFile(timing,'utf8');
 const time=Number(nativeTiming.split(' ')[0]),map=new Map(),out=[],errors=[];
 const normalize=s=>s.replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}/g,'<DATE>');
 let tick=0;
 const io={now:()=>new Date(0),monotonic:()=>tick,terminal:async()=>null,isLink:async()=>false,open:async(p,append)=>{map.set(p,append?map.get(p)??'':'');return {write:async b=>map.set(p,map.get(p)+Buffer.from(b).toString()),flush:async()=>{},close:async()=>{}};},session:async()=>({run:async(argv,echo,event)=>{assert.deepEqual(argv,['/bin/sh','-c',command]);tick=time;await event('O',Buffer.from(r.stdout));return 7;}}),write:async b=>out.push(Buffer.from(b).toString()),error:async b=>errors.push(Buffer.from(b).toString())};
 assert.equal((await script(['-q','-e','-c',command,'-T',timing,path],io,{SHELL:'/bin/sh'})).status,7);
 assert.equal(out.join(''),r.stdout);assert.equal(normalize(map.get(path)),normalize(nativeLog));assert.equal(map.get(timing),nativeTiming);
 for(const args of [['--help'],['--version'],['-E','bad'],['-m','bad'],['-I','a','-O','b','-T','c','-m','classic'],['one','two'],['-T','x','-ty']])assert.deepEqual(await script(args,io),native('script',args,''));
});

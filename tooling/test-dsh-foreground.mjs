// Exercise the real job-control IPC and foreground port with a provider double.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const url = text => 'data:text/javascript;base64,'+Buffer.from(text).toString('base64');
const compile = (name, imports = {}) => {
 let source=readFileSync(new URL('../src/dom/'+name+'.ts',import.meta.url),'utf8');
 for(const [path,target] of Object.entries(imports))source=source.replaceAll("'"+path+"'",JSON.stringify(target));
 return url(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText);
};
const transport=compile('terminalPty');
const {shellExitStatus}=await import(compile('waitStatus'));
const {TerminalPtyPort,setForegroundLauncher,registerTerminalPort,terminalPort}=await import(transport);
const {installJobControl}=await import(compile('jobControl',{
 './terminalPty':transport,
 '../../wasm/xfce/session-wasm/www/kernel-tty.mjs':new URL('../wasm/xfce/session-wasm/www/kernel-tty.mjs',import.meta.url).href,
 './processSignalDisposition':compile('processSignalDisposition'),
 './shellCompletion':url('export const completeShell=()=>{}'),
 './guestVfs':url('export const extendGuestIpc=(manager,fn)=>manager.install=fn')
}));
const bytes=s=>new TextEncoder().encode(s);
test('foreground IPC reserves the terminal before spawn; routes bytes and signals; restores shell after end',async()=>{
 const manager={processes:new Map([[10,{pid:10,ppid:1,pgid:10,argv0:'/bin/dsh',execPath:'/bin/dsh',signalListeners:new Set(),stdinBuffer:[]}]]),dispatchByPid:new Map(),ptyManager:{get:()=>undefined},buildSpawnFuncs:()=>({}),engineFactory:async()=>{},spawn:async()=>{throw Error('must not spawn Dusk directly')}};
 const jobs=installJobControl(manager,{},{});jobs.markInteractive(10);
 const table={};manager.install(10,table);
 const call=(name,message={})=>new Promise(resolve=>table[name](message,resolve));
 const input=[],idle=[],output=[],signals=[];
 let handlers,finish,spawnReady;
 const exited=new Promise(r=>finish=r),ready=new Promise(r=>spawnReady=r);
 const port=new TerminalPtyPort({write:b=>idle.push(...b),resize(){},output:b=>output.push(...b),error:e=>assert.fail(String(e))},{rows:24,columns:80,pixelWidth:0,pixelHeight:0});
 const release=registerTerminalPort(10,port);
 setForegroundLauncher((pid,command,args,options,onStart)=>terminalPort(pid)?.run(async(argv,opts,h)=>{
  assert.deepEqual(argv,['/usr/bin/custom','-i']);assert.equal(opts.cwd,'/home/user');handlers=h;await ready;
  return {pid:20,write:async b=>{input.push(...b);return b.length},resize:async()=>{},signal:async n=>signals.push(n),wait:()=>exited,close:async()=>{}};
 },[command,...args],options,job=>onStart(job.pid,job.signal.bind(job))).then(shellExitStatus));
 try{
  const starting=call('vibe.child.start',{command:'/usr/bin/custom',args:['-i'],options:{vibeTty:true,vibeForeground:true,cwd:'/home/user'}});
  assert.ok(port.ownsForeground);port.write(bytes('x'));assert.deepEqual(idle,[]);
  spawnReady();const {value:token}=await starting;assert.equal(typeof token,'number');
  await new Promise(r=>setImmediate(r));assert.deepEqual(input,[120]);
  handlers.onData(bytes('ok'));assert.deepEqual(output,[111,107]);
  jobs.deliver(10,'SIGINT');await call('vibe.child.kill',{token,signal:'SIGTERM'});assert.deepEqual(signals,[2,15]);
  handlers.onExit(7 << 8);finish(7 << 8);assert.ok(port.ownsForeground);
  handlers.onEnd();
  const reply=await call('vibe.child.wait',{token,wait:100});assert.deepEqual(reply,{value:{stdout:[],stderr:[],status:7}});
  assert.equal(port.ownsForeground,false);port.write(bytes('y'));assert.deepEqual(idle,[121]);
 }finally{release();}
});
test('capture and non-foreground IPC do not reserve the native port',async()=>{
 let spawns=0,launches=0;
 setForegroundLauncher(()=>{launches++;throw Error('unexpected foreground')});
 const manager={processes:new Map(),dispatchByPid:new Map(),ptyManager:{get:()=>undefined},buildSpawnFuncs:()=>({}),engineFactory:async()=>{},spawn:async()=>{spawns++;return{pid:21,stdin:{close:async()=>{}},stdout:new ReadableStream({start:c=>{c.enqueue(bytes('out'));c.close()}}),stderr:new ReadableStream({start:c=>c.close()}),exit:Promise.resolve(3)}}};
 const jobs=installJobControl(manager,{},{});jobs.markInteractive(10);
 const table={};manager.install(10,table);
 const call=(name,message={})=>new Promise(resolve=>table[name](message,resolve));
 const start=await call('vibe.child.start',{command:'/usr/bin/custom',options:{vibeTty:true}});
 const reply=await call('vibe.child.wait',{token:start.value,wait:100});
 assert.deepEqual(reply.value,{stdout:[111,117,116],stderr:[],status:3});
 assert.equal(launches,0);assert.equal(spawns,1);
});


// The nativeHost launcher owns the POSIX waitpid-to-shell boundary. Exercise
// that same decoder with the real transport and Dusk job-control IPC.
test('native foreground exit and signal wait statuses reach the shell decoded once',async()=>{
 const nativeHost=readFileSync(new URL('../src/dom/nativeHost.ts',import.meta.url),'utf8');
 assert.match(nativeHost,/return port\.run\(session\.pty\.spawn\.bind\(session\.pty\)[\s\S]*?\)\.then\(shellExitStatus\);/);
 for(const [raw,expected] of [[0,0],[0x100,1],[0x200,2],[0x7f00,127],[2,130]]){
  const manager={processes:new Map([[10,{pid:10,ppid:1,pgid:10,argv0:'/bin/dsh',execPath:'/bin/dsh',signalListeners:new Set(),stdinBuffer:[]}]]),dispatchByPid:new Map(),ptyManager:{get:()=>undefined},buildSpawnFuncs:()=>({}),engineFactory:async()=>{},spawn:async()=>{throw Error('must not spawn Dusk directly')}};
  const jobs=installJobControl(manager,{},{});jobs.markInteractive(10);
  const table={};manager.install(10,table);
  const call=(name,message={})=>new Promise(resolve=>table[name](message,resolve));
  let handlers,finish;
  const exited=new Promise(r=>finish=r);
  const port=new TerminalPtyPort({write(){},resize(){},output(){},error:e=>assert.fail(String(e))},{rows:24,columns:80,pixelWidth:0,pixelHeight:0});
  const release=registerTerminalPort(10,port);
  setForegroundLauncher((pid,command,args,options,onStart)=>terminalPort(pid)?.run(async(argv,opts,h)=>{
   handlers=h;return {pid:20,write:async b=>b.length,resize:async()=>{},signal:async()=>{},wait:()=>exited,close:async()=>{}};
  },[command,...args],options,job=>onStart(job.pid,job.signal.bind(job))).then(shellExitStatus));
  try{
   const {value:token}=await call('vibe.child.start',{command:'/usr/bin/custom',options:{vibeTty:true,vibeForeground:true}});
   handlers.onExit(raw);finish(raw);handlers.onEnd();
   assert.deepEqual(await call('vibe.child.wait',{token,wait:100}),{value:{stdout:[],stderr:[],status:expected}},'raw '+raw);
  }finally{release();}
 }
});

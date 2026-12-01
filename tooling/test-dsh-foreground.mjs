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

// Load the actual nativeHost registration block, rather than substituting
// a launcher that is always enabled and therefore cannot catch the default
// URL regression. Keep nativeSession and the process registry as doubles.
const nativeHostSource=readFileSync(new URL('../src/dom/nativeHost.ts',import.meta.url),'utf8');
const registrationStart=nativeHostSource.indexOf('setForegroundLauncher((callerPid, command, args, options, onStart) => {');
const registrationEnd=nativeHostSource.indexOf('\n\t\tlet table:',registrationStart);
assert.ok(registrationStart>=0&&registrationEnd>registrationStart);
const registration=nativeHostSource.slice(nativeHostSource.lastIndexOf('\n',registrationStart)+1,registrationEnd);
const installActualLauncher=new Function('setForegroundLauncher','terminalPort','runningNativeSession','kernel',
 'nativeCommands','nativeCommandPrograms','nativeKernelFeaturesWanted','KERNEL_HOME','nativeEnv','shellExitStatus',
 ts.transpileModule(registration,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText);
// a data: module cannot resolve relative imports: inline the defaults list
const defaults=url(ts.transpileModule(readFileSync(new URL('../src/vgtk/platform/nativeDefaults.ts',import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText);
const {nativeKernelFeaturesWanted}=await import(compile('nativeKernelFeatures',{'../vgtk/platform/nativeDefaults':defaults}));
const tick=()=>new Promise(r=>setImmediate(r));
test('default published native commands use actual foreground registration; opt-in host route stays available',async()=>{
 const manager={getProcessRecord:pid=>pid===10?{}:undefined,resolveAlias:(command)=>({cmd:command.split('/').pop()}),
  hasBinary:command=>['btop','/bin/btop','/bin/stty','/bin/busybox','/bin/node','/bin/ordinary'].includes(command),
  hostBinaries:new Map([['ordinary',{}]]),streamingHostBinaries:new Map([['node',{}]])};
 const native=new Set(['btop','stty','busybox']),programs=new Map([['stty','busybox'],['busybox','busybox']]);
 let search='',launcher;
 const starts=[],port={run:async(spawn,argv,opts,onStart)=>{starts.push({argv,opts});const job=await spawn(argv,opts,{});onStart(job);return 0x100;}};
 const session={programKind:c=>c==='/usr/bin/guest-custom'?'native':undefined,
  pty:{spawn:async()=>({pid:30,signal:async()=>{}})}};
 installActualLauncher(fn=>launcher=fn,pid=>pid===10?port:undefined,()=>session,{manager,userlandNames:new Set()},native,programs,
  ()=>nativeKernelFeaturesWanted(search),'/home/user',(env,cwd)=>({...env,PWD:cwd}),shellExitStatus);
 const start=()=>{};
 // about, xfconf-query and terminal are on by default, so the URL without
 // kernel features turns them off
 for(const query of ['?native-all=0', '?native-all=0&native-terminal=0', '?native-terminal=1&native-kernel=0']){
  search=query;
  for(const [command,executable] of [['btop','btop'],['/bin/btop','btop'],['/usr/bin/btop','btop'],['/bin/stty','busybox'],['/bin/busybox','busybox']]){
   assert.equal(await launcher(10,command,['arg'],{cwd:'/tmp',env:{TERM:'xterm'}},start),1);
   assert.deepEqual(starts.at(-1),{argv:[command,'arg'],opts:{executable,callerPid:10,cwd:'/tmp',env:{TERM:'xterm',PWD:'/tmp'}}});
  }
  for(const command of ['/bin/node','/bin/ordinary','/usr/bin/guest-custom','/tmp/btop'])
   assert.equal(launcher(10,command,[],{},start),undefined,query+' '+command);
 }
 search='?native-terminal=1';
 assert.equal(await launcher(10,'/bin/node',[],{},start),1);
 assert.equal(starts.at(-1).opts.executable,'vibeos-host');
 assert.equal(await launcher(10,'/usr/bin/guest-custom',[],{},start),1);
 assert.equal(starts.at(-1).opts.executable,'/usr/bin/guest-custom');
 assert.equal(launcher(10,'/bin/ordinary',[],{},start),undefined);
 assert.equal(launcher(11,'btop',[],{},start),undefined);
});

test('actual default launcher routes q, current winsize, resize, SIGINT and restores shell',async()=>{
 const manager={processes:new Map([[10,{pid:10,ppid:1,pgid:10,argv0:'/bin/dsh',execPath:'/bin/dsh',signalListeners:new Set(),stdinBuffer:[]}]]),
  dispatchByPid:new Map(),ptyManager:{get:()=>undefined},buildSpawnFuncs:()=>({}),engineFactory:async()=>{},
  getProcessRecord:pid=>manager.processes.get(pid),resolveAlias:command=>({cmd:command.split('/').pop()}),
  hasBinary:()=>true,hostBinaries:new Map(),streamingHostBinaries:new Map(),
  spawn:async()=>{throw Error('foreground command must not fall back to host stream')}};
 const jobs=installJobControl(manager,{},{});jobs.markInteractive(10);const table={};manager.install(10,table);
 const call=(name,message={})=>new Promise(resolve=>table[name](message,resolve));
 const idle=[],input=[],resizes=[],signals=[],output=[];
 let current={rows:24,columns:77,pixelWidth:616,pixelHeight:408},finish,handlers;
 const exit=new Promise(r=>finish=r);
 const port=new TerminalPtyPort({write:b=>idle.push(...b),resize(){},getWinsize:async()=>current,
  output:b=>output.push(...b),error:e=>assert.fail(String(e))},{rows:20,columns:60,pixelWidth:0,pixelHeight:0});
 const release=registerTerminalPort(10,port);
 const session={pty:{spawn:async(argv,opts,h)=>{
  assert.deepEqual(argv,['/bin/btop']);assert.equal(opts.executable,'btop');
  assert.deepEqual({rows:opts.rows,columns:opts.columns,pixelWidth:opts.pixelWidth,pixelHeight:opts.pixelHeight},current);
  handlers=h;
  return {pid:20,write:async b=>{input.push(...b);return b.length;},resize:async(...dims)=>resizes.push(dims),
   signal:async n=>signals.push(n),wait:()=>exit,close:async()=>{}};
 }}};
 installActualLauncher(setForegroundLauncher,terminalPort,()=>session,{manager,userlandNames:new Set()},new Set(['btop']),new Map(),()=>false,
  '/home/user',(env,cwd)=>({...env,PWD:cwd}),shellExitStatus);
 try{
  const starting=call('vibe.child.start',{command:'/bin/btop',options:{vibeForeground:true,vibeTty:true}});
  assert.ok(port.ownsForeground);port.write(bytes('q'));
  const {value:token}=await starting;await tick();
  assert.deepEqual(input,[113]);assert.deepEqual(idle,[]);
  current={rows:27,columns:78,pixelWidth:624,pixelHeight:459};await port.refreshWinsize();await tick();
  assert.deepEqual(resizes,[[27,78,624,459]]);
  // Outer VTE sends raw Ctrl+C to the inner kernel's ISIG discipline.
  port.write(Uint8Array.of(3));await tick();assert.deepEqual(input,[113,3]);
  jobs.deliver(10,'SIGINT');assert.deepEqual(signals,[2]);
  handlers.onData(bytes('done'));assert.deepEqual(output,[100,111,110,101]);
  handlers.onExit(0);finish(0);assert.equal(port.ownsForeground,true);handlers.onEnd();
  assert.deepEqual(await call('vibe.child.wait',{token,wait:100}),{value:{stdout:[],stderr:[],status:0}});
  assert.equal(port.ownsForeground,false);port.write(bytes('x'));assert.deepEqual(idle,[120]);
 }finally{release();}
});
test('default foreground launcher remains bypassed by pipes, redirections and background jobs',async()=>{
 const spawns=[];let launches=0;
 const manager={processes:new Map(),dispatchByPid:new Map(),ptyManager:{get:()=>undefined},buildSpawnFuncs:()=>({}),engineFactory:async()=>{},
  spawn:async(command,args,options)=>{spawns.push({command,args,options});return {pid:20+spawns.length,
   stdin:{close:async()=>{}},stdout:new ReadableStream({start:c=>{c.enqueue(bytes('out'));c.close()}}),
   stderr:new ReadableStream({start:c=>c.close()}),exit:Promise.resolve(0)};}};
 setForegroundLauncher(()=>{launches++;throw Error('unexpected foreground reservation')});
 const jobs=installJobControl(manager,{},{});jobs.markInteractive(10);const table={};manager.install(10,table);
 const call=(name,message={})=>new Promise(resolve=>table[name](message,resolve));
 for(const options of [{vibeTty:true},{vibeTty:false,vibeForeground:true},{stdin:[120]}]){
  const {value:token}=await call('vibe.child.start',{command:'/bin/stty',args:['size'],options});
  assert.deepEqual(await call('vibe.child.wait',{token,wait:100}),{value:{stdout:[111,117,116],stderr:[],status:0}});
 }
 const background=await call('vibe.jobs.spawn',{script:'btop',cwd:'/tmp',env:{PATH:'/bin'}});
 assert.equal(background.value.interactive,true);
 assert.equal(spawns.at(-1).command,'/bin/dsh');assert.deepEqual(spawns.at(-1).args,['-c','btop']);
 await tick();assert.equal(launches,0);
 assert.equal(spawns.length,4);
});

// Published userland launchers (src/userland/publication.ts) are Dusk
// workers. Typed at a native terminal prompt on the default URL they take
// the real PTY as foreground, as native commands do; anything else on PATH
// with the same basename keeps the Dusk route.
test('default URL routes typed published userland launchers to the terminal PTY',async()=>{
 const userland=new Set(['script','stty']);
 const binaries=['/usr/bin/script','/bin/script','/usr/bin/stty','/bin/stty','/tmp/script','/usr/bin/cat'];
 const manager={getProcessRecord:pid=>pid===10?{}:undefined,resolveAlias:(command)=>({cmd:command.startsWith('/bin/')?'/usr/bin/'+command.slice(5):command}),
  hasBinary:command=>binaries.includes(command),hostBinaries:new Map(),streamingHostBinaries:new Map()};
 let launcher,search='';
 const starts=[],port={run:async(spawn,argv,opts,onStart)=>{starts.push({argv,opts});const job=await spawn(argv,opts,{});onStart(job);return 0;}};
 const session={programKind:()=>undefined,pty:{spawn:async()=>({pid:30,signal:async()=>{}})}};
 installActualLauncher(fn=>launcher=fn,pid=>pid===10?port:undefined,()=>session,{manager,userlandNames:userland},new Set(['btop']),new Map(),
  ()=>nativeKernelFeaturesWanted(search),'/home/user',(env,cwd)=>({...env,PWD:cwd}),shellExitStatus);
 for(const query of ['?native-all=0', '?native-all=0&native-terminal=0', '?native-coreutils=1&native-kernel=0']){
  search=query;
  for(const command of ['/usr/bin/script','/bin/script','/usr/bin/stty','/bin/stty']){
   assert.equal(await launcher(10,command,['-q'],{cwd:'/tmp',env:{TERM:'xterm'}},()=>{}),0,query+' '+command);
   assert.deepEqual(starts.at(-1),{argv:[command,'-q'],opts:{executable:'vibeos-host',callerPid:10,cwd:'/tmp',env:{TERM:'xterm'}}});
  }
  // a same-named file elsewhere on PATH, an unpublished registered binary,
  // another shell's caller and a shell with no native terminal stay on Dusk
  assert.equal(launcher(10,'/tmp/script',[],{},()=>{}),undefined,query);
  assert.equal(launcher(10,'script',[],{},()=>{}),undefined,query);
  assert.equal(launcher(10,'/usr/bin/cat',[],{},()=>{}),undefined,query);
  assert.equal(launcher(11,'/usr/bin/script',[],{},()=>{}),undefined,query);
 }
 // without the published launcher file the name is not a userland command
 binaries.splice(binaries.indexOf('/usr/bin/script'),1);search='?native-all=0';
 assert.equal(launcher(10,'/usr/bin/script',[],{},()=>{}),undefined);
});

test('typed userland script owns the foreground: winsize, input, ^C, status and shell restore',async()=>{
 const manager={processes:new Map([[10,{pid:10,ppid:1,pgid:10,argv0:'/bin/dsh',execPath:'/bin/dsh',signalListeners:new Set(),stdinBuffer:[]}]]),
  dispatchByPid:new Map(),ptyManager:{get:()=>undefined},buildSpawnFuncs:()=>({}),engineFactory:async()=>{},
  getProcessRecord:pid=>manager.processes.get(pid),resolveAlias:command=>({cmd:command}),
  hasBinary:command=>command==='/usr/bin/script',hostBinaries:new Map(),streamingHostBinaries:new Map(),
  spawn:async()=>{throw Error('typed userland foreground must not use the Dusk pipe route')}};
 const jobs=installJobControl(manager,{},{});jobs.markInteractive(10);const table={};manager.install(10,table);
 const call=(name,message={})=>new Promise(resolve=>table[name](message,resolve));
 const idle=[],input=[],signals=[],output=[];
 const current={rows:24,columns:79,pixelWidth:632,pixelHeight:408};
 let finish,handlers;
 const exit=new Promise(r=>finish=r);
 const port=new TerminalPtyPort({write:b=>idle.push(...b),resize(){},getWinsize:async()=>current,
  output:b=>output.push(...b),error:e=>assert.fail(String(e))},{rows:20,columns:60,pixelWidth:0,pixelHeight:0});
 const release=registerTerminalPort(10,port);
 const session={programKind:()=>undefined,pty:{spawn:async(argv,opts,h)=>{
  assert.deepEqual(argv,['/usr/bin/script','-q','-e','-c','exit 7']);assert.equal(opts.executable,'vibeos-host');
  assert.deepEqual({rows:opts.rows,columns:opts.columns},{rows:24,columns:79});
  handlers=h;
  return {pid:20,write:async b=>{input.push(...b);return b.length;},resize:async()=>{},
   signal:async n=>signals.push(n),wait:()=>exit,close:async()=>{}};
 }}};
 installActualLauncher(setForegroundLauncher,terminalPort,()=>session,{manager,userlandNames:new Set(['script'])},new Set(),new Map(),
  ()=>false,'/home/user',(env,cwd)=>({...env,PWD:cwd}),shellExitStatus);
 try{
  const starting=call('vibe.child.start',{command:'/usr/bin/script',args:['-q','-e','-c','exit 7'],options:{vibeForeground:true,vibeTty:true}});
  assert.ok(port.ownsForeground);
  const {value:token}=await starting;await tick();
  port.write(bytes('a'));port.write(Uint8Array.of(3));await tick();
  assert.deepEqual(input,[97,3]);assert.deepEqual(idle,[]);
  jobs.deliver(10,'SIGINT');assert.deepEqual(signals,[2]);
  handlers.onData(bytes('rec'));assert.deepEqual(output,[114,101,99]);
  handlers.onExit(7<<8);finish(7<<8);handlers.onEnd();
  assert.deepEqual(await call('vibe.child.wait',{token,wait:100}),{value:{stdout:[],stderr:[],status:7}});
  assert.equal(port.ownsForeground,false);port.write(bytes('x'));assert.deepEqual(idle,[120]);
 }finally{release();}
});

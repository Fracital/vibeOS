import assert from 'node:assert/strict';
import {test} from 'node:test';
import {registerHooks} from 'node:module';
import {Script, createContext} from 'node:vm';
registerHooks({resolve(specifier, context, next) {
	if (specifier === '../dom/guestVfs') return next('../dom/guestVfs.ts', context);
	if (specifier === './guestFs') return next('./guestFs.ts', context);
	return next(specifier, context);
}});
const {CommandRegistry, installCommandIpc} = await import('./registry.ts');

const meta = {upstream: 'test fixture'};
function fixture(run, signals = []) {
	const registry = new CommandRegistry();
	registry.registerCommand('fixture', {run}, {...meta, signals});
	const table = {}, pid = 42;
	let exit;
	const handle = {exit: new Promise(resolve => {exit = resolve;})};
	const record = {cwd: '/home/user', env: {TEST: 'value'}};
	const manager = {getProcessRecord: p => p === pid ? record : undefined, getProcess: p => p === pid ? handle : undefined};
	const fs = {}, vfs = {};
	installCommandIpc(registry, pid, table, manager, fs, vfs);
	function call(f, args = {}) {
		let result;
		table[f]({f, ...args}, reply => {result = reply;});
		return result;
	}
	return {registry, call, exit, fs, vfs};
}

test('registry produces sorted executable files and rejects duplicates', () => {
	const registry = new CommandRegistry();
	registry.registerCommand('z', {guestSource: 'process.exit(0);'}, meta);
	registry.registerCommand('a', {run: () => 0}, meta);
	const files = registry.files();
	assert.deepEqual(files.map(f => [f.path, f.mode]), [['/usr/bin/a', 0o100755], ['/usr/bin/z', 0o100755]]);
	assert.equal(new TextDecoder().decode(files[1].bytes), '#!/usr/bin/env node\nprocess.exit(0);');
	assert.throws(() => registry.registerCommand('a', {run: () => 0}, meta), /Duplicate/);
	assert.throws(() => registry.registerCommand('../escape', {run: () => 0}, meta), /Invalid/);
	assert.throws(() => registry.registerCommand('kill', {run: () => 0}, {...meta, signals:['SIGKILL']}), /Invalid/);
});

for (const argv0 of [['node','/usr/bin/fixture'],['/usr/bin/fixture']]) test('launcher round trips argv, caller, byte input/output and status: '+argv0[0], async () => {
	const input = [0, 255, 128, 13, 10, 42];
	const output = [], errors = [];
	const f = fixture(async ctx => {
		assert.equal(ctx.pid, 42);
		assert.deepEqual(ctx.caller, {pid:42});
		assert.equal(ctx.cwd, '/home/user');
		assert.equal(ctx.env.TEST, 'value');
		assert.equal(ctx.fs, f.fs);
		assert.equal(ctx.vfs, f.vfs);
		assert.deepEqual(ctx.argv, ['one two', '', '--']);
		assert.deepEqual([...await ctx.read(3)], input.slice(0,3));
		assert.deepEqual([...await ctx.read(50)], input.slice(3));
		assert.equal((await ctx.read(50)).length, 0);
		await ctx.write(Uint8Array.from({length:17000}, (_,i) => i%256));
		await ctx.error('warning\n');
		return 7;
	});
	const chunks = [[], input, null];
	const script = new Script(new TextDecoder().decode(f.registry.files()[0].bytes));
	const status = await new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(Error('launcher timed out')), 3000);
		script.runInContext(createContext({setTimeout, ipc: {send(message) {
			if (message.f === 'proc.readStdin') return {value: chunks.shift()};
			if (message.f === 'proc.write') {
				assert.ok(message.data.length <= 8192);
				(message.fd === 1 ? output : errors).push(...message.data);
				return {};
			}
			return f.call(message.f, message);
		}}, process: {argv: [...argv0,'one two','','--'], on() {},
			exit(status) {clearTimeout(timer); f.exit(status); resolve(status);}, stderr: {write(s) {reject(Error(s));}}}}));
	});
	assert.equal(status, 7);
	assert.deepEqual(output, Array.from({length:17000}, (_,i) => i%256));
	assert.equal(Buffer.from(errors).toString(), 'warning\n');
});

test('pending requests reject when caller exits and stale acknowledgements fail', async () => {
	let signal, caught;
	const f = fixture(async ctx => {
		ctx.onSignal(s => {signal = s;});
		try {await ctx.read(1);} catch (e) {caught = e.message;}
		assert.equal(ctx.signal.aborted, true);
		return 0;
	}, ['SIGUSR1']);
	assert.equal(f.call('vibe.userland.start', {name:'fixture',argv:[]}).value, true);
	await new Promise(resolve => setImmediate(resolve));
	const action = f.call('vibe.userland.poll').value;
	assert.equal(action.kind, 'read');
	assert.equal(f.call('vibe.userland.ack', {id:action.id+1}).error, 'Invalid userland acknowledgement');
	assert.equal(f.call('vibe.userland.signal', {signal:'SIGUSR2'}).error, 'Invalid userland signal');
	assert.equal(f.call('vibe.userland.signal', {signal:'SIGUSR1'}).value, true);
	assert.equal(signal, 'SIGUSR1');
	f.exit(1);
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(caught, 'Process exited');
	assert.equal(f.call('vibe.userland.poll').value.kind, 'exit');
});

test('native descriptors use manifest canonical ids and never JS recursion', () => {
	const registry = new CommandRegistry();
	registry.registerCommand('mke2fs', {nativeProgram:'mke2fs'}, meta);
	registry.registerCommand('mkfs.ext4', {nativeProgram:'mke2fs'}, meta);
	registry.registerCommand('mkfs.ext3', {nativeProgram:'mke2fs'}, meta);
	registry.registerCommand('missing', {nativeProgram:'missing'}, meta);
	registry.registerCommand('cyclic', {nativeProgram:'cyclic'}, meta);
	registry.registerCommand('existing', {guestSource:'throw Error("must not run")'}, meta);
	registry.registerCommand('top', {guestSource:'process.exit(0);'}, meta);
	const descriptor = {script:'mke2fs.js',factory:'createMke2fs'};
	const programs = {mke2fs:descriptor,'mkfs.ext4':{alias:'mke2fs'},'mkfs.ext3':{alias:'mkfs.ext4'},existing:descriptor,cyclic:{alias:'cycle2'},cycle2:{alias:'cyclic'}};
	assert.deepEqual(registry.files(programs).map(f=>[f.path,f.mode,new TextDecoder().decode(f.bytes)]), [
		['/usr/bin/existing',0o100755,'#!vibeos-wasm existing\n'],
		['/usr/bin/mke2fs',0o100755,'#!vibeos-wasm mke2fs\n'],
		['/usr/bin/mkfs.ext3',0o100755,'#!vibeos-wasm mke2fs\n'],
		['/usr/bin/mkfs.ext4',0o100755,'#!vibeos-wasm mke2fs\n'],
		['/usr/bin/top',0o100755,'#!/usr/bin/env node\nprocess.exit(0);'],
	]);
	assert.deepEqual(registry.files().map(f=>f.path),['/usr/bin/existing','/usr/bin/top']);
	assert.throws(()=>registry.registerCommand('inject',{nativeProgram:'bad\nname'},meta),/Invalid native program/);
	const mismatch = new CommandRegistry();
	mismatch.registerCommand('mkfs.ext4',{nativeProgram:'other'},meta);
	assert.throws(()=>mismatch.files(programs),/Native program mismatch/);
});

test('run(ctx) uses caller-scoped existing provider, not a second kernel', async () => {
 const registry = new CommandRegistry(), table = {}, pid = 47;
 let finish;
 const exit = new Promise(resolve => {finish=resolve;});
 const seen=[];
 registry.registerCommand('query',{async run(ctx) {
  assert.equal(ctx.pid,pid);
  assert.equal(await ctx.kernelCall('vibe.proc.available',{path:'/proc/uptime',field:'uptime'}),true);
  await assert.rejects(ctx.kernelCall('vibe.proc.setpriority',{pid:0,nice:3}),{code:'ENOSYS'});
  await assert.rejects(ctx.kernelCall('vibe.proc.getpriority',{pid:0}),{code:'EPERM'});
  return 0;
 }},meta);
 const manager={getProcessRecord:()=>({cwd:'/',env:{}}),getProcess:()=>({exit})};
 installCommandIpc(registry,pid,table,manager,{},{});
 // Native provider installs its handlers after the registry's extender.
 table['vibe.proc.available']=(m,send)=>{seen.push(m);send({value:true});};
 table['vibe.proc.getpriority']=(_m,send)=>send({error:'EPERM: priority'});
 let reply;
 table['vibe.userland.start']({name:'query',argv:[]},r=>reply=r);
 assert.equal(reply.value,true);
 await new Promise(resolve=>setImmediate(resolve));
 table['vibe.userland.poll']({},r=>reply=r);
 assert.deepEqual(reply.value,{kind:'exit',status:0});
 assert.deepEqual(seen,[{f:'vibe.proc.available',path:'/proc/uptime',field:'uptime'}]);
 finish(0);
});

test('registry binds final worker IPC table after Dusk spreads base funcs and native tty attaches', async () => {
 const {installUserlandEngineIpc} = await import('./registry.ts');
 const registry = new CommandRegistry(), pid = 48;
 let exit, seen;
 const handle = {exit:new Promise(r=>exit=r)};
 const manager = {
  getProcessRecord: p=>p===pid?{cwd:'/',env:{}}:undefined,
  getProcess: p=>p===pid?handle:undefined,
  async engineFactory(p,table){seen=table;return p;}
 };
 registry.registerCommand('ttycheck',{async run(ctx){
  assert.equal(ctx.pid,pid);
  assert.equal(await ctx.kernelCall('tty.isatty',{fd:0}),true);
  assert.deepEqual(await ctx.kernelCall('vibe.pty.ioctl',{fd:0,request:0x5413}),[24,0,80,0,0,0,0,0]);
  assert.equal(await ctx.kernelCall('vibe.proc.available',{path:'/proc/uptime'}),true);
  return 7;
 }},meta);
 installUserlandEngineIpc(registry,manager,{},{});
 installUserlandEngineIpc(registry,manager,{},{}); // idempotent
 // Exact nativeHost installation order: an outer wrapper populates final
 // table, then invokes the previously captured registry engine factory.
 const inner=manager.engineFactory.bind(manager);
 manager.engineFactory=(p,table)=>{
  if(p===pid){
   table['tty.isatty']=(m,send)=>send({value:m.fd===0});
   table['vibe.pty.ioctl']=(m,send)=>{assert.equal(m.fd,0);assert.equal(m.request,0x5413);send({value:[24,0,80,0,0,0,0,0]});};
  }
  return inner(p,table);
 };
 const base={'vibe.proc.available':(_m,send)=>send({value:true})},final={...base};
 assert.equal(await manager.engineFactory(pid,final),pid);
 assert.equal(seen,final);assert.equal(base['vibe.userland.start'],undefined);
 let reply;final['vibe.userland.start']({name:'ttycheck',argv:[]},r=>reply=r);
 assert.equal(reply.value,true);
 await new Promise(r=>setImmediate(r));
 final['vibe.userland.poll']({},r=>reply=r);
 assert.deepEqual(reply.value,{kind:'exit',status:7});
 exit(7);
 const host={};await manager.engineFactory(0,host);assert.equal(host['vibe.userland.start'],undefined);
});

test('registered launcher reserves Dusk lifetime until async provider completion',async()=>{
 let finish;
 const f=fixture(async ctx=>{await new Promise(resolve=>finish=resolve);await ctx.write('after provider\n');return 7;});
 const source=new TextDecoder().decode(f.registry.files()[0].bytes);
 const lifecycle={},output=[];
 let status;
 const context=createContext({setTimeout,__process:lifecycle,ipc:{send(m){
  if(m.f==='proc.write'){output.push(...m.data);return {};}
  return f.call(m.f,m);
 }},process:{argv:['/usr/bin/fixture'],on(){},exit(code){status=code;f.exit(code);},stderr:{write(s){throw Error(s);}}}});
 new Script(source).runInContext(context);
 assert.equal(lifecycle._exitReserved,true);
 assert.equal(typeof lifecycle.__mainPromise?.then,'function');
 await new Promise(resolve=>setTimeout(resolve,35));
 assert.equal(status,undefined);
 assert.equal(typeof finish,'function');
 finish();
 await lifecycle.__mainPromise;
 assert.equal(status,7);
 assert.equal(Buffer.from(output).toString(),'after provider\n');
});

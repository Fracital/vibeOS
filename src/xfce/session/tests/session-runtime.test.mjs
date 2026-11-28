import test from 'node:test';
import assert from 'node:assert/strict';
import { KernelFs } from '../../../../wasm/xfce/session-wasm/www/kernel-fs.mjs';
import { startSession } from '../session-runtime.ts';

async function setup() {
	const files = new Map();
	const kernel = new KernelFs({home:'/home/guest'}); await kernel.start();
	const calls = [];
	const messages = [];
	const settings = new Map([
		['/general/FailsafeSessionName', 'vibeOS'],
		['/sessions/vibeOS/IsFailsafe', true],
		['/sessions/vibeOS/Count', 1],
		['/sessions/vibeOS/Client0_Command', ['xfce4-panel']],
	]);
	let accept;
	let env;
	const actions = {
		async capabilities() { return { lock: true, logout: true, restart: true, shutdown: true, suspend: false, hibernate: false, 'switch-user': false }; },
		async invoke(action) { if(action==='logout') { assert.equal(env,undefined); assert.equal(accept,undefined); } calls.push(action); },
	};
	const services = {
		guestAuthorityFs: pid => { assert.equal(pid, 123); return kernel; },
		session: actions, env: { HOME: '/home/guest', USER: 'guest', DBUS_SESSION_BUS_ADDRESS:'wasm:bus=session' },
		windows: { getWorkspace: () => 0 },
		processes: { list: async () => [] },
		launcher: { spawn: async argv => { calls.push('spawn:' + argv.join(' ')); return 100; } },
		xfconf: { channel: () => ({
			async getProperty(path, fallback) { return settings.get(path) ?? fallback; },
			async setProperty(path, value) { settings.set(path, value); },
		}) },
		fs: {
			async mkdir() {},
			async stat(path){if(files.has(path))return {size:files.get(path).length};throw Error('ENOENT');},
			async rename(a,b){files.set(b,files.get(a));files.delete(a);},
			async writeFile(path,bytes){files.set(path,bytes);},
			async readDir() { return []; },
			async readFile(path) {
				if(files.has(path))return files.get(path);
				if(path==='/etc/passwd')return new TextEncoder().encode('guest:x:1000:1000:Guest:/home/guest:/bin/sh\n');
				if(path==='/etc/group')return new TextEncoder().encode('users:x:1000:\n');
				throw Error('ENOENT');
			},
			async writeFileAtomic(path, bytes) { files.set(path, bytes); },
			async unlink(path) { files.delete(path); kernel.page('unlink',path); },
		},
		icons: { async lookup() {} },
	};
	const host = {
		async launchSessionClient(argv, options) { return {kind:'guest',pid:await services.launcher.spawn(argv,options)}; },
		async connectDBus() { return { onMessage: () => () => {}, onSignal: () => () => {}, busCall: async member => { calls.push(member); return [1]; }, signal() {}, close() {} }; },
		readDBusBody() { return []; },
		async listenNativeIce(path, fn) { accept = fn; calls.push('listen:' + path); return () => { accept = undefined; }; },
		async installSessionEnvironment(value) { env = value; return () => { env = undefined; }; },
		async openView() { calls.push('open'); },
		async closeView() { calls.push('close'); },
	};
	const process={
		pid:123,
		stdout:async bytes=>calls.push('stdout:'+new TextDecoder().decode(bytes)),
		stderr:async bytes=>calls.push('stderr:'+new TextDecoder().decode(bytes)),
		setSignalDisposition:async (n,d)=>calls.push('signal:'+n+':'+d),
		exit:async code=>calls.push('exit:'+code),
	};
	return { ctx: { pid: 123, process, argv:['xfce4-session'], services, send: (type, payload) => messages.push({ type, payload }) }, host, actions, calls, messages, files, kernel, settings, get env() { return env; }, get accept() { return accept; } };
}

test('runtime fails before replacing fallback when native host seam is missing', async () => {
	const f = await setup();
	await assert.rejects(startSession({}, f.ctx), /requires the ICE/);
	assert.equal(f.ctx.services.session, f.actions);
	assert.equal(f.files.size, 0);
});

test('runtime installs private authority, exposes panel actions, and cleans up on disposal', async () => {
	const f = await setup();
	const handle = await startSession(f.host, f.ctx);
	const authority = f.env.ICEAUTHORITY;
	try {
		assert.match(f.env.SESSION_MANAGER, /^wasm\/emscripten:\/tmp\/\.ICE-wasm\//);
		assert.ok(f.kernel.page('read', f.env.ICEAUTHORITY).length > 16);
		assert.equal(f.kernel.page('stat',f.env.ICEAUTHORITY).mode & 0o777,0o600);
		assert.notEqual(f.ctx.services.session, f.actions);
		assert.ok(f.calls.includes('spawn:xfce4-panel'));
		await f.ctx.services.session.invoke('logout');
		assert.equal(f.calls.filter(c=>c==='open').length,1);
		await handle.receive({ type: 'ready' });
		assert.equal(f.messages.at(-1).type, 'model');
		await handle.receive({ type: 'choose', payload: 'logout' });
		assert.ok(f.calls.includes('logout'));
		assert.ok(f.calls.indexOf('ReleaseName') < f.calls.indexOf('logout'));
		assert.ok(f.calls.includes('close'));
		assert.ok(!f.messages.some(m=>m.type==='close'),'persistent host owns hide after ungrab');
	} finally { await handle.dispose(); }
	assert.equal(f.ctx.services.session, f.actions);
	assert.equal(f.files.size, 0);
	// ice_cleanup removes the manager's entries and keeps the authority file
	assert.equal(f.kernel.page('exists',authority),true);
	assert.equal(f.kernel.page('stat',authority).mode & 0o777,0o600);
	const {readAuthEntries}=await import('../iceauth-file.ts');
	assert.deepEqual(readAuthEntries(f.kernel.page('read',authority)),[]);
	assert.equal(f.accept, undefined);
	assert.equal(f.env, undefined);
});

test('existing SESSION_MANAGER refuses boot before authority or bus ownership', async () => {
	const f=await setup();
	f.ctx.services.env.SESSION_MANAGER='wasm/emscripten:/tmp/existing';
	await startSession(f.host,f.ctx);
	assert.equal(f.calls[0],'signal:13:ignore');
	assert.match(f.calls[1],/Another session manager is already running/);
	assert.equal(f.calls[2],'exit:1');
	assert.equal(f.calls.length,3);
});

test('init_display installs authority, listener, then environment and releases them once',async()=>{
	const {initDisplay}=await import('../session-runtime.ts');
	const {SmLayer}=await import('../sm-layer.ts');
	const {XfsmManager}=await import('../xfsm-manager.ts');
	const {readAuthEntries}=await import('../iceauth-file.ts');
	const events=[];
	const manager=new XfsmManager({pid:1});
	const host={
		listenNativeIce:async(path,accept)=>{assert.equal(path,'/tmp/listener');events.push('listen');return ()=>events.push('unlisten');},
		installSessionEnvironment:async env=>{assert.deepEqual(env,{SESSION_MANAGER:'wasm/emscripten:/tmp/listener',ICEAUTHORITY:'/tmp/authority'});events.push('env');return ()=>events.push('unset');}
	};
	const options={path:'/tmp/listener',authority:'/tmp/authority',networkId:'wasm/emscripten:/tmp/listener',cookie:new Uint8Array(16),xsmpCookie:new Uint8Array(16).fill(1),
		removeEntries:async()=>{events.push('remove');},report:assert.fail};
	const fs={writeFileAtomic:async(path,bytes)=>{assert.equal(path,options.authority);assert.deepEqual(readAuthEntries(bytes).map(x=>x.protocolName),['ICE','XSMP']);events.push('write');}};
	try{
		const display=await initDisplay(host,new SmLayer(manager),fs,options);
		assert.deepEqual(events,['write','listen','env']);
		await display.close();await display.close();
		assert.deepEqual(events,['write','listen','env','unset','unlisten','remove']);
		events.length=0;
		await assert.rejects(initDisplay({...host,installSessionEnvironment:async()=>{throw Error('environment failed');}},new SmLayer(manager),fs,options),/environment failed/);
		assert.deepEqual(events,['write','listen','unlisten','remove']);
	}finally{manager.dispose();}
});

test('runtime honors guest kiosk SaveSession and PromptOnLogout', async()=>{
	for(const denied of [true,false]){
		const f=await setup();
		f.settings.set('/general/PromptOnLogout',false);
		f.settings.set('/general/SaveOnExit',true);
		if(denied)f.files.set('/etc/xdg/xfce4/kiosk/kioskrc',new TextEncoder().encode('[xfce4-session]\nSaveSession=NONE\n'));
		const handle=await startSession(f.host,f.ctx);
		try{
			await f.ctx.services.session.invoke('logout');
			assert.ok(!f.calls.includes('open'));
			assert.ok(f.calls.includes('logout'));
			assert.equal([...f.files.keys()].some(p=>p.includes('/sessions/xfce4-session-')),!denied);
		}finally{await handle.dispose();}
	}
});


test('explicit unsupported guest restart completes manager cleanup and reports frozen fallback failure',async()=>{
	const f=await setup();
	const handle=await startSession(f.host,f.ctx);
	try{
		await assert.rejects(handle.launch(['/usr/bin/xfce4-session-logout','--reboot']),/Failed to restart/);
		assert.ok(f.calls.includes('ReleaseName'));
		assert.ok(!f.calls.includes('restart'));
		assert.equal(f.env,undefined);
	}finally{await handle.dispose();}
});

test('logout cancel drops captured root; confirm saves Broadway thumbnail before shutdown',async()=>{
	const f=await setup();
	const rgba=Uint8Array.of(17,18,19,20);
	f.host.tryGrabLogoutKeyboard=async target=>{f.calls.push('grab:'+target);return()=>f.calls.push('ungrab:'+target);};
	f.host.captureRootWindow=async()=>{f.calls.push('capture');return {width:1,height:1,rgba,displayName:'Broadway'};};
	f.host.encodeScaledRootPng=async (shot,w,h)=>{assert.deepEqual(shot.rgba,rgba);assert.deepEqual([w,h],[256,256]);f.calls.push('encode');return Uint8Array.of(7,8,9);};
	const h=await startSession(f.host,f.ctx);
	try{
		await f.ctx.services.session.invoke('logout');await h.receive({type:'ready'});await h.receive({type:'cancel'});
		assert.equal(f.files.has('/home/guest/.cache/sessions/thumbs-Broadway/Default.png'),false);
		await f.ctx.services.session.invoke('logout');await h.receive({type:'ready'});await h.receive({type:'choose',payload:'logout'});
		assert.deepEqual(f.files.get('/home/guest/.cache/sessions/thumbs-Broadway/Default.png'),Uint8Array.of(7,8,9));
		assert.ok(f.calls.lastIndexOf('ungrab:view')<f.calls.lastIndexOf('close'));
		assert.ok(f.calls.lastIndexOf('close')<f.calls.indexOf('encode'));
		assert.ok(f.calls.indexOf('encode')<f.calls.indexOf('logout'));
	}finally{await h.dispose();}
});

test('registered boot PID ignores SIGPIPE, announces verbose once after name acquisition and exits after cleanup',async()=>{
	const f=await setup();
	f.ctx.services.env.XFSM_VERBOSE='';
	const h=await startSession(f.host,f.ctx);
	try {
		assert.equal(f.calls[0],'signal:13:ignore');
		const line='stdout:xfce4-session: Session Manager running in verbose mode.\n';
		assert.equal(f.calls.filter(c=>c===line).length,1);
		assert.ok(f.calls.indexOf(line)<f.calls.indexOf('spawn:xfce4-panel'));
		f.settings.set('/general/PromptOnLogout',false);
		await f.ctx.services.session.invoke('logout');
		for(let i=0;i<20&&!f.calls.includes('exit:0');i++)await new Promise(resolve=>setImmediate(resolve));
		assert.ok(f.calls.indexOf('ReleaseName')<f.calls.indexOf('exit:0'));
		assert.equal(f.calls.filter(c=>c==='exit:0').length,1);
		assert.equal(f.env,undefined);
	} finally {await h.dispose();}
});
test('boot process identity is mandatory, not synthesized',async()=>{
	const f=await setup();delete f.ctx.process;
	await assert.rejects(startSession(f.host,f.ctx),/registered boot process/);
	assert.equal(f.calls.length,0);
});

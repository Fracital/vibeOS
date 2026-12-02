const assert = require('node:assert/strict');
const { test } = require('node:test');
const { enabledNativePorts, NativePortRegistry, NativePortRuntime } = require('../../../.parity/vgtk-tests/platform/nativePorts.js');

const descriptor = (id, start, options = {}) => ({
	id, replaces: [id], busNames: [], start, ...options,
});
function fixture(ports, search,env) {
	const events = [];
	const xfconf = { channel() { throw Error('unexpected bus xfconf'); } };
	const adapter = {
		services: { xfconf,env },
		cliDisplayAvailable:true,
		async openView(id, options) { events.push(['open', id, options]); },
		async closeView(id) { events.push(['close', id]); },
		send(id, message) { events.push(['send', id, message]); },
	};
	const registry = new NativePortRegistry(ports);
	return { runtime: new NativePortRuntime(registry, search, adapter), registry, events, adapter };
}

test('defaults, all switch, per-port override, missing build and collisions', () => {
	// .handoff/js-ports-default-on.md: only ports that met the function bar.
	const defaults = ['panel', 'xfdesktop', 'notifyd', 'taskmanager', 'appfinder', 'session', 'settings', 'xfwm4-settings', 'xfdesktop-settings', 'about', 'xfconf-query', 'notifyd-config', 'thunar', 'terminal', 'mousepad', 'fastfetch', 'busybox', 'screenshooter'];
	assert.deepEqual(enabledNativePorts(''), defaults);
	assert.deepEqual(enabledNativePorts('?native-about=0'), defaults.filter(id => id !== 'about'));
	assert.deepEqual(enabledNativePorts('?native-session=0'), defaults.filter(id => id !== 'session'));
	assert.deepEqual(enabledNativePorts('?native-notifyd=0&native-notifyd-config=0'), defaults.filter(id => id !== 'notifyd' && id !== 'notifyd-config'));
	assert.deepEqual(enabledNativePorts('?native-xfdesktop=0'), defaults.filter(id => id !== 'xfdesktop'));
	assert.deepEqual(enabledNativePorts('?native-all=0'), []);
	assert.deepEqual(enabledNativePorts('?native-all=0&native-about=1'), ['about']);
	assert.deepEqual(enabledNativePorts('?native-all=0&native-session=1'), ['session']);
	assert.deepEqual(enabledNativePorts('?native-all=0&native-notifyd=1'), ['notifyd']);
	assert.deepEqual(enabledNativePorts('?native-panel=1&native-notifyd=0'), defaults.filter(id => id !== 'notifyd'));
	// A default-on port missing from the build is skipped, not an error.
	assert.deepEqual(new NativePortRegistry([]).select(''), []);
	assert.throws(() => new NativePortRegistry([]).select('?native-about=1'), /not built/);
	assert.throws(() => new NativePortRegistry([]).select('?native-notifyd=1'), /not built/);
	assert.deepEqual(enabledNativePorts('?native-all=1&native-panel=0'),enabledNativePorts('?native-all=1').filter(id=>id!=='panel'));
	assert.deepEqual(enabledNativePorts('?native-settings=1&native-xfwm4-settings=1'), defaults);
	const registry = new NativePortRegistry([descriptor('panel', () => {}, { replaces: ['/usr/bin/xfce4-panel'] })]);
	assert.equal(registry.program('xfce4-panel'), 'panel');
	assert.deepEqual(registry.metadata('?native-panel=1'), [{ id: 'panel', replaces: ['/usr/bin/xfce4-panel'], busNames: [], startup: 'boot' }]);
	assert.throws(() => registry.select('?native-all=1'), /not built/);
	// every port is on by default; a default port this build lacks (session
	// here) is skipped, and asking for it is an error
	assert.deepEqual(registry.select('').map(port => port.id), ['panel']);
	assert.throws(() => registry.select('?native-session=1'), /not built/);
	assert.throws(() => new NativePortRegistry([descriptor('panel'), descriptor('session', () => {}, { replaces: ['panel'] })]), /Duplicate/);
});

test('xfconfd starts first and injects direct transport, shutdown reverses boot order', async () => {
	const order = [];
	const transport = {
		subscribe() { order.push('subscribe'); return () => order.push('unsubscribe'); },
		async get() { return { signature: 'u', value: 42 }; },
	};
	const ports = [
		descriptor('panel', async (_, ctx) => {
			order.push(await ctx.services.xfconf.channel('panel').getProperty('/size'));
			return { dispose() { order.push('panel stop'); } };
		}),
		descriptor('xfconfd', async () => {
			order.push('xfconfd');
			return { transport, dispose() { order.push('xfconfd stop'); } };
		}),
	];
	const { runtime } = fixture(ports, '?native-panel=1&native-xfconfd=1');
	await runtime.startBoot();
	assert.equal(runtime.ready('xfconfd'), true);
	assert.equal(runtime.ready('panel'), true);
	await runtime.dispose();
	assert.deepEqual(order, ['xfconfd', 'subscribe', 42, 'panel stop', 'unsubscribe', 'xfconfd stop']);
});

test('on-demand launch, repeat argv, view close stops handle and suppresses stale sends', async () => {
	const launches = [];
	let send;
	let stopped = 0;
	const { runtime, events } = fixture([descriptor('taskmanager', async (host, ctx) => {
		launches.push(ctx.argv);
		send = ctx.send;
		await host.openView({ title: 'Task Manager' });
		return Object.freeze({
			launch(argv) { launches.push(argv); },
			dispose() { stopped++; },
		});
	}, { startup: 'on-demand' })], '?native-taskmanager=1');
	await runtime.startBoot();
	assert.equal(runtime.ready('taskmanager'), false);
	assert.equal(await runtime.launch(['other']), false);
	await Promise.all([runtime.launch(['taskmanager', 'a']), runtime.launch(['taskmanager', 'b'])]);
	assert.deepEqual(launches, [['taskmanager', 'a'], ['taskmanager', 'b']]);
	const oldSend = send;
	await runtime.viewClosed('taskmanager');
	assert.equal(stopped, 1);
	assert.equal(runtime.ready('taskmanager'), false);
	oldSend('stale', 1);
	await runtime.launch(['taskmanager', 'c']);
	oldSend('stale', 2);
	send('fresh', 3);
	assert.deepEqual(events.filter(e => e[0] === 'send'), [['send', 'taskmanager', {type: 'fresh', payload: 3}]]);
	await runtime.dispose();
	assert.equal(stopped, 2);
});

test('native views forward explicit GTK identity with actual executable', async () => {
	const { runtime, events } = fixture([descriptor('taskmanager',async host=>{
		await host.openView({iconName:'org.xfce.taskmanager',desktopId:'xfce4-taskmanager'});
		return {dispose(){}};
	},{startup:'on-demand',replaces:['xfce4-taskmanager']})], '?native-taskmanager=1');
	await runtime.launch(['/usr/bin/xfce4-taskmanager']);
	assert.deepEqual(events.find(e=>e[0]==='open'),['open','taskmanager',{iconName:'org.xfce.taskmanager',desktopId:'xfce4-taskmanager',program:'/usr/bin/xfce4-taskmanager'}]);
	await runtime.dispose();
});

test('isolated GTK settings receives the actual process environment', async()=>{
	const {runtime,events}=fixture([descriptor('taskmanager',async host=>{
		await host.openView({ignoreXsettings:true});return {dispose(){}};
	},{startup:'on-demand'})],'?native-taskmanager=1',{HOME:'/home/guest'});
	await runtime.launch(['taskmanager'],{XDG_CONFIG_HOME:'/tmp/private'});
	assert.deepEqual(events.find(e=>e[0]==='open')[2],{ignoreXsettings:true,program:'taskmanager',settingsEnvironment:{HOME:'/home/guest',XDG_CONFIG_HOME:'/tmp/private'}});
	await runtime.dispose();
});

test('native view forwards GtkWindowPosition center without inventing coordinates',async()=>{
	const {runtime,events}=fixture([descriptor('appfinder',async host=>{
		await host.openView({position:'center',width:580,height:108});return {dispose(){}};
	},{startup:'on-demand'})],'?native-appfinder=1');
	await runtime.launch(['appfinder']);
	assert.deepEqual(events.find(e=>e[0]==='open')[2],{position:'center',width:580,height:108,program:'appfinder'});
	await runtime.dispose();
});

test('a real GUI view-open failure rejects launch and cleans the failed instance',async()=>{
	const {runtime,adapter,events}=fixture([descriptor('taskmanager',async host=>{
		await host.openView({title:'Task Manager'});
		return {dispose(){throw Error('must never install a failed handle');}};
	},{startup:'on-demand'})],'?native-taskmanager=1');
	adapter.openView=async()=>{throw Error('WM refused native toplevel');};
	await assert.rejects(runtime.launch(['taskmanager']),/WM refused native toplevel/);
	assert.equal(runtime.ready('taskmanager'),false);
	assert.deepEqual(events.filter(event=>event[0]==='close'),[['close','taskmanager']]);
	await runtime.dispose();
});

test('failed boot rolls back previously started components and never reports readiness', async () => {
	let stopped = 0;
	const { runtime } = fixture([
		descriptor('notifyd', () => ({dispose() { stopped++; }})),
		descriptor('panel', () => { throw Error('startup failed'); }),
	], '?native-notifyd=1&native-panel=1');
	await assert.rejects(runtime.startBoot(), /startup failed/);
	assert.equal(runtime.ready('panel'), false);
	assert.equal(runtime.ready('notifyd'), false);
	assert.equal(stopped, 1);
});

test('independent settings launches receive exact WM geometry before disposal', async () => {
	const order = [];
	const { runtime, events } = fixture([descriptor('settings', async (host, ctx) => {
		order.push(['start',ctx.id,ctx.portId,ctx.argv]);
		await host.openView({title: ctx.argv[0]});
		return {
			beforeClose(geometry) { order.push(['geometry',ctx.id,geometry]); },
			dispose() { order.push(['dispose',ctx.id]); },
		};
	}, {startup:'on-demand',instancePolicy:'per-launch',replaces:['manager','appearance']})], '?native-settings=1');
	await runtime.launch(['manager']);
	await runtime.launch(['appearance']);
	assert.deepEqual(runtime.instances('settings'), ['settings:1','settings:2']);
	assert.deepEqual(events.filter(e=>e[0]==='open').map(e=>e[1]), ['settings:1','settings:2']);
	await assert.rejects(runtime.viewClosed('settings:1'), /geometry required/);
	assert.equal(runtime.instances('settings').length,2);
	const geometry={width:640,height:480,maximized:false,fullscreen:false};
	await runtime.viewClosed('settings:1',geometry);
	assert.deepEqual(order.slice(-2), [['geometry','settings:1',geometry],['dispose','settings:1']]);
	assert.deepEqual(runtime.instances('settings'), ['settings:2']);
	await runtime.dispose();
});
test('persistent service remains alive after view closes', async () => {
	let closed=0, stopped=0;
	const { runtime } = fixture([descriptor('appfinder', () => ({
		beforeClose() { closed++; }, dispose() { stopped++; }
	}), {startup:'on-demand',closePolicy:'keep-running',busNames:['org.xfce.Appfinder']})], '?native-appfinder=1');
	await runtime.launch(['appfinder']);
	await runtime.viewClosed('appfinder',{width:400,height:300,maximized:true,fullscreen:false});
	assert.equal(closed,1); assert.equal(stopped,0); assert.equal(runtime.ready('appfinder'),true);
	await runtime.dispose(); assert.equal(stopped,1);
});

test('a handle close policy overrides the descriptor when its view closes', async () => {
	let stopped=0, policy='keep-running';
	const { runtime } = fixture([descriptor('appfinder', () => ({
		get closePolicy() { return policy; }, launch() {}, dispose() { stopped++; }
	}), {startup:'on-demand',closePolicy:'keep-running'})], '?native-appfinder=1');
	await runtime.launch(['appfinder']);
	await runtime.viewClosed('appfinder');
	assert.equal(stopped,0); assert.equal(runtime.ready('appfinder'),true);
	policy='dispose';
	await runtime.viewClosed('appfinder');
	assert.equal(stopped,1); assert.equal(runtime.ready('appfinder'),false);
	await runtime.dispose();
});

test('phased startup is idempotent and never starts disabled services', async () => {
	const order = [];
	const { runtime } = fixture([
		descriptor('notifyd', () => { order.push('notifyd'); return {dispose(){}}; }),
		descriptor('session', () => { order.push('session'); return {dispose(){}}; }),
	], '?native-notifyd=1&native-session=0');
	assert.equal(await runtime.startService('session'), false);
	assert.equal(await runtime.startService('notifyd'), true);
	await runtime.startBoot();
	assert.deepEqual(order,['notifyd']);
	await runtime.dispose();
});

test('CLI invocations keep real child identity and never create GUI handles',async()=>{
	const seen=[];
	const {runtime,registry}=fixture([descriptor('fastfetch',()=>{throw Error('unexpected GUI startup')},{
		startup:'on-demand',cli:{names:['fastfetch'],async run(io){
			seen.push([io.pid,io.argv,io.cwd,io.env.LANG]);
			await io.stdout(new Uint8Array([42]));return {code:7};
		}},
	})],'?native-fastfetch=1');
	const bytes=[];
	const invoke={pid:42,argv:['/usr/bin/fastfetch','--json'],cwd:'/tmp',env:{LANG:'C'},stdin:(async function*(){})(),stdout:async b=>bytes.push(...b),stderr:async()=>{},isatty:()=>false,terminalSize:()=>undefined,signal:new AbortController().signal,onSignal:()=>()=>{}};
	assert.deepEqual(registry.metadata('?native-fastfetch=1')[0].cliNames,['fastfetch']);
	assert.deepEqual(await runtime.runCli(invoke),{code:7});
	assert.deepEqual(seen,[[42,invoke.argv,'/tmp','C']]);
	assert.deepEqual(bytes,[42]);
	assert.equal(runtime.ready('fastfetch'),false);
	await assert.rejects(runtime.runCli({...invoke,pid:0}),/allocated kernel PID/);
	await assert.rejects(runtime.launch(['fastfetch']),/kernel invocation/);
	await runtime.dispose();
});

test('openView returns the adapter WM identity rather than the worker instance key',async()=>{
	const ids=[];
	const {runtime,adapter}=fixture([descriptor('xfdesktop-settings',async(host,ctx)=>{
		ids.push([ctx.instanceId,await host.openView()]);
		return {dispose(){}};
	},{startup:'on-demand',instancePolicy:'per-launch'})],'?native-xfdesktop-settings=1');
	let next=30;
	adapter.openView=async()=> 'vo-window-'+(++next);
	await runtime.launch(['xfdesktop-settings']);
	await runtime.launch(['xfdesktop-settings']);
	assert.deepEqual(ids,[['xfdesktop-settings:1','vo-window-31'],['xfdesktop-settings:2','vo-window-32']]);
	await runtime.dispose();
});

test('session client launcher delegates actual guest PID and tracks native handle lifecycle',async()=>{
	let launch,started=0,stopped=0;
	const {runtime,adapter}=fixture([
		descriptor('session',async host=>{
			launch=host.launchSessionClient;
			const native=await launch(['panel']);
			assert.equal(native.kind,'native');await native.ready;
			return {dispose(){}};
		}),
		descriptor('panel',async()=>{started++;return {dispose(){stopped++;}};}),
	],'?native-session=1&native-panel=1');
	adapter.spawnGuest=async(argv,options)=>{assert.deepEqual(argv,['xfsettingsd']);assert.deepEqual(options,{cwd:'/tmp',env:{}});return 91;};
	await runtime.startService('session');
	assert.deepEqual(await launch(['xfsettingsd'],{cwd:'/tmp'}),{kind:'guest',pid:91});
	const client=await launch(['panel']);
	await client.ready;
	let exits=0;client.lifecycle.onExit(()=>exits++);
	await client.lifecycle.stop();
	assert.equal(exits,1);assert.equal(stopped,1);
	await runtime.startBoot();assert.equal(started,1);
	const next=await launch(['panel']);await next.ready;
	await client.lifecycle.stop();assert.equal(stopped,1);
	await next.lifecycle.stop();assert.equal(stopped,2);
	await runtime.dispose();
});
test('boot modal ready and close bypass the service startup serial queue',async()=>{
	const seen=[];
	let runtime;
	const setup=fixture([descriptor('session',async host=>{
		let finish;
		const chosen=new Promise(resolve=>finish=resolve);
		const modal=await host.openBootModal({title:'Choose',modal:true,kind:'popup',resizable:false},{
			receive(message){seen.push(message.type);if(message.type==='ready')finish();},
			cancel(){seen.push('cancel');finish();},
		});
		await chosen;await modal.close();return {dispose(){}};
	})],'?native-session=1');
	runtime=setup.runtime;
	setup.adapter.openView=async id=>{await runtime.receive(id,{type:'ready'});};
	await runtime.startService('session');
	assert.deepEqual(seen,['ready']);
	assert.equal(runtime.ready('session'),true);
	await runtime.dispose();
});
test('disposing startup cancels the pending modal before waiting on queues',async()=>{
	let opened;const mounting=new Promise(resolve=>opened=resolve);
	let cancelled=0;
	const {runtime,adapter}=fixture([descriptor('session',async host=>{
		let finish;const waiting=new Promise(resolve=>finish=resolve);
		await host.openBootModal({title:'Choose',modal:true,kind:'popup',resizable:false},{
			receive(){},cancel(){cancelled++;finish();},
		});
		await waiting;return {dispose(){}};
	})],'?native-session=1');
	adapter.openView=async()=>opened();
	const start=runtime.startService('session');void start.catch(()=>{});
	await mounting;await runtime.dispose();
	await assert.rejects(start,/disposed/);
	assert.equal(cancelled,1);
});

test('CLI predicates preserve ordinary GUI launch and disabled or nonmatching wasm routes',async()=>{
	let launched=0;
	const {registry,runtime}=fixture([
		descriptor('xfwm4-settings',()=>{launched++;return {dispose(){}};},{
			startup:'on-demand',view:()=>{},cli:{names:['xfwm4-settings'],matches:argv=>argv.includes('--version'),async run(){return {code:0};}},
		}),
		descriptor('fastfetch',()=>{throw Error('not a GUI');},{
			startup:'on-demand',cli:{names:['fastfetch'],matches:argv=>argv.includes('--json'),async run(){return {code:0};}},
		}),
	],'?native-xfwm4-settings=1&native-fastfetch=1');
	assert.equal(registry.route('?native-xfwm4-settings=1',['/usr/bin/xfwm4-settings','--version']),'cli');
	assert.equal(registry.route('?native-xfwm4-settings=1',['xfwm4-settings']),'gui');
	assert.equal(registry.route('?native-xfwm4-settings=0', ['xfwm4-settings','--version']),'wasm');
	assert.equal(registry.route('?native-fastfetch=1',['fastfetch']),'wasm');
	assert.equal(await runtime.launch(['fastfetch']),false);
	await runtime.launch(['xfwm4-settings']);assert.equal(launched,1);
	await assert.rejects(runtime.launch(['xfwm4-settings','--version']),/kernel invocation/);
	await runtime.dispose();
});

test('kernel registers each native controller once, not each view or relaunch',async()=>{
	const seen=[];
	const {runtime,adapter}=fixture([descriptor('taskmanager',async(host,ctx)=>{
		seen.push(['start',ctx.pid,ctx.argv]);await host.openView();
		return {launch(){seen.push(['launch']);},dispose(){seen.push(['dispose']);}};
	},{startup:'on-demand',closePolicy:'keep-running',replaces:['xfce4-taskmanager']})],'?native-taskmanager=1');
	adapter.registerProcess=async(id,argv)=>{seen.push(['register',id,argv]);return 101;};
	adapter.unregisterProcess=async(...args)=>seen.push(['unregister',...args]);
	await runtime.launch(['xfce4-taskmanager']);await runtime.viewClosed('taskmanager');await runtime.launch(['xfce4-taskmanager']);
	assert.deepEqual(seen,[['register','taskmanager',['xfce4-taskmanager']],['start',101,['xfce4-taskmanager']],['launch']]);
	await runtime.processExited('taskmanager',101,0,15);
	assert.deepEqual(seen.at(-1),['dispose']);assert.equal(runtime.ready('taskmanager'),false);
	await runtime.dispose();
});
test('kernel process registration unwinds on startup failure and normal exit',async()=>{
	const released=[];
	const {runtime,adapter}=fixture([
		descriptor('panel',()=>{throw Error('failed');},{startup:'on-demand'}),
		descriptor('taskmanager',()=>({dispose(){}}),{startup:'on-demand'})
	],'?native-panel=1&native-taskmanager=1');
	adapter.registerProcess=async id=>id==='panel'?102:103;
	adapter.unregisterProcess=async(...args)=>released.push(args);
	await assert.rejects(runtime.launch(['panel']),/failed/);
	await runtime.launch(['taskmanager']);await runtime.viewClosed('taskmanager');await runtime.dispose();
	assert.deepEqual(released,[['panel',102,1,0],['taskmanager',103,0,0]]);
});

test('native launch returns actual PID and scopes guest services until controller exit',async()=>{
	const seen=[];
	const {runtime,adapter}=fixture([descriptor('taskmanager',(_host,ctx)=>{
		seen.push(['start',ctx.services.marker,ctx.pid]);return {dispose(){seen.push(['dispose']);}};
	},{startup:'on-demand'})],'?native-taskmanager=1');
	adapter.registerProcess=async()=>321;
	adapter.scopeProcessServices=(pid,shared)=>({services:{...shared,marker:pid},dispose(){seen.push(['scope dispose']);}});
	adapter.unregisterProcess=async()=>seen.push(['unregister']);
	assert.deepEqual(await runtime.launchInstance(['taskmanager']),{instanceId:'taskmanager',pid:321});
	await runtime.viewClosed('taskmanager');
	assert.deepEqual(seen,[['start',321,321],['dispose'],['unregister'],['scope dispose']]);
});

test('native boot and per-launch environments use the actual desktop XDG order without global mutation',async()=>{
	const seen=[],scopeReleases=[];
	const {runtime,adapter}=fixture([
		descriptor('panel',(_host,ctx)=>{seen.push(['panel',ctx.env,ctx.services.env]);return {dispose(){}};}),
		descriptor('appfinder',(_host,ctx)=>{seen.push(['appfinder',ctx.env,ctx.services.env]);return {dispose(){}};},{startup:'on-demand',instancePolicy:'per-launch'}),
	],'?native-panel=1&native-appfinder=1',{HOME:'/home/user',XDG_DATA_DIRS:'/usr/share',LANG:'C.UTF-8'});
	adapter.desktopEnvironment={XDG_DATA_DIRS:'/home/user/.local/share/vibeos:/usr/local/share:/usr/share'};
	let pid=100;
	adapter.registerProcess=async()=>++pid;
	adapter.scopeProcessServices=(pid,shared,env)=>{
		assert.equal(Object.isFrozen(env),true);
		return {services:{...shared,env},dispose(){scopeReleases.push(pid);}};
	};
	await runtime.startBoot();
	await runtime.launch(['appfinder'],{LANG:'de_DE.UTF-8',XDG_DATA_DIRS:'/custom:/usr/share'});
	await runtime.launch(['appfinder']);
	assert.deepEqual(seen.map(([id,env])=>[id,env.LANG,env.XDG_DATA_DIRS]),[
		['panel','C.UTF-8',adapter.desktopEnvironment.XDG_DATA_DIRS],
		['appfinder','de_DE.UTF-8','/custom:/usr/share'],
		['appfinder','C.UTF-8',adapter.desktopEnvironment.XDG_DATA_DIRS],
	]);
	assert(seen.every(([,env,servicesEnv])=>env===servicesEnv));
	assert.equal(adapter.services.env.XDG_DATA_DIRS,'/usr/share');
	await runtime.dispose();assert.deepEqual(scopeReleases,[103,102,101]);
});
test('session boot clients receive installed SM environment, inherited desktop directories and explicit overrides',async()=>{
	let launch,release,guestOptions;const seen=[];
	const {runtime,adapter}=fixture([
		descriptor('session',async(host,ctx)=>{
			launch=host.launchSessionClient;
			release=await host.installSessionEnvironment({SESSION_MANAGER:'sm',ICEAUTHORITY:'/tmp/auth'});
			const client=await launch(['panel'],{env:{LANG:'C'}});await client.ready;
			return {dispose(){release();}};
		}),
		descriptor('panel',(_host,ctx)=>{seen.push(ctx.env);return {dispose(){}};}),
	],'?native-session=1&native-panel=1');
	adapter.desktopEnvironment={XDG_DATA_DIRS:'/mirror:/usr/local/share:/usr/share'};
	let removed=0;adapter.installSessionEnvironment=async()=>()=>removed++;
	adapter.spawnGuest=async(_argv,options)=>{guestOptions=options;return 90;};
	await runtime.startService('session');
	assert.deepEqual(seen[0],{XDG_DATA_DIRS:adapter.desktopEnvironment.XDG_DATA_DIRS,SESSION_MANAGER:'sm',ICEAUTHORITY:'/tmp/auth',LANG:'C'});
	await launch(['xfsettingsd'],{cwd:'/tmp',env:{LANG:'C.UTF-8'}});
	assert.deepEqual(guestOptions,{cwd:'/tmp',env:{XDG_DATA_DIRS:adapter.desktopEnvironment.XDG_DATA_DIRS,SESSION_MANAGER:'sm',ICEAUTHORITY:'/tmp/auth',LANG:'C.UTF-8'}});
	await runtime.dispose();assert.equal(removed,1);
});
test('native CLI services retain only the actual invocation environment',async()=>{
	const {runtime,adapter}=fixture([descriptor('fastfetch',()=>{throw Error('unexpected GUI');},{
		startup:'on-demand',cli:{names:['fastfetch'],async run(io,services){
			assert.deepEqual(services.env,{LANG:'C'});assert.equal(services.env.HOME,undefined);
			assert.equal(services.env.XDG_DATA_DIRS,undefined);return {code:0};
		}},
	})],'?native-fastfetch=1');
	adapter.desktopEnvironment={XDG_DATA_DIRS:'/mirror:/usr/share'};
	let scoped;adapter.scopeProcessServices=(pid,shared,env)=>{scoped=env;return {services:shared,dispose(){}};};
	const io={pid:42,argv:['fastfetch'],env:{LANG:'C'}};
	assert.deepEqual(await runtime.runCli(io),{code:0});assert.deepEqual(scoped,io.env);await runtime.dispose();
});

test('native process dark preference forwarded by instance identity',async()=>{
	const seen=[],hosts=[];
	const {runtime,adapter}=fixture([descriptor('appfinder',async(host,ctx)=>{
		hosts.push(host);await host.setPreferDark(true);await host.openView({preferDark:true});
		return {dispose(){},receive:()=>host.setPreferDark(false)};
	},{startup:'on-demand',instancePolicy:'per-launch'})],'?native-appfinder=1');
	adapter.setPreferDark=async(id,value)=>{seen.push(['theme',id,value]);};
	adapter.openView=async(id,options)=>{seen.push(['view',id,options.preferDark]);};
	const first=await runtime.launchInstance(['appfinder']);const second=await runtime.launchInstance(['appfinder']);
	await runtime.receive(first.instanceId,{type:'light'});
	assert.deepEqual(seen,[['theme',first.instanceId,true],['view',first.instanceId,true],['theme',second.instanceId,true],['view',second.instanceId,true],['theme',first.instanceId,false]]);
	await runtime.dispose();
	await assert.rejects(hosts[0].setPreferDark(true),/Native port is stopped/);
});

const cliIo=(pid,signal=new AbortController().signal)=>({pid,argv:['taskmanager'],cwd:'/tmp',env:{LANG:'C'},signal,stdout:async()=>{},stderr:async()=>{}});
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};

test('CLI GUI uses the allocated PID, independent instances, actual IO and one close callback',async()=>{
	const open=new Map(),callbacks=[],scopes=[],sent=[];
	const {runtime,adapter}=fixture([descriptor('taskmanager',()=>assert.fail('GUI registration'),{
		startup:'on-demand',view:()=>{},cli:{names:['taskmanager'],async run(io,services,view){
			assert.equal(services.pid,io.pid);
			const done=deferred();open.set(io.pid,{done,view});
			await view.open({title:'CLI '+io.pid},m=>{callbacks.push([io.pid,m.type]);view.send('reply',m.payload);},()=>{callbacks.push([io.pid,'closed']);done.resolve();});
			await done.promise;
			await io.stdout(Uint8Array.of(io.pid));return {code:0};
		}}
	})],'?native-taskmanager=1');
	adapter.registerProcess=adapter.unregisterProcess=()=>assert.fail('second process');
	adapter.scopeProcessServices=(pid,shared)=>({services:{...shared,pid},dispose(){scopes.push(pid);}});
	const mounted=new Map(),ready=deferred();
	adapter.openView=async(id,options,port,pid)=>{assert.equal(id,'cli:'+pid);assert.equal(port,'taskmanager');assert.equal(options.program,'taskmanager');mounted.set(id,pid);if(mounted.size===2)ready.resolve();};
	adapter.closeView=async id=>{assert.ok(mounted.delete(id));};
	adapter.send=(id,message)=>sent.push([id,message]);
	const output=[];
	const one=runtime.runCli({...cliIo(41),stdout:async b=>output.push(...b)});
	const two=runtime.runCli({...cliIo(42),stdout:async b=>output.push(...b)});
	await ready.promise;
	await assert.rejects(runtime.runCli(cliIo(41)),/Duplicate/);
	assert.deepEqual(runtime.instances('taskmanager'),[]);
	await runtime.receive('cli:42',{type:'click',payload:2});
	await runtime.receive('cli:41',{type:'key',payload:1});
	await Promise.all([runtime.viewClosed('cli:42'),runtime.viewClosed('cli:42')]);
	assert.deepEqual(await two,{code:0});
	await runtime.receive('cli:42',{type:'stale'});
	open.get(42).view.send('stale');
	assert.equal(mounted.size,1);
	await runtime.viewClosed('cli:41');
	assert.deepEqual(await one,{code:0});
	assert.deepEqual(callbacks,[[42,'click'],[41,'key'],[42,'closed'],[41,'closed']]);
	assert.deepEqual(sent,[['cli:42',{type:'reply',payload:2}],['cli:41',{type:'reply',payload:1}]]);
	assert.deepEqual(output,[42,41]);assert.deepEqual(scopes,[42,41]);
	assert.equal(mounted.size,0);await runtime.dispose();
});

test('CLI GUI cleanup after return, failure, abort during mount and runtime disposal',async()=>{
	for(const mode of ['return','error','open-error','abort','dispose']){
		const entered=deferred(),releaseOpen=deferred(),controller=new AbortController();
		let closes=0,disposed=0,notified=0,sends=0;
		let host;
		const {runtime,adapter}=fixture([descriptor('taskmanager',()=>assert.fail('GUI registration'),{
			startup:'on-demand',view:()=>{},cli:{names:['taskmanager'],async run(_io,_services,view){
				host=view;
				await view.open({},()=>assert.fail('stale receive'),()=>{notified++;});
				if(mode==='return'){await view.close();return {code:3};}
				if(mode==='error')throw Error('command error');
				await new Promise(()=>{});return {code:0};
			}}
		})],'?native-taskmanager=1');
		adapter.scopeProcessServices=(_pid,services)=>({services,dispose(){disposed++;}});
		adapter.openView=async()=>{entered.resolve();if(mode==='open-error')throw Error('mount error');if(mode==='abort')await releaseOpen.promise;};
		adapter.closeView=async()=>{closes++;};
		adapter.send=()=>{sends++;};
		const running=runtime.runCli(cliIo(43,controller.signal));
		const observed=running.then(value=>({value}),error=>({error}));
		await entered.promise;
		if(mode==='abort'){controller.abort(Error('kernel reaped'));releaseOpen.resolve();}
		if(mode==='dispose')await runtime.dispose();
		const result=await observed;
		if(mode==='return')assert.deepEqual(result.value,{code:3});
		else assert.match(String(result.error),/command error|mount error|kernel reaped|runtime is disposed/);
		assert.equal(closes,1,mode);assert.equal(disposed,1,mode);
		assert.equal(notified,0,mode);
		await runtime.receive('cli:43',{type:'stale'});await runtime.viewClosed('cli:43');
		host.send('stale');assert.equal(sends,0,mode);
		await assert.rejects(host.open({},()=>{},()=>{}),/stopped/);
		await runtime.dispose();
	}
});


test('CLI without a real page display receives undefined view and preserves its result',async()=>{
	const {runtime,adapter}=fixture([descriptor('taskmanager',()=>assert.fail('GUI registration'),{
		startup:'on-demand',view:()=>{},cli:{names:['taskmanager'],async run(io,services,view){
			assert.equal(view,undefined);assert.equal(io.pid,44);assert.equal(services.env.LANG,'C');
			return {code:1};
		}}
	})],'?native-taskmanager=1');
	adapter.cliDisplayAvailable=false;
	adapter.openView=()=>assert.fail('no display');adapter.closeView=()=>assert.fail('no display');
	adapter.registerProcess=()=>assert.fail('no second process');
	assert.deepEqual(await runtime.runCli(cliIo(44)),{code:1});
	await runtime.dispose();
});

test('only declared boolean opt-ins of enabled ports cross the session boundary',()=>{
	const registry=new NativePortRegistry([
		descriptor('taskmanager',()=>{},{optInKeys:['taskmanager-identify']}),
		descriptor('terminal',()=>{},{optInKeys:['terminal-feature']}),
	]);
	const page=new URLSearchParams('taskmanager-identify=1&terminal-feature=1&taskmanager-other=1');
	const enabled=new URLSearchParams('wm=1&native-taskmanager=1&native-terminal=0');
	registry.forwardOptIns(page,enabled);
	assert.equal(enabled.toString(),'wm=1&native-taskmanager=1&native-terminal=0&taskmanager-identify=1');
	const disabled=new URLSearchParams('wm=1&native-taskmanager=0&native-terminal=0');
	registry.forwardOptIns(page,disabled);
	assert.equal(disabled.toString(),'wm=1&native-taskmanager=0&native-terminal=0');
	const zero=new URLSearchParams('wm=1&native-taskmanager=1&native-terminal=0');
	registry.forwardOptIns(new URLSearchParams('taskmanager-identify=0'),zero);
	assert.equal(zero.toString(),'wm=1&native-taskmanager=1&native-terminal=0');
	assert.throws(()=>new NativePortRegistry([descriptor('taskmanager',()=>{},{optInKeys:['native-all']})]),/opt-in/);
	assert.throws(()=>new NativePortRegistry([descriptor('taskmanager',()=>{},{optInKeys:['taskmanager-identify','taskmanager-identify']})]),/opt-in/);
});

test('logout capabilities belong only to live session, release is idempotent and explicit hints forwarded',async()=>{
 let host,other,grabCount=0,releases=0;
 const pixels=Uint8Array.of(7,8,9,255);
 const {runtime,adapter,events}=fixture([
  descriptor('session',async h=>{host=h;return {dispose(){}};},{startup:'on-demand'}),
  descriptor('taskmanager',async h=>{other=h;return {dispose(){}};},{startup:'on-demand'}),
 ],'?native-session=1&native-taskmanager=1');
 adapter.tryGrabLogoutKeyboard=async(id,target)=>{assert.equal(id,'session');assert.equal(target,'hidden');grabCount++;if(grabCount===1)return;return ()=>{releases++;};};
 adapter.captureRootWindow=async id=>{assert.equal(id,'session');return {width:1,height:1,rgba:pixels,displayName:'Broadway'};};
 await runtime.launch(['session']);await runtime.launch(['taskmanager']);
 assert.equal(other.tryGrabLogoutKeyboard,undefined);assert.equal(other.captureRootWindow,undefined);assert.equal(other.encodeScaledRootPng,undefined);
 assert.equal(await host.tryGrabLogoutKeyboard('hidden'),undefined);
 const release=await host.tryGrabLogoutKeyboard('hidden');assert.ok(release);await release();await release();assert.equal(releases,1);
 const shot=await host.captureRootWindow();assert.deepEqual(shot.rgba,pixels);
 const png=await host.encodeScaledRootPng(shot,1,1);assert.deepEqual([...png.slice(0,8)],[137,80,78,71,13,10,26,10]);
 await host.openView({kind:'window',decorated:false,keepAbove:true});assert.deepEqual(events.find(e=>e[0]==='open'),['open','session',{kind:'window',decorated:false,keepAbove:true,program:'session'}]);
 await runtime.dispose();assert.equal(await host.tryGrabLogoutKeyboard('hidden'),undefined);assert.equal(await host.captureRootWindow(),undefined);
 await assert.rejects(host.encodeScaledRootPng(shot,1,1),/stopped/);
});

test('setTitle delegates live native frame updates without creating a new view',async()=>{
 let host;
 const {runtime,adapter,events}=fixture([descriptor('terminal',async h=>{host=h;await h.openView({title:'Terminal'});return {dispose(){}};},{startup:'on-demand'})],'?native-terminal=1');
 adapter.setTitle=async(id,title)=>events.push(['title',id,title]);
 await runtime.launch(['terminal']);await host.setTitle('user@guest: ~');assert.deepEqual(events.filter(e=>e[0]==='title'),[['title','terminal','user@guest: ~']]);
 assert.equal(events.filter(e=>e[0]==='open').length,1);await runtime.dispose();await assert.rejects(host.setTitle('stale'),/stopped/);
});

test('boot process capability belongs only to registered session and explicit manager invocation is separate',async()=>{
	let boot,other,cli=0;
	const {runtime,adapter}=fixture([
		descriptor('session',async(_,ctx)=>{boot=ctx;return {dispose(){},launch(){assert.fail('manager CLI routed to singleton')}};},{
			replaces:['xfce4-session','xfce4-session-logout'],bootArgv:['xfce4-session'],cli:{names:['xfce4-session'],async run(io){cli++;assert.equal(io.pid,77);return {code:0};}}
		}),
		descriptor('taskmanager',async(_,ctx)=>{other=ctx;return {dispose(){}};},{startup:'on-demand'}),
	],'?native-session=1&native-taskmanager=1',{HOME:'/home/user'});
	adapter.registerProcess=async id=>id==='session'?42:43;
	const process={pid:42,async stdout(){},async stderr(){},async setSignalDisposition(){},async exit(){}};
	adapter.bootProcess=(id,pid)=>{assert.deepEqual([id,pid],['session',42]);return process;};
	await runtime.startService('session');
	await runtime.launch(['taskmanager']);
	assert.equal(boot.process,process);assert.equal(other.process,undefined);
	assert.deepEqual(boot.argv,['xfce4-session']);
	assert.deepEqual(await runtime.runCli({...cliIo(77),argv:['xfce4-session','--version']}),{code:0});
	assert.equal(cli,1);
	assert.equal(runtime.ready('session'),true);
	await runtime.dispose();
});

test('panel catalog environment is scoped to native panel and delegated WASM panel, not Appfinder',async()=>{
	const dirs='/home/user/.local/share/vibeos:/usr/local/share:/usr/share';
	for(const enabled of [false,true]){
		const seen=[],spawned=[];let launch;
		const env={XDG_DATA_DIRS:'/usr/share',HOME:'/home/user'};
		const {runtime,adapter}=fixture([
			descriptor('session',async host=>{launch=host.launchSessionClient;return {dispose(){}};}),
			descriptor('panel',(_host,ctx)=>{seen.push(['panel',ctx.env.XDG_DATA_DIRS,ctx.services.env.XDG_DATA_DIRS]);return {dispose(){}};},{replaces:['xfce4-panel']}),
			descriptor('appfinder',(_host,ctx)=>{seen.push(['appfinder',ctx.env.XDG_DATA_DIRS,ctx.services.env.XDG_DATA_DIRS]);return {dispose(){}};},{startup:'on-demand'}),
		], '?native-session=1&native-appfinder=1&native-panel='+Number(enabled),env);
		adapter.panelDataDirs=dirs;
		adapter.spawnGuest=async(argv,options)=>{spawned.push([argv,options.env]);return 91;};
		await runtime.startService('session');
		const client=await launch(['/usr/bin/xfce4-panel'],{env:{LANG:'C'}});
		if(enabled){assert.equal(client.kind,'native');await client.ready;}
		else{assert.equal(client.kind,'guest');assert.deepEqual(spawned,[ [['/usr/bin/xfce4-panel'],{...env,LANG:'C',XDG_DATA_DIRS:dirs}] ]);}
		await runtime.startBoot();
		await runtime.launch(['appfinder']);
		assert.deepEqual(seen,enabled?[['panel',dirs,dirs],['appfinder','/usr/share','/usr/share']]:[['appfinder','/usr/share','/usr/share']]);
		assert.equal(env.XDG_DATA_DIRS,'/usr/share');
		await runtime.dispose();
	}
});

test('CLI view close hands the WM geometry to the command and drops a malformed one',async()=>{
	const seen=[];
	const {runtime}=fixture([descriptor('taskmanager',()=>assert.fail('GUI registration'),{
		startup:'on-demand',view:()=>{},cli:{names:['taskmanager'],async run(io,services,view){
			const done=deferred();
			await view.open({title:'CLI'},()=>{},geometry=>{seen.push(geometry);done.resolve();});
			await done.promise;return {code:0};
		}}
	})],'?native-taskmanager=1');
	const one=runtime.runCli(cliIo(51));
	await new Promise(resolve=>setTimeout(resolve,0));
	await runtime.viewClosed('cli:51',{width:640,height:530,maximized:false,fullscreen:false});
	assert.deepEqual(await one,{code:0});
	const two=runtime.runCli(cliIo(52));
	await new Promise(resolve=>setTimeout(resolve,0));
	await runtime.viewClosed('cli:52',{width:-1,height:530,maximized:false,fullscreen:false});
	assert.deepEqual(await two,{code:0});
	assert.deepEqual(seen,[{width:640,height:530,maximized:false,fullscreen:false},undefined]);
	await runtime.dispose();
});

test('multi-window CLI modal replies bypass an awaiting action and WM-close cancel retains the view',{timeout:10000},async()=>{
	const ready=deferred(),done=deferred(),sent=[],mounted=new Set(),order=[];
	let answer,window;
	const {runtime,adapter}=fixture([descriptor('taskmanager',()=>assert.fail('GUI registration'),{
		startup:'on-demand',view:()=>{},cli:{names:['taskmanager'],async run(_io,_services,view){
			const ask=async type=>{answer=deferred();window.send(type);return answer.promise;};
			window=await view.openWindow({title:'multi'},async m=>{
				if(m.type==='answer'){answer.resolve(m.payload);return;}
				if(m.type==='directory'){order.push('directory');return;}
				if(m.type==='save'){order.push('save-start');await ask('save-prompt');order.push('save-end');return;}
				order.push(m.type);
			},async()=>{if(await ask('close-prompt')){await window.close();done.resolve();}},['answer','directory']);
			ready.resolve();await done.promise;return {code:0};
		}}
	})],'?native-taskmanager=1');
	adapter.openView=async id=>{mounted.add(id);};adapter.closeView=async id=>{mounted.delete(id);};
	adapter.send=(id,message)=>sent.push([id,message.type]);
	const running=runtime.runCli(cliIo(45));
	try{
		await ready.promise;const id=window.id;
		const waitFor=async(type,n=1)=>{for(let i=0;i<100;i++){if(sent.filter(([,t])=>t===type).length>=n)return;await new Promise(r=>setTimeout(r,5));}assert.fail('missing '+type);};
		const saving=runtime.receive(id,{type:'save'});await waitFor('save-prompt');
		const normal=runtime.receive(id,{type:'normal'});
		await runtime.receive(id,{type:'directory'});
		assert.deepEqual(order,['save-start','directory']);
		await runtime.receive(id,{type:'answer',payload:true});await saving;await normal;
		assert.deepEqual(order,['save-start','directory','save-end','normal']);
		const edit=runtime.receive(id,{type:'edit'});
		const cancel=runtime.viewClosed(id);await edit;await waitFor('close-prompt');
		await runtime.receive(id,{type:'answer',payload:false});
		assert.equal(await cancel,false);assert.ok(mounted.has(id));assert.equal(order.at(-1),'edit');
		await runtime.receive(id,{type:'after-cancel'});assert.equal(order.at(-1),'after-cancel');
		const close=runtime.viewClosed(id);await waitFor('close-prompt',2);
		await runtime.receive(id,{type:'directory'});
		await runtime.receive(id,{type:'answer',payload:true});
		assert.equal(await close,true);assert.deepEqual(await running,{code:0});assert.equal(mounted.size,0);
	}finally{await runtime.dispose();}
});

test('keyed views: one process with several WM frames, routed messages, last close ends it',async()=>{
	let host,ctx,disposed=0;const received=[],closed=[];
	const {runtime,events}=fixture([descriptor('terminal',async(h,c)=>{
		host=h;ctx=c;await h.openKeyedView('1',{title:'Terminal 1'});
		return {receiveView(key,message){received.push([key,message]);},keyedViewClosed(key){closed.push(key);},dispose(){disposed++;}};
	},{startup:'on-demand',replaces:['xfce4-terminal']})],'?native-terminal=1');
	await runtime.launch(['xfce4-terminal']);
	await host.openKeyedView('2',{title:'Terminal 2'});
	assert.deepEqual(events.filter(e=>e[0]==='open').map(e=>[e[1],e[2].title,e[2].program]),[['terminal#1','Terminal 1','xfce4-terminal'],['terminal#2','Terminal 2','xfce4-terminal']]);
	ctx.sendView('2','data',7);ctx.sendView('9','data',8);
	await assert.rejects(host.openKeyedView('bad#key'),/Invalid native view key/);
	assert.deepEqual(events.filter(e=>e[0]==='send'),[['send','terminal#2',{type:'data',payload:7}]]);
	await runtime.receive('terminal#1',{type:'input',payload:1});
	await runtime.receive('terminal#9',{type:'input',payload:2});
	assert.deepEqual(received,[['1',{type:'input',payload:1}]]);
	await runtime.viewClosed('terminal#1');
	assert.deepEqual(closed,['1']);assert.equal(disposed,0);assert.equal(runtime.ready('terminal'),true);
	assert.deepEqual(events.filter(e=>e[0]==='close').map(e=>e[1]),['terminal#1']);
	await runtime.viewClosed('terminal#2');
	assert.deepEqual(closed,['1','2']);assert.equal(disposed,1);assert.equal(runtime.ready('terminal'),false);
});

test('keyed views close with their instance and keep a main view process alive',async()=>{
	let host,disposed=0;
	const {runtime,events}=fixture([descriptor('mousepad',async h=>{
		host=h;await h.openView({title:'main'});
		return {dispose(){disposed++;}};
	},{startup:'on-demand'})],'?native-mousepad=1');
	await runtime.launch(['mousepad']);
	await host.openKeyedView('a');await host.openKeyedView('b');
	// the main window closing leaves the process running for its other windows
	await runtime.viewClosed('mousepad');
	assert.equal(disposed,0);assert.equal(runtime.ready('mousepad'),true);
	await host.closeKeyedView('a');
	await runtime.dispose();
	assert.equal(disposed,1);
	assert.deepEqual(events.filter(e=>e[0]==='close').map(e=>e[1]),['mousepad#a','mousepad#b','mousepad']);
});

test('a keyed view that fails to open is released and not routed',async()=>{
	let host;const received=[];
	const {runtime,events,adapter}=fixture([descriptor('terminal',async h=>{host=h;return {receiveView(k,m){received.push(k);},dispose(){}};},{startup:'on-demand',replaces:['xfce4-terminal']})],'?native-terminal=1');
	await runtime.launch(['xfce4-terminal']);
	const open=adapter.openView;adapter.openView=async()=>{throw Error('WM refused');};
	await assert.rejects(host.openKeyedView('3'),/WM refused/);
	adapter.openView=open;
	await runtime.receive('terminal#3',{type:'x'});
	assert.deepEqual(received,[]);
	assert.deepEqual(events.filter(e=>e[0]==='close').map(e=>e[1]),['terminal#3']);
	await runtime.dispose();
});

test('a launch that exits without a window ends its registered process with the port exit code', async () => {
	let disposed = 0, started = 0;
	const port = descriptor('taskmanager', (host, ctx) => {
		started++;
		return ctx.argv.includes('--start-hidden') ? { exited: { code: 0 }, dispose() { disposed++; } } : { dispose() { disposed++; } };
	}, { startup: 'on-demand', replaces: ['xfce4-taskmanager'] });
	const { runtime, events, adapter } = fixture([port], '?native-taskmanager=1');
	let next = 40;
	adapter.registerProcess = async (id, argv) => { events.push(['register', id, [...argv]]); return next++; };
	adapter.unregisterProcess = async (id, pid, code, signal) => { events.push(['unregister', id, pid, code, signal]); };
	assert.deepEqual(await runtime.launchInstance(['xfce4-taskmanager', '--start-hidden']), { instanceId: 'taskmanager', pid: 40 });
	assert.equal(disposed, 1);
	assert.equal(runtime.ready('taskmanager'), false);
	assert.deepEqual(events.filter(e => e[0] === 'unregister'), [['unregister', 'taskmanager', 40, 0, 0]]);
	// The next ordinary launch starts a fresh instance.
	assert.deepEqual(await runtime.launchInstance(['xfce4-taskmanager']), { instanceId: 'taskmanager', pid: 41 });
	assert.equal(started, 2);
	assert.equal(runtime.ready('taskmanager'), true);
	// A running singleton receives the hidden launch instead.
	const launches = [];
	runtime.handles.get('taskmanager').handle.launch = argv => { launches.push([...argv]); };
	assert.deepEqual(await runtime.launchInstance(['xfce4-taskmanager', '--start-hidden']), { instanceId: 'taskmanager', pid: 41 });
	assert.deepEqual(launches, [['xfce4-taskmanager', '--start-hidden']]);
	await runtime.dispose();
});

test('an invalid no-window exit code is rejected and cleaned up', async () => {
	let disposed = 0;
	const port = descriptor('taskmanager', () => ({ exited: { code: 300 }, dispose() { disposed++; } }), { startup: 'on-demand', replaces: ['xfce4-taskmanager'] });
	const { runtime, events } = fixture([port], '?native-taskmanager=1');
	await assert.rejects(runtime.launch(['xfce4-taskmanager']), /exit code/);
	assert.equal(disposed, 1);
	assert.deepEqual(events.filter(e => e[0] === 'close').map(e => e[1]), ['taskmanager']);
	await runtime.dispose();
});

test('a non-unique argv gets its own instance beside the singleton', async () => {
	const argvs = new Map();
	const port = descriptor('taskmanager', (host, ctx) => {
		argvs.set(ctx.instanceId, [...ctx.argv]);
		return { launch() {}, dispose() {} };
	}, { startup: 'on-demand', replaces: ['xfce4-taskmanager'], nonUnique: argv => argv.includes('--standalone') });
	const { runtime } = fixture([port], '?native-taskmanager=1');
	const first = await runtime.launchInstance(['xfce4-taskmanager']);
	const second = await runtime.launchInstance(['xfce4-taskmanager', '--standalone']);
	const third = await runtime.launchInstance(['xfce4-taskmanager', '--standalone']);
	assert.equal(first.instanceId, 'taskmanager');
	assert.match(second.instanceId, /^taskmanager:\d+$/);
	assert.match(third.instanceId, /^taskmanager:\d+$/);
	assert.notEqual(second.instanceId, third.instanceId);
	assert.deepEqual(runtime.instances('taskmanager').sort(), [first.instanceId, second.instanceId, third.instanceId].sort());
	assert.deepEqual(argvs.get(second.instanceId), ['xfce4-taskmanager', '--standalone']);
	// Closing a standalone window stops only that instance.
	await runtime.viewClosed(second.instanceId);
	assert.deepEqual(runtime.instances('taskmanager').sort(), [first.instanceId, third.instanceId].sort());
	await runtime.dispose();
});

test('keyed views follow the handle closePolicy: keep-running survives the last view, dispose stops once the keyed view is gone', async () => {
	let host, policy = 'keep-running', disposed = 0;
	const { runtime } = fixture([descriptor('appfinder', async h => {
		host = h; await h.openView({ title: 'Application Finder' });
		return {
			get closePolicy() { return policy; },
			async beforeClose() { if (policy === 'dispose') await h.closeKeyedView('preferences'); },
			dispose() { disposed++; },
		};
	}, { startup: 'on-demand', replaces: ['xfce4-appfinder'] })], '?native-appfinder=1');
	await runtime.launch(['xfce4-appfinder']);
	await host.openKeyedView('preferences', { title: 'Application Finder' });
	const geometry = { width: 600, height: 400, maximized: false, fullscreen: false };
	await runtime.viewClosed('appfinder', geometry);
	assert.equal(runtime.ready('appfinder'), true);
	await runtime.viewClosed('appfinder#preferences');
	assert.equal(runtime.ready('appfinder'), true, 'a kept-running service outlives its last keyed view');
	await host.openView({ title: 'Application Finder' });
	await host.openKeyedView('preferences', { title: 'Application Finder' });
	policy = 'dispose';
	await runtime.viewClosed('appfinder', geometry);
	assert.equal(runtime.ready('appfinder'), false);
	assert.equal(disposed, 1);
	await runtime.dispose();
});

test('a launch from a guest process registers a new instance with that parent; a running singleton keeps its own', async () => {
	const registered = [];
	const { runtime, adapter } = fixture([descriptor('about', () => ({ launch() {}, dispose() {} }), { startup: 'on-demand', replaces: ['xfce4-about'] })], '?native-about=1');
	adapter.registerProcess = async (id, argv, parentPid) => { registered.push([id, [...argv], parentPid]); return 50 + registered.length; };
	adapter.unregisterProcess = async () => {};
	assert.deepEqual(await runtime.launchInstance(['xfce4-about'], undefined, 31), { instanceId: 'about', pid: 51 });
	await runtime.launchInstance(['xfce4-about'], undefined, 40);
	assert.deepEqual(registered, [['about', ['xfce4-about'], 31]]);
	await runtime.dispose();
});

// GApplication primary and remote over the real JS session bus
// (wasm/xfce/dbus-wasm/gdbus-daemon.mjs), each instance on its own
// connection as two processes would be. Run: node --test src/vgtk/tests/gapplication.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
import {readFileSync,existsSync} from 'node:fs';
import ts from 'typescript';
import {GDBusDaemon} from '../../../wasm/xfce/dbus-wasm/gdbus-daemon.mjs';
import {DBusWasmRouter} from '../../../wasm/xfce/dbus-wasm/dbus-wasm-host.mjs';
import {DBusClient} from '../../../wasm/xfce/dbus-wasm/dbus-js-client.mjs';
import {readBody} from '../../../wasm/xfce/dbus-wasm/dbus-wire.mjs';

// bus.ts uses parameter properties, which Node's strip-only loader rejects
// vgtk sources use bundler-style extensionless relative imports
registerHooks({resolve(specifier,context,next){
	if(/^\.\.?\//.test(specifier)&&!/\.[cm]?[jt]s$/.test(specifier)&&context.parentURL?.endsWith('.ts')){
		const url=new URL(specifier+'.ts',context.parentURL);
		if(existsSync(url))return {url:url.href,shortCircuit:true};
	}
	// TypeScript sources that name a sibling module by its emitted .js name
	if(/^\.\.?\/.*\.js$/.test(specifier)&&context.parentURL?.endsWith('.ts')){
		const url=new URL(specifier.replace(/\.js$/,'.ts'),context.parentURL);
		if(!existsSync(new URL(specifier,context.parentURL))&&existsSync(url))return {url:url.href,shortCircuit:true};
	}
	return next(specifier,context);
},load(url,context,next){
	if(!url.endsWith('/src/vgtk/platform/bus.ts'))return next(url,context);
	return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText};
}});
const {NativeBus}=await import('../platform/bus.ts');
const {GSimpleActionGroup}=await import('../platform/gaction.ts');
const {
	GApplication,G_APPLICATION_HANDLES_COMMAND_LINE,G_APPLICATION_HANDLES_OPEN,G_APPLICATION_NON_UNIQUE,G_APPLICATION_IS_LAUNCHER,
	G_APPLICATION_SEND_ENVIRONMENT,applicationPathFromAppId,applicationIdIsValid,bytestring,readBytestring,lookupPlatformData,
}=await import('../platform/gapplication.ts');

function session(){
	const router=new DBusWasmRouter(),daemon=new GDBusDaemon();
	router.registerBus('session',port=>daemon.accept(port));
	const peers=[];
	return {
		router,
		async bus(){const peer=await DBusClient.connect(router);peers.push(peer);const bus=new NativeBus(peer,readBody);await bus.initialize();return bus;},
		async client(){const peer=await DBusClient.connect(router);peers.push(peer);return peer;},
		close(){for(const peer of peers)try{peer.close();}catch{}},
	};
}
function output(){
	const out={stdout:'',stderr:''};
	return {out,sink:{stdout:text=>{out.stdout+=text;},stderr:text=>{out.stderr+=text;}}};
}
const tick=(ms=0)=>new Promise(resolve=>setTimeout(resolve,ms));

test('application path and id rules match application_path_from_appid and g_application_id_is_valid', ()=>{
	assert.equal(applicationPathFromAppId('org.xfce.mousepad'),'/org/xfce/mousepad');
	assert.equal(applicationPathFromAppId('org.xfce.Thunar'),'/org/xfce/Thunar');
	assert.equal(applicationPathFromAppId('org.example.my-app'),'/org/example/my_app');
	assert.equal(applicationPathFromAppId(null),'/org/gtk/Application/anonymous');
	for(const id of ['org.xfce.mousepad','org.xfce.Thunar','a.b','org.example.my-app'])assert.ok(applicationIdIsValid(id),id);
	for(const id of ['org','.org.a','org.a.','org..a','org.1a','org.a b'])assert.ok(!applicationIdIsValid(id),id);
	assert.deepEqual(bytestring('/home/user'),[47,104,111,109,101,47,117,115,101,114,0]);
	assert.equal(readBytestring(bytestring('caf\u00e9')),'caf\u00e9');
});

test('a second instance forwards its command line to the primary and gets its exit status and output', async()=>{
	const s=session();
	try{
		const seen=[];
		let primaryCmdline;
		const klass={
			startup(){seen.push('startup');},
			commandLine(app,cmdline){
				primaryCmdline=cmdline;
				seen.push(['command-line',cmdline.arguments,cmdline.getCwd(),cmdline.isRemote,cmdline.getenv('LANG')]);
				cmdline.print('opened '+cmdline.createFileForArg(cmdline.arguments[1]??'.')+'\n');
				cmdline.printerr('warning\n');
				return cmdline.arguments.includes('--fail')?3:0;
			},
			shutdown(){seen.push('shutdown');},
		};
		const first=output(),second=output();
		const primary=new GApplication('org.xfce.mousepad',G_APPLICATION_HANDLES_COMMAND_LINE|G_APPLICATION_SEND_ENVIRONMENT,klass,new GSimpleActionGroup(),
			{cwd:'/home/user',env:{LANG:'C.UTF-8'},output:first.sink,bus:await s.bus()});
		primary.hold();
		const primaryRun=primary.run(['mousepad']);
		await tick(20);
		assert.equal(primary.isRemote,false);
		assert.deepEqual(seen.slice(0,2),['startup',['command-line',['mousepad'],'/home/user',false,'C.UTF-8']]);
		assert.equal(first.out.stdout,'opened file:///home/user\n');

		const remote=new GApplication('org.xfce.mousepad',G_APPLICATION_HANDLES_COMMAND_LINE|G_APPLICATION_SEND_ENVIRONMENT,{startup(){seen.push('remote startup');}},new GSimpleActionGroup(),
			{cwd:'/tmp/work dir',env:{LANG:'de_DE.UTF-8'},output:second.sink,bus:await s.bus()});
		assert.equal(await remote.run(['mousepad','../notes.txt','--fail']),3);
		assert.equal(remote.isRemote,true);
		assert.ok(!seen.includes('remote startup'));
		assert.deepEqual(seen[2],['command-line',['mousepad','../notes.txt','--fail'],'/tmp/work dir',true,'de_DE.UTF-8']);
		assert.equal(second.out.stdout,'opened file:///tmp/notes.txt\n');
		assert.equal(second.out.stderr,'warning\n');
		assert.equal(primaryCmdline.isRemote,true);
		const probe=await s.client();

		primary.release();
		assert.equal(await primaryRun,0);
		assert.equal(seen.at(-1),'shutdown');
		const [owned]=await probe.busCall('NameHasOwner','s',['org.xfce.mousepad']);
		assert.equal(owned,false);
	}finally{s.close();}
});

test('activate and open travel to the primary for applications without command line handling', async()=>{
	const s=session();
	try{
		const events=[];
		const klass={activate(){events.push('activate');},open(app,files,hint){events.push(['open',files,hint]);}};
		const primary=new GApplication('org.example.Viewer',G_APPLICATION_HANDLES_OPEN,klass,null,{cwd:'/',env:{},output:output().sink,bus:await s.bus()});
		primary.hold();
		const running=primary.run(['viewer']);
		await tick(20);
		assert.deepEqual(events,['activate']);
		const remote=new GApplication('org.example.Viewer',G_APPLICATION_HANDLES_OPEN,{},null,{cwd:'/home/user',env:{},output:output().sink,bus:await s.bus()});
		assert.equal(await remote.run(['viewer','a.png','/etc/b c.png','sftp://host/x']),0);
		await tick(20);
		assert.deepEqual(events[1],['open',['file:///home/user/a.png','file:///etc/b%20c.png','sftp://host/x'],'']);
		// the freedesktop interface has no hint and the same not-supported error
		const client=await s.client();
		await client.call({destination:'org.example.Viewer',path:'/org/example/Viewer',interface:'org.freedesktop.Application',member:'Open',signature:'asa{sv}',values:[['file:///x'],[]]});
		assert.deepEqual(events[2],['open',['file:///x'],'']);
		await assert.rejects(client.call({destination:'org.example.Viewer',path:'/org/example/Viewer',interface:'org.gtk.Application',member:'CommandLine',signature:'oaaya{sv}',values:['/org/gtk/Application/CommandLine',[bytestring('x')],[]]}),
			{name:'org.freedesktop.DBus.Error.NotSupported',message:'Application does not handle command line arguments'});
		primary.release();
		assert.equal(await running,0);
	}finally{s.close();}
});

test('org.gtk.Actions, ActivateAction and Busy follow gactiongroupexporter.c and gapplicationimpl-dbus.c', async()=>{
	const s=session();
	try{
		const actions=new GSimpleActionGroup(),activated=[];
		actions.addActionEntries([
			{name:'quit',activate:()=>{activated.push('quit');}},
			{name:'open-file',parameterType:'s',activate:(_,p)=>{activated.push(['open-file',p.value]);}},
			{name:'wrap',state:{signature:'b',value:false}},
		]);
		const app=new GApplication('org.example.Actions',0,{activate(){}},actions,{cwd:'/',env:{},output:output().sink,bus:await s.bus()});
		app.hold();
		const running=app.run(['actions']);
		await tick(20);
		const client=await s.client(),path='/org/example/Actions';
		const call=(iface,member,signature='',values=[])=>client.call({destination:'org.example.Actions',path,interface:iface,member,signature,values});
		const [all]=await call('org.gtk.Actions','DescribeAll');
		assert.deepEqual(new Map(all),new Map([['quit',[true,'',[]]],['open-file',[true,'s',[]]],['wrap',[true,'',[{signature:'b',value:false}]]]]));
		assert.deepEqual(new Set((await call('org.gtk.Actions','List'))[0]),new Set(['quit','open-file','wrap']));
		await assert.rejects(call('org.gtk.Actions','Describe','s',['nope']),{name:'org.freedesktop.DBus.Error.InvalidArgs',message:"The named action ('nope') does not exist."});
		await call('org.gtk.Actions','Activate','sava{sv}',['open-file',[{signature:'s',value:'/a'}],[]]);
		await assert.rejects(call('org.gtk.Actions','Activate','sava{sv}',['open-file',[],[]]),
			{message:'Invalid parameter for action \u2018open-file\u2019: expected type s but got type ()'});
		await call('org.freedesktop.Application','ActivateAction','sava{sv}',['quit',[],[]]);
		await assert.rejects(call('org.freedesktop.Application','ActivateAction','sava{sv}',['none',[],[]]),{message:'Unknown action \u2018none\u2019'});
		assert.deepEqual(activated,[['open-file','/a'],'quit']);

		const signals=[];
		await client.busCall('AddMatch','s',["type='signal',path='/org/example/Actions'"]);
		client.onSignal(signal=>{if(signal.path===path)signals.push([signal.interface,signal.member,signal.values]);});
		// a boolean state without handlers toggles, and one Changed batches it
		await call('org.gtk.Actions','Activate','sava{sv}',['wrap',[],[]]);
		await assert.rejects(call('org.gtk.Actions','SetState','sva{sv}',['quit',{signature:'b',value:true},[]]),{message:'Cannot change state of action \u2018quit\u2019 as it is stateless'});
		await assert.rejects(call('org.gtk.Actions','SetState','sva{sv}',['wrap',{signature:'s',value:'x'},[]]),{message:'Invalid state for action \u2018wrap\u2019: expected type b but got type s'});
		actions.lookupAction('quit').setEnabled(false);
		actions.removeAction('open-file');
		await tick(20);
		assert.deepEqual(signals.filter(([iface])=>iface==='org.gtk.Actions'),[
			['org.gtk.Actions','Changed',[[],[],[['wrap',{signature:'b',value:true}]],[]]],
			['org.gtk.Actions','Changed',[['open-file'],[['quit',false]],[],[]]],
		]);

		assert.deepEqual(await call('org.freedesktop.DBus.Properties','Get','ss',['org.gtk.Application','Busy']),[{signature:'b',value:false}]);
		app.markBusy();
		await tick(20);
		assert.deepEqual(signals.at(-1),['org.freedesktop.DBus.Properties','PropertiesChanged',['org.gtk.Application',[['Busy',{signature:'b',value:true}]],[]]]);
		assert.deepEqual(await call('org.freedesktop.DBus.Properties','GetAll','s',['org.gtk.Application']),[[['Busy',{signature:'b',value:true}]]]);
		await assert.rejects(call('org.freedesktop.DBus.Properties','Set','ssv',['org.gtk.Application','Busy',{signature:'b',value:false}]),{name:'org.freedesktop.DBus.Error.PropertyReadOnly'});
		app.unmarkBusy();
		app.release();
		assert.equal(await running,0);
	}finally{s.close();}
});

test('non-unique instances are all primary, launchers fail without a primary, and service mode rejects arguments', async()=>{
	const s=session();
	try{
		const flags=G_APPLICATION_HANDLES_COMMAND_LINE|G_APPLICATION_NON_UNIQUE;
		const runs=[];
		for(const n of [1,2]){
			const app=new GApplication('org.xfce.mousepad',flags,{commandLine:()=>n},null,{cwd:'/',env:{},output:output().sink,bus:await s.bus()});
			runs.push(await app.run(['mousepad']));
			assert.equal(app.isRemote,false);
		}
		assert.deepEqual(runs,[1,2]);
		const launcher=output();
		const app=new GApplication('org.example.Missing',G_APPLICATION_IS_LAUNCHER,{},null,{cwd:'/',env:{},output:launcher.sink,bus:await s.bus()});
		assert.equal(await app.run(['missing']),1);
		assert.match(launcher.out.stderr,/^Failed to register: GDBus\.Error:org\.freedesktop\.DBus\.Error\.ServiceUnknown: /);
		const service=output();
		const daemon=new GApplication('org.example.Service',1,{},null,{cwd:'/',env:{},output:service.sink,bus:await s.bus()});
		assert.equal(await daemon.run(['service','extra']),1);
		assert.equal(service.out.stderr,'GApplication service mode takes no arguments.\n');
	}finally{s.close();}
});

test('platform data carries cwd, environ and options in GLib order', ()=>{
	const app=new GApplication('org.a.b',G_APPLICATION_SEND_ENVIRONMENT,{addPlatformData(_,builder){builder.push(['desktop-startup-id',{signature:'s',value:'id'}]);}},null,{cwd:'/x',env:{A:'1'},output:output().sink,bus:null});
	const data=app.getPlatformData([['line',{signature:'i',value:4}]]);
	assert.deepEqual(data.map(([k])=>k),['cwd','environ','options','desktop-startup-id']);
	assert.deepEqual(lookupPlatformData(data,'environ'),{signature:'aay',value:[bytestring('A=1')]});
});

test('a remote activates a primary action, as mousepad --quit does from handle-local-options', async()=>{
	const s=session();
	try{
		const actions=new GSimpleActionGroup();
		let primary;
		actions.addActionEntries([{name:'quit',activate:()=>{primary.quit();}}]);
		primary=new GApplication('org.xfce.mousepad',G_APPLICATION_HANDLES_COMMAND_LINE,{commandLine:()=>0},actions,{cwd:'/',env:{},output:output().sink,bus:await s.bus()});
		primary.hold();
		const running=primary.run(['mousepad']);
		await tick(20);
		const remote=new GApplication('org.xfce.mousepad',G_APPLICATION_HANDLES_COMMAND_LINE,{
			async handleLocalOptions(app){
				await app.register();
				if(!app.isRemote)return 1;
				app.activateAction('quit',null);
				return 0;
			},
		},new GSimpleActionGroup(),{cwd:'/',env:{},output:output().sink,bus:await s.bus()});
		assert.equal(await remote.run(['mousepad','--quit']),0);
		assert.equal(await running,0);
		const lonely=new GApplication('org.xfce.mousepad',G_APPLICATION_HANDLES_COMMAND_LINE,{async handleLocalOptions(app){await app.register();return app.isRemote?0:1;}},null,{cwd:'/',env:{},output:output().sink,bus:await s.bus()});
		assert.equal(await lonely.run(['mousepad','--quit']),1);
	}finally{s.close();}
});

test('D-Bus activation starts a service-mode application that answers the held call', async()=>{
	const router=new DBusWasmRouter(),peers=[],events=[],apps=[];
	const daemon=new GDBusDaemon({
		services:[['org.xfce.FileManager',['/usr/bin/Thunar','--gapplication-service']]],
		// the session spawns the Exec line; here the JS application is that process
		onActivate:({argv})=>{
			events.push(['spawn',argv]);
			void (async()=>{
				const peer=await DBusClient.connect(router);peers.push(peer);
				const bus=new NativeBus(peer,readBody);await bus.initialize();
				const app=new GApplication('org.xfce.FileManager',1,{
					startup(){events.push('startup');},
					dbusRegister(app,bus,path){
						bus.exportObject('/org/xfce/FileManager','org.xfce.FileManager',{
							DisplayFolder:([uri])=>{events.push(['DisplayFolder',uri]);app.hold();return [];},
						},{methods:{DisplayFolder:{inSignature:'sss',outSignature:''}}});
						events.push(['dbus-register',path]);
					},
				},null,{cwd:'/',env:{},output:output().sink,bus});
				apps.push(app);
				events.push(['exit',await app.run(['Thunar'])]);
			})();
		},
	});
	router.registerBus('session',port=>daemon.accept(port));
	try{
		const client=await DBusClient.connect(router);peers.push(client);
		await client.call({destination:'org.xfce.FileManager',path:'/org/xfce/FileManager',interface:'org.xfce.FileManager',member:'DisplayFolder',signature:'sss',values:['file:///home/user','','']});
		assert.deepEqual(events,[['spawn',['/usr/bin/Thunar','--gapplication-service']],['dbus-register','/org/xfce/FileManager'],'startup',['DisplayFolder','file:///home/user']]);
		assert.deepEqual(await client.busCall('ListActivatableNames'),[['org.xfce.FileManager']]);
		apps[0].release();
		await tick(20);
		assert.deepEqual(events.at(-1),['exit',0]);
	}finally{for(const peer of peers)try{peer.close();}catch{}}
});

test('NativeBus answers unknown objects, interfaces, methods and wrong signatures as GDBus does', async()=>{
	const s=session();
	try{
		const bus=await s.bus();
		bus.exportObject('/org/example/Obj','org.example.Iface',{Echo:([v])=>[v]},{methods:{Echo:{inSignature:'s',outSignature:'s'}}});
		const client=await s.client(),dest=(await s.router,bus.peer?.uniqueName);
		const [owner]=await client.busCall('ListNames');
		const target=owner.find(n=>n.startsWith(':')&&n!==client.uniqueName);
		const call=(path,iface,member,signature='',values=[])=>client.call({destination:target,path,interface:iface,member,signature,values});
		assert.deepEqual(await call('/org/example/Obj','org.example.Iface','Echo','s',['x']),['x']);
		await assert.rejects(call('/nope','org.example.Iface','Echo','s',['x']),{name:'org.freedesktop.DBus.Error.UnknownMethod',message:'Object does not exist at path \u201c/nope\u201d'});
		await assert.rejects(call('/org/example/Obj','org.example.Other','Echo','s',['x']),{message:'No such interface \u201corg.example.Other\u201d on object at path /org/example/Obj'});
		await assert.rejects(call('/org/example/Obj','org.example.Iface','Nope'),{message:'No such method \u201cNope\u201d'});
		await assert.rejects(call('/org/example/Obj','org.example.Iface','Echo','i',[1]),{name:'org.freedesktop.DBus.Error.InvalidArgs',message:'Type of message, \u201c(i)\u201d, does not match expected type \u201c(s)\u201d'});
		const [xml]=await call('/org/example/Obj','org.freedesktop.DBus.Introspectable','Introspect');
		for(const iface of ['org.freedesktop.DBus.Properties','org.freedesktop.DBus.Introspectable','org.freedesktop.DBus.Peer','org.example.Iface'])assert.ok(xml.includes('"'+iface+'"'),iface);
	}finally{s.close();}
});

// Differential test: src/vgtk/platform/gapplication.ts against host GLib.
// gapplication-oracle.c and the same app in JS run as primary and remote in
// all four pairings on one private dbus-daemon. Each pairing must print the
// same text, exit with the same statuses and leave the same event log.
// Skips when cc, pkg-config, gio-unix-2.0 or dbus-daemon is missing.
// Run: node --test src/vgtk/tests/gapplication-differential.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync,readFileSync,appendFileSync,existsSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {connect} from 'node:net';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
import {DBusClient} from '../../../wasm/xfce/dbus-wasm/dbus-js-client.mjs';
import {readBody} from '../../../wasm/xfce/dbus-wasm/dbus-wire.mjs';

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
const {GApplication,lookupPlatformData}=await import('../platform/gapplication.ts');
const options=await import('../platform/gapplicationOptions.ts').catch(()=>null);
const goption=await import('../platform/goption.ts');
const {gOptionParser}=await import('../platform/gapplicationHost.ts');

const here=fileURLToPath(new URL('.',import.meta.url));
const root=join(here,'../../..');
const missing=['cc','pkg-config','dbus-daemon'].filter(tool=>spawnSync('sh',['-c','command -v '+tool]).status!==0);
if(!missing.length&&spawnSync('pkg-config',['--exists','gio-unix-2.0']).status!==0)missing.push('gio-unix-2.0');
// the shim's --wrap reaches GLib's own calls only in a static link
if(!missing.length&&!existsSync(spawnSync('pkg-config',['--variable=libdir','gio-2.0'],{encoding:'utf8'}).stdout.trim()+'/libgio-2.0.a'))missing.push('libgio-2.0.a');
if(!options)missing.push('src/vgtk/platform/gapplicationOptions.ts');

// a MessagePort-shaped adapter carrying the raw D-Bus stream over a socket
function socketPort(target){
	const socket=connect(target);
	const port={
		onmessage:null,
		postMessage(data){if(data==='eof'){socket.end();return;}socket.write(Buffer.from(data));},
		addEventListener(type,listener){if(type==='close')socket.on('close',listener);},
		start(){},close(){socket.destroy();},
	};
	socket.on('data',chunk=>port.onmessage?.({data:chunk.buffer.slice(chunk.byteOffset,chunk.byteOffset+chunk.byteLength)}));
	return port;
}
async function jsBus(path){
	const peer=await DBusClient.connect({whenBus:async()=>{},connect:()=>socketPort(path)});
	const bus=new NativeBus(peer,readBody);
	await bus.initialize();
	return bus;
}

// the JS twin of gapplication-oracle.c
async function runJs({path,appId,flags,log,cwd,argv}){
	const event=line=>appendFileSync(log,line+'\n');
	const out={stdout:'',stderr:''};
	const bus=await jsBus(path);
	const actions=new GSimpleActionGroup();
	let app;
	const klass={
		startup(){
			event('startup');
			actions.addActionEntries([
				{name:'quit',activate:()=>{event('action quit');app.quit();}},
				{name:'open-file',parameterType:'s',activate:(_,p)=>event('action open-file '+p.value)},
				{name:'wrap',state:{signature:'b',value:false}},
			]);
		},
		activate(){event('activate');},
		open(_,files,hint){for(const uri of files)event('open '+uri+' hint='+hint);},
		commandLine(app,cmdline){
			const dict=cmdline.getOptionsDict(),get=key=>lookupPlatformData(dict,key);
			const line=get('line')?.value??-1,status=get('status')?.value??0,hold=!!get('hold');
			event('command-line remote='+(cmdline.isRemote?1:0)+' cwd='+(cmdline.getCwd()??'(null)')+' line='+line+' argv='+cmdline.arguments.join('|')+' hold='+(hold?1:0));
			for(const arg of cmdline.arguments.slice(1))cmdline.print('file '+cmdline.createFileForArg(arg)+'\n');
			cmdline.printerr('status '+status+'\n');
			if(hold)app.hold();
			return status;
		},
		async handleLocalOptions(app,dict){
			if(!lookupPlatformData(dict,'quit'))return -1;
			try{await app.register();}catch(error){out.stderr+=error.message+'\n';return 1;}
			if(!app.isRemote){out.stderr+='Failed to find a running primary instance\n';return 1;}
			app.activateAction('quit',null);
			return 0;
		},
	};
	// the same g_application_add_main_option calls as gapplication-oracle.c
	const parse=gOptionParser(o=>{
		options.g_application_add_main_option(o,'line','l',0,goption.G_OPTION_ARG_INT,'Line','LINE');
		options.g_application_add_main_option(o,'status','',0,goption.G_OPTION_ARG_INT,'Status','N');
		options.g_application_add_main_option(o,'hold','',0,goption.G_OPTION_ARG_NONE,'Hold',null);
		options.g_application_add_main_option(o,'quit','q',0,goption.G_OPTION_ARG_NONE,'Quit',null);
	});
	app=new GApplication(appId,flags,klass,actions,{cwd,env:{},bus,output:{stdout:t=>{out.stdout+=t;},stderr:t=>{out.stderr+=t;}}},parse);
	const status=await app.run(argv);
	event('exit '+status);
	bus.dispose();
	return {status,...out};
}
function runC({oracle,env,cwd,argv}){
	return new Promise(resolve=>{
		const child=spawn(oracle,argv.slice(1),{cwd,env:{...process.env,...env},argv0:argv[0]});
		let stdout='',stderr='';
		child.stdout.on('data',d=>{stdout+=d;});child.stderr.on('data',d=>{stderr+=d;});
		child.on('exit',status=>resolve({status,stdout,stderr,child}));
		resolve.child=child;
	});
}

test('GApplication primary and remote agree with host GLib in every pairing',{skip:missing.length?'missing '+missing.join(', '):false},async()=>{
	const dir=mkdtempSync(join(tmpdir(),'vgtk-gapp-'));
	const name='vgtk-gapp-'+process.pid;
	const config=join(dir,'bus.conf');
	writeFileSync(config,`<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>tcp:host=127.0.0.1,bind=127.0.0.1,port=0</listen><auth>EXTERNAL</auth><auth>ANONYMOUS</auth><allow_anonymous/>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>`);
	const daemon=spawn('dbus-daemon',['--config-file='+config,'--nofork','--print-address'],{stdio:['ignore','pipe','inherit']});
	try{
		const address=await new Promise((resolve,reject)=>{daemon.stdout.once('data',d=>resolve(String(d).trim()));daemon.once('exit',code=>reject(Error('dbus-daemon exited '+code)));});
		const port=Number(/port=(\d+)/.exec(address)?.[1]);
		assert.ok(port>0,address);
		const socketPath={host:'127.0.0.1',port};
		const oracle=join(dir,'oracle');
		const cc=spawnSync('sh',['-c',`cc -O0 -o ${oracle} gapplication-oracle.c ${join(root,'wasm/xfce/vibeos-session-wasm/gdbus-no-fd-passing.c')} $(pkg-config --cflags gio-unix-2.0) -Wl,--wrap=g_dbus_connection_call_with_unix_fd_list -Wl,--wrap=g_dbus_connection_call_with_unix_fd_list_sync -Wl,-Bstatic -lgio-2.0 -lgobject-2.0 -lgmodule-2.0 -lglib-2.0 -Wl,-Bdynamic $(pkg-config --static --libs-only-l gio-unix-2.0 | sed 's/-lg[a-z]*-2.0//g')`],{cwd:here,encoding:'utf8'});
		assert.equal(cc.status,0,cc.stderr);
		const work=join(dir,'work dir');mkdirSync(work);
		const scenario=async(primaryKind,remoteKind)=>{
			// one event log per process: a remote's exit and the primary's
			// handling of its fire-and-forget Activate race in GLib as well
			let n=0;
			const logs=[];
			const appId='org.example.Diff'+primaryKind+remoteKind;
			const run=(kind,cwd,argv)=>{
				const log=join(dir,primaryKind+'-'+remoteKind+'-'+(n++)+'.log');writeFileSync(log,'');logs.push(log);
				// C.UTF-8 as in the session; GIO_MODULE_DIR keeps the static GIO
				// from loading host gvfs modules
				const env={DBUS_SESSION_BUS_ADDRESS:address,ORACLE_APP_ID:appId,ORACLE_FLAGS:'8',ORACLE_LOG:log,LC_ALL:'C.UTF-8',GIO_USE_VFS:'local',GIO_MODULE_DIR:join(dir,'no-gio-modules')};
				return kind==='c'?runC({oracle,env,cwd,argv}):runJs({path:socketPath,appId,flags:8,log,cwd,argv});
			};
			const primary=run(primaryKind,dir,['oracle','--hold']);
			// wait until the primary owns its name before the remotes start
			const probe=await jsBus(socketPath);
			for(let i=0;i<200;i++){
				const [owned]=await probe.call('org.freedesktop.DBus','/org/freedesktop/DBus','org.freedesktop.DBus','NameHasOwner','s',[appId]);
				if(owned)break;
				await new Promise(r=>setTimeout(r,20));
			}
			const results=[];
			results.push(await run(remoteKind,work,['oracle','--line','4','--status=3','a.txt','../b c.txt','sftp://h/x']));
			results.push(await run(remoteKind,work,['oracle','-l','x']));
			results.push(await run(remoteKind,work,['oracle','--nope']));
			results.push(await run(remoteKind,work,['oracle','--quit']));
			const primaryResult=await primary;
			results.push(await run(remoteKind,work,['oracle','--quit']));
			probe.dispose();
			return {logs:logs.map(log=>readFileSync(log,'utf8')),primary:{status:primaryResult.status,stdout:primaryResult.stdout,stderr:primaryResult.stderr},remotes:results.map(({status,stdout,stderr})=>({status,stdout,stderr}))};
		};
		const baseline=await scenario('c','c');
		if(process.env.GAPP_DIFF_DEBUG)console.log(JSON.stringify(baseline,null,1));
		// the oracle prints its own path as argv[0]; it is the only normalized field
		const normalize=value=>JSON.parse(JSON.stringify(value).replaceAll(oracle,'oracle').replace(/org\.example\.Diff\w\w/g,'APP'));
		for(const [p,r] of [['js','c'],['c','js'],['js','js']]){
			const result=await scenario(p,r);
			assert.deepEqual(normalize(result),normalize(baseline),'primary '+p+', remote '+r);
		}
		assert.match(baseline.logs[0],/^startup\ncommand-line remote=0 [^\n]*\ncommand-line remote=1 [^\n]*\naction quit\nexit 0\n$/);
		assert.deepEqual(baseline.remotes.map(r=>r.status),[3,1,1,0,1]);
	}finally{
		daemon.kill();
		rmSync(dir,{recursive:true,force:true});
	}
});

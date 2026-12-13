// Single native shell worker, staged beside the session's D-Bus client.
// No component or guest service is loaded on the default wasm path.
import {startCliWire,type NativeCliInit} from './cliWire';
import { NativeRpc } from './rpc';
import {guestPtyClient} from './ptyRpc';
import {guestCaptureClient} from './captureRpc';
import { loadRegistry, prefetchPorts } from './registry';
import { NativePortRuntime, nativeViewOwner, type DBusPeer, type DBusMessage, type NativePortRegistry, type NativePortId } from './nativePorts';
import { NativeBus } from './bus';
import { GuestStatusIcons } from './statusIcons';
import { GuestFileSystem } from './guestFs';
import { GuestProcesses } from './guestProcesses';
import { GuestIconLookup } from './guestIcons';
import { GuestGarcon } from './guestDesktop';
import { GuestAppInfoService } from './guestAppInfo';
import { GuestFontService } from './choosers';
import { createWmClient, type WmSnapshot } from './wmClient';
import { desktopExec } from './desktopExec';
import { XfconfClient, BusXfconfTransport } from './xfconfChannel';
import { ThemeEngine } from '../theme/engine';
import { GuestThemeSource, guestThemeRoots } from '../theme/guestTheme';
import {GResource} from '../theme/gresource';
import {LiveTheme} from '../theme/liveTheme';
import type {RootScreenshot} from './rootWindow';
import type { PlatformServices } from './index';
import type { NotificationEvent, SessionActions, ThumbnailService, SpawnCaptureOptions } from './types';
import {bootMark,bootMarkSink} from './bootTrace';

const endpoint=self as unknown as ConstructorParameters<typeof NativeRpc>[0];
const rpc=new NativeRpc(endpoint);
bootMarkSink((name,at)=>rpc.emit('boot.mark',[name,at]));
bootMark('worker-evaluated');
let registry:NativePortRegistry|undefined,search='',runtime:NativePortRuntime|undefined;
const cleanups:(()=>void|Promise<void>)[]=[];
let disposed=false;
// The session's icon theme lookup, for the views' icon-name images (icons.lookup).
let iconLookup:GuestIconLookup|undefined;
const invocations=new Map<number,()=>void>();
function requireRuntime():NativePortRuntime{if(!runtime||disposed)throw Error('Native shell is not initialized');return runtime;}
rpc.handle('prepare',async(value:string)=>{
	if(registry)throw Error('Native shell already prepared');
	bootMark('prepare');
	search=value;registry=await loadRegistry(search);bootMark('prepare-done');return registry.metadata(search);
});
let fsChangeBuffer:SharedArrayBuffer|undefined;
rpc.handle('initialize',async(sessionEnv:Record<string,string>,snapshot:WmSnapshot,desktopEnvironment:Record<string,string>={},cliDisplayAvailable=false,ptyAvailable=false,panelDataDirs?:string,changeBuffer?:SharedArrayBuffer)=>{
	fsChangeBuffer=changeBuffer instanceof SharedArrayBuffer?changeBuffer:undefined;
	// Every desktop service (including shared Garcon and icon/font lookup)
	// sees the same launcher environment as the native GUI process.
	// runCli still uses the actual invocation environment via its scope.
	const env={...sessionEnv,...desktopEnvironment};
	if(!registry||runtime||disposed)throw Error('Invalid native shell initialization');
	bootMark('initialize');
	const wm=createWmClient(rpc,snapshot);cleanups.push(()=>wm.dispose());
	const base=globalThis.location.href;
	// The JS bus owner stages these modules; either the wasm or JS daemon
	// may be the wire peer. No fake fallback if the modules are missing.
	const hasViews=registry.select(search).some(port=>port.view);
	const resourcePromise=hasViews?fetch(new URL('native-gtk.gresource',base)).then(async r=>{if(!r.ok)throw Error('Missing built-in GTK resource archive');return new GResource(new Uint8Array(await r.arrayBuffer()));}):Promise.resolve(undefined);
	const clientUrl=new URL('dbus-js-client.mjs',base).href,wireUrl=new URL('dbus-wire.mjs',base).href;
	const [{DBusClient},{readBody}]=await Promise.all([
		import(/* @vite-ignore */clientUrl) as Promise<{DBusClient:{connect(router:{whenBus():Promise<void>;connect():MessagePort}):Promise<DBusPeer>}}>,
		import(/* @vite-ignore */wireUrl) as Promise<{readBody(message:DBusMessage):unknown[]}>,
	]);
	const connectDBus=async()=>{
		const port=await rpc.call<MessagePort>('guest.dbus');
		return DBusClient.connect({whenBus:async()=>{},connect:()=>port});
	};
	bootMark('initialize-dbus-modules');
	const bus=new NativeBus(await connectDBus(),readBody);
	cleanups.push(()=>bus.dispose());
	await bus.initialize();
	bootMark('initialize-bus');
	const fs=new GuestFileSystem((op,path,data)=>rpc.call('guest.fs',[op,path,data]),{changeBuffer:fsChangeBuffer,home:env.HOME});
	cleanups.push(()=>fs.dispose());
	const xfconf=new XfconfClient(new BusXfconfTransport(bus));
	cleanups.push(()=>xfconf.dispose());
	const garcon=new GuestGarcon(fs,env);cleanups.push(()=>garcon.dispose());
	const dataDirs=[env.XDG_DATA_HOME||env.HOME+'/.local/share',...(env.XDG_DATA_DIRS||'/usr/share').split(':')];
	const icons=new GuestIconLookup(fs,[env.HOME+'/.icons',...dataDirs.map(p=>p+'/icons'),'/usr/share/pixmaps']);
	cleanups.push(()=>{if(iconLookup===icons)iconLookup=undefined;icons.dispose();});
	iconLookup=icons;
	const fonts=new GuestFontService(fs,[env.HOME+'/.fonts',...dataDirs.map(p=>p+'/fonts')]);
	const themeSource=new GuestThemeSource(fs,await resourcePromise);cleanups.push(()=>themeSource.dispose());
	bootMark('initialize-gresource');
	const theme=new ThemeEngine(themeSource,guestThemeRoots(env));
	const xsettings=xfconf.channel('xsettings');
	const themeLocale=(env.LC_ALL||env.LC_CTYPE||env.LANG||'').split('.')[0].replace(/_/g,'-');
	const liveTheme=new LiveTheme(xsettings,fs,fonts,theme,snapshot=>rpc.call('theme.install',[snapshot]),name=>icons.setTheme(name),icons,themeLocale);
	cleanups.push(()=>liveTheme.dispose());
	// Keep a separate LiveTheme per controller, and do not replace the
	// global stylesheet when one process changes its dark preference.
	const processThemes=new Map<string,{scope:string;theme:LiveTheme}>();
	const processPreferences=new Map<string,boolean>();
	const processInstances=new Map<number,string>();
	let nextTheme=1;
	const processTheme=(id:string,preferDark=processPreferences.get(id))=>{
		let entry=processThemes.get(id);
		if(!entry){
			const scope='vgtk-process-'+nextTheme++;
			entry={scope,theme:new LiveTheme(xsettings,fs,fonts,theme,snapshot=>rpc.call('theme.install',[snapshot,scope]),()=>{},icons,themeLocale,{scope,preferDark})};
			processThemes.set(id,entry);
		}
		return entry;
	};
	const dropTheme=async(id:string)=>{
		const entry=processThemes.get(id);if(!entry)return;
		processThemes.delete(id);entry.theme.dispose();await rpc.call('theme.remove',[entry.scope]);
	};
	cleanups.push(()=>{for(const entry of processThemes.values())entry.theme.dispose();processThemes.clear();});

	const captures=guestCaptureClient(rpc);cleanups.push(()=>captures.dispose());
	const ptys=ptyAvailable?guestPtyClient(rpc):undefined;
	if(ptys)cleanups.push(()=>ptys.dispose());
	const processes=new GuestProcesses(
		fs,
		(pid,signal)=>rpc.call('guest.kill',[pid,signal]),
		(pid,nice)=>rpc.call('guest.setPriority',[pid,nice]),
	);
	const tryDirectPageOpen=async(argv:readonly string[]):Promise<boolean>=>{
		const cmd=argv[0]?.slice(argv[0].lastIndexOf('/')+1);
		if(cmd==='vibeos-open'&&argv[1]&&!argv[1].startsWith('-')){
			try{return await rpc.call<boolean>('vibeos.open',[argv[1],argv.slice(2)]);}catch{return false;}
		}
		if((cmd==='xfce-open'||cmd==='exo-open'||cmd==='xfce4-mime-helper')&&argv[1]==='--launch'&&argv[2]?.toLowerCase()==='webbrowser'){
			try{return await rpc.call<boolean>('vibeos.open',['browser',argv.slice(3)]);}catch{return false;}
		}
		return false;
	};
	const spawn=async(argv:string[],options?:{cwd?:string;env?:Record<string,string>;ppid?:number})=>{
		// Fast-path xfce-open / exo-open / xfce4-mime-helper --launch TerminalEmulator / FileManager
		// directly to the native JS ports instead of bouncing through a vibeos-host process.
		let effectiveArgv=argv;
		const cmd=argv[0]?.slice(argv[0].lastIndexOf('/')+1);
		if((cmd==='xfce-open'||cmd==='exo-open'||cmd==='xfce4-mime-helper')&&argv[1]==='--launch'){
			if(argv[2]==='TerminalEmulator'&&registry?.route(search,['xfce4-terminal'])!=='wasm')effectiveArgv=['xfce4-terminal',...argv.slice(3)];
			else if(argv[2]==='FileManager'&&registry?.route(search,['thunar'])!=='wasm')effectiveArgv=['thunar',...argv.slice(3)];
		}
		// A PID-returning guest launch requires the kernel registration seam.
		// Do not return an invented PID for a worker-owned view.
		if(registry?.route(search,effectiveArgv)==='gui'){
			const result=await requireRuntime().launchInstance(effectiveArgv,options?.env,options?.ppid);
			if(result?.pid===undefined)throw Error('Native controller did not register a PID');
			return result.pid;
		}
		return rpc.call<number>('guest.spawn',[effectiveArgv,options]);
	};
	const desktopSpawn=(argv:string[],options?:{cwd?:string;env?:Record<string,string>})=>spawn(argv,{...options,env:{...desktopEnvironment,...options?.env}});
	const capture=(pid:number,processEnv:Readonly<Record<string,string>>)=>(argv:string[],options?:SpawnCaptureOptions)=>{
		// A singleton GUI controller cannot supply kernel pipe output.
		if(registry?.route(search,argv)==='gui')return Promise.reject(Error('Native GUI capture requires a CLI process'));
		return captures.scoped(pid)(argv,{...options,env:{...processEnv,...options?.env}});
	};
	const statusIcons=new GuestStatusIcons(bus);
	cleanups.push(()=>statusIcons.dispose());
	const session:SessionActions={
		capabilities:()=>rpc.call('session.capabilities'),
		invoke:action=>rpc.call('session.action',[action]),
	};
	const thumbnails:ThumbnailService={
		async lookup(){throw Error('Guest thumbnail service has not been implemented');},
		release:()=>{throw Error('Guest thumbnail service has not been implemented');},
	};
	const notificationName='org.freedesktop.Notifications',notificationPath='/org/freedesktop/Notifications';
	const rootLauncher:PlatformServices['launcher']={
		spawn:desktopSpawn,spawnCapture:capture(0,desktopEnvironment),
		waitForExit:pid=>rpc.call<number>('guest.waitForExit',[pid],[],null),
		async launch(entry,options){
			let argv=desktopExec(entry,options);
			if(options?.terminal??entry.terminal)argv=['xfce4-terminal','-x',...argv];
			else if(await tryDirectPageOpen(argv))return;
			await desktopSpawn(argv,{cwd:entry.pathDirectory});
		},
		async openUri(uri){
			if(/^https?:/i.test(uri)&&await tryDirectPageOpen(['vibeos-open','browser',uri]))return;
			await desktopSpawn(['xfce-open',uri]);
		},
	};
	const queryWindowsAssoc=(uri:string)=>rpc.call<{defaultApp:import('../../dom/appInfoModel').AppInfo|null;recommendedApps:import('../../dom/appInfoModel').AppInfo[]}|null>('win32.queryFileAssociations',[uri]).catch(()=>null);
	const appInfo=new GuestAppInfoService(fs,env,rootLauncher,{queryWindowsAssoc});
	const services:PlatformServices={
		fs,env,xfconf,garcon,appInfo,icons,fonts,theme,bus,processes,session,thumbnails,statusIcons,display:wm.display,windows:wm.windows,windowState:wm.windowState,
		fileClipboard:{
			get:()=>rpc.call('fileClipboard.get'),
			set:(paths,cut)=>rpc.call('fileClipboard.set',[[...paths],cut]),
			subscribe:callback=>rpc.on('fileClipboard.changed',callback),
			clearIfOwned:revision=>rpc.call('fileClipboard.clearIfOwned',[revision]),
		},
		guestAuthorityFs(pid){
			return {
				page:(op,path,data)=>rpc.call('guest.authority.page',[pid,op,path,data]),
				request:(requestPid,op,a,b,payload)=>{
					if(requestPid!==pid)return Promise.reject(Error('Guest authority PID mismatch'));
					return rpc.call('guest.authority.request',[pid,op,a,b,payload]);
				},
			};
		},
		launcher:rootLauncher,
		notifications:{
			async notify(request){
				const [id]=await bus.call(notificationName,notificationPath,notificationName,'Notify','susssasa{sv}i',[request.appName,request.replacesId,request.appIcon,request.summary,request.body,request.actions,request.hints,request.expireTimeout]);
				return Number(id);
			},
			async close(id){await bus.call(notificationName,notificationPath,notificationName,'CloseNotification','u',[id]);},
			subscribe(callback){
				return bus.subscribe({sender:notificationName,path:notificationPath,interfaceName:notificationName},signal=>{
					const [id,detail]=signal.args;
					let event:NotificationEvent|undefined;
					if(signal.member==='NotificationClosed')event={type:'closed',id:Number(id),reason:Number(detail)};
					if(signal.member==='ActionInvoked')event={type:'action',id:Number(id),action:String(detail)};
					if(event)callback(event);
				});
			},
		},
	};
	runtime=new NativePortRuntime(registry,search,{
		services,desktopEnvironment,panelDataDirs,cliDisplayAvailable,connectDBus,readDBusBody:readBody,
		registerProcess:async(id,argv,parentPid)=>{const pid=await rpc.call<number>('process.register',[id,argv,parentPid]);processInstances.set(pid,id);return pid;},
		bootProcess:(id,pid)=>{
			const caught=new Set<number>(),handlers=new Set<(signal:number)=>void>();
			const off=rpc.on('process.signal',(signalId:string,signalPid:number,signal:number)=>{
				if(signalId===id&&signalPid===pid&&caught.has(signal))for(const handler of [...handlers])handler(signal);
			});
			return {
				pid,
				stdout:bytes=>rpc.call<void>('process.boot.write',[id,pid,1,bytes]),
				stderr:bytes=>rpc.call<void>('process.boot.write',[id,pid,2,bytes]),
				async setSignalDisposition(signal,disposition){
					await rpc.call<void>('process.boot.sigaction',[id,pid,signal,disposition]);
					if(disposition==='catch')caught.add(signal);else caught.delete(signal);
				},
				onSignal(handler){handlers.add(handler);return ()=>{handlers.delete(handler);};},
				exit:code=>{off();return rpc.call<void>('process.boot.exit',[id,pid,code]);},
			};
		},
		scopeProcessServices(pid,shared,processEnv){
			const fs=new GuestFileSystem((op,path,data)=>rpc.call('guest.fs',[op,path,data,pid]),{changeBuffer:fsChangeBuffer,home:processEnv.HOME});
			const pick=processInstances.get(pid)==='taskmanager'&&new URLSearchParams(search).get('taskmanager-identify')==='1'?wm.scopePicking(pid):undefined;
			const garcon=new GuestGarcon(fs,processEnv);
			const scopedSpawn=(argv:string[],options?:{cwd?:string;env?:Record<string,string>})=>spawn(argv,{...options,env:{...processEnv,...options?.env},ppid:pid});
			const launcher:PlatformServices['launcher']={
				spawn:scopedSpawn,spawnCapture:capture(pid,processEnv),waitForExit:shared.launcher.waitForExit,
				async launch(entry,options){
					let argv=desktopExec(entry,options);
					if(options?.terminal??entry.terminal)argv=['xfce4-terminal','-x',...argv];
					else if(await tryDirectPageOpen(argv))return;
					await scopedSpawn(argv,{cwd:entry.pathDirectory});
				},
				async openUri(uri){
					if(/^https?:/i.test(uri)&&await tryDirectPageOpen(['vibeos-open','browser',uri]))return;
					await scopedSpawn(['xfce-open',uri]);
				},
			};
			// Emscripten's PAGESIZE (musl arch/emscripten/bits/limits.h)
			const system:PlatformServices['system']={pageSize:65536,uname:()=>rpc.call('guest.system.uname'),statvfs:path=>rpc.call('guest.system.statvfs',[pid,path])};
			const scopedAppInfo=new GuestAppInfoService(fs,processEnv,launcher,{queryWindowsAssoc});
			return {services:{...shared,fs,env:processEnv,garcon,appInfo:scopedAppInfo,launcher,system,windows:pick?.windows??shared.windows,pty:ptys?.scoped(pid)},dispose:()=>{pick?.dispose();captures.release(pid);void ptys?.release(pid).catch(console.error);garcon.dispose();fs.dispose();const id=processInstances.get(pid);if(id){processInstances.delete(pid);processPreferences.delete(id);void dropTheme(id).catch(console.error);}}};
		},
		unregisterProcess:async(id,pid,code,signal)=>{try{await rpc.call<void>('process.unregister',[id,pid,code,signal]);}finally{await dropTheme(id);}},
		spawnGuest:(argv,options)=>rpc.call<number>('guest.spawn',[argv,options]),
		async listenNativeIce(path,accept){
			const {port1,port2}=new MessageChannel();
			let closed=false;
			const close=()=>{if(closed)return;closed=true;port1.postMessage('close');port1.close();};
			port1.onmessage=event=>{const connection=event.data;if(!closed)accept(connection);else connection.port?.close();};
			port1.onmessageerror=close;
			try{await rpc.call('session.ice.listen',[path,port2],[port2]);}
			catch(error){close();port2.close();throw error;}
			return close;
		},
		async installSessionEnvironment(environment){
			await rpc.call('session.environment',[environment]);
			return ()=>{void rpc.call('session.removeEnvironment').catch(console.error);};
		},
		captureRootWindow:id=>rpc.call<RootScreenshot|undefined>('session.root.capture',[id]),
		async tryGrabLogoutKeyboard(id,target){
			const token=await rpc.call<number|undefined>('session.keyboard.grab',[id,target]);if(token===undefined)return;
			let held=true;return async()=>{if(!held)return;held=false;await rpc.call('session.keyboard.release',[id,token]);};
		},
		async openView(id,options,portId,cliPid){
			await liveTheme.ensure(); // global fallback and shared icon theme
			// keyed windows of one process share its theme scope
			const owner=nativeViewOwner(id).instanceId;
			if(options?.preferDark!==undefined)processPreferences.set(owner,options.preferDark);
			const pref=options?.preferDark??processPreferences.get(owner);
			let scope='vgtk-theme';
			if(pref||options?.ignoreXsettings||processThemes.has(owner)){
				const entry=processTheme(owner,pref);
				await entry.theme.configure({preferDark:pref,ignoreXsettings:options?.ignoreXsettings,environment:options?.settingsEnvironment??env});
				scope=entry.scope;
			}
			const {settingsEnvironment:_,...viewOptions}=options??{};
			return rpc.call<string|undefined>('view.open',[id,viewOptions,portId,scope,cliPid]);
		},
		setTitle:(id,title)=>rpc.call<void>('view.title',[id,title]),
		setIcon:(id,icon)=>rpc.call<void>('view.icon',[id,icon]),
		async setPreferDark(id,value){processPreferences.set(id,value);await liveTheme.ensure();if(value||processThemes.has(id))await processTheme(id,value).theme.setPreferDark(value);},
		closeView:async id=>{try{await rpc.call('view.close',[id]);}finally{if(nativeViewOwner(id).key===undefined){if(id.startsWith('cli:'))processPreferences.delete(id);await dropTheme(id);}}},
		send:(id,message)=>rpc.emit('view.message',[id,message]),
	});
	bootMark('initialize-done');
});
rpc.handle('cli.start',(init:NativeCliInit,port:MessagePort)=>{
	const active=requireRuntime();
	if(invocations.has(init.pid))throw Error('Duplicate native CLI invocation');
	const cancel=startCliWire(init,port,io=>active.runCli(io),()=>{
		invocations.delete(init.pid);rpc.emit('cli.finished',[init.pid]);
	},error=>{console.error(error);rpc.emit('cli.error',[init.pid,error instanceof Error?error.message:String(error)]);});
	invocations.set(init.pid,cancel);
});
rpc.on('process.exited',(id,pid,code,signal)=>requireRuntime().processExited(id,pid,code,signal));
rpc.handle('startService',(id:NativePortId)=>requireRuntime().startService(id));
rpc.handle('startBoot',()=>requireRuntime().startBoot());
rpc.handle('prefetch',(ids:NativePortId[])=>prefetchPorts(ids,search));
// A view's GtkImage with only an icon name (imageSource.ts setIconNameResolver):
// a GThemedIcon lookup, the name with its symbolic or regular alternate.
rpc.handle('icons.lookup',async(name:string,size:number,scale:number)=>{
	if(!iconLookup||disposed)return undefined;
	const icon=await iconLookup.lookup(name,size,scale,{gicon:true});
	return icon?{url:icon.url,symbolic:icon.symbolic}:undefined;
});
rpc.handle('launch',(argv:string[],environment?:Record<string,string>)=>requireRuntime().launch(argv,environment));
rpc.handle('view.receive',(id,message)=>requireRuntime().receive(id,message));
rpc.handle('view.closed',(id,geometry)=>requireRuntime().viewClosed(id,geometry));
rpc.handle('dispose',async()=>{
	if(disposed)return;disposed=true;
	for(const cancel of invocations.values())cancel();
	try{await runtime?.dispose();}finally{for(const cleanup of cleanups.reverse())await cleanup();}
});

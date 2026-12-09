// xfce4-terminal 1.2.0 bcc92696 terminal/main.c: one native process of
// xfce4-terminal. --help, --version, --color-table and option errors run
// as a native CLI (the kernel process writes the invoking terminal's
// stdout and stderr and returns the exit status); every other invocation
// is a GUI process that first offers its arguments to a running
// org.xfce.Terminal5 service and becomes the service itself otherwise.
// Copyright (c) 2004-2007 os-cillation e.K.
// SPDX-License-Identifier: GPL-2.0-or-later
//
// The program text is the untranslated (C locale) text; the wasm build's
// xfce_textdomain catalogs are not loaded here. signal (SIGPIPE, SIG_IGN),
// setlocale and gtk_init have no worker counterpart.
import type {NativeCliInvocation,NativeCliResult} from '../../vgtk/platform/cli';
import type {NativePortContext,NativePortHandle,NativePortHost,DBusPeer} from '../../vgtk/platform/nativePorts';
import type {PlatformServices} from '../../vgtk/platform/index';
import type {CloneValue} from '../../vgtk/shell';
import {parseOptions,parseWindowAttrs} from './options.ts';
import {TerminalPreferences} from './preferences.ts';
import {TerminalApp,PACKAGE_NAME,type WindowHost} from './app.ts';
import {terminalGdbusInvokeLaunch,terminalGdbusRegisterService,TerminalGError,TERMINAL_ERROR,TerminalErrorCode,type TerminalGdbusService} from './gdbus.ts';
import type {ScreenServices} from './screen.ts';
import {pangoFcFamilies} from './pango-families.ts';

const VERSION_FULL='1.2.0',COPYRIGHT_YEAR='2026',PACKAGE_BUGREPORT='https://gitlab.xfce.org/apps/xfce4-terminal/-/issues';
// xfce_version_string () of the libxfce4util 4.21.0 the wasm program links
const XFCE_VERSION='4.21';

const pad=(s:string|number,width:number)=>String(s).padStart(width,' ');
// colortable_sub
function colortableSub(bright:string,start:number):string {
	let out='';
	for(let n=start;n<=37;n++){
		const fg=n===28?0:n===29?1:n;
		// blank
		out+=' '+pad(bright,2)+pad(fg,2)+'m |';
		// without background color
		out+='\x1b['+bright+fg+'m '+pad(bright,2)+pad(fg,2)+'m ';
		// with background color
		for(let bg=40;bg<=47;bg++)out+='\x1b['+bright+fg+';'+bg+'m '+pad(bright,2)+pad(fg,2)+'m ';
		out+='\x1b[0m\n';
	}
	return out;
}
// colortable
export function colortable():string {
	let out=pad('',7)+'|'+pad('',7);
	for(let bg=40;bg<=47;bg++)out+='   '+bg+'m ';
	out+='\n';
	return out+colortableSub('',28)+colortableSub('1;',30);
}
// usage
export function usage():string {
	return 'Usage:\n  '+PACKAGE_NAME+' [OPTION...]\n\n'+
		'General Options:\n  -h, --help; -V, --version; --disable-server; --color-table; --preferences;\n  --default-display=display; --default-working-directory=directory\n\n'+
		'Window or Tab Separators:\n  --tab; --window\n\n'+
		"Tab Options:\n  -x, --execute; -e, --command=command; -T, --title=title;\n  --dynamic-title-mode=mode ('replace', 'before', 'after', 'none');\n"+
		'  --initial-title=title; --working-directory=directory; -H, --hold;\n  --active-tab; --color-text=color; --color-bg=color\n\n'+
		'Window Options:\n  --display=display; --geometry=geometry; --role=role; --drop-down;\n'+
		'  --startup-id=string; -I, --icon=icon; --fullscreen; --maximize; --minimize;\n'+
		'  --show-menubar, --hide-menubar; --show-borders, --hide-borders;\n'+
		'  --show-toolbar, --hide-toolbar; --show-scrollbar, --hide-scrollbar;\n'+
		'  --font=font; --zoom=zoom; --class=class\n\n'+
		'See the '+PACKAGE_NAME+' man page for full explanation of the options above.\n\n';
}
// the show_version branch of main ()
export function version():string {
	return PACKAGE_NAME+' '+VERSION_FULL+' (Xfce '+XFCE_VERSION+')\n\n'+
		'Copyright (c) 2003-'+COPYRIGHT_YEAR+'\n'+
		'\tThe Xfce development team. All rights reserved.\n\n'+
		'Written by Benedikt Meurer <benny@xfce.org>,\n'+
		'Nick Schermer <nick@xfce.org>,\n'+
		'Igor Zakharov <f2404@yandex.ru>,\n'+
		'Sergios - Anestis Kefalidis <sergioskefalidis@gmail.com>.\n\n'+
		'Please report bugs to <'+PACKAGE_BUGREPORT+'>.\n';
}
// the option error main () prints when terminal_app_process fails
function optionError(argv:readonly string[]):string|null {
	try{parseWindowAttrs(argv,false);return null;}
	catch(error){return error instanceof Error?error.message:String(error);}
}

// NativeCliDescriptor.matches: the invocations that end in main () before
// any window or bus traffic, with output for the invoking terminal
export function terminalCliMatches(argv:readonly string[]):boolean {
	const options=parseOptions(argv);
	if(options.show_version||options.show_colors||options.show_help)return true;
	if(options.show_preferences)return false;
	return optionError(argv)!==null;
}
// NativeCliDescriptor.run
export async function terminalCliRun(io:NativeCliInvocation):Promise<NativeCliResult> {
	const encode=(s:string)=>new TextEncoder().encode(s);
	const options=parseOptions(io.argv);
	if(options.show_version){await io.stdout(encode(version()));return {code:0};}
	if(options.show_colors){await io.stdout(encode(colortable()));return {code:0};}
	if(options.show_help){await io.stdout(encode(usage()));return {code:0};}
	const message=optionError(io.argv);
	if(message===null)throw Error('xfce4-terminal CLI route without an informational option or an option error');
	// g_printerr ("%s: %s\n", PACKAGE_NAME, error->message); EXIT_FAILURE
	await io.stderr(encode(PACKAGE_NAME+': '+message+'\n'));
	return {code:1};
}

// main () returning before gtk_main: the runtime disposes the handle and
// ends the process with this status (NativePortHandle.exited). A GUI
// process has no stderr route, so the g_printerr text goes to the console.
function exited(code:number,stderr?:string,dispose:()=>void|Promise<void>=()=>{}):NativePortHandle {
	if(stderr!==undefined)console.error(stderr.replace(/\n$/,''));
	return {exited:{code},dispose};
}

// getuid (), geteuid (), getgid (), getegid () from /proc/PID/status
export async function processIds(services:PlatformServices,pid:number|undefined):Promise<{uid:number;euid:number;gid:number;egid:number}> {
	if(pid===undefined)throw Error('xfce4-terminal: the native process has no kernel PID for getuid ()');
	const status=new TextDecoder().decode(await services.fs.readFile('/proc/'+pid+'/status'));
	const ids=(name:string)=>{
		const m=new RegExp('^'+name+':\\t(\\d+)\\t(\\d+)','m').exec(status);
		if(!m)throw Error('xfce4-terminal: /proc/'+pid+'/status has no '+name+' line');
		return [Number(m[1]),Number(m[2])];
	};
	const [uid,euid]=ids('Uid'),[gid,egid]=ids('Gid');
	return {uid,euid,gid,egid};
}
// getpwuid (uid)->pw_shell from the guest /etc/passwd
async function loginShell(services:PlatformServices,uid:number):Promise<string|undefined> {
	try{
		const passwd=new TextDecoder().decode(await services.fs.readFile('/etc/passwd'));
		const entry=passwd.split('\n').map(line=>line.split(':')).find(f=>f.length>=7&&Number(f[2])===uid&&f[2]!=='');
		return entry?.[6];
	}catch{return undefined;}
}
// g_get_current_dir (): non-root $PWD when it names a directory, else $HOME ("/home/user"), else "/"
async function currentDir(services:PlatformServices,env:Readonly<Record<string,string>>):Promise<string> {
	const pwd=env.PWD;
	if(pwd?.startsWith('/')&&pwd!=='/'){try{if((await services.fs.stat(pwd)).directory)return pwd;}catch{}}
	const home=env.HOME||'/home/user';
	if(home.startsWith('/')){try{if((await services.fs.stat(home)).directory)return home;}catch{}}
	if(pwd==='/'){try{if((await services.fs.stat('/')).directory)return '/';}catch{}}
	return '/';
}

// g_get_host_name: gethostname (), which the guest kernel answers with its
// uname nodename (/proc/sys/kernel/hostname); "localhost" when it fails
export async function gGetHostName(services:Pick<PlatformServices,'fs'>):Promise<string> {
	try{
		const name=new TextDecoder().decode(await services.fs.readFile('/proc/sys/kernel/hostname')).replace(/\n$/,'');
		return name!==''?name:'localhost';
	}catch{return 'localhost';}
}
// setlocale (LC_MESSAGES, NULL) after main ()'s setlocale (LC_ALL, ""):
// musl keeps the name from LC_ALL, LC_MESSAGES or LANG, else "C.UTF-8"
export function setlocaleMessages(env:Readonly<Record<string,string>>):string {
	for(const name of ['LC_ALL','LC_MESSAGES','LANG']){const v=env[name];if(v)return v;}
	return 'C.UTF-8';
}

// WindowHost on the keyed views of this process (String(windowId) keys)
export function keyedWindowHost(host:NativePortHost,ctx:NativePortContext):WindowHost {
	return {
		async open(windowId,options){
			if(!host.openKeyedView)throw Error('xfce4-terminal windows need NativePortHost.openKeyedView');
			await host.openKeyedView(String(windowId),options);
		},
		send(windowId,type,payload){ctx.sendView?.(String(windowId),type,payload);},
		async close(windowId){await host.closeKeyedView?.(String(windowId));},
		async setTitle(windowId,title){await host.setKeyedTitle?.(String(windowId),title);},
	};
}

// main ()
export async function startTerminal(host:NativePortHost,ctx:NativePortContext):Promise<NativePortHandle> {
	const services=ctx.services as PlatformServices;
	const options=parseOptions(ctx.argv);
	if(options.show_version||options.show_colors||options.show_help){
		// the CLI route prints these; a GUI launch has no stdout of its own
		console.log((options.show_version?version():options.show_colors?colortable():usage()).replace(/\n$/,''));
		return exited(0);
	}

	// gtk_init unsets nothing on this backend; main () reads the startup id
	// and g_unsetenv keeps it from the children
	const startupId=ctx.env.DESKTOP_STARTUP_ID;
	const env:Record<string,string>={...ctx.env};
	delete env.DESKTOP_STARTUP_ID;

	const preferences=new TerminalPreferences(services.xfconf.channel('xfce4-terminal'));
	const [,ids,cwd]=await Promise.all([
		preferences.init(services.xfconf.listChannels?.bind(services.xfconf),services.fs,env),
		processIds(services,ctx.pid),
		currentDir(services,env),
	]);
	let service:TerminalGdbusService|undefined,servicePeer:DBusPeer|undefined;
	let cachedLoginShell:Promise<string|undefined>|undefined;
	const pty=services.pty;
	const screens:ScreenServices={
		pty:pty??{spawn:()=>Promise.reject(Error('The guest PTY service is not available'))},
		env,pid:ctx.pid,
		identity:async()=>({env,...ids,loginShell:await (cachedLoginShell??=loginShell(services,ids.uid)),executable:async path=>{
			try{const info=await services.fs.stat(path);return !info.directory&&(info.executable??Boolean((info.mode??0)&0o111));}catch{return false;}
		}}),
		preferences:async()=>{
			const [commandLoginShell,runCustomCommand,customCommand]=await Promise.all([
				preferences.get('command-login-shell'),
				preferences.get('run-custom-command'),
				preferences.get('custom-command'),
			]);
			return {
				commandLoginShell:Boolean(commandLoginShell),
				runCustomCommand:Boolean(runCustomCommand),
				customCommand:customCommand as string|null,
			};
		},
		readlink:services.fs.readlink?.bind(services.fs),
		readFile:path=>services.fs.readFile(path),
		signal:(pid,signal)=>services.processes.signal(pid,signal),
	};
	const windows=keyedWindowHost(host,ctx);
	// xfconf_channel_get ("xsettings"): terminal_screen_update_font reads
	// /Gtk/MonospaceFontName when font-use-system is set
	const xsettings=services.xfconf.channel('xsettings');
	const systemMonospaceFont=async():Promise<string|null>=>{
		try{
			const value=await xsettings.getProperty('/Gtk/MonospaceFontName');
			// xfconf_channel_get_string is NULL for a property of another type
			return typeof value==='string'?value:null;
		}catch{return null;}
	};
	let hostName:Promise<string>|undefined;
	const windowProcess=async()=>{
		const [resolvedHostName,resolvedMonoFont]=await Promise.all([
			hostName??=gGetHostName(services),
			systemMonospaceFont(),
		]);
		return {
			hostName:resolvedHostName,
			locale:setlocaleMessages(env),
			systemMonospaceFont:resolvedMonoFont,
		};
	};
	let fontHandler:number|undefined;
	const newApp=async()=>{
		const app=newTerminalApp();
		fontHandler=xsettings.connect('property-changed::/Gtk/MonospaceFontName',(_c,_p,value)=>{
			app.systemMonospaceFontChanged(typeof value==='string'?value:null);
		});
		return app;
	};
	const newTerminalApp=()=>new TerminalApp({
		windows,preferences,env,screens,currentDir:cwd,
		files:services.fs,openUri:uri=>services.launcher.openUri(uri),
		// g_spawn_command_line_async: this process's directory and environ
		spawnAsync:async argv=>{await services.launcher.spawn(argv,{cwd,env:{...env}});},
		listFonts:services.fonts?async()=>pangoFcFamilies(await services.fonts!.list()):undefined,
		// a GtkImage icon name loads through g_themed_icon_new, which adds the
		// -symbolic alternate: without it the Preferences Close button's
		// window-close found nothing, Adwaita has only window-close-symbolic
		lookupIcon:async(name,size,scale)=>{const icon=await services.icons.lookup(name,size,scale,{gicon:true});return icon?{url:icon.url,symbolic:Boolean(icon.symbolic)}:undefined;},
		windowProcess,
	});
	// the last keyed view closing ends the process (gtk_main_quit in
	// terminal_app_window_destroyed, and the --preferences dialog's destroy)
	const handle=(app:TerminalApp):NativePortHandle=>({
		receiveView:(key,message)=>app.receive(key==='preferences'?key:Number(key),message),
		keyedViewClosed:async key=>{if(key!=='preferences')await app.windowDestroyed(Number(key));},
		async dispose(){
			try{await app.dispose();}
			finally{
				await service?.release().catch(()=>undefined);
				servicePeer?.close();
				if(fontHandler!==undefined)xsettings.disconnect(fontHandler);
				preferences.dispose();
			}
		},
	});

	if(options.show_preferences){
		// load the AccelMap for the XfceShortcutsEditor, then run the dialog
		const app=await newApp();
		if(!host.openKeyedView)throw Error('xfce4-terminal --preferences needs NativePortHost.openKeyedView');
		const [,values]=await Promise.all([
			app.loadAccels(),
			preferences.snapshot(),
			host.openKeyedView('preferences',{title:'Terminal Preferences',desktopId:'xfce4-terminal.desktop',iconName:'org.xfce.terminal',resizable:true}),
		]);
		ctx.sendView?.('preferences','preferences',{values:values as Record<string,CloneValue>});
		ctx.sendView?.('preferences','accels',{map:app.accelMap.map()});
		ctx.sendView?.('preferences','preferences-dialog-open',{showDropDown:true,dropDown:false,env:{...env}});
		return handle(app);
	}

	// a copy of the standard arguments with our additional stuff
	const nargv=[ctx.argv[0]??PACKAGE_NAME,'--default-working-directory',cwd];
	if(startupId!==undefined)nargv.push('--startup-id='+startupId);
	nargv.push('--default-display='+(env.DISPLAY??''));
	nargv.push(...ctx.argv.slice(1));

	let disableServer=options.disable_server;
	if(!disableServer){
		// try to connect to an existing Terminal service
		try{
			await terminalGdbusInvokeLaunch(()=>host.connectDBus(),nargv,ids.uid,env);
			return exited(0,undefined,()=>preferences.dispose());
		}catch(error){
			const e=error instanceof TerminalGError?error:new TerminalGError('g-io-error-quark',0,String(error));
			if(e.matches(TERMINAL_ERROR,TerminalErrorCode.UserMismatch)||e.matches(TERMINAL_ERROR,TerminalErrorCode.DisplayMismatch)){
				// don't try to establish another service here
				disableServer=true;
				console.debug((e.code===TerminalErrorCode.UserMismatch?'User':'Display')+' mismatch when invoking remote terminal: '+e.message);
			}else if(e.matches(TERMINAL_ERROR,TerminalErrorCode.Options)){
				// skip the GDBus prefix
				const space=e.message.indexOf(' ');
				const msg=space>=0?e.message.slice(space+1):e.message;
				return exited(1,PACKAGE_NAME+': '+msg+'\n',()=>preferences.dispose());
			}else console.debug('D-Bus reply error: '+e.message+' ('+e.domain+': '+e.code+')');
		}
	}

	const app=await newApp();
	const registerService=disableServer?Promise.resolve():(async()=>{
		try{
			servicePeer=await host.connectDBus();
			service=await terminalGdbusRegisterService(app,servicePeer,message=>host.readDBusBody(message),ids.uid,env);
		}catch(error){
			servicePeer?.close();servicePeer=undefined;
			console.warn('Unable to register terminal service: '+(error instanceof Error?error.message:String(error)));
		}
	})();
	try{await Promise.all([registerService,app.process(nargv)]);}
	catch(error){
		await registerService;
		// parsing one of the arguments failed; the runtime disposes the app
		const failed=exited(1,PACKAGE_NAME+': '+(error instanceof Error?error.message:String(error))+'\n');
		return {...handle(app),exited:failed.exited};
	}
	return handle(app);
}

// Structural subset of vgtk/platform/cli.ts. The shared runtime supplies
// an allocated kernel PID and actual per-process streams.
import type { PlatformServices } from '../../vgtk/platform';
import type { NativeViewOptions } from '../../vgtk/platform/nativePorts';
import type { CloneValue, ProgramMessage } from '../../vgtk/shell';
import { encode, type CommandIO } from './cli.ts';
import { createIceAuthGuestServices, type GuestAuthorityFs } from './iceauth-guest.ts';
import { runIceAuth } from './iceauth.ts';
import { runLogoutCommand } from './xfce4-session-logout.ts';
import { runSessionSettingsCommand } from './xfce4-session-settings.ts';
import { runManagerCommand, managerLogLine } from './xfsm-main.ts';
import { startupAgents } from './xfsm-startup-agents.ts';
import { sessionCommandNames } from './session-commands.ts';

interface Invocation {
	readonly pid: number;
	readonly argv: readonly string[];
	readonly cwd: string;
	readonly env: Readonly<Record<string,string>>;
	readonly stdin: AsyncIterable<Uint8Array>;
	stdout(bytes: Uint8Array): Promise<void>;
	stderr(bytes: Uint8Array): Promise<void>;
	isatty(fd: number): boolean;
	readonly signal: AbortSignal;
	onSignal(handler:(signal:number)=>void):()=>void;
	setSignalDisposition?(signal:number,disposition:'default'|'ignore'|'catch'):Promise<void>;
}
type SessionCliServices = Omit<PlatformServices, 'guestAuthorityFs'> & {
	guestAuthorityFs?(pid:number): GuestAuthorityFs | Promise<GuestAuthorityFs>;
	notifySessionCommandError?(pid:number,message:string,detail:string): Promise<void>;
}

// Structural copy of the shared one-view CLI host (1522231). The kernel
// owns the invocation and its PID; closing the dialog resolves this command.
export interface SessionCliViewHost {
	open(options:NativeViewOptions,receive:(message:ProgramMessage)=>void|Promise<void>,onClose:()=>void|Promise<void>):Promise<void>;
	send(type:string,payload?:CloneValue):void;
	close():Promise<void>;
}
export async function notifyLogoutError(view:SessionCliViewHost, services:SessionCliServices, signal:AbortSignal, message:string,detail:string):Promise<void>{
	if(signal.aborted)return;
	const icon=await services.icons.lookup('dialog-error',48);
	const closeIcon=await services.icons.lookup('window-close-symbolic',16);
	if(signal.aborted)return;
	let finish!:()=>void;
	const done=new Promise<void>(resolve=>{finish=resolve;});
	signal.addEventListener('abort',finish,{once:true});
	try{
		await view.open({title:'',kind:'window',modal:true,resizable:false}, received=>{
			if(received.type==='ready')view.send('cli-error-model',{message,detail,icon:icon?.url,closeIcon:closeIcon?.url});
			else if(received.type==='cli-error-close')finish();
		},finish);
		if(signal.aborted)finish();
		await done;
	}finally{
		signal.removeEventListener('abort',finish);
		await view.close();
	}
}

export const sessionCli = {
	names:sessionCommandNames,
	async run(invocation:Invocation, services:SessionCliServices, view?:SessionCliViewHost):Promise<{code:number}|{signal:number}> {
		if (!Number.isSafeInteger(invocation.pid)||invocation.pid<=0) throw Error('Session CLI requires kernel PID');
		let writes = Promise.resolve();
		const enqueue = (fd:1|2,bytes:Uint8Array) => {
			const copy = bytes.slice();
			writes = writes.then(()=>fd===1?invocation.stdout(copy):invocation.stderr(copy));
			// A writer may reject before the command reaches its next flush.
			void writes.catch(()=>{});
		};
		const command = invocation.argv[0]?.split('/').at(-1);
		const interrupted = new AbortController();
		let caught: number | undefined;
		const cancel = () => interrupted.abort();
		invocation.signal.addEventListener('abort',cancel,{once:true});
		if (invocation.signal.aborted) cancel();
		const offSignal = invocation.onSignal(number => {
			// iceauth/process.c register_signals: SIGHUP, SIGINT, SIGTERM.
			if (command === 'iceauth' && (number === 1 || number === 2 || number === 15)) {
				caught ??= number;
				interrupted.abort();
			}
		});
		const io:CommandIO = {
			argv:invocation.argv,env:invocation.env,cwd:invocation.cwd,
			stdinChunks:()=>invocation.stdin,
			stdin:async()=>{
				const parts:Uint8Array[]=[];
				let length=0;
				for await(const part of invocation.stdin){parts.push(part);length+=part.length;}
				const bytes=new Uint8Array(length);let at=0;
				for(const part of parts){bytes.set(part,at);at+=part.length;}
				return bytes;
			},
			stdout:bytes=>enqueue(1,bytes),stderr:bytes=>enqueue(2,bytes),
			flush:()=>writes,isatty:fd=>invocation.isatty(fd),signal:interrupted.signal,caughtSignal:()=>caught,
		};
		let code:number;
		try {
			if(command==='xfce4-session'){
				const log=(level:'WARNING'|'CRITICAL',message:string)=>io.stderr(encode(managerLogLine(invocation.pid,level,message,invocation.isatty(2))));
				code=await runManagerCommand(io,{
					fs:services.fs,log,
					ignoreSigpipe:async()=>{if(!invocation.setSignalDisposition)throw Error('Session CLI requires SIGPIPE disposition');await invocation.setSignalDisposition(13,'ignore');},
					initialize:async()=>{
						if(io.env.DBUS_SESSION_BUS_ADDRESS==='')throw Error('The given address is empty');
						const channel=services.xfconf.channel('xfce4-session');
						// The first read validates the connection, before option parsing.
						await channel.getProperty('/compat/LaunchGNOME',false);
						await startupAgents(channel,{...services,env:io.env},message=>log('WARNING',message));
					},
					start:async()=>{
						// Explicit commands are distinct kernel invocations. Only
						// the boot descriptor may acquire ICE and session ownership.
						// On the frozen running desktop a competing default name
						// is lost; do not create a second singleton.
						const name=io.env.XFCE4_SESSION_DBUS_BUS_NAME||'org.xfce.SessionManager';
						const [owned]=await services.bus.call('org.freedesktop.DBus','/org/freedesktop/DBus','org.freedesktop.DBus','NameHasOwner','s',[name]);
						if(owned)return 0;
						log('CRITICAL','Session manager boot controller is not running');
						return 1;
					},
				});
			} else if(command==='iceauth'){
				for(const signal of [1,2,15])await invocation.setSignalDisposition?.(signal,'catch');
				if(!services.guestAuthorityFs)throw Error('Native iceauth requires the guest authority filesystem');
				const fs=await services.guestAuthorityFs(invocation.pid);
				code=await runIceAuth(io,createIceAuthGuestServices(fs,invocation.pid));
			} else if(command==='xfce4-session-logout'){
				code=await runLogoutCommand(io,{
					bus:services.bus,
					notifyError:view?(message,detail)=>notifyLogoutError(view,services,interrupted.signal,message,detail):services.notifySessionCommandError?
						(message,detail)=>services.notifySessionCommandError!(invocation.pid,message,detail):undefined,
				});
			} else if(command==='xfce4-session-settings'){
				code=await runSessionSettingsCommand(io,services as PlatformServices,view);
			} else throw Error('Unknown native session CLI: '+command);
		} finally {
			offSignal();
			invocation.signal.removeEventListener('abort',cancel);
			await writes;
		}
		return {code};
	},
};

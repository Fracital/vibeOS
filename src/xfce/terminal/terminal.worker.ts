// xfce4-terminal terminal-screen.c: PTY lifecycle and terminal-app.c
// on-demand process ownership. All PTY bytes travel via real guest service.
// SPDX-License-Identifier: GPL-2.0-or-later
import type {NativePortContext,NativePortHandle,NativePortHost,NativeViewOptions} from '../../vgtk/platform/nativePorts';
import type {ProgramMessage} from '../../vgtk/shell';
import {prepareTerminal} from './application.ts';
import {TerminalPty,type PtySize} from './vte/pty.ts';
import type {GuestPty} from '../../vgtk/platform/types';

export async function startTerminal(host:NativePortHost,ctx:NativePortContext):Promise<NativePortHandle>{
	const service=ctx.services.pty;
	if(!service)throw Error('Native terminal requires the guest PTY RPC service');
	const launch=await prepareTerminal(ctx.services,ctx.argv,ctx.env);
	const settings=launch.settings;
	if(settings.toolbar)throw Error('Terminal toolbar view not yet ported');
	let dead=false,opened=false,ended=false,completed=false,status:number|undefined,guest:GuestPty|undefined;
	const complete=()=>{
		if(dead||completed||!ended||status===undefined)return;
		completed=true;
		ctx.send('child-exit',{status,hold:settings.hold});
	};
	const pty=new TerminalPty({
		async spawn(argv,options,handlers){
			guest=await service.spawn(argv,options,handlers);
			let erase:number|undefined;
			try{erase=await guest.getEraseChar();}catch(error){ctx.send('error',String(error));}
			ctx.send('pty-ready',{pid:guest.pid,erase});
			return guest;
		},
	},{
		data:bytes=>{if(!dead)ctx.send('data',bytes.slice());},
		exit:value=>{status=value;complete();},
		end:()=>{ended=true;complete();},
		error:error=>{if(!dead)ctx.send('error',String(error));},
	});
	const options:NativeViewOptions&{desktopId:string;iconName:string}={title:settings.title,desktopId:'xfce4-terminal.desktop',iconName:'org.xfce.terminal',maximized:settings.maximized,fullscreen:settings.fullscreen,resizable:true};
	try{await host.openView(options);ctx.send('settings',{...settings});}catch(e){dead=true;await pty.close();throw e;}
	return {
		async receive(message:ProgramMessage){
			if(dead)return;
			if(message.type==='size'){
				const s=message.payload as unknown as PtySize;
				if(!s||![s.rows,s.columns,s.pixelWidth,s.pixelHeight].every(Number.isSafeInteger)||s.rows<1||s.columns<2||s.pixelWidth<0||s.pixelHeight<0)throw Error('Invalid VTE allocation');
				if(!opened){
					opened=true;
					try{await pty.open(launch.argv,{...s,executable:launch.executable,cwd:launch.cwd,env:launch.env,callerPid:ctx.pid});}
					catch(e){ctx.send('error',String(e));ctx.send('request-close');}
				}else pty.resize(s);
			}else if(message.type==='input'){
				if(message.payload instanceof Uint8Array)pty.write(message.payload);
			}else if(message.type==='read-enabled'){
				await guest?.setReadEnabled(message.payload===true);
			}else if(message.type==='title'&&typeof message.payload==='string'){
				const title=launch.titleFor(message.payload);
				// Shared title seam is optional until the vgtk owner lands it.
				const update=(host as NativePortHost&{setTitle?:(title:string)=>Promise<void>}).setTitle;
				if(update)await update.call(host,title);
				ctx.send('title',title);
			}
		},
		async dispose(){if(dead)return;dead=true;await pty.close();},
	};
}

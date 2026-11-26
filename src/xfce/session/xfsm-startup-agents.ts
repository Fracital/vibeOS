// xfsm-startup.c:216-376, frozen Broadway guest.
// The frozen rootfs lacks all authentication agent executables. Do not
// create substitute host agents, or implement unused capture/FD seams.
import type { FileSystem } from '../../vgtk/platform/types';
import { findProgramInPath } from './xfsm-main.ts';
type Channel={getProperty<T>(name:string,fallback?:T):Promise<T|undefined>};
type Services={env:Readonly<Record<string,string>>;fs:Pick<FileSystem,'stat'>};
export async function startupAgents(channel:Channel,services:Services,warn:(message:string)=>void):Promise<void>{
	const find=(name:string)=>findProgramInPath(name,services.env,services.fs);
	if(await channel.getProperty('/compat/LaunchGNOME',false)&&await find('gnome-keyring-daemon')){
		warn('GNOME compatibility is enabled and gnome-keyring-daemon is found on the system. Skipping gpg/ssh-agent startup.');
		return;
	}
	let gpg:string|undefined;
	if(await channel.getProperty('/startup/gpg-agent/enabled',true)){
		gpg=await find('gpg-agent');
		if(!gpg)warn('No GPG agent found');
	}
	let ssh:string|undefined;
	let gpgSsh=false;
	if(await channel.getProperty('/startup/ssh-agent/enabled',true)){
		const type=await channel.getProperty<string>('/startup/ssh-agent/type');
		if(type===undefined||type===null||type==='ssh-agent'){
			ssh=await find('ssh-agent');
			if(!ssh)warn('No SSH authentication agent found');
		}else if(type==='gpg-agent'){
			gpgSsh=!!gpg;
			if(!gpg)warn('gpg-agent is configured as SSH agent, but gpg-agent is disabled or not found');
		}else warn('Unknown SSH authentication agent "'+type+'" set');
	}
	if(gpg||ssh||gpgSsh)throw Error('Authentication agent execution is outside the frozen guest target');
}
export async function startAssistiveTechnologies(launch:()=>Promise<number>,warn:(message:string)=>void):Promise<void>{
	// No at-spi desktop provider exists in ref-aefc3ef. The positive
	// GTK_MODULES export and X11 AT_SPI_IOR loop are not reached.
	if(await launch()>0)throw Error('Assistive technology provider is outside the frozen guest target');
	warn('No assistive technology service provider was started!');
}

// xfsm-manager.c, f6e8535b: load, choose, and load_settings.
// The guest key file is opened once so the chooser and client list see
// the same snapshot, even if another guest process modifies the cache.
import type { XfconfChannel } from '../../vgtk/platform/xfconfChannel';
import { XfsmSessionStore, type SavedSession } from './xfsm-session-store.ts';
import { XfsmProperties } from './xfsm-properties.ts';
import type { ChooserResult } from './xfsm-chooser.ts';
import { loadFailsafe } from './xfsm-failsafe.ts';
type Channel=Pick<XfconfChannel,'getProperty'|'setProperty'>;
export interface ManagerSettings {
	name:string;
	chooser:boolean;
	compatGnome:boolean;
	compatKde:boolean;
	startAt:boolean;
}
export async function chooseManagerSession(sessions:SavedSession[],choose:(sessions:SavedSession[],name:string)=>Promise<ChooserResult>,name:string):Promise<ChooserResult|undefined>{
	return sessions.length?choose(sessions,name):undefined;
}
export async function loadManagerSession(store:XfsmSessionStore,channel:Channel,settings:ManagerSettings,
	choose:(sessions:SavedSession[],name:string)=>Promise<ChooserResult>,warn:(message:string)=>void):Promise<XfsmProperties[]|null>{
	let file;
	try{file=await store.openKeyFile(true);}catch(error){warn('Failed to load session file: '+String(error));return [];}
	if(!file)return [];
	if(settings.chooser){
		const choice=await chooseManagerSession(store.sessionsFromFile(file),choose,settings.name);
		if(choice?.kind==='logout')return null;
		if(choice)settings.name=choice.name;
		if(choice?.kind!=='load'){warn('xfsm_manager_load_session: failed to choose session');return [];}
	}
	await channel.setProperty('/general/SessionName',settings.name);
	return store.propertiesFromFile(file,settings.name);
}
export async function loadManagerSettings(store:XfsmSessionStore,channel:Channel,settings:ManagerSettings,hostname:string,pid:number,
	choose:(sessions:SavedSession[],name:string)=>Promise<ChooserResult>,warn:(message:string)=>void){
	settings.name=await channel.getProperty('/general/SessionName','Default')||'Default';
	settings.chooser=await channel.getProperty('/chooser/AlwaysDisplay',false)??false;
	const saved=await loadManagerSession(store,channel,settings,choose,warn);
	if(saved===null)return {kind:'logout'} as const;
	if(saved.length)return {kind:'loaded',settings,properties:saved,failsafe:false} as const;
	return {kind:'loaded',settings,properties:await loadFailsafe(channel,hostname,pid),failsafe:true} as const;
}
export async function loadManager(store:XfsmSessionStore,channel:Channel,hostname:string,pid:number,
	choose:(sessions:SavedSession[],name:string)=>Promise<ChooserResult>,warn:(message:string)=>void){
	const settings:ManagerSettings={
		name:'Default',chooser:false,
		compatGnome:await channel.getProperty('/compat/LaunchGNOME',false)??false,
		compatKde:await channel.getProperty('/compat/LaunchKDE',false)??false,
		startAt:await channel.getProperty('/general/StartAssistiveTechnologies',false)??false,
	};
	return loadManagerSettings(store,channel,settings,hostname,pid,choose,warn);
}

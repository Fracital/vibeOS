// xfce4-terminal c99590fe terminal-preferences.c.
// SPDX-License-Identifier: GPL-2.0-or-later
import {preferenceSchema} from './preferences-data.ts';
import {parseRGBA,type RGBA} from './options.ts';
export type PreferenceName=keyof typeof preferenceSchema;
export type PreferenceValue=string|boolean|number|null;
export const preferenceNames=Object.keys(preferenceSchema) as PreferenceName[];
type Spec=readonly ['string',string,string|null]|readonly ['boolean',string,boolean]|
	readonly ['enum',string,number,readonly string[]]|readonly ['uint'|'double',string,number,number,number];
export interface PreferenceChannel{
	getProperty<T=unknown>(path:string,fallback?:T):Promise<T|undefined>;
	setProperty(path:string,value:string|boolean|number,signature?:string):Promise<void>;
	connect(signal:string,callback:(channel:unknown,path:string,value:unknown)=>void):number;
	disconnect(id:number):void;
}
const spec=(name:PreferenceName):Spec=>preferenceSchema[name];
export function defaultPreference(name:PreferenceName):PreferenceValue{return spec(name)[2];}
export function transformPreference(name:PreferenceName,raw:unknown):PreferenceValue {
	const s=spec(name);
	if(raw===undefined||raw===null)return s[2];
	switch(s[0]){
		case 'string':return typeof raw==='string'?raw:typeof raw==='boolean'?(raw?'TRUE':'FALSE'):typeof raw==='number'?String(raw):null;
		case 'boolean':return typeof raw==='string'?raw!=='FALSE':typeof raw==='number'||typeof raw==='boolean'?Boolean(raw):false;
		case 'enum':return typeof raw==='string'?Math.max(0,s[3].indexOf(raw)):typeof raw==='number'?Math.trunc(raw):0;
		case 'uint':return typeof raw==='string'?Number.parseInt(raw,10)>>>0:typeof raw==='number'?raw>>>0:0;
		case 'double':return typeof raw==='string'?Number.parseFloat(raw)||0:typeof raw==='number'?raw:0;
	}
}
export class TerminalPreferences {
	private readonly handlers=new Set<(name:PreferenceName)=>void>();
	private signal?:number;
	constructor(readonly channel?:PreferenceChannel){
		if(channel)this.signal=channel.connect('property-changed',(_,path)=>{
			const name=path.slice(1) as PreferenceName;
			if(Object.hasOwn(preferenceSchema,name))this.notify(name);
		});
	}
	private notify(name:PreferenceName):void {for(const f of [...this.handlers])f(name);}
	subscribe(handler:(name:PreferenceName)=>void):()=>void{
		this.handlers.add(handler);return ()=>this.handlers.delete(handler);
	}
	async get(name:PreferenceName):Promise<PreferenceValue>{
		return transformPreference(name,await this.channel?.getProperty('/'+name));
	}
	async set(name:PreferenceName,value:PreferenceValue):Promise<void>{
		if(!this.channel)return;
		const s=spec(name);
		if(s[0]==='enum'){
			if(typeof value!=='number'||!Number.isInteger(value)||!s[3][value])return;
			await this.channel.setProperty('/'+name,s[3][value],'s');return;
		}
		if(s[0]==='uint'||s[0]==='double'){
			if(typeof value!=='number'||!Number.isFinite(value)||value<s[3]||value>s[4]||s[0]==='uint'&&!Number.isInteger(value))return;
			await this.channel.setProperty('/'+name,value,s[0]==='uint'?'u':'d');return;
		}
		if(s[0]==='boolean'&&typeof value==='boolean')await this.channel.setProperty('/'+name,value,'b');
		else if(s[0]==='string'&&typeof value==='string')await this.channel.setProperty('/'+name,value,'s');
	}
	async color(name:PreferenceName):Promise<RGBA|undefined>{const s=await this.get(name);return typeof s==='string'&&s?parseRGBA(s):undefined;}
	async snapshot():Promise<Record<PreferenceName,PreferenceValue>>{
		return Object.fromEntries(await Promise.all(preferenceNames.map(async name=>[name,await this.get(name)]))) as Record<PreferenceName,PreferenceValue>;
	}
	// Caller supplies the [Configuration] group's entries from XfceRc. Migration
	// only runs when channel absent; resource lookup/RC parsing belongs to host.
	async migrate(entries:Readonly<Record<string,string>>,oldLocation:boolean):Promise<void>{
		for(const name of preferenceNames){
			const raw=entries[spec(name)[1]];
			if(raw!==undefined)await this.set(name,transformPreference(name,raw));
		}
		if(oldLocation){
			const colors:string[]=[];
			for(let n=1;n<=16;n++){const c=entries['ColorPalette'+n];if(c===undefined)break;colors.push(c);}
			// Preserve upstream n >= 16 behavior, including incomplete last entry.
			if(colors.length>=15)await this.set('color-palette',colors.join(';')+(colors.length===15?';':''));
		}
	}
	dispose():void{if(this.signal!==undefined)this.channel?.disconnect(this.signal);this.signal=undefined;this.handlers.clear();}
}

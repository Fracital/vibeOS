// xfce4-panel e801d6e2, plugins/launcher/launcher.c.
// GPL-2.0-or-later. Guest file and Garcon item load, launch and arrow layout.
import type { DesktopEntry, PlatformServices } from '../../../../vgtk/platform/index.ts';
import { desktopEntryFromText, parseDesktopFile, escapeValue, localeVariants } from '../../../../dom/desktopEntry.ts';
import type { PanelProperties } from '../../panel-application.ts';
export enum LauncherArrow { Default, North, West, East, South, Internal }
export function defaultArrowType(position:LauncherArrow,horizontal:boolean,rtl=false):LauncherArrow {
	return position===LauncherArrow.Default?(horizontal?(rtl?LauncherArrow.West:LauncherArrow.East):(rtl?LauncherArrow.North:LauncherArrow.South)):position;
}
export function sizeChanged(size:number,nrows:number,arrow:LauncherArrow,horizontal:boolean,visible:boolean) {
	const s=Math.trunc(size/nrows);
	let width=s,height=s;
	if(visible&&horizontal&&(arrow===LauncherArrow.East||arrow===LauncherArrow.West))width+=12;
	if(visible&&!horizontal&&(arrow===LauncherArrow.North||arrow===LauncherArrow.South))height+=12;
	return {width,height};
}
export interface LauncherItem {key:string;name:string;comment:string;icon:string}
export interface LauncherState {items:LauncherItem[];fallbackIcon:string;showLabel:boolean;disableTooltips:boolean;arrow:LauncherArrow}
let counter=0;
export class LauncherPlugin {
	private entries:{key:string;entry:DesktopEntry}[]=[];
	private urls:string[]=[];
	private readonly dir:string;
	private readonly locale:string;
	private savedKeys:string[]|undefined;
	private configuredKeys:string[]=[];
	constructor(private readonly services:Pick<PlatformServices,'fs'|'garcon'|'icons'|'launcher'|'env'>,
		private readonly id:number,private readonly properties:PanelProperties,private readonly scale:number,private readonly iconSize:number,
		private readonly save:(keys:string[],expected:string[])=>Promise<void>){
		const env=services.env;
		this.dir=(env.XDG_CONFIG_HOME||((env.HOME||'/home'+'/user')+'/.config'))+'/xfce4/panel/launcher-'+id;
		this.locale=env.LC_ALL||env.LC_MESSAGES||env.LANG||'C';
	}
	private async readItem(path:string,key:string):Promise<DesktopEntry|undefined>{
		try{
			const text=new TextDecoder().decode(await this.services.fs.readFile(path));
			const parsed=desktopEntryFromText(key,path,text,this.locale);
			if(!parsed)return undefined;
			return {...parsed,pathDirectory:parsed.workingDirectory};
		}catch{return undefined;}
	}
	private async duplicate(entry:DesktopEntry):Promise<{key:string;entry:DesktopEntry}>{
		try{
			await this.services.fs.mkdir(this.dir,true);
			const key=Math.floor(Date.now()/1000).toString()+(++counter)+'.desktop';
			const target=this.dir+'/'+key;
			const text=new TextDecoder().decode(await this.services.fs.readFile(entry.path));
			const file=parseDesktopFile(text);
			const group=file.groups.get('Desktop Entry');
			if(!group||file.errors.length)throw Error('Invalid desktop file '+entry.path);
			group.values.set('X-XFCE-Source',escapeValue('file://'+encodeURI(entry.path)));
			const variants=localeVariants(this.locale);
			const content=[...file.groups.values()].map(g=>'['+g.name+']\n'+[...g.values].filter(([name])=>{
				const match=/\[([^\]]+)\]$/.exec(name);
				return !match||variants.includes(match[1]);
			}).map(([name,value])=>name+'='+value).join('\n')).join('\n\n')+'\n';
			await this.services.fs.writeFileAtomic(target,new TextEncoder().encode(content));
			const copy=await this.readItem(target,key);
			if(copy)return {key,entry:copy};
		}catch{/* upstream retains original item if duplicate fails */}
		return {key:entry.id,entry};
	}
	async itemsLoad():Promise<void>{
		const values=Array.isArray(this.properties.items)?this.properties.items:[];
		let pool:DesktopEntry[]|undefined;
		const entries:{key:string;entry:DesktopEntry}[]=[];
		const retainedKeys:string[]=[];
		this.configuredKeys=values.filter((value):value is string=>typeof value==='string');
		for(const value of values){
			if(typeof value!=='string')continue;
			if(!value.endsWith('.desktop')){retainedKeys.push(value);continue;}
			let path:string|undefined;
			if(value.startsWith('file://')){try{path=decodeURIComponent(new URL(value).pathname);}catch{retainedKeys.push(value);continue;}}
			else if(value.startsWith('/'))path=value;
			else if(!value.includes('/'))path=this.dir+'/'+value;
			if(!path){retainedKeys.push(value);continue;}
			const item=await this.readItem(path,value);
			if(item){
				const loaded=path.startsWith(this.dir+'/')?{key:path.slice(this.dir.length+1),entry:item}:await this.duplicate(item);
				entries.push(loaded);retainedKeys.push(loaded.key);
				continue;
			}
			if(value.includes('/')){retainedKeys.push(value);continue;}
			pool??=await this.services.garcon.listApplications();
			const global=pool.find(entry=>entry.id===value);
			if(global){const loaded=await this.duplicate(global);entries.push(loaded);retainedKeys.push(loaded.key);}
			else retainedKeys.push(value);
		}
		this.entries=entries;
		if(JSON.stringify(retainedKeys)!==JSON.stringify(values))this.savedKeys=retainedKeys;
	}
	async persistMigratedItems():Promise<void>{
		if(this.savedKeys){const keys=this.savedKeys;this.savedKeys=undefined;await this.save(keys,this.configuredKeys);this.configuredKeys=keys;}
	}
	private async icon(name:string,size:number):Promise<string>{
		if(!name)return '';
		if(name.startsWith('/')){
			try{const url=await this.services.fs.openUrl(name);this.urls.push(url.releaseId);return url.url;}catch{return '';}
		}
		return (await this.services.icons.lookup(name,size,this.scale))?.url??'';
	}
	async snapshot():Promise<LauncherState>{
		const items:LauncherItem[]=[];
		for(const {key,entry} of this.entries)items.push({key,name:entry.name,comment:entry.comment??'',icon:await this.icon(entry.icon??'',this.iconSize)});
		return {items,fallbackIcon:items.length?'':await this.icon('org.xfce.panel.launcher',this.iconSize),showLabel:this.properties['show-label']===true,
			disableTooltips:this.properties['disable-tooltips']===true,arrow:Number(this.properties['arrow-position']??0)};
	}
	async itemExec(key:string,uris:string[]=[]):Promise<void>{
		const item=this.entries.find(e=>e.key===key);if(!item)return;
		await this.services.launcher.launch(item.entry,{uris});
		if(this.properties['move-first']===true&&this.entries[0]!==item){
			this.entries=[item,...this.entries.filter(e=>e!==item)];
			const keys=[item.key,...this.configuredKeys.filter(key=>key!==item.key)];
			await this.save(keys,this.configuredKeys);this.configuredKeys=keys;
		}
	}
	dispose():void{for(const id of this.urls)this.services.fs.releaseUrl(id);this.urls=[];}
}

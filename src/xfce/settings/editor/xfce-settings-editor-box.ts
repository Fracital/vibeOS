// xfce4-settings/xfce4-settings-editor/xfce-settings-editor-box.c
// aacc6077e924fc0947b906b5a45e1d86526bb6a1, (c) 2012 Nick Schermer.
// SPDX-License-Identifier: GPL-2.0-only
// Worker: channels, tree loading/removal, selection locks, reset and filter.
// GTK cell renderer and monitor window rendering are separate work.
import type { PlatformServices, Variant, XfconfChannel } from '../../../vgtk/platform';
import type { CloneValue } from '../../../vgtk/shell';
import { propertyValidationError } from './xfce-settings-prop-dialog';

export type PropertyRow={name:string;path:string;value?:Variant;locked:boolean;children:PropertyRow[]};
export function typeName(value?:Variant):string{
	if(!value)return 'Empty';
	if(value.signature.startsWith('a'))return 'Array';
	return ({s:'String',i:'Integer',u:'Integer',x:'Integer',t:'Integer',b:'Boolean',d:'Double'} as Record<string,string>)[value.signature]??value.signature;
}
export function gTypeName(value:Variant):string{
	return ({s:'gchararray',i:'gint',u:'guint',x:'gint64',t:'guint64',b:'gboolean',d:'gdouble',av:'GPtrArray'} as Record<string,string>)[value.signature]??value.signature;
}
export function valueText(value?:Variant):string{
	if(!value)return '';
	if(value.signature==='b')return value.value?'TRUE':'FALSE';
	if(value.signature==='av')return '['+(value.value as Variant[]).map(v=>valueText(v)).join(', ')+']';
	if(Array.isArray(value.value))return '['+value.value.map(String).join(', ')+']';
	return String(value.value);
}
export class PropertyTree{
	readonly roots:PropertyRow[]=[];
	private readonly rows=new Map<string,PropertyRow>();
	get(path:string):PropertyRow|undefined{return this.rows.get(path);}
	load(path:string,value:Variant,locked:boolean):void{
		let siblings=this.roots,parent='';
		for(const name of path.slice(1).split('/')){
			parent+='/'+name;let row=this.rows.get(parent);
			if(!row){row={name,path:parent,locked:false,children:[]};siblings.push(row);this.rows.set(parent,row);}
			siblings=row.children;
		}
		const row=this.rows.get(path)!;row.value=structuredClone(value);row.locked=locked;
	}
	remove(path:string):void{
		const row=this.rows.get(path);if(!row)return;
		row.value=undefined;row.locked=false;
		let p=path;
		while(p){
			const child=this.rows.get(p);if(!child||child.children.length||child.value)break;
			const parent=p.slice(0,p.lastIndexOf('/')),siblings=parent?this.rows.get(parent)!.children:this.roots;
			siblings.splice(siblings.indexOf(child),1);this.rows.delete(p);p=parent;
		}
	}
	// GLib NFKD + casefold subset (JS cannot perform all GLib casefold mappings).
	filter(query:string):PropertyRow[]{
		const fold=(s:string)=>s.normalize('NFKD').toLowerCase().replace(/ß/g,'ss').replace(/ς/g,'σ');
		const q=fold(query);
		function visible(row:PropertyRow):PropertyRow|undefined{
			const children=row.children.map(visible).filter((r):r is PropertyRow=>!!r);
			return !q||fold(row.name).includes(q)||fold(valueText(row.value)).includes(q)||children.length?{...row,children}:undefined;
		}
		return this.roots.map(visible).filter((r):r is PropertyRow=>!!r);
	}
}
type Send=(type:string,payload?:CloneValue)=>void;
export class SettingsEditorBox{
	private channel?:XfconfChannel;
	private signal?:number;
	private generation=0;
	private loading=false;
	private queued:[string,Variant|undefined][]=[];
	private tree=new PropertyTree();
	private channelLocked=false;
	private names:string[]=[];
	private query='';
	private changeChain:Promise<void>=Promise.resolve();
	private disposed=false;
	private monitors=new Map<number,{channel:XfconfChannel;signal:number}>();
	constructor(private readonly services:Pick<PlatformServices,'xfconf'>,private readonly send:Send){}
	// C 445-483.
	async loadChannels():Promise<void>{
		if(!this.services.xfconf.listChannels)throw Error('Xfconf channel enumeration is unavailable');
		this.names=await this.services.xfconf.listChannels();
		this.send('channels',{names:this.names,selected:this.channel?.name});
	}
	// C 763-829: subscribe before querying; replay changes occurring during load.
	async selectChannel(name:string):Promise<void>{
		if(!this.names.includes(name))throw Error('Unknown xfconf channel');
		this.disconnect();const gen=++this.generation;
		const channel=this.channel=this.services.xfconf.channel(name);
		this.tree=new PropertyTree();this.loading=true;this.queued=[];
		this.signal=channel.connect('property-changed-variant',(_,path,value)=>{
			if(this.disposed||this.generation!==gen)return;
			if(this.loading)this.queued.push([path,value]);
			else this.enqueueChange(gen,channel,path,value);
		});
		try{
			const [props,locked]=await Promise.all([channel.getPropertiesVariants('/'),channel.isPropertyLocked('/')]);
			const tree=new PropertyTree();
			for(const [path,value] of Object.entries(props))tree.load(path,value,await channel.isPropertyLocked(path));
			if(this.disposed||gen!==this.generation)return;
			this.tree=tree;this.channelLocked=locked;this.loading=false;
			const queued=this.queued.splice(0);
			for(const [path,value] of queued)this.enqueueChange(gen,channel,path,value);
			await this.changeChain;
			if(!this.disposed&&gen===this.generation)this.publish();
		}catch(error){if(gen===this.generation)this.loading=false;throw error;}
	}
	private enqueueChange(gen:number,channel:XfconfChannel,path:string,value:Variant|undefined):void{
		this.changeChain=this.changeChain.catch(()=>{}).then(async()=>{
			if(this.disposed||gen!==this.generation)return;
			if(value){
				const locked=await channel.isPropertyLocked(path);
				if(this.disposed||gen!==this.generation)return;
				this.tree.load(path,value,locked);
			}else this.tree.remove(path);
			this.publish();
		}).catch(error=>this.send('error',String(error)));
	}
	filter(query:string){this.query=query;this.publish();}
	publish(){
		// Preserve raw typed scalar/array data; CloneValue includes BigInt.
		const rows=(list:PropertyRow[]):CloneValue=>list.map(row=>({name:row.name,path:row.path,locked:row.locked,type:typeName(row.value),signature:row.value?.signature,value:row.value?.value as CloneValue,text:valueText(row.value),children:rows(row.children)}));
		this.send('properties',{channel:this.channel?.name,locked:this.channelLocked,rows:rows(this.tree.filter(this.query))});
	}
	// C 1181-1260, 1539-1597. Recheck lock at mutation time.
	async setProperty(path:string,value:Variant):Promise<void>{
		const channel=this.channel;if(!channel)throw Error('No selected channel');
		const invalid=propertyValidationError(path);if(invalid)throw Error(invalid);
		if(await channel.isPropertyLocked('/')||await channel.isPropertyLocked(path))throw Error('Property is locked: '+path);
		await channel.setPropertyVariant(path,value);
	}
	async resetProperty(path:string,confirmed:boolean):Promise<void>{
		const channel=this.channel;if(!confirmed||!channel||!this.tree.get(path)?.value)return;
		if(await channel.isPropertyLocked('/')||await channel.isPropertyLocked(path))throw Error('Property is locked: '+path);
		await channel.resetProperty(path,false);
	}
	async resetChannel(confirmed:boolean):Promise<void>{
		const channel=this.channel;if(!confirmed||!channel)return;
		if(await channel.isPropertyLocked('/'))throw Error('Channel is locked: '+channel.name);
		await channel.resetProperty('/',true);await this.loadChannels();
		if(this.names.includes(channel.name))await this.selectChannel(channel.name);
		else if(this.names.length)await this.selectChannel(this.names[0]);
		else {this.disconnect();this.channel=undefined;this.tree=new PropertyTree();this.channelLocked=false;this.publish();}
	}
	// C 887-1040. Each monitor owns its subscription, even after selection
	// changes. The view prepends entries to its GtkTextBuffer.
	startMonitor(id:number,name:string):void{
		if(!this.names.includes(name))throw Error('Unknown channel');
		this.stopMonitor(id);
		const channel=this.services.xfconf.channel(name);
		const signal=channel.connect('property-changed-variant',(_,path,value)=>{
			const formatted=value?gTypeName(value)+': '+valueText(value):'reset';
			this.send('monitor-line',{id,text:Math.floor(Date.now()/1000)+': '+path+' ('+formatted+')\n'});
		});
		this.monitors.set(id,{channel,signal});
		this.send('monitor-line',{id,text:'start monitoring channel "'+name+'"\n'});
	}
	stopMonitor(id:number):void{const m=this.monitors.get(id);if(m)m.channel.disconnect(m.signal);this.monitors.delete(id);}
	private disconnect(){if(this.signal!==undefined)this.channel?.disconnect(this.signal);this.signal=undefined;this.generation++;}
	dispose(){this.disposed=true;this.disconnect();for(const id of [...this.monitors.keys()])this.stopMonitor(id);}
}

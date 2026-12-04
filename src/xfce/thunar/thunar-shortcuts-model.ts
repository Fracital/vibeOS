// Thunar 4.21.7 c5787ce8, thunar/thunar-shortcuts-model.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Places, filesystem and GTK bookmarks. Devices, GVfs mounts, mutation and
// eject require the real guest volume monitor/operations.
import type { FileSystem, IconLookup } from '../../vgtk/platform/types';
import { ThunarFileCache, localLocation, fileLocation, type ThunarFile } from './thunar-file';
import type { ThunarFileMetadata } from './thunar-file-metadata';
import type { ThunarPreferences } from './thunar-preferences';
import type { ShortcutGroup, ShortcutVisibilityRow } from './thunar-menu';
export interface Shortcut { label:string; uri:string|null; iconUrl:string; tooltip:string; group?:ShortcutGroup }
export function parseBookmarks(text:string):{uri:string;label?:string}[]{
	const entries:{uri:string;label?:string}[]=[];
	for(const line of text.split(/\r?\n/)){
		if(!line.trim())continue;
		const split=line.indexOf(' '),uri=split<0?line:line.slice(0,split);
		try{entries.push({uri:fileLocation(uri).uri,label:split<0?undefined:line.slice(split+1)||undefined})}catch{}
	}
	return entries;
}
export class ThunarShortcutsModel {
	private generation=0;
	private fileRetentions:(()=>void)[]=[];
	private disposed=false;
	private stopWatch?:()=>void;
	private readonly prefSignals:number[]=[];
	private readonly bookmarkPath:string;
	private readonly fs:FileSystem;
	private readonly files:ThunarFileCache;
	private readonly metadata:ThunarFileMetadata;
	private readonly icons:IconLookup;
	private readonly prefs:ThunarPreferences;
	private readonly env:Readonly<Record<string,string>>;
	private readonly scale:()=>number;
	private readonly update:(rows:Shortcut[])=>void;
	// every shortcut with its hidden state, headers included, as the child
	// model thunar_shortcuts_view_context_menu_visibility walks
	private allRows:ShortcutVisibilityRow[]=[];
	constructor(fs:FileSystem,files:ThunarFileCache,metadata:ThunarFileMetadata,icons:IconLookup,prefs:ThunarPreferences,env:Readonly<Record<string,string>>,scale:()=>number,update:(rows:Shortcut[])=>void){
		this.fs=fs;
		this.files=files;
		this.metadata=metadata;
		this.icons=icons;
		this.prefs=prefs;
		this.env=env;
		this.scale=scale;
		this.update=update;
		const home=env.HOME??'/home/user';
		this.bookmarkPath=(env.XDG_CONFIG_HOME??home+'/.config')+'/gtk-3.0/bookmarks';
	}
	start():void{
		for(const name of ['hidden-bookmarks','shortcuts-icon-size'])this.prefSignals.push(this.prefs.connect('notify::'+name,()=>void this.reload()));
		try{this.stopWatch=this.fs.watch(this.bookmarkPath,()=>void this.reload())}catch{}
		void this.reload();
	}
	async reload():Promise<void>{
		const generation=++this.generation,home=this.env.HOME??'/home/user';
		const hidden=new Set(this.prefs.getProperty<string[]|null>('hidden-bookmarks')??[]);
		const size=Number(this.prefs.getProperty<string>('shortcuts-icon-size').split('_').pop())||24;
		const placeRows:Shortcut[]=[],deviceRows:Shortcut[]=[],modelFiles=new Set<ThunarFile>();
		// thunar_shortcuts_model_shortcut_places, _devices and _network order
		// the rows by group; only the Network header remains without GVfs
		const allRows:ShortcutVisibilityRow[]=[{group:'places-header',name:'Places',visible:true,uri:''}];
		const add=async(rows:Shortcut[],group:ShortcutGroup,uri:string,label?:string,icon?:string,tooltip='')=>{
			const file=await this.files.getForUri(uri).catch(()=>null);
			if(!file)return;
			modelFiles.add(file);
			allRows.push({group,name:label??file.displayName,visible:!hidden.has(file.uri),uri:file.uri});
			if(hidden.has(file.uri)||rows.some(row=>row.uri===file.uri))return;
			const iconUrl=icon?(await this.icons.lookup(icon,size,this.scale()).catch(()=>undefined))?.url:await this.metadata.icon(file,size,this.scale()).catch(()=>undefined);
			rows.push({label:label??file.displayName,uri:file.uri,iconUrl:iconUrl??'',tooltip,group});
		};
		await add(placeRows,'places-default',localLocation(home).uri,undefined,'go-home','Open the home folder');
		const desktop=(await this.metadata.getSpecialDirs()).get('DESKTOP');
		if(desktop&&desktop!==home)await add(placeRows,'places-default',localLocation(desktop).uri,undefined,undefined,'Open the desktop folder');
		const bookmarks=await this.fs.readFile(this.bookmarkPath).then(data=>parseBookmarks(new TextDecoder().decode(data))).catch(()=>[]);
		for(const entry of bookmarks)await add(placeRows,'places-bookmarks',entry.uri,entry.label);
		allRows.push({group:'devices-header',name:'Devices',visible:true,uri:''});
		await add(deviceRows,'devices-filesystem','file:///','File System','drive-harddisk','Browse the file system');
		allRows.push({group:'network-header',name:'Network',visible:true,uri:''});
		if(this.disposed||generation!==this.generation)return;
		this.allRows=allRows;
		const previous=this.fileRetentions;
		this.fileRetentions=[...modelFiles].map(file=>this.files.retain(file));
		for(const release of previous)release();
		const heading=(label:string):Shortcut=>({label,uri:null,iconUrl:'',tooltip:''});
		this.update([...placeRows.length?[heading('Places'),...placeRows]:[],...deviceRows.length?[heading('Devices'),...deviceRows]:[]]);
	}
	getAllRows():readonly ShortcutVisibilityRow[]{return this.allRows}
	// thunar_shortcuts_model_set_hidden for a file shortcut: the URI leaves
	// `hidden-bookmarks` and is appended when it should hide
	async setHidden(uri:string,hidden:boolean):Promise<void>{
		const list=(this.prefs.getProperty<string[]|null>('hidden-bookmarks')??[]).filter(entry=>entry!==uri);
		if(hidden)list.push(uri);
		await this.prefs.set('hidden-bookmarks',list);
	}
	// Persist a new folder URI to gtk-3.0/bookmarks and refresh the sidebar.
	async addBookmark(uri:string):Promise<void>{
		let normalized:string;
		try{normalized=fileLocation(uri).uri}catch{return}
		const existing=await this.fs.readFile(this.bookmarkPath).then(data=>new TextDecoder().decode(data)).catch(()=>'');
		const entries=parseBookmarks(existing);
		if(entries.some(entry=>entry.uri===normalized)){
			await this.setHidden(normalized,false);
			return;
		}
		const dir=this.bookmarkPath.slice(0,this.bookmarkPath.lastIndexOf('/'));
		if(dir)await this.fs.mkdir(dir,true).catch(()=>{});
		const prefix=existing&&!existing.endsWith('\n')?existing+'\n':existing;
		const payload=new TextEncoder().encode(prefix+normalized+'\n');
		if(this.fs.writeFileAtomic)await this.fs.writeFileAtomic(this.bookmarkPath,payload);
		else await this.fs.writeFile(this.bookmarkPath,payload);
		await this.setHidden(normalized,false);
		await this.reload();
	}
	dispose():void{this.disposed=true;this.generation++;for(const release of this.fileRetentions)release();this.fileRetentions=[];this.stopWatch?.();for(const id of this.prefSignals)this.prefs.disconnect(id)}
}

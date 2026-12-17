// Thunar 4.21.7 c5787ce8, thunar/thunar-shortcuts-model.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Places, filesystem and GTK bookmarks. Devices, GVfs mounts, mutation and
// eject require the real guest volume monitor/operations.
import type { FileSystem, IconLookup } from '../../vgtk/platform/types';
import { ThunarFileCache, localLocation, fileLocation, type ThunarFile } from './thunar-file';
import type { ThunarFileMetadata } from './thunar-file-metadata';
import type { ThunarPreferences } from './thunar-preferences';
import type { ShortcutGroup, ShortcutVisibilityRow } from './thunar-menu';
export interface Shortcut { label:string; uri:string|null; iconUrl:string; tooltip:string; group?:ShortcutGroup; mounted?:boolean; ejectIconUrl?:string; deviceId?:string; pixelated?:boolean }
export interface GoogleDriveShortcutState { mounted:boolean; email?:string|null; syncEnabled?:boolean; syncing?:boolean }
export interface GVfsShortcutMount {
	key:string;
	scheme:string;
	id:string;
	label:string;
	iconName:string;
	iconUrl?:string;
	dimmedIconUrl?:string;
	pixelatedIcon?:boolean;
	mountPath:string;
	friendlyPath?:string;
	mounted:boolean;
	removable:boolean;
	canEject:boolean;
	readOnly:boolean;
	metadata?:Readonly<Record<string,string|number|boolean>>;
}

const gdriveSvg=(dimmed:boolean):string=>{
	const inner=
		'<g transform="translate(4.35,9)">'+
		'<path d="m6.6 66.85 3.85 6.65c.8 1.4 1.95 2.5 3.3 3.3l13.75-23.8h-27.5c0 1.55.4 3.1 1.2 4.5z" fill="#0066da"/>'+
		'<path d="m43.65 25-13.75-23.8c-1.35.8-2.5 1.9-3.3 3.3l-25.4 44a9.06 9.06 0 0 0 -1.2 4.5h27.5z" fill="#00ac47"/>'+
		'<path d="m73.55 76.8c1.35-.8 2.5-1.9 3.3-3.3l1.6-2.75 7.65-13.25c.8-1.4 1.2-2.95 1.2-4.5h-27.502l5.852 11.5z" fill="#ea4335"/>'+
		'<path d="m43.65 25 13.75-23.8c-1.35-.8-2.9-1.2-4.5-1.2h-18.5c-1.6 0-3.15.45-4.5 1.2z" fill="#00832d"/>'+
		'<path d="m59.8 53h-32.3l-13.75 23.8c1.35.8 2.9 1.2 4.5 1.2h50.8c1.6 0 3.15-.45 4.5-1.2z" fill="#2684fc"/>'+
		'<path d="m73.4 26.5-12.7-22c-.8-1.4-1.95-2.5-3.3-3.3l-13.75 23.8 16.15 28h27.45c0-1.55-.4-3.1-1.2-4.5z" fill="#ffba00"/>'+
		'</g>';
	const filter=dimmed?'<defs><filter id="d"><feColorMatrix type="saturate" values="0.35"/></filter></defs>':'';
	const wrapped=dimmed?'<g opacity="0.48" filter="url(#d)">'+inner+'</g>':inner;
	return 'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">'+filter+wrapped+'</svg>');
};
export const GOOGLE_DRIVE_ICON_DATA_URI=gdriveSvg(false);
export const GOOGLE_DRIVE_ICON_DIMMED_DATA_URI=gdriveSvg(true);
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
	private gdriveState:GoogleDriveShortcutState={mounted:false};
	private gvfsMounts:GVfsShortcutMount[]=[];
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
	setGoogleDriveState(next:GoogleDriveShortcutState):void{
		const changed=
			this.gdriveState.mounted!==next.mounted||
			this.gdriveState.email!==next.email||
			this.gdriveState.syncEnabled!==next.syncEnabled||
			this.gdriveState.syncing!==next.syncing;
		this.gdriveState={...next};
		if(changed&&!this.disposed)void this.reload();
	}
	setGVfsMounts(next:readonly GVfsShortcutMount[]):void{
		const serialized=JSON.stringify(next);
		if(serialized===JSON.stringify(this.gvfsMounts))return;
		this.gvfsMounts=next.map(item=>({...item}));
		if(!this.disposed)void this.reload();
	}
	async reload():Promise<void>{
		const generation=++this.generation,home=this.env.HOME??'/home/user';
		const hidden=new Set(this.prefs.getProperty<string[]|null>('hidden-bookmarks')??[]);
		const size=Number(this.prefs.getProperty<string>('shortcuts-icon-size').split('_').pop())||24;
		const scale=this.scale();
		type Spec={group:ShortcutGroup;uri:string;label?:string;icon?:string;tooltip:string};
		type Resolved={spec:Spec;file:ThunarFile;iconUrl:string};
		const resolve=async(spec:Spec):Promise<Resolved|null>=>{
			const file=await this.files.getForUri(spec.uri).catch(()=>null);
			if(!file)return null;
			const iconUrl=hidden.has(file.uri)
				?''
				:(spec.icon?(await this.icons.lookup(spec.icon,size,scale).catch(()=>undefined))?.url:await this.metadata.icon(file,size,scale).catch(()=>undefined))??'';
			return {spec,file,iconUrl};
		};
		const homeSpec:Spec={group:'places-default',uri:localLocation(home).uri,icon:'go-home',tooltip:'Open the home folder'};
		const fsSpec:Spec={group:'devices-filesystem',uri:'file:///',label:'File System',icon:'drive-harddisk',tooltip:'Browse the file system'};
		const [homeResolved,fsResolved,specialDirs,bookmarks]=await Promise.all([
			resolve(homeSpec),
			resolve(fsSpec),
			this.metadata.getSpecialDirs(),
			this.fs.readFile(this.bookmarkPath).then(data=>parseBookmarks(new TextDecoder().decode(data))).catch(()=>[]),
		]);
		const desktop=specialDirs.get('DESKTOP');
		const extraSpecs:Spec[]=[
			...(desktop&&desktop!==home?[{group:'places-default' as const,uri:localLocation(desktop).uri,tooltip:'Open the desktop folder'}]:[]),
			...bookmarks.map(entry=>({group:'places-bookmarks' as const,uri:entry.uri,label:entry.label,tooltip:''})),
		];
		const extraResolved=await Promise.all(extraSpecs.map(resolve));
		if(this.disposed||generation!==this.generation)return;
		const placeRows:Shortcut[]=[],deviceRows:Shortcut[]=[],modelFiles=new Set<ThunarFile>();
		// thunar_shortcuts_model_shortcut_places, _devices and _network order
		// the rows by group; only the Network header remains without GVfs
		const allRows:ShortcutVisibilityRow[]=[{group:'places-header',name:'Places',visible:true,uri:''}];
		const append=(rows:Shortcut[],item:Resolved|null)=>{
			if(!item)return;
			const {spec,file,iconUrl}=item;
			modelFiles.add(file);
			allRows.push({group:spec.group,name:spec.label??file.displayName,visible:!hidden.has(file.uri),uri:file.uri});
			if(hidden.has(file.uri)||rows.some(row=>row.uri===file.uri))return;
			rows.push({label:spec.label??file.displayName,uri:file.uri,iconUrl,tooltip:spec.tooltip||`Open "${spec.label??file.displayName}"`,group:spec.group});
		};
		append(placeRows,homeResolved);
		for(const item of extraResolved)append(placeRows,item);
		allRows.push({group:'devices-header',name:'Devices',visible:true,uri:''});
		append(deviceRows,fsResolved);
		const gdriveMounted=this.gdriveState.mounted;
		const gdriveUri=gdriveMounted?'file:///mnt/gdrive':'gdrive://unmounted';
		const gdriveHiddenKey='gdrive://device';
		allRows.push({group:'devices-mounts',name:'Google Drive',visible:!hidden.has(gdriveHiddenKey),uri:gdriveHiddenKey});
		if(!hidden.has(gdriveHiddenKey)){
			let ejectIconUrl='';
			if(gdriveMounted){
				const ejectIcon=
					(await this.icons.lookup('media-eject-symbolic',16,scale).catch(()=>undefined))??
					(await this.icons.lookup('media-eject',16,scale).catch(()=>undefined));
				ejectIconUrl=ejectIcon?.url??'';
			}
			const accountNote=this.gdriveState.email?` (${this.gdriveState.email})`:'';
			const syncNote=this.gdriveState.syncing?' [Syncing...]':this.gdriveState.syncEnabled?' [Sync active]':'';
			deviceRows.push({
				label:'Google Drive',
				uri:gdriveUri,
				iconUrl:gdriveMounted?GOOGLE_DRIVE_ICON_DATA_URI:GOOGLE_DRIVE_ICON_DIMMED_DATA_URI,
				tooltip:gdriveMounted
					?`Google Drive${accountNote} - /mnt/gdrive${syncNote}`
					:'Google Drive (unmounted) - click to connect',
				group:'devices-mounts',
				mounted:gdriveMounted,
				ejectIconUrl,
				deviceId:'gdrive',
			});
		}
		const ejectIconResolved=
			(await this.icons.lookup('media-eject-symbolic',16,scale).catch(()=>undefined))??
			(await this.icons.lookup('media-eject',16,scale).catch(()=>undefined));
		const gvfsEjectIconUrl=ejectIconResolved?.url??'';
		const vmMountRank=(mount:GVfsShortcutMount):number=>{
			if(mount.scheme!=='vm')return 3;
			const state=typeof mount.metadata?.vmState==='string'?mount.metadata.vmState:'';
			const isLive=mount.metadata?.isLive===true||state==='running'||state==='paused';
			if(mount.mounted&&(state==='running'||(isLive&&state!=='paused')))return 0;
			if(mount.mounted&&state==='paused')return 1;
			if(mount.mounted&&state==='saved')return 2;
			return mount.mounted?4:5;
		};
		const sortedMounts=[...this.gvfsMounts].sort((a,b)=>vmMountRank(a)-vmMountRank(b)||a.label.localeCompare(b.label));
		for(const mount of sortedMounts){
			if(mount.scheme==='trash'||mount.scheme==='gdrive')continue;
			if(!mount.mounted&&mount.scheme!=='vm')continue;
			const targetPath=mount.friendlyPath??mount.mountPath;
			const mountUri=mount.mounted?localLocation(targetPath).uri:`${mount.scheme}://${encodeURIComponent(mount.id)}/unmounted`;
			const hiddenKey='gvfs://'+mount.key;
			const vmState=mount.scheme==='vm'&&typeof mount.metadata?.vmState==='string'?mount.metadata.vmState:'';
			const isLiveVm=mount.scheme==='vm'&&(mount.metadata?.isLive===true||vmState==='running'||vmState==='paused');
			const stateTag=mount.scheme==='vm'
				?(vmState==='paused'
					?' (Paused)'
					:vmState==='running'||isLiveVm
						?' (Running)'
						:'')
				:'';
			const baseLabel=mount.scheme==='vm'
				?mount.label
					.replace(/^Windows\s+/,'Win ')
					.replace(/\s+(?:Floppy Disk|Local Disk|Hard Disk|CD Drive|CD-ROM)\s+(\([A-Z]:\))$/,' $1')
				:mount.label;
			const displayLabel=baseLabel+stateTag;
			allRows.push({group:'devices-mounts',name:displayLabel,visible:!hidden.has(hiddenKey),uri:hiddenKey});
			if(hidden.has(hiddenKey))continue;
			const chosenIcon=mount.mounted?(mount.iconUrl||''):(mount.dimmedIconUrl||mount.iconUrl||'');
			const iconUrl=chosenIcon||(await this.icons.lookup(mount.iconName||'drive-removable-media',size,scale).catch(()=>undefined))?.url||'';
			const tooltip=mount.mounted
				?(mount.scheme==='vm'
					?(vmState==='paused'
						?`${mount.label} (Paused) - ${targetPath}`
						:vmState==='running'||isLiveVm
							?`${mount.label} (Running) - ${targetPath}`
							:vmState==='saved'
								?`${mount.label} (Saved) - ${targetPath}`
								:`${mount.label} (VM disk) - ${targetPath}`)
					:`${mount.label} (${mount.scheme}://${mount.id}) - ${targetPath}${mount.readOnly?' [Read-only]':''}`)
				:`${mount.label} (unmounted) - click to mount at ${targetPath}`;
			deviceRows.push({
				label:displayLabel,
				uri:mountUri,
				iconUrl,
				tooltip,
				group:'devices-mounts',
				mounted:mount.mounted,
				ejectIconUrl:mount.mounted&&mount.canEject?gvfsEjectIconUrl:'',
				deviceId:'gvfs:'+mount.key,
				pixelated:Boolean(mount.pixelatedIcon),
			});
		}
		allRows.push({group:'network-header',name:'Network',visible:true,uri:''});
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
	// Remove a folder URI from gtk-3.0/bookmarks and refresh the sidebar.
	async removeBookmark(uri:string):Promise<void>{
		let normalized:string;
		try{normalized=fileLocation(uri).uri}catch{return}
		const existing=await this.fs.readFile(this.bookmarkPath).then(data=>new TextDecoder().decode(data)).catch(()=>'');
		const kept=existing.split(/\r?\n/).filter(line=>{
			const trimmed=line.trim();
			if(!trimmed)return false;
			const split=trimmed.indexOf(' '),rawUri=split<0?trimmed:trimmed.slice(0,split);
			try{return fileLocation(rawUri).uri!==normalized}catch{return true}
		});
		const payload=new TextEncoder().encode(kept.length?kept.join('\n')+'\n':'');
		if(this.fs.writeFileAtomic)await this.fs.writeFileAtomic(this.bookmarkPath,payload);
		else await this.fs.writeFile(this.bookmarkPath,payload);
		await this.reload();
	}
	dispose():void{this.disposed=true;this.generation++;for(const release of this.fileRetentions)release();this.fileRetentions=[];this.stopWatch?.();for(const id of this.prefSignals)this.prefs.disconnect(id)}
}

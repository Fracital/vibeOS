// Icon theme directory selection from the actual guest index.theme.
import type { FileSystem, IconLookup, IconResult, IconSurfaceSpec } from './types';
import { WINXP_ICON_THEME, resolveWinxpIcon } from '../../dom/winxpIcons';
export function ini(text:string):Map<string,Map<string,string>>{
	const result=new Map<string,Map<string,string>>();let section:Map<string,string>|undefined;
	for(const line of text.split(/\r?\n/)){
		const value=line.trim();if(!value||value.startsWith('#'))continue;
		const header=/^\[([^\]]+)\]$/.exec(value);
		if(header){section=result.get(header[1])??new Map();result.set(header[1],section);continue;}
		const at=line.indexOf('=');if(at>0)section?.set(line.slice(0,at).trim(),line.slice(at+1));
	}
	return result;
}
type DirectoryKind='Fixed'|'Scalable'|'Threshold';
interface Directory {path:string;size:number;scale:number;minimum:number;maximum:number;kind:DirectoryKind}
// gtkicontheme.c: theme_dir_size_difference and compare_dir_matches.
// Keep the upstream logical-size check for the Scalable upper bound.
function sizeDifference(d:Directory,size:number,scale:number):number{
 const wanted=size*scale,low=d.minimum*d.scale,high=d.maximum*d.scale;
 if(d.kind==='Fixed')return Math.abs(wanted-d.size*d.scale);
 if(wanted<low)return low-wanted;
 if((d.kind==='Scalable'?size:wanted)>high)return wanted-high;
 return 0;
}
function betterDirectory(a:Directory,da:number,b:Directory,db:number,size:number,scale:number):boolean{
 if(da===0){if(db!==0)return true;}
 else{
  if(a.size>=size&&b.size<size)return true;
  if(a.size<size&&b.size>=size)return false;
  if(da<db)return true;
  if(da>db)return false;
 }
 if(a.scale===scale&&b.scale!==scale)return true;
 if(a.scale!==scale&&b.scale===scale)return false;
 if(a.kind!=='Scalable'&&b.kind==='Scalable')return true;
 if(a.kind==='Scalable'&&b.kind!=='Scalable')return false;
 return Math.abs(size*scale-a.size*a.scale)<=Math.abs(size*scale-b.size*b.scale);
}
interface Theme {directories:Directory[];inherits:string[]}
interface IconMatch {path:string;directory:Directory}
// gtkicontheme.c: icon_info_ensure_scale_and_pixbuf and the unscaled
// lookup in choose_icon. Keep a fixed/threshold icon at the 1x lookup's
// logical size, even if the 2x lookup selects a different directory.
function naturalSurface(directory:Directory,unscaled:Directory|undefined,size:number,scale:number):IconSurfaceSpec{
 if(directory.kind==='Fixed'||directory.kind==='Threshold')return {scale,factor:unscaled&&scale!==1?unscaled.size*scale/(directory.size*directory.scale):1};
 const wanted=size*scale,dirScale=directory.scale;
 const factor=wanted<directory.minimum*dirScale?directory.minimum/directory.size:wanted>directory.maximum*dirScale?directory.maximum/directory.size:wanted/(directory.size*dirScale);
 return {scale,factor};
}
const comma=(value:string|undefined)=>(value??'').split(',').map(v=>v.trim()).filter(Boolean);
const safeName=(name:string)=>!!name&&!/[\/\\\0]/.test(name)&&name!=='.'&&name!=='..';
export class GuestIconLookup implements IconLookup{
	private theme='Tango';
	private readonly themes=new Map<string,Promise<Theme>>();
	private readonly directoryEntries=new Map<string,Promise<Set<string>>>();
	private readonly fileChecks=new Map<string,Promise<boolean>>();
	private readonly mtimes=new Map<string,string>();
	private lastRescan=0;
	private rescan?:Promise<void>;
	private readonly leases=new Map<string,IconResult>();
	private readonly releases=new Set<string>();
	private readonly listeners=new Set<()=>void>();
	constructor(private readonly fs:FileSystem,private readonly roots:readonly string[]){}
	setTheme(name:string):void{if(!safeName(name))throw Error('Invalid icon theme');if(name===this.theme)return;this.theme=name;this.clearIndex();for(const listener of this.listeners)listener();}
	subscribe(callback:()=>void):()=>void{this.listeners.add(callback);return()=>this.listeners.delete(callback);}
	// GTK loads directories once, including negative/missing paths. Share
	// in-flight reads across concurrent menu lookups. Parent listings avoid
	// even issuing a guest RPC for nonexistent theme subdirectories.
	private contents(path:string):Promise<Set<string>>{
		let pending=this.directoryEntries.get(path);
		if(!pending){
			pending=(async()=>{
				const root=this.roots.find(r=>path===r||path.startsWith(r+'/'));
				if(root&&path!==root){
					const i=path.lastIndexOf('/');
					if(!(await this.contents(path.slice(0,i))).has(path.slice(i+1)))return new Set<string>();
				}
				try{return new Set(await this.fs.readDir(path));}catch{return new Set<string>();}
			})();
			this.directoryEntries.set(path,pending);
		}
		return pending;
	}
	private fileExists(path:string):Promise<boolean>{
		let pending=this.fileChecks.get(path);
		if(!pending){
			pending=this.fs.stat(path).then(info=>!info.directory,()=>false);
			this.fileChecks.set(path,pending);
		}
		return pending;
	}
	private async stamp(path:string):Promise<string>{
		try{const info=await this.fs.stat(path);return info.directory?String(info.mtime):'missing';}catch{return 'missing';}
	}
	private async trackDirectory(path:string):Promise<void>{
		if(!this.mtimes.has(path))this.mtimes.set(path,await this.stamp(path));
	}
	private clearIndex():void{
		this.themes.clear();this.directoryEntries.clear();this.fileChecks.clear();this.mtimes.clear();this.leases.clear();this.pendingLookups.clear();
		// Retain existing URL leases until dispose; mapped icons may still
		// use them. New lookups resolve against the fresh index.
	}
	// gtk_icon_theme_rescan_if_needed checks root/theme directory mtimes
	// after five seconds, not individual candidate files on each lookup.
	// Run the periodic check in the background so cached lookups stay instant.
	private ensureCurrent():void{
		if(this.rescan)return;
		const now=Date.now();if(now-this.lastRescan<5000)return;
		this.lastRescan=now;
		const snapshot=[...this.mtimes];
		if(!snapshot.length)return;
		this.rescan=(async()=>{
			const stamps=await Promise.all(snapshot.map(async([path,old])=>({path,old,stamp:await this.stamp(path)})));
			if(stamps.some(x=>x.stamp!==x.old))this.clearIndex();
		})().finally(()=>{this.rescan=undefined;});
	}
	private async load(name:string):Promise<Theme>{
		if(!safeName(name))throw Error('Invalid icon theme');
		let pending=this.themes.get(name);
		if(!pending){
			pending=(async()=>{
				let first:Map<string,Map<string,string>>|undefined;
				const directories:Directory[]=[];
				await Promise.all(this.roots.flatMap(root=>[this.trackDirectory(root),this.trackDirectory(root+'/'+name)]));
				// insert_theme reads the first available index, then loads each
				// subdirectory across the search paths in reverse order. The
				// final list reversal preserves index order and gives the
				// first search path priority on an otherwise identical tie.
				// Only probe subdirectories under roots where <root>/<name> actually exists
				// and contains the top-level subdir segment, avoiding hundreds of useless
				// cross-worker readdir RPCs for absent icon roots/sizes at boot.
				const rootTopEntries=new Map<string,Set<string>>();
				for(const root of this.roots){
					const top=await this.contents(root+'/'+name);
					if(top.size>0)rootTopEntries.set(root,top);
					if(!first&&top.has('index.theme')){
						try{first=ini(new TextDecoder().decode(await this.fs.readFile(root+'/'+name+'/index.theme')));}catch{}
					}
				}
				const header=first?.get('Icon Theme');
				const names=[...comma(header?.get('Directories')),...comma(header?.get('ScaledDirectories'))];
				const activeRoots=[...this.roots].reverse().filter(r=>rootTopEntries.has(r));
				for(const sub of names){
					if(sub.startsWith('/')||sub.split('/').some(p=>!safeName(p)))continue;
					const sec=first?.get(sub);if(!sec)continue;
					const size=Number(sec.get('Size')),scale=Number(sec.get('Scale')??1),type=sec.get('Type');
					const kind:DirectoryKind=type==='Fixed'||type==='Scalable'?type:'Threshold';
					if(!Number.isInteger(size)||size<=0||!Number.isInteger(scale)||scale<=0)continue;
					const threshold=Number(sec.get('Threshold')??2);
					const min=kind==='Fixed'?size:kind==='Scalable'?Number(sec.get('MinSize')??size):size-threshold;
					const max=kind==='Fixed'?size:kind==='Scalable'?Number(sec.get('MaxSize')??size):size+threshold;
					const topSeg=sub.split('/')[0];
					for(const root of activeRoots){
						if(!rootTopEntries.get(root)!.has(topSeg))continue;
						directories.push({path:root+'/'+name+'/'+sub,size,scale,minimum:min,maximum:max,kind});
					}
				}
				// Preserve list order for exact tie replacement; directory reads
				// are coalesced by contents and do not probe each icon suffix.
				const present=await Promise.all(directories.map(async d=>({d,names:await this.contents(d.path)})));
				return {directories:present.filter(x=>x.names.size>0).map(x=>x.d),inherits:comma(first?.get('Icon Theme')?.get('Inherits'))};
			})();
			this.themes.set(name,pending);
		}
		return pending;
	}
	private async findInTheme(name:string,theme:string,size:number,scale:number):Promise<IconMatch|undefined>{
		const index=await this.load(theme);
		let best:Directory|undefined,bestDifference=0,bestPath:string|undefined;
		for(const d of index.directories){
			const difference=sizeDifference(d,size,scale);
			if(best&&!betterDirectory(d,difference,best,bestDifference,size,scale))continue;
			for(const suffix of (name.endsWith('-symbolic')?['symbolic.png','png','svg','xpm']:['png','svg','xpm'])){
				const filename=name+'.'+suffix;
				if(!(await this.contents(d.path)).has(filename))continue;
				const path=d.path+'/'+filename;
				if(await this.fileExists(path)){best=d;bestDifference=difference;bestPath=path;break;}
			}
		}
		return best&&bestPath?{path:bestPath,directory:best}:undefined;
	}
	private async *themeOrder(theme:string,seen:Set<string>):AsyncGenerator<string>{
		if(seen.has(theme)||!safeName(theme))return;seen.add(theme);
		yield theme;
		for(const parent of (await this.load(theme)).inherits)yield* this.themeOrder(parent,seen);
	}
	private pendingLookups=new Map<string,Promise<IconResult|undefined>>();
	async lookup(name:string,size:number,scale=1,options:{theme?:string;symbolic?:boolean;color?:string;gicon?:boolean;natural?:boolean}={}):Promise<IconResult|undefined>{
		await this.ensureCurrent();
		const theme=options.theme??this.theme,key=JSON.stringify([name,size,scale,theme,options.symbolic,options.color,options.gicon,options.natural]);
		if(this.leases.has(key))return this.leases.get(key);
		let pending=this.pendingLookups.get(key);
		if(!pending){
			pending=this.resolveLookup(name,size,scale,theme,key,options).catch(err=>{this.pendingLookups.delete(key);throw err;});
			this.pendingLookups.set(key,pending);
		}
		return pending;
	}
	private async resolveLookup(name:string,size:number,scale:number,theme:string,key:string,options:{theme?:string;symbolic?:boolean;color?:string;gicon?:boolean;natural?:boolean}):Promise<IconResult|undefined>{
		if(theme===WINXP_ICON_THEME&&!name.startsWith('/')&&safeName(name)&&!options.symbolic&&!name.endsWith('-symbolic')){
			const xpUrl=resolveWinxpIcon(name);
			if(xpUrl){
				const result:IconResult={path:xpUrl,url:xpUrl,size,scale,symbolic:false};
				this.leases.set(key,result);
				return result;
			}
		}
		let path:string|undefined,surface:IconSurfaceSpec|undefined;
		if(name.startsWith('/')){try{if(!(await this.fs.stat(name)).directory)path=name;}catch{}}
		else if(safeName(name)){
			const regular=name.endsWith('-symbolic')?name.slice(0,-9):name;
			// GThemedIcon includes the alternate symbolic/regular name even
			// without generic fallback. GTK chooses within each theme first,
			// except that leading symbolic names are searched across themes.
			const candidates=options.symbolic?[regular+'-symbolic',regular]:options.gicon?[name,name.endsWith('-symbolic')?regular:regular+'-symbolic']:[name];
						const symbolic=candidates[0].endsWith('-symbolic')?[candidates[0]]:[];
			for(const names of [symbolic,candidates]){
				if(!names.length)continue;const seen=new Set<string>();
				for(const fallback of [theme,'Adwaita','gnome','hicolor']){
					for await(const t of this.themeOrder(fallback,seen)){for(const candidate of names){const match=await this.findInTheme(candidate,t,size,scale);if(match){path=match.path;if(options.natural&&path.endsWith('.png')){const unscaled=scale!==1?await this.findInTheme(candidate,t,size,1):undefined;surface=naturalSurface(match.directory,unscaled?.directory,size,scale);}break;}}if(path)break;}
					if(path)break;
				}
				if(path)break;
			}
			if(!path)for(const candidate of candidates){
				for(const root of this.roots){
					for(const ext of (candidate.endsWith('-symbolic')?['symbolic.png','png','svg','xpm']:['png','svg','xpm'])){const filename=candidate+'.'+ext;if(!(await this.contents(root)).has(filename))continue;const direct=root+'/'+filename;if(await this.fileExists(direct)){path=direct;break;}}
					if(path)break;
				}
				if(path)break;
			}

		}
		if(!path)return;
		// Unthemed raster icons are never enlarged without FORCE_SIZE.
		if(options.natural&&path.endsWith('.png')&&!surface)surface={scale,limit:size*scale};
		const opened=await this.fs.openUrl(path),result={path,url:opened.url,size,scale,symbolic:path.includes('-symbolic.'),...(surface?{surface}:{})};
		this.leases.set(key,result);this.releases.add(opened.releaseId);return result;
	}
	dispose():void{for(const id of this.releases.values())this.fs.releaseUrl(id);this.releases.clear();this.clearIndex();this.listeners.clear();}
}

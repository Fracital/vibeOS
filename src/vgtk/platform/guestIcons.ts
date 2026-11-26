// Icon theme directory selection from the actual guest index.theme.
import type { FileSystem, IconLookup, IconResult } from './types';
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
const comma=(value:string|undefined)=>(value??'').split(',').map(v=>v.trim()).filter(Boolean);
const safeName=(name:string)=>!!name&&!/[\/\\\0]/.test(name)&&name!=='.'&&name!=='..';
export class GuestIconLookup implements IconLookup{
	private theme='Tango';
	private readonly themes=new Map<string,Promise<Theme>>();
	private readonly leases=new Map<string,IconResult>();
	private readonly releases=new Map<string,string>();
	private readonly listeners=new Set<()=>void>();
	constructor(private readonly fs:FileSystem,private readonly roots:readonly string[]){}
	setTheme(name:string):void{if(!safeName(name))throw Error('Invalid icon theme');if(name===this.theme)return;this.theme=name;for(const listener of this.listeners)listener();}
	subscribe(callback:()=>void):()=>void{this.listeners.add(callback);return()=>this.listeners.delete(callback);}
	private async load(name:string):Promise<Theme>{
		if(!safeName(name))throw Error('Invalid icon theme');
		let pending=this.themes.get(name);
		if(!pending){
			pending=(async()=>{
				let first:Map<string,Map<string,string>>|undefined;
				const directories:Directory[]=[];
				// insert_theme reads the first available index, then loads each
				// subdirectory across the search paths in reverse order. The
				// final list reversal preserves index order and gives the
				// first search path priority on an otherwise identical tie.
				for(const root of this.roots){
					try{first=ini(new TextDecoder().decode(await this.fs.readFile(root+'/'+name+'/index.theme')));break;}catch{}
				}
				const header=first?.get('Icon Theme');
				const names=[...comma(header?.get('Directories')),...comma(header?.get('ScaledDirectories'))];
				for(const sub of names){
					if(sub.startsWith('/')||sub.split('/').some(p=>!safeName(p)))continue;
					const sec=first?.get(sub);if(!sec)continue;
					const size=Number(sec.get('Size')),scale=Number(sec.get('Scale')??1),type=sec.get('Type');
					const kind:DirectoryKind=type==='Fixed'||type==='Scalable'?type:'Threshold';
					if(!Number.isInteger(size)||size<=0||!Number.isInteger(scale)||scale<=0)continue;
					const threshold=Number(sec.get('Threshold')??2);
					const min=kind==='Fixed'?size:kind==='Scalable'?Number(sec.get('MinSize')??size):size-threshold;
					const max=kind==='Fixed'?size:kind==='Scalable'?Number(sec.get('MaxSize')??size):size+threshold;
					for(const root of [...this.roots].reverse())directories.push({path:root+'/'+name+'/'+sub,size,scale,minimum:min,maximum:max,kind});
				}
				return {directories,inherits:comma(first?.get('Icon Theme')?.get('Inherits'))};
			})();
			this.themes.set(name,pending);
		}
		return pending;
	}
	private async find(name:string,theme:string,size:number,scale:number,seen:Set<string>):Promise<string|undefined>{
		if(seen.has(theme))return;seen.add(theme);
		const index=await this.load(theme);
		let best:Directory|undefined,bestDifference=0,bestPath:string|undefined;
		for(const d of index.directories){
			const difference=sizeDifference(d,size,scale);
			if(best&&!betterDirectory(d,difference,best,bestDifference,size,scale))continue;
			for(const suffix of (name.endsWith('-symbolic')?['symbolic.png','png','svg','xpm']:['png','svg','xpm'])){
				const path=d.path+'/'+name+'.'+suffix;
				try{if(!(await this.fs.stat(path)).directory){best=d;bestDifference=difference;bestPath=path;break;}}catch{}
			}
		}
		if(bestPath)return bestPath;
		for(const parent of index.inherits){if(!safeName(parent))continue;const path=await this.find(name,parent,size,scale,seen);if(path)return path;}
	}
	async lookup(name:string,size:number,scale=1,options:{theme?:string;symbolic?:boolean;color?:string}={}):Promise<IconResult|undefined>{
		const theme=options.theme??this.theme,key=JSON.stringify([name,size,scale,theme,options.symbolic,options.color]);
		if(this.leases.has(key))return this.leases.get(key);
		let path:string|undefined;
		if(name.startsWith('/')){try{if(!(await this.fs.stat(name)).directory)path=name;}catch{}}
		else if(safeName(name)){
			for(const candidate of options.symbolic&&!name.endsWith('-symbolic')?[name+'-symbolic',name]:[name]){
				const seen=new Set<string>();
				// gtk_icon_theme_load_themes: selected theme/inheritance, then
				// Adwaita, gnome and hicolor. Do not jump directly to hicolor.
				for(const fallback of [theme,'Adwaita','gnome','hicolor']){
					path=await this.find(candidate,fallback,size,scale,seen);
					if(path)break;
				}
				if(path)break;
				for(const root of this.roots){
					for(const ext of (candidate.endsWith('-symbolic')?['symbolic.png','png','svg','xpm']:['png','svg','xpm'])){const direct=root+'/'+candidate+'.'+ext;try{if(!(await this.fs.stat(direct)).directory){path=direct;break;}}catch{}}
					if(path)break;
				}
				if(path)break;
			}
		}
		if(!path)return;
		const opened=await this.fs.openUrl(path),result={path,url:opened.url,size,scale,symbolic:path.includes('-symbolic.')};
		this.leases.set(key,result);this.releases.set(key,opened.releaseId);return result;
	}
	dispose():void{for(const id of this.releases.values())this.fs.releaseUrl(id);this.releases.clear();this.leases.clear();this.listeners.clear();}
}

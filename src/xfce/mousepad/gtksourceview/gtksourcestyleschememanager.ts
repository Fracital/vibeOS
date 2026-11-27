// GtkSourceView 4.8.4, gtksourceview/gtksourcestyleschememanager.c.
// SPDX-License-Identifier: LGPL-2.1-or-later
// Async guest FS adaptation; GLib locale sorting remains provisional.
import {GObject} from '../../../vgtk/object';
import {sourceFiles,type SourceFileSystem} from './gtksourcelanguagemanager';
import type {Translate} from './gtksourcelanguage';
import {GtkSourceStyleScheme} from './gtksourcestylescheme';

export class GtkSourceStyleSchemeManager extends GObject{
	private dirs:string[];
	private needReload=true;
	private ids:string[]=[];
	private schemes=new Map<string,GtkSourceStyleScheme>();
	private loading:Promise<void>|null=null;
	private revision=0;
	constructor(private fs:SourceFileSystem,private defaultDirs:string[],private translate:Translate=(_d,s)=>s,private warn:(message:string)=>void=console.warn){
		super();this.dirs=[...defaultDirs];
	}
	private buildReferenceChain(scheme:GtkSourceStyleScheme,hash:Map<string,GtkSourceStyleScheme>):{chain:GtkSourceStyleScheme[];valid:boolean}{
		const chain=[scheme];
		while(true){
			const parentId=scheme.getParentId();
			if(parentId===null)return {chain,valid:true};
			const parent=hash.get(parentId);
			if(parent===undefined){
				this.warn("Unknown parent scheme '"+parentId+"' in scheme '"+scheme.getId()+"'");
				return {chain,valid:false};
			}
			if(chain.includes(parent)){
				this.warn("Reference cycle in scheme '"+parentId+"'");
				return {chain,valid:false};
			}
			scheme.setParent(parent);chain.unshift(parent);scheme=parent;
		}
	}
	private checkParents(schemes:GtkSourceStyleScheme[],hash:Map<string,GtkSourceStyleScheme>):GtkSourceStyleScheme[]{
		const toCheck=new Set(schemes),valid=new Set(schemes);
		while(toCheck.size){
			const scheme=toCheck.values().next().value!;
			const result=this.buildReferenceChain(scheme,hash);
			for(const child of result.chain){
				toCheck.delete(child);
				if(!result.valid){valid.delete(child);hash.delete(child.getId());}
			}
		}
		return [...valid];
	}
	private async reloadIfNeeded():Promise<void>{
		while(this.needReload){
			if(!this.loading){
				const revision=this.revision,dirs=[...this.dirs];
				this.loading=(async()=>{
					const hash=new Map<string,GtkSourceStyleScheme>(),schemes:GtkSourceStyleScheme[]=[];
					for(const filename of await sourceFiles(this.fs,dirs,'.xml')){
						try{
							const scheme=await GtkSourceStyleScheme.newFromFile(this.fs,filename,this.translate,this.warn);
							if(hash.has(scheme.getId()))continue;
							hash.set(scheme.getId(),scheme);schemes.unshift(scheme);
						}catch(error){this.warn('could not load style scheme file '+filename+': '+String(error));}
					}
					const sorted=this.checkParents(schemes,hash).sort((a,b)=>a.getName().localeCompare(b.getName()));
					if(this.revision===revision){this.schemes=hash;this.ids=sorted.map(s=>s.getId());this.needReload=false;}
				})().finally(()=>{this.loading=null;});
			}
			await this.loading;
		}
	}
	private notifySearchPath():void{this.forceRescan();this.notify('search-path');}
	setSearchPath(dirs:string[]|null):void{this.dirs=[...(dirs??this.defaultDirs)];this.notifySearchPath();}
	appendSearchPath(dir:string):void{this.dirs.push(dir);this.notifySearchPath();}
	prependSearchPath(dir:string):void{this.dirs.unshift(dir);this.notifySearchPath();}
	getSearchPath():string[]{return [...this.dirs];}
	forceRescan():void{this.revision++;this.needReload=true;this.notify('scheme-ids');}
	async getSchemeIds():Promise<string[]>{await this.reloadIfNeeded();return [...this.ids];}
	async getScheme(id:string):Promise<GtkSourceStyleScheme|null>{await this.reloadIfNeeded();return this.schemes.get(id)??null;}
	async getDefault():Promise<GtkSourceStyleScheme|null>{return this.getScheme('classic');}
}

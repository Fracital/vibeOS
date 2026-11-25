// GtkSourceView 4.8.4, gtksourceview/gtksourcelanguagemanager.c.
// SPDX-License-Identifier: LGPL-2.1-or-later
// Guest async filesystem adaptation. MIME subtype comparison is injected;
// Intl collation substitutes for GLib pending exact locale integration.
import {GObject} from '../../../vgtk/object';
import type {FileSystem} from '../../../vgtk/platform/types';
import {GtkSourceLanguage,type Translate} from './gtksourcelanguage';

export type SourceFileSystem=Pick<FileSystem,'readFile'|'readDir'>;
export interface ContentTypes {isA(type:string,parent:string):boolean;equals(a:string,b:string):boolean;fromMime(mime:string):string|null}
export const exactContentTypes:ContentTypes={isA:(a,b)=>a===b,equals:(a,b)=>a===b,fromMime:m=>m};
export async function sourceFiles(fs:SourceFileSystem,dirs:string[],suffix:string,onlyDirs=false):Promise<string[]> {
	const files:string[]=[];
	for(const dir of dirs){
		if(!onlyDirs&&dir.endsWith(suffix)){files.push(dir);continue;}
		let names:string[];
		try{names=await fs.readDir(dir);}catch{continue;}
		for(const name of names)if(name.endsWith(suffix))files.push(dir.replace(/\/$/,'')+'/'+name);
	}
	return files;
}
function patternMatch(pattern:string,text:string):boolean{
	const regex=Array.from(pattern,c=>c==='*'?'.*':c==='?'?'.':(/[\\^$.*+?()[\]{}|]/.test(c)?'\\'+c:c)).join('');
	return new RegExp('^'+regex+'$','su').test(text);
}
export class GtkSourceLanguageManager extends GObject{
	private ids:string[]|null=null;
	private languages=new Map<string,GtkSourceLanguage>();
	private loading:Promise<void>|null=null;
	private dirs:string[];
	constructor(private fs:SourceFileSystem,private defaultDirs:string[],private types:ContentTypes=exactContentTypes,private translate:Translate=(_d,s)=>s,private warn:(message:string)=>void=console.warn){
		super();this.dirs=[...defaultDirs];
	}
	setSearchPath(dirs:string[]|null):void{
		if(this.ids!==null||this.loading)throw Error('Languages already loaded');
		this.dirs=[...(dirs??this.defaultDirs)];this.notify('search-path');
	}
	getSearchPath():string[]{return [...this.dirs];}
	private async ensureLanguages():Promise<void>{
		if(this.ids!==null)return;
		if(!this.loading)this.loading=(async()=>{
			for(const filename of await sourceFiles(this.fs,this.dirs,'.lang',true)){
				try{
					const lang=await GtkSourceLanguage.newFromFile(this.fs,filename,this.translate);
					if(!this.languages.has(lang.getId()))this.languages.set(lang.getId(),lang);
				}catch(error){this.warn('Error reading language specification file '+filename+': '+String(error));}
			}
			this.ids=[...this.languages.keys()].sort((a,b)=>this.languages.get(a)!.getName().localeCompare(this.languages.get(b)!.getName()));
		})();
		await this.loading;
	}
	async getLanguageIds():Promise<string[]>{await this.ensureLanguages();return [...this.ids!];}
	async getLanguage(id:string):Promise<GtkSourceLanguage|null>{await this.ensureLanguages();return this.languages.get(id)??null;}
	private pickLangsForFilename(filename:string):GtkSourceLanguage[]{
		const langs:GtkSourceLanguage[]=[];
		for(const id of this.ids!){
			const lang=this.languages.get(id)!;
			if(lang.getGlobs()?.some(glob=>patternMatch(glob,filename)))langs.unshift(lang);
		}
		return langs;
	}
	private pickLangForMimeTypePass(type:string,exact:boolean):GtkSourceLanguage|null{
		for(const id of this.ids!){
			const lang=this.languages.get(id)!;
			if(lang.getMimeTypes()?.some(mime=>exact?type===mime:this.types.isA(type,mime)))return lang;
		}
		return null;
	}
	private pickLangForMimeType(type:string):GtkSourceLanguage|null{return this.pickLangForMimeTypePass(type,true)??this.pickLangForMimeTypePass(type,false);}
	async guessLanguage(filename:string|null,contentType:string|null):Promise<GtkSourceLanguage|null>{
		if(!filename&&!contentType)throw Error('Filename or content type required');
		await this.ensureLanguages();
		const langs=filename?this.pickLangsForFilename(filename):[];
		if(langs.length){
			if(contentType!==null)for(const lang of langs)for(const mime of lang.getMimeTypes()??[]){
				const type=this.types.fromMime(mime);
				if(type!==null&&this.types.isA(contentType,type))return this.types.equals(contentType,type)?lang:this.pickLangForMimeType(contentType)??lang;
			}
			return langs[0];
		}
		return contentType!==null?this.pickLangForMimeType(contentType):null;
	}
}

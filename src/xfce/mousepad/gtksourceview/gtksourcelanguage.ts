// GtkSourceView 4.8.4, gtksourceview/gtksourcelanguage.c.
// SPDX-License-Identifier: LGPL-2.1-or-later
// Metadata and style definitions only. Context parser, engine creation,
// gettext catalog loading and v1 style aliases are not yet ported.
import {GObject} from '../../../vgtk/object';
import type {FileSystem} from '../../../vgtk/platform/types';
import {parseSourceXml,elements,content,type XmlElement} from './sourceXml';

export type Translate=(domain:string|null,text:string)=>string;
export interface LanguageStyleInfo {name:string|null;mapTo:string|null}
export class GtkSourceLanguage extends GObject {
	private metadata=new Map<string,string>();
	private styles=new Map<string,LanguageStyleInfo>();
	private id='';
	private name='';
	private section='';
	private hidden=false;
	private translationDomain:string|null=null;
	private version='2.0';
	private constructor(readonly filename:string,readonly definition:XmlElement,private translate:Translate) {super();}
	static async newFromFile(fs:Pick<FileSystem,'readFile'>,filename:string,translate:Translate=(_d,s)=>s):Promise<GtkSourceLanguage> {
		return this.parse(filename,new TextDecoder('utf-8',{fatal:true}).decode(await fs.readFile(filename)),translate);
	}
	static parse(filename:string,xml:string,translate:Translate=(_d,s)=>s):GtkSourceLanguage {
		const node=parseSourceXml(xml);
		if(node.name!=='language')throw Error('Expected language node in '+filename);
		const lang=new GtkSourceLanguage(filename,node,translate);
		lang.processLanguageNode(node);
		return lang;
	}
	private stringToBool(value:string):boolean {return ['yes','true','1'].includes(value.toLowerCase());}
	private processProperties(node:XmlElement):void {
		const metadata=elements(node,'metadata')[0];
		if(!metadata)return;
		for(const child of elements(metadata,'property'))if(child.attrs.name!==undefined)this.metadata.set(child.attrs.name,content(child));
	}
	private processLanguageNode(node:XmlElement):void {
		const a=node.attrs;
		this.translationDomain=a['translation-domain']??null;
		this.hidden=a.hidden!==undefined&&this.stringToBool(a.hidden);
		for(const key of ['mimetypes','globs'])if(a[key]!==undefined)this.metadata.set(key,a[key]);
		const untranslated=a._name??a.name;
		if(untranslated===undefined)throw Error('Missing language name');
		this.name=a._name!==undefined?this.translate(this.translationDomain,untranslated):untranslated;
		this.id=(a.id??untranslated).replace(/[A-Z]/g,c=>c.toLowerCase());
		this.section=a._section!==undefined?this.translate(this.translationDomain,a._section):a.section??this.translate(null,'Others');
		if(a.version!=='1.0'&&a.version!=='2.0')throw Error('Unsupported language version '+a.version);
		this.version=a.version;
		if(this.version==='2.0')this.processProperties(node);
		const styles=elements(node,'styles')[0];
		if(styles)for(const style of elements(styles,'style')){
			const id=style.attrs.id;
			if(id===undefined)continue;
			const name=style.attrs._name!==undefined?this.translate(this.translationDomain,style.attrs._name):style.attrs.name??null;
			const map=style.attrs['map-to']??null;
			this.styles.set(this.id+':'+id,{name,mapTo:map!==null&&!map.includes(':')?this.id+':'+map:map});
		}
	}
	getId():string{return this.id;}
	getName():string{return this.name;}
	getSection():string{return this.section;}
	getHidden():boolean{return this.hidden;}
	getMetadata(name:string):string|null{return this.metadata.get(name)??null;}
	getMimeTypes():string[]|null{return this.getMetadata('mimetypes')?.split(';')??null;}
	getGlobs():string[]|null{return this.getMetadata('globs')?.split(';')??null;}
	getStyleIds():string[]|null{return this.styles.size?[...this.styles.keys()]:null;}
	getStyleName(id:string):string|null{return this.styles.get(id)?.name??null;}
	getStyleFallback(id:string):string|null{return this.styles.get(id)?.mapTo??null;}
}

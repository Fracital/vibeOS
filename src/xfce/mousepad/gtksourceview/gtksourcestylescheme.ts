// GtkSourceView 4.8.4, gtksourceview/gtksourcestylescheme.c.
// SPDX-License-Identifier: LGPL-2.1-or-later
// Scheme metadata, color and style loading, inheritance and cache.
// GdkRGBA named-color validation, CSS provider generation/application,
// scheme preview and exact Pango tag conversion remain to be ported.
import {GObject} from '../../../vgtk/object';
import type {FileSystem} from '../../../vgtk/platform/types';
import {parseSourceXml,elements,content,type XmlElement} from './sourceXml';
import type {Translate} from './gtksourcelanguage';

export type Rgba=[number,number,number,number];
export type SourceStyle=Readonly<Record<string,string|boolean>>;
const colorAttributes=['background','foreground','line-background','underline-color'];
const boolAttributes=['italic','bold','strikethrough'];
const underlineTypes=['none','single','double','low','error','single-line','double-line','error-line'];
export class GtkSourceStyleScheme extends GObject{
	private id='';
	private name='';
	private description:string|null=null;
	private authors:string[]=[];
	private parentId:string|null=null;
	private parent:GtkSourceStyleScheme|null=null;
	private namedColors=new Map<string,string>();
	private definedStyles=new Map<string,SourceStyle>();
	private styleCache=new Map<string,SourceStyle|null>();
	private constructor(readonly filename:string,private translate:Translate,private warn:(message:string)=>void){super();}
	getId():string{return this.id;}
	getName():string{return this.name;}
	getDescription():string|null{return this.description;}
	getAuthors():string[]{return [...this.authors];}
	getFilename():string{return this.filename;}
	private colorParse(color:string):string|null{
		// All pinned schemes use hex colors; #name is also permitted upstream.
		// Named colors need the same GdkRGBA validation table before parity.
		if(/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{9}|[0-9a-f]{12})$/i.test(color))return color;
		if(/^#(?:rgb|rgba)\(\s*[0-9.]+%?(?:\s*,\s*[0-9.]+%?){2,3}\s*\)$/i.test(color))return color.slice(1);
		if(/^#[a-z][a-z0-9 ]*$/i.test(color))return color.slice(1);
		return null;
	}
	private getColorByName(name:string):string|null{
		if(name.startsWith('#')){
			const color=this.colorParse(name);
			if(color===null)this.warn('could not parse color '+name);
			return color;
		}
		const color=this.namedColors.get(name);
		if(color!==undefined)return color;
		if(this.parent)return this.parent.getColorByName(name);
		this.warn('no color named '+name);return null;
	}
	private fixStyleColors(real:SourceStyle):SourceStyle{
		const style={...real};
		for(const key of colorAttributes)if(typeof style[key]==='string'){
			const color=this.getColorByName(style[key] as string);
			if(color===null)delete style[key];
			else style[key]=color;
		}
		return Object.freeze(style);
	}
	getStyle(id:string):SourceStyle|null{
		if(this.styleCache.has(id))return this.styleCache.get(id)??(id==='def:net-address'?this.getStyle('def:underlined'):null);
		const real=this.definedStyles.get(id);
				const style=real===undefined?this.parent?.getStyle(id)??null:this.fixStyleColors(real);
		this.styleCache.set(id,style);return style??(id==='def:net-address'?this.getStyle('def:underlined'):null);
	}
	getMatchingBracketsStyle():SourceStyle|null{return this.getStyle('bracket-match');}
	getRightMarginStyle():SourceStyle|null{return this.getStyle('right-margin');}
	getDrawSpacesStyle():SourceStyle|null{return this.getStyle('draw-spaces');}
	private getColor(style:SourceStyle|null,foreground:boolean):Rgba|null{
		const raw=style?.[foreground?'foreground':'background'];
		if(typeof raw!=='string')return null;
		const value=this.colorParse(raw.startsWith('#')?raw:'#'+raw);
		if(value===null)return null;
		if(value.startsWith('#')){
			const digits=(value.length-1)/3,max=16**digits-1;
			return [parseInt(value.slice(1,1+digits),16)/max,parseInt(value.slice(1+digits,1+2*digits),16)/max,parseInt(value.slice(1+2*digits),16)/max,1];
		}
		const match=/^rgba?\((.*)\)$/i.exec(value);
		if(match){
			const parts=match[1].split(',').map(s=>s.trim());
			const component=(v:string)=>Math.min(1,Math.max(0,parseFloat(v)/(v.endsWith('%')?100:255)));
			return [component(parts[0]),component(parts[1]),component(parts[2]),parts.length===4?Math.min(1,Math.max(0,parseFloat(parts[3]))):1];
		}
		// GdkRGBA named-color parsing pending; don't invent an RGBA value.
		return null;
	}
	getCurrentLineColor():Rgba|null{return this.getColor(this.getStyle('current-line'),false);}
	getBackgroundPatternColor():Rgba|null{return this.getColor(this.getStyle('background-pattern'),false);}
	private parseBool(value:string):boolean{return ['yes','true','1'].includes(value.toLowerCase());}
	private parseStyle(node:XmlElement):[string,SourceStyle]{
		const a=node.attrs,name=a.name;
		if(name===undefined)throw Error('name attribute missing');
		const keys=[...colorAttributes,...boolAttributes,'underline','scale'];
		if(a['use-style']!==undefined){
			const style=this.getStyle(a['use-style']);
			if(style===null)throw Error('in style '+name+': unknown style '+a['use-style']);
			if(keys.some(key=>a[key]!==undefined))throw Error('in style '+name+': style attributes used along with use-style');
			return [name,style];
		}
		const style:Record<string,string|boolean>={};
		for(const key of colorAttributes)if(a[key]!==undefined)style[key]=a[key];
		for(const key of boolAttributes)if(a[key]!==undefined)style[key]=this.parseBool(a[key]);
		if(a.underline!==undefined){
			if(this.parseBool(a.underline))style.underline='single';
			else if(underlineTypes.includes(a.underline.toLowerCase()))style.underline=a.underline.toLowerCase();
		}
		if(a.scale!==undefined)style.scale=a.scale;
		return [name,Object.freeze(style)];
	}
	private parseColor(node:XmlElement):void{
		const {name,value}=node.attrs;
		if(!name)throw Error("name attribute missing in 'color' tag");
		if(value===undefined)throw Error("value attribute missing in 'color' tag");
		if(value[0]!=='#'||value.length===1)throw Error("value in 'color' tag is not of the form '#RGB' or '#name'");
		if(this.namedColors.has(name))throw Error('duplicated color '+name);
		this.namedColors.set(name,value);
	}
	private parseStyleSchemeChild(node:XmlElement):void{
		switch(node.name){
			case 'style':{
				const [name,style]=this.parseStyle(node);this.definedStyles.set(name,style);break;
			}
			case 'color':this.parseColor(node);break;
			case 'author':this.authors.push(content(node));break;
			case 'description':this.description=content(node);break;
			case '_description':this.description=this.translate(null,content(node));break;
			default:throw Error('unknown node '+node.name);
		}
	}
	private parseStyleSchemeElement(node:XmlElement):void{
		if(node.name!=='style-scheme')throw Error('unexpected element '+node.name);
		const a=node.attrs;
		if(a.version!=='1.0')throw Error('unsupported version '+a.version);
		if(a.id===undefined)throw Error("missing 'id' attribute");
		this.id=a.id;
		if(a._name!==undefined)this.name=this.translate(null,a._name);
		else if(a.name!==undefined)this.name=a.name;
		else throw Error("missing 'name' attribute");
		this.parentId=a['parent-scheme']??null;
		for(const child of elements(node))this.parseStyleSchemeChild(child);
	}
	static async newFromFile(fs:Pick<FileSystem,'readFile'>,filename:string,translate:Translate=(_d,s)=>s,warn:(message:string)=>void=console.warn):Promise<GtkSourceStyleScheme>{
		return this.parse(filename,new TextDecoder('utf-8',{fatal:true}).decode(await fs.readFile(filename)),translate,warn);
	}
	static parse(filename:string,xml:string,translate:Translate=(_d,s)=>s,warn:(message:string)=>void=console.warn):GtkSourceStyleScheme{
		const scheme=new GtkSourceStyleScheme(filename,translate,warn);
		scheme.parseStyleSchemeElement(parseSourceXml(xml));return scheme;
	}
	getParentId():string|null{return this.parentId;}
	setParent(parent:GtkSourceStyleScheme|null):void{
		if(this.parent===parent)return;
		this.parent=parent;this.styleCache.clear();
	}
}

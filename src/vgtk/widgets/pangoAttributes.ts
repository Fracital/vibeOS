// Pango 1.56.4 pango-attributes.c attribute ranges and rendering.
// The rest of the GtkLabel mnemonic and markup implementation remains in
// the canonical Appfinder vgtk/widgets/label.ts and mnemonic.ts modules.
import type {LabelDisplay} from './mnemonic';

// pango-attributes.h index sentinels and enum values
export const PANGO_ATTR_INDEX_FROM_TEXT_BEGINNING=0;
export const PANGO_ATTR_INDEX_TO_TEXT_END=4294967295;
export const PANGO_STYLE_NORMAL=0,PANGO_STYLE_OBLIQUE=1,PANGO_STYLE_ITALIC=2;
export const PANGO_WEIGHT_THIN=100,PANGO_WEIGHT_ULTRALIGHT=200,PANGO_WEIGHT_LIGHT=300,PANGO_WEIGHT_BOOK=380,PANGO_WEIGHT_NORMAL=400,
	PANGO_WEIGHT_MEDIUM=500,PANGO_WEIGHT_SEMIBOLD=600,PANGO_WEIGHT_BOLD=700,PANGO_WEIGHT_ULTRABOLD=800,PANGO_WEIGHT_HEAVY=900;
export const PANGO_UNDERLINE_NONE=0,PANGO_UNDERLINE_SINGLE=1,PANGO_UNDERLINE_DOUBLE=2,PANGO_UNDERLINE_LOW=3,PANGO_UNDERLINE_ERROR=4;
export const PANGO_SCALE=1024;
export type PangoAttrType='family'|'style'|'weight'|'size'|'foreground'|'background'|'underline'|'strikethrough'|'foreground-alpha'|'background-alpha';
export interface PangoColor {red:number;green:number;blue:number}
export interface PangoAttribute {
	readonly type:PangoAttrType;
	startIndex:number;
	endIndex:number;
	readonly value:string|number|boolean|PangoColor;
}
const u16=(v:number)=>{if(!Number.isInteger(v)||v<0||v>65535)throw RangeError('guint16 outside [0,65535]');return v;};
function attr(type:PangoAttrType,value:PangoAttribute['value']):PangoAttribute{
	return {type,value,startIndex:PANGO_ATTR_INDEX_FROM_TEXT_BEGINNING,endIndex:PANGO_ATTR_INDEX_TO_TEXT_END};
}
export function pangoAttrForegroundNew(red:number,green:number,blue:number):PangoAttribute{return attr('foreground',{red:u16(red),green:u16(green),blue:u16(blue)});}
export function pangoAttrBackgroundNew(red:number,green:number,blue:number):PangoAttribute{return attr('background',{red:u16(red),green:u16(green),blue:u16(blue)});}
export function pangoAttrForegroundAlphaNew(alpha:number):PangoAttribute{return attr('foreground-alpha',u16(alpha));}
export function pangoAttrBackgroundAlphaNew(alpha:number):PangoAttribute{return attr('background-alpha',u16(alpha));}
export function pangoAttrWeightNew(weight:number):PangoAttribute{return attr('weight',Math.trunc(weight));}
export function pangoAttrStyleNew(style:number):PangoAttribute{return attr('style',style);}
export function pangoAttrUnderlineNew(underline:number):PangoAttribute{return attr('underline',underline);}
export function pangoAttrStrikethroughNew(strikethrough:boolean):PangoAttribute{return attr('strikethrough',Boolean(strikethrough));}
export function pangoAttrFamilyNew(family:string):PangoAttribute{return attr('family',String(family));}
export function pangoAttrSizeNew(size:number):PangoAttribute{return attr('size',Math.trunc(size));}
export function pangoAttributeCopy(a:PangoAttribute):PangoAttribute{
	return {...a,value:typeof a.value==='object'?{...a.value}:a.value};
}
// pango_attribute_equal compares type and value, not the range
export function pangoAttributeEqual(a:PangoAttribute,b:PangoAttribute):boolean{
	if(a.type!==b.type)return false;
	if(typeof a.value==='object'&&typeof b.value==='object')return a.value.red===b.value.red&&a.value.green===b.value.green&&a.value.blue===b.value.blue;
	return a.value===b.value;
}
export class PangoAttrList {
	private readonly attributes:PangoAttribute[]=[];
	// pango_attr_list_insert_internal: stable by start_index
	private insertInternal(a:PangoAttribute,before:boolean):void{
		const list=this.attributes,last=list.at(-1);
		if(!last||last.startIndex<a.startIndex||(!before&&last.startIndex===a.startIndex)){list.push(a);return;}
		const i=list.findIndex(cur=>cur.startIndex>a.startIndex||(before&&cur.startIndex===a.startIndex));
		list.splice(i<0?list.length:i,0,a);
	}
	insert(a:PangoAttribute):void{this.insertInternal(a,false);}
	insertBefore(a:PangoAttribute):void{this.insertInternal(a,true);}
	// pango_attr_list_change
	change(a:PangoAttribute):void{
		const list=this.attributes,start=a.startIndex,end=a.endIndex;
		if(start===end)return;
		if(!list.length){this.insert(a);return;}
		let inserted=false,i=0;
		for(;i<list.length;i++){
			const tmp=list[i];
			if(tmp.startIndex>start){list.splice(i,0,a);inserted=true;break;}
			if(tmp.type!==a.type||tmp.endIndex<start)continue;
			if(pangoAttributeEqual(tmp,a)){
				if(tmp.endIndex>=end)return;
				tmp.endIndex=end;a=tmp;inserted=true;break;
			}
			if(tmp.endIndex>end){const tail=pangoAttributeCopy(tmp);tail.startIndex=end;this.insert(tail);}
			if(tmp.startIndex===start){list.splice(i,1);break;}
			tmp.endIndex=start;
		}
		if(!inserted)this.insert(a);
		for(i=i+1;i<list.length;i++){
			const tmp=list[i];
			if(tmp.startIndex>end)break;
			if(tmp.type!==a.type||tmp===a)continue;
			if(tmp.endIndex<=a.endIndex||pangoAttributeEqual(tmp,a)){a.endIndex=Math.max(end,tmp.endIndex);list.splice(i,1);i--;continue;}
			tmp.startIndex=a.endIndex;
			for(let k=i+1;k<list.length&&list[k].startIndex<tmp.startIndex;k++){list[k-1]=list[k];list[k]=tmp;}
		}
	}
	getAttributes():PangoAttribute[]{return this.attributes.map(pangoAttributeCopy);}
	copy():PangoAttrList{const list=new PangoAttrList();for(const a of this.attributes)list.attributes.push(pangoAttributeCopy(a));return list;}
	isEmpty():boolean{return !this.attributes.length;}
	// pango_attr_iterator_get over a [start,end) byte range: the latest
	// started attribute of each type wins, as on the iterator stack
	attributesAt(start:number,end:number):Map<PangoAttrType,PangoAttribute>{
		const result=new Map<PangoAttrType,PangoAttribute>();
		for(const a of this.attributes)if(a.startIndex<=start&&a.endIndex>=end&&a.endIndex>start)result.set(a.type,a);
		return result;
	}
	boundaries():number[]{return this.attributes.flatMap(a=>[a.startIndex,a.endIndex]);}
}

function utf8Length(cp:number):number{return cp<0x80?1:cp<0x800?2:cp<0x10000?3:4;}
const escapeMarkup=(text:string)=>text.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]!);
const hex8=(v:number)=>Math.round(v/257).toString(16).padStart(2,'0');
const pangoColor=(c:PangoColor)=>'#'+hex8(c.red)+hex8(c.green)+hex8(c.blue);
// the Pango markup <span> attribute for each PangoAttrType
function markupAttribute(a:PangoAttribute):[string,string]{
	const v=a.value;
	switch(a.type){
		case 'foreground':return ['foreground',pangoColor(v as PangoColor)];
		case 'background':return ['background',pangoColor(v as PangoColor)];
		case 'foreground-alpha':return ['foreground_alpha',String(v)];
		case 'background-alpha':return ['background_alpha',String(v)];
		case 'weight':return ['weight',String(v)];
		case 'style':return ['style',['normal','oblique','italic'][Number(v)]??'normal'];
		case 'underline':return ['underline',['none','single','double','low','error'][Number(v)]??'none'];
		case 'strikethrough':return ['strikethrough',v?'true':'false'];
		case 'family':return ['font_family',String(v)];
		case 'size':return ['size',String(v)];
	}
}
interface MarkupSegment {text:string;stack:readonly {name:string;attributes:readonly [string,string][]}[]}
function parseMarkupSegments(markup:string):MarkupSegment[]|undefined{
	const parsed=new DOMParser().parseFromString('<markup>'+markup+'</markup>','application/xml');
	if(parsed.querySelector('parsererror'))return undefined;
	const segments:MarkupSegment[]=[];
	const walk=(node:Node,stack:MarkupSegment['stack'])=>{
		for(const child of node.childNodes){
			if(child.nodeType===Node.TEXT_NODE)segments.push({text:child.textContent??'',stack});
			else if(child.nodeType===Node.ELEMENT_NODE){
				const el=child as Element,attributes:[string,string][]=[];
				for(const name of ['href','title','foreground','color','background','weight','style','family','font_family','stretch','size','underline','strikethrough','alpha','foreground_alpha','background_alpha']){
					const value=el.getAttribute(name);if(value!==null)attributes.push([name,value]);
				}
				walk(child,[...stack,{name:el.localName,attributes}]);
			}
		}
	};
	walk(parsed.documentElement,[]);
	return segments;
}

// Keep GTK's canonical mnemonic markup from LabelDisplay intact and add the
// attribute list *inside* it. Pango range positions count UTF-8 bytes in
// the rendered label, not JS UTF-16 units and not the raw markup tags.
export function applyPangoLabelAttributes(shown:LabelDisplay,attrs:PangoAttrList|null|undefined):LabelDisplay{
	if(!attrs||attrs.isEmpty())return shown;
	const segments=shown.markup?parseMarkupSegments(shown.text):[{text:shown.text,stack:[]}];
	if(!segments)return shown;
	const chars:{c:string;segment:number}[]=[];
	segments.forEach((part,i)=>{for(const c of part.text)chars.push({c,segment:i});});
	if(!chars.length)return shown;
	const bytes:number[]=[];let offset=0;
	for(const ch of chars){bytes.push(offset);offset+=utf8Length(ch.c.codePointAt(0)!);}
	const cuts=new Set<number>([0,chars.length]);
	for(let i=1;i<chars.length;i++)if(chars[i].segment!==chars[i-1].segment)cuts.add(i);
	for(const b of attrs.boundaries()){
		let i=bytes.findIndex(x=>x>=b);if(i<0)i=chars.length;
		cuts.add(i);
	}
	const sorted=[...cuts].sort((a,b)=>a-b);let out='';
	for(let k=0;k+1<sorted.length;k++){
		const from=sorted[k],to=sorted[k+1];if(from>=to)continue;
		const stack=segments[chars[from].segment].stack;
		let open='',close='';
		for(const tag of stack){
			open+='<'+tag.name+tag.attributes.map(([n,v])=>' '+n+'="'+escapeMarkup(v)+'"').join('')+'>';
			close='</'+tag.name+'>'+close;
		}
		const startByte=bytes[from],endByte=to<chars.length?bytes[to]:offset;
		const active=attrs.attributesAt(startByte,endByte);
		if(active.size){
			open+='<span'+[...active.values()].map(a=>{const [n,v]=markupAttribute(a);return ' '+n+'="'+escapeMarkup(v)+'"';}).join('')+'>';
			close='</span>'+close;
		}
		out+=open+escapeMarkup(chars.slice(from,to).map(ch=>ch.c).join(''))+close;
	}
	return {...shown,markup:true,text:out};
}

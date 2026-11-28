// VTE 0.76.6 vte.cc palette management, vtedefines.hh, vtetypes.cc color parse.
// SPDX-License-Identifier: LGPL-3.0-or-later
import { basicCell, type CellAttr } from './cell.ts';
import { DEFAULT_FG, DEFAULT_BG, get } from './color-triple.ts';
import { namedColors } from './pango-colors.ts';

export const BOLD_FG=258,HIGHLIGHT_FG=259,HIGHLIGHT_BG=260,CURSOR_BG=261,CURSOR_FG=262;
export type Rgb={red:number;green:number;blue:number};
export const rgb=(red:number,green:number,blue:number):Rgb=>({red,green,blue});
export const black=rgb(0,0,0);
export const rgb8=(r:number,g:number,b:number):Rgb=>rgb(r*257,g*257,b*257);
export const rgbString=(c:Rgb)=>'rgb:'+ [c.red,c.green,c.blue].map(x=>x.toString(16).padStart(4,'0')).join('/');

export function parseColor(spec:string):Rgb|undefined {
	// VTE rgb::parse flattens rgb:R/G/B to a Pango #RGB specification.
	if(/^rgb:/i.test(spec))spec='#'+spec.slice(4).replaceAll('/','');
	if(spec.startsWith('#')){
		const hex=spec.slice(1),n=hex.length/3;
		if(![1,2,3,4].includes(n)||!/^[0-9a-f]+$/i.test(hex))return;
		const component=(i:number)=>{
			let bits=n*4,v=parseInt(hex.slice(i*n,(i+1)*n),16)<<(16-bits);
			while(bits<16){v|=v>>bits;bits*=2;}
			return v;
		};
		return rgb(component(0),component(1),component(2));
	}
	// Pango ignores ASCII spaces within names, but not trailing spaces.
	const name=spec.replace(/^ +/,'').replace(/ (?! *$)/g,'').toLowerCase();
	const v=Object.hasOwn(namedColors,name)?namedColors[name]:undefined;
	if(v!==undefined)return rgb8(v>>16,(v>>8)&255,v&255);
}
export class Palette {
	private readonly entries: [Rgb|undefined,Rgb|undefined][]=
		Array.from({length:263},()=>[undefined,undefined]);
	constructor(){this.setColors();}
	getColor(index:number):Rgb|undefined {const e=this.entries[index];return e?.[0]??e?.[1];}
	// m_palette[index].sources[source] when is_set
	getSourceColor(index:number,source:0|1):Rgb|undefined {const c=this.entries[index]?.[source];return c?{...c}:undefined;}
	setColor(index:number,source:0|1,color:Rgb):void {this.entries[index][source]={...color};}
	resetColor(index:number,source:0|1):void {this.entries[index][source]=undefined;}
	resetIndexed():void {for(let i=0;i<256;i++)this.resetColor(i,0);}
	setColors(foreground?:Rgb,background?:Rgb,palette:readonly Rgb[]=[]):void {
		if(![0,8,16,232,256].includes(palette.length))throw new RangeError('palette size');
		foreground??=palette[7];background??=palette[0];
		for(let i=0;i<this.entries.length;i++){
			let color:Rgb|undefined;
			if(i<16){
				const b=i>7?0x3fff:0;
				color=rgb((i&1?0xc000:0)+b,(i&2?0xc000:0)+b,(i&4?0xc000:0)+b);
			}else if(i<232){
				const j=i-16,c=(n:number)=>n===0?0:n*40+55;
				color=rgb8(c(Math.floor(j/36)),c(Math.floor(j/6)%6),c(j%6));
			}else if(i<256){const shade=8+(i-232)*10;color=rgb8(shade,shade,shade);}
			else if(i===DEFAULT_FG)color=foreground??rgb(0xc000,0xc000,0xc000);
			else if(i===DEFAULT_BG)color=background??black;
			color=palette[i]??color;
			if(color)this.setColor(i,1,color);else this.resetColor(i,1);
		}
	}
	rgbFromIndex(index:number,redbits=8,greenbits=8,bluebits=8):Rgb {
		const mask=1<<(redbits+greenbits+bluebits),dim=!(index&mask)&&Boolean(index&1024);
		if(dim)index&=~1024;
		if(index>=512&&index<528)index-=512;
		if(index<263){
			const c=this.getColor(index);if(!c)throw new Error('unset palette index '+index);
			return dim?rgb(Math.floor(c.red*2/3),Math.floor(c.green*2/3),Math.floor(c.blue*2/3)):c;
		}
		if(index&mask){
			const component=(shift:number,bits:number)=>((((index>>shift)&((1<<bits)-1))<<(8-bits))|((1<<(8-bits))>>1))*257;
			return rgb(component(greenbits+bluebits,redbits),component(bluebits,greenbits),component(0,bluebits));
		}
		throw new RangeError('invalid palette index '+index);
	}
	determineColors(attr:CellAttr=basicCell.attr,selected=false,cursor=false,reverseImage=false,boldIsBright=false):[number,number,number] {
		let [fore,back,deco]=get(attr.colors());
		if(reverseImage){if(fore===DEFAULT_FG)fore=DEFAULT_BG;if(back===DEFAULT_BG)back=DEFAULT_FG;}
		if(attr.bold()){
			if(fore===DEFAULT_FG&&this.getColor(BOLD_FG))fore=BOLD_FG;
			else if(boldIsBright&&fore>=512&&fore<520)fore+=8;
		}
		if(attr.dim()&&!(fore&(1<<24)))fore|=1024;
		if(attr.reverse())[fore,back]=[back,fore];
		if(selected){
			let swap=true;
			if(this.getColor(HIGHLIGHT_BG)){back=HIGHLIGHT_BG;swap=false;}
			if(this.getColor(HIGHLIGHT_FG)){fore=HIGHLIGHT_FG;swap=false;}
			if(swap)[fore,back]=[back,fore];
		}
		if(cursor){
			let swap=true;
			if(this.getColor(CURSOR_BG)){back=CURSOR_BG;swap=false;}
			if(this.getColor(CURSOR_FG)){fore=CURSOR_FG;swap=false;}
			if(swap)[fore,back]=[back,fore];
		}
		return [fore,back,deco];
	}
}

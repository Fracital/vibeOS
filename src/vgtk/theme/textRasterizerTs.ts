// Drop-in TypeScript implementation of the vgtk_text_* ABI from 7af4b658.
// The shared PangoTextRasterizer/PangoTextLayout adapter stays unchanged.
// No WASM fallback, host font loading, DOM or Canvas text operations.
import type {TextRasterizerModule,TextFontOptions,TextLayoutMetrics,TextLayoutOptions} from './textRasterizer.js';
import {FcFontSet,type FontSource,type ConfigSource} from './fontconfig/fontSet.js';
import {PangoFontMap} from './pango/font.js';
import {PangoLayout,pixelMetrics} from './pango/layout.js';
import {PangoGlyphPainter,type PangoGlyphCompositor} from './pango/draw.js';
import {cursorPositions,moveCursorVisually,indexToPosition,xyToIndex} from './pango/cursor.js';
import {decodePangoBytes} from './pango/ignorables.js';
import type {PangoLayoutOptions} from './pango/layoutOptions.js';
import {TsTextFontTree} from './pango/fontTree.js';
import {textBackendFromSearch} from './textBackend.js';

export interface TsTextFontSources {
 fonts:readonly FontSource[];
 configs:readonly ConfigSource[];
}
export type TsTextFontSourceProvider=(configPath:string)=>TsTextFontSources|undefined;
export interface TsTextModuleOptions {
 /** Already mirrored guest Fontconfig configuration and SFNT bytes. */
 fontSources:TsTextFontSourceProvider;
 compositor:PangoGlyphCompositor;
}
type Entry={layout:PangoLayout;ready:boolean;extra?:PangoLayoutOptions;lastOptions?:PangoLayoutOptions;byteMap?:ReturnType<typeof decodePangoBytes>};
type Block={address:number;size:number};
const bridgeEntries=new Set(['vgtk_text_font_map','vgtk_text_font_map_free','vgtk_text_new','vgtk_text_free','vgtk_text_font_metrics','vgtk_text_context_metrics','vgtk_text_layout','vgtk_text_layout_units','vgtk_text_cursor','vgtk_text_move_cursor','vgtk_text_set_layout_options','vgtk_text_layout_bytes','vgtk_text_index_to_pos','vgtk_text_xy_to_index','vgtk_text_draw']);
const limit=0x7ffffff8;
const align=(bytes:number)=>Math.ceil(bytes/8)*8;
const n=(v:number|string)=>Number(v);
const str=(v:number|string)=>String(v);
const rect=(r:{x:number;y:number;width:number;height:number})=>[r.x,r.y,r.width,r.height];
const metrics=(v:TextLayoutMetrics)=>[...rect(v.ink),...rect(v.logical),v.baseline,v.missingGlyphs];
const size=(units:number)=>units===-1?-1:units/1024;

/** Same selection as the renderer's Cairo backend: on unless
 * vgtk-text=wasm, or native-all=0 without an explicit vgtk-text. */
export function tsTextEnabled(search:string):boolean{
 return textBackendFromSearch(search)==='js';
}
/** The options callback is not evaluated on the WASM path. */
export function selectTextRasterizerModule(search:string,native:TextRasterizerModule,options:()=>TsTextModuleOptions):TextRasterizerModule{
 return tsTextEnabled(search)?new TsTextRasterizerModule(options()):native;
}
export class TsTextRasterizerModule implements TextRasterizerModule {
 private heap=new Uint8Array(65536);
 private end=8;
 private readonly allocations=new Map<number,number>();
 private freeBlocks:Block[]=[];
 private nextHandle=1;
 private readonly maps=new Map<number,PangoFontMap>();
 private readonly layouts=new Map<number,Entry>();
 private readonly painter:PangoGlyphPainter;
 /** Advertise the raw TS cursor implementation to the shared wrapper. */
 readonly _vgtk_text_cursor=true;
 readonly _vgtk_text_move_cursor=true;
 readonly _vgtk_text_set_layout_options=true;
 readonly _vgtk_text_layout_bytes=true;
 readonly _vgtk_text_index_to_pos=true;
 readonly _vgtk_text_xy_to_index=true;
 constructor(private readonly options:TsTextModuleOptions){
  this.painter=new PangoGlyphPainter(options.compositor);
 }
 get HEAPU8():Uint8Array{return this.heap;}
 get HEAP32():Int32Array{return new Int32Array(this.heap.buffer);}
 _malloc(bytes:number):number{
  if(!Number.isSafeInteger(bytes)||bytes<0||bytes>limit)return 0;
  const length=align(Math.max(bytes,1));
  const i=this.freeBlocks.findIndex(b=>b.size>=length);
  if(i>=0){
   const b=this.freeBlocks[i],address=b.address;
   if(b.size===length)this.freeBlocks.splice(i,1);
   else{b.address+=length;b.size-=length;}
   this.allocations.set(address,length);return address;
  }
  const address=this.end,end=address+length;
  if(end>limit)return 0;
  if(end>this.heap.length){
   try{
    const grown=new Uint8Array(Math.min(limit,Math.max(end,this.heap.length*2)));
    grown.set(this.heap);this.heap=grown;
   }catch{return 0;}
  }
  this.end=end;this.allocations.set(address,length);return address;
 }
 _free(address:number):void{
  if(!address)return;
  const length=this.allocations.get(address);
  if(length===undefined)throw Error('Invalid text heap free');
  this.allocations.delete(address);
  this.freeBlocks.push({address,size:length});
  this.freeBlocks.sort((a,b)=>a.address-b.address);
  const joined:Block[]=[];
  for(const b of this.freeBlocks){
   const prev=joined.at(-1);
   if(prev&&prev.address+prev.size===b.address)prev.size+=b.size;
   else joined.push(b);
  }
  this.freeBlocks=joined;
  const last=joined.at(-1);
  if(last&&last.address+last.size===this.end){this.end=last.address;joined.pop();}
 }
 private valid(address:number,length:number):boolean{
  if(!Number.isSafeInteger(address)||!Number.isSafeInteger(length)||address<=0||length<0)return false;
  return [...this.allocations].some(([start,bytes])=>address>=start&&address+length<=start+bytes);
 }
 private write(address:number,values:readonly number[]):number{
  if(address%4||!this.valid(address,values.length*4))return 0;
  this.HEAP32.set(values,address/4);return 1;
 }
 ccall(name:string,_result:'number'|null,_types:readonly ('number'|'string')[],args:readonly (number|string)[]):number{
  if(!bridgeEntries.has(name))throw Error('Unsupported TypeScript Pango bridge entry '+name);
  const id=n(args[0]);
  if(name==='vgtk_text_font_map'){
   const source=this.options.fontSources(str(args[0]));
   if(!source)return 0;
   const map=new PangoFontMap(new FcFontSet(source.fonts,source.configs));
   const handle=this.nextHandle++;this.maps.set(handle,map);return handle;
  }
  if(name==='vgtk_text_font_map_free'){this.maps.delete(id);return 0;}
  if(name==='vgtk_text_new'){
   const map=this.maps.get(id);if(!map||!Number.isFinite(n(args[4]))||n(args[4])<=0)return 0;
   const font:TextFontOptions={description:str(args[1]),language:str(args[2]),direction:n(args[3]),dpi:n(args[4]),
    antialias:n(args[5]),hintStyle:n(args[6]),hintMetrics:n(args[7]),subpixelOrder:n(args[8])};
   const handle=this.nextHandle++;
   this.layouts.set(handle,{layout:new PangoLayout(map,font),ready:false});return handle;
  }
  if(name==='vgtk_text_free'){this.layouts.delete(id);return 0;}
  const entry=this.layouts.get(id);
  if(!entry)return 0;
  switch(name){
   case 'vgtk_text_set_layout_options':{
    const [indent,spacing,justify,justifyLast,autoDir,address,count]=args.slice(1).map(n);
    if(!Number.isSafeInteger(count)||count<0||count&&!this.valid(address,count*12))return 0;
    entry.extra={indent:indent/1024,spacing:spacing/1024,justify:!!justify,justifyLastLine:!!justifyLast,autoDir:!!autoDir,
     tabs:Array.from({length:count},(_,i)=>({position:this.HEAP32[address/4+i*3]/1024,alignment:this.HEAP32[address/4+i*3+1],decimal:this.HEAP32[address/4+i*3+2]}))};
    entry.ready=false;return 1;
   }
   case 'vgtk_text_font_metrics':{
    if(!this.valid(n(args[1]),8))return 0;
    const m=entry.layout.fontMetrics();
    return this.write(n(args[1]),[m.approximateCharWidth,m.approximateDigitWidth]);
   }
   case 'vgtk_text_context_metrics':{
    if(!this.valid(n(args[1]),12))return 0;
    const m=entry.layout.contextMetrics();
    return this.write(n(args[1]),[m.ascent,m.descent,m.height]);
   }
   case 'vgtk_text_layout_bytes':{
    entry.ready=false;entry.byteMap=undefined;
    const [ptr,len,out]=args.slice(1).map(n);
    if(!this.valid(ptr,len)||!this.valid(out,40)||out%4)return 0;
    const decoded=decodePangoBytes(this.heap.subarray(ptr,ptr+len));
    const value=entry.layout.measureUnits(decoded.text,{...entry.lastOptions,...entry.extra,markup:false});
    entry.byteMap=decoded;entry.ready=true;return this.write(out,metrics(value));
   }
   case 'vgtk_text_layout':
   case 'vgtk_text_layout_units':{
    entry.ready=false;entry.byteMap=undefined;
    const out=n(args[9]);if(!this.valid(out,40)||out%4)return 0;
    const opts:PangoLayoutOptions={...entry.extra,markup:!!n(args[2]),width:size(n(args[3])),height:n(args[4])<0?n(args[4]):size(n(args[4])),
     wrap:n(args[5]),ellipsize:n(args[6]),singleParagraph:!!n(args[7]),alignment:n(args[8])};
    let value:TextLayoutMetrics;
    try{value=entry.layout.measureUnits(str(args[1]),opts);}
    catch(error){
     if(error instanceof Error&&error.message.startsWith('Invalid Pango markup:'))return 0;
     throw error;
    }
    entry.lastOptions=opts;entry.ready=true;
    return this.write(out,metrics(name==='vgtk_text_layout'?pixelMetrics(value):value));
   }
   case 'vgtk_text_index_to_pos':{
    if(!entry.ready||!this.valid(n(args[2]),16))return 0;
    const index=entry.byteMap?entry.byteMap.internal[entry.byteMap.external.indexOf(n(args[1]))]:n(args[1]);
    const position=indexToPosition(entry.layout,index);
    return position?this.write(n(args[2]),rect(position)):0;
   }
   case 'vgtk_text_xy_to_index':{
    if(!entry.ready||!this.valid(n(args[3]),12))return 0;
    const hit=xyToIndex(entry.layout,n(args[1]),n(args[2]));
    if(!hit)return 0;
    const index=entry.byteMap?entry.byteMap.external[entry.byteMap.internal.indexOf(hit.index)]:hit.index;
    return this.write(n(args[3]),[Number(hit.inside),index,hit.trailing]);
   }
   case 'vgtk_text_cursor':{
    if(!entry.ready||!this.valid(n(args[2]),32))return 0;
    const index=entry.byteMap?entry.byteMap.internal[entry.byteMap.external.indexOf(n(args[1]))]:n(args[1]);
    const cursor=cursorPositions(entry.layout,index);
    return cursor?this.write(n(args[2]),[...rect(cursor.strong),...rect(cursor.weak)]):0;
   }
   case 'vgtk_text_move_cursor':{
    if(!entry.ready||!this.valid(n(args[5]),8))return 0;
    const index=entry.byteMap?entry.byteMap.internal[entry.byteMap.external.indexOf(n(args[2]))]:n(args[2]);
    const moved=moveCursorVisually(entry.layout,!!n(args[1]),index,n(args[3]),n(args[4]));
    if(moved&&entry.byteMap&&moved.index>=0&&moved.index!==0x7fffffff)moved.index=entry.byteMap.external[entry.byteMap.internal.indexOf(moved.index)];
    return moved?this.write(n(args[5]),[moved.index,moved.trailing]):0;
   }
   case 'vgtk_text_draw':{
    if(!entry.ready)return 0;
    const [address,width,height,stride,scale,x,y,red,green,blue,alpha]=args.slice(1).map(n);
    const length=stride*height;
    if(![width,height,stride].every(Number.isSafeInteger)||width<=0||height<=0||stride<width*4||stride%4||
     !this.valid(address,length)||!Number.isFinite(scale)||scale<=0||![x,y].every(Number.isFinite)||
     ![red,green,blue,alpha].every(v=>Number.isFinite(v)&&v>=0&&v<=1))return 0;
    this.painter.draw(entry.layout,{pixels:this.heap.subarray(address,address+length),width,height,stride,scale},
     x,y,{red,green,blue,alpha});return 1;
   }
   default:throw Error('Unsupported TypeScript Pango bridge entry '+name);
  }
 }
}

/** Structural TextModule used by the existing guest font-tree mirror. The
 * renderer selects this module only for Pango; Cairo has its own backend. */
export type TsGuestTextModule=TsTextRasterizerModule&{
 FS:Pick<TsTextFontTree,'mkdirTree'|'writeFile'|'symlink'>;
 ENV:Record<string,string>;
};
export function createTsGuestTextModule(compositor:PangoGlyphCompositor,env:Readonly<Record<string,string>>={}):TsGuestTextModule{
 const tree=new TsTextFontTree(env);
 const module=new TsTextRasterizerModule({fontSources:path=>tree.sources(path),compositor});
 return Object.assign(module,{FS:tree,ENV:tree.ENV});
}

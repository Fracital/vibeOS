// Test-only adapter, copied into a private source stage by stage-trace.sh.
// No extra Pango calls are made: the live call order and cache are preserved.
import type {TextRasterizerModule,TextFontOptions,PangoTextLayout} from './textRasterizer';
type TraceEvent=Record<string,unknown>;
type State={events:TraceEvent[];phase:string;seq:number;next:number;cell:string};
const top=globalThis as typeof globalThis & {__vgtkTrace?:State};
const state=()=>top.__vgtkTrace??=( {events:[],phase:'boot',seq:0,next:0,cell:''} );
const emit=(e:TraceEvent)=>{const s=state();s.events.push({seq:++s.seq,phase:s.phase,scale:globalThis.devicePixelRatio??1,...e});};
const fontKeys=['description','language','direction','dpi','antialias','hintStyle','hintMetrics','subpixelOrder'];
const count:Record<string,number>={vgtk_text_layout:10,vgtk_text_layout_units:10,vgtk_text_context_metrics:3,vgtk_text_font_metrics:2,vgtk_text_cursor:8};
const layouts=new WeakMap<object,{id:number;scope?:string;font?:TextFontOptions}>();
let activeLayout:{id:number;scope?:string;font?:TextFontOptions}|undefined;
export function traceModule(module:TextRasterizerModule):TextRasterizerModule{
 const maps=new Map<number,number>(),handles=new Map<number,{id:number;map:number;font:Record<string,unknown>;last?:unknown}>();
 const call=module.ccall.bind(module);
 return new Proxy(module,{get(target,key){
  if(key!=='ccall'){const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}
  return (name:string,result:'number'|null,types:readonly ('number'|'string')[],args:readonly (number|string)[])=>{
   const value=call(name,result,types,args),a=Number(args[0]),h=handles.get(a);
   if(name==='vgtk_text_font_map'){const map=++state().next;maps.set(value,map);emit({kind:'bridge',name,map,config:args[0],result:!!value});}
   else if(name==='vgtk_text_font_map_free'){emit({kind:'bridge',name,map:maps.get(a)});maps.delete(a);}
   else if(name==='vgtk_text_new'){const id=++state().next,font=Object.fromEntries(fontKeys.map((k,i)=>[k,args[i+1]]));const map=maps.get(a)!;handles.set(value,{id,map,font});emit({kind:'bridge',name,id,map,font,result:!!value});}
   else if(h){
    const base={kind:'bridge',name,id:h.id,map:h.map,font:h.font,entry:activeLayout?.id,scope:activeLayout?.scope};
    if(name==='vgtk_text_free'){emit(base);handles.delete(a);}
    else if(name==='vgtk_text_layout'||name==='vgtk_text_layout_units'){
     const input={value:args[1],layout:{markup:!!args[2],width:Number(args[3])===-1?-1:Number(args[3])/1024,height:Number(args[4])===-1?-1:Number(args[4])/1024,wrap:args[5],ellipsize:args[6],singleParagraph:!!args[7],alignment:args[8]},widthUnits:args[3],heightUnits:args[4]};h.last=input;
     emit({...base,...input,result:value?Array.from(module.HEAP32.subarray(Number(args[9])/4,Number(args[9])/4+10)):null});
    }else if(name==='vgtk_text_draw'){emit({...base,input:h.last,target:{width:args[2],height:args[3],stride:args[4],scale:args[5],x:args[6],y:args[7],color:args.slice(8)},result:value});}
    else if(count[name]){const p=Number(args.at(-1))/4;emit({...base,byteIndex:name==='vgtk_text_cursor'?args[1]:undefined,result:value?Array.from(module.HEAP32.subarray(p,p+count[name])):null});}
   }
   return value;
  };
 }});
}
export function traceLayout(layout:PangoTextLayout,font:TextFontOptions,scope?:string):PangoTextLayout{
 let meta=layouts.get(layout);if(meta){if(scope)meta.scope=scope;return layout;}
 meta={id:++state().next,font,scope};layouts.set(layout,meta);
 for(const name of ['measure','measureUnits','contextMetrics','fontMetrics','cursorPosition','draw','dispose'] as const){
  const original=layout[name];if(typeof original!=='function')continue;
  Object.defineProperty(layout,name,{configurable:true,value:function(...args:unknown[]){
   const old=activeLayout;activeLayout=meta;
   const entryArgs=name==='draw'?[{...(args[0] as object),pixels:undefined},...args.slice(1)]:args;
   try{const result=(original as (...args:unknown[])=>unknown).apply(layout,args);emit({kind:'entry',name,...meta,args:entryArgs,result});return result;}
   catch(e){emit({kind:'entry',name,...meta,args:entryArgs,error:String(e)});throw e;}
   finally{activeLayout=old;}
  }});
 }
 return layout;
}

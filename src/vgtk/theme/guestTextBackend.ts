// The only selection seam for the guest text module. Cairo and Pango share
// one selection (textBackend.ts): the TS peer module by default, the guest
// wasm module only for vgtk-text=wasm or native-all=0, which then never
// imports the TS peer module.
import type {TextModule} from './guestText';
import {cairoBackendFromSearch} from './cairoRasterizer';
import {cairoSolidArgb32} from './cairo/cairoColor';
import {combine32,combineOverComponentAlpha,PixmanOperator} from './cairo/pixmanCombine32';
import {compositeCairoGlyphRun} from './cairo/cairoGlyphRun';
import {compositeCairoTextPath,strokeCairoTextPath,fillCairoTextCircle} from './cairo/cairoTextPath';

export const guestGlyphCompositor={
 solid:cairoSolidArgb32,
 add:(dest:number,src:number)=>combine32(PixmanOperator.ADD,dest,src),
 over:(dest:number,src:number,alpha:number)=>combine32(PixmanOperator.OVER,dest,src,alpha),
 overComponentAlpha:combineOverComponentAlpha,
 glyphRun:compositeCairoGlyphRun,
 fillPath:compositeCairoTextPath,
 strokePath:strokeCairoTextPath,
 fillCircle:fillCairoTextCircle,
};
export interface TsGuestTextProvider{
 createTsGuestTextModule(compositor:typeof guestGlyphCompositor,env:Readonly<Record<string,string>>):TextModule;
}
export async function selectGuestTextModule(
 search:string,loadNative:()=>Promise<TextModule|undefined>,
 loadTs:(()=>Promise<TsGuestTextProvider>)|undefined,env:Readonly<Record<string,string>>
):Promise<TextModule|undefined>{
 if(cairoBackendFromSearch(search)!=='js')return loadNative();
 if(!loadTs)throw Error('TypeScript Pango module is absent (vgtk-text=wasm selects the wasm text module)');
 const peer=await loadTs();
 if(typeof peer.createTsGuestTextModule!=='function')throw Error('Invalid TypeScript Pango module');
 return peer.createTsGuestTextModule(guestGlyphCompositor,env);
}

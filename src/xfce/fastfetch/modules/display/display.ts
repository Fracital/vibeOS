// fastfetch 2.71.0 src/modules/display/display.c, guest sysfs display path.
import { type Module, fail } from "../types";
import { ffConnectDisplayServerImpl } from '../../detection/displayserver/linux/drm';
export const ffPrintDisplay: Module = async ({guest},options) => {
 const r=await ffConnectDisplayServerImpl(guest);
 if(!r.length)return fail("Couldn't detect display");
 const list=options.order==='asc'?[...r].sort((a,b)=>a.name.localeCompare(b.name)):options.order==='desc'?[...r].sort((a,b)=>b.name.localeCompare(a.name)):r;
 if(options.compactType&&options.compactType!=='none')return {result:r,lines:[{key:'Display',text:list.map(x=>x.output.width+'x'+x.output.height).join(' ')}]};
 const lines=list.map((x,i)=>({key:'Display ('+x.name+')',text:x.output.width+'x'+x.output.height,
  keyArgs:{index:list.length===1?0:i+1,name:x.name,type:'',icon:'','module-name':'Display'},
  args:{width:x.output.width,height:x.output.height,'refresh-rate':'','scaled-width':x.scaled.width,'scaled-height':x.scaled.height,name:x.name,type:'',rotation:x.rotation,'is-primary':x.primary,'physical-width':x.physical.width,'physical-height':x.physical.height,inch:0,ppi:0,'bit-depth':x.bitDepth,'hdr-enabled':false,'manufacture-year':0,'manufacture-week':0,serial:'','platform-api':x.platformApi,'hdr-compatible':false,'scale-factor':(x.output.dpi/96).toFixed(2),'preferred-width':x.preferred.width,'preferred-height':x.preferred.height,'preferred-refresh-rate':'',dpi:x.output.dpi}}));
 return {result:r,lines};
};

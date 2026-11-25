// fastfetch 2.71.0 src/modules/disk/disk.c. vkfs volume.
import { ffTimeGetNow } from '../../common/impl/time';
import { type Module,fail } from "../types";
import { ffDetectDisk } from '../../detection/disk/disk_linux';
import { ffSizeAppendNum } from '../../common/impl/size';
import { ffPercentAppendNum,ffPercentAppendBar,ffPercentRender,modulePercent } from '../../common/impl/percent';
export const ffPrintDisk: Module = async ({guest,size,pipe,display},options) => {
 const r=await ffDetectDisk(guest);
 if(!r.length)return fail('No disks found');
 display=modulePercent(display,options.percent);const type=display.percent?.type??9;
 const folders=typeof options.folders==='string'?options.folders.split(':'):Array.isArray(options.folders)?options.folders:[];
 return {result:r,lines:r.filter(x=>!folders.length||folders.includes(x.mountpoint)).map((x,i)=>{
  const bytes=x.bytes.total-x.bytes.free,used=ffSizeAppendNum(bytes,size),total=ffSizeAppendNum(x.bytes.total,size),n=x.bytes.total?100*bytes/x.bytes.total:0;
  const fp=x.files.total?100*(x.files.used??0)/x.files.total:0;
  const num=(n:number)=>type&1?ffPercentAppendNum(n,pipe,guest.terminalLightTheme,display):'',bar=(n:number)=>type&2?ffPercentAppendBar(n,pipe,guest.terminalLightTheme,display):'';
  const text=ffPercentRender(used,total,n,pipe,guest.terminalLightTheme,display)+(type&4?'':' - '+x.filesystem);
  const now=options.format?ffTimeGetNow(guest.now()):0;
  const link=(label:string)=>'\x1b]8;;file://'+x.mountpoint+'\x1b\\'+label+'\x1b]8;;\x1b\\';
  return {key:'Disk ('+x.mountpoint+')',text,
   keyArgs:{mountpoint:x.mountpoint,name:x.name,'mount-from':x.mountFrom,icon:'',index:i+1,filesystem:x.filesystem,'mountpoint-link':link(x.mountpoint),'name-link':link(x.name),'module-name':'Disk'},
   args:{'size-used':used,'size-total':total,'size-percentage':num(n),'files-used':x.files.used??0,'files-total':x.files.total??0,'files-percentage':num(fp),'is-external':false,'is-hidden':false,filesystem:x.filesystem,name:x.name,'is-readonly':false,'create-time':'','size-percentage-bar':bar(n),'files-percentage-bar':bar(fp),days:Math.floor(now/86400000),hours:Math.floor(now/3600000)%24,minutes:Math.floor(now/60000)%60,seconds:Math.floor(now/1000)%60,milliseconds:now%1000,mountpoint:x.mountpoint,'mount-from':x.mountFrom,years:0,'days-of-year':0,'years-fraction':'0.00','size-free':ffSizeAppendNum(x.bytes.free,size),'bytes-used':bytes,'bytes-total':x.bytes.total}};
 })};
};

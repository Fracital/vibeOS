// fastfetch 2.71.0 src/modules/disk/disk.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module } from "../types";
import { ffDetectDisk } from '../../detection/disk/disk_linux';
import { ffSizeAppendNum } from '../../common/impl/size';
import { ffPercentAppendNum } from '../../common/impl/percent';
export const ffPrintDisk: Module = async ({guest,size,pipe,percent}) => {
 const r=await ffDetectDisk(guest);
 return {result:r,lines:r.map(x=>{const used=x.bytes.total-x.bytes.free;return {key:'Disk ('+x.mountpoint+')',text:ffSizeAppendNum(used,size)+' / '+ffSizeAppendNum(x.bytes.total,size)+(percent?' ('+ffPercentAppendNum(x.bytes.total?100*used/x.bytes.total:0,pipe,guest.terminalLightTheme)+')':'')+' - '+x.filesystem};})};
};

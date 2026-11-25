// fastfetch 2.71.0 src/modules/colors/colors.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, unsupported } from "../types";
export const ffPrintColors: Module = ({pipe}) => unsupported([0,1].map(row=>({key:null,kind:'colors',text:(row===0&&!pipe?'\x1b[m':'')+Array.from({length:8},(_,i)=>'\x1b['+(row?100+i:40+i)+'m   ').join('')+'\x1b[m'})));

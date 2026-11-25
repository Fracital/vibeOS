// fastfetch 2.71.0 src/modules/title/title.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module } from "../types";
export const ffPrintTitle: Module = ({guest,uname,pipe,display,titleColor}) => {
 const i=guest.identity, host=uname.nodename.split('.')[0], user=i.userName;
 const color=(s:string)=>pipe?s:(display?.brightColor===false?'':'\x1b[1m')+(titleColor?'\x1b['+titleColor+'m':'')+s+'\x1b[m';
 return {result:{userId:i.uid,userName:user,fullUserName:i.fullUserName,hostName:host,homeDir:i.homeDir,exePath:i.exePath,userShell:i.userShell,pid:i.pid,cwd:i.cwd},lines:[{key:null,text:(pipe||display?.color?.output?'':'\x1b[m')+color(user)+'@'+color(host),kind:'title'}]};
};

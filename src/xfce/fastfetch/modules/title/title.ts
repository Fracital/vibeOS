// fastfetch 2.71.0 src/modules/title/title.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module } from "../types";
export const ffPrintTitle: Module = ({guest,uname,pipe}) => {
 const i=guest.identity, host=uname.nodename.split('.')[0], user=i.userName;
 const color=(s:string)=>pipe?s:'\x1b[1m\x1b[94m'+s+'\x1b[m';
 return {result:{userId:i.uid,userName:user,fullUserName:i.fullUserName,hostName:host,homeDir:i.homeDir,exePath:i.exePath,userShell:i.userShell,pid:i.pid,cwd:i.cwd},lines:[{key:null,text:(pipe?'':'\x1b[m')+color(user)+'@'+color(host),kind:'title'}]};
};

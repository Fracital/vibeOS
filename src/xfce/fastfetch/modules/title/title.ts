// fastfetch 2.71.0 src/modules/title/title.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { ffParseColor } from "../../common/impl/format";
import { type Module } from "../types";
export const ffPrintTitle: Module = ({guest,uname,pipe,display,titleColor},options) => {
 const i=guest.identity, host=options.fqdn===true?uname.nodename:uname.nodename.split('.')[0], user=i.userName;
 const colors=options.color as {user?:string;host?:string;at?:string}|undefined;
 const color=(s:string,c=titleColor)=>pipe?s:(display?.brightColor===false?'':'\x1b[1m')+(c?'\x1b['+ffParseColor(c)+'m':'')+s+'\x1b[m';
 const uc=color(user,colors?.user),hc=color(host,colors?.host),at=pipe||!colors?.at?'@':'\x1b['+ffParseColor(colors.at)+'m@\x1b[m';
 const cwd=(i.cwd.startsWith(i.homeDir)?'~/'+i.cwd.slice(i.homeDir.length):i.cwd).replace(/(.+)\/$/,'$1');
 return {args:{'user-name':user,'host-name':host,'home-dir':i.homeDir,'exe-path':i.exePath,'user-shell':i.userShell,'user-name-colored':uc,'at-symbol-colored':at,'host-name-colored':hc,'full-user-name':i.fullUserName,'user-id':i.uid,pid:i.pid,cwd},result:{userId:i.uid,userName:user,fullUserName:i.fullUserName,hostName:host,homeDir:i.homeDir,exePath:i.exePath,userShell:i.userShell,pid:i.pid,cwd:i.cwd},lines:[{key:null,text:(pipe||display?.color?.output?'':'\x1b[m')+uc+at+hc,kind:'title'}]};
};

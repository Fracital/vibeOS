// GNU coreutils 9.7 lib/tempname.c, high-quality entropy path.
// Copyright (C) 1991-2025 Free Software Foundation, Inc. LGPL-2.1-or-later.
import {errorCode} from './standard-options';
const letters='abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const power=62n**10n,max=2n**64n-1n,biasedMin=max-max%power;
export async function tryTempname(template:string,suffixLength:number,xLength:number,random64:()=>bigint,tryName:(name:string)=>Promise<void>):Promise<string>{
 const start=template.length-suffixLength-xLength;
 if(start<0||xLength<3||template.slice(start,start+xLength)!=='X'.repeat(xLength))throw Object.assign(Error('Invalid argument'),{code:'EINVAL'});
 let digits=0,buf=0n;
 for(let count=0;count<62**3;count++){
  let name=template.slice(0,start);
  for(let i=0;i<xLength;i++){
   if(!digits){do{buf=random64();if(buf<0n||buf>max)throw Error('Invalid entropy provider');}while(buf>=biasedMin);digits=10;}
   name+=letters[Number(buf%62n)];buf/=62n;digits--;
  }
  name+=template.slice(start+xLength);
  try{await tryName(name);return name;}catch(e){if(errorCode(e)!=='EEXIST')throw e;}
 }
 throw Object.assign(Error('File exists'),{code:'EEXIST'});
}

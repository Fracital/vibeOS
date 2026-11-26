// xfce4-taskmanager 1.6.0 pretty_cmdline; byte-wise GLib normalization.
import { droppedCodepointRanges } from './cmdline-unicode.ts';
const encoder=new TextEncoder();
const decoder=new TextDecoder('utf-8',{ignoreBOM:true});
const strict=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
function drop(c:number):boolean{
  let lo=0,hi=droppedCodepointRanges.length/2-1;
  while(lo<=hi){const mid=(lo+hi)>>>1;if(c<droppedCodepointRanges[2*mid])hi=mid-1;
    else if(c>droppedCodepointRanges[2*mid+1])lo=mid+1;else return true;}
  return false;
}
const space=(b:number)=>b===32||(b>=9&&b<=13);
// GLib g_utf8_skip accepts legacy 5/6 byte lead bytes for stepping.
const skip=(b:number)=>b<0xc0?1:b<0xe0?2:b<0xf0?3:b<0xf8?4:b<0xfc?5:b<0xfe?6:1;
function validated(bytes:Uint8Array,p:number):[number,number]{
  const lead=bytes[p];if(lead<128)return [lead,1];
  if(lead<0xc0||lead>=0xfe)return [-1,1];
  const n=skip(lead);let c=lead&((1<<(7-n))-1);
  for(let i=1;i<n;i++){
    const b=bytes[p+i];if(b===undefined||b===0)return [-2,1];
    if((b&0xc0)!==0x80)return [-1,1];c=c*64+(b&63);
  }
  if(c<[0,0,0x80,0x800,0x10000,0x200000,0x4000000][n]||c>0x10ffff||(c>=0xd800&&c<=0xdfff))return [-1,1];
  return [c,n];
}
export function prettyCmdline(input:string|Uint8Array,comm:string,full:boolean):string{
  const raw=typeof input==='string'?encoder.encode(input):input;
  let end=raw.indexOf(0);if(end<0)end=raw.length;
  let start=0;while(start<end&&space(raw[start]))start++;while(end>start&&space(raw[end-1]))end--;
  // Match C's memmove, which does not move the terminating NUL until
  // after the loop. In particular the increment uses the shifted byte.
  const bytes=new Uint8Array(end-start+8);bytes.set(raw.subarray(start,end));
  let len=end-start;
  for(;;){
    for(let p=0;p<len;p+=skip(bytes[p])){
      const [c,n]=validated(bytes,p);
      if(c===-2){len=p;bytes[p]=0;break;}
      if(c===-1){bytes[p]=32;continue;}
      if(drop(c)){if(p+n>len)break;bytes.copyWithin(p,p+n,len);len-=n;}
    }
    bytes[len]=0;
    try{strict.decode(bytes.subarray(0,len));break;}catch{/* GLib repeats until valid */}
  }
  const text=decoder.decode(bytes.subarray(0,len));
  if(!full&&len>3&&(/^\//.test(text)||/^[A-Z]:\\/.test(text))){const i=text.indexOf(comm);if(i>=0)return text.slice(i);}
  return text;
}

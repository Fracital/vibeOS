// Pango 1.56.4 pango-impl-utils.h: nickname box dimensions and default
// ignorables used by the Pango HarfBuzz font callback.
export const ignorableNames:Readonly<Record<number,string>>={
 0xad:'SHY',0x34f:'CGJ',0x61c:'ALM',0x200b:'ZWS',0x200c:'ZWNJ',0x200d:'ZWJ',
 0x200e:'LRM',0x200f:'RLM',0x2028:'LS',0x2029:'PS',0x202a:'LRE',0x202b:'RLE',
 0x202c:'PDF',0x202d:'LRO',0x202e:'RLO',0x2060:'WJ',0x2061:'FA',0x2062:'IT',
 0x2063:'IS',0x2066:'LRI',0x2067:'RLI',0x2068:'FSI',0x2069:'PDI',0xfeff:'ZWNBS',
};
export function ignorable(cp:number):boolean{
 return cp===0xad||cp===0x34f||cp===0x61c||cp>=0x17b4&&cp<=0x17b5||
 cp>=0x180b&&cp<=0x180e||cp>=0x200b&&cp<=0x200f||cp>=0x202a&&cp<=0x202e||
 cp>=0x2060&&cp<=0x206f||cp>=0xfe00&&cp<=0xfe0f||cp===0xfeff||
 cp>=0xfff0&&cp<=0xfff8||cp>=0x1d173&&cp<=0x1d17a||cp>=0xe0000&&cp<=0xe0fff;
}
export function boxLabel(cp:number):{label:string;rows:number;cols:number}{
 const label=ignorableNames[cp]??cp.toString(16).toUpperCase().padStart(cp>0xffff?6:4,'0');
 return {label,rows:label.length<4?1:2,cols:label.length<4?label.length:label.length>4?3:2};
}
// g_utf8_validate replaces each invalid byte with 0xff; in the pinned
// native layout HarfBuzz shapes these as its replacement codepoint.
// Unlike TextDecoder, this emits one replacement per malformed byte.
// Keep the original byte offsets for the raw bridge's cursor operations.
export function decodePangoBytes(bytes:Uint8Array):{text:string;external:number[];internal:number[]}{
 let text='',i=0,j=0;const external:number[]=[],internal:number[]=[];
 while(i<bytes.length&&bytes[i]){
  external.push(i);internal.push(j);
  const b=bytes[i],n=b<0x80?1:b>=0xc2&&b<=0xdf?2:b>=0xe0&&b<=0xef?3:b>=0xf0&&b<=0xf4?4:0;
  let valid=n>0&&i+n<=bytes.length;
  for(let k=1;valid&&k<n;k++)valid=(bytes[i+k]&0xc0)===0x80;
  if(valid&&n>=3){const c=bytes[i+1];valid=!(b===0xe0&&c<0xa0||b===0xed&&c>=0xa0||b===0xf0&&c<0x90||b===0xf4&&c>=0x90);}
  if(valid){let cp=b&([0,0x7f,0x1f,0xf,7][n]);for(let k=1;k<n;k++)cp=cp<<6|bytes[i+k]&63;text+=String.fromCodePoint(cp);i+=n;j+=n;}
  else{text+='\ufffd';i++;j+=3;}
 }
 external.push(i);internal.push(j);return {text,external,internal};
}

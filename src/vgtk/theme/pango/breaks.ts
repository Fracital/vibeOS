// Pango 1.56.4 break.c: UAX14 line boundary rules with pinned GLib LB data.
// The order is precedence (mandatory/explicit boundaries before pair rules).
import {lineBreakType,type LB} from './lineBreakData.js';
import {cursorCharacters} from './cursor.js';
const alphabetic=(x:LB)=>x==='AL'||x==='HL';
const ideographic=(x:LB)=>x==='ID'||x==='EB'||x==='EM';
const hangul=(x:LB)=>['JL','JV','JT','H2','H3'].includes(x);
const hard=(x:LB)=>['BK','CR','LF','NL'].includes(x);
const prefix=(x:LB)=>x==='PR'||x==='PO';
const wide=(s:string)=>/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]$/u.test(s);
function resolved(s:string):LB{
 const lb=lineBreakType(s.codePointAt(0)!);
 if(lb==='AI'||lb==='SG'||lb==='XX')return 'AL';
 if(lb==='SA')return /\p{M}/u.test(s)?'CM':'AL';
 return lb==='CJ'?'NS':lb;
}
export interface BreakOpportunity {word:boolean;char:boolean;hyphen:boolean;mandatory:boolean}
export function breakOpportunities(text:string):BreakOpportunity[]{
 const {chars}=cursorCharacters(text),values=chars.map(c=>c.value),raw=values.map(resolved),types=[...raw];
 for(let i=0;i<types.length;i++)if(types[i]==='CM'||types[i]==='ZWJ'){
  const prev=types[i-1];types[i]=i&&!hard(prev)&&prev!=='SP'&&prev!=='ZW'?prev:'AL';
 }
 const out:BreakOpportunity[]=[{word:false,char:true,hyphen:false,mandatory:false}];
 for(let i=1;i<values.length;i++){
  const a=types[i-1],b=types[i],aa=types[i-2],next=types[i+1],v=values[i],prev=values[i-1];
  let row=i-1;while(row>0&&types[row]==='SP')row--;
  const r=types[row],grapheme=chars[i].boundary;
  const mandatory=hard(raw[i-1])&&!(raw[i-1]==='CR'&&raw[i]==='LF');
  let word=grapheme;
  if(mandatory)word=true;
  else if(hard(raw[i])||raw[i]==='SP'||raw[i]==='ZW'||!grapheme)word=false;
  else if(r==='ZW')word=true;
  else if(raw[i-1]==='ZWJ'||raw[i]==='CM'||raw[i]==='ZWJ')word=false;
  else if(a==='WJ'||b==='WJ'||a==='GL'||b==='GL'&&!['SP','BA','HY'].includes(a))word=false;
  else if(['CL','CP','EX','SY','IS'].includes(b)||r==='OP'||r==='B2'&&b==='B2'||['CL','CP'].includes(r)&&b==='NS')word=false;
  else if(a==='SP')word=true;
  else if(a==='QU'||b==='QU')word=false;
  else if(a==='CB'||b==='CB')word=true;
  else if(['BA','HY','NS','IN'].includes(b)||a==='BB'||a==='SY'&&b==='HL')word=false;
  else if(aa==='HL'&&['HY','BA'].includes(a)&&b!=='HL')word=false;
  else if((a==='HY'||prev==='‐')&&(i===1||hard(aa)||['SP','ZW','CB','GL'].includes(aa))&&b==='AL')word=false;
  else if(alphabetic(a)&&(alphabetic(b)||b==='NU'||prefix(b))||alphabetic(b)&&(a==='NU'||prefix(a)||a==='IS'))word=false;
  else if(a==='PR'&&ideographic(b)||ideographic(a)&&b==='PO')word=false;
  else if(prefix(a)&&(b==='NU'||b==='OP'&&(next==='NU'||next==='IS'&&types[i+2]==='NU'))||['HY','IS','NU'].includes(a)&&b==='NU')word=false;
  else if((b==='NU'||prefix(b))&&(()=>{let j=i-1;if(types[j]==='CL'||types[j]==='CP')j--;while(j>=0&&['IS','SY'].includes(types[j]))j--;return types[j]==='NU';})())word=false;
  else if(a==='JL'&&['JL','JV','H2','H3'].includes(b)||['JV','H2'].includes(a)&&['JV','JT'].includes(b)||['JT','H3'].includes(a)&&b==='JT'||hangul(a)&&b==='PO'||a==='PR'&&hangul(b))word=false;
  else if((alphabetic(a)||a==='NU')&&b==='OP'&&!wide(v)||a==='CP'&&!wide(prev)&&(alphabetic(b)||b==='NU'))word=false;
  else if(a==='RI'&&b==='RI'){let n=0,j=i-1;while(j>=0&&types[j--]==='RI')n++;word=n%2===0;}
  else if(a==='EB'&&b==='EM')word=false;
  // break.c automatic hyphens for breaks inside words, not CJK or explicit hyphens.
  const hyphen=prev==='\u00ad'||prev==='\u2027'||/^[\p{L}\p{N}\p{M}]$/u.test(prev)&&/^[\p{L}\p{N}\p{M}]$/u.test(v)&&!wide(prev);
  out.push({word,char:grapheme,hyphen,mandatory});
 }
 out.push({word:true,char:true,hyphen:false,mandatory:true});
 return out;
}

// Direct native log-attribute oracle; not just visual wrap width.
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const [compiled,oracle]=process.argv.slice(2);
const {breakOpportunities}=await import(pathToFileURL(resolve(compiled,'pango/breaks.js')).href);
const m=await (await import(pathToFileURL(resolve(oracle)).href)).default();
const cases=['one two three four five','extraordinary file-name.txt','alpha/beta gamma-delta','e\u0301cole office ffi','a  b   c d','a\u00a0b c d','one (two) three, four','abc שלום xyz','漢字かなカナ','one—two… three','a\u200bb','12,345.67 $123 45%','-word word-word','a\r\nb','a\u2028b','x\u2010y','a\u2060b','🇺🇸🇬🇧','👩‍💻a'];
let count=0,bad=0;
const out=m._malloc(16384);
try{
 for(const text of cases){
  const n=m.ccall('vgtk_test_breaks','number',['string','number','number','number'],[text,Buffer.byteLength(text),out,4096]);
  const want=Array.from(m.HEAP32.subarray(out/4,out/4+n)),got=breakOpportunities(text);
  assert.equal(got.length,n);
  for(let i=0;i<n;i++){
   count++;
   // Native char/line/mandatory boundary properties. Hyphen tailoring is
   // independently exercised by the layout/rendering test.
   const g=Number(got[i].word)|Number(got[i].char)<<1|Number(got[i].mandatory)<<4;
   if(g!==(want[i]&19)){bad++;console.log(JSON.stringify({text,i,g,w:want[i]&19}));}
  }
 }
 console.log({cases:cases.length,count,bad});
 assert.equal(bad,0);
}finally{m._free(out);m.PThread?.terminateAllThreads();}

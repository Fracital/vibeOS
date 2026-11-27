import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const [compiled,module]=process.argv.slice(2),load=n=>import(pathToFileURL(resolve(compiled,n)).href);
const {paragraphLevels}=await load('fribidi/bidi.js');
const oracle=await (await import(pathToFileURL(resolve(module)).href)).default();
const expected=JSON.parse(readFileSync(new URL('./expected.json',import.meta.url)));
const cases=new Set(expected.records.map(r=>r.input.value).flatMap(s=>s.split('\n')).filter(Boolean));
for(const s of ['abc \u05d0(123) \u05d1','\u05d0 (abc) \u05d1','a \u202b123\u202c z','a \u2067\u05d0 12\u2069 z','\u2068abc\u2069 \u05d0','12,34 +56.78','\u0627\u064b 12\u0661','\u05d0 \u2066abc\u2069 12','(\u05d0)\u0301','\u2067\u05d0\u2069','\u05d0\t','abc\u200f','\u05d0\u2066x\u2069\u2066y\u2069'])cases.add(s);
let tested=0,failed=0;
for(const s of cases)for(const dir of [0,1,2,3]){
 const cp=[...s].map(c=>c.codePointAt(0)),n=cp.length,p=oracle._malloc(n*4),out=oracle._malloc(n*4);
 try{oracle.HEAP32.set(cp,p/4);const base=oracle.ccall('oracle_levels','number',['number','number','number','number'],[p,n,dir,out]),levels=[...oracle.HEAP32.subarray(out/4,out/4+n)];const actual=paragraphLevels(cp,dir<2?dir:'auto',dir===3?1:0);tested++;
 if(base!==actual.base||JSON.stringify(levels)!==JSON.stringify(actual.levels)){if(failed++<20)console.log('FAIL',JSON.stringify(s),dir,base,levels,actual.base,actual.levels);}
 }finally{oracle._free(p);oracle._free(out);}
}
console.log({tested,failed});assert.equal(failed,0);

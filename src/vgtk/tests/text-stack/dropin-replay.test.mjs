// Replay each native metric call in its recorded map/handle lifetime order
// through the actual, unmodified 6921d4d5 PangoTextLayout wrapper.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {fixture,sha,metrics} from './dropin-fixture.mjs';
const [compiled,root,dir]=process.argv.slice(2);
const {makeModule,PangoTextRasterizer}=await fixture(compiled,root);
let total=0,exact=0;
const stats={},errors=[];
for(const [run,cells] of [['',['C1','F1','C2','F2']],['supplemental',['C1','F1','C2','F2']],['log1x',['C1','F1']]]){
 for(const cell of cells){
  const file=resolve(dir,run,cell),report=JSON.parse(readFileSync(file+'.json'));
  const bytes=gunzipSync(readFileSync(file+'.jsonl.gz'));assert.equal(sha(bytes),report.traceSha256);
  const realms=new Map(),maps=new Map(),handles=new Map(),seq=new Map(),counts=stats[(run||'primary')+'/'+cell]={};
  for(const line of bytes.toString().trim().split('\n')){
   const e=JSON.parse(line),{realm,name}=e;
   assert.equal(e.seq,(seq.get(realm)??0)+1);seq.set(realm,e.seq);
   if(e.kind!=='bridge')continue;
   const mk=realm+':'+e.map,hk=realm+':'+e.id;
   if(name==='vgtk_text_font_map'){
    assert(e.result);if(!realms.has(realm))realms.set(realm,makeModule());
    maps.set(mk,new PangoTextRasterizer(realms.get(realm),e.config));continue;
   }
   if(name==='vgtk_text_font_map_free'){assert(maps.has(mk));maps.get(mk).dispose();maps.delete(mk);continue;}
   if(name==='vgtk_text_new'){assert(e.result);assert(maps.has(mk));handles.set(hk,maps.get(mk).createLayout(e.font));continue;}
   if(name==='vgtk_text_free'){assert(handles.has(hk));handles.get(hk).dispose();handles.delete(hk);continue;}
   if(!['vgtk_text_layout','vgtk_text_layout_units','vgtk_text_font_metrics','vgtk_text_context_metrics'].includes(name))continue;
   const layout=handles.get(hk);assert(layout,'missing layout '+hk);
   let actual;
   try{
    if(name==='vgtk_text_font_metrics')actual=Object.values(layout.fontMetrics());
    else if(name==='vgtk_text_context_metrics')actual=Object.values(layout.contextMetrics());
    else actual=metrics(name==='vgtk_text_layout'?layout.measure(e.value,e.layout):layout.measureUnits(e.value,e.layout));
   }catch(err){actual=e.result===null&&String(err).includes('Invalid Pango layout or markup')?null:String(err);}
   const count=counts[name]??={total:0,exact:0};count.total++;total++;
   if(JSON.stringify(actual)===JSON.stringify(e.result)){count.exact++;exact++;}
   else errors.push({run,cell,seq:e.seq,name,actual,expected:e.result,value:e.value,font:e.font,layout:e.layout});
  }
  assert.equal(handles.size,0,'all recorded layouts released');
  for(const r of maps.values())r.dispose();
  console.log(run||'primary',cell,JSON.stringify(counts));
 }
}
console.log({total,exact,errors:errors.length});for(const e of errors.slice(0,20))console.log(e);
if(process.env.UI_ERRORS)writeFileSync(process.env.UI_ERRORS,JSON.stringify({stats,total,exact,errors}));
assert.equal(total,71254);assert.equal(exact,total);

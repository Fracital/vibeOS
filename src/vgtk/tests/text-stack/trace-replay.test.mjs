// Replay real call order (including font map and handle lifetimes).
// Native results in the trace come from the actual browser bridge.
import assert from 'node:assert/strict';
import {readFileSync,openSync,readSync,closeSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
const [compiled,root,dir,...cells]=process.argv.slice(2),load=n=>import(pathToFileURL(resolve(compiled,n)).href);
const {FcFontSet}=await load('fontconfig/fontSet.js'),{PangoFontMap}=await load('pango/font.js'),{PangoLayout,pixelMetrics}=await load('pango/layout.js');
const frozen=JSON.parse(readFileSync(new URL('./expected.json',import.meta.url))),manifest=readFileSync(resolve(root,'rootfs.json'));
const sha=x=>createHash('sha256').update(x).digest('hex');
assert.equal(sha(manifest),frozen.provenance.rootfsManifestSha256);
const fonts=[],configs=[],fd=openSync(resolve(root,'rootfs.data'),'r');
try{for(const [file,,start,end] of JSON.parse(manifest).files){if(!file.endsWith('.ttf')&&!(file.startsWith('/etc/fonts/')&&file.endsWith('.conf')))continue;const bytes=Buffer.alloc(end-start);assert.equal(readSync(fd,bytes,0,bytes.length,start),bytes.length);assert.equal(sha(bytes),frozen.provenance.fontTree.find(r=>r.path===file).sha256);if(file.endsWith('.ttf'))fonts.push({file,bytes});else configs.push({file,xml:bytes.toString('utf8')});}}finally{closeSync(fd);}
const rect=r=>[r.x,r.y,r.width,r.height],metrics=v=>[...rect(v.ink),...rect(v.logical),v.baseline,v.missingGlyphs],errors=[],stats={};
for(const cell of cells.length?cells:['C1','F1','C2','F2']){
 const report=JSON.parse(readFileSync(resolve(dir,cell+'.json')));
 let bytes;try{bytes=readFileSync(resolve(dir,cell+'.jsonl'));}catch{bytes=gunzipSync(readFileSync(resolve(dir,cell+'.jsonl.gz')));}
 assert.equal(sha(bytes),report.traceSha256);
 const maps=new Map(),handles=new Map(),seq=new Map(),counts=stats[cell]={};
 for(const line of bytes.toString().trim().split('\n')){
  const e=JSON.parse(line),{realm,name}=e;
  assert.equal(e.seq,(seq.get(realm)??0)+1,'trace sequence '+cell+' realm '+realm);seq.set(realm,e.seq);
  if(e.kind!=='bridge')continue;
  const mk=realm+':'+e.map,hk=realm+':'+e.id;
  if(name==='vgtk_text_font_map'){assert(e.result);maps.set(mk,new PangoFontMap(new FcFontSet(fonts,configs)));continue;}
  if(name==='vgtk_text_font_map_free'){assert(maps.delete(mk));continue;}
  if(name==='vgtk_text_new'){assert(e.result);assert(maps.has(mk));handles.set(hk,new PangoLayout(maps.get(mk),e.font));continue;}
  if(name==='vgtk_text_free'){assert(handles.delete(hk));continue;}
  if(!['vgtk_text_layout','vgtk_text_layout_units','vgtk_text_font_metrics','vgtk_text_context_metrics'].includes(name))continue;
  const layout=handles.get(hk);assert(layout,'missing layout '+hk);
  let actual;
  try{
   if(name==='vgtk_text_font_metrics')actual=Object.values(layout.fontMetrics());
   else if(name==='vgtk_text_context_metrics')actual=Object.values(layout.contextMetrics());
   else {const v=layout.measureUnits(e.value,e.layout);actual=metrics(name==='vgtk_text_layout'?pixelMetrics(v):v);}
  }catch(err){actual=e.result===null?null:String(err);}
  const count=counts[name]??={total:0,exact:0};count.total++;
  if(JSON.stringify(actual)===JSON.stringify(e.result))count.exact++;
  else errors.push({cell,seq:e.seq,name,phase:e.phase,font:e.font,value:e.value,layout:e.layout,actual,expected:e.result});
 }
 console.log(cell,JSON.stringify(counts),'open maps',maps.size,'open layouts',handles.size);
}
console.log('mismatches',errors.length);for(const e of errors.slice(0,20))console.log(JSON.stringify(e));
if(process.env.UI_ERRORS)writeFileSync(process.env.UI_ERRORS,JSON.stringify({stats,errors}));
assert.equal(errors.length,0);

// Extract ONLY observed layout constraints from a complete browser trace.
// Preserve old source/capture probes as a separate regression corpus; never
// claim a source-only candidate had a recorded width if it was not visited.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
const [dir,out,...extra]=process.argv.slice(2),cells=['C1','F1','C2','F2'],rows=new Map(),inventory=[];
const sha=b=>createHash('sha256').update(b).digest('hex');
const phaseApp={panel:'panel','xfdesktop-menu':'xfdesktop',terminal:'terminal',mousepad:'mousepad',thunar:'thunar',taskmanager:'taskmanager',appfinder:'appfinder','appfinder-collapsed':'appfinder','notifyd-config':'notifyd','session-logout':'session',boot:'boot','panel-submenus':'panel','panel-preferences':'panel','notifyd-dropdowns':'notifyd','appfinder-alternate':'appfinder'};
for(const [run,traceDir] of [dir,...extra].entries())for(const cell of cells){
 const file=join(traceDir,cell+'.jsonl'),gz=file+'.gz';
 if(!existsSync(file)&&!existsSync(gz))continue;
 if(!existsSync(join(traceDir,cell+".json")))continue;
 const bytes=existsSync(file)?readFileSync(file):gunzipSync(readFileSync(gz));
 const report=JSON.parse(readFileSync(join(traceDir,cell+'.json')));
 if(!report.traceSha256)continue;
 assert.equal(sha(bytes),report.traceSha256,'trace SHA '+cell);
 const events=bytes.toString().trim().split('\n').filter(Boolean).map(JSON.parse);
 const scopes=new Map();
 const remember=roots=>{for(const r of roots??[])if(r.scope)scopes.set(r.scope,r.port==='notifyd-config'?'notifyd':r.port);};
 remember(report.bootRoots);for(const s of report.scenes){remember(s.launched);remember(s.roots);}
 const sceneCounts={},fonts=new Set(),constraints=new Set(),modes=new Set(),drawScales=new Set();
 for(const e of events){
  if(e.kind!=='bridge')continue;
  const app=scopes.get(e.scope)??phaseApp[e.phase]??'unknown';
  if(e.name==='vgtk_text_draw'){drawScales.add(e.target.scale);continue;}
  if(e.name!=='vgtk_text_layout'&&e.name!=='vgtk_text_layout_units')continue;
  assert(e.font&&e.layout&&typeof e.value==='string');
  assert.equal(e.layout.width===-1?-1:Math.round(e.layout.width*1024),e.widthUnits);
  assert.equal(e.layout.height===-1?-1:Math.round(e.layout.height*1024),e.heightUnits);
  fonts.add(JSON.stringify(e.font));constraints.add(JSON.stringify(e.layout));modes.add(e.layout.ellipsize);
  sceneCounts[app]=(sceneCounts[app]??0)+1;
  const key=JSON.stringify([app,e.value,e.font,e.layout]);
  let row=rows.get(key);
  if(!row){row={app,value:e.value,font:e.font,layout:e.layout,origins:[],observed:{}};rows.set(key,row);}
  const origin={...(run?{run}:{}),cell,realm:e.realm,seq:e.seq,phase:e.phase,scope:e.scope??null,entry:e.name,scale:e.scale,result:e.result};
  const mode=e.name==='vgtk_text_layout_units'?'raw':'pixel';
  if(mode in row.observed)assert.deepEqual(row.observed[mode],e.result,'inconsistent live layout result '+JSON.stringify({app,value:e.value,font:e.font,layout:e.layout}));
  else row.observed[mode]=e.result;
  // One origin per cell and ABI mode, with every call preserved in trace.
  if(!row.origins.some(o=>(o.run??0)===run&&o.cell===cell&&o.entry===e.name))row.origins.push(origin);
 }
 inventory.push({...(run?{run}:{}),cell,sha256:sha(bytes),events:events.length,bridge:report.bridge,scenes:report.scenes.map(s=>({name:s.name,ok:!!s.ok,error:s.error,events:s.events})),layouts:sceneCounts,fonts:[...fonts].map(JSON.parse),constraints:constraints.size,ellipsize:[...modes],drawScales:[...drawScales],provenance:report.provenance});
}
const result=[...rows.values()].map((r,id)=>({id,...r}));
const legacy=[];
for(const file of ['ui-inputs.json','ui-model-inputs.json']){
 const x=JSON.parse(readFileSync(new URL(file,import.meta.url)));
 const probes=x.rows.filter(r=>r.origins.some(s=>/probe/i.test(s)));
 const byText=new Map();for(const r of result){const k=JSON.stringify([r.app,r.value]);let a=byText.get(k);if(!a)byText.set(k,a=[]);a.push(r.id);}
 let matched=0;const replaced=[],unvisited=[];
 for(const r of probes){const ids=byText.get(JSON.stringify([r.app,r.value]));if(ids){matched++;replaced.push({legacyId:r.id,liveIds:ids});}else unvisited.push(r.id);}
 legacy.push({file,probes:probes.length,matched,unvisited:unvisited.length,replaced,unvisitedIds:unvisited});
}
writeFileSync(out,JSON.stringify({inventory,legacy,rows:result}));
console.log('observed unique layout tuples',result.length,'cells',inventory.map(x=>x.cell),'legacy probe coverage',legacy.map(x=>({file:x.file,probes:x.probes,matched:x.matched,unvisited:x.unvisited})));
for(const i of inventory)console.log(i.cell,i.events,i.layouts,'draw scales',i.drawScales,'fonts',i.fonts.length,'constraints',i.constraints);

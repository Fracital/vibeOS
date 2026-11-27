// Native Pango byte cursor probes at both surface scales.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {fixture,configPath,sha} from './dropin-fixture.mjs';
import {defaults,targetFor} from './corpus.mjs';
const [compiled,root,oraclePath]=process.argv.slice(2);
const {makeModule,PangoTextRasterizer,fonts,configs}=await fixture(compiled,root);
const m=await (await import(pathToFileURL(resolve(oraclePath)).href)).default(),tm=makeModule();
console.log('native oracle',sha(readFileSync(oraclePath.replace(/\.mjs$/,'.wasm'))));
Object.assign(m.ENV,{HOME:'/home/user',LANG:'C',XDG_DATA_DIRS:'/usr/local/share:/usr/share'});
for(const {file,bytes} of [...fonts,...configs.map(c=>({...c,bytes:new TextEncoder().encode(c.xml)}))]){m.FS.mkdirTree(dirname(file));m.FS.writeFile(file,bytes);}
const a=new PangoTextRasterizer(m,configPath),b=new PangoTextRasterizer(tm,configPath);
const cases=[[255],[192,175],[226,130],[97,255,98],[97,0,98],[237,160,128],[240,159,153,130],[97,0xf4,0x90,0x80,0x80,98],[0xc3,0xa9,0x80],[0xef,0xbf,0xbd],[]];
const errors=[],counts={};
const call=(mod,name,params,n,voidResult=false)=>{
 const p=mod._malloc(n*4);try{mod.HEAP32.fill(-123456,p/4,p/4+n);const ret=mod.ccall(name,voidResult?null:'number',Array(params.length+1).fill('number'),[...params,p]);return voidResult||ret?Array.from(mod.HEAP32.subarray(p/4,p/4+n)):null;}finally{mod._free(p);}
};
try{
 for(const scale of [1,2]){
  const c=counts[scale]={index:[0,0],move:[0,0],xy:[0,0],draw:[0,0]};
  for(const bytes of cases){
   const l=a.createLayout(defaults),r=b.createLayout(defaults);
   try{
    for(const [mod,layout,name] of [[m,l,'vgtk_test_raw_bytes'],[tm,r,'vgtk_text_layout_bytes']]){
     layout.measureUnits('',{});const p=mod._malloc(bytes.length+1);
     try{mod.HEAPU8.set([...bytes,0],p);const met=call(mod,name,[layout.handle,p,bytes.length],10);assert(met);if(mod===m)l.met=met;else assert.deepEqual(met,l.met);}finally{mod._free(p);}
    }
    const t=targetFor({scale,backdrop:0}),u={...t,pixels:t.pixels.slice()},[red,green,blue,alpha]=t.color,col={red,green,blue,alpha};
    l.draw(t,t.x,t.y,col);r.draw(u,u.x,u.y,col);c.draw[1]++;if(!Buffer.compare(t.pixels,u.pixels))c.draw[0]++;else errors.push({bytes,scale,draw:true});
    // GLib replaces each bad byte with FF. Valid multibyte sequences
    // remain intact; query character boundaries, not interior UTF-8 bytes.
    const offsets=[];for(let i=0;i<bytes.length&&bytes[i];){offsets.push(i);const v=bytes[i];let n=v>=0xc2&&v<=0xdf?2:v>=0xe0&&v<=0xef?3:v>=0xf0&&v<=0xf4?4:1;try{new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(bytes.slice(i,i+n)));if(i+n>bytes.length)n=1;}catch{n=1;}i+=n;}
    offsets.push(bytes.includes(0)?bytes.indexOf(0):bytes.length);
    const cmp=(kind,params,expected,actual)=>{c[kind][1]++;if(JSON.stringify(expected)===JSON.stringify(actual))c[kind][0]++;else errors.push({kind,bytes,scale,params,expected,actual});};
    for(const [i,index] of offsets.entries()){
     cmp('index',[index],call(m,'vgtk_test_index_to_pos',[l.handle,index],4),call(tm,'vgtk_text_index_to_pos',[r.handle,index],4));
     for(const strong of [0,1])for(const dir of [-1,1])for(let trailing=0;trailing<offsets.length-i;trailing++){
      const p=[strong,index,trailing,dir],want=call(m,'vgtk_test_move',[l.handle,...p],2,true);
      if(want[0]!==-123456)cmp('move',p,want,call(tm,'vgtk_text_move_cursor',[r.handle,...p],2));
     }
    }
    const [,,,,lx,ly,w,h]=l.met;
    const xs=new Set([-1024,0,w,w+1024]);for(let x=0;x<=w;x+=1024/scale)xs.add(x);
    for(const index of offsets){const [x,,width]=call(m,'vgtk_test_index_to_pos',[l.handle,index],4);for(const q of [x,x+width,Math.trunc(x+width/2)])for(const dx of [-1,0,1])xs.add(q+dx);}
    for(const x of xs)for(const y of [ly-1,ly,ly+Math.trunc(h/2),ly+h-1,ly+h]){
     cmp('xy',[x,y],call(m,'vgtk_test_xy_to_index',[l.handle,x,y],3),call(tm,'vgtk_text_xy_to_index',[r.handle,x,y],3));
    }
   }finally{l.dispose();r.dispose();}
  }
 }
}finally{a.dispose();b.dispose();m.PThread?.terminateAllThreads();}
console.log(JSON.stringify({counts,errors:errors.length}));for(const e of errors.slice(0,20))console.log(JSON.stringify(e));
if(process.env.CURSOR_ERRORS)writeFileSync(process.env.CURSOR_ERRORS,JSON.stringify(errors));
assert.equal(errors.length,0);

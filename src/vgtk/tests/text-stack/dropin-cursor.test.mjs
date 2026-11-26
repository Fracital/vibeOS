// Direct native cursor oracle, not the shipped adapter's empty-only fallback.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {fixture,configPath,sha} from './dropin-fixture.mjs';
const [compiled,root,oraclePath,inputFile]=process.argv.slice(2);
const {makeRasterizer,PangoTextRasterizer,fonts,configs}=await fixture(compiled,root);
const m=await (await import(pathToFileURL(resolve(oraclePath)).href)).default();
assert(m._vgtk_text_cursor,'private native cursor oracle required');
console.log('cursor WASM SHA-256',sha(readFileSync(oraclePath.replace(/\.mjs$/,'.wasm'))));
Object.assign(m.ENV,{HOME:'/home/user',LANG:'en_US.UTF-8',XDG_DATA_DIRS:'/usr/local/share:/usr/share',XDG_CACHE_HOME:'/tmp/vgtk-ts-cursor'});
const encoder=new TextEncoder();
for(const {file,bytes} of [...fonts,...configs.map(c=>({...c,bytes:encoder.encode(c.xml)}))]){
 m.FS.mkdirTree(dirname(file));m.FS.writeFile(file,bytes);
}
const native=new PangoTextRasterizer(m,configPath),ts=makeRasterizer(),errors=[];
let total=0,exact=0;
const input=JSON.parse(readFileSync(inputFile));
const actual=input.rows.filter(x=>x.app==='mousepad'||x.app==='terminal'&&x.font.description==='Monospace 12');
const font={description:'Sans 10',language:'C',direction:0,dpi:96,antialias:0,hintStyle:0,hintMetrics:2,subpixelOrder:0};
const directed=[];
for(const value of ['','office ffi','e\u0301cole','abc \u05e9\u05dc\u05d5\u05dd xyz','\u05e9\u05dc\u05d5\u05dd abc','abc\nxyz','abc\n\nxyz','\u0633\u0644\u0627\u0645','\u05d0a\u05d1','one two three four five','a\tb']){
 for(const layout of [{width:-1},{width:50,wrap:2},{width:180,alignment:1}]){
  directed.push({value,font,layout});
 }
}
directed.push({value:'<b>abc</b> <span size="small">xyz</span>',plain:'abc xyz',font,layout:{markup:true}});
directed.push({value:'alpha beta gamma delta',font,layout:{width:50,ellipsize:3,singleParagraph:true}});
try{
 for(const input of [...actual,...directed]){
  const a=native.createLayout(input.font),b=ts.createLayout(input.font);
  try{
   a.measure(input.value,input.layout);b.measureUnits(input.value,input.layout);
   const value=input.plain??input.value;let index=0;
   for(const c of [...value,'']){
    const want=a.cursorPosition(index),got=b.cursorPosition(index);total++;
    if(JSON.stringify(want)===JSON.stringify(got))exact++;
    else errors.push({value:input.value,font:input.font.description,layout:input.layout,index,want,got});
    index+=encoder.encode(c).length;
   }
   assert.equal(b.cursorPosition(index+1),undefined);
  }finally{a.dispose();b.dispose();}
 }
}finally{native.dispose();ts.dispose();m.PThread?.terminateAllThreads();}
console.log({layouts:actual.length+directed.length,total,exact,errors:errors.length});
for(const e of errors.slice(0,30))console.log(JSON.stringify(e));
if(process.env.CURSOR_ERRORS)writeFileSync(process.env.CURSOR_ERRORS,JSON.stringify(errors));
assert.equal(total,exact);

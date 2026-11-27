// Offline byte-for-byte comparison with the pinned native Pango/Cairo
// module, including existing destination pixels and padded strides.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {fixture,configPath,metrics,sha} from './dropin-fixture.mjs';
import {defaults,targetFor} from './corpus.mjs';
const [compiled,root,oraclePath,group='decorations']=process.argv.slice(2);
const {makeModule,makeRasterizer,PangoTextRasterizer,fonts,configs}=await fixture(compiled,root);
const m=await (await import(pathToFileURL(resolve(oraclePath)).href)).default();
console.log('oracle SHA-256',sha(readFileSync(oraclePath.replace(/\.mjs$/,'.wasm'))));
Object.assign(m.ENV,{HOME:'/home/user',LANG:'en_US.UTF-8',XDG_DATA_DIRS:'/usr/local/share:/usr/share',XDG_CACHE_HOME:'/tmp/vgtk-extended-draw'});
const encoder=new TextEncoder();
for(const {file,bytes} of [...fonts,...configs.map(c=>({...c,bytes:encoder.encode(c.xml)}))]){
 m.FS.mkdirTree(dirname(file));m.FS.writeFile(file,bytes);
}
let rejected=0;
const tm=makeModule(),native=new PangoTextRasterizer(m,configPath),ts=new PangoTextRasterizer(tm,configPath),cases=[],errors=[],counts={1:{total:0,exact:0},2:{total:0,exact:0}};
const add=(value,layout={},font={})=>cases.push({value,layout:{markup:true,...layout},font:{...defaults,...font}});
if(group==='decorations'){
 for(const kind of ['single','double','low','error','single-line','double-line','error-line']){
  add('<span underline="'+kind+'">a gyp fj</span>');
  add('<span underline="'+kind+'" underline_color="#bf0033">a <b>bold</b> <big>large</big> <span rise="2048">rise</span></span> normal');
 }
 for(const kind of ['strikethrough="true"','overline="single"','background="#4356ef"','background="#aa0033" background_alpha="40%"']){
  add('<span '+kind+'>agyp <b>bold</b> <big>large</big> <span rise="2048">rise</span></span> normal');
  add('<span '+kind+'>white space   </span>');
 }
 add('<span overline="single" overline_color="#003300" strikethrough="true" strikethrough_color="#00bb33" underline="double" underline_color="#3333aa" background="#ffaa77">Test <b>all</b> styles</span>');
 add('<u>one <span underline_color="#ff0000">two</span> three <span alpha="60%">four</span></u>');
 add('<s>one <span strikethrough_color="#ff0000">two</span> three <span alpha="60%">four</span></s>');
 add('<span overline="single">one <span overline_color="#ff0000">two</span> three <span alpha="60%">four</span></span>');
 add('<span background="#f03377">left <big>large</big> \u05e9\u05dc\u05d5\u05dd <small>small</small> text</span>',{width:105});
 add('<span underline="single" strikethrough="true" overline="single">wrap word lines with longish words</span>',{width:80});
 add('<span underline="error">short</span>',{width:22,ellipsize:3});
 for(const description of ['DejaVu Sans 8','DejaVu Serif 14','DejaVu Sans Mono 10']){
  for(const hintMetrics of [1,2]){
   add('<span underline="double-line" strikethrough="true" overline="single" background="#334455">A <i>jyp</i> <big>big</big> <small>small</small></span>',{}, {description,hintMetrics});
   add('<span underline="error" underline_color="#ff3366">A <i>jyp</i> <big>big</big></span>',{}, {description,hintMetrics});
  }
 }
}
if(group==='unknown'){
 for(const description of ['DejaVu Sans 10','DejaVu Sans Bold 10','DejaVu Sans Mono 10','DejaVu Sans Mono Bold 10','DejaVu Serif 10']){
  for(const value of ['\u754c\u4e16 \u{1f642} \u{10ffff}','\u0915\u093f\u0930\u0923','A\u754cB','\u{1f642} test \u{10ffff}']){
   add(value,{markup:false},{description});
  }
 }
 for(const description of ['DejaVu Sans 8','DejaVu Sans 14','DejaVu Sans Bold 18','DejaVu Sans Mono 24']){
  for(const hintMetrics of [1,2]){
   add('\u754c\u{1f642}',{markup:false},{description,hintMetrics});
  }
 }
 add('<span background="#336699" underline="double" foreground="#cceeff">A\u754cB</span>');
}

if(group==='colors'){
 for(const c of ['red','Light Sky Blue','DARKSLATEGRAY','gray42','rebeccapurple','aqua','green','maroon','purple','navy','#abc','#abc8','#123456','#12345678','#123456789','#123456789abcdef0','#f000','#ff000000']){
  add('<span foreground="'+c+'">AV office</span>');
 }
 for(const alpha of ['1','32768','65535','1%','10%','33%','50%','99%','100%']){
  add('<span alpha="'+alpha+'">AV office</span>');
  add('<span foreground="orange" alpha="'+alpha+'">AV office</span>');
 }
 add('<span alpha="50%" foreground="#aabbcc80">one <span foreground="red">two</span> <span foreground="#112233ff">three</span></span>');
 add('<span foreground="#ff000080" alpha="100%">a</span> <span alpha="20%" foreground="#ff000080">b</span>');
 for(const attrs of ['foreground="not-a-color"','foreground="#12"','underline_color="#1234"','alpha="0"','alpha="101%"','alpha="1.5%"','foreground_alpha="50%"'])add('<span '+attrs+'>invalid</span>');
 add('<span foreground="DarkSlateGray" underline="double" underline_color="gold" background="#ffcc3380">a <span background_alpha="33%" fgalpha="50%">bold</span></span>');
}

if(group==='ellipsize'){
 for(const ellipsize of [1,2,3]){
  for(const width of [0,18,51.5,90,180]){
   add('office ffi long file-name.txt',{markup:false,width,ellipsize,singleParagraph:true});
   add('short\nword character wrapping with a long word',{markup:false,width,ellipsize,height:34});
  }
  for(const height of [-3,-2,0,16,17,33,34,51,80]){
   add('one two three four five six seven eight nine',{markup:false,width:65,height,ellipsize});
  }
  add('<b>long bold</b> <i>italic file-name</i> <small>suffix</small>',{width:79,ellipsize});
  add('abc שלום xyz office ffi',{markup:false,width:75,ellipsize});
  add('שלום abc xyz office ffi',{markup:false,width:75,ellipsize});
  add('e\u0301cole office ffi long name',{markup:false,width:45,ellipsize});
  add('first\nsecond long line\nthird',{markup:false,width:65,ellipsize});
  add('first\nsecond long line\nthird',{markup:false,width:65,ellipsize,singleParagraph:true});
 }
}

if(group==='wrap'){
 for(const wrap of [0,1,2]){
  for(const width of [35,70,105]){
   for(const value of ['one two three four five','extraordinary file-name.txt','alpha/beta gamma-delta','e\u0301cole office ffi','a  b   c d','a\u00a0b c d','one (two) three, four','abc שלום xyz']){
    add(value,{markup:false,width,wrap});
   }
  }
  for(const indent of [-14,14])for(const spacing of [0,4.5]){
   add('one two three four five\nsecond paragraph',{markup:false,width:85,wrap,indent,spacing});
  }
  add('one two three four five',{markup:false,width:75,wrap,indent:12,spacing:3,ellipsize:3,height:34});
 }
}

if(group==='alignment'){
 for(const direction of [0,1])for(const autoDir of [true,false])for(const alignment of [0,1,2]){
  for(const value of ['one two three','שלום abc','one two\nthree','שלום\n123\nabc']){
   add(value,{markup:false,width:110,alignment,autoDir},{direction});
  }
 }
 for(const justifyLastLine of [false,true])for(const width of [72,92.5,120]){
  for(const value of ['one two three four five','aa bbb c dddd','abcdef','office ffi','one two\nthree four','a b c d','שלום abc xyz']){
   add(value,{markup:false,width,justify:true,justifyLastLine});
  }
 }
 for(const alignment of [0,1,2])add('one two\nthree',{markup:false,alignment});
}

if(group==='tabs'){
 for(const alignment of [0,1,2,3]){
  const tabs=[{position:64,alignment},{position:120,alignment},{position:180,alignment,decimal:44}];
  for(const value of ['a\tb','a\t12.34\txyz','abc\tlong text\t12,5','a\tb\tc\td\te','a\t','a\t12.3']){
   add(value,{markup:false,tabs,width:300});
  }
 }
 for(const letterSpacing of [-1024,512,1024,2048,1537]){
  for(const value of ['AV office ffi','e\u0301cole','a b c','שלום','abc <b>bold</b> end','a\tb']){
   add('<span letter_spacing="'+letterSpacing+'">'+value+'</span>');
  }
 }
 add('abc <span letter_spacing="2048">xyz</span> def');
 add('<span letter_spacing="1024">one two three four five</span>',{width:90});
 add('a\tb\tc',{markup:false,tabs:[{position:65},{position:115}],indent:12,width:220});
}

if(group==='ignorables'){
 for(const cp of [0xad,0x34f,0x200b,0x200c,0x200d,0x200e,0x200f,0x2060,0x2061,0x2062,0x2063,0xfeff,0xfe0f,0x2064]){
  add('<span show="ignorables">a'+String.fromCodePoint(cp)+'b</span>');
  add('a'+String.fromCodePoint(cp)+'b',{markup:false});
 }
 for(const value of ['a b','a\u00a0b','a\tb','a\t12.5','a\u2002b']){
  add('<span show="spaces">'+value+'</span>');
 }
 add('<span show="line-breaks">a\u2028b</span>');
 add('<span show="spaces|ignorables">a b\u200bc</span>');
 add('<span show="line-breaks">a\u2028b</span>',{singleParagraph:true});
 for(const bytes of [[255],[192,175],[226,130],[97,255,98],[97,0,98],[237,160,128],[240,159,153,130],[97,0xf4,0x90,0x80,0x80,98],[0xc3,0xa9,0x80],[0xef,0xbf,0xbd],[]]){
  cases.push({value:'',bytes,layout:{markup:false},font:{...defaults}});
 }
}

try{
 for(const [id,input] of cases.entries()){
  const a=native.createLayout(input.font),b=ts.createLayout(input.font);
  try{
   let want,got,ae,be;
   const measure=(module,layout)=>{
    const opts=input.layout;
    if(input.bytes){
     layout.measureUnits('',opts);
     const ptr=module._malloc(input.bytes.length+1),out=module._malloc(40);
     try{
      module.HEAPU8.set([...input.bytes,0],ptr);
      assert(module.ccall(module===m?'vgtk_test_raw_bytes':'vgtk_text_layout_bytes','number',Array(4).fill('number'),[layout.handle,ptr,input.bytes.length,out]));
      return Array.from(module.HEAP32.subarray(out/4,out/4+10));
     }finally{module._free(ptr);module._free(out);}
    }
    if(group==='wrap'||group==='alignment'||group==='tabs'){
     const tabs=opts.tabs??[],address=tabs.length?module._malloc(tabs.length*12):0;
     try{
      for(const [i,t] of tabs.entries())module.HEAP32.set([Math.round(t.position*1024),t.alignment??0,t.decimal??0],address/4+i*3);
      assert(module.ccall('vgtk_text_set_layout_options','number',Array(8).fill('number'),[layout.handle,Math.round((opts.indent??0)*1024),Math.round((opts.spacing??0)*1024),Number(!!opts.justify),Number(!!opts.justifyLastLine),Number(opts.autoDir!==false),address,tabs.length]));
     }finally{if(address)module._free(address);}
    }
    if((opts.height??-1)>=-1)return metrics(layout.measureUnits(input.value,opts));
    // Existing wrapper intentionally rejects negative sizes below -1;
    // exercise the native signed raw ABI for the per-paragraph line limit.
    layout.measureUnits(input.value,{...opts,height:-1});
    const out=module._malloc(40);
    try{
     assert(module.ccall('vgtk_text_layout_units','number',['number','string',...Array(8).fill('number')],[layout.handle,input.value,Number(!!opts.markup),Math.round(opts.width*1024),opts.height,opts.wrap??2,opts.ellipsize??0,Number(!!opts.singleParagraph),opts.alignment??0,out]));
     return Array.from(module.HEAP32.subarray(out/4,out/4+10));
    }finally{module._free(out);}
   };
   try{want=measure(m,a);}catch(e){ae=e;}
   try{got=measure(tm,b);}catch(e){be=e;}
   if(ae||be){
    if(ae&&be&&group==='colors'){rejected++;console.log('Both rejected',id,input.value);continue;}
    errors.push({id,input,nativeError:String(ae),tsError:String(be)});continue;
   }
   if(process.env.HEX_PROBE&&group==='unknown'&&[20,22,24,26].includes(id)){
    console.log('CASE',id,input.font.description);
    m.ccall('vgtk_test_hexbox',null,['number'],[a.handle]);
    const {FcFontSet}=await import(pathToFileURL(resolve(compiled,'ts/fontconfig/fontSet.js')));
    const {PangoFontMap}=await import(pathToFileURL(resolve(compiled,'ts/pango/font.js')));
    const {PangoLayout,hexbox}=await import(pathToFileURL(resolve(compiled,'ts/pango/layout.js')));
    const l=new PangoLayout(new PangoFontMap(new FcFontSet(fonts,configs)),input.font);
    l.measureUnits(input.value,input.layout);
    for(const r of l.lines[0].runs){const h=hexbox(l.map,r.font);console.log('TS',JSON.stringify({offset:r.start,size:r.font.pixelSize,mini:h.font.pixelSize,pad:h.pad,digitWidth:h.digitWidth,digitHeight:h.digitHeight,height:h.height,descent:h.descent}));}
   }
   if(JSON.stringify(want)!==JSON.stringify(got))errors.push({id,geometry:true,want,got,input});
   for(const scale of [1,2])for(const backdrop of [0,1,2]){
    const t=targetFor({scale,backdrop}),u={...t,pixels:t.pixels.slice()},[red,green,blue,alpha]=t.color,c={red,green,blue,alpha};
    a.draw(t,t.x,t.y,c);b.draw(u,u.x,u.y,c);counts[scale].total++;
    if(Buffer.compare(t.pixels,u.pixels)===0)counts[scale].exact++;
    else{
     let diff=0,first=null,box=[t.width,t.height,0,0];
     for(let y=0;y<t.height;y++)for(let x=0;x<t.width;x++){
      const at=y*t.stride+x*4;
      if(t.pixels.subarray(at,at+4).some((v,i)=>v!==u.pixels[at+i])){
       if(!first)first={x,y,native:[...t.pixels.subarray(at,at+4)],ts:[...u.pixels.subarray(at,at+4)]};
       diff++;box=[Math.min(box[0],x),Math.min(box[1],y),Math.max(box[2],x),Math.max(box[3],y)];
      }
     }
     errors.push({id,scale,backdrop,diff,box,first,input});
    }
   }
  }finally{a.dispose();b.dispose();}
 }
}finally{native.dispose();ts.dispose();m.PThread?.terminateAllThreads();}
console.log({group,cases:cases.length,counts,rejected,errors:errors.length});
for(const error of errors.slice(0,25))console.log(JSON.stringify(error));
if(process.env.DRAW_ERRORS)writeFileSync(process.env.DRAW_ERRORS,JSON.stringify(errors));
assert(cases.length>0);assert.equal(errors.length,0);

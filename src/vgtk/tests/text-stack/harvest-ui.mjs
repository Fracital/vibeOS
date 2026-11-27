// Read-only source and capture inventory. Run with the owner worktrees root.
import {readFileSync,readdirSync,statSync,writeFileSync} from 'node:fs';
import {join,relative} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import ts from 'typescript';
import {defaults} from './corpus.mjs';
const [root,out]=process.argv.slice(2);
const owners=[
 ['taskmanager','port-taskmanager','taskmanager',['taskmanager-pixels-58cdc75-frozen','taskmanager-pixels-stack-0754-fixture','taskmanager-pixels-identify-row']],
 ['thunar','port-thunar','thunar',['thunar-details/results']],
 ['notifyd','port-notifyd','notifyd',['notifyd-71798c04-settings','notifyd-a8e483fe-owner-c1']],
 ['panel','port-panel','panel',['panel-icon-trace','panel-context/results','panel-a8e']],
 ['xfdesktop','port-xfdesktop','xfdesktop',['matrix-65211da6','matrix-gicon']],
 ['appfinder','port-appfinder-parity','appfinder',['placement']],
 ['session','port-session','session',['session-evidence/merge-a8e483fe','session-browser/alloc-probe']],
 ['mousepad','port-mousepad','mousepad',['caret-captures','identity-captures']],
 ['gtk-client','port-gtk-client','gtk-client',['gtk-client-reference','gtk-client-argv-reference.json','gtk-client-reference-probe.json']],
];
const sha=b=>createHash('sha256').update(b).digest('hex');
const cases=new Map(),inventory=[];
const layouts={markup:false,width:-1,height:-1,wrap:2,ellipsize:0,singleParagraph:false,alignment:0};
const textKeys=/^(label|title|text|tooltip|tooltip-text|placeholder-text|message|detail|summary|caption|displayName|displayLabel|nameLabel)$/;
const ell={none:0,start:1,middle:2,end:3};
const textTags=/<\/?(?:markup|span|b|big|i|s|small|sub|sup|tt|u)(?:[\s/>])/;
function add(app,value,font,layout,origin){
 if(typeof value!=='string'||value.length>2048||value.includes('\0'))return;
 const input={value,font:{...defaults,description:'Sans 10',...font},layout:{...layouts,...layout}};
 const key=JSON.stringify([app,input]);
 let row=cases.get(key);if(!row){row={app,...input,origins:[]};cases.set(key,row);}
 if(row.origins.length<8&&!row.origins.includes(origin))row.origins.push(origin);
}
function props(n){
 if(!n||!ts.isObjectLiteralExpression(n))return {};
 return Object.fromEntries(n.properties.filter(ts.isPropertyAssignment).map(p=>[p.name.text,p.initializer]));
}
function literal(n){return n&&(ts.isStringLiteralLike(n)||ts.isNoSubstitutionTemplateLiteral(n))?n.text:undefined;}
function num(n){return n&&ts.isNumericLiteral(n)?Number(n.text):undefined;}
function opts(o){
 const markup=o['use-markup']?.kind===ts.SyntaxKind.TrueKeyword;
 const mode=ell[literal(o.ellipsize)]??0,wrap=o.wrap?.kind===ts.SyntaxKind.TrueKeyword;
 const width=num(o['wrap-width']??o.wrapWidth);
 return {markup,ellipsize:mode,singleParagraph:!wrap, ...(width===undefined?{}:{width}),alignment:({center:1,right:2})[literal(o.justify??o.alignment)]??0};
}
function candidate(s){return s!==undefined&&s.length>0&&s.length<=512&&!/^\s*$/.test(s)&&!/^data:|^https?:|^file:|^\/|^\.|^#[0-9a-f]+$/i.test(s);}
function *walk(dir,depth=0){
 if(depth>4)return;
 try{const st=statSync(dir);if(st.isFile()){if(/\.json$/.test(dir)&&st.size<2000000)yield dir;return;}}catch{return;}
 for(const e of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
  if(e.isSymbolicLink())continue;
  if(e.isDirectory()){if(!/^(?:dist|public|node_modules|compiled|runtime|stage|src|wasm|rootfs)$/.test(e.name))yield*walk(join(dir,e.name),depth+1);}
  else if(e.isFile()&&e.name.endsWith('.json'))yield*walk(join(dir,e.name),depth+1);
 }
}
for(const [app,owner,folder,captureRoots] of owners){
 const base=join(root,owner),prefix='src/xfce/'+folder+'/',commit=execFileSync('git',['-C',base,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
 const record={app,owner,commit,files:[],captureFiles:[],dynamicSites:[],fonts:[],constraints:[]};inventory.push(record);
 const fonts=new Set(['Sans 10']),constraints=new Set(),files=execFileSync('git',['-C',base,'ls-files',prefix],{encoding:'utf8'}).trim().split('\n').filter(f=>/\.tsx?$/.test(f)&&!f.includes('/tests/')&&!f.includes('unicode-tables'));
 for(const file of files){
  const bytes=readFileSync(join(base,file));const source=ts.createSourceFile(file,bytes.toString(),ts.ScriptTarget.Latest,true);record.files.push([file,sha(bytes)]);
  const origin=n=>file+':'+(source.getLineAndCharacterOfPosition(n.getStart(source)).line+1);
  function visit(n){
   if(ts.isPropertyAssignment(n)){
    const k=n.name.text,s=literal(n.initializer);
    if(textKeys.test(k??'')){
     if(candidate(s)){const o=props(n.parent),layout=opts(o);layout.markup ||= textTags.test(s);layout.singleParagraph &&= !s.includes('\n');add(app,s,{description:literal(o['font-description'])??'Sans 10'},layout,origin(n));}
     else if(s===undefined)record.dynamicSites.push(origin(n)+':'+k);
    }
    if(/^(?:font|fontDescription|font-description|dateFont|timeFont|defaultFont|fontName)$/.test(k??'')&&s&&/\d(?:px)?$/.test(s))fonts.add(s);
    if(/^(?:ellipsize|wrapWidth|wrap-width|widthChars|width-chars|max-width-chars|wrap|alignment|justify)$/.test(k??''))constraints.add(k+':'+n.initializer.getText(source));
   }
   if(ts.isCallExpression(n)||ts.isNewExpression(n)){
    const name=n.expression.getText(source).split('.').at(-1),args=n.arguments??[];
    const slots=/^(label|markup|placeholderLabel|setText|setMarkup|addButton|setTitle|setLabel|setTooltipText|setPlaceholderText|GtkLabel|GtkButton|GtkMenuItem|GtkCheckButton|GtkRadioButton|GtkTreeViewColumn)$/.test(name)?[0]:/^(attach|check|decorateButton|entry|appendPage|addTitled|append|insertWithLabel)$/.test(name)?[1,2]:[];
    for(const i of slots){const s=literal(args[i]);if(candidate(s)){
     const l=opts(props(args[i+1]));l.markup ||= name==='markup'||name==='placeholderLabel'||name==='setMarkup'||textTags.test(s);l.singleParagraph &&= !s.includes('\n');add(app,s,{},l,origin(n));
    }}
   }
   // Static labels in model arrays, menu descriptors and worker strings.
   if(ts.isStringLiteralLike(n)){
    const s=n.text;
    if(candidate(s)&&(/^[A-Z_][A-Za-z0-9_ .,'!?():%+&/\-]{1,}$/.test(s)||textTags.test(s))&&!/^[A-Z_]{3,}$/.test(s)&&!/^Gtk[A-Z]/.test(s)){
     add(app,s,{}, {markup:textTags.test(s),singleParagraph:!s.includes('\n')},origin(n));
    }
    if(/^(?:Sans|Serif|Monospace|DejaVu Sans(?: Mono)?|DejaVu Serif|Cantarell)(?: [A-Za-z-]+)* \d+(?:\.\d+)?(?:px)?$/.test(s))fonts.add(s);
   }
   ts.forEachChild(n,visit);
  }
  visit(source);
 }
 // Selected capture metadata, not complete Pango invocation traces.
 for(const cap of captureRoots)for(const file of walk(join(base,'.parity',cap))){
  let bytes,data;try{bytes=readFileSync(file);data=JSON.parse(bytes);}catch{continue;}
  let count=0;
  function visit(x,path){
   if(Array.isArray(x)){for(let i=0;i<x.length;i++)visit(x[i],path+'.'+i);return;}
   if(!x||typeof x!=='object')return;
   const source=relative(base,file)+':'+path;
   for(const [k,v] of Object.entries(x)){
    if(textKeys.test(k)&&typeof v==='string'&&candidate(v)&&!/<(?:div|img|button)\b/.test(v)){
     const f=typeof x.font==='string'&&/\d(?:px)?$/.test(x.font)&&!/^\d/.test(x.font)?x.font:'Sans 10';fonts.add(f);
     const layout={markup:textTags.test(v),singleParagraph:!v.includes('\n')};add(app,v,{description:f},layout,source+'.'+k);count++;
     // Rect widths are observed widget allocations, not measured Pango widths.
     const w=Array.isArray(x.rect)?x.rect[2]:x.rect?.width??x.rect?.w??x.width??x.w;
     if(Number.isFinite(w)&&w>0&&w<=1280&&k==='text')add(app,v,{description:f},{...layout,width:w,ellipsize:3},source+'.'+k+' [widget width probe]');
    }
    if(k==='font'&&typeof v?.stdout==='string'&&/\d\s*$/.test(v.stdout))fonts.add(v.stdout.trim());
    if(k==='argv'&&Array.isArray(v)){const i=v.indexOf('--font');if(i>=0&&typeof v[i+1]==='string')fonts.add(v[i+1]);}
    visit(v,path+'.'+k);
   }
  }
  visit(data,'$');if(count)record.captureFiles.push([relative(base,file),sha(bytes),count]);
 }
 record.fonts=[...fonts].sort();record.constraints=[...constraints].sort();record.dynamicSites=[...new Set(record.dynamicSites)].sort();
 // Probe static values under the owner-observed fonts and constraints without
 // representing synthetic combinations as observed calls.
 const rows=[...cases.values()].filter(r=>r.app===app);
 for(const row of rows){
  if(row.layout.width!==-1)continue;
  if(row.layout.ellipsize||row.layout.markup){
   for(const width of [32,90,120,240])add(app,row.value,row.font,{...row.layout,width},row.origins[0]+' [constraint probe]');
  }
  if(row.font.description==='Sans 10')for(const description of record.fonts.filter(f=>f!=='Sans 10'))add(app,row.value,{description},row.layout,row.origins[0]+' [font probe]');
 }
}
const rows=[...cases.values()].map((r,id)=>({id,...r}));
writeFileSync(out,JSON.stringify({inventory,rows}));
for(const x of inventory)console.log(x.app,'sources',x.files.length,'capture files',x.captureFiles.length,'fonts',x.fonts,'rows',rows.filter(r=>r.app===x.app).length,'dynamic sites',x.dynamicSites.length);

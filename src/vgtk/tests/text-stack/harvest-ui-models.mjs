// Replay concrete model strings from owner captures, including complete
// Appfinder markup produced by the owner functions, not markup fragments.
import {readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import ts from 'typescript';
import {defaults} from './corpus.mjs';
const [root,out]=process.argv.slice(2);
const sha=x=>createHash('sha256').update(x).digest('hex'),inventory=[],rows=new Map();
const read=path=>{const b=readFileSync(join(root,path));inventory.push({path,sha256:sha(b)});return b.toString();};
const json=path=>JSON.parse(read(path));
const add=(app,value,description,layout,origin)=>{
 if(typeof value!=='string'||value.includes('\0'))return;
 const row={app,value,font:{...defaults,description},layout:{markup:false,width:-1,height:-1,wrap:2,ellipsize:0,singleParagraph:!value.includes('\n'),alignment:0,...layout},origins:[origin]};
 const k=JSON.stringify([app,value,row.font,row.layout]);
 if(!rows.has(k))rows.set(k,row);
};
const sans='Sans 10',base='port-appfinder-parity/src/xfce/appfinder/';
const load=async file=>import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(read(file),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'));
const {itemAbstract}=await load(base+'appfinder-row-model.ts'),{itemTooltip}=await load(base+'appfinder-model.ts');
const auditPath='port-appfinder/.parity/menu-audit-baseline.json',audit=json(auditPath);
for(const [i,entry] of audit.entries.entries()){
 if(!entry.visible)continue;
 const origin=auditPath+' $.entries.'+i;
 for(const label of [entry.name,entry.genericName,entry.comment].filter(Boolean))add('appfinder',label,sans,{},origin);
 for(const size of [0,2]){
  const value=itemAbstract({desktop:true,title:entry.name,comment:entry.comment,command:entry.exec},size);
  for(const width of [-1,168,280,390])add('appfinder',value,sans,{markup:true,width,singleParagraph:size===0,ellipsize:0},origin+' itemAbstract(size='+size+') [width probe]');
 }
 const tip=itemTooltip(entry);
 for(const width of [-1,280,450])add('appfinder',tip,sans,{markup:true,width,singleParagraph:false},origin+' itemTooltip [width probe]');
 for(const width of [60,72,80,96,168,160])add('appfinder',entry.name,sans,{width,alignment:1,singleParagraph:false},origin+' icon-item width probe');
 for(const cat of entry.categories)add('appfinder',cat,sans,{},origin+' category');
}
const entries=new Map(audit.entries.map(e=>[e.id,e]));
function menu(node,path){
 if(typeof node==='string'){
  const e=entries.get(node);if(e)for(const app of ['panel','xfdesktop'])add(app,e.name,sans,{},path+' menu desktop entry');
 }else if(node&&typeof node==='object'){
  if(node.name)for(const app of ['panel','xfdesktop'])add(app,node.name,sans,{},path+' menu category');
  for(const [i,item] of (node.items??[]).entries())menu(item,path+'.items.'+i);
 }
}
menu(audit.menu,auditPath+' $.menu');
// Concrete task manager part strings with measured content widths,
// preserving renderer split between task text and runtime suffix.
const taskroot='port-taskmanager/.parity/';
for(const dir of ['taskmanager-pixels-stack-0754-fixture','taskmanager-pixels-211dcf78-status-fixture','taskmanager-pixels-identify-row','taskmanager-pixels-58cdc75-frozen','taskmanager-pixels-35fe7a2f-frozen']){
 for(const file of readdirSync(join(root,taskroot,dir)).filter(s=>/^candidate-(chromium|firefox)-[12]x-main\.json$/.test(s))){
  const p=taskroot+dir+'/'+file,x=json(p),font=x.settings?.font?.stdout?.trim()||sans;
  for(const value of (x.state?.text??'').split('\n').filter(Boolean))add('taskmanager',value,font,{},p+' $.state.text');
  for(const [ci,col] of (x.state?.columnRequests??[]).entries()){
   const origin=p+' $.state.columnRequests.'+ci;
   add('taskmanager',col.title,font,{},origin+'.title');
   for(const [ri,r] of (col.rows??[]).entries())for(const [pi,part] of r.parts.entries()){
    const width=parseFloat(part.contentWidth);
    add('taskmanager',part.text,font,{},origin+'.rows.'+ri+'.parts.'+pi);
    if(Number.isFinite(width)&&width>=0)add('taskmanager',part.text,font,{width,singleParagraph:true,ellipsize:ci===0&&pi===0?3:0,alignment:0},origin+'.rows.'+ri+'.parts.'+pi+'.contentWidth');
   }
  }
 }
}
// Known exact fixture file names, from the readDir returns in the owner test.
const thunar='port-thunar/src/xfce/thunar/tests/details-fixture.html',fixture=read(thunar);
const names=new Set();
for(const m of fixture.matchAll(/return \[([^\]]+)\]/g))for(const n of m[1].matchAll(/'([^']+)'/g))names.add(n[1]);
for(const n of names){
 add('thunar',n,sans,{},thunar+' readDir');
 add('thunar','<b>'+n.replaceAll('&','&amp;').replaceAll('<','&lt;')+'</b>',sans,{markup:true},thunar+' active location button [model probe]');
 for(const width of [48,64,72,112,128])add('thunar',n,sans,{width,alignment:1,singleParagraph:false},thunar+' icon wrap width');
 for(const width of [48,72,128])for(const ellipsize of [1,2,3])add('thunar',n,sans,{width,ellipsize},thunar+' tab/compact width probe');
}
// Frozen guest file names from the rootfs are additional actual model inputs.
const rootfs=process.env.UI_ROOTFS;
if(rootfs){
 const m=JSON.parse(readFileSync(rootfs));inventory.push({path:'frozen rootfs.json',sha256:sha(readFileSync(rootfs))});
 for(const row of [...m.files,...m.dirs]){
  const p=Array.isArray(row)?row[0]:row;
  if(!/^\/home\/user\/[^/]+$/.test(p))continue;
  const n=p.split('/').at(-1);add('thunar',n,sans,{},'frozen rootfs '+p);
  for(const width of [48,64,72,112,128])add('thunar',n,sans,{width,alignment:1,singleParagraph:false},'frozen rootfs '+p+' icon wrap width');
 }
}
for(const file of readdirSync(join(root,'port-panel/.parity/panel-menu-fix')).filter(s=>/^(candidate|reference)-(chromium|firefox)-[12]x-menu\.json$/.test(s))){
 const panelPath='port-panel/.parity/panel-menu-fix/'+file,panel=json(panelPath);
 for(const item of panel.popup??[])for(const text of item.text.split('\n').filter(Boolean))add('panel',text,sans,{},panelPath+' $.popup.text');
}
// The session capture includes actual clock label text in the desktop body.
const sessionPath='port-session/.parity/session-evidence/merge-a8e483fe/chromium-1x-native-logout-thumbs.json',session=json(sessionPath);
function textNodes(o){
 if(!o||typeof o!=='object')return;
 if(typeof o.text==='string'){
  const date=/\d{4}-\d\d-\d\d/.exec(o.text),time=/\d\d:\d\d/.exec(o.text);
  for(const x of [date,time])if(x)add('panel',x[0],'Sans Regular 8',{markup:true},sessionPath+' clock label');
 }
 for(const x of Object.values(o))textNodes(x);
}
textNodes(session);
const logout=read('port-session/src/xfce/session/xfsm-logout-dialog.worker.ts');
for(const m of logout.matchAll(/\['[^']+', '([^']+)'/g))add('session',m[1].replace('_',''),sans,{},'xfsm-logout-dialog.worker.ts action label');
add('session','Log out user','DejaVu Sans Bold 16px',{},'xfsm-logout-dialog worker title + view CSS 1.2em (guest 13.3333px) + frozen guest user');
// Real GtkLabel rendering bypasses Pango for anchors/selectable markup;
// Appfinder alpha is real Pango syntax. Notifyd body span/link sanitation
// and dynamic history values have no full capture, use documented probes.
for(const text of ['<small>Close</small>','<b>Currently only urgent notifications are shown.</b>\nNotification logging is enabled.','<b>Notification</b>','<i>Notification</i>','<u>Notification</u>','<a href="https://example.com">Notification</a>']){
 add('notifyd',text,sans,{markup:true,width:240,ellipsize:3},'notifyd.view.ts/config.view.ts dynamic markup probe; anchor is GTK-only');
}
// Mousepad's actual GtkTextView is monospace and has no wrap; fixture
// input comes from the owner smoke source, not from a screenshot OCR.
const mouse='port-mousepad/wasm/xfce/mousepad-wasm/smoke-mousepad.mjs',mouseSrc=read(mouse);
const ast=ts.createSourceFile(mouse,mouseSrc,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
function visit(n){
 if(ts.isCallExpression(n)){
  const name=n.expression.getText(ast);
  if(/(?:type|insertText|fill|writeFile|writeText|sendText)$/.test(name))for(const arg of n.arguments){
   if(ts.isStringLiteralLike(arg)&&arg.text.length<512&&!arg.text.startsWith('/'))add('mousepad',arg.text,'Monospace 10',{},mouse+':'+(ast.getLineAndCharacterOfPosition(n.getStart(ast)).line+1)+' smoke input candidate');
  }
 }
 ts.forEachChild(n,visit);
}
visit(ast);
add('mousepad','','Monospace 10',{},'owner caret-capture initial empty document');
const gtk='port-gtk-client/src/xfce/gtk-client/gtk-client.view.ts';
read(gtk);
for(const text of ['Upstream GTK 3.24.53 on wasm32','Type here','Click me','Not clicked yet','Uptime 0 s']){
 add('gtk-client',text==='Upstream GTK 3.24.53 on wasm32'?'<b>'+text+'</b>':text,'DejaVu Sans 10',{markup:text==='Upstream GTK 3.24.53 on wasm32',width:336},gtk+' default 360 minus 2*12 border [allocation probe]');
}
read('port-gtk-client/src/xfce/gtk-client/gtk-broadway-demo.ts');
for(const engine of ['chromium','firefox']){
 const path='port-gtk-client/.parity/gtk-client-reference/'+engine+'/manifest.json',m=json(path),font=m.argv[m.argv.indexOf('--font')+1];
 for(const cell of m.cells)for(const capture of cell.captures){
  const origin=path+' '+cell.id+' '+capture.state;
  add('gtk-client','Uptime '+capture.ticks+' s',font,{},origin+' ticks');
  for(const line of capture.lines['1']){
   let match=/^vibeos-gtk: entry "(.*)"$/.exec(line);
   if(match)add('gtk-client',match[1],font,{},origin+' entry');
   match=/^vibeos-gtk: clicked (\d+)$/.exec(line);
   if(match)add('gtk-client','Clicked '+match[1]+' time'+(match[1]==='1'?'':'s'),font,{},origin+' clicked');
  }
 }
}
writeFileSync(out,JSON.stringify({inventory,rows:[...rows.values()].map((r,id)=>({id,...r}))}));
console.log('model cases',rows.size,Object.fromEntries([...new Set([...rows.values()].map(r=>r.app))].map(app=>[app,[...rows.values()].filter(r=>r.app===app).length])));

import {createServer} from 'node:http';
import {readFile,writeFile} from 'node:fs/promises';
import {resolve,join,extname} from 'node:path';
import {launchBrowser,openPage,pause} from '../../../../tooling/cdp-browser.mjs';
const root=resolve('.parity/session-browser/alloc-probe');
const theme='/home/dev/src/vibeos/.parity/xfce-gtk3-build/gtk-src-b28d16586dcb/gtk/theme/Adwaita';
const server=createServer(async(req,res)=>{
 const path=new URL(req.url,'http://localhost').pathname;
 const file=path==='/'?resolve('src/xfce/session/tests/logout-allocation-probe.html'):path.startsWith('/theme/')?join(theme,path.slice(7)):join(root,path);
 try{
 let bytes;
 for(const candidate of [file,file+'.js',join(file,'index.js')]){try{bytes=await readFile(candidate);break;}catch{}}
 if(!bytes)throw Error('missing '+path);
 res.writeHead(200,{'Content-Type':path==='/'?'text/html':path.endsWith('.css')?'text/css':path.endsWith('.ttf')?'font/ttf':path.endsWith('.svg')?'image/svg+xml':path.endsWith('.png')?'image/png':'text/javascript'});res.end(bytes);
 }catch(e){res.writeHead(404);res.end(String(e));}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await launchBrowser(9562,'session-alloc-probe');
try{
 for(const ver of ['old','new'])for(const dpr of [1,2]){
 const p=await openPage(browser.endpoint,{width:1280,height:800});
 try{
 await p.send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:dpr,mobile:false});
 await p.goto('http://127.0.0.1:'+server.address().port+'/?ver='+ver);
 let r;for(let i=0;i<100;i++){r=await p.eval('window.result');if(r)break;await pause(100);}
 if(!r||r.error)throw Error(JSON.stringify(r??{console:p.console,errors:p.errors}));
 await writeFile(join(root,ver+'-'+dpr+'.json'),JSON.stringify(r,null,2));
 console.log(ver,dpr,JSON.stringify({natural:r.before.natural,row:r.before.row,buttons:r.before.buttons,labels:r.before.labels,dialog:r.before.dialog,variants:Object.fromEntries(Object.entries(r.variants).map(([k,v])=>[k,v.natural]))}));
 }finally{await p.close();}
 }
}finally{await browser.close();server.close();}

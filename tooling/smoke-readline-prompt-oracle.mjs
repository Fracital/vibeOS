import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {resolve,join,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {decodePng,pause} from './cdp-browser.mjs';
// Invoke with a fresh XDG_CONFIG_HOME, XDG_CACHE_HOME and HOME, before
// starting dbus-run-session under an isolated Xvfb. Never use the desktop bus.
const dest=resolve(process.argv[2]||'.parity/prompt-parity');
mkdirSync(dest,{recursive:true});
const config=resolve(process.env.XDG_CONFIG_HOME||'');
assert.ok(config.startsWith('/tmp/dsh-prompt-oracle-'));
assert.equal(resolve(process.env.HOME||''),config);
assert.equal(resolve(process.env.XDG_CACHE_HOME||''),join(config,'cache'));
assert.ok(process.env.DBUS_SESSION_BUS_ADDRESS);
assert.ok(process.env.DISPLAY&&!/^:10(?:\.0)?$/.test(process.env.DISPLAY));
const sha=b=>createHash('sha256').update(b).digest('hex');
const reports=[];
const screen=id=>execFileSync('import',['-window',id,'-define','png:color-type=6','png:-'],{maxBuffer:32*1024*1024});
try{
 mkdirSync(join(config,'xfce4/terminal'),{recursive:true});
 const reference=resolve(process.argv[3]||'/home/dev/src/vibeos/.parity/ref-aefc3ef');
 const guestFonts=process.env.VIBEOS_PROMPT_GUEST_FONTS==='1';
 let fontConfig=join(config,'fonts.conf'),fontRoot;
 if(guestFonts){
  const root=join(reference,'native/session'),index=JSON.parse(readFileSync(join(root,'rootfs.json'),'utf8')),data=readFileSync(join(root,'rootfs.data'));
  const allowed=p=>['/etc/fonts/','/usr/share/fonts/','/usr/share/fontconfig/'].some(prefix=>p.startsWith(prefix));
  fontRoot=join(config,'guest-root');
  for(const [path,,start,end] of index.files){
   if(!allowed(path))continue;
   const file=join(fontRoot,path);mkdirSync(dirname(file),{recursive:true});writeFileSync(file,data.subarray(start,end));
  }
  fontConfig=join(fontRoot,'etc/fonts/fonts.conf');
  // Only relocate filesystem directories. All font selection rules and TTF
  // bytes remain those shipped by the frozen native guest.
  const original=readFileSync(fontConfig,'utf8');
  writeFileSync(fontConfig,original.replace('<dir>/usr/share/fonts</dir>','<dir>'+join(fontRoot,'usr/share/fonts')+'</dir>').replace('<dir>/usr/local/share/fonts</dir>','<dir>'+join(fontRoot,'usr/local/share/fonts')+'</dir>').replace('<cachedir>/var/cache/fontconfig</cachedir>','<cachedir>'+join(config,'fontcache')+'</cachedir>').replace('>conf.d</include>','>'+join(fontRoot,'etc/fonts/conf.d')+'</include>').replace('</fontconfig>','<reset-dirs/><dir>'+join(fontRoot,'usr/share/fonts')+'</dir></fontconfig>'));
  const local=join(fontRoot,'etc/fonts/conf.d/51-local.conf');
  writeFileSync(local,readFileSync(local,'utf8').replace('>local.conf</include>','>'+join(fontRoot,'etc/fonts/local.conf')+'</include>'));
 }else writeFileSync(fontConfig,'<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><include>/etc/fonts/fonts.conf</include><dir>'+resolve(reference,'fonts/inconsolata')+'</dir><cachedir>'+config+'/fontcache</cachedir></fontconfig>');

 writeFileSync(join(config,'xfce4/terminal/terminalrc'),'[Configuration]\nFontName=Inconsolata 10.5\nColorForeground=#e7e7e7\nColorBackground=#151515\nColorPalette=#181818;#cd0000;#80c891;#cdcd00;#82b5e5;#cd00cd;#79d1d2;#e5e5e5;#7f7f7f;#ff0000;#00ff00;#ffff00;#5c5cff;#ff00ff;#00ffff;#ffffff\nMiscCursorBlinks=FALSE\nMiscCursorShape=TERMINAL_CURSOR_SHAPE_BLOCK\n');
 const settings=[['color-palette','string','#181818;#cd0000;#80c891;#cdcd00;#82b5e5;#cd00cd;#79d1d2;#e5e5e5;#7f7f7f;#ff0000;#00ff00;#ffff00;#5c5cff;#ff00ff;#00ffff;#ffffff'],['color-bold-is-bright','bool','true'],['color-use-theme','bool','false'],['misc-cursor-blinks','bool','false'],['font-name','string','Inconsolata 10.5']];
 for(const [key,type,value] of settings){
  const args=['-c','xfce4-terminal','-p','/'+key];
  execFileSync('xfconf-query',[...args,'-n','-t',type,'-s',value]);
  assert.equal(execFileSync('xfconf-query',args,{encoding:'utf8'}).trim(),value);
 }
 for(const scale of [1,2]){
  const title='dsh-prompt-oracle-'+scale,home=join(config,'home-'+scale);mkdirSync(home);
  const gridPath=join(config,'grid-'+scale), ready=join(config,'ready-'+scale);
  // The literal user and host preserve the guest's identity without changing
  // the devbox account or hostname. Bash itself expands the working directory.
  const env={...process.env,HOME:home,XDG_CONFIG_HOME:config,XDG_DATA_HOME:join(config,'data'),FONTCONFIG_FILE:fontConfig,FONTCONFIG_PATH:dirname(fontConfig),GDK_SCALE:String(scale),GDK_DPI_SCALE:'1',LC_ALL:'C.UTF-8',HISTFILE:'/dev/null',INPUTRC:'/dev/null',TERM:'xterm-256color',
   PS1:'\u2b22 \\[\\e[1;32m\\]user@vibeos\\[\\e[0m\\]:\\[\\e[1;34m\\]\\w\\[\\e[0m\\]$ ',
   PROMPT_COMMAND:'printf ready > '+ready+'; unset PROMPT_COMMAND'};
  const p=spawn('xfce4-terminal',['--disable-server','--hide-menubar','--hide-toolbar','--hide-borders','--hide-scrollbar','--geometry=99x39','--font=Inconsolata 10.5','--color-text=#e7e7e7','--color-bg=#151515','--title='+title,'--execute','/bin/sh','-c','cd "$HOME"; stty size > "$1"; tty > "$1.tty"; exec /bin/bash --noprofile --norc -i','sh',gridPath],{env,stdio:'ignore'});
  try{
   let id;for(let i=0;i<100&&!id;i++){try{id=execFileSync('xdotool',['search','--onlyvisible','--name',title],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim().split('\n')[0];}catch{}if(!id)await pause(100);}
   assert.ok(id,'native terminal');execFileSync('xdotool',['windowfocus','--sync',id]);await pause(500);
   const tty=readFileSync(gridPath+'.tty','utf8').trim();assert.match(tty,/^\/dev\/pts\/\d+$/);
   const liveGrid=()=>execFileSync('stty',['-F',tty,'size'],{encoding:'utf8'}).trim();
   if(!guestFonts&&liveGrid()!=='39 99'){execFileSync('xdotool',['windowsize',id,String(794*scale),String(665*scale)]);await pause(500);}
   assert.equal(liveGrid(),'39 99');
   assert.equal(readFileSync(ready,'utf8'),'ready');
   execFileSync('xdotool',['type','--clearmodifiers','--delay','30','echo TOP_BASELINE']);execFileSync('xdotool',['key','--clearmodifiers','Return']);await pause(300);
   let prev, png, now, settleStart=Date.now(), settled=false;
   while(Date.now()-settleStart<5000){
    png=screen(id);now=decodePng(png);if(prev&&prev.width===now.width&&prev.height===now.height&&prev.data.equals(now.data)){settled=true;break;}prev=now;await pause(160);
   }
   assert.ok(settled,'two identical focused frames');
   assert.equal(execFileSync('xdotool',['getwindowfocus'],{encoding:'utf8'}).trim(),id);
   let green=0;for(let i=0;i<now.width*55*scale*4;i+=4){if(now.data.readUInt32BE(i)===0x00ff00ff)green++;}
   assert.ok(green>0,'configured bright green is present in the actual prompt');
   writeFileSync(join(dest,'native-'+scale+'.png'),png);writeFileSync(join(dest,'native-'+scale+'.rgba'),now.data);
   const [family,fontFile]=execFileSync('fc-match',['-f','%{family}\t%{file}','Inconsolata:style=Regular'],{env,encoding:'utf8'}).split('\t');
   if(guestFonts){assert.ok(fontFile.startsWith(fontRoot+'/'));const files=execFileSync('fc-list',['-f','%{file}\n'],{env,encoding:'utf8'}).trim().split('\n');assert.ok(files.every(f=>f.startsWith(fontRoot+'/')),'all selected fonts must come from frozen rootfs');}
   reports.push({scale,grid:liveGrid(),width:now.width,height:now.height,sha256:sha(now.data),focus:execFileSync('xdotool',['getwindowfocus'],{encoding:'utf8'}).trim()===id,settleMs:Date.now()-settleStart,font:family,fontFile,fontSha256:sha(readFileSync(fontFile)),guestFonts});console.log(JSON.stringify(reports.at(-1)));
  }finally{if(p.exitCode===null){p.kill('SIGTERM');await new Promise(r=>p.once('exit',r));}}
 }
}finally{writeFileSync(join(dest,'native-oracle.json'),JSON.stringify(reports,null,2));}

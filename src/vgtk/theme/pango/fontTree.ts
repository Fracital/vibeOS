// Staging target for the unchanged mirrorGuestFontTree helper. Only the
// supplied guest tree is visible; no host filesystem/font discovery.
// The parser implements the active include/dir subset used by Fontconfig
// in the guest. FcFontSet remains the font-matching implementation.
import type {FontSource,ConfigSource} from '../fontconfig/fontSet.js';
import type {TsTextFontSources} from '../textRasterizerTs.js';
import {SfntReader} from '../freetype/ttload.js';
const dirname=(path:string)=>path.slice(0,path.lastIndexOf('/'))||'/';
const baseName=(path:string)=>path.slice(path.lastIndexOf('/')+1);
function pathName(path:string):string{
 if(!path.startsWith('/')||path.includes('\0'))throw Error('Invalid guest font path '+path);
 const parts:string[]=[];
 for(const s of path.split('/')){
  if(!s||s==='.')continue;
  if(s==='..')parts.pop();
  else parts.push(s);
 }
 return '/'+parts.join('/');
}
const join=(base:string,path:string)=>pathName(path.startsWith('/')?path:base+'/'+path);
const decode=(s:string)=>s.replace(/&(amp|lt|gt|apos|quot);/g,(_,n:string)=>({amp:'&',lt:'<',gt:'>',apos:"'",quot:'"'}[n]!));
const attr=(s:string,key:string)=>new RegExp('(?:^|\\s)'+key+'\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')').exec(s)?.slice(1).find(x=>x!==undefined);
export class TsTextFontTree {
 readonly ENV:Record<string,string>;
 private readonly files=new Map<string,Uint8Array>();
 private readonly links=new Map<string,string>();
 private readonly dirs=new Set<string>(['/']);
 private readonly decoder=new TextDecoder('utf-8',{fatal:true});
 constructor(env:Readonly<Record<string,string>>={}){this.ENV={...env};}
 mkdirTree(path:string):void{
  let current=pathName(path);
  for(;;){
   if(this.files.has(current)||this.links.has(current))throw Error('Guest font directory conflicts with file '+current);
   this.dirs.add(current);if(current==='/')break;current=dirname(current);
  }
 }
 writeFile(path:string,bytes:Uint8Array):void{
  const p=pathName(path);this.mkdirTree(dirname(p));
  if(this.dirs.has(p)||this.links.has(p))throw Error('Guest font file conflicts with entry '+p);
  this.files.set(p,bytes.slice());
 }
 symlink(target:string,path:string):void{
  const p=pathName(path);this.mkdirTree(dirname(p));
  if(!target||target.includes('\0')||this.files.has(p)||this.dirs.has(p))throw Error('Invalid guest font symlink '+p);
  this.links.set(p,target);
 }
 private resolve(path:string):string{
  let current=pathName(path);
  for(let hops=0;hops<40;hops++){
   const parts=current.split('/').filter(Boolean);let prefix='',changed=false;
   for(let i=0;i<parts.length;i++){
    prefix+='/'+parts[i];const target=this.links.get(prefix);
    if(target===undefined)continue;
    current=join(join(dirname(prefix),target),parts.slice(i+1).join('/'));changed=true;break;
   }
   if(!changed)return current;
  }
  throw Error('Cyclic guest font symlink '+path);
 }
 private children(path:string):string[]{
  const real=this.resolve(path),prefix=real==='/'?'/':real+'/';
  const names=new Set<string>();
  for(const p of [...this.dirs,...this.files.keys(),...this.links.keys()]){
   if(p!==real&&p.startsWith(prefix))names.add(p.slice(prefix.length).split('/')[0]);
  }
  return [...names].sort().map(p=>join(path,p));
 }
 private location(value:string,attributes:string,configDir:string,file:string,kind:'include'|'dir'):string|undefined{
  const v=decode(value.trim()),prefix=attr(attributes,'prefix');
  if(!v)return;
  if(v.startsWith('/'))return pathName(v);
  const home=this.ENV.HOME;
  if(v.startsWith('~/'))return home?join(home,v.slice(2)):undefined;
  if(prefix==='xdg'){
   const root=kind==='include'?this.ENV.XDG_CONFIG_HOME||(home&&home+'/.config'):this.ENV.XDG_DATA_HOME||(home&&home+'/.local/share');
   return root?join(root,v):undefined;
  }
  return join(prefix==='relative'?dirname(file):configDir,v);
 }
 /** Resolve the active config and the declared font directories. */
 sources(configPath:string):TsTextFontSources|undefined{
  const root=pathName(configPath);
  if(!this.files.has(this.resolve(root)))return;
  const configs:ConfigSource[]=[],fontDirs=new Set<string>(),visited=new Set<string>(),active=new Set<string>();
  const configDir=dirname(root);
  const visit=(file:string,optional=false):void=>{
   const real=this.resolve(file);
   if(active.has(real))throw Error('Cyclic guest Fontconfig include '+file);
   if(visited.has(real))return;
   if(this.dirs.has(real)){
    active.add(real);
    for(const child of this.children(file))if(baseName(child).endsWith('.conf'))visit(child,optional);
    active.delete(real);visited.add(real);return;
   }
   const bytes=this.files.get(real);
   if(!bytes){if(optional)return;throw Error('Missing guest Fontconfig include '+file);}
   active.add(real);visited.add(real);
   const xml=this.decoder.decode(bytes);
   if(!/<fontconfig(?:\s|>)/.test(xml))throw Error('Invalid guest Fontconfig file '+file);
   configs.push({file,xml});
   const clean=xml.replace(/<!--[\s\S]*?-->/g,'');
   for(const m of clean.matchAll(/<(include|dir)\b([^>]*)>([^<]*)<\/\1>/g)){
    const kind=m[1] as 'include'|'dir',p=this.location(m[3],m[2],configDir,file,kind);
    if(kind==='dir'){if(p)fontDirs.add(p);}
    else{
     const optional=attr(m[2],'ignore_missing')==='yes';
     if(p)visit(p,optional);else if(!optional)throw Error('Unresolved guest Fontconfig include '+m[3]);
    }
   }
   active.delete(real);
  };
  visit(root);
  const fonts:FontSource[]=[],seenFonts=new Set<string>(),fontActive=new Set<string>();
  const scan=(file:string):void=>{
   const real=this.resolve(file);
   if(this.dirs.has(real)){
    if(fontActive.has(real))throw Error('Cyclic guest font directory '+file);
    fontActive.add(real);for(const child of this.children(file))scan(child);fontActive.delete(real);return;
   }
   const bytes=this.files.get(real);
   if(!bytes||seenFonts.has(real))return;
   // The staged guest only contains static TrueType SFNTs. Fail on
   // recognized but unsupported font formats rather than silently using
   // a different family. Non-font files such as README are ignored.
   if(!/\.(?:ttf|ttc|otf|otc|pfa|pfb|pcf|bdf)(?:\.gz)?$/i.test(file))return;
   const reader=new SfntReader(bytes),tag=reader.tag(0);
   if(tag!=='ttcf'&&tag!=='true'&&reader.u32(0)!==0x10000)throw Error('Unsupported guest font '+file);
   const count=tag==='ttcf'?reader.u32(8):1;
   if(!count||count>0x10000||tag==='ttcf'&&12+4*count>bytes.length)throw Error('Invalid guest font collection '+file);
   seenFonts.add(real);
   for(let index=0;index<count;index++)fonts.push({file,bytes,index});
  };
  // Preserve the declared directory order; the existing FcFontSet
  // handles family substitutions and face matching.
  for(const dir of fontDirs)scan(dir);
  if(!fonts.length)throw Error('Empty guest Fontconfig font set');
  return {fonts,configs};
 }
}

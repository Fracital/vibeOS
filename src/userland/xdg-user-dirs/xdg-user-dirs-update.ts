// xdg-user-dirs 0.18 xdg-user-dirs-update.c, GPL-2.0-or-later.
// Alexander Larsson, Red Hat. C-locale path/configuration handling.
import type { CommandResult } from '../coreutils/common';
export interface Directory {name:string;path:string}
export interface UpdateIO {
 home():Promise<string>;
 stat(path:string):Promise<{isDirectory:boolean;isFile:boolean}>;
 read(path:string):Promise<string>;
 mkdir(path:string,mode:number):Promise<void>;
 // Same-directory mkstemp(0600), write, close and rename; no pathname race.
 replace(path:string,text:string):Promise<void>;
 write(path:string,text:string):Promise<void>;
 locale():string;
 codeset():string;
 translate(element:string):string;
 convertFromUTF8(text:string,encoding:string):string|null;
 supportsEncoding(encoding:string):boolean;
}
const errorCode=(e:unknown)=>(e as {code?:string})?.code;
const shell_unescape=(text:string)=>text.replace(/\\(.)/gs,'$1');
const shell_escape=(text:string)=>text.replace(/[$`\\]/g,'\\$&');
const trim_space=(s:string)=>s.replace(/^[ \t]+|[ \t]+$/g,'');
const parse_colon_separated_dirs=(dirs:string)=>dirs.replace(/:$/,'').split(':').filter((_,i)=>dirs.length>0||i!==0);
const get_user_config_file=(home:string,env:Record<string,string>,name:string)=>(env.XDG_CONFIG_HOME||home+'/.config')+'/'+name;
async function is_regular_file(io:UpdateIO,p:string){try{return (await io.stat(p)).isFile;}catch{return false;}}
async function is_directory(io:UpdateIO,p:string){try{return (await io.stat(p)).isDirectory;}catch{return false;}}
async function mkdir_all(io:UpdateIO,path:string){
 for(let i=0;i<path.length;){while(path[i]==='/')i++;while(i<path.length&&path[i]!=='/')i++;
  try{await io.mkdir(path.slice(0,i),0o755);}catch(e){if(errorCode(e)!=='EEXIST')return false;}
 }
 return true;
}
async function get_config_files(io:UpdateIO,home:string,env:Record<string,string>,name:string){
 const paths=[get_user_config_file(home,env,name),...parse_colon_separated_dirs(env.XDG_CONFIG_DIRS??'/etc/xdg').map(d=>d+'/'+name)];
 const result:string[]=[];for(const p of paths)if(await is_regular_file(io,p))result.push(p);return result;
}
// fgets's buffer is 512 bytes (511 payload); the C-locale byte path only.
function lines(s:string):string[]{const out:string[]=[];for(const line of s.split('\n')){for(let i=0;i<line.length;i+=511)out.push(line.slice(i,i+511));}return out;}
function load_config(text:string,config:{enabled:boolean;encoding:string|null},io:UpdateIO){
 for(const line of lines(text)){const p=trim_space(line);if(p.startsWith('#'))continue;
  if(p.startsWith('enabled='))config.enabled=/^(1|True|true)/.test(p.slice(8).replace(/^[ \t]+/,''));
  if(p.startsWith('filename_encoding=')){const enc=trim_space(p.slice(18)).replace(/[a-z]/g,c=>c.toUpperCase());config.encoding=['UTF8','UTF-8'].includes(enc)?null:enc==='LOCALE'?io.codeset():enc;}
 }
}
function load_default_dirs(text:string):Directory[]{
 const dirs:Directory[]=[];for(const line of lines(text)){const p=line.replace(/^[ \t]+/,'');if(p.startsWith('#'))continue;
  const m=/^([^ \t=]+)[ \t]*=?[ \t]*(.*)$/.exec(p);if(m&&m[2])dirs.push({name:m[1],path:m[2]});
 }return dirs;
}
export function load_user_dirs(text:string):Directory[]{
 const dirs:Directory[]=[];for(const line of lines(text)){
  const m=/^[ \t]*XDG_([^ \t=]+)_DIR=[ \t]*"(.*)$/.exec(line);if(!m)continue;
  let p=m[2];if(p.startsWith('$HOME')){p=p.slice(5);if(p.startsWith('/'))p=p.slice(1);else if(p!==''&&!p.startsWith('"'))continue;}else if(!p.startsWith('/'))continue;
  let i=0;while(i<p.length&&p[i]!=='"'){if(p[i]==='\\'&&i+1<p.length)i++;i++;}
  dirs.push({name:m[1],path:shell_unescape(p.slice(0,i))});
 }return dirs;
}
const header="# This file is written by xdg-user-dirs-update\n# If you want to change or add directories, just edit the line you're\n# interested in. All local changes will be retained on the next run.\n# Format is XDG_xxx_DIR=\"$HOME/yyy\", where yyy is a shell-escaped\n# homedir-relative path, or XDG_xxx_DIR=\"/yyy\", where /yyy is an\n# absolute path. No other format is supported.\n# \n";
export function serialize_user_dirs(dirs:Directory[]):string{return header+dirs.map(d=>'XDG_'+d.name+'_DIR="'+(d.path.startsWith('/')?'':'$HOME/')+shell_escape(d.path)+'"\n').join('');}
async function save_user_dirs(io:UpdateIO,path:string,dirs:Directory[],r:CommandResult){
 const slash=path.lastIndexOf('/'),parent=slash<0?path:path.slice(0,slash);
 try{await io.stat(parent);}catch(e){if(errorCode(e)==='ENOENT')try{await io.mkdir(parent,0o700);}catch{r.stderr+="Can't save user-dirs.dirs, failed to create directory\n";return false;}}
 try{await io.replace(path,serialize_user_dirs(dirs));return true;}catch{r.stderr+="Can't save user-dirs.dirs\n";return false;}
}
function localize_path_name(path:string,io:UpdateIO):string{return path.replace(/\/+|[^/]+/g,s=>s[0]==='/'?'/':io.translate(s));}
const backwards_compat_dirs:Directory[]=[{name:'DESKTOP',path:'Desktop'},{name:'TEMPLATES',path:'Templates'},{name:'PUBLICSHARE',path:'Public'}];
async function create_dirs(defaults:Directory[],dirs:Directory[],force:boolean,dummy:string|null,home:string,encoding:string|null,io:UpdateIO,r:CommandResult){
 let changed=false;for(const def of defaults){
  const existing=dirs.find(d=>d.name===def.name);
  if(existing&&!force){const p=existing.path.startsWith('/')?existing.path:home+'/'+existing.path;if(!await is_directory(io,p)){r.stderr+=p+' was removed, reassigning '+existing.name+' to homedir\n';existing.path='';changed=true;}continue;}
  let relative:string|undefined;
  if(!existing&&!force){const compat=backwards_compat_dirs.find(d=>d.name===def.name);if(compat&&await is_directory(io,home+'/'+compat.path))relative=compat.path;}
  if(relative===undefined){const translated=localize_path_name(def.path,io);relative=encoding?io.convertFromUTF8(translated,encoding)??translated:translated;}
  if(!existing||relative!==existing.path){const p=relative.startsWith('/')?relative:home+'/'+relative;
   if(dummy===null&&!await mkdir_all(io,p)){r.stderr+="Can't create dir "+p+'\n';continue;}
   changed=true;if(existing){r.stdout+='Moving '+def.name+' directory from '+existing.path+' to '+relative+'\n';existing.path=relative;}else dirs.push({name:def.name,path:relative});
  }
 }return changed;
}
export async function main(argv:readonly string[],io:UpdateIO,env:Record<string,string>={}):Promise<CommandResult>{
 const r:CommandResult={stdout:'',stderr:'',status:0};let force=false,dummy:string|null=null,setDir:string|null=null,setValue='';
 for(let i=0;i<argv.length;i++){const a=argv[i];
  if(a==='--help'){r.stdout='Usage: xdg-user-dirs-update [--force] [--dummy-output <path>] [--set DIR path]\n';return r;}
  if(a==='--force')force=true;
  else if(a==='--dummy-output'&&i+1<argv.length)dummy=argv[++i];
  else if(a==='--set'&&i+2<argv.length){setDir=argv[++i];setValue=argv[++i];if(!setValue.startsWith('/')){r.stdout='directory value must be absolute path (was '+setValue+')\n';r.status=1;return r;}}
  else{r.stdout='Invalid argument '+a+'\n';r.status=1;return r;}
 }
 const home=env.HOME||await io.home(),config={enabled:true,encoding:null as string|null};
 const configFiles=await get_config_files(io,home,env,'user-dirs.conf');for(const p of configFiles.reverse())try{load_config(await io.read(p),config,io);}catch{}
 if(config.encoding&&!io.supportsEncoding(config.encoding)){r.stderr="Can't convert from UTF-8 to "+config.encoding+'\n';r.status=1;return r;}
 const path=get_user_config_file(home,env,'user-dirs.dirs');let dirs:Directory[]=[];
 if(setDir!==null){try{dirs=load_user_dirs(await io.read(path));}catch{}
  const value=setValue.startsWith(home)?setValue.slice(home.length).replace(/^\/+/, ''):setValue;
  const existing=dirs.find(d=>d.name===setDir);if(existing)existing.path=value;else dirs.push({name:setDir,path:value});
  if(!await save_user_dirs(io,dummy??path,dirs,r))r.status=1;return r;
 }
 if(!config.enabled)return r;
 const defaultsFiles=await get_config_files(io,home,env,'user-dirs.defaults');if(!defaultsFiles.length){r.stderr='No default user directories\n';r.status=1;return r;}
 let defaults:Directory[];try{defaults=load_default_dirs(await io.read(defaultsFiles[0]));}catch{r.stderr="Can't open "+defaultsFiles[0]+'\n';r.status=1;return r;}
 try{dirs=load_user_dirs(await io.read(path));}catch{}
 const empty=!dirs.length,changed=await create_dirs(defaults,dirs,force,dummy,home,config.encoding,io,r);
 if(changed){if(!await save_user_dirs(io,dummy??path,dirs,r)){r.status=1;return r;}
  if((force||empty)&&dummy===null)try{await io.write(get_user_config_file(home,env,'user-dirs.locale'),io.locale().split('.')[0]);}catch{r.stderr+="Can't save user-dirs.locale\n";}
 }return r;
}

// GNU coreutils 9.7, src/df.c (GPL-3.0-or-later).
// Copyright (C) 1991-2025 Free Software Foundation, Inc.
// Written by Torbjorn Granlund, David MacKenzie, and Paul Eggert.
// Mount and statfs providers are guest-kernel interfaces, not host APIs.
import { ancillary, quote, reasons, version, type CommandResult } from './common';
import { errorCode } from './canonicalize';
export interface MountEntry { source: string; target: string; type: string; root?: string; dev: bigint | null; dummy: boolean; remote: boolean }
export interface FsUsage { blocksize: bigint; blocks: bigint | null; bfree: bigint | null; bavail: bigint | null; files: bigint | null; ffree: bigint | null }
export interface DfStat { dev: bigint; mode: number }
export interface DfIO {
	mounts(): Promise<MountEntry[]>;
	stat(path: string): Promise<DfStat>;
	statfs(path: string): Promise<FsUsage>;
	realpath(path: string): Promise<string>;
	sync(): Promise<void>;
}
type Field = 'source'|'fstype'|'size'|'used'|'avail'|'pcent'|'itotal'|'iused'|'iavail'|'ipcent'|'target'|'file';
type HeaderMode = 'default'|'inodes'|'human'|'posix'|'output';
interface Column { field: Field; caption: string; width: number; right: boolean }
const field_data: Record<Field, [string, number, boolean]> = {
	source:['Filesystem',14,false], fstype:['Type',4,false], size:['blocks',5,true], used:['Used',5,true], avail:['Available',5,true], pcent:['Use%',4,true],
	itotal:['Inodes',5,true], iused:['IUsed',5,true], iavail:['IFree',5,true], ipcent:['IUse%',4,true], target:['Mounted on',0,false], file:['File',0,false],
};
const all_args_string = 'source,fstype,itotal,iused,iavail,ipcent,size,used,avail,pcent,file,target';
interface Format { unit: bigint; human: boolean; base: bigint; suffix: string; group: boolean }
interface State { columns: Column[]; rows: string[][]; header: HeaderMode; format: Format; all: boolean; listed: boolean; local: boolean; type: boolean; total: boolean; select: string[]; exclude: string[]; mounts: MountEntry[]; devlist: Map<bigint, MountEntry>; grand: FsUsage; result: CommandResult }
const unknown = (): FsUsage => ({blocksize:1n,blocks:null,bfree:null,bavail:null,files:null,ffree:null});
const empty = (): FsUsage => ({blocksize:1n,blocks:0n,bfree:0n,bavail:0n,files:0n,ffree:0n});
const q = (s: string) => quote(s) === s ? "'"+s+"'" : quote(s);
const failure = (s: string, help = true): CommandResult => ({stdout:'',stderr:'df: '+s+'\n'+(help?"Try 'df --help' for more information.\n":''),status:1});
const diagnostic = (s: State, path: string, error: unknown) => {const code=errorCode(error);s.result.stderr += `df: ${quote(path)}: ${reasons[code]??code}\n`;s.result.status=1;};

// C-locale non-terminal branch. UTF-8 tty display width is not implemented.
function replace_control_chars(cell: string): string { return cell.replace(/[\x00-\x1f\x7f]/g,'?'); }
function alloc_table_row(s: State, row: string[]): void {
	row = row.map(replace_control_chars);
	row.forEach((cell,i) => s.columns[i].width=Math.max(s.columns[i].width,cell.length));
	s.rows.push(row);
}
function print_table(s: State): string {
	return s.rows.map(row=>row.map((cell,i)=>s.columns[i].right?cell.padStart(s.columns[i].width):i===row.length-1?cell:cell.padEnd(s.columns[i].width)).join(' ')).join('\n')+'\n';
}
function alloc_field(s: State, field: Field, caption?: string): void {
	const [label,width,right]=field_data[field]; s.columns.push({field,caption:caption??label,width,right});
}
function decode_output_arg(s: State, arg: string): string | undefined {
	for(const field of arg.split(',')) {
		if(!Object.hasOwn(field_data,field)) return 'option --output: field '+q(field)+' unknown';
		if(s.columns.some(c=>c.field===field)) return 'option --output: field '+q(field)+' used more than once';
		alloc_field(s,field as Field,field==='size'?'Size':field==='avail'?'Avail':undefined);
	}
}
function get_field_list(s: State): void {
	if(s.header==='output'){if(!s.columns.length)decode_output_arg(s,all_args_string);return;}
	alloc_field(s,'source'); if(s.type)alloc_field(s,'fstype');
	if(s.header==='inodes'){for(const f of ['itotal','iused','iavail','ipcent'] as const)alloc_field(s,f);}
	else {alloc_field(s,'size',s.header==='human'?'Size':undefined);alloc_field(s,'used');alloc_field(s,'avail',s.header==='human'?'Avail':undefined);alloc_field(s,'pcent',s.header==='posix'?'Capacity':undefined);}
	alloc_field(s,'target');
}
const ceil = (a: bigint,b: bigint) => a/b+(a%b>0n?1n:0n);
// GNU human_readable: ceiling, one decimal below ten, suffix selected after rounding.
function human_readable(n: bigint, base: bigint, suppressZero=false, bSuffix=false): string {
	let power=1n, exponent=0;
	while(n>=power*base && exponent<10){power*=base;exponent++;}
	let text: string;
	if(!exponent)text=String(n);
	else {
		const tenths=ceil(n*10n,power);
		if(tenths<100n)text=String(tenths/10n)+(suppressZero&&tenths%10n===0n?'':'.'+String(tenths%10n));
		else {
			const whole=ceil(n,power);
			if(whole>=base&&exponent<10){exponent++;text=suppressZero?'1':'1.0';}
			else text=String(whole);
		}
	}
	const unit=' KMGTPEZYRQ'[exponent];
	return text+(exponent?(base===1000n&&unit==='K'&&bSuffix?'k':unit):'')+(bSuffix?(base===1024n&&exponent?'iB':'B'):'');
}
function get_header(s: State): void {
	alloc_table_row(s,s.columns.map(c=>{
		if(c.field!=='size')return c.caption;
		if(s.header==='posix')return s.format.unit+'-blocks';
		if(s.header==='default'||s.header==='output'&&!s.format.human){
			let a=s.format.unit,b=a, da=false,db=false;
			do {da=a%1000n===0n;db=b%1024n===0n;a/=1000n;b/=1024n;}while(da&&db);
			const base=da&&!db?1000n:db&&!da?1024n:s.format.suffix&&!s.format.suffix.endsWith('B')?1024n:1000n;
			return human_readable(s.format.unit,base,true,base===1000n||s.format.suffix.endsWith('B'))+'-blocks';
		}
		return c.caption;
	}));
}
function selected_fstype(s:State,type:string):boolean{return !s.select.length||s.select.includes(type);}
function excluded_fstype(s:State,type:string):boolean{return s.exclude.includes(type);}
// Device hash table and list order correspond to filter_mount_list.
async function filter_mount_list(s: State, io: DfIO): Promise<MountEntry[]> {
	const ordered: MountEntry[]=[];
	for(const me of s.mounts){
		let dev=me.dev, prior: MountEntry|undefined, statted=false;
		if(!(me.remote&&s.local)&&!(me.dummy&&!s.all&&!s.listed)&&selected_fstype(s,me.type)&&!excluded_fstype(s,me.type)){
			try{dev=(await io.stat(me.target)).dev;statted=true;}catch{/* retain mountinfo device */}
		}
		if(statted&&dev!==null)prior=s.devlist.get(dev);
		if(prior&&(!me.remote||!prior.remote||s.total||prior.source===me.source)){
			const nearer=prior.target.length>me.target.length;
			const below=prior.root!==undefined&&me.root!==undefined&&prior.root.length<me.root.length;
			if(me.source.includes('/')&&!prior.source.includes('/')||nearer&&!below||prior.source!==me.source&&prior.target===me.target){
				ordered[ordered.lastIndexOf(prior)]=me;if(dev!==null)s.devlist.set(dev,me);
			}
		}else{ordered.push(me);if(dev!==null)s.devlist.set(dev,me);}
	}
	return s.all?s.mounts:ordered;
}
interface Values { total: bigint|null; available: bigint|null; root: bigint|null; used: bigint|null; unit: bigint; inode: boolean }
function df_readable(s:State,n:bigint|null,v:Values):string{
	if(n===null)return '-'; const negative=n<0n;const absolute=negative?-n:n;
	const output=s.format.human?human_readable(absolute*v.unit,s.format.base):String(ceil(absolute*v.unit,v.inode?1n:s.format.unit));
	const grouped=s.format.group?output.replace(/\B(?=(\d{3})+(?!\d))/g,','):output;
	return (negative?'-':'')+grouped+(!s.format.human&&!v.inode?s.format.suffix:'');
}
function has_uuid_suffix(s:string):boolean{return s.length>36&&/^[\da-fA-F-]{36}$/.test(s.slice(-36));}
function get_field_values(fsu:FsUsage):[Values,Values]{
	const value=(total:bigint|null,available:bigint|null,root:bigint|null,unit:bigint,inode:boolean):Values=>({total,available,root,used:total===null||root===null?null:total-root,unit,inode});
	return [value(fsu.blocks,fsu.bavail,fsu.bfree,fsu.blocksize,false),value(fsu.files,fsu.ffree,fsu.ffree,1n,true)];
}
function add_to_grand_total(s:State,fsu:FsUsage):void{
	for(const field of ['blocks','bfree','bavail','files','ffree'] as const){const v=fsu[field];if(v===null)s.grand[field]=null;else if(s.grand[field]!==null)s.grand[field]=s.grand[field]!+v*(['files','ffree'].includes(field)?1n:fsu.blocksize);}
}
function percentage(v:Values):string{
	if(v.used===null||v.available===null||v.used+v.available===0n)return '-';
	let a=v.used*100n,b=v.used+v.available;if(b<0n){a=-a;b=-b;}
	const p=ceil(a,b);return p<0n?'-':p+'%';
}
async function get_dev(s:State,io:DfIO,me:MountEntry,file:string|undefined,stat_file:string|undefined,force_fsu?:FsUsage,process_all=false):Promise<void>{
	if(me.remote&&s.local||me.dummy&&!s.all&&!s.listed||!force_fsu&&(!selected_fstype(s,me.type)||excluded_fstype(s,me.type)))return;
	if(!force_fsu&&!me.target.startsWith('/'))return;
	stat_file??=me.target||me.source;
	let fsu:FsUsage;let type=me.type;
	try{fsu=force_fsu??await io.statfs(stat_file);}catch(error){
		if(process_all&&['EACCES','ENOENT'].includes(errorCode(error))){if(!s.all)return;type='-';fsu=unknown();}
		else{diagnostic(s,stat_file,error);return;}
	}
	if(process_all&&s.all){try{const current=s.devlist.get((await io.stat(stat_file)).dev);if(current&&current.source!==me.source&&(!current.remote||!me.remote)){type='-';fsu=unknown();}}catch{/* statfs result remains */}}
	if(fsu.blocks===0n&&!s.all&&!s.listed&&!force_fsu)return;
	let source=me.source||'-';if(process_all&&has_uuid_suffix(source)){try{source=await io.realpath(source);}catch{/* retain original */}}
	const [bv,iv]=get_field_values(fsu);if(s.total&&!force_fsu)add_to_grand_total(s,fsu);
	alloc_table_row(s,s.columns.map(({field})=>{
		switch(field){
		case 'source':return source;case 'fstype':return type||'-';case 'file':return file??'-';case 'target':return me.target;
		case 'size':return df_readable(s,bv.total,bv);case 'used':return df_readable(s,bv.used,bv);case 'avail':return df_readable(s,bv.available,bv);case 'pcent':return percentage(bv);
		case 'itotal':return df_readable(s,iv.total,iv);case 'iused':return df_readable(s,iv.used,iv);case 'iavail':return df_readable(s,iv.available,iv);case 'ipcent':return percentage(iv);
		}
	}));
}
async function canonical_or_original(io:DfIO,path:string):Promise<string>{try{return await io.realpath(path);}catch{return path;}}
async function last_device_for_mount(s:State,io:DfIO,target:string):Promise<string|undefined>{const me=[...s.mounts].reverse().find(m=>m.target===target);return me?canonical_or_original(io,me.source):undefined;}
async function get_device(s:State,io:DfIO,file:string):Promise<boolean>{
	const device=await canonical_or_original(io,file);let best:MountEntry|undefined,accessible=false,eclipsed=false;
	for(const me of s.mounts){const name=await canonical_or_original(io,me.source);if(device!==name)continue;
		const last=await last_device_for_mount(s,io,me.target);eclipsed=!!last&&last!==name;
		if(!eclipsed&&(!accessible||!best||me.target.length<best.target.length)){
			let thisAccessible=false;try{await io.stat(me.target);accessible=thisAccessible=true;}catch{/* inaccessible */}
			if(thisAccessible||!accessible&&(!best||me.target.length<best.target.length)){best=me;if(me.target==='/')break;}
		}
	}
	if(best){await get_dev(s,io,best,file,undefined);return true;}
	if(eclipsed){s.result.stderr+='df: cannot access '+q(file)+': over-mounted by another device\n';s.result.status=1;return true;}
	return false;
}
async function get_point(s:State,io:DfIO,point:string,st:DfStat):Promise<void>{
	let best:MountEntry|undefined;
	const resolved=await canonical_or_original(io,point);
	if(resolved.startsWith('/'))for(const me of s.mounts){if(me.type!=='lofs'&&(!best||best.dummy||!me.dummy)&&(!best||me.target.length>=best.target.length)&&(me.target==='/'||resolved===me.target||resolved.startsWith(me.target+'/')))best=me;}
	if(best){try{if((await io.stat(best.target)).dev!==st.dev)best=undefined;}catch{best=undefined;}}
	if(!best)for(const me of s.mounts){if(me.dev===st.dev&&me.type!=='lofs'&&(!best||best.dummy||!me.dummy)){
		try{if((await io.stat(me.target)).dev===me.dev)best=me;}catch(error){if(errorCode(error)==='EIO')diagnostic(s,me.target,error);}
	}}
	if(best){await get_dev(s,io,best,point,point);return;}
	// find_mount_point: walk up until the device changes, using the same guest stat.
	let target=resolved;
	if(target.startsWith('/')){while(target!=='/'){const parent=target.slice(0,target.lastIndexOf('/'))||'/';try{if((await io.stat(parent)).dev!==st.dev)break;}catch{break;}target=parent;}}
	await get_dev(s,io,{source:'-',type:'-',target,dev:st.dev,dummy:false,remote:false},point,point);
}
async function get_entry(s:State,io:DfIO,name:string,st:DfStat):Promise<void>{const type=st.mode&0o170000;if((type===0o060000||type===0o020000)&&await get_device(s,io,name))return;await get_point(s,io,name,st);}
async function get_all_entries(s:State,io:DfIO):Promise<void>{for(const me of await filter_mount_list(s,io))await get_dev(s,io,me,undefined,undefined,undefined,true);}
function usage(): CommandResult {
	return {status:0,stderr:'',stdout:`Usage: df [OPTION]... [FILE]...
Show information about the file system on which each FILE resides,
or all file systems by default.

Mandatory arguments to long options are mandatory for short options too.
  -a, --all             include pseudo, duplicate, inaccessible file systems
  -B, --block-size=SIZE  scale sizes by SIZE before printing them; e.g.,
                           '-BM' prints sizes in units of 1,048,576 bytes;
                           see SIZE format below
  -h, --human-readable  print sizes in powers of 1024 (e.g., 1023M)
  -H, --si              print sizes in powers of 1000 (e.g., 1.1G)
  -i, --inodes          list inode information instead of block usage
  -k                    like --block-size=1K
  -l, --local           limit listing to local file systems
      --no-sync         do not invoke sync before getting usage info (default)
      --output[=FIELD_LIST]  use the output format defined by FIELD_LIST,
                               or print all fields if FIELD_LIST is omitted
  -P, --portability     use the POSIX output format
      --sync            invoke sync before getting usage info
      --total           elide all entries insignificant to available space,
                          and produce a grand total
  -t, --type=TYPE       limit listing to file systems of type TYPE
  -T, --print-type      print file system type
  -x, --exclude-type=TYPE   limit listing to file systems not of type TYPE
  -v                    (ignored)
`+ancillary('df').replace('\nGNU coreutils online help:',`
Display values are in units of the first available SIZE from --block-size,
and the DF_BLOCK_SIZE, BLOCK_SIZE and BLOCKSIZE environment variables.
Otherwise, units default to 1024 bytes (or 512 if POSIXLY_CORRECT is set).

The SIZE argument is an integer and optional unit (example: 10K is 10*1024).
Units are K,M,G,T,P,E,Z,Y,R,Q (powers of 1024) or KB,MB,... (powers of 1000).
Binary prefixes can be used, too: KiB=K, MiB=M, and so on.

FIELD_LIST is a comma-separated list of columns to be included.  Valid
field names are: 'source', 'fstype', 'itotal', 'iused', 'iavail', 'ipcent',
'size', 'used', 'avail', 'pcent', 'file' and 'target' (see info page).

GNU coreutils online help:`)};
}
function human_options(input:string):Format|'invalid'|'overflow'{
	let group=false;if(input.startsWith("'")){group=true;input=input.slice(1);}
	if(input==='human-readable'||input==='si')return {unit:1n,human:true,base:input==='si'?1000n:1024n,suffix:'',group};
	const match=/^\s*(\+?\d*)([kKMGTPEZYRQ]?)(iB|B)?$/.exec(input);
	if(!match||!match[1]&&!match[2]&&!match[3]||match[3]==='iB'&&!match[2])return 'invalid';
	const exponent=match[2]?'KMGTPEZYRQ'.indexOf(match[2].toUpperCase())+1:0;
	const base=match[3]==='B'?1000n:1024n;
	const unit=BigInt(match[1]||'1')*base**BigInt(exponent);
	if(!unit)return 'invalid';if(unit>2n**64n-1n)return 'overflow';
	const suffix=match[1]?'':(match[2]?match[2].toUpperCase():'')+(match[3]??'');
	return {unit,human:false,base,suffix,group};
}
const long_options:Record<string,string>={all:'a','block-size':'B',inodes:'i','human-readable':'h',si:'H',local:'l',output:'output',portability:'P','print-type':'T',sync:'sync','no-sync':'no-sync',total:'total',type:'t','exclude-type':'x',help:'help',version:'version'};
const fixed=(unit:bigint):Format=>({unit,human:false,base:1024n,suffix:'',group:false});
export async function main(argv:readonly string[],io:DfIO,env:Record<string,string>={}):Promise<CommandResult>{
	const s:State={columns:[],rows:[],header:'default',format:fixed(1024n),all:false,listed:false,local:false,type:false,total:false,select:[],exclude:[],mounts:[],devlist:new Map(),grand:empty(),result:{stdout:'',stderr:'',status:0}};
	let posix=false,require_sync=false,format_set=false;
	const operands:string[]=[];
	for(let i=0;i<argv.length;i++){
		const arg=argv[i];if(arg==='--'){operands.push(...argv.slice(i+1));break;}
		if(!arg.startsWith('-')||arg==='-'){operands.push(arg);if(env.POSIXLY_CORRECT!==undefined){operands.push(...argv.slice(i+1));break;}continue;}
		let options:string[],optarg:string|undefined,longName:string|undefined;
		if(arg.startsWith('--')){
			const eq=arg.indexOf('=');const name=arg.slice(2,eq<0?undefined:eq);const matches=Object.keys(long_options).filter(k=>k.startsWith(name));
			if(!Object.hasOwn(long_options,name)&&!matches.length)return failure('unrecognized option '+q(arg));
			if(!Object.hasOwn(long_options,name)&&matches.length>1)return failure('option '+q(arg)+' is ambiguous; possibilities: '+matches.map(k=>q('--'+k)).join(' '));
			longName=Object.hasOwn(long_options,name)?name:matches[0];options=[long_options[longName]];
			if(['B','t','x'].includes(options[0])){optarg=eq>=0?arg.slice(eq+1):argv[++i];if(optarg===undefined)return failure('option '+q('--'+longName)+' requires an argument');}
			else if(options[0]==='output')optarg=eq>=0?arg.slice(eq+1):undefined;
			else if(eq>=0)return failure('option '+q('--'+longName)+" doesn't allow an argument");
		}else options=[...arg.slice(1)];
		for(let j=0;j<options.length;j++){
			const c=options[j];if(!longName&&['B','F','t','x'].includes(c)){optarg=options.slice(j+1).join('')||argv[++i];options.length=j+1;if(optarg===undefined)return failure('option requires an argument -- '+q(c));}
			const mutually=(flag:string)=>failure('options '+flag+' and --output are mutually exclusive');
			switch(c){
			case 'a':s.all=true;break;
			case 'B':{const f=human_options(optarg!);const label=longName?'--'+longName:'-B';if(f==='invalid')return failure('invalid '+label+' argument '+q(optarg!),false);if(f==='overflow')return failure(label+' argument '+q(optarg!)+' too large',false);s.format=f;format_set=true;break;}
			case 'i':if(s.header==='output')return mutually('-i');s.header='inodes';break;
			case 'h':case 'H':s.format={unit:1n,human:true,base:c==='h'?1024n:1000n,suffix:'',group:false};format_set=true;break;
			case 'k':case 'm':s.format=fixed(c==='k'?1024n:1048576n);format_set=true;break;
			case 'l':s.local=true;break;
			case 'T':if(s.header==='output')return mutually('-T');s.type=true;break;
			case 'P':if(s.header==='output')return mutually('-P');posix=true;break;
			case 'sync':require_sync=true;break;
			case 'no-sync':require_sync=false;break;
			case 'F':case 't':s.select.push(optarg!);break;
			case 'x':s.exclude.push(optarg!);break;
			case 'v':break;
			case 'output':if(s.header==='inodes')return mutually('-i');if(posix&&s.header==='default')return mutually('-P');if(s.type)return mutually('-T');s.header='output';if(optarg!==undefined){const error=decode_output_arg(s,optarg);if(error)return failure(error);}break;
			case 'total':s.total=true;break;
			case 'help':return usage();
			case 'version':return {stdout:version('df','Torbjorn Granlund, David MacKenzie, and Paul Eggert'),stderr:'',status:0};
			default:return failure('invalid option -- '+q(c));
			}
		}
	}
	if(!format_set){s.format=fixed(env.POSIXLY_CORRECT!==undefined?512n:1024n);if(!posix){const size=env.DF_BLOCK_SIZE??env.BLOCK_SIZE??env.BLOCKSIZE;if(size!==undefined){const parsed=human_options(size);if(typeof parsed!=='string')s.format=parsed;}}}
	if(s.header!=='inodes'&&s.header!=='output')s.header=s.format.human?'human':posix?'posix':'default';
	for(const type of [...s.select].reverse())if(s.exclude.includes(type)){s.result.stderr+='df: file system type '+q(type)+' both selected and excluded\n';s.result.status=1;}
	if(s.result.status)return s.result;
	const stats:(DfStat|null)[]=[];
	for(const path of operands){try{stats.push(await io.stat(path));}catch(error){stats.push(null);diagnostic(s,path,error);}}
	try{s.mounts=await io.mounts();}catch(error){const code=errorCode(error);return failure('cannot read table of mounted file systems: '+(reasons[code]??code),false);}
	if(require_sync){try{await io.sync();}catch(error){return failure('cannot sync: '+String((error as Error).message),false);}}
	get_field_list(s);get_header(s);
	if(operands.length){s.listed=true;for(let i=0;i<operands.length;i++)if(stats[i])await get_entry(s,io,operands[i],stats[i]!);}
	else await get_all_entries(s,io);
	if(s.rows.length>1){if(s.total)await get_dev(s,io,{source:'total',target:s.columns.some(c=>c.field==='source')?'-':'total',type:'',dev:0n,dummy:false,remote:false},undefined,undefined,s.grand);s.result.stdout=print_table(s);}
	else if(!s.result.status)return failure('no file systems processed',false);
	return s.result;
}

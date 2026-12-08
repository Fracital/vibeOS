// Authentic GNU-style CLI formatting and color support for dsh built-ins:
// ls (--color=auto on TTY, GNU dircolors LS_COLORS, multi-column layout,
// coreutils 8.25+ shell quoting with leading-space alignment, locale sorting,
// aligned -l long format), grep/egrep/fgrep match/filename/line-number colors,
// and diff unified hunk/line colors.
//
// DSH_CLI_PRELUDE is a self-contained ES2022 script string injected into the
// dsh Web Worker by src/dom/kernel.ts. Keeping it as a raw string avoids any
// build-time obfuscation or closure issues while remaining directly testable
// in Node via evaluateDshCli().

export const DEFAULT_LS_COLORS = [
	'rs=0',
	'di=01;34',
	'ln=01;36',
	'mh=00',
	'pi=40;33',
	'so=01;35',
	'do=01;35',
	'bd=40;33;01',
	'cd=40;33;01',
	'or=40;31;01',
	'mi=00',
	'su=37;41',
	'sg=30;43',
	'ca=00',
	'tw=30;42',
	'ow=34;42',
	'st=37;44',
	'ex=01;32',
	// Archives
	'*.tar=01;31', '*.tgz=01;31', '*.arc=01;31', '*.arj=01;31', '*.taz=01;31',
	'*.lha=01;31', '*.lz4=01;31', '*.lzh=01;31', '*.lzma=01;31', '*.tlz=01;31',
	'*.txz=01;31', '*.tzo=01;31', '*.t7z=01;31', '*.zip=01;31', '*.z=01;31',
	'*.dz=01;31', '*.gz=01;31', '*.lrz=01;31', '*.lz=01;31', '*.lzo=01;31',
	'*.xz=01;31', '*.zst=01;31', '*.tzst=01;31', '*.bz2=01;31', '*.bz=01;31',
	'*.tbz=01;31', '*.tbz2=01;31', '*.tz=01;31', '*.deb=01;31', '*.rpm=01;31',
	'*.jar=01;31', '*.war=01;31', '*.ear=01;31', '*.sar=01;31', '*.rar=01;31',
	'*.alz=01;31', '*.ace=01;31', '*.zoo=01;31', '*.cpio=01;31', '*.7z=01;31',
	'*.rz=01;31', '*.cab=01;31', '*.wim=01;31', '*.swm=01;31', '*.dwm=01;31',
	'*.esd=01;31', '*.asar=01;31',
	// Images and video
	'*.jpg=01;35', '*.jpeg=01;35', '*.mjpg=01;35', '*.mjpeg=01;35', '*.gif=01;35',
	'*.bmp=01;35', '*.pbm=01;35', '*.pgm=01;35', '*.ppm=01;35', '*.tga=01;35',
	'*.xbm=01;35', '*.xpm=01;35', '*.tif=01;35', '*.tiff=01;35', '*.png=01;35',
	'*.svg=01;35', '*.svgz=01;35', '*.mng=01;35', '*.pcx=01;35', '*.mov=01;35',
	'*.mpg=01;35', '*.mpeg=01;35', '*.m2v=01;35', '*.mkv=01;35', '*.webm=01;35',
	'*.webp=01;35', '*.ogm=01;35', '*.mp4=01;35', '*.m4v=01;35', '*.mp4v=01;35',
	'*.vob=01;35', '*.qt=01;35', '*.nuv=01;35', '*.wmv=01;35', '*.asf=01;35',
	'*.rm=01;35', '*.rmvb=01;35', '*.flc=01;35', '*.avi=01;35', '*.fli=01;35',
	'*.flv=01;35', '*.gl=01;35', '*.dl=01;35', '*.xcf=01;35', '*.xwd=01;35',
	'*.yuv=01;35', '*.cgm=01;35', '*.emf=01;35', '*.ogv=01;35', '*.ogx=01;35',
	// Audio
	'*.aac=00;36', '*.au=00;36', '*.flac=00;36', '*.m4a=00;36', '*.mid=00;36',
	'*.midi=00;36', '*.mka=00;36', '*.mp3=00;36', '*.mpc=00;36', '*.ogg=00;36',
	'*.opus=00;36', '*.ra=00;36', '*.wav=00;36', '*.oga=00;36', '*.spx=00;36',
	'*.xspf=00;36',
].join(':') + ':';

export const DSH_CLI_PRELUDE = `
var vibeLsCommand,vibeGrepCommand,vibeEgrepCommand,vibeFgrepCommand,vibeDiffCommand;
(()=>{
const DEFAULT_LS_COLORS=${JSON.stringify(DEFAULT_LS_COLORS)};
const ESC="\\x1b";
const RESET="\\x1b[0m";

const envGet=(env,key)=>{
	if(!env)return undefined;
	if(typeof env.get==="function")return env.get(key);
	return env[key];
};

const shouldColor=(mode,ctx)=>{
	if(mode==="always")return true;
	if(mode==="never")return false;
	const noColor=envGet(ctx.env,"NO_COLOR");
	if(noColor!==undefined&&noColor!=="")return false;
	const term=envGet(ctx.env,"TERM");
	if(term==="dumb")return false;
	return Boolean(ctx.vibeStdoutTty);
};

const parseColorWhen=(val,cmdName)=>{
	if(val===undefined||val==="always"||val==="yes"||val==="force")return{ok:true,mode:"always"};
	if(val==="auto"||val==="tty"||val==="if-tty")return{ok:true,mode:"auto"};
	if(val==="never"||val==="no"||val==="none")return{ok:true,mode:"never"};
	return{ok:false,error:cmdName+": invalid argument '"+val+"' for '--color'\\n"};
};

const parseLsColors=(raw)=>{
	const spec=(raw&&raw.length>0)?raw:DEFAULT_LS_COLORS;
	const types=Object.create(null);
	const exts=[];
	for(const part of spec.split(":")){
		if(!part)continue;
		const eq=part.indexOf("=");
		if(eq<=0)continue;
		const k=part.slice(0,eq);
		const v=part.slice(eq+1);
		if(k.startsWith("*")){
			const suffix=k.slice(1);
			if(suffix)exts.push([suffix,suffix.toLowerCase(),v]);
		}else{
			types[k]=v;
		}
	}
	// Longer suffixes match first (e.g. .tar.gz before .gz).
	exts.sort((a,b)=>b[0].length-a[0].length);
	return{types,exts};
};

const wrapColor=(code,text)=>{
	if(!code||code==="0"||code==="00")return text;
	return ESC+"["+code+"m"+text+RESET;
};

const fileTypeBits=(st)=>{
	const m=st.rawMode??st.mode??0;
	const ft=m&0o170000;
	if(ft)return ft;
	if(st.isSymbolicLink)return 0o120000;
	if(st.isDirectory)return 0o040000;
	return 0o100000;
};

const colorCodeFor=(name,st,palette,brokenLink,targetStat)=>{
	const ft=fileTypeBits(st);
	const perm=(st.rawMode??st.mode??0)&0o7777;
	if(st.isSymbolicLink||ft===0o120000){
		if(brokenLink)return palette.types.or||"40;31;01";
		if(palette.types.ln==="target"&&targetStat){
			return colorCodeFor(name,targetStat,palette,false,null);
		}
		return palette.types.ln||"01;36";
	}
	if(st.isDirectory||ft===0o040000){
		const ow=(perm&0o002)!==0;
		const sticky=(perm&0o1000)!==0;
		if(sticky&&ow&&palette.types.tw)return palette.types.tw;
		if(ow&&palette.types.ow)return palette.types.ow;
		if(sticky&&palette.types.st)return palette.types.st;
		return palette.types.di||"01;34";
	}
	if(ft===0o010000)return palette.types.pi||"40;33";
	if(ft===0o140000)return palette.types.so||"01;35";
	if(ft===0o060000)return palette.types.bd||"40;33;01";
	if(ft===0o020000)return palette.types.cd||"40;33;01";
	if((perm&0o4000)!==0&&palette.types.su)return palette.types.su;
	if((perm&0o2000)!==0&&palette.types.sg)return palette.types.sg;
	if((perm&0o111)!==0)return palette.types.ex||"01;32";
	const lower=name.toLowerCase();
	for(const[suf,sufLow,code]of palette.exts){
		if(name.endsWith(suf)||lower.endsWith(sufLow))return code;
	}
	return palette.types.fi||"";
};

// GNU coreutils 8.25+ shell-escape quoting.
const SHELL_UNSAFE=/[\\s!"#$&'()*;<=>?[\\\\\\]^\\x60{|}]/;
const hasControl=(s)=>{
	for(let i=0;i<s.length;i++){
		const c=s.charCodeAt(i);
		if(c<0x20||c===0x7f)return true;
	}
	return false;
};

const quoteAnsiC=(s)=>{
	let out="$"+"'";
	for(let i=0;i<s.length;i++){
		const c=s.charCodeAt(i);
		if(c===0x07)out+="\\\\a";
		else if(c===0x08)out+="\\\\b";
		else if(c===0x09)out+="\\\\t";
		else if(c===0x0a)out+="\\\\n";
		else if(c===0x0b)out+="\\\\v";
		else if(c===0x0c)out+="\\\\f";
		else if(c===0x0d)out+="\\\\r";
		else if(c===0x27)out+="\\\\'";
		else if(c===0x5c)out+="\\\\\\\\";
		else if(c<0x20||c===0x7f)out+="\\\\x"+c.toString(16).padStart(2,"0");
		else out+=s[i];
	}
	return out+"'";
};

const quoteShell=(s)=>{
	if(s.length===0)return{text:"''",quoted:true};
	if(hasControl(s))return{text:quoteAnsiC(s),quoted:true};
	const needsQuote=s[0]==="~"||SHELL_UNSAFE.test(s);
	if(!needsQuote)return{text:s,quoted:false};
	if(s.includes("'")&&!/["$\\x60\\\\]/.test(s)){
		return{text:'"'+s+'"',quoted:true};
	}
	return{text:"'"+s.replace(/'/g,"'\\\\''")+"'",quoted:true};
};

const quoteCStyle=(s)=>{
	let out='"';
	for(let i=0;i<s.length;i++){
		const c=s.charCodeAt(i);
		if(c===0x22)out+='\\\\"';
		else if(c===0x5c)out+="\\\\\\\\";
		else if(c===0x0a)out+="\\\\n";
		else if(c===0x0d)out+="\\\\r";
		else if(c===0x09)out+="\\\\t";
		else if(c<0x20||c===0x7f)out+="\\\\"+c.toString(8).padStart(3,"0");
		else out+=s[i];
	}
	return out+'"';
};

const formatMode=(st)=>{
	const ft=fileTypeBits(st);
	const m=(st.rawMode??st.mode??(st.isDirectory?0o755:0o644))&0o7777;
	const t=ft===0o120000?"l":ft===0o040000?"d":ft===0o010000?"p":ft===0o140000?"s":ft===0o060000?"b":ft===0o020000?"c":"-";
	const chars=["r","w","x","r","w","x","r","w","x"];
	let p="";
	for(let i=0;i<9;i++)p+=(m&(256>>i))?chars[i]:"-";
	if(m&0o4000)p=p.slice(0,2)+(m&0o100?"s":"S")+p.slice(3);
	if(m&0o2000)p=p.slice(0,5)+(m&0o010?"s":"S")+p.slice(6);
	if(m&0o1000)p=p.slice(0,8)+(m&0o001?"t":"T");
	return t+p;
};

const formatHumanSize=(bytes)=>{
	if(bytes<1024)return String(bytes);
	const units=["K","M","G","T","P"];
	let v=bytes/1024,u=0;
	while(v>=1024&&u<units.length-1){v/=1024;u++;}
	if(v<10){
		const rounded=Math.ceil(v*10)/10;
		return rounded>=10?Math.round(rounded)+units[u]:rounded.toFixed(1)+units[u];
	}
	return Math.ceil(v)+units[u];
};

const MONTHS=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const formatDate=(mtime)=>{
	const d=mtime instanceof Date&&!Number.isNaN(mtime.getTime())?mtime:new Date(0);
	const mon=MONTHS[d.getMonth()];
	const day=String(d.getDate()).padStart(2," ");
	const now=Date.now();
	const diff=now-d.getTime();
	const sixMonths=180*24*60*60*1000;
	if(diff>sixMonths||diff<-3600000){
		return mon+" "+day+" "+String(d.getFullYear()).padStart(5," ");
	}
	const hh=String(d.getHours()).padStart(2,"0");
	const mm=String(d.getMinutes()).padStart(2,"0");
	return mon+" "+day+" "+hh+":"+mm;
};

const classifySuffix=(st,onlySlash)=>{
	const ft=fileTypeBits(st);
	if(st.isDirectory||ft===0o040000)return"/";
	if(onlySlash)return"";
	if(st.isSymbolicLink||ft===0o120000)return"@";
	if(ft===0o010000)return"|";
	if(ft===0o140000)return"=";
	const perm=(st.rawMode??st.mode??0)&0o777;
	if((perm&0o111)!==0)return"*";
	return"";
};

const ownerName=(id)=>id===0?"root":id===1000||id===undefined?"user":String(id);

const localeCollator=typeof Intl!=="undefined"&&Intl.Collator
	?new Intl.Collator("en-US",{sensitivity:"variant",ignorePunctuation:true})
	:null;

const makeNameComparator=(env)=>{
	const loc=envGet(env,"LC_ALL")||envGet(env,"LC_COLLATE")||envGet(env,"LANG")||"";
	if(loc==="C"||loc==="POSIX"){
		return(a,b)=>(a<b?-1:a>b?1:0);
	}
	if(localeCollator){
		return(a,b)=>{
			if(a===b)return 0;
			if(a===".")return -1;
			if(b===".")return 1;
			if(a==="..")return -1;
			if(b==="..")return 1;
			const c=localeCollator.compare(a,b);
			return c!==0?c:(a<b?-1:1);
		};
	}
	return(a,b)=>{
		const al=a.toLowerCase(),bl=b.toLowerCase();
		if(al!==bl)return al<bl?-1:1;
		return a<b?-1:a>b?1:0;
	};
};

const formatColumns=(items,width,horizontal)=>{
	if(items.length===0)return"";
	if(items.length===1||width<=0){
		return items.map(it=>it.rendered).join("\\n")+"\\n";
	}
	const n=items.length;
	const maxCols=Math.min(n,Math.max(1,Math.floor((width+2)/3)));
	let bestCols=1,bestRows=n,bestWidths=[0];
	for(let cols=maxCols;cols>=1;cols--){
		const rows=Math.ceil(n/cols);
		const colWidths=new Array(cols).fill(0);
		if(horizontal){
			for(let i=0;i<n;i++){
				const c=i%cols;
				if(items[i].width>colWidths[c])colWidths[c]=items[i].width;
			}
		}else{
			for(let i=0;i<n;i++){
				const c=Math.floor(i/rows);
				if(items[i].width>colWidths[c])colWidths[c]=items[i].width;
			}
		}
		// Trim trailing empty columns if n < rows * cols
		let activeCols=cols;
		while(activeCols>1&&colWidths[activeCols-1]===0)activeCols--;
		let total=0;
		for(let c=0;c<activeCols;c++)total+=colWidths[c];
		total+=(activeCols-1)*2;
		if(total<=width||cols===1){
			bestCols=activeCols;
			bestRows=rows;
			bestWidths=colWidths;
			break;
		}
	}
	if(bestCols===1){
		return items.map(it=>it.rendered).join("\\n")+"\\n";
	}
	const lines=[];
	for(let r=0;r<bestRows;r++){
		let line="";
		const rowCells=[];
		for(let c=0;c<bestCols;c++){
			const idx=horizontal?(r*bestCols+c):(c*bestRows+r);
			if(idx<n)rowCells.push({item:items[idx],col:c});
		}
		for(let k=0;k<rowCells.length;k++){
			const{item,col}=rowCells[k];
			line+=item.rendered;
			if(k<rowCells.length-1){
				line+=" ".repeat(bestWidths[col]-item.width+2);
			}
		}
		lines.push(line);
	}
	return lines.join("\\n")+"\\n";
};

const LS_HELP=[
	"Usage: ls [OPTION]... [FILE]...",
	"List information about the FILEs (the current directory by default).",
	"",
	"  -a, --all                  do not ignore entries starting with .",
	"  -A, --almost-all           do not list implied . and ..",
	"  -C                         list entries by columns",
	"      --color[=WHEN]         color the output WHEN; 'always', 'auto', or 'never'",
	"  -d, --directory            list directories themselves, not their contents",
	"  -F, --classify             append indicator (one of */=>@|) to entries",
	"      --group-directories-first  group directories before files",
	"  -h, --human-readable       with -l, print sizes like 1K 234M 2G etc.",
	"  -i, --inode                print the index number of each file",
	"  -l                         use a long listing format",
	"  -N, --literal              print entry names without quoting",
	"  -p                         append / indicator to directories",
	"  -Q, --quote-name           enclose entry names in double quotes",
	"  -r, --reverse              reverse order while sorting",
	"  -R, --recursive            list subdirectories recursively",
	"  -S                         sort by file size, largest first",
	"  -t                         sort by time, newest first",
	"  -U                         do not sort; list entries in directory order",
	"  -w, --width=COLS           set output width to COLS. 0 means no limit",
	"  -x                         list entries by lines instead of by columns",
	"  -1                         list one file per line",
	"      --help                 display this help and exit",
	"",
].join("\\n");

vibeLsCommand={
	name:"ls",
	trusted:false,
	async execute(args,ctx){
		let showAll=false,showAlmostAll=false,longFormat=false,humanReadable=false;
		let recursive=false,reverse=false,sortBySize=false,sortByTime=false,unsorted=false;
		let classify=false,slashDirs=false,directoryOnly=false,showInode=false;
		let groupDirsFirst=false,literal=false,quoteName=false;
		let layoutMode=null; // "1" | "C" | "x" | null (auto)
		let colorMode="auto";
		let widthOverride=null;
		const paths=[];
		let stopOpts=false;

		for(let i=0;i<args.length;i++){
			const arg=args[i];
			if(stopOpts||!arg.startsWith("-")||arg==="-"){
				paths.push(arg);
				continue;
			}
			if(arg==="--"){stopOpts=true;continue;}
			if(arg==="--help")return{stdout:LS_HELP,stderr:"",exitCode:0};
			if(arg.startsWith("--")){
				if(arg==="--all")showAll=true;
				else if(arg==="--almost-all")showAlmostAll=true;
				else if(arg==="--human-readable")humanReadable=true;
				else if(arg==="--recursive")recursive=true;
				else if(arg==="--reverse")reverse=true;
				else if(arg==="--classify")classify=true;
				else if(arg==="--directory")directoryOnly=true;
				else if(arg==="--inode")showInode=true;
				else if(arg==="--literal")literal=true;
				else if(arg==="--quote-name")quoteName=true;
				else if(arg==="--group-directories-first")groupDirsFirst=true;
				else if(arg==="--color"||arg==="--colour"){colorMode="always";}
				else if(arg.startsWith("--color=")||arg.startsWith("--colour=")){
					const eq=arg.indexOf("=");
					const res=parseColorWhen(arg.slice(eq+1),"ls");
					if(!res.ok)return{stdout:"",stderr:res.error,exitCode:2};
					colorMode=res.mode;
				}else if(arg.startsWith("--width=")){
					const v=Number(arg.slice(8));
					if(!Number.isFinite(v)||v<0)return{stdout:"",stderr:"ls: invalid line width: '"+arg.slice(8)+"'\\n",exitCode:2};
					widthOverride=Math.floor(v);
				}else if(arg==="--width"&&i+1<args.length){
					const raw=args[++i],v=Number(raw);
					if(!Number.isFinite(v)||v<0)return{stdout:"",stderr:"ls: invalid line width: '"+raw+"'\\n",exitCode:2};
					widthOverride=Math.floor(v);
				}else{
					return{stdout:"",stderr:"ls: unrecognized option '"+arg+"'\\n",exitCode:2};
				}
				continue;
			}
			for(let j=1;j<arg.length;j++){
				const f=arg[j];
				if(f==="a")showAll=true;
				else if(f==="A")showAlmostAll=true;
				else if(f==="l"){longFormat=true;layoutMode="1";}
				else if(f==="h")humanReadable=true;
				else if(f==="R")recursive=true;
				else if(f==="r")reverse=true;
				else if(f==="S"){sortBySize=true;sortByTime=false;}
				else if(f==="t"){sortByTime=true;sortBySize=false;}
				else if(f==="U")unsorted=true;
				else if(f==="F")classify=true;
				else if(f==="p")slashDirs=true;
				else if(f==="d")directoryOnly=true;
				else if(f==="i")showInode=true;
				else if(f==="N")literal=true;
				else if(f==="Q")quoteName=true;
				else if(f==="1"){layoutMode="1";longFormat=false;}
				else if(f==="C"){layoutMode="C";longFormat=false;}
				else if(f==="x"){layoutMode="x";longFormat=false;}
				else if(f==="w"){
					const raw=j+1<arg.length?arg.slice(j+1):args[++i];
					const v=Number(raw);
					if(raw===undefined||!Number.isFinite(v)||v<0)return{stdout:"",stderr:"ls: invalid line width: '"+(raw??"")+"'\\n",exitCode:2};
					widthOverride=Math.floor(v);
					break;
				}else{
					return{stdout:"",stderr:"ls: invalid option -- '"+f+"'\\n",exitCode:2};
				}
			}
		}

		if(paths.length===0)paths.push(".");

		const isTty=Boolean(ctx.vibeStdoutTty);
		const useColor=shouldColor(colorMode,ctx);
		const palette=useColor?parseLsColors(envGet(ctx.env,"LS_COLORS")):null;
		const termWidth=widthOverride!==null?widthOverride:(typeof ctx.vibeWinCols==="function"?ctx.vibeWinCols():80);
		const useShellQuote=isTty&&!literal&&!quoteName;
		const nameCmp=makeNameComparator(ctx.env);

		const statEntry=async(name,fullPath)=>{
			const st=await ctx.fs.lstat(fullPath);
			let targetStat=null,brokenLink=false,linkTarget=null;
			if(st.isSymbolicLink){
				try{linkTarget=await ctx.fs.readlink(fullPath);}catch{}
				try{targetStat=await ctx.fs.stat(fullPath);}catch{brokenLink=true;}
			}
			return{name,fullPath,st,targetStat,brokenLink,linkTarget};
		};

		const sortEntries=(entries)=>{
			if(unsorted)return entries;
			entries.sort((a,b)=>{
				if(groupDirsFirst){
					const ad=a.st.isDirectory||(a.st.isSymbolicLink&&a.targetStat?.isDirectory)?1:0;
					const bd=b.st.isDirectory||(b.st.isSymbolicLink&&b.targetStat?.isDirectory)?1:0;
					if(ad!==bd)return bd-ad;
				}
				let c=0;
				if(sortBySize){
					c=(b.st.size??0)-(a.st.size??0);
				}else if(sortByTime){
					const at=a.st.mtime instanceof Date?a.st.mtime.getTime():0;
					const bt=b.st.mtime instanceof Date?b.st.mtime.getTime():0;
					c=bt-at;
				}
				if(c===0)c=nameCmp(a.name,b.name);
				return reverse?-c:c;
			});
			return entries;
		};

		const renderEntryList=(entries,isDirListing)=>{
			if(entries.length===0)return longFormat&&isDirListing?"total 0\\n":"";
			const formatted=entries.map(e=>{
				let display=e.name,quoted=false;
				if(quoteName){display=quoteCStyle(e.name);quoted=true;}
				else if(useShellQuote){
					const q=quoteShell(e.name);
					display=q.text;
					quoted=q.quoted;
				}
				const suffix=(classify||slashDirs)?classifySuffix(e.st,!classify):""
				const inoPrefix=showInode?String(e.st.ino??0)+" ":"";
				return{e,display,quoted,suffix,inoPrefix};
			});
			const anyQuoted=useShellQuote&&formatted.some(f=>f.quoted);

			if(longFormat){
				const rows=formatted.map(f=>{
					const st=f.e.st;
					const mode=formatMode(st);
					const nlink=String(st.nlink??1);
					const user=ownerName(st.uid);
					const group=ownerName(st.gid);
					const size=humanReadable?formatHumanSize(st.size??0):String(st.size??0);
					const date=formatDate(st.mtime);
					const ino=showInode?String(st.ino??0):"";
					return{f,mode,nlink,user,group,size,date,ino};
				});
				const wIno=showInode?Math.max(...rows.map(r=>r.ino.length)):0;
				const wLink=Math.max(...rows.map(r=>r.nlink.length));
				const wUser=Math.max(...rows.map(r=>r.user.length));
				const wGroup=Math.max(...rows.map(r=>r.group.length));
				const wSize=Math.max(...rows.map(r=>r.size.length));
				let out="";
				if(isDirListing){
					let blocks=0;
					for(const e of entries)blocks+=Math.ceil((e.st.size??0)/1024);
					out+="total "+blocks+"\\n";
				}
				for(const r of rows){
					const lead=anyQuoted&&!r.f.quoted?" ":"";
					let nameOut=r.f.display;
					if(palette){
						const code=colorCodeFor(r.f.e.name,r.f.e.st,palette,r.f.e.brokenLink,r.f.e.targetStat);
						nameOut=wrapColor(code,nameOut);
					}
					let arrow="";
					if(r.f.e.st.isSymbolicLink&&r.f.e.linkTarget!==null){
						let tgt=r.f.e.linkTarget;
						if(useShellQuote)tgt=quoteShell(tgt).text;
						else if(quoteName)tgt=quoteCStyle(tgt);
						if(palette){
							const tCode=r.f.e.brokenLink
								?(palette.types.or||"40;31;01")
								:(r.f.e.targetStat?colorCodeFor(r.f.e.linkTarget,r.f.e.targetStat,palette,false,null):"");
							tgt=wrapColor(tCode,tgt);
						}
						arrow=" -> "+tgt;
					}
					const inoStr=showInode?r.ino.padStart(wIno)+" ":"";
					out+=inoStr+r.mode+" "+r.nlink.padStart(wLink)+" "+r.user.padEnd(wUser)+" "+r.group.padEnd(wGroup)+" "+r.size.padStart(wSize)+" "+r.date+" "+lead+nameOut+r.f.suffix+arrow+"\\n";
				}
				return out;
			}

			const wIno=showInode?Math.max(...formatted.map(f=>String(f.e.st.ino??0).length)):0;
			const cells=formatted.map(f=>{
				const lead=anyQuoted&&!f.quoted?" ":"";
				const inoStr=showInode?String(f.e.st.ino??0).padStart(wIno)+" ":"";
				let nameOut=f.display;
				if(palette){
					const code=colorCodeFor(f.e.name,f.e.st,palette,f.e.brokenLink,f.e.targetStat);
					nameOut=wrapColor(code,nameOut);
				}
				const rendered=inoStr+lead+nameOut+f.suffix;
				const width=inoStr.length+lead.length+f.display.length+f.suffix.length;
				return{rendered,width};
			});

			const useCols=layoutMode==="C"||layoutMode==="x"||(layoutMode===null&&isTty);
			if(!useCols){
				return cells.map(c=>c.rendered).join("\\n")+"\\n";
			}
			return formatColumns(cells,termWidth,layoutMode==="x");
		};

		const listDirectory=async(displayPath,fullPath,showHeader)=>{
			let names;
			try{
				if(typeof ctx.fs.readdirWithFileTypes==="function"){
					const dirents=await ctx.fs.readdirWithFileTypes(fullPath);
					names=dirents.map(d=>typeof d==="string"?d:d.name);
				}else{
					names=await ctx.fs.readdir(fullPath);
				}
			}catch(err){
				return{stdout:"",stderr:"ls: cannot open directory '"+displayPath+"': "+(err&&err.message?err.message:"Permission denied")+"\\n",exitCode:2};
			}
			const filtered=[];
			if(showAll){
				if(!names.includes("."))filtered.push(".");
				if(!names.includes(".."))filtered.push("..");
			}
			for(const n of names){
				if(!showAll&&!showAlmostAll&&n.startsWith("."))continue;
				if(showAlmostAll&&!showAll&&(n==="."||n===".."))continue;
				filtered.push(n);
			}
			const entries=[];
			for(const n of filtered){
				const ep=n==="."?fullPath:(n===".."?ctx.fs.resolvePath(fullPath,".."):(fullPath==="/"?"/"+n:fullPath+"/"+n));
				try{
					entries.push(await statEntry(n,ep));
				}catch{}
			}
			sortEntries(entries);
			let stdout="";
			let stderr="";
			let exitCode=0;
			if(showHeader){
				const hdr=useShellQuote?quoteShell(displayPath).text:displayPath;
				stdout+=hdr+":\\n";
			}
			stdout+=renderEntryList(entries,true);
			if(recursive){
				for(const e of entries){
					if(e.name==="."||e.name==="..")continue;
					if(e.st.isDirectory&&!e.st.isSymbolicLink){
						const subDisplay=displayPath.endsWith("/")?displayPath+e.name:displayPath+"/"+e.name;
						const sub=await listDirectory(subDisplay,e.fullPath,true);
						if(stdout&&!stdout.endsWith("\\n\\n"))stdout+="\\n";
						stdout+=sub.stdout;
						stderr+=sub.stderr;
						if(sub.exitCode!==0)exitCode=sub.exitCode;
					}
				}
			}
			return{stdout,stderr,exitCode};
		};

		let stdout="",stderr="",exitCode=0;
		const fileOperands=[];
		const dirOperands=[];

		for(const p of paths){
			const fullPath=ctx.fs.resolvePath(ctx.cwd,p);
			let lst;
			try{lst=await ctx.fs.lstat(fullPath);}catch{
				stderr+="ls: cannot access '"+p+"': No such file or directory\\n";
				exitCode=2;
				continue;
			}
			if(directoryOnly){
				fileOperands.push(await statEntry(p,fullPath));
				continue;
			}
			if(lst.isDirectory){
				dirOperands.push({displayPath:p,fullPath});
			}else if(lst.isSymbolicLink&&!longFormat&&!p.endsWith("/")){
				let targetSt=null;
				try{targetSt=await ctx.fs.stat(fullPath);}catch{}
				if(targetSt&&targetSt.isDirectory){
					dirOperands.push({displayPath:p,fullPath});
				}else{
					fileOperands.push(await statEntry(p,fullPath));
				}
			}else if(lst.isSymbolicLink&&p.endsWith("/")){
				let targetSt=null;
				try{targetSt=await ctx.fs.stat(fullPath);}catch{}
				if(targetSt&&targetSt.isDirectory){
					dirOperands.push({displayPath:p,fullPath});
				}else{
					stderr+="ls: cannot access '"+p+"': Not a directory\\n";
					exitCode=2;
				}
			}else{
				fileOperands.push(await statEntry(p,fullPath));
			}
		}

		if(fileOperands.length>0){
			sortEntries(fileOperands);
			stdout+=renderEntryList(fileOperands,false);
		}
		const multiHeaders=paths.length>1||recursive;
		for(let i=0;i<dirOperands.length;i++){
			if((fileOperands.length>0||i>0)&&stdout&&!stdout.endsWith("\\n\\n"))stdout+="\\n";
			const res=await listDirectory(dirOperands[i].displayPath,dirOperands[i].fullPath,multiHeaders);
			stdout+=res.stdout;
			stderr+=res.stderr;
			if(res.exitCode!==0)exitCode=res.exitCode;
		}
		return{stdout,stderr,exitCode};
	}
};

// Escape regex metacharacters for -F fixed strings.
const escapeRegExp=(s)=>s.replace(/[.*+?^$()|[\\]\\\\]/g,"\\\\$&");

// Translate basic regular expression (BRE) to JS RegExp source for highlight.
const breToJs=(pat)=>{
	let out="";
	for(let i=0;i<pat.length;i++){
		const ch=pat[i];
		if(ch==="\\\\"&&i+1<pat.length){
			const nx=pat[++i];
			if(nx==="("||nx===")"||nx==="+"||nx==="?"||nx==="|"||nx==="{"||nx==="}")out+=nx;
			else out+="\\\\"+nx;
		}else if(ch==="("||ch===")"||ch==="+"||ch==="?"||ch==="|"||ch==="{"||ch==="}"){
			out+="\\\\"+ch;
		}else{
			out+=ch;
		}
	}
	return out;
};

const buildHighlightRegex=(patterns,opts)=>{
	if(patterns.length===0)return null;
	const parts=patterns.map(p=>{
		let src=opts.fixedStrings?escapeRegExp(p):(opts.extendedRegex||opts.perlRegex?p:breToJs(p));
		if(opts.wholeWord)src="\\\\b(?:"+src+")\\\\b";
		if(opts.lineRegexp)src="^(?:"+src+")$";
		return src;
	});
	try{
		return new RegExp(parts.join("|"),opts.ignoreCase?"gi":"g");
	}catch{
		return null;
	}
};

const highlightMatches=(line,re)=>{
	if(!re)return line;
	re.lastIndex=0;
	let out="",last=0,m;
	while((m=re.exec(line))!==null){
		if(m[0].length===0){
			if(re.lastIndex<line.length)re.lastIndex++;
			else break;
			continue;
		}
		out+=line.slice(last,m.index)+ESC+"[01;31m"+m[0]+RESET;
		last=m.index+m[0].length;
	}
	return out+line.slice(last);
};

const colorizeGrepOutput=(stdout,info)=>{
	if(!stdout)return stdout;
	const trailingNl=stdout.endsWith("\\n");
	const lines=trailingNl?stdout.slice(0,-1).split("\\n"):stdout.split("\\n");
	const colored=lines.map(line=>{
		if(info.filesOnly){
			return ESC+"[35m"+line+RESET;
		}
		if(line==="--"&&info.hasContext){
			return ESC+"[36m--"+RESET;
		}
		if(info.countOnly){
			if(info.hasFilename){
				const idx=line.lastIndexOf(":");
				if(idx>=0){
					return ESC+"[35m"+line.slice(0,idx)+RESET+ESC+"[36m:"+RESET+line.slice(idx+1);
				}
			}
			return line;
		}
		let rest=line,prefix="",isContextLine=false;
		if(info.hasFilename&&info.showLineNumbers){
			const m=/^([^:\\n]+?)([:-])(\\d+)([:-])(.*)$/.exec(rest);
			if(m){
				isContextLine=m[2]==="-"&&m[4]==="-";
				prefix=ESC+"[35m"+m[1]+RESET+ESC+"[36m"+m[2]+RESET+ESC+"[32m"+m[3]+RESET+ESC+"[36m"+m[4]+RESET;
				rest=m[5];
			}
		}else if(info.hasFilename){
			const m=/^([^:\\n]+?)([:-])(.*)$/.exec(rest);
			if(m){
				isContextLine=m[2]==="-";
				prefix=ESC+"[35m"+m[1]+RESET+ESC+"[36m"+m[2]+RESET;
				rest=m[3];
			}
		}else if(info.showLineNumbers){
			const m=/^(\\d+)([:-])(.*)$/.exec(rest);
			if(m){
				isContextLine=m[2]==="-";
				prefix=ESC+"[32m"+m[1]+RESET+ESC+"[36m"+m[2]+RESET;
				rest=m[3];
			}
		}
		if(info.invertMatch||isContextLine)return prefix+rest;
		return prefix+highlightMatches(rest,info.regex);
	});
	return colored.join("\\n")+(trailingNl?"\\n":"");
};

const runGrepBase=(args,ctx)=>typeof init_grep==="function"?(init_grep(),grepCommand).execute(args,ctx):ctx.__vibeGrepBase(args,ctx);

vibeGrepCommand={
	name:"grep",
	trusted:false,
	async execute(args,ctx){
		let colorMode="auto";
		const passArgs=[];
		let ignoreCase=false,showLineNumbers=false,invertMatch=false,countOnly=false;
		let filesWithMatches=false,filesWithoutMatch=false,recursive=false;
		let wholeWord=false,lineRegexp=false,extendedRegex=false,perlRegex=false;
		let fixedStrings=false,noFilename=false,withFilename=false,quietMode=false;
		let hasContext=false;
		const patterns=[],files=[];
		let stopOpts=false;

		for(let i=0;i<args.length;i++){
			const arg=args[i];
			if(stopOpts||!arg.startsWith("-")||arg==="-"){
				if(patterns.length===0)patterns.push(arg);
				else files.push(arg);
				passArgs.push(arg);
				continue;
			}
			if(arg==="--"){stopOpts=true;passArgs.push(arg);continue;}
			if(arg==="--help")return runGrepBase(args,ctx);
			if(arg==="--color"||arg==="--colour"){colorMode="always";continue;}
			if(arg.startsWith("--color=")||arg.startsWith("--colour=")){
				const eq=arg.indexOf("=");
				const res=parseColorWhen(arg.slice(eq+1),"grep");
				if(!res.ok)return{stdout:"",stderr:res.error,exitCode:2};
				colorMode=res.mode;
				continue;
			}
			if(arg==="-e"&&i+1<args.length){
				patterns.push(args[++i]);
				passArgs.push("-e",args[i]);
				continue;
			}
			if(arg==="-H"||arg==="--with-filename"){withFilename=true;noFilename=false;continue;}
			if(arg==="-m"&&i+1<args.length){passArgs.push(arg,args[++i]);continue;}
			if((arg==="-A"||arg==="-B"||arg==="-C")&&i+1<args.length){hasContext=true;passArgs.push(arg,args[++i]);continue;}
			if(/^-[ABC]\\d+$/.test(arg)){hasContext=true;passArgs.push(arg);continue;}
			if(arg.startsWith("--include=")||arg.startsWith("--exclude=")||arg.startsWith("--exclude-dir=")||arg.startsWith("--max-count=")||/^-m\\d+$/.test(arg)){
				passArgs.push(arg);
				continue;
			}
			if(arg.startsWith("--")){
				if(arg==="--ignore-case")ignoreCase=true;
				else if(arg==="--line-number")showLineNumbers=true;
				else if(arg==="--invert-match")invertMatch=true;
				else if(arg==="--count")countOnly=true;
				else if(arg==="--files-with-matches")filesWithMatches=true;
				else if(arg==="--files-without-match")filesWithoutMatch=true;
				else if(arg==="--recursive")recursive=true;
				else if(arg==="--word-regexp")wholeWord=true;
				else if(arg==="--line-regexp")lineRegexp=true;
				else if(arg==="--extended-regexp")extendedRegex=true;
				else if(arg==="--perl-regexp")perlRegex=true;
				else if(arg==="--fixed-strings")fixedStrings=true;
				else if(arg==="--no-filename"){noFilename=true;withFilename=false;}
				else if(arg==="--quiet"||arg==="--silent")quietMode=true;
				passArgs.push(arg);
				continue;
			}
			let filteredShort="";
			for(let j=1;j<arg.length;j++){
				const f=arg[j];
				if(f==="H"){withFilename=true;noFilename=false;continue;}
				if(f==="i")ignoreCase=true;
				else if(f==="n")showLineNumbers=true;
				else if(f==="v")invertMatch=true;
				else if(f==="c")countOnly=true;
				else if(f==="l")filesWithMatches=true;
				else if(f==="L")filesWithoutMatch=true;
				else if(f==="r"||f==="R")recursive=true;
				else if(f==="w")wholeWord=true;
				else if(f==="x")lineRegexp=true;
				else if(f==="E")extendedRegex=true;
				else if(f==="P")perlRegex=true;
				else if(f==="F")fixedStrings=true;
				else if(f==="h"){noFilename=true;withFilename=false;}
				else if(f==="q")quietMode=true;
				filteredShort+=f;
			}
			if(filteredShort)passArgs.push("-"+filteredShort);
		}

		const res=await runGrepBase(passArgs,ctx);
		if(quietMode||!res.stdout)return res;

		const hasGlob=files.some(f=>f.includes("*")||f.includes("?")||f.includes("["));
		const baseHasFilename=(files.length>1||recursive||hasGlob)&&!noFilename;
		let stdout=res.stdout;
		if(withFilename&&!baseHasFilename&&files.length===1&&!filesWithMatches&&!filesWithoutMatch){
			const fname=files[0];
			const trailing=stdout.endsWith("\\n");
			const lines=(trailing?stdout.slice(0,-1):stdout).split("\\n");
			stdout=lines.map(l=>l==="--"&&hasContext?l:fname+":"+l).join("\\n")+(trailing?"\\n":"");
		}

		if(!shouldColor(colorMode,ctx))return{...res,stdout};

		const regex=buildHighlightRegex(patterns,{fixedStrings,extendedRegex,perlRegex,ignoreCase,wholeWord,lineRegexp});
		const colored=colorizeGrepOutput(stdout,{
			filesOnly:filesWithMatches||filesWithoutMatch,
			countOnly,
			hasFilename:baseHasFilename||(withFilename&&files.length===1),
			showLineNumbers,
			invertMatch,
			hasContext,
			regex,
		});
		return{...res,stdout:colored};
	}
};

vibeEgrepCommand={
	name:"egrep",
	trusted:false,
	async execute(args,ctx){return vibeGrepCommand.execute(["-E",...args],ctx);}
};

vibeFgrepCommand={
	name:"fgrep",
	trusted:false,
	async execute(args,ctx){return vibeGrepCommand.execute(["-F",...args],ctx);}
};

const colorizeDiffOutput=(stdout)=>{
	if(!stdout)return stdout;
	const trailingNl=stdout.endsWith("\\n");
	const lines=trailingNl?stdout.slice(0,-1).split("\\n"):stdout.split("\\n");
	const colored=lines.map(line=>{
		if(line.startsWith("---")||line.startsWith("+++")||line.startsWith("Index:")||line.startsWith("===")){
			return ESC+"[1m"+line+RESET;
		}
		if(line.startsWith("@@")){
			const end=line.indexOf("@@",2);
			if(end>0){
				return ESC+"[36m"+line.slice(0,end+2)+RESET+line.slice(end+2);
			}
			return ESC+"[36m"+line+RESET;
		}
		if(line.startsWith("-"))return ESC+"[31m"+line+RESET;
		if(line.startsWith("+"))return ESC+"[32m"+line+RESET;
		return line;
	});
	return colored.join("\\n")+(trailingNl?"\\n":"");
};

const runDiffBase=(args,ctx)=>typeof init_diff==="function"?(init_diff(),diffCommand).execute(args,ctx):ctx.__vibeDiffBase(args,ctx);

vibeDiffCommand={
	name:"diff",
	trusted:false,
	async execute(args,ctx){
		let colorMode="auto";
		let briefOrSame=false;
		const passArgs=[];
		for(let i=0;i<args.length;i++){
			const arg=args[i];
			if(arg==="--help")return runDiffBase(args,ctx);
			if(arg==="--color"||arg==="--colour"){colorMode="always";continue;}
			if(arg.startsWith("--color=")||arg.startsWith("--colour=")){
				const eq=arg.indexOf("=");
				const res=parseColorWhen(arg.slice(eq+1),"diff");
				if(!res.ok)return{stdout:"",stderr:res.error,exitCode:2};
				colorMode=res.mode;
				continue;
			}
			if(arg==="-q"||arg==="--brief"||arg==="-s"||arg==="--report-identical-files")briefOrSame=true;
			passArgs.push(arg);
		}
		const res=await runDiffBase(passArgs,ctx);
		if(!res.stdout||briefOrSame||!shouldColor(colorMode,ctx))return res;
		return{...res,stdout:colorizeDiffOutput(res.stdout)};
	}
};
})();
`;

export interface DshCommandResult {
	stdout: string;
	stderr: string;
	exitCode: number;
}

export interface DshCommand {
	name: string;
	trusted: boolean;
	execute(args: string[], ctx: unknown): Promise<DshCommandResult>;
}

export interface DshCliCommands {
	ls: DshCommand;
	grep: DshCommand;
	egrep: DshCommand;
	fgrep: DshCommand;
	diff: DshCommand;
}

// Evaluate DSH_CLI_PRELUDE in an isolated function scope for unit tests.
export function evaluateDshCli(): DshCliCommands {
	const fn = new Function(
		DSH_CLI_PRELUDE +
			'\nreturn { ls: vibeLsCommand, grep: vibeGrepCommand, egrep: vibeEgrepCommand, fgrep: vibeFgrepCommand, diff: vibeDiffCommand };'
	);
	return fn() as DshCliCommands;
}

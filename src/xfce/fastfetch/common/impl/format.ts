// fastfetch 2.71.0 src/common/impl/format.c. Non-Lua format parser.
type Args = Record<string,unknown>;
export interface FormatOptions {pipe:boolean;env:Readonly<Record<string,string|undefined>>;constants?:readonly string[]}
const colors:Record<string,string>={black:'30',red:'31',green:'32',yellow:'33',blue:'34',magenta:'35',cyan:'36',white:'37',default:'39',light_black:'90',light_red:'91',light_green:'92',light_yellow:'93',light_blue:'94',light_magenta:'95',light_cyan:'96',light_white:'97',bold:'1',italic:'3',underline:'4',reset:'0'};
export function ffParseColor(s:string):string {
	return s.split(';').map(part=>colors[part.toLowerCase()]??part).join(';');
}
function formatArgSet(value:unknown):boolean {
	return typeof value==='number'?value>0: Array.isArray(value)?value.length>0:!!value;
}
function appendArg(value:unknown):string {
	return value==null?'':Array.isArray(value)?value.join(', '):String(value);
}
function getArgumentIndex(value:string,names:string[]):number {
	if(!value)return 0;
	if(/^\d+$/.test(value))return +value<=names.length?+value:-1;
	const index=names.findIndex(name=>name.toLowerCase()===value.toLowerCase());
	return index<0?-1:index+1;
}
function findConditionalEnd(source:string,i:number,marker:string,names:string[]):number {
	let depth=0;
	for(++i;i<source.length;i++){
		if(source[i]!=='{')continue;
		if(source[++i]==='{')continue;
		const end=source.indexOf('}',i);
		if(end<0)return source.length;
		const value=source.slice(i,end);
		if(value[0]===marker){
			if(value.length===1){if(depth===0)return end;depth--;}
			else if(getArgumentIndex(value.slice(1),names)>0)depth++;
		}
		i=end;
	}
	return source.length;
}
const CSI=/^\x1b\[[0-?]*[ -/]*[@-~]/;
function skipAnsiEscape(value:string):[string,string,string] {
	let prefix='',suffix='';
	for(let m;(m=CSI.exec(value));){prefix+=m[0];value=value.slice(m[0].length);}
	if(prefix)for(;;){
		const start=value.lastIndexOf('\x1b');
		if(start<0||CSI.exec(value.slice(start))?.[0]!==value.slice(start))break;
		suffix=value.slice(start)+suffix;value=value.slice(0,start);
	}
	return [prefix,value,suffix];
}
const int32=(s:string)=>Math.min(2147483647,Math.max(-2147483648,Number(s)));
export function ffParseFormatString(source:string,args:Args,options:FormatOptions):string {
	const names=Object.keys(args),values=Object.values(args);
	let out='',counter=0,ifs=0,notIfs=0;
	for(let i=0;i<source.length;i++){
		if(source[i]!=='{'){out+=source[i];continue;}
		if(++i>=source.length){out+='{';break;}
		if(source[i]==='{'){out+='{';continue;}
		const end=source.indexOf('}',i),value=source.slice(i,end<0?undefined:end);
		i=end<0?source.length:end;
		const invalid='{'+value+(end<0?'':'}'),first=value[0];
		if(value.length===1){
			if(first==='-')break;
			if(first==='?'){if(ifs)ifs--;else out+=invalid;continue;}
			if(first==='/'){if(notIfs)notIfs--;else out+=invalid;continue;}
			if(first==='#'){if(!options.pipe)out+='\x1b[m';continue;}
		}
		if(first==='?'||first==='/'){
			const index=getArgumentIndex(value.slice(1),names);
			if(index<1){out+=invalid;continue;}
			if(formatArgSet(values[index-1])===(first==='?')){if(first==='?')ifs++;else notIfs++;}
			else i=findConditionalEnd(source,i,first,names);
			continue;
		}
		if(first==='#'){if(!options.pipe)out+='\x1b['+ffParseColor(value.slice(1))+'m';continue;}
		if(first==='$'){
			const key=value.slice(1);
			let result:string|undefined;
			if(/^[+-]?\d+$/.test(key)){const index=int32(key);result=options.constants?.[index<0?options.constants.length+index:index-1];}
			else result=options.env[key];
			out+=result??invalid;continue;
		}
		const m=/^([^:<>|~]*)([:<>|~])?(.*)$/.exec(value)!;
		let index=getArgumentIndex(m[1],names);if(index===0)index=++counter;
		if(index<1||index>names.length){out+=invalid;continue;}
		let str=appendArg(values[index-1]);
		if(!m[2]){out+=str;continue;}
		const [prefix,body,suffix]=skipAnsiEscape(str);str=body;
		const sep=m[2],param=m[3];
		if(sep==='~'){
			if(!/^[+-]?\d*(?:,[+-]?\d*)?$/.test(param)){out+=prefix+suffix+invalid;continue;}
			const [a,b]=param.split(',');
			let start=int32(a),end=b===undefined?str.length:int32(b);
			if(start<0)start=str.length+start;if(end<0)end=str.length+end;
			out+=prefix+(start>=0&&start<str.length&&end>start?str.slice(start,end):'')+suffix;continue;
		}
		if(!/^[+-]?\d*$/.test(param)){out+=invalid;continue;}
		const n=int32(param),ellipsis=n<0,width=Math.min(2147483647,Math.abs(n));
		// The upstream C parser permits int32 widths; guard allocation, not
		// ordinary values, to avoid browser OOM from untrusted configs.
		if(width>1000000)throw RangeError('format width exceeds allocation limit');
		if(str.length>width)str=(sep===':'?str.slice(0,width).trimEnd():str.slice(0,Math.max(0,width-(ellipsis?1:0))))+(ellipsis?'\u2026':'');
		else if(str.length<width&&sep!==':'){
			const padding=width-str.length;
			str=sep==='<'?str+' '.repeat(padding):sep==='>'?' '.repeat(padding)+str:' '.repeat(Math.floor(padding/2))+str+' '.repeat(Math.ceil(padding/2));
		}
		out+=prefix+str+suffix;
	}
	return out+(options.pipe?'':'\x1b[m');
}

// GLib 2.86.0 e33be08: gio/gkeyfilesettingsbackend.c with the parts of
// glib/gkeyfile.c, glib/gvariant-parser.c, glib/gvariant.c (g_variant_print),
// gio/gsettings.c, gio/gsettingsschema.c and gio/gsettingsbackend.c that the
// keyfile backend and Mousepad 0.7.0 reach.
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright 2004 Red Hat, Inc.; 2007, 2008 Ryan Lortie; 2009, 2010 Codethink
// Limited; 2009-2010 Collabora Ltd.; 2009 Nokia Corporation; 2010 Novell,
// Inc.; 2011 Canonical Limited. Authors of gkeyfilesettingsbackend.c: Vincent
// Untz, Ryan Lortie.
//
// keyfile text is handled as byte strings (one char per byte, 0 to 255) so a
// file with invalid UTF-8 or odd bytes is rewritten with the same bytes, as the
// C code does with char buffers. GVariant strings are ordinary JS strings.
import {GObject} from '../../vgtk/object';
import type {FileInfo,Unsubscribe} from '../../vgtk/platform/types';

export interface GVariant {signature:string;value:unknown}
export interface KeyfileFileSystem {
	readFile(path:string):Promise<Uint8Array>;
	writeFileAtomic(path:string,data:Uint8Array):Promise<void>;
	stat?(path:string):Promise<FileInfo>;
	mkdir?(path:string,recursive?:boolean):Promise<void>;
	watch?(path:string,callback:()=>void):Unsubscribe;
}
export type Warn=(message:string)=>void;

// byte string helpers
export const bytesToBinary=(bytes:Uint8Array):string=>{
	let s='';
	for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));
	return s;
};
export const binaryToBytes=(s:string):Uint8Array=>{
	const out=new Uint8Array(s.length);
	for(let i=0;i<s.length;i++)out[i]=s.charCodeAt(i)&255;
	return out;
};
const encoder=new TextEncoder();
export const utf8ToBinary=(s:string):string=>bytesToBinary(encoder.encode(s));
// null when the bytes are not valid UTF-8, where g_variant_new_string fails
export const binaryToUtf8=(s:string):string|null=>{
	try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(binaryToBytes(s));}catch{return null;}
};
const isSpace=(c:string|undefined):boolean=>c===' '||c==='\t'||c==='\n'||c==='\v'||c==='\f'||c==='\r';
const isDigit=(c:string|undefined):boolean=>c!==undefined&&c>='0'&&c<='9';
const isAlpha=(c:string|undefined):boolean=>c!==undefined&&(c>='a'&&c<='z'||c>='A'&&c<='Z');
const isAlnum=(c:string|undefined):boolean=>isDigit(c)||isAlpha(c);
const isXdigit=(c:string|undefined):boolean=>isDigit(c)||c!==undefined&&(c>='a'&&c<='f'||c>='A'&&c<='F');
const isCntrl=(c:string):boolean=>c.charCodeAt(0)<0x20||c.charCodeAt(0)===0x7f;
// the C helpers read up to the first NUL
const cstr=(s:string,from=0):string=>{
	const i=s.indexOf('\0',from);
	return i<0?s.slice(from):s.slice(from,i);
};
// g_utf8_find_next_char with end NULL, on a string that stops at its length
const nextChar=(s:string,p:number):number=>{
	for(++p;p<s.length&&(s.charCodeAt(p)&0xc0)===0x80;++p);
	return p;
};
// g_utf8_get_char_validated on bytes p..end, -1 when invalid or partial
const utf8CharAt=(s:string,p:number,end:number):number=>{
	const c=s.charCodeAt(p);
	const n=c<0x80?1:c>=0xc2&&c<0xe0?2:c>=0xe0&&c<0xf0?3:c>=0xf0&&c<0xf5?4:0;
	if(!n||p+n>end)return -1;
	const text=binaryToUtf8(s.slice(p,p+n));
	return text==null||[...text].length!==1?-1:text.codePointAt(0)!;
};
// g_unichar_isalnum: letters and numbers of every category
const unicharIsAlnum=(c:number):boolean=>c>=0&&/[\p{L}\p{N}]/u.test(String.fromCodePoint(c));

// glib/gkeyfile.c
export const G_KEY_FILE_NONE=0;
export const G_KEY_FILE_KEEP_COMMENTS=1;
export const G_KEY_FILE_KEEP_TRANSLATIONS=2;
interface KeyValuePair {key:string|null;value:string}
interface KeyFileGroup {name:string|null;keyValuePairs:KeyValuePair[];lookupMap:Map<string,KeyValuePair>|null}
export class GKeyFileError extends Error {}

// GList order is kept: index 0 is the list head, the most recently added
// entry, so output walks every list from its end like g_key_file_to_data
export class GKeyFile {
	groups:KeyFileGroup[]=[];
	groupHash:Map<string,KeyFileGroup>|null=null;
	startGroup:KeyFileGroup|null=null;
	currentGroup:KeyFileGroup|null=null;
	parseBuffer:string|null=null;
	listSeparator=';';
	flags=0;
	// g_get_language_names () for keys with a locale when translations are not kept
	languageNames:string[];
	constructor(languageNames:string[]=['C']){
		this.languageNames=languageNames;
		this.init();
	}
	private init():void{
		this.currentGroup={name:null,keyValuePairs:[],lookupMap:null};
		this.groups=[this.currentGroup];
		this.groupHash=null;
		this.startGroup=null;
		this.parseBuffer=null;
		this.listSeparator=';';
		this.flags=0;
	}
	// data is a byte string; returns the parse error, or null. As in C, what was
	// parsed before an error stays loaded.
	loadFromData(data:string,flags:number):GKeyFileError|null{
		const listSeparator=this.listSeparator;
		this.init();
		this.listSeparator=listSeparator;
		this.flags=flags;
		try{
			this.parseData(data);
			this.flushParseBuffer();
		}catch(error){
			if(error instanceof GKeyFileError)return error;
			throw error;
		}
		return null;
	}
	private localeIsInteresting(locale:string):boolean{
		if(this.flags&G_KEY_FILE_KEEP_TRANSLATIONS)return true;
		return this.languageNames.some(name=>name.toLowerCase()===locale.toLowerCase());
	}
	private parseLine(line:string):void{
		let start=0;
		while(isSpace(line[start]))start++;
		const rest=cstr(line,start);
		if(lineIsComment(rest))this.parseComment(line);
		else if(lineIsGroup(rest))this.parseGroup(line.slice(start));
		else if(lineIsKeyValuePair(rest))this.parseKeyValuePair(line.slice(start));
		else throw new GKeyFileError('Key file contains line which is not a key-value pair, group, or comment');
	}
	private parseComment(line:string):void{
		if(!(this.flags&G_KEY_FILE_KEEP_COMMENTS))return;
		this.currentGroup!.keyValuePairs.unshift({key:null,value:cstr(line)});
	}
	private parseGroup(line:string):void{
		let end=line.length-1;
		while(line[end]!==']')end--;
		const groupName=cstr(line.slice(1,end));
		if(!isGroupName(groupName))throw new GKeyFileError('Invalid group name: '+groupName);
		this.addGroup(groupName,false);
	}
	private parseKeyValuePair(line:string):void{
		const group=this.currentGroup;
		if(group==null||group.name==null)throw new GKeyFileError('Key file does not start with a group');
		const eq=cstr(line).indexOf('=');
		let keyEnd=eq-1;
		while(isSpace(line[keyEnd]))keyEnd--;
		const keyLen=keyEnd+2;
		if(!isKeyName(line,keyLen-1))throw new GKeyFileError('Invalid key name');
		const key=cstr(line.slice(0,keyLen-1));
		let valueStart=eq+1;
		while(isSpace(line[valueStart]))valueStart++;
		const value=cstr(line.slice(valueStart));
		if(this.startGroup===this.currentGroup&&key==='Encoding'){
			const raw=line.slice(valueStart);
			if(raw.length!==5||raw.toLowerCase()!=='utf-8')throw new GKeyFileError('Key file contains unsupported encoding');
		}
		const locale=keyGetLocale(key);
		if(locale==null||this.localeIsInteresting(locale))addKeyValuePair(group,{key,value},group.keyValuePairs[0]??null);
	}
	private parseData(data:string):void{
		if(this.parseBuffer==null)this.parseBuffer='';
		let i=0;
		while(i<data.length){
			if(data[i]==='\n'){
				if(this.parseBuffer.length>0&&this.parseBuffer.endsWith('\r'))this.parseBuffer=this.parseBuffer.slice(0,-1);
				// a blank line never reaches the parse buffer, so it is a comment here
				if(this.parseBuffer.length>0)this.flushParseBuffer();
				else this.parseComment('');
				i++;
			}else{
				let end=data.indexOf('\n',i);
				if(end<0)end=data.length;
				this.parseBuffer+=data.slice(i,end);
				i=end;
			}
		}
	}
	private flushParseBuffer():void{
		if(this.parseBuffer==null||!this.parseBuffer.length)return;
		const line=this.parseBuffer;
		this.parseBuffer='';
		this.parseLine(line);
	}
	toData():string{
		let data='';
		for(let g=this.groups.length-1;g>=0;g--){
			const group=this.groups[g];
			if(group.name!=null)data+='['+group.name+']\n';
			for(let p=group.keyValuePairs.length-1;p>=0;p--){
				const pair=group.keyValuePairs[p];
				data+=pair.key!=null?pair.key+'='+pair.value+'\n':pair.value+'\n';
			}
		}
		return data;
	}
	getKeys(groupName:string):string[]|null{
		const group=this.lookupGroup(groupName);
		if(!group)return null;
		return group.keyValuePairs.filter(pair=>pair.key!=null).map(pair=>pair.key!).reverse();
	}
	getStartGroup():string|null{
		return this.startGroup?this.startGroup.name:null;
	}
	getGroups():string[]{
		const groups:string[]=[];
		for(let g=this.groups.length-2;g>=0;g--)groups.push(this.groups[g].name!);
		return groups;
	}
	getValue(groupName:string,key:string):string|null{
		const group=this.lookupGroup(groupName);
		if(!group)return null;
		return group.lookupMap!.get(key)?.value??null;
	}
	setValue(groupName:string,key:string,value:string):void{
		// g_return_if_fail on invalid names: nothing is changed
		if(!isGroupName(groupName)||!isKeyName(key,key.length))return;
		let group=this.lookupGroup(groupName);
		if(!group){
			this.addGroup(groupName,true);
			group=this.groups[0];
			addKey(group,key,value);
			return;
		}
		const pair=group.lookupMap!.get(key);
		if(!pair)addKey(group,key,value);
		else pair.value=value;
	}
	hasGroup(groupName:string):boolean{
		return this.lookupGroup(groupName)!=null;
	}
	private addGroup(groupName:string,created:boolean):void{
		if(!isGroupName(groupName))return;
		let group=this.lookupGroup(groupName);
		if(group){
			this.currentGroup=group;
			return;
		}
		group={name:groupName,keyValuePairs:[],lookupMap:new Map()};
		this.groups.unshift(group);
		this.currentGroup=group;
		if(this.startGroup==null)this.startGroup=group;
		else if(!(this.flags&G_KEY_FILE_KEEP_COMMENTS)||created){
			// separate groups by a blank line if comments are not kept or the group is created
			const next=this.groups[1];
			const pair=next.keyValuePairs[0];
			if(!pair||pair.key!=null&&!pair.value.includes('\n'))next.keyValuePairs.unshift({key:null,value:''});
		}
		if(!this.groupHash)this.groupHash=new Map();
		this.groupHash.set(groupName,group);
	}
	private removeGroupNode(index:number):void{
		const group=this.groups[index];
		if(group.name!=null)this.groupHash!.delete(group.name);
		// groups[0] may be the group itself, as in C; only parsing reads currentGroup
		if(this.currentGroup===group)this.currentGroup=this.groups[0]??null;
		if(this.startGroup===group){
			let found:KeyFileGroup|null=null;
			for(let g=this.groups.length-1;g>=0;g--){
				if(g!==index&&this.groups[g].name!=null){
					found=this.groups[g];
					break;
				}
			}
			this.startGroup=found;
		}
		this.groups.splice(index,1);
	}
	removeGroup(groupName:string):boolean{
		const group=this.lookupGroup(groupName);
		if(!group)return false;
		this.removeGroupNode(this.groups.indexOf(group));
		return true;
	}
	removeKey(groupName:string,key:string):boolean{
		const group=this.lookupGroup(groupName);
		if(!group)return false;
		const pair=group.lookupMap!.get(key);
		if(!pair)return false;
		group.keyValuePairs.splice(group.keyValuePairs.indexOf(pair),1);
		// with duplicate keys the older pair stays in the list but leaves the
		// lookup map, which is what g_hash_table_remove does in C
		group.lookupMap!.delete(key);
		return true;
	}
	private lookupGroup(groupName:string):KeyFileGroup|null{
		return this.groupHash?.get(groupName)??null;
	}
}
const addKeyValuePair=(group:KeyFileGroup,pair:KeyValuePair,sibling:KeyValuePair|null):void=>{
	group.lookupMap!.set(pair.key!,pair);
	// g_list_insert_before: a NULL sibling appends at the list end
	if(sibling==null)group.keyValuePairs.push(pair);
	else group.keyValuePairs.splice(group.keyValuePairs.indexOf(sibling),0,pair);
};
const addKey=(group:KeyFileGroup,key:string,value:string):void=>{
	// skip the comments at the head, which are the group's trailing lines
	const sibling=group.keyValuePairs.find(pair=>pair.key!=null)??null;
	addKeyValuePair(group,{key,value},sibling);
};
const keyGetLocale=(key:string):string|null=>{
	const at=key.lastIndexOf('[');
	if(at<0)return null;
	const length=key.length-at;
	return length>2?key.slice(at+1,at+1+length-2):null;
};
const lineIsComment=(line:string):boolean=>line===''||line[0]==='#'||line[0]==='\n';
export const isGroupName=(name:string):boolean=>{
	let q=0;
	while(q<name.length&&name[q]!==']'&&name[q]!=='['&&!isCntrl(name[q]))q=nextChar(name,q);
	return q>=name.length&&q!==0&&!name.includes('\0');
};
export const isKeyName=(name:string,len:number):boolean=>{
	const end=len;
	let q=0;
	while(q<end&&name[q]!=='\0'&&name[q]!=='='&&name[q]!=='['&&name[q]!==']'){
		q=nextChar(name.slice(0,end),q);
	}
	if(q===0)return false;
	// spaces inside a key are accepted, leading or trailing ones are not
	if(name[0]===' '||name[q-1]===' ')return false;
	if(name[q]==='['&&q<end){
		q++;
		while(q<end&&name[q]!=='\0'&&(unicharIsAlnum(utf8CharAt(name,q,end))||name[q]==='-'||name[q]==='_'||name[q]==='.'||name[q]==='@')){
			q=nextChar(name.slice(0,end),q);
		}
		if(q>=end||name[q]!==']')return false;
		q++;
	}
	return q>=end;
};
const lineIsGroup=(line:string):boolean=>{
	if(line[0]!=='[')return false;
	let p=1;
	while(p<line.length&&line[p]!==']')p=nextChar(line,p);
	if(line[p]!==']')return false;
	// whitespace after the ] is accepted
	p=nextChar(line,p);
	while(line[p]===' '||line[p]==='\t')p=nextChar(line,p);
	return p>=line.length;
};
const lineIsKeyValuePair=(line:string):boolean=>{
	const p=line.indexOf('=');
	return p>=0&&line[0]!=='=';
};

// glib/gvariant.c g_variant_print and glib/gvariant-parser.c g_variant_parse
// for basic types and arrays of them, the only GVariant types GSettings
// schemas of Mousepad use. Values: b boolean, y n q i u h d number, x t
// bigint, s string, a* array of child values.
const BASIC='bynqiuxthds';
export const variantTypeSupported=(type:string):boolean=>type.length===1?BASIC.includes(type):type[0]==='a'&&variantTypeSupported(type.slice(1));
const MAX_DEPTH=128;

// gvarianttype.c variant_type_string_scan_internal; returns the end or -1
const typeStringScan=(s:string,i:number,depthLimit:number,depth:{max:number}):number=>{
	if(i>=s.length||s[i]==='\0')return -1;
	let max=0;
	const c=s[i++];
	const child={max:0};
	if(c==='('){
		while(i>=s.length||s[i]!==')'){
			if(depthLimit===0)return -1;
			i=typeStringScan(s,i,depthLimit-1,child);
			if(i<0)return -1;
			max=Math.max(max,child.max+1);
		}
		i++;
	}else if(c==='{'){
		if(depthLimit===0||i>=s.length||!'bynqihuxtdsog?'.includes(s[i++]))return -1;
		i=typeStringScan(s,i,depthLimit-1,child);
		if(i<0||i>=s.length||s[i++]!=='}')return -1;
		max=Math.max(max,child.max+1);
	}else if(c==='m'||c==='a'){
		if(depthLimit===0)return -1;
		i=typeStringScan(s,i,depthLimit-1,child);
		if(i<0)return -1;
		max=Math.max(max,child.max+1);
	}else if('bynqiuxtdsogvr*?h'.includes(c))max=Math.max(max,1);
	else return -1;
	depth.max=max;
	return i;
};

// g_unichar_isprint: everything but control, format, unassigned and surrogate
const isPrint=(c:string):boolean=>!/[\p{Cc}\p{Cf}\p{Cn}\p{Cs}]/u.test(c);
// g_ascii_dtostr uses "%.17g"
const formatG17=(x:number):string=>{
	if(Number.isNaN(x))return 'nan';
	if(!Number.isFinite(x))return x<0?'-inf':'inf';
	const sign=x<0||Object.is(x,-0)?'-':'';
	const a=Math.abs(x);
	if(a===0)return sign+'0';
	const [m,e]=a.toExponential(16).split('e');
	const exp=Number(e);
	const strip=(t:string)=>t.includes('.')?t.replace(/0+$/,'').replace(/\.$/,''):t;
	if(exp< -4||exp>=17)return sign+strip(m)+'e'+(exp<0?'-':'+')+String(Math.abs(exp)).padStart(2,'0');
	return sign+strip(a.toFixed(16-exp));
};
// g_variant_print (value, type_annotate)
export const variantPrint=(value:GVariant,typeAnnotate=false):string=>{
	const type=value.signature;
	const v=value.value;
	switch(type[0]){
		case 'a':{
			const items=v as unknown[];
			if(!items.length)return (typeAnnotate?'@'+type+' ':'')+'[]';
			const parts:string[]=[];
			for(const item of items){
				parts.push(variantPrint({signature:type.slice(1),value:item},typeAnnotate));
				typeAnnotate=false;
			}
			return '['+parts.join(', ')+']';
		}
		case 'b':return v?'true':'false';
		case 's':{
			const str=v as string;
			const quote=str.includes("'")?'"':"'";
			let out=quote;
			for(const c of str){
				if(c===quote||c==='\\')out+='\\';
				if(isPrint(c)){
					out+=c;
					continue;
				}
				const code=c.codePointAt(0)!;
				const named:Record<string,string>={'\x07':'a','\b':'b','\f':'f','\n':'n','\r':'r','\t':'t','\v':'v'};
				out+='\\'+(code<0x10000?named[c]??'u'+code.toString(16).padStart(4,'0'):'U'+code.toString(16).padStart(8,'0'));
			}
			return out+quote;
		}
		case 'y':return (typeAnnotate?'byte ':'')+'0x'+(v as number).toString(16).padStart(2,'0');
		case 'n':return (typeAnnotate?'int16 ':'')+String(v);
		case 'q':return (typeAnnotate?'uint16 ':'')+String(v);
		// int32 is never annotated: it is the default type for numbers
		case 'i':return String(v);
		case 'h':return (typeAnnotate?'handle ':'')+String(v);
		case 'u':return (typeAnnotate?'uint32 ':'')+String(v);
		case 'x':return (typeAnnotate?'int64 ':'')+String(v);
		case 't':return (typeAnnotate?'uint64 ':'')+String(v);
		case 'd':{
			const text=formatG17(v as number);
			return /[.enN]/.test(text)?text:text+'.0';
		}
	}
	throw new TypeError('variantPrint: unsupported type '+type);
};

interface TokenStream {text:string;stream:number;end:number;this:number|null}
type Ast={kind:'array';children:Ast[]}|{kind:'string';bytes:string}|{kind:'number';token:string}|{kind:'boolean';value:boolean}|{kind:'typedecl';child:Ast};
const tokenPrepare=(ts:TokenStream):boolean=>{
	if(ts.this!=null)return true;
	const s=ts.text;
	while(ts.stream!==ts.end&&isSpace(s[ts.stream]))ts.stream++;
	if(ts.stream===ts.end||s[ts.stream]==='\0'){
		ts.this=ts.stream;
		return false;
	}
	const first=s[ts.stream];
	let end=ts.stream+1;
	const scanQuoted=(from:number,quote:string)=>{
		let e=from;
		for(;e!==ts.end;e++){
			if(s[e]===quote||s[e]==='\0')break;
			if(s[e]==='\\'&&(++e===ts.end||s[e]==='\0'))break;
		}
		if(e!==ts.end&&s[e]!=='\0')e++;
		return e;
	};
	if('-+.0123456789'.includes(first)){
		for(end=ts.stream;end!==ts.end;end++)if(!isAlnum(s[end])&&s[end]!=='-'&&s[end]!=='+'&&s[end]!=='.')break;
	}else if(first==='b'&&ts.stream+1!==ts.end&&(s[ts.stream+1]==="'"||s[ts.stream+1]==='"')){
		end=scanQuoted(ts.stream+2,s[ts.stream+1]);
	}else if(first>='a'&&first<='z'){
		for(end=ts.stream;end!==ts.end;end++)if(!isAlnum(s[end]))break;
	}else if(first==="'"||first==='"'){
		end=scanQuoted(ts.stream+1,first);
	}else if(first==='@'||first==='%'){
		// stop at the first space, comma, colon or unmatched bracket
		let brackets=0;
		for(end=ts.stream+1;end!==ts.end&&s[end]!=='\0'&&s[end]!==','&&s[end]!==':'&&s[end]!=='>'&&s[end]!==']'&&!isSpace(s[end]);end++){
			if(s[end]==='('||s[end]==='{')brackets++;
			else if((s[end]===')'||s[end]==='}')&&!brackets--)break;
		}
	}
	ts.this=ts.stream;
	ts.stream=end;
	return true;
};
const tokenText=(ts:TokenStream):string=>tokenPrepare(ts)?ts.text.slice(ts.this!,ts.stream):'';
const tokenPeek=(ts:TokenStream,c:string):boolean=>tokenPrepare(ts)&&ts.text[ts.this!]===c;
const tokenPeek2=(ts:TokenStream,a:string,b:string):boolean=>tokenPrepare(ts)&&ts.stream-ts.this!>=2&&ts.text[ts.this!]===a&&ts.text[ts.this!+1]===b;
const tokenIsKeyword=(ts:TokenStream):boolean=>tokenPrepare(ts)&&ts.stream-ts.this!>=2&&isAlpha(ts.text[ts.this!])&&isAlpha(ts.text[ts.this!+1]);
const tokenIsNumeric=(ts:TokenStream):boolean=>tokenPrepare(ts)&&(isDigit(ts.text[ts.this!])||'-+.'.includes(ts.text[ts.this!]));
const tokenPeekString=(ts:TokenStream,token:string):boolean=>tokenPrepare(ts)&&ts.text.slice(ts.this!,ts.stream)===token;
const tokenConsume=(ts:TokenStream,token:string):boolean=>{
	if(!tokenPeekString(ts,token))return false;
	ts.this=null;
	return true;
};
// parse () returning null on a parse error. Tuples, variants, dictionaries,
// maybes and bytestrings also return null: their get_value fails for every
// basic or array type (ast_type_error), and a failing child fails the whole
// array, so g_variant_parse gives NULL for them with these types either way.
const parseAst=(ts:TokenStream,maxDepth:number):Ast|null=>{
	if(maxDepth===0)return null;
	tokenPrepare(ts);
	if(tokenPeek(ts,'['))return arrayParse(ts,maxDepth);
	if(tokenPeek(ts,'(')||tokenPeek(ts,'<')||tokenPeek(ts,'{'))return null;
	if(tokenConsume(ts,'true'))return {kind:'boolean',value:true};
	if(tokenConsume(ts,'false'))return {kind:'boolean',value:false};
	if(tokenIsNumeric(ts)||tokenPeekString(ts,'inf')||tokenPeekString(ts,'nan')){
		const token=tokenText(ts);
		ts.this=null;
		return {kind:'number',token};
	}
	if(tokenPeek(ts,'n')||tokenPeek(ts,'j'))return null;
	if(tokenPeek(ts,'@')||tokenIsKeyword(ts))return typedeclParse(ts,maxDepth);
	if(tokenPeek(ts,"'")||tokenPeek(ts,'"'))return stringParse(ts);
	if(tokenPeek2(ts,'b',"'")||tokenPeek2(ts,'b','"'))return null;
	return null;
};
const arrayParse=(ts:TokenStream,maxDepth:number):Ast|null=>{
	tokenConsume(ts,'[');
	const children:Ast[]=[];
	let needComma=false;
	while(!tokenConsume(ts,']')){
		if(needComma&&!tokenConsume(ts,','))return null;
		const child=parseAst(ts,maxDepth-1);
		if(!child)return null;
		children.push(child);
		needComma=true;
	}
	return {kind:'array',children};
};
const TYPE_KEYWORDS:Record<string,string>={boolean:'b',byte:'y',int16:'n',uint16:'q',int32:'i',handle:'h',uint32:'u',int64:'x',uint64:'t',double:'d',string:'s',objectpath:'o',signature:'g'};
const typedeclParse=(ts:TokenStream,maxDepth:number):Ast|null=>{
	if(tokenPeek(ts,'@')){
		const type=tokenText(ts).slice(1);
		const depth={max:0};
		const end=typeStringScan(type,0,MAX_DEPTH,depth);
		if(end<0||end!==type.length)return null;
		if(depth.max>maxDepth)return null;
		if(/[*?r]/.test(type))return null;
		ts.this=null;
	}else{
		const word=tokenText(ts);
		if(!Object.hasOwn(TYPE_KEYWORDS,word))return null;
		ts.this=null;
	}
	const child=parseAst(ts,maxDepth-1);
	return child?{kind:'typedecl',child}:null;
};
// g_unichar_to_utf8, up to six bytes like GLib; g_variant_new_string later
// rejects what is not valid UTF-8
const unicharToBinary=(c:number):string=>{
	if(c<0x80)return String.fromCharCode(c);
	const len=c<0x800?2:c<0x10000?3:c<0x200000?4:c<0x4000000?5:6;
	const first=[0,0,0xc0,0xe0,0xf0,0xf8,0xfc][len];
	const out:number[]=[];
	for(let i=len-1;i>0;i--){
		out[i]=(c&0x3f)|0x80;
		c=Math.floor(c/64);
	}
	out[0]=c|first;
	return String.fromCharCode(...out);
};
const stringParse=(ts:TokenStream):Ast|null=>{
	const token=tokenText(ts);
	const quote=token[0];
	let str='';
	let i=1;
	while(token[i]!==quote){
		if(i>=token.length||token[i]==='\0')return null;
		if(token[i]==='\\'){
			const c=token[++i];
			if(i>=token.length||c==='\0')return null;
			if(c==='u'||c==='U'){
				const length=c==='u'?4:8;
				i++;
				const buffer=cstr(token.slice(i,i+length));
				let valid=0;
				while(valid<length&&isXdigit(buffer[valid]))valid++;
				const value=valid===length?parseInt(buffer,16):0;
				if(value===0)return null;
				str+=unicharToBinary(value);
				i+=length;
				continue;
			}
			const named:Record<string,string>={a:'\x07',b:'\b',f:'\f',n:'\n',r:'\r',t:'\t',v:'\v'};
			if(Object.hasOwn(named,c)){
				str+=named[c];
				i++;
				continue;
			}
			if(c==='\n'){
				i++;
				continue;
			}
		}
		str+=token[i++];
	}
	ts.this=null;
	return {kind:'string',bytes:str};
};
const MAX_U64=(1n<<64n)-1n;
// g_ascii_strtoull (base 0) as GLib's own g_parse_long_long does it
const asciiStrtoull=(s:string):{value:bigint;end:number;overflow:boolean}=>{
	let i=0;
	while(isSpace(s[i]))i++;
	const nptr=0;
	if(i>=s.length)return {value:0n,end:nptr,overflow:false};
	let negative=false;
	if(s[i]==='-'){
		negative=true;
		i++;
	}else if(s[i]==='+')i++;
	let base=10;
	if(s[i]==='0'){
		if(s[i+1]==='x'||s[i+1]==='X'){
			i+=2;
			base=16;
		}else base=8;
	}
	const save=i;
	let value=0n,overflow=false;
	const cutoff=MAX_U64/BigInt(base),cutlim=MAX_U64%BigInt(base);
	for(;i<s.length;i++){
		const ch=s[i];
		let d:number;
		if(isDigit(ch))d=ch.charCodeAt(0)-48;
		else if(isAlpha(ch))d=ch.toUpperCase().charCodeAt(0)-55;
		else break;
		if(d>=base)break;
		const bd=BigInt(d);
		if(value>cutoff||value===cutoff&&bd>cutlim)overflow=true;
		else value=value*BigInt(base)+bd;
	}
	if(i===save){
		// "0x" without hex digits converts the 0 and stops at the x
		const end=save-nptr>=2&&(s[save-1]==='x'||s[save-1]==='X')&&s[save-2]==='0'?save-1:nptr;
		return {value:0n,end,overflow:false};
	}
	if(overflow)return {value:MAX_U64,end:i,overflow:true};
	return {value:negative?(-value)&MAX_U64:value,end:i,overflow:false};
};
// g_ascii_strtod for decimal, inf and nan text; hexadecimal floats are not ported
const asciiStrtod=(s:string):{value:number;end:number;erange:boolean}=>{
	const m=/^[ \t\n\v\f\r]*[+-]?(?:(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|inf(?:inity)?|nan(?:\([0-9A-Za-z_]*\))?)/i.exec(s);
	if(!m)return {value:0,end:0,erange:false};
	const text=m[0].trim().toLowerCase();
	const neg=text.startsWith('-');
	const body=text.replace(/^[+-]/,'');
	const value=body.startsWith('inf')?(neg?-Infinity:Infinity):body.startsWith('nan')?NaN:Number(text);
	const erange=!body.startsWith('inf')&&!body.startsWith('nan')&&(!Number.isFinite(value)||value!==0&&Math.abs(value)<2.2250738585072014e-308);
	return {value,end:m[0].length,erange};
};
const numberGetValue=(token:string,type:string):GVariant|null=>{
	if(type==='d'){
		const r=asciiStrtod(token);
		if(r.value!==0&&r.erange)return null;
		if(r.end!==token.length)return null;
		return {signature:'d',value:r.value};
	}
	let negative=token[0]==='-';
	const rest=negative?token.slice(1):token;
	const r=asciiStrtoull(rest);
	if(r.value===MAX_U64&&r.overflow)return null;
	const abs=r.value;
	if(abs===0n)negative=false;
	if(r.end!==rest.length)return null;
	const n=negative?1n:0n;
	const signed=(max:bigint):bigint|null=>abs-n>max?null:negative?-abs:abs;
	switch(type){
		case 'y':return negative||abs>255n?null:{signature:'y',value:Number(abs)};
		case 'n':{const v=signed(32767n);return v==null?null:{signature:'n',value:Number(v)};}
		case 'q':return negative||abs>65535n?null:{signature:'q',value:Number(abs)};
		case 'i':case 'h':{const v=signed(2147483647n);return v==null?null:{signature:type,value:Number(v)};}
		case 'u':return negative||abs>4294967295n?null:{signature:'u',value:Number(abs)};
		case 'x':{const v=signed((1n<<63n)-1n);return v==null?null:{signature:'x',value:v};}
		case 't':return negative?null:{signature:'t',value:abs};
	}
	return null;
};
const astGetValue=(ast:Ast,type:string):GVariant|null=>{
	switch(ast.kind){
		// typedecl_get_value passes the requested type through unchanged
		case 'typedecl':return astGetValue(ast.child,type);
		case 'array':{
			if(type[0]!=='a')return null;
			const items:unknown[]=[];
			for(const child of ast.children){
				const value=astGetValue(child,type.slice(1));
				if(!value)return null;
				items.push(value.value);
			}
			return {signature:type,value:items};
		}
		case 'string':{
			if(type!=='s')return null;
			const text=binaryToUtf8(ast.bytes);
			return text==null?null:{signature:'s',value:text};
		}
		case 'number':return numberGetValue(ast.token,type);
		case 'boolean':return type==='b'?{signature:'b',value:ast.value}:null;
	}
};
// g_variant_parse (type, text, NULL, NULL, NULL); text is a byte string
export const variantParse=(type:string,text:string):GVariant|null=>{
	if(!variantTypeSupported(type))throw new TypeError('variantParse: unsupported type '+type);
	const ts:TokenStream={text,stream:0,end:text.length,this:null};
	const ast=parseAst(ts,MAX_DEPTH);
	if(!ast)return null;
	const result=astGetValue(ast,type);
	if(!result)return null;
	let p=ts.stream;
	while(p!==ts.end&&isSpace(text[p]))p++;
	if(p!==ts.end&&text[p]!=='\0')return null;
	return result;
};
// g_variant_parse on a JS string, for schema defaults and tests
export const variantParseText=(type:string,text:string):GVariant|null=>variantParse(type,utf8ToBinary(text));
// g_variant_compare for the basic types a range can hold
const variantCompare=(a:GVariant,b:GVariant):number=>{
	const x=a.value as number|bigint,y=b.value as number|bigint;
	return x<y?-1:x>y?1:0;
};
export const variantEqual=(a:GVariant,b:GVariant):boolean=>a.signature===b.signature&&variantPrint(a)===variantPrint(b);

// gio/gkeyfilesettingsbackend.c
export interface SettingsBackendWatch {
	backendChanged(key:string):void;
	backendKeysChanged(path:string,items:string[]):void;
}
export interface KeyfileBackendOptions {
	// the "defaults-dir" property; NULL in C means /etc/glib-2.0/settings
	defaultsDir?:string;
	languageNames?:string[];
	warn?:Warn;
}
const dirname=(path:string):string=>{
	const i=path.replace(/\/+$/,'').lastIndexOf('/');
	return i<=0?'/':path.slice(0,i);
};
export class GKeyfileSettingsBackend {
	keyfile:GKeyFile;
	writable=false;
	systemKeyfile:GKeyFile;
	systemLocks=new Set<string>();
	readonly prefix:string;
	readonly rootGroup:string|null;
	readonly filename:string;
	readonly fs:KeyfileFileSystem;
	// the SHA-256 digest in C only tells own writes from other changes, so the
	// bytes written last are kept and compared instead
	private digest='';
	private watches:SettingsBackendWatch[]=[];
	private unwatch:Unsubscribe|null=null;
	private queue:Promise<void>=Promise.resolve();
	private toWrite:string|null=null;
	private writeGeneration=0;
	private readonly options:KeyfileBackendOptions;
	private constructor(fs:KeyfileFileSystem,filename:string,rootPath:string,rootGroup:string|null,options:KeyfileBackendOptions){
		this.fs=fs;
		this.filename=filename;
		this.prefix=rootPath;
		this.rootGroup=rootGroup;
		this.options=options;
		this.keyfile=new GKeyFile(options.languageNames);
		this.systemKeyfile=new GKeyFile(options.languageNames);
	}
	// g_keyfile_settings_backend_new () and the constructed handler; the file
	// is read before this resolves, so reads after it are synchronous
	static async create(fs:KeyfileFileSystem,filename:string,rootPath:string,rootGroup:string|null=null,options:KeyfileBackendOptions={}):Promise<GKeyfileSettingsBackend>{
		if(!rootPath.startsWith('/')||!rootPath.endsWith('/')||rootPath.includes('//'))throw new TypeError('g_keyfile_settings_backend_new: invalid root path '+rootPath);
		const kfsb=new GKeyfileSettingsBackend(fs,filename,rootPath,rootGroup,options);
		const dir=dirname(filename);
		try{
			await fs.mkdir?.(dir,true);
		}catch(error){
			kfsb.warn('Failed to create '+dir+': '+String(error));
		}
		if(fs.watch){
			// a file monitor that reports deletion is ignored by file_changed;
			// here a watch event whose read fails is treated as that deletion
			kfsb.unwatch=fs.watch(filename,()=>{kfsb.fileChanged();});
		}
		kfsb.digest='';
		await kfsb.keyfileWritable(dir);
		await kfsb.keyfileReload();
		await kfsb.loadSystemSettings();
		return kfsb;
	}
	private warn(message:string):void{
		(this.options.warn??console.warn)(message);
	}
	watch(target:SettingsBackendWatch):void{
		this.watches.push(target);
	}
	unwatchTarget(target:SettingsBackendWatch):void{
		this.watches=this.watches.filter(w=>w!==target);
	}
	private keyfileWrite():boolean{
		const contents=this.keyfile.toData();
		this.digest=contents;
		this.writeGeneration++;
		// writes are coalesced: the newest contents are what C has on disk
		// after the same calls
		const pending=this.toWrite;
		this.toWrite=contents;
		if(pending==null){
			this.queue=this.queue.then(async()=>{
				const bytes=this.toWrite;
				this.toWrite=null;
				if(bytes==null)return;
				try{
					await this.fs.writeFileAtomic(this.filename,binaryToBytes(bytes));
				}catch(error){
					this.warn('Failed to write keyfile to '+this.filename+': '+String(error));
				}
			});
		}
		return true;
	}
	// resolves once every write and reload queued so far has finished; the
	// role g_settings_sync () has for backends with a write queue
	sync():Promise<void>{
		return this.queue;
	}
	groupNameMatches(groupName:string,prefix:string):boolean{
		// like a prefix check, but it must match exactly or be followed by '/'
		if(!groupName.startsWith(prefix))return false;
		return groupName.length===prefix.length||groupName[prefix.length]==='/';
	}
	convertPath(key:string):{group:string;basename:string}|null{
		if(key.length<this.prefix.length||!key.startsWith(this.prefix))return null;
		key=key.slice(this.prefix.length);
		const lastSlash=key.lastIndexOf('/');
		// no empty group names or key names
		if(key.length===0||lastSlash>=0&&(lastSlash+1===key.length||lastSlash===0))return null;
		if(this.rootGroup!=null){
			// a path must not ghost the root group's name
			if(lastSlash>=0&&lastSlash===this.rootGroup.length&&key.slice(0,lastSlash)===this.rootGroup)return null;
		}else if(lastSlash<0)return null;
		return lastSlash>=0?{group:key.slice(0,lastSlash),basename:key.slice(lastSlash+1)}:{group:this.rootGroup!,basename:key};
	}
	pathIsValid(path:string):boolean{
		return this.convertPath(path)!=null;
	}
	getFromKeyfile(type:string,key:string):GVariant|null{
		const path=this.convertPath(key);
		if(!path)return null;
		const sysstr=this.systemKeyfile.getValue(path.group,path.basename);
		let str=this.keyfile.getValue(path.group,path.basename);
		if(sysstr!=null&&(this.systemLocks.has(key)||str==null))str=sysstr;
		if(str==null)return null;
		let value=variantParse(type,str);
		// unquoted strings are accepted, since users keep forgetting the quotes
		if(value==null&&type==='s'&&str[0]!=='"')value=variantParse(type,'"'+str.replace(/"/g,'\\"')+'"');
		return value;
	}
	setToKeyfile(key:string,value:GVariant|null):boolean{
		if(this.systemLocks.has(key))return false;
		const path=this.convertPath(key);
		if(!path)return false;
		if(value){
			this.keyfile.setValue(path.group,path.basename,utf8ToBinary(variantPrint(value,false)));
		}else if(path.basename===''){
			for(const group of this.keyfile.getGroups())if(this.groupNameMatches(group,path.group))this.keyfile.removeGroup(group);
		}else this.keyfile.removeKey(path.group,path.basename);
		return true;
	}
	read(key:string,expectedType:string,defaultValue:boolean):GVariant|null{
		if(defaultValue)return null;
		const value=this.getFromKeyfile(expectedType,key);
		return value&&value.signature===expectedType?value:null;
	}
	write(key:string,value:GVariant):boolean{
		if(!this.writable)return false;
		const success=this.setToKeyfile(key,value);
		if(!success)return false;
		this.changed(key);
		return this.keyfileWrite();
	}
	reset(key:string):void{
		if(this.setToKeyfile(key,null))this.keyfileWrite();
		this.changed(key);
	}
	getWritable(name:string):boolean{
		return this.writable&&!this.systemLocks.has(name)&&this.pathIsValid(name);
	}
	private changed(key:string):void{
		for(const watch of [...this.watches])watch.backendChanged(key);
	}
	// g_settings_backend_changed_tree: keys in strcmp order under their common
	// path, which is cut back to its last '/'
	private changedTree(tree:Map<string,string>):void{
		const keys=[...tree.keys()].sort((a,b)=>a<b?-1:a>b?1:0);
		let prefix=keys[0];
		for(const key of keys){
			let i=0;
			while(i<prefix.length&&prefix[i]===key[i])i++;
			prefix=prefix.slice(0,i);
		}
		prefix=prefix.slice(0,prefix.lastIndexOf('/')+1);
		const items=keys.map(key=>key.slice(prefix.length));
		for(const watch of [...this.watches])watch.backendKeysChanged(prefix,items);
	}
	private keyfileToTree(tree:Map<string,string>,keyfile:GKeyFile,dupCheck:boolean):void{
		for(const group of keyfile.getGroups()){
			const isRootGroup=this.rootGroup===group;
			// group names that would form invalid key names are skipped
			if(!isRootGroup&&(group.startsWith('/')||group.endsWith('/')||group.includes('//')))continue;
			for(const key of keyfile.getKeys(group)!){
				// key names with slashes are skipped
				if(key.includes('/'))continue;
				const path=isRootGroup?this.prefix+key:this.prefix+group+'/'+key;
				const value=keyfile.getValue(group,key);
				if(dupCheck&&tree.has(path)&&tree.get(path)===value)tree.delete(path);
				else tree.set(path,value!);
			}
		}
	}
	private fileChanged():void{
		this.queue=this.queue.then(()=>this.keyfileReload(true));
	}
	private async keyfileReload(fromMonitor=false):Promise<void>{
		const generation=this.writeGeneration;
		let contents='';
		try{
			contents=bytesToBinary(await this.fs.readFile(this.filename));
		}catch{
			// a missing file at start is empty; from the monitor it is a deletion,
			// and file_changed leaves the GKeyFile contents intact then
			if(fromMonitor)return;
		}
		// an own write queued during the read replaces the file, as the
		// synchronous write in C would have before the monitor event
		if(generation!==this.writeGeneration)return;
		if(contents===this.digest)return;
		const tree=new Map<string,string>();
		const next=new GKeyFile(this.options.languageNames);
		if(contents.length>0)next.loadFromData(contents,G_KEY_FILE_KEEP_COMMENTS|G_KEY_FILE_KEEP_TRANSLATIONS);
		this.keyfileToTree(tree,this.keyfile,false);
		this.keyfileToTree(tree,next,true);
		this.keyfile=next;
		this.digest=contents;
		if(tree.size>0)this.changedTree(tree);
	}
	private async keyfileWritable(dir:string):Promise<void>{
		let writable=true;
		// with no stat in the injected fs the directory is taken as writable
		if(this.fs.stat){
			try{
				const info=await this.fs.stat(dir);
				writable=info.directory&&!info.readonly;
			}catch{
				writable=false;
			}
		}
		this.writable=writable;
	}
	private async loadSystemSettings():Promise<void>{
		const dir=this.options.defaultsDir??'/etc/glib-2.0/settings';
		// same keyfile format as the settings; it can come from dconf dump
		try{
			const data=bytesToBinary(await this.fs.readFile(dir+'/defaults'));
			this.systemKeyfile.loadFromData(data,G_KEY_FILE_NONE);
		}catch{}
		// one path to lock per line; it can come from dconf list-locks
		try{
			const data=bytesToBinary(await this.fs.readFile(dir+'/locks'));
			for(const line of data.split('\n'))if(line[0]!=='#'&&line!=='')this.systemLocks.add(line);
		}catch{}
	}
	dispose():void{
		this.unwatch?.();
		this.unwatch=null;
		this.watches=[];
	}
}

// gio/gsettingsschema.c over a table generated from the schema XML, in place
// of the gvdb file glib-compile-schemas writes
export interface SchemaTableKey {name:string;type:string;default:string;enum?:string;range?:[string,string]}
export interface SchemaTableEntry {id:string;path:string|null;children:[string,string][];keys:SchemaTableKey[]}
export type SchemaEnums=Record<string,[string,number][]>;
// vendor overrides: schema id to key to GVariant text, as in a
// .gschema.override file
export type SchemaOverrides=Record<string,Record<string,string>>;
export interface GSettingsSchemaKey {
	name:string;
	type:string;
	defaultValue:GVariant;
	minimum:GVariant|null;
	maximum:GVariant|null;
	// strinfo: enum nicks with values; Mousepad's schemas declare no aliases
	strinfo:[string,number][]|null;
	isEnum:boolean;
}
export class GSettingsSchema {
	readonly id:string;
	readonly path:string|null;
	readonly keys=new Map<string,GSettingsSchemaKey>();
	readonly children=new Map<string,string>();
	readonly source:GSettingsSchemaSource;
	constructor(source:GSettingsSchemaSource,entry:SchemaTableEntry,enums:SchemaEnums,overrides:Record<string,string>){
		this.source=source;
		this.id=entry.id;
		this.path=entry.path;
		for(const [name,schema] of entry.children)this.children.set(name,schema);
		for(const k of entry.keys){
			const strinfo=k.enum!=null?enums[k.enum]??null:null;
			if(k.enum!=null&&!strinfo)throw new Error('schema '+entry.id+': unknown enum '+k.enum);
			const parse=(text:string,what:string)=>{
				const value=variantParseText(k.type,text);
				if(!value)throw new Error('schema '+entry.id+' key '+k.name+': invalid '+what+' '+text);
				return value;
			};
			const key:GSettingsSchemaKey={name:k.name,type:k.type,defaultValue:parse(k.default,'default'),
				minimum:k.range?parse(k.range[0],'range'):null,maximum:k.range?parse(k.range[1],'range'):null,strinfo,isEnum:k.enum!=null};
			if(Object.hasOwn(overrides,k.name)){
				// glib-compile-schemas refuses an override outside the range or choices
				const value=parse(overrides[k.name],'override');
				if(!schemaKeyRangeCheck(key,value))throw new Error('schema '+entry.id+' key '+k.name+': override out of range');
				key.defaultValue=value;
			}
			if(!schemaKeyRangeCheck(key,key.defaultValue))throw new Error('schema '+entry.id+' key '+k.name+': default out of range');
			this.keys.set(k.name,key);
		}
		for(const name of Object.keys(overrides))if(!this.keys.has(name))throw new Error('override for unknown key '+entry.id+'.'+name);
	}
	hasKey(name:string):boolean{
		return this.keys.has(name);
	}
	getKey(name:string):GSettingsSchemaKey{
		const key=this.keys.get(name);
		if(!key)throw new Error('Settings schema \''+this.id+'\' does not contain a key named \''+name+'\'');
		return key;
	}
	listKeys():string[]{
		return [...this.keys.keys()];
	}
	listChildren():string[]{
		return [...this.children.keys()];
	}
	getChildSchema(name:string):GSettingsSchema|null{
		const id=this.children.get(name);
		return id==null?null:this.source.lookup(id,true);
	}
}
export class GSettingsSchemaSource {
	private readonly schemas=new Map<string,GSettingsSchema>();
	readonly parent:GSettingsSchemaSource|null;
	constructor(entries:SchemaTableEntry[],enums:SchemaEnums,overrides:SchemaOverrides={},parent:GSettingsSchemaSource|null=null){
		this.parent=parent;
		for(const entry of entries)this.schemas.set(entry.id,new GSettingsSchema(this,entry,enums,overrides[entry.id]??{}));
		for(const id of Object.keys(overrides))if(!this.schemas.has(id))throw new Error('override for unknown schema '+id);
	}
	lookup(id:string,recursive:boolean):GSettingsSchema|null{
		return this.schemas.get(id)??(recursive&&this.parent?this.parent.lookup(id,true):null);
	}
}
export const schemaKeyRangeCheck=(key:GSettingsSchemaKey,value:GVariant):boolean=>{
	if(key.minimum==null&&key.strinfo==null)return true;
	if(value.signature[0]==='a'){
		return (value.value as unknown[]).every(item=>schemaKeyRangeCheck(key,{signature:value.signature.slice(1),value:item}));
	}
	if(key.minimum)return variantCompare(key.minimum,value)<=0&&variantCompare(value,key.maximum!)<=0;
	return key.strinfo!.some(([nick])=>nick===value.value);
};
// g_settings_schema_key_range_fixup: with no aliases there is nothing to map,
// so a value outside the range or choices is dropped
const schemaKeyRangeFixup=(key:GSettingsSchemaKey,value:GVariant):GVariant|null=>schemaKeyRangeCheck(key,value)?value:null;

// gio/gsettings.c: changed signals, get, set, reset, children and bind
export const G_SETTINGS_BIND_DEFAULT=0;
export const G_SETTINGS_BIND_GET=1;
export const G_SETTINGS_BIND_SET=2;
export const G_SETTINGS_BIND_NO_SENSITIVITY=4;
export const G_SETTINGS_BIND_GET_NO_CHANGES=8;
export const G_SETTINGS_BIND_INVERT_BOOLEAN=16;
export class GSettings extends GObject implements SettingsBackendWatch {
	readonly schema:GSettingsSchema;
	readonly backend:GKeyfileSettingsBackend;
	readonly path:string;
	private readonly warn:Warn;
	constructor(schema:GSettingsSchema,backend:GKeyfileSettingsBackend,path:string|null=null,warn:Warn=console.warn){
		super();
		if(path==null&&schema.path==null)throw new Error('attempting to create schema \''+schema.id+'\' without a path');
		this.schema=schema;
		this.backend=backend;
		this.path=path??schema.path!;
		this.warn=warn;
		backend.watch(this);
	}
	backendChanged(key:string):void{
		let i=0;
		while(i<key.length&&i<this.path.length&&key[i]===this.path[i])i++;
		if(i===this.path.length&&this.schema.hasKey(key.slice(i)))this.changeEvent([key.slice(i)]);
	}
	backendKeysChanged(path:string,items:string[]):void{
		let i=0;
		while(i<this.path.length&&this.path[i]===path[i])i++;
		if(i!==path.length)return;
		const keys:string[]=[];
		for(const item of items){
			let k=0;
			while(k<item.length&&i+k<this.path.length&&item[k]===this.path[i+k])k++;
			if(i+k===this.path.length&&this.schema.hasKey(item.slice(k)))keys.push(item.slice(k));
		}
		if(keys.length)this.changeEvent(keys);
	}
	// change-event and its default handler, which emits changed per key
	private changeEvent(keys:string[]):void{
		if(this.emit('change-event',keys)===true)return;
		for(const key of keys)this.emit('changed::'+key,key);
	}
	private readFromBackend(key:GSettingsSchemaKey):GVariant|null{
		const value=this.backend.read(this.path+key.name,key.type,false);
		return value?schemaKeyRangeFixup(key,value):null;
	}
	private writeToBackend(key:GSettingsSchemaKey,value:GVariant):boolean{
		return this.backend.write(this.path+key.name,value);
	}
	getValue(name:string):GVariant{
		const key=this.schema.getKey(name);
		return this.readFromBackend(key)??key.defaultValue;
	}
	getUserValue(name:string):GVariant|null{
		return this.readFromBackend(this.schema.getKey(name));
	}
	getDefaultValue(name:string):GVariant{
		return this.schema.getKey(name).defaultValue;
	}
	setValue(name:string,value:GVariant):boolean{
		const key=this.schema.getKey(name);
		if(value.signature!==key.type){
			this.warn('g_settings_set_value: key \''+name+'\' in \''+this.schema.id+'\' expects type \''+key.type+'\', but a GVariant of type \''+value.signature+'\' was given');
			return false;
		}
		if(!schemaKeyRangeCheck(key,value)){
			this.warn('g_settings_set_value: value for key \''+name+'\' in schema \''+this.schema.id+'\' is outside of valid range');
			return false;
		}
		return this.writeToBackend(key,value);
	}
	getEnum(name:string):number{
		const key=this.schema.getKey(name);
		if(!key.isEnum){
			this.warn('g_settings_get_enum() called on key \''+name+'\' which is not associated with an enumerated type');
			return -1;
		}
		const value=this.readFromBackend(key)??key.defaultValue;
		return key.strinfo!.find(([nick])=>nick===value.value)![1];
	}
	setEnum(name:string,value:number):boolean{
		const key=this.schema.getKey(name);
		if(!key.isEnum){
			this.warn('g_settings_set_enum() called on key \''+name+'\' which is not associated with an enumerated type');
			return false;
		}
		const nick=key.strinfo!.find(([,v])=>v===value)?.[0];
		if(nick==null){
			this.warn('g_settings_set_enum(): invalid enum value '+value+' for key \''+name+'\' in schema \''+this.schema.id+'\'.  Doing nothing.');
			return false;
		}
		return this.writeToBackend(key,{signature:'s',value:nick});
	}
	getStrv(name:string):string[]{
		return [...(this.getValue(name).value as string[])];
	}
	setStrv(name:string,value:readonly string[]|null):boolean{
		return this.setValue(name,{signature:'as',value:[...(value??[])]});
	}
	reset(name:string):void{
		this.backend.reset(this.path+name);
	}
	isWritable(name:string):boolean{
		return this.backend.getWritable(this.path+name);
	}
	getChild(name:string):GSettings{
		const child=this.schema.getChildSchema(name);
		if(!child)throw new Error('Schema \''+this.schema.id+'\' has no child \''+name+'\' or child schema not found');
		return new GSettings(child,this.backend,this.path+name+'/',this.warn);
	}
	// g_settings_bind with the default mappings for untyped vgtk properties:
	// booleans, numbers, strings (enum keys bind by nick) and string arrays
	bind(name:string,object:GObject,property:string,flags=G_SETTINGS_BIND_DEFAULT):()=>void{
		const key=this.schema.getKey(name);
		if(!(flags&(G_SETTINGS_BIND_GET|G_SETTINGS_BIND_SET)))flags|=G_SETTINGS_BIND_GET|G_SETTINGS_BIND_SET;
		const invert=!!(flags&G_SETTINGS_BIND_INVERT_BOOLEAN);
		if(invert&&key.type!=='b')throw new Error('g_settings_bind: G_SETTINGS_BIND_INVERT_BOOLEAN requires a boolean key');
		let running=false;
		const getMapping=(value:GVariant):unknown=>invert?!value.value:value.value;
		const setMapping=(value:unknown):GVariant|null=>{
			if(key.type==='b')return {signature:'b',value:invert?!value:!!value};
			if(key.type==='s')return typeof value==='string'?{signature:'s',value}:null;
			if(key.type==='as')return Array.isArray(value)?{signature:'as',value:value.map(String)}:null;
			if('ynqiuh'.includes(key.type))return typeof value==='number'&&Number.isInteger(value)?{signature:key.type,value}:null;
			if(key.type==='d')return typeof value==='number'?{signature:'d',value}:null;
			return null;
		};
		const keyChanged=()=>{
			if(running)return;
			running=true;
			object.setProperty(property,getMapping(this.readFromBackend(key)??key.defaultValue));
			running=false;
		};
		const propertyChanged=()=>{
			if(running)return;
			running=true;
			const variant=setMapping(object.getProperty(property));
			if(variant){
				if(!schemaKeyRangeCheck(key,variant))this.warn('GObject property \''+property+'\' is out of schema-specified range for key \''+name+'\' of \''+this.schema.id+'\': '+variantPrint(variant,true));
				else this.writeToBackend(key,variant);
			}
			running=false;
		};
		const ids:[GObject,number][]=[];
		if(flags&G_SETTINGS_BIND_SET){
			ids.push([object,object.connect('notify::'+property,propertyChanged)]);
			if(!(flags&G_SETTINGS_BIND_GET))propertyChanged();
		}
		if(flags&G_SETTINGS_BIND_GET){
			if(!(flags&G_SETTINGS_BIND_GET_NO_CHANGES))ids.push([this,this.connect('changed::'+name,keyChanged)]);
			keyChanged();
		}
		return ()=>{for(const [target,id] of ids)target.disconnect(id);};
	}
	override dispose():void{
		this.backend.unwatchTarget(this);
		super.dispose();
	}
}

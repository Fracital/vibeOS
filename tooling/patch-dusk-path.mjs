// Patch the one verified Dusk 1.0.1 POSIX join implementation during staging.
// Never modify node_modules. Fail if the upstream chunk changes unexpectedly.
import { createHash } from 'node:crypto';
import { Script, runInNewContext } from 'node:vm';

export const PATCH_REVISION = 'node-path-posix-join-v2+posix-metadata-signals-stdin-v4+bom-hashbang-import-cwd-v2+listen-port-string-v1';
export const WORLD_CHUNK = 'world-BkznAZzk.js';
const expectedSha256 = '9c6d6301de57a651397d32fb1364e58a60150b8e5482475eb7fa3e23d4450aed';
const oldJoin = String.raw`join=(...paths)=>paths.filter(Boolean).map((p,i)=>i===0?p.replace(/\\/+$/,""):p.replace(/^\\/+|\\/+$/g,"")).join("/")`;
const replacement = String.raw`join=(...paths)=>{for(let p of paths)if(typeof p!=="string"){let e=new TypeError("The path argument must be of type string. Received "+(p===null?"null":typeof p));e.code="ERR_INVALID_ARG_TYPE";throw e}let joined=paths.filter(p=>p.length>0).join("/");return joined?normalize(joined):"."}`;

// Node fs metadata calls were silent no-ops and process.on only reported
// SIGCHLD to the kernel. Route them to the vibeOS guest VFS and job-control
// IPC (src/dom/guestVfs.ts, src/dom/jobControl.ts). The guest source is a
// single-quoted string literal, so replacements contain no quote or backslash.
const metadataPatches = [
	// net.Server.listen took a numeric string (listen(process.env.PORT), Express apps) as the host
	// and bound port 0; Node reads it as the port
	[
		'typeof a=="number"?port=a:typeof a=="string"?host=a:',
		'typeof a==typeof 0?port=a:typeof a==typeof host?(String(Number(a))===a&&+a>=0&&+a<65536?port=+a:host=a):',
	],
	[
		'makeFallbackReadable=()=>{let stream=new EventEmitter;return stream.read=()=>{try{let v=__call3("proc.readStdin");return v===null?null:new Uint8Array(v)}catch{return null}},stream.resume=()=>stream,stream.pause=()=>stream,stream}',
		'makeFallbackReadable=()=>{let stream=new ReadStream(0);stream.isTTY=!1;return stream}',
	],
	// Dusk ReadStream inherits an empty _read method: no stdin bytes
	// ever enter it. Poll only while flowing or awaiting readable data.
	[
		'ReadStream=class extends Readable{isRaw=!1;isTTY=!0;columns=80;rows=24;constructor(_fd,opts)',
		'ReadStream=class extends Readable{isRaw=!1;isTTY=!0;columns=80;rows=24;_inputTimer=null;_readingInput=!1;_read(size){if(this.destroyed||this._ended||this._readingInput||this._inputTimer!==null)return;this._readingInput=!0;try{let bytes=__call("proc.readStdin",{wait:!1,max:size??65536});if(bytes===null)this.push(null);else if(bytes.length)this.push(globalThis.Buffer.from(bytes))}catch(error){this.destroy(error)}finally{this._readingInput=!1}if(!this.destroyed&&!this._ended&&this.readableLength<this.readableHighWaterMark&&(this.readableFlowing===!0||this.listenerCount("readable")>0)){this._inputTimer=setTimeout(()=>{this._inputTimer=null;if(this.readableFlowing===!0||this.listenerCount("readable")>0)this._read(this.readableHighWaterMark)},10)}}constructor(_fd,opts)',
	],

	[
		'this.blocks=Math.ceil(this.size/512)}isFile(){return this._isFile}isDirectory(){return this._isDirectory}isSymbolicLink(){return!1}isBlockDevice(){return!1}isCharacterDevice(){return!1}',
		'this.blocks=raw.blocks??Math.ceil(this.size/512);for(let k of ["uid","gid","ino","dev","nlink","rdev"])raw[k]!==void 0&&(this[k]=raw[k])}isFile(){return(this.mode&61440)===32768}isDirectory(){return(this.mode&61440)===16384}isSymbolicLink(){return(this.mode&61440)===40960}isBlockDevice(){return(this.mode&61440)===24576}isCharacterDevice(){return(this.mode&61440)===8192}',
	],
	[
		'chmodSync=(path,_mode)=>{normalizePath(path)}',
		'chmodSync=(path,mode)=>{call("vibe.fs.chmod",{path:normalizePath(path),mode:typeof mode=="string"?parseInt(mode,8):mode})}',
	],
	[
		'chownSync=(path,_uid,_gid)=>{normalizePath(path)},fchownSync=(_fd,_uid,_gid)=>{},lchownSync=chownSync,utimesSync=(path,_atime,_mtime)=>{normalizePath(path)}',
		'chownSync=(path,uid,gid)=>{call("vibe.fs.chown",{path:normalizePath(path),uid,gid})},fchownSync=(_fd,_uid,_gid)=>{},lchownSync=(path,uid,gid)=>{call("vibe.fs.chown",{path:normalizePath(path),uid,gid,follow:!1})},utimesSync=(path,atime,mtime)=>{let ms=v=>v instanceof Date?v.getTime():typeof v=="string"?Date.parse(v):v*1e3;call("vibe.fs.utimes",{path:normalizePath(path),atime:ms(atime),mtime:ms(mtime)})}',
	],
	[
		'accessSync=(path,_mode)=>{let filePath=normalizePath(path);if(call("fs.exists",{path:filePath})!==!0)throw errnoError("ENOENT","access",filePath)},realpathSync=path=>{let filePath=normalizePath(path);if(call("fs.exists",{path:filePath})!==!0)throw errnoError("ENOENT","realpath",filePath);return filePath}',
		'accessSync=(path,mode)=>{call("vibe.fs.access",{path:normalizePath(path),mode:mode??0})},realpathSync=path=>call("vibe.fs.realpath",{path:normalizePath(path)})',
	],
	['access:path=>promiseOp(()=>accessSync(path))', 'access:(path,mode)=>promiseOp(()=>accessSync(path,mode))'],
	// appendFile was read then rewrite in the guest, so concurrent appenders
	// lost lines and binary data went through UTF-8. Append in the kernel.
	[
		'appendFile:(path,data)=>{let existing2="";try{existing2=call6("fs.readFile",{path})}catch{}return call6("fs.writeFile",{path,data:existing2+data})}',
		'appendFile:(path,data)=>call6("vibe.fs.appendFile",{path,text:String(data)})',
	],
	[
		'appendFileSync=(path,data,_opts)=>{let filePath=normalizePath(path),existing2="";try{existing2=call("fs.readFile",{path:filePath})}catch{}let text=typeof data=="string"?data:bytesToString(toBuffer(data),"utf8");call("fs.writeFile",{path:filePath,data:existing2+text})}',
		'appendFileSync=(path,data,_opts)=>{let filePath=normalizePath(path);typeof data=="string"?call("vibe.fs.appendFile",{path:filePath,text:data}):call("vibe.fs.appendFile",{path:filePath,bytes:Array.from(toBuffer(data))})}',
	],
	// readFileSync and writeFileSync went through UTF-8 text, so binary data
	// was corrupted and encodings such as base64 or latin1 were ignored.
	[
		'readFileSync=(path,optsOrEnc)=>{let data=call("fs.readFile",{path:normalizePath(path)});return(typeof optsOrEnc=="string"?optsOrEnc:optsOrEnc?.encoding)?data:toBuffer(data)}',
		'readFileSync=(path,optsOrEnc)=>{let enc=typeof optsOrEnc=="string"?optsOrEnc:optsOrEnc?.encoding,filePath=normalizePath(path);if(enc==="utf8"||enc==="utf-8")return call("fs.readFile",{path:filePath});let buf=toBuffer(Uint8Array.from(call("fs.readFileBytes",{path:filePath})));return enc&&buf.toString?buf.toString(enc):buf}',
	],
	[
		'writeFileSync=(path,data,_opts)=>{let text=typeof data=="string"?data:bytesToString(toBuffer(data),"utf8");call("fs.writeFile",{path:normalizePath(path),data:text})}',
		'writeFileSync=(path,data,_opts)=>{let enc=typeof _opts=="string"?_opts:_opts?.encoding,filePath=normalizePath(path);if(typeof data=="string"&&(!enc||enc==="utf8"||enc==="utf-8")){call("fs.writeFile",{path:filePath,data});return}let bytes=typeof data=="string"&&globalThis.Buffer?globalThis.Buffer.from(data,enc):ArrayBuffer.isView(data)?new Uint8Array(data.buffer,data.byteOffset,data.byteLength):toBuffer(data);call("fs.writeFileBytes",{path:filePath,data:Array.from(bytes)})}',
	],
	// Relative fs paths reached the kernel unresolved and landed under /.
	[
		'normalizePath=path=>{if(typeof path=="string")return path;',
		'normalizePath=path=>{if(typeof path=="string"){let c=globalThis.process&&globalThis.process._cwd;return path&&path[0]!=="/"&&c?(c.endsWith("/")?c:c+"/")+path:path}',
	],
	[
		'umask(_mask){return 18}',
		'umask(mask){try{return __call3("vibe.umask",{mask:mask===void 0?null:typeof mask=="string"?parseInt(mask,8):mask})}catch{return 18}}',
	],
	// Kernel-dispatched code (timer callbacks, signal delivery) must not go
	// through the eval proxy that just-bash installs while a dsh script
	// runs: in a worker its context store stays active for the whole async
	// script, so it rejected every timer and `sleep` never woke up.
	[
		'if(isNativeWorker){let evalQueue=[],scheduled=!1,exited=!1,execute=async({js,primary})=>{try{await(0,eval)(',
		'if(isNativeWorker){let kernelEval=globalThis.eval,evalQueue=[],scheduled=!1,exited=!1,execute=async({js,primary})=>{try{await(0,kernelEval)(',
	],
	[
		'if(super.on(event,listener),event==="SIGCHLD")try{__call3("process.signal.listen"',
		'if(super.on(event,listener),typeof event=="string"&&event.startsWith("SIG"))try{__call3("process.signal.listen"',
	],
	// Node strips a leading BOM before the hashbang check; require() of a
	// BOM+hashbang file wrapped the hashbang into a function body, where it
	// does not parse ("#" not followed by identifier in Firefox).
	[
		'if(source.startsWith("#!")){let newline=source.indexOf(',
		'if(source.charCodeAt(0)===65279&&(source=source.slice(1)),source.startsWith("#!")){let newline=source.indexOf(',
	],
	// An ES module evaluates as the script Babel printed, with any hashbang
	// it kept: comment it out so it never depends on landing at byte 0.
	[
		'let source=call4("module.readSource",{path:id,mode:"import"});',
		'let source=call4("module.readSource",{path:id,mode:"import"});source.charCodeAt(0)===65279&&(source=source.slice(1)),source.startsWith("#!")&&(source="//"+source.slice(2));',
	],
	// A top-level import() (node -e, the REPL) resolved relative specifiers
	// from /, where Node resolves them from the working directory.
	[
		'globalThis.__import__=request2=>loader.import(request2,"/")',
		'globalThis.__import__=request2=>loader.import(request2,(globalThis.process&&globalThis.process.cwd?globalThis.process.cwd():"").replace(/[/]+$/,"")+"/[eval]")',
	],
];

const sha256 = (contents) => createHash('sha256').update(contents).digest('hex');

export const patchDuskPath = (source, chunkName = WORLD_CHUNK) => {
	if (chunkName !== WORLD_CHUNK) throw Error('Unsupported Dusk chunk: ' + chunkName);
	if (sha256(source) !== expectedSha256)
		throw Error('Dusk world chunk fingerprint mismatch. Review upstream before changing path.join.');
	const at = source.indexOf(oldJoin);
	if (at < 0 || source.indexOf(oldJoin, at + 1) !== -1)
		throw Error('Dusk path.join source signature missing or duplicated. Refusing to patch.');
	const following = source.slice(at + oldJoin.length, at + oldJoin.length + 23);
	if (!following.startsWith(',relative=(from,to)=>'))
		throw Error('Dusk path.join neighboring signature changed. Refusing to patch.');
	let patched = source.slice(0, at) + replacement + source.slice(at + oldJoin.length);
	for (const [before, after] of metadataPatches) {
		const index = patched.indexOf(before);
		if (index < 0 || patched.indexOf(before, index + 1) !== -1)
			throw Error('Dusk world metadata signature missing or duplicated. Refusing to patch.');
		if (/['\\]/.test(after)) throw Error('World patch text must not contain quotes or backslashes.');
		patched = patched.slice(0, index) + after + patched.slice(index + before.length);
	}
	if (patched.length >= 25 * 1024 * 1024) throw Error('Patched Dusk world chunk exceeds 25 MiB.');
	if (patched === source) throw Error('Dusk path patch did not modify the chunk.');
	// The chunk exports JavaScript source as a string. Checking only the outer
	// wrapper misses quoting mistakes that would break guest worker startup.
	const prefix = 'const world = ';
	const trailer = ';\nexport {\n  world as default\n};';
	if (!patched.startsWith(prefix) || !patched.includes(trailer)) throw Error('Unexpected Dusk world chunk wrapper.');
	const end = patched.indexOf(trailer);
	const literal = patched.slice(prefix.length, end);
	const guestSource = runInNewContext(literal);
	if (typeof guestSource !== 'string') throw Error('Dusk world payload is not a string.');
	new Script(guestSource, { filename: 'dusk-world-guest.js' });
	return { patched, upstreamSha256: expectedSha256, patchedSha256: sha256(patched) };
};

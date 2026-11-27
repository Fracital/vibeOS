// Differential tests against the actual staged Emscripten MEMFS implementation.
// No wasm execution is needed; load only its filesystem library in an isolated
// realm, with a fixed clock so inode and timestamp fields can be compared.
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {performance} from 'node:perf_hooks';

const loader = process.env.VIBEOS_MEMFS_LOADER ??
	new URL('../../../../.parity/vibeos-session-wasm/www/busybox.js', import.meta.url);
const source = readFileSync(new URL('../www/proc-worker.js', import.meta.url), 'utf8');
const fixed = 1700000000000;
class FixedDate extends Date {
	constructor(...args) { super(...(args.length ? args : [fixed])); }
	static now() { return fixed; }
}
function makeFS() {
	const text = readFileSync(loader, 'utf8');
	const a = text.indexOf('const EACCES = '), b = text.indexOf('const AT_FDCWD = ', a);
	assert(a >= 0 && b > a, 'staged Emscripten filesystem library');
	const fs = runInNewContext(text.slice(a,b) +
		'\nFS.nameTable=new Array(4096);FS.mount(MEMFS,{},"/");FS.mkdir("/tmp");FS.mkdir("/home");FS;',
		{console, crypto, Uint8Array, ArrayBuffer, SharedArrayBuffer, Date:FixedDate,
			TextEncoder, TextDecoder, Module:{}, HEAP8:new Uint8Array(1), growMemViews(){},
			assert(v){assert(v);}});
	let creates = 0;
	const create = fs.createNode;
	fs.createNode = (...args)=>{creates++;return create(...args);};
	return {fs, creates:()=>creates};
}
function eager(fs, root, linkError) {
	const bytes = new Uint8Array(root.buffer);
	let shared;
	for(const [path,mode] of root.index.dirs)try{fs.mkdir(path,mode);}catch{}
	for(const [path,mode,start,end] of root.index.files) {
		const node = fs.create(path,mode);
		if(!shared) {
			const base = node.stream_ops;
			const unshare = n=>{if(n.vibeosShared){n.vibeosShared=false;n.contents=n.contents.slice(0,n.usedBytes);}};
			shared = {...base,write(stream,...args){unshare(stream.node);return base.write(stream,...args);},
				msync(stream,...args){unshare(stream.node);return base.msync(stream,...args);}};
		}
		node.contents=bytes.subarray(start,end);node.usedBytes=end-start;node.vibeosShared=true;node.stream_ops=shared;
	}
	for(const [path,target] of root.index.links)try{fs.symlink(target,path);}catch(e){linkError(path,e);}
}
function lazy(fs, root, errors) {
	// Run with the same deterministic time as MEMFS itself.
	const fn = runInNewContext(source+'\npopulatePackedRoot;', {self:{}, Uint8Array, Date:FixedDate});
	fn(fs,root,(path,e)=>errors.push([path,e.errno]));
}
function fixture() {
	const buffer=new SharedArrayBuffer(12);new Uint8Array(buffer).set([1,2,3,4,5,6,7,8,9,10,11,12]);
	return {buffer,index:{dirs:[['/',0o40755],['/tmp',0o40755],['/usr',0o40755],['/usr/a',0o40755],['/usr/b',0o40755],['/usr/empty',0o40755]],
		files:[['/usr/a/z',0o100640,0,3],['/usr/a/10',0o100755,3,6],['/usr/a/2',0o100600,6,9],['/usr/b/f',0o100644,9,12],['/usr/a/empty',0o100644,12,12]],
		links:[['/usr/a/link','z'],['/usr/b/abs','/usr/a/10'],['/usr/a/dangling','missing'],['/usr/a/z','duplicate']]}};
}
const json = x=>JSON.parse(JSON.stringify(x));
const err = fn=>{try{fn();return null;}catch(e){return e.errno;}};
const options = {skip:!existsSync(loader)&&'stage BusyBox loader for actual MEMFS oracle'};
function pair(root=fixture()) {
	const a=makeFS(),b=makeFS(),errorsA=[],errorsB=[];
	eager(a.fs,root,(p,e)=>errorsA.push([p,e.errno]));
	lazy(b.fs,root,errorsB);
	assert.deepEqual(errorsA,errorsB);
	return [a,b,root];
}
test('packed entries reserve eager inode IDs and directory keys, but defer allocation',options,()=>{
	const [a,b]=pair();
	assert.equal(a.creates()-b.creates(),7); // duplicate link materializes z
	assert.equal(a.fs.nextInode,b.fs.nextInode);
	for(const dir of ['/','/usr','/usr/a','/usr/b','/usr/empty'])assert.deepEqual(json(a.fs.readdir(dir)),json(b.fs.readdir(dir)));
	const before=b.creates();
	for(const p of ['/usr/b/abs','/usr/a/dangling','/usr/a/empty','/usr/a/2','/usr/a/10','/usr/a/link','/usr/a/z','/usr/b/f']){
		assert.deepEqual(json(a.fs.lstat(p)),json(b.fs.lstat(p)));
	}
	assert.equal(b.creates()-before,7);
	assert.equal(a.fs.nextInode,b.fs.nextInode);
	for(const p of ['/usr/a/link','/usr/b/abs'])assert.deepEqual(json(a.fs.stat(p)),json(b.fs.stat(p)));
	for(const p of ['/usr/a/link','/usr/b/abs','/usr/a/dangling'])assert.equal(a.fs.readlink(p),b.fs.readlink(p));
	assert.equal(err(()=>b.fs.stat('/usr/a/dangling')),44);
	for(const f of [a.fs,b.fs])f.create('/usr/new',0o600);
	assert.deepEqual(json(a.fs.stat('/usr/new')),json(b.fs.stat('/usr/new')));
});
test('rename, unlink, directory move, overwrite, and create retain eager behavior',options,()=>{
	const [a,b]=pair();
	const operations=[
		f=>f.rmdir('/usr/a'),f=>f.create('/usr/a/2'),f=>f.rename('/usr/a/10','/usr/b/f'),
		f=>f.unlink('/usr/a/empty'),f=>f.rename('/usr/a','/usr/moved'),
		f=>f.unlink('/usr/moved/dangling'),f=>f.mkdir('/usr/moved/dir'),
		f=>f.rename('/usr/b','/usr/empty'),f=>f.create('/usr/moved/10',0o644),
		f=>f.unlink('/usr/moved/2'),f=>f.create('/usr/moved/2',0o644)
	];
	for(const op of operations)assert.equal(err(()=>op(a.fs)),err(()=>op(b.fs)));
	for(const dir of ['/usr','/usr/moved','/usr/empty'])assert.deepEqual(json(a.fs.readdir(dir)),json(b.fs.readdir(dir)));
	for(const p of ['/usr/moved/z','/usr/moved/link','/usr/moved/2','/usr/moved/10','/usr/empty/f','/usr/empty/abs']){
		assert.deepEqual(json(a.fs.lstat(p)),json(b.fs.lstat(p)));
	}
	assert.equal(a.fs.nextInode,b.fs.nextInode);
});
test('open, truncate, write and msync never modify packed bytes or another process',options,()=>{
	const [a,b,root]=pair();
	const original=Array.from(new Uint8Array(root.buffer));
	const other=makeFS();lazy(other.fs,root,[]);
	for(const f of [a.fs,b.fs]){
		const stream=f.open('/usr/a/10','r+');
		f.write(stream,new Uint8Array([99]),0,1,1);
		stream.node.stream_ops.msync(stream,new Uint8Array([88]),0,1,0);
		f.close(stream);
		assert.deepEqual(Array.from(f.readFile('/usr/a/10')),[88,99,6]);
		f.truncate('/usr/a/2',1);
		assert.deepEqual(Array.from(f.readFile('/usr/a/2')),[7]);
		const opened=f.open('/usr/a/empty','w');f.close(opened);
		assert.equal(f.stat('/usr/a/empty').size,0);
	}
	assert.deepEqual(Array.from(new Uint8Array(root.buffer)),original);
	assert.deepEqual(Array.from(other.fs.readFile('/usr/a/10')),[4,5,6]);
	assert.deepEqual(Array.from(other.fs.readFile('/usr/a/2')),[7,8,9]);
});
const image = process.env.VIBEOS_PACKED_INDEX ??
	new URL('../../../../.parity/vibeos-session-wasm/www/rootfs.json', import.meta.url);
test('whole staged packed image: listing order, all inode/stat fields, and startup allocation benchmark',
	{skip:(!existsSync(loader)||!existsSync(image))&&'stage the pinned root image and loader'},()=>{
	const index=JSON.parse(readFileSync(image,'utf8'));
	const root={index,buffer:new SharedArrayBuffer(index.size)};
	const times={eager:[],lazy:[]};let entries;
	for(let i=0;i<6;i++){
		const runs=i%2?[['lazy',makeFS()],['eager',makeFS()]]:[['eager',makeFS()],['lazy',makeFS()]];
		for(const [kind,r] of runs){
			const t=performance.now();
			if(kind==='lazy')lazy(r.fs,root,[]);else eager(r.fs,root,()=>{});
			times[kind].push({ms:performance.now()-t,allocated:r.creates()});
		}
		const a=runs.find(([k])=>k==='eager')[1],b=runs.find(([k])=>k==='lazy')[1];
		entries=[a.creates(),b.creates()];assert.equal(a.fs.nextInode,b.fs.nextInode);
		for(const [path] of index.dirs)assert.deepEqual(json(a.fs.readdir(path)),json(b.fs.readdir(path)));
		assert.equal(b.creates(),entries[1],'readdir must not allocate files');
		if(i===0){
			for(const [path] of [...index.files,...index.links].reverse())assert.deepEqual(json(a.fs.lstat(path)),json(b.fs.lstat(path)));
			assert.equal(a.creates(),b.creates());
		}
	}
	console.log('ROOTFS_STARTUP',JSON.stringify({files:index.files.length,dirs:index.dirs.length,links:index.links.length,entries,times}));
});

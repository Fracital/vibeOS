import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {createSessionFiles} from '../platform/sessionFiles.mjs';
test('page facade owns root operations, extended stat and atomic copy',async()=>{
	const root={index:{links:[['/usr/share/b','a'],['/etc/mtab','/proc/self/mounts']]}};
	const calls=[];
	const fs=createSessionFiles(root,{page(...args){calls.push(args);return 'facade';}}, {},'/home/user');
	const options={destination:'/tmp/new',overwrite:false,noFollowSource:true};
	assert.equal(await fs('copy','/usr/share/b',options),'facade');
	assert.equal(await fs('statfs','/usr/share/b'),'facade');
	assert.equal(await fs('stat','/usr/share/b',{follow:true}),'facade');
	assert.equal(await fs('lstat','/usr/share/b'),'facade');
	assert.equal(await fs('create','/home/user/a',{exclusive:true}),'facade');
	assert.deepEqual(calls,[['copy','/usr/share/b',options],['statfs','/usr/share/b',undefined],['stat','/usr/share/b',{follow:true}],['lstat','/usr/share/b',undefined],['create','/home/user/a',{exclusive:true}]]);
});
test('worker procfs facade receives the registered caller PID, also for packed alias',async()=>{
	const calls=[];
	const fs=createSessionFiles({index:{links:[['/etc/mtab','/proc/self/mounts']]}}, {page(){throw Error('unexpected generic call');}}, {
		readProc:async(...args)=>{calls.push(args);return new Uint8Array([65]);},
	},'/home/guest');
	assert.deepEqual(await fs('read','/proc/self/status',undefined,321),new Uint8Array([65]));
	assert.equal(await fs('text','/etc/mtab',undefined,321),'A');
	assert.deepEqual(calls,[['read','/proc/self/status',321],['read','/proc/self/mounts',321]]);
});

test('guest bytes returned by iframe filesystem are copied into page realm without coercing nonbyte results',async()=>{
	const bytes=runInNewContext('Uint8Array.of(0,255,12)');
	const info={mode:0o100644,mtime:null,filesystemId:'rootfs'};
	const fs=createSessionFiles({index:{links:[]}}, {page(op){return op==='read'?bytes:info;}}, {},'/home/user');
	const actual=await fs('read','/usr/share/fonts/a.ttf');
	assert(actual instanceof Uint8Array);assert.deepEqual(actual,Uint8Array.of(0,255,12));assert.equal(await fs('stat','/usr/share/fonts/a.ttf'),info);
});

test('GFile contents uses the real standalone guest handle through chmod, write, sync and close',async()=>{
	const {KernelFs,OP}=await import('../../../wasm/xfce/session-wasm/www/kernel-fs.mjs');
	const kernel=new KernelFs({home:'/home/user'});await kernel.start();
	const files=createSessionFiles({index:{links:[]}},kernel,{},'/home/user');
	const path='/home/user/history';
	kernel.page('write',path,'old');
	kernel.setAttrs(kernel.resolve(path),{mode:0o444});
	const original=kernel.request.bind(kernel),calls=[];
	kernel.request=(pid,op,a,b,payload)=>{calls.push({pid,op,a,b});return original(pid,op,a,b,payload);};
	assert.equal(await files('g-file-contents',path,Uint8Array.of(1,2,3),321),null);
	assert.deepEqual(kernel.page('read',path),Uint8Array.of(1,2,3));
	assert.equal(kernel.page('stat',path).mode&0o777,0o444);
	assert.deepEqual(kernel.page('list','/home/user'),['history']);
	assert.equal(kernel.handles.size,0);
	assert.deepEqual(calls.map(c=>c.op),[OP.MKNOD,OP.OPEN,OP.HSETATTR,OP.WRITE,OP.FSYNC,OP.CLOSE,OP.RENAME,OP.OPEN,OP.FSYNC,OP.CLOSE]);
	const handle=calls[2].a;
	assert.ok(calls.slice(2,6).every(c=>c.a===handle&&c.pid===321));
	calls.length=0;
	assert.equal(await files('g-file-contents','/home/user/new',Uint8Array.of(4),321),null);
	assert.deepEqual(calls.map(c=>c.op),[OP.MKNOD,OP.OPEN,OP.WRITE,OP.CLOSE,OP.RENAME]);
	assert.equal(kernel.page('stat','/home/user/new').mode&0o777,0o644);
});

test('GFile contents preserves destination and cleans only its own temp on each failure phase',async()=>{
	const {KernelFs,OP}=await import('../../../wasm/xfce/session-wasm/www/kernel-fs.mjs');
	for(const [phase,op,errno] of [['create',OP.MKNOD,2],['chmod',OP.HSETATTR,2],['write',OP.WRITE,51],['sync',OP.FSYNC,29],['close',OP.CLOSE,29],['rename',OP.RENAME,31]]){
		const kernel=new KernelFs({home:'/home/user'});await kernel.start();
		const files=createSessionFiles({index:{links:[]}},kernel,{},'/home/user');
		const path='/home/user/history';
		kernel.page('write',path,'old');
		const original=kernel.request.bind(kernel);
		let failed=false;
		kernel.request=(pid,n,a,b,payload)=>{
			if(n===op&&!failed){failed=true;if(n===OP.CLOSE)original(pid,n,a,b,payload);return {value:-errno};}
			return original(pid,n,a,b,payload);
		};
		const failure=await files('g-file-contents',path,Uint8Array.of(1,2),321);
		assert.equal(failure.phase,phase);assert.equal(failure.errno,errno);
		assert.match(failure.temp,/history\.[A-Z0-9]{6}$/);
		assert.equal(kernel.page('text',path),'old');
		assert.deepEqual(kernel.page('list','/home/user'),['history']);
		assert.equal(kernel.handles.size,0);
	}
});

test('GFile contents retries exclusive name collisions and partial/interrupted writes',async()=>{
	const {KernelFs,OP}=await import('../../../wasm/xfce/session-wasm/www/kernel-fs.mjs');
	const kernel=new KernelFs({home:'/home/user'});await kernel.start();
	const files=createSessionFiles({index:{links:[]}},kernel,{},'/home/user');
	const path='/home/user/history',original=kernel.request.bind(kernel);
	let collision,interrupted=false,partial=false;
	kernel.request=(pid,op,a,b,payload)=>{
		if(op===OP.MKNOD&&!collision){
			const n=new DataView(payload.buffer,payload.byteOffset,4).getUint32(0,true);
			collision=JSON.parse(new TextDecoder().decode(payload.subarray(4,4+n))).name;
			kernel.page('write','/home/user/'+collision,'other writer');
		}
		if(op===OP.WRITE&&!interrupted){interrupted=true;return {value:-27};}
		if(op===OP.WRITE&&!partial){partial=true;return original(pid,op,a,b,payload.subarray(0,payload.length-1));}
		return original(pid,op,a,b,payload);
	};
	assert.equal(await files('g-file-contents',path,Uint8Array.of(1,2,3),321),null);
	assert.deepEqual(kernel.page('read',path),Uint8Array.of(1,2,3));
	assert.equal(kernel.page('text','/home/user/'+collision),'other writer');
	assert.equal(kernel.handles.size,0);
});

test('GFile contents retries interrupted fsync and does not retry interrupted close',async()=>{
	const {KernelFs,OP}=await import('../../../wasm/xfce/session-wasm/www/kernel-fs.mjs');
	const kernel=new KernelFs({home:'/home/user'});await kernel.start();
	const files=createSessionFiles({index:{links:[]}},kernel,{},'/home/user');
	const path='/home/user/history',original=kernel.request.bind(kernel),syncs=new Map(),closes=new Map();
	kernel.page('write',path,'old');
	kernel.request=(pid,op,a,b,payload)=>{
		if(op===OP.FSYNC){
			syncs.set(a,(syncs.get(a)??0)+1);
			if(syncs.get(a)===1)return {value:-27};
		}
		if(op===OP.CLOSE){
			closes.set(a,(closes.get(a)??0)+1);
			original(pid,op,a,b,payload);
			return {value:-27};
		}
		return original(pid,op,a,b,payload);
	};
	assert.equal(await files('g-file-contents',path,Uint8Array.of(1,2),321),null);
	assert.deepEqual(kernel.page('read',path),Uint8Array.of(1,2));
	assert.deepEqual([...syncs.values()],[2,2]);
	assert.deepEqual([...closes.values()],[1,1]);
	assert.deepEqual(kernel.page('list','/home/user'),['history']);
	assert.equal(kernel.handles.size,0);
});

test('built-in wallpapers merge into /usr/share/backgrounds/xfce and fetch lazily with cache',async()=>{
	const fs=createSessionFiles({index:{links:[]}},{
		page(op,path){
			if(op==='list'&&path==='/usr/share/backgrounds/xfce')return ['xfce-verticals.png','xfce-stripes.png'];
			throw Object.assign(Error('ENOENT: '+path),{code:'ENOENT',errno:44});
		},
	},{},'/home/user');
	const rootEntries=await fs('list','/usr/share/backgrounds/xfce');
	assert.ok(rootEntries.includes('xfce-verticals.png'));
	assert.ok(rootEntries.includes('darcy'));
	assert.ok(rootEntries.includes('spek'));
	assert.ok(rootEntries.includes('vibeOS'));
	assert.ok(rootEntries.includes('BlackSand.jpg'));
	assert.ok(rootEntries.includes('rs-227969-kanye.webp'));
	assert.ok(rootEntries.includes('wall.gif'));
	const darcyEntries=await fs('list','/usr/share/backgrounds/xfce/darcy');
	assert.ok(darcyEntries.includes("darcy's room.jpeg"));
	assert.ok(darcyEntries.includes('low'));
	const st=await fs('stat',"/usr/share/backgrounds/xfce/darcy/darcy's room.jpeg");
	assert.equal(st.type,'file');
	assert.equal(st.size,514726);
	const origFetch=globalThis.fetch;
	let fetches=0;
	globalThis.fetch=async url=>{
		fetches++;
		assert.equal(url,"/wallpapers/darcy/darcy's%20room.jpeg");
		return new Response(Uint8Array.of(0xff,0xd8,0xff,0xe0));
	};
	try{
		const a=await fs('read',"/usr/share/backgrounds/xfce/darcy/darcy's room.jpeg");
		const b=await fs('read',"/usr/share/backgrounds/xfce/darcy/darcy's room.jpeg");
		assert.deepEqual(a,Uint8Array.of(0xff,0xd8,0xff,0xe0));
		assert.deepEqual(b,Uint8Array.of(0xff,0xd8,0xff,0xe0));
		assert.equal(fetches,1);
	}finally{
		globalThis.fetch=origFetch;
	}
});

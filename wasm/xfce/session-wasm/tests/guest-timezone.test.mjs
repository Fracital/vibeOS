import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {createContext,runInContext} from 'node:vm';
import {GUEST_TIME_ZONE,guestLocaltimeBytes,packGuestLocaltime} from '../www/guest-timezone.mjs';
import {rootImagePage} from '../www/kernel-fs.mjs';
import {ProcKernel} from '../www/proc-kernel.mjs';

const pthread = readFileSync(new URL('../www/pthread-port.js',import.meta.url),'utf8');
const proc = readFileSync(new URL('../www/proc-worker.js',import.meta.url),'utf8');
function realm(name='process') {
	const posts=[],imports=[];
	const context=createContext({name,URL,MessageChannel,location:{href:'https://example.test/pthread-port.js'},importScripts(url){imports.push(url);}});
	runInContext('globalThis.self=globalThis;globalThis.originalDate=Date;',context);
	runInContext(pthread,context);
	return {context,posts,imports,eval:s=>runInContext(s,context)};
}
test('system UTC TZif has exactly one standard zero-offset transition type',()=>{
	const f=guestLocaltimeBytes(),v=new DataView(f.buffer);
	assert.equal(GUEST_TIME_ZONE,'UTC');
	assert.equal(f.length,54);
	assert.equal(new TextDecoder().decode(f.subarray(0,4)),'TZif');
	assert.deepEqual([20,24,28,32,36,40].map(x=>v.getUint32(x)),[0,0,0,0,1,4]);
	assert.equal(v.getInt32(44),0);assert.equal(f[48],0);assert.equal(f[49],0);
	assert.deepEqual([...f.subarray(50)],[85,84,67,0]);
});
test('packing localtime preserves original bytes, offsets, links and makes one immutable file',async()=>{
	const index={size:3,dirs:[['/etc',0o40755]],files:[['/etc/old',0o100644,0,2],['/etc/localtime',0o100644,2,3]],links:[['/etc/localtime','/bad'],['/etc/link','old']]};
	const data=new Uint8Array([1,2,3]);
	const root=packGuestLocaltime(index,data);
	assert.deepEqual([...new Uint8Array(root.buffer).subarray(0,3)],[1,2,3]);
	assert.equal(root.index.size,57);assert.equal(index.size,3);
	assert.deepEqual(root.index.files[0],index.files[0]);
	assert.deepEqual(root.byPath.get('/etc/localtime'),['/etc/localtime',0o100444,3,57]);
	assert.deepEqual(root.index.links,[['/etc/link','old']]);
	const page=rootImagePage(root,()=>{throw Error('unexpected backing access')});
	assert.deepEqual(await page('read','/etc/localtime'),guestLocaltimeBytes());
	assert.equal((await page('stat','/etc/localtime')).mode,0o100444);
});
test('UTC realm localtime/mktime getters and epoch preserve dates, including rollover and leap day',()=>{
	const r=realm();
	r.eval("self.vibeosPageThreads(()=>{},'UTC')");
	const values=r.eval(`JSON.stringify([
		[Date.UTC(2026,10,27,3,59),new Date(2026,10,27,3,59).getTime()],
		[...['getFullYear','getMonth','getDate','getDay','getHours','getMinutes','getSeconds','getTimezoneOffset'].map(m=>new Date(0)[m]())],
		new Date(2024,1,29,23,59,59,123).toISOString(),
		(()=>{const d=new Date(Date.UTC(2024,1,29,23,59));d.setMinutes(60);return d.toISOString()})(),
		new Date(99,0,1).getYear(), Number.isNaN(new Date(NaN).getTimezoneOffset()),
		Date.now()-originalDate.now(),typeof Date()
	])`);
	const v=JSON.parse(values);
	assert.equal(v[0][0],v[0][1]);
	assert.deepEqual(v[1],[1970,0,1,4,0,0,0,0]);
	assert.equal(v[2],'2024-02-29T23:59:59.123Z');assert.equal(v[3],'2024-03-01T00:00:00.000Z');
	assert.equal(v[4],99);assert.equal(v[5],true);assert.ok(Math.abs(v[6])<100);assert.equal(v[7],'string');
	assert.equal(r.eval('new originalDate(0).getTime()'),0);
});
test('legacy and unsupported explicit zone realms keep original Date',()=>{
	for(const zone of [undefined,null,'America/New_York']){
		const r=realm();r.context.zone=zone;r.eval('self.vibeosPageThreads(()=>{},zone)');
		assert.equal(r.eval('Date===originalDate'),true);
	}
});
test('process and pthread transports carry the same zone before importing the program',()=>{
	const r=realm();const messages=[];
	r.context.emit=msg=>messages.push(msg);
	r.eval("self.vibeosPageThreads(emit,'UTC');self.testThread=new Worker('program.js')");
	assert.equal(messages[0].timeZone,'UTC');
	const t=realm('em-pthread');
	const port={postMessage(){},onmessage:null};
	t.context.init={port,url:'program.js',module:false,timeZone:messages[0].timeZone};
	t.eval('self.onmessage({data:init})');
	assert.deepEqual(t.imports,['program.js']);
	assert.equal(t.eval('new Date(0).getHours()'),0);
	messages[0].port.close();r.eval('self.testThread.terminate()');
});
test('kernel sends system zone to process and pthread, inherited TZ may override it',()=>{
	const workers=[];
	const kernel=new ProcKernel({programs:{program:{script:'program.js',factory:'Factory'}},log(){},system:{timeZone:'UTC'},pthreadUrl:'pthread-port.js',workerFactory(url,options){const worker={url,options,messages:[],postMessage(msg){this.messages.push(msg)},terminate(){}};workers.push(worker);return worker;}});
	const pid=kernel.spawn({path:'program',envp:[]});
	assert.equal(workers[0].messages[0].timeZone,'UTC');
	workers[0].onmessage({data:{type:'pthread-worker',id:1,url:'program.js',port:{close(){}},timeZone:'UTC'}});
	assert.equal(workers[1].messages[0].timeZone,'UTC');
	kernel.spawn({path:'program',envp:['TZ=UTC0']});
	assert.equal(workers[2].messages[0].timeZone,'UTC0');
	workers[0].onmessage({data:{type:'proc-exit',code:0}});
	workers[2].onmessage({data:{type:'proc-exit',code:0}});
	assert.ok(kernel.procs.get(pid).exited);
});
test('proc-worker hands its init zone to the pthread runtime before loading factory',()=>{
	const order=[];
	const context=createContext({self:{location:{href:'https://example.test/proc-worker.js'},vibeosPageThreads(_post,zone){order.push(zone);return ()=>{}},Factory(){order.push('factory');return Promise.resolve()}},URL,TextEncoder,TextDecoder,Uint8Array,setTimeout,importScripts(url){order.push(url)},postMessage(){}});
	runInContext(proc,context);
	context.self.onmessage({data:{script:'program.js',factory:'Factory',pid:1,argv:['program'],env:{TZ:'UTC'},timeZone:'UTC',pthreadUrl:'pthread-port.js'}});
	assert.deepEqual(order,['pthread-port.js','UTC','program.js','factory']);
});

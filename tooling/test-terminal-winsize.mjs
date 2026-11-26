import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const js=ts.transpileModule(readFileSync(new URL('../src/dom/terminalPty.ts',import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
const {TerminalPtyPort}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
const size=(columns,rows,pixelWidth=0,pixelHeight=0)=>({columns,rows,pixelWidth,pixelHeight});
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('outer query seeds idle geometry before input and preserves last size on failure',async()=>{
	const events=[],resize=deferred();let current=size(99,39,792,663),failure;
	const p=new TerminalPtyPort({getWinsize:async()=>{if(failure)throw failure;return current;},resize:s=>{events.push(['resize',s]);return resize.promise;},write:b=>events.push(['write',...b]),output(){},error:e=>events.push(['error',e.message])},size(80,24));
	const writing=p.writeFromOuter(Uint8Array.of(9));await tick();
	assert.deepEqual(events,[['resize',current]]);
	resize.resolve();await writing;
	assert.deepEqual(events,[['resize',current],['write',9]]);
	failure=Error('ioctl failed');await p.writeFromOuter(Uint8Array.of(13));
	assert.deepEqual(events.slice(-2),[['error','ioctl failed'],['write',13]]);
	assert.deepEqual(p.winsize,current);
});
test('new SIGWINCH geometry defeats older in-flight query',async()=>{
	const query=deferred(),resizes=[],p=new TerminalPtyPort({getWinsize:()=>query.promise,resize:s=>resizes.push(s),write(){},output(){},error:assert.fail},size(80,24));
	const refreshing=p.refreshWinsize();p.resize(size(101,40,808,680));query.resolve(size(99,39));
	await refreshing;assert.deepEqual(p.winsize,size(101,40,808,680));assert.deepEqual(resizes,[p.winsize]);
});
test('foreground reserves input during query, hands off queried size and waits for EOF',async()=>{
	const query=deferred(),exit=deferred(),seen=[],p=new TerminalPtyPort({getWinsize:()=>query.promise,resize:s=>seen.push(['resize',s]),write:()=>assert.fail('idle input'),output(){},error:assert.fail},size(80,24));
	let handlers;
	const running=p.run(async(_argv,options,h)=>{handlers=h;seen.push(['spawn',options]);return {write:async b=>{seen.push(['key',...b]);return b.length;},resize:async()=>{},wait:()=>exit.promise,close:async()=>{},signal:async()=>{}};},['test'],{cwd:'/tmp'});
	assert.equal(p.ownsForeground,true);await p.writeFromOuter(Uint8Array.of(65));
	query.resolve(size(99,39,792,663));await tick();
	assert.deepEqual(seen,[['resize',size(99,39,792,663)],['spawn',{cwd:'/tmp',...size(99,39,792,663)}],['key',65]]);
	exit.resolve(0);await tick();assert.equal(p.ownsForeground,true);handlers.onEnd();assert.equal(await running,0);assert.equal(p.ownsForeground,false);
});
test('foreground rejects failed geometry and cancellation before spawn',async()=>{
	for(const mode of ['fail','cancel']){
		const q=deferred(),controller=new AbortController(),p=new TerminalPtyPort({getWinsize:()=>q.promise,resize(){},write(){},output(){},error:assert.fail},size(80,24));
		const running=p.run(async()=>assert.fail('spawned'),['test'],{signal:controller.signal});
		if(mode==='fail')q.reject(Error('unallocated'));else{controller.abort();q.resolve(size(100,40));}
		await assert.rejects(running,mode==='fail'?/unallocated/:/Aborted/);assert.equal(p.ownsForeground,false);
	}
});
test('overlapping real ioctl queries accept newest result, independent of reply order',async()=>{
	for(const newestFirst of [false,true]){
		const queries=[deferred(),deferred()];let calls=0;
		const p=new TerminalPtyPort({getWinsize:()=>queries[calls++].promise,resize(){},write(){},output(){},error:assert.fail},size(80,24));
		const old=p.refreshWinsize(),recent=p.refreshWinsize();
		if(newestFirst){queries[1].resolve(size(102,41));await recent;queries[0].resolve(size(99,39));}
		else{queries[0].resolve(size(99,39));await old;queries[1].resolve(size(102,41));}
		await Promise.all([old,recent]);assert.deepEqual(p.winsize,size(102,41));
	}
});

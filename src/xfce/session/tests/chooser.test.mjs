import test from 'node:test';
import assert from 'node:assert/strict';
import { XfsmChooser } from '../xfsm-chooser.ts';
import { XfsmSessionStore } from '../xfsm-session-store.ts';

test('saved session listing follows LastAccess and guest preview paths', async () => {
	const text = '[Other]\nX=1\n[Session: Old]\nLastAccess=1\n[Session: New]\nLastAccess=5\n[Session: Same]\nLastAccess=5\n';
	const store = new XfsmSessionStore({
		mkdir: async()=>{},readDir:async()=>['xfce4-session-vibeos:0'],readFile:async()=>new TextEncoder().encode(text),
	}, '/home/guest/.cache/sessions/xfce4-session-vibeos:0');
	assert.deepEqual(await store.listSessions(), [
		{name:'New',atime:5,previewPath:'/home/guest/.cache/sessions/thumbs-vibeos:0/New.png'},
		{name:'Same',atime:5,previewPath:'/home/guest/.cache/sessions/thumbs-vibeos:0/Same.png'},
		{name:'Old',atime:1,previewPath:'/home/guest/.cache/sessions/thumbs-vibeos:0/Old.png'},
	]);
});

test('chooser resolves guest previews and follows upstream response transitions', async () => {
	const released = [];
	const chooser = await XfsmChooser.create([
		{name:'A',atime:2,previewPath:'/a'},
		{name:'B',atime:1,previewPath:'/b'},
	], {
		lookup:async path=>path==='/a'?{url:'blob:a',releaseId:'a'}:undefined,
		release:id=>released.push(id),
	}, {lookup:async()=>({url:'logo'})},2);
	try {
		assert.deepEqual(chooser.model().rows.map(row=>row.preview),['blob:a','logo']);
		assert.equal(chooser.start(),undefined);
		chooser.select('A');
		chooser.deleteSession();
		assert.deepEqual(chooser.model().rows.map(row=>row.name),['B']);
		chooser.select('B');
		chooser.newSession();
		assert.equal(chooser.submitName(''),undefined);
		chooser.cancel();
		assert.equal(chooser.mode,'choose');
		assert.deepEqual(chooser.start(),{kind:'load',name:'B'});
	} finally { chooser.dispose(); }
	assert.deepEqual(released,['a']);
	const fresh = new XfsmChooser([], {release(){}});
	fresh.newSession();
	assert.deepEqual(fresh.submitName('Other'),{kind:'new',name:'Other'});
	const logout = new XfsmChooser([], {release(){}});
	assert.deepEqual(logout.cancel(),{kind:'logout'});
});

test('boot modal delivers responses before startup settles and always releases previews', async () => {
	const {chooseSession} = await import('../xfsm-chooser-boot.ts');
	let receiver, closes=0;
	const models=[], released=[];
	const services={
		display:{monitors:()=>[{id:'a',primary:true,scale:2}],activeMonitor:()=> 'a'},
		icons:{lookup:async(name,size,scale)=>{assert.equal(scale,2);return {url:name};}},
		thumbnails:{lookup:async()=>({url:'preview',releaseId:'preview-1'}),release:id=>released.push(id)},
	};
	const done=chooseSession({openBootModal:async(options,handler)=>{
		assert.equal(options.kind,'popup');
		receiver=handler;
		handler.receive({type:'ready'});
		return {close:async()=>{closes++;}};
	}}, {services,send:(type,payload)=>models.push({type,payload})}, [{name:'Old',atime:10,previewPath:'/old'}]);
	while(!receiver) await new Promise(resolve=>setImmediate(resolve));
	assert.equal(models.at(-1).payload.mode,'choose');
	receiver.receive({type:'chooser-new'});
	assert.equal(models.at(-1).payload.mode,'new');
	receiver.receive({type:'chooser-name',payload:''});
	assert.equal(models.at(-1).payload.mode,'new');
	receiver.receive({type:'chooser-cancel'});
	assert.equal(models.at(-1).payload.mode,'choose');
	receiver.receive({type:'chooser-load',payload:'Old'});
	assert.deepEqual(await done,{kind:'load',name:'Old'});
	assert.equal(closes,1);
	assert.deepEqual(released,['preview-1']);
});

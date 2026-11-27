const { test } = require('node:test');
const assert = require('node:assert/strict');
const { interfaces, busNames, exportOnConnection, introspectionXml, ThunarDBusError } = require('../thunar-dbus-service.ts');
function fixture(failAt) {
	const calls=[], replies=[], signals=[], invocations=[];
	let listener, closed=false;
	const peer={
		async busCall(member,signature,values){calls.push([member,signature,values]);return [member==='RequestName' && values[0]===failAt?3:1]},
		onMessage(cb){listener=cb;return ()=>{listener=undefined}},
		reply(message,signature,values,error){replies.push([message.serial,signature,values,error])},
		signal(s){signals.push(s)}, close(){closed=true},
	};
	const handlers=Object.fromEntries(interfaces.map(i=>[i.name,Object.fromEntries(Object.entries(i.methods).map(([member,m])=>[member,args=>{invocations.push([i.name,member,args]);return m.output==='b'?[true]:[]}]))]));
	let serial=0;
	async function send(path,iface,member,signature,body,flags=0){
		const fields=new Map([[1,{value:path}],[3,{value:member}],[8,{value:signature}]]);
		if(iface!==undefined) fields.set(2,{value:iface});
		listener({type:1,flags,serial:++serial,fields,body});
		await new Promise(resolve=>setImmediate(resolve));
		return replies.find(r=>r[0]===serial);
	}
	return {peer,handlers,calls,replies,signals,invocations,send,closed:()=>closed,connected:()=>!!listener};
}
const start=f=>exportOnConnection(f.peer,m=>m.body,f.handlers,async()=> 'guest-machine-id');
test('all three names acquired without queueing and released in reverse order',async()=>{
	const f=fixture(), service=await start(f);
	assert.deepEqual(f.calls,busNames.map(n=>['RequestName','su',[n,4]]));
	await service.dispose();await service.dispose();
	assert.deepEqual(f.calls.slice(3),[...busNames].reverse().map(n=>['ReleaseName','s',[n]]));
	assert.equal(f.closed(),true);assert.equal(f.connected(),false);
});
test('acquisition rollback on conflict does not leave names or listeners',async()=>{
	const f=fixture('org.freedesktop.FileManager1');
	await assert.rejects(start(f),/Cannot own org.freedesktop.FileManager1/);
	assert.deepEqual(f.calls.slice(3),['org.xfce.Thunar','org.xfce.FileManager'].map(n=>['ReleaseName','s',[n]]));
	assert.equal(f.closed(),true);assert.equal(f.connected(),false);
});
test('refuses to acquire names with an incomplete implementation',async()=>{
	const f=fixture();delete f.handlers['org.xfce.FileManager'].CopyTo;
	await assert.rejects(start(f),/Missing Thunar handler org.xfce.FileManager.CopyTo/);
	assert.deepEqual(f.calls,[]);assert.equal(f.connected(),false);
});
test('all 25 upstream methods dispatch with matching signature and output',async()=>{
	const f=fixture(), service=await start(f);
	let count=0;
	for(const i of interfaces)for(const [member,m] of Object.entries(i.methods)){
		const args=Array.from(m.input.matchAll(/as|s|b/g),([t])=>t==='as'?['file:///x']:t==='b'?true:'test');
		const reply=await f.send(i.path,i.name,member,m.input,args);
		assert.deepEqual(reply.slice(1),[m.output,m.output==='b'?[true]:[],undefined]);
		assert.deepEqual(f.invocations.at(-1),[i.name,member,args]);count++;
	}
	assert.equal(count,25);await service.dispose();
});
test('invalid paths, signatures, unknown methods, no reply and handler error',async()=>{
	const f=fixture();
	f.handlers['org.xfce.FileManager'].Launch=()=>{throw new ThunarDBusError('org.gtk.GDBus.UnmappedGError.Quark.Test.Code1','example')};
	const s=await start(f), p='/org/xfce/FileManager',i='org.xfce.FileManager';
	assert.equal((await f.send(p,i,'Launch','s',['x']))[3],'org.freedesktop.DBus.Error.InvalidArgs');
	assert.equal((await f.send(p,i,'Bogus','',[]))[3],'org.freedesktop.DBus.Error.UnknownMethod');
	assert.equal((await f.send('/bad',i,'Launch','sss',['x','','']))[3],'org.freedesktop.DBus.Error.UnknownMethod');
	assert.equal((await f.send(p,i,'Launch','sss',['x','','']))[3],'org.gtk.GDBus.UnmappedGError.Quark.Test.Code1');
	assert.equal(await f.send(p,i,'DisplayFolder','sss',['file:///','',''],1),undefined);
	assert.equal(f.invocations.at(-1)[1],'DisplayFolder');
	await s.dispose();
});
test('introspection contains only the interfaces at each path and TrashChanged has no args',async()=>{
	const f=fixture(),s=await start(f);
	for(const i of interfaces){
		const xml=introspectionXml(i.path);
		assert.ok(xml.includes(i.xml));
		for(const other of interfaces.filter(x=>x.path!==i.path))assert.ok(!xml.includes(other.xml));
		const reply=await f.send(i.path,'org.freedesktop.DBus.Introspectable','Introspect','',[]);
		assert.deepEqual(reply.slice(1),['s',[xml],undefined]);
	}
	s.trashBinChanged();
	assert.deepEqual(f.signals,[{path:'/org/xfce/FileManager',interface:'org.xfce.Trash',member:'TrashChanged',signature:'',values:[]}]);
	assert.deepEqual((await f.send('/org/xfce/FileManager','org.freedesktop.DBus.Peer','GetMachineId','',[])).slice(1),['s',['guest-machine-id'],undefined]);
	await s.dispose();
});

const assert=require('node:assert/strict');
const {test}=require('node:test');
const {MessageChannel}=require('node:worker_threads');
const {NativeRpc,RpcTransfer}=require('../../../.parity/vgtk-tests/platform/rpc.js');
const {desktopExec}=require('../../../.parity/vgtk-tests/platform/desktopExec.js');
test('native RPC transfers guest ports, preserves named errors and rejects pending on close',async()=>{
	const {port1,port2}=new MessageChannel();
	port1.start();port2.start();
	const a=new NativeRpc(port1,1000),b=new NativeRpc(port2,1000);
	try{
		b.handle('sum',(x,y)=>x+y);
		assert.equal(await a.call('sum',[2,3]),5);
		b.handle('fail',()=>{const e=Error('gone');e.name='org.freedesktop.DBus.Error.NameHasNoOwner';e.code='ENOENT';e.errno=44;throw e;});
		await assert.rejects(a.call('fail'),{name:'org.freedesktop.DBus.Error.NameHasNoOwner',message:'gone',code:'ENOENT',errno:44});
		const channel=new MessageChannel();
		b.handle('port',()=>new RpcTransfer(channel.port1,[channel.port1]));
		const received=await a.call('port');
		const message=new Promise(resolve=>received.once('message',resolve));
		channel.port2.postMessage('hello');assert.equal(await message,'hello');
		received.close();channel.port2.close();
		b.handle('pending',()=>new Promise(()=>{}));
		const pending=a.call('pending');a.close();
		await assert.rejects(pending,/closed/);
	}finally{a.close();b.close();port1.close();port2.close();}
});
test('desktop Exec expands arguments without shell interpolation',()=>{
	const entry={id:'test',name:'A B',path:'/a.desktop',icon:'icon',exec:'app "%c" %i %F %% %k'};
	assert.deepEqual(desktopExec(entry,{files:['/a b','$(evil)']}),['app','A B','--icon','icon','/a b','$(evil)','%','/a.desktop']);
	assert.throws(()=>desktopExec({...entry,exec:'app %Z'}),/Invalid/);
});

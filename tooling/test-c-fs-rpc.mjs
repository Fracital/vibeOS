import assert from 'node:assert/strict';
import {test} from 'node:test';
import {startKernelFs} from '../wasm/vibeos-kernel/js/kfs.mjs';

test('worker failure rejects all outstanding C fs RPCs and releases both workers',async()=>{
	const workers=[];
	globalThis.self={crossOriginIsolated:true};
	globalThis.Worker=class {
		constructor(){workers.push(this);}
		postMessage(msg){if(msg.init){msg.init.port.close();queueMicrotask(()=>this.onmessage({data:{ready:true}}));}else if(msg.port)msg.port.close();}
		terminate(){this.ended=true;}
	};
	try{
		const fs=await startKernelFs({module:'fixture'});
		const a=fs.call('page','mkdir','/tmp/x');
		const b=fs.call('page','rename','/tmp/x','/tmp/y');
		assert.deepEqual(fs.pending(),[{id:1,call:'page'},{id:2,call:'page'}]);
		workers[1].onerror({message:'lock rejected'});
		await assert.rejects(a,/OPFS worker: lock rejected/);
		await assert.rejects(b,/OPFS worker: lock rejected/);
		assert.equal(workers.every(w=>w.ended),true);
		assert.deepEqual(fs.pending(),[]);
		await assert.rejects(fs.call('page','stat','/tmp/y'),/lock rejected/);
	}finally{delete globalThis.Worker;delete globalThis.self;}
});

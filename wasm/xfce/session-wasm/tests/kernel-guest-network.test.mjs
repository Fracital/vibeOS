import test from 'node:test';
import assert from 'node:assert/strict';
import {createGuestWispCounters,guestNetworkSnapshot,installGuestWispFactory} from '../../../../src/dom/guestNetworkCounters.ts';
import {ProcFs} from '../www/kernel-proc.mjs';
class Socket extends EventTarget {
	static OPEN=1;
	readyState=0;
	send(data){if(this.readyState===0)throw Error('connecting');}
	open(){this.readyState=1;this.dispatchEvent(new Event('open'));}
	close(){this.readyState=3;this.dispatchEvent(new Event('close'));}
	receive(data){this.dispatchEvent(new MessageEvent('message',{data}));}
}
const data=(n)=>new Uint8Array([2,1,0,0,0,...new Uint8Array(n)]);
test('only guest DATA payloads, open sends, close state, views and blobs',async()=>{
	const c=createGuestWispCounters(Socket);
	const s=new c.Socket('ws://fixture.invalid');
	assert.throws(()=>s.send(data(10)),/connecting/);
	s.open();
	s.send(data(3));
	s.send(new Uint8Array([1,1,0,0,0,9]));
	s.send(new Uint8Array([2,0,0,0,0,9]));
	const buf=new Uint8Array(20);buf.set(data(4),3);s.receive(buf.subarray(3,12));
	s.receive(new Blob([data(2)]));
	s.receive('unmeasured text');
	await new Promise(r=>setTimeout(r,0));
	assert.deepEqual(c.snapshot(),{rxBytes:6,rxPackets:2,txBytes:3,txPackets:1,operstate:'up'});
	s.close();s.send(data(99));
	assert.equal(c.snapshot().operstate,'down');assert.equal(c.snapshot().txBytes,3);
	const unrelated=new Socket();unrelated.open();unrelated.send(data(22));unrelated.receive(data(99));
	assert.equal(c.snapshot().rxBytes,6);
});
test('procfs virtual interface availability, absent until provider and flag',()=>{
	const kernel={procs:new Map(),lastPid:0};
	let snapshot=null;
	const fs=new ProcFs(kernel,{kernelCounters:true,networkSnapshot:()=>snapshot});
	const off=new ProcFs(kernel,{networkSnapshot:()=>snapshot});
	const read=(path)=>new TextDecoder().decode(fs.readPage('read',path));
	try{
		assert.equal(fs.procAvailable('/proc/net/dev',null),false);
		snapshot={rxBytes:101,rxPackets:3,txBytes:202,txPackets:4,operstate:'up'};
		assert.equal(off.procAvailable('/proc/net/dev',null),false);
		assert.equal(fs.procAvailable('/sys/class/net','interfaces'),true);
		assert.match(read('/proc/net/dev'),/wisp0: 101 3 0 0 0 0 0 0 202 4 0 0 0 0 0 0/);
		assert.equal(read('/sys/class/net/wisp0/statistics/rx_bytes'),'101\n');
		assert.equal(read('/sys/class/net/wisp0/operstate'),'up\n');
		assert.equal(fs.procAvailable('/proc/net/dev','wisp0:rx_packets'),true);
		assert.equal(fs.procAvailable('/proc/net/dev','wisp0:rx_errors'),false);
		assert.equal(fs.procAvailable('/sys/class/net/wisp0/address',null),false);
		snapshot=null;assert.equal(fs.procAvailable('/proc/net/dev',null),false);
	}finally{fs.close();off.close();}
});

test('default guest network reports absent until transport is instrumented; exact zero opts out',()=>{
	const oldLocation=Object.getOwnPropertyDescriptor(globalThis,'location');
	const oldSocket=Object.getOwnPropertyDescriptor(globalThis,'WebSocket');
	const location={search:''};
	Object.defineProperty(globalThis,'location',{value:location,configurable:true});
	Object.defineProperty(globalThis,'WebSocket',{value:Socket,configurable:true});
	try{
		assert.equal(guestNetworkSnapshot(),null);
		location.search='?kernel-counters=0';
		let Factory;
		const transport={setGuestWebSocketFactory:factory=>{Factory=factory;}};
		installGuestWispFactory(transport);
		assert.equal(Factory,undefined);assert.equal(guestNetworkSnapshot(),null);
		location.search='';
		installGuestWispFactory(transport);
		assert.deepEqual(guestNetworkSnapshot(),{rxBytes:0,txBytes:0,rxPackets:0,txPackets:0,operstate:'down'});
		const s=new Factory('ws://fixture.invalid');s.open();s.send(data(7));s.receive(data(5));
		assert.deepEqual(guestNetworkSnapshot(),{rxBytes:5,txBytes:7,rxPackets:1,txPackets:1,operstate:'up'});
		s.close();
		location.search='?kernel-counters=0';assert.equal(guestNetworkSnapshot(),null);
	}finally{
		if(oldLocation)Object.defineProperty(globalThis,'location',oldLocation);else delete globalThis.location;
		if(oldSocket)Object.defineProperty(globalThis,'WebSocket',oldSocket);else delete globalThis.WebSocket;
	}
});

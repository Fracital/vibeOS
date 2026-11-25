import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SnWatcher,watcherName,watcherPath} from './plugins/systray/sn-watcher.js';

test('watcher exports upstream properties, both registration forms and owner-loss signals',async()=>{
	const interfaces=new Map(),signals=[],names=[];
	let changed;
	const bus={
		exportObject(path,iface,handlers,options){
			assert.equal(path,watcherPath);assert.ok(options.introspectionXml);
			interfaces.set(iface,handlers);return()=>interfaces.delete(iface);
		},
		requestName:async name=>names.push(name),releaseName:async name=>names.push('-'+name),
		emitSignal:(...args)=>signals.push(args),
		subscribe(match,fn){assert.equal(match.member,'NameOwnerChanged');changed=fn;return()=>{changed=undefined;};},
	};
	const watcher=new SnWatcher(bus);
	await watcher.start();
	const w=interfaces.get(watcherName),p=interfaces.get('org.freedesktop.DBus.Properties');
	assert.deepEqual(p.Get([watcherName,'ProtocolVersion']),[{signature:'i',value:0}]);
	assert.deepEqual(p.Get([watcherName,'IsStatusNotifierHostRegistered']),[{signature:'b',value:true}]);
	w.RegisterStatusNotifierItem(['org.example.Tray'],':1.2');
	w.RegisterStatusNotifierItem(['/org/example/Item'],':1.3');
	w.RegisterStatusNotifierItem(['/org/example/Item'],':1.3');
	assert.deepEqual(p.Get([watcherName,'RegisteredStatusNotifierItems']),[{signature:'as',value:['org.example.Tray/StatusNotifierItem',':1.3/org/example/Item']}]);
	assert.throws(()=>w.RegisterStatusNotifierItem(['bad'],':1.3'),/Invalid bus/);
	changed({args:[':1.3',':1.3','']});
	assert.deepEqual(signals.at(-1),[watcherPath,watcherName,'StatusNotifierItemUnregistered','s',[':1.3/org/example/Item']]);
	assert.deepEqual(p.Get([watcherName,'RegisteredStatusNotifierItems']),[{signature:'as',value:['org.example.Tray/StatusNotifierItem']}]);
	await watcher.dispose();assert.equal(interfaces.size,0);assert.deepEqual(names,[watcherName,'-'+watcherName]);assert.equal(changed,undefined);
});

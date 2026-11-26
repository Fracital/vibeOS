const {test}=require('node:test');
const assert=require('node:assert/strict');
const {GuestStatusIcons}=require('../../../.parity/vgtk-tests/platform/statusIcons.js');
test('panel watcher client reads actual registrations, updates properties, forwards actions and unsubscribes',async()=>{
	const calls=[],subscriptions=new Set(),errors=[];
	let ids=[':1.7/Tray'],title='Hello';
	const v=(signature,value)=>({signature,value});
	const bus={
		async call(...args){
			calls.push(args);
			if(args[3]==='Get')return [v('as',ids)];
			if(args[3]==='GetAll')return [[['Title',v('s',title)],['Status',v('s','Active')],['IconName',v('s','actual-icon')],['ItemIsMenu',v('b',true)],['Menu',v('o','/Menu')]]];
			return [];
		},
		subscribe(match,callback){const value={match,callback};subscriptions.add(value);return()=>subscriptions.delete(value);}
	};
	const service=new GuestStatusIcons(bus,e=>errors.push(e));
	assert.deepEqual(service.list(),[]);
	let next;const update=()=>new Promise(resolve=>next=resolve);
	let pending=update();
	const off=service.subscribe(items=>next(items));
	const [item]=await pending;
	assert.equal(item.title,'Hello');assert.equal(item.path,'/Tray');assert.equal(item.service,':1.7');assert.equal(item.iconName,'actual-icon');
	await service.activate(item.id,3,4);await service.secondaryActivate(item.id,5,6);await service.contextMenu(item.id,7,8);await service.scroll(item.id,-1,'vertical');
	assert.deepEqual(calls.slice(-4).map(c=>c.slice(3)),[['Activate','ii',[3,4]],['SecondaryActivate','ii',[5,6]],['ContextMenu','ii',[7,8]],['Scroll','is',[-1,'vertical']]]);
	title='Changed';pending=update();[...subscriptions].find(s=>s.match.interfaceName==='org.kde.StatusNotifierItem').callback({args:[]});assert.equal((await pending)[0].title,'Changed');
	ids=[];pending=update();[...subscriptions].find(s=>s.match.interfaceName==='org.kde.StatusNotifierWatcher').callback({args:[]});assert.deepEqual(await pending,[]);
	await assert.rejects(service.activate(item.id,0,0),/no longer registered/);
	off();service.dispose();assert.equal(subscriptions.size,0);assert.deepEqual(errors,[]);
});
test('watcher absence is a valid empty tray and owner appearance reloads the cache',async()=>{
	let present=false;
	const callbacks=[];const service=new GuestStatusIcons({
		async call(...args){if(!present)throw Object.assign(Error('absent'),{name:'org.freedesktop.DBus.Error.ServiceUnknown'});return args[3]==='Get'?[{signature:'as',value:['org.test.Item/Item']}]:[[['Title',{signature:'s',value:'Item'}]]];},
		subscribe(match,fn){callbacks.push({match,fn});return()=>{};}
	});
	let resolve;const received=new Promise(r=>resolve=r);
	const off=service.subscribe(resolve);
	await new Promise(r=>setTimeout(r,0));assert.deepEqual(service.list(),[]);
	present=true;callbacks.find(c=>c.match.member==='NameOwnerChanged').fn({args:['org.kde.StatusNotifierWatcher','',':1.4']});
	assert.equal((await received)[0].title,'Item');off();service.dispose();
});

import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const port = Number(process.env.VIBEOS_CDP_PORT ?? 9357);
const pause = ms => new Promise(resolve => setTimeout(resolve,ms));
const base = `http://127.0.0.1:${port}`;
const pages = [];
const connections = [];
const storageKey = 'vibeos.xfconf.v1';
const legacyKey = 'vibeos.xfconf.v0';

const connect = async () => {
	const reply = await fetch(`${base}/json/new?about:blank`,{method:'PUT'});
	assert.ok(reply.ok,'Failed to open a CDP page');
	const page = await reply.json();
	pages.push(page);
	const socket = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve,reject) => {
		socket.addEventListener('open',resolve,{once:true});
		socket.addEventListener('error',reject,{once:true});
	});
	let serial = 0;
	const pending = new Map();
	socket.addEventListener('message',event => {
		const message = JSON.parse(event.data);
		if(!message.id)return;
		const entry = pending.get(message.id);
		if(!entry)return;
		pending.delete(message.id);
		clearTimeout(entry.timer);
		if(message.error)entry.reject(Error(JSON.stringify(message.error)));
		else entry.resolve(message.result);
	});
	const send = (method,params = {}) => new Promise((resolve,reject) => {
		const id = ++serial;
		const timer = setTimeout(() => {pending.delete(id);reject(Error(`CDP timeout: ${method}`));},20000);
		pending.set(id,{resolve,reject,timer});
		socket.send(JSON.stringify({id,method,params}));
	});
	const evaluate = async code => {
		const response = await send('Runtime.evaluate',{expression:code,returnByValue:true,awaitPromise:true});
		if(response.exceptionDetails)throw Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
		return response.result.value;
	};
	connections.push(socket);
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Page.navigate',{url:origin});
	return {send,evaluate};
};

const waitFor = async (page,code,expected,label) => {
	let value;
	for(let attempt=0;attempt<100;attempt++){
		value = await page.evaluate(code);
		if(expected(value))return value;
		await pause(100);
	}
	throw Error(`Timed out waiting for ${label}: ${JSON.stringify(value)}`);
};
const run = (page,body) => page.evaluate(`(() => {${body}})()`);

let original;
let primary;
try{
	const first = await connect();
	primary = first;
	await waitFor(first,'document.querySelector("#vibeos-root")?.dataset.booted',v=>v==='true','desktop boot');
	original = await first.evaluate(`({current:localStorage.getItem(${JSON.stringify(storageKey)}),legacy:localStorage.getItem(${JSON.stringify(legacyKey)})})`);
	await first.evaluate(`localStorage.removeItem(${JSON.stringify(storageKey)});localStorage.removeItem(${JSON.stringify(legacyKey)});`);

	await first.evaluate('(async()=>{window.__xfconfTest = await import("/src/dom/xfconf.ts?smoke=xfconf1");return true;})()');
	const defaults = await run(first,'const m=window.__xfconfTest;return {channels:Object.keys(m.xfconfDefaults),panel:m.xfconf.getProperty("xfce4-panel","/panels/panel-1/size"),title:m.xfconf.getProperty("xfwm4","/general/title_alignment"),keys:m.xfconf.getChannel("xfce4-keyboard-shortcuts")};');
	assert.deepEqual(defaults.channels,['xsettings','xfwm4','xfce4-panel','xfdesktop','xfce4-keyboard-shortcuts']);
	assert.equal(defaults.panel,26);
	assert.equal(defaults.title,'left');
	assert.equal(defaults.keys['/commands/launch-terminal'],'Ctrl+Alt+T');
	console.log('PASS defaults and typed channel schema');

	const changes = await run(first,[
		'const store=window.__xfconfTest.xfconf;',
		'const events=[];',
		'const unsubscribe=store.subscribe(change=>events.push(change),{channel:"xfce4-panel",path:"/panels/panel-1/size"});',
		'store.setProperty("xfce4-panel","/panels/panel-1/size",32);',
		'store.setProperty("xfce4-panel","/panels/panel-1/size",32);',
		'store.setProperty("xfwm4","/general/theme","Dark");',
		'const isolated=store.getChannel("xfce4-panel");isolated["/panels/panel-1/size"]=90;',
		'unsubscribe();store.setProperty("xfce4-panel","/panels/panel-1/size",34);',
		'return {events,actual:store.getProperty("xfce4-panel","/panels/panel-1/size"),saved:JSON.parse(localStorage.getItem("vibeos.xfconf.v1"))};',
	].join('\n'));
	assert.equal(changes.events.length,1);
	assert.equal(changes.events[0].source,'local');
	assert.equal(changes.events[0].previous,26);
	assert.equal(changes.events[0].value,32);
	assert.equal(changes.actual,34);
	assert.equal(changes.saved.version,1);
	assert.equal(changes.saved.values['xfce4-panel']['/panels/panel-1/size'],34);
	assert.equal(changes.saved.values.xfwm4['/general/theme'],'Dark');
	assert.ok(!('xsettings' in changes.saved.values),'Default-only channels should not bloat storage');
	console.log('PASS writes, duplicate-event suppression, detached snapshots and compact v1 persistence');

	const invalid = await run(first,[
		'const s=window.__xfconfTest.xfconf;',
		'const attempts=[',
		'()=>s.setProperty("xfce4-panel","/panels/panel-1/size",NaN),',
		'()=>s.setProperty("xfce4-panel","/panels/panel-1/size",200),',
		'()=>s.setProperty("xfwm4","/general/theme","<img>"),',
		'()=>s.setProperty("xfdesktop","/backdrop/screen0/monitor0/workspace0/last-image","javascript:alert(1)"),',
		'()=>s.setProperty("xsettings","/Net/ThemeName","A\\nB"),',
		'()=>s.setProperty("xfwm4","/__proto__","oops"),',
		'()=>s.getProperty("__proto__","/general/theme"),',
		'];',
		'return attempts.map(fn=>{try{fn();return "accepted";}catch(error){return error.name;}});',
	].join('\n'));
	assert.deepEqual(invalid,['TypeError','TypeError','TypeError','TypeError','TypeError','RangeError','RangeError']);
	console.log('PASS unknown-key, type, range, control-character and path validation');

	const shortcuts = await run(first,[
		'const s=window.__xfconfTest.xfconf;const normal=window.__xfconfTest.normalizeShortcut;',
		'const canonical=normal(" alt + CTRL + t ");',
		'const conflict=s.findShortcutConflict("alt+ctrl+t");',
		'let duplicate=false;try{s.setShortcut("/commands/launch-browser","Alt+Ctrl+T");}catch{duplicate=true;}',
		'const invalid=["Ctrl+W","Ctrl+Ctrl+K","Shift+A","hello","Ctrl+Alt+K+P"].map(key=>{try{normal(key);return false;}catch{return true;}});',
		's.setShortcut("/commands/launch-browser","ctrl+alt+y");',
		'const persisted=s.getProperty("xfce4-keyboard-shortcuts","/commands/launch-browser");',
		's.setShortcut("/commands/launch-browser","");',
		'return {canonical,conflict,duplicate,invalid,persisted,disabled:s.getProperty("xfce4-keyboard-shortcuts","/commands/launch-browser")};',
	].join('\n'));
	assert.equal(shortcuts.canonical,'Ctrl+Alt+T');
	assert.equal(shortcuts.conflict,'/commands/launch-terminal');
	assert.equal(shortcuts.duplicate,true);
	assert.deepEqual(shortcuts.invalid,[true,true,true,true,true]);
	assert.equal(shortcuts.persisted,'Ctrl+Alt+Y');
	assert.equal(shortcuts.disabled,'');
	console.log('PASS shortcut normalization, browser-safe keys, conflict refusal and disable');

	const custom = await run(first,[
		'const s=window.__xfconfTest.xfconf;',
		'const events=[];',
		'const stop=s.subscribe(event=>events.push(event),{channel:"xfce4-keyboard-shortcuts",path:"/commands/custom/open-settings"});',
		's.setShortcut("/commands/custom/open-settings","Ctrl+Alt+U");',
		'const active=s.getProperty("xfce4-keyboard-shortcuts","/commands/custom/open-settings");',
		's.resetProperty("xfce4-keyboard-shortcuts","/commands/custom/open-settings");',
		's.setProperty("xfce4-keyboard-shortcuts","/general/enabled",false);',
		'const disabled=s.getProperty("xfce4-keyboard-shortcuts","/general/enabled");',
		's.resetProperty("xfce4-keyboard-shortcuts","/general/enabled");',
		'stop();',
		'return {active,restored:s.getProperty("xfce4-keyboard-shortcuts","/commands/custom/open-settings"),disabled,events};',
	].join('\n'));
	assert.equal(custom.active,'Ctrl+Alt+U');
	assert.equal(custom.restored,'');
	assert.equal(custom.disabled,false);
	assert.deepEqual(custom.events.map(change=>change.source),['local','reset']);
	console.log('PASS custom shortcut paths, enable switch and reset event attribution');

	const second = await connect();
	await waitFor(second,'document.querySelector("#vibeos-root")?.dataset.booted',v=>v==='true','second desktop boot');
	await second.evaluate('(async()=>{window.__xfconfTest = await import("/src/dom/xfconf.ts?smoke=xfconf2");return true;})()');
	const beforeSync = await run(second,'window.__xfconfEvents=[];window.__xfconfTest.xfconf.subscribe(change=>window.__xfconfEvents.push(change));return window.__xfconfTest.xfconf.getProperty("xfce4-panel","/panels/panel-1/size");');
	if(beforeSync !== 34)console.log('DEBUG sync storage',await first.evaluate('localStorage.getItem("vibeos.xfconf.v1")'),await second.evaluate('localStorage.getItem("vibeos.xfconf.v1")'),await run(second,'const store=new window.__xfconfTest.XfconfStore();const value=store.getProperty("xfce4-panel","/panels/panel-1/size");store.dispose();return value;'));
	assert.equal(beforeSync,34);
	await run(first,'window.__xfconfTest.xfconf.setProperty("xfce4-panel","/panels/panel-1/size",42);return true;');
	await waitFor(second,'window.__xfconfTest.xfconf.getProperty("xfce4-panel","/panels/panel-1/size")',v=>v===42,'cross-tab storage propagation');
	const remoteEvent = await run(second,'return window.__xfconfEvents.find(event=>event.channel==="xfce4-panel" && event.path==="/panels/panel-1/size")');
	assert.equal(remoteEvent.source,'storage');
	assert.equal(remoteEvent.previous,34);
	assert.equal(remoteEvent.value,42);
	console.log('PASS cross-tab storage events synchronize settings and previous/new values');

	await run(first,'window.__xfconfTest.xfconf.resetChannel("xfce4-panel");return true;');
	await waitFor(second,'window.__xfconfTest.xfconf.getProperty("xfce4-panel","/panels/panel-1/size")',v=>v===26,'reset channel propagation');
	assert.equal(await run(first,'return window.__xfconfTest.xfconf.getProperty("xfwm4","/general/theme");'),'Dark');
	await run(first,'window.__xfconfTest.xfconf.resetAll();return true;');
	await waitFor(second,'window.__xfconfTest.xfconf.getProperty("xfwm4","/general/theme")',v=>v==='Default','reset all propagation');
	console.log('PASS per-channel and global reset with multi-tab propagation');

	await first.evaluate(`localStorage.setItem(${JSON.stringify(storageKey)},JSON.stringify({version:1,values:{xfwm4:{"/general/theme":"<script>","/general/snap_width":21},xsettings:{"__proto__":"bad"},"xfce4-keyboard-shortcuts":{"/commands/launch-browser":"Ctrl+Alt+T"}}}));`);
	await waitFor(second,'window.__xfconfTest.xfconf.getProperty("xfwm4","/general/snap_width")',v=>v===21,'validated remote storage update');
	const sanitized = await run(second,'const s=window.__xfconfTest.xfconf;return {theme:s.getProperty("xfwm4","/general/theme"),width:s.getProperty("xfwm4","/general/snap_width"),shortcuts:s.getChannel("xfce4-keyboard-shortcuts")};');
	assert.equal(sanitized.theme,'Default');
	assert.equal(sanitized.width,21);
	assert.equal(new Set(Object.values(sanitized.shortcuts).filter(Boolean)).size,Object.values(sanitized.shortcuts).filter(Boolean).length);
	console.log('PASS malformed persisted values ignored and duplicated shortcuts resolved deterministically');

	await first.evaluate(`localStorage.removeItem(${JSON.stringify(storageKey)});localStorage.setItem(${JSON.stringify(legacyKey)},JSON.stringify({version:0,channels:{"xfce4-panel":{"/panels/panel-1/size":38},xfwm4:{"/general/theme":"Light"}}}));`);
	await first.evaluate('(async()=>{window.__xfconfTest.xfconf.dispose();window.__xfconfLegacy=await import("/src/dom/xfconf.ts?smoke=legacy");return true;})()');
	const migrated = await run(first,'const s=window.__xfconfLegacy.xfconf;return {panel:s.getProperty("xfce4-panel","/panels/panel-1/size"),theme:s.getProperty("xfwm4","/general/theme")};');
	assert.deepEqual(migrated,{panel:38,theme:'Light'});
	assert.equal(await first.evaluate('JSON.parse(localStorage.getItem("vibeos.xfconf.v1")).version'),1);
	assert.equal(await first.evaluate('localStorage.getItem("vibeos.xfconf.v0")'),null);
	await run(first,'window.__xfconfLegacy.xfconf.setProperty("xfwm4","/general/theme","Dark");return true;');
	assert.equal(await first.evaluate('JSON.parse(localStorage.getItem("vibeos.xfconf.v1")).version'),1);
	assert.equal(await first.evaluate('localStorage.getItem("vibeos.xfconf.v0")'),null);
	console.log('PASS legacy v0 channels migration to compact v1');

	await run(first,'window.__xfconfLegacy.xfconf.dispose();return true;');
	await run(second,'window.__xfconfTest.xfconf.dispose();return true;');
	console.log('XFCE settings backend smoke passed');
} finally {
	if(original && primary){
		try{
			await primary.evaluate(`(() => {
				const saved=${JSON.stringify(original)};
				for(const [key,value] of [[${JSON.stringify(storageKey)},saved.current],[${JSON.stringify(legacyKey)},saved.legacy]])
					if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value);
				return true;
			})()`);
		}catch { /* navigation errors can prevent restoration */ }
	}
	for(const socket of connections)socket.close();
	for(const page of pages)await fetch(`${base}/json/close/${page.id}`).catch(()=>{});
}

// Real Chromium verification of the isolated JS + WebAssembly app runtime.
// The test uses a disposable CDP tab and restores the exact installation key.
import assert from 'node:assert/strict';
import WebSocket from 'ws';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const cdp = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
const storageKey = 'vibeos.wasm.apps.v1';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const errors = [];
let page;
let socket;
let original;
let requestId = 0;
const pending = new Map();
const contexts = new Map();
const send = (method, params = {}) => new Promise((resolve, reject) => {
	const id = ++requestId;
	const timeout = setTimeout(() => {
		pending.delete(id);
		reject(Error('CDP timeout: ' + method));
	}, 30000);
	pending.set(id, {
		resolve: value => {clearTimeout(timeout);resolve(value);},
		reject: reason => {clearTimeout(timeout);reject(reason);},
	});
	socket.send(JSON.stringify({id, method, params}));
});
const evaluate = async (source, contextId) => {
	const response = await send('Runtime.evaluate', {
		expression: source,
		returnByValue: true,
		awaitPromise: true,
		...(contextId ? {contextId} : {}),
	});
	if(response.exceptionDetails)
		throw Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
	return response.result.value;
};
const waitFor = async (source, check, label, context = undefined, timeout = 20000) => {
	const deadline = Date.now() + timeout;
	let last;
	while(Date.now() < deadline){
		last = await evaluate(source, context).catch(error => 'error: ' + error.message);
		if(check(last))return last;
		await pause(100);
	}
	throw Error('Timeout waiting for ' + label + ': ' + JSON.stringify(last));
};
const openMenu = async (path) => {
	for(const item of path){
		const done = await evaluate('(() => {const entries=[...document.querySelectorAll(".vo-application-menu .vo-menu-entry")];const entry=entries.find(node=>node.querySelector(":scope > .vo-menu-item > span")?.textContent===' + JSON.stringify(item) + ');if(!entry)return false;entry.querySelector(":scope > .vo-menu-item")?.click();return true;})()');
		assert.ok(done, 'Menu item not found: ' + item);
	}
};
const sandboxFrame = async () => {
	const tree = await send('Page.getFrameTree');
	const visit = frame => {
		if(frame.frame.url.includes('/wasm-apps/runtime.html'))return frame.frame.id;
		for(const entry of frame.childFrames ?? []){
			const found = visit(entry);
			if(found)return found;
		}
		return null;
	};
	const frameId = visit(tree.frameTree);
	if(!frameId)return null;
	return [...contexts.values()].find(entry => entry.auxData?.frameId === frameId &&
		entry.auxData?.isDefault)?.id ?? null;
};
try {
	const created = await fetch(cdp + '/json/new?about:blank', {method: 'PUT'});
	assert.ok(created.ok, 'Chrome CDP unavailable');
	page = await created.json();
	socket = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, {once: true});
		socket.addEventListener('error', reject, {once: true});
	});
	socket.addEventListener('message', event => {
		const message = JSON.parse(event.data);
		if(message.method === 'Runtime.exceptionThrown')
			errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
		if(message.method === 'Runtime.executionContextCreated')
			contexts.set(message.params.context.id, message.params.context);
		if(message.method === 'Runtime.executionContextDestroyed')
			contexts.delete(message.params.executionContextId);
		if(message.method === 'Runtime.executionContextsCleared')
			contexts.clear();
		if(!message.id)return;
		const item = pending.get(message.id);
		if(!item)return;
		pending.delete(message.id);
		if(message.error)item.reject(Error(JSON.stringify(message.error)));
		else item.resolve(message.result);
	});
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Page.navigate', {url: origin});
	await waitFor('document.querySelector("#vibeos-root")?.dataset.booted', value => value === 'true', 'desktop boot');
	original = await evaluate('localStorage.getItem(' + JSON.stringify(storageKey) + ')');
	await evaluate('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');

	const resources = await Promise.all([
		'/wasm-apps/counter/counter.wasm',
		'/wasm-apps/counter/counter.mjs',
		'/wasm-apps/hello/hello.mjs',
		'/wasm-apps/hello/hello.wasm',
		'/wasm-apps/runtime.html',
	].map(async path => {
		const reply = await fetch(new URL(path, origin));
		return {path, status: reply.status, length: (await reply.arrayBuffer()).byteLength};
	}));
	assert.ok(resources.every(item => item.status === 200 && item.length > 50),
		'WASM build resources unavailable: ' + JSON.stringify(resources));
	console.log('PASS built module, Emscripten glue, WASM binaries and opaque-origin runtime served');

	await evaluate('document.querySelector(".vo-applications")?.click()');
	await openMenu(['Other', 'WASM Counter']);
	await waitFor('document.querySelector(".vo-wasm-frame")?.getAttribute("sandbox")',
		value => value === 'allow-scripts', 'sandbox flags');
	await waitFor('document.querySelector(".vo-wasm-frame")?.dataset.wasmLoaded',
		value => value === 'true', 'counter WASM boot');
	assert.match(await evaluate('document.querySelector(".vo-wasm-frame")?.dataset.wasmStatus'),
		/WebAssembly result: 42/, 'Standalone C WebAssembly export did not execute');
	const parentCannotReadFrame = await evaluate('(() => {try{return document.querySelector(".vo-wasm-frame")?.contentDocument===null;}catch{return true;}})()');
	assert.equal(parentCannotReadFrame, true, 'WASM runtime must have a separate opaque origin');
	const logs = await evaluate('document.querySelector(".vo-wasm-frame")?.dataset.wasmLog');
	assert.match(logs, /WebAssembly multiply\(6,7\) = 42/, 'C multiplication export did not run');
	assert.match(logs, /Asset loaded: .*isolated application frame/, 'Binary asset broker did not work');
	console.log('PASS isolated JS + WASM counter, C export calls, asset broker and opaque sandbox origin');

		const nested = await evaluate(`(async()=>{
			const apps=await import('/src/dom/wasmApps.ts');
			const originalFetch=window.fetch;
			const directory=location.origin+'/wasm-apps/nested-fixture/';
			const files=new Map([
				['manifest.json',JSON.stringify({version:1,id:'nested_fixture',title:'Nested JS WASM',description:'Nested modules',runtime:'module',js:'src/main.mjs',wasm:'counter.wasm',width:600,height:430})],
				['src/main.mjs',"import {result} from './lib/math.mjs';import('./lib/later.mjs').then(m=>window.vibeWasm.log('NESTED_DYNAMIC '+m.value));export async function mount(api){api.log('NESTED_STATIC '+result);api.log('NESTED_WASM '+api.exports.vibeos_multiply(6,7));}"],
				['src/lib/math.mjs',"import {value} from './leaf.mjs';export const result=value+1;"],
				['src/lib/leaf.mjs','export const value=41;'],
				['src/lib/later.mjs','export const value=99;'],
			]);
			window.fetch=(input,options)=>{
				const url=String(input instanceof Request?input.url:input);
				if(url===directory+'counter.wasm')return originalFetch.call(window,location.origin+'/wasm-apps/counter/counter.wasm',options);
				if(url.startsWith(directory)&&files.has(url.slice(directory.length)))return Promise.resolve(new Response(files.get(url.slice(directory.length)),{status:200,headers:{'content-type':'application/octet-stream'}}));
				return originalFetch.call(window,input,options);
			};
			window.__restoreWasmFixture=()=>{window.fetch=originalFetch;delete window.__restoreWasmFixture;};
			const metadata=await apps.loadWasmManifest(directory+'manifest.json');
			return {directory,manifest:metadata.manifest.id};
		})()`);
		assert.equal(nested.manifest, 'nested_fixture');
		// an install is its registration and its desktop file in
		// ~/.local/share/applications (src/dom/appRegistry.ts), written through
		// the page's own module instances (vite gives a module changed since the
		// server started a ?t= URL, and a bare import would be a second copy)
		await evaluate(`(async()=>{
			const registration={id:'nested_fixture',title:'Nested JS WASM',description:'Nested modules',manifestUrl:${JSON.stringify(nested.directory + 'manifest.json')},icon:'/tango/mimetypes/24/gnome-package.png',installedAt:Date.now()};
			localStorage.setItem('vibeos.wasm.apps.v1',JSON.stringify([registration]));
			const own=(name)=>performance.getEntriesByType('resource').map(e=>e.name).find(u=>u.includes('/src/dom/'+name))??'/src/dom/'+name;
			const wasm=await import(own('wasmApps.ts'));
			const registry=await import(own('appRegistry.ts'));
			const file=wasm.wasmDesktopFile(wasm.installedWasmApps()[0]);
			await registry.installUserApplication(file.name,file.text);
			window.dispatchEvent(new Event('vibeos:apps-changed'));
		})()`);
		await evaluate('document.querySelector(".vo-window:has(.vo-wasm-frame) .vo-window-close")?.click()');
		await waitFor('document.querySelector(".vo-wasm-frame")===null', Boolean, 'close counter before nested app');
		await evaluate('document.querySelector(".vo-applications")?.click()');
		await openMenu(['Other', 'Nested JS WASM']);
		const nestedLogs = await waitFor('document.querySelector(".vo-wasm-frame")?.dataset.wasmLog ?? ""',
			value => value.includes('NESTED_STATIC 42') && value.includes('NESTED_DYNAMIC 99') && value.includes('NESTED_WASM 42'),
			'nested JavaScript module graph with compiled WASM');
		assert.match(nestedLogs, /NESTED_STATIC 42/);
		assert.equal(await evaluate('document.querySelector(".vo-wasm-frame")?.dataset.wasmLoaded'), 'true');
		await evaluate('document.querySelector(".vo-window:has(.vo-wasm-frame) .vo-window-close")?.click()');
		await waitFor('document.querySelector(".vo-wasm-frame")===null', Boolean, 'nested app teardown');
		// uninstalling removes the registration and the desktop file
		await evaluate(`(async()=>{
			const own=(name)=>performance.getEntriesByType('resource').map(e=>e.name).find(u=>u.includes('/src/dom/'+name))??'/src/dom/'+name;
			(await import(own('wasmApps.ts'))).uninstallWasmApp('nested_fixture');
		})()`);
		await waitFor('window.vibeosApps.list().some(entry=>entry.id==="vibeos-wasm-nested_fixture.desktop")', value => value === false, 'nested fixture uninstalled');
		await evaluate('window.__restoreWasmFixture()');
		await evaluate('localStorage.removeItem("vibeos.wasm.apps.v1");window.dispatchEvent(new Event("vibeos:apps-changed"));');
		console.log('PASS nested static/dynamic JS imports, compiled WebAssembly and sandbox teardown');

		const packageFailures = await evaluate(`(async()=>{
			const apps=await import('/src/dom/wasmApps.ts');
			const originalFetch=window.fetch;
			const directory=location.origin+'/wasm-apps/failure-fixture/';
			const cases=[
				{label:'missing-module',entry:"import './missing.mjs';export function mount(){}",status:404,expected:'HTTP 404'},
				{label:'escaping-module',entry:"import '../../outside.mjs';export function mount(){}",status:200,expected:'escapes the WASM package'},
				{label:'oversized-module',entry:"export function mount(){}"+' '.repeat(1024*1024+1),status:200,expected:'exceeds 1 MiB'},
			];
			const results=[];
			try{
				for(const item of cases){
					const files=new Map([
						['manifest.json',JSON.stringify({version:1,id:'failure_fixture',title:'Failure fixture',runtime:'module',js:'src/main.mjs'})],
						['src/main.mjs',item.entry],
					]);
					window.fetch=(input,options)=>{
						const url=String(input instanceof Request?input.url:input);
						if(url.startsWith(directory)){
							const file=url.slice(directory.length);
							return Promise.resolve(files.has(file)?new Response(files.get(file),{status:200}):new Response('Not found',{status:404}));
						}
						return originalFetch.call(window,input,options);
					};
					try{
						const app={lastContent:null,openWindow(spec){let rendered;const content=document.createElement('div');this.lastContent=content;const win={content,setTitle(){},setIcon(){}};rendered=spec.render(win);return {close(){rendered?.();}};}};
						const result=apps.openWasmApp(app,directory+'manifest.json');
						let text='';
						for(let i=0;i<80;i++){
							await new Promise(resolve=>setTimeout(resolve,25));
							text=app.lastContent?.textContent??'';
							if(text.includes(item.expected))break;
						}
						results.push({label:item.label,passed:text.includes(item.expected),status:text.slice(0,160)});
						result.close();
					}catch(error){results.push({label:item.label,error:String(error)});}
				}
			}finally{window.fetch=originalFetch;}
			return results;
		})()`);
		assert.deepEqual(packageFailures.map(item=>item.label), ['missing-module','escaping-module','oversized-module']);
		assert.ok(packageFailures.every(item=>item.passed), 'Invalid packages accepted: '+JSON.stringify(packageFailures));
		console.log('PASS missing, escaping and oversized nested JavaScript modules fail safely');

	await evaluate('document.querySelector(".vo-applications")?.click()');
	await openMenu(['System', 'WASM App Manager']);
	assert.ok(await evaluate('!!document.querySelector(".vo-wasm-manager")'), 'WASM App Manager window missing');
	await evaluate('(() => {const form=document.querySelector(".vo-wasm-install-form");form.querySelector("input").value=location.origin+"/wasm-apps/counter/manifest.json";form.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));})()');
	await waitFor('document.querySelector(".vo-wasm-manager-status")?.textContent',
		value => value?.includes('Installed WASM Counter'), 'manifest install');
	const install = await evaluate('JSON.parse(localStorage.getItem("vibeos.wasm.apps.v1") || "[]").map(item=>item.id)');
	assert.ok(install.includes('wasm_counter'), 'WASM app did not persist in catalog');
	assert.equal(await evaluate('document.querySelectorAll(".vo-wasm-manager-entry .vo-wasm-remove").length'), 1);
	await evaluate('document.querySelector(".vo-wasm-manager-entry .vo-wasm-remove")?.click()');
	assert.deepEqual(await evaluate('JSON.parse(localStorage.getItem("vibeos.wasm.apps.v1") || "[]").map(item=>item.id)'), []);
	console.log('PASS manifest install/persist/list/uninstall and WASM App Manager');

	assert.deepEqual(errors, [], 'WASM runtime or desktop JavaScript exception');
	console.log('WASM application integration smoke passed');
}finally{
		if(socket){
			try{await evaluate('window.__restoreWasmFixture?.()');}catch{}
		}
	if(socket && original !== undefined){
		try{
			await evaluate(original === null ?
				'localStorage.removeItem(' + JSON.stringify(storageKey) + ')' :
				'localStorage.setItem(' + JSON.stringify(storageKey) + ',' + JSON.stringify(original) + ')');
			console.log('RESTORED WASM app registration storage');
		}catch(error){console.error('Cannot restore WASM storage', error.message);}
	}
	if(socket)socket.close();
	if(page)await fetch(cdp + '/json/close/' + page.id).catch(() => {});
}

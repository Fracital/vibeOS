// Browser CDP smoke for the real Xfce panel settings UI and persisted values.
// All writes stay in a disposable browser tab and restore original Xfconf storage.
import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const endpoint = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const pending = new Map();
let nextId = 0;
let page;
let socket;
const send = (method, params = {}) => new Promise((resolve, reject) => {
	const id = ++nextId;
	const timer = setTimeout(() => {
		pending.delete(id);
		reject(Error('Timed out waiting for ' + method));
	}, 45000);
	pending.set(id, {
		resolve: result => {clearTimeout(timer);resolve(result);},
		reject: error => {clearTimeout(timer);reject(error);},
	});
	socket.send(JSON.stringify({id,method,params}));
});
const evaluate = async expression => {
	const result = await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
	if(result.exceptionDetails)
		throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
	return result.result.value;
};
const eventually = async (expression, predicate, description) => {
	let result;
	for(let attempt = 0; attempt < 140; attempt++){
		result = await evaluate(expression);
		if(predicate(result))return result;
		await pause(110);
	}
	throw Error(description + ' not ready: ' + JSON.stringify(result));
};
try {
	const response = await fetch(endpoint + '/json/new?about:blank', {method:'PUT'});
	assert.equal(response.status,200,'Cannot allocate disposable CDP tab');
	page = await response.json();
	socket = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve,reject) => {
		socket.addEventListener('open',resolve,{once:true});
		socket.addEventListener('error',reject,{once:true});
	});
	socket.addEventListener('message',({data}) => {
		const message = JSON.parse(data);
		if(!message.id)return;
		const task = pending.get(message.id);
		if(!task)return;
		pending.delete(message.id);
		if(message.error)task.reject(Error(JSON.stringify(message.error)));
		else task.resolve(message.result);
	});
	await send('Runtime.enable');
	await send('Page.enable');
	await send('Page.navigate',{url:origin});
	await eventually('document.querySelector("#vibeos-root")?.dataset.booted',value=>value === 'true','desktop');
	// The renderer is the real settings app component; a minimal window API
	// avoids disturbing the user's desktop while exercising the same UI code.
	const state = await evaluate([
		'(async()=>{',
		'const {xfconf,xfconfStorageKey}=await import(performance.getEntriesByType("resource").map(e=>e.name).find(u=>u.includes("/src/dom/xfconf.ts"))??"/src/dom/xfconf.ts");',
		'const {openXfceSettings}=await import(performance.getEntriesByType("resource").map(e=>e.name).find(u=>u.includes("/src/dom/xfceSettings.ts"))??"/src/dom/xfceSettings.ts");',
		'const saved=localStorage.getItem(xfconfStorageKey);',
		'const paths=["/plugins/plugin-1/button-icon","/plugins/plugin-1/button-title","/plugins/plugin-1/show-button-title","/plugins/plugin-1/show-generic-names","/plugins/plugin-1/show-menu-icons","/plugins/plugin-1/show-tooltips"];',
		'const originals=Object.fromEntries(paths.map(p=>[p,xfconf.getProperty("xfce4-panel",p)]));',
		'const outer=document.createElement("div");outer.dataset.panelSmoke="true";document.body.append(outer);',
		'const api={openWindow(spec){const content=document.createElement("div");outer.append(content);const win={content,close(){outer.remove()},setTitle(){},setIcon(){},setSize(){},focus(){},minimize(){},toggleMaximize(){},isMaximized(){return false},bindDrag(){return ()=>{}}};const cleanup=spec.render(win);win.cleanup=typeof cleanup==="function"?cleanup:()=>{};return win}};',
		'let output={};',
		'try{',
		'openXfceSettings(api,"panel");',
		'const root=outer.querySelector(".vo-xfce-settings");',
		'if(!root)throw Error("Panel settings did not render");',
		'const tab=[...root.querySelectorAll("[role=tab]")].find(el=>el.textContent==="Applications Menu");',
		'if(!tab)throw Error("Applications Menu tab missing");',
		'tab.click();',
		'const preview=outer.querySelector(".vo-xfce-appmenu-preview");if(!preview)throw Error("Menu preview missing");',
		'const iconSelect=outer.querySelector("select[aria-label=\'Applications menu button icon\']");',
		'iconSelect.value="places/24/start-here.png";iconSelect.dispatchEvent(new Event("change",{bubbles:true}));',
		'const title=outer.querySelector(".vo-xfce-appmenu-title-input");title.value="Custom Applications";title.dispatchEvent(new Event("change",{bubbles:true}));',
		'for(const [label,checked] of [["Show button title",false],["Show generic names",true],["Show menu icons",false],["Show tooltips",false]]){',
		'const toggle=[...outer.querySelectorAll(".vo-xfce-check")].find(el=>el.textContent?.includes(label));if(!toggle)throw Error(label+" control missing");',
		'const toggleInput=toggle.querySelector("input");toggleInput.checked=checked;toggleInput.dispatchEvent(new Event("change",{bubbles:true}));}',
		'const persistence=JSON.parse(localStorage.getItem(xfconfStorageKey)||"null");',
		'output={tabs:[...root.querySelectorAll("[role=tab]")].map(el=>el.textContent),previewSrc:preview.querySelector("img")?.getAttribute("src"),previewTitleHidden:preview.querySelector("span")?.hidden,customMenuDisabled:[...outer.querySelectorAll("input")].some(el=>el.disabled),storedIcon:persistence?.values?.["xfce4-panel"]?.["/plugins/plugin-1/button-icon"],storedTitle:persistence?.values?.["xfce4-panel"]?.["/plugins/plugin-1/button-title"],storedShowTitle:persistence?.values?.["xfce4-panel"]?.["/plugins/plugin-1/show-button-title"],storedGeneric:persistence?.values?.["xfce4-panel"]?.["/plugins/plugin-1/show-generic-names"],storedMenuIcons:persistence?.values?.["xfce4-panel"]?.["/plugins/plugin-1/show-menu-icons"],storedTooltips:persistence?.values?.["xfce4-panel"]?.["/plugins/plugin-1/show-tooltips"]};',
		'try{xfconf.setProperty("xfce4-panel","/plugins/plugin-1/custom-menu",true);output.customRejected=false}catch(e){output.customRejected=e instanceof TypeError}',
		'try{xfconf.setProperty("xfce4-panel","/plugins/plugin-1/button-icon","javascript:alert(1)");output.badUrlRejected=false}catch(e){output.badUrlRejected=e instanceof TypeError}',
		'}finally{for(const [p,v] of Object.entries(originals))xfconf.setProperty("xfce4-panel",p,v);',
		'if(saved===null)localStorage.removeItem(xfconfStorageKey);else localStorage.setItem(xfconfStorageKey,saved);outer.remove()}',
		'return output;',
		'})()',
	].join('\n'));
	console.log('Panel settings probe:',JSON.stringify(state));
	assert.ok(state.tabs.includes('Applications Menu'));
	assert.equal(state.storedTitle,'Custom Applications');
	assert.equal(state.storedShowTitle,false);
	assert.equal(state.storedGeneric,true);
	assert.equal(state.storedMenuIcons,false);
	assert.equal(state.storedTooltips,false);
	assert.ok(state.previewSrc?.includes('places/24/start-here.png'));
	assert.equal(state.previewTitleHidden,true);
	assert.equal(state.storedIcon,'places/24/start-here.png');
	assert.equal(state.customMenuDisabled,true);
	assert.equal(state.customRejected,true);
	assert.equal(state.badUrlRejected,true);
	console.log('PASS real Chromium Panel Applications Menu settings UI, preview, validation and persistence:',JSON.stringify(state));
	// Also open the actual desktop application from the Applications menu.
	const navigation = await evaluate([
		'(()=>{',
		'const launcher=document.querySelector(".vo-applications");if(!launcher)return "launcher missing";launcher.click();',
		'const rows=[...document.querySelectorAll(".vo-application-menu > .vo-menu-entry")];',
		'const settings=rows.find(row=>row.querySelector(":scope > .vo-menu-item > span")?.textContent==="Settings");',
		'if(!settings)return "settings menu missing";settings.querySelector(":scope > .vo-menu-item").click();',
		'const panel=[...settings.querySelectorAll(".vo-submenu > .vo-menu-entry")].find(row=>row.querySelector(":scope > .vo-menu-item > span")?.textContent==="Panel");',
		'if(!panel)return "panel menu missing";panel.querySelector(":scope > .vo-menu-item").click();',
		'return "opened";',
		'})()',
	].join('\n'));
	assert.equal(navigation,'opened','Cannot open real Settings > Panel menu');
	await eventually('!!document.querySelector(".vo-xfce-settings[data-page=panel]")',Boolean,'actual Panel settings window');
	const actual = await evaluate([
		'(()=>{',
		'const root=document.querySelector(".vo-xfce-settings[data-page=panel]");',
		'const tab=[...root.querySelectorAll("[role=tab]")].find(item=>item.textContent==="Applications Menu");',
		'if(!tab)return {tabsMissing:true};tab.click();',
		'const pane=root.querySelector(".vo-xfce-appmenu-preview");',
		'return {tabsMissing:false,preview:!!pane,iconSelector:!!root.querySelector("select[aria-label=\'Applications menu button icon\']"),aboutPreserved:document.body.textContent.includes("About vibeOS")};',
		'})()',
	].join('\n'));
	assert.equal(actual.tabsMissing,false);
	assert.equal(actual.preview,true);
	assert.equal(actual.iconSelector,true);
	console.log('PASS actual vibeOS Applications > Settings > Panel window:',JSON.stringify(actual));
}finally{
	if(socket)socket.close();
	if(page)await fetch(endpoint + '/json/close/' + page.id).catch(()=>{});
}

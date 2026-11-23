import assert from 'node:assert/strict';

const base = process.env.VIBEOS_TEST_URL || 'http://127.0.0.1:4342/';
const port = Number(process.env.VIBEOS_CDP_PORT || 9357);
const response = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {method: 'PUT'});
assert.ok(response.ok, 'An existing Chromium CDP session is required');
const target = await response.json();
const socket = new WebSocket(target.webSocketDebuggerUrl);
const pending = new Map();
let nextId = 1;
const errors = [];
socket.addEventListener('message', ({data}) => {
	const message = JSON.parse(data);
	if(message.method === 'Runtime.exceptionThrown')errors.push(message.params.exceptionDetails.text);
	if(!message.id || !pending.has(message.id))return;
	const {resolve, reject} = pending.get(message.id);
	pending.delete(message.id);
	if(message.error)reject(new Error(JSON.stringify(message.error)));
	else resolve(message.result);
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
	const id = nextId++;
	pending.set(id, {resolve, reject});
	socket.send(JSON.stringify({id, method, params}));
});
const evaluate = async expression => {
	const result = await send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
	if(result.exceptionDetails)throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
	return result.result.value;
};
const waitFor = async (expression, predicate, message) => {
	for(let tries = 0; tries < 100; tries++){
		const actual = await evaluate(expression);
		if(predicate(actual))return actual;
		await new Promise(resolve => setTimeout(resolve, 50));
	}
	throw new Error(message);
};
const state = `(() => {const root=document.querySelector('.vibe-browser');return root && {
	count:root.querySelectorAll('.vibe-browser-tab').length,
	menu:!!root.querySelector('.vibe-browser-tab-menu') && !root.querySelector('.vibe-browser-tab-menu').hidden,
	items:[...root.querySelectorAll('.vibe-browser-tab-menu button')].map(b=>({name:b.textContent,disabled:b.disabled})),
	active:root.querySelector('.vibe-browser-tab[aria-selected="true"]')?.id
};})()`;
const rightClick = index => evaluate(`(() => {
	const tab=document.querySelectorAll('.vibe-browser-tab')[${index}];
	if(!tab)throw Error('Tab missing');
	const b=tab.getBoundingClientRect();
	tab.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:b.left+b.width/2,clientY:b.top+b.height/2}));
	const menu=document.querySelector('.vibe-browser-tab-menu');
	if(!menu)throw Error('Tab context menu absent at ${base}. Check that the browser serves the current source.');
	return !menu.hidden;
})()`);
const choose = name => evaluate(`(() => {
	const button=[...document.querySelectorAll('.vibe-browser-tab-menu button')].find(b=>b.textContent===${JSON.stringify(name)});
	if(!button || button.disabled)throw Error('Menu item unavailable: ${name}');
	button.click();
})()`);

try {
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, {once:true});
		socket.addEventListener('error', reject, {once:true});
	});
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Page.navigate', {url:base});
	await waitFor(`document.querySelector('#vibeos-root')?.dataset.booted`,value=>value==='true','Desktop did not boot');
	await evaluate(`document.querySelector('.vo-welcome .vo-welcome-primary')?.click()`);
	await evaluate(`(() => {
		const launcher=document.querySelector('.vo-applications');
		launcher.click();
		const internet=[...document.querySelectorAll('.vo-application-menu > .vo-menu-entry')]
			.find(row=>row.querySelector(':scope > button')?.textContent.startsWith('Internet'));
		internet.querySelector(':scope > button').click();
		[...internet.querySelectorAll(':scope > .vo-submenu .vo-menu-item')]
			.find(button=>button.textContent.trim()==='vibeBrowser').click();
	})()`);
	await waitFor(state,value=>value?.count===1,'Browser did not launch');
	assert.equal(await evaluate(`!!document.querySelector('.vibe-browser .vibe-browser-tab-menu')`),true,
		`Tab context menu absent at ${base}. The server may be serving an older build.`);
	await evaluate(`document.querySelector('.vibe-browser-new-tab').click();document.querySelector('.vibe-browser-new-tab').click()`);
	assert.equal((await evaluate(state)).count,3);
	assert.equal(await rightClick(0),true);
	assert.deepEqual((await evaluate(state)).items.map(item=>item.name),[
		'New Tab','Reload','Duplicate','Close','Close Other Tabs','Reopen Closed Tab',
	]);
	assert.equal((await evaluate(state)).items.at(-1).disabled,true);
	await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))`);
	assert.equal((await evaluate(state)).menu,false,'Escape must close the menu');
	await evaluate(`document.querySelector('.vibe-browser').closest('.vo-window').querySelector('.vo-window-maximize').click()`);
	await waitFor(`document.querySelector('.vibe-browser')?.closest('.vo-window')?.classList.contains('vo-maximized')`, Boolean, 'Browser did not maximize');
	assert.equal(await rightClick(0),true,'Context menu must work in maximized window');
	const popupBounds = await evaluate(`(() => {
		const root=document.querySelector('.vibe-browser').getBoundingClientRect();
		const popup=document.querySelector('.vibe-browser-tab-menu').getBoundingClientRect();
		return {left:popup.left-root.left,top:popup.top-root.top,right:root.right-popup.right,bottom:root.bottom-popup.bottom};
	})()`);
	assert.ok(Object.values(popupBounds).every(value => value >= -1), 'Popup exceeds maximized window bounds: ' + JSON.stringify(popupBounds));
	await evaluate(`document.querySelectorAll('.vibe-browser-tab')[1].click()`);
	assert.equal((await evaluate(state)).menu,false,'Selecting another tab must dismiss popup');
	await evaluate(`document.querySelector('.vibe-browser').closest('.vo-window').querySelector('.vo-window-maximize').click()`);
	await rightClick(1);
	await choose('Duplicate');
	await waitFor(state,value=>value?.count===4,'Duplicate did not create a tab');
	await rightClick(0);
	await choose('Close Other Tabs');
	assert.equal((await evaluate(state)).count,1,'Close Other Tabs removed wrong tabs');
	await rightClick(0);
	assert.equal((await evaluate(state)).items.at(-1).disabled,false);
	await choose('Reopen Closed Tab');
	assert.equal((await evaluate(state)).count,2,'Reopen Closed Tab did not restore a tab');
	await rightClick(0);
	await choose('New Tab');
	assert.equal((await evaluate(state)).count,3,'New Tab failed');
	await rightClick(0);
	await evaluate(`document.querySelector('.vibe-browser-toolbar').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))`);
	assert.equal((await evaluate(state)).menu,false,'Outside pointerdown must dismiss menu');
	await rightClick(0);
	await choose('Close');
	assert.equal((await evaluate(state)).count,2,'Close failed');
	await rightClick(0);
	await choose('Reload');
	assert.equal((await evaluate(state)).menu,false,'Reload must dismiss menu');
	assert.deepEqual(errors,[],'Unexpected browser runtime exceptions');
	console.log('PASS browser tab context menu: action state, Escape, outside click, duplicate, close, close others, reopen');
} finally {
	socket.close();
	await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`);
}

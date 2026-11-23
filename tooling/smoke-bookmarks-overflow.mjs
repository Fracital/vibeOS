// vibeBrowser bookmarks bar overflow, modeled on Chromium's bookmark bar:
// entries that do not fit whole are hidden and listed, in order, by a
// chevron menu at the right end; the bar itself never scrolls.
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
	if(message.method === 'Runtime.exceptionThrown')errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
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
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const waitFor = async (expression, predicate, message) => {
	let actual;
	for(let tries = 0; tries < 100; tries++){
		actual = await evaluate(expression);
		if(predicate(actual))return actual;
		await pause(50);
	}
	throw new Error(`${message}: ${JSON.stringify(actual)}`);
};
const viewport = (width, height) => send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
const state = `(() => {
	const root=document.querySelector('.vibe-browser');
	if(!root)return null;
	const bar=root.querySelector('.vibe-browser-bookmarks');
	const items=root.querySelector('.vibe-browser-bookmark-items');
	const chevron=root.querySelector('.vibe-browser-bookmarks-overflow');
	const menu=root.querySelector('.vibe-browser-bookmark-menu');
	const rect=node=>{const r=node.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height};};
	const entries=[...items.querySelectorAll(':scope > .vibe-browser-bookmark')];
	return {
		tabs:root.querySelectorAll('.vibe-browser-tab').length,
		address:root.querySelector('.vibe-browser-address')?.value ?? '',
		bar:rect(bar),
		barHidden:bar.hidden,
		barScroll:{scrollWidth:bar.scrollWidth,clientWidth:bar.clientWidth,overflowX:getComputedStyle(bar).overflowX},
		items:rect(items),
		chevron:chevron.hidden ? null : {...rect(chevron),expanded:chevron.getAttribute('aria-expanded'),label:chevron.getAttribute('aria-label')},
		entries:entries.map(entry=>({title:entry.textContent.trim(),url:entry.dataset.bookmarkUrl,hidden:entry.hidden,display:getComputedStyle(entry).display,...rect(entry)})),
		menu:menu.hidden ? null : {...rect(menu),items:[...menu.querySelectorAll('button')].map(b=>({title:b.textContent.trim(),url:b.dataset.bookmarkUrl,role:b.getAttribute('role')}))},
		root:rect(root),
		focused:document.activeElement?.dataset?.bookmarkUrl ?? document.activeElement?.className ?? null,
	};
})()`;
const checkLayout = (value, label) => {
	assert.ok(value.entries.length >= 6, `${label}: expected the default bookmarks, got ${value.entries.length}`);
	assert.equal(value.barScroll.overflowX, 'hidden', `${label}: the bookmarks bar must not scroll`);
	const shown = value.entries.filter(entry => !entry.hidden);
	const hidden = value.entries.filter(entry => entry.hidden);
	for(const entry of hidden)assert.equal(entry.display, 'none', `${label}: hidden entry ${entry.title} still rendered`);
	// hidden entries are always the tail, never a hole in the middle
	assert.deepEqual(value.entries.map(entry => entry.hidden), [...shown.map(() => false), ...hidden.map(() => true)], `${label}: overflow must take a contiguous tail`);
	for(const entry of shown){
		assert.ok(entry.left >= value.items.left - 0.5 && entry.right <= value.items.right + 0.5, `${label}: ${entry.title} is clipped (${entry.left}..${entry.right} in ${value.items.left}..${value.items.right})`);
	}
	if(hidden.length){
		assert.ok(value.chevron, `${label}: ${hidden.length} hidden bookmarks but no chevron`);
		assert.ok(value.chevron.right <= value.bar.right + 0.5 && value.chevron.left >= (shown.at(-1)?.right ?? value.bar.left) - 0.5, `${label}: chevron must sit at the right end after the last shown entry`);
		assert.ok(value.chevron.top >= value.bar.top - 0.5 && value.chevron.bottom <= value.bar.bottom + 0.5, `${label}: chevron must fit inside the bar`);
	}else{
		assert.equal(value.chevron, null, `${label}: chevron shown although every bookmark fits`);
	}
	return {shown: shown.length, hidden: hidden.map(entry => entry.title)};
};
const clickChevron = (keyboard = false) => evaluate(`(() => {
	const chevron=document.querySelector('.vibe-browser .vibe-browser-bookmarks-overflow');
	if(${keyboard}){chevron.focus();chevron.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,detail:0}));}
	else{
		const b=chevron.getBoundingClientRect();
		const at={bubbles:true,cancelable:true,clientX:b.left+b.width/2,clientY:b.top+b.height/2};
		chevron.dispatchEvent(new PointerEvent('pointerdown',at));
		chevron.dispatchEvent(new MouseEvent('click',{...at,detail:1}));
	}
})()`);
const key = (name, extra = {}) => evaluate(`(() => {
	const target=document.activeElement || document;
	target.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(name)},bubbles:true,cancelable:true,...${JSON.stringify(extra)}}));
})()`);

let saved;
try {
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, {once:true});
		socket.addEventListener('error', reject, {once:true});
	});
	await send('Page.enable');
	await send('Runtime.enable');
	await viewport(720, 640);
	await send('Page.navigate', {url:base});
	await waitFor(`document.querySelector('#vibeos-root')?.dataset.booted`, value => value === 'true', 'Desktop did not boot');
	// run against the upstream default bookmarks, then put the profile back
	saved = await evaluate(`(() => {
		const keys=['vibeos.browser.bookmarks.v1','vibeos.browser.bookmarks.v2','stomp-demo:bookmarks'];
		const before=Object.fromEntries(keys.map(key=>[key,localStorage.getItem(key)]));
		for(const key of keys)localStorage.removeItem(key);
		return before;
	})()`);
	await evaluate(`document.querySelector('.vo-welcome .vo-welcome-primary')?.click()`);
	await evaluate(`(() => {
		document.querySelector('.vo-applications').click();
		const internet=[...document.querySelectorAll('.vo-application-menu > .vo-menu-entry')]
			.find(row=>row.querySelector(':scope > button')?.textContent.startsWith('Internet'));
		internet.querySelector(':scope > button').click();
		[...internet.querySelectorAll(':scope > .vo-submenu .vo-menu-item')]
			.find(button=>button.textContent.trim()==='vibeBrowser').click();
	})()`);
	await waitFor(state, value => value?.tabs === 1, 'Browser did not launch');
	await evaluate(`document.querySelector('.vibe-browser').closest('.vo-window').querySelector('.vo-window-maximize').click()`);
	await evaluate(`document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))`);

	const narrow = await waitFor(state, value => value?.chevron, 'A 720px wide browser must overflow the default bookmarks');
	const narrowLayout = checkLayout(narrow, '720px');
	assert.ok(narrowLayout.hidden.length > 0 && narrowLayout.shown > 0, `720px: expected some shown and some hidden, got ${JSON.stringify(narrowLayout)}`);
	assert.equal(narrow.chevron.expanded, 'false');
	assert.equal(narrow.chevron.label, 'Menu containing hidden bookmarks');
	console.log(`PASS 720px: ${narrowLayout.shown} bookmarks shown whole, ${narrowLayout.hidden.length} behind the chevron, bar does not scroll`);

	await clickChevron();
	const opened = await waitFor(state, value => value?.menu, 'Chevron did not open the overflow menu');
	assert.deepEqual(opened.menu.items.map(item => item.title), narrowLayout.hidden, 'Overflow menu must list exactly the hidden bookmarks in bar order');
	assert.ok(opened.menu.items.every(item => item.role === 'menuitem'));
	assert.equal(opened.chevron.expanded, 'true');
	assert.ok(opened.menu.top >= opened.chevron.bottom - 0.5, 'Menu must drop below the chevron');
	assert.ok(opened.menu.left >= opened.root.left - 0.5 && opened.menu.right <= opened.root.right + 0.5 && opened.menu.bottom <= opened.root.bottom + 0.5, 'Menu must stay inside the browser window');
	console.log(`PASS chevron opens a menu listing the hidden bookmarks in order: ${opened.menu.items.map(item => item.title).join(', ')}`);

	await key('Escape');
	let current = await evaluate(state);
	assert.equal(current.menu, null, 'Escape must close the overflow menu');
	assert.equal(current.chevron.expanded, 'false');
	await clickChevron();
	await waitFor(state, value => value?.menu, 'Chevron did not reopen');
	await clickChevron();
	assert.equal((await evaluate(state)).menu, null, 'A second chevron click must close the menu');
	await clickChevron();
	await waitFor(state, value => value?.menu, 'Chevron did not reopen');
	await evaluate(`document.querySelector('.vibe-browser-toolbar').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))`);
	assert.equal((await evaluate(state)).menu, null, 'Outside pointerdown must close the overflow menu');
	console.log('PASS Escape, a second chevron click and an outside click close the menu');

	await clickChevron(true);
	current = await waitFor(state, value => value?.menu, 'Keyboard activation did not open the menu');
	assert.equal(current.focused, current.menu.items[0].url, 'Keyboard activation must focus the first item');
	if(current.menu.items.length > 1){
		await key('ArrowDown');
		assert.equal((await evaluate(state)).focused, current.menu.items[1].url, 'ArrowDown must move to the next item');
	}
	await key('ArrowUp');
	await key('End');
	assert.equal((await evaluate(state)).focused, current.menu.items.at(-1).url, 'End must focus the last item');
	await key('Escape');
	current = await evaluate(state);
	assert.equal(current.menu, null);
	assert.equal(current.focused, 'vibe-browser-bookmarks-overflow', 'Escape must return focus to the chevron');
	console.log('PASS keyboard: activation focuses the first item, arrows and End move, Escape returns to the chevron');

	await clickChevron();
	current = await waitFor(state, value => value?.menu, 'Chevron did not reopen');
	const middle = current.menu.items[0];
	await evaluate(`(() => {
		const item=document.querySelector('.vibe-browser-bookmark-menu button');
		item.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true,button:1}));
		item.dispatchEvent(new MouseEvent('auxclick',{bubbles:true,cancelable:true,button:1}));
	})()`);
	current = await waitFor(state, value => value?.tabs === 2, 'Middle-clicking a hidden bookmark must open it in a new tab');
	assert.equal(current.menu, null, 'Middle-click must close the menu');
	await clickChevron();
	current = await waitFor(state, value => value?.menu, 'Chevron did not reopen');
	const chosen = current.menu.items.at(-1);
	await evaluate(`[...document.querySelectorAll('.vibe-browser-bookmark-menu button')].at(-1).click()`);
	current = await waitFor(state, value => value && !value.menu && value.address.startsWith(new URL(chosen.url).origin), `Choosing ${chosen.title} must navigate the active tab`);
	assert.equal(current.tabs, 2, 'A plain click must not open another tab');
	console.log(`PASS middle-click opened ${middle.title} in a new tab; clicking ${chosen.title} navigated the active tab and closed the menu`);

	await viewport(2400, 900);
	const wide = await waitFor(state, value => value && value.entries.filter(entry => !entry.hidden).length > narrowLayout.shown, 'Widening the window must reveal more bookmarks');
	const wideLayout = checkLayout(wide, '2400px');
	console.log(`PASS 2400px: ${wideLayout.shown} shown, ${wideLayout.hidden.length} hidden, chevron ${wide.chevron ? 'shown' : 'gone'}`);

	await viewport(420, 640);
	const tiny = await waitFor(state, value => value && value.entries.filter(entry => !entry.hidden).length < narrowLayout.shown, 'Narrowing the window must hide more bookmarks');
	const tinyLayout = checkLayout(tiny, '420px');
	console.log(`PASS 420px: ${tinyLayout.shown} shown, ${tinyLayout.hidden.length} hidden`);

	await viewport(720, 640);
	await waitFor(state, value => value && value.entries.filter(entry => !entry.hidden).length === narrowLayout.shown, 'Returning to 720px must restore the original split');
	await evaluate(`document.querySelector('.vibe-browser-address').focus()`);
	await key('B', {key:'B', ctrlKey:true, shiftKey:true});
	await waitFor(state, value => value?.barHidden === true, 'Ctrl+Shift+B must hide the bar');
	await key('B', {key:'B', ctrlKey:true, shiftKey:true});
	const reshown = await waitFor(state, value => value?.barHidden === false && value.chevron, 'Ctrl+Shift+B must bring the bar back with its chevron');
	assert.deepEqual(checkLayout(reshown, 'reshown'), narrowLayout, 'Toggling the bar must restore the same overflow split');
	console.log('PASS resizing re-lays out the bar both ways, and hiding and showing the bar keeps the same split');

	// Dragging over a bookmark marks the side the pointer is on, and the drop
	// lands on that side; empty bar space marks and drops after the last shown.
	const drag = (sourceTitle, targetTitle, side) => evaluate(`(() => {
		const entries=()=>[...document.querySelectorAll('.vibe-browser .vibe-browser-bookmark')];
		const find=title=>entries().find(entry=>entry.textContent.trim()===title);
		const source=find(${JSON.stringify(sourceTitle)});
		const target=${JSON.stringify(targetTitle)} === null ? document.querySelector('.vibe-browser-bookmark-items') : find(${JSON.stringify(targetTitle)});
		const box=target.getBoundingClientRect();
		const x=${JSON.stringify(side)}==='left' ? box.left + 3 : ${JSON.stringify(side)}==='right' ? box.right - 3 : box.right - 2;
		const transfer=new DataTransfer();
		const at={bubbles:true,cancelable:true,dataTransfer:transfer,clientX:x,clientY:box.top+box.height/2};
		source.dispatchEvent(new DragEvent('dragstart',at));
		target.dispatchEvent(new DragEvent('dragover',at));
		const marked=entries().filter(entry=>entry.classList.contains('vibe-browser-bookmark-over')).map(entry=>({
			title:entry.textContent.trim(),
			before:entry.classList.contains('vibe-browser-bookmark-over-before'),
			after:entry.classList.contains('vibe-browser-bookmark-over-after'),
			shadow:getComputedStyle(entry).boxShadow,
		}));
		target.dispatchEvent(new DragEvent('drop',at));
		source.isConnected && source.dispatchEvent(new DragEvent('dragend',at));
		return {marked,order:entries().map(entry=>entry.textContent.trim()),leftover:document.querySelectorAll('.vibe-browser-bookmark-over').length};
	})()`);
	await viewport(2400, 900);
	await waitFor(state, value => value && !value.chevron, 'All bookmarks should fit at 2400px');
	let order = (await evaluate(state)).entries.map(entry => entry.title);
	const move = (list, title, anchor, after) => {
		const next = list.filter(item => item !== title);
		next.splice(next.indexOf(anchor) + (after ? 1 : 0), 0, title);
		return next;
	};
	let dropped = await drag(order[0], order[3], 'right');
	assert.deepEqual(dropped.marked.map(mark => [mark.title, mark.before, mark.after]), [[order[3], false, true]], 'Right half must mark the right side only');
	assert.match(dropped.marked[0].shadow, /inset/, 'Right-side indicator must be drawn');
	assert.ok(/-2px/.test(dropped.marked[0].shadow), `Right-side indicator must be on the right edge, got ${dropped.marked[0].shadow}`);
	assert.deepEqual(dropped.order, move(order, order[0], order[3], true), 'Dropping on the right half must place the bookmark after the target');
	assert.equal(dropped.leftover, 0, 'Drop indicator must clear after the drop');
	order = dropped.order;
	dropped = await drag(order[5], order[1], 'left');
	assert.deepEqual(dropped.marked.map(mark => [mark.title, mark.before, mark.after]), [[order[1], true, false]], 'Left half must mark the left side only');
	assert.ok(!/-2px/.test(dropped.marked[0].shadow), `Left-side indicator must be on the left edge, got ${dropped.marked[0].shadow}`);
	assert.deepEqual(dropped.order, move(order, order[5], order[1], false), 'Dropping on the left half must place the bookmark before the target');
	order = dropped.order;
	dropped = await drag(order[0], null, 'end');
	assert.deepEqual(dropped.marked.map(mark => [mark.title, mark.after]), [[order.at(-1), true]], 'Empty bar space must mark the right side of the last bookmark');
	assert.deepEqual(dropped.order, move(order, order[0], order.at(-1), true), 'Dropping on empty bar space must place the bookmark last');
	console.log('PASS drag indicator follows the pointer: right half marks and drops after, left half before, empty space after the last');

	assert.deepEqual(errors, [], 'Unexpected browser runtime exceptions');
	console.log('Bookmarks overflow smoke passed');
} finally {
	if(saved){
		await evaluate(`(() => {
			const saved=${JSON.stringify(saved)};
			for(const [key,value] of Object.entries(saved)){
				if(value === null)localStorage.removeItem(key);
				else localStorage.setItem(key,value);
			}
		})()`).catch(() => {});
	}
	socket.close();
	await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`);
}

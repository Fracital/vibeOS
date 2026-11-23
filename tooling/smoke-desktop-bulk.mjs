// Multi-select and batch action integration for the real guest desktop icon grid.
// Only the unique fixture's files and matching guest Trash records are modified.
import assert from 'node:assert/strict';

const endpoint = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pending = new Map();
let socket;
let tab;
let nextId = 0;
let fixture;
const runtimeErrors = [];
const send = (method, params = {}) =>
	new Promise((resolve, reject) => {
		const id = ++nextId;
		const timer = setTimeout(() => {
			pending.delete(id);
			reject(Error('CDP ' + method + ' timeout'));
		}, 30000);
		pending.set(id, {
			resolve(value) {
				clearTimeout(timer);
				resolve(value);
			},
			reject(error) {
				clearTimeout(timer);
				reject(error);
			},
		});
		socket.send(JSON.stringify({ id, method, params }));
	});
const evaluate = async (expression) => {
	const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
	if (result.exceptionDetails)
		throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
	return result.result.value;
};
const waitFor = async (expression, predicate, label, attempts = 140) => {
	let value;
	for (let i = 0; i < attempts; i++) {
		value = await evaluate(expression);
		if (predicate(value)) return value;
		await sleep(80);
	}
	throw Error('Timed out waiting for ' + label + ': ' + JSON.stringify(value));
};
const icon = (name, mode = 'click', modifiers = {}) =>
	evaluate(
		'(()=>{const node=[...document.querySelectorAll("#desktop-bulk-test-host .vo-desktop-icon")].find(el=>el.title===' +
			JSON.stringify(name) +
			');if(!node)return false;node.dispatchEvent(new MouseEvent(' +
			JSON.stringify(mode) +
			',{bubbles:true,cancelable:true,ctrlKey:' +
			!!modifiers.ctrl +
			',shiftKey:' +
			!!modifiers.shift +
			',button:' +
			(mode === 'contextmenu' ? 2 : 0) +
			',clientX:230,clientY:180}));return true;})()'
	);
const pressIcon = (name, key, modifiers = {}) =>
	evaluate(
		'(()=>{const node=[...document.querySelectorAll("#desktop-bulk-test-host .vo-desktop-icon")].find(el=>el.title===' +
			JSON.stringify(name) +
			');if(!node)return false;node.focus();node.dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,cancelable:true,key:' +
			JSON.stringify(key) +
			',ctrlKey:' +
			!!modifiers.ctrl +
			',shiftKey:' +
			!!modifiers.shift +
			'}));return true;})()'
	);
const selectedNames = () =>
	evaluate(
		'[...document.querySelectorAll("#desktop-bulk-test-host .vo-desktop-icon[aria-selected=true]")].map(el=>el.title)'
	);
const clipboard = () =>
	evaluate('(async()=>{const clip=await import("/src/dom/guestClipboard.ts");return clip.guestClipboardGet();})()');
const clickMenu = (label) =>
	evaluate(
		'(()=>{const el=[...document.querySelectorAll("#desktop-bulk-test-host .vo-desktop-icon-menu button")].find(el=>el.textContent===' +
			JSON.stringify(label) +
			');el?.click();return !!el;})()'
	);
const exists = (path) =>
	evaluate(
		'(async()=>{const k=await(await import("/src/dom/kernel.ts")).getKernel();return k.fs.exists(' +
			JSON.stringify(path) +
			');})()'
	);
const read = (path) =>
	evaluate(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");return fs.readFile(' +
			JSON.stringify(path) +
			',"utf8");})()'
	);

try {
	const response = await fetch(endpoint + '/json/new?about:blank', { method: 'PUT' });
	assert.ok(response.ok, 'Chrome remote debugging endpoint unavailable');
	tab = await response.json();
	socket = new WebSocket(tab.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, { once: true });
		socket.addEventListener('error', reject, { once: true });
	});
	socket.addEventListener('message', ({ data }) => {
		const message = JSON.parse(data);
		if (message.method === 'Runtime.exceptionThrown')
			runtimeErrors.push(
				message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text
			);
		const task = pending.get(message.id);
		if (!task) return;
		pending.delete(message.id);
		message.error ? task.reject(Error(JSON.stringify(message.error))) : task.resolve(message.result);
	});
	await send('Runtime.enable');
	await send('Page.enable');
	await send('Emulation.setDeviceMetricsOverride', {
		width: 1600,
		height: 1000,
		deviceScaleFactor: 1,
		mobile: false,
	});
	await send('Page.navigate', { url: origin });
	await waitFor(
		'document.querySelector("#vibeos-root")?.dataset.booted',
		(value) => value === 'true',
		'desktop boot'
	);
	fixture = await evaluate(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
			'const id="__vibeos_desktop_bulk_"+crypto.randomUUID().replaceAll("-","");' +
			'const root="/home/user/Desktop/";' +
			'await fs.mkdir(root+"__zz_"+id+"_target",{recursive:true});' +
			'await fs.writeFile(root+id+"-alpha.txt","desktop alpha");' +
			'await fs.writeFile(root+id+"-beta.txt","desktop beta");' +
			'const host=document.createElement("div");host.id="desktop-bulk-test-host";' +
			'host.style.cssText="position:absolute;inset:0;z-index:3;pointer-events:none";' +
			'document.querySelector("#vibeos-root").append(host);' +
			'const icons=await import("/src/dom/desktopIcons.ts");' +
			'window.__bulkIconController=icons.mountDesktopIcons({host,openFileManager:()=>{}});' +
			'await window.__bulkIconController.refresh();return {id,root};})()'
	);
	const alpha = fixture.id + '-alpha.txt';
	const beta = fixture.id + '-beta.txt';
	const destination = '__zz_' + fixture.id + '_target';
	const alphaPath = fixture.root + alpha;
	const betaPath = fixture.root + beta;
	const folderPath = fixture.root + destination;
	await waitFor(
		'[...document.querySelectorAll("#desktop-bulk-test-host .vo-desktop-icon")].map(el=>el.title)',
		(names) => names.includes(alpha) && names.includes(beta) && names.includes(destination),
		'fixture icons'
	);
	assert.ok(await icon(alpha), 'First desktop icon missing');
	assert.ok(await icon(beta, 'click', { ctrl: true }), 'Second desktop icon missing');
	assert.deepEqual((await selectedNames()).sort(), [alpha, beta].sort());
	assert.ok(await icon(alpha, 'contextmenu'));
	assert.deepEqual((await selectedNames()).sort(), [alpha, beta].sort(), 'Right-click lost desktop group selection');
	const menuLabels = await evaluate(
		'[...document.querySelectorAll("#desktop-bulk-test-host .vo-desktop-icon-menu button")].map(el=>el.textContent)'
	);
	for (const label of ['Copy', 'Cut', 'Move to Trash', 'Delete Permanently', 'Properties...'])
		assert.ok(menuLabels.includes(label), 'Bulk desktop context action missing: ' + label);
	assert.ok(!menuLabels.includes('Rename...'), 'Bulk desktop context menu should not rename one file');
	assert.ok(await clickMenu('Properties...'));
	await waitFor(
		'document.querySelector("#desktop-bulk-test-host .vo-desktop-icon-properties")?.textContent',
		(value) => value?.includes('Selected items: 2'),
		'bulk desktop properties'
	);
	await evaluate('document.querySelector("#desktop-bulk-test-host .vo-desktop-icon-properties button").click()');
	console.log('PASS Ctrl desktop multi-selection, right-click preserved group and Properties metadata');

	await evaluate(
		'document.getElementById("vo-wallpaper").dispatchEvent(' +
			'new PointerEvent("pointerdown",{bubbles:true,button:0,clientX:1220,clientY:850}))'
	);
	assert.deepEqual(await selectedNames(), [], 'Clicking the bare desktop did not clear file icon selection');
	assert.ok(await icon(alpha));
	assert.ok(await icon(beta, 'click', { ctrl: true }));
	console.log('PASS bare desktop click clears multi-selection without affecting icon actions');

	const drag = await evaluate(
		'(()=>{const layer=document.querySelector("#desktop-bulk-test-host .vo-desktop-icons");' +
			'const elements=[...layer.querySelectorAll(".vo-desktop-icon")];' +
			'const groupNames=' +
			JSON.stringify([alpha, beta]) +
			';' +
			'const group=groupNames.map(name=>{const icon=elements.find(el=>el.title===name);' +
			'return {name,col:Math.round(icon.offsetLeft/94),row:Math.round(icon.offsetTop/102)};});' +
			'const occupied=new Set(elements.filter(el=>!groupNames.includes(el.title)).map(el=>' +
			'Math.round(el.offsetLeft/94)+":"+Math.round(el.offsetTop/102)));' +
			'const columns=Math.max(1,Math.floor(Math.max(80,layer.clientWidth)/94));' +
			'const rows=Math.max(1,Math.floor(Math.max(90,layer.clientHeight)/102));' +
			'let target=null;' +
			'outer:for(const dy of [1,2,-1,-2,3,-3,4,-4])for(const dx of [0,1,-1,2,-2,3,-3]){' +
			'if(group.every(item=>item.col+dx>=0 && item.col+dx<columns && item.row+dy>=0 && item.row+dy<rows && ' +
			'!occupied.has((item.col+dx)+":"+(item.row+dy)))){target={dx,dy};break outer;}}' +
			'const first=elements.find(el=>el.title===groupNames[0]).getBoundingClientRect();' +
			'return target?{...target,group,startX:first.left+30,startY:first.top+30}:null;})()'
	);
	assert.ok(drag, 'No unoccupied grid placement available for desktop group drag');
	await send('Input.dispatchMouseEvent', {
		type: 'mouseMoved',
		x: drag.startX,
		y: drag.startY,
	});
	await send('Input.dispatchMouseEvent', {
		type: 'mousePressed',
		x: drag.startX,
		y: drag.startY,
		button: 'left',
		buttons: 1,
		clickCount: 1,
	});
	await send('Input.dispatchMouseEvent', {
		type: 'mouseMoved',
		x: drag.startX + drag.dx * 94,
		y: drag.startY + drag.dy * 102,
		button: 'left',
		buttons: 1,
	});
	await send('Input.dispatchMouseEvent', {
		type: 'mouseReleased',
		x: drag.startX + drag.dx * 94,
		y: drag.startY + drag.dy * 102,
		button: 'left',
		buttons: 0,
		clickCount: 1,
	});
	await waitFor(
		'JSON.parse(localStorage.getItem("vibeos.desktop.icon-positions.v1")||"{}")',
		(value) =>
			drag.group.every(
				(item) =>
					value[item.name]?.column === item.col + drag.dx && value[item.name]?.row === item.row + drag.dy
			),
		'group drag persists both grid positions'
	);
	assert.deepEqual((await selectedNames()).sort(), [alpha, beta].sort());
	console.log(
		'PASS dragging a selected desktop icon group moves both grid positions without overlapping other icons'
	);

	const collision = await evaluate(
		'(()=>{const layer=document.querySelector("#desktop-bulk-test-host .vo-desktop-icons");' +
			'const icons=[...layer.querySelectorAll(".vo-desktop-icon")];' +
			'const names=' +
			JSON.stringify([alpha, beta]) +
			';' +
			'const group=names.map(name=>{const el=icons.find(item=>item.title===name);' +
			'return {name,col:Math.round(el.offsetLeft/94),row:Math.round(el.offsetTop/102)};});' +
			'const cols=Math.max(1,Math.floor(Math.max(80,layer.clientWidth)/94));' +
			'const rows=Math.max(1,Math.floor(Math.max(90,layer.clientHeight)/102));' +
			'const rect=icons.find(el=>el.title===names[0]).getBoundingClientRect();' +
			'for(const el of icons.filter(el=>!names.includes(el.title))){for(const current of group){' +
			'const dx=Math.round(el.offsetLeft/94)-current.col;const dy=Math.round(el.offsetTop/102)-current.row;' +
			'if((dx!==0||dy!==0)&&group.every(item=>item.col+dx>=0&&item.col+dx<cols&&item.row+dy>=0&&item.row+dy<rows))' +
			'return {dx,dy,group,x:rect.left+30,y:rect.top+30};}}return null;})()'
	);
	assert.ok(collision, 'Could not find a reachable occupied desktop grid slot');
	await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: collision.x, y: collision.y });
	await send('Input.dispatchMouseEvent', {
		type: 'mousePressed',
		x: collision.x,
		y: collision.y,
		button: 'left',
		buttons: 1,
		clickCount: 1,
	});
	await send('Input.dispatchMouseEvent', {
		type: 'mouseMoved',
		x: collision.x + collision.dx * 94,
		y: collision.y + collision.dy * 102,
		button: 'left',
		buttons: 1,
	});
	await send('Input.dispatchMouseEvent', {
		type: 'mouseReleased',
		x: collision.x + collision.dx * 94,
		y: collision.y + collision.dy * 102,
		button: 'left',
		buttons: 0,
		clickCount: 1,
	});
	const unchanged = await evaluate('JSON.parse(localStorage.getItem("vibeos.desktop.icon-positions.v1")||"{}")');
	for (const item of collision.group) {
		assert.equal(unchanged[item.name]?.column, item.col, 'Collision changed a saved group column');
		assert.equal(unchanged[item.name]?.row, item.row, 'Collision changed a saved group row');
	}
	console.log('PASS dragging onto an occupied desktop grid slot rejects the group move');

	assert.ok(await pressIcon(alpha, 'a', { ctrl: true }));
	assert.equal(
		(await selectedNames()).length,
		await evaluate('document.querySelectorAll("#desktop-bulk-test-host .vo-desktop-icon").length')
	);
	assert.ok(await pressIcon(alpha, 'a', { ctrl: true, shift: true }));
	assert.deepEqual(await selectedNames(), []);
	assert.ok(await pressIcon(alpha, 'i', { ctrl: true }));
	assert.equal(
		(await selectedNames()).length,
		await evaluate('document.querySelectorAll("#desktop-bulk-test-host .vo-desktop-icon").length')
	);
	assert.ok(await pressIcon(alpha, 'i', { ctrl: true }));
	assert.deepEqual(await selectedNames(), []);
	assert.ok(await icon(alpha));
	assert.ok(await icon(beta, 'click', { ctrl: true }));
	assert.ok(await pressIcon(alpha, 'c', { ctrl: true }));
	assert.deepEqual((await clipboard()).paths.sort(), [alphaPath, betaPath].sort());
	console.log('PASS desktop keyboard select-all, invert, deselect and multi-path clipboard');

	assert.ok(await icon(destination, 'contextmenu'));
	assert.ok(await clickMenu('Paste Into Folder'));
	await waitFor(
		'(async()=>{const k=await(await import("/src/dom/kernel.ts")).getKernel();' +
			'return await k.fs.exists(' +
			JSON.stringify(folderPath + '/' + alpha) +
			') && await k.fs.exists(' +
			JSON.stringify(folderPath + '/' + beta) +
			');})()',
		Boolean,
		'both desktop files copied into guest folder'
	);
	assert.equal(await read(folderPath + '/' + alpha), 'desktop alpha');
	assert.equal(await read(folderPath + '/' + beta), 'desktop beta');
	assert.equal(await exists(alphaPath), true);
	console.log('PASS desktop multi-path copy into a real guest folder without moving originals');

	assert.ok(await icon(alpha));
	assert.ok(await icon(beta, 'click', { ctrl: true }));
	assert.ok(await pressIcon(alpha, 'Delete'));
	await waitFor(
		'(async()=>{const k=await(await import("/src/dom/kernel.ts")).getKernel();' +
			'return !await k.fs.exists(' +
			JSON.stringify(alphaPath) +
			') && !await k.fs.exists(' +
			JSON.stringify(betaPath) +
			');})()',
		Boolean,
		'desktop bulk Move to Trash'
	);
	assert.equal(await clipboard(), null, 'Trashed paths remained in shared guest clipboard');
	const moved = await evaluate(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");const trash=await import("/src/dom/trash.ts");' +
			'const prefix=' +
			JSON.stringify(fixture.id) +
			';const files=[];' +
			'for(const name of await fs.readdir(trash.trashFiles)){' +
			'const path=trash.trashFiles+"/"+name;const from=await trash.trashOriginalPath(path);' +
			'if(from?.includes(prefix))files.push({path,from});}return files;})()'
	);
	assert.deepEqual(moved.map((item) => item.from).sort(), [alphaPath, betaPath].sort());
	await evaluate(
		'(async()=>{const trash=await import("/src/dom/trash.ts");' +
			'for(const path of ' +
			JSON.stringify(moved.map((item) => item.path)) +
			') await trash.restoreFromTrash(path);' +
			'return true;})()'
	);
	await waitFor(
		'[...document.querySelectorAll("#desktop-bulk-test-host .vo-desktop-icon")].map(el=>el.title)',
		(names) => names.includes(alpha) && names.includes(beta),
		'both restored desktop icons'
	);
	assert.equal(await read(alphaPath), 'desktop alpha');
	console.log('PASS Delete moves both selected desktop files to guest Trash, preserving content on restore');

	assert.ok(await icon(alpha));
	assert.ok(await icon(beta, 'click', { ctrl: true }));
	await evaluate(
		'window.__desktopBulkConfirms=[];window.confirm=(msg)=>{window.__desktopBulkConfirms.push(msg);return true;}'
	);
	assert.ok(await pressIcon(alpha, 'Delete', { shift: true }));
	await waitFor(
		'(async()=>{const k=await(await import("/src/dom/kernel.ts")).getKernel();' +
			'return !await k.fs.exists(' +
			JSON.stringify(alphaPath) +
			') && !await k.fs.exists(' +
			JSON.stringify(betaPath) +
			');})()',
		Boolean,
		'desktop confirmed bulk delete'
	);
	const confirmations = await evaluate('window.__desktopBulkConfirms');
	assert.equal(confirmations.length, 1);
	assert.match(confirmations[0], /2 selected items/);
	assert.deepEqual(runtimeErrors, []);
	console.log('PASS desktop Shift+Delete removes only selected guest files after one confirmation');
	console.log('Desktop bulk smoke passed');
} finally {
	if (socket?.readyState === WebSocket.OPEN) {
		try {
			await evaluate('window.__bulkIconController?.destroy()');
			await evaluate('document.querySelector("#desktop-bulk-test-host")?.remove()');
			if (fixture)
				await evaluate(
					'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
						'const trash=await import("/src/dom/trash.ts");const k=await(await import("/src/dom/kernel.ts")).getKernel();' +
						'const prefix=' +
						JSON.stringify(fixture.id) +
						';' +
						'for(const name of await fs.readdir(trash.trashFiles)){' +
						'const path=trash.trashFiles+"/"+name;const original=await trash.trashOriginalPath(path);' +
						'if(!original?.includes(prefix))continue;' +
						'if(await k.fs.exists(path))await trash.permanentlyDeleteTrashed(path);' +
						'else await fs.rm(trash.trashRoot+"/info/"+name+".trashinfo",{force:true});}' +
						'const key="vibeos.desktop.icon-positions.v1";' +
						'try{const saved=JSON.parse(localStorage.getItem(key)||"{}");' +
						'delete saved[prefix+"-alpha.txt"];delete saved[prefix+"-beta.txt"];' +
						'localStorage.setItem(key,JSON.stringify(saved));}catch{}' +
						'for(const name of [prefix+"-alpha.txt",prefix+"-beta.txt","__zz_"+prefix+"_target"]){' +
						'await fs.rm("/home/user/Desktop/"+name,{recursive:true,force:true});}' +
						'return true;})()'
				);
			console.log('RESTORED disposable desktop bulk fixture');
		} catch (error) {
			console.error('Desktop bulk cleanup failed:', String(error));
		}
	}
	if (socket) socket.close();
	if (tab) await fetch(endpoint + '/json/close/' + tab.id).catch(() => {});
}

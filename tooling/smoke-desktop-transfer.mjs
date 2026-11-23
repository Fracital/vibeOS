// Real pointer drag from desktop icons into a Thunar-style File Manager folder.
// All test files are unique guest paths and are removed on completion.
import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const endpoint = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const waiting = new Map();
const exceptions = [];
let id = 0;
let socket;
let page;
let fixture;

const send = (method, params = {}) =>
	new Promise((resolve, reject) => {
		const requestId = ++id;
		const timeout = setTimeout(() => {
			waiting.delete(requestId);
			reject(Error('Timed out: ' + method));
		}, 30000);
		waiting.set(requestId, {
			resolve(value) {
				clearTimeout(timeout);
				resolve(value);
			},
			reject(error) {
				clearTimeout(timeout);
				reject(error);
			},
		});
		socket.send(JSON.stringify({ id: requestId, method, params }));
	});
const evaluate = async (expression) => {
	const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
	if (result.exceptionDetails)
		throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
	return result.result.value;
};
const until = async (expression, predicate, label) => {
	let last;
	for (let attempt = 0; attempt < 140; attempt++) {
		last = await evaluate(expression);
		if (predicate(last)) return last;
		await sleep(80);
	}
	throw Error('Timed out waiting for ' + label + ': ' + JSON.stringify(last));
};
const exists = (path) =>
	evaluate(
		'(async()=>{const k=await(await import("/src/dom/kernel.ts")).getKernel();' +
			'return k.fs.exists(' +
			JSON.stringify(path) +
			');})()'
	);
const read = (path) =>
	evaluate(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
			'return fs.readFile(' +
			JSON.stringify(path) +
			',"utf8");})()'
	);
const selectIcon = (name, ctrl = false) =>
	evaluate(
		'(()=>{const icon=[...document.querySelectorAll("#desktop-transfer-test .vo-desktop-icon")].find(el=>' +
			'el.title===' +
			JSON.stringify(name) +
			');if(!icon)return false;' +
			'icon.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true,ctrlKey:' +
			ctrl +
			'}));return true;})()'
	);
const selected = () =>
	evaluate(
		'[...document.querySelectorAll("#desktop-transfer-test .vo-desktop-icon[aria-selected=true]")].map(el=>el.title)'
	);
const gesture = async (name, destinationSelector, copy = false, refreshDuringDrag = false) => {
	const points = await evaluate(
		'(()=>{const source=[...document.querySelectorAll("#desktop-transfer-test .vo-desktop-icon")].find(el=>' +
			'el.title===' +
			JSON.stringify(name) +
			');const target=document.querySelector(' +
			JSON.stringify(destinationSelector) +
			');if(!source||!target)return null;' +
			'const a=source.getBoundingClientRect(),b=target.getBoundingClientRect();' +
			'return {from:{x:a.left+Math.min(30,a.width/2),y:a.top+Math.min(30,a.height/2)},' +
			'to:{x:b.left+Math.min(36,b.width/2),y:b.top+Math.min(14,b.height/2)},' +
			'sourceVisible:document.elementFromPoint(a.left+Math.min(30,a.width/2),a.top+Math.min(30,a.height/2))?.closest(".vo-desktop-icon")===source,' +
			'targetVisible:document.elementFromPoint(b.left+Math.min(36,b.width/2),b.top+Math.min(14,b.height/2))?.closest(".vo-files-row")===target,' +
			'sourceStyle:{left:source.style.left,top:source.style.top},' +
			'targetStyle:{left:b.left,top:b.top}};})()'
	);
	assert.ok(points, 'Could not resolve desktop drag coordinates for ' + name);
	assert.equal(points.sourceVisible, true, 'Source icon is covered or offscreen: ' + JSON.stringify(points));
	assert.equal(points.targetVisible, true, 'Destination row is covered: ' + JSON.stringify(points));
	const modifiers = copy ? 2 : 0;
	await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...points.from });
	await send('Input.dispatchMouseEvent', {
		type: 'mousePressed',
		...points.from,
		button: 'left',
		buttons: 1,
		modifiers,
		clickCount: 1,
	});
	for (const fraction of [0.18, 0.37, 0.56, 0.75, 0.91, 1]) {
		await send('Input.dispatchMouseEvent', {
			type: 'mouseMoved',
			button: 'left',
			buttons: 1,
			modifiers,
			x: points.from.x + (points.to.x - points.from.x) * fraction,
			y: points.from.y + (points.to.y - points.from.y) * fraction,
		});
		if (refreshDuringDrag && fraction === 0.37) {
			const preserved = await evaluate(
				'(async()=>{const icon=[...document.querySelectorAll("#desktop-transfer-test .vo-desktop-icon")].find(el=>' +
					'el.title===' +
					JSON.stringify(name) +
					');' +
					'await window.__desktopTransfer.refresh();return icon?.isConnected;})()'
			);
			assert.equal(preserved, true, 'Desktop refresh replaced the captured icon during a drag');
		}
	}
	await send('Input.dispatchMouseEvent', {
		type: 'mouseReleased',
		...points.to,
		button: 'left',
		buttons: 0,
		modifiers,
		clickCount: 1,
	});
};

try {
	const response = await fetch(endpoint + '/json/new?about:blank', { method: 'PUT' });
	assert.ok(response.ok, 'Chromium CDP unavailable');
	page = await response.json();
	socket = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, { once: true });
		socket.addEventListener('error', reject, { once: true });
	});
	socket.addEventListener('message', ({ data }) => {
		const message = JSON.parse(data);
		if (message.method === 'Runtime.exceptionThrown')
			exceptions.push(
				message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text
			);
		const request = waiting.get(message.id);
		if (!request) return;
		waiting.delete(message.id);
		message.error ? request.reject(Error(JSON.stringify(message.error))) : request.resolve(message.result);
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
	await until('document.querySelector("#vibeos-root")?.dataset.booted', (value) => value === 'true', 'desktop boot');
	fixture = await evaluate(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
			'const id="__vibeos_transfer_"+crypto.randomUUID().replaceAll("-","");' +
			'const desktop="/home/user/Desktop/",base="/home/user/workspace/"+id;' +
			'await fs.mkdir(base+"/destination",{recursive:true});' +
			'await fs.writeFile(base+"/not-a-folder.txt","a real file, not a drop target");' +
			'await fs.writeFile(desktop+id+"-move.txt","move payload");' +
			'await fs.writeFile(desktop+id+"-copy-a.txt","copy alpha");' +
			'await fs.writeFile(desktop+id+"-copy-b.txt","copy beta");' +
			'const host=document.createElement("div");host.id="desktop-transfer-test";' +
			'host.style.cssText="position:absolute;inset:0;z-index:3;pointer-events:none";' +
			'document.querySelector("#vibeos-root").append(host);' +
			'window.__desktopTransferAlerts=[];window.__desktopTransferOriginalAlert=window.alert;' +
			'window.alert=value=>window.__desktopTransferAlerts.push(String(value));' +
			'window.__desktopTransfer=(await import("/src/dom/desktopIcons.ts")).mountDesktopIcons({' +
			'host,openFileManager:()=>{}});await window.__desktopTransfer.refresh();' +
			'return {id,desktop,base};})()'
	);
	await until(
		'[...document.querySelectorAll("#desktop-transfer-test .vo-desktop-icon")].map(el=>el.title)',
		(names) =>
			[fixture.id + '-move.txt', fixture.id + '-copy-a.txt', fixture.id + '-copy-b.txt'].every((name) =>
				names.includes(name)
			),
		'guest desktop fixture icons'
	);
	assert.ok(
		await evaluate(
			'(()=>{document.querySelector(".vo-applications")?.click();' +
				'const system=[...document.querySelectorAll(".vo-menu-item")].find(el=>' +
				'el.getAttribute("aria-haspopup")==="menu"&&el.textContent?.startsWith("System"));' +
				'system?.click();return !!system;})()'
		)
	);
	assert.ok(
		await evaluate(
			'(()=>{const item=[...document.querySelectorAll(".vo-menu-item")].find(el=>' +
				'el.textContent?.trim()==="File Manager");item?.click();return !!item;})()'
		)
	);
	await until('document.querySelectorAll(".vo-files").length', (count) => count >= 1, 'File Manager opens');
	await evaluate(
		'(()=>{const address=document.querySelector(".vo-files-address");address.value=' +
			JSON.stringify(fixture.base) +
			';address.dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,cancelable:true,key:"Enter"}));})()'
	);
	await until(
		'document.querySelector(".vo-files-status")?.textContent',
		(value) => value?.endsWith(' items in ' + fixture.base),
		'File Manager folder listing'
	);
	const folder = '.vo-files-row[data-path=' + JSON.stringify(fixture.base + '/destination') + ']';
	await until('!!document.querySelector(' + JSON.stringify(folder) + ')', Boolean, 'destination folder');
	assert.equal(await evaluate('document.querySelector(' + JSON.stringify(folder) + ')?.dataset.directory'), 'true');

	await evaluate(
		'window.__pointerEvents=[];' +
			'for(const type of ["pointerdown","pointermove","pointerup","pointercancel"]){' +
			'document.addEventListener(type,event=>window.__pointerEvents.push({' +
			'type,target:String(event.target?.className),hit:String(document.elementFromPoint(event.clientX,event.clientY)?.className),' +
			'captured:!!event.target?.hasPointerCapture?.(event.pointerId),' +
			'x:event.clientX,y:event.clientY}),true);}'
	);

	await gesture(fixture.id + '-move.txt', folder, false, true);
	try {
		await until(
			'(async()=>{const k=await(await import("/src/dom/kernel.ts")).getKernel();return k.fs.exists(' +
				JSON.stringify(fixture.base + '/destination/' + fixture.id + '-move.txt') +
				');})()',
			Boolean,
			'pointer-driven desktop file move'
		);
	} catch (error) {
		console.error(
			'POINTER_DIAGNOSTIC',
			JSON.stringify(
				await evaluate(
					'({events:window.__pointerEvents,alerts:window.__desktopTransferAlerts,' +
						'over:[...document.querySelectorAll(".vo-desktop-transfer-hover")].map(el=>el.className)})'
				)
			)
		);
		throw error;
	}
	assert.equal(await exists(fixture.desktop + fixture.id + '-move.txt'), false);
	assert.equal(await read(fixture.base + '/destination/' + fixture.id + '-move.txt'), 'move payload');
	console.log('PASS real desktop icon pointer drag survives concurrent refresh and moves the guest file');

	assert.equal(await selectIcon(fixture.id + '-copy-a.txt'), true);
	assert.equal(await selectIcon(fixture.id + '-copy-b.txt', true), true);
	assert.deepEqual((await selected()).sort(), [fixture.id + '-copy-a.txt', fixture.id + '-copy-b.txt'].sort());
	await gesture(fixture.id + '-copy-a.txt', folder, true);
	await until(
		'(async()=>{const k=await(await import("/src/dom/kernel.ts")).getKernel();return ' +
			'await k.fs.exists(' +
			JSON.stringify(fixture.base + '/destination/' + fixture.id + '-copy-a.txt') +
			') && await k.fs.exists(' +
			JSON.stringify(fixture.base + '/destination/' + fixture.id + '-copy-b.txt') +
			');})()',
		Boolean,
		'Ctrl-pointer group copy into File Manager folder'
	);
	assert.equal(await read(fixture.base + '/destination/' + fixture.id + '-copy-a.txt'), 'copy alpha');
	assert.equal(await read(fixture.base + '/destination/' + fixture.id + '-copy-b.txt'), 'copy beta');
	assert.equal(await read(fixture.desktop + fixture.id + '-copy-a.txt'), 'copy alpha');
	assert.equal(await read(fixture.desktop + fixture.id + '-copy-b.txt'), 'copy beta');
	console.log('PASS real Ctrl-pointer group drag copies both selected desktop files without moving sources');

	await gesture(fixture.id + '-copy-a.txt', folder, true);
	await until('window.__desktopTransferAlerts.length', (count) => count > 0, 'collision refused');
	assert.match((await evaluate('window.__desktopTransferAlerts'))[0], /EEXIST/);
	assert.equal(await read(fixture.base + '/destination/' + fixture.id + '-copy-a.txt'), 'copy alpha');
	assert.equal(await exists(fixture.desktop + fixture.id + '-copy-b.txt'), true);
	const beforeInvalidDrop = await evaluate('localStorage.getItem("vibeos.desktop.icon-positions.v1")');
	const plainFile = '.vo-files-row[data-path=' + JSON.stringify(fixture.base + '/not-a-folder.txt') + ']';
	await gesture(fixture.id + '-copy-a.txt', plainFile);
	assert.equal(await read(fixture.base + '/not-a-folder.txt'), 'a real file, not a drop target');
	assert.equal(await read(fixture.desktop + fixture.id + '-copy-a.txt'), 'copy alpha');
	assert.equal(await evaluate('localStorage.getItem("vibeos.desktop.icon-positions.v1")'), beforeInvalidDrop);
	console.log('PASS regular-file drop does not move files or reposition desktop icons');
	assert.deepEqual(exceptions, []);
	console.log('PASS real pointer-drop collision rejects overwrite and preserves both source files');
	console.log('Desktop-to-File Manager transfer smoke passed');
} finally {
	if (socket?.readyState === WebSocket.OPEN) {
		try {
			if (fixture) {
				await evaluate(
					'window.__desktopTransfer?.destroy();window.alert=window.__desktopTransferOriginalAlert;' +
						'document.querySelector("#desktop-transfer-test")?.remove();true'
				);
				await evaluate(
					'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
						'await fs.rm(' +
						JSON.stringify(fixture.base) +
						',{recursive:true,force:true});' +
						'for(const suffix of ["-move.txt","-copy-a.txt","-copy-b.txt"])' +
						'await fs.rm(' +
						JSON.stringify(fixture.desktop + fixture.id) +
						'+suffix,{force:true});return true;})()'
				);
				console.log('RESTORED disposable desktop transfer fixtures');
			}
		} catch (error) {
			console.error('Desktop transfer fixture cleanup failed: ' + error);
			process.exitCode = 1;
		}
	}
	if (socket) socket.close();
	if (page) await fetch(endpoint + '/json/close/' + page.id).catch(() => {});
}

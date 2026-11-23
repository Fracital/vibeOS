// Tests authenticated in-desktop HTML drag transfers against real guest OPFS.
import assert from 'node:assert/strict';
import WebSocket from 'ws';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const endpoint = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pending = new Map();
let socket;
let page;
let serial = 0;
let fixture;
const errors = [];
let interceptedDrag;

const send = (method, params = {}) =>
	new Promise((resolve, reject) => {
		const id = ++serial;
		const timeout = setTimeout(() => {
			pending.delete(id);
			reject(Error('CDP timeout: ' + method));
		}, 30000);
		pending.set(id, {
			resolve(value) {
				clearTimeout(timeout);
				resolve(value);
			},
			reject(error) {
				clearTimeout(timeout);
				reject(error);
			},
		});
		socket.send(JSON.stringify({ id, method, params }));
	});

const evaluate = async (expression) => {
	const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
	if (result.exceptionDetails) {
		const error = result.exceptionDetails.exception;
		throw Error(error?.description ?? result.exceptionDetails.text);
	}
	return result.result.value;
};

const waitFor = async (expression, predicate, description) => {
	let last;
	for (let attempt = 0; attempt < 120; attempt++) {
		last = await evaluate(expression);
		if (predicate(last)) return last;
		await delay(80);
	}
	throw Error('Timed out waiting for ' + description + ': ' + JSON.stringify(last));
};

const rows = () => evaluate('[...document.querySelectorAll(".vo-files-row-name span")].map(el => el.textContent)');
const rowEvent = (name, type, modifiers = {}) =>
	evaluate(
		'(()=>{const row=[...document.querySelectorAll(".vo-files-row")].find(el=>' +
			'el.querySelector(".vo-files-row-name span")?.textContent===' +
			JSON.stringify(name) +
			');' +
			'if(!row)return false;row.dispatchEvent(new MouseEvent(' +
			JSON.stringify(type) +
			',{bubbles:true,cancelable:true,ctrlKey:' +
			!!modifiers.ctrl +
			'}));return true;})()'
	);
const navigation = async (path, item) => {
	await evaluate(
		'(()=>{const input=document.querySelector(".vo-files-address");input.value=' +
			JSON.stringify(path) +
			';input.dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,cancelable:true,key:"Enter"}));})()'
	);
	await waitFor(
		'document.querySelector(".vo-files-status")?.textContent',
		(value) => value?.endsWith(' items in ' + path),
		'navigated listing ' + path
	);
	if (item)
		await waitFor(
			'[...document.querySelectorAll(".vo-files-row-name span")].map(el=>el.textContent)',
			(names) => names.includes(item),
			'visible ' + item
		);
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
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");return fs.readFile(' +
			JSON.stringify(path) +
			',"utf8");})()'
	);

const drag = async (name, targetSelector, copy = false) => {
	const result = await evaluate(
		'(()=>{const row=[...document.querySelectorAll(".vo-files-row")].find(el=>' +
			'el.querySelector(".vo-files-row-name span")?.textContent===' +
			JSON.stringify(name) +
			');' +
			'const target=document.querySelector(' +
			JSON.stringify(targetSelector) +
			');' +
			'if(!row||!target)return {source:!!row,target:!!target};' +
			'const dataTransfer=new DataTransfer();' +
			'const start=new DragEvent("dragstart",{bubbles:true,cancelable:true,dataTransfer});' +
			'row.dispatchEvent(start);' +
			'const over=new DragEvent("dragover",{bubbles:true,cancelable:true,dataTransfer,ctrlKey:' +
			copy +
			'});' +
			'const overAllowed=!target.dispatchEvent(over);' +
			'const drop=new DragEvent("drop",{bubbles:true,cancelable:true,dataTransfer,ctrlKey:' +
			copy +
			'});' +
			'const dropAccepted=!target.dispatchEvent(drop);' +
			'row.dispatchEvent(new DragEvent("dragend",{bubbles:true,dataTransfer}));' +
			'return {source:true,target:true,overAllowed,dropAccepted,types:[...dataTransfer.types]};})()'
	);
	assert.equal(result.source, true, 'Cannot locate drag source ' + name);
	assert.equal(result.target, true, 'Cannot locate drop destination ' + targetSelector);
	assert.equal(result.overAllowed, true, 'Drop target did not accept internal drag');
	assert.equal(result.dropAccepted, true, 'Drop was not handled');
	assert.ok(result.types.includes('application/x-vibeos-guest-transfer'));
};

const pointerDrag = async (sourceSelector, targetSelector) => {
	const points = await evaluate(
		'(()=>{const center=s=>{const el=document.querySelector(s);if(!el)return null;const r=el.getBoundingClientRect();const x=r.x+r.width/2;const y=r.y+r.height/2;return {x,y,visible:r.width>0&&r.height>0&&document.elementFromPoint(x,y)===el||!!document.elementFromPoint(x,y)?.closest(s)}};return {source:center(' +
			JSON.stringify(sourceSelector) +
			'),target:center(' +
			JSON.stringify(targetSelector) +
			')}})()'
	);
	assert.ok(points.source && points.target, 'Native drag source and target must exist');
	assert.ok(
		points.source.visible && points.target.visible,
		'Native drag source and target must both be visible and unobstructed: ' + JSON.stringify(points)
	);
	interceptedDrag = undefined;
	await send('Input.setInterceptDrags', { enabled: true });
	try {
		await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...points.source });
		await send('Input.dispatchMouseEvent', {
			type: 'mousePressed',
			...points.source,
			button: 'left',
			clickCount: 1,
		});
		for (let step = 1; step <= 12; step++) {
			const fraction = step / 12;
			await send('Input.dispatchMouseEvent', {
				type: 'mouseMoved',
				x: points.source.x + (points.target.x - points.source.x) * fraction,
				y: points.source.y + (points.target.y - points.source.y) * fraction,
				button: 'left',
				buttons: 1,
			});
		}
		assert.ok(interceptedDrag?.data, 'Chrome did not intercept an actual pointer initiated HTML drag');
		await send('Input.dispatchDragEvent', { type: 'dragEnter', ...points.target, data: interceptedDrag.data });
		await send('Input.dispatchDragEvent', { type: 'dragOver', ...points.target, data: interceptedDrag.data });
		await send('Input.dispatchDragEvent', { type: 'drop', ...points.target, data: interceptedDrag.data });
		await send('Input.dispatchMouseEvent', {
			type: 'mouseReleased',
			...points.target,
			button: 'left',
			clickCount: 1,
		});
	} finally {
		await send('Input.setInterceptDrags', { enabled: false });
	}
};

try {
	const response = await fetch(endpoint + '/json/new?about:blank', { method: 'PUT' });
	assert.equal(response.ok, true, 'Chrome remote debugging unavailable');
	page = await response.json();
	socket = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, { once: true });
		socket.addEventListener('error', reject, { once: true });
	});
	socket.addEventListener('message', ({ data }) => {
		const message = JSON.parse(data);
		if (message.method === 'Input.dragIntercepted') interceptedDrag = message.params;
		if (message.method === 'Runtime.exceptionThrown')
			errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
		const operation = pending.get(message.id);
		if (!operation) return;
		pending.delete(message.id);
		message.error ? operation.reject(Error(JSON.stringify(message.error))) : operation.resolve(message.result);
	});
	await send('Runtime.enable');
	await send('Page.enable');
	await send('Page.navigate', { url: origin });
	await waitFor(
		'document.querySelector("#vibeos-root")?.dataset.booted',
		(value) => value === 'true',
		'desktop boot'
	);
	fixture = await evaluate(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
			'const id="vibeos-drag-"+crypto.randomUUID().replaceAll("-","");' +
			'const base="/home/user/workspace/"+id;' +
			'const desktop="/home/user/Desktop/"+id+"-target";' +
			'await fs.mkdir(base+"/source/inner",{recursive:true});' +
			'await fs.mkdir(base+"/destination",{recursive:true});' +
			'await fs.mkdir(desktop,{recursive:true});' +
			'await fs.writeFile(base+"/source/a.txt","first file");' +
			'await fs.writeFile(base+"/source/b.txt","second file");' +
			'await fs.writeFile(base+"/source/inner/"+id+"-marker.txt","inner file");' +
			'await fs.writeFile(base+"/source/inner/"+id+"-places.txt","places target file");' +
			'const host=document.createElement("div");host.id="vibeos-drag-test-host";' +
			'host.style.cssText="position:absolute;inset:0;pointer-events:none;z-index:3";' +
			'document.querySelector("#vibeos-root").append(host);' +
			'const icons=await import("/src/dom/desktopIcons.ts");' +
			'window.__dragIcons=icons.mountDesktopIcons({host,openFileManager:()=>{}});' +
			'await window.__dragIcons.refresh();' +
			'window.__dragAlerts=[];window.alert=text=>window.__dragAlerts.push(String(text));' +
			'return {id,base,desktop};})()'
	);
	await evaluate('document.querySelector(".vo-applications")?.click()');
	assert.ok(
		await evaluate(
			'(()=>{const row=[...document.querySelectorAll(".vo-menu-item")].find(el=>' +
				'el.getAttribute("aria-haspopup")==="menu"&&el.textContent?.startsWith("System"));row?.click();return !!row;})()'
		)
	);
	assert.ok(
		await evaluate(
			'(()=>{const row=[...document.querySelectorAll(".vo-menu-item")].find(el=>' +
				'el.textContent?.trim()==="File Manager");return !!row;})()'
		)
	);
	await evaluate(
		'([...document.querySelectorAll(".vo-menu-item")].find(el=>el.textContent?.trim()==="File Manager"))?.click()'
	);
	await waitFor('!!document.querySelector(".vo-files")', Boolean, 'File Manager');
	await navigation(fixture.base + '/source', 'inner');
	assert.ok(await rowEvent('a.txt', 'click'));
	assert.ok(await rowEvent('b.txt', 'click', { ctrl: true }));
	await drag('a.txt', '.vo-files-row[data-path="' + fixture.base + '/source/inner"]');
	await waitFor(
		'document.querySelector(".vo-files-status")?.textContent',
		(text) => text?.includes('Moved 2 guest item(s)'),
		'batch move into folder'
	);
	assert.equal(await exists(fixture.base + '/source/a.txt'), false);
	assert.equal(await exists(fixture.base + '/source/b.txt'), false);
	assert.equal(await read(fixture.base + '/source/inner/a.txt'), 'first file');
	assert.equal(await read(fixture.base + '/source/inner/b.txt'), 'second file');
	console.log('PASS selected File Manager rows move together into a real guest folder');

	await navigation(fixture.base + '/source/inner', 'a.txt');
	assert.ok(await rowEvent('a.txt', 'click'));
	assert.ok(await rowEvent('b.txt', 'click', { ctrl: true }));
	const selector = '#vibeos-drag-test-host .vo-desktop-icon[title="' + fixture.id + '-target"]';
	await drag('a.txt', selector, true);
	await waitFor(
		'(async()=>{const k=await(await import("/src/dom/kernel.ts")).getKernel();' +
			'return await k.fs.exists(' +
			JSON.stringify(fixture.desktop + '/a.txt') +
			') && ' +
			'await k.fs.exists(' +
			JSON.stringify(fixture.desktop + '/b.txt') +
			');})()',
		Boolean,
		'two copied desktop guest files'
	);
	assert.equal(await read(fixture.desktop + '/a.txt'), 'first file');
	assert.equal(await read(fixture.desktop + '/b.txt'), 'second file');
	assert.equal(await read(fixture.base + '/source/inner/a.txt'), 'first file');
	console.log('PASS Ctrl-drag copies selected files into an actual desktop folder icon');

	const marker = fixture.id + '-marker.txt';
	assert.ok(await rowEvent(marker, 'click'));
	await drag(marker, '#vibeos-drag-test-host');
	await waitFor(
		'(async()=>{const k=await(await import("/src/dom/kernel.ts")).getKernel();return k.fs.exists(' +
			JSON.stringify('/home/user/Desktop/' + marker) +
			');})()',
		Boolean,
		'dropped file appears on the guest desktop'
	);
	assert.equal(await read('/home/user/Desktop/' + marker), 'inner file');
	assert.equal(await exists(fixture.base + '/source/inner/' + marker), false);
	console.log('PASS dropping onto the desktop surface moves real files into Desktop');

	const placesName = fixture.id + '-places.txt';
	const trashRejected = await evaluate(
		'(()=>{const row=[...document.querySelectorAll(".vo-files-row")].find(el=>' +
			'el.querySelector(".vo-files-row-name span")?.textContent===' +
			JSON.stringify(placesName) +
			');const trash=document.querySelector(' +
			JSON.stringify('.vo-files-place[data-path="/home/user/.local/share/Trash/files"]') +
			');' +
			'if(!row||!trash)return null;const transfer=new DataTransfer();' +
			'row.dispatchEvent(new DragEvent("dragstart",{bubbles:true,cancelable:true,dataTransfer:transfer}));' +
			'const event=new DragEvent("dragover",{bubbles:true,cancelable:true,dataTransfer:transfer});' +
			'const accepted=!trash.dispatchEvent(event);' +
			'row.dispatchEvent(new DragEvent("dragend",{bubbles:true,dataTransfer:transfer}));return accepted;})()'
	);
	assert.equal(trashRejected, false, 'Direct guest file drop into Trash must be refused');
	assert.equal(await read(fixture.base + '/source/inner/' + placesName), 'places target file');
	await drag(placesName, '.vo-files-place[data-path="/home/user/workspace"]');
	await waitFor(
		'(async()=>{const k=await(await import("/src/dom/kernel.ts")).getKernel();return k.fs.exists(' +
			JSON.stringify('/home/user/workspace/' + placesName) +
			');})()',
		Boolean,
		'drag onto Workspace Places shortcut'
	);
	assert.equal(await read('/home/user/workspace/' + placesName), 'places target file');
	assert.equal(await exists(fixture.base + '/source/inner/' + placesName), false);
	console.log('PASS Places drop targets move guest files and direct Trash drops are refused');

	const unauthenticated = await evaluate(
		'(async()=>{const drag=await import("/src/dom/guestDrag.ts");' +
			'const transfer=new DataTransfer();transfer.setData("application/x-vibeos-guest-transfer","forged-token");' +
			'const event=new DragEvent("drop",{bubbles:true,cancelable:true,dataTransfer:transfer});' +
			'try{await drag.dropGuestFiles(event,' +
			JSON.stringify(fixture.desktop) +
			');return "accepted";}catch(error){return String(error.message);}})()'
	);
	assert.match(unauthenticated, /not started by the vibeOS file manager/);
	console.log('PASS forged drag tokens cannot initiate guest filesystem transfers');

	await drag('a.txt', selector, true);
	await waitFor('window.__dragAlerts', (value) => value.length >= 1, 'collision warning');
	assert.match((await evaluate('window.__dragAlerts'))[0], /EEXIST/);
	assert.equal(await read(fixture.desktop + '/a.txt'), 'first file');
	console.log('PASS drag collision fails without overwriting destination files');

	await evaluate(
		'([...document.querySelectorAll(".vo-files-menubar-button")].find(el=>el.textContent?.trim()==="File"))?.click()'
	);
	assert.ok(
		await evaluate(
			'(()=>{const item=[...document.querySelectorAll(".vo-files-menu-item")].find(el=>el.textContent?.trim()==="New Window");item?.click();return !!item;})()'
		),
		'File Manager New Window action missing'
	);
	await waitFor('document.querySelectorAll(".vo-files").length', (count) => count === 2, 'second File Manager');
	await evaluate(
		'(()=>{const input=document.querySelectorAll(".vo-files-address")[1];input.value=' +
			JSON.stringify(fixture.base + '/destination') +
			';input.dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,cancelable:true,key:"Enter"}));})()'
	);
	await waitFor(
		'document.querySelectorAll(".vo-files-status")[1]?.textContent',
		(value) => value?.endsWith(' items in ' + fixture.base + '/destination'),
		'second File Manager navigates to destination'
	);
	await evaluate('document.querySelectorAll(".vo-files-list")[1].dataset.dragTestDestination="true"');
	assert.ok(await rowEvent('a.txt', 'click'));
	assert.ok(await rowEvent('b.txt', 'click', { ctrl: true }));
	await drag('a.txt', '[data-drag-test-destination="true"]', true);
	await waitFor(
		'(async()=>{const k=await(await import("/src/dom/kernel.ts")).getKernel();return ' +
			'await k.fs.exists(' +
			JSON.stringify(fixture.base + '/destination/a.txt') +
			') && await k.fs.exists(' +
			JSON.stringify(fixture.base + '/destination/b.txt') +
			');})()',
		Boolean,
		'cross-window guest file transfer'
	);
	assert.equal(await read(fixture.base + '/destination/a.txt'), 'first file');
	assert.equal(await read(fixture.base + '/source/inner/b.txt'), 'second file');
	console.log('PASS drag selected guest files across two real File Manager windows');

	await evaluate(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");await fs.mkdir(' +
			JSON.stringify(fixture.base + '/destination/pointer-target') +
			');await fs.writeFile(' +
			JSON.stringify(fixture.base + '/destination/pointer-source.txt') +
			',"pointer payload");})()'
	);
	await evaluate('document.querySelectorAll(".vo-files-tool")[9].click()');
	await waitFor(
		'[...document.querySelectorAll(".vo-files")[1].querySelectorAll(".vo-files-row-name span")].map(el=>el.textContent)',
		(names) => names.includes('pointer-source.txt') && names.includes('pointer-target'),
		'native pointer drag fixtures'
	);
	await pointerDrag(
		'.vo-files-row[data-path="' + fixture.base + '/destination/pointer-source.txt"]',
		'.vo-files-row[data-path="' + fixture.base + '/destination/pointer-target"]'
	);
	await waitFor(
		'(async()=>{const k=await(await import("/src/dom/kernel.ts")).getKernel();return k.fs.exists(' +
			JSON.stringify(fixture.base + '/destination/pointer-target/pointer-source.txt') +
			')})()',
		Boolean,
		'native pointer file transfer'
	);
	assert.equal(await exists(fixture.base + '/destination/pointer-source.txt'), false);
	console.log('PASS real Chrome pointer drag transfers guest file into folder');

	await evaluate(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");await fs.writeFile(' +
			JSON.stringify(fixture.base + '/source/inner/cross-window-pointer.txt') +
			',"cross-window pointer payload");})()'
	);
	await waitFor(
		'[...document.querySelectorAll(".vo-files")[0].querySelectorAll(".vo-files-row-name span")].map(el=>el.textContent)',
		(names) => names.includes('cross-window-pointer.txt'),
		'cross-window source row'
	);
	await send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 850, deviceScaleFactor: 1, mobile: false });
	await evaluate(
		'(()=>{const windows=[...document.querySelectorAll(".vo-window:has(.vo-files)")];' +
			'for(const [i,win] of windows.entries()){win.style.width="590px";win.style.height="520px";' +
			'win.style.left=(i===0?"16px":"628px");win.style.top="72px";}return true;})()'
	);
	await pointerDrag(
		'.vo-files-row[data-path="' + fixture.base + '/source/inner/cross-window-pointer.txt"]',
		'[data-drag-test-destination="true"]'
	);
	await waitFor(
		'(async()=>{const k=await(await import("/src/dom/kernel.ts")).getKernel();return k.fs.exists(' +
			JSON.stringify(fixture.base + '/destination/cross-window-pointer.txt') +
			')})()',
		Boolean,
		'native cross-window pointer transfer'
	);
	assert.equal(await read(fixture.base + '/destination/cross-window-pointer.txt'), 'cross-window pointer payload');
	assert.equal(await exists(fixture.base + '/source/inner/cross-window-pointer.txt'), false);
	console.log('PASS real Chrome pointer drag moves a guest file between two File Manager windows');

	const rejected = await evaluate(
		'(async()=>{const transfer=await import("/src/dom/guestClipboard.ts");' +
			'try{await transfer.guestTransferPaths([' +
			JSON.stringify(fixture.base + '/source/inner') +
			'],' +
			JSON.stringify(fixture.base + '/source/inner') +
			',true);return "unexpected success";}' +
			'catch(error){return String(error.message);}})()'
	);
	assert.match(rejected, /paste a file over itself|folder into itself/);
	assert.deepEqual(errors, []);
	console.log('PASS nested directory-cycle transfer is rejected without touching guest files');
	console.log('Guest drag and drop smoke passed');
} finally {
	if (socket?.readyState === WebSocket.OPEN) {
		try {
			await send('Emulation.clearDeviceMetricsOverride');
		} catch (error) {
			console.error('Guest drag viewport reset failed:', String(error));
		}
	}
	if (socket?.readyState === WebSocket.OPEN) {
		try {
			if (fixture) {
				await evaluate(
					'window.__dragIcons?.destroy();document.querySelector("#vibeos-drag-test-host")?.remove();true'
				);
				await evaluate(
					'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
						'await fs.rm(' +
						JSON.stringify(fixture.base) +
						',{recursive:true,force:true});' +
						'await fs.rm(' +
						JSON.stringify(fixture.desktop) +
						',{recursive:true,force:true});' +
						'await fs.rm(' +
						JSON.stringify('/home/user/Desktop/' + fixture.id + '-marker.txt') +
						',{force:true});' +
						'await fs.rm(' +
						JSON.stringify('/home/user/workspace/' + fixture.id + '-places.txt') +
						',{force:true});return true;})()'
				);
				console.log('RESTORED guest drag test fixtures');
			}
		} catch (error) {
			console.error('Guest drag fixture cleanup failed:', String(error));
		}
	}
	if (socket) socket.close();
	if (page) await fetch(endpoint + '/json/close/' + page.id).catch(() => {});
}

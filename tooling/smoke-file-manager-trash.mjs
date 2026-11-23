// Chromium smoke for Thunar's Empty Trash (thunar-job-operation.c, freedesktop Trash
// specification) in the vibeOS File Manager: the Trash blank-space and File menu
// entries, the confirmation, removal of Trash/files and Trash/info including orphan
// .trashinfo records, clipboard invalidation, the already empty case and a second
// window following the change. Empty Trash deletes everything in the guest Trash, so
// the test refuses to run (and says so) when the Trash holds items it did not create.
// All other files live in a unique guest folder that is removed afterwards.
import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const endpoint = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
const trashFiles = '/home/user/.local/share/Trash/files';
const trashInfo = '/home/user/.local/share/Trash/info';
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
let tab;
let socket;
let serial = 0;
let fixture = null;
let acceptDialogs = false;
const dialogs = [];
const tasks = new Map();
const runtimeErrors = [];
const send = (method, params = {}) => new Promise((resolve, reject) => {
	const id = ++serial;
	const timeout = setTimeout(() => {
		tasks.delete(id);
		reject(Error('CDP timeout ' + method));
	}, 30000);
	tasks.set(id, {
		resolve(value) {clearTimeout(timeout);resolve(value);},
		reject(error) {clearTimeout(timeout);reject(error);},
	});
	socket.send(JSON.stringify({id, method, params}));
});
const evaluate = async expression => {
	const response = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
	if(response.exceptionDetails)throw Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
	return response.result.value;
};
const eventually = async (expression, test, label, timeout = 12000) => {
	let current;
	for(const deadline = Date.now() + timeout; Date.now() < deadline;){
		current = await evaluate(expression);
		if(test(current))return current;
		await pause(80);
	}
	throw Error(label + ' timed out: ' + JSON.stringify(current));
};
const guest = body => evaluate('(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
	'const trash=await import("/src/dom/trash.ts");const k=await(await import("/src/dom/kernel.ts")).getKernel();' + body + '})()');
const listing = (dir) => guest(`return (await k.fs.exists(${JSON.stringify(dir)})) ? (await fs.readdir(${JSON.stringify(dir)})).sort() : [];`);
const fileManager = index => `document.querySelectorAll(".vo-files")[${index}]`;
// a refresh replaces the status line quickly, so record every text it shows.
const recordStatus = index => evaluate(`(()=>{const s=${fileManager(index)}.querySelector(".vo-files-status");window.__trashStatus=[];` +
	'window.__trashStatusObserver?.disconnect();window.__trashStatusObserver=new MutationObserver(()=>window.__trashStatus.push(s.textContent));' +
	'window.__trashStatusObserver.observe(s,{childList:true,characterData:true,subtree:true});})()');
const statusSeen = pattern => eventually('window.__trashStatus', value => value.some(text => pattern.test(text)), 'status ' + pattern);
const navigate = async (index, path) => {
	await evaluate(`(()=>{const input=${fileManager(index)}.querySelector(".vo-files-address");input.value=${JSON.stringify(path)};` +
		'input.dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,cancelable:true,key:"Enter"}));})()');
	await eventually(`${fileManager(index)}.querySelector(".vo-files-address").value`, value => value === path, 'navigate to ' + path);
};
const menuItem = label => evaluate('(()=>{const item=[...document.querySelectorAll(".vo-files-menu-item")]' +
	`.find(e=>e.textContent?.trim()===${JSON.stringify(label)});if(!item||item.disabled)return false;item.click();return true;})()`);
const blankMenu = index => evaluate(`(()=>{const list=${fileManager(index)}.querySelector(".vo-files-list");const r=list.getBoundingClientRect();` +
	'list.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:r.left+20,clientY:r.bottom-12}));' +
	'return [...document.querySelectorAll(".vo-files-menu-item")].map(e=>e.textContent.trim());})()');
const openFileManager = async () => {
	const before = await evaluate('document.querySelectorAll(".vo-files").length');
	await evaluate('document.querySelector(".vo-applications").click()');
	await evaluate('[...document.querySelectorAll(".vo-menu-item")].find(e=>e.getAttribute("aria-haspopup")==="menu"&&e.textContent?.startsWith("System")).click()');
	await evaluate('[...document.querySelectorAll(".vo-menu-item")].find(e=>e.textContent?.trim()==="File Manager").click()');
	await eventually('document.querySelectorAll(".vo-files").length', value => value === before + 1, 'File Manager window');
	return before;
};
try{
	const response = await fetch(endpoint + '/json/new?about:blank', {method: 'PUT'});
	assert.equal(response.ok, true, 'Chromium unavailable');
	tab = await response.json();
	socket = new WebSocket(tab.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, {once: true});
		socket.addEventListener('error', reject, {once: true});
	});
	socket.addEventListener('message', ({data}) => {
		const message = JSON.parse(data);
		if(message.method === 'Runtime.exceptionThrown')
			runtimeErrors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
		if(message.method === 'Page.javascriptDialogOpening'){
			dialogs.push(message.params.message);
			send('Page.handleJavaScriptDialog', {accept: acceptDialogs}).catch(() => {});
		}
		if(!message.id)return;
		const request = tasks.get(message.id);
		if(!request)return;
		tasks.delete(message.id);
		if(message.error)request.reject(Error(JSON.stringify(message.error)));
		else request.resolve(message.result);
	});
	await send('Runtime.enable');
	await send('Page.enable');
	await send('Page.navigate', {url: origin});
	await eventually('document.querySelector("#vibeos-root")?.dataset.booted', value => value === 'true', 'boot');
	await evaluate('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');

	const foreign = await listing(trashFiles);
	if(foreign.length){
		console.log(`SKIP Empty Trash: the guest Trash already holds ${foreign.length} item(s) this test does not own; ` +
			'run it in a profile with an empty Trash');
		process.exitCode = 0;
	}else{
		fixture = await guest('const dir="/home/user/workspace/vibeos-empty-trash-"+crypto.randomUUID().slice(0,12);' +
			'await fs.mkdir(dir+"/folder",{recursive:true});await fs.writeFile(dir+"/alpha.txt","alpha");' +
			'await fs.writeFile(dir+"/beta.txt","beta");await fs.writeFile(dir+"/folder/gamma.txt","gamma");return dir;');
		const first = await openFileManager();
		await navigate(first, fixture);
		await eventually(`${fileManager(first)}.querySelectorAll(".vo-files-row").length`, value => value === 3, 'fixture listing');
		await evaluate(`${fileManager(first)}.dispatchEvent(new KeyboardEvent("keydown",{key:"a",ctrlKey:true,bubbles:true,cancelable:true}))`);
		await evaluate(`${fileManager(first)}.dispatchEvent(new KeyboardEvent("keydown",{key:"Delete",bubbles:true,cancelable:true}))`);
		await eventually(`${fileManager(first)}.querySelectorAll(".vo-files-row").length`, value => value === 0, 'Delete moves the selection to Trash');
		const stored = await listing(trashFiles);
		assert.equal(stored.length, 3, 'three Trash entries');
		assert.equal((await listing(trashInfo)).filter(name => !name.startsWith('orphan-vibeos-smoke')).length, 3, 'three .trashinfo records');
		await guest(`await fs.writeFile(${JSON.stringify(trashInfo + '/orphan-vibeos-smoke.trashinfo')},"[Trash Info]\\nPath=/home/user/orphan\\nDeletionDate=2026-01-01T00:00:00\\n");`);
		await guest(`(await import("/src/dom/guestClipboard.ts")).guestClipboardSet({path:${JSON.stringify(trashFiles + '/' + stored[0])},cut:false});`);

		const second = await openFileManager();
		await navigate(second, trashFiles);
		await eventually(`${fileManager(second)}.querySelectorAll(".vo-files-row").length`, value => value === 3, 'second window lists Trash');
		await navigate(first, trashFiles);
		await eventually(`[...${fileManager(first)}.querySelectorAll(".vo-files-row-name span")].map(e=>e.textContent).sort().join()`, value => value === 'alpha.txt,beta.txt,folder', 'Trash shows the original names');
		const entries = await blankMenu(first);
		assert.ok(entries.includes('Empty Trash...'), 'Trash blank-space menu offers Empty Trash: ' + JSON.stringify(entries));
		assert.ok(!entries.includes('Create Folder...') && !entries.includes('Paste'), 'Trash blank-space menu has no create or paste');
		acceptDialogs = false;
		assert.equal(await menuItem('Empty Trash...'), true);
		await pause(300);
		assert.equal(dialogs.length, 1, 'Empty Trash asks for confirmation');
		assert.match(dialogs[0], /Permanently delete all files in Trash/);
		assert.equal((await listing(trashFiles)).length, 3, 'declining keeps every Trash entry');
		console.log('PASS Empty Trash in the Trash blank-space menu asks first and declining keeps the Trash');

		acceptDialogs = true;
		await recordStatus(first);
		await blankMenu(first);
		assert.equal(await menuItem('Empty Trash...'), true);
		await eventually(`${fileManager(first)}.querySelectorAll(".vo-files-row").length`, value => value === 0, 'Trash view emptied');
		assert.deepEqual(await listing(trashFiles), [], 'Trash/files is empty');
		assert.deepEqual(await listing(trashInfo), [], 'Trash/info is empty, orphan record included');
		await statusSeen(/^Permanently deleted 3 Trash items$/);
		assert.equal(await guest('return (await import("/src/dom/guestClipboard.ts")).guestClipboardGet();'), null, 'a clipboard entry inside Trash is cleared');
		await eventually(`${fileManager(second)}.querySelectorAll(".vo-files-row").length`, value => value === 0, 'the second window follows');
		assert.deepEqual(await guest(`return [await k.fs.exists(${JSON.stringify(fixture)}+"/alpha.txt"),await k.fs.exists(${JSON.stringify(fixture)}+"/folder")];`),
			[false, false], 'emptied items are not restored');
		console.log('PASS confirmed Empty Trash removes files, folders and every .trashinfo record, clears the clipboard and updates both windows');

		const asked = dialogs.length;
		await recordStatus(first);
		await blankMenu(first);
		assert.equal(await menuItem('Empty Trash...'), true);
		await statusSeen(/^Trash is already empty$/);
		assert.equal(dialogs.length, asked, 'an empty Trash is not confirmed again');

		await guest(`await fs.writeFile(${JSON.stringify(fixture)}+"/delta.txt","delta");await trash.moveToTrash(${JSON.stringify(fixture)}+"/delta.txt");`);
		await navigate(first, fixture);
		await recordStatus(first);
		await evaluate(`${fileManager(first)}.querySelector(".vo-files-menubar-button").click()`);
		assert.equal(await menuItem('Empty Trash...'), true, 'File menu offers Empty Trash outside the Trash');
		await statusSeen(/^Permanently deleted 1 Trash item$/);
		assert.deepEqual(await listing(trashFiles), [], 'File menu Empty Trash empties the Trash');
		console.log('PASS already empty Trash and File > Empty Trash from another folder');
	}
	assert.deepEqual(runtimeErrors, [], 'Unhandled browser runtime errors');
	console.log('File Manager Empty Trash smoke passed');
}finally{
	if(socket && fixture)
		await guest(`await fs.rm(${JSON.stringify(fixture)},{recursive:true,force:true});` +
			`await fs.rm(${JSON.stringify(trashInfo + '/orphan-vibeos-smoke.trashinfo')},{force:true});` +
			'for(const name of await fs.readdir("' + trashFiles + '"))if(await trash.trashOriginalPath("' + trashFiles + '/"+name).then(p=>p?.startsWith(' + JSON.stringify(fixture) + ')))' +
			'await trash.permanentlyDeleteTrashed("' + trashFiles + '/"+name);').catch(error => console.error('CLEANUP failed', error.message));
	if(socket)socket.close();
	if(tab)await fetch(endpoint + '/json/close/' + tab.id).catch(() => {});
}

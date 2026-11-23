// Real Chromium integration test for the vibeOS Thunar-style file manager.
// All guest filesystem writes use a unique temporary directory and are cleaned.
import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const cdp = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let page;
let socket;
let nextId = 0;
const pending = new Map();
const errors = [];
const send = (method, params = {}) =>
	new Promise((resolve, reject) => {
		const id = ++nextId;
		const timeout = setTimeout(() => {
			pending.delete(id);
			reject(Error('CDP request timed out: ' + method));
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
	const data = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
	if (data.exceptionDetails) {
		const exception = data.exceptionDetails.exception;
		let properties = '';
		if (exception?.objectId) {
			try {
				const raw = await send('Runtime.getProperties', { objectId: exception.objectId, ownProperties: true });
				properties = JSON.stringify(
					raw.result.map((prop) => ({
						name: prop.name,
						value: prop.value?.value ?? prop.value?.description ?? prop.get?.description,
					}))
				);
			} catch {}
		}
		throw Error((exception?.description ?? data.exceptionDetails.text) + (properties ? ': ' + properties : ''));
	}
	return data.result.value;
};
const waitFor = async (expr, predicate, label, timeout = 12000) => {
	const deadline = Date.now() + timeout;
	let value;
	while (Date.now() < deadline) {
		value = await evaluate(expr);
		if (predicate(value)) return value;
		await pause(100);
	}
	throw Error('Timeout ' + label + ': ' + JSON.stringify(value));
};
const clickMenu = async (label) => {
	const exists = await evaluate(
		'(()=>{const item=[...document.querySelectorAll(".vo-files-menu-item")]' +
			'.find(item=>item.textContent?.trim()===' +
			JSON.stringify(label) +
			');item?.click();return !!item;})()'
	);
	assert.equal(exists, true, 'Missing File Manager action: ' + label);
};
const contextEntry = async (name) => {
	const found = await evaluate(
		'(()=>{const item=[...document.querySelectorAll(".vo-files-row")]' +
			'.find(item=>item.querySelector(".vo-files-row-name span")?.textContent===' +
			JSON.stringify(name) +
			');' +
			'item?.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:480,clientY:330}));' +
			'return !!item;})()'
	);
	assert.equal(found, true, 'Missing File Manager entry: ' + name);
};
const contextBlank = async () => {
	await evaluate(
		'document.querySelector(".vo-files-list")?.dispatchEvent(' +
			'new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:500,clientY:360}))'
	);
};
try {
	const created = await fetch(cdp + '/json/new?about:blank', { method: 'PUT' });
	assert.ok(created.ok, 'Chromium CDP connection unavailable');
	page = await created.json();
	socket = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, { once: true });
		socket.addEventListener('error', reject, { once: true });
	});
	socket.addEventListener('message', (event) => {
		const message = JSON.parse(event.data);
		if (message.method === 'Runtime.exceptionThrown')
			errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
		if (!message.id) return;
		const request = pending.get(message.id);
		if (!request) return;
		pending.delete(message.id);
		if (message.error) request.reject(Error(JSON.stringify(message.error)));
		else request.resolve(message.result);
	});
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Page.navigate', { url: origin });
	await waitFor('document.querySelector("#vibeos-root")?.dataset.booted', (v) => v === 'true', 'desktop startup');
	await evaluate('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	const temp = await evaluate(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
			'const dir="/home/user/workspace/vibeos-files-smoke-"+crypto.randomUUID().slice(0,12);' +
			'window.__fileSmokePath=dir;await fs.mkdir(dir,{recursive:true});' +
			'await fs.writeFile(dir+"/sample.txt","File Manager smoke contents");return dir;})()'
	);
	console.log('PASS isolated guest directory created');

	await evaluate('document.querySelector(".vo-applications").click()');
	assert.equal(
		await evaluate(
			'(()=>{const item=[...document.querySelectorAll(".vo-menu-item")]' +
				'.find(item=>item.getAttribute("aria-haspopup")==="menu" && item.textContent?.startsWith("System"));' +
				'item?.click();return !!item;})()'
		),
		true,
		'System menu missing'
	);
	assert.equal(
		await evaluate(
			'(()=>{const item=[...document.querySelectorAll(".vo-menu-item")]' +
				'.find(item=>item.textContent?.trim()==="File Manager");item?.click();return !!item;})()'
		),
		true,
		'File Manager launcher not present in System menu'
	);
	await waitFor('!!document.querySelector(".vo-files")', Boolean, 'File Manager window');
	console.log('PASS File Manager launched through Applications > System');
	await evaluate('document.querySelector(".vo-files-place[data-path=\\"/home/user/Desktop\\"]")?.click()');
	await waitFor(
		'document.querySelector(".vo-files-address")?.value',
		(path) => path === '/home/user/Desktop',
		'Desktop place navigation'
	);
	console.log('PASS File Manager Desktop place opens real persistent guest Desktop folder');

	await evaluate(
		'(()=>{const input=document.querySelector(".vo-files-address");' +
			'input.value=' +
			JSON.stringify(temp) +
			';' +
			'input.dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,cancelable:true,key:"Enter"}));})()'
	);
	await waitFor('document.querySelector(".vo-files-address")?.value', (value) => value === temp, 'folder navigation');
	await waitFor(
		'[...document.querySelectorAll(".vo-files-row-name span")].map(e=>e.textContent)',
		(names) => names.includes('sample.txt'),
		'guest file listing'
	);
	console.log('PASS navigate via location bar, read Dusk OPFS and render file icons');
	await evaluate(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
			'await fs.writeFile(window.__fileSmokePath+"/external-update.txt","External guest file change");})()'
	);
	await waitFor(
		'[...document.querySelectorAll(".vo-files-row-name span")].map(e=>e.textContent)',
		(names) => names.includes('external-update.txt'),
		'filesystem change notification'
	);
	await evaluate(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
			'await fs.rm(window.__fileSmokePath+"/external-update.txt");})()'
	);
	await waitFor(
		'[...document.querySelectorAll(".vo-files-row-name span")].map(e=>e.textContent)',
		(names) => !names.includes('external-update.txt'),
		'external guest file removal'
	);
	console.log('PASS File Manager tracks external guest file additions and removals');

	await contextEntry('sample.txt');
	const context = await evaluate(
		'[...document.querySelectorAll(".vo-files-menu-item")]' +
			'.map(item=>({label:item.textContent,disabled:item.disabled}))'
	);
	assert.ok(context.some((item) => item.label === 'Rename...'));
	assert.ok(context.some((item) => item.label === 'Copy'));
	assert.ok(context.some((item) => item.label === 'Delete Permanently'));
	assert.ok(context.some((item) => item.label === 'Properties...'));
	await clickMenu('Open');
	assert.match(
		await waitFor('document.querySelector(".vo-files-file-preview pre")?.textContent', Boolean, 'text preview'),
		/File Manager smoke contents/
	);
	await evaluate('document.querySelector(".vo-files-file-preview .vo-files-dialog-close")?.click()');
	console.log('PASS file context menu and functional text preview');

	await contextEntry('sample.txt');
	await clickMenu('Duplicate');
	await waitFor(
		'[...document.querySelectorAll(".vo-files-row-name span")].map(e=>e.textContent)',
		(names) => names.some((name) => name.startsWith('Copy of sample.txt')),
		'duplicate file'
	);
	console.log('PASS context menu Duplicate creates real OPFS file');

	const trashName = 'vibeos-trash-' + temp.slice(temp.lastIndexOf('/') + 1) + '.txt';
	await evaluate(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
			'await fs.writeFile(window.__fileSmokePath+"/"+' +
			JSON.stringify(trashName) +
			',"recoverable content");})()'
	);
	await waitFor(
		'[...document.querySelectorAll(".vo-files-row-name span")].map(e=>e.textContent)',
		(names) => names.includes(trashName),
		'new Trash test file'
	);
	await contextEntry(trashName);
	assert.equal(
		await evaluate(
			'(()=>{const item=[...document.querySelectorAll(".vo-files-menu-item")]' +
				'.find(node=>node.textContent?.trim()==="Move to Trash");return !!item && !item.disabled;})()'
		),
		true
	);
	await clickMenu('Move to Trash');
	await waitFor(
		'[...document.querySelectorAll(".vo-files-row-name span")].map(e=>e.textContent)',
		(names) => !names.includes(trashName),
		'file removed after move to Trash'
	);
	const stored = await evaluate(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
			'const trash=await import("/src/dom/trash.ts");' +
			'const found=[];for(const name of await fs.readdir(trash.trashFiles)){' +
			'const path=trash.trashFiles+"/"+name;const original=await trash.trashOriginalPath(path);' +
			'if(original===window.__fileSmokePath+"/"+' +
			JSON.stringify(trashName) +
			')found.push(path);' +
			'}return found;})()'
	);
	assert.equal(stored.length, 1, 'Moved file lacks persistent Trash metadata');
	await evaluate(
		'document.querySelector(".vo-files-place[data-path=\\\"/home/user/.local/share/Trash/files\\\"]")?.click()'
	);
	await waitFor(
		'document.querySelector(".vo-files-address")?.value',
		(path) => path === '/home/user/.local/share/Trash/files',
		'Trash place navigation'
	);
	await waitFor(
		'[...document.querySelectorAll(".vo-files-row-name span")].map(e=>e.textContent)',
		(names) => names.includes(trashName),
		'display original name in Trash'
	);
	await contextEntry(trashName);
	await clickMenu('Restore');
	await waitFor(
		'(async()=>{const k=await(await import("/src/dom/kernel.ts")).getKernel();' +
			'return k.fs.exists(window.__fileSmokePath+"/"+' +
			JSON.stringify(trashName) +
			');})()',
		Boolean,
		'Trash restore of original path'
	);
	assert.equal(
		await evaluate(
			'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
				'return fs.readFile(window.__fileSmokePath+"/"+' +
				JSON.stringify(trashName) +
				',"utf8");})()'
		),
		'recoverable content'
	);
	console.log('PASS Move to Trash and Restore round-trip through persistent OPFS metadata');
	await evaluate(
		'(()=>{const input=document.querySelector(".vo-files-address");' +
			'input.value=' +
			JSON.stringify(temp) +
			';' +
			'input.dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,cancelable:true,key:"Enter"}));})()'
	);
	await waitFor(
		'document.querySelector(".vo-files-address")?.value',
		(value) => value === temp,
		'return to fixture after restore'
	);
	await waitFor(
		'[...document.querySelectorAll(".vo-files-row-name span")].map(e=>e.textContent)',
		(names) => names.includes(trashName),
		'restored entry repopulates folder'
	);
	await evaluate(
		'(()=>{const row=[...document.querySelectorAll(".vo-files-row")]' +
			'.find(item=>item.querySelector(".vo-files-row-name span")?.textContent===' +
			JSON.stringify(trashName) +
			');' +
			'row.click();document.querySelector(".vo-files").dispatchEvent(' +
			'new KeyboardEvent("keydown",{bubbles:true,cancelable:true,key:"Delete"}));return true;})()'
	);
	const movedAgain = await waitFor(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
			'const trash=await import("/src/dom/trash.ts");' +
			'for(const name of await fs.readdir(trash.trashFiles)){' +
			'const path=trash.trashFiles+"/"+name;' +
			'if(await trash.trashOriginalPath(path)===window.__fileSmokePath+"/"+' +
			JSON.stringify(trashName) +
			')return path;' +
			'}return null;})()',
		Boolean,
		'Trash second move'
	);
	await evaluate(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
			'await fs.writeFile(window.__fileSmokePath+"/"+' +
			JSON.stringify(trashName) +
			',"new occupant");return true;})()'
	);
	const collision = await evaluate(
		'(async()=>{const trash=await import("/src/dom/trash.ts");' +
			'try{await trash.restoreFromTrash(' +
			JSON.stringify(movedAgain) +
			');return {restored:true};}' +
			'catch(error){return {error:String(error)};}})()'
	);
	assert.match(collision.error, /already exists/, 'Restoring should refuse to overwrite an existing file');
	assert.equal(
		await evaluate(
			'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
				'return fs.readFile(window.__fileSmokePath+"/"+' +
				JSON.stringify(trashName) +
				',"utf8");})()'
		),
		'new occupant'
	);
	assert.equal(
		await evaluate(
			'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
				'return fs.readFile(' +
				JSON.stringify(movedAgain) +
				',"utf8");})()'
		),
		'recoverable content'
	);
	await evaluate(
		'(async()=>{const trash=await import("/src/dom/trash.ts");' +
			'await trash.permanentlyDeleteTrashed(' +
			JSON.stringify(movedAgain) +
			');return true;})()'
	);
	assert.equal(
		await evaluate(
			'(async()=>{const k=await(await import("/src/dom/kernel.ts")).getKernel();' +
				'return k.fs.exists(' +
				JSON.stringify(movedAgain) +
				');})()'
		),
		false
	);
	console.log('PASS Trash can permanently delete test-owned items without affecting unrelated files');
	const longName = 'long-' + 'x'.repeat(235) + '.txt';
	const longTrash = await evaluate(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
			'const trash=await import("/src/dom/trash.ts");' +
			'const original=window.__fileSmokePath+"/"+' +
			JSON.stringify(longName) +
			';await fs.writeFile(original,"long filename recovery");' +
			'const stored=await trash.moveToTrash(original);' +
			'return {stored,infoName:stored.slice(stored.lastIndexOf("/")+1)+".trashinfo",' +
			'original:await trash.trashOriginalPath(stored)};})()'
	);
	assert.ok(longTrash.infoName.length <= 255, 'Trash info filename exceeds a filesystem component limit');
	assert.equal(longTrash.original, temp + '/' + longName, 'Long filename was lost in Trash');
	await evaluate(
		'(async()=>{const trash=await import("/src/dom/trash.ts");' +
			'await trash.restoreFromTrash(' +
			JSON.stringify(longTrash.stored) +
			');return true;})()'
	);
	assert.equal(
		await evaluate(
			'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
				'return fs.readFile(window.__fileSmokePath+"/"+' +
				JSON.stringify(longName) +
				',"utf8");})()'
		),
		'long filename recovery'
	);
	console.log('PASS maximal guest filenames fit Trash metadata limits and restore without data loss');
	const unicodeName = 'résumé-🐱-文件.txt';
	const unicodeResult = await evaluate(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
			'const trash=await import("/src/dom/trash.ts");' +
			'const original=window.__fileSmokePath+"/"+' +
			JSON.stringify(unicodeName) +
			';await fs.writeFile(original,"Unicode recovery ✓");' +
			'const stored=await trash.moveToTrash(original);' +
			'const metadataPath=await trash.trashOriginalPath(stored);' +
			'await trash.restoreFromTrash(stored);' +
			'return {original:metadataPath,content:await fs.readFile(original,"utf8")};})()'
	);
	assert.equal(unicodeResult.original, temp + '/' + unicodeName);
	assert.equal(unicodeResult.content, 'Unicode recovery ✓');
	console.log('PASS Unicode filenames survive Trash metadata encoding and restoration');

	await evaluate('window.prompt=()=> "subdir"');
	await contextBlank();
	await clickMenu('Create Folder...');
	await waitFor(
		'[...document.querySelectorAll(".vo-files-row-name span")].map(e=>e.textContent)',
		(names) => names.includes('subdir'),
		'create folder'
	);
	await contextEntry('sample.txt');
	await clickMenu('Copy');
	await evaluate(
		'(()=>{const entry=[...document.querySelectorAll(".vo-files-row")]' +
			'.find(node=>node.querySelector(".vo-files-row-name span")?.textContent==="subdir");' +
			'entry?.dispatchEvent(new MouseEvent("dblclick",{bubbles:true}));return !!entry;})()'
	);
	await waitFor(
		'document.querySelector(".vo-files-address")?.value',
		(value) => value === temp + '/subdir',
		'open subdirectory'
	);
	await contextBlank();
	await clickMenu('Paste');
	await waitFor(
		'[...document.querySelectorAll(".vo-files-row-name span")].map(e=>e.textContent)',
		(names) => names.includes('sample.txt'),
		'copy paste across directories'
	);
	assert.equal(
		await evaluate(
			'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
				'return fs.readFile(window.__fileSmokePath+"/subdir/sample.txt","utf8");})()'
		),
		'File Manager smoke contents'
	);
	console.log('PASS create directory, copy and paste real guest filesystem content');

	await contextEntry('sample.txt');
	await evaluate('window.prompt=()=> "renamed.txt"');
	await clickMenu('Rename...');
	await waitFor(
		'[...document.querySelectorAll(".vo-files-row-name span")].map(e=>e.textContent)',
		(names) => names.includes('renamed.txt'),
		'rename'
	);
	await contextEntry('renamed.txt');
	await clickMenu('Properties...');
	assert.match(
		await waitFor('document.querySelector(".vo-files-properties-dialog")?.textContent', Boolean, 'properties'),
		/renamed.txt/
	);
	await evaluate('document.querySelector(".vo-files-properties-dialog .vo-files-dialog-close")?.click()');
	await contextEntry('renamed.txt');
	await evaluate('window.confirm=()=> true');
	await clickMenu('Delete Permanently');
	await waitFor(
		'[...document.querySelectorAll(".vo-files-row-name span")].map(e=>e.textContent)',
		(names) => !names.includes('renamed.txt'),
		'delete'
	);
	console.log('PASS Rename, Properties and confirmed Delete Permanently');

	const clipboardName = 'vibeos-cross-clipboard-' + Date.now() + '.txt';
	await evaluate('window.prompt=()=>' + JSON.stringify(clipboardName));
	await contextBlank();
	await clickMenu('Create Empty File...');
	await waitFor(
		'[...document.querySelectorAll(".vo-files-row-name span")].map(e=>e.textContent)',
		(names) => names.includes(clipboardName),
		'cross-component file fixture'
	);
	await contextEntry(clipboardName);
	await clickMenu('Copy');
	await evaluate(
		'document.querySelector("#vo-wallpaper")?.dispatchEvent(' +
			'new MouseEvent("contextmenu",{bubbles:true,cancelable:true,button:2,clientX:260,clientY:250}))'
	);
	await waitFor('!!document.querySelector(".vo-desktop-root-menu:not([hidden])")', Boolean, 'desktop root context');
	assert.equal(
		await evaluate(
			'(()=>{const action=[...document.querySelectorAll(".vo-desktop-root-menu button")]' +
				'.find(button=>button.textContent?.trim()==="Paste");' +
				'if(!action || action.disabled)return false;action.click();return true;})()'
		),
		true,
		'Desktop Paste did not accept a file copied in File Manager'
	);
	await evaluate('window.__fileSmokeDesktopCopy=' + JSON.stringify('/home/user/Desktop/' + clipboardName));
	await waitFor(
		'(async()=>{const kernel=await(await import("/src/dom/kernel.ts")).getKernel();' +
			'return kernel.fs.exists(window.__fileSmokeDesktopCopy);})()',
		Boolean,
		'File Manager to desktop paste'
	);
	await waitFor(
		'[...document.querySelectorAll(".vo-desktop-icons .vo-desktop-icon")]' +
			'.some(icon=>icon.title===' +
			JSON.stringify(clipboardName) +
			')',
		Boolean,
		'desktop icon appears after paste'
	);
	console.log('PASS File Manager clipboard pasted onto desktop with live file icon');

	assert.equal(
		await evaluate(
			'(()=>{const icon=[...document.querySelectorAll(".vo-desktop-icons .vo-desktop-icon")]' +
				'.find(icon=>icon.title===' +
				JSON.stringify(clipboardName) +
				');' +
				'icon?.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,button:2,clientX:210,clientY:200}));' +
				'return !!icon;})()'
		),
		true,
		'Pasted desktop icon absent'
	);
	assert.equal(
		await evaluate(
			'(()=>{const copy=[...document.querySelectorAll(".vo-desktop-icon-menu button")]' +
				'.find(button=>button.textContent?.trim()==="Copy");copy?.click();return !!copy;})()'
		),
		true,
		'Desktop icon Copy action unavailable'
	);
	const returnDir = temp + '/roundtrip';
	await evaluate(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
			'await fs.mkdir(' +
			JSON.stringify(returnDir) +
			',{recursive:true});})()'
	);
	await evaluate(
		'(()=>{const address=document.querySelector(".vo-files-address");' +
			'address.value=' +
			JSON.stringify(returnDir) +
			';' +
			'address.dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,cancelable:true,key:"Enter"}));})()'
	);
	await waitFor(
		'document.querySelector(".vo-files-address")?.value',
		(value) => value === returnDir,
		'roundtrip navigation'
	);
	await contextBlank();
	await clickMenu('Paste');
	await waitFor(
		'[...document.querySelectorAll(".vo-files-row-name span")].map(e=>e.textContent)',
		(names) => names.includes(clipboardName),
		'desktop icon to File Manager paste'
	);
	console.log('PASS desktop icon Copy pasted into File Manager through shared guest clipboard');

	await send('Emulation.setDeviceMetricsOverride', { width: 500, height: 610, deviceScaleFactor: 1, mobile: false });
	const geometry = await waitFor(
		'(()=>{const window=document.querySelector(".vo-window:has(.vo-files)");' +
			'const file=window?.querySelector(".vo-files");return {width:innerWidth,windowRight:window?.getBoundingClientRect().right,shown:!!file};})()',
		(value) => value?.shown && value.windowRight <= value.width + 1,
		'narrow file manager geometry'
	);
	assert.equal(geometry.shown, true);
	assert.ok(geometry.windowRight <= geometry.width + 1, 'File manager overflows narrow viewport');
	assert.deepEqual(errors, [], 'Browser JS exceptions in File Manager');
	console.log('PASS narrow viewport and no runtime errors');
	console.log('File Manager smoke passed');
} finally {
	if (socket?.readyState === WebSocket.OPEN) {
		try {
			await evaluate(
				'(async()=>{if(!window.__fileSmokePath)return;' +
					'const fs=await import("/src/dom/fsPromises.ts");const trash=await import("/src/dom/trash.ts");' +
					'const testName="vibeos-trash-"+window.__fileSmokePath.slice(window.__fileSmokePath.lastIndexOf("/")+1)+".txt";' +
					'const expected=window.__fileSmokePath+"/"+testName;' +
					'for(const name of await fs.readdir(trash.trashFiles)){const path=trash.trashFiles+"/"+name;' +
					'if(await trash.trashOriginalPath(path)===expected)await trash.permanentlyDeleteTrashed(path);' +
					'}return true;})()'
			);
			await evaluate(
				'(async()=>{if(!window.__fileSmokeDesktopCopy)return;' +
					'const kernel=await(await import("/src/dom/kernel.ts")).getKernel();' +
					'if(await kernel.fs.exists(window.__fileSmokeDesktopCopy))await kernel.fs.rm(window.__fileSmokeDesktopCopy);return true;})()'
			);
			await evaluate(
				'(async()=>{if(!window.__fileSmokePath)return;const fs=await import("/src/dom/fsPromises.ts");' +
					'await fs.rm(window.__fileSmokePath,{recursive:true,force:true});return true;})()'
			);
			console.log('RESTORED temporary guest filesystem directory');
		} catch (error) {
			console.error('Failed to clean disposable File Manager test path:', error.message);
		}
	}
	if (socket) socket.close();
	if (page) await fetch(cdp + '/json/close/' + page.id).catch(() => {});
}

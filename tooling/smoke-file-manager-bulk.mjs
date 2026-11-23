// Chromium test for Thunar-style multi-selection and real guest bulk actions.
// Only fixture-owned OPFS files and Trash entries are modified or cleaned.
import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const endpoint = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let tab;
let socket;
let nextId = 0;
let fixture = '';
let phase = 'boot';
const pending = new Map();
const runtimeErrors = [];
const send = (method, params = {}) =>
	new Promise((resolve, reject) => {
		const id = ++nextId;
		const timeout = setTimeout(() => {
			pending.delete(id);
			reject(Error('CDP timeout ' + method));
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
		const exception = result.exceptionDetails.exception;
		let details = '';
		if (exception?.objectId) {
			try {
				const properties = await send('Runtime.getProperties', {
					objectId: exception.objectId,
					ownProperties: true,
				});
				details = JSON.stringify(
					properties.result.map((prop) => ({
						name: prop.name,
						value: prop.value?.value ?? prop.value?.description,
					}))
				);
			} catch {}
		}
		throw Error((exception?.description ?? result.exceptionDetails.text) + (details ? ': ' + details : ''));
	}
	return result.result.value;
};
const waitFor = async (expression, accept, label, attempts = 140) => {
	let value;
	for (let index = 0; index < attempts; index++) {
		value = await evaluate(expression);
		if (accept(value)) return value;
		await pause(80);
	}
	throw Error('Timeout ' + label + ': ' + JSON.stringify(value));
};
const selected = () =>
	evaluate(
		'[...document.querySelectorAll(".vo-files-row[aria-selected=true]")].map(el=>el.querySelector(".vo-files-row-name span")?.textContent)'
	);
const select = async (name, { ctrl = false, shift = false, context = false } = {}) => {
	const found = await evaluate(
		'(()=>{const row=[...document.querySelectorAll(".vo-files-row")].find(el=>' +
			'el.querySelector(".vo-files-row-name span")?.textContent===' +
			JSON.stringify(name) +
			');if(!row)return false;' +
			'row.dispatchEvent(new MouseEvent(' +
			JSON.stringify(context ? 'contextmenu' : 'click') +
			',{bubbles:true,cancelable:true,ctrlKey:' +
			ctrl +
			',shiftKey:' +
			shift +
			',clientX:450,clientY:320}));return true;})()'
	);
	assert.ok(found, 'File Manager row missing: ' + name);
};
const press = (key, modifiers = {}) =>
	evaluate(
		'(()=>{const root=document.querySelector(".vo-files");return root.dispatchEvent(' +
			'new KeyboardEvent("keydown",{key:' +
			JSON.stringify(key) +
			',bubbles:true,cancelable:true,ctrlKey:' +
			Boolean(modifiers.ctrl) +
			',shiftKey:' +
			Boolean(modifiers.shift) +
			'}));})()'
	);
const navigate = async (path, expected = '') => {
	await evaluate(
		'(()=>{const input=document.querySelector(".vo-files-address");input.value=' +
			JSON.stringify(path) +
			';input.dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,cancelable:true,key:"Enter"}));})()'
	);
	await waitFor('document.querySelector(".vo-files-address")?.value', (value) => value === path, 'directory ' + path);
	await waitFor(
		'document.querySelector(".vo-files-status")?.textContent',
		(value) => value?.endsWith(' items in ' + path),
		'directory listing ready ' + path
	);
	if (expected)
		await waitFor(
			'[...document.querySelectorAll(".vo-files-row-name span")].map(el=>el.textContent)',
			(names) => names.includes(expected),
			'listing ' + expected
		);
};
const contextBlank = () =>
	evaluate(
		'document.querySelector(".vo-files-list").dispatchEvent(new MouseEvent(' +
			'"contextmenu",{bubbles:true,cancelable:true,clientX:510,clientY:370}))'
	);
const menu = async (label) => {
	const found = await evaluate(
		'(()=>{const item=[...document.querySelectorAll(".vo-files-menu-item")].find(el=>el.textContent?.trim()===' +
			JSON.stringify(label) +
			');if(!item||item.disabled)return false;item.click();return true;})()'
	);
	assert.ok(found, 'Menu item missing or disabled: ' + label);
};
const fileExists = (path) =>
	evaluate(
		'(async()=>{const kernel=await(await import("/src/dom/kernel.ts")).getKernel();return kernel.fs.exists(' +
			JSON.stringify(path) +
			');})()'
	);
const fileText = (path) =>
	evaluate(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");return fs.readFile(' +
			JSON.stringify(path) +
			',"utf8");})()'
	);

try {
	const response = await fetch(endpoint + '/json/new?about:blank', { method: 'PUT' });
	assert.ok(response.ok, 'Chromium CDP endpoint unavailable');
	tab = await response.json();
	socket = new WebSocket(tab.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, { once: true });
		socket.addEventListener('error', reject, { once: true });
	});
	socket.addEventListener('message', ({ data }) => {
		const response = JSON.parse(data);
		if (response.method === 'Runtime.exceptionRevoked') {
			const revoked = runtimeErrors.find((error) => error.id === response.params.exceptionId);
			if (revoked) revoked.revoked = true;
		}
		if (response.method === 'Runtime.exceptionThrown') {
			const details = response.params.exceptionDetails;
			runtimeErrors.push({
				id: details.exceptionId,
				phase,
				message: details.exception?.description ?? details.text,
				stack: details.stackTrace?.callFrames?.slice(0, 7).map((frame) => ({
					url: frame.url,
					functionName: frame.functionName,
					line: frame.lineNumber,
				})),
			});
		}
		const task = pending.get(response.id);
		if (!task) return;
		pending.delete(response.id);
		response.error ? task.reject(Error(JSON.stringify(response.error))) : task.resolve(response.result);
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
			'const base="/home/user/workspace/vibeos-bulk-smoke-"+crypto.randomUUID();' +
			'await fs.mkdir(base+"/source/folder",{recursive:true});' +
			'await fs.mkdir(base+"/target",{recursive:true});' +
			'await fs.mkdir(base+"/moved",{recursive:true});' +
			'for(const name of ["alpha.txt","beta.txt","gamma.txt"])' +
			'await fs.writeFile(base+"/source/"+name,"contents:"+name);' +
			'await fs.writeFile(base+"/source/folder/nested.txt","nested contents");return base;})()'
	);
	await evaluate('document.querySelector(".vo-applications")?.click()');
	assert.ok(
		await evaluate(
			'(()=>{const item=[...document.querySelectorAll(".vo-menu-item")].find(el=>' +
				'el.getAttribute("aria-haspopup")==="menu"&&el.textContent?.startsWith("System"));item?.click();return !!item;})()'
		)
	);
	assert.ok(
		await evaluate(
			'(()=>{const item=[...document.querySelectorAll(".vo-menu-item")].find(el=>' +
				'el.textContent?.trim()==="File Manager");item?.click();return !!item;})()'
		)
	);
	await waitFor('!!document.querySelector(".vo-files")', Boolean, 'File Manager window');
	await navigate(fixture + '/source', 'alpha.txt');
	phase = 'selection';
	assert.equal(
		await evaluate('document.querySelector(".vo-files-list")?.getAttribute("aria-multiselectable")'),
		'true'
	);

	await select('alpha.txt');
	await select('gamma.txt', { shift: true });
	assert.deepEqual(await selected(), ['alpha.txt', 'beta.txt', 'gamma.txt']);
	await select('folder', { ctrl: true });
	assert.deepEqual(await selected(), ['folder', 'alpha.txt', 'beta.txt', 'gamma.txt']);
	await select('beta.txt', { ctrl: true });
	assert.deepEqual(await selected(), ['folder', 'alpha.txt', 'gamma.txt']);
	await select('beta.txt', { ctrl: true });
	assert.equal((await selected()).length, 4);
	await select('beta.txt', { context: true });
	assert.equal((await selected()).length, 4, 'Right-clicking a selected row lost multiple selection');
	assert.equal(
		await evaluate(
			'(()=>{const rename=[...document.querySelectorAll(".vo-files-menu-item")].find(el=>el.textContent==="Rename...");' +
				'return rename?.disabled;})()'
		),
		true
	);
	await menu('Properties...');
	assert.match(
		await evaluate('document.querySelector(".vo-files-properties-dialog")?.textContent'),
		/Selected items:\s*4/
	);
	await evaluate('document.querySelector(".vo-files-dialog-close")?.click()');
	console.log('PASS Ctrl/Shift selection, ARIA state, right-click preservation and real bulk Properties');

	await select('folder');
	await press('a', { ctrl: true });
	assert.equal((await selected()).length, 4, 'Ctrl+A did not select every visible entry');
	await press('a', { ctrl: true, shift: true });
	assert.deepEqual(await selected(), [], 'Ctrl+Shift+A did not clear selection');
	await press('i', { ctrl: true });
	assert.equal((await selected()).length, 4, 'Ctrl+I did not invert empty selection');
	await press('i', { ctrl: true });
	assert.deepEqual(await selected(), [], 'Ctrl+I did not invert full selection');
	await select('alpha.txt');
	await evaluate(
		'(()=>{const row=[...document.querySelectorAll(".vo-files-row")].find(el=>' +
			'el.querySelector(".vo-files-row-name span")?.textContent==="alpha.txt");' +
			'row?.focus();row?.dispatchEvent(new KeyboardEvent("keydown",' +
			'{bubbles:true,cancelable:true,key:"ArrowDown",shiftKey:true}));})()'
	);
	assert.deepEqual(await selected(), ['alpha.txt', 'beta.txt']);
	await evaluate(
		'(()=>{const row=[...document.querySelectorAll(".vo-files-row")].find(el=>' +
			'el.querySelector(".vo-files-row-name span")?.textContent==="beta.txt");' +
			'row?.dispatchEvent(new KeyboardEvent("keydown",' +
			'{bubbles:true,cancelable:true,key:"End",shiftKey:true}));})()'
	);
	assert.deepEqual(await selected(), ['alpha.txt', 'beta.txt', 'gamma.txt']);
	await press('Escape');
	assert.deepEqual(await selected(), [], 'Escape did not clear multi-selection');
	await press('a', { ctrl: true });
	assert.equal((await selected()).length, 4, 'Ctrl+A did not reselect all after Escape');
	await press('c', { ctrl: true });
	const clipboard = await evaluate(
		'(async()=>{const app=await import("/src/dom/guestClipboard.ts");' + 'return app.guestClipboardGet();})()'
	);
	if (!clipboard) {
		console.log(
			'CLIPBOARD_DIAGNOSTIC',
			JSON.stringify(
				await evaluate(
					'({status:document.querySelector(".vo-files-status")?.textContent,' +
						'selected:[...document.querySelectorAll(".vo-files-row[aria-selected=true]")].map(el=>el.dataset.path),' +
						'buttons:document.querySelectorAll(".vo-files").length})'
				)
			)
		);
	}
	assert.equal(clipboard?.paths.length, 4, 'Ctrl+C did not copy four selected entries to shared clipboard');
	assert.equal(clipboard.cut, false);
	console.log('PASS keyboard select-all, deselect, invert, and batch copy to shared clipboard');

	await navigate(fixture + '/target');
	phase = 'copy';
	await contextBlank();
	await menu('Paste');
	await waitFor(
		'[...document.querySelectorAll(".vo-files-row-name span")].map(el=>el.textContent)',
		(names) => names.includes('folder') && names.includes('gamma.txt'),
		'four copied guest entries'
	);
	for (const name of ['alpha.txt', 'beta.txt', 'gamma.txt'])
		assert.equal(await fileText(fixture + '/target/' + name), 'contents:' + name);
	assert.equal(await fileText(fixture + '/target/folder/nested.txt'), 'nested contents');
	assert.equal(await fileExists(fixture + '/source/alpha.txt'), true, 'Copy unexpectedly moved the original');
	const collision = await evaluate(
		'(async()=>{const guest=await import("/src/dom/guestClipboard.ts");' +
			'try{await guest.guestClipboardPasteMany(' +
			JSON.stringify(fixture + '/target') +
			');return null;}catch(error){return String(error.message);}})()'
	);
	assert.match(collision, /EEXIST/, 'Batch clipboard allowed a destination collision');
	assert.equal(await fileText(fixture + '/target/alpha.txt'), 'contents:alpha.txt');
	console.log('PASS multi-path copy preserves folders and prevents partial overwrite on collision');

	await select('alpha.txt');
	phase = 'cut';
	await select('beta.txt', { ctrl: true });
	await press('x', { ctrl: true });
	assert.equal(
		await evaluate(
			'(async()=>{const clipboard=await import("/src/dom/guestClipboard.ts");' +
				'return clipboard.guestClipboardGet()?.paths.length;})()'
		),
		2
	);
	await navigate(fixture + '/moved');
	await contextBlank();
	await menu('Paste');
	await waitFor(
		'[...document.querySelectorAll(".vo-files-row-name span")].map(el=>el.textContent)',
		(names) => names.includes('alpha.txt') && names.includes('beta.txt'),
		'cut and pasted entries'
	);
	assert.equal(await fileExists(fixture + '/target/alpha.txt'), false);
	assert.equal(await fileExists(fixture + '/target/beta.txt'), false);
	assert.equal(await fileText(fixture + '/moved/alpha.txt'), 'contents:alpha.txt');
	assert.equal(
		await evaluate(
			'(async()=>{const mod=await import("/src/dom/guestClipboard.ts");return mod.guestClipboardGet();})()'
		),
		null
	);
	console.log('PASS multi-path cut and paste moves actual OPFS files and clears the clipboard');

	await navigate(fixture + '/target', 'gamma.txt');
	phase = 'trash';
	await select('folder');
	await select('gamma.txt', { ctrl: true });
	await press('c', { ctrl: true });
	await select('gamma.txt', { context: true });
	await menu('Move to Trash');
	await waitFor(
		'({names:[...document.querySelectorAll(".vo-files-row-name span")].map(el=>el.textContent),' +
			'status:document.querySelector(".vo-files-status")?.textContent,' +
			'selected:[...document.querySelectorAll(".vo-files-row[aria-selected=true]")].map(el=>el.dataset.path)})',
		(value) => !value.names.includes('gamma.txt') && !value.names.includes('folder'),
		'bulk Trash operation'
	);
	assert.equal(
		await evaluate(
			'(async()=>{const clip=await import("/src/dom/guestClipboard.ts");return clip.guestClipboardGet();})()'
		),
		null,
		'Trash should invalidate copied paths, not leave stale guest clipboard entries'
	);
	const trashed = await evaluate(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
			'const trash=await import("/src/dom/trash.ts");' +
			'const base=' +
			JSON.stringify(fixture) +
			';const files=[];for(const name of await fs.readdir(trash.trashFiles)){' +
			'const path=trash.trashFiles+"/"+name;const original=await trash.trashOriginalPath(path);' +
			'if(original?.startsWith(base+"/"))files.push({path,original});}return files;})()'
	);
	assert.deepEqual(trashed.map((item) => item.original).sort(), [
		fixture + '/target/folder',
		fixture + '/target/gamma.txt',
	]);
	await navigate('/home/user/.local/share/Trash/files', 'gamma.txt');
	phase = 'restore';
	await select('folder');
	await select('gamma.txt', { ctrl: true });
	await press('c', { ctrl: true });
	await select('gamma.txt', { context: true });
	await menu('Restore');
	await waitFor(
		'(async()=>{const k=await(await import("/src/dom/kernel.ts")).getKernel();' +
			'return {folder:await k.fs.exists(' +
			JSON.stringify(fixture + '/target/folder') +
			'),gamma:await k.fs.exists(' +
			JSON.stringify(fixture + '/target/gamma.txt') +
			'),status:document.querySelector(".vo-files-status")?.textContent,' +
			'selected:[...document.querySelectorAll(".vo-files-row[aria-selected=true]")].map(el=>el.dataset.path)};})()',
		(value) => value.folder && value.gamma,
		'bulk Trash restore'
	);
	const restoredClipboard = await waitFor(
		'(async()=>{const clip=await import("/src/dom/guestClipboard.ts");return clip.guestClipboardGet();})()',
		(value) =>
			value?.paths.includes(fixture + '/target/folder') && value?.paths.includes(fixture + '/target/gamma.txt'),
		'clipboard remapped after both Trash entries restored'
	);
	assert.deepEqual(
		restoredClipboard.paths.sort(),
		[fixture + '/target/folder', fixture + '/target/gamma.txt'].sort(),
		'Restore should update every previously copied Trash path to its real guest location'
	);
	assert.equal(await fileText(fixture + '/target/folder/nested.txt'), 'nested contents');
	console.log('PASS multi-selection moves and restores folders and files through real guest Trash');

	await navigate(fixture + '/target', 'gamma.txt');
	phase = 'delete';
	await evaluate(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");const base=' +
			JSON.stringify(fixture) +
			';await fs.writeFile(base+"/target/dispose-one.txt","one");' +
			'await fs.writeFile(base+"/target/dispose-two.txt","two");return true;})()'
	);
	await waitFor(
		'[...document.querySelectorAll(".vo-files-row-name span")].map(el=>el.textContent)',
		(names) => names.includes('dispose-one.txt') && names.includes('dispose-two.txt'),
		'disposable files listing'
	);
	await select('dispose-one.txt');
	await select('dispose-two.txt', { ctrl: true });
	await evaluate(
		'window.__bulkConfirmations=[];window.confirm=(message)=>{window.__bulkConfirmations.push(message);return true;}'
	);
	await press('Delete', { shift: true });
	await waitFor(
		'[...document.querySelectorAll(".vo-files-row-name span")].map(el=>el.textContent)',
		(names) => !names.includes('dispose-one.txt') && !names.includes('dispose-two.txt'),
		'bulk permanent delete'
	);
	assert.equal(await fileExists(fixture + '/target/dispose-one.txt'), false);
	assert.equal(await fileExists(fixture + '/target/dispose-two.txt'), false);
	const confirmations = await evaluate('window.__bulkConfirmations');
	assert.equal(confirmations.length, 1, 'Permanent batch delete requested multiple confirmations');
	assert.match(confirmations[0], /2 selected items/);
	assert.deepEqual(
		runtimeErrors.filter((error) => !error.revoked),
		[],
		'Unexpected browser runtime exceptions'
	);
	if (runtimeErrors.length) console.log('REVOKED_RUNTIME_ERRORS', JSON.stringify(runtimeErrors));
	console.log('PASS Shift+Delete permanently deletes only selected files after one confirmation');
	console.log('File Manager bulk smoke passed');
} finally {
	if (socket?.readyState === WebSocket.OPEN) {
		try {
			if (fixture) {
				await evaluate(
					'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
						'const trash=await import("/src/dom/trash.ts");const k=await(await import("/src/dom/kernel.ts")).getKernel();const base=' +
						JSON.stringify(fixture) +
						';' +
						'try {for(const name of await fs.readdir(trash.trashFiles)){' +
						'const path=trash.trashFiles+"/"+name;' +
						'const original=await trash.trashOriginalPath(path);' +
						'if(!original?.startsWith(base+"/"))continue;' +
						'if(await k.fs.exists(path))await trash.permanentlyDeleteTrashed(path);' +
						'else await fs.rm(trash.trashRoot+"/info/"+name+".trashinfo",{force:true});}' +
						'}finally{await fs.rm(base,{recursive:true,force:true});}return true;})()'
				);
				console.log('RESTORED disposable guest fixtures');
			}
		} catch (error) {
			console.error('Fixture cleanup failed:', String(error));
		}
	}
	if (socket) socket.close();
	if (tab) await fetch(endpoint + '/json/close/' + tab.id).catch(() => {});
}

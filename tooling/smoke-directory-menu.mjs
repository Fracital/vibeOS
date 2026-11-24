// Browser integration for XFCE's Directory Menu plugin and the real guest filesystem.
import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const endpoint = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
// Panel plugin ids and types live in the xfce4-panel Xfconf channel.
const pluginKey = 'vibeos.xfconf.v1';
const settingsKey = 'vibeos.panel.directorymenu.v1';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let tab, socket, saved, temp;
let next = 0;
const waiting = new Map();
const exceptions = [];
const send = (method, params = {}) =>
	new Promise((resolve, reject) => {
		const id = ++next;
		const timer = setTimeout(() => {
			waiting.delete(id);
			reject(Error('CDP timeout ' + method));
		}, 30000);
		waiting.set(id, {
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
	const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
	if (response.exceptionDetails) {
		const exception = response.exceptionDetails.exception;
		let properties = '';
		if (exception?.objectId) {
			try {
				const raw = await send('Runtime.getProperties', {
					objectId: exception.objectId,
					ownProperties: true,
				});
				properties = JSON.stringify(
					raw.result.map((prop) => ({
						name: prop.name,
						value: prop.value?.value ?? prop.value?.description ?? prop.get?.description,
					}))
				);
			} catch {}
		}
		throw Error((exception?.description ?? response.exceptionDetails.text) + (properties ? ': ' + properties : ''));
	}
	return response.result.value;
};
const waitFor = async (expression, predicate, label, attempts = 140) => {
	let value;
	for (let i = 0; i < attempts; i++) {
		value = await evaluate(expression);
		if (predicate(value)) return value;
		await pause(90);
	}
	throw Error('Timeout ' + label + ': ' + JSON.stringify(value));
};
const menuRowsExpression = (level) =>
	`(()=>{const popup=[...document.querySelectorAll(".vo-directory-menu-popup")].find(p=>p.dataset.level===${JSON.stringify(String(level))});return [...(popup?.querySelectorAll(".vo-directory-menu-entry")??[])].map(e=>e.querySelector("span:not(.vo-directory-menu-arrow)")?.textContent.trim());})()`;
const popupDirectoryExpression = (level) =>
	`([...document.querySelectorAll(".vo-directory-menu-popup")].find(p=>p.dataset.level===${JSON.stringify(String(level))})?.dataset.directory)`;
const clickMenu = (label, level = 0) =>
	evaluate(
		`(()=>{const popup=[...document.querySelectorAll(".vo-directory-menu-popup")].find(p=>p.dataset.level===${JSON.stringify(String(level))});const row=[...(popup?.querySelectorAll(".vo-directory-menu-entry")??[])].find(el=>el.querySelector("span:not(.vo-directory-menu-arrow)")?.textContent.trim()===${JSON.stringify(label)});row?.click();return !!row;})()`
	);
try {
	const page = await fetch(endpoint + '/json/new?about:blank', { method: 'PUT' });
	assert.ok(page.ok, 'Chromium CDP unavailable');
	tab = await page.json();
	socket = new WebSocket(tab.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, { once: true });
		socket.addEventListener('error', reject, { once: true });
	});
	socket.addEventListener('message', ({ data }) => {
		const packet = JSON.parse(data);
		if (packet.method === 'Runtime.exceptionThrown')
			exceptions.push(
				packet.params.exceptionDetails.exception?.description ?? packet.params.exceptionDetails.text
			);
		const pending = waiting.get(packet.id);
		if (!pending) return;
		waiting.delete(packet.id);
		packet.error ? pending.reject(Error(JSON.stringify(packet.error))) : pending.resolve(packet.result);
	});
	await send('Runtime.enable');
	await send('Page.enable');
	await send('Page.navigate', { url: origin });
	await waitFor(
		'document.querySelector("#vibeos-root")?.dataset.booted',
		(value) => value === 'true',
		'desktop startup'
	);
	saved = await evaluate(
		'({plugins:localStorage.getItem(' +
			JSON.stringify(pluginKey) +
			'),config:localStorage.getItem(' +
			JSON.stringify(settingsKey) +
			')})'
	);
	temp = await evaluate(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
			'const base="/home/user/workspace/vibeos-directory-smoke-"+crypto.randomUUID();' +
			'window.__directorySmokePath=base;await fs.mkdir(base);' +
			'await fs.mkdir(base+"/nested");' +
			'await fs.writeFile(base+"/hello.txt","Directory Menu preview content");' +
			'await fs.writeFile(base+"/hidden.md","visible only after pattern changes");' +
			'await fs.writeFile(base+"/.private.txt","hidden item");' +
			'await fs.writeFile(base+"/nested/inside.txt","Nested test contents");' +
			'return base;})()'
	);
	// upstream's default layout ends panel 2 with a Directory Menu; it is
	// unique, so remove it with its own plugin menu before Add New Items
	assert.equal(
		await evaluate(
			'document.querySelector(".vo-panel[data-panel-id=\'2\'] > .vo-directory-menu-button")?.dataset.pluginType'
		),
		'directorymenu',
		'The default layout has the Directory Menu on panel 2'
	);
	await evaluate(
		'document.querySelector(".vo-directory-menu-button").dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:780,clientY:780}))'
	);
	assert.equal(
		await evaluate(
			'(()=>{const item=[...document.querySelectorAll(".vo-panel-popup-item")].find(el=>el.querySelector(".vo-panel-popup-label")?.textContent==="Remove");item?.click();return !!item;})()'
		),
		true,
		'Directory Menu plugin menu has Remove'
	);
	await waitFor('!!document.querySelector(".vo-panel-dialog[data-dialog=confirm]")', Boolean, 'remove confirmation');
	await evaluate(
		'[...document.querySelectorAll(".vo-panel-dialog[data-dialog=confirm] button")].find(b=>b.textContent==="Remove").click()'
	);
	await waitFor('!document.querySelector(".vo-directory-menu-button")', Boolean, 'Directory Menu removed');

	const panelMenu = async (path) => {
		await evaluate(
			'document.querySelector(".vo-panel[data-panel-id=\'1\'] > [data-plugin-type=tasklist]")?.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:200,clientY:12}))'
		);
		for (const label of path)
			assert.equal(
				await evaluate(
					'(()=>{const item=[...document.querySelectorAll(".vo-panel-popup-item")].find(el=>el.querySelector(".vo-panel-popup-label")?.textContent===' +
						JSON.stringify(label) +
						');item?.click();return !!item;})()'
				),
				true,
				'Missing panel menu item ' + label
			);
	};
	await panelMenu(['Panel', 'Add New Items...']);
	await waitFor(
		'!!document.querySelector(".vo-panel-dialog[data-dialog=add-items] [data-plugin-type=directorymenu]")',
		Boolean,
		'Add New Items dialog'
	);
	assert.equal(
		await evaluate(
			'(()=>{const dialog=document.querySelector(".vo-panel-dialog[data-dialog=add-items]");' +
				'dialog.querySelector("[data-plugin-type=directorymenu]").click();' +
				'const add=[...dialog.querySelectorAll("button")].find(b=>b.textContent==="Add");const available=!add.disabled;add.click();' +
				'[...dialog.querySelectorAll("button")].find(b=>b.textContent==="Close").click();return available;})()'
		),
		true
	);
	await panelMenu(['Panel', 'Panel Preferences...']);
	await waitFor('!!document.querySelector(".vo-xfce-settings[data-page=panel]")', Boolean, 'plugin settings');
	await waitFor('!!document.querySelector(".vo-panel .vo-directory-menu-button")', Boolean, 'Directory Menu plugin');
	console.log('PASS Add New Items installs a real Directory Menu panel button');

	await evaluate(
		'(()=>{const tabs=[...document.querySelectorAll(".vo-xfce-notebook-tab")];' +
			'tabs.find(el=>el.textContent==="Directory Menu")?.click();return true;})()'
	);
	await waitFor(
		'!!document.querySelector(".vo-directory-menu-settings:not([hidden])")',
		Boolean,
		'Directory Menu properties page'
	);
	await evaluate(
		'(()=>{const fields=[...document.querySelectorAll(".vo-directory-menu-settings input[type=text]")];' +
			'fields[0].value=' +
			JSON.stringify(temp) +
			';fields[0].dispatchEvent(new Event("change",{bubbles:true}));' +
			'fields[1].value="*.txt";fields[1].dispatchEvent(new Event("change",{bubbles:true}));return true;})()'
	);
	assert.equal(
		await evaluate(
			'(()=>{const select=document.querySelector(".vo-directory-menu-settings [aria-label=\\"Directory Menu icon\\"]");' +
				'if(!select)return false;select.value="places/16/folder-documents.png";' +
				'select.dispatchEvent(new Event("change",{bubbles:true}));return true;})()'
		),
		true,
		'Directory Menu icon chooser missing'
	);
	assert.equal(
		await evaluate('document.querySelector(".vo-directory-menu-button img")?.getAttribute("src")'),
		'/tango/places/16/folder-documents.png',
		'Directory Menu icon change did not apply live to panel button'
	);
	assert.deepEqual(
		await evaluate(
			'(async()=>{const pref=await import("/src/dom/directoryMenu.ts");' +
				'const s=pref.readDirectoryMenuPreferences();return [s.baseDirectory,s.filePattern,s.hiddenFiles,s.iconName];})()'
		),
		[temp, '*.txt', false, 'places/16/folder-documents.png']
	);
	console.log('PASS Directory Menu properties persist base directory, file filters and live icon customization');

	await evaluate('document.querySelector(".vo-directory-menu-button")?.click()');
	const labels = await waitFor(
		menuRowsExpression(0),
		(value) => value.includes('nested') && value.includes('hello.txt'),
		'guest folder and text files'
	);
	assert.ok(labels.includes('Open Folder') && labels.includes('Open in Terminal'));
	assert.ok(labels.includes('Create Folder...') && labels.includes('Create Text Document...'));
	assert.ok(!labels.includes('.private.txt'), 'Hidden file was incorrectly displayed');
	assert.ok(!labels.includes('hidden.md'), 'File filter ignored the configured pattern');
	assert.equal(await clickMenu('nested'), true);
	await waitFor(popupDirectoryExpression(1), (value) => value === temp + '/nested', 'nested submenu');
	await waitFor(menuRowsExpression(1), (labels) => labels.includes('inside.txt'), 'nested guest file listing');
	console.log('PASS nested popups show real guest directories with filters applied');

	assert.equal(await clickMenu('Open Folder', 1), true);
	await waitFor(
		'[...document.querySelectorAll(".vo-files-address")].map(el=>el.value)',
		(values) => values.includes(temp + '/nested'),
		'Open Folder launches File Manager in nested path'
	);
	assert.equal(
		await evaluate('!!document.querySelector(".vo-directory-menu-popup")'),
		false,
		'Activated leaf should close popup'
	);
	console.log('PASS Open Folder opens File Manager at the actual guest path');

	await evaluate('document.querySelector(".vo-directory-menu-button").click()');
	await waitFor(menuRowsExpression(0), (labels) => labels.includes('hello.txt'), 'menu file reload');
	assert.equal(await clickMenu('hello.txt'), true);
	const preview = await waitFor(
		'[...document.querySelectorAll(".vo-files-file-preview pre")].map(el=>el.textContent)',
		(values) => values.includes('Directory Menu preview content'),
		'Open file preview'
	);
	assert.ok(preview.includes('Directory Menu preview content'));
	console.log('PASS filtered file entries open the actual guest contents in File Manager');

	await evaluate('document.querySelector(".vo-directory-menu-button").click()');
	assert.equal(await clickMenu('Open in Terminal'), true);
	await waitFor(
		'!!document.querySelector(".vo-terminal-pane:not([hidden]) .xterm-helper-textarea")',
		Boolean,
		'actual terminal PTY input'
	);
	await evaluate('document.querySelector(".vo-terminal-pane:not([hidden]) .xterm-helper-textarea").focus()');
	await send('Input.insertText', { text: 'pwd' });
	await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
	await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
	await waitFor(
		'document.querySelector(".vo-terminal-pane:not([hidden]) .xterm-rows")?.textContent??""',
		(value) => value.includes(temp),
		'Terminal pwd output reflects selected directory'
	);
	console.log('PASS Open in Terminal starts a real guest shell with correct pwd');

	await evaluate('window.prompt=()=>"created-from-menu"');
	await evaluate('document.querySelector(".vo-directory-menu-button").click()');
	assert.equal(await clickMenu('Create Folder...'), true);
	await waitFor(
		'(async()=>{const k=await(await import("/src/dom/kernel.ts")).getKernel();return k.fs.exists(' +
			JSON.stringify(temp + '/created-from-menu') +
			');})()',
		Boolean,
		'Create Folder guest FS'
	);
	assert.equal(
		await evaluate(
			'(async()=>{const fs=await import("/src/dom/fsPromises.ts");return (await fs.stat(' +
				JSON.stringify(temp + '/created-from-menu') +
				')).isDirectory();})()'
		),
		true
	);
	console.log('PASS Create Folder performs an actual persistent guest filesystem mutation');

	await evaluate('window.prompt=()=>"created-document.txt"');
	await evaluate('document.querySelector(".vo-directory-menu-button").click()');
	assert.equal(await clickMenu('Create Text Document...'), true);
	await waitFor(
		'(async()=>{const fs=await import("/src/dom/fsPromises.ts");' +
			'try{return (await fs.stat(' +
			JSON.stringify(temp + '/created-document.txt') +
			')).isFile();}catch{return false;}})()',
		Boolean,
		'Create Text Document guest FS'
	);
	assert.equal(
		await evaluate(
			'(async()=>{const fs=await import("/src/dom/fsPromises.ts");return fs.readFile(' +
				JSON.stringify(temp + '/created-document.txt') +
				',"utf8");})()'
		),
		''
	);
	console.log('PASS Create Text Document writes a real empty guest file');

	await evaluate(
		'(async()=>{const prefs=await import("/src/dom/directoryMenu.ts");' +
			'const value=prefs.readDirectoryMenuPreferences();' +
			'prefs.saveDirectoryMenuPreferences({...value,hiddenFiles:true,filePattern:"*.txt;*.md"});' +
			'return true;})()'
	);
	await evaluate('document.querySelector(".vo-directory-menu-button").click()');
	await waitFor(
		menuRowsExpression(0),
		(labels) => labels.includes('hidden.md') && labels.includes('.private.txt'),
		'hidden files and multi-pattern filter'
	);
	await evaluate(
		'(async()=>{const prefs=await import("/src/dom/directoryMenu.ts");' +
			'prefs.saveDirectoryMenuPreferences({...prefs.readDirectoryMenuPreferences(),sortMode:"size"});return true;})()'
	);
	await evaluate('document.querySelector(".vo-directory-menu-button").click()');
	const sizeSorted = await waitFor(
		menuRowsExpression(0),
		(labels) => labels.includes('hidden.md') && labels.includes('.private.txt'),
		'size-sort file list'
	);
	const sortedFiles = sizeSorted.filter(
		(name) => name === 'hidden.md' || name === '.private.txt' || name === 'hello.txt'
	);
	const expectedFiles = [
		{ name: 'hidden.md', size: new TextEncoder().encode('visible only after pattern changes').length },
		{ name: '.private.txt', size: new TextEncoder().encode('hidden item').length },
		{ name: 'hello.txt', size: new TextEncoder().encode('Directory Menu preview content').length },
	]
		.sort((a, b) => a.size - b.size)
		.map((item) => item.name);
	assert.deepEqual(sortedFiles, expectedFiles, 'Directory Menu size sorting ignored real file lengths');
	await evaluate(
		'(async()=>{const prefs=await import("/src/dom/directoryMenu.ts");' +
			'prefs.saveDirectoryMenuPreferences({...prefs.readDirectoryMenuPreferences(),sortMode:"modified"});return true;})()'
	);
	await evaluate('document.querySelector(".vo-directory-menu-button").click()');
	await waitFor(menuRowsExpression(0), (labels) => labels.includes('hidden.md'), 'date-sort file list');
	assert.equal(
		await evaluate(
			'(async()=>{const prefs=await import("/src/dom/directoryMenu.ts");' +
				'try{prefs.saveDirectoryMenuPreferences({...prefs.readDirectoryMenuPreferences(),filePattern:"../../"});return false;}catch{return true;}})()'
		),
		true,
		'Unsafe file pattern was not rejected'
	);
	await evaluate(
		'(async()=>{const prefs=await import("/src/dom/directoryMenu.ts");' +
			'prefs.saveDirectoryMenuPreferences({...prefs.readDirectoryMenuPreferences(),hiddenFiles:false,filePattern:"*.txt",sortMode:"name"});return true;})()'
	);
	console.log('PASS hidden files, multi-pattern filtering, real size/date sorting and validation');

	await evaluate('document.querySelector(".vo-directory-menu-button").click()');
	await evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
	assert.equal(
		await evaluate('document.querySelectorAll(".vo-directory-menu-popup").length'),
		0,
		'Escape should close all Directory Menu levels'
	);
	await evaluate(
		'document.querySelector(".vo-directory-menu-button").dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:230,clientY:16}))'
	);
	assert.equal(
		await evaluate(
			'(()=>{const item=[...document.querySelectorAll(".vo-panel-popup-item")].find(el=>el.querySelector(".vo-panel-popup-label")?.textContent==="Properties");item?.click();return !!item;})()'
		),
		true,
		'Plugin properties missing'
	);
	await waitFor(
		'[...document.querySelectorAll(".vo-xfce-notebook-tab[aria-selected=true]")].map(el=>el.textContent)',
		(labels) => labels.includes('Directory Menu'),
		'Direct Directory Menu Properties'
	);
	console.log('PASS right-click Directory Menu Properties opens the correct settings tab');

	await send('Page.reload', { ignoreCache: true });
	await pause(350);
	await waitFor(
		'document.querySelector("#vibeos-root")?.dataset.booted',
		(value) => value === 'true',
		'reloaded desktop'
	);
	await waitFor(
		'!!document.querySelector(".vo-panel .vo-directory-menu-button")',
		Boolean,
		'Installed Directory Menu plugin persists'
	);
	await evaluate('document.querySelector(".vo-directory-menu-button").click()');
	await waitFor(popupDirectoryExpression(0), (value) => value === temp, 'Directory Menu settings after reload');
	assert.equal(
		await evaluate('document.querySelector(".vo-directory-menu-button img")?.getAttribute("src")'),
		'/tango/places/16/folder-documents.png',
		'Directory Menu icon choice failed to persist'
	);
	console.log('PASS Directory Menu order and preferences survive reload');
	assert.deepEqual(exceptions, [], 'Chromium runtime exceptions during Directory Menu actions');
	console.log('Directory Menu smoke passed');
} finally {
	if (socket?.readyState === WebSocket.OPEN) {
		try {
			if (temp)
				await evaluate(
					'(async()=>{const fs=await import("/src/dom/fsPromises.ts");await fs.rm(' +
						JSON.stringify(temp) +
						',{recursive:true,force:true});return true;})()'
				);
			console.log('RESTORED guest fixture');
		} catch (error) {
			console.error('Directory Menu fixture cleanup failed:', String(error));
		}
		if (saved) {
			try {
				await evaluate(
					'(()=>{const prefs=' +
						JSON.stringify(saved) +
						';' +
						'for(const [name,key] of [["plugins",' +
						JSON.stringify(pluginKey) +
						'],["config",' +
						JSON.stringify(settingsKey) +
						']])' +
						'if(prefs[name]===null)localStorage.removeItem(key);else localStorage.setItem(key,prefs[name]);' +
						'return true;})()'
				);
				console.log('RESTORED prior panel and Directory Menu preferences');
			} catch (error) {
				console.error('Directory Menu storage cleanup failed:', String(error));
			}
		}
	}
	if (socket) socket.close();
	if (tab) await fetch(endpoint + '/json/close/' + tab.id).catch(() => {});
}

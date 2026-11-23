// CDP smoke for persistent desktop icons, file actions and cleanup.
import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const endpoint = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
const prefix = '__desktop_icon_smoke_' + process.pid + '_' + Date.now();
let page;
let socket;
let id = 0;
const pending = new Map();
const exceptions = [];
const send = (method, params = {}) =>
	new Promise((resolve, reject) => {
		const requestId = ++id;
		const timer = setTimeout(() => {
			pending.delete(requestId);
			reject(Error('CDP timeout: ' + method));
		}, 30000);
		pending.set(requestId, {
			resolve(value) {
				clearTimeout(timer);
				resolve(value);
			},
			reject(error) {
				clearTimeout(timer);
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
const waitFor = async (expression, predicate, label) => {
	for (let attempt = 0; attempt < 120; attempt++) {
		const value = await evaluate(expression);
		if (predicate(value)) return value;
		await new Promise((resolve) => setTimeout(resolve, 80));
	}
	throw Error('Timed out waiting for ' + label);
};
const count = () => evaluate("document.querySelectorAll('#desktop-icon-test-host .vo-desktop-icon').length");
const has = (name) =>
	evaluate(
		`!![...document.querySelectorAll('#desktop-icon-test-host .vo-desktop-icon')].find(el => el.title === ${JSON.stringify(name)})`
	);
const menuFor = async (name) => {
	await waitFor(
		`!![...document.querySelectorAll('#desktop-icon-test-host .vo-desktop-icon')].find(item => item.title === ${JSON.stringify(name)})`,
		Boolean,
		'icon before menu ' + name
	);
	await evaluate(`(() => {
			const item = [...document.querySelectorAll('#desktop-icon-test-host .vo-desktop-icon')].find(item => item.title === ${JSON.stringify(name)});
		if(!item)throw Error('Missing icon: ' + ${JSON.stringify(name)});
		item.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, button: 2, clientX: 150, clientY: 140}));
		return true;
	})()`);
	return evaluate(
		"[...document.querySelectorAll('#desktop-icon-test-host .vo-desktop-icon-menu button')].map(item => item.textContent)"
	);
};
const action = async (label) =>
	evaluate(`(() => {
	const button = [...document.querySelectorAll('#desktop-icon-test-host .vo-desktop-icon-menu button')].find(item => item.textContent === ${JSON.stringify(label)});
	if(!button)throw Error('Action unavailable: ' + ${JSON.stringify(label)});
	button.click();
	return true;
})()`);
try {
	const response = await fetch(endpoint + '/json/new?about:blank', { method: 'PUT' });
	assert.ok(response.ok, 'Could not create CDP tab');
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
		const request = pending.get(message.id);
		if (!request) return;
		pending.delete(message.id);
		message.error ? request.reject(Error(JSON.stringify(message.error))) : request.resolve(message.result);
	});
	await send('Runtime.enable');
	await send('Page.enable');
	await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 750, deviceScaleFactor: 1, mobile: false });
	await send('Page.navigate', { url: origin });
	await waitFor(
		"document.querySelector('#vibeos-root')?.dataset.booted",
		(value) => value === 'true',
		'desktop boot'
	);
	const initialization = await evaluate(`(async()=>{
		try{
		const kernel = await (await import('/src/dom/kernel.ts')).getKernel();
		const guestFs = await import('/src/dom/fsPromises.ts');
		window.__iconsFS = kernel.fs;
		await kernel.fs.mkdir('/home/user/Desktop', {recursive: true});
		const oldFixtures = (await kernel.fs.readdir('/home/user/Desktop')).filter(
			name => /^__desktop_icon_smoke_[0-9]+_[0-9]+(?:\.txt|-renamed\.txt|-external\.txt)?$/.test(name));
		window.__desktopSmokeOldCleanup = {found:oldFixtures.length,failed:[]};
		for(const name of oldFixtures){
			const target='/home/user/Desktop/'+name;
			try{if(await kernel.fs.exists(target))await guestFs.rm(target,{recursive:true});}
			catch(error){window.__desktopSmokeOldCleanup.failed.push({name,error:String(error)});}
		}
		await kernel.fs.mkdir('/home/user/Desktop/${prefix}');
		await kernel.fs.writeFile('/home/user/Desktop/${prefix}.txt', 'The desktop smoke text is intact.');
		await kernel.fs.writeFile('/home/user/Desktop/${prefix}/inner.txt', 'Original inner contents.');
		const host = document.createElement('div');
		host.id = 'desktop-icon-test-host';
		host.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:3';
		document.querySelector('#vibeos-root').append(host);
		window.__iconsHost = host;
		window.__iconOpens = [];
		window.__originalPrompt = window.prompt;
		window.__originalConfirm = window.confirm;
		const icons = await import('/src/dom/desktopIcons.ts');
		window.__iconsController = icons.mountDesktopIcons({
			host,
			openFileManager: path => window.__iconOpens.push(path),
		});
		await window.__iconsController.refresh();
		return true;
		}catch(error){return {error:String(error),stack:String(error?.stack ?? '')};}
	})()`);
	assert.equal(initialization, true, 'Could not initialize test icons: ' + JSON.stringify(initialization));
	const staleCleanup = await evaluate('window.__desktopSmokeOldCleanup');
	if (staleCleanup.failed.length) console.warn('STALE_FIXTURE_CLEANUP', JSON.stringify(staleCleanup));
	await waitFor(
		`!![...document.querySelectorAll('#desktop-icon-test-host .vo-desktop-icon')].find(icon => icon.title === '${prefix}.txt')`,
		Boolean,
		'desktop file icon'
	);
	assert.equal(await has(prefix), true, 'Folder icon should render');
	const dragOrigin = await evaluate(`(() => {
		const bounds = [...document.querySelectorAll('#desktop-icon-test-host .vo-desktop-icon')]
			.find(icon => icon.title === '${prefix}.txt').getBoundingClientRect();
		return {x: bounds.left + 25, y: bounds.top + 25};
	})()`);
	await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragOrigin.x, y: dragOrigin.y });
	await send('Input.dispatchMouseEvent', {
		type: 'mousePressed',
		x: dragOrigin.x,
		y: dragOrigin.y,
		button: 'left',
		buttons: 1,
		clickCount: 1,
	});
	await send('Input.dispatchMouseEvent', {
		type: 'mouseMoved',
		x: dragOrigin.x + 100,
		y: dragOrigin.y + 100,
		button: 'left',
		buttons: 1,
	});
	await send('Input.dispatchMouseEvent', {
		type: 'mouseReleased',
		x: dragOrigin.x + 100,
		y: dragOrigin.y + 100,
		button: 'left',
		buttons: 0,
		clickCount: 1,
	});
	await waitFor(
		`JSON.parse(localStorage.getItem('vibeos.desktop.icon-positions.v1') || '{}')['${prefix}.txt']`,
		Boolean,
		'persisted icon drag'
	);
	let actions = await menuFor(prefix);
	for (const label of [
		'Open',
		'Open in New Window',
		'Cut',
		'Copy',
		'Rename...',
		'Move to Trash',
		'Delete Permanently',
		'Properties...',
	])
		assert.ok(actions.includes(label), 'Folder action missing: ' + label);
	await action('Open');
	assert.deepEqual(
		await evaluate('window.__iconOpens'),
		['/home/user/Desktop/' + prefix],
		'Folder open callback not called'
	);
	await menuFor(prefix + '.txt');
	await action('Open');
	await waitFor(
		"document.querySelector('#desktop-icon-test-host .vo-desktop-icon-preview pre')?.textContent",
		Boolean,
		'text preview'
	);
	assert.equal(
		await evaluate("document.querySelector('#desktop-icon-test-host .vo-desktop-icon-preview pre')?.textContent"),
		'The desktop smoke text is intact.',
		'Text preview content changed'
	);
	await evaluate("document.querySelector('#desktop-icon-test-host .vo-desktop-icon-preview button').click();true");
	await menuFor(prefix + '.txt');
	await action('Properties...');
	await waitFor(
		"document.querySelector('#desktop-icon-test-host .vo-desktop-icon-properties')?.textContent",
		Boolean,
		'properties dialog'
	);
	assert.match(
		await evaluate("document.querySelector('#desktop-icon-test-host .vo-desktop-icon-properties')?.textContent"),
		/Size.*B/,
		'Properties did not render metadata'
	);
	await evaluate("document.querySelector('#desktop-icon-test-host .vo-desktop-icon-properties button').click();true");
	await menuFor(prefix + '.txt');
	await action('Copy');
	await menuFor(prefix);
	assert.ok(
		(
			await evaluate(
				"[...document.querySelectorAll('#desktop-icon-test-host .vo-desktop-icon-menu button')].map(x=>x.textContent)"
			)
		).includes('Paste Into Folder'),
		'Clipboard folder paste action missing'
	);
	await action('Paste Into Folder');
	await waitFor(`window.__iconsFS.exists('/home/user/Desktop/${prefix}/${prefix}.txt')`, Boolean, 'copied file');
	assert.equal(
		await evaluate(`window.__iconsFS.readFile('/home/user/Desktop/${prefix}/${prefix}.txt')`),
		'The desktop smoke text is intact.',
		'File copy changed contents'
	);
	await menuFor(prefix + '.txt');
	await evaluate(`window.prompt=()=>'${prefix}-renamed.txt';true`);
	await action('Rename...');
	await waitFor(`window.__iconsFS.exists('/home/user/Desktop/${prefix}-renamed.txt')`, Boolean, 'renamed file');
	await waitFor(
		`![...document.querySelectorAll('#desktop-icon-test-host .vo-desktop-icon')].some(el => el.title === '${prefix}.txt')`,
		Boolean,
		'renamed icon update'
	);
	await menuFor(prefix + '-renamed.txt');
	await evaluate('window.confirm=()=>false;true');
	await action('Delete Permanently');
	assert.equal(
		await evaluate(`window.__iconsFS.exists('/home/user/Desktop/${prefix}-renamed.txt')`),
		true,
		'Declined delete removed file'
	);
	await menuFor(prefix + '-renamed.txt');
	await evaluate('window.confirm=()=>true;true');
	await action('Delete Permanently');
	await waitFor(
		`window.__iconsFS.exists('/home/user/Desktop/${prefix}-renamed.txt')`,
		(value) => !value,
		'confirmed delete'
	);
	await evaluate(`(async()=>{
			await window.__iconsFS.writeFile('/home/user/Desktop/${prefix}-trash.txt', 'This desktop file can be restored.');
			window.dispatchEvent(new Event('vibeos:files-changed'));
			return true;
		})()`);
	await menuFor(prefix + '-trash.txt');
	await action('Move to Trash');
	await waitFor(
		`window.__iconsFS.exists('/home/user/Desktop/${prefix}-trash.txt')`,
		(value) => !value,
		'desktop file moved to Trash'
	);
	const trashItem = await evaluate(`(async()=>{
			const fs=await import('/src/dom/fsPromises.ts');
			const trash=await import('/src/dom/trash.ts');
			for(const name of await fs.readdir(trash.trashFiles)){
				const path=trash.trashFiles+'/'+name;
				if(await trash.trashOriginalPath(path)==='/home/user/Desktop/${prefix}-trash.txt')return path;
			}
			return null;
		})()`);
	assert.ok(trashItem, 'Desktop Move to Trash did not preserve restore information');
	await evaluate(
		`(async()=>{const trash=await import('/src/dom/trash.ts');await trash.restoreFromTrash(${JSON.stringify(trashItem)});return true;})()`
	);
	await waitFor(
		`window.__iconsFS.exists('/home/user/Desktop/${prefix}-trash.txt')`,
		Boolean,
		'desktop Trash restoration'
	);
	await waitFor(
		`!![...document.querySelectorAll('#desktop-icon-test-host .vo-desktop-icon')].find(el=>el.title==='${prefix}-trash.txt')`,
		Boolean,
		'restored desktop icon'
	);
	console.log('PASS desktop file Move to Trash, metadata and restored icon');
	await evaluate(`(() => {
		window.prompt=()=>'${prefix}-keyboard.txt';
		const icon=[...document.querySelectorAll('#desktop-icon-test-host .vo-desktop-icon')]
			.find(item=>item.title==='${prefix}-trash.txt');
		if(!icon)throw Error('Missing test icon for F2');
		icon.dispatchEvent(new KeyboardEvent('keydown',{key:'F2',bubbles:true,cancelable:true}));
		return true;
	})()`);
	await waitFor(`window.__iconsFS.exists('/home/user/Desktop/${prefix}-keyboard.txt')`, Boolean, 'desktop F2 rename');
	await waitFor(
		`!![...document.querySelectorAll('#desktop-icon-test-host .vo-desktop-icon')].find(el=>el.title==='${prefix}-keyboard.txt')`,
		Boolean,
		'desktop F2 icon update'
	);
	assert.equal(
		await evaluate(`window.__iconsFS.exists('/home/user/Desktop/${prefix}-trash.txt')`),
		false,
		'F2 did not rename the existing guest file'
	);
	console.log('PASS F2 directly renames desktop files and refreshes the icon');
	await evaluate(`(async()=>{
		await window.__iconsFS.writeFile('/home/user/Desktop/${prefix}-external.txt', 'External write from File Manager');
		window.dispatchEvent(new Event('vibeos:files-changed'));
		return true;
	})()`);
	await waitFor(
		`!![...document.querySelectorAll('#desktop-icon-test-host .vo-desktop-icon')].find(el=>el.title==='${prefix}-external.txt')`,
		Boolean,
		'external mutation refresh'
	);
	// Clipboard transfer between real desktop and File Manager is tested in smoke-file-manager.mjs.
	await evaluate(
		`document.querySelector('#vibeos-root').dataset.xfcePanelPosition = 'bottom';document.querySelector('#vibeos-root').style.setProperty('--vo-panel-height','46px');true`
	);
	const bottomPanel = await evaluate(
		"({top:getComputedStyle(document.querySelector('#desktop-icon-test-host .vo-desktop-icons')).top,bottom:getComputedStyle(document.querySelector('#desktop-icon-test-host .vo-desktop-icons')).bottom})"
	);
	assert.equal(bottomPanel.top, '0px', 'Bottom panel icon view must start at desktop top');
	assert.equal(bottomPanel.bottom, '46px', 'Bottom panel must reserve panel height');
	await evaluate(`document.querySelector('#vibeos-root').dataset.xfceIconStyle = 'none';true`);
	assert.equal(
		await evaluate("getComputedStyle(document.querySelector('#desktop-icon-test-host .vo-desktop-icons')).display"),
		'none',
		'Icon style none must hide desktop files'
	);
	await evaluate(`document.querySelector('#vibeos-root').dataset.xfceIconStyle = 'normal';true`);
	await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 600, deviceScaleFactor: 1, mobile: false });
	const narrowExpression = `(async()=>{
		await window.__iconsController.refresh();
		const layer=document.querySelector('#desktop-icon-test-host .vo-desktop-icons');
		return {icons:layer.querySelectorAll('.vo-desktop-icon').length,overflow:layer.scrollWidth>layer.clientWidth};
	})()`;
	const narrow = await waitFor(narrowExpression, (value) => value?.icons >= 2, 'narrow icon refresh');
	assert.ok(narrow.icons >= 2, 'Narrow layout dropped icons');
	assert.equal(narrow.overflow, false, 'Narrow layout overflows desktop');
	assert.deepEqual(exceptions, [], 'Browser runtime exceptions');
	console.log(
		'DESKTOP_ICONS_SUMMARY',
		JSON.stringify({
			icons: await count(),
			copy: true,
			rename: true,
			delete: true,
			properties: true,
			preview: true,
			refresh: true,
			narrow: true,
			exceptions: exceptions.length,
		})
	);
} finally {
	if (socket?.readyState === WebSocket.OPEN) {
		try {
			await evaluate(`(async()=>{
			window.__iconsController?.destroy();
			window.__iconsHost?.remove();
			if(window.__originalPrompt)window.prompt=window.__originalPrompt;
			if(window.__originalConfirm)window.confirm=window.__originalConfirm;
			const fs=window.__iconsFS;
			if(fs){
				const guestFs=await import('/src/dom/fsPromises.ts');
					for(const name of ['${prefix}', '${prefix}.txt', '${prefix}-renamed.txt', '${prefix}-external.txt', '${prefix}-cross.txt', '${prefix}-trash.txt', '${prefix}-keyboard.txt']){
					const path='/home/user/Desktop/'+name;
					try{if(await fs.exists(path))await guestFs.rm(path,{recursive:true});}catch(error){console.warn('fixture cleanup error',name,error);}
				}
			}
			try{
				const key='vibeos.desktop.icon-positions.v1';
				const positions=JSON.parse(localStorage.getItem(key) || '{}');
				for(const name of Object.keys(positions))if(name.startsWith('${prefix}'))delete positions[name];
				localStorage.setItem(key,JSON.stringify(positions));
			}catch{}
			return true;
		})()`);
		} catch (error) {
			console.error('CLEANUP_FAILURE', String(error));
		}
	}
	if (socket) socket.close();
	if (page) await fetch(endpoint + '/json/close/' + page.id).catch(() => {});
}

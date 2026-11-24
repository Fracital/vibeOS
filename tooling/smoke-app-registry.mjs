// The applications folder: the desktop entry parser, the generated
// /usr/share/applications on the kernel file system, the XFCE menu built from
// it, launching from the HTML Applications Menu, the user folder an install
// writes, and the vibeos-open command.
//
// Usage: node tooling/smoke-app-registry.mjs [base url]
// VIBEOS_REGISTRY_CDP_PORT picks the Chromium debugging port (default 9473).
// VIBEOS_LITE=1 expects the lite build (no native entries); otherwise the
// native session's upstream files must be there and one native program is
// launched from the menu. A built page (astro preview of dist/ or dist-lite/)
// has no /src modules, so the steps that import them are skipped there.
import assert from 'node:assert/strict';
import { launchBrowser, openPage, pause } from './cdp-browser.mjs';

const base = (process.argv[2] ?? process.env.VIBEOS_URL ?? 'http://127.0.0.1:4321/').replace(/\/?$/, '/');
const port = Number(process.env.VIBEOS_REGISTRY_CDP_PORT ?? 9473);
const lite = process.env.VIBEOS_LITE === '1';
let passes = 0;
const pass = (message) => {
	passes++;
	console.log('PASS ' + message);
};

// the page's own instance of a source module (the dev server adds ?t= to
// modules changed since it started; importing the bare path would make a copy)
const moduleExpression = (name) =>
	`import(performance.getEntriesByType('resource').map(e=>e.name).find(u=>u.includes('/src/dom/${name}.ts'))??'/src/dom/${name}.ts')`;

// every app id the Applications Menu reached before the registry, by where
// it is now; the native ones only in the full build
const reachableBefore = [
	'settings-manager', 'settings-appearance', 'settings-desktop', 'settings-panel', 'settings-window-manager',
	'settings-keyboard', 'settings-editor', 'settings-about', 'settings', 'wallpaper-picker', 'mouse', 'welcome',
	'emulator', 'emulator-windows95', 'nsvg', 'chrome-canvas', 'browser', 'cpaitc', 'duckduckgo', 'bing',
	'text-editor', 'file-manager', 'terminal', 'js-terminal', 'app-manager', 'wasm-app-manager', 'wasm-counter',
	'wasm-hello', 'windowtest', 'transcript', 'markdown', 'game-2048', 'game-tetris', 'game-breakout',
	'vm-bootchess', 'vm-bootrogue', 'vm-dino', 'vm-doof', 'vm-floppybird', 'vm-invaders', 'vm-pillman', 'vm-tetros',
	'doc-licence', 'doc-readme',
].map((id) => `vibeos-${id}.desktop`);
const nativeBefore = [
	'vibeos-native-gtk.desktop', 'vibeos-native-panel.desktop', 'vibeos-native-xfce-session.desktop',
	'vibeos-native-xfce-desktop.desktop', 'vibeos-native-xfdesktop.desktop', 'thunar.desktop',
	'org.xfce.mousepad.desktop', 'xfce4-terminal.desktop', 'xfce4-appfinder.desktop',
	'xfce4-settings-manager.desktop', 'xfce4-notifyd-config.desktop', 'vibeos-test-notification.desktop',
];

const browser = await launchBrowser(port, 'registry');
try {
	const page = await openPage(browser.endpoint, { width: 1280, height: 800 });
	await page.goto(base);
	await page.waitFor('!!document.querySelector(".vo-panel")', 'desktop');
	await page.eval("localStorage.clear();localStorage.setItem('vibeos.welcome.showOnBoot.v1','false');true");
	await page.goto(base);
	await page.waitFor('!!window.vibeosApps && !!document.querySelector(".vo-applications")', 'window.vibeosApps', 60000);
	await page.eval('window.vibeosApps.synced().then(()=>true)');
	if (!lite)
		await page.waitFor(
			"window.vibeosApps.list().some(e=>e.id==='thunar.desktop')",
			"the native session's desktop files",
			60000
		);
	await page.eval('window.vibeosApps.synced().then(()=>true)');
	// a built page (dist/, dist-lite/) has no /src modules: the steps that need
	// the parser or the kernel module are the dev server's, and the folder comes
	// from window.vibeosApps.folder ()
	const dev = await page.eval("performance.getEntriesByType('resource').some(e=>e.name.includes('/src/dom/'))");
	if (!dev) console.log('NOTE built page: the parser, install, dropped file and vibeos-open steps need the dev server and are skipped');

	// 1. the parser
	if (dev) {
	const parsed = await page.eval(`(async()=>{
		const d=await ${moduleExpression('desktopEntry')};
		const text=[
			'# a comment',
			'[Desktop Entry]',
			'Version=1.5',
			'Type=Application',
			'Name=Plain',
			'Name[de]=Deutsch',
			'Name[de_DE]=Deutschland',
			'Name[sr@latin]=Latinica',
			'GenericName=Editor',
			'Comment=one\\\\ntwo\\\\ttab\\\\sspace\\\\\\\\back\\\\rret',
			'Keywords=a\\\\;b;c;',
			'Categories=Utility;Development;',
			'Exec="/usr/bin/my app" --name %c %i --file %f --all %F --uri %u --loc %k 100%%',
			'Icon=accessories-text-editor',
			'Terminal=false',
			'NoDisplay=true',
			'OnlyShowIn=XFCE;',
			'Actions=new;',
			'',
			'[Desktop Action new]',
			'Name=New Window',
			'Exec=prog --new',
		].join('\\n');
		const entry=locale=>d.desktopEntryFromText('test.desktop','/usr/share/applications/test.desktop',text,locale);
		const c=entry('C');
		const context={name:c.name,icon:c.icon,location:c.path};
		return {
			names:['C','de_DE.UTF-8','de_AT','sr_RS@latin','fr'].map(l=>entry(l).name),
			comment:c.comment,
			keywords:c.keywords,
			categories:c.categories,
			flags:[c.type,c.terminal,c.noDisplay,c.onlyShowIn],
			argv:c.argv,
			none:d.expandExec(c.argv,[],context),
			many:d.expandExec(c.argv,['/home/user/a b.txt','file:///tmp/c%20d.txt'],context),
			actions:c.actions.map(a=>[a.id,a.name,a.exec]),
			reserved:d.parseExec('prog ; rm -rf'),
			unterminated:d.parseExec('"prog'),
			quoted:d.parseExec('a "b \\\\"c\\\\" \\\\$d" e'),
			list:d.splitList('a\\\\;b;c;'),
			joined:d.joinList(['x\\ny;z','w']),
			roundTrip:d.unescapeValue(d.escapeValue(' lead\\ttab\\\\slash')),
			locales:d.localeVariants('de_DE.UTF-8@euro'),
			id:d.desktopFileId('kde/konsole.desktop'),
		};
	})()`);
	assert.deepEqual(parsed.names, ['Plain', 'Deutschland', 'Deutsch', 'Latinica', 'Plain']);
	assert.equal(parsed.comment, 'one\ntwo\ttab space\\back\rret');
	assert.deepEqual(parsed.keywords, ['a;b', 'c']);
	assert.deepEqual(parsed.categories, ['Utility', 'Development']);
	assert.deepEqual(parsed.flags, ['Application', false, true, ['XFCE']]);
	assert.deepEqual(parsed.argv, ['/usr/bin/my app', '--name', '%c', '%i', '--file', '%f', '--all', '%F', '--uri', '%u', '--loc', '%k', '100%%']);
	assert.deepEqual(parsed.none, ['/usr/bin/my app', '--name', 'Plain', '--icon', 'accessories-text-editor', '--file', '--all', '--uri', '--loc', '/usr/share/applications/test.desktop', '100%']);
	assert.deepEqual(parsed.many, [
		'/usr/bin/my app', '--name', 'Plain', '--icon', 'accessories-text-editor',
		'--file', '/home/user/a b.txt',
		'--all', '/home/user/a b.txt', '/tmp/c d.txt',
		'--uri', 'file:///home/user/a%20b.txt',
		'--loc', '/usr/share/applications/test.desktop', '100%',
	]);
	assert.deepEqual(parsed.actions, [['new', 'New Window', 'prog --new']]);
	assert.equal(parsed.reserved, null);
	assert.equal(parsed.unterminated, null);
	assert.deepEqual(parsed.quoted, ['a', 'b "c" $d', 'e']);
	assert.deepEqual(parsed.list, ['a;b', 'c']);
	assert.equal(parsed.joined, 'x\\ny\\;z;w;');
	assert.equal(parsed.roundTrip, ' lead\ttab\\slash');
	assert.deepEqual(parsed.locales, ['de_DE@euro', 'de_DE', 'de@euro', 'de']);
	assert.equal(parsed.id, 'kde-konsole.desktop');
	pass('desktop entry parser: escapes (\\n \\t \\s \\\\ \\r \\;), locale keys (de_DE, de, sr@latin), Exec quoting and reserved characters, field codes %f %F %u %U %i %c %k %%, actions, desktop file ids');
	}

	// 2. the folder on the kernel file system
	const folder = dev ? await page.eval(`(async()=>{
		const kernel=await (await ${moduleExpression('kernel')}).getKernel();
		const fs=kernel.fs;
		const system=(await fs.readdir('/usr/share/applications')).sort();
		const user=(await fs.exists('/home/user/.local/share/applications'))?(await fs.readdir('/home/user/.local/share/applications')):null;
		const read=async p=>{try{return await fs.readFile(p,'utf8')}catch(e){return null}};
		const list=window.vibeosApps.list();
		const mismatched=[];
		for(const e of list.filter(e=>e.path.startsWith('/usr/share/applications/'))){
			const disk=await read(e.path);
			if(disk!==window.vibeosApps.desktopFile(e.id))mismatched.push(e.id);
		}
		return {
			system,user,mismatched,
			terminal:await read('/usr/share/applications/vibeos-terminal.desktop'),
			menu:(await read('/etc/xdg/menus/xfce-applications.menu'))?.length??0,
			directories:(await fs.readdir('/usr/share/desktop-directories')).sort(),
			count:list.length,
		};
	})()`) : await page.eval(`(()=>{
		const files=window.vibeosApps.folder();
		const names=dir=>Object.keys(files).filter(p=>p.startsWith(dir+'/')).map(p=>p.slice(dir.length+1)).sort();
		const list=window.vibeosApps.list();
		return {
			system:names('/usr/share/applications'),
			user:names('/home/user/.local/share/applications'),
			mismatched:list.filter(e=>e.path in files&&files[e.path]!==window.vibeosApps.desktopFile(e.id)).map(e=>e.id),
			terminal:files['/usr/share/applications/vibeos-terminal.desktop']??null,
			menu:files['/etc/xdg/menus/xfce-applications.menu']?.length??0,
			directories:names('/usr/share/desktop-directories'),
			count:list.length,
		};
	})()`);
	assert.ok(folder.user, 'the user applications folder exists');
	assert.deepEqual(folder.mismatched, [], 'files on disk differ from the registry');
	assert.ok(folder.terminal?.includes('\nExec=vibeos-open terminal\n'), 'vibeos-terminal.desktop runs vibeos-open: ' + folder.terminal);
	assert.ok(folder.terminal.includes('\nCategories=System;TerminalEmulator;\n'));
	assert.ok(folder.terminal.startsWith('[Desktop Entry]\n'));
	for (const id of [...reachableBefore, 'xfce4-terminal-emulator.desktop', 'xfce4-file-manager.desktop', 'xfce4-web-browser.desktop', 'xfce4-session-logout.desktop'])
		assert.ok(folder.system.includes(id), 'missing ' + id);
	for (const id of nativeBefore.filter((id) => !id.startsWith('vibeos-native-')))
		assert.equal(folder.system.includes(id), !lite, (lite ? 'lite build has ' : 'full build lacks ') + id);
	assert.ok(folder.menu > 1000, 'the XFCE menu file');
	assert.ok(folder.directories.includes('xfce-accessories.directory') && folder.directories.includes('xfce-settings.directory'));
	pass(`/usr/share/applications ${dev ? 'on the kernel file system' : '(window.vibeosApps.folder ())'} holds ${folder.system.length} files that match the registry (${lite ? 'no native files' : 'with the native session\'s upstream files'}), plus /etc/xdg/menus/xfce-applications.menu and ${folder.directories.length} .directory files`);

	// 3. the menu tree (garcon's xfce-applications.menu layout)
	const menu = await page.eval('window.vibeosApps.menu()');
	const shape = menu.items.map((item) => (typeof item === 'string' ? item : item.name));
	// the lite build has no program for Run Program... (xfce4-appfinder
	// --collapsed) or About Xfce (xfce4-about), and garcon drops the separator
	// that would then lead the menu
	assert.deepEqual(shape, [
		...(lite ? [] : ['xfce4-run.desktop', '---']),
		'xfce4-terminal-emulator.desktop', 'xfce4-file-manager.desktop', 'xfce4-web-browser.desktop', '---',
		'Settings', '---',
		'Accessories', 'Development', 'Games', 'Graphics', 'Internet', 'Office', 'Other', 'System', '---',
		...(lite ? [] : ['xfce4-about.desktop']), 'xfce4-session-logout.desktop',
	]);
	const inMenu = new Set();
	const collect = (node) => {
		for (const item of node.items) {
			if (typeof item === 'string') {
				if (item !== '---') inMenu.add(item);
			} else collect(item);
		}
	};
	collect(menu);
	const unreachable = [...reachableBefore, ...(lite ? [] : nativeBefore)].filter((id) => !inMenu.has(id));
	assert.deepEqual(unreachable, [], 'apps the old menu reached and the new one does not');
	if (lite) assert.ok(![...inMenu].some((id) => nativeBefore.includes(id)), 'native entries in the lite menu');
	const domIds = await page.eval(`[...new Set([...document.querySelectorAll('.vo-application-menu .vo-menu-item[data-desktop-id]')].map(n=>n.dataset.desktopId))]`);
	assert.deepEqual([...domIds].sort(), [...inMenu].sort(), 'the HTML Applications Menu shows the registry menu');
	pass(`menu tree: ${shape.join(' | ')}; all ${reachableBefore.length + (lite ? 0 : nativeBefore.length)} apps the old menu reached are in it; the HTML menu shows the same ${inMenu.size} entries`);

	// 4. a vibeOS app from the HTML Applications Menu, with the mouse
	const clickMenu = async (path) => {
		const launcher = await page.center('.vo-applications');
		await page.click(launcher.x, launcher.y);
		await page.waitFor('!document.querySelector(".vo-application-menu").hidden', 'the open menu');
		for (const label of path) {
			const point = await page.center('.vo-application-menu .vo-menu-item > span', label);
			assert.ok(point, 'menu item ' + label);
			await page.click(point.x, point.y);
			await pause(150);
		}
	};
	const windowsBefore = await page.eval('document.querySelectorAll(".vo-window").length');
	await clickMenu(['Games', '2048']);
	const game = await page.waitFor(
		`[...document.querySelectorAll('.vo-window')].map(w=>w.getAttribute('aria-label')).find(l=>/2048/.test(l??''))??null`,
		'the 2048 window',
		20000
	);
	assert.equal(await page.eval('document.querySelector(".vo-application-menu").hidden'), true, 'the menu closes after a launch');
	assert.equal(await page.eval('document.querySelectorAll(".vo-window").length'), windowsBefore + 1);
	pass(`Applications > Games > 2048 (vibeos-game-2048.desktop, Exec=vibeos-open game-2048) opened "${game}"`);

	// 5. a native program from the same menu (full build)
	if (!lite) {
		await clickMenu(['Accessories', 'Mousepad']);
		const native = await page.waitFor(
			`(()=>{const w=[...document.querySelectorAll('.vo-window')].find(w=>/mousepad/i.test(w.dataset.appId??'')||/Mousepad/.test(w.getAttribute('aria-label')??''));return w?{appId:w.dataset.appId,title:w.getAttribute('aria-label')}:null})()`,
			'the Mousepad window',
			180000
		);
		const exec = await page.eval("window.vibeosApps.list().find(e=>e.id==='org.xfce.mousepad.desktop')?.exec");
		pass(`Applications > Accessories > Mousepad (org.xfce.mousepad.desktop, Exec=${exec}) ran the native program: window "${native.title}" (${native.appId})`);
	}

	// 6. an install writes a user desktop file, an uninstall removes it
	if (dev) {
	const installed = await page.eval(`(async()=>{
		const wasm=await ${moduleExpression('wasmApps')};
		const kernel=await (await ${moduleExpression('kernel')}).getKernel();
		const app=await wasm.installWasmApp('/wasm-apps/counter/manifest.json');
		const path='/home/user/.local/share/applications/vibeos-wasm-'+app.id+'.desktop';
		const deadline=Date.now()+15000;
		while(!(await kernel.fs.exists(path))&&Date.now()<deadline)await new Promise(r=>setTimeout(r,100));
		const text=await kernel.fs.readFile(path,'utf8');
		await new Promise(r=>setTimeout(r,400));
		const listed=window.vibeosApps.list().find(e=>e.path===path);
		const menu=JSON.stringify(window.vibeosApps.menu());
		const dom=!!document.querySelector('.vo-application-menu .vo-menu-item[data-desktop-id="vibeos-wasm-'+app.id+'.desktop"]');
		wasm.uninstallWasmApp(app.id);
		const gone=Date.now()+15000;
		while((await kernel.fs.exists(path))&&Date.now()<gone)await new Promise(r=>setTimeout(r,100));
		await new Promise(r=>setTimeout(r,400));
		return {path,text,listed:!!listed,inMenu:menu.includes('vibeos-wasm-'+app.id+'.desktop'),dom,removed:!(await kernel.fs.exists(path)),afterList:window.vibeosApps.list().some(e=>e.path===path)};
	})()`);
	assert.ok(installed.text.includes('\nExec=vibeos-open wasm-wasm_counter\n'), installed.text);
	assert.deepEqual([installed.listed, installed.inMenu, installed.dom, installed.removed, installed.afterList], [true, true, true, true, false]);
	pass(`installing a WASM app wrote ${installed.path} (Exec=vibeos-open wasm-wasm_counter), which the menu showed; uninstalling removed the file and the entry`);

	// a desktop file dropped into the user folder by hand shows up too
	const dropped = await page.eval(`(async()=>{
		const kernel=await (await ${moduleExpression('kernel')}).getKernel();
		const path='/home/user/.local/share/applications/smoke-markdown.desktop';
		await kernel.fs.writeFile(path,'[Desktop Entry]\\nType=Application\\nName=Smoke Notes\\nExec=vibeos-open markdown\\nCategories=Office;\\n');
		const deadline=Date.now()+10000;
		while(!window.vibeosApps.list().some(e=>e.id==='smoke-markdown.desktop')&&Date.now()<deadline)await new Promise(r=>setTimeout(r,100));
		const seen=JSON.stringify(window.vibeosApps.menu()).includes('smoke-markdown.desktop');
		await kernel.fs.rm(path);
		const gone=Date.now()+10000;
		while(window.vibeosApps.list().some(e=>e.id==='smoke-markdown.desktop')&&Date.now()<gone)await new Promise(r=>setTimeout(r,100));
		return {seen,gone:!window.vibeosApps.list().some(e=>e.id==='smoke-markdown.desktop')};
	})()`);
	assert.deepEqual(dropped, { seen: true, gone: true });
	pass('a .desktop file written to ~/.local/share/applications appears in Office and leaves when removed');

	// 7. vibeos-open as a program of the kernel's process manager
	const command = await page.eval(`(async()=>{
		const kernel=await (await ${moduleExpression('kernel')}).getKernel();
		const list=await kernel.execFile('/bin/vibeos-open',['--list']);
		const bad=await kernel.execFile('/bin/vibeos-open',['no-such-app']);
		const before=document.querySelectorAll('.vo-window').length;
		const open=await kernel.execFile('/bin/vibeos-open',['markdown']);
		await new Promise(r=>setTimeout(r,800));
		return {list:list.stdout,listCode:list.exitCode,bad:[bad.exitCode,bad.stderr],open:open.exitCode,windows:document.querySelectorAll('.vo-window').length-before};
	})()`);
	assert.equal(command.listCode, 0);
	assert.ok(command.list.split('\n').includes('terminal\tTerminal'), command.list);
	assert.equal(command.bad[0], 1);
	assert.match(command.bad[1], /no application/);
	assert.deepEqual([command.open, command.windows], [0, 1]);
	pass(`/bin/vibeos-open: --list prints ${command.list.trim().split('\n').length} app ids, an unknown id exits 1, "vibeos-open markdown" opened a window`);
	}

	// the JavaScript API
	assert.equal(await page.eval("window.vibeosApps.open('text-editor')"), true);
	assert.equal(await page.eval("window.vibeosApps.launch('vibeos-markdown.desktop')"), true);
	assert.equal(await page.eval("window.vibeosApps.open('no-such-app')"), false);
	pass('window.vibeosApps.open and launch start apps by id and desktop file id');

	assert.deepEqual(page.errors, [], 'page exceptions');
	await page.close();
	console.log(`smoke-app-registry: ${passes} PASS`);
} finally {
	await browser.close();
}
process.exit(0);

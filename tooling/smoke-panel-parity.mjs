// The HTML panels against the native xfce4-panel at the same viewport: both
// read upstream's default.xml (public/native/xfce-panel/xfce4-panel-default.xml),
// so they must agree on the panel windows, the plugin order and types, and
// where the panel content is drawn.
//
// Tolerances: panel window rectangles within 1 px. Content is compared by
// screenshot columns that differ from the panel background: every native
// content run's center must lie within 6 px of a legacy run and the reverse.
// Six pixels absorbs the font difference (STYLE.md fonts against the native
// DejaVu Sans) and icon artwork drawn inside the same button box.
//
// Usage: node tooling/smoke-panel-parity.mjs [base url]
// VIBEOS_PARITY_CDP_PORT picks the Chromium debugging port (default 9472).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, openPage, decodePng, pause } from './cdp-browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const base = (process.argv[2] ?? process.env.VIBEOS_URL ?? 'http://127.0.0.1:4321/').replace(/\/?$/, '/');
const port = Number(process.env.VIBEOS_PARITY_CDP_PORT ?? 9472);
const shots = process.env.VIBEOS_PARITY_SHOTS ?? '';
const rectTolerance = 1;
const contentTolerance = 6;
const view = { width: 1280, height: 800 };
let passes = 0;
const pass = (message) => {
	passes++;
	console.log('PASS ' + message);
};

// the panels, their plugin ids and plugin types from upstream's default.xml
const readDefaultLayout = () => {
	const xml = fs.readFileSync(path.join(root, 'public/native/xfce-panel/xfce4-panel-default.xml'), 'utf8');
	const block = (name) => {
		const start = xml.indexOf(`<property name="${name}"`);
		assert.ok(start >= 0, 'default.xml has no ' + name);
		let depth = 0;
		const tag = /<(\/?)property\b[^>]*?(\/?)>/g;
		tag.lastIndex = start;
		for (let match; (match = tag.exec(xml)); ) {
			if (match[1]) depth--;
			else if (!match[2]) depth++;
			if (depth === 0) return xml.slice(start, tag.lastIndex);
		}
		throw Error('unterminated ' + name);
	};
	const ints = (text) => [...text.matchAll(/<value type="int" value="(\d+)"\/>/g)].map((match) => Number(match[1]));
	const panelsBlock = block('panels');
	const panels = ints(panelsBlock.slice(0, panelsBlock.indexOf('<property name="', 10)));
	const plugins = block('plugins');
	return panels.map((id) => ({
		id,
		plugins: ints(block(`panel-${id}`).slice(block(`panel-${id}`).indexOf('plugin-ids'))).map((plugin) => {
			const type = new RegExp(`<property name="plugin-${plugin}" type="string" value="([^"]+)"`).exec(plugins);
			assert.ok(type, 'default.xml has no type for plugin-' + plugin);
			return type[1];
		}),
	}));
};

// columns of RECT that differ from the panel background, as [start, end] runs
const contentRuns = (image, rect) => {
	const counts = new Map();
	for (let y = rect.y + 2; y < rect.y + rect.height - 2; y++)
		for (let x = rect.x + 2; x < rect.x + rect.width - 2; x++) {
			const key = image.pixel(x, y).join(',');
			counts.set(key, (counts.get(key) ?? 0) + 1);
		}
	const background = [...counts].sort((a, b) => b[1] - a[1])[0][0].split(',').map(Number);
	const runs = [];
	let start = -1;
	for (let x = rect.x; x <= rect.x + rect.width; x++) {
		let hit = false;
		if (x < rect.x + rect.width)
			for (let y = rect.y + 1; y < rect.y + rect.height - 1 && !hit; y++) {
				const pixel = image.pixel(x, y);
				hit = Math.abs(pixel[0] - background[0]) + Math.abs(pixel[1] - background[1]) + Math.abs(pixel[2] - background[2]) > 60;
			}
		if (hit && start < 0) start = x;
		if (!hit && start >= 0) {
			runs.push([start, x - 1]);
			start = -1;
		}
	}
	return { background, runs };
};
const covered = (center, runs) => runs.some(([start, end]) => center >= start - contentTolerance && center <= end + contentTolerance);
const offenders = (from, to) =>
	from.filter(([start, end]) => !covered((start + end) / 2, to)).map((run) => run.join('-'));

const browser = await launchBrowser(port, 'parity');
try {
	const layout = readDefaultLayout();
	assert.deepEqual(
		layout.map((panel) => panel.id),
		[1, 2]
	);

	// the native panel: DOCK toplevels of the broadway display
	const native = await openPage(browser.endpoint, view);
	await native.goto(base + 'native/xfce-panel/index.html?fresh=1&demo=0');
	const toplevels =
		'(window.vibeosDaemon?JSON.parse(window.vibeosDaemon.UTF8ToString(window.vibeosDaemon._broadway_wasm_toplevels_json())):[])' +
		".filter(t=>t.title==='xfce4-panel'&&t.type_hint===6&&t.visible).sort((a,b)=>a.y-b.y).map(t=>({x:t.x,y:t.y,width:t.width,height:t.height}))";
	let nativePanels = await native.waitFor(toplevels, 'native panels', 90000, (value) => Array.isArray(value) && value.length === 2 && value[0].y === 0);
	// the plugins pack after the windows map; wait until the geometry and the
	// drawn content stop changing
	let previous = '';
	for (let attempt = 0; attempt < 40; attempt++) {
		await pause(500);
		nativePanels = await native.eval(toplevels);
		const image = decodePng(await native.screenshot());
		const signature = JSON.stringify([nativePanels, nativePanels.map((rect) => contentRuns(image, rect).runs.length)]);
		if (signature === previous) break;
		previous = signature;
	}
	const nativeImage = decodePng(await native.screenshot(shots && path.join(shots, 'parity-native.png')));
	await native.close();

	// the HTML panel, without the welcome window
	const legacy = await openPage(browser.endpoint, view);
	await legacy.goto(base);
	await legacy.waitFor('!!document.querySelector(".vo-panel")', 'legacy desktop');
	await legacy.eval("localStorage.clear();localStorage.setItem('vibeos.welcome.showOnBoot.v1','false');true");
	await legacy.goto(base);
	await legacy.waitFor('document.querySelectorAll(".vo-panel:not([hidden])").length===2', 'legacy panels', 60000);
	const legacyState = `[...document.querySelectorAll('.vo-panel:not([hidden])')].map(p=>{const r=p.getBoundingClientRect();return {id:Number(p.dataset.panelId),x:r.x,y:r.y,width:r.width,height:r.height,borders:p.dataset.borders,plugins:[...p.querySelectorAll(':scope > .vo-panel-plugin')].map(n=>n.dataset.pluginType)}}).sort((a,b)=>a.y-b.y)`;
	await legacy.waitFor('document.fonts.status==="loaded"', 'fonts');
	await pause(1500);
	const legacyPanels = await legacy.eval(legacyState);
	const legacyImage = decodePng(await legacy.screenshot(shots && path.join(shots, 'parity-legacy.png')));

	assert.equal(nativePanels.length, 2, 'native panel count');
	assert.equal(legacyPanels.length, layout.length, 'legacy panel count');
	pass(`both show ${layout.length} panels, as default.xml lists`);

	for (const [index, panel] of layout.entries())
		assert.deepEqual(legacyPanels[index].plugins, panel.plugins, `panel-${panel.id} plugin types`);
	pass('legacy plugin order and types follow default.xml: ' + layout.map((panel) => `panel-${panel.id} [${panel.plugins.join(', ')}]`).join('; '));

	const report = [];
	for (const [index, rect] of nativePanels.entries()) {
		const ours = legacyPanels[index];
		for (const key of ['x', 'y', 'width', 'height'])
			assert.ok(
				Math.abs(ours[key] - rect[key]) <= rectTolerance,
				`panel-${ours.id} ${key}: legacy ${ours[key]}, native ${rect[key]}`
			);
		report.push(`panel-${ours.id} native ${rect.x},${rect.y} ${rect.width}x${rect.height} legacy ${ours.x},${ours.y} ${ours.width}x${ours.height}`);
	}
	pass('panel windows within ' + rectTolerance + ' px: ' + report.join('; '));

	for (const [index, rect] of nativePanels.entries()) {
		const ours = legacyPanels[index];
		const nativeRuns = contentRuns(nativeImage, rect);
		const legacyRuns = contentRuns(legacyImage, { x: Math.round(ours.x), y: Math.round(ours.y), width: Math.round(ours.width), height: Math.round(ours.height) });
		assert.deepEqual(legacyRuns.background, nativeRuns.background, `panel-${ours.id} background`);
		const missing = offenders(nativeRuns.runs, legacyRuns.runs);
		const extra = offenders(legacyRuns.runs, nativeRuns.runs);
		assert.deepEqual(missing, [], `panel-${ours.id} native content without legacy content within ${contentTolerance} px`);
		assert.deepEqual(extra, [], `panel-${ours.id} legacy content without native content within ${contentTolerance} px`);
		pass(
			`panel-${ours.id} background rgb(${nativeRuns.background}) and content within ${contentTolerance} px: native ${nativeRuns.runs.map((run) => run.join('-')).join(' ')} | legacy ${legacyRuns.runs.map((run) => run.join('-')).join(' ')}`
		);
	}

	// the 1px border of shade (background, 0.7) on the sides away from the screen edge
	const borderPixels = (image, panels) => [
		image.pixel(640, panels[0].y + panels[0].height - 1).join(','),
		image.pixel(640, panels[1].y).join(','),
		image.pixel(panels[1].x, panels[1].y + 10).join(','),
		image.pixel(panels[1].x + panels[1].width - 1, panels[1].y + 10).join(','),
	];
	assert.deepEqual(
		borderPixels(legacyImage, legacyPanels.map((panel) => ({ x: Math.round(panel.x), y: Math.round(panel.y), width: Math.round(panel.width), height: Math.round(panel.height) }))),
		borderPixels(nativeImage, nativePanels)
	);
	assert.deepEqual(
		legacyPanels.map((panel) => panel.borders),
		['bottom', 'top right left']
	);
	pass('panel borders match: ' + borderPixels(nativeImage, nativePanels).join(' / '));

	// each application appears once: the dock's launchers are distinct,
	// resolved desktop files, and a running window goes to the tasklist
	// without adding another launcher
	const launchers = `[...document.querySelectorAll('.vo-panel .vo-panel-plugin[data-plugin-type=launcher]')].map(n=>({id:n.dataset.pluginId,label:n.querySelector('.vo-launcher-button')?.getAttribute('aria-label'),icon:n.querySelector('.vo-launcher-button img')?.getAttribute('src'),arrow:!n.querySelector('.vo-launcher-arrow')?.hidden,visible:n.querySelector('.vo-launcher-arrow')?getComputedStyle(n.querySelector('.vo-launcher-arrow')).display:'none'}))`;
	const before = await legacy.eval(launchers);
	assert.equal(before.length, 4, 'four launchers');
	assert.equal(new Set(before.map((item) => item.label)).size, before.length, 'duplicate launcher names: ' + JSON.stringify(before));
	assert.equal(new Set(before.map((item) => item.icon)).size, before.length, 'duplicate launcher icons: ' + JSON.stringify(before));
	assert.deepEqual(
		before.map((item) => [item.arrow, item.visible]),
		before.map(() => [false, 'none']),
		'a single item launcher shows no arrow'
	);
	const items = await legacy.eval(
		`(async()=>{const {xfconf}=await import('/src/dom/xfconf.ts');const ids=xfconf.getProperty('xfce4-panel','/panels').flatMap(p=>xfconf.getProperty('xfce4-panel','/panels/panel-'+p+'/plugin-ids'));` +
			`return {types:ids.map(id=>xfconf.getProperty('xfce4-panel','/plugins/plugin-'+id)),items:ids.filter(id=>xfconf.getProperty('xfce4-panel','/plugins/plugin-'+id)==='launcher').map(id=>xfconf.getProperty('xfce4-panel','/plugins/plugin-'+id+'/items'))}})()`
	);
	assert.ok(!items.types.includes('docklike'), 'no Docklike taskbar in the default layout');
	assert.deepEqual(items.items, [
		['xfce4-terminal-emulator.desktop'],
		['xfce4-file-manager.desktop'],
		['xfce4-web-browser.desktop'],
		['xfce4-appfinder.desktop'],
	]);
	assert.equal(new Set(items.items.flat()).size, 4);
	pass('no duplicate launcher icons: ' + before.map((item) => item.label).join(', '));

	const terminal = await legacy.center('.vo-panel-plugin[data-plugin-type=launcher] .vo-launcher-button[aria-label="Terminal Emulator"]');
	assert.ok(terminal, 'Terminal Emulator launcher');
	await legacy.click(terminal.x, terminal.y);
	const tasks = await legacy.waitFor(
		`[...document.querySelectorAll('.vo-panel .vo-tasklist-button')].map(n=>n.textContent.trim())`,
		'terminal in the tasklist',
		30000,
		(value) => Array.isArray(value) && value.length === 1
	);
	const after = await legacy.eval(launchers);
	assert.deepEqual(
		after.map((item) => item.label),
		before.map((item) => item.label)
	);
	assert.equal(await legacy.eval('document.querySelectorAll(".vo-panel .vo-docklike").length'), 0);
	pass(`a launched terminal shows once, in the tasklist (${JSON.stringify(tasks)}), and the launchers stay ${after.length}`);

	// a saved Docklike layout from before is migrated to the default, once
	const oldLayout = `JSON.stringify({version:1,values:{'xfce4-panel':{'/panels':[0],'/panels/panel-0/position':'p=8;x=0;y=0','/panels/panel-0/plugin-ids':[1,20,8],'/plugins/plugin-20':'docklike','/plugins/plugin-1/button-title':'Start'}}})`;
	await legacy.eval(`localStorage.removeItem('vibeos.xfconf.panel-layout.v2');localStorage.setItem('vibeos.xfconf.v1',${oldLayout});true`);
	await legacy.goto(base);
	await legacy.waitFor('document.querySelectorAll(".vo-panel:not([hidden])").length===2', 'migrated panels', 60000);
	await pause(800);
	const migrated = await legacy.eval(legacyState);
	assert.deepEqual(
		migrated.map((panel) => panel.plugins),
		layout.map((panel) => panel.plugins)
	);
	assert.equal(await legacy.eval('document.querySelector(".vo-applications span")?.textContent'), 'Start');
	const stored = await legacy.eval("JSON.parse(localStorage.getItem('vibeos.xfconf.v1'))");
	assert.ok(!JSON.stringify(stored).includes('docklike'), 'the migrated layout is saved without Docklike');
	pass('a saved Docklike layout is migrated to the default layout, keeping the Applications Menu title');

	// the migration runs once: a Docklike plugin the user adds later stays
	await legacy.eval(`localStorage.setItem('vibeos.xfconf.v1',${oldLayout});true`);
	await legacy.goto(base);
	await legacy.waitFor('!!document.querySelector(".vo-panel .vo-panel-plugin[data-plugin-type=docklike]")', 'a Docklike layout made after the migration', 60000);
	pass('the migration runs once: a later Docklike layout is kept');

	assert.deepEqual(legacy.errors, [], 'legacy page exceptions');
	await legacy.close();
	console.log(`smoke-panel-parity: ${passes} PASS`);
} finally {
	await browser.close();
}
process.exit(0);

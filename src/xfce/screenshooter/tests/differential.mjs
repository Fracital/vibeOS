// Behavior differential: the same xfce4-screenshooter invocations against the
// 1.11.1 wasm build (native-screenshooter=0) and the JS port
// (native-screenshooter=1) in one built dist that carries both. Compares exit
// status, stdout, stderr, the rc file, xfconf XML and files written, and
// checks native captures against the page screenshot taken at that moment.
// The only rewritten bytes are the pid and wall clock in GLib warning lines.
// Usage: node differential.mjs <dist> <out> (under slot browser; Firefox
// headed under xvfb-run with SCREENSHOOTER_BROWSER=firefox SCREENSHOOTER_HEADED=1).
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { serve, openBrowser, bootDesktop, task, sessionExpr, pause, poll } from './support/browser.mjs';

const [distArg, outArg] = process.argv.slice(2);
assert.ok(distArg && outArg, 'usage: node differential.mjs <dist> <out>');
const browser = process.env.SCREENSHOOTER_BROWSER ?? 'chromium';
const scale = Number(process.env.SCREENSHOOTER_SCALE ?? 1);
const out = resolve(outArg, browser + '-' + scale + 'x');
await mkdir(out, {recursive: true});
const home = '/home/user', rcPath = home + '/.config/xfce4/xfce4-screenshooter', helpRc = home + '/.config/xfce4/help.rc';
const xfconfXml = home + '/.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-screenshooter.xml';
const shots = home + '/Pictures/differential';
const cli = (...args) => ['xfce4-screenshooter', ...args];
// kind: 'cli' cases must match byte for byte; 'capture' cases differ only by
// the wasm build's missing capture backend, which the report names.
const cases = [
	...[['-V'], ['--version'], ['-h'], ['--help'], ['-?'], ['--help-all'], ['--help-gtk'], ['--supported-formats'],
		['-x'], ['-fx'], ['--bogus'], ['-d'], ['--save'], ['-d', 'abc', '-f'], ['-d', '0x7fffffff1', '-f'], ['--delay='], ['-dd', '1', '2'],
		['--help=x'], ['--help-nothing'], ['-w', '-f'], ['-w', '-r'], ['-f', '-r'], ['-o', 'a', '-s', 'b'],
		['-o', 'a', '-c', '-d', '2', '-m', '-S', '-V'], ['-s', '/x', '-S', '-V'], ['--class=x', '--name', 'y', '-V'],
		['--display=browser', '-V'], ['--g-fatal-warnings', '-V'], ['--fullscreen=1', '-w'], ['--gtk-g-fatal-warnings', '-V'],
	].map(args => ({name: args.join(' ') || '(none)', kind: 'cli', argv: cli(...args)})),
	{name: 'invalid rc directory, -f -s', kind: 'capture', argv: cli('-f', '-s', shots + '/rc.png'), rc: 'screenshot_dir=file:///nowhere\nregion=3\n[Group]\nlast_user=u\n'},
	{name: '-f -s file', kind: 'capture', argv: cli('-f', '-s', shots + '/full.png'), readback: 'full'},
	{name: '-f -s directory', kind: 'capture', argv: cli('-f', '-s', shots + '/')},
	{name: '-f -m -s file', kind: 'capture', argv: cli('-f', '-m', '-s', shots + '/mouse.png'), readback: 'full-mouse'},
	{name: '-w -s file', kind: 'capture', argv: cli('-w', '-s', shots + '/window.png'), readback: 'window'},
	{name: '-w --no-border -s file', kind: 'capture', argv: cli('-w', '--no-border', '-s', shots + '/client.png'), readback: 'client'},
	{name: '-f -s jpg', kind: 'capture', argv: cli('-f', '-s', shots + '/full.jpg')},
	{name: '-f -s bmp', kind: 'capture', argv: cli('-f', '-s', shots + '/full.bmp')},
	{name: '-f -s missing folder', kind: 'capture', argv: cli('-f', '-s', '/nowhere/x.png'), steps: [{waitTitle: 'Error', optional: true}, {key: 'Enter'}]},
	{name: '-f -s sftp', kind: 'capture', argv: cli('-f', '-s', 'sftp://host/shots/x.png'), steps: [{waitTitle: 'Error', optional: true}, {key: 'Enter'}]},
	{name: '-f -c', kind: 'capture', argv: cli('-f', '-c')},
	{name: '-r Escape', kind: 'capture', argv: cli('-r'), steps: [{pause: 1500}, {key: 'Escape'}]},
	{name: '-r drag -s file', kind: 'capture', argv: cli('-r', '-s', shots + '/region.png'), steps: [{pause: 1500}, {drag: [100, 120, 300, 260]}], readback: 'region'},
	{name: 'dialog Escape', kind: 'cli', argv: cli(), steps: [{waitTitle: 'Screenshot'}, {key: 'Escape'}]},
	{name: 'dialog Cancel with rc', kind: 'cli', argv: cli(), rc: 'delay=4\nregion=2\nshow_mouse=0\nshow_border=0\naction=4\napp=gimp\n', steps: [{waitTitle: 'Screenshot'}, {key: 'Escape'}]},
	{name: 'dialog Down Enter', kind: 'capture', argv: cli(), steps: [{waitTitle: 'Screenshot'}, {key: 'ArrowDown'}, {key: 'Enter'}, {pause: 2500}, {waitTitle: 'Screenshot', optional: true}, {key: 'Escape'}]},
	{name: 'dialog F1 help', kind: 'cli', argv: cli(), steps: [{waitTitle: 'Screenshot'}, {key: 'F1'}, {waitTitle: 'Read the manual'}, {key: 'Escape'}, {pause: 500}, {waitTitle: 'Screenshot'}, {key: 'Escape'}]},
	// xfce4-keyboard-shortcuts /commands/default: Print, <Alt>Print, <Shift>Print
	{name: 'key Print', kind: 'key', press: ['PrintScreen'], steps: [{waitTitle: 'Screenshot'}, {key: 'Escape'}]},
	{name: 'key Shift+Print', kind: 'key', press: ['PrintScreen', ['Shift']], steps: [{pause: 1500}, {key: 'Escape'}]},
	{name: 'key Alt+Print', kind: 'key', press: ['PrintScreen', ['Alt']], steps: [{pause: 2500}, {waitTitle: 'Screenshot', optional: true}, {key: 'Escape'}]},
];
const server = await serve(distArg);
const results = {};
const xfdiff = s => s.replace(/\(xfce4-screenshooter:\d+\)/g, '(xfce4-screenshooter:PID)').replace(/ \d\d:\d\d:\d\d\.\d\d\d: /g, ' HH:MM:SS.mmm: ');
async function windows(page) {
	return JSON.parse(await page.eval(`JSON.stringify([...document.querySelectorAll('.vo-windows > .vo-window')].filter(w=>!w.hidden).map(w=>({title:w.getAttribute('aria-label')??'',active:w.classList.contains('vo-active'),rect:w.getBoundingClientRect().toJSON()})))`));
}
async function step(page, s) {
	if (s.pause) await pause(s.pause);
	if (s.waitTitle) {
		try { await poll(async () => (await windows(page)).some(w => w.title === s.waitTitle && w.active), 'window ' + s.waitTitle, s.optional ? 4000 : 20000); await pause(400); }
		catch (error) { if (!s.optional) throw error; }
	}
	if (s.key) { await page.key(s.key, s.modifiers ?? []); await pause(300); }
	if (s.drag) { await page.drag(...s.drag); await pause(300); }
}
const fsCall = (op, path, data) => `(${sessionExpr}).fs(${JSON.stringify(op)},${JSON.stringify(path)}${data === undefined ? '' : ',' + JSON.stringify(data)})`;
async function reset(page, c) {
	await task(page, `(async()=>{
		const s=${sessionExpr};
		for(const p of [${JSON.stringify(rcPath)},${JSON.stringify(helpRc)},${JSON.stringify(xfconfXml)}]){try{await s.fs('unlink',p);}catch{}}
		try{for(const n of await s.fs('list',${JSON.stringify(shots)}))await s.fs('unlink',${JSON.stringify(shots)}+'/'+n);}catch{}
		try{for(const n of await s.fs('list','/tmp'))if(/^Screenshot/.test(n)||n==='x.png')await s.fs('unlink','/tmp/'+n);}catch{}
		await s.fs('mkdir',${JSON.stringify(shots)});
		${c.rc ? `await s.fs('write',${JSON.stringify(rcPath)},${JSON.stringify(c.rc)});` : ''}
		return true;})()`, 'reset ' + c.name);
}
async function collect(page) {
	return task(page, `(async()=>{
		const s=${sessionExpr};const text=async p=>{try{return new TextDecoder().decode(await s.fs('read',p));}catch{return null;}};
		const files={};
		for(const dir of [${JSON.stringify(shots)},'/tmp']){
			let names=[];try{names=await s.fs('list',dir);}catch{}
			for(const n of names){
				if(dir==='/tmp'&&!/^Screenshot|^x\\.png$/.test(n))continue;
				const bytes=await s.fs('read',dir+'/'+n),st=await s.fs('stat',dir+'/'+n);
				let pixels=null;
				try{const bitmap=await createImageBitmap(new Blob([bytes]),{premultiplyAlpha:'none',colorSpaceConversion:'none'});const c=document.createElement('canvas');c.width=bitmap.width;c.height=bitmap.height;const x=c.getContext('2d');x.drawImage(bitmap,0,0);const d=x.getImageData(0,0,c.width,c.height).data;let h=2166136261;for(let i=0;i<d.length;i++)h=Math.imul(h^d[i],16777619);pixels={width:c.width,height:c.height,hash:(h>>>0).toString(16)};bitmap.close();}catch{}
				let sum=2166136261;for(const b of bytes)sum=Math.imul(sum^b,16777619);
				files[dir+'/'+n]={size:bytes.length,mode:(st.mode&0o777).toString(8),head:[...bytes.slice(0,4)],hash:(sum>>>0).toString(16),pixels};
			}
		}
		return {rc:await text(${JSON.stringify(rcPath)}),help:await text(${JSON.stringify(helpRc)}),xfconf:await text(${JSON.stringify(xfconfXml)}),files};})()`, 'collect');
}
// Exact RGB comparison of a saved PNG with the page screenshot over the same
// device-pixel rectangle.
async function readback(page, path, rect) {
	return task(page, `(async()=>{
		const s=${sessionExpr};const bytes=await s.fs('read',${JSON.stringify(path)});
		const decode=async blob=>{const b=await createImageBitmap(blob,{premultiplyAlpha:'none',colorSpaceConversion:'none'});const c=document.createElement('canvas');c.width=b.width;c.height=b.height;const x=c.getContext('2d');x.drawImage(b,0,0);b.close();return x.getImageData(0,0,c.width,c.height);};
		const saved=await decode(new Blob([bytes]));
		const live=await decode(await (await fetch(window.__screenshooterLive)).blob());
		const r=${JSON.stringify(rect)};
		if(saved.width!==r.width||saved.height!==r.height)return {error:'size '+saved.width+'x'+saved.height+' vs '+r.width+'x'+r.height};
		let differing=0,first=null;
		for(let y=0;y<r.height;y++)for(let x=0;x<r.width;x++){const a=(y*r.width+x)*4,b=((r.y+y)*live.width+r.x+x)*4;if(saved.data[a]!==live.data[b]||saved.data[a+1]!==live.data[b+1]||saved.data[a+2]!==live.data[b+2]){differing++;first??=[x,y];}}
		return {pixels:r.width*r.height,differing,first};})()`, 'readback ' + path, 120000);
}
async function runMode(mode) {
	const page = await openBrowser(browser, scale, {headed: process.env.SCREENSHOOTER_HEADED === '1'});
	const modeResults = [];
	try {
		await bootDesktop(page, server.origin + '/?display=worker&native-screenshooter=' + (mode === 'native' ? 1 : 0));
		for (const c of cases) {
			await reset(page, c);
			const id = 'diff' + modeResults.length;
			let before = null;
			if (c.readback && mode === 'native') {
				// the screen just before the capture; the CLI capture adds no window
				before = await windows(page);
				const shot = await page.shot();
				await page.eval(`window.__screenshooterLive='data:image/png;base64,${''}'+${JSON.stringify(shot)};true`);
			}
			if (c.kind === 'key') {
				if (browser === 'firefox') { modeResults.push({name: c.name, kind: c.kind, skipped: 'WebDriver has no PrintScreen key'}); continue; }
				await page.eval(`(()=>{window.${id}=null;const s=${sessionExpr};window.${id}Watch=setInterval(async()=>{const p=await s.processes();const own=p.filter(x=>x.name==='xfce4-screenshooter');if(own.length)window.${id}Seen=true;else if(window.${id}Seen){clearInterval(window.${id}Watch);window.${id}={status:'exited'};}},100);return true;})()`);
				await page.key(...c.press);
			} else await page.eval(`(()=>{window.${id}=null;(${sessionExpr}).spawnCapture(${JSON.stringify(c.argv)}).then(r=>{const d=new TextDecoder();window.${id}={status:r.status,stdout:d.decode(r.stdout),stderr:d.decode(r.stderr)};},e=>window.${id}={error:String(e)});return true;})()`);
			let stepError = null;
			try { for (const s of c.steps ?? []) await step(page, s); } catch (error) { stepError = error.message; }
			let result;
			try { result = JSON.parse(await poll(async () => { const v = await page.eval(`JSON.stringify(window.${id})`); return v === 'null' ? null : v; }, 'exit ' + c.name, 30000)); }
			catch (error) {
				result = {error: 'no exit: ' + error.message, windows: await windows(page)};
				for (const key of ['Escape', 'Escape', 'Enter']) { await page.key(key); await pause(300); }
			}
			const state = await collect(page);
			let check = null;
			if (c.readback && mode === 'native' && state.files[Object.keys(state.files)[0]]) {
				const root = JSON.parse(await page.eval(`JSON.stringify(document.getElementById('vibeos-root').getBoundingClientRect().toJSON())`));
				const active = before.find(w => w.active);
				const toDevice = r => ({x: Math.round(r.x * scale), y: Math.round(r.y * scale), width: Math.round((r.x + r.width) * scale) - Math.round(r.x * scale), height: Math.round((r.y + r.height) * scale) - Math.round(r.y * scale)});
				let rect = toDevice({x: root.x, y: root.y, width: Math.floor(root.width), height: Math.floor(root.height)});
				if (c.readback === 'window' && active) rect = toDevice(active.rect);
				if (c.readback === 'client' && active) rect = toDevice(JSON.parse(await page.eval(`JSON.stringify([...document.querySelectorAll('.vo-windows > .vo-window.vo-active .vo-window-content')][0]?.getBoundingClientRect().toJSON()??null)`)) ?? active.rect);
				if (c.readback === 'region') rect = toDevice({x: 100, y: 120, width: 201, height: 141});
				check = await readback(page, Object.keys(state.files)[0], rect);
			}
			modeResults.push({name: c.name, kind: c.kind, argv: c.argv, ...result, stderr: result.stderr === undefined ? undefined : xfdiff(result.stderr), stepError, ...state, readback: check});
			console.log(mode, c.name, JSON.stringify({status: result.status, error: result.error, stepError, files: Object.keys(state.files).length, readback: check}));
		}
	} finally {
		await writeFile(join(out, mode + '-browser.log'), page.output());
		await page.close();
	}
	return modeResults;
}
try {
	for (const mode of ['wasm', 'native']) {
		if (process.env.SCREENSHOOTER_MODE && process.env.SCREENSHOOTER_MODE !== mode) continue;
		results[mode] = await runMode(mode);
		await writeFile(join(out, mode + '.json'), JSON.stringify(results[mode], null, 2) + '\n');
	}
} finally { server.close(); }

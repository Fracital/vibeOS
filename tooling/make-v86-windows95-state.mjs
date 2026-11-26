// Makes scripts/v86/states/windows95.bin.zst and streamed.json: the Emulator's Windows 95
// (src/dom/emulator.ts, copy.sh's windows95-v3 disk, streamed) saved at its desktop with
// "Automatically adjust clock for daylight saving changes" turned off.
//
// Why: v86 sets the real time clock from the host, and the disk was made before a daylight
// saving changeover, so every cold boot after one stops at "New clock settings" and then
// Date/Time Properties, waiting for OK, with no desktop behind them. The disk is copy.sh's, so
// the setting is changed in a booted guest and the guest saved; the Emulator restores that
// state, and a guest that does not adjust for daylight saving shows no such dialog later.
//
// The disk parts come from i.copy.sh through this script's loopback server (which proxies
// /copysh/ to https://i.copy.sh/), read by the vendored core in headless Chromium with the
// Emulator's options. A streamed disk's state holds only the blocks the guest wrote, so the
// Emulator keeps streaming the rest from the same URL. The script drives the boot by the
// pixels of the 1024x768 screen: the "New clock settings" box, OK, the Time Zone tab of
// Date/Time Properties, Alt+D on the check box, OK, then waits for a still desktop with the
// taskbar and saves. It then restores the state with the page clock 183 days and 5 hours
// ahead and checks that the desktop comes back with no dialog.
//
// A boot that shows no "New clock settings" box (made between changeovers) fails: the box is
// what opens Date/Time Properties here.
//
// Usage:
//   node tooling/make-v86-windows95-state.mjs [--port 8612] [--cdp-port 9612]
// Needs zstd on PATH and the Playwright Chromium of tooling/cdp-browser.mjs.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, openPage, pause } from './cdp-browser.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const v86 = join(root, 'scripts/v86');
const out = join(v86, 'states');
const argv = process.argv.slice(2);
const option = (name, fallback) => {
	const index = argv.indexOf(name);
	return index !== -1 && argv[index + 1] != null ? argv[index + 1] : fallback;
};
const port = Number(option('--port', '8612'));
const cdpPort = Number(option('--cdp-port', '9612'));

// the Emulator's windows95 profile and machine options (src/dom/emulator.ts), which the state must match
const disk = { url: 'https://i.copy.sh/windows95-v3/.img', size: 471859200, fixed_chunk_size: 262144 };
const memorySize = 64 * 1024 * 1024;
const vgaMemorySize = 8 * 1024 * 1024;
const relay = 'wisps://holywisp.fracit.al/';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const fileSha = (path) => sha256(readFileSync(path));

const probe = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000">
<div id="screen"><div></div><canvas></canvas></div>
<script src="/scripts/v86/libv86.js"></script>
<script>
window.boot = (extra) => {
	const base = '/scripts/v86/';
	window.vm = new V86({ wasm_path: base + 'v86.wasm', bios: { url: base + 'bios/seabios.bin' }, vga_bios: { url: base + 'bios/vgabios.bin' },
		screen_container: document.getElementById('screen'), screen: { use_graphical_text: true, scale: 1 },
		memory_size: ${memorySize}, vga_memory_size: ${vgaMemorySize}, network_relay_url: '${relay}', preserve_mac_from_state_image: true,
		hda: { url: '/copysh/${disk.url.slice('https://i.copy.sh/'.length)}', size: ${disk.size}, async: true, fixed_chunk_size: ${disk.fixed_chunk_size}, use_parts: true },
		...extra });
	window.loaded = new Promise((done) => vm.add_listener('emulator-loaded', done));
};
const px = (x, y) => { const c = document.querySelector('canvas'); if (c.width !== 1024 || c.height !== 768) return null; return [...c.getContext('2d').getImageData(x, y, 1, 1).data.slice(0, 3)]; };
const is = (p, rgb) => !!p && p.every((v, i) => Math.abs(v - rgb[i]) <= 8);
const navy = [0, 0, 128], gray = [192, 192, 192], teal = [0, 128, 128];
// the title bars of the two boxes, by where Windows 95 puts them at 1024x768
window.clockBox = () => is(px(600, 357), navy) && is(px(700, 357), navy) && is(px(515, 430), gray);
window.dateTime = () => is(px(250, 33), navy) && is(px(300, 33), navy) && is(px(100, 345), gray);
// the daylight saving check box on the Time Zone tab, and whether its box holds a tick
window.ticked = () => { let dark = 0; for (let y = 302; y <= 310; y++) for (let x = 45; x <= 53; x++) { const p = px(x, y); if (p && p[0] < 60 && p[1] < 60 && p[2] < 60) dark++; } return dark; };
// the taskbar (gray along the bottom) under the teal desktop, and neither box open
window.desktop = () => is(px(512, 755), gray) && is(px(900, 300), teal) && !is(px(300, 33), navy) && !is(px(600, 357), navy);
window.screenHash = () => { const c = document.querySelector('canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let h = 0; for (let i = 0; i < d.length; i += 16) h = (h * 31 + d[i] + d[i + 1] * 7 + d[i + 2] * 13) | 0; return c.width + 'x' + c.height + ':' + h; };
window.putState = async (name) => { const b = await vm.save_state(); await fetch('/states/' + name, { method: 'PUT', body: b }); return b.byteLength; };
window.shot = async (name) => { const c = document.querySelector('canvas'); const b = await new Promise((r) => c.toBlob(r, 'image/png')); await fetch('/states/' + name, { method: 'PUT', body: b }); };
</script>`;

const work = join(tmpdir(), `vibeos-v86-windows95-${process.pid}`);
mkdirSync(work, { recursive: true });
let fetched = 0;
const types = { '.js': 'text/javascript', '.wasm': 'application/wasm' };
const server = createServer(async (request, response) => {
	const path = decodeURIComponent(new URL(request.url, 'http://x').pathname);
	const local = (name) => join(work, name.replace(/[^\w.-]/g, ''));
	if (request.method === 'PUT' && path.startsWith('/states/')) {
		const chunks = [];
		request.on('data', (chunk) => chunks.push(chunk));
		request.on('end', () => {
			writeFileSync(local(path.slice(8)), Buffer.concat(chunks));
			response.writeHead(204).end();
		});
		return;
	}
	if (path === '/probe.html') return response.writeHead(200, { 'content-type': 'text/html' }).end(probe);
	if (path.startsWith('/copysh/') && !path.includes('..')) {
		try {
			const upstream = await fetch(`https://i.copy.sh/${path.slice(8)}`, { headers: request.headers.range ? { range: request.headers.range } : {} });
			const body = Buffer.from(await upstream.arrayBuffer());
			fetched += body.length;
			return response.writeHead(upstream.status, { 'content-type': 'application/octet-stream', 'content-length': body.length }).end(body);
		} catch {
			return response.writeHead(502).end();
		}
	}
	let file = null;
	if (path.startsWith('/states/')) file = local(path.slice(8));
	else if (path.startsWith('/scripts/v86/') && !path.includes('..')) file = join(v86, path.slice(13));
	if (!file || !existsSync(file) || !statSync(file).isFile()) return response.writeHead(404).end();
	response.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(readFileSync(file));
});
await new Promise((done, fail) => server.once('error', fail).listen(port, '127.0.0.1', done));
const browser = await launchBrowser(cdpPort, 'v86-windows95');

// a page whose Date.now runs OFFSET ms from the real clock (the RTC of v86 reads Date.now)
const newPage = async (offset) => {
	const page = await openPage(browser.endpoint, { width: 1024, height: 768 });
	if (offset)
		await page.send('Page.addScriptToEvaluateOnNewDocument', {
			source: `{const real = Date.now.bind(Date); Date.now = () => real() + ${offset};}`,
		});
	await page.goto(`http://127.0.0.1:${port}/probe.html`);
	await page.waitFor('typeof V86 === "function"', 'the v86 core');
	return page;
};
const until = async (page, label, expression, timeout) => {
	const end = Date.now() + timeout;
	while (Date.now() < end) {
		if (await page.eval(`(() => { try { return !!(${expression}); } catch { return false; } })()`)) return;
		await pause(250);
	}
	await page.eval(`shot('fail.png')`).catch(() => {});
	throw Error(`no ${label} after ${timeout / 1000} s (screen saved as fail.png in ${work}, kept)`);
};
// the screen unchanged for MS
const still = async (page, ms, timeout) => {
	const end = Date.now() + timeout;
	let last = null;
	let since = Date.now();
	while (Date.now() < end) {
		const hash = await page.eval('screenHash()');
		if (hash !== last) {
			last = hash;
			since = Date.now();
		} else if (Date.now() - since >= ms) return;
		await pause(250);
	}
	throw Error(`the screen did not settle for ${ms / 1000} s`);
};
const keys = (page, codes) => page.eval(`vm.keyboard_send_scancodes(${JSON.stringify(codes)})`);
const enter = [0x1c, 0x9c];
const ctrlTab = [0x1d, 0x0f, 0x8f, 0x9d];
const altD = [0x38, 0x20, 0xa0, 0xb8];

let keep = false;
try {
	const page = await newPage(0);
	let savedAt;
	try {
		await page.eval('boot({ autostart: true })');
		await until(page, '"New clock settings" box', 'clockBox()', 300000);
		await still(page, 2000, 30000);
		await keys(page, enter);
		await until(page, 'Date/Time Properties', 'dateTime() && !clockBox()', 30000);
		// its clock face moves every second, so it never holds still
		await pause(3000);
		await keys(page, ctrlTab);
		await pause(1500);
		const before = await page.eval('ticked()');
		if (before < 5) throw Error(`the daylight saving box is not ticked on the Time Zone tab (${before} dark pixels)`);
		await keys(page, altD);
		await pause(1000);
		const after = await page.eval('ticked()');
		if (after >= 5) throw Error(`Alt+D left the daylight saving box ticked (${after} dark pixels)`);
		await keys(page, enter);
		await until(page, 'desktop with the taskbar', 'desktop()', 60000);
		await still(page, 10000, 120000);
		await page.eval('vm.stop()');
		await pause(200);
		savedAt = await page.eval('Date.now()');
		await page.eval(`putState('windows95.bin')`);
		if (page.errors.length) throw Error(page.errors.join('\n'));
	} finally {
		await page.close();
	}
	const raw = readFileSync(join(work, 'windows95.bin'));
	mkdirSync(out, { recursive: true });
	const target = join(out, 'windows95.bin.zst');
	execFileSync('zstd', ['-q', '-f', '-19', '--long=27', join(work, 'windows95.bin'), '-o', target]);
	const packed = readFileSync(target);
	writeFileSync(join(work, 'windows95.bin.zst'), packed);

	// restored half a year and 5 hours later by the page clock, past any changeover
	const check = await newPage(183 * 86400000 + 5 * 3600000);
	let result;
	try {
		await check.eval('boot({ autostart: false })');
		await check.eval('loaded');
		await check.eval(`(async () => { const r = await fetch('/states/windows95.bin.zst'); await vm.restore_state(await r.arrayBuffer()); vm.run(); })()`);
		await until(check, 'restored desktop', 'desktop()', 30000);
		// Windows 95 checks for a changeover each minute: no box may open in 75 s
		const end = Date.now() + 75000;
		while (Date.now() < end) {
			if (await check.eval('clockBox() || dateTime() || !desktop()')) {
				await check.eval(`shot('fail.png')`).catch(() => {});
				throw Error(`the restored desktop changed: a box opened (screen saved as fail.png in ${work}, kept)`);
			}
			await pause(1000);
		}
		await check.eval(`shot('restored.png')`);
		if (check.errors.length) throw Error(check.errors.join('\n'));
		result = { raw: raw.length, zst: packed.length };
	} finally {
		await check.close();
	}
	const manifest = {
		core: {
			'libv86.js': fileSha(join(v86, 'libv86.js')),
			'v86.wasm': fileSha(join(v86, 'v86.wasm')),
			'seabios.bin': fileSha(join(v86, 'bios/seabios.bin')),
			'vgabios.bin': fileSha(join(v86, 'bios/vgabios.bin')),
		},
		options: { memory_size: memorySize, vga_memory_size: vgaMemorySize },
		machines: {
			windows95: {
				file: 'windows95.bin.zst',
				bytes: packed.length,
				sha256: sha256(packed),
				integrity: `sha256-${createHash('sha256').update(packed).digest('base64')}`,
				url: disk.url,
				size: disk.size,
				savedAt,
			},
		},
	};
	writeFileSync(join(out, 'streamed.json'), JSON.stringify(manifest, null, '\t') + '\n');
	console.log(JSON.stringify({ name: 'windows95', good: true, ...result, sha256: manifest.machines.windows95.sha256, fetchedMiB: Math.round(fetched / 104857.6) / 10 }));
} catch (error) {
	keep = true;
	rmSync(join(out, 'windows95.bin.zst'), { force: true });
	console.error(`windows95: ${error.message}`);
	process.exitCode = 1;
} finally {
	await browser.close();
	server.close();
	if (!keep) rmSync(work, { recursive: true, force: true });
}

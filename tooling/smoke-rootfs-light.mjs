// Browser check of rootfs-light (tooling/rootfs-light.mjs) on a built dist,
// in Chromium:
//   1. the default all-JS boot reaches data-native-shell=native, fetches
//      rootfs-light and never rootfs.json, rootfs.data or rootfs.data.gz,
//      through SETTLE_MS (default 15000) after the shell is up;
//   2. with ?native-thunar=0: the wasm Thunar daemon the session starts
//      makes the page load the full root image once (its log names the wasm
//      thunar), the kernel holds every file of rootfs.json, and a spawned
//      thunar /etc runs or hands off to the daemon and exits.
// ROOTFS_LIGHT_DIST=<built dist> (default dist). The CDP port is a free one,
// never 9357. Prints one JSON object; exits 1 on a failed check.
import {createServer} from 'node:http';
import {createReadStream, readFileSync} from 'node:fs';
import {stat} from 'node:fs/promises';
import {resolve, extname} from 'node:path';
import {createServer as createTCP} from 'node:net';
import {launchBrowser, openPage, pause} from './cdp-browser.mjs';

const root = resolve(process.env.ROOTFS_LIGHT_DIST ?? 'dist');
async function freePort() {
	const s = createTCP(); await new Promise(r => s.listen(0, '127.0.0.1', r));
	const p = s.address().port; await new Promise(r => s.close(r));
	return p === 9357 ? freePort() : p;
}
const settle = Number(process.env.SETTLE_MS ?? 15000);
const fullFiles = JSON.parse(readFileSync(resolve(root, 'native/session/rootfs.json'), 'utf8')).files.length;
const mime = {'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.wasm':'application/wasm','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'};
const server = createServer(async (req, res) => {
	res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
	res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
	res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
	res.setHeader('Cache-Control', 'no-store');
	try {
		let file = resolve(root, '.' + decodeURIComponent(new URL(req.url, 'http://localhost').pathname));
		if (!file.startsWith(root + '/') && file !== root) throw Error('bad path');
		let s = await stat(file);
		if (s.isDirectory()) { file = resolve(file, 'index.html'); s = await stat(file); }
		res.setHeader('Content-Type', mime[extname(file)] ?? 'application/octet-stream');
		res.setHeader('Content-Length', s.size);
		createReadStream(file).pipe(res);
	} catch { res.statusCode = 404; res.end('not found'); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const site = 'http://127.0.0.1:' + server.address().port;

const S = 'document.querySelector("iframe.vo-native-session-frame")?.contentWindow?.vibeosSession';
// a staged build serves the session from native/session, a versioned
// one (tooling/version-native.mjs) from native/v/<hash>
const rootImage = /\/native\/(?:session|v\/[^/]+)\/(rootfs(?:-light)?\.(?:json|data(?:\.gz)?))$/;

async function boot(query) {
	const host = await launchBrowser(await freePort(), 'rootfs-light');
	const fetched = [];
	const page = await openPage(host.endpoint, {
		onEvent(message) {
			if (message.method !== 'Network.requestWillBeSent') return;
			const match = rootImage.exec(new URL(message.params.request.url).pathname);
			if (match) fetched.push(match[1]);
		},
	});
	await page.send('Network.enable');
	await page.goto(site + '/' + query);
	const start = Date.now();
	for (;;) {
		const state = await page.eval('document.getElementById("vibeos-root")?.getAttribute("data-native-shell") ?? null').catch(() => null);
		if (state === 'native' || state === 'legacy') { if (state !== 'native') throw Error('shell state ' + state); break; }
		if (Date.now() - start > 120000) throw Error('shell did not reach native for ' + query);
		await pause(250);
	}
	for (;;) {
		if (await page.eval(`(async()=>{const s=${S};if(!s)return false;await s.ready;return true;})()`).catch(() => false)) break;
		if (Date.now() - start > 180000) throw Error('session did not start for ' + query);
		await pause(250);
	}
	return {host, page, fetched, bootMs: Date.now() - start};
}

const result = {fullFiles};
let failed = false;
const check = (name, ok, detail) => { result[name] = {ok, ...detail}; if (!ok) failed = true; };
try {
	{
		const {host, page, fetched, bootMs} = await boot('');
		await pause(settle);
		const files = await page.eval(`${S}.kernel.rootfs.index.files.length`);
		const loads = await page.eval(`${S}.lines.filter(l=>/full root file system/.test(l))`);
		check('all-js boot', fetched.includes('rootfs-light.json') && !fetched.some(name => name.startsWith('rootfs.')) && loads.length === 0, {bootMs, fetched, kernelFiles: files, loads});
		await host.close();
	}
	{
		const {host, page, fetched} = await boot('?native-thunar=0');
		// The session starts the wasm Thunar daemon (thunar --daemon) at boot,
		// so the full image loads for it before the shell is up; a second
		// thunar hands its window to that daemon over D-Bus and exits 0.
		const end = Date.now() + 120000;
		let files = 0;
		while (Date.now() < end) {
			files = await page.eval(`${S}.kernel.rootfs.index.files.length`);
			if (files >= fullFiles) break;
			await pause(250);
		}
		const pid = await page.eval(`${S}.spawn(['thunar', '/etc']).pid`);
		const status = await page.eval(`Promise.race([${S}.kernel.exited(${pid}), new Promise(r=>setTimeout(()=>r('running'),30000))])`);
		await pause(5000);
		const thunars = await page.eval(`${S}.processes().filter(p=>p.name==='thunar').map(p=>({pid:p.pid,runtime:p.runtime}))`);
		const lines = await page.eval(`${S}.lines.filter(l=>/full root file system|thunar\\[|kernel: FAIL/.test(l)).slice(-40)`);
		const loadedFor = lines.filter(l => /loading the full root file system for the wasm thunar/.test(l)).length;
		check('wasm thunar', fetched.some(name => name.startsWith('rootfs.data')) && files >= fullFiles && loadedFor === 1 &&
			thunars.length >= 1 && thunars.every(t => t.runtime === 'wasm') && (status === 'running' || status === 0),
			{pid, status, fetched, kernelFiles: files, thunars, lines});
		await host.close();
	}
} catch (error) {
	failed = true;
	result.error = String(error && error.stack || error);
}
server.close();
console.log(JSON.stringify(result, null, '\t'));
process.exit(failed ? 1 : 0);

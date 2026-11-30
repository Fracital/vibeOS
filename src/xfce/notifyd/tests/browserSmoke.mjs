import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { chromium, firefox, freePort } from './browsers.mjs';

const require = createRequire(import.meta.url);
const { ThemeEngine } = require(resolve('.parity/notifyd-registry/vgtk/theme/engine.js'));
const upstreamThemes = resolve('.parity/xfce4-notifyd-9031cd94/themes/gtk-3.20');
const fixtureThemes = new Set(['Default', 'Smoke', 'Bright', 'Retro', 'XP-Balloon', 'ZOMG-PONIES!']);
function upstreamPath(path) {
	const match = /^\/usr\/share\/themes\/([^/]+)\/xfce-notify-4\.0\/([^/]+)$/.exec(path);
	if (!match || !fixtureThemes.has(match[1]) || match[2] === '.' || match[2] === '..') throw Error('Unknown fixture theme path');
	return join(upstreamThemes, match[1], match[2]);
}
const themeEngine = new ThemeEngine({
	readText: path => readFile(upstreamPath(path), 'utf8'),
	resolveUrl: async path => 'data:image/png;base64,' + (await readFile(upstreamPath(path))).toString('base64'),
});

const compiled = resolve('.parity/notifyd-browser/compiled');
const privateDir = resolve('.parity/notifyd-browser');
const fixture = resolve('src/xfce/notifyd/tests/browser.html');
await mkdir(privateDir, { recursive: true });
let resolveResult;
const server = createServer(async (request, response) => {
	try {
		const path = new URL(request.url, 'http://localhost').pathname;
		if (path.startsWith('/theme/')) {
			const name = decodeURIComponent(path.slice('/theme/'.length));
			if (!fixtureThemes.has(name)) throw Error('Unknown fixture theme');
			const css = await themeEngine.loadComponent(name, 'xfce-notify-4.0/gtk.css', 'xfce-notifyd-bubble');
			response.setHeader('content-type', 'text/css');
			response.end(css);
			return;
		}
		if (process.env.NOTIFYD_DEBUG) console.log(request.method, path);
		if (path === '/result' && request.method === 'POST') {
			let body = '';
			for await (const chunk of request) body += chunk;
			response.end('ok');
			resolveResult?.(JSON.parse(body));
			return;
		}
		if (path === '/') {
			response.setHeader('content-type', 'text/html');
			response.end(await readFile(fixture));
			return;
		}
		if (path === '/favicon.ico') { response.writeHead(204); response.end(); return; }
		if (!path.startsWith('/compiled/')) throw Error('unknown path');
		const relative = path.slice('/compiled/'.length);
		if (relative.includes('..')) throw Error('invalid path');
		const file = join(compiled, relative);
		let data;
		for (const candidate of [file, file + '.js', join(file, 'index.js')]) {
			try { data = await readFile(candidate); break; } catch {}
		}
		if (!data) throw Error('module not found');
		response.setHeader('content-type', 'text/javascript');
		response.end(data);
	} catch (error) {
		if (process.env.NOTIFYD_DEBUG) console.error(request.url, error);
		response.statusCode = 404;
		response.end('not found');
	}
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = 'http://127.0.0.1:' + server.address().port;
// Reuse the port's CDP/BiDi drivers; Firefox is headed under private Xvfb.
// No browser launches on the user's DISPLAY and all runs release profiles.
const results = [];
const engine = process.argv.find(arg => arg.startsWith('--engine='))?.slice(9);
try {
	for (const [name, launch] of [['Chromium', chromium], ['Firefox', firefox]]) {
		if (engine && name.toLowerCase() !== engine) continue;
		const browser = await launch(await freePort(), 1, privateDir);
		try {
			for (const dpr of [1, 2]) {
				await browser.page.scale(dpr);
				let timer;
				try {
					const result = new Promise((resolve, reject) => {
						resolveResult = resolve;
						timer = setTimeout(() => reject(Error(name + ' smoke timed out')), 60000);
					});
					await browser.page.goto(url);
					const value = await result;
					results.push({ name, dpr, ...value });
					assert.equal(value.dpr, dpr);
					assert.ok(!value.error, name + ': ' + value.error + '; passed: ' + JSON.stringify(value.checks));
					console.log(name + ' ' + dpr + 'x: ' + value.checks.length + ' checks passed');
				} finally { clearTimeout(timer); resolveResult = undefined; }
			}
		} finally { await browser.close(); }
	}
} finally {
	server.close();
	await writeFile(join(privateDir, 'popup-results.json'), JSON.stringify(results, null, 2));
}

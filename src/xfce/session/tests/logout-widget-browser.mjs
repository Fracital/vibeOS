import { createServer } from 'node:http';
import { readFile, mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import assert from 'node:assert/strict';

const compiled = resolve('.parity/session-browser/compiled');
const privateDir = resolve('.parity/session-browser');
const fixture = resolve('src/xfce/session/tests/logout-browser.html');
await mkdir(privateDir, { recursive: true });
let resolveResult;
const server = createServer(async (request, response) => {
	try {
		const path = new URL(request.url, 'http://localhost').pathname;
		if (process.env.VGTK_DEBUG) console.log(request.method, path);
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
		if (process.env.VGTK_DEBUG) console.error(request.url, error);
		response.statusCode = 404;
		response.end('not found');
	}
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = 'http://127.0.0.1:' + server.address().port;
const browsers = [
	['Chromium', process.env.CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'), profile => ['--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-proxy-server', '--no-first-run', '--user-data-dir=' + profile]],
	['Firefox', process.env.FIREFOX ?? 'firefox', profile => ['--headless', '--no-remote', '--profile', profile]],
];
try {
	for (const [name, command, args] of browsers) {
		for (const dpr of [1, 2]) {
		const profile = await mkdtemp(join(privateDir, name + '-'));
		let timer;
		let child;
		try {
			const result = new Promise((resolve, reject) => {
				resolveResult = resolve;
				timer = setTimeout(() => reject(Error(name + ' smoke timed out')), 30000);
			});
			if (name === 'Firefox') await writeFile(join(profile, 'user.js'), 'user_pref("layout.css.devPixelsPerPx", "' + dpr + '");\n');
			const scale = name === 'Chromium' ? ['--force-device-scale-factor=' + dpr] : [];
			child = spawn(command, [...args(profile), ...scale, url], { stdio: process.env.VGTK_DEBUG ? 'inherit' : 'ignore' });
			child.once('error', error => resolveResult?.({ error: error.message }));
			child.once('exit', code => resolveResult?.({ error: name + ' exited before result: ' + code }));
			const value = await result;
			assert.ok(!value.error, name + ': ' + value.error + '; passed: ' + JSON.stringify(value.checks));
			assert.equal(value.dpr, dpr, name + ' DPR');
			console.log(name + ' DPR ' + dpr + ': ' + value.checks.length + ' checks passed');
		} finally {
			clearTimeout(timer);
			resolveResult = undefined;
			if (child && child.exitCode === null && child.signalCode === null) {
				const exited = new Promise(resolve => child.once('exit', resolve));
				child.kill('SIGTERM');
				await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 2000))]);
				if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; }
			}
			await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
		}
	}
	}
} finally {
	server.close();
}

// Isolated real vgtk view smoke. Not the live guest or wasm pixel gate.
// Compile with the existing TypeScript compiler into a private .parity tree.
import { createServer } from 'node:http';
import { readFile, mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import assert from 'node:assert/strict';

const compiled = resolve('.parity/taskmanager-browser/compiled');
const privateDir = resolve('.parity/taskmanager-browser');
const fixture = resolve('src/xfce/taskmanager/view-smoke.html');
await mkdir(privateDir, { recursive: true });
let resultHandler;
const server = createServer(async (request, response) => {
	try {
		const path = new URL(request.url, 'http://localhost').pathname;
		if (path === '/result' && request.method === 'POST') {
			let body = '';
			for await (const chunk of request) body += chunk;
			response.end('ok');
			resultHandler?.(JSON.parse(body));
			return;
		}
		if (path === '/') {
			response.setHeader('content-type', 'text/html');
			response.end(await readFile(fixture));
			return;
		}
		if (!path.startsWith('/compiled/')) throw Error('unknown path');
		const file = join(compiled, path.slice('/compiled/'.length));
		if (!file.startsWith(compiled + '/')) throw Error('invalid path');
		let data;
		for (const candidate of [file, file + '.js', join(file, 'index.js')]) {
			try { data = await readFile(candidate); break; } catch {}
		}
		if (!data) throw Error('module not found: ' + path);
		response.setHeader('content-type', 'text/javascript');
		response.end(data);
	} catch (error) {
		console.error(error.message);
		response.statusCode = 404;
		response.end('not found');
	}
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = 'http://127.0.0.1:' + server.address().port;
const browsers = [
	['Chromium', process.env.CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'), (profile, scale) => ['--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-proxy-server', '--no-first-run', '--user-data-dir=' + profile, '--force-device-scale-factor=' + scale, '--window-size=1600,1400']],
	['Firefox', process.env.FIREFOX ?? 'firefox', profile => [...(process.env.TASKMANAGER_HEADED_FIREFOX === '1' ? [] : ['--headless']), '--no-remote', '--profile', profile]],
];
try {
	for (const [name, command, args] of browsers) {
		if (process.env.TASKMANAGER_BROWSER && process.env.TASKMANAGER_BROWSER !== name) continue;
		for (const scale of [1,2]) {
			const profile = await mkdtemp(join(privateDir, name + '-'));
			let timer, child;
			try {
				if (name === 'Firefox') await writeFile(join(profile, 'user.js'), 'user_pref("layout.css.devPixelsPerPx", "' + scale + '.0");\n');
				const result = new Promise((resolve, reject) => {
					resultHandler = resolve;
					timer = setTimeout(() => reject(Error(name + ' smoke timed out')), 30000);
				});
				child = spawn(command, [...args(profile, scale), url + '/?scale=' + scale], { stdio: 'ignore' });
				child.once('error', error => resultHandler?.({ error: error.message }));
				child.once('exit', code => resultHandler?.({ error: name + ' exited before result: ' + code }));
				const value = await result;
				assert.ok(!value.error, name + ' ' + scale + 'x: ' + value.error + '; passed: ' + JSON.stringify(value.checks));
				console.log(name + ' ' + scale + 'x: ' + value.checks.length + ' checks passed');
			} finally {
				clearTimeout(timer);
				resultHandler = undefined;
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
} finally { server.close(); }

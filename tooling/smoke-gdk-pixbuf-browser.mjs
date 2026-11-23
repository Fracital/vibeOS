// Run a real GdkPixbuf PNG/GIF wasm32 decoder in the already-running Chrome CDP.
// Serves only precompiled /tmp artifacts, opens one disposable tab, and closes it.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { once } from 'node:events';

// The source-checked build emits a fresh /tmp directory on every run.
// Reuse the newest complete result unless the caller explicitly chooses one.
const findArtifactDir = async () => {
	if (process.env.GDK_PIXBUF_WASM_DIR) return resolve(process.env.GDK_PIXBUF_WASM_DIR);
	const names = await readdir('/tmp', { withFileTypes: true });
	const candidates = await Promise.all(
		names
			.filter((entry) => entry.isDirectory() && entry.name.startsWith('xfce-gobject-wasm-'))
			.map(async (entry) => {
				const directory = join('/tmp', entry.name);
				try {
					const folder = await stat(directory);
					// Do not execute an arbitrary other user's temporary JS build.
					if (folder.uid !== process.getuid?.() || (folder.mode & 0o022) !== 0) return null;
					const dates = await Promise.all(
						['decode.js', 'decode.wasm', 'decode.data'].map((name) => stat(join(directory, name)))
					);
					return dates.every((file) => file.isFile() && file.size > 0)
						? { directory, modified: dates[0].mtimeMs }
						: null;
				} catch {
					return null;
				}
			})
	);
	const latest = candidates.filter((entry) => entry !== null).sort((a, b) => b.modified - a.modified)[0];
	assert.ok(latest, 'No compiled decoder found. First run: bash wasm/xfce/test-gdk-pixbuf-wasm.sh');
	return latest.directory;
};
const artifactDir = await findArtifactDir();
const cdpPort = Number(process.env.VIBEOS_CDP_PORT ?? 9357);
const cdpOrigin = `http://127.0.0.1:${cdpPort}`;
const timeoutMs = Number(process.env.GDK_PIXBUF_BROWSER_TIMEOUT_MS ?? 45000);
const files = new Map([
	['/decode.js', { file: 'decode.js', contentType: 'text/javascript; charset=utf-8' }],
	['/decode.wasm', { file: 'decode.wasm', contentType: 'application/wasm' }],
	['/decode.data', { file: 'decode.data', contentType: 'application/octet-stream' }],
]);
const pageHtml = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><link rel="icon" href="data:,">
<title>GdkPixbuf wasm32 browser decode smoke</title></head>
<body>
<pre id="output"></pre>
<script>
  window.decodeOutput = [];
  window.addEventListener('error', event => {
    window.decodeFailure = event.message || 'window error';
  });
  window.addEventListener('unhandledrejection', event => {
    window.decodeFailure = String(event.reason);
  });
  var Module = {
    print(value) {
      const text = String(value);
      window.decodeOutput.push(text);
      document.querySelector('#output').textContent += text + '\\n';
      console.log(text);
    },
    printErr(value) {
      window.decodeFailure = String(value);
      console.error(value);
    },
    onAbort(why) {
      window.decodeFailure = 'Wasm abort: ' + String(why);
    }
  };
</script>
<script src="/decode.js"></script>
</body>
</html>`;

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
let server;
let page;
let socket;
let nextId = 0;
const pending = new Map();
const browserErrors = [];
const browserConsole = [];
let httpErrors = [];

const send = (method, params = {}) =>
	new Promise((accept, reject) => {
		const id = ++nextId;
		const timer = setTimeout(() => {
			pending.delete(id);
			reject(new Error(`CDP timed out: ${method}`));
		}, 30000);
		pending.set(id, {
			accept: (value) => {
				clearTimeout(timer);
				accept(value);
			},
			reject: (error) => {
				clearTimeout(timer);
				reject(error);
			},
		});
		socket.send(JSON.stringify({ id, method, params }));
	});

const evaluate = async (expression) => {
	const reply = await send('Runtime.evaluate', {
		expression,
		returnByValue: true,
		awaitPromise: true,
	});
	if (reply.exceptionDetails) {
		throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
	}
	return reply.result.value;
};

try {
	assert.equal(typeof WebSocket, 'function', 'Run this smoke with Node 24 (global WebSocket required)');
	for (const { file } of files.values()) {
		const information = await stat(join(artifactDir, file));
		assert.ok(information.size > 0, `Compiled artifact is empty: ${file}`);
	}
	console.log('Using GdkPixbuf wasm32 artifacts: ' + artifactDir);
	const versionResponse = await fetch(`${cdpOrigin}/json/version`);
	assert.ok(versionResponse.ok, 'Existing Chrome CDP port 9357 unavailable');
	const chromeVersion = await versionResponse.json();
	assert.match(chromeVersion.Browser, /Chrome\//);

	server = createServer(async (request, response) => {
		response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
		response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
		response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
		response.setHeader('Cache-Control', 'no-store');
		const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
		if (pathname === '/') {
			response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
			response.end(pageHtml);
			return;
		}
		if (pathname === '/favicon.ico') {
			response.writeHead(204);
			response.end();
			return;
		}
		const entry = files.get(pathname);
		if (!entry) {
			response.writeHead(404);
			response.end('Not found');
			return;
		}
		try {
			const contents = await readFile(join(artifactDir, entry.file));
			response.writeHead(200, { 'Content-Type': entry.contentType });
			response.end(contents);
		} catch (error) {
			httpErrors.push(String(error));
			response.writeHead(500);
			response.end('Artifact read failure');
		}
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const serverPort = server.address().port;
	const origin = `http://127.0.0.1:${serverPort}/`;

	const tabResponse = await fetch(`${cdpOrigin}/json/new?about:blank`, { method: 'PUT' });
	assert.ok(tabResponse.ok, 'Could not create disposable CDP tab');
	page = await tabResponse.json();
	socket = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((accept, reject) => {
		socket.addEventListener('open', accept, { once: true });
		socket.addEventListener('error', reject, { once: true });
	});
	socket.addEventListener('message', ({ data }) => {
		const msg = JSON.parse(data);
		if (msg.method === 'Runtime.exceptionThrown') {
			browserErrors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
		}
		if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
			browserErrors.push(msg.params.entry.text);
		}
		if (msg.method === 'Runtime.consoleAPICalled') {
			const output = msg.params.args.map((arg) => arg.value ?? arg.description ?? '').join(' ');
			browserConsole.push({ type: msg.params.type, output });
			if (msg.params.type === 'error') browserErrors.push(output);
		}
		if (!msg.id) return;
		const item = pending.get(msg.id);
		if (!item) return;
		pending.delete(msg.id);
		if (msg.error) item.reject(Error(JSON.stringify(msg.error)));
		else item.accept(msg.result);
	});
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Log.enable');
	await send('Page.navigate', { url: origin });

	const deadline = Date.now() + timeoutMs;
	let result;
	while (Date.now() < deadline) {
		result = await evaluate(`({
			isolated: crossOriginIsolated,
			output: window.decodeOutput || [],
			failure: window.decodeFailure || null,
			visibleOutput: document.querySelector('#output')?.textContent || ''
		})`);
		if (result.failure || browserErrors.length) break;
		if (
			result.output.some((line) => /^PASS \/fixture\.png 88x31 channels=3/.test(line)) &&
			result.output.some((line) => /^PASS \/fixture\.gif 1x1 channels=4/.test(line))
		)
			break;
		await pause(150);
	}
	assert.equal(result?.isolated, true, 'COOP/COEP did not enable crossOriginIsolated');
	assert.equal(result?.failure, null, `Decoder failed: ${result?.failure}`);
	assert.deepEqual(browserErrors, [], 'Chrome reported runtime exception or console error');
	assert.deepEqual(httpErrors, [], 'Artifact server reported file errors');
	for (const expression of [
		/^PASS \/fixture\.png 88x31 channels=3 first=\d+$/,
		/^PASS \/fixture\.gif 1x1 channels=4 first=\d+$/,
	]) {
		assert.ok(
			result?.output.some((line) => expression.test(line)),
			`Missing decoder output ${expression}: ${JSON.stringify(result?.output)}`
		);
	}
	assert.ok(
		result.visibleOutput.includes('PASS /fixture.png') && result.visibleOutput.includes('PASS /fixture.gif'),
		'Successful output absent from rendered DOM'
	);
	assert.ok(
		browserConsole.some((entry) => entry.type === 'log' && entry.output.includes('PASS /fixture.png')) &&
			browserConsole.some((entry) => entry.type === 'log' && entry.output.includes('PASS /fixture.gif')),
		'Expected PNG and GIF console output absent'
	);
	console.log(`PASS reused ${chromeVersion.Browser}, CDP port ${cdpPort}, crossOriginIsolated=true`);
	for (const line of result.output) console.log(line);
	console.log('PASS rendered DOM, Chrome console and zero runtime exceptions');
} catch (error) {
	console.error('FAIL real Chrome GdkPixbuf smoke:', error.stack ?? String(error));
	if (browserConsole.length) console.error('Chrome console:', JSON.stringify(browserConsole.slice(-12)));
	if (browserErrors.length) console.error('Chrome exceptions:', JSON.stringify(browserErrors.slice(-8)));
	process.exitCode = 1;
} finally {
	for (const task of pending.values()) task.reject(Error('CDP smoke shutting down'));
	pending.clear();
	if (socket) socket.close();
	if (page) {
		try {
			await fetch(`${cdpOrigin}/json/close/${page.id}`);
		} catch (error) {
			console.error('Could not close disposable Chrome tab:', String(error));
			process.exitCode = 1;
		}
	}
	if (server) await new Promise((done) => server.close(done));
}

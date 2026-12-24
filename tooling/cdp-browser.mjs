// A headless Playwright Chromium for the vibeOS smokes that start their own
// browser (smoke-app-registry.mjs): a scratch profile
// in the system temporary directory that is deleted on close, raw CDP over
// Node's WebSocket, and a small PNG decoder for pixel measurements.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

export const chromePath =
	process.env.VIBEOS_CHROME ?? path.join(os.homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// starts Chromium on PORT; close () stops it and deletes its profile. VIBEOS_CHROME_PROFILE_DIR puts
// the profile on disk: /tmp on devbox is RAM, and a VM probe's HTTP cache grows past 1 GB there
export const launchBrowser = async (port, name) => {
	const parent = process.env.VIBEOS_CHROME_PROFILE_DIR ?? '/tmp';
	fs.mkdirSync(parent, { recursive: true });
	const profile = fs.mkdtempSync(path.join(parent, `vibeos-${name}-chrome-`));
	const child = spawn(
		chromePath,
		[
			'--headless=new',
			`--remote-debugging-port=${port}`,
			`--user-data-dir=${profile}`,
			'--no-first-run',
			'--no-default-browser-check',
			'--enable-unsafe-swiftshader',
			'--use-angle=swiftshader-webgl',
			'--window-size=1280,800',
			'about:blank',
		],
		{ stdio: 'ignore' }
	);
	const endpoint = `http://127.0.0.1:${port}`;
	let version = null;
	for (let attempt = 0; attempt < 100 && !version; attempt++) {
		await pause(100);
		try {
			version = await (await fetch(endpoint + '/json/version')).json();
		} catch {
			// not listening yet
		}
	}
	if (!version) {
		child.kill('SIGKILL');
		fs.rmSync(profile, { recursive: true, force: true });
		throw Error(`Chromium did not open CDP port ${port}`);
	}
	return {
		endpoint,
		version: version.Browser,
		async close() {
			child.kill('SIGTERM');
			await new Promise((resolve) => {
				const timer = setTimeout(() => {
					child.kill('SIGKILL');
					resolve();
				}, 3000);
				child.once('exit', () => {
					clearTimeout(timer);
					resolve();
				});
			});
			fs.rmSync(profile, { recursive: true, force: true });
		},
	};
};

// a new page target with its CDP session
export const openPage = async (endpoint, { width = 1280, height = 800, onEvent = () => {} } = {}) => {
	const target = await (await fetch(`${endpoint}/json/new?about:blank`, { method: 'PUT' })).json();
	const socket = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, { once: true });
		socket.addEventListener('error', reject, { once: true });
	});
	let id = 0;
	const pending = new Map();
	const errors = [];
	const console = [];
	socket.addEventListener('message', (event) => {
		const message = JSON.parse(event.data);
		if (message.method) onEvent(message);
		if (message.method === 'Runtime.exceptionThrown')
			errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
		if (message.method === 'Runtime.consoleAPICalled')
			console.push(message.params.type + ': ' + message.params.args.map((arg) => arg.value ?? arg.description ?? '').join(' '));
		if (!message.id || !pending.has(message.id)) return;
		const { resolve, reject } = pending.get(message.id);
		pending.delete(message.id);
		if (message.error) reject(Error(JSON.stringify(message.error)));
		else resolve(message.result);
	});
	const send = (method, params = {}, timeout = 30000) =>
		new Promise((resolve, reject) => {
			const n = ++id;
			const timer = setTimeout(() => {
				pending.delete(n);
				reject(Error(`CDP ${method} timed out`));
			}, timeout);
			pending.set(n, {
				resolve: (value) => {
					clearTimeout(timer);
					resolve(value);
				},
				reject: (error) => {
					clearTimeout(timer);
					reject(error);
				},
			});
			socket.send(JSON.stringify({ id: n, method, params }));
		});
	await send('Runtime.enable');
	await send('Page.enable');
	await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
	const page = {
		errors,
		console,
		send,
		async eval(expression) {
			const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, 90000);
			if (result.exceptionDetails)
				throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
			return result.result.value;
		},
		async goto(url) {
			await send('Page.navigate', { url });
		},
		async waitFor(expression, label, timeout = 30000, accept = Boolean) {
			const end = Date.now() + timeout;
			let value;
			for (;;) {
				try {
					value = await page.eval(expression);
				} catch (error) {
					value = String(error);
				}
				if (accept(value)) return value;
				if (Date.now() > end) throw Error(`timed out waiting for ${label}: ${JSON.stringify(value)}`);
				await pause(100);
			}
		},
		async screenshot(file) {
			const shot = await send('Page.captureScreenshot', { format: 'png' });
			const buffer = Buffer.from(shot.data, 'base64');
			if (file) fs.writeFileSync(file, buffer);
			return buffer;
		},
		async mouse(type, x, y, button = 'left', clickCount = 1) {
			await send('Input.dispatchMouseEvent', { type, x, y, button, buttons: type === 'mouseReleased' ? 0 : 1, clickCount });
		},
		async click(x, y) {
			await page.mouse('mouseMoved', x, y, 'none', 0);
			await page.mouse('mousePressed', x, y);
			await page.mouse('mouseReleased', x, y);
		},
		// the center of the last visible element matching SELECTOR (and TEXT)
		async center(selector, text = null) {
			return page.eval(`(()=>{const nodes=[...document.querySelectorAll(${JSON.stringify(selector)})].filter(n=>n.getClientRects().length${
				text === null ? '' : `&&n.textContent.trim()===${JSON.stringify(text)}`
			});const n=nodes.at(-1);if(!n)return null;const r=n.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);
		},
		async close() {
			socket.close();
			await fetch(`${endpoint}/json/close/${target.id}`).catch(() => {});
		},
	};
	return page;
};

// decodes an 8 bit RGB or RGBA PNG (what Chromium's screenshots are)
export const decodePng = (buffer) => {
	let offset = 8;
	let width = 0;
	let height = 0;
	let colorType = 0;
	const chunks = [];
	while (offset < buffer.length) {
		const length = buffer.readUInt32BE(offset);
		const type = buffer.toString('ascii', offset + 4, offset + 8);
		const data = buffer.subarray(offset + 8, offset + 8 + length);
		if (type === 'IHDR') {
			width = data.readUInt32BE(0);
			height = data.readUInt32BE(4);
			if (data[8] !== 8) throw Error('PNG bit depth ' + data[8]);
			colorType = data[9];
		} else if (type === 'IDAT') chunks.push(data);
		else if (type === 'IEND') break;
		offset += 12 + length;
	}
	const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
	if (!channels) throw Error('PNG color type ' + colorType);
	const raw = zlib.inflateSync(Buffer.concat(chunks));
	const stride = width * channels;
	const out = Buffer.alloc(width * height * 4);
	const previous = Buffer.alloc(stride);
	const line = Buffer.alloc(stride);
	for (let y = 0; y < height; y++) {
		const filter = raw[y * (stride + 1)];
		const source = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
		for (let x = 0; x < stride; x++) {
			const a = x >= channels ? line[x - channels] : 0;
			const b = previous[x];
			const c = x >= channels ? previous[x - channels] : 0;
			let value = source[x];
			if (filter === 1) value += a;
			else if (filter === 2) value += b;
			else if (filter === 3) value += (a + b) >> 1;
			else if (filter === 4) {
				const p = a + b - c;
				const pa = Math.abs(p - a);
				const pb = Math.abs(p - b);
				const pc = Math.abs(p - c);
				value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
			}
			line[x] = value & 255;
		}
		for (let x = 0; x < width; x++) {
			out[(y * width + x) * 4] = line[x * channels];
			out[(y * width + x) * 4 + 1] = line[x * channels + 1];
			out[(y * width + x) * 4 + 2] = line[x * channels + 2];
			out[(y * width + x) * 4 + 3] = channels === 4 ? line[x * channels + 3] : 255;
		}
		line.copy(previous);
	}
	return {
		width,
		height,
		data: out,
		pixel(x, y) {
			const index = (y * width + x) * 4;
			return [out[index], out[index + 1], out[index + 2]];
		},
	};
};

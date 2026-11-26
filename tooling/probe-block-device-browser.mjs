// Run under the coordinator browser slot. No USB chooser or device claims.
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';

const page = `<!doctype html><meta charset="utf-8"><script>
(async () => {
	const result = {
		userAgent: navigator.userAgent,
		secureContext: isSecureContext,
		openFilePicker: typeof showOpenFilePicker === 'function',
		saveFilePicker: typeof showSaveFilePicker === 'function',
		usb: !!navigator.usb,
		opfs: false,
	};
	try {
		const root = await navigator.storage.getDirectory();
		const file = await root.getFileHandle('probe.img', {create: true});
		const writer = await file.createWritable();
		await writer.write(new Uint8Array([1,2,3,4]));
		await writer.close();
		const update = await file.createWritable({keepExistingData: true});
		await update.write({type: 'write', position: 2, data: new Uint8Array([9])});
		await update.close();
		result.opfs = Array.from(new Uint8Array(await (await file.getFile()).arrayBuffer())).join(',') === '1,2,9,4';
		await root.removeEntry('probe.img');
	} catch (error) { result.opfsError = error.name + ': ' + error.message; }
	if (navigator.usb) {
		try { result.authorizedUsbDevices = (await navigator.usb.getDevices()).length; }
		catch (error) { result.usbError = error.name; }
	}
	await fetch('/result', {method: 'POST', body: JSON.stringify(result)});
})()
</script>`;

const probe = async (name, binary, args) => {
	const profile = await mkdtemp(join(tmpdir(), 'vibeos-block-' + name + '-'));
	let child;
	let timer;
	let report;
	const result = new Promise((resolve) => { report = resolve; });
	const server = createServer((req, res) => {
		if (req.method === 'POST' && req.url === '/result') {
			let body = '';
			req.on('data', (chunk) => { body += chunk; });
			req.on('end', () => { res.end('OK'); report(JSON.parse(body)); });
			return;
		}
		res.setHeader('Content-Type', 'text/html');
		res.end(page);
	});
	try {
		await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
		const url = 'http://127.0.0.1:' + server.address().port;
		child = spawn(binary, args(profile, url), {stdio: ['ignore', 'ignore', 'pipe'], env: {...process.env, DISPLAY: ''}});
		let errors = '';
		child.stderr.on('data', (chunk) => { errors += chunk; });
		child.once('error', (error) => report({error: error.message}));
		child.once('exit', (code) => report({exit: code, stderr: errors.slice(-2000)}));
		timer = setTimeout(() => report({error: 'timed out', stderr: errors.slice(-2000)}), 30000);
		console.log(name + ': ' + JSON.stringify(await result));
	} finally {
		clearTimeout(timer);
		if (child && child.exitCode === null && child.signalCode === null && child.pid) {
			const exit = new Promise((resolve) => child.once('exit', resolve));
			child.kill('SIGTERM');
			const killTimer = setTimeout(() => child.kill('SIGKILL'), 3000);
			await exit;
			clearTimeout(killTimer);
		}
		server.close();
		await rm(profile, {recursive: true, force: true});
	}
};

await probe('chromium', process.env.VIBEOS_CHROME ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),
	(profile, url) => ['--headless', '--no-first-run', '--no-default-browser-check', '--user-data-dir=' + profile, url]);
await probe('firefox', process.env.VIBEOS_FIREFOX ?? '/usr/local/bin/firefox',
	(profile, url) => ['--headless', '--no-remote', '--profile', profile, url]);

// Browser regression for python3 running against the guest filesystem: files
// python3 writes are the user's real files (cat reads them), python3 reads the
// user's files, os.listdir and os.getcwd follow the cwd, and a shebang script
// writes a file. Uses a disposable Chromium CDP tab, the same harness as
// smoke-repl-errors.mjs. It writes only under a scratch dir it removes.
import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const endpoint = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
let page;
let socket;
let nextId = 0;
const pending = new Map();
const browserErrors = [];
const send = (method, params = {}) =>
	new Promise((resolve, reject) => {
		const id = ++nextId;
		const timeout = setTimeout(() => {
			pending.delete(id);
			reject(Error('CDP timeout: ' + method));
		}, 40000);
		pending.set(id, {
			resolve: (result) => { clearTimeout(timeout); resolve(result); },
			reject: (error) => { clearTimeout(timeout); reject(error); },
		});
		socket.send(JSON.stringify({ id, method, params }));
	});
const evaluate = async (expression) => {
	const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
	if (response.exceptionDetails)
		throw Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
	return response.result.value;
};
const waitFor = async (expression, test, label) => {
	for (let attempt = 0; attempt < 200; attempt++) {
		const value = await evaluate(expression);
		if (test(value)) return value;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw Error('Timed out waiting for ' + label);
};
try {
	const created = await fetch(endpoint + '/json/new?about:blank', { method: 'PUT' });
	assert.ok(created.ok, 'Could not create disposable CDP browser tab');
	page = await created.json();
	socket = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, { once: true });
		socket.addEventListener('error', reject, { once: true });
	});
	socket.addEventListener('message', ({ data }) => {
		const message = JSON.parse(data);
		if (message.method === 'Runtime.exceptionThrown')
			browserErrors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
		if (!message.id) return;
		const request = pending.get(message.id);
		if (!request) return;
		pending.delete(message.id);
		if (message.error) request.reject(Error(JSON.stringify(message.error)));
		else request.resolve(message.result);
	});
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Page.navigate', { url: origin });
	await waitFor('document.querySelector("#vibeos-root")?.dataset.booted', (v) => v === 'true', 'vibeOS boot');
	await evaluate(`(async () => {
		const k = await (await import('/src/dom/kernel.ts')).getKernel();
		window.__fsk = k;
		const dir = '/home/user/pyfs-smoke';
		await k.exec('rm -rf ' + JSON.stringify(dir) + '; mkdir -p ' + JSON.stringify(dir));
		await k.fs.writeFile(dir + '/guest.txt', 'guest wrote this');
		await k.fs.writeFile(dir + '/mk.py', '#!/usr/bin/env python3\\nopen("made.txt","w").write("by shebang")\\n');
		await k.vfs.chmod(dir + '/mk.py', 0o755);
		window.__fsdir = dir;
		return true;
	})()`);
	const run = (cmd) => evaluate(`(async () => { const r = await window.__fsk.exec(${JSON.stringify(cmd)}, { cwd: window.__fsdir }); return { stdout: r.stdout, stderr: r.stderr, exitCode: r.exitCode }; })()`);

	const failures = [];
	const expect = async (name, cmd, test) => {
		const result = await run(cmd);
		console.log('PYFS_CASE', JSON.stringify({ name, ...result }));
		try { assert.ok(test(result), 'unexpected result'); }
		catch (error) { failures.push({ case: name, result, reason: error.message }); }
	};

	await expect('python3 writes a file cat reads',
		`python3 -c "open('out.txt','w').write('from python')" && cat out.txt`,
		(r) => r.exitCode === 0 && r.stdout === 'from python');
	await expect('python3 reads a guest file',
		`python3 -c "print(open('guest.txt').read())"`,
		(r) => r.exitCode === 0 && r.stdout.trim() === 'guest wrote this');
	await expect('os.listdir of the cwd',
		`python3 -c "import os; print(sorted(os.listdir('.')))"`,
		(r) => r.exitCode === 0 && /'guest.txt'/.test(r.stdout) && /'out.txt'/.test(r.stdout));
	await expect('os.getcwd follows the process cwd',
		`python3 -c "import os; print(os.getcwd())"`,
		(r) => r.exitCode === 0 && r.stdout.trim() === (process.env.VIBEOS_FS_SMOKE_DIR ?? '/home/user/pyfs-smoke'));
	await expect('a shebang python3 script writes a file',
		`./mk.py && cat made.txt`,
		(r) => r.exitCode === 0 && r.stdout === 'by shebang');

	await evaluate(`window.__fsk.exec('rm -rf ' + JSON.stringify(window.__fsdir))`);
	if (browserErrors.length) failures.push({ case: 'browser exceptions', reason: JSON.stringify(browserErrors) });
	console.log('PYFS_SUMMARY', JSON.stringify({ failures }));
	assert.deepEqual(failures, [], 'python3 guest filesystem regressions');
} finally {
	if (socket?.readyState === WebSocket.OPEN) socket.close();
	if (page) await fetch(endpoint + '/json/close/' + page.id).catch(() => {});
}

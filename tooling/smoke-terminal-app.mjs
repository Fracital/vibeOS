// Drive the real Terminal app on a served build with real keystrokes and read
// the terminal text, so it tests what a user types: the node REPL, the python3
// REPL (expression echo, input(), Ctrl+C in an infinite loop, Ctrl+D), and a
// shebang python3 script that writes a file the shell then reads. It drives the
// UI only (no kernel import), so it runs against the protected dist. Uses a
// disposable Chromium CDP tab, the same harness as smoke-repl-errors.mjs.
import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const endpoint = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
let socket;
let page;
let nextId = 0;
const pending = new Map();
const browserErrors = [];
const send = (method, params = {}) =>
	new Promise((resolve, reject) => {
		const id = ++nextId;
		const timeout = setTimeout(() => { pending.delete(id); reject(Error('CDP timeout: ' + method)); }, 40000);
		pending.set(id, { resolve: (r) => { clearTimeout(timeout); resolve(r); }, reject: (e) => { clearTimeout(timeout); reject(e); } });
		socket.send(JSON.stringify({ id, method, params }));
	});
const evaluate = async (expression) => {
	const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
	if (response.exceptionDetails) throw Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
	return response.result.value;
};
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const strip = (s) => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\u001b[=>]/g, '');
const termText = async () => strip(await evaluate(`document.querySelector('.vo-terminal .xterm-rows')?.textContent || ''`));
const waitText = async (needle, label, ms = 60000) => {
	const end = Date.now() + ms;
	while (Date.now() < end) { if ((await termText()).includes(needle)) return; await pause(150); }
	throw Error('Timed out waiting for ' + label + ' (terminal: ' + JSON.stringify((await termText()).slice(-120)) + ')');
};
const keyEvent = async (key, code, text, modifiers = 0) => {
	await send('Input.dispatchKeyEvent', { type: 'keyDown', key, windowsVirtualKeyCode: code, ...(text ? { text } : {}), modifiers });
	await send('Input.dispatchKeyEvent', { type: 'keyUp', key, windowsVirtualKeyCode: code, modifiers });
};
const enter = () => keyEvent('Enter', 13, '\r');
const ctrlC = () => keyEvent('c', 67, undefined, 2);
const ctrlD = () => keyEvent('d', 68, undefined, 2);
const line = async (text) => { await send('Input.insertText', { text }); await pause(60); await enter(); await pause(120); };

try {
	const created = await fetch(endpoint + '/json/new?about:blank', { method: 'PUT' });
	assert.ok(created.ok, 'Could not create disposable CDP browser tab');
	page = await created.json();
	socket = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
	socket.addEventListener('message', ({ data }) => {
		const message = JSON.parse(data);
		if (message.method === 'Runtime.exceptionThrown') browserErrors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
		if (!message.id) return;
		const request = pending.get(message.id);
		if (!request) return;
		pending.delete(message.id);
		if (message.error) request.reject(Error(JSON.stringify(message.error))); else request.resolve(message.result);
	});
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Page.navigate', { url: origin });
	await evaluate(`new Promise(r=>{const t=setInterval(()=>{if(document.querySelector('#vibeos-root')?.dataset.booted==='true'){clearInterval(t);r(true);}},100);})`);
	// open the dsh Terminal and focus it
	await evaluate(`document.querySelector('.vo-welcome .vo-welcome-button')?.click(); window.vibeosApps.launch('vibeos-terminal.desktop'); true`);
	await waitText('workspace$', 'dsh prompt', 20000);
	const box = await evaluate(`(()=>{const el=document.querySelector('.vo-terminal');const r=el.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
	for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
	await pause(200);

	const failures = [];
	const check = (name, condition, got) => { if (!condition) failures.push({ case: name, got }); console.log('TERMAPP_CASE', JSON.stringify({ name, ok: !!condition })); };

	// 1. node REPL
	await line('node');
	await waitText('Welcome to Node.js', 'node banner');
	await line('40+2');
	await waitText('42', 'node eval');
	await line('.exit');
	await waitText('workspace$ node', 'back to dsh after node');
	let text = await termText();
	check('node 40+2 => 42 and .exit returns to dsh', /node[\s\S]*40\+2[\s\S]*42[\s\S]*workspace\$\s*$/.test(text), text.slice(-120));

	// 2. python3 REPL: echo, input(), Ctrl+C in a loop, Ctrl+D
	await line('python3');
	await waitText('>>>', 'python prompt');
	await line('1+1');
	await waitText('2', 'python eval');
	await line('v = input()');
	await pause(400);
	await line('vida');
	await pause(400);
	await line('v');
	await waitText(`'vida'`, 'python input()');
	await line('while True: pass');
	await pause(1000);
	await ctrlC();
	await waitText('KeyboardInterrupt', 'python Ctrl+C');
	text = await termText();
	check('python3 echo, input() and Ctrl+C interrupt a loop', /1\+1[\s\S]*2[\s\S]*'vida'[\s\S]*KeyboardInterrupt/.test(text), text.slice(-160));
	await ctrlD();
	await waitText('KeyboardInterrupt>>> ', 'python exits');
	await pause(400);
	await line('echo python-done');
	await waitText('python-done', 'back to dsh after python');

	// 3. a shebang python3 script written to ~ creates a file cat reads
	await line('cd');
	await line(`printf '#!/usr/bin/env python3\\nopen("termapp-made.txt","w").write("shebang ok")\\n' > termapp-sb.py`);
	await line('chmod +x termapp-sb.py');
	await line('./termapp-sb.py');
	await pause(400);
	await line('cat termapp-made.txt');
	await waitText('shebang ok', 'shebang script output');
	text = await termText();
	check('shebang python3 script writes a file cat reads', /shebang ok/.test(text), text.slice(-120));
	await line('rm -f termapp-sb.py termapp-made.txt');

	if (browserErrors.length) failures.push({ case: 'browser exceptions', got: JSON.stringify(browserErrors) });
	console.log('TERMAPP_SUMMARY', JSON.stringify({ failures }));
	assert.deepEqual(failures, [], 'Terminal app regressions');
} finally {
	if (socket?.readyState === WebSocket.OPEN) socket.close();
	if (page) await fetch(endpoint + '/json/close/' + page.id).catch(() => {});
}

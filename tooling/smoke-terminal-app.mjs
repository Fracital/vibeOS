// Drive the real Terminal app on a served build with real keystrokes and read
// the terminal text, so it tests what a user types: the node REPL, the python3
// REPL (expression echo, input(), Ctrl+C in an infinite loop, Ctrl+D), and a
// shebang python3 script that writes a file the shell then reads. It drives the
// UI only (no kernel import), so it runs against the protected dist. It starts
// its own headless Chromium on a private port with a throwaway profile (via
// tooling/cdp-browser.mjs); it never attaches to an existing browser and never
// touches the estrogen CDP port 9357 or its profile.
import assert from 'node:assert/strict';
import { launchBrowser, openPage, pause } from './cdp-browser.mjs';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
// A private debug port for this smoke's own Chromium. Never 9357.
const port = Number(process.env.VIBEOS_CDP_PORT) || 9411;
assert.ok(port !== 9357, 'refusing to use the estrogen CDP port 9357');
const strip = (s) => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\u001b[=>]/g, '');

const browser = await launchBrowser(port, 'terminal-app');
try {
	const page = await openPage(browser.endpoint);
	await page.goto(origin);
	await page.waitFor('document.querySelector("#vibeos-root")?.dataset.booted', 'vibeOS boot', 180000, (v) => v === 'true');
	// open the dsh Terminal and focus it
	await page.eval(`document.querySelector('.vo-welcome .vo-welcome-button')?.click(); window.vibeosApps.launch('vibeos-terminal.desktop'); true`);
	await page.waitFor(`document.querySelector('.vo-terminal .xterm-rows')?.textContent?.includes('workspace$')`, 'dsh prompt', 30000, Boolean);
	const box = await page.center('.vo-terminal');
	assert.ok(box, 'terminal element found');
	await page.click(box.x, box.y);
	await pause(200);

	const term = async () => strip(await page.eval(`document.querySelector('.vo-terminal .xterm-rows')?.textContent || ''`));
	const waitText = async (needle, label, ms = 60000) => {
		const end = Date.now() + ms;
		while (Date.now() < end) { if ((await term()).includes(needle)) return; await pause(150); }
		throw Error('Timed out waiting for ' + label + ' (terminal: ' + JSON.stringify((await term()).slice(-140)) + ')');
	};
	const keyEvent = async (key, code, text, modifiers = 0) => {
		await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key, windowsVirtualKeyCode: code, ...(text ? { text } : {}), modifiers });
		await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, windowsVirtualKeyCode: code, modifiers });
	};
	const enter = () => keyEvent('Enter', 13, '\r');
	const ctrlC = () => keyEvent('c', 67, undefined, 2);
	const ctrlD = () => keyEvent('d', 68, undefined, 2);
	const line = async (text) => { await page.send('Input.insertText', { text }); await pause(60); await enter(); await pause(120); };

	const failures = [];
	const check = (name, condition, got) => { if (!condition) failures.push({ case: name, got }); console.log('TERMAPP_CASE', JSON.stringify({ name, ok: !!condition })); };

	// 1. node REPL
	await line('node');
	await waitText('Welcome to Node.js', 'node banner');
	await line('40+2');
	await waitText('42', 'node eval');
	await line('.exit');
	await waitText('workspace$ node', 'back to dsh after node');
	let text = await term();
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
	text = await term();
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
	text = await term();
	check('shebang python3 script writes a file cat reads', /shebang ok/.test(text), text.slice(-120));
	await line('rm -f termapp-sb.py termapp-made.txt');

	console.log('TERMAPP_SUMMARY', JSON.stringify({ failures }));
	assert.deepEqual(failures, [], 'Terminal app regressions');
} finally {
	await browser.close();
}

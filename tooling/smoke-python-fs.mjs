// Browser regression for python3 running against the guest filesystem: files
// python3 writes are the user's real files (cat reads them), python3 reads the
// user's files, os.listdir and os.getcwd follow the cwd, and a shebang script
// writes a file. It imports /src/dom/kernel.ts, so point VIBEOS_TEST_URL at a
// dev server that serves the source. It starts its own headless Chromium on a
// private port with a throwaway profile (tooling/cdp-browser.mjs); it never
// attaches to an existing browser and never touches the estrogen CDP port 9357.
import assert from 'node:assert/strict';
import { launchBrowser, openPage } from './cdp-browser.mjs';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const port = Number(process.env.VIBEOS_CDP_PORT) || 9412;
assert.ok(port !== 9357, 'refusing to use the estrogen CDP port 9357');

const browser = await launchBrowser(port, 'python-fs');
try {
	const page = await openPage(browser.endpoint);
	await page.goto(origin);
	await page.waitFor('document.querySelector("#vibeos-root")?.dataset.booted', 'vibeOS boot', 180000, (v) => v === 'true');
	await page.eval(`(async () => {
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
	const run = (cmd) => page.eval(`(async () => { const r = await window.__fsk.exec(${JSON.stringify(cmd)}, { cwd: window.__fsdir }); return { stdout: r.stdout, stderr: r.stderr, exitCode: r.exitCode }; })()`);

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
		(r) => r.exitCode === 0 && r.stdout.trim() === '/home/user/pyfs-smoke');
	await expect('a shebang python3 script writes a file',
		`./mk.py && cat made.txt`,
		(r) => r.exitCode === 0 && r.stdout === 'by shebang');

	await page.eval(`window.__fsk.exec('rm -rf ' + JSON.stringify(window.__fsdir))`);
	if (page.errors.length) failures.push({ case: 'browser exceptions', reason: JSON.stringify(page.errors.slice(0, 5)) });
	console.log('PYFS_SUMMARY', JSON.stringify({ failures }));
	assert.deepEqual(failures, [], 'python3 guest filesystem regressions');
} finally {
	await browser.close();
}

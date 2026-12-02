// Browser regression for pip on micropip and python3 -m. Installs a pure-Python
// package, imports it, lists and uninstalls it, runs a stdlib module with -m,
// and checks a bad package fails with a clear error. It imports
// /src/dom/kernel.ts, so point VIBEOS_TEST_URL at a dev server that serves the
// source, and it needs network to files.pythonhosted.org (CORS-enabled).
// Starts its own headless Chromium on a private port with a throwaway profile
// (tooling/cdp-browser.mjs); never attaches to an existing browser, never 9357.
import assert from 'node:assert/strict';
import { launchBrowser, openPage } from './cdp-browser.mjs';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const port = Number(process.env.VIBEOS_CDP_PORT) || 9413;
assert.ok(port !== 9357, 'refusing to use the estrogen CDP port 9357');

const browser = await launchBrowser(port, 'python-pip');
try {
	const page = await openPage(browser.endpoint);
	await page.goto(origin);
	await page.waitFor('document.querySelector("#vibeos-root")?.dataset.booted', 'vibeOS boot', 180000, (v) => v === 'true');
	await page.eval(`(async () => { window.__k = await (await import('/src/dom/kernel.ts')).getKernel(); return true; })()`);
	const run = (cmd) => page.eval(`(async () => { const r = await window.__k.exec(${JSON.stringify(cmd)}, { cwd: '/home/user/workspace' }); return { stdout: r.stdout, stderr: r.stderr, exitCode: r.exitCode }; })()`);

	const failures = [];
	const expect = async (name, cmd, test) => {
		const result = await run(cmd);
		console.log('PYPIP_CASE', JSON.stringify({ name, exitCode: result.exitCode, out: result.stdout.slice(0, 200), err: result.stderr.slice(0, 200) }));
		try { assert.ok(test(result), 'unexpected result'); }
		catch (error) { failures.push({ case: name, result, reason: error.message }); }
	};

	// python3 -m MODULE (runpy)
	await expect('python3 -m json.tool',
		`printf '{"b":2,"a":1}' | python3 -m json.tool`,
		(r) => r.exitCode === 0 && /"b": 2/.test(r.stdout) && /"a": 1/.test(r.stdout));
	// import micropip auto-loads
	await expect('import micropip auto-loads',
		`python3 -c "import micropip; print('MP', micropip.__version__)"`,
		(r) => r.exitCode === 0 && /MP \d/.test(r.stdout));
	// pip install a pure-Python package, then import it
	await expect('pip install tabulate',
		'pip install tabulate',
		(r) => r.exitCode === 0 && /Successfully installed tabulate-/.test(r.stdout));
	await expect('import the installed package',
		`python3 -c "import tabulate; print('TABULATE', tabulate.__version__)"`,
		(r) => r.exitCode === 0 && /TABULATE \d/.test(r.stdout));
	// python3 -m pip is the same driver
	await expect('python3 -m pip list shows it',
		'python3 -m pip list',
		(r) => r.exitCode === 0 && /tabulate/.test(r.stdout) && /micropip/.test(r.stdout));
	await expect('pip freeze pins a version',
		'pip freeze',
		(r) => r.exitCode === 0 && /tabulate==\d/.test(r.stdout));
	await expect('pip show reports metadata',
		'pip show tabulate',
		(r) => r.exitCode === 0 && /Name: tabulate/.test(r.stdout));
	await expect('pip uninstall removes it',
		'pip uninstall tabulate',
		(r) => r.exitCode === 0 && /Successfully uninstalled tabulate-/.test(r.stdout));
	// a package with no wheel fails clearly, like pip
	await expect('pip install a nonexistent package fails',
		'pip install vibeos-no-such-package-xyz-123',
		(r) => r.exitCode === 1 && /ERROR:/.test(r.stderr));

	if (page.errors.length) failures.push({ case: 'browser exceptions', reason: JSON.stringify(page.errors.slice(0, 5)) });
	console.log('PYPIP_SUMMARY', JSON.stringify({ failures }));
	assert.deepEqual(failures, [], 'pip / python3 -m regressions');
} finally {
	await browser.close();
}

// Browser regression for `npm i` failing with "'#' not followed by identifier"
// (Firefox; Chromium says "Invalid or unexpected token"). dsh starts a
// foreground command with the async ProcessManager.spawn, which ran a plain
// host binary such as /bin/npm by evaluating its synthetic /bin placeholder
// ("#!/bin/sh") as JavaScript. Also covers a BOM or hashbang at the start of
// each file the node loaders evaluate: CommonJS with a BOM and hashbang,
// require() of one, an ES module with a hashbang, import() of it from
// node -e, and a hashbang script run by path.
//
// Each command runs as `dsh -c` through the native session's spawnCapture, so
// it works on a dev server, a built dist or the live site alike. NETWORK=1
// adds `npm i left-pad` (registry fetch) and a require of it; those cases are
// reported, and fail the run only with NETWORK=require.
// Launches its own browser and never uses the estrogen CDP port 9357.
//   node --max-old-space-size=2048 tooling/smoke-npm-hashbang.mjs URL chromium|firefox PORT
import { launchBrowser, openPage } from './cdp-browser.mjs';
import { startFirefox } from './xfwm-firefox-bidi.mjs';

const [url = 'http://127.0.0.1:4481/', browser = 'chromium', portArg = '9481'] = process.argv.slice(2);
const port = Number(portArg);
if (port === 9357) throw Error('refusing the estrogen CDP port 9357');
const network = process.env.NETWORK ?? '0';
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const DIR = '/home/user/.smoke-npm-hashbang';
const BOM = '﻿';
const files = {
	'bom.js': BOM + '#!/usr/bin/env node\nconsole.log("bom-cjs-ok")\n',
	'lib.js': BOM + '#!/usr/bin/env node\nmodule.exports = "required-ok"\n',
	'hb.mjs': '#!/usr/bin/env node\nconsole.log("esm-ok")\nexport const v = "import-ok"\n',
	'run.js': '#!/usr/bin/env node\nconsole.log("script-ok")\n',
	'pkg/package.json': '{"name":"smoke-pkg","version":"1.0.0"}\n',
	'sub/script.js': 'console.log(require("./helper.js") + " " + process.cwd())\n',
	'sub/helper.js': 'module.exports = "subdir-script-ok"\n',
};
const setup = [`rm -rf ${DIR}`, `mkdir -p ${DIR}/pkg ${DIR}/empty ${DIR}/sub`]
	// node writes the exact bytes: a dsh redirect of binary output re-encodes
	// bytes above 0x7f (see the redirect case below).
	.concat(Object.entries(files).map(([name, text]) => `node -e "require('fs').writeFileSync('${DIR}/${name}', Buffer.from('${Buffer.from(text).toString('base64')}', 'base64'))"`))
	.join(' && ');
const parseError = /not followed by identifier|Invalid or unexpected token/;
const cases = [
	['npm i in an empty directory', `cd ${DIR}/empty && npm i`, (r) => r.status === 0],
	['npm i with a package.json', `cd ${DIR}/pkg && npm i`, (r) => r.status === 0],
	['npm --version', 'npm --version', (r) => r.status === 0 && /\d+\.\d+/.test(r.stdout)],
	['npx --version', 'npx --version', (r) => r.status === 0 && /\d+\.\d+/.test(r.stdout)],
	['node on a CommonJS file with a BOM and a hashbang', `cd ${DIR} && node bom.js`, (r) => r.status === 0 && r.stdout.includes('bom-cjs-ok')],
	['require() of a file with a BOM and a hashbang', `cd ${DIR} && node -e "console.log(require('./lib.js'))"`, (r) => r.status === 0 && r.stdout.includes('required-ok')],
	['node on an ES module with a hashbang', `cd ${DIR} && node hb.mjs`, (r) => r.status === 0 && r.stdout.includes('esm-ok')],
	['import() of an ES module with a hashbang from node -e', `cd ${DIR} && node -e "import('./hb.mjs').then(m=>console.log(m.v),e=>console.log('import-fail',e.message))"`, (r) => r.status === 0 && r.stdout.includes('import-ok')],
	['a hashbang script run by path', `cd ${DIR} && chmod +x run.js && ./run.js`, (r) => r.status === 0 && r.stdout.includes('script-ok')],
	['node script.js from a subdirectory', `cd ${DIR}/sub && node script.js`, (r) => r.status === 0 && r.stdout.includes(`subdir-script-ok ${DIR}/sub`)],
];
// Reported, never failing: a BOM (3 bytes) and "a" through base64 -d into a file.
const diagnostics = [['base64 -d of a BOM redirected to a file keeps 4 bytes', `echo 77u/YQ== | base64 -d > ${DIR}/bom.bin && wc -c < ${DIR}/bom.bin`, (r) => r.status === 0 && r.stdout.trim() === '4']];
const networkCases = [
	['npm i left-pad', `cd ${DIR}/pkg && npm i left-pad && ls node_modules && cat package.json`, (r) => r.status === 0 && r.stdout.includes('left-pad')],
	['require of the installed left-pad', `cd ${DIR}/pkg && node -e "console.log(require('left-pad')('x',3))"`, (r) => r.status === 0 && r.stdout === '  x\n'],
];

let evaluate, stop;
if (browser === 'firefox') {
	const ff = await startFirefox({ port, width: 1280, height: 800 });
	stop = ff.stop;
	await ff.send('browsingContext.navigate', { context: ff.context, url, wait: 'none' });
	evaluate = ff.evaluate;
} else {
	const b = await launchBrowser(port, 'npm-hashbang');
	stop = b.close;
	const page = await openPage(b.endpoint);
	await page.goto(url);
	evaluate = (expression) => page.eval(expression);
}
const frame = 'document.querySelector("iframe.vo-native-session-frame")?.contentWindow?.vibeosSession';
const run = (cmd, ms = 120000) =>
	evaluate(`(async () => {
		const s = ${frame}, d = new TextDecoder();
		const done = s.spawnCapture(['/bin/dsh', '-c', ${JSON.stringify(cmd)}], { cwd: '/home/user' })
			.then(r => ({ status: r.status, stdout: d.decode(r.stdout), stderr: d.decode(r.stderr) }), e => ({ status: null, stdout: '', stderr: 'THROWN ' + (e && e.message || e) }));
		const late = new Promise((res) => setTimeout(() => res({ status: null, stdout: '', stderr: 'TIMEOUT' }), ${ms}));
		return Promise.race([done, late]);
	})()`);
let failures = 0;
try {
	for (const end = Date.now() + 300000; ; ) {
		let ready;
		try { ready = await evaluate(`(async () => { const s = ${frame}; if (!s) return false; await s.ready; return true; })()`); } catch {}
		if (ready === true) break;
		if (Date.now() > end) throw Error('the native session did not start');
		await pause(1000);
	}
	const prepared = await run(setup);
	if (prepared.status !== 0) throw Error('setup failed: ' + JSON.stringify(prepared));
	const all = [...cases, ...diagnostics.map((c) => [...c, true]), ...(network === '0' ? [] : networkCases.map((c) => [...c, network !== 'require']))];
	for (const [name, cmd, pass, reportOnly] of all) {
		const r = await run(cmd);
		const ok = pass(r) && !parseError.test(r.stdout + r.stderr);
		if (!ok && !reportOnly) failures++;
		console.log('NPM_HASHBANG_CASE ' + JSON.stringify({ browser, name, pass: ok, ...(reportOnly ? { reportOnly } : {}), result: r }));
	}
	await run(`rm -rf ${DIR}`);
	console.log('NPM_HASHBANG_SUMMARY ' + JSON.stringify({ browser, url, cases: all.length, failures }));
} finally {
	await stop();
}
process.exit(failures ? 1 : 0);

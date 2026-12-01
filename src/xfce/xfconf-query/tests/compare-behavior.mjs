// Behavior differential of one build: the wasm xfconf-query
// (?native-xfconf-query=0) against the JS port (the default URL), same
// argv, comparing stdout and stderr bytes and the raw wait status. Cases
// cover every option, GOption parsing edge, value type and conversion
// error, the channel and property operations, and the monitor's output
// and signals. Each side starts from an empty test channel.
//
// QUERY_BROWSER=Chromium|Firefox, QUERY_DIST=<built dist> (default dist),
// QUERY_KERNEL=page|worker (default page, the default URL's kernel),
// QUERY_OUT=<dir> for the JSON results (default .parity).
// Firefox runs headed: VIBEOS_FIREFOX_HEADED=1 under xvfb-run -a.
import {createServer} from 'node:http';
import {createReadStream, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {stat} from 'node:fs/promises';
import {resolve, extname, join} from 'node:path';
import {createServer as createTCP} from 'node:net';
import assert from 'node:assert/strict';
import {launchBrowser, openPage, pause} from '../../../../tooling/cdp-browser.mjs';
import {startFirefox} from '../../../../tooling/xfwm-firefox-bidi.mjs';

const browser = process.env.QUERY_BROWSER;
assert.ok(['Chromium', 'Firefox'].includes(browser));
const kernel = process.env.QUERY_KERNEL ?? 'page';
assert.ok(['page', 'worker'].includes(kernel));
const root = resolve(process.env.QUERY_DIST ?? 'dist');
const outDir = resolve(process.env.QUERY_OUT ?? '.parity');
// QUERY_REFERENCE_JSON=<results of another browser's run, same kernel> skips
// the wasm side and compares this browser's JS port against that wasm
// output. Chromium needs it: its wasm xfconf-query blocks the page main
// thread partway through the suite (the hanging case moves when one is
// skipped), while Firefox's wasm runs every case.
const referenceJson = process.env.QUERY_REFERENCE_JSON;
mkdirSync(outDir, {recursive: true});
const mime = {'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.wasm':'application/wasm','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.data':'application/octet-stream','.gz':'application/octet-stream'};
const server = createServer(async (req, res) => {
	res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
	res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
	res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
	res.setHeader('Cache-Control', 'no-store');
	try {
		let file = resolve(root, '.' + decodeURIComponent(new URL(req.url, 'http://localhost').pathname));
		if (!file.startsWith(root + '/') && file !== root) throw Error('bad path');
		let s = await stat(file);
		if (s.isDirectory()) { file = resolve(file, 'index.html'); s = await stat(file); }
		res.setHeader('Content-Type', mime[extname(file)] ?? 'application/octet-stream');
		res.setHeader('Content-Length', s.size);
		createReadStream(file).pipe(res);
	} catch { res.statusCode = 404; res.end('not found'); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const site = 'http://127.0.0.1:' + server.address().port;
async function freePort() {
	const s = createTCP(); await new Promise(r => s.listen(0, '127.0.0.1', r));
	const p = s.address().port; await new Promise(r => s.close(r));
	return p === 4321 || p === 9357 ? freePort() : p;
}

const chan = 'vibeos-port-query-behavior';
const c = ['-c', chan];
const prop = (p, ...args) => [...c, '-p', p, ...args];
// [name, argv] run in order; a later case may read what an earlier one set.
const cases = [
	['version', ['-V']], ['version long', ['--version']], ['version with others', ['-V', '-c', 'x', '-l']],
	['help', ['--help']], ['help short', ['-h']], ['help question', ['-?']], ['help all', ['--help-all']], ['help group', ['--help-foo']],
	['help after version', ['-Vh']], ['unknown long', ['--bogus']], ['unknown short', ['-x']], ['unknown in group', ['-Vx']],
	['missing channel arg', ['-c']], ['missing property arg', ['-p']], ['missing set arg', ['-s']], ['missing type arg', ['-t']],
	['channel equals', ['--channel=' + chan, '-l']], ['grouped short with arg', ['-lc', chan]], ['empty argv', []], ['dash only', ['-']],
	['double dash stops', ['--', '-V']], ['positional ignored', ['extra', '-c', chan, '-l']],
	['no property', [...c]], ['create and reset', prop('/x', '-n', '-r')], ['list with create', [...c, '-l', '-n']], ['list with reset', [...c, '-l', '-r']],
	['empty channel list', ['-c', 'vibeos-port-query-empty', '-l']], ['empty channel verbose', ['-c', 'vibeos-port-query-empty', '-lv']],
	['missing property', prop('/missing')], ['set missing without create', prop('/missing', '-s', '1')],
	['create without type', prop('/new', '-n', '-s', '1')], ['unknown type', prop('/new', '-n', '-t', 'foo', '-s', '1')],
	['create string', prop('/string', '-n', '-t', 'string', '-s', 'h\u00e9llo w\u00f6rld')], ['read string', prop('/string')],
	['create empty string', prop('/empty', '-n', '-t', 'string', '-s', '')], ['read empty string', prop('/empty')],
	['create int', prop('/int', '-n', '-t', 'int', '-s', '-42')], ['int overflow', prop('/int', '-s', '99999999999')], ['read int', prop('/int')],
	['int hex', prop('/int', '-s', '0x1f')], ['int octal', prop('/int', '-s', '017')], ['int garbage', prop('/int', '-s', '12abc')], ['read int again', prop('/int')],
	['create uint', prop('/uint', '-n', '-t', 'uint', '-s', '4000000000')], ['uint negative', prop('/uint', '-s', '-1')], ['read uint', prop('/uint')],
	['create int64', prop('/int64', '-n', '-t', 'int64', '-s', '-9223372036854775808')], ['read int64', prop('/int64')],
	['create uint64', prop('/uint64', '-n', '-t', 'uint64', '-s', '18446744073709551615')], ['read uint64', prop('/uint64')],
	['create double', prop('/double', '-n', '-t', 'double', '-s', '1.25')], ['double exp', prop('/double', '-s', '1e10')], ['read double', prop('/double')],
	['double inf', prop('/double', '-s', 'inf')], ['read double inf', prop('/double')], ['double garbage', prop('/double', '-s', 'x1')],
	['create float', prop('/float', '-n', '-t', 'float', '-s', '0.5')], ['read float', prop('/float')],
	['create bool', prop('/bool', '-n', '-t', 'bool', '-s', 'true')], ['bool garbage', prop('/bool', '-s', 'yes')], ['toggle', prop('/bool', '-T')], ['read toggled', prop('/bool')],
	['toggle non bool', prop('/int', '-T')], ['toggle missing', prop('/missing', '-T')],
	['create uchar', prop('/uchar', '-n', '-t', 'uchar', '-s', '200')], ['uchar overflow', prop('/uchar', '-s', '300')], ['read uchar', prop('/uchar')],
	['create char', prop('/char', '-n', '-t', 'char', '-s', '-5')], ['read char', prop('/char')],
	['create int16', prop('/int16', '-n', '-t', 'int16', '-s', '-300')], ['read int16', prop('/int16')],
	['create uint16', prop('/uint16', '-n', '-t', 'uint16', '-s', '60000')], ['read uint16', prop('/uint16')],
	['change type', prop('/int', '-t', 'string', '-s', 'now text')], ['read changed type', prop('/int')],
	['create array', prop('/array', '-n', '-t', 'int', '-s', '1', '-t', 'string', '-s', 'two', '-t', 'bool', '-s', 'false')], ['read array', prop('/array')],
	['array count mismatch', prop('/array', '-s', 'a', '-s', 'b')], ['array keep types', prop('/array', '-s', '7', '-s', 'seven', '-s', 'true')], ['read array kept', prop('/array')],
	['array convert error', prop('/array', '-s', 'x', '-s', 'y', '-s', 'z')], ['array to single', prop('/array', '-s', 'one')],
	['force array', prop('/forced', '-n', '-a', '-t', 'string', '-s', 'only')], ['read forced', prop('/forced')],
	['create child a', prop('/tree/a', '-n', '-t', 'int', '-s', '1')], ['create child b', prop('/tree/b', '-n', '-t', 'string', '-s', 'bee')],
	['create deep', prop('/tree/sub/c', '-n', '-t', 'bool', '-s', 'true')],
	['list', [...c, '-l']], ['list verbose', [...c, '-lv']], ['list prefix', [...c, '-l', '-p', '/tree']], ['list prefix verbose', [...c, '-lv', '-p', '/tree']],
	['list missing prefix', [...c, '-l', '-p', '/nowhere']], ['channels', ['-l']],
	['reset', prop('/bool', '-r')], ['read reset', prop('/bool')], ['reset missing', prop('/missing', '-r')],
	['reset tree not recursive', prop('/tree', '-r')], ['read after shallow', prop('/tree/a')],
	['recursive reset', prop('/tree', '-r', '-R')], ['read after recursive', prop('/tree/b')],
	['property without slash', prop('noslash')], ['create without slash', prop('noslash', '-n', '-t', 'int', '-s', '1')],
];

let host, page;
const S = 'document.querySelector("iframe.vo-native-session-frame")?.contentWindow?.vibeosSession';
async function boot(query) {
	const url = site + '/' + query;
	await (browser === 'Chromium' ? page.goto(url) : host.send('browsingContext.navigate', {context: host.context, url, wait: 'none'}));
	const start = Date.now();
	for (;;) {
		try { if (await page.eval(`(async()=>{const s=${S};if(!s)return false;await s.ready;return true;})()`)) break; } catch {}
		if (Date.now() - start > 120000) throw Error('session did not start for ' + query);
		await pause(250);
	}
	// The boot splash covers the desktop and takes its clicks until it fades.
	// Under load the page main thread can block past one 30 s evaluate while
	// native apps start (CDP Runtime.evaluate timed out, 2026-12-01 at load
	// 75), so a failed read counts as "still covered" until the deadline.
	const covered = () => page.eval('(()=>{const l=document.getElementById("vo-loader");return !!l&&l.getClientRects().length>0&&getComputedStyle(l).opacity!=="0";})()').catch(() => true);
	for (const until = Date.now() + 180000; await covered();) {
		if (Date.now() > until) throw Error('boot splash did not clear for ' + query);
		await pause(250);
	}
	await pause(1500);
	return page.eval(`(()=>{const s=${S};return {ports:(s.services.nativePorts??[]).map(p=>p.id),worker:!!s.kernel.spawnPage};})()`);
}
// Installed in the page once per boot; each case is its own evaluation so
// no single CDP or BiDi call outlives its timeout.
const install = function (chan) {
	const s = document.querySelector('iframe.vo-native-session-frame').contentWindow.vibeosSession;
	const sleep = ms => new Promise(r => setTimeout(r, ms));
	const raw = (args) => {
		const buffers = {1: [], 2: []};
		const {pid} = s.spawn(['xfconf-query', ...args], {pipe(fd, bytes) { buffers[fd].push(...bytes); }});
		const text = fd => new TextDecoder().decode(Uint8Array.from(buffers[fd]));
		// 60 s, under the 90 s CDP evaluate, so a hung process is recorded as
		// {timeout} for its case instead of ending the whole cell (the wasm
		// reference hangs on "-p noslash -n" in Chromium, 2026-12-01).
		const exited = Promise.race([s.kernel.exited(pid), sleep(60000).then(() => null)]).then(status => status == null ? {timeout: true, stdout: text(1), stderr: text(2)} : {code: (status >> 8) & 255, signal: status & 127, stdout: text(1), stderr: text(2)});
		return {pid, exited, text};
	};
	const runtimes = new Set();
	const until = async (test, label) => { const t = Date.now(); while (!test()) { if (Date.now() - t > 90000) throw Error('timeout ' + label); await sleep(20); } };
	window.__query = {
		runtimes,
		async run(args) {
			const r = raw(args);
			const result = await r.exited;
			const e = s.kernel.events.find(e => e.kind === 'spawn' && e.pid === r.pid);
			if (e) runtimes.add(e.runtime);
			return result;
		},
		async monitor(args, signal) {
			const m = raw(args);
			await until(() => m.text(1).includes('Start monitoring'), 'monitor start');
			for (const step of [['-p', '/mon', '-n', '-t', 'int', '-s', '5'], ['-p', '/monitor-other', '-n', '-t', 'string', '-s', 'x y'], ['-p', '/mon', '-s', '6'], ['-p', '/mon', '-r'], ['-p', '/monitor-other', '-r']]) {
				await raw(['-c', chan, ...step]).exited;
				await sleep(150);
			}
			await sleep(1500);
			s.kill(m.pid, signal);
			return m.exited;
		},
	};
	return true;
};
async function suite() {
	await page.eval('(' + install.toString() + ')(' + JSON.stringify(chan) + ')');
	// Progress on stderr: a case that hangs past the 90 s CDP evaluate names
	// itself instead of ending the run with a bare timeout.
	const run = args => { console.error('case', Date.now() - t0, JSON.stringify(args)); return page.eval('window.__query.run(' + JSON.stringify(args) + ')'); };
	const out = {};
	await run(['-c', chan, '-p', '/', '-r', '-R']);
	for (const [name, args] of cases) {
		// Named reference defect (2026-12-01): in Chromium the wasm
		// xfconf-query blocks the page main thread past the 90 s CDP
		// evaluate on a property name without a leading slash, get or create,
		// page and Worker kernel alike. Neither side runs these two cases
		// there; Firefox runs and compares them byte for byte.
		if (browser === 'Chromium' && !referenceJson && (name === 'property without slash' || name === 'create without slash')) continue;
		// xfconfd writes a channel file WRITE_TIMEOUT (5 s) after its first
		// change, and ListChannels reads only those files. Wait it out on both
		// sides so -l does not depend on how fast the earlier cases ran.
		if (name === 'channels') await pause(6000);
		out[name] = await run(args);
	}
	for (const [name, args, signal] of [['monitor verbose prefix', ['-c', chan, '-m', '-v', '-p', '/mon'], 2], ['monitor plain', ['-c', chan, '-m'], 15], ['monitor verbose hup', ['-c', chan, '-m', '-v'], 1]])
		out[name] = await page.eval('window.__query.monitor(' + JSON.stringify(args) + ',' + signal + ')');
	await run(['-c', chan, '-p', '/', '-r', '-R']);
	return {out, runtimes: await page.eval('[...window.__query.runtimes]')};
}

let failed = 0;
const t0 = Date.now();
try {
	const port = await freePort();
	if (browser === 'Chromium') {
		host = await launchBrowser(port, 'query-behavior');
		page = await openPage(host.endpoint, {width: 1280, height: 900});
	} else {
		host = await startFirefox({port, width: 1280, height: 900, onError: () => {}});
		page = {eval: host.evaluate};
	}
	const k = kernel === 'worker' ? 'kernel=worker' : '';
	console.error('boot wasm', Date.now() - t0);
	let refState, expected;
	if (referenceJson) {
		const reference = JSON.parse(readFileSync(referenceJson, 'utf8'));
		assert.equal(reference.kernel, kernel, 'the reference must use the same kernel');
		({refState, expected} = reference);
	} else {
		refState = await boot('?native-xfconf-query=0' + (k ? '&' + k : ''));
		assert.ok(!refState.ports.includes('xfconf-query'));
		assert.equal(refState.worker, kernel === 'worker');
		expected = await suite();
	}
	assert.deepEqual(expected.runtimes, ['wasm']);
	console.error('boot js', Date.now() - t0);
	const candState = await boot(k ? '?' + k : '');
	assert.ok(candState.ports.includes('xfconf-query'));
	const actual = await suite();
	assert.deepEqual(actual.runtimes, ['js']);
	writeFileSync(join(outDir, 'xfconf-query-behavior-' + browser + '-' + kernel + '.json'), JSON.stringify({browser, kernel, refState, candState, expected, actual}, null, 2));
	for (const [name, value] of Object.entries(expected.out)) {
		// GLib log lines carry the process id and the wall clock time; both are
		// per run, so only they are masked. Every other byte is compared.
		const norm = v => JSON.stringify(v).replace(/\(xfconf-query:\d+\)/g, '(xfconf-query:PID)').replace(/ \*\*: \d\d:\d\d:\d\d\.\d{3}: /g, ' **: TIME: ');
		if (norm(value) === norm(actual.out[name])) console.log('PASS', name);
		else { failed++; console.log('DIFF', name, JSON.stringify({wasm: value, js: actual.out[name]})); }
	}
	const total = Object.keys(expected.out).length;
	console.log(browser, kernel, (total - failed) + '/' + total, 'byte/status matches');
} catch (error) {
	console.error(error); failed++;
} finally {
	if (browser === 'Chromium') { await page?.close(); await host?.close(); } else await host?.stop();
	server.close();
}
process.exitCode = failed ? 1 : 0;

#!/usr/bin/env node
// Behavior differential harness for the three vibeOS settings JS ports, as
// .handoff/js-ports-default-on.md requires: the same built site runs the wasm
// program (the reference, no flag) and the JS port (the candidate,
// ?native-<id>=1), and the two are compared for the same inputs: stdout,
// stderr, exit codes, the xfconf writes they make, the files they change, the
// spawn events and the window identity. The harness writes every run to JSON
// and exits nonzero on any difference.
//
// Programs and their port id:
//   xfce4-settings-manager            -> settings
//   xfwm4-settings                    -> xfwm4-settings
//   xfwm4-tweaks-settings             -> xfwm4-settings
//   xfwm4-workspace-settings          -> xfwm4-settings
//   xfdesktop-settings                -> xfdesktop-settings
// All five run as kernel CLI processes (cli descriptors in their port.ts), so
// every invocation, GUI launches included, is spawned through the kernel the
// same way tooling/src/xfce/xfconf-query/tests/compare-real-session.mjs
// spawns xfconf-query: s.spawn(argv, {pipe}) with s.kernel.exited(pid) for the
// wait status. The session, window manager and native CLI ports are reached
// through src/dom/nativeSession.ts (vibeosSession on the session frame) and
// src/vgtk/platform/sessionPage.ts.
//
// Scenarios per program (each run against reference and candidate, each in a
// fresh browser profile, compared exactly):
//   1. cli             -V/-v, --help, --help-all, --help-gtk, an unknown
//                      option, a missing option argument, a positional
//                      argument: stdout, stderr and exit status.
//   2. launch-close    launch, wait for the window through the shared WM
//                      window list (window.vibeosGtkWm.sessions(), not
//                      implementation DOM), close through the WM close
//                      control, compare exit status, the xfconf channel diffs
//                      of xfce4-settings-manager, xfwm4,
//                      xfce4-keyboard-shortcuts and xfce4-desktop, the files
//                      changed under ~/.config (accels.scm, help.rc) and the
//                      kernel spawn events.
//   3. external        launch, set a few properties with xfconf-query while
//                      the dialog is open, close, compare the writes the
//                      dialog made in reaction and the exit status.
//   5. help           launch, focus the window through its title bar, press
//                      Alt+H (the _Help button's mnemonic), compare the
//                      windows the process then has (the "Read the manual"
//                      question of xfce_dialog_show_help), close them
//                      newest first through the WM, compare the exit status,
//                      help.rc and the spawn events.
//   4. settings-manager  (xfce4-settings-manager only) single-click the
//                      Window Manager item and compare the spawned argv and
//                      its parent pid. The wasm window is a Broadway canvas,
//                      so the click goes to a coordinate read from
//                      tooling/compare-settings-ports/coords.json; the port
//                      item is a vgtk DOM element whose rect is measured live.
//
// Only pids, timestamps and window ids are normalized (see normalize.mjs);
// every normalization is listed in the output.
//
// Options:
//   --browser chromium|firefox   default chromium
//   --scale 1|2                  device scale factor (Chromium honors it via
//                                CDP; the shared Firefox BiDi helper is fixed
//                                at devicePixelRatio 1, so Firefox 2x only
//                                selects the coords.json scale2 bucket)
//   --program <name|all>         default all
//   --url <base>                 a cross-origin isolated site (COOP same-
//                                origin, COEP); when omitted the harness
//                                serves --site itself with those headers
//   --site <dir>                 site directory to serve (default $VIBEOS_SITE
//                                or dist) when --url is not given
//   --cdp-port <n>               debugging port (never 9357, never 4321;
//                                a free port is chosen when omitted)
//   --kernel <mode>              kernel mode query for both runs (default:
//                                none, the URL a default-on port runs under)
//   --out <dir>                  output directory (default
//                                .parity/compare-settings-ports)
//   --measure                    launch the reference manager, write
//                                settings-measure.png to --out and print the
//                                window rect, to fill coords.json (Chromium)
//
// Run it through the shared slot wrapper so it takes one of the six browser
// slots; the wrapper also drops DISPLAY=:10 so a browser never opens on the
// xrdp desktop:
//   /home/dev/.cache/vibeos-coord/slot browser \
//     node tooling/compare-settings-ports.mjs --program all --url <site>
// The path to the slot wrapper is not hard-coded here; invoke the harness
// through it. Firefox is headless here; a headed Firefox must run under its
// own xvfb-run (never DISPLAY :10), which the slot wrapper arranges.
//
// The 4 cells of the matrix are Chromium/Firefox times 1x/2x:
//   ... --browser chromium --scale 1
//   ... --browser chromium --scale 2
//   ... --browser firefox  --scale 1
//   ... --browser firefox  --scale 2

import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { mkdir, writeFile, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createTCP } from 'node:net';
import { launchBrowser, openPage } from './cdp-browser.mjs';
import { startFirefox } from './xfwm-firefox-bidi.mjs';
import { driver } from './compare-settings-ports/driver.mjs';
import { PROGRAMS, ALL_PROGRAMS, CHANNELS, CONFIG_FILES, cliCases, resolveProgram } from './compare-settings-ports/programs.mjs';
import { diffChannelMaps } from './compare-settings-ports/channels.mjs';
import { normalize } from './compare-settings-ports/normalize.mjs';
import { compare } from './compare-settings-ports/compare.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const coords = JSON.parse(readFileSync(resolve(here, 'compare-settings-ports/coords.json'), 'utf8'));

function parseArgs(argv) {
	const options = { browser: 'chromium', scale: 1, program: 'all', scenario: null, url: null, site: process.env.VIBEOS_SITE || 'dist', cdpPort: null, kernel: null, out: '.parity/compare-settings-ports', measure: false };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		const next = () => argv[++i];
		if (arg === '--browser') options.browser = next();
		else if (arg === '--scale') options.scale = Number(next());
		else if (arg === '--program') options.program = next();
		else if (arg === '--url') options.url = next();
		else if (arg === '--site') options.site = next();
		else if (arg === '--cdp-port') options.cdpPort = Number(next());
		else if (arg === '--kernel') options.kernel = next();
		else if (arg === '--out') options.out = next();
		else if (arg === '--measure') options.measure = true;
		else if (arg === '--scenario') options.scenario = next();
		else throw new Error('Unknown argument ' + arg);
	}
	if (!['chromium', 'firefox'].includes(options.browser)) throw new Error('--browser must be chromium or firefox');
	if (![1, 2].includes(options.scale)) throw new Error('--scale must be 1 or 2');
	if (options.cdpPort === 9357 || options.cdpPort === 4321) throw new Error('--cdp-port 9357 and 4321 are reserved');
	return options;
}

const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.data': 'application/octet-stream', '.gz': 'application/octet-stream', '.ico': 'image/x-icon', '.map': 'application/json' };

// A static server with the cross-origin isolation headers the native session
// needs (SharedArrayBuffer), falling back to index.html for SPA routes.
async function serveSite(root) {
	const base = resolve(root);
	const server = createServer(async (request, response) => {
		response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
		response.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
		response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
		response.setHeader('Cache-Control', 'no-store');
		try {
			let file = resolve(base, '.' + decodeURIComponent(new URL(request.url, 'http://localhost').pathname));
			if (!file.startsWith(base + '/') && file !== base) throw new Error('bad path');
			let info = await stat(file).catch(() => null);
			if (!info || info.isDirectory()) {
				const indexed = info ? resolve(file, 'index.html') : file;
				info = await stat(indexed).catch(() => null);
				if (info && info.isFile()) file = indexed;
				else { file = resolve(base, 'index.html'); info = await stat(file); }
			}
			response.setHeader('Content-Type', mime[extname(file)] ?? 'application/octet-stream');
			response.setHeader('Content-Length', info.size);
			createReadStream(file).pipe(response);
		} catch {
			response.statusCode = 404;
			response.end('not found');
		}
	});
	await new Promise((done) => server.listen(0, '127.0.0.1', done));
	return { url: 'http://127.0.0.1:' + server.address().port, close: () => server.close() };
}

async function freePort(wanted) {
	if (wanted) return wanted;
	const socket = createTCP();
	await new Promise((done) => socket.listen(0, '127.0.0.1', done));
	const port = socket.address().port;
	await new Promise((done) => socket.close(done));
	return port === 4321 || port === 9357 ? freePort() : port;
}

// Browsers the process currently owns, closed on exit or a signal so none
// leaks and every profile directory is removed.
const live = new Set();
async function closeAll() {
	for (const browser of [...live]) {
		try { await browser.close(); } catch { /* best effort */ }
	}
}
for (const signal of ['SIGINT', 'SIGTERM']) {
	process.on(signal, () => { void closeAll().finally(() => process.exit(130)); });
}

// One fresh browser per run (a fresh profile, hence a fresh guest OPFS home).
// close() kills the browser and removes its profile directory, run on every
// path including failure.
async function withBrowser(options, fn) {
	const port = await freePort(options.cdpPort);
	const errors = [];
	let browser;
	if (options.browser === 'chromium') {
		const host = await launchBrowser(port, 'compare-settings');
		const page = await openPage(host.endpoint, { width: 1280, height: 900 });
		await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: options.scale, mobile: false });
		browser = {
			errors: page.errors,
			eval: (expr) => page.eval(expr),
			goto: (url) => page.goto(url),
			clickAt: (x, y) => page.click(Math.round(x), Math.round(y)),
			// one key with Alt held (mods bit 1), as a user types a mnemonic
			key: async (key, mods = 0) => {
				const alt = (mods & 1) !== 0;
				const code = 'Key' + key.toUpperCase();
				const vk = key.toUpperCase().charCodeAt(0);
				if (alt) await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: 1 });
				await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers: mods });
				await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers: mods });
				if (alt) await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: 0 });
			},
			screenshot: (file) => page.screenshot(file),
			close: async () => { try { await page.close(); } finally { await host.close(); } },
		};
	} else {
		const host = await startFirefox({ port, width: 1280, height: 900, onError: (error) => errors.push(error) });
		browser = {
			errors,
			eval: (expr) => host.evaluate(expr),
			goto: (url) => host.send('browsingContext.navigate', { context: host.context, url, wait: 'none' }),
			clickAt: async (x, y) => { await host.move(Math.round(x), Math.round(y)); await host.press(); await host.release(); },
			key: (key, mods = 0) => host.key(key, mods),
			screenshot: null,
			close: () => host.stop(),
		};
	}
	live.add(browser);
	try {
		return await fn(browser);
	} finally {
		live.delete(browser);
		await browser.close();
	}
}

function buildUrl(base, params) {
	const url = new URL(base);
	for (const [key, value] of Object.entries(params)) if (value != null) url.searchParams.set(key, String(value));
	return url.toString();
}

const readyExpr = "(async()=>{const f=document.querySelector('iframe.vo-native-session-frame');const s=f&&f.contentWindow&&f.contentWindow.vibeosSession;if(!s)return false;try{await s.ready;}catch(e){return 'error:'+String(e);}return !!window.vibeosGtkWm;})()";

async function waitReady(browser) {
	const start = Date.now();
	for (;;) {
		let state = false;
		try { state = await browser.eval(readyExpr); } catch (error) { state = String(error); }
		if (state === true) return;
		if (typeof state === 'string' && state.startsWith('error:')) throw new Error('session failed to start: ' + state);
		if (Date.now() - start > 120000) throw new Error('session did not become ready');
		await new Promise((done) => setTimeout(done, 250));
	}
}

function runDriver(browser, op, config) {
	const expr = '(' + driver.toString() + ')(' + JSON.stringify(op) + ',' + JSON.stringify(config) + ')';
	return browser.eval(expr);
}

// Reduce a raw driver record to what is compared, computing derived fields
// (channel diffs, which files changed) and dropping values that differ by
// construction (the raw dumps, the click source in scenario 4). pids,
// timestamps and window ids are masked afterwards by normalize().
function prepareForCompare(record) {
	if (record.op === 'cli') {
		return {
			op: 'cli',
			program: record.program,
			cases: record.cases.map((c) => ({ name: c.name, args: c.args, windowed: c.windowed, code: c.code, signal: c.signal, stdout: c.stdout, stderr: c.stderr })),
		};
	}
	if (record.op === 'launch-close' || record.op === 'external') {
		const files = {};
		for (const path of CONFIG_FILES) {
			const before = record.filesBefore[path];
			const after = record.filesAfter[path];
			files[path] = {
				beforeStatus: before?.status,
				afterStatus: after?.status,
				changed: JSON.stringify(before?.content ?? null) !== JSON.stringify(after?.content ?? null),
				afterContent: after?.content ?? null,
			};
		}
		return {
			op: record.op,
			program: record.program,
			window: { appId: record.window.appId, program: record.window.program, title: record.window.title },
			closed: record.closed,
			exit: record.exit,
			externalApplied: record.externalApplied,
			channelDiff: diffChannelMaps(record.channelsBefore, record.channelsAfter),
			filesChanged: files,
			spawnEvents: record.spawnEvents,
		};
	}
	if (record.op === 'help') {
		return {
			op: 'help',
			program: record.program,
			windowsAfterHelp: record.windowsAfterHelp.map((w) => ({ title: w.title, appId: w.appId, program: w.program })),
			exit: record.exit,
			helpRc: record.filesAfter['/home/user/.config/xfce4/help.rc'] ?? null,
			helpRcBefore: record.filesBefore['/home/user/.config/xfce4/help.rc'] ?? null,
			spawnEvents: record.spawnEvents,
		};
	}
	if (record.op === 'settings-manager') {
		return {
			op: 'settings-manager',
			program: record.program,
			childName: record.child ? record.child.name : null,
			childArgv: record.child ? record.child.argv : null,
			parentIsManager: record.parentIsManager,
		};
	}
	throw new Error('Cannot prepare unknown record op ' + record.op);
}

// One scenario against one side (reference or candidate) in its own browser.
async function runCell(options, side, program, scenario, url) {
	return withBrowser(options, async (browser) => {
		await browser.goto(url);
		await waitReady(browser);
		if (scenario === 'cli') return runDriver(browser, 'cli', { program: program.name, cases: cliCases(program) });
		if (scenario === 'launch-close') return runDriver(browser, 'launch-close', { program: program.name, channels: CHANNELS, files: CONFIG_FILES });
		if (scenario === 'external') return runDriver(browser, 'external', { program: program.name, channels: CHANNELS, files: CONFIG_FILES, external: program.external });
		if (scenario === 'help') {
			const launched = await runDriver(browser, 'launch-window', { program: program.name, files: CONFIG_FILES });
			if (!launched.windowRect) throw new Error('no WM frame for ' + program.name);
			// the middle of the title bar: focuses the window without hitting
			// the window menu icon or the frame buttons
			await browser.clickAt(launched.windowRect.x + launched.windowRect.width / 2, launched.windowRect.y + 12);
			await new Promise((done) => setTimeout(done, 500));
			await browser.key('h', 1);
			const after = await runDriver(browser, 'pid-windows', { pid: launched.pid, count: 2, timeout: 10000 });
			const finish = await runDriver(browser, 'finish', { pid: launched.pid, since: launched.since, files: CONFIG_FILES });
			return { op: 'help', program: program.name, windowsAfterHelp: after.windows, exit: finish.exit, filesBefore: launched.filesBefore, filesAfter: finish.filesAfter, spawnEvents: finish.spawnEvents };
		}
		if (scenario === 'settings-manager') {
			const manager = await runDriver(browser, 'launch-manager', { program: program.name });
			const itemRect = await runDriver(browser, 'item-rect', { windowId: manager.windowId, itemLabel: program.settingsManager.itemLabel });
			let point;
			if (itemRect.rect) {
				point = { x: itemRect.rect.x, y: itemRect.rect.y, source: 'vgtk-dom' };
			} else {
				const bucket = coords['scale' + options.scale]?.[program.name]?.['window-manager-item'];
				if (!bucket || bucket.dx == null || bucket.dy == null || !manager.windowRect) {
					throw new Error('coords.json: measure the ' + program.settingsManager.itemLabel + ' item for program ' + program.name + ' at scale ' + options.scale + ' (run with --measure), then fill tooling/compare-settings-ports/coords.json');
				}
				point = { x: manager.windowRect.x + bucket.dx, y: manager.windowRect.y + bucket.dy, source: 'coords.json' };
			}
			await browser.clickAt(point.x, point.y);
			const child = await runDriver(browser, 'child-result', { childProgram: program.settingsManager.childProgram, managerPid: manager.managerPid, since: manager.since });
			await runDriver(browser, 'close-window', { windowId: manager.windowId });
			return { op: 'settings-manager', program: program.name, clickSource: point.source, managerPid: manager.managerPid, child: child.child, parentIsManager: child.parentIsManager };
		}
		throw new Error('Unknown scenario ' + scenario);
	});
}

function referenceUrl(base, options) {
	return buildUrl(base, options.kernel ? { kernel: options.kernel } : {});
}
function candidateUrl(base, program, options) {
	return buildUrl(base, { ['native-' + program.portId]: '1', kernel: options.kernel });
}

async function measure(options, base, outDir) {
	const program = resolveProgram('xfce4-settings-manager');
	return withBrowser(options, async (browser) => {
		if (!browser.screenshot) throw new Error('--measure needs Chromium (the Firefox helper exposes no screenshot)');
		await browser.goto(referenceUrl(base, options));
		await waitReady(browser);
		const manager = await runDriver(browser, 'launch-manager', { program: program.name });
		const shot = resolve(outDir, 'settings-measure.png');
		await browser.screenshot(shot);
		await runDriver(browser, 'close-window', { windowId: manager.windowId });
		console.log('measure: window rect', JSON.stringify(manager.windowRect));
		console.log('measure: screenshot', shot);
		console.log('measure: read the Window Manager item center from the PNG, then set');
		console.log('         coords.scale' + options.scale + '.xfce4-settings-manager.window-manager-item.dx = itemCenterX - rect.x');
		console.log('         coords.scale' + options.scale + '.xfce4-settings-manager.window-manager-item.dy = itemCenterY - rect.y');
	});
}

async function main() {
	const options = parseArgs(process.argv.slice(2));
	const outDir = resolve(options.out, options.browser + '-' + options.scale + 'x');
	await mkdir(outDir, { recursive: true });
	const site = options.url ? { url: options.url, close: () => {} } : await serveSite(options.site);
	const header = { browser: options.browser, scale: options.scale, base: site.url, kernel: options.kernel ?? 'none', date: new Date().toISOString() };
	let differences = 0;
	let failures = 0;
	const summary = [];
	try {
		if (options.measure) { await measure(options, site.url, outDir); return 0; }
		const programNames = options.program === 'all' ? ALL_PROGRAMS : options.program.split(',');
		for (const name of programNames) {
			const program = resolveProgram(name);
			for (const scenario of program.scenarios.filter((name) => !options.scenario || options.scenario.split(',').includes(name))) {
				const tag = name + '-' + scenario;
				const applied = new Set();
				let reference;
				let candidate;
				try {
					reference = await runCell(options, 'reference', program, scenario, referenceUrl(site.url, options));
					candidate = await runCell(options, 'candidate', program, scenario, candidateUrl(site.url, program, options));
				} catch (error) {
					failures++;
					summary.push({ tag, error: String(error && error.stack ? error.stack : error) });
					await writeFile(resolve(outDir, tag + '-error.json'), JSON.stringify({ header, tag, error: String(error) }, null, 2));
					console.error('FAIL ' + tag + ': ' + error);
					continue;
				}
				const refPrepared = normalize(prepareForCompare(reference), { applied });
				const candPrepared = normalize(prepareForCompare(candidate), { applied });
				const diffs = compare(refPrepared.value, candPrepared.value);
				differences += diffs.length;
				const out = {
					header, tag, scenario, program: name,
					normalizationsApplied: [...applied].sort(),
					differenceCount: diffs.length,
					differences: diffs,
					referenceRaw: reference,
					candidateRaw: candidate,
					referenceCompared: refPrepared.value,
					candidateCompared: candPrepared.value,
				};
				await writeFile(resolve(outDir, tag + '.json'), JSON.stringify(out, null, 2));
				summary.push({ tag, differences: diffs.length });
				console.log((diffs.length ? 'DIFF ' : 'MATCH ') + tag + ' (' + diffs.length + ' differences)');
			}
		}
		await writeFile(resolve(outDir, 'summary.json'), JSON.stringify({ header, totalDifferences: differences, failures, runs: summary }, null, 2));
		console.log('summary: ' + summary.length + ' runs, ' + differences + ' differences, ' + failures + ' failures; ' + outDir + '/summary.json');
	} finally {
		site.close();
		await closeAll();
	}
	return differences > 0 || failures > 0 ? 1 : 0;
}

main().then((code) => { process.exitCode = code; }).catch((error) => {
	console.error(error);
	process.exitCode = 1;
	void closeAll();
});

// Node smoke for the wasm D-Bus session bus: runs dbus-wasm-scenario.mjs
// against the modules in .parity/dbus-wasm/www with the xfconfd config
// directory persisted through NODEFS in .parity/dbus-wasm/node-state.
// Phase two starts a new router, bus and xfconfd from that directory.
//
// Usage: node wasm/xfce/dbus-wasm/smoke-dbus-node.mjs [--verbose]
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const work = resolve(here, '../../../.parity/dbus-wasm');
const www = resolve(work, 'www');
const state = resolve(work, 'node-state');
const logFile = resolve(work, 'node-log.txt');
const busMode = process.argv.includes('--wasm') ? 'wasm' : 'js';
const verbose = process.argv.includes('--verbose');

rmSync(state, { recursive: true, force: true });
mkdirSync(state, { recursive: true });
writeFileSync(logFile, '');

const { runScenario, Session } = await import(pathToFileURL(resolve(www, 'dbus-wasm-scenario.mjs')).href);
const base = pathToFileURL(`${www}/`);
const persist = { mount: '/home/xfce/.config', nodeDir: state };
const counts = { PASS: 0, FAIL: 0 };
const report = (status, text) => {
	if (status in counts) counts[status]++;
	console.log(`${status} ${text}`);
};
const onLine = (name, stream, text) => {
	appendFileSync(logFile, `[${name} ${stream}] ${text}\n`);
	if (verbose) console.log(`  [${name} ${stream}] ${text}`);
};

const started = Date.now();
try {
	report('INFO', 'phase 1: empty config, bus + xfconfd + clients');
	await runScenario({ base, persist, phase: 'first', report, onLine, busMode });
	report('INFO', 'phase 2: new router, bus and xfconfd over the same NODEFS directory');
	await runScenario({ base, persist, phase: 'second', report, onLine, busMode });

	const local = new Session({ base, persist: null, onLine });
	const selfBus = await local.start('gdbus-wasm-bus', ['selftest', '--self-test']);
	const self = await selfBus.waitFor(/^SELFTEST /);
	report(self.startsWith('SELFTEST PASS') ? 'PASS' : 'FAIL', `same-module transport: ${self.replace(/^SELFTEST (PASS|FAIL) /, '')}`);
	selfBus.raise(15);
	await selfBus.exited;

	const probe = await local.run('xfconf-probe', ['transform']);
	for (const line of probe.stdout) report('NOTE', line);

	const log = readFileSync(logFile, 'utf8').split('\n');
	const criticals = log.filter((l) => /CRITICAL|WARNING \*\*/.test(l) && !/g_value_get_u?int: assertion/.test(l));
	report(criticals.length === 0 ? 'PASS' : 'FAIL', `no GLib criticals or warnings in ${log.length} module log lines besides the two upstream uint16/int16 ones${criticals.length ? `: ${criticals.slice(0, 5).join(' | ')}` : ''}`);
} catch (error) {
	report('FAIL', `scenario aborted: ${error.stack ?? error}`);
}
report(counts.FAIL === 0 ? 'PASS' : 'FAIL', `${counts.PASS} checks passed, ${counts.FAIL} failed in ${((Date.now() - started) / 1000).toFixed(1)} s under Node ${process.version}`);
process.exit(counts.FAIL === 0 ? 0 : 1);

// Behavior differential: the JS Mousepad port (native-mousepad=1) against
// the wasm Mousepad 0.7.0 e9b6bebf (native-mousepad=0) in the same build.
//
// usage: node src/xfce/mousepad/tests/differential-browser.mjs [chromium|firefox]
//   DIFF_URL, DIFF_CDP_PORT, DIFF_SCALE, DIFF_SLOW, DIFF_OUT, DIFF_ONLY as in
//   src/xfce/thunar/tests/differential-browser.mjs
//
// Both sides get the same command lines, D-Bus calls on org.xfce.mousepad
// and keyboard input. Each step records its result, the toplevels of the
// mousepad processes once they settle (title, process token) and the
// fixture tree. Exit 0 only when every step is equal.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { openSide, boot, inSession, pause, tokenizer, compare } from '../../../../tooling/port-differential.mjs';

const kind = process.argv[2] ?? 'chromium';
assert.ok(['chromium', 'firefox'].includes(kind));
const base = process.env.DIFF_URL ?? 'http://127.0.0.1:4321/';
const port = Number(process.env.DIFF_CDP_PORT);
const scale = Number(process.env.DIFF_SCALE ?? 1) || 1;
const slow = Number(process.env.DIFF_SLOW ?? 2) || 2;
const only = process.env.DIFF_ONLY?.split(',').filter(Boolean);
const out = resolve(process.env.DIFF_OUT ?? `.parity/mousepad-differential/${kind}-${scale}x`);
await mkdir(out, { recursive: true });
const withQuery = (q) => base + (base.includes('?') ? '&' : '?') + q;

const ROOT = '/home/user/mdiff';
const APP = { destination: 'org.xfce.mousepad', path: '/org/xfce/mousepad' };

async function side(query) {
	const page = await openSide(kind, port, scale);
	const record = [];
	try {
		const d = await boot(page, withQuery(query), slow);
		const token = tokenizer();
		const pids = async () => (await page.eval(inSession(`return s.processes().filter((p) => /^mousepad$/i.test(p.name) || /(^|\\/)mousepad$/.test(p.argv[0] || '')).map((p) => p.pid);`))) ?? [];
		const windows = async () => {
			const own = new Set(await pids());
			return (await d.toplevels()).filter((w) => own.has(w.pid));
		};
		const settle = async () => {
			let last = '', stable = 0;
			const deadline = Date.now() + d.T(15000);
			while (Date.now() < deadline) {
				await pause(500);
				const now = JSON.stringify((await windows()).map((w) => [w.pid, w.title]));
				if (now === last) { if (++stable >= 3) break; } else { stable = 0; last = now; }
			}
		};
		const view = async () => (await windows()).map((w) => token(w.pid) + ' ' + w.title).sort();
		const normalize = (value) => JSON.parse(JSON.stringify(value ?? null).replace(/:1\.[0-9]+/g, ':1.N'));
		const step = async (name, action) => {
			if (only && !only.some((p) => name.startsWith(p))) return;
			let result;
			await d.mark(name);
			try { result = normalize(await action()); } catch (error) { result = { harnessError: String(error.message || error) }; }
			await settle();
			record.push({ step: name, result, windows: await view(), files: await d.snapshot(ROOT) });
			console.log(`${query}: ${name} -> ${JSON.stringify(result).slice(0, 200)}`);
		};
		// Click the frame title, then the middle of the text view.
		const focus = async (title) => {
			const w = (await windows()).filter((x) => title instanceof RegExp ? title.test(x.title) : x.title === title).at(-1);
			if (!w) return false;
			await page.click(w.x + w.w / 2, w.y + 12);
			await pause(300);
			await page.click(w.x + w.w / 2, w.y + w.h / 2);
			await pause(400);
			return true;
		};
		const escapeTop = async () => {
			const top = (await windows()).at(-1);
			if (!top) return null;
			await page.click(top.x + top.w / 2, top.y + 12);
			await pause(300);
			await page.key('Escape');
			return top.title;
		};

		await page.eval(inSession(`
			await s.fs('mkdir', '${ROOT}').catch(() => {});
			await s.fs('write', '${ROOT}/x.txt', new TextEncoder().encode('line one\\nline two\\n'));
			await s.fs('write', '${ROOT}/crlf.txt', new TextEncoder().encode('a\\r\\nb\\r\\n'));
			await s.fs('write', '${ROOT}/latin1.txt', new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x0a]));
			await s.fs('write', '${ROOT}/bom.txt', new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69, 0x0a]));
			return true;`));

		await step('cli --version', () => d.run(['mousepad', '--version']));
		await step('cli --help', () => d.run(['mousepad', '--help']));
		await step('cli --help-all', () => d.run(['mousepad', '--help-all']));
		await step('cli --list-encodings', () => d.run(['mousepad', '--list-encodings']));
		await step('cli unknown option', () => d.run(['mousepad', '--no-such-option']));
		await step('cli --opening-mode invalid', () => d.run(['mousepad', '--opening-mode=bogus', '--version']));
		await step('cli --quit without primary', () => d.run(['mousepad', '--quit']));

		await step('primary mousepad x.txt', async () => {
			const pid = await d.spawnPid(['mousepad', ROOT + '/x.txt']);
			await d.poll('the first Mousepad window', async () => (await windows()).some((w) => /x\.txt - Mousepad$/.test(w.title)), d.T(90000)).catch(() => null);
			return { spawned: Number.isInteger(pid) };
		});
		await step('remote crlf.txt', () => d.run(['mousepad', ROOT + '/crlf.txt']));
		await step('remote x.txt again selects tab', () => d.run(['mousepad', ROOT + '/x.txt']));
		// a remote waits while the primary runs a dialog (the encoding dialog for
		// a file that is not valid UTF-8): record that, then close the dialog
		const runOrWait = async (argv) => {
			const result = d.run(argv).catch((error) => ({ harnessError: String(error.message || error) }));
			const settled = await Promise.race([result, pause(d.T(8000)).then(() => 'waiting')]);
			return settled === 'waiting' ? { waitingForDialog: true } : settled;
		};
		await step('remote --opening-mode=window latin1.txt', () => runOrWait(['mousepad', '--opening-mode=window', ROOT + '/latin1.txt']));
		await step('escape after latin1.txt', escapeTop);
		await step('remote --encoding=ISO-8859-1 bom.txt', () => runOrWait(['mousepad', '--encoding=ISO-8859-1', ROOT + '/bom.txt']));
		await step('escape after bom.txt', escapeTop);
		await step('remote new file name', () => d.run(['mousepad', ROOT + '/new.txt']));
		await step('remote --line --column', () => d.run(['mousepad', '--line=2', '--column=3', ROOT + '/x.txt']));
		await step('remote --preferences', () => runOrWait(['mousepad', '--preferences']));
		await step('escape after --preferences', escapeTop);

		await step('dbus org.gtk.Actions.List', () => d.dbus({ ...APP, interface: 'org.gtk.Actions', member: 'List', signature: '', values: [] }));
		await step('dbus org.gtk.Actions.Describe quit', () => d.dbus({ ...APP, interface: 'org.gtk.Actions', member: 'Describe', signature: 's', values: ['quit'] }));
		await step('dbus org.gtk.Application.Activate', () => d.dbus({ ...APP, interface: 'org.gtk.Application', member: 'Activate', signature: 'a{sv}', values: [{}] }));
		await step('dbus org.gtk.Application.Open', () => d.dbus({ ...APP, interface: 'org.gtk.Application', member: 'Open', signature: 'assa{sv}', values: [['file://' + ROOT + '/crlf.txt'], '', {}] }));
		await step('dbus Peer.Ping', () => d.dbus({ ...APP, interface: 'org.freedesktop.DBus.Peer', member: 'Ping', signature: '', values: [] }));
		await step('dbus unknown method', () => d.dbus({ ...APP, interface: 'org.gtk.Application', member: 'NoSuchMethod', signature: '', values: [] }));

		await step('key focus x.txt window', () => focus(/x\.txt - Mousepad$/));
		await step('key ctrl+End type ctrl+s', async () => { await page.key('ctrl+End'); await page.type('typed'); await page.key('Return'); await page.key('ctrl+s'); return true; });
		await step('key ctrl+z ctrl+s', async () => { await page.key('ctrl+z'); await page.key('ctrl+s'); return true; });
		await step('key ctrl+shift+z ctrl+s', async () => { await page.key('ctrl+shift+z'); await page.key('ctrl+s'); return true; });
		await step('key ctrl+a ctrl+c ctrl+End ctrl+v ctrl+s', async () => { await page.key('ctrl+a'); await page.key('ctrl+c'); await page.key('ctrl+End'); await page.key('ctrl+v'); await page.key('ctrl+s'); return true; });
		await step('key ctrl+l Go To', async () => { await page.key('ctrl+l'); return true; });
		await step('escape after Go To', escapeTop);
		await step('key ctrl+r Find and Replace', async () => { await focus(/x\.txt - Mousepad$/); await page.key('ctrl+r'); return true; });
		await step('escape after Find and Replace', escapeTop);
		await step('key ctrl+n new tab', async () => { await focus(/x\.txt - Mousepad$/); await page.key('ctrl+n'); return true; });
		await step('key type in untitled', async () => { await page.type('fresh'); return true; });
		await step('key ctrl+s Save As', async () => { await page.key('ctrl+s'); return true; });
		await step('key Save As name and Return', async () => { await page.key('ctrl+a'); await page.type(ROOT + '/saved.txt'); await page.key('Return'); return true; });
		await step('key type and ctrl+w', async () => { await focus(/saved\.txt - Mousepad$/); await page.type('more'); await page.key('ctrl+w'); return true; });
		await step('escape after Save Changes', escapeTop);
		await step('key ctrl+shift+n new window', async () => { await focus(/Mousepad$/); await page.key('ctrl+shift+n'); return true; });
		await step('key ctrl+shift+w close window', async () => { await page.key('ctrl+shift+w'); return true; });

		await step('cli --quit', () => d.run(['mousepad', '--quit']));
		await step('escape after --quit', escapeTop);
		await step('after quit', async () => (await pids()).length);
		await writeFile(join(out, query.replace(/[^a-z0-9=-]/gi, '_') + '.log'), (await d.sessionLog()).join('\n'));
	} finally {
		await page.close();
	}
	return record;
}

const wasm = await side('native-mousepad=0');
const js = await side('native-mousepad=1');
await writeFile(join(out, 'wasm.json'), JSON.stringify(wasm, null, '\t'));
await writeFile(join(out, 'js.json'), JSON.stringify(js, null, '\t'));
const lines = [];
const summary = compare(wasm, js, (line) => { lines.push(line); console.log(line); });
const tail = `Mousepad differential ${kind} ${scale}x: ${summary.equal}/${summary.steps} steps equal`;
lines.push(tail);
await writeFile(join(out, 'diff.txt'), lines.join('\n') + '\n');
console.log(tail);
process.exit(summary.equal === summary.steps ? 0 : 1);

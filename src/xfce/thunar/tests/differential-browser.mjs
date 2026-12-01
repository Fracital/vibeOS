// Behavior differential: the JS Thunar port (native-thunar=1) against the
// wasm Thunar c5787ce8 (native-thunar=0) in the same build.
//
// usage: node src/xfce/thunar/tests/differential-browser.mjs [chromium|firefox]
//   DIFF_URL          server with the staged session (default http://127.0.0.1:4321/)
//   DIFF_CDP_PORT     browser control port (required, never 9357)
//   DIFF_SCALE        device pixel ratio (default 1)
//   DIFF_SLOW         timeout multiplier (default 2)
//   DIFF_OUT          directory for wasm.json, js.json and diff.txt
//   DIFF_ONLY         comma list of step name prefixes to run
//
// Both sides get the same command lines, D-Bus calls (org.xfce.FileManager,
// org.xfce.Trash, org.xfce.Thunar, org.freedesktop.FileManager1) and
// keyboard input. Each step records its own result (exit status, stdout,
// stderr, D-Bus reply or error name), the toplevels the Thunar process maps
// (title and process token) once they settle, and the guest fixture tree
// with the trash. Exit 0 only when every step is equal.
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
const out = resolve(process.env.DIFF_OUT ?? `.parity/thunar-differential/${kind}-${scale}x`);
await mkdir(out, { recursive: true });
const withQuery = (q) => base + (base.includes('?') ? '&' : '?') + q;

const HOME = '/home/user', ROOT = HOME + '/tdiff', TRASH = HOME + '/.local/share/Trash';
const FM = { destination: 'org.xfce.FileManager', path: '/org/xfce/FileManager', interface: 'org.xfce.FileManager' };
const TR = { destination: 'org.xfce.FileManager', path: '/org/xfce/FileManager', interface: 'org.xfce.Trash' };
const TH = { destination: 'org.xfce.FileManager', path: '/org/xfce/FileManager', interface: 'org.xfce.Thunar' };
const FD = { destination: 'org.freedesktop.FileManager1', path: '/org/freedesktop/FileManager1', interface: 'org.freedesktop.FileManager1' };
const uri = (p) => 'file://' + p;

async function side(query) {
	const page = await openSide(kind, port, scale);
	const record = [];
	try {
		const d = await boot(page, withQuery(query), slow);
		const token = tokenizer();
		const thunarPids = async () => (await page.eval(inSession(`return s.processes().filter((p) => /^thunar$/i.test(p.name) || /(^|\\/)thunar$/i.test(p.argv[0] || '')).map((p) => p.pid);`))) ?? [];
		const windows = async () => {
			const pids = new Set(await thunarPids());
			return (await d.toplevels()).filter((w) => pids.has(w.pid));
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
		const files = async () => ({ fixture: await d.snapshot(ROOT), trash: await d.snapshot(TRASH) });
		const normalize = (value) => JSON.parse(JSON.stringify(value ?? null).replace(/:1\.[0-9]+/g, ':1.N'));
		const step = async (name, action, { settleFirst = true } = {}) => {
			if (only && !only.some((p) => name.startsWith(p))) return;
			let result;
			await d.mark(name);
			try { result = normalize(await action()); } catch (error) { result = { harnessError: String(error.message || error) }; }
			if (settleFirst) await settle();
			record.push({ step: name, result, windows: await view(), files: await files() });
			console.log(`${query}: ${name} -> ${JSON.stringify(result).slice(0, 200)}`);
		};
		// Raise and focus a Thunar toplevel by title, clicking its frame title,
		// then its lower edge (statusbar), which takes no action in Thunar.
		const focus = async (title) => {
			const w = (await windows()).filter((x) => title instanceof RegExp ? title.test(x.title) : x.title === title).at(-1);
			if (!w) return false;
			await page.click(w.x + w.w / 2, w.y + 12);
			await pause(300);
			await page.click(w.x + 30, w.y + w.h - 10);
			await pause(400);
			return true;
		};
		const returnTop = async () => {
			const top = (await windows()).at(-1);
			if (!top) return null;
			await page.click(top.x + top.w / 2, top.y + 12);
			await pause(300);
			await page.key('Return');
			return top.title;
		};
		const escapeTop = async () => {
			const list = await windows();
			const top = list.at(-1);
			if (!top) return null;
			await page.click(top.x + top.w / 2, top.y + 12);
			await pause(300);
			await page.key('Escape');
			return top.title;
		};

		// Fixture: the same bytes on both sides, created before Thunar starts.
		await page.eval(inSession(`
			const enc = (t) => new TextEncoder().encode(t);
			for (const dir of ['${ROOT}', '${ROOT}/sub', '${ROOT}/dest', '${ROOT}/empty', '${ROOT}/deldir']) await s.fs('mkdir', dir).catch(() => {});
			await s.fs('write', '${ROOT}/a.txt', enc('alpha\\n'));
			await s.fs('write', '${ROOT}/b.txt', enc('beta\\n'));
			await s.fs('write', '${ROOT}/c.txt', enc('gamma\\n'));
			await s.fs('write', '${ROOT}/trash-me.txt', enc('trash\\n'));
			await s.fs('write', '${ROOT}/delete-me.txt', enc('delete\\n'));
			await s.fs('write', '${ROOT}/deldir/f.txt', enc('f\\n'));
			await s.fs('write', '${ROOT}/rename-me.txt', enc('rename\\n'));
			await s.fs('write', '${ROOT}/sub/d.txt', enc('delta\\n'));
			await s.fs('write', '${ROOT}/run.sh', enc('#!/bin/sh\\necho ran > ${ROOT}/ran.txt\\n'));
			return true;`));

		// Command line without a primary instance
		await step('cli --version', () => d.run(['Thunar', '--version']));
		await step('cli --help', () => d.run(['Thunar', '--help']));
		await step('cli --help-all', () => d.run(['Thunar', '--help-all']));
		await step('cli unknown option', () => d.run(['Thunar', '--no-such-option']));
		await step('cli --quit without primary', () => d.run(['Thunar', '--quit']));

		// Primary instance
		await step('primary Thunar ROOT', async () => {
			const pid = await d.spawnPid(['Thunar', ROOT]);
			await d.poll('the first Thunar window', async () => (await windows()).some((w) => w.title === 'tdiff - Thunar'), d.T(90000)).catch(() => null);
			return { spawned: Number.isInteger(pid) };
		});
		await step('remote Thunar sub', () => d.run(['Thunar', ROOT + '/sub']));
		await step('remote Thunar --window ROOT', () => d.run(['Thunar', '--window', ROOT]));
		await step('remote Thunar file selects parent', () => d.run(['Thunar', ROOT + '/a.txt']));
		await step('remote Thunar missing path', async () => {
			const result = d.run(['Thunar', ROOT + '/missing']).catch((error) => ({ harnessError: String(error.message || error) }));
			// thunar_dialogs_show_error runs the Error dialog; the remote waits for it
			const settled = await Promise.race([result, pause(d.T(8000)).then(() => 'waiting')]);
			return settled === 'waiting' ? { waitingForDialog: true } : settled;
		});
		await step('close the Error dialog', escapeTop);
		await step('remote Thunar -B', () => d.run(['Thunar', '-B', ROOT + '/a.txt']));
		await step('escape after -B', escapeTop);

		// D-Bus
		await step('dbus Peer.Ping', () => d.dbus({ ...FM, interface: 'org.freedesktop.DBus.Peer', member: 'Ping', signature: '', values: [] }));
		await step('dbus DisplayFolder', () => d.dbus({ ...FM, member: 'DisplayFolder', signature: 'sss', values: [uri(ROOT + '/dest'), '', ''] }));
		await step('dbus DisplayFolder relative', () => d.dbus({ ...FM, member: 'DisplayFolder', signature: 'sss', values: ['tdiff', '', ''] }));
		await step('dbus DisplayFolder missing', () => d.dbus({ ...FM, member: 'DisplayFolder', signature: 'sss', values: [uri(ROOT + '/missing'), '', ''] }));
		await step('dbus DisplayFolderAndSelect', () => d.dbus({ ...FM, member: 'DisplayFolderAndSelect', signature: 'ssss', values: [uri(ROOT + '/empty'), 'x', '', ''] }));
		await step('dbus DisplayFolderAndSelect bad name', () => d.dbus({ ...FM, member: 'DisplayFolderAndSelect', signature: 'ssss', values: [uri(ROOT), 'a/b', '', ''] }));
		await step('dbus ShowFolders', () => d.dbus({ ...FD, member: 'ShowFolders', signature: 'ass', values: [[uri(ROOT + '/sub'), uri(ROOT + '/missing')], ''] }));
		await step('dbus ShowItems', () => d.dbus({ ...FD, member: 'ShowItems', signature: 'ass', values: [[uri(ROOT + '/sub/d.txt')], ''] }));
		await step('dbus QueryTrash empty', () => d.dbus({ ...TR, member: 'QueryTrash', signature: '', values: [] }));
		await step('dbus CopyTo', () => d.dbus({ ...FM, member: 'CopyTo', signature: 'sasasss', values: [ROOT, ['a.txt'], ['a-copy.txt'], '', ''] }));
		await step('dbus CopyInto', () => d.dbus({ ...FM, member: 'CopyInto', signature: 'sassss', values: [ROOT, ['b.txt', 'sub'], 'dest', '', ''] }));
		await step('dbus MoveInto', () => d.dbus({ ...FM, member: 'MoveInto', signature: 'sassss', values: [ROOT, ['c.txt'], 'dest', '', ''] }));
		await step('dbus LinkInto', () => d.dbus({ ...FM, member: 'LinkInto', signature: 'sassss', values: [ROOT, ['a.txt'], 'empty', '', ''] }));
		await step('dbus CopyTo length mismatch', () => d.dbus({ ...FM, member: 'CopyTo', signature: 'sasasss', values: [ROOT, ['a.txt', 'b.txt'], ['x.txt'], '', ''] }));
		await step('dbus MoveToTrash', () => d.dbus({ ...TR, member: 'MoveToTrash', signature: 'asss', values: [[ROOT + '/trash-me.txt'], '', ''] }));
		await step('dbus QueryTrash full', () => d.dbus({ ...TR, member: 'QueryTrash', signature: '', values: [] }));
		await step('dbus UnlinkFiles cancel', () => d.dbus({ ...FM, member: 'UnlinkFiles', signature: 'sasss', values: [ROOT, ['delete-me.txt'], '', ''] }));
		await step('escape after UnlinkFiles', escapeTop);
		await step('dbus UnlinkFiles two', async () => {
			const reply = d.dbus({ ...FM, member: 'UnlinkFiles', signature: 'sasss', values: [ROOT, ['delete-me.txt', 'deldir'], '', ''] });
			await pause(d.T(4000));
			await returnTop();
			return reply;
		});
		await step('dbus RenameFile', () => d.dbus({ ...FM, member: 'RenameFile', signature: 'sss', values: [uri(ROOT + '/rename-me.txt'), '', ''] }));
		await step('escape after RenameFile', escapeTop);
		await step('dbus CreateFile folder', () => d.dbus({ ...FM, member: 'CreateFile', signature: 'ssss', values: [uri(ROOT), 'inode/directory', '', ''] }));
		await step('escape after CreateFile', escapeTop);
		await step('dbus DisplayFileProperties', () => d.dbus({ ...FM, member: 'DisplayFileProperties', signature: 'sss', values: [uri(ROOT + '/a.txt'), '', ''] }));
		await step('escape after DisplayFileProperties', escapeTop);
		await step('dbus ShowItemProperties', () => d.dbus({ ...FD, member: 'ShowItemProperties', signature: 'ass', values: [[uri(ROOT + '/b.txt')], ''] }));
		await step('escape after ShowItemProperties', escapeTop);
		await step('dbus DisplayPreferencesDialog', () => d.dbus({ ...FM, member: 'DisplayPreferencesDialog', signature: 'ss', values: ['', ''] }));
		await step('escape after DisplayPreferencesDialog', escapeTop);
		await step('dbus DisplayApplicationChooserDialog', () => d.dbus({ ...FM, member: 'DisplayApplicationChooserDialog', signature: 'sbbss', values: [uri(ROOT + '/a.txt'), true, false, '', ''] }));
		await step('escape after DisplayApplicationChooserDialog', escapeTop);
		await step('dbus BulkRename', () => d.dbus({ ...TH, member: 'BulkRename', signature: 'sasbss', values: [ROOT, ['a.txt'], false, '', ''] }));
		await step('escape after BulkRename', escapeTop);
		await step('dbus EmptyTrash', () => d.dbus({ ...TR, member: 'EmptyTrash', signature: 'ss', values: ['', ''] }));
		await step('escape after EmptyTrash', escapeTop);
		await step('dbus DisplayTrash', () => d.dbus({ ...TR, member: 'DisplayTrash', signature: 'ss', values: ['', ''] }));
		await step('escape after DisplayTrash', escapeTop);
		await step('dbus Launch folder', () => d.dbus({ ...FM, member: 'Launch', signature: 'sss', values: [uri(ROOT + '/sub'), '', ''] }));
		await step('dbus Execute script', () => d.dbus({ ...FM, member: 'Execute', signature: 'ssasss', values: [ROOT, uri(ROOT + '/run.sh'), [], '', ''] }));
		await step('escape after Execute', escapeTop);
		await step('dbus wrong signature', () => d.dbus({ ...FM, member: 'DisplayFolder', signature: 's', values: [uri(ROOT)] }));
		await step('dbus unknown method', () => d.dbus({ ...FM, member: 'NoSuchMethod', signature: '', values: [] }));

		// Keyboard in the first window
		await step('key focus first window', () => focus('tdiff - Thunar'));
		await step('key ctrl+shift+n create folder', async () => { await page.key('ctrl+shift+n'); return true; });
		await step('key type folder name and Return', async () => { await page.type('kfolder'); await page.key('Return'); return true; });
		await step('key ctrl+t new tab', async () => { await focus('tdiff - Thunar'); await page.key('ctrl+t'); return true; });
		await step('key ctrl+w close tab', async () => { await page.key('ctrl+w'); return true; });
		await step('key ctrl+n new window', async () => { await focus('tdiff - Thunar'); await page.key('ctrl+n'); return true; });
		await step('key alt+Up parent', async () => { await focus(/^tdiff - Thunar$/); await page.key('alt+Up'); return true; });
		await step('key ctrl+l location', async () => { await page.key('ctrl+l'); await page.type(ROOT + '/sub'); await page.key('Return'); return true; });
		await step('key ctrl+shift+w close window', async () => { await page.key('ctrl+shift+w'); return true; });

		await step('cli --quit', () => d.run(['Thunar', '--quit']));
		await step('after quit', async () => (await thunarPids()).length);
		await writeFile(join(out, query.replace(/[^a-z0-9=-]/gi, '_') + '.log'), (await d.sessionLog()).join('\n'));
	} finally {
		await page.close();
	}
	return record;
}

const wasm = await side('native-thunar=0');
const js = await side('native-thunar=1');
await writeFile(join(out, 'wasm.json'), JSON.stringify(wasm, null, '\t'));
await writeFile(join(out, 'js.json'), JSON.stringify(js, null, '\t'));
const lines = [];
const summary = compare(wasm, js, (line) => { lines.push(line); console.log(line); });
const tail = `Thunar differential ${kind} ${scale}x: ${summary.equal}/${summary.steps} steps equal`;
lines.push(tail);
await writeFile(join(out, 'diff.txt'), lines.join('\n') + '\n');
console.log(tail);
process.exit(summary.equal === summary.steps ? 0 : 1);

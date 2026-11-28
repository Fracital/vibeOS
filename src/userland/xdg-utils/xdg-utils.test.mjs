// Differential test of the xdg-open and xdg-mime ports against xdg-utils
// 1.2.1 (oracle/, see COPYING). Each case builds a tree that looks like the
// guest (XFCE session environment, the guest's desktop files, no display),
// runs the upstream script with /bin/sh in it, builds the same tree again at
// the same path and runs the port in it. stdout, stderr, the exit status, the
// commands the scripts ran (recording stubs) and the files they wrote must be
// byte-identical.
//
// PATH holds only the stubs, the scripts and a tools directory of links to
// the utilities the scripts use (sed, grep, awk, ...). devbox has real
// browsers (x-www-browser, firefox) in /usr/bin that the fallback paths of
// xdg-open would otherwise start.
//
// XDG_ORACLE_TABLE=<file> writes the oracle side of every case to that file.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync, readFileSync, appendFileSync, writeFileSync} from 'node:fs';
import {mkdtemp, mkdir, writeFile, rm, readFile, readdir, symlink, chmod, copyFile} from 'node:fs/promises';
import {tmpdir, hostname} from 'node:os';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {hostSys} from './host-sys.mjs';
import {registerHooks} from 'node:module';

// src/userland imports its own modules without an extension (Vite
// resolves them); node needs the .ts
registerHooks({resolve(s, c, n) { return /^\.\.?\/[^.]*$/.test(s) && c.parentURL?.endsWith('.ts') ? n(s + '.ts', c) : n(s, c); }});

const here = dirname(fileURLToPath(import.meta.url));
const ports = {'xdg-open': join(here, 'xdg-open.ts'), 'xdg-mime': join(here, 'xdg-mime.ts')};
const oracles = {'xdg-open': join(here, 'oracle/xdg-open'), 'xdg-mime': join(here, 'oracle/xdg-mime')};
const tablePath = process.env.XDG_ORACLE_TABLE;
if (tablePath) writeFileSync(tablePath, '');

// the guest's desktop files: Mousepad's from src/dom/nativeApplications.ts,
// Thunar's from the session root file system, the XFCE helpers from
// src/dom/appRegistry.ts xfceHelperFiles
const mousepad = /const mousepadDesktop = `([^`]*)`/.exec(readFileSync(join(here, '../../dom/nativeApplications.ts'), 'utf8'))[1];
const thunar = `[Desktop Entry]
Version=1.0
Name=Thunar File Manager
Comment=Browse the filesystem with the file manager
GenericName=File Manager
Exec=thunar %U
Icon=org.xfce.thunar
Terminal=false
StartupNotify=true
Type=Application
Categories=System;Core;GTK;FileTools;FileManager;
MimeType=inode/directory;
Actions=open-home;open-computer;open-trash;

[Desktop Action open-home]
Name=Home
Exec=thunar %U

[Desktop Action open-computer]
Name=Computer
Exec=thunar computer:///

[Desktop Action open-trash]
Name=Trash
Exec=thunar trash:///
`;
const helper = lines => ['[Desktop Entry]', 'Version=1.0', 'Type=Application', ...lines].join('\n') + '\n';
const webBrowser = helper(['Exec=xfce-open --launch WebBrowser %u', 'Icon=org.xfce.webbrowser', 'StartupNotify=true', 'Terminal=false',
	'Categories=Network;X-XFCE;X-Xfce-Toplevel;', 'Keywords=internet;web;browser;surf;explore;xfce;', 'OnlyShowIn=XFCE;',
	'X-XFCE-MimeType=x-scheme-handler/http;x-scheme-handler/https;', 'X-AppStream-Ignore=True', 'Name=Web Browser', 'Comment=Browse the web']);
const fileManager = helper(['Exec=xfce-open --launch FileManager %u', 'Icon=org.xfce.filemanager', 'StartupNotify=true', 'Terminal=false',
	'Categories=Utility;X-XFCE;X-Xfce-Toplevel;', 'Keywords=file;manager;explorer;browse;filesystem;directory;folder;xfce;', 'OnlyShowIn=XFCE;',
	'X-XFCE-MimeType=inode/directory;x-scheme-handler/trash;', 'X-AppStream-Ignore=True', 'Name=File Manager', 'Comment=Browse the file system']);
// two image handlers: one with InitialPreference, one in a vendor directory
// (acme/viewer.desktop is acme-viewer.desktop), with %i %c %k and %F
const paint = helper(['Name=Acme Paint', 'Icon=acme-paint', 'Exec=acme-paint --title %c %i %F', 'MimeType=image/png;text/x-acme;', 'InitialPreference=5']);
const viewer = helper(['Name=Acme Viewer', 'Icon=acme-viewer', 'Exec=acme-viewer %f', 'MimeType=image/png;application/pdf;']);
const hidden = helper(['Name=Hidden', 'Exec=acme-hidden %u', 'MimeType=application/pdf;', 'NoDisplay=true']);

const tools = ['sed', 'grep', 'awk', 'mawk', 'cut', 'tr', 'head', 'basename', 'dirname', 'realpath', 'readlink', 'cat', 'mkdir', 'mv', 'cp',
	'rm', 'touch', 'env', 'printf', 'id', 'uname', 'hostname', 'sh', 'dash', 'ls', 'update-mime-database', 'file', 'sort'];
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4950000000049454e44ae426082', 'hex');

// stub NAME: records its argv in the log, answers --help, prints one line
// on each stream and exits with STATUS
const stub = (log, name, status) => `#!/bin/sh
{ printf '%s' '${name}'; for a in "$@"; do printf ' [%s]' "$a"; done; printf '\\n'; } >> '${log}'
case "$1" in --help|-h|--version) echo '${name} usage'; exit 0;; esac
echo '${name} out'
echo '${name} err' >&2
exit ${status}
`;
// gio: help and info are the real gio (both sides read the same
// shared-mime-info database), open is recorded; 'info-only' also fails
// gio help open, so open_xfce falls through to open_generic with a gio
// that xdg-mime query filetype can use
const gioStub = (log, status) => `#!/bin/sh
case "$1" in
${status === 'info-only' ? 'help) [ "$2" = open ] && exit 1; exec /usr/bin/gio "$@";;' : ''}
open) { printf '%s' 'gio'; for a in "$@"; do printf ' [%s]' "$a"; done; printf '\\n'; } >> '${log}'; echo 'gio out'; exit ${status};;
*) exec /usr/bin/gio "$@";;
esac
`;

async function build(root, c) {
	const home = join(root, 'home'), share = join(root, 'usr/share'), apps = join(share, 'applications');
	const bin = join(root, 'stubs'), scripts = join(root, 'scripts'), toolDir = join(root, 'tools'), log = join(root, 'calls.log');
	for (const d of [home, apps, join(apps, 'acme'), join(root, 'etc/xdg'), bin, scripts, toolDir,
		join(home, '.config'), join(home, '.local/share'), join(home, 'Documents'), join(home, 'Pictures'), join(home, 'My Files'), join(home, 'Projects')])
		await mkdir(d, {recursive: true});
	await symlink('/usr/share/mime', join(share, 'mime'));
	await writeFile(join(apps, 'org.xfce.mousepad.desktop'), mousepad);
	await writeFile(join(apps, 'thunar.desktop'), thunar);
	await writeFile(join(apps, 'xfce4-web-browser.desktop'), webBrowser);
	await writeFile(join(apps, 'xfce4-file-manager.desktop'), fileManager);
	await writeFile(join(apps, 'acme-paint.desktop'), paint);
	await writeFile(join(apps, 'acme/viewer.desktop'), viewer);
	await writeFile(join(apps, 'hidden.desktop'), hidden);
	await writeFile(join(home, 'Documents/notes.txt'), 'notes\n');
	await writeFile(join(home, 'Documents/doc.pdf'), '%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');
	await writeFile(join(home, 'Pictures/pic.png'), png);
	await writeFile(join(home, 'My Files/read me.txt'), 'spaces\n');
	await writeFile(join(home, '-dash.txt'), 'dash\n');
	await writeFile(join(home, 'acme-types.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">
  <mime-type type="application/x-acme">
    <comment>Acme document</comment>
    <glob pattern="*.acme"/>
  </mime-type>
</mime-info>
`);
	await copyFile(join(home, 'acme-types.xml'), join(home, 'types.xml'));
	if (c.mimeapps !== undefined) await writeFile(join(home, '.config/mimeapps.list'), c.mimeapps);
	for (const t of tools) for (const d of ['/usr/bin', '/bin']) if (existsSync(join(d, t))) { await symlink(join(d, t), join(toolDir, t)); break; }
	for (const name of ['xdg-open', 'xdg-mime']) { await copyFile(oracles[name], join(scripts, name)); await chmod(join(scripts, name), 0o755); }
	const stubs = {'exo-open': 0, mousepad: 0, thunar: 0, 'xfce-open': 0, 'acme-paint': 0, 'acme-viewer': 0, mybrowser: 0, ...c.stubs};
	for (const [name, status] of Object.entries(stubs)) {
		if (status === null) continue;
		await writeFile(join(bin, name), stub(log, name, status), {mode: 0o755});
	}
	if (c.gio !== null) await writeFile(join(bin, 'gio'), gioStub(log, c.gio ?? 0), {mode: 0o755});
	await writeFile(log, '');
	const env = {
		HOME: home, USER: 'user', LOGNAME: 'user', LANG: 'C.UTF-8', SHELL: '/bin/sh', TMPDIR: root,
		PATH: [bin, scripts, toolDir].join(':'),
		XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local/share'), XDG_CACHE_HOME: join(home, '.cache'),
		XDG_CONFIG_DIRS: join(root, 'etc/xdg'), XDG_DATA_DIRS: share,
		...(c.de === null ? {} : {XDG_CURRENT_DESKTOP: c.de ?? 'XFCE'}),
		...(c.display ? {DISPLAY: ':99'} : {}),
		...c.env,
	};
	return {env, home, log, scripts};
}

// the state a case leaves behind: the call log, ~/.config/mimeapps.list
// and the user MIME directory listing with its package files
async function snapshot(root, home) {
	const out = {calls: await readFile(join(root, 'calls.log'), 'utf8')};
	try { out.mimeapps = await readFile(join(home, '.config/mimeapps.list'), 'utf8'); } catch { out.mimeapps = null; }
	const mime = join(home, '.local/share/mime');
	try {
		const walk = async (p, rel = '') => (await Promise.all((await readdir(p, {withFileTypes: true})).sort((a, b) => a.name < b.name ? -1 : 1).map(async e =>
			e.isDirectory() ? [rel + e.name + '/', ...await walk(join(p, e.name), rel + e.name + '/')] : [rel + e.name]))).flat();
		out.mimeDir = await walk(mime);
		out.packages = {};
		for (const f of await readdir(join(mime, 'packages')).catch(() => [])) out.packages[f] = await readFile(join(mime, 'packages', f), 'utf8');
	} catch { out.mimeDir = null; }
	return out;
}

const runOracle = (path, args, cwd, env) => new Promise((resolve, reject) => {
	const child = spawn(path, args, {cwd, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, killSignal: 'SIGKILL'});
	const out = [], err = [];
	child.stdout.on('data', b => out.push(b));
	child.stderr.on('data', b => err.push(b));
	child.on('error', reject);
	child.on('close', code => resolve({status: code, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString()}));
});
const runPort = async (name, path, args, cwd, env) => {
	const {main} = await import(ports[name]);
	const sys = hostSys({argv0: path, cwd, env});
	const status = await main(sys, args);
	return {status, stdout: Buffer.concat(sys.stdout).toString(), stderr: Buffer.concat(sys.stderr).toString()};
};

async function side(root, c, runner) {
	await rm(root, {recursive: true, force: true});
	await mkdir(root, {recursive: true});
	const t = await build(root, c);
	const results = [];
	for (const [name, ...raw] of c.steps) {
		const args = raw.map(a => a.replaceAll('<HOME>', t.home));
		const cwd = c.cwd === 'Documents' ? join(t.home, 'Documents') : t.home;
		results.push(await runner(name, join(t.scripts, name), args, cwd, t.env));
	}
	return {results, ...await snapshot(root, t.home)};
}

const host = hostname();
const xfce = {};
const generic = {stubs: {'exo-open': null}, gio: null};
const genericInfo = {stubs: {'exo-open': null}, gio: 'info-only', display: true};
const cases = [
	// xdg-open under XFCE: open_xfce, exo-open
	['open file', xfce, ['xdg-open', '<HOME>/Documents/notes.txt']],
	['open directory', xfce, ['xdg-open', '<HOME>/Projects']],
	['open file URL %20', xfce, ['xdg-open', 'file://<HOME>/My%20Files/read%20me.txt']],
	['open file URL localhost', xfce, ['xdg-open', 'file://localhost<HOME>/Documents/notes.txt']],
	['open http', xfce, ['xdg-open', 'http://example.com/']],
	['open https', xfce, ['xdg-open', 'https://example.com/a?b=c#d']],
	['open mailto', xfce, ['xdg-open', 'mailto:someone@example.com']],
	['open path with spaces', xfce, ['xdg-open', '<HOME>/My Files/read me.txt']],
	['open relative path', {cwd: 'Documents'}, ['xdg-open', 'notes.txt']],
	['open missing file', xfce, ['xdg-open', '<HOME>/missing.txt']],
	['open dash path', xfce, ['xdg-open', '-dash.txt']],
	['open two arguments', xfce, ['xdg-open', 'a', 'b']],
	['open no argument', xfce, ['xdg-open']],
	['open empty argument', xfce, ['xdg-open', '']],
	['open --help', xfce, ['xdg-open', '--help']],
	['open --version', xfce, ['xdg-open', '--version']],
	['open --manual', xfce, ['xdg-open', '--manual']],
	['open unknown option', xfce, ['xdg-open', '--bogus']],
	['open exo-open fails', {stubs: {'exo-open': 1}}, ['xdg-open', 'https://example.com/']],
	['open exo-open fails gio fails', {stubs: {'exo-open': 1}, gio: 4}, ['xdg-open', '<HOME>/Documents/notes.txt']],
	['open exo-open absent', {stubs: {'exo-open': null}}, ['xdg-open', '<HOME>/Documents/notes.txt']],
	// open_generic: no exo-open, no gio
	['generic file no display', generic, ['xdg-open', '<HOME>/Documents/notes.txt']],
	['generic missing file', generic, ['xdg-open', '<HOME>/missing.txt']],
	['generic https no display', generic, ['xdg-open', 'https://example.com/']],
	['generic file display no gio', {...generic, display: true}, ['xdg-open', '<HOME>/Documents/notes.txt']],
	['generic file display', genericInfo, ['xdg-open', '<HOME>/Documents/notes.txt']],
	['generic file URL display', genericInfo, ['xdg-open', 'file://<HOME>/My%20Files/read%20me.txt']],
	['generic relative display', {...genericInfo, cwd: 'Documents'}, ['xdg-open', 'notes.txt']],
	['generic directory display', genericInfo, ['xdg-open', '<HOME>/Projects']],
	['generic image display', genericInfo, ['xdg-open', '<HOME>/Pictures/pic.png']],
	['generic pdf display', genericInfo, ['xdg-open', '<HOME>/Documents/doc.pdf']],
	['generic image vendor default', {...genericInfo, mimeapps: '[Default Applications]\nimage/png=acme-viewer.desktop\n'}, ['xdg-open', '<HOME>/Pictures/pic.png']],
	['generic app fails', {...genericInfo, stubs: {'exo-open': null, mousepad: 5}}, ['xdg-open', '<HOME>/Documents/notes.txt']],
	['generic https display', {...generic, display: true}, ['xdg-open', 'https://example.com/']],
	['generic file URL host', genericInfo, ['xdg-open', 'file://' + host + '<HOME>/Documents/notes.txt']],
	['generic mailto display', {...generic, display: true}, ['xdg-open', 'mailto:someone@example.com']],
	['generic BROWSER plain', {...generic, env: {BROWSER: 'mybrowser'}}, ['xdg-open', 'https://example.com/']],
	['generic BROWSER %s', {...generic, env: {BROWSER: 'mybrowser --new %s'}}, ['xdg-open', 'https://example.com/']],
	// upstream removes xdg-open from BROWSER only as its first or last entry
	// (or alone): a middle entry makes the script run itself without end,
	// so no case has one
	['generic BROWSER list', {...generic, env: {BROWSER: 'nonexistent:mybrowser'}}, ['xdg-open', 'https://example.com/']],
	['generic BROWSER trailing xdg-open', {...generic, env: {BROWSER: 'nonexistent:mybrowser:xdg-open'}}, ['xdg-open', 'https://example.com/']],
	['generic BROWSER leading xdg-open', {...generic, stubs: {'exo-open': null, mybrowser: 2}, env: {BROWSER: 'xdg-open:mybrowser'}}, ['xdg-open', 'https://example.com/']],
	['generic BROWSER only xdg-open', {...generic, env: {BROWSER: 'xdg-open'}}, ['xdg-open', 'https://example.com/']],
	['generic BROWSER fails', {...generic, stubs: {'exo-open': null, mybrowser: 3}, env: {BROWSER: 'mybrowser'}}, ['xdg-open', 'https://example.com/']],
	['no DE display', {...generic, de: null, display: true}, ['xdg-open', '<HOME>/Documents/notes.txt']],
	// xdg-mime query filetype (info_gnome, gio info)
	['filetype text', xfce, ['xdg-mime', 'query', 'filetype', '<HOME>/Documents/notes.txt']],
	['filetype png', xfce, ['xdg-mime', 'query', 'filetype', '<HOME>/Pictures/pic.png']],
	['filetype pdf', xfce, ['xdg-mime', 'query', 'filetype', '<HOME>/Documents/doc.pdf']],
	['filetype directory', xfce, ['xdg-mime', 'query', 'filetype', '<HOME>/Projects']],
	['filetype relative spaces', xfce, ['xdg-mime', 'query', 'filetype', 'My Files/read me.txt']],
	['filetype missing', xfce, ['xdg-mime', 'query', 'filetype', '<HOME>/missing.txt']],
	['filetype no FILE', xfce, ['xdg-mime', 'query', 'filetype']],
	['filetype option', xfce, ['xdg-mime', 'query', 'filetype', '-x']],
	['filetype no gio', {gio: null}, ['xdg-mime', 'query', 'filetype', '<HOME>/Documents/notes.txt']],
	// xdg-mime query default (defapp_generic)
	['default text/plain', xfce, ['xdg-mime', 'query', 'default', 'text/plain']],
	['default inode/directory', xfce, ['xdg-mime', 'query', 'default', 'inode/directory']],
	['default http', xfce, ['xdg-mime', 'query', 'default', 'x-scheme-handler/http']],
	['default image/png', xfce, ['xdg-mime', 'query', 'default', 'image/png']],
	['default pdf', xfce, ['xdg-mime', 'query', 'default', 'application/pdf']],
	['default no handler', xfce, ['xdg-mime', 'query', 'default', 'application/x-nothing']],
	['default malformed', xfce, ['xdg-mime', 'query', 'default', 'textplain']],
	['default missing type', xfce, ['xdg-mime', 'query', 'default']],
	['query missing type', xfce, ['xdg-mime', 'query']],
	['query unknown', xfce, ['xdg-mime', 'query', 'bogus']],
	// xdg-mime default round trips
	['set default new list', xfce, ['xdg-mime', 'default', 'acme-paint.desktop', 'text/plain'], ['xdg-mime', 'query', 'default', 'text/plain']],
	['set default existing list', {mimeapps: '[Added Associations]\ntext/plain=foo.desktop;\n\n[Default Applications]\nimage/png=acme-viewer.desktop\ntext/plain=old.desktop\n\n\n[Removed Associations]\nimage/png=x.desktop;\n'},
		['xdg-mime', 'default', 'acme-paint.desktop', 'text/plain', 'image/png'], ['xdg-mime', 'query', 'default', 'text/plain'], ['xdg-mime', 'query', 'default', 'image/png']],
	['set default list without section', {mimeapps: '[Added Associations]\ntext/plain=foo.desktop;\n'},
		['xdg-mime', 'default', 'acme-viewer.desktop', 'application/pdf'], ['xdg-mime', 'query', 'default', 'application/pdf']],
	['set default vendor', xfce, ['xdg-mime', 'default', 'acme-viewer.desktop', 'image/png'], ['xdg-mime', 'query', 'default', 'image/png'],
		['xdg-open', '<HOME>/Pictures/pic.png']],
	['set default missing app', xfce, ['xdg-mime', 'default', 'gone.desktop', 'text/plain'], ['xdg-mime', 'query', 'default', 'text/plain']],
	['set default no mimetype', xfce, ['xdg-mime', 'default', 'acme-paint.desktop']],
	['set default not desktop', xfce, ['xdg-mime', 'default', 'acme-paint', 'text/plain']],
	['set default no app', xfce, ['xdg-mime', 'default']],
	['set default option', xfce, ['xdg-mime', 'default', 'acme-paint.desktop', '--x']],
	// xdg-mime install and uninstall
	['install user', xfce, ['xdg-mime', 'install', '--mode', 'user', '<HOME>/acme-types.xml']],
	['install and uninstall', xfce, ['xdg-mime', 'install', '--mode', 'user', '<HOME>/acme-types.xml'], ['xdg-mime', 'uninstall', '--mode', 'user', '<HOME>/acme-types.xml']],
	['install no vendor prefix', xfce, ['xdg-mime', 'install', '<HOME>/types.xml']],
	['install novendor', xfce, ['xdg-mime', 'install', '--novendor', '<HOME>/types.xml']],
	['install missing file', xfce, ['xdg-mime', 'install', '<HOME>/none-types.xml']],
	['install no file', xfce, ['xdg-mime', 'install', '--mode', 'user']],
	['install bad mode', xfce, ['xdg-mime', 'install', '--mode', 'other', '<HOME>/acme-types.xml']],
	['install mode missing', xfce, ['xdg-mime', 'install', '--mode']],
	['install two files', xfce, ['xdg-mime', 'install', '<HOME>/acme-types.xml', '<HOME>/types.xml']],
	['install env mode', {env: {XDG_UTILS_INSTALL_MODE: 'user'}}, ['xdg-mime', 'install', '<HOME>/acme-types.xml']],
	['uninstall novendor', xfce, ['xdg-mime', 'uninstall', '--novendor', '<HOME>/types.xml']],
	// xdg-mime command line
	['mime unknown command', xfce, ['xdg-mime', 'bogus']],
	['mime no argument', xfce, ['xdg-mime']],
	['mime --help', xfce, ['xdg-mime', '--help']],
	['mime --version', xfce, ['xdg-mime', '--version']],
	['mime --manual', xfce, ['xdg-mime', '--manual']],
	['mime --version late', xfce, ['xdg-mime', 'query', 'default', 'text/plain', '--version']],
].map(([name, c, ...steps]) => ({name, ...c, steps}));

const portsReady = Object.values(ports).every(p => existsSync(p));
const shorten = s => s.length > 400 ? s.slice(0, 200) + ' [...] ' + s.slice(-200) : s;

for (const c of cases) {
	test(c.name, async t => {
		const root = await mkdtemp(join(tmpdir(), 'vibe-xdg-'));
		t.after(() => rm(root, {recursive: true, force: true}));
		const tree = join(root, 't');
		const oracle = await side(tree, c, (name, path, args, cwd, env) => runOracle(path, args, cwd, env));
		if (tablePath) {
			const show = s => JSON.stringify(s.replaceAll(tree, '<ROOT>'));
			appendFileSync(tablePath, '## ' + c.name + '\n' + c.steps.map((s, i) => {
				const r = oracle.results[i];
				return '$ ' + s.join(' ') + '\nstatus ' + r.status + '\nstdout ' + show(r.stdout) + '\nstderr ' + show(r.stderr) + '\n';
			}).join('') + 'calls ' + show(oracle.calls) + '\nmimeapps ' + (oracle.mimeapps === null ? 'absent' : show(oracle.mimeapps)) +
				'\nmime ' + JSON.stringify(oracle.mimeDir) + '\n\n');
		}
		if (!portsReady) { t.skip('the port (src/userland/xdg-utils/xdg-open.ts and xdg-mime.ts) is not there yet'); return; }
		const port = await side(tree, c, runPort);
		for (let i = 0; i < c.steps.length; i++) {
			const label = c.steps[i].join(' ');
			for (const key of ['status', 'stdout', 'stderr'])
				assert.equal(port.results[i][key], oracle.results[i][key], label + ': ' + key + ' differs\nport   ' + shorten(String(port.results[i][key])) + '\noracle ' + shorten(String(oracle.results[i][key])));
		}
		assert.equal(port.calls, oracle.calls, 'commands run differ');
		assert.equal(port.mimeapps, oracle.mimeapps, 'mimeapps.list differs');
		assert.deepEqual(port.mimeDir, oracle.mimeDir, 'user MIME directory differs');
		assert.deepEqual(port.packages, oracle.packages, 'installed packages differ');
	});
}

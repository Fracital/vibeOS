// gio help, version and info of the port against the host's /usr/bin/gio
// on the same files. Both run with GIO_USE_VFS=local, the VFS the guest has
// (no GVfs daemon), LANG=C.UTF-8 as in the guest, and a temporary HOME so
// only the host's shared-mime-info 2.4 database (the guest's version) in
// /usr/share/mime is read.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {registerHooks} from 'node:module';
import {hostSys} from './host-sys.mjs';
registerHooks({resolve(s,c,n){return /^\.\/(content-type|sys)$/.test(s)?n(s+'.ts',c):n(s,c);}});
const {gioMain}=await import('./gio.ts');

const haveGio = existsSync('/usr/bin/gio');
const root = mkdtempSync(join(tmpdir(), 'vibe-gio-'));
const home = join(root, 'home');
const tree = join(root, 'tree');
mkdirSync(home);
mkdirSync(tree);
test.after(() => rmSync(root, {recursive: true, force: true}));
const env = {PATH: '/usr/bin:/bin', HOME: home, LANG: 'C.UTF-8', GIO_USE_VFS: 'local', XDG_DATA_DIRS: '/usr/share'};

const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffffff7f0009fb03fd2a86e38a0000000049454e44ae426082', 'hex');
const files = {
	'notes.txt': 'plain text\n',
	'empty': '',
	'image.png': png,
	'PHOTO.PNG': png,
	'png-no-extension': png,
	'doc.pdf': '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n',
	'pdf-no-extension': '%PDF-1.4\n1 0 obj\n',
	'script': '#!/bin/sh\necho hi\n',
	'page.html': '<!DOCTYPE html>\n<html><body>hi</body></html>\n',
	'html-no-extension': '<!DOCTYPE html>\n<html><body>hi</body></html>\n',
	'name with spaces.txt': 'spaces\n',
	'binary': Buffer.from([0, 1, 2, 3, 255, 254, 0, 7, 8]),
	'app.desktop': '[Desktop Entry]\nType=Application\nName=X\nExec=true\n',
	'desktop-no-extension': '[Desktop Entry]\nType=Application\nName=X\nExec=true\n',
	'archive.tar.gz': Buffer.from('1f8b0800000000000003030000000000000000', 'hex'),
	'code.ts': 'const x = 1;\n',
	'README': 'read me\n',
	'Makefile': 'all:\n\ttrue\n',
	'backup.txt~': 'old\n',
	'.dotfile': 'hidden\n',
	'listed': 'in .hidden\n',
	'.hidden': 'listed\n',
	'form-feed': 'page one\fpage two\n',
	'utf8-\u00e9t\u00e9.txt': 'accents\n',
};
for (const [name, body] of Object.entries(files)) writeFileSync(join(tree, name), body);
mkdirSync(join(tree, 'folder'));
symlinkSync('notes.txt', join(tree, 'link-to-text'));
symlinkSync('missing-target', join(tree, 'dangling'));
symlinkSync('folder', join(tree, 'link-to-folder'));

// the first read of a file or link after it is written moves its atime
// (relatime); read everything once so neither side sees the other's read
const warm = (args, cwd = tree) => { spawnSync('/usr/bin/gio', args, {cwd, env}); };
const host = (args, cwd = tree) => {
	const r = spawnSync('/usr/bin/gio', args, {cwd, env, encoding: 'utf8'});
	return {stdout: r.stdout, stderr: r.stderr, status: r.status};
};
const port = async (args, cwd = tree) => {
	const sys = hostSys({argv0: '/usr/bin/gio', cwd, env});
	const status = await gioMain(sys, args);
	return {stdout: Buffer.concat(sys.stdout).toString(), stderr: Buffer.concat(sys.stderr).toString(), status};
};

// attributes the port leaves out (gio.ts names why): drop them, and the
// "unix mount:" line, from the host's output
const omitted = /^(  (standard::allocated-size|unix::block-size|unix::blocks|unix::device|unix::rdev|id::file|id::filesystem|unix::is-mountpoint|access::can-trash|time::created(-usec|-nsec)?|owner::user-real|selinux::context|xattr::\S+|xattr-sys::\S+|thumbnail::\S+|metadata::\S+):.*|unix mount: .*)\n/gm;
// the host's GLib has xattr support; the guest has none, so it lists no
// writable namespaces
const namespaces = /^Writable attribute namespaces:\n( .*\n)*/m;
const strip = text => text.replace(omitted, '').replace(namespaces, '');
// tmpfs (the host's /tmp) moves a symbolic link's atime on every readlink,
// and both sides read the link, so its access time differs run to run
const links = new Set(['dangling', 'link-to-text', 'link-to-folder']);
const noAccessTime = text => text.replace(/^  time::access(-usec|-nsec)?: .*\n/gm, '');

// the commands the port has; others are left out of usage on purpose
const ported = /^  (?!help |version |info |gio )[a-z]+ +[A-Z].*\n/gm;

const typeAttributes = 'standard::content-type,standard::icon,standard::symbolic-icon,standard::fast-content-type';
const names = [...Object.keys(files), 'folder', 'link-to-text', 'dangling', 'link-to-folder'];

test('gio info content type and icons match the host', {skip: !haveGio}, async () => {
	for (const name of names) {
		for (const extra of [[], ['-n']]) {
			const args = ['info', ...extra, '-a', typeAttributes, name];
			assert.deepEqual(await port(args), (r => ({...r, stdout: strip(r.stdout)}))(host(args)), args.join(' '));
		}
	}
});

test('gio info with every attribute matches the host less the omitted ones', {skip: !haveGio}, async () => {
	for (const name of [...names, tree, '/', home]) {
		const args = ['info', name];
		warm(args);
		const want = host(args);
		const got = await port(args);
		if (links.has(name)) { got.stdout = noAccessTime(got.stdout); want.stdout = noAccessTime(want.stdout); }
		assert.deepEqual(got, {...want, stdout: strip(want.stdout)}, name);
	}
});

test('gio info locations, options and errors match the host', {skip: !haveGio}, async () => {
	const cases = [
		['info'], ['info', '--'], ['info', '-z', 'x'], ['info', '-nz', 'x'], ['info', '-a'], ['info', '--attributes'],
		['info', '-astandard::name', 'notes.txt'], ['info', '--attr=x', 'notes.txt'], ['info', '-h'], ['info', '--help'],
		['info', '-a', 'standard::name', 'missing'], ['info', '-a', 'standard::name', '/nonexistent/x'],
		['info', '-a', 'standard::name', 'notes.txt/x'], ['info', '-a', 'standard::name', 'http://example.com/x'],
		['info', '-a', 'standard::name', 'foo:bar'], ['info', '-a', 'standard::name', 'file:notes'],
		['info', '-a', 'standard::name', 'file://' + tree + '/name%20with%20spaces.txt'],
		['info', '-a', 'standard::name', 'file://localhost' + tree + '/notes.txt#frag'],
		['info', '-a', 'standard::name', 'file://' + tree + '/a%2Fb'],
		['info', '-a', 'standard::name', tree + '//./folder/../notes.txt'],
		['info', '-a', 'standard::name', '--', 'notes.txt'], ['info', '-a', 'standard::name', '--', '-x', 'notes.txt'],
		['info', '-na', 'standard::name,unix::mode', 'link-to-text'], ['info', '-an', 'standard', 'link-to-text'],
		['info', '-a', 'standard::*', 'notes.txt'], ['info', '-a', 'access,owner', 'notes.txt'],
		['info', '-a', 'standard::name', 'notes.txt', 'missing', 'README'],
		['info', '--nofollow-symlinks=1', '-a', 'standard::type', 'link-to-text'],
		['info', '-a', '-n', 'notes.txt'], ['info', '-a', '', 'notes.txt'], ['info', '-a', '', 'missing'],
		['info', '-w', 'notes.txt'], ['info', '-w', 'missing'], ['info', '-w', 'http://x'], ['info', '-f', 'http://x'],
		['info', '-a', 'standard::name', '-'],
	];
	for (const args of cases) {
		const want = host(args);
		assert.deepEqual(await port(args), {...want, stdout: strip(want.stdout)}, args.join(' '));
	}
});

test('gio help and unknown commands match the host for the ported commands', {skip: !haveGio}, async () => {
	for (const args of [['help', 'info'], ['help', 'version'], ['version', 'x'], ['help'], ['--help'], [], ['frobnicate'], ['help', 'frobnicate']]) {
		const want = host(args);
		assert.deepEqual(await port(args), {...want, stdout: want.stdout.replace(ported, ''), stderr: want.stderr.replace(ported, '')}, args.join(' '));
	}
});

test('gio version prints the session GLib', {skip: !haveGio}, async () => {
	// the host is GLib 2.84.4; the guest's gio is the session's GLib 2.86.0
	for (const args of [['version'], ['--version']]) {
		const want = host(args);
		assert.match(want.stdout, /^2\.\d+\.\d+\n$/);
		assert.deepEqual(await port(args), {stdout: '2.86.0\n', stderr: '', status: 0});
	}
});

test('xdg-mime info_gnome reads the content type from gio info', {skip: !haveGio}, async () => {
	// gio info "$1" | grep standard::content-type | cut -d' ' -f4
	const field = text => text.split('\n').filter(l => l.includes('standard::content-type')).map(l => l.split(' ')[3]).join('\n');
	for (const name of names) {
		const got = await port(['info', name]);
		assert.equal(field(got.stdout), field(host(['info', name]).stdout), name);
	}
});

test('an absent database is an empty one', async () => {
	const sys = hostSys({argv0: '/usr/bin/gio', cwd: tree, env: {...env, XDG_DATA_DIRS: join(root, 'none')}});
	const status = await gioMain(sys, ['info', '-a', 'standard::content-type', 'notes.txt', 'binary', 'image.png']);
	assert.equal(status, 0);
	const types = Buffer.concat(sys.stdout).toString().split('\n').filter(l => l.includes('content-type')).map(l => l.trim());
	// no globs and no magic: the text and binary fallbacks of xdgmime
	assert.deepEqual(types, ['standard::content-type: text/plain', 'standard::content-type: application/octet-stream', 'standard::content-type: application/octet-stream']);
});

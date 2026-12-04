// Group locking while /etc/group changes under a running group cache:
// upstream xfconf-locking-utils.c with the session build's musl group
// reader (group-oracle.c, compiled here with the host C compiler and GLib)
// against the native guestLockingUser and userIsInList.
//
// No wasm xfconfd can see such a change: the session runtime's /etc is the
// read-only root file system (kernel-fs.mjs mutable () is only $HOME and
// /tmp), and the dbus-wasm build links Emscripten's getgrent stub, which
// returns no groups. Requires .parity/xfconfd-test (see xfconfd.test.cjs).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const require = createRequire(import.meta.url);
const { guestLockingUser, userIsInList } = require(resolve(root, '.parity/xfconfd-test/xfce/xfconfd/xfconf-locking-utils.js'));
const upstream = resolve(root, '.parity/upstream-xfconf');
const tmp = await mkdtemp(resolve(root, '.parity/xfconfd-group-'));
const oracle = join(tmp, 'group-oracle');
const glib = execFileSync('pkg-config', ['--cflags', '--libs', 'glib-2.0'], { encoding: 'utf8' }).trim().split(/\s+/);
execFileSync('cc', ['-O2', '-Wall', '-Werror', '-D_GNU_SOURCE', '-DXFCONF_LOCKING_UTILS_C="' + join(upstream, 'xfconfd/xfconf-locking-utils.c') + '"',
	'-I' + join(upstream, 'xfconfd'), '-I' + upstream, fileURLToPath(new URL('group-oracle.c', import.meta.url)), '-o', oracle, ...glib, '-pthread']);

const user = 'somebody';
const lists = ['@staff', '@wheel', 'nobody;@other;@staff', '@', '@:x', '@sta', '@staff ', ';;@staff;', '@,b', '@staf', user, '@other'];
// [label, contents or undefined to remove the file, mtime in seconds]
const steps = [
	['no file', undefined, 0],
	['staff without the user', 'root:x:0:\nstaff:x:50:alice\n', 100],
	['user joins staff, newer mtime', 'root:x:0:\nstaff:x:50:alice,' + user + '\n', 200],
	['user leaves staff, same mtime', 'root:x:0:\nstaff:x:50:alice\n', 200],
	['older mtime', 'staff:x:50:' + user + '\n', 150],
	['newer mtime again', 'staff:x:50:' + user + '\n', 300],
	['user in wheel, newer', 'wheel:x:10:' + user + '\nstaff:x:50:\n', 400],
	['file removed', undefined, 0],
	['back with user, old mtime', 'staff:x:50:' + user + '\n', 400],
	['back with user, newer', 'staff:x:50:' + user + '\n', 401],
	['malformed lines', 'staff:x:50\nstaff:x:x:' + user + '\n:x:51:' + user + '\nother:x:52:' + user + ',bob\n', 500],
	['duplicate group, later wins', 'staff:x:51:' + user + '\nstaff:x:50:\n', 600],
	['duplicate group, later has user', 'staff:x:50:\nstaff:x:51:' + user + '\n', 700],
	['empty member and skipped byte', 'staff:x:50:alice,,' + user + '\nwheel:x:10:a,' + user + '\n', 800],
	['no final newline', 'staff:x:50:' + user + 'X', 900],
	['no final newline, cut', 'staff:x:50:' + user, 1000],
	['CRLF lines', 'staff:x:50:' + user + '\r\nwheel:x:10:b,' + user + '\r\n', 1100],
	['empty gid and colons in members', 'staff:x::' + user + '\nother:x:9:a:b,' + user + '\n', 1200],
	['spaces and odd names', ' staff:x:50:' + user + '\n:x:51:' + user + '\n@,b:x:52:' + user + '\nstaff :x:53:' + user + '\n', 1300],
	['user name with trailing space', 'staff:x:50:' + user + ' \n', 1400],
	['NUL inside a line', 'staff:x:50:' + user + '\0junk\nwheel:x:10:\0' + user + '\n', 1500],
	['blank lines', '\n\nstaff:x:50:' + user + '\n\n', 1600],
	['non-ASCII names', 'stäff:x:50:' + user + '\nstaff:x:51:café,' + user + '\n', 1700],
	['stat then remove, same second', 'staff:x:50:\n', 1700],
];

const child = spawn(oracle, [join(tmp, 'group'), user], { stdio: ['pipe', 'pipe', 'inherit'] });
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
const askOracle = async list => {
	child.stdin.write(list + '\n');
	return (await lines.next()).value === '1';
};
const fs = {
	stat: async path => ({ size: 0, directory: false, mtime: (await stat(path === '/etc/group' ? join(tmp, 'group') : path)).mtimeMs }),
	readFile: path => readFile(path === '/etc/group' ? join(tmp, 'group') : path),
};
const native = guestLockingUser(user, fs);
let failed = false;
try {
	let failures = 0, total = 0;
	for (const [label, contents, mtime] of steps) {
		const file = join(tmp, 'group');
		if (contents === undefined) await rm(file, { force: true });
		else {
			await writeFile(file, contents);
			await utimes(file, mtime, mtime);
		}
		for (const list of lists) {
			total++;
			const expected = await askOracle(list);
			const actual = await userIsInList(list, native);
			try { assert.equal(actual, expected); }
			catch {
				failures++;
				console.log('FAIL ' + label + ' ' + JSON.stringify(list) + ': upstream ' + expected + ', native ' + actual);
			}
		}
	}
	console.log((total - failures) + '/' + total + ' group file mutation observations');
	if (failures) failed = true;
} finally {
	child.stdin.end();
	await new Promise(done => child.once('exit', done));
	await rm(tmp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);

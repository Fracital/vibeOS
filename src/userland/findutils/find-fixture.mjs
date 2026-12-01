// The fixture tree for find.test.mjs: every file type, sizes, modes,
// links, odd names and times chosen away from day boundaries.
import fs from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

export const DAY = 86400;
export const NOW = Math.floor(Date.now() / 1000);

export function makeFixture(root) {
	fs.rmSync(root, { recursive: true, force: true });
	fs.mkdirSync(root, { recursive: true });
	const at = (p, days, atimeDays = days - 0.5) => fs.utimesSync(join(root, p), NOW - atimeDays * DAY, NOW - days * DAY);
	const file = (p, size, mode = 0o644, days = 3.3) => {
		fs.writeFileSync(join(root, p), Buffer.alloc(size, 0x61));
		fs.chmodSync(join(root, p), mode);
		at(p, days);
	};
	const dir = (p, mode = 0o755) => fs.mkdirSync(join(root, p), { mode });
	dir('a'); dir('a/b'); dir('a/b/c'); dir('a/b/c/d'); dir('empty'); dir('Mixed'); dir('sticky'); fs.chmodSync(join(root, 'sticky'), 0o1777);
	dir('locked'); dir('noexec');
	file('a/one.txt', 1, 0o644, 0.2);
	file('a/two.TXT', 1023, 0o600, 1.4);
	file('a/b/three.c', 1024, 0o755, 2.5);
	file('a/b/c/four.h', 1025, 0o640, 10.5);
	file('a/b/c/d/five', 4096, 0o4755, 40.2);
	file('a/b/c/d/six.log', 1048577, 0o2711, 400.7);
	file('zero', 0, 0o644, 0.01);
	file('Mixed/README', 70000, 0o444, 5.5);
	file('Mixed/.hidden', 12, 0o664, 0.7);
	file('Mixed/with space', 3, 0o644, 7.7);
	file('Mixed/new\nline', 4, 0o644, 8.8);
	file('Mixed/tab\tname', 5, 0o644, 9.1);
	file("Mixed/quo'te", 6, 0o644, 9.2);
	file('Mixed/dq"x', 6, 0o644, 9.3);
	file('Mixed/back\\slash', 6, 0o644, 9.4);
	// A name that is not UTF-8.
	fs.writeFileSync(Buffer.concat([Buffer.from(join(root, 'Mixed') + '/'), Buffer.from([0x68, 0x69, 0x67, 0x68, 0xe9, 0xff])]), 'x');
	file('Mixed/star*q?[x]', 7, 0o644, 9.5);
	file('Mixed/-dash', 8, 0o644, 9.6);
	file('sticky/f', 2, 0o1644, 1.1);
	file('noexec/inner', 2, 0o644, 1.2);
	file('locked/secret', 2, 0o644, 1.3);
	fs.symlinkSync('a/one.txt', join(root, 'link-file'));
	fs.symlinkSync('a/b', join(root, 'link-dir'));
	fs.symlinkSync('nowhere', join(root, 'dangling'));
	fs.symlinkSync('loop2', join(root, 'loop1'));
	fs.symlinkSync('loop1', join(root, 'loop2'));
	fs.symlinkSync('..', join(root, 'a/b/up'));
	fs.linkSync(join(root, 'a/one.txt'), join(root, 'hard'));
	spawnSync('mkfifo', [join(root, 'fifo')]);
	for (const p of ['a/b/c/d', 'a/b/c', 'a/b', 'a', 'empty', 'Mixed', 'sticky', 'noexec', 'locked']) at(p, 4.4);
	fs.chmodSync(join(root, 'noexec'), 0o644);
	fs.chmodSync(join(root, 'locked'), 0o000);
	// A 1 MiB hole for %S.
	const fd = fs.openSync(join(root, 'sparse'), 'w');
	fs.ftruncateSync(fd, 1 << 20);
	fs.closeSync(fd);
	at('sparse', 6.6);
	return root;
}

export function unlock(root) {
	for (const p of ['locked', 'noexec']) try { fs.chmodSync(join(root, p), 0o755); } catch { /* gone */ }
}


// Byte check of xdg-user-dirs-update: every invocation runs devbox's
// /usr/bin/xdg-user-dirs-update 0.18 on a host temporary directory and the
// port through xdg-user-dirs.command.ts on the guest filesystem
// (tooling/guest-vfs-fixture.mjs), once in the memory area (/tmp) and once in
// the persistent area (/home/user). Compared: stdout, stderr, exit status and
// the whole tree under the test root (types, permission bits, file bytes).
// Normalized: the root directory itself, written <ROOT> on both sides, since
// the two runs live at different absolute paths. Nothing else is normalized;
// mkstemp's random suffix never survives the rename.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as host from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootGuest } from '../../../tooling/guest-vfs-fixture.mjs';
const { registerCommands } = await import('./xdg-user-dirs.command.ts');
const { CommandRegistry } = await import('../registry.ts');

const ORACLE = '/usr/bin/xdg-user-dirs-update';
const latin = (bytes) => Buffer.from(bytes).toString('latin1');
const bytes = (text) => Buffer.from(text, 'latin1');
const fill = (value, root) => (typeof value === 'string' ? value.replaceAll('<ROOT>', root) : value);
// devbox's own defaults, the file Debian installs from the 0.18 tarball
const systemDefaults = host.readFileSync('/etc/xdg/user-dirs.defaults', 'latin1');

// a file the test made mode 0000 stays unreadable to both sides' owner
const unreadable = (error) => {
	if (error.code !== 'EACCES') throw error;
	return '<EACCES>';
};
const readable = (read) => {
	try {
		const value = read();
		return value instanceof Promise ? value.catch(unreadable) : value;
	} catch (error) {
		return unreadable(error);
	}
};

let command;
registerCommands((name, module, meta) => {
	assert.equal(name, 'xdg-user-dirs-update');
	assert.equal(meta.upstream, 'xdg-user-dirs 0.18 xdg-user-dirs-update.c');
	command = module;
});

// One side of a comparison: a root directory and the operations the
// scenarios use to prepare it, with paths relative to the root.
const nativeSide = (root) => ({
	root,
	mkdir: async (path, mode = 0o755) => {
		host.mkdirSync(join(root, path));
		host.chmodSync(join(root, path), mode);
	},
	write: async (path, text, mode = 0o644) => {
		host.writeFileSync(join(root, path), bytes(fill(text, root)));
		host.chmodSync(join(root, path), mode);
	},
	chmod: async (path, mode) => host.chmodSync(join(root, path), mode),
	rm: async (path) => host.rmSync(join(root, path), { recursive: true }),
	run: async (args, env, umask, cwd) => {
		const result = spawnSync(
			'/bin/sh',
			['-c', 'umask ' + umask.toString(8) + ' && exec ' + ORACLE + ' "$@"', 'sh', ...args],
			{ env, cwd: cwd ?? root }
		);
		return { stdout: latin(result.stdout), stderr: latin(result.stderr), status: result.status };
	},
	tree: async () => {
		const walk = (path) => {
			const out = {};
			for (const name of host.readdirSync(join(root, path)).sort()) {
				const rel = path + '/' + name;
				const info = host.lstatSync(join(root, rel));
				const mode = info.mode & 0o7777;
				if (info.isDirectory()) Object.assign(out, { [rel]: { dir: mode } }, walk(rel));
				else if (info.isSymbolicLink()) out[rel] = { link: host.readlinkSync(join(root, rel)) };
				else out[rel] = { file: mode, bytes: readable(() => latin(host.readFileSync(join(root, rel)))).replaceAll(root, '<ROOT>') };
			}
			return out;
		};
		return walk('');
	},
	cleanup: () => {
		spawnSync('chmod', ['-R', 'u+rwx', root]);
		host.rmSync(root, { recursive: true, force: true });
	},
});

const guestSide = (guest, root) => {
	const caller = { pid: 42 };
	const { layout, vfs } = guest;
	return {
		root,
		mkdir: async (path, mode = 0o755) => {
			await layout.mkdir(root + path, {}, caller);
			await vfs.chmod(root + path, mode, caller);
		},
		write: async (path, text, mode = 0o644) => {
			await layout.writeFileBytes(root + path, bytes(fill(text, root)), caller);
			await vfs.chmod(root + path, mode, caller);
		},
		chmod: (path, mode) => vfs.chmod(root + path, mode, caller),
		rm: (path) => layout.rm(root + path, { recursive: true }, caller),
		run: async (args, env, umask, cwd) => {
			vfs.umask(42, umask);
			const out = { 1: [], 2: [] };
			const ctx = {
				pid: 42,
				argv: args,
				cwd: cwd ?? root,
				env,
				fs: layout,
				vfs,
				caller,
				manager: guest.manager,
				signal: new AbortController().signal,
				onSignal: () => () => {},
				kernelCall: async () => {
					throw Error('no kernel call expected');
				},
				read: async () => new Uint8Array(0),
				write: async (data) => out[1].push(Buffer.from(data)),
				error: async (data) => out[2].push(Buffer.from(data)),
			};
			const status = await command.run(ctx);
			return { stdout: latin(Buffer.concat(out[1])), stderr: latin(Buffer.concat(out[2])), status };
		},
		tree: async () => {
			const walk = async (path) => {
				const out = {};
				for (const name of [...(await layout.readdir(root + path, caller))].sort()) {
					const rel = path + '/' + name;
					const info = await vfs.lstat(root + rel, caller);
					const mode = info.mode & 0o7777;
					if (info.isDirectory) Object.assign(out, { [rel]: { dir: mode } }, await walk(rel));
					else if (info.isSymlink) out[rel] = { link: await vfs.readlink(root + rel, caller) };
					else
						out[rel] = {
							file: mode,
							bytes: (await readable(async () => latin(await layout.readFileBytes(root + rel, caller)))).replaceAll(root, '<ROOT>'),
						};
				}
				return out;
			};
			return walk('');
		},
		cleanup: () => {},
	};
};

let serial = 0;
// steps: { args, env, guestEnv, umask, cwd, before(side) }; env values may
// use <ROOT>, and undefined drops a variable.
const scenario = (title, setup, steps) => {
	for (const area of ['/tmp', '/home/user']) {
		test(title + ' (guest ' + area + ')', async () => {
			const guest = await bootGuest();
			const nativeRoot = host.mkdtempSync(join(tmpdir(), 'vibe-xdg-'));
			host.chmodSync(nativeRoot, 0o755);
			const guestRoot = area + '/xdg' + serial++;
			await guest.layout.mkdir(guestRoot, {}, { pid: 42 });
			await guest.vfs.chmod(guestRoot, 0o755, { pid: 42 });
			const sides = [nativeSide(nativeRoot), guestSide(guest, guestRoot)];
			try {
				for (const side of sides) await setup(side);
				for (const [index, step] of steps.entries()) {
					const label = title + ' #' + index + ' [' + (step.args ?? []).join(' ') + ']';
					const results = [];
					for (const [which, side] of sides.entries()) {
						if (step.before) await step.before(side);
						const vars = {
							PATH: '/usr/bin:/bin',
							LC_ALL: 'C',
							HOME: '<ROOT>',
							XDG_CONFIG_DIRS: '<ROOT>/sys',
							...step.env,
							...(which === 1 ? step.guestEnv : {}),
						};
						const env = {};
						for (const [key, value] of Object.entries(vars)) if (value !== undefined) env[key] = fill(value, side.root);
						const args = (step.args ?? []).map((arg) => fill(arg, side.root));
						const cwd = step.cwd === undefined ? undefined : fill(step.cwd, side.root);
						const result = await side.run(args, env, step.umask ?? 0o022, cwd);
						results.push({
							stdout: result.stdout.replaceAll(side.root, '<ROOT>'),
							stderr: result.stderr.replaceAll(side.root, '<ROOT>'),
							status: result.status,
							tree: await side.tree(),
						});
					}
					assert.deepEqual(results[1], results[0], label);
				}
			} finally {
				sides[0].cleanup();
			}
		});
	}
};

const withDefaults = async (side, text = systemDefaults) => {
	await side.mkdir('/sys');
	await side.write('/sys/user-dirs.defaults', text);
};

scenario('fresh HOME, updates, --force, --set and --dummy-output', withDefaults, [
	{ args: [] },
	{ args: [] },
	{ args: ['--force'] },
	{ args: ['--set', 'MUSIC', '<ROOT>/Tunes'] },
	{ args: ['--set', 'DOWNLOAD', '/outside/dl'] },
	{ args: ['--set', 'CUSTOM', '<ROOT>/a $b`c\\d"e'] },
	{ args: ['--set', 'HOMEDIR', '<ROOT>'] },
	{ args: ['--set', 'SLASHES', '<ROOT>//x//'] },
	{ args: ['--set', 'MUSIC', '/'] },
	{ before: async (side) => (await side.rm('/Desktop'), await side.rm('/Templates')), args: [] },
	{ args: ['--force'] },
	{ args: ['--dummy-output', '<ROOT>/dummy'] },
	{ args: ['--dummy-output', '<ROOT>/dummy2', '--force'] },
	{ args: ['--dummy-output', '<ROOT>/newdir/dummy', '--set', 'X', '/x'] },
	{ args: ['--dummy-output', '<ROOT>/a/b/dummy', '--set', 'X', '/x'] },
	{ args: ['--dummy-output', 'reldummy', '--set', 'X', '/x'] },
	{ args: ['--dummy-output', 'sub/reldummy', '--set', 'X', '/x'], before: (side) => side.mkdir('/sub') },
	{ args: ['--dummy-output', '/xdg-port-test-root-file', '--set', 'X', '/x'] },
	{ args: ['--dummy-output', '', '--set', 'X', '/x'] },
]);

scenario('arguments and usage', withDefaults, [
	{ args: ['--help'] },
	{ args: ['--force', '--help', '--bad'] },
	{ args: ['--bad'] },
	{ args: ['-h'] },
	{ args: ['--force', '--bad'] },
	{ args: ['--set', 'A'] },
	{ args: ['--set', 'A', 'relative'] },
	{ args: ['--set', 'A', ''] },
	{ args: ['--set', 'A', '/a', '--set', 'B', 'b'] },
	{ args: ['--dummy-output'] },
	{ args: [''] },
]);

const handMade = [
	'# comment',
	'XDG_DESKTOP_DIR="$HOME/Desk top"',
	'  XDG_DOWNLOAD_DIR = "$HOME/dl"',
	'XDG_MUSIC_DIR"$HOME/Music"',
	'\tXDG_MUSIC_DIR "/abs/music"',
	'XDG_PICTURES_DIR="$HOME"',
	'XDG_VIDEOS_DIR="$HOMEvideos"',
	'XDG_TEMPLATES_DIR="relative"',
	'XDG__DIR="/x"',
	'XDG_DIR="/y"',
	'XDG_A_DIR="/esc\\"aped\\\\x\\$y"',
	'XDG_DOCUMENTS_DIR="$HOME/docs"\r',
	'XDG_LONG_DIR="$HOME/' + 'l'.repeat(600) + '"',
	'XDG_EXACT_DIR="$HOME/' + 'e'.repeat(511 - 'XDG_EXACT_DIR="$HOME/"'.length) + '"',
	'XDG_NUL_DIR="/nul\0rest"',
	'XDG_UNTERMINATED_DIR="/no/end',
	'XDG_PUBLICSHARE_DIR=   "$HOME/pub" trailing',
	'XDG_TAIL_DIR="/tail\\',
	'XDG_ABS_DIR="<ROOT>/absolute"',
	'XDG_LATIN_DIR="$HOME/caf\xe9"',
].join('\n');
scenario(
	'existing user-dirs.dirs with relative, absolute and malformed lines',
	async (side) => {
		await withDefaults(side);
		await side.mkdir('/.config');
		await side.mkdir('/Desk top');
		await side.mkdir('/absolute');
		await side.write('/.config/user-dirs.dirs', handMade);
	},
	[{ args: [] }, { args: ['--set', 'DESKTOP', '<ROOT>/new'] }, { args: [] }, { args: ['--force'] }]
);

const weirdDefaults = [
	'# leading comment',
	'  NESTED = Documents/Music  ',
	'TABBED\t=\tTab\tbed',
	'KEYONLY',
	'=novalue',
	'EMPTY=',
	'SLASHY=//x///y/',
	'ABSDIR=<ROOT>/absdefault',
	'SPACED value with spaces',
	'LONG=' + 'd'.repeat(700),
	'DESKTOP=Bureau',
	'TEMPLATES=Modeles',
	'PUBLICSHARE=Public',
	'MUSIC=Musique \xc3\xa9',
].join('\n') + '\n';
scenario(
	'XDG_CONFIG_HOME and XDG_CONFIG_DIRS overrides, precedence and compat dirs',
	async (side) => {
		for (const dir of ['/a', '/b', '/cfg', '/Desktop']) await side.mkdir(dir);
		await side.write('/Templates', 'a file, not a directory');
		await side.write('/a/user-dirs.defaults', weirdDefaults);
		await side.write('/b/user-dirs.defaults', 'ONLYB=OnlyB\n');
		await side.write('/b/user-dirs.conf', 'enabled=False\n');
		await side.write('/cfg/user-dirs.conf', '  enabled=True  \n');
	},
	[
		{ env: { XDG_CONFIG_HOME: '<ROOT>/cfg', XDG_CONFIG_DIRS: '<ROOT>/a::<ROOT>/b:' }, args: [] },
		{ env: { XDG_CONFIG_HOME: '<ROOT>/cfg', XDG_CONFIG_DIRS: '<ROOT>/b:<ROOT>/a' }, args: [] },
		{ env: { XDG_CONFIG_HOME: '<ROOT>/cfg', XDG_CONFIG_DIRS: '<ROOT>/b:<ROOT>/a' }, args: ['--set', 'B', '/b'] },
		{ env: { XDG_CONFIG_HOME: '', XDG_CONFIG_DIRS: '<ROOT>/b:<ROOT>/a' }, args: [] },
		{ env: { XDG_CONFIG_HOME: '<ROOT>/cfg', XDG_CONFIG_DIRS: '<ROOT>/b:<ROOT>/a' }, args: ['--force'] },
		{ env: { XDG_CONFIG_HOME: '<ROOT>/cfg', XDG_CONFIG_DIRS: '' }, args: [] },
		{ env: { XDG_CONFIG_HOME: '<ROOT>/cfg', XDG_CONFIG_DIRS: ':' }, args: [] },
		{ env: { XDG_CONFIG_HOME: '<ROOT>/missing/cfg', XDG_CONFIG_DIRS: '<ROOT>/a' }, args: [] },
	]
);

scenario('missing and unreadable defaults file', async (side) => side.mkdir('/empty'), [
	{ env: { XDG_CONFIG_DIRS: '<ROOT>/empty' }, args: [] },
	// the guest image ships no /etc/xdg/user-dirs.defaults, so the guest's
	// default XDG_CONFIG_DIRS finds none, as an empty one does on devbox
	{ env: { XDG_CONFIG_DIRS: '<ROOT>/empty' }, guestEnv: { XDG_CONFIG_DIRS: undefined }, args: [] },
	{ env: { XDG_CONFIG_DIRS: '<ROOT>/empty' }, args: ['--set', 'A', '/a'] },
	{ env: { XDG_CONFIG_DIRS: '<ROOT>/empty' }, args: ['--force'] },
	{
		before: (side) => side.write('/empty/user-dirs.defaults', 'DESKTOP=Desktop\n', 0o000),
		env: { XDG_CONFIG_DIRS: '<ROOT>/empty' },
		args: [],
	},
]);

scenario('read-only directories', withDefaults, [
	{ before: (side) => side.chmod('', 0o555), args: [] },
	{ before: (side) => side.chmod('', 0o555), args: ['--set', 'A', '/a'] },
	{ before: (side) => side.chmod('', 0o755), args: [] },
	{ before: (side) => side.chmod('/.config', 0o555), args: ['--set', 'A', '/a'] },
	{ before: (side) => side.chmod('/.config', 0o555), args: ['--force'] },
	{ before: (side) => side.chmod('/.config', 0o755), args: ['--force'] },
	{ before: (side) => side.chmod('/.config/user-dirs.locale', 0o444), args: ['--force'] },
	{ before: (side) => side.chmod('/Music', 0o555), args: ['--set', 'MUSIC', '<ROOT>/Music/inner'] },
]);

const confScenario = (title, conf, extra = []) =>
	scenario(
		'user-dirs.conf ' + title,
		async (side) => {
			await withDefaults(side, systemDefaults + 'LATIN=Caf\xc3\xa9\n');
			await side.write('/sys/user-dirs.conf', conf);
		},
		[{ args: [] }, ...extra]
	);
confScenario('filename_encoding=locale', 'filename_encoding=locale\n', [{ args: ['--force'] }]);
confScenario('filename_encoding=UTF-8', 'enabled=True\nfilename_encoding=UTF-8\n');
confScenario('filename_encoding= utf8 ', 'filename_encoding= utf8 \n');
confScenario('filename_encoding=ANSI_X3.4-1968', 'filename_encoding=ANSI_X3.4-1968\n');
confScenario('empty filename_encoding', 'filename_encoding=\n');
confScenario('unknown encoding', 'filename_encoding=no-such-charset\n', [{ args: ['--set', 'A', '/a'] }]);
confScenario('enabled=filename_encoding=', 'enabled=filename_encoding=nope\n');
confScenario('enabled = False', 'enabled = False\n');
confScenario('enabled=0', 'enabled=0\n', [{ args: ['--set', 'A', '/a'] }]);
confScenario('enabled=   true', 'enabled=   true\n# enabled=False\n');
confScenario('enabled=False', 'enabled=False\n', [{ args: ['--force'] }]);

scenario('umask and locale environment', withDefaults, [
	{ umask: 0o077, args: [] },
	{ umask: 0o077, args: ['--set', 'A', '/a'] },
	{ umask: 0o002, env: { LC_ALL: undefined, LANG: 'POSIX' }, args: ['--force'] },
	{ env: { LC_ALL: undefined, LANG: 'de_DE.UTF-8' }, args: ['--force'] },
	{ env: { LC_ALL: undefined, LC_MESSAGES: 'fr_FR', LANGUAGE: 'fr' }, args: ['--force'] },
	{ env: { LC_ALL: 'POSIX', LANG: 'C' }, args: ['--force'] },
]);

scenario('user-dirs.dirs is a directory', async (side) => {
	await withDefaults(side);
	await side.mkdir('/.config');
	await side.mkdir('/.config/user-dirs.dirs');
}, [{ args: [] }, { args: ['--set', 'A', '/a'] }]);

test('the registry publishes the command as a launcher', () => {
	const registry = new CommandRegistry();
	registerCommands(registry.registerCommand);
	const files = registry.files({});
	assert.deepEqual(files.map((file) => [file.path, file.mode]), [['/usr/bin/xdg-user-dirs-update', 0o100755]]);
	assert.match(new TextDecoder().decode(files[0].bytes), /^#!\/usr\/bin\/env node\n/);
});

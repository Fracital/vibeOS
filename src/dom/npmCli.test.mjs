import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import {
	NPM_CLI_VERSION,
	createNpmHandlers,
	encodeRegistryPackage,
	extractTarball,
	parsePackageSpec,
	registerNpmCommands,
	resolveVersion,
	satisfiesRange,
} from './npmCli.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function makeTarball(files) {
	const blocks = [];
	for (const [name, content, mode = 0o644] of files) {
		const data = typeof content === 'string' ? encoder.encode(content) : content;
		const header = new Uint8Array(512);
		header.set(encoder.encode(name).subarray(0, 100), 0);
		header.set(encoder.encode(mode.toString(8).padStart(7, '0') + '\0'), 100);
		header.set(encoder.encode('0000000\0'), 108);
		header.set(encoder.encode('0000000\0'), 116);
		header.set(encoder.encode(data.length.toString(8).padStart(11, '0') + '\0'), 124);
		header.set(encoder.encode('00000000000\0'), 136);
		header.fill(0x20, 148, 156);
		header[156] = '0'.charCodeAt(0);
		header.set(encoder.encode('ustar\0'), 257);
		header.set(encoder.encode('00'), 263);
		let sum = 0;
		for (let i = 0; i < 512; i++) sum += header[i];
		header.set(encoder.encode(sum.toString(8).padStart(6, '0') + '\0 '), 148);
		blocks.push(header);
		const paddedLen = Math.ceil(data.length / 512) * 512;
		const body = new Uint8Array(paddedLen);
		body.set(data, 0);
		if (paddedLen > 0) blocks.push(body);
	}
	blocks.push(new Uint8Array(1024));
	const total = blocks.reduce((acc, b) => acc + b.length, 0);
	const tar = new Uint8Array(total);
	let offset = 0;
	for (const b of blocks) {
		tar.set(b, offset);
		offset += b.length;
	}
	return new Uint8Array(gzipSync(tar));
}

function makeMemFs() {
	const files = new Map();
	const dirs = new Set(['/']);
	const modes = new Map();
	const norm = (p) => {
		const parts = [];
		for (const seg of p.split('/')) {
			if (!seg || seg === '.') continue;
			if (seg === '..') parts.pop();
			else parts.push(seg);
		}
		return '/' + parts.join('/');
	};
	const ensureParents = (p) => {
		const parts = norm(p).split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	};
	const fs = {
		async exists(p) {
			const np = norm(p);
			return files.has(np) || dirs.has(np);
		},
		async mkdir(p) {
			const np = norm(p);
			const parts = np.split('/').filter(Boolean);
			let cur = '';
			for (const part of parts) {
				cur += '/' + part;
				dirs.add(cur);
			}
		},
		async writeFile(p, text) {
			const np = norm(p);
			ensureParents(np);
			files.set(np, encoder.encode(text));
		},
		async writeFileBytes(p, bytes) {
			const np = norm(p);
			ensureParents(np);
			files.set(np, new Uint8Array(bytes));
		},
		async readFile(p) {
			const np = norm(p);
			const b = files.get(np);
			if (!b) throw Error('ENOENT: ' + np);
			return decoder.decode(b);
		},
		async readFileBytes(p) {
			const np = norm(p);
			const b = files.get(np);
			if (!b) throw Error('ENOENT: ' + np);
			return new Uint8Array(b);
		},
		async stat(p) {
			const np = norm(p);
			if (dirs.has(np)) return { isDirectory: true, isFile: false, size: 0 };
			if (files.has(np)) return { isDirectory: false, isFile: true, size: files.get(np).length };
			throw Error('ENOENT: ' + np);
		},
		async readdir(p) {
			const np = norm(p);
			if (!dirs.has(np)) throw Error('ENOENT: ' + np);
			const prefix = np === '/' ? '/' : np + '/';
			const names = new Set();
			for (const k of [...dirs, ...files.keys()]) {
				if (k === np || !k.startsWith(prefix)) continue;
				const rest = k.slice(prefix.length);
				names.add(rest.split('/')[0]);
			}
			return [...names];
		},
		async rm(p) {
			const np = norm(p);
			files.delete(np);
			dirs.delete(np);
		},
	};
	const vfs = {
		async chmod(p, mode) {
			modes.set(norm(p), mode);
		},
	};
	return { fs, vfs, files, dirs, modes };
}

function makeMockManager() {
	const spawns = [];
	const streaming = new Map();
	const host = new Map();
	const aliases = new Map();
	const manager = {
		spawns,
		streaming,
		host,
		aliases,
		registerStreamingHostBinary(name, fn) {
			streaming.set(name, fn);
		},
		registerHostBinary(name, fn) {
			host.set(name, fn);
		},
		registerAlias(from, to) {
			aliases.set(from, to);
		},
		async spawn(cmd, args, options = {}) {
			spawns.push({ cmd, args, options });
			const bin = streaming.get(cmd);
			if (bin) {
				let outChunks = [];
				let errChunks = [];
				const proc = bin({
					args,
					cwd: options.cwd || '/home/user/workspace',
					env: options.env || { HOME: '/home/user' },
					stdin: new ReadableStream({ start(c) { c.close(); } }),
					stdout: async (chunk) => { outChunks.push(chunk); },
					stderr: async (chunk) => { errChunks.push(chunk); },
				});
				const status = await proc.exit;
				return {
					pid: 100 + spawns.length,
					stdin: { write: async () => {}, close: async () => {} },
					stdout: new ReadableStream({
						start(c) {
							for (const ch of outChunks) c.enqueue(ch);
							c.close();
						},
					}),
					stderr: new ReadableStream({
						start(c) {
							for (const ch of errChunks) c.enqueue(ch);
							c.close();
						},
					}),
					exit: Promise.resolve(status),
					kill() {},
				};
			}
			const payload = encoder.encode(`SPAWN:${cmd}:${args.join(' ')}\n`);
			return {
				pid: 100 + spawns.length,
				stdin: { write: async () => {}, close: async () => {} },
				stdout: new ReadableStream({
					start(c) {
						c.enqueue(payload);
						c.close();
					},
				}),
				stderr: new ReadableStream({ start(c) { c.close(); } }),
				exit: Promise.resolve(0),
				kill() {},
			};
		},
	};
	return manager;
}

function makeFixtureRegistry() {
	const tarballs = new Map();
	const packuments = new Map();

	const addPkg = (name, version, pkgJson, extraFiles = []) => {
		const tarballUrl = `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz`;
		const manifest = { name, version, ...pkgJson };
		const files = [['package/package.json', JSON.stringify(manifest, null, 2)], ...extraFiles];
		tarballs.set(tarballUrl, makeTarball(files));
		const existing = packuments.get(name) || { name, description: pkgJson.description || '', 'dist-tags': {}, versions: {} };
		existing['dist-tags'].latest = version;
		existing.versions[version] = { ...manifest, dist: { tarball: tarballUrl } };
		packuments.set(name, existing);
	};

	addPkg('tiny-dep', '1.2.3', { main: 'index.js', description: 'A tiny dependency' }, [
		['package/index.js', 'module.exports = 42;\n'],
	]);
	addPkg('demo-pkg', '2.0.0', {
		main: 'index.js',
		description: 'Demo package',
		license: 'MIT',
		dependencies: { 'tiny-dep': '^1.0.0' },
		bin: { 'demo-cli': 'bin/cli.js' },
	}, [
		['package/index.js', 'module.exports = require("tiny-dep");\n'],
		['package/bin/cli.js', '#!/usr/bin/env node\nconsole.log("demo-cli");\n', 0o755],
	]);
	addPkg('@anthropic-ai/claude-code', '1.0.5', {
		description: 'Claude Code CLI',
		license: 'Proprietary',
		bin: { claude: 'cli.js' },
	}, [
		['package/cli.js', '#!/usr/bin/env node\nconsole.log("claude-code");\n', 0o755],
	]);
	addPkg('opencode-ai', '0.4.2', {
		description: 'OpenCode AI CLI',
		license: 'MIT',
		bin: { opencode: 'bin/opencode.js' },
	}, [
		['package/bin/opencode.js', '#!/usr/bin/env node\nconsole.log("opencode");\n', 0o755],
	]);

	let tarballFetches = 0;
	const fetcher = {
		get tarballFetches() { return tarballFetches; },
		async fetchText(url) {
			if (url.endsWith('/-/ping')) {
				return { status: 200, body: '{}' };
			}
			if (url.includes('/-/v1/search?')) {
				return {
					status: 200,
					body: JSON.stringify({
						objects: [
							{ package: { name: 'opencode-ai', version: '0.4.2', description: 'OpenCode AI CLI', publisher: { username: 'sst' } } },
						],
					}),
				};
			}
			const suffix = url.replace('https://registry.npmjs.org/', '');
			const decoded = suffix.startsWith('@') ? '@' + decodeURIComponent(suffix.slice(1)) : decodeURIComponent(suffix);
			const doc = packuments.get(decoded);
			if (!doc) return { status: 404, body: '{"error":"Not found"}' };
			return { status: 200, body: JSON.stringify(doc) };
		},
		async fetchBytes(url) {
			tarballFetches++;
			const bytes = tarballs.get(url);
			if (!bytes) throw Error('404 tarball: ' + url);
			return bytes;
		},
	};
	return { fetcher, packuments, tarballs, addPkg };
}

async function execHandler(fn, args, cwd = '/home/user/workspace', env = { HOME: '/home/user', PATH: '/usr/bin:/bin' }) {
	let stdout = '';
	let stderr = '';
	const controller = new AbortController();
	const ctx = {
		args,
		cwd,
		env,
		stdin: new ReadableStream({ start(c) { c.close(); } }),
		stdout: async (chunk) => { stdout += decoder.decode(chunk); },
		stderr: async (chunk) => { stderr += decoder.decode(chunk); },
	};
	const status = await fn(args, ctx, () => {}, controller.signal);
	return { status, stdout, stderr };
}

test('parsePackageSpec and encodeRegistryPackage handle scoped and unscoped packages', () => {
	assert.deepEqual(parsePackageSpec('@anthropic-ai/claude-code'), {
		name: '@anthropic-ai/claude-code',
		version: 'latest',
		hasExplicitVersion: false,
	});
	assert.deepEqual(parsePackageSpec('@anthropic-ai/claude-code@1.0.5'), {
		name: '@anthropic-ai/claude-code',
		version: '1.0.5',
		hasExplicitVersion: true,
	});
	assert.deepEqual(parsePackageSpec('opencode-ai@^0.4.0'), {
		name: 'opencode-ai',
		version: '^0.4.0',
		hasExplicitVersion: true,
	});
	assert.equal(encodeRegistryPackage('@anthropic-ai/claude-code'), '@anthropic-ai%2Fclaude-code');
	assert.equal(encodeRegistryPackage('opencode-ai'), 'opencode-ai');
});

test('satisfiesRange and resolveVersion match semver ranges and dist-tags', () => {
	assert.equal(satisfiesRange('1.2.3', '^1.0.0'), true);
	assert.equal(satisfiesRange('2.0.0', '^1.0.0'), false);
	assert.equal(satisfiesRange('1.2.9', '~1.2.3'), true);
	assert.equal(satisfiesRange('1.3.0', '~1.2.3'), false);
	assert.equal(satisfiesRange('1.5.0', '>=1.0.0 <2.0.0'), true);
	assert.equal(satisfiesRange('2.1.0', '^1.0.0 || ^2.0.0'), true);

	const packument = {
		name: 'demo',
		'dist-tags': { latest: '2.0.0', next: '3.0.0-alpha.1' },
		versions: { '1.0.0': {}, '1.4.2': {}, '2.0.0': {}, '3.0.0-alpha.1': {} },
	};
	assert.equal(resolveVersion(packument, 'latest'), '2.0.0');
	assert.equal(resolveVersion(packument, 'next'), '3.0.0-alpha.1');
	assert.equal(resolveVersion(packument, '^1.0.0'), '1.4.2');
});

test('extractTarball decompresses gzip tar archives and strips top directory', async () => {
	const { fs, vfs, modes } = makeMemFs();
	const tgz = makeTarball([
		['package/package.json', '{"name":"x","version":"1.0.0"}'],
		['package/bin/run.js', '#!/usr/bin/env node\nconsole.log(1);\n', 0o755],
	]);
	const count = await extractTarball(tgz, '/tmp/out', fs, vfs);
	assert.equal(count, 2);
	assert.equal(await fs.readFile('/tmp/out/package.json'), '{"name":"x","version":"1.0.0"}');
	assert.equal(modes.get('/tmp/out/bin/run.js'), 0o755);
});

test('npm subcommands: help, version, init, install, ls, run, info, search, config, cache, ping, uninstall', async () => {
	const { fs, vfs } = makeMemFs();
	await fs.mkdir('/home/user/workspace');
	const manager = makeMockManager();
	const { fetcher } = makeFixtureRegistry();
	const { runNpm } = createNpmHandlers({ manager, fs, vfs, fetcher });

	// bare npm & --version
	let r = await execHandler(runNpm, []);
	assert.equal(r.status, 0);
	assert.match(r.stdout, /npm <command>/);

	r = await execHandler(runNpm, ['--version']);
	assert.equal(r.status, 0);
	assert.equal(r.stdout.trim(), NPM_CLI_VERSION);

	// npm init
	r = await execHandler(runNpm, ['init', '-y']);
	assert.equal(r.status, 0);
	const pkgAfterInit = JSON.parse(await fs.readFile('/home/user/workspace/package.json'));
	assert.equal(pkgAfterInit.name, 'workspace');

	// npm install demo-pkg (installs transitive tiny-dep + bin shim + updates package.json)
	r = await execHandler(runNpm, ['install', 'demo-pkg']);
	assert.equal(r.status, 0);
	assert.equal(await fs.exists('/home/user/workspace/node_modules/demo-pkg/package.json'), true);
	assert.equal(await fs.exists('/home/user/workspace/node_modules/tiny-dep/package.json'), true);
	assert.equal(await fs.exists('/home/user/workspace/node_modules/.bin/demo-cli'), true);

	// npm ls
	r = await execHandler(runNpm, ['ls']);
	assert.equal(r.status, 0);
	assert.match(r.stdout, /demo-pkg@2\.0\.0/);
	assert.match(r.stdout, /tiny-dep@1\.2\.3/);

	// npm run (bare lists scripts, then runs test)
	r = await execHandler(runNpm, ['run']);
	assert.equal(r.status, 0);
	assert.match(r.stdout, /test/);

	r = await execHandler(runNpm, ['test']);
	assert.equal(r.status, 0);
	assert.match(r.stdout, /SPAWN:\/bin\/dsh:/);

	// npm info & search & ping
	r = await execHandler(runNpm, ['info', 'demo-pkg', 'version']);
	assert.equal(r.status, 0);
	assert.equal(r.stdout.trim(), '2.0.0');

	r = await execHandler(runNpm, ['search', 'opencode']);
	assert.equal(r.status, 0);
	assert.match(r.stdout, /opencode-ai/);

	r = await execHandler(runNpm, ['ping']);
	assert.equal(r.status, 0);
	assert.match(r.stdout, /PONG/);

	// npm config set / get / delete
	r = await execHandler(runNpm, ['config', 'set', 'loglevel', 'warn']);
	assert.equal(r.status, 0);
	r = await execHandler(runNpm, ['config', 'get', 'loglevel']);
	assert.equal(r.stdout.trim(), 'warn');
	r = await execHandler(runNpm, ['config', 'delete', 'loglevel']);
	assert.equal(r.status, 0);

	// npm root / prefix / bin
	r = await execHandler(runNpm, ['root']);
	assert.equal(r.stdout.trim(), '/home/user/workspace/node_modules');
	r = await execHandler(runNpm, ['prefix', '-g']);
	assert.equal(r.stdout.trim(), '/home/user/.npm-global');
	r = await execHandler(runNpm, ['bin']);
	assert.equal(r.stdout.trim(), '/home/user/workspace/node_modules/.bin');

	// npm uninstall demo-pkg
	r = await execHandler(runNpm, ['uninstall', 'demo-pkg']);
	assert.equal(r.status, 0);
	assert.equal(await fs.exists('/home/user/workspace/node_modules/demo-pkg'), false);
	assert.equal(await fs.exists('/home/user/workspace/node_modules/.bin/demo-cli'), false);
	const pkgAfterRm = JSON.parse(await fs.readFile('/home/user/workspace/package.json'));
	assert.equal(pkgAfterRm.dependencies['demo-pkg'], undefined);
});

test('npx installs scoped @anthropic-ai/claude-code and opencode-ai, caches them, and runs bin via /bin/node', async () => {
	const { fs, vfs } = makeMemFs();
	await fs.mkdir('/home/user/workspace');
	const manager = makeMockManager();
	const { fetcher } = makeFixtureRegistry();
	const { runNpx } = createNpmHandlers({ manager, fs, vfs, fetcher });

	const r1 = await execHandler(runNpx, ['@anthropic-ai/claude-code', '--help']);
	assert.equal(r1.status, 0);
	assert.match(r1.stderr, /installing @anthropic-ai\/claude-code@latest/);
	assert.match(r1.stdout, /SPAWN:\/bin\/node:\/home\/user\/\.npm\/_npx\/.*\/node_modules\/@anthropic-ai\/claude-code\/cli\.js --help/);
	const fetchesAfterFirst = fetcher.tarballFetches;
	assert.equal(fetchesAfterFirst, 1);

	// Second invocation uses ~/.npm/_npx cache without re-fetching tarball.
	const r2 = await execHandler(runNpx, ['@anthropic-ai/claude-code', '-v']);
	assert.equal(r2.status, 0);
	assert.equal(fetcher.tarballFetches, 1);

	const r3 = await execHandler(runNpx, ['opencode-ai', '--version']);
	assert.equal(r3.status, 0);
	assert.match(r3.stdout, /SPAWN:\/bin\/node:.*\/node_modules\/opencode-ai\/bin\/opencode\.js --version/);
});

test('registerNpmCommands exposes /bin/npm, /bin/npx, /bin/claude, and /bin/opencode', async () => {
	const { fs, vfs } = makeMemFs();
	await fs.mkdir('/home/user/workspace');
	const manager = makeMockManager();
	const { fetcher } = makeFixtureRegistry();
	manager.dpmFetch = fetcher.fetchText;
	manager.dpmFetchBytes = fetcher.fetchBytes;

	registerNpmCommands(manager, fs, vfs);
	for (const cmd of ['/bin/npm', '/bin/npx', '/bin/claude', '/bin/opencode']) {
		assert.equal(manager.streaming.has(cmd), true, `missing streaming binary ${cmd}`);
		assert.equal(manager.host.has(cmd), true, `missing host binary ${cmd}`);
	}
	assert.equal(manager.aliases.get('claude'), '/bin/claude');
	assert.equal(manager.aliases.get('opencode'), '/bin/opencode');

	const claudeRes = await manager.host.get('/bin/claude')({
		args: ['--version'],
		cwd: '/home/user/workspace',
		env: { HOME: '/home/user' },
	});
	assert.equal(claudeRes.status, 0);
	assert.match(claudeRes.stdout, /@anthropic-ai\/claude-code\/cli\.js --version/);

	const opencodeRes = await manager.host.get('/bin/opencode')({
		args: ['--help'],
		cwd: '/home/user/workspace',
		env: { HOME: '/home/user' },
	});
	assert.equal(opencodeRes.status, 0);
	assert.match(opencodeRes.stdout, /opencode-ai\/bin\/opencode\.js --help/);
});

test('resolveVersion falls back from native-only .exe latest release to newest pure-JS release', () => {
	const packument = {
		name: '@anthropic-ai/claude-code',
		'dist-tags': { latest: '2.1.353' },
		versions: {
			'2.1.353': { name: '@anthropic-ai/claude-code', version: '2.1.353', bin: { claude: 'bin/claude.exe' } },
			'2.1.112': { name: '@anthropic-ai/claude-code', version: '2.1.112', bin: { claude: 'cli.js' } },
			'2.1.111': { name: '@anthropic-ai/claude-code', version: '2.1.111', bin: { claude: 'cli.js' } },
			'2.2.0-beta.1': { name: '@anthropic-ai/claude-code', version: '2.2.0-beta.1', bin: { claude: 'cli.js' } },
		},
	};
	assert.equal(resolveVersion(packument, 'latest'), '2.1.112');
	assert.equal(resolveVersion(packument, '2.1.353'), '2.1.353');
});

test('runNpx replaces stale cached .exe package with pure-JS fallback version', async () => {
	const { fs, vfs } = makeMemFs();
	const manager = makeMockManager();
	const { fetcher, addPkg } = makeFixtureRegistry();
	addPkg('@anthropic-ai/claude-code', '2.1.112', {
		bin: { claude: 'cli.js' },
	}, [
		['package/cli.js', '#!/usr/bin/env node\nconsole.log("claude-js");\n', 0o755],
	]);
	addPkg('@anthropic-ai/claude-code', '2.1.353', {
		bin: { claude: 'bin/claude.exe' },
	}, [
		['package/bin/claude.exe', 'echo "Error: claude native binary not installed." >&2\n', 0o755],
	]);
	const staleDir = '/home/user/.npm/_npx/@anthropic-ai__claude-code@latest/node_modules/@anthropic-ai/claude-code';
	await fs.mkdir(`${staleDir}/bin`, { recursive: true });
	await fs.writeFile(
		`${staleDir}/package.json`,
		JSON.stringify({ name: '@anthropic-ai/claude-code', version: '2.1.353', bin: { claude: 'bin/claude.exe' } })
	);
	await fs.writeFile(`${staleDir}/bin/claude.exe`, 'echo "Error: claude native binary not installed." >&2\n');

	const { runNpx } = createNpmHandlers({ manager, fs, vfs, fetcher: { fetchText: fetcher.fetchText, fetchBytes: fetcher.fetchBytes } });
	const res = await execHandler(runNpx, ['@anthropic-ai/claude-code', '--version']);
	assert.equal(res.status, 0);
	assert.equal(fetcher.tarballFetches, 1);
	assert.match(res.stdout, /SPAWN:\/bin\/node:.*\/@anthropic-ai\/claude-code\/cli\.js --version/);
});

test('runNpx routes shebang-less .exe shell stub to /bin/sh and rejects native binary', async () => {
	const { fs, vfs } = makeMemFs();
	const manager = makeMockManager();
	const { fetcher, addPkg } = makeFixtureRegistry();
	addPkg('stub-cli', '1.0.0', {
		bin: { 'stub-cli': 'bin/stub.exe' },
	}, [
		['package/bin/stub.exe', 'echo "Error: stub not installed." >&2\n', 0o755],
	]);
	addPkg('bin-cli', '1.0.0', {
		bin: { 'bin-cli': 'bin/tool.exe' },
	}, [
		['package/bin/tool.exe', '\x7fELF\x02\x01\x01\x00', 0o755],
	]);

	const { runNpx } = createNpmHandlers({ manager, fs, vfs, fetcher: { fetchText: fetcher.fetchText, fetchBytes: fetcher.fetchBytes } });
	const stubRes = await execHandler(runNpx, ['stub-cli@1.0.0', '--help']);
	assert.equal(stubRes.status, 0);
	assert.match(stubRes.stdout, /SPAWN:\/bin\/sh:.*\/stub-cli\/bin\/stub\.exe --help/);

	const binRes = await execHandler(runNpx, ['bin-cli@1.0.0', '--help']);
	assert.equal(binRes.status, 1);
	assert.match(binRes.stderr, /native binary cannot run inside browser Node\.js runtime/);
});

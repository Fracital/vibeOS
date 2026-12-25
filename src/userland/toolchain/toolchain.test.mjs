import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
	CMakeBridge,
	MakefileError,
	ToolchainBinaryError,
	ToolchainDriver,
	ToolchainExecError,
	buildBuildArgs,
	buildConfigureArgs,
	createRemoteToolchainBackend,
	createWasiToolchainBackend,
	formatCMakeCacheValue,
	parseMakefile,
	planBuild,
	runMakefile,
	tokenizeCommand,
} from './index.ts';

function createRecordingBackend(binaries = {}, handler = null) {
	const calls = [];
	const backend = {
		kind: 'wasi',
		name: 'recording-test',
		resolveBinary(tool, searchPaths = []) {
			if (Object.prototype.hasOwnProperty.call(binaries, tool)) {
				return binaries[tool];
			}
			for (const dir of searchPaths) {
				const cleanDir = dir.endsWith('/') ? dir.slice(0, -1) : dir;
				const full = `${cleanDir}/${tool}`;
				if (Object.prototype.hasOwnProperty.call(binaries, full)) {
					return binaries[full];
				}
			}
			return null;
		},
		async execute(invocation) {
			calls.push(invocation);
			if (handler) return handler(invocation);
			return {
				exitCode: 0,
				stdout: '',
				stderr: '',
				tool: invocation.tool,
				resolvedPath: invocation.resolvedPath,
				backend: 'wasi',
				durationMs: 1,
			};
		},
	};
	return { backend, calls };
}

test('missing binary raises structured ToolchainBinaryError', async () => {
	const { backend } = createRecordingBackend({});
	const driver = new ToolchainDriver({
		backend,
		searchPaths: ['/vibedos-wasm/toolchain', '/usr/bin'],
	});

	await assert.rejects(
		() => driver.run('clang', ['-c', 'main.c', '-o', 'main.o']),
		(err) => {
			assert.ok(err instanceof ToolchainBinaryError);
			assert.equal(err.code, 'TOOLCHAIN_BINARY_MISSING');
			assert.equal(err.tool, 'clang');
			assert.equal(err.backend, 'wasi');
			assert.ok(err.searchedPaths.includes('/vibedos-wasm/toolchain/clang.wasm'));
			assert.ok(err.searchedPaths.includes('/usr/bin/clang-19'));
			const json = err.toJSON();
			assert.equal(json.code, 'TOOLCHAIN_BINARY_MISSING');
			assert.equal(json.tool, 'clang');
			assert.equal(json.backend, 'wasi');
			assert.match(json.message, /Missing toolchain binary "clang"/);
			return true;
		}
	);
});

test('probe reports exact staged vs missing binaries', async () => {
	const { backend } = createRecordingBackend({
		'/usr/bin/gcc': '/usr/bin/gcc',
		'/usr/bin/make': '/usr/bin/make',
	});
	const driver = new ToolchainDriver({
		backend,
		searchPaths: ['/vibedos-wasm/toolchain', '/usr/bin'],
	});

	const report = await driver.probe(['clang', 'gcc', 'make', 'cmake']);
	assert.equal(report.clang.found, false);
	assert.equal(report.clang.resolvedPath, null);
	assert.equal(report.gcc.found, true);
	assert.equal(report.gcc.resolvedPath, '/usr/bin/gcc');
	assert.equal(report.make.found, true);
	assert.equal(report.make.resolvedPath, '/usr/bin/make');
	assert.equal(report.cmake.found, false);
});

test('compile, link, and archive emit exact args and honor toolOverrides', async () => {
	const { backend, calls } = createRecordingBackend({
		'/custom/clang.wasm': '/custom/clang.wasm',
		'/vibedos-wasm/toolchain/lld.wasm': '/vibedos-wasm/toolchain/lld.wasm',
		'/usr/bin/ar': '/usr/bin/ar',
	});
	const driver = new ToolchainDriver({
		backend,
		searchPaths: ['/vibedos-wasm/toolchain', '/usr/bin'],
		defaultCwd: '/work',
		defaultEnv: { SYSROOT: '/sysroot' },
		toolOverrides: { clang: '/custom/clang.wasm' },
	});

	await driver.compile({
		sources: ['src/main.c'],
		output: 'build/main.o',
		target: 'wasm32-wasi',
		std: 'c11',
		optimize: '2',
		wall: true,
		includeDirs: ['include'],
		defines: { DEBUG: true, LEVEL: '3' },
		cOnly: true,
		env: { EXTRA: '1' },
	});
	assert.equal(calls[0].resolvedPath, '/custom/clang.wasm');
	assert.equal(calls[0].cwd, '/work');
	assert.deepEqual(calls[0].env, { SYSROOT: '/sysroot', EXTRA: '1' });
	assert.deepEqual(calls[0].args, [
		'--target=wasm32-wasi',
		'-std=c11',
		'-O2',
		'-Wall',
		'-I',
		'include',
		'-DDEBUG',
		'-DLEVEL=3',
		'-c',
		'src/main.c',
		'-o',
		'build/main.o',
	]);

	await driver.link({
		objects: ['build/main.o', 'build/util.o'],
		output: 'build/app.wasm',
		libraryDirs: ['lib'],
		libraries: ['c'],
		flags: ['--no-entry'],
	});
	assert.equal(calls[1].resolvedPath, '/vibedos-wasm/toolchain/lld.wasm');
	assert.deepEqual(calls[1].args, [
		'--no-entry',
		'-L',
		'lib',
		'build/main.o',
		'build/util.o',
		'-lc',
		'-o',
		'build/app.wasm',
	]);

	await driver.archive({
		output: 'build/libutil.a',
		objects: ['build/util.o'],
	});
	assert.equal(calls[2].resolvedPath, '/usr/bin/ar');
	assert.deepEqual(calls[2].args, ['rcs', 'build/libutil.a', 'build/util.o']);
});

test('non-zero exit throws ToolchainExecError unless allowNonZero is true', async () => {
	const { backend } = createRecordingBackend(
		{ '/usr/bin/clang-19': '/usr/bin/clang-19' },
		async (inv) => ({
			exitCode: 1,
			stdout: '',
			stderr: 'fatal error: missing.h not found',
			tool: inv.tool,
			resolvedPath: inv.resolvedPath,
			backend: 'wasi',
			durationMs: 2,
		})
	);
	const driver = new ToolchainDriver({ backend, searchPaths: ['/usr/bin'] });

	await assert.rejects(
		() => driver.run('clang', ['bad.c']),
		(err) => {
			assert.ok(err instanceof ToolchainExecError);
			assert.equal(err.exitCode, 1);
			assert.match(err.stderr, /missing\.h/);
			return true;
		}
	);

	const res = await driver.run('clang', ['bad.c'], { allowNonZero: true });
	assert.equal(res.exitCode, 1);
});

test('WASI and remote backend adapters resolve and reject cleanly', async () => {
	const wasiBackend = createWasiToolchainBackend({
		hasBinary: (p) => p === '/wasi/clang.wasm',
		runWasi: async (inv) => ({
			exitCode: 0,
			stdout: `ran ${inv.resolvedPath} ${inv.args.join(' ')}`,
			stderr: '',
		}),
	});
	const wasiDriver = new ToolchainDriver({
		backend: wasiBackend,
		searchPaths: ['/wasi'],
	});
	const ok = await wasiDriver.run('clang', ['--version']);
	assert.equal(ok.backend, 'wasi');
	assert.equal(ok.stdout, 'ran /wasi/clang.wasm --version');
	await assert.rejects(
		() => wasiDriver.run('lld', ['--version']),
		ToolchainBinaryError
	);

	const remoteBackend = createRemoteToolchainBackend({
		kind: 'wisp-worker',
		probe: (tool) => (tool === 'cmake' ? '/usr/bin/cmake' : null),
		exec: async (inv) => ({
			exitCode: 0,
			stdout: `remote:${inv.resolvedPath}`,
			stderr: '',
			tool: inv.tool,
			resolvedPath: inv.resolvedPath,
		}),
	});
	const remoteDriver = new ToolchainDriver({
		backend: remoteBackend,
		searchPaths: ['/usr/bin'],
	});
	const remoteRes = await remoteDriver.run('cmake', ['--version']);
	assert.equal(remoteRes.backend, 'wisp-worker');
	assert.equal(remoteRes.stdout, 'remote:/usr/bin/cmake');
});

test('Makefile parser handles continuations, comments, variable flavors, and auto vars', () => {
	const source = `
# Project Makefile
CC := clang
CFLAGS = -O2
CFLAGS += -Wall # inline comment
OPT ?= -std=c11
SRCS = main.c \\
	util.c
OBJS = main.o util.o

.PHONY: all clean

all: app

app: $(OBJS)
\t@$(CC) $(CFLAGS) $(OPT) -o $@ $^

%.o: %.c
\t$(CC) $(CFLAGS) -c $< -o $@ # stem=$*

clean: ; -rm -f $(OBJS) app
`;
	const parsed = parseMakefile(source);
	assert.equal(parsed.defaultGoal, 'all');
	assert.equal(parsed.phony.has('all'), true);
	assert.equal(parsed.phony.has('clean'), true);

	const plan = planBuild(parsed, ['app']);
	assert.deepEqual(
		plan.steps.map((s) => s.target),
		['main.o', 'util.o', 'app']
	);
	assert.equal(plan.steps[0].recipes[0], 'clang -O2 -Wall -c main.c -o main.o # stem=main');
	assert.equal(plan.steps[1].recipes[0], 'clang -O2 -Wall -c util.c -o util.o # stem=util');
	assert.equal(plan.steps[2].recipes[0], '@clang -O2 -Wall -std=c11 -o app main.o util.o');
});

test('Makefile incremental planning skips up-to-date targets and detects cycles', () => {
	const mk = parseMakefile(`
app: main.o util.o
\tclang -o $@ $^
main.o: main.c
\tclang -c $< -o $@
util.o: util.c
\tclang -c $< -o $@
`);
	const plan = planBuild(mk, ['app'], {
		existingFiles: {
			'main.c': 10,
			'main.o': 20,
			'util.c': 30,
			'util.o': 25,
			app: 28,
		},
	});
	const byTarget = Object.fromEntries(plan.steps.map((s) => [s.target, s]));
	assert.equal(byTarget['main.o'].skipped, true);
	assert.equal(byTarget['util.o'].skipped, false);
	assert.equal(byTarget.app.skipped, false);

	const cyclic = parseMakefile(`
a: b
\ttrue
b: a
\ttrue
`);
	assert.throws(
		() => planBuild(cyclic, ['a']),
		(err) => err instanceof MakefileError && err.code === 'MAKEFILE_CYCLE'
	);

	assert.throws(
		() => parseMakefile(`A = $(B)\nB = $(A)\nX := $(A)\n`),
		(err) => err instanceof MakefileError && err.code === 'MAKEFILE_VAR_CYCLE'
	);

	assert.throws(
		() => planBuild(mk, ['nonexistent']),
		(err) => err instanceof MakefileError && err.code === 'MAKEFILE_MISSING_RULE'
	);
});

test('runMakefile dispatches expanded recipes to driver and honors @ and - prefixes', async () => {
	const { backend, calls } = createRecordingBackend(
		{ '/usr/bin/clang': '/usr/bin/clang', '/usr/bin/rm': '/usr/bin/rm' },
		async (inv) => ({
			exitCode: inv.tool === 'rm' ? 1 : 0,
			stdout: '',
			stderr: '',
			tool: inv.tool,
			resolvedPath: inv.resolvedPath,
			backend: 'wasi',
			durationMs: 1,
		})
	);
	const driver = new ToolchainDriver({ backend, searchPaths: ['/usr/bin'] });
	const announced = [];
	const result = await runMakefile(
		`
.PHONY: clean
app: main.o
\t@clang -o $@ $^
main.o: main.c
\tclang -c $< -o $@
clean:
\t-rm -f main.o app
`,
		driver,
		{
			goals: ['app', 'clean'],
			onCommand: (target, line) => announced.push(`${target}:${line}`),
		}
	);
	assert.equal(calls.length, 3);
	assert.deepEqual(calls[0].args, ['-c', 'main.c', '-o', 'main.o']);
	assert.deepEqual(calls[1].args, ['-o', 'app', 'main.o']);
	assert.deepEqual(calls[2].args, ['-f', 'main.o', 'app']);
	assert.equal(result.executed[1].silent, true);
	assert.equal(result.executed[2].ignoredError, true);
	assert.deepEqual(announced, [
		'main.o:clang -c main.c -o main.o',
		'clean:rm -f main.o app',
	]);

	// Missing binary must propagate ToolchainBinaryError
	const emptyDriver = new ToolchainDriver({
		backend: createRecordingBackend({}).backend,
		searchPaths: ['/usr/bin'],
	});
	await assert.rejects(
		() => runMakefile('all:\n\tclang -v\n', emptyDriver),
		ToolchainBinaryError
	);
});

test('tokenizeCommand handles quotes and escapes', () => {
	assert.deepEqual(
		tokenizeCommand(`clang -DMSG="hello world" -I'dir with space' a\\ b.c`),
		['clang', '-DMSG=hello world', '-Idir with space', 'a b.c']
	);
});

test('CMakeBridge generates configure/build args and invokes driver', async () => {
	assert.equal(formatCMakeCacheValue(true), 'ON');
	assert.equal(formatCMakeCacheValue(false), 'OFF');
	assert.equal(formatCMakeCacheValue(42), '42');

	assert.deepEqual(
		buildConfigureArgs({
			sourceDir: '/src',
			buildDir: '/build',
			generator: 'Ninja',
			buildType: 'Release',
			toolchainFile: '/tc/wasi.cmake',
			installPrefix: '/out',
			cacheEntries: { ENABLE_TESTS: false, BUILD_SHARED_LIBS: true },
			extraArgs: ['--fresh'],
		}),
		[
			'-S',
			'/src',
			'-B',
			'/build',
			'-G',
			'Ninja',
			'-DCMAKE_BUILD_TYPE=Release',
			'-DCMAKE_TOOLCHAIN_FILE=/tc/wasi.cmake',
			'-DCMAKE_INSTALL_PREFIX=/out',
			'-DENABLE_TESTS=OFF',
			'-DBUILD_SHARED_LIBS=ON',
			'--fresh',
		]
	);

	assert.deepEqual(
		buildBuildArgs({
			buildDir: '/build',
			targets: ['app', 'tests'],
			config: 'Release',
			parallel: 4,
			cleanFirst: true,
			verbose: true,
			nativeArgs: ['-k', '0'],
		}),
		[
			'--build',
			'/build',
			'--target',
			'app',
			'--target',
			'tests',
			'--config',
			'Release',
			'--parallel',
			'4',
			'--clean-first',
			'--verbose',
			'--',
			'-k',
			'0',
		]
	);

	const { backend, calls } = createRecordingBackend({
		'/usr/bin/cmake': '/usr/bin/cmake',
	});
	const driver = new ToolchainDriver({ backend, searchPaths: ['/usr/bin'] });
	const bridge = new CMakeBridge(driver);
	await bridge.configureAndBuild(
		{
			sourceDir: '/src',
			buildDir: '/build',
			generator: 'Ninja',
			cwd: '/src',
		},
		{ targets: ['all'], parallel: true }
	);
	assert.equal(calls.length, 2);
	assert.equal(calls[0].tool, 'cmake');
	assert.deepEqual(calls[0].args, ['-S', '/src', '-B', '/build', '-G', 'Ninja']);
	assert.deepEqual(calls[1].args, ['--build', '/build', '--target', 'all', '--parallel']);

	const missingDriver = new ToolchainDriver({
		backend: createRecordingBackend({}).backend,
		searchPaths: ['/usr/bin'],
	});
	await assert.rejects(
		() => new CMakeBridge(missingDriver).configure({ sourceDir: '/s', buildDir: '/b' }),
		ToolchainBinaryError
	);
});

test('real host gcc backend compiles a minimal C file via runMakefile', async (t) => {
	if (!fs.existsSync('/usr/bin/gcc')) {
		t.skip('/usr/bin/gcc not present');
		return;
	}
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibeos-tc-'));
	try {
		fs.writeFileSync(
			path.join(tmpDir, 'main.c'),
			'int add(int a, int b) { return a + b; }\n'
		);
		const nativeBackend = {
			kind: 'native',
			name: 'host-gcc',
			resolveBinary(tool, searchPaths = []) {
				if (tool.includes('/') && fs.existsSync(tool)) return tool;
				for (const dir of searchPaths) {
					const full = path.join(dir, tool);
					if (fs.existsSync(full)) return full;
				}
				return null;
			},
			async execute(inv) {
				const start = Date.now();
				const r = spawnSync(inv.resolvedPath, inv.args, {
					cwd: inv.cwd,
					env: { ...process.env, ...(inv.env ?? {}) },
					encoding: 'utf8',
				});
				return {
					exitCode: r.status ?? 1,
					stdout: r.stdout ?? '',
					stderr: r.stderr ?? '',
					tool: inv.tool,
					resolvedPath: inv.resolvedPath,
					backend: 'native',
					durationMs: Date.now() - start,
				};
			},
		};
		const driver = new ToolchainDriver({
			backend: nativeBackend,
			searchPaths: ['/usr/bin'],
			defaultCwd: tmpDir,
		});
		const res = await runMakefile(
			`
main.o: main.c
\tgcc -O2 -Wall -c $< -o $@
`,
			driver
		);
		assert.equal(res.executed.length, 1);
		assert.equal(res.executed[0].result.exitCode, 0);
		assert.equal(fs.existsSync(path.join(tmpDir, 'main.o')), true);
		assert.ok(fs.statSync(path.join(tmpDir, 'main.o')).size > 0);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

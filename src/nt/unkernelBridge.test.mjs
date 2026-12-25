import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	UnkernelBridge,
	UnkernelArtifactMissingError,
	UNKERNEL_DEFAULT_VERSION,
	UNKERNEL_DEFAULT_WASM_URL,
	UNKERNEL_DEFAULT_SDK_URL,
} = await import('./unkernelBridge.ts');
const { NtKernel, probeUnkernelRuntime } = await import('./ntoskrnl.ts');
const vibeosPkg = await import('../../packages/vibeos/index.js');

function createMinimalMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user', '/etc']);
	return {
		async readFile(p) {
			return new TextDecoder().decode(files.get(p) ?? new Uint8Array(0));
		},
		async writeFile(p, data) {
			files.set(p, new TextEncoder().encode(data));
		},
		async readFileBytes(p) {
			return files.get(p) ?? new Uint8Array(0);
		},
		async writeFileBytes(p, data) {
			files.set(p, data);
		},
		async readdir(p) {
			const prefix = p === '/' ? '/' : `${p}/`;
			const out = new Set();
			for (const k of [...dirs, ...files.keys()]) {
				if (k.startsWith(prefix) && k !== p) {
					out.add(k.slice(prefix.length).split('/')[0]);
				}
			}
			return [...out];
		},
		async mkdir(p) {
			dirs.add(p);
		},
		async rm(p) {
			files.delete(p);
			dirs.delete(p);
		},
		async exists(p) {
			return files.has(p) || dirs.has(p);
		},
		async stat(p) {
			const isDir = dirs.has(p);
			const buf = files.get(p);
			return { isFile: !isDir, isDirectory: isDir, size: buf ? buf.length : 0, mtimeMs: 0 };
		},
		async rename(from, to) {
			if (files.has(from)) {
				files.set(to, files.get(from));
				files.delete(from);
			}
		},
	};
}

function makeFakeResponse(ok, status, statusText = '', body = new ArrayBuffer(0)) {
	return {
		ok,
		status,
		statusText,
		async arrayBuffer() {
			return body;
		},
	};
}

test('UnkernelBridge starts unprobed with default artifact URLs', () => {
	const bridge = new UnkernelBridge();
	const status = bridge.getStatus();
	assert.equal(status.state, 'unprobed');
	assert.equal(status.version, UNKERNEL_DEFAULT_VERSION);
	assert.equal(status.wasmUrl, UNKERNEL_DEFAULT_WASM_URL);
	assert.equal(status.sdkUrl, UNKERNEL_DEFAULT_SDK_URL);
	assert.equal(status.mode, 'nt-compat-ts');
	assert.equal(bridge.isReady(), false);
	assert.equal(bridge.getHandle(), null);
});

test('probe() reports exact missing artifact paths when not staged', async () => {
	const bridge = new UnkernelBridge({
		fetchImpl: async () => makeFakeResponse(false, 404, 'Not Found'),
	});
	const status = await bridge.probe();
	assert.equal(status.state, 'missing-artifact');
	assert.equal(status.wasmPresent, false);
	assert.equal(status.sdkPresent, false);
	assert.deepEqual(status.missingArtifacts, [UNKERNEL_DEFAULT_WASM_URL, UNKERNEL_DEFAULT_SDK_URL]);
	assert.match(status.detail, /\/unkernel\/unkernel\.wasm/);
	assert.match(status.detail, /\/unkernel\/web\.mjs/);
	assert.equal(status.mode, 'nt-compat-ts');
});

test('probe() reports explicit missing status when fetch is unavailable', async () => {
	const bridge = new UnkernelBridge({ fetchImpl: null });
	const status = await bridge.probe();
	assert.equal(status.state, 'missing-artifact');
	assert.deepEqual(status.missingArtifacts, [UNKERNEL_DEFAULT_WASM_URL, UNKERNEL_DEFAULT_SDK_URL]);
	assert.match(status.detail, /no fetch implementation/);
});

test('load() throws UnkernelArtifactMissingError with exact path on missing WASM', async () => {
	const bridge = new UnkernelBridge({
		fetchImpl: async () => makeFakeResponse(false, 404, 'Not Found'),
	});
	await assert.rejects(
		() => bridge.load(),
		(err) => {
			assert.ok(err instanceof UnkernelArtifactMissingError);
			assert.equal(err.artifactPath, UNKERNEL_DEFAULT_WASM_URL);
			assert.equal(err.reason, 'fetch-failed');
			return true;
		},
	);
	assert.equal(bridge.getStatus().state, 'missing-artifact');
});

test('load() throws UnkernelArtifactMissingError on missing SDK import', async () => {
	const wasmBytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]).buffer;
	const bridge = new UnkernelBridge({
		fetchImpl: async () => makeFakeResponse(true, 200, 'OK', wasmBytes),
		importImpl: async () => {
			throw new Error('ERR_MODULE_NOT_FOUND');
		},
	});
	await assert.rejects(
		() => bridge.load(),
		(err) => {
			assert.ok(err instanceof UnkernelArtifactMissingError);
			assert.equal(err.artifactPath, UNKERNEL_DEFAULT_SDK_URL);
			assert.equal(err.reason, 'import-failed');
			return true;
		},
	);
	const status = bridge.getStatus();
	assert.equal(status.state, 'missing-artifact');
	assert.equal(status.wasmPresent, true);
	assert.equal(status.sdkPresent, false);
});

test('load() throws UnkernelArtifactMissingError when SDK lacks factory export', async () => {
	const wasmBytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]).buffer;
	const bridge = new UnkernelBridge({
		fetchImpl: async () => makeFakeResponse(true, 200, 'OK', wasmBytes),
		importImpl: async () => ({ version: '0.3.0-test' }),
	});
	await assert.rejects(
		() => bridge.load(),
		(err) => {
			assert.ok(err instanceof UnkernelArtifactMissingError);
			assert.equal(err.artifactPath, UNKERNEL_DEFAULT_SDK_URL);
			assert.equal(err.reason, 'invalid-sdk');
			return true;
		},
	);
	assert.equal(bridge.getStatus().state, 'error');
});

test('load() wires real SDK factory and syscall/memory/process hooks cleanly', async () => {
	const wasmBytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]).buffer;
	const mem = new Uint8Array(64);
	let disposed = false;
	let receivedInit = null;

	const bridge = new UnkernelBridge({
		fetchImpl: async () => makeFakeResponse(true, 200, 'OK', wasmBytes),
		importImpl: async () => ({
			version: '0.3.1-test',
			async createRuntime(opts) {
				receivedInit = opts;
				return {
					version: '0.3.1-test',
					syscall(nr, args) {
						return { status: 0, value: nr + args.length };
					},
					readMemory(offset, length) {
						return mem.slice(offset, offset + length);
					},
					writeMemory(offset, data) {
						mem.set(data, offset);
					},
					memoryInfo() {
						return { byteLength: mem.byteLength, pages: 1, buffer: mem.buffer };
					},
					listProcesses() {
						return [{ pid: 1, parentPid: 0, command: '/sbin/init' }];
					},
					async dispose() {
						disposed = true;
					},
				};
			},
		}),
	});

	// Hooks throw explicitly before load().
	await assert.rejects(() => bridge.invokeSyscall(1), UnkernelArtifactMissingError);
	assert.throws(() => bridge.readMemory(0, 4), UnkernelArtifactMissingError);
	assert.throws(() => bridge.writeMemory(0, new Uint8Array([1])), UnkernelArtifactMissingError);
	assert.throws(() => bridge.getMemoryInfo(), UnkernelArtifactMissingError);
	await assert.rejects(() => bridge.listProcesses(), UnkernelArtifactMissingError);

	await bridge.load();
	assert.equal(bridge.isReady(), true);
	assert.equal(receivedInit.wasmUrl, UNKERNEL_DEFAULT_WASM_URL);
	assert.equal(receivedInit.wasmBytes.byteLength, 8);
	assert.equal(bridge.getStatus().mode, 'unkernel-wasm');
	assert.equal(bridge.getStatus().state, 'ready');

	const sc = await bridge.invokeSyscall(10, [1, 2, 3]);
	assert.deepEqual(sc, { status: 0, value: 13 });

	bridge.writeMemory(4, new Uint8Array([9, 8, 7]));
	assert.deepEqual([...bridge.readMemory(4, 3)], [9, 8, 7]);
	assert.equal(bridge.getMemoryInfo().byteLength, 64);

	const procs = await bridge.listProcesses();
	assert.deepEqual(procs, [{ pid: 1, parentPid: 0, command: '/sbin/init' }]);

	await bridge.dispose();
	assert.equal(disposed, true);
	assert.equal(bridge.isReady(), false);
	assert.equal(bridge.getStatus().state, 'unprobed');
});

test('NtKernel exposes unkernel bridge status and preserves probeUnkernelRuntime', async () => {
	const kernel = new NtKernel(createMinimalMemoryFs());
	assert.equal(kernel.getUnkernelBridge(), null);
	assert.equal(kernel.getUnkernelStatus().state, 'unprobed');

	const missingBridge = new UnkernelBridge({
		fetchImpl: async () => makeFakeResponse(false, 404, 'Not Found'),
	});
	await missingBridge.probe();
	kernel.attachUnkernelBridge(missingBridge);
	assert.equal(kernel.getUnkernelStatus().state, 'missing-artifact');

	const sys = kernel.NtQuerySystemInformation();
	assert.equal(sys.info.unkernel.assetsPresentInRepo, false);
	assert.match(sys.info.unkernel.detail, /\/unkernel\/unkernel\.wasm/);

	const baseline = probeUnkernelRuntime();
	assert.equal(baseline.wasmUrl, UNKERNEL_DEFAULT_WASM_URL);
	assert.equal(baseline.sdkUrl, UNKERNEL_DEFAULT_SDK_URL);
});

test('packages/vibeos preserves existing exports and exposes harness surface descriptors', () => {
	assert.equal(vibeosPkg.VIBEOS_VERSION, '0.1.0');
	assert.equal(typeof vibeosPkg.VIBEOS_SITE_URL, 'string');
	assert.equal(typeof vibeosPkg.VIBEOS_STATES_MANIFEST_URL, 'string');
	assert.equal(typeof vibeosPkg.VIBEOS_WASM_MANIFEST_URL, 'string');

	const surfaces = vibeosPkg.getHarnessSurfaceDescriptor();
	assert.equal(surfaces.vibebox.mcp, 'vibebox mcp');
	assert.equal(surfaces.wasmHleEngine.exportName, 'WasmHleEngine');
	assert.equal(surfaces.unkernelBridge.exportName, 'UnkernelBridge');
	assert.equal(surfaces.ntKernel.exportName, 'NtKernel');
	assert.equal(surfaces.userlandToolchain.sourcePath, 'src/userland/toolchain');
	assert.equal(surfaces.userlandPkgmgr.sourcePath, 'src/userland/pkgmgr');
});

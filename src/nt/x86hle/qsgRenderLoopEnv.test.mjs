import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { NtKernel } = await import('../ntoskrnl.ts');
const { X86HleKernel } = await import('./runner.ts');
const {
	saveX86HleSnapshotBytes,
	decodeHleSnapshot,
	restoreX86HleSnapshot,
} = await import('./hleSnapshot.ts');
const {
	ROBLOX_STUDIO_QML_ENV_VAS,
	enableStudioRespectHostQsgRenderLoopFlags,
} = await import('./webgl2Bridge.ts');
const { shouldBlockGuestQsgRenderLoopDowngrade } = await import('../crt/crtRuntime.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/']);
	const ensureParents = (p) => {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	};
	return {
		async readFile(p) {
			const b = files.get(p);
			if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return dec.decode(b);
		},
		async readFileBytes(p) {
			const b = files.get(p);
			if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return new Uint8Array(b);
		},
		async writeFile(p, content) {
			ensureParents(p);
			files.set(p, enc.encode(content));
		},
		async writeFileBytes(p, data) {
			ensureParents(p);
			files.set(p, new Uint8Array(data));
		},
		async readdir(p) {
			if (!dirs.has(p)) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return [];
		},
		async mkdir(p, opts) {
			if (opts?.recursive) ensureParents(p);
			dirs.add(p);
		},
		async rm(p) {
			files.delete(p);
			dirs.delete(p);
		},
		async unlink(p) {
			files.delete(p);
		},
		async stat(p) {
			if (dirs.has(p)) return { size: 0, isDirectory: true, isFile: false, mtime: Date.now() };
			const b = files.get(p);
			if (b) return { size: b.byteLength, isDirectory: false, isFile: true, mtime: Date.now() };
			throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
		},
		async exists(p) {
			return files.has(p) || dirs.has(p);
		},
	};
}

async function callCrtGetenvS(kernel, varName) {
	const { cpu, mem, win32 } = kernel;
	const reqSizePtr = mem.heapAlloc(4, true);
	const namePtr = mem.allocStaticStringA(varName);
	const bufSize = 64;
	const bufPtr = mem.heapAlloc(bufSize, true);

	const call = async (args) => {
		const savedEsp = cpu.esp;
		const sp = (cpu.esp - (args.length + 1) * 4) >>> 0;
		cpu.esp = sp;
		mem.writeU32(sp, 0xdeadbeef);
		for (let i = 0; i < args.length; i++) {
			mem.writeU32((sp + 4 + i * 4) >>> 0, args[i] >>> 0);
		}
		const handled = await win32.crt.dispatch(cpu, 'api-ms-win-crt-environment-l1-1-0.dll', 'getenv_s');
		assert.equal(handled, true);
		const eax = cpu.eax >>> 0;
		cpu.esp = savedEsp;
		return eax;
	};

	const rc1 = await call([reqSizePtr, 0, 0, namePtr]);
	assert.equal(rc1, 0);
	const reqSize = mem.readU32(reqSizePtr);
	if (reqSize === 0) return null;

	const rc2 = await call([reqSizePtr, bufPtr, bufSize, namePtr]);
	assert.equal(rc2, 0);
	return mem.readCString(bufPtr);
}

test('QSG_RENDER_LOOP=threaded survives snapshot restore re-apply and reaches Qt getenv_s', async () => {
	const nt1 = new NtKernel(createMemoryFs());
	await nt1.init();
	const bakedKernel = new X86HleKernel({
		kernel: nt1,
		memoryMb: 16,
		env: {
			QT_OPENGL: 'angle',
			QSG_RENDER_LOOP: 'basic',
		},
	});
	const snapBytes = saveX86HleSnapshotBytes(bakedKernel);

	const nt2 = new NtKernel(createMemoryFs());
	await nt2.init();
	const runtimeEnv = {
		QSG_INFO: '1',
		QT_LOGGING_RULES: 'qt.scenegraph.*=true;qt.quick.*=true;qt.qpa.gl=true',
		QT_OPENGL: 'angle',
		QSG_RENDER_LOOP: 'threaded',
	};
	const restoredKernel = new X86HleKernel({
		kernel: nt2,
		memoryMb: 16,
		env: runtimeEnv,
	});
	assert.equal(restoredKernel.win32.env.get('QSG_RENDER_LOOP'), 'threaded');

	// Snapshot restore overwrites kernel.win32.env with the baked snapshot env.
	restoreX86HleSnapshot(restoredKernel, decodeHleSnapshot(snapBytes), {
		queueActivation: false,
		emitCallbacks: false,
	});
	assert.equal(restoredKernel.win32.env.get('QSG_RENDER_LOOP'), 'basic');

	// Re-apply runtimeEnv immediately after restoreX86HleSnapshot (entry.ts:1309-1311).
	for (const [k, v] of Object.entries(runtimeEnv)) {
		restoredKernel.win32.env.set(k.toUpperCase(), v);
	}
	assert.equal(restoredKernel.win32.env.get('QSG_RENDER_LOOP'), 'threaded');

	// Qt5Core.dll!qEnvironmentVariableIsSet and qgetenv read api-ms-win-crt-environment-l1-1-0.dll!getenv_s,
	// which is served by UnifiedWindowsCrt from the same live win32.env map.
	const qtSeen = await callCrtGetenvS(restoredKernel, 'QSG_RENDER_LOOP');
	assert.equal(qtSeen, 'threaded');

	// Verify msvcrt.dll!getenv also sees the live re-applied value.
	const { cpu, mem, win32 } = restoredKernel;
	const savedEsp = cpu.esp;
	const sp = (cpu.esp - 8) >>> 0;
	cpu.esp = sp;
	mem.writeU32(sp, 0xdeadbeef);
	mem.writeU32(sp + 4, mem.allocStaticStringA('QSG_RENDER_LOOP'));
	assert.equal(await win32.msvcrt.dispatch(cpu, 'getenv'), true);
	const getenvPtr = cpu.eax >>> 0;
	cpu.esp = savedEsp;
	assert.notEqual(getenvPtr, 0);
	assert.equal(mem.readCString(getenvPtr), 'threaded');
});

test('enableStudioRespectHostQsgRenderLoopFlags sets Studio FFlags that block qputenv("QSG_RENDER_LOOP", "basic")', async () => {
	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	const kernel = new X86HleKernel({
		kernel: nt,
		memoryMb: 128,
		maxMemoryMb: 256,
	});
	kernel.mem.writeU8(ROBLOX_STUDIO_QML_ENV_VAS.FFLAG_STUDIO_USE_FSTRING_FOR_QML_ENV_VARIABLE, 0);
	kernel.mem.writeU8(ROBLOX_STUDIO_QML_ENV_VAS.FFLAG_STUDIO_IGNORE_QSG_RENDER_LOOP, 0);

	enableStudioRespectHostQsgRenderLoopFlags(kernel.mem);

	assert.equal(
		kernel.mem.readU8(ROBLOX_STUDIO_QML_ENV_VAS.FFLAG_STUDIO_USE_FSTRING_FOR_QML_ENV_VARIABLE),
		1,
	);
	assert.equal(
		kernel.mem.readU8(ROBLOX_STUDIO_QML_ENV_VAS.FFLAG_STUDIO_IGNORE_QSG_RENDER_LOOP),
		1,
	);
});

async function callCrtPutenvS(kernel, fnName, varName, value) {
	const { cpu, mem, win32 } = kernel;
	const isWide = fnName === '_wputenv_s';
	const namePtr = isWide ? mem.allocStaticStringW(varName) : mem.allocStaticStringA(varName);
	const valPtr = isWide ? mem.allocStaticStringW(value) : mem.allocStaticStringA(value);
	const savedEsp = cpu.esp;
	const sp = (cpu.esp - 12) >>> 0;
	cpu.esp = sp;
	mem.writeU32(sp, 0xdeadbeef);
	mem.writeU32(sp + 4, namePtr);
	mem.writeU32(sp + 8, valPtr);
	const handled = await win32.crt.dispatch(cpu, 'api-ms-win-crt-environment-l1-1-0.dll', fnName);
	assert.equal(handled, true);
	const eax = cpu.eax >>> 0;
	cpu.esp = savedEsp;
	return eax;
}

test('_putenv_s and _wputenv_s ignore guest downgrade of QSG_RENDER_LOOP from threaded to basic', async () => {
	assert.equal(shouldBlockGuestQsgRenderLoopDowngrade('QSG_RENDER_LOOP', 'basic', 'threaded'), true);
	assert.equal(shouldBlockGuestQsgRenderLoopDowngrade('qsg_render_loop', 'BASIC', 'THREADED'), true);
	assert.equal(shouldBlockGuestQsgRenderLoopDowngrade('QSG_RENDER_LOOP', 'basic', undefined), false);
	assert.equal(shouldBlockGuestQsgRenderLoopDowngrade('QSG_RENDER_LOOP', 'basic', 'basic'), false);
	assert.equal(shouldBlockGuestQsgRenderLoopDowngrade('QSG_RENDER_LOOP', 'threaded', 'basic'), false);
	assert.equal(shouldBlockGuestQsgRenderLoopDowngrade('OTHER_VAR', 'basic', 'threaded'), false);

	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	const kernel = new X86HleKernel({
		kernel: nt,
		memoryMb: 16,
		env: {
			QT_OPENGL: 'angle',
			QSG_RENDER_LOOP: 'threaded',
			QML_FORCE_THREADED_RENDERER: '1',
		},
	});

	// Narrow _putenv_s (used by Qt5Core.dll!qputenv at 0x6701933d) must not downgrade threaded -> basic.
	assert.equal(await callCrtPutenvS(kernel, '_putenv_s', 'QSG_RENDER_LOOP', 'basic'), 0);
	assert.equal(kernel.win32.env.get('QSG_RENDER_LOOP'), 'threaded');
	assert.equal(await callCrtGetenvS(kernel, 'QSG_RENDER_LOOP'), 'threaded');

	// Wide _wputenv_s must also refuse the threaded -> basic downgrade.
	assert.equal(await callCrtPutenvS(kernel, '_wputenv_s', 'QSG_RENDER_LOOP', 'basic'), 0);
	assert.equal(kernel.win32.env.get('QSG_RENDER_LOOP'), 'threaded');
	assert.equal(await callCrtGetenvS(kernel, 'QSG_RENDER_LOOP'), 'threaded');

	// Unrelated env vars still write normally through _putenv_s.
	assert.equal(await callCrtPutenvS(kernel, '_putenv_s', 'RBX_QML_CACHE_FIX_ENABLED', '1'), 0);
	assert.equal(await callCrtGetenvS(kernel, 'RBX_QML_CACHE_FIX_ENABLED'), '1');

	// Belt-and-braces: QML_FORCE_THREADED_RENDERER is visible and QML_BAD_GUI_RENDER_LOOP is unset.
	assert.equal(await callCrtGetenvS(kernel, 'QML_FORCE_THREADED_RENDERER'), '1');
	assert.equal(await callCrtGetenvS(kernel, 'QML_BAD_GUI_RENDER_LOOP'), null);
});

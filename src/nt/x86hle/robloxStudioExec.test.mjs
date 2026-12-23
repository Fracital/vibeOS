import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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

const { GuestMemory } = await import('./memory.ts');
const { HleImportRegistry, ModuleLoader } = await import('./peLoader.ts');
const { NtKernel } = await import('../ntoskrnl.ts');
const { X86HleKernel } = await import('./runner.ts');

const STAGE_DIR = fs.existsSync('/tmp/roblox-studio-build/stage/RobloxStudio/RobloxStudioBeta.exe')
	? '/tmp/roblox-studio-build/stage/RobloxStudio'
	: '/home/dev/.cache/vibeos-roblox-studio/stage';
const EXE_NAME = 'RobloxStudioBeta.exe';
const LOCAL_DLLS = [
	'Qt5Core.dll',
	'Qt5Gui.dll',
	'Qt5Widgets.dll',
	'Qt5Network.dll',
	'Qt5Qml.dll',
	'Qt5QmlModels.dll',
	'Qt5Quick.dll',
	'Qt5Xml.dll',
	'QtitanBase.dll',
	'QtitanDocking.dll',
	'QtitanRibbon.dll',
	'libfbxsdk.dll',
	'sgCore.dll',
];

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/']);
	const enc = new TextEncoder();
	const dec = new TextDecoder();
	const ensureParents = (p) => {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	};
	return {
		files,
		async readFile(p) {
			const b = files.get(p);
			if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return dec.decode(b);
		},
		async writeFile(p, d) {
			ensureParents(p);
			files.set(p, enc.encode(d));
		},
		async readFileBytes(p) {
			const b = files.get(p);
			if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return new Uint8Array(b);
		},
		async writeFileBytes(p, d) {
			ensureParents(p);
			files.set(p, new Uint8Array(d));
		},
		async readdir(p) {
			if (!dirs.has(p)) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			const pfx = p === '/' ? '/' : p + '/';
			const out = new Set();
			for (const d of dirs) {
				if (d !== p && d.startsWith(pfx)) out.add(d.slice(pfx.length).split('/')[0]);
			}
			for (const f of files.keys()) {
				if (f.startsWith(pfx)) out.add(f.slice(pfx.length).split('/')[0]);
			}
			return [...out];
		},
		async mkdir(p, opts) {
			if (opts?.recursive) ensureParents(p + '/_');
			dirs.add(p);
		},
		async stat(p) {
			if (dirs.has(p)) return { isDirectory: true, size: 0, mtimeMs: 0 };
			const b = files.get(p);
			if (b) return { isDirectory: false, size: b.length, mtimeMs: 0 };
			throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
		},
		async exists(p) {
			return dirs.has(p) || files.has(p);
		},
		async unlink(p) {
			files.delete(p);
		},
	};
}

function loadBytes(relPath) {
	return new Uint8Array(fs.readFileSync(path.join(STAGE_DIR, relPath)));
}

test('RobloxStudioBeta.exe repro without local DLLs identifies thunk 0xf1004a50 as qt5core.dll!?shared_null@QListData@@2UData@1@B', { skip: !fs.existsSync(path.join(STAGE_DIR, EXE_NAME)) }, () => {
	const mem = new GuestMemory(16, 512);
	const imports = new HleImportRegistry();
	const loader = new ModuleLoader(mem, imports);
	const loaded = loader.loadExe(EXE_NAME, loadBytes(EXE_NAME), undefined, {});
	const thunkAddr = 0xf1004a50;
	const entry = imports.resolve(thunkAddr);
	assert.equal(loaded.module.loadBase, 0x400000);
	assert.ok(entry, 'Expected 0xf1004a50 to map to a registered HLE thunk when local DLLs are absent');
	assert.equal(entry.dllName, 'qt5core.dll');
	assert.equal(entry.funcName, '?shared_null@QListData@@2UData@1@B');
	assert.throws(() => mem.readU32(thunkAddr), /unbacked HLE thunk address/);
});

test('RobloxStudioBeta.exe loads all 13 local DLLs via X86HleKernel and runs real x86 frames with zero crashes', { skip: !fs.existsSync(path.join(STAGE_DIR, EXE_NAME)) }, async () => {
	const files = { [EXE_NAME]: loadBytes(EXE_NAME) };
	for (const dll of LOCAL_DLLS) {
		files[dll] = loadBytes(dll);
	}
	const extraRelFiles = [
		'AppSettings.xml',
		'Plugins/Qt5/platforms/qwindows.dll',
		'Plugins/Qt5/styles/qwindowsvistastyle.dll',
		'Plugins/Qt5/imageformats/qgif.dll',
		'Plugins/Qt5/imageformats/qjpeg.dll',
	];
	for (const rel of extraRelFiles) {
		const full = path.join(STAGE_DIR, rel);
		if (fs.existsSync(full)) {
			files[rel] = loadBytes(rel);
		}
	}

	const kernel = new NtKernel(createMemoryFs());
	const runner = new X86HleKernel({
		kernel,
		jitTiering: 'interp-only',
		memoryMb: 256,
		maxMemoryMb: 1024,
		env: {
			QT_PLUGIN_PATH: 'C:\\RobloxStudio\\Plugins\\Qt5',
			QML2_IMPORT_PATH: 'C:\\RobloxStudio\\Qml',
			QT_QPA_PLATFORM: 'windows',
			QT_QUICK_BACKEND: 'software',
			QSG_RHI_PREFER_SOFTWARE_RENDERER: '1',
			QML_DISABLE_DISK_CACHE: '1',
		},
	});

	await runner.loadBundle({
		exeName: EXE_NAME,
		files,
		cwd: 'C:\\RobloxStudio',
	});

	assert.equal(runner.moduleLoader.listModules().length, 14);
	assert.equal(runner.moduleLoader.importStats.guestMissing, 0);
	for (const dll of LOCAL_DLLS) {
		assert.ok(runner.moduleLoader.getModule(dll), `Expected ${dll} to be loaded as a real PE32 module`);
	}

	const qt5Core = runner.moduleLoader.getModule('Qt5Core.dll');
	const sharedNullAddr = runner.moduleLoader.resolveExport('Qt5Core.dll', '?shared_null@QListData@@2UData@1@B');
	assert.ok(sharedNullAddr !== null, 'Expected QListData::shared_null export to resolve');
	assert.ok(
		sharedNullAddr >= qt5Core.loadBase && sharedNullAddr < qt5Core.loadBase + qt5Core.sizeOfImage,
		`Expected QListData::shared_null (0x${sharedNullAddr.toString(16)}) to live inside real Qt5Core.dll image`,
	);

	const apiCounts = new Map();
	const origSync = runner.win32.tryDispatchSync.bind(runner.win32);
	const origDisp = runner.win32.dispatch.bind(runner.win32);
	const record = (thunkAddr) => {
		const e = runner.imports.resolve(thunkAddr);
		const key = e ? `${e.dllName}!${e.funcName}` : `0x${(thunkAddr >>> 0).toString(16)}`;
		apiCounts.set(key, (apiCounts.get(key) ?? 0) + 1);
	};
	runner.win32.tryDispatchSync = (cpu, thunkAddr) => {
		record(thunkAddr);
		return origSync(cpu, thunkAddr);
	};
	runner.win32.dispatch = (cpu, thunkAddr) => {
		record(thunkAddr);
		return origDisp(cpu, thunkAddr);
	};

	let totalInstructions = 0;
	let lastRes = null;
	for (let f = 0; f < 100; f++) {
		const res = await runner.runFrame(200_000, 1000);
		lastRes = res;
		totalInstructions += res.instructions;
		if (res.exited || res.halted) break;
	}

	assert.ok(totalInstructions > 100_000, `Expected >100k real x86 instructions, got ${totalInstructions}`);
	assert.ok(apiCounts.size >= 40, `Expected >=40 unique Win32 APIs hit, got ${apiCounts.size}`);
	console.log(`[robloxStudioExec] instructions=${totalInstructions} uniqueApis=${apiCounts.size} memMB=${(runner.mem.byteLength / 1048576).toFixed(1)} exited=${lastRes?.exited} exitCode=${lastRes?.exitCode} halted=${lastRes?.halted} stderr=${JSON.stringify(lastRes?.stderr)} importStats=${JSON.stringify(runner.moduleLoader.importStats)}`);
	console.log('[robloxStudioExec] modules:', runner.moduleLoader.listModules().map((m) => m.name));
	console.log('[robloxStudioExec] windows:', runner.win32.getWindowTreeSnapshot?.().windows?.map((w) => ({ hwnd: w.hwnd, title: w.title, className: w.className, visible: w.visible, w: w.width, h: w.height })));
	console.log('[robloxStudioExec] topApis:', [...apiCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20));
	assert.ok(!String(lastRes?.stderr ?? '').includes('Could not find the Qt platform plugin'), `Qt platform plugin error still occurred: ${lastRes?.stderr}`);
});

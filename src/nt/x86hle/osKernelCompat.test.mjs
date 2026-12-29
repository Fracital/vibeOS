import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(spec, ctx, next) {
		if (spec.startsWith('.') && !/\.[a-z]+$/.test(spec)) return next(spec + '.ts', ctx);
		return next(spec, ctx);
	},
});

const osWasmInit = await import('./osWasmInit.ts');
const router = await import('../../dom/vibebox/xpWasmAppRouter.ts');

test('all compiled OS WASM directories referenced by OS_WASM_DIRS exist on disk', () => {
	const dirEras = [
		'win11',
		'win10',
		'win81',
		'win7',
		'vista',
		'winxp',
		'win2k',
		'winnt4',
		'winnt35',
		'winnt31',
		'winme',
		'win98',
		'win95',
		'win31',
		'win30',
		'win101',
		'dos60',
		'dos40',
		'dos330',
	];
	for (const era of dirEras) {
		const urlDir = osWasmInit.OS_WASM_DIRS[era];
		assert.ok(urlDir, `missing OS_WASM_DIRS entry for ${era}`);
		const diskPath = resolve(process.cwd(), 'public', urlDir.replace(/^\//, ''));
		assert.ok(existsSync(diskPath), `missing compiled OS WASM dir for ${era}: ${diskPath}`);
	}
});

test('forwards and backwards kernel compatibility chains cover NT, Win16, and WinCE families', () => {
	const win11Chain = osWasmInit.getKernelCompatChain('win11');
	assert.deepEqual(win11Chain.slice(0, 6), ['win11', 'win10', 'win81', 'win7', 'vista', 'winxp']);
	assert.ok(win11Chain.includes('win2k'));
	assert.ok(win11Chain.includes('winnt35'));
	assert.ok(win11Chain.includes('winnt31'));

	const nt31Chain = osWasmInit.getKernelCompatChain('winnt31');
	assert.deepEqual(nt31Chain.slice(0, 5), ['winnt31', 'winnt35', 'winnt4', 'win2k', 'winxp']);
	assert.ok(nt31Chain.includes('win11'));

	assert.deepEqual(osWasmInit.getKernelCompatChain('win31'), ['win31', 'win30', 'win101']);
	assert.deepEqual(osWasmInit.getKernelCompatChain('win30'), ['win30', 'win31', 'win101']);
	assert.deepEqual(osWasmInit.getKernelCompatChain('win101'), ['win101', 'win30', 'win31']);

	const ce800Chain = osWasmInit.getKernelCompatChain('wince800');
	assert.deepEqual(ce800Chain, ['wince800', 'wince700', 'wince600', 'wince500', 'wince420', 'wince300', 'wince211', 'wince200', 'wince100']);
	const ce300Chain = osWasmInit.getKernelCompatChain('wince300');
	assert.deepEqual(ce300Chain, ['wince300', 'wince420', 'wince211', 'wince200', 'wince100', 'wince500', 'wince600', 'wince700', 'wince800']);
	assert.equal(osWasmInit.getKernelCompatChain('wince100')[0], 'wince100');
});

test('resolveOsKernelWasmCandidates produces ordered fallback URLs including shared WinCE fallback', () => {
	const ntCandidates = osWasmInit.resolveOsKernelWasmCandidates('win11', 'ntoskrnl');
	assert.equal(ntCandidates[0].url, '/vibedos-wasm/win11/ntoskrnl.wasm');
	assert.equal(ntCandidates[1].url, '/vibedos-wasm/win10/ntoskrnl.wasm');
	assert.ok(ntCandidates.some((c) => c.url === '/vibedos-wasm/vista/ntoskrnl.wasm'));
	assert.ok(ntCandidates.some((c) => c.url === '/vibedos-wasm/legacy/winnt31/ntoskrnl.wasm'));

	const win16Candidates = osWasmInit.resolveOsKernelWasmCandidates('win101', 'kernel');
	assert.equal(win16Candidates[0].url, '/vibedos-wasm/win101/win100.bin.wasm');
	assert.ok(win16Candidates.some((c) => c.url === '/vibedos-wasm/win30/krnl386.exe.wasm'));
	assert.ok(win16Candidates.some((c) => c.url === '/vibedos-wasm/vibe-win31.wasm'));

	const ceCandidates = osWasmInit.resolveOsKernelWasmCandidates('wince800', 'nk');
	assert.equal(ceCandidates[0].url, '/vibedos-wasm/vibe-wince800.wasm');
	assert.equal(ceCandidates[ceCandidates.length - 1].url, '/vibedos-wasm/vibe-wince.wasm');
	assert.ok(ceCandidates.some((c) => c.url === '/vibedos-wasm/vibe-wince3.wasm'));

	const ce700Cmd = osWasmInit.resolveOsKernelWasmCandidates('wince700', 'cmd');
	assert.ok(ce700Cmd.some((c) => c.url === '/vibedos-wasm/wince/ce700/cmd.wasm'));
	const ce100Shell = osWasmInit.resolveOsKernelWasmCandidates('wince100', 'shell32');
	assert.ok(ce100Shell.some((c) => c.url === '/vibedos-wasm/wince/ce100/shell32.wasm'));
	for (const [era, dir] of Object.entries(osWasmInit.WINCE_DECOMP_WASM_DIRS)) {
		const full = resolve('public', dir.replace(/^\//, ''));
		assert.ok(existsSync(full), `missing WinCE decomp dir for ${era}: ${full}`);
	}
});

test('loadOsEraWasmWithFallback and initOptionalWinCeWasmModules handle missing vibe-wince*.wasm safely', async () => {
	const fakeWasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
	const seen = [];
	const loaded = await osWasmInit.loadOsEraWasmWithFallback('wince700', 'nk', {
		fetchFn: async (url) => {
			const s = String(url);
			seen.push(s);
			if (s === '/vibedos-wasm/vibe-wince700.wasm') {
				throw new Error('still building');
			}
			if (s === '/vibedos-wasm/vibe-wince.wasm') {
				return {
					ok: true,
					status: 200,
					async arrayBuffer() {
						return fakeWasm.buffer.slice(0);
					},
				};
			}
			return { ok: false, status: 404, async arrayBuffer() { return new ArrayBuffer(0); } };
		},
	});
	assert.ok(loaded);
	assert.equal(loaded.url, '/vibedos-wasm/vibe-wince.wasm');
	assert.equal(loaded.requestedEra, 'wince700');
	assert.ok(seen.includes('/vibedos-wasm/vibe-wince700.wasm'));

	const noneLoaded = await osWasmInit.loadOsEraWasmWithFallback('wince500', 'nk', {
		fetchFn: async () => ({ ok: false, status: 404, async arrayBuffer() { return new ArrayBuffer(0); } }),
	});
	assert.equal(noneLoaded, null);

	const optionalStatus = await osWasmInit.initOptionalWinCeWasmModules({
		fetchFn: async (url) => {
			if (String(url) === '/vibedos-wasm/vibe-wince600.wasm') {
				return { ok: true, status: 200 };
			}
			if (String(url) === '/vibedos-wasm/vibe-wince3.wasm') {
				throw new Error('ECONNRESET');
			}
			return { ok: false, status: 404 };
		},
	});
	assert.equal(optionalStatus.wince600, true);
	assert.equal(optionalStatus.wince3, false);
	assert.equal(optionalStatus.wince800, false);
});

test('loadOsEraWasmWithFallback rejects non-WASM HTML and corrupt responses and falls through to valid WASM', async () => {
	const htmlBytes = new TextEncoder().encode('<!DOCTYPE html><html><body>404 Not Found</body></html>');
	const badVersionWasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x02, 0x00, 0x00, 0x00]);
	const corruptWasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff]);
	const validWasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
	const seen = [];

	const loaded = await osWasmInit.loadOsEraWasmWithFallback('wince800', 'nk', {
		fetchFn: async (url) => {
			const s = String(url);
			seen.push(s);
			if (s === '/vibedos-wasm/vibe-wince800.wasm') {
				return { ok: true, status: 200, async arrayBuffer() { return htmlBytes.buffer.slice(0); } };
			}
			if (s === '/vibedos-wasm/vibe-wince700.wasm') {
				return { ok: true, status: 200, async arrayBuffer() { return badVersionWasm.buffer.slice(0); } };
			}
			if (s === '/vibedos-wasm/vibe-wince600.wasm') {
				return { ok: true, status: 200, async arrayBuffer() { return corruptWasm.buffer.slice(0); } };
			}
			if (s === '/vibedos-wasm/vibe-wince500.wasm') {
				return { ok: true, status: 200, async arrayBuffer() { return validWasm.buffer.slice(0); } };
			}
			return { ok: false, status: 404, async arrayBuffer() { return new ArrayBuffer(0); } };
		},
	});

	assert.ok(loaded);
	assert.equal(loaded.requestedEra, 'wince800');
	assert.equal(loaded.resolvedEra, 'wince500');
	assert.equal(loaded.url, '/vibedos-wasm/vibe-wince500.wasm');
	assert.deepEqual(seen.slice(0, 4), [
		'/vibedos-wasm/vibe-wince800.wasm',
		'/vibedos-wasm/vibe-wince700.wasm',
		'/vibedos-wasm/vibe-wince600.wasm',
		'/vibedos-wasm/vibe-wince500.wasm',
	]);

	const allInvalid = await osWasmInit.loadOsEraWasmWithFallback('wince800', 'nk', {
		fetchFn: async () => ({
			ok: true,
			status: 200,
			async arrayBuffer() { return htmlBytes.buffer.slice(0); },
		}),
	});
	assert.equal(allInvalid, null);
});

test('resolveOsAppRoute follows forwards/backwards compat chains across compiled directories', () => {
	const w11Notepad = router.resolveOsAppRoute('notepad.exe', 'win11');
	assert.equal(w11Notepad.mode, 'wasm');
	assert.equal(w11Notepad.resolvedEra, 'win11');
	assert.equal(w11Notepad.moduleUrl, '/vibedos-wasm/win11/notepad.wasm');
	assert.ok(w11Notepad.fallbackUrls.includes('/vibedos-wasm/win10/notepad.wasm'));
	assert.ok(w11Notepad.fallbackUrls.includes('/vibedos-wasm/vista/notepad.wasm'));

	// Win8.1 has no calc.wasm on disk, so it falls forward to Win10 calc.wasm.
	const w81Calc = router.resolveOsAppRoute('calc.exe', 'win81');
	assert.equal(w81Calc.mode, 'wasm');
	assert.equal(w81Calc.resolvedEra, 'win10');
	assert.equal(w81Calc.moduleUrl, '/vibedos-wasm/win10/calc.wasm');

	// Win1.01 notepad routes directly to win101/notepad.exe.wasm with Win3.0 fallback.
	const w101Notepad = router.resolveOsAppRoute('notepad.exe', 'win101');
	assert.equal(w101Notepad.mode, 'wasm');
	assert.equal(w101Notepad.moduleUrl, '/vibedos-wasm/win101/notepad.exe.wasm');
	assert.ok(w101Notepad.fallbackUrls.includes('/vibedos-wasm/win30/notepad.exe.wasm'));

	// availableModules filter cleanly skips unavailable targets.
	const constrained = router.resolveOsAppRoute('notepad.exe', 'win11', {
		availableModules: new Set(['/vibedos-wasm/win7/notepad.wasm']),
	});
	assert.equal(constrained.mode, 'wasm');
	assert.equal(constrained.resolvedEra, 'win7');
	assert.equal(constrained.moduleUrl, '/vibedos-wasm/win7/notepad.wasm');
});

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { createDefaultVms, VIBEDOS_NET_TOOLS_SLOT } = await import('./model.ts');
const { TINY_WINDOWS_PRESETS } = await import('./tinyPresets.ts');

const E1000_WINDOWS_KEYS = [
	'vibedos-tinyvista',
	'vibedos-tiny7',
	'vibedos-tiny81',
	'vibedos-tiny10',
	'vibedos-tiny11',
];

const NE2K_WINDOWS_KEYS = [
	'vibedos-win101',
	'vibedos-win203',
	'vibedos-win30',
	'vibedos-win31',
	'vibedos-win95',
	'vibedos-win98',
	'vibedos-winme',
	'vibedos-winnt31',
	'vibedos-winnt35',
	'vibedos-winnt4',
	'vibedos-reactos',
	'vibedos-win2k',
	'vibedos-win2k-smp',
	'vibedos-winxp',
	'vibedos-winxp-x64',
	'vibedos-wince100',
	'vibedos-wince200',
	'vibedos-wince211',
	'vibedos-wince3',
	'vibedos-wince420',
	'vibedos-wince500',
	'vibedos-wince600',
	'vibedos-wince700',
	'vibedos-wince800',
];

const ALL_29_WINDOWS_KEYS = [...E1000_WINDOWS_KEYS, ...NE2K_WINDOWS_KEYS];

test('all 29 Windows presets have Wisp NAT networking, expected NIC type, and vibeos-net-tools.img attached', () => {
	assert.equal(ALL_29_WINDOWS_KEYS.length, 29);

	const vms = createDefaultVms();
	const byKey = new Map(vms.map((vm) => [vm.presetKey ?? vm.id, vm]));
	const windowsVms = vms.filter((vm) => vm.group === 'Windows');

	assert.equal(
		windowsVms.length,
		29,
		`expected 29 Windows presets in createDefaultVms(), got ${windowsVms.length}: ${windowsVms.map((v) => v.id).join(', ')}`,
	);

	for (const key of ALL_29_WINDOWS_KEYS) {
		const vm = byKey.get(key);
		assert.ok(vm, `missing Windows preset ${key}`);

		const expectedNic = E1000_WINDOWS_KEYS.includes(key) ? 'e1000' : 'ne2k';
		const nic0 = vm.adapters[0];
		assert.ok(nic0, `${key}: missing adapters[0]`);
		assert.equal(nic0.enabled, true, `${key}: adapters[0].enabled must be true`);
		assert.equal(nic0.attachment, 'wisp-nat', `${key}: adapters[0].attachment must be wisp-nat`);
		assert.equal(nic0.cableConnected, true, `${key}: adapters[0].cableConnected must be true`);
		assert.equal(nic0.type, expectedNic, `${key}: adapters[0].type must be ${expectedNic}`);
		assert.match(nic0.relayUrl, /^wss?:\/\//, `${key}: adapters[0].relayUrl must be a ws(s) URL`);

		assert.equal(
			vm.storage.cdrom?.url,
			VIBEDOS_NET_TOOLS_SLOT.url,
			`${key}: must attach ${VIBEDOS_NET_TOOLS_SLOT.url}`,
		);
	}
});

test('model.ts and tinyPresets.ts declare explicit netDeviceType on all 29 Windows presets and cap tiny7/tiny10 at 2047 MB', async () => {
	const modelSrc = await readFile(new URL('./model.ts', import.meta.url), 'utf8');
	for (const key of ALL_29_WINDOWS_KEYS) {
		if (TINY_WINDOWS_PRESETS.some((p) => p.key === key)) continue;
		const idx = modelSrc.indexOf(`key: '${key}'`);
		assert.ok(idx >= 0, `model.ts missing key: '${key}'`);
		const nextIdx = modelSrc.indexOf('key: \'vibedos-', idx + 10);
		const block = modelSrc.slice(idx, nextIdx > idx ? nextIdx : idx + 1200);
		const expectedNic = E1000_WINDOWS_KEYS.includes(key) ? 'e1000' : 'ne2k';
		assert.ok(
			block.includes(`netDeviceType: '${expectedNic}'`),
			`model.ts preset ${key} must explicitly declare netDeviceType: '${expectedNic}'`,
		);
	}

	const tiny7 = TINY_WINDOWS_PRESETS.find((p) => p.key === 'vibedos-tiny7');
	const tiny81 = TINY_WINDOWS_PRESETS.find((p) => p.key === 'vibedos-tiny81');
	const tiny10 = TINY_WINDOWS_PRESETS.find((p) => p.key === 'vibedos-tiny10');
	const tiny11 = TINY_WINDOWS_PRESETS.find((p) => p.key === 'vibedos-tiny11');
	assert.equal(tiny7?.memoryMb, 2047, 'tiny7 memoryMb must be 2047 for wasm32 isize::MAX safety');
	assert.equal(tiny81?.memoryMb, 2047, 'tiny81 memoryMb must be 2047 for wasm32 isize::MAX safety');
	assert.equal(tiny10?.memoryMb, 2047, 'tiny10 memoryMb must be 2047 for wasm32 isize::MAX safety');
	assert.equal(tiny11?.memoryMb, 2047, 'tiny11 memoryMb must be 2047 for wasm32 isize::MAX safety');
});

test('WinCe100Session and mountWinCe100InViewport wire live Wisp networking to both shell32.exe and filesys.exe', async () => {
	const runtimeSrc = await readFile(new URL('./runtime.ts', import.meta.url), 'utf8');
	const sessionStart = runtimeSrc.indexOf('class WinCe100Session');
	const sessionEnd = runtimeSrc.indexOf('export function createVmSession', sessionStart);
	assert.ok(sessionStart >= 0 && sessionEnd > sessionStart, 'WinCe100Session block not found');
	const sessionSrc = runtimeSrc.slice(sessionStart, sessionEnd);

	assert.ok(sessionSrc.includes("backend: 'wisp' as const"), 'WinCe100Session must report backend: wisp');
	assert.ok(!sessionSrc.includes("backend: 'none'"), 'WinCe100Session must not report backend: none');
	assert.ok(sessionSrc.includes('getRelayUrl()'), 'WinCe100Session must use getRelayUrl()');
	assert.ok(sessionSrc.includes('this.handle?.setCableConnected(connected)'), 'WinCe100Session.setCableConnected must toggle handle transport');
	assert.ok(sessionSrc.includes('txBytes:'), 'WinCe100Session must report live txBytes');
	assert.ok(sessionSrc.includes('rxBytes:'), 'WinCe100Session must report live rxBytes');
	assert.ok(sessionSrc.includes('txPackets:'), 'WinCe100Session must report live txPackets');
	assert.ok(sessionSrc.includes('rxPackets:'), 'WinCe100Session must report live rxPackets');

	const runnerSrc = await readFile(new URL('../win32Runner.ts', import.meta.url), 'utf8');
	const mountStart = runnerSrc.indexOf('export function mountWinCe100InViewport');
	assert.ok(mountStart >= 0, 'mountWinCe100InViewport not found');
	const mountSrc = runnerSrc.slice(mountStart);

	const netTransportMatches = mountSrc.match(/\bnetTransport,/g) ?? [];
	assert.ok(
		netTransportMatches.length >= 2,
		`mountWinCe100InViewport must pass live netTransport to both filesys.exe and shell32.exe (found ${netTransportMatches.length})`,
	);
	assert.ok(mountSrc.includes('setCableConnected'), 'mountWinCe100InViewport must expose setCableConnected');
	assert.ok(mountSrc.includes('getNetStats'), 'mountWinCe100InViewport must expose getNetStats');
	assert.ok(mountSrc.includes("backend: 'wisp'"), 'mountWinCe100InViewport must report backend: wisp');
	const disableAotMatches = mountSrc.match(/\benableAot:\s*false\b/g) ?? [];
	assert.equal(disableAotMatches.length, 3, 'mountWinCe100InViewport must pass enableAot: false for filesys, shell32, and child kernels');
	assert.ok(mountSrc.includes('raw.cpu?.instructionCount'), 'mountWinCe100InViewport must read cpu.instructionCount');
	assert.ok(mountSrc.includes('hostFps: lastHostFps'), 'mountWinCe100InViewport must expose computed hostFps');
	assert.ok(runtimeSrc.includes('hostFps: stats.paused ? 0 : cePerf.hostFps'), 'runtime.ts must pass WinCe100Session hostFps to perf overlay');
});

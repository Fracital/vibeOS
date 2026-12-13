import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.')) {
			const parentDir = context.parentURL ? dirname(fileURLToPath(context.parentURL)) : process.cwd();
			if (specifier.endsWith('.js')) {
				const tsPath = resolve(parentDir, specifier.slice(0, -3) + '.ts');
				if (existsSync(tsPath)) {
					return next(specifier.slice(0, -3) + '.ts', context);
				}
			}
			if (!/\.[a-z]+$/i.test(specifier)) {
				const tsPath = resolve(parentDir, specifier + '.ts');
				if (existsSync(tsPath)) {
					return next(specifier + '.ts', context);
				}
				const indexTsPath = resolve(parentDir, specifier, 'index.ts');
				if (existsSync(indexTsPath)) {
					return next(specifier + '/index.ts', context);
				}
			}
		}
		return next(specifier, context);
	},
	load(url, context, next) {
		if (url.split('?')[0].endsWith('.css')) {
			return { format: 'module', shortCircuit: true, source: 'export default "";' };
		}
		return next(url, context);
	},
});

globalThis.window ??= globalThis;
globalThis.document ??= { createElement: () => ({}), addEventListener: () => {}, removeEventListener: () => {} };

const {
	VibeNativeWinSession,
	isNativeWinPreset,
	nativeWinEditionIdForVm,
} = await import('./vibeNativeWinSession.ts');

test('nativeWinEditionIdForVm maps all 14 Windows editions accurately', () => {
	const cases = [
		[{ presetKey: 'vibedos-win101', osFamily: 'win101', name: 'Windows 1.01' }, 0],
		[{ presetKey: 'vibedos-win203', osFamily: 'win203', name: 'Windows 2.03' }, 0],
		[{ presetKey: 'vibedos-win30', osFamily: 'win30', name: 'Windows 3.0' }, 0],
		[{ presetKey: 'vibedos-win31', osFamily: 'win31', name: 'Windows 3.1' }, 0],
		[{ presetKey: 'vibedos-win95', osFamily: 'win95', name: 'Windows 95' }, 1],
		[{ presetKey: 'vibedos-win98', osFamily: 'win98', name: 'Windows 98' }, 2],
		[{ presetKey: 'vibedos-winme', osFamily: 'winme', name: 'Windows ME' }, 3],
		[{ presetKey: 'vibedos-winnt4', osFamily: 'winnt4', name: 'Windows NT 4.0' }, 4],
		[{ presetKey: 'vibedos-win2k', osFamily: 'win2k', name: 'Windows 2000' }, 5],
		[{ presetKey: 'vibedos-winxp', osFamily: 'winxp', name: 'Windows XP' }, 6],
		[{ presetKey: 'vibedos-vista', osFamily: 'winvista', name: 'Windows Vista' }, 7],
		[{ presetKey: 'vibedos-tiny7', osFamily: 'win7', name: 'Windows 7 (Tiny7)' }, 8],
		[{ presetKey: 'vibedos-tiny81', osFamily: 'win81', name: 'Windows 8.1 (Tiny8.1)' }, 10],
		[{ presetKey: 'vibedos-tiny10', osFamily: 'win10', name: 'Windows 10 (Tiny10)' }, 11],
		[{ presetKey: 'vibedos-tiny11', osFamily: 'win11', name: 'Windows 11 (Tiny11)' }, 12],
	];

	for (const [vm, expected] of cases) {
		assert.equal(nativeWinEditionIdForVm(vm), expected, `edition mismatch for ${vm.presetKey}`);
		assert.equal(isNativeWinPreset(vm), true, `isNativeWinPreset failed for ${vm.presetKey}`);
	}

	assert.equal(
		isNativeWinPreset({ presetKey: 'vibedos-msdos', osFamily: 'dos', name: 'MS-DOS 6.22' }),
		false,
	);
	assert.equal(
		isNativeWinPreset({ presetKey: 'vibedos-linux', osFamily: 'linux', name: 'Alpine Linux' }),
		false,
	);
});

test('VibeNativeWinSession parity methods execute cleanly without throwing', async () => {
	const session = new VibeNativeWinSession({
		id: 'test-native-win10',
		name: 'Windows 10',
		presetKey: 'vibedos-tiny10',
		osFamily: 'win10',
		memoryMb: 512,
		cpuCount: 2,
		audioEnabled: true,
	});

	assert.equal(session.getActiveEngine(), 'native');
	session.requestDisplayResize(1280, 720);
	assert.deepEqual(session.getNativeDisplaySize(), { width: 1280, height: 720, isGraphical: true });

	session.setPaused(true);
	session.setPaused(false);
	session.reset();
	await session.sendCtrlAltDel();
	await session.sendKeys([0x1c, 0x9c]);
	await session.sendKeys('ver\r');

	const stats = session.getStats();
	assert.equal(stats.engine, 'vibedos');
	assert.equal(stats.memoryMb, 512);
	assert.equal(stats.cpuCount, 2);
	assert.equal(session.getHostFps(), 0);
});

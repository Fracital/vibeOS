import assert from 'node:assert/strict';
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

const { RegistryHive } = await import('./hivePatch.ts');
const { HiveWriter, baseBlockChecksum, checkHive } = await import('./hiveWrite.ts');
const {
	BootHive,
	hiveDword,
	applyParallelStartupBootHive,
	suppressBootHiveSoftwareNewHwPopups,
	suppressBootHiveUserBalloonTips,
	ZERO_POPUP_SYSTEM_DWORDS,
	ZERO_POPUP_SOFTWARE_DWORDS,
	ZERO_POPUP_USER_DWORDS,
	ZERO_POPUP_HARDWARE_KEYS,
} = await import('./ntBootHive.ts');

function createEmptyHive(hbinSize = 0x4000) {
	const bytes = new Uint8Array(0x1000 + hbinSize);
	const dv = new DataView(bytes.buffer);
	// regf header
	bytes.set([0x72, 0x65, 0x67, 0x66], 0);
	dv.setUint32(4, 1, true);
	dv.setUint32(8, 1, true);
	dv.setUint32(0x14, 1, true);
	dv.setUint32(0x18, 3, true);
	dv.setUint32(0x24, 0x20, true); // root cell offset
	dv.setUint32(0x28, hbinSize, true);
	// hbin header
	bytes.set([0x68, 0x62, 0x69, 0x6e], 0x1000);
	dv.setUint32(0x1004, 0, true);
	dv.setUint32(0x1008, hbinSize, true);
	// root nk cell at 0x20
	const rootLen = 0x60;
	dv.setInt32(0x1020, -rootLen, true);
	bytes.set([0x6e, 0x6b], 0x1024); // 'nk'
	dv.setUint16(0x1026, 0x2c, true); // root + ascii
	dv.setUint32(0x1024 + 0x10, 0xffffffff, true); // parent
	dv.setUint32(0x1024 + 0x1c, 0xffffffff, true); // subkey list
	dv.setUint32(0x1024 + 0x28, 0xffffffff, true); // value list
	dv.setUint32(0x1024 + 0x2c, 0xffffffff, true); // security
	dv.setUint32(0x1024 + 0x30, 0xffffffff, true); // class
	dv.setUint16(0x1024 + 0x48, 4, true); // name len "ROOT"
	bytes.set([0x52, 0x4f, 0x4f, 0x54], 0x1024 + 0x4c);
	// trailing free cell
	const next = 0x20 + rootLen;
	dv.setInt32(0x1000 + next, hbinSize - next, true);
	dv.setUint32(0x1fc, baseBlockChecksum(bytes), true);
	return bytes;
}

test('ZERO_POPUP_HARDWARE_KEYS includes all five required cross-version zero-popup keys', () => {
	const byFullPath = new Map(ZERO_POPUP_HARDWARE_KEYS.map((k) => [k.fullPath, k]));
	assert.equal(
		byFullPath.get('HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\DeviceInstall\\Settings\\SuppressNewHWUI')?.data,
		1,
	);
	assert.equal(
		byFullPath.get('HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\DeviceInstaller\\DisableNewHardwareWizard')?.data,
		1,
	);
	assert.equal(
		byFullPath.get('HKLM\\SYSTEM\\CurrentControlSet\\Services\\PlugPlay\\Parameters\\SuppressUI')?.data,
		1,
	);
	assert.equal(
		byFullPath.get('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced\\EnableBalloonTips')?.data,
		0,
	);
	assert.equal(
		byFullPath.get('HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer\\NoNewHardwareWizard')?.data,
		1,
	);
});

test('applyParallelStartupBootHive sets PlugPlay\\Parameters\\SuppressUI = 1 in SYSTEM BootHive', () => {
	const bytes = createEmptyHive();
	const reg = new RegistryHive(bytes);
	const w = new HiveWriter(reg);
	const pnpParams = w.ensureKey('ControlSet001\\Services\\PlugPlay\\Parameters');
	w.setDword(pnpParams, 'SuppressUI', 0);

	const bootHive = new BootHive(bytes);
	const cs = bootHive.subkey(bootHive.rootCell, 'ControlSet001');
	const res = applyParallelStartupBootHive(bootHive, cs);

	assert.ok(res.tunedKeys.includes('Services\\PlugPlay\\Parameters\\SuppressUI'));
	assert.equal(
		hiveDword(bootHive.value(bootHive.path(cs, 'Services', 'PlugPlay', 'Parameters'), 'SuppressUI')),
		1,
	);
	assert.equal(ZERO_POPUP_SYSTEM_DWORDS.length, 1);
	assert.deepEqual(checkHive(new RegistryHive(bytes)), []);
});

test('suppressBootHiveSoftwareNewHwPopups patches all SOFTWARE zero-popup DWORDs in place', () => {
	const bytes = createEmptyHive(0x8000);
	const reg = new RegistryHive(bytes);
	const w = new HiveWriter(reg);
	for (const spec of ZERO_POPUP_SOFTWARE_DWORDS) {
		const nk = w.ensureKey(spec.path.join('\\'));
		// Seed with the opposite value so we prove each DWORD is rewritten.
		w.setDword(nk, spec.value, spec.data === 0 ? 1 : 0);
	}

	const bootHive = new BootHive(bytes);
	const patched = suppressBootHiveSoftwareNewHwPopups(bootHive);
	assert.equal(patched.length, ZERO_POPUP_SOFTWARE_DWORDS.length);

	for (const spec of ZERO_POPUP_SOFTWARE_DWORDS) {
		const nk = bootHive.path(bootHive.rootCell, ...spec.path);
		assert.equal(
			hiveDword(bootHive.value(nk, spec.value)),
			spec.data,
			`expected ${spec.fullPath} = ${spec.data}`,
		);
	}
	assert.deepEqual(checkHive(new RegistryHive(bytes)), []);
});

test('suppressBootHiveUserBalloonTips sets HKCU EnableBalloonTips = 0 in place', () => {
	const bytes = createEmptyHive();
	const reg = new RegistryHive(bytes);
	const w = new HiveWriter(reg);
	const adv = w.ensureKey('Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced');
	w.setDword(adv, 'EnableBalloonTips', 1);

	const bootHive = new BootHive(bytes);
	const patched = suppressBootHiveUserBalloonTips(bootHive);
	assert.equal(patched.length, ZERO_POPUP_USER_DWORDS.length);
	assert.equal(
		hiveDword(
			bootHive.value(
				bootHive.path(bootHive.rootCell, 'Software', 'Microsoft', 'Windows', 'CurrentVersion', 'Explorer', 'Advanced'),
				'EnableBalloonTips',
			),
		),
		0,
	);
	assert.deepEqual(checkHive(new RegistryHive(bytes)), []);
});

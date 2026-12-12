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

const {
	RegistryHive,
	suppressDriverPopupsInSystemHive,
	suppressDriverPopupsInSoftwareHive,
	applyParallelStartupSystemHive,
	applyParallelStartupSoftwareHive,
	DRIVER_POPUP_SOFTWARE_DWORDS,
	PARALLEL_STARTUP_SYSTEM_DWORDS,
	PARALLEL_STARTUP_SYSTEM_STRINGS,
	PARALLEL_STARTUP_SOFTWARE_DWORDS,
	PARALLEL_STARTUP_SOFTWARE_STRINGS,
	PARALLEL_STARTUP_DISABLED_SERVICES,
} = await import('./hivePatch.ts');
const { HiveWriter, checkHive, baseBlockChecksum } = await import('./hiveWrite.ts');
const {
	BootHive,
	hiveDword,
	hiveString,
	suppressBootHiveDriverPopups,
	applyParallelStartupBootHive,
	findBootDrivers,
} = await import('./ntBootHive.ts');
const { augmentParallelBootOptions, kernelLoadOptions } = await import('./ntDirectBootDisk.ts');
const { parseRegfHive } = await import('../nt/regfParser.ts');

// minimal regf: ROOT\Services\Foo with Start (REG_DWORD 2) and Run with two REG_SZ values
function buildHive() {
	const bytes = new Uint8Array(0x1000 + 0x1000);
	const dv = new DataView(bytes.buffer);
	const ascii = (o, s) => {
		for (let i = 0; i < s.length; i++) bytes[o + i] = s.charCodeAt(i);
	};
	ascii(0, 'regf');
	dv.setUint32(4, 5, true);
	dv.setUint32(8, 5, true);
	dv.setUint32(0x14, 1, true);
	dv.setUint32(0x18, 5, true);
	dv.setUint32(0x20, 1, true);
	dv.setUint32(0x28, 0x1000, true);
	ascii(0x1000, 'hbin');
	dv.setUint32(0x1008, 0x1000, true);
	let next = 0x20;
	const cell = (size) => {
		const at = next;
		const len = Math.ceil((size + 4) / 8) * 8;
		dv.setInt32(0x1000 + at, -len, true);
		next += len;
		return at;
	};
	const nk = (name, parent) => {
		const c = cell(0x4c + name.length);
		const p = 0x1000 + c + 4;
		ascii(p, 'nk');
		dv.setUint16(p + 2, 0x20, true);
		dv.setUint32(p + 0x10, parent, true);
		dv.setUint32(p + 0x1c, 0xffffffff, true);
		dv.setUint32(p + 0x28, 0xffffffff, true);
		dv.setUint16(p + 0x48, name.length, true);
		ascii(p + 0x4c, name);
		return c;
	};
	const setSubkeys = (key, kids) => {
		const lf = cell(4 + kids.length * 8);
		const p = 0x1000 + lf + 4;
		ascii(p, 'lf');
		dv.setUint16(p + 2, kids.length, true);
		kids.forEach((k, i) => dv.setUint32(p + 4 + i * 8, k, true));
		dv.setUint32(0x1000 + key + 4 + 0x14, kids.length, true);
		dv.setUint32(0x1000 + key + 4 + 0x1c, lf, true);
	};
	const vk = (name, type, inlineData, dataCell, size) => {
		const c = cell(0x14 + name.length);
		const p = 0x1000 + c + 4;
		ascii(p, 'vk');
		dv.setUint16(p + 2, name.length, true);
		dv.setUint32(p + 4, inlineData !== null ? (0x80000000 | size) >>> 0 : size, true);
		dv.setUint32(p + 8, inlineData !== null ? inlineData : dataCell, true);
		dv.setUint32(p + 0x0c, type, true);
		dv.setUint16(p + 0x10, 1, true);
		ascii(p + 0x14, name);
		return c;
	};
	const setValues = (key, vals) => {
		const list = cell(vals.length * 4);
		vals.forEach((v, i) => dv.setUint32(0x1000 + list + 4 + i * 4, v, true));
		dv.setUint32(0x1000 + key + 4 + 0x24, vals.length, true);
		dv.setUint32(0x1000 + key + 4 + 0x28, list, true);
	};
	const sz = (s) => {
		const c = cell(s.length * 2 + 2);
		for (let i = 0; i < s.length; i++) dv.setUint16(0x1000 + c + 4 + i * 2, s.charCodeAt(i), true);
		return { c, size: s.length * 2 + 2 };
	};
	const root = nk('ROOT', 0);
	dv.setUint32(0x24, root, true);
	const services = nk('Services', root);
	const run = nk('Run', root);
	setSubkeys(root, [run, services]);
	const foo = nk('Foo', services);
	setSubkeys(services, [foo]);
	setValues(foo, [vk('Type', 4, 0x10, 0, 4), vk('Start', 4, 2, 0, 4)]);
	const a = sz('a.exe');
	const b = sz('b.exe -startup');
	setValues(run, [vk('Keep', 1, null, a.c, a.size), vk('Drop', 1, null, b.c, b.size)]);
	return bytes;
}

test('setDword rewrites a REG_DWORD in place and records the changed bytes', () => {
	const hive = new RegistryHive(buildHive());
	assert.equal(hive.clean, true);
	assert.equal(hive.getDword('Services\\Foo', 'Start'), 2);
	assert.equal(hive.setDword('services\\foo', 'start', 4), 2);
	assert.equal(hive.getDword('Services\\Foo', 'Start'), 4);
	assert.equal(hive.getDword('Services\\Foo', 'Type'), 0x10);
	assert.equal(hive.edits.length, 1);
	assert.equal(hive.edits[0].length, 4);
	assert.equal(hive.setDword('Services\\Missing', 'Start', 4), null);
	assert.equal(hive.setDword('Services\\Foo', 'Missing', 4), null);
	const parsed = parseRegfHive(hive.bytes);
	const foo = parsed.root.subkeys.find((k) => k.name === 'Services').subkeys[0];
	assert.equal(foo.values.find((v) => v.name === 'Start').value.data, 4);
});

test('deleteValue drops one value from the list and leaves the others readable', () => {
	const hive = new RegistryHive(buildHive());
	assert.deepEqual(
		hive.values(hive.findKey('Run')).map((v) => v.name),
		['Keep', 'Drop'],
	);
	assert.equal(hive.deleteValue('Run', 'drop'), true);
	assert.equal(hive.deleteValue('Run', 'drop'), false);
	const parsed = parseRegfHive(hive.bytes);
	const run = parsed.root.subkeys.find((k) => k.name === 'Run');
	assert.deepEqual(
		run.values.map((v) => [v.name, v.value.data]),
		[['Keep', 'a.exe']],
	);
});

// minimal SYSTEM hive with Select\Current=1, ControlSet001\Services\{serenum,sermouse,inport,i8042prt}
function buildSystemDriverHive() {
	const bytes = new Uint8Array(0x1000 + 0x2000);
	const dv = new DataView(bytes.buffer);
	const ascii = (o, s) => {
		for (let i = 0; i < s.length; i++) bytes[o + i] = s.charCodeAt(i);
	};
	ascii(0, 'regf');
	dv.setUint32(4, 5, true);
	dv.setUint32(8, 5, true);
	dv.setUint32(0x14, 1, true);
	dv.setUint32(0x18, 5, true);
	dv.setUint32(0x20, 1, true);
	dv.setUint32(0x28, 0x2000, true);
	ascii(0x1000, 'hbin');
	dv.setUint32(0x1008, 0x2000, true);
	let next = 0x20;
	const cell = (size) => {
		const at = next;
		const len = Math.ceil((size + 4) / 8) * 8;
		dv.setInt32(0x1000 + at, -len, true);
		next += len;
		return at;
	};
	// minimal sk cell so HiveWriter can clone security descriptors when creating keys
	const sk = cell(0x14);
	const skp = 0x1000 + sk + 4;
	ascii(skp, 'sk');
	dv.setUint32(skp + 4, sk, true);
	dv.setUint32(skp + 8, sk, true);
	dv.setUint32(skp + 0x0c, 1, true);
	dv.setUint32(skp + 0x10, 0, true);

	const nk = (name, parent) => {
		const c = cell(0x4c + name.length);
		const p = 0x1000 + c + 4;
		ascii(p, 'nk');
		dv.setUint16(p + 2, 0x20, true);
		dv.setUint32(p + 0x10, parent, true);
		dv.setUint32(p + 0x1c, 0xffffffff, true);
		dv.setUint32(p + 0x28, 0xffffffff, true);
		dv.setUint32(p + 0x2c, sk, true);
		dv.setUint32(p + 0x30, 0xffffffff, true);
		dv.setUint16(p + 0x48, name.length, true);
		ascii(p + 0x4c, name);
		return c;
	};
	const setSubkeys = (key, kids) => {
		const lf = cell(4 + kids.length * 8);
		const p = 0x1000 + lf + 4;
		ascii(p, 'lf');
		dv.setUint16(p + 2, kids.length, true);
		kids.forEach((k, i) => dv.setUint32(p + 4 + i * 8, k, true));
		dv.setUint32(0x1000 + key + 4 + 0x14, kids.length, true);
		dv.setUint32(0x1000 + key + 4 + 0x1c, lf, true);
	};
	const vkDword = (name, value) => {
		const c = cell(0x14 + name.length);
		const p = 0x1000 + c + 4;
		ascii(p, 'vk');
		dv.setUint16(p + 2, name.length, true);
		dv.setUint32(p + 4, (0x80000000 | 4) >>> 0, true);
		dv.setUint32(p + 8, value >>> 0, true);
		dv.setUint32(p + 0x0c, 4, true);
		dv.setUint16(p + 0x10, 1, true);
		ascii(p + 0x14, name);
		return c;
	};
	const setValues = (key, vals) => {
		const list = cell(vals.length * 4);
		vals.forEach((v, i) => dv.setUint32(0x1000 + list + 4 + i * 4, v, true));
		dv.setUint32(0x1000 + key + 4 + 0x24, vals.length, true);
		dv.setUint32(0x1000 + key + 4 + 0x28, list, true);
	};
	const root = nk('ROOT', 0);
	dv.setUint32(0x24, root, true);
	const cs1 = nk('ControlSet001', root);
	const sel = nk('Select', root);
	setSubkeys(root, [cs1, sel]);
	setValues(sel, [vkDword('Current', 1), vkDword('Default', 1)]);
	const services = nk('Services', cs1);
	setSubkeys(cs1, [services]);
	const i8042 = nk('i8042prt', services);
	const inport = nk('inport', services);
	const serenum = nk('serenum', services);
	const sermouse = nk('sermouse', services);
	setSubkeys(services, [i8042, inport, serenum, sermouse]);
	setValues(i8042, [vkDword('Start', 1)]);
	setValues(inport, [vkDword('Start', 0)]);
	setValues(serenum, [vkDword('Start', 3)]);
	setValues(sermouse, [vkDword('Start', 1)]);
	// mark remaining hbin space as one free cell so HiveWriter can allocate
	dv.setInt32(0x1000 + next, 0x2000 - next, true);
	dv.setUint32(0x1fc, baseBlockChecksum(bytes), true);
	return bytes;
}

test('suppressDriverPopupsInSystemHive and suppressBootHiveDriverPopups disable serenum, sermouse and inport', () => {
	const sysBytes = buildSystemDriverHive();
	const hive = new RegistryHive(sysBytes.slice());
	const disabled = suppressDriverPopupsInSystemHive(hive);
	assert.deepEqual(disabled.sort(), ['inport', 'serenum', 'sermouse']);
	assert.equal(hive.getDword('ControlSet001\\Services\\serenum', 'Start'), 4);
	assert.equal(hive.getDword('ControlSet001\\Services\\sermouse', 'Start'), 4);
	assert.equal(hive.getDword('ControlSet001\\Services\\inport', 'Start'), 4);
	assert.equal(hive.getDword('ControlSet001\\Services\\i8042prt', 'Start'), 1);

	const bootHive = new BootHive(sysBytes.slice());
	const cs = bootHive.subkey(bootHive.rootCell, 'ControlSet001');
	const bootDisabled = suppressBootHiveDriverPopups(bootHive, cs);
	assert.deepEqual(bootDisabled.sort(), ['inport', 'serenum', 'sermouse']);
	const svcs = bootHive.subkey(cs, 'Services');
	assert.equal(hiveDword(bootHive.value(bootHive.subkey(svcs, 'inport'), 'Start')), 4);
	assert.equal(hiveDword(bootHive.value(bootHive.subkey(svcs, 'serenum'), 'Start')), 4);
	assert.equal(hiveDword(bootHive.value(bootHive.subkey(svcs, 'sermouse'), 'Start')), 4);
	assert.deepEqual(findBootDrivers(bootHive, cs, null), [], 'disabled Start=0 inport must not load as boot driver');
});

test('suppressDriverPopupsInSoftwareHive writes SuppressNewHWUI, DontSearchFloppies and DontPromptForWindowsUpdate', () => {
	const bytes = buildSystemDriverHive();
	const hive = new RegistryHive(bytes);
	const writer = new HiveWriter(hive);
	const count = suppressDriverPopupsInSoftwareHive(hive, writer);
	assert.equal(count, DRIVER_POPUP_SOFTWARE_DWORDS.length);
	assert.equal(hive.getDword('Policies\\Microsoft\\Windows\\DeviceInstall\\Settings', 'SuppressNewHWUI'), 1);
	assert.equal(hive.getDword('Policies\\Microsoft\\Windows\\DriverSearching', 'DontSearchFloppies'), 1);
	assert.equal(hive.getDword('Policies\\Microsoft\\Windows\\DriverSearching', 'DontPromptForWindowsUpdate'), 1);
	assert.equal(hive.getDword('Microsoft\\Windows\\CurrentVersion\\DriverSearching', 'SearchOrderConfig'), 0);
	assert.deepEqual(checkHive(hive), []);
});

test('applyParallelStartupSystemHive writes all parallel-startup SYSTEM keys, clears BootExecute, and disables background services', () => {
	// Allocate 16 KiB of hbin space so HiveWriter can create all parallel-startup keys cleanly.
	const base = buildSystemDriverHive();
	const bytes = new Uint8Array(0x1000 + 0x4000);
	bytes.set(base);
	const dv = new DataView(bytes.buffer);
	dv.setUint32(0x1fc, baseBlockChecksum(bytes), true);

	const hive = new RegistryHive(bytes);
	const writer = new HiveWriter(hive);
	// Seed BootExecute and background boot-thrashing services so we verify both clearing and disabling.
	const smKey = writer.ensureKey('ControlSet001\\Control\\Session Manager');
	const bootExecBytes = new Uint8Array(('autocheck autochk *'.length + 2) * 2);
	for (let i = 0; i < 'autocheck autochk *'.length; i++) {
		bootExecBytes[i * 2] = 'autocheck autochk *'.charCodeAt(i);
	}
	writer.setValue(smKey, 'BootExecute', 7, bootExecBytes);
	for (const svc of PARALLEL_STARTUP_DISABLED_SERVICES) {
		const k = writer.ensureKey(`ControlSet001\\Services\\${svc}`);
		writer.setDword(k, 'Start', 2);
	}

	const res = applyParallelStartupSystemHive(hive, writer);
	assert.equal(res.bootExecuteCleared, true);
	assert.equal(hive.getString('ControlSet001\\Control\\Session Manager', 'BootExecute'), '');
	assert.equal(res.dwordsApplied, PARALLEL_STARTUP_SYSTEM_DWORDS.length);
	assert.equal(res.stringsApplied, PARALLEL_STARTUP_SYSTEM_STRINGS.length);
	for (const svc of PARALLEL_STARTUP_DISABLED_SERVICES) {
		assert.ok(res.disabledServices.includes(svc), `expected ${svc} disabled`);
		assert.equal(hive.getDword(`ControlSet001\\Services\\${svc}`, 'Start'), 4);
	}
	assert.equal(
		hive.getDword('ControlSet001\\Control\\Session Manager\\Memory Management\\PrefetchParameters', 'EnablePrefetcher'),
		3,
	);
	assert.equal(
		hive.getDword('ControlSet001\\Control\\Session Manager\\Memory Management\\PrefetchParameters', 'EnableSuperfetch'),
		0,
	);
	assert.equal(
		hive.getDword('ControlSet001\\Control\\Session Manager\\Executive', 'AdditionalCriticalWorkerThreads'),
		4,
	);
	assert.equal(
		hive.getDword('ControlSet001\\Control\\Session Manager\\Executive', 'AdditionalDelayedWorkerThreads'),
		4,
	);
	assert.equal(hive.getDword('ControlSet001\\Services\\Tcpip\\Parameters', 'DisableDHCPMediaSense'), 1);
	assert.equal(hive.getDword('ControlSet001\\Control', 'ServicesPipeTimeout'), 60000);
	assert.equal(hive.getDword('ControlSet001\\Control\\PriorityControl', 'Win32PrioritySeparation'), 0x26);
	assert.equal(hive.getString('ControlSet001\\Control', 'WaitToKillServiceTimeout'), '1000');
	assert.deepEqual(checkHive(hive), []);
});

test('applyParallelStartupBootHive patches SYSTEM BootHive in place before kernel entry', () => {
	const base = buildSystemDriverHive();
	const bytes = new Uint8Array(0x1000 + 0x4000);
	bytes.set(base);
	new DataView(bytes.buffer).setUint32(0x1fc, baseBlockChecksum(bytes), true);

	const reg = new RegistryHive(bytes);
	const w = new HiveWriter(reg);
	const sm = w.ensureKey('ControlSet001\\Control\\Session Manager');
	const bootExec = new Uint8Array(('autocheck autochk *'.length + 2) * 2);
	for (let i = 0; i < 'autocheck autochk *'.length; i++) bootExec[i * 2] = 'autocheck autochk *'.charCodeAt(i);
	w.setValue(sm, 'BootExecute', 7, bootExec);
	w.setDword(w.ensureKey('ControlSet001\\Control\\Session Manager\\Memory Management\\PrefetchParameters'), 'EnablePrefetcher', 1);
	w.setDword(w.ensureKey('ControlSet001\\Control\\Session Manager\\Memory Management\\PrefetchParameters'), 'EnableSuperfetch', 3);
	w.setDword(w.ensureKey('ControlSet001\\Control\\Session Manager\\Executive'), 'AdditionalCriticalWorkerThreads', 0);
	w.setDword(w.ensureKey('ControlSet001\\Control\\Session Manager\\Executive'), 'AdditionalDelayedWorkerThreads', 0);
	w.setDword(w.ensureKey('ControlSet001\\Services\\Tcpip\\Parameters'), 'DisableDHCPMediaSense', 0);
	w.setDword(w.ensureKey('ControlSet001\\Control'), 'ServicesPipeTimeout', 30000);
	w.setString(w.ensureKey('ControlSet001\\Control'), 'WaitToKillServiceTimeout', '20000', 1);
	w.setDword(w.ensureKey('ControlSet001\\Control\\PriorityControl'), 'Win32PrioritySeparation', 2);
	w.setDword(w.ensureKey('ControlSet001\\Services\\WSearch'), 'Start', 2);
	w.setDword(w.ensureKey('ControlSet001\\Services\\SysMain'), 'Start', 2);
	w.setDword(w.ensureKey('ControlSet001\\Services\\DiagTrack'), 'Start', 2);

	const bootHive = new BootHive(bytes);
	const cs = bootHive.subkey(bootHive.rootCell, 'ControlSet001');
	const res = applyParallelStartupBootHive(bootHive, cs);
	assert.equal(res.bootExecuteCleared, true);
	assert.ok(res.disabledServices.includes('WSearch'));
	assert.ok(res.disabledServices.includes('SysMain'));
	assert.ok(res.disabledServices.includes('DiagTrack'));
	assert.equal(
		hiveDword(bootHive.value(bootHive.path(cs, 'Control', 'Session Manager', 'Executive'), 'AdditionalCriticalWorkerThreads')),
		4,
	);
	assert.equal(
		hiveDword(bootHive.value(bootHive.path(cs, 'Control', 'PriorityControl'), 'Win32PrioritySeparation')),
		0x26,
	);
	assert.equal(
		hiveString(bootHive.value(bootHive.path(cs, 'Control'), 'WaitToKillServiceTimeout')),
		'1000',
	);
	assert.deepEqual(checkHive(new RegistryHive(bytes)), []);
});

test('applyParallelStartupSoftwareHive writes all Explorer Serialize, Winlogon, Policies and BootOptimize keys', () => {
	const base = buildSystemDriverHive();
	const bytes = new Uint8Array(0x1000 + 0x4000);
	bytes.set(base);
	new DataView(bytes.buffer).setUint32(0x1fc, baseBlockChecksum(bytes), true);

	const hive = new RegistryHive(bytes);
	const writer = new HiveWriter(hive);
	const res = applyParallelStartupSoftwareHive(hive, writer);
	assert.equal(res.dwordsApplied, PARALLEL_STARTUP_SOFTWARE_DWORDS.length);
	assert.equal(res.stringsApplied, PARALLEL_STARTUP_SOFTWARE_STRINGS.length);
	assert.equal(res.driverPopupsApplied, DRIVER_POPUP_SOFTWARE_DWORDS.length);

	assert.equal(hive.getDword('Microsoft\\Windows\\CurrentVersion\\Explorer\\Serialize', 'StartupDelayInMSec'), 0);
	assert.equal(hive.getDword('Microsoft\\Windows NT\\CurrentVersion\\Winlogon', 'SyncForegroundPolicy'), 0);
	assert.equal(hive.getString('Microsoft\\Windows NT\\CurrentVersion\\Winlogon', 'AutoAdminLogon'), '1');
	assert.equal(hive.getDword('Microsoft\\Windows NT\\CurrentVersion\\Winlogon', 'DisableFirstRunCustomize'), 1);
	assert.equal(hive.getDword('Microsoft\\Windows\\CurrentVersion\\Policies\\System', 'EnableFirstLogonAnimation'), 0);
	assert.equal(hive.getDword('Microsoft\\Windows\\CurrentVersion\\Policies\\System', 'DelayedDesktopSwitchTimeout'), 0);
	assert.equal(hive.getDword('Microsoft\\Windows\\CurrentVersion\\Policies\\System', 'VerboseStatus'), 0);
	assert.equal(hive.getDword('Policies\\Microsoft\\Windows\\System', 'EnableLogonScriptDelay'), 0);
	assert.equal(hive.getDword('Policies\\Microsoft\\Windows\\System', 'RunLogonScriptSync'), 0);
	assert.equal(hive.getDword('Policies\\Microsoft\\Windows\\System', 'AsyncScriptDelay'), 0);
	assert.equal(hive.getString('Microsoft\\Dfrg\\BootOptimizeFunction', 'Enable'), 'N');
	assert.deepEqual(checkHive(hive), []);
});

test('augmentParallelBootOptions always enables /FASTDETECT and matches /NUMPROC to SMP cpuCount', () => {
	assert.equal(augmentParallelBootOptions('/noexecute=optin', 1), '/noexecute=optin /FASTDETECT');
	assert.equal(augmentParallelBootOptions('/noexecute=optin /fastdetect', 4), '/noexecute=optin /fastdetect /NUMPROC=4');
	assert.equal(augmentParallelBootOptions('/fastdetect /numproc=1', 8), '/fastdetect /NUMPROC=8');
	assert.equal(augmentParallelBootOptions('/onecpu', 4), '/onecpu /FASTDETECT');
	assert.equal(
		kernelLoadOptions(augmentParallelBootOptions('/noexecute=optin', 4)),
		'NOEXECUTE=OPTIN  FASTDETECT  NUMPROC=4',
	);
});

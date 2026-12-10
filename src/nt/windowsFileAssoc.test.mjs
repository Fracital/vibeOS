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

const { NtRegistry } = await import('./registry.ts');
const { RegValueType } = await import('./types.ts');
const {
	extractWindowsExtension,
	isWindowsDrivePath,
	parseWindowsDriveContext,
	queryWindowsFileAssociations,
	windowsRecommendedAppToAppInfo,
} = await import('./windowsFileAssoc.ts');

test('parseWindowsDriveContext recognizes /mnt/vm and prefix paths', () => {
	const vmCtx = parseWindowsDriveContext('file:///mnt/vm/vibedos-winnt4/WINNT/notepad.exe');
	assert.deepEqual(vmCtx, {
		kind: 'vm',
		vmId: 'vibedos-winnt4',
		osId: 'winnt4',
		relPath: '/WINNT/notepad.exe',
		winPath: 'C:\\WINNT\\notepad.exe',
	});

	const prefixCtx = parseWindowsDriveContext('/home/user/.vibedos/prefixes/winxp/drive_c/WINDOWS/regedit.exe');
	assert.deepEqual(prefixCtx, {
		kind: 'prefix',
		osId: 'winxp',
		relPath: '/WINDOWS/regedit.exe',
		winPath: 'C:\\WINDOWS\\regedit.exe',
	});

	assert.equal(isWindowsDrivePath('/mnt/vm/vibedos-winxp/readme.txt'), true);
	assert.equal(isWindowsDrivePath('/home/user/Documents/notes.txt'), false);
	assert.equal(extractWindowsExtension('/mnt/vm/vibedos-winnt4/WINNT/NOTEPAD.EXE'), '.exe');
});

test('NtRegistry lookup resolves HKCR .txt -> txtfile -> notepad.exe', () => {
	const reg = new NtRegistry();
	reg.setValue('HKCR\\.txt', '', { type: RegValueType.REG_SZ, data: 'txtfile' });
	reg.setValue('HKCR\\txtfile\\shell\\open\\command', '', {
		type: RegValueType.REG_EXPAND_SZ,
		data: 'notepad.exe %1',
	});

	const recs = queryWindowsFileAssociations('/mnt/vm/vibedos-winnt4/readme.txt', {
		registry: reg,
		existingExePaths: ['/WINNT/system32/notepad.exe', '/Program Files/Windows NT/Accessories/wordpad.exe'],
	});

	assert.ok(recs.length >= 1);
	assert.equal(recs[0].id, 'vibedos-win-notepad');
	assert.equal(recs[0].exeName, 'notepad.exe');
	assert.equal(recs[0].exeRelPath, '/WINNT/system32/notepad.exe');
	assert.equal(recs[0].isDefault, true);
	assert.equal(recs[0].source, 'registry');
	assert.equal(recs[0].progId, 'txtfile');

	const appInfo = windowsRecommendedAppToAppInfo(recs[0]);
	assert.equal(appInfo.name, 'Notepad (Windows via vibeDOS)');
	assert.equal(
		appInfo.commandline,
		'vibeos-open vibedos --vm-app notepad.exe --exe-rel /WINNT/system32/notepad.exe %F',
	);
	assert.equal(appInfo.shouldShow, true);
	assert.equal(appInfo.thunarShouldShow, true);
});

test('NtRegistry lookup resolves HKCR .exe -> exefile -> "%1" %* -> vibeDOS #1', () => {
	const reg = new NtRegistry();
	reg.setValue('HKCR\\.exe', '', { type: RegValueType.REG_SZ, data: 'exefile' });
	reg.setValue('HKCR\\exefile\\shell\\open\\command', '', {
		type: RegValueType.REG_SZ,
		data: '"%1" %*',
	});

	const recs = queryWindowsFileAssociations('/mnt/vm/vibedos-winnt4/WINNT/notepad.exe', {
		registry: reg,
		osId: 'winnt4',
		vmId: 'vibedos-winnt4',
	});

	assert.ok(recs.length >= 1);
	assert.equal(recs[0].id, 'vibedos');
	assert.equal(recs[0].appId, 'vibedos');
	assert.equal(recs[0].isDefault, true);
	assert.equal(recs[0].source, 'registry');
	assert.equal(recs[0].progId, 'exefile');

	const appInfo = windowsRecommendedAppToAppInfo(recs[0]);
	assert.equal(appInfo.id, 'vibeos-vibedos.desktop');
	assert.equal(appInfo.commandline, 'vibeos-open vibedos %F');
});

test('HKCU FileExts UserChoice overrides HKCR default and resolves Paint.Picture -> mspaint.exe', () => {
	const reg = new NtRegistry();
	reg.setValue('HKCR\\.bmp', '', { type: RegValueType.REG_SZ, data: 'OtherViewer' });
	reg.setValue('HKCR\\OtherViewer\\shell\\open\\command', '', {
		type: RegValueType.REG_SZ,
		data: 'iexplore.exe "%1"',
	});
	reg.setValue(
		'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.bmp\\UserChoice',
		'ProgId',
		{ type: RegValueType.REG_SZ, data: 'Paint.Picture' },
	);
	reg.setValue('HKCR\\Paint.Picture\\shell\\open\\command', '', {
		type: RegValueType.REG_EXPAND_SZ,
		data: 'C:\\Windows\\System32\\mspaint.exe "%1"',
	});

	const recs = queryWindowsFileAssociations('/mnt/vm/vibedos-winxp/WINDOWS/winnt.bmp', {
		registry: reg,
		existingExePaths: ['/WINDOWS/system32/mspaint.exe'],
	});

	assert.ok(recs.length >= 2);
	assert.equal(recs[0].id, 'vibedos-win-mspaint');
	assert.equal(recs[0].exeName, 'mspaint.exe');
	assert.equal(recs[0].exeRelPath, '/WINDOWS/system32/mspaint.exe');
	assert.equal(recs[0].isDefault, true);
	assert.equal(recs[0].source, 'registry');
	assert.equal(recs[0].progId, 'Paint.Picture');
	assert.equal(recs[1].exeName, 'iexplore.exe');
	assert.equal(recs[1].isDefault, false);
});

test('HKLM\\Software\\Classes and OpenWithList entries are discovered', () => {
	const reg = new NtRegistry();
	reg.setValue('HKLM\\Software\\Classes\\.customdoc', '', {
		type: RegValueType.REG_SZ,
		data: 'CustomDocFile',
	});
	reg.setValue('HKLM\\Software\\Classes\\CustomDocFile\\shell\\open\\command', '', {
		type: RegValueType.REG_SZ,
		data: '"C:\\Program Files\\Windows NT\\Accessories\\wordpad.exe" "%1"',
	});
	reg.setValue(
		'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.customdoc\\OpenWithList',
		'a',
		{ type: RegValueType.REG_SZ, data: 'notepad.exe' },
	);
	reg.setValue(
		'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.customdoc\\OpenWithList',
		'MRUList',
		{ type: RegValueType.REG_SZ, data: 'a' },
	);

	const recs = queryWindowsFileAssociations('report.customdoc', { registry: reg });
	assert.equal(recs[0].id, 'vibedos-win-wordpad');
	assert.equal(recs[0].isDefault, true);
	assert.equal(recs[1].id, 'vibedos-win-notepad');
	assert.equal(recs[1].isDefault, false);
});

test('vibeDOS is always #1 for .exe/.com/.bat/.cmd/.scr/.cpl/.msi even without registry', () => {
	for (const file of [
		'/mnt/vm/vibedos-winnt4/WINNT/notepad.exe',
		'/mnt/vm/vibedos-win98/AUTOEXEC.BAT',
		'/mnt/vm/vibedos-winxp/setup.msi',
		'/mnt/vm/vibedos-win2k/WINNT/system32/desk.cpl',
		'/mnt/vm/vibedos-winxp/WINDOWS/system32/sspipes.scr',
	]) {
		const recs = queryWindowsFileAssociations(file);
		assert.ok(recs.length >= 1, `expected recommendations for ${file}`);
		assert.equal(recs[0].id, 'vibedos', `expected vibeDOS #1 for ${file}`);
		assert.equal(recs[0].isDefault, true);
	}
});

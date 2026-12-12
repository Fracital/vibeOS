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
const { ServiceControlManager, ServiceState } = await import('./services.ts');
const { CmdProcessor, MemoryCmdFs, MemoryProcessTable } = await import('./cmdProcessor.ts');
const {
	CFB_SIGNATURE,
	MSCF_SIGNATURE,
	MsiExecEngine,
	MsiExitCode,
	buildSyntheticCab,
	buildSyntheticCfb,
	buildSyntheticMsi,
	decodeMsiStreamName,
	encodeMsiStreamName,
	parseCab,
	parseCfb,
	parseMsiCommandLine,
	parseMsiPackage,
} = await import('./msiexec.ts');
const { EventLog, MmcHost, getMmcThemeCss, renderMmcSnapInHtml } = await import('./mmc.ts');

// Helper in-memory binary FS for msiexec tests
function createBinaryMemoryFs() {
	const files = new Map();
	const dirs = new Set(['c:\\']);
	const norm = (p) => p.trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
	return {
		files,
		exists(p) {
			const k = norm(p);
			return files.has(k) || dirs.has(k);
		},
		readBytes(p) {
			const data = files.get(norm(p));
			if (!data) throw new Error(`ENOENT: ${p}`);
			return new Uint8Array(data);
		},
		writeBytes(p, data) {
			files.set(norm(p), new Uint8Array(data));
		},
		mkdir(p) {
			dirs.add(norm(p));
		},
		unlink(p) {
			files.delete(norm(p));
		},
	};
}

// ============================================================================
// 1. cmd.exe Processor Tests
// ============================================================================

test('cmd.exe parses quotes, %VAR% expansion, chaining (&&, ||, &), pipes, and redirection (> / >>)', async () => {
	const fs = new MemoryCmdFs();
	const cmd = new CmdProcessor({ fs, cwd: 'C:\\Users\\user' });

	const r1 = await cmd.execute('set GREETING=Hello World && echo "%GREETING%" > out.txt && echo second >> out.txt');
	assert.equal(r1.exitCode, 0);
	assert.ok(r1.durationMs < 50, 'cmd execution should be fast');

	const typed = await cmd.execute('type out.txt');
	assert.equal(typed.exitCode, 0);
	assert.match(typed.stdout, /"Hello World"/);
	assert.match(typed.stdout, /second/);

	// Pipe into findstr
	const piped = await cmd.execute('type out.txt | findstr second');
	assert.equal(piped.exitCode, 0);
	assert.equal(piped.stdout.trim(), 'second');

	// || runs only when previous command fails; && skips when previous fails
	const fallback = await cmd.execute('type missing.txt || echo recovered && echo next');
	assert.equal(fallback.exitCode, 0);
	assert.match(fallback.stdout, /recovered/);
	assert.match(fallback.stdout, /next/);

	// Unconditional & runs even if left side fails
	const always = await cmd.execute('type missing.txt & echo still-here');
	assert.equal(always.exitCode, 0);
	assert.match(always.stdout, /still-here/);
});

test('cmd.exe executes .bat/.cmd scripts with @echo off, set /a, if, goto, call, rem, and exit /b', async () => {
	const fs = new MemoryCmdFs({
		'C:\\Users\\user\\present.txt': 'ok',
	});
	const cmd = new CmdProcessor({ fs, cwd: 'C:\\Users\\user' });

	const script = [
		'@echo off',
		'rem compute arithmetic and test branching',
		'set /a COUNT=3+4*2',
		'set /a COUNT+=1',
		'if exist present.txt echo FOUND_FILE',
		'if not exist nope.txt echo MISSING_OK',
		'if %COUNT%==12 goto :matched',
		'echo SHOULD_NOT_PRINT',
		':matched',
		'call :subroutine vibeOS',
		'exit /b 42',
		'echo AFTER_EXIT',
		':subroutine',
		'echo SUB:%1:%COUNT%',
		'goto :eof',
	].join('\r\n');

	const res = await cmd.executeScript(script, ['test.bat']);
	assert.equal(res.exitCode, 42);
	assert.equal(res.exited, false, 'exit /b exits batch script without exiting shell');
	assert.match(res.stdout, /FOUND_FILE/);
	assert.match(res.stdout, /MISSING_OK/);
	assert.match(res.stdout, /SUB:vibeOS:12/);
	assert.doesNotMatch(res.stdout, /SHOULD_NOT_PRINT/);
	assert.doesNotMatch(res.stdout, /AFTER_EXIT/);
});

test('cmd.exe built-ins: dir, cd, md, rd, copy, ren, del, ver, help, cls, whoami, hostname, date, time, ipconfig, systeminfo, path, start, exit', async () => {
	const fs = new MemoryCmdFs();
	const launched = [];
	const cmd = new CmdProcessor({
		fs,
		cwd: 'C:\\Users\\user',
		onLaunchApp: (target, args) => {
			launched.push({ target, args });
			return true;
		},
	});

	assert.equal((await cmd.execute('md work\\sub')).exitCode, 0);
	assert.equal((await cmd.execute('cd work')).exitCode, 0);
	assert.equal(cmd.getCwd(), 'C:\\Users\\user\\work');

	await cmd.execute('echo hello > a.txt');
	assert.equal((await cmd.execute('copy a.txt b.txt')).exitCode, 0);
	assert.equal((await cmd.execute('ren b.txt c.txt')).exitCode, 0);

	const dirRes = await cmd.execute('dir');
	assert.equal(dirRes.exitCode, 0);
	assert.match(dirRes.stdout, /a\.txt/);
	assert.match(dirRes.stdout, /c\.txt/);
	assert.match(dirRes.stdout, /<DIR>\s+sub/);

	assert.equal((await cmd.execute('del a.txt')).exitCode, 0);
	assert.equal((await cmd.execute('cd ..')).exitCode, 0);
	assert.equal((await cmd.execute('rd /s /q work')).exitCode, 0);
	assert.equal(fs.exists('C:\\Users\\user\\work'), false);

	assert.match((await cmd.execute('ver')).stdout, /Version/);
	assert.match((await cmd.execute('help')).stdout, /TASKLIST/);
	assert.equal((await cmd.execute('cls')).cleared, true);
	assert.match((await cmd.execute('whoami')).stdout, /desktop-vibeos\\user/i);
	assert.match((await cmd.execute('hostname')).stdout, /DESKTOP-VIBEOS/);
	assert.match((await cmd.execute('date /t')).stdout, /\d{2}\/\d{2}\/\d{4}/);
	assert.match((await cmd.execute('time /t')).stdout, /\d{2}:\d{2}:\d{2}/);
	assert.match((await cmd.execute('ipconfig /all')).stdout, /10\.0\.2\.15/);
	assert.match((await cmd.execute('systeminfo')).stdout, /Total Physical Memory/);
	assert.match((await cmd.execute('path')).stdout, /C:\\Windows\\System32/);

	assert.equal((await cmd.execute('start notepad.exe readme.txt')).exitCode, 0);
	assert.equal(launched.length, 1);
	assert.equal(launched[0].target, 'notepad.exe');

	const exitRes = await cmd.execute('exit 7');
	assert.equal(exitRes.exited, true);
	assert.equal(exitRes.exitCode, 7);
});

test('cmd.exe console builtins: COLOR, CLS, TITLE, MODE, CHCP, PROMPT, PAUSE, CHOICE, TIMEOUT', async () => {
	const cmd = new CmdProcessor({ cwd: 'C:\\Users\\user' });

	// Default color is 07 (#C0C0C0 on #000000)
	assert.deepEqual(cmd.getConsoleColor(), {
		attr: 0x07,
		hex: '07',
		bg: '#000000',
		fg: '#C0C0C0',
	});

	// COLOR 0A -> #00FF00 on #000000
	const c0a = await cmd.execute('color 0A');
	assert.equal(c0a.exitCode, 0);
	assert.deepEqual(c0a.color, { attr: 0x0a, hex: '0A', bg: '#000000', fg: '#00FF00' });
	assert.equal(cmd.getConsoleColor().fg, '#00FF00');
	assert.equal(cmd.getConsoleColor().bg, '#000000');

	// COLOR 1F -> #FFFFFF on #000080
	const c1f = await cmd.execute('color 1f');
	assert.equal(c1f.exitCode, 0);
	assert.deepEqual(c1f.color, { attr: 0x1f, hex: '1F', bg: '#000080', fg: '#FFFFFF' });

	// COLOR 00 (same bg == fg) sets ERRORLEVEL=1 and does NOT change colors
	const c00 = await cmd.execute('color 00');
	assert.equal(c00.exitCode, 1);
	assert.equal(c00.color, undefined);
	assert.equal(cmd.getConsoleColor().hex, '1F');
	assert.equal(cmd.getErrorLevel(), 1);

	// Bare COLOR resets to default 07
	const cReset = await cmd.execute('color');
	assert.equal(cReset.exitCode, 0);
	assert.deepEqual(cReset.color, { attr: 0x07, hex: '07', bg: '#000000', fg: '#C0C0C0' });

	// CLS sets cleared=true and exitCode=0
	const clsRes = await cmd.execute('cls');
	assert.equal(clsRes.exitCode, 0);
	assert.equal(clsRes.cleared, true);

	// TITLE updates console title
	const titleRes = await cmd.execute('title vibeOS Build Shell');
	assert.equal(titleRes.exitCode, 0);
	assert.equal(titleRes.title, 'vibeOS Build Shell');
	assert.equal(cmd.getTitle(), 'vibeOS Build Shell');

	// MODE CON COLS=100 LINES=30 updates dimensions
	const modeRes = await cmd.execute('mode con cols=100 lines=30');
	assert.equal(modeRes.exitCode, 0);
	assert.deepEqual(modeRes.dimensions, { cols: 100, lines: 30 });
	assert.deepEqual(cmd.getDimensions(), { cols: 100, lines: 30 });
	const modeQuery = await cmd.execute('mode con');
	assert.match(modeQuery.stdout, /Lines:\s+30/);
	assert.match(modeQuery.stdout, /Columns:\s+100/);

	// CHCP queries and updates codepage
	assert.match((await cmd.execute('chcp')).stdout, /Active code page: 437/);
	const chcpRes = await cmd.execute('chcp 65001');
	assert.equal(chcpRes.exitCode, 0);
	assert.equal(chcpRes.codePage, 65001);
	assert.equal(cmd.getCodePage(), 65001);
	assert.match(chcpRes.stdout, /Active code page: 65001/);
	const chcpBad = await cmd.execute('chcp 999999');
	assert.equal(chcpBad.exitCode, 1);
	assert.equal(cmd.getCodePage(), 65001);

	// PROMPT changes formatted prompt and resets on bare PROMPT
	assert.equal(cmd.formatPrompt(), 'C:\\Users\\user>');
	await cmd.execute('prompt [$N]$S$P$G');
	assert.equal(cmd.formatPrompt(), '[C] C:\\Users\\user>');
	await cmd.execute('prompt');
	assert.equal(cmd.formatPrompt(), 'C:\\Users\\user>');

	// PAUSE, CHOICE, TIMEOUT
	const pauseRes = await cmd.execute('pause');
	assert.equal(pauseRes.exitCode, 0);
	assert.match(pauseRes.stdout, /Press any key to continue/);

	const choiceRes = await cmd.execute('choice /c ABC /d B /t 5 /m "Pick one"');
	assert.equal(choiceRes.exitCode, 2);
	assert.match(choiceRes.stdout, /Pick one \[A,B,C\]\?B/);

	const timeoutRes = await cmd.execute('timeout /t 3 /nobreak');
	assert.equal(timeoutRes.exitCode, 0);
	assert.match(timeoutRes.stdout, /Waiting for 3 seconds, press CTRL\+C to quit/);

	const timeoutBad = await cmd.execute('timeout /t 100000');
	assert.equal(timeoutBad.exitCode, 1);
});

test('cmd.exe tasklist, taskkill, sc (live ServiceControlManager), and reg (live NtRegistry)', async () => {
	const scm = new ServiceControlManager({ era: 'win10' });
	scm.bootAutoStartServices();
	const registry = new NtRegistry();
	const processes = new MemoryProcessTable();
	const cmd = new CmdProcessor({ scm, registry, processes });

	// tasklist + pipe + taskkill
	const tl = await cmd.execute('tasklist | findstr explorer.exe');
	assert.equal(tl.exitCode, 0);
	assert.match(tl.stdout, /explorer\.exe/);
	assert.match(tl.stdout, /1240/);

	const tk = await cmd.execute('taskkill /pid 1240 /f');
	assert.equal(tk.exitCode, 0);
	assert.match(tk.stdout, /SUCCESS/);
	assert.equal((await cmd.execute('tasklist | findstr explorer.exe')).exitCode, 1);

	// sc queries and controls ServiceControlManager live
	const scQuery = await cmd.execute('sc query EventLog');
	assert.equal(scQuery.exitCode, 0);
	assert.match(scQuery.stdout, /SERVICE_NAME: EventLog/);
	assert.match(scQuery.stdout, /RUNNING/);

	const scStart = await cmd.execute('sc start TermService');
	assert.equal(scStart.exitCode, 0);
	assert.equal(scm.getServiceRecord('TermService')?.status.currentState, ServiceState.SERVICE_RUNNING);

	const scStop = await cmd.execute('sc stop TermService');
	assert.equal(scStop.exitCode, 0);
	assert.equal(scm.getServiceRecord('TermService')?.status.currentState, ServiceState.SERVICE_STOPPED);

	// reg add / query / delete wired to NtRegistry
	const regAdd = await cmd.execute('reg add HKCU\\Software\\VibeTest /v Build /t REG_DWORD /d 2026 /f');
	assert.equal(regAdd.exitCode, 0);
	const regQuery = await cmd.execute('reg query HKCU\\Software\\VibeTest /v Build');
	assert.equal(regQuery.exitCode, 0);
	assert.match(regQuery.stdout, /REG_DWORD/);
	assert.match(regQuery.stdout, /2026|0x7ea/i);

	const regDel = await cmd.execute('reg delete HKCU\\Software\\VibeTest /v Build /f');
	assert.equal(regDel.exitCode, 0);
	assert.equal(registry.queryValue('HKCU\\Software\\VibeTest', 'Build'), null);
});

// ============================================================================
// 2. msiexec.exe Installer Engine Tests
// ============================================================================

test('msiexec CLI flag parser handles /i, /x, /a, /qn, /qb, /l*v, TARGETDIR, and INSTALLDIR', () => {
	const installCmd = parseMsiCommandLine(
		'msiexec.exe /i "C:\\Temp\\MyApp.msi" /qn /l*v "C:\\Temp\\install.log" TARGETDIR="C:\\Apps\\MyApp" ALLUSERS=1',
	);
	assert.equal(installCmd.action, 'install');
	assert.equal(installCmd.target, 'C:\\Temp\\MyApp.msi');
	assert.equal(installCmd.uiLevel, 'none');
	assert.equal(installCmd.logFlags, '*v');
	assert.equal(installCmd.logFile, 'C:\\Temp\\install.log');
	assert.equal(installCmd.properties.TARGETDIR, 'C:\\Apps\\MyApp');
	assert.equal(installCmd.properties.ALLUSERS, '1');

	const uninstallCmd = parseMsiCommandLine('msiexec /x {1234-ABCD} /qb /norestart');
	assert.equal(uninstallCmd.action, 'uninstall');
	assert.equal(uninstallCmd.target, '{1234-ABCD}');
	assert.equal(uninstallCmd.uiLevel, 'basic');
	assert.equal(uninstallCmd.noRestart, true);

	const adminCmd = parseMsiCommandLine('msiexec /a setup.msi INSTALLDIR=D:\\Admin');
	assert.equal(adminCmd.action, 'admin');
	assert.equal(adminCmd.target, 'setup.msi');
	assert.equal(adminCmd.properties.INSTALLDIR, 'D:\\Admin');
});

test('OLE CFB reader/writer and MSCF cabinet parser round-trip synthetic .msi binaries', () => {
	// Verify MSI compressed stream name encoding/decoding
	const encoded = encodeMsiStreamName('Property', true);
	assert.equal(decodeMsiStreamName(encoded), '!Property');

	// Verify MSCF cabinet round-trip
	const cabBytes = buildSyntheticCab([
		{ name: 'hello.txt', data: new TextEncoder().encode('Hello from CAB!') },
		{ name: 'app.exe', data: new Uint8Array([0x4d, 0x5a, 0x90, 0x00]) },
	]);
	assert.deepEqual(cabBytes.subarray(0, 4), MSCF_SIGNATURE);
	const parsedCab = parseCab(cabBytes);
	assert.equal(parsedCab.header.cFiles, 2);
	assert.equal(parsedCab.folders[0].compressionName, 'NONE');
	assert.equal(new TextDecoder().decode(parsedCab.files[0].data), 'Hello from CAB!');
	assert.equal(parsedCab.files[1].name, 'app.exe');
	assert.equal(parsedCab.files[1].size, 4);

	// Verify OLE CFB round-trip
	const cfbBytes = buildSyntheticCfb({
		[encoded]: new TextEncoder().encode('ProductName=DemoApp\n'),
		'Data1.cab': cabBytes,
	});
	assert.deepEqual(cfbBytes.subarray(0, 8), CFB_SIGNATURE);
	const cfb = parseCfb(cfbBytes);
	assert.equal(cfb.header.majorVersion, 3);
	assert.equal(cfb.header.sectorSize, 512);
	assert.equal(new TextDecoder().decode(cfb.streams.get('!Property')), 'ProductName=DemoApp\n');
	assert.equal(cfb.streams.get('Data1.cab')?.length, cabBytes.length);
});

test('msiexec performs transactional install, writes log, and cleanly uninstalls (/x)', async () => {
	const fs = createBinaryMemoryFs();
	const registry = new NtRegistry();

	const msiBytes = buildSyntheticMsi({
		productCode: '{VIBE-TEST-0001}',
		productName: 'VibePad',
		productVersion: '2.1.0',
		manufacturer: 'vibeOS Labs',
		defaultInstallDir: 'C:\\Program Files\\VibePad',
		properties: {},
		files: [
			{ id: 'vibepad.exe', targetPath: 'vibepad.exe', content: 'MZ-VIBEPAD-BIN' },
			{ id: 'readme.txt', targetPath: 'docs\\readme.txt', content: 'Welcome to VibePad' },
		],
		registryEntries: [
			{
				keyPath: 'HKLM\\Software\\VibePad',
				valueName: 'InstallPath',
				type: 'REG_SZ',
				data: '[TARGETDIR]',
			},
			{
				keyPath: 'HKLM\\Software\\VibePad',
				valueName: 'VersionCode',
				type: 'REG_DWORD',
				data: 210,
			},
		],
		shortcuts: [
			{
				name: 'VibePad',
				location: 'Desktop',
				targetPath: 'vibepad.exe',
				description: 'Launch VibePad',
			},
		],
		embedCabinet: true,
	});

	// Verify parseMsiPackage reads the embedded cabinet
	const parsedPkg = parseMsiPackage(msiBytes);
	assert.equal(parsedPkg.cabinets.length, 1);
	assert.equal(parsedPkg.files.length, 2);

	fs.writeBytes('C:\\Temp\\vibepad.msi', msiBytes);
	const engine = new MsiExecEngine({ fs, registry });

	const installRes = await engine.run(
		'msiexec /i C:\\Temp\\vibepad.msi /qn /l*v C:\\Temp\\vibepad.log INSTALLDIR="C:\\Apps\\VibePad"',
	);
	assert.equal(installRes.ok, true);
	assert.equal(installRes.exitCode, MsiExitCode.ERROR_SUCCESS);
	assert.equal(installRes.installDir, 'C:\\Apps\\VibePad');
	assert.equal(fs.exists('C:\\Apps\\VibePad\\vibepad.exe'), true);
	assert.equal(fs.exists('C:\\Apps\\VibePad\\docs\\readme.txt'), true);
	assert.equal(fs.exists('C:\\Users\\user\\Desktop\\VibePad.lnk'), true);
	assert.equal(fs.exists('C:\\Temp\\vibepad.log'), true);

	assert.equal(registry.queryString('HKLM\\Software\\VibePad', 'InstallPath'), 'C:\\Apps\\VibePad');
	assert.equal(
		registry.queryString('HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{VIBE-TEST-0001}', 'DisplayName'),
		'VibePad',
	);

	// Uninstall via ProductCode
	const uninstallRes = await engine.run('msiexec /x {VIBE-TEST-0001} /qn');
	assert.equal(uninstallRes.ok, true);
	assert.equal(uninstallRes.exitCode, MsiExitCode.ERROR_SUCCESS);
	assert.equal(fs.exists('C:\\Apps\\VibePad\\vibepad.exe'), false);
	assert.equal(fs.exists('C:\\Users\\user\\Desktop\\VibePad.lnk'), false);
	assert.equal(registry.queryValue('HKLM\\Software\\VibePad', 'InstallPath'), null);
	assert.equal(
		registry.hasKey('HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{VIBE-TEST-0001}'),
		false,
	);
});

test('msiexec rolls back extracted files, registry entries, and shortcuts on mid-install failure', async () => {
	const fs = createBinaryMemoryFs();
	const registry = new NtRegistry();

	const msiBytes = buildSyntheticMsi({
		productCode: '{VIBE-ROLLBACK-0002}',
		productName: 'BrokenApp',
		productVersion: '1.0.0',
		manufacturer: 'TestCorp',
		defaultInstallDir: 'C:\\Program Files\\BrokenApp',
		properties: {},
		files: [{ id: 'app.bin', targetPath: 'app.bin', content: 'BINARY' }],
		registryEntries: [
			{
				keyPath: 'HKLM\\Software\\BrokenApp',
				valueName: 'Enabled',
				type: 'REG_DWORD',
				data: 1,
			},
		],
		shortcuts: [{ name: 'BrokenApp', location: 'Desktop', targetPath: 'app.bin' }],
	});

	fs.writeBytes('C:\\Temp\\broken.msi', msiBytes);
	const engine = new MsiExecEngine({
		fs,
		registry,
		onStep: (step) => {
			if (step === 'registerUninstall') {
				throw new Error('Simulated disk full during Uninstall registration');
			}
		},
	});

	const res = await engine.run('msiexec /i C:\\Temp\\broken.msi /qn');
	assert.equal(res.ok, false);
	assert.equal(res.exitCode, MsiExitCode.ERROR_INSTALL_FAILURE);
	assert.equal(res.rolledBack, true);
	assert.equal(fs.exists('C:\\Program Files\\BrokenApp\\app.bin'), false, 'extracted file must be rolled back');
	assert.equal(fs.exists('C:\\Users\\user\\Desktop\\BrokenApp.lnk'), false, 'shortcut must be rolled back');
	assert.equal(registry.hasKey('HKLM\\Software\\BrokenApp'), false, 'registry key must be rolled back');
});

// ============================================================================
// 3. mmc.exe Management Console Host Tests
// ============================================================================

test('mmc.exe devmgmt.msc exposes vibeOS virtual hardware devices', () => {
	const mmc = new MmcHost();
	const view = mmc.openSnapIn('devmgmt.msc');

	assert.equal(view.snapInId, 'devmgmt.msc');
	assert.equal(view.title, 'Device Manager');
	const names = view.rows.map((r) => r.cells.name).join('\n');
	assert.match(names, /CPU/i);
	assert.match(names, /PCI/i);
	assert.match(names, /Bochs SVGA/i);
	assert.match(names, /NE2000|NE2K/i);
	assert.match(names, /Sound Blaster 16|SB16/i);
	assert.match(names, /IDE/i);
	assert.match(names, /AHCI/i);
	assert.match(names, /PS\/2.*Mouse/i);
	assert.match(names, /USB HID.*Mouse/i);
	assert.match(names, /PS\/2.*Keyboard/i);
	assert.match(names, /USB HID.*Keyboard/i);
});

test('mmc.exe services.msc is backed live by ServiceControlManager and supports start/stop actions', () => {
	const scm = new ServiceControlManager({ era: 'win10' });
	scm.bootAutoStartServices();
	const mmc = new MmcHost({ scm });

	const before = mmc.openSnapIn('services.msc');
	const termRowBefore = before.rows.find((r) => r.id === 'TermService');
	assert.ok(termRowBefore);
	assert.equal(termRowBefore.cells.status, 'Stopped');

	const startAction = mmc.controlServiceAction('TermService', 'start');
	assert.equal(startAction.ok, true);

	const after = mmc.openSnapIn('services.msc');
	const termRowAfter = after.rows.find((r) => r.id === 'TermService');
	assert.equal(termRowAfter.cells.status, 'Running');
	assert.equal(scm.getServiceRecord('TermService')?.status.currentState, ServiceState.SERVICE_RUNNING);
});

test('mmc.exe eventvwr.msc is backed live by EventLog and diskmgmt.msc reports virtual volumes', () => {
	const eventLog = new EventLog('VIBE-TEST-PC', true);
	eventLog.writeEvent({
		channel: 'Application',
		level: 'Warning',
		source: 'VibeApp',
		eventId: 4001,
		taskCategory: 'Runtime',
		message: 'Test warning <script>alert(1)</script>',
	});

	const mmc = new MmcHost({ computerName: 'VIBE-TEST-PC', eventLog });
	const evView = mmc.openSnapIn('eventvwr.msc', { channel: 'Application' });
	assert.equal(evView.snapInId, 'eventvwr.msc');
	assert.ok(evView.rows.some((r) => r.cells.eventId === '4001' && r.cells.level === 'Warning'));

	const diskView = mmc.openSnapIn('diskmgmt.msc');
	assert.equal(diskView.snapInId, 'diskmgmt.msc');
	assert.ok(diskView.rows.some((r) => r.cells.volume.includes('C:')));
	assert.ok(diskView.rows.some((r) => r.cells.fileSystem === 'NTFS'));

	// Render HTML & CSS for all 4 Windows themes and verify HTML escaping
	for (const theme of ['classic', 'xp', 'win7', 'win10']) {
		const html = renderMmcSnapInHtml(evView, theme);
		const css = getMmcThemeCss(theme);
		assert.match(html, new RegExp(`mmc-theme-${theme}`));
		assert.match(css, new RegExp(`\\.mmc-theme-${theme}`));
		assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/, 'dynamic content must be HTML-escaped');
		assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
	}
});

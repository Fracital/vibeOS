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
	WINLOGON_ERAS,
	WLX_SAS_ACTION_LOCK_WKSTA,
	WLX_SAS_ACTION_LOGOFF,
	WLX_SAS_ACTION_LOGON,
	WLX_SAS_ACTION_NONE,
	WLX_SAS_ACTION_SHUTDOWN_POWER_OFF,
	WLX_SAS_ACTION_TASKLIST,
	WLX_SAS_ACTION_UNLOCK_WKSTA,
	WLX_SAS_TYPE_CTRL_ALT_DEL,
	UOI_FLAGS,
	UOI_NAME,
	UOI_TYPE,
	WindowStationManager,
	WinlogonSessionController,
	createWinlogonController,
	getWinlogonEraProfile,
} = await import('./winlogon.ts');

const { NtKernel } = await import('../ntoskrnl.ts');
const { GuestMemory } = await import('./memory.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { X86Cpu } = await import('./cpu.ts');
const { Win32HleSubsystem } = await import('./win32Hle.ts');

test('WindowStationManager creates WinSta0 with Winlogon, Default, and Screen-saver desktops and switches cleanly', () => {
	const switches = [];
	const mgr = new WindowStationManager({
		initialDesktop: 'Winlogon',
		onDesktopSwitch: (next, prev) => {
			switches.push(`${prev?.name ?? 'none'}->${next.name}`);
		},
	});

	const winsta0 = mgr.openWindowStation('WinSta0');
	assert.ok(winsta0 && winsta0 === mgr.getWinSta0Handle());
	assert.equal(mgr.getCurrentDesktop().name, 'Winlogon');

	const defaultDesk = mgr.openDesktop('Default');
	const saverDesk = mgr.openDesktop('Screen-saver');
	assert.ok(defaultDesk && saverDesk);

	assert.equal(mgr.switchDesktop(defaultDesk), true);
	assert.equal(mgr.getCurrentDesktop().name, 'Default');
	assert.equal(mgr.switchDesktop(saverDesk), true);
	assert.equal(mgr.getCurrentDesktop().name, 'Screen-saver');
	assert.deepEqual(switches, ['Winlogon->Default', 'Default->Screen-saver']);

	const customDesk = mgr.createDesktop('SandboxDesk');
	assert.ok(customDesk);
	assert.equal(mgr.getObjectInfo(customDesk)?.name, 'SandboxDesk');
	assert.equal(mgr.getObjectInfo(customDesk)?.typeName, 'Desktop');
	assert.equal(mgr.getObjectInfo(winsta0)?.name, 'WinSta0');
	assert.equal(mgr.getObjectInfo(winsta0)?.typeName, 'WindowStation');

	assert.equal(mgr.switchDesktop(customDesk), true);
	// Active custom desktop cannot be destroyed while displayed
	assert.equal(mgr.closeDesktop(customDesk), false);

	assert.equal(mgr.switchDesktop(defaultDesk), true);
	assert.equal(mgr.closeDesktop(customDesk), true);
	assert.equal(mgr.openDesktop('SandboxDesk'), null);
});

test('WinlogonSessionController runs full ReactOS/LibreNT lifecycle: init -> logon -> SAS -> lock -> unlock -> logoff -> shutdown', () => {
	const states = [];
	const launched = [];
	let taskMgrOpened = 0;
	let lockedCount = 0;
	let unlockedCount = 0;
	let loggedOffCount = 0;
	let shutdownCode = 0;

	const wlx = createWinlogonController({
		era: 'winxp',
		username: 'Alice',
		domain: 'VIBEOS-XP',
		callbacks: {
			onStateChange: (next, prev) => {
				states.push(`${prev}->${next}`);
			},
			onLaunchProcess: (exe) => {
				launched.push(exe);
			},
			onOpenTaskManager: () => {
				taskMgrOpened += 1;
			},
			onLock: () => {
				lockedCount += 1;
			},
			onUnlock: () => {
				unlockedCount += 1;
			},
			onLogoff: () => {
				loggedOffCount += 1;
			},
			onShutdown: (code) => {
				shutdownCode = code;
			},
		},
	});

	assert.equal(wlx.getState(), 'INITIALIZING');

	// 1. Initialize without autoLogon -> LOGGED_OFF on WinSta0\Winlogon
	const init = wlx.WlxInitialize({ autoLogon: false });
	assert.equal(init.state, 'LOGGED_OFF');
	assert.equal(init.activeDesktopName, 'Winlogon');
	assert.equal(init.session, null);

	// 2. Logon via WlxLoggedOutSAS -> LOGGING_ON -> LOGGED_ON on WinSta0\Default
	const logon = wlx.WlxLoggedOutSAS(WLX_SAS_TYPE_CTRL_ALT_DEL, { username: 'Alice' });
	assert.equal(logon.action, WLX_SAS_ACTION_LOGON);
	assert.equal(logon.state, 'LOGGED_ON');
	assert.equal(logon.activeDesktopName, 'Default');
	assert.equal(logon.session?.username, 'Alice');
	assert.deepEqual(launched, ['userinit.exe', 'explorer.exe']);

	// 3. SAS while logged on (Ctrl+Alt+Del) -> switches to WinSta0\Winlogon
	const sas = wlx.WlxLoggedOnSAS(WLX_SAS_TYPE_CTRL_ALT_DEL);
	assert.equal(sas.action, WLX_SAS_ACTION_NONE);
	assert.equal(sas.activeDesktopName, 'Winlogon');
	assert.equal(wlx.isSasDialogOpen(), true);
	assert.ok(sas.availableOptions?.includes('lock'));
	assert.ok(sas.availableOptions?.includes('taskmgr'));

	// 4. Task Manager from SAS -> switches back to Default
	const tm = wlx.executeSasOption('taskmgr');
	assert.equal(tm.action, WLX_SAS_ACTION_TASKLIST);
	assert.equal(tm.activeDesktopName, 'Default');
	assert.equal(taskMgrOpened, 1);

	// 5. Lock workstation -> LOCKED on WinSta0\Winlogon
	wlx.WlxLoggedOnSAS(WLX_SAS_TYPE_CTRL_ALT_DEL);
	const lockRes = wlx.executeSasOption('lock');
	assert.equal(lockRes.action, WLX_SAS_ACTION_LOCK_WKSTA);
	assert.equal(wlx.getState(), 'LOCKED');
	assert.equal(wlx.windowStations.getCurrentDesktop().name, 'Winlogon');
	assert.equal(lockedCount, 1);

	// 6. Unlock workstation -> LOGGED_ON on WinSta0\Default
	const unlockRes = wlx.WlxWkstaLockedSAS(WLX_SAS_TYPE_CTRL_ALT_DEL);
	assert.equal(unlockRes.action, WLX_SAS_ACTION_UNLOCK_WKSTA);
	assert.equal(wlx.getState(), 'LOGGED_ON');
	assert.equal(wlx.windowStations.getCurrentDesktop().name, 'Default');
	assert.equal(unlockedCount, 1);

	// 7. Log off -> LOGGING_OFF -> LOGGED_OFF on WinSta0\Winlogon
	const logoffRes = wlx.WlxLogoff();
	assert.equal(logoffRes.action, WLX_SAS_ACTION_LOGOFF);
	assert.equal(wlx.getState(), 'LOGGED_OFF');
	assert.equal(wlx.getSession(), null);
	assert.equal(wlx.windowStations.getCurrentDesktop().name, 'Winlogon');
	assert.equal(loggedOffCount, 1);

	// 8. Shut down -> SHUTTING_DOWN on WinSta0\Winlogon
	const shutRes = wlx.WlxShutdown(WLX_SAS_ACTION_SHUTDOWN_POWER_OFF);
	assert.equal(shutRes.action, WLX_SAS_ACTION_SHUTDOWN_POWER_OFF);
	assert.equal(wlx.getState(), 'SHUTTING_DOWN');
	assert.equal(wlx.windowStations.getCurrentDesktop().name, 'Winlogon');
	assert.equal(shutdownCode, WLX_SAS_ACTION_SHUTDOWN_POWER_OFF);

	assert.deepEqual(states, [
		'INITIALIZING->LOGGED_OFF',
		'LOGGED_OFF->LOGGING_ON',
		'LOGGING_ON->LOGGED_ON',
		'LOGGED_ON->LOCKED',
		'LOCKED->LOGGED_ON',
		'LOGGED_ON->LOGGING_OFF',
		'LOGGING_OFF->LOGGED_OFF',
		'LOGGED_OFF->SHUTTING_DOWN',
	]);
});

test('zero-lag fastAutoLogon enters WinSta0\\Default synchronously across all 11 Windows eras', () => {
	assert.deepEqual(WINLOGON_ERAS, [
		'win31',
		'win95',
		'win98',
		'winme',
		'winnt4',
		'win2k',
		'winxp',
		'win7',
		'win81',
		'win10',
		'win11',
	]);

	for (const era of WINLOGON_ERAS) {
		const profile = getWinlogonEraProfile(era);
		const ctrl = new WinlogonSessionController({ era });
		const res = ctrl.fastAutoLogon();
		assert.equal(res.state, 'LOGGED_ON', `era ${era} should be LOGGED_ON`);
		assert.equal(res.activeDesktopName, 'Default', `era ${era} should land on Default`);
		assert.ok(res.session, `era ${era} should have an active session`);
		if (era === 'win31') {
			assert.equal(profile.shellExecutable, 'progman.exe');
			assert.deepEqual(res.session.launchedChain, ['progman.exe']);
		} else if (era === 'win95' || era === 'win98' || era === 'winme') {
			assert.equal(profile.shellExecutable, 'explorer.exe');
			assert.deepEqual(res.session.launchedChain, ['explorer.exe']);
		} else {
			assert.equal(profile.shellExecutable, 'explorer.exe');
			assert.deepEqual(res.session.launchedChain, ['userinit.exe', 'explorer.exe']);
		}
	}
});

test('Win32HleSubsystem exposes upgraded user32/advapi32/userenv/wtsapi32 session APIs', async () => {
	const kernel = new NtKernel();
	const mem = new GuestMemory();
	const imports = new HleImportRegistry();
	const cpu = new X86Cpu(mem);
	let locked = false;

	const hle = new Win32HleSubsystem(kernel, mem, imports, {
		callbacks: {
			onLockWorkStation: () => {
				locked = true;
			},
		},
	});

	async function callStdcall(dll, fn, args = []) {
		const thunk = imports.register(dll, fn).thunkAddr;
		const retAddr = 0x0040_1234;
		let sp = 0x001f_f000;
		for (let i = args.length - 1; i >= 0; i--) {
			sp -= 4;
			mem.writeU32(sp, args[i] >>> 0);
		}
		sp -= 4;
		mem.writeU32(sp, retAddr);
		cpu.esp = sp;
		cpu.eip = thunk;
		await hle.dispatch(cpu, thunk);
		assert.equal(cpu.eip >>> 0, retAddr, `${dll}!${fn} should return cleanly`);
		return cpu.eax >>> 0;
	}

	// 1. Window Station & Desktop APIs
	const winsta = await callStdcall('user32.dll', 'GetProcessWindowStation', []);
	assert.equal(winsta, hle.windowStations.getWinSta0Handle());

	const deskNamePtr = mem.heapAlloc(64, true);
	mem.writeWString(deskNamePtr, 'MyTestDesk');
	const newDesk = await callStdcall('user32.dll', 'CreateDesktopW', [deskNamePtr, 0, 0, 0, 0x000f_01ff, 0]);
	assert.ok(newDesk !== 0);
	assert.equal(await callStdcall('user32.dll', 'SwitchDesktop', [newDesk]), 1);
	assert.equal(hle.windowStations.getCurrentDesktop().name, 'MyTestDesk');

	const infoBuf = mem.heapAlloc(128, true);
	const neededPtr = mem.heapAlloc(4, true);
	assert.equal(
		await callStdcall('user32.dll', 'GetUserObjectInformationW', [newDesk, UOI_NAME, infoBuf, 128, neededPtr]),
		1,
	);
	assert.equal(mem.readWString(infoBuf), 'MyTestDesk');
	assert.equal(
		await callStdcall('user32.dll', 'GetUserObjectInformationW', [newDesk, UOI_TYPE, infoBuf, 128, neededPtr]),
		1,
	);
	assert.equal(mem.readWString(infoBuf), 'Desktop');
	assert.equal(
		await callStdcall('user32.dll', 'GetUserObjectInformationW', [newDesk, UOI_FLAGS, infoBuf, 12, neededPtr]),
		1,
	);

	// 2. LockWorkStation & ShutdownBlockReason
	assert.equal(await callStdcall('user32.dll', 'LockWorkStation', []), 1);
	assert.equal(locked, true);
	const reasonPtr = mem.heapAlloc(64, true);
	mem.writeWString(reasonPtr, 'Saving project');
	assert.equal(await callStdcall('user32.dll', 'ShutdownBlockReasonCreate', [0x1234, reasonPtr]), 1);
	assert.equal(await callStdcall('user32.dll', 'ShutdownBlockReasonDestroy', [0x1234]), 1);

	// 3. advapi32 LogonUserW & AbortSystemShutdownW
	const phToken = mem.heapAlloc(4, true);
	assert.equal(await callStdcall('advapi32.dll', 'LogonUserW', [0, 0, 0, 2, 0, phToken]), 1);
	const token = mem.readU32(phToken);
	assert.ok(token !== 0);
	assert.equal(await callStdcall('advapi32.dll', 'AbortSystemShutdownW', [0]), 1);

	// 4. userenv LoadUserProfileW & UnloadUserProfile
	const profileInfo = mem.heapAlloc(32, true);
	mem.writeU32(profileInfo, 32);
	assert.equal(await callStdcall('userenv.dll', 'LoadUserProfileW', [token, profileInfo]), 1);
	const hProfile = mem.readU32(profileInfo + 28);
	assert.equal(hProfile, 0x8000_0001);
	assert.equal(await callStdcall('userenv.dll', 'UnloadUserProfile', [token, hProfile]), 1);

	// 5. wtsapi32 WTSEnumerateSessionsW & WTSRegisterSessionNotification
	const ppSessions = mem.heapAlloc(4, true);
	const pCount = mem.heapAlloc(4, true);
	assert.equal(await callStdcall('wtsapi32.dll', 'WTSEnumerateSessionsW', [0, 0, 1, ppSessions, pCount]), 1);
	assert.equal(mem.readU32(pCount), 2);
	const sessArr = mem.readU32(ppSessions);
	assert.equal(mem.readU32(sessArr), 0);
	assert.equal(mem.readWString(mem.readU32(sessArr + 4)), 'Services');
	assert.equal(mem.readU32(sessArr + 12), 1);
	assert.equal(mem.readWString(mem.readU32(sessArr + 16)), 'Console');
	assert.equal(mem.readU32(sessArr + 20), 0); // WTS_ACTIVE
	await callStdcall('wtsapi32.dll', 'WTSFreeMemory', [sessArr]);
	assert.equal(await callStdcall('wtsapi32.dll', 'WTSRegisterSessionNotification', [0x1234, 0]), 1);
	assert.equal(await callStdcall('wtsapi32.dll', 'WTSUnRegisterSessionNotification', [0x1234]), 1);
});

test('WlxInitializeParallel overlaps session init with importPrefetch DLL/font warming before explorer.exe launches', async () => {
	const timeline = [];
	const resolvedAssets = [];
	let sessionInitActive = false;
	let prefetchOverlappedSessionInit = false;

	const wlx = new WinlogonSessionController({
		era: 'win11',
		username: 'vida',
		callbacks: {
			onLaunchProcess: (exe) => {
				timeline.push(`launch:${exe}`);
			},
		},
	});

	const res = await wlx.fastAutoLogonParallel({
		onSessionInit: async () => {
			sessionInitActive = true;
			timeline.push('sessionInit:start');
			await new Promise((r) => setTimeout(r, 15));
			timeline.push('sessionInit:end');
			sessionInitActive = false;
		},
		prefetch: {
			resolve: async (assetName) => {
				await new Promise((r) => setTimeout(r, 8));
				if (sessionInitActive) prefetchOverlappedSessionInit = true;
				resolvedAssets.push(assetName);
				return new Uint8Array([0x4d, 0x5a, 0x90, 0x00]);
			},
		},
	});

	assert.equal(res.state, 'LOGGED_ON');
	assert.equal(res.activeDesktopName, 'Default');
	assert.equal(prefetchOverlappedSessionInit, true, 'import/font prefetch should overlap sessionInit');
	assert.ok(res.prefetchResult, 'prefetchResult should be populated');
	assert.ok(res.prefetchResult.warmedDlls.includes('explorer.exe'));
	assert.ok(res.prefetchResult.warmedFonts.includes('segoeui.ttf'));
	assert.equal(res.prefetchResult.missing.length, 0);
	assert.equal(resolvedAssets.length, res.prefetchResult.files.size);

	// Explorer and userinit must launch after session init + prefetch have completed.
	const sessionEndIdx = timeline.indexOf('sessionInit:end');
	const userinitIdx = timeline.indexOf('launch:userinit.exe');
	const explorerIdx = timeline.indexOf('launch:explorer.exe');
	assert.ok(sessionEndIdx >= 0 && userinitIdx > sessionEndIdx && explorerIdx > userinitIdx);

	assert.equal(res.bootMetrics.overlappedPrefetch, true);
	assert.ok((res.bootMetrics.prefetchedAssets ?? 0) >= 8);
	assert.ok((res.bootMetrics.phases?.length ?? 0) === 3);
	assert.deepEqual(
		res.bootMetrics.phases?.map((p) => p.phase),
		['sessionInit', 'importAndFontPrefetch', 'activateUserShell'],
	);
});

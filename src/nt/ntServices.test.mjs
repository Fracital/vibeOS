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
const { RegValueType, NtStatus } = await import('./types.ts');
const {
	ServiceControlManager,
	ServiceState,
	ServiceType,
	ServiceStartType,
	ServiceErrorControl,
	ServiceControl,
	ServiceAccept,
	ScmAccess,
	ServiceAccess,
	ScmError,
	SERVICE_GROUP_ORDER,
} = await import('./services.ts');
const { SvchostManager, SVCHOST_DEFAULT_GROUPS } = await import('./svchost.ts');
const {
	LocalSecurityAuthority,
	WellKnownSids,
	SidNameUse,
	TokenInformationClass,
	PrivilegeAttributes,
	LogonType,
} = await import('./lsass.ts');
const { runUserinit, RUN_REGISTRY_KEYS } = await import('./userinit.ts');

test('SCM pre-populates authentic era services including UxSms on Win7 only', () => {
	const win2k = new ServiceControlManager({ era: 'win2k' });
	const winxp = new ServiceControlManager({ era: 'winxp' });
	const win7 = new ServiceControlManager({ era: 'win7' });
	const win10 = new ServiceControlManager({ era: 'win10' });
	const win11 = new ServiceControlManager({ era: 'win11' });

	assert.equal(win2k.getServiceRecord('DcomLaunch'), null);
	assert.notEqual(win2k.getServiceRecord('RpcSs'), null);
	assert.notEqual(win2k.getServiceRecord('PlugPlay'), null);
	assert.notEqual(win2k.getServiceRecord('EventLog'), null);
	assert.notEqual(win2k.getServiceRecord('SamSs'), null);

	assert.notEqual(winxp.getServiceRecord('DcomLaunch'), null);
	assert.notEqual(winxp.getServiceRecord('Themes'), null);
	assert.notEqual(winxp.getServiceRecord('AudioSrv'), null);
	assert.equal(winxp.getServiceRecord('UxSms'), null);
	assert.equal(winxp.getServiceRecord('Appinfo'), null);

	assert.notEqual(win7.getServiceRecord('UxSms'), null);
	assert.notEqual(win7.getServiceRecord('Appinfo'), null);
	assert.equal(win10.getServiceRecord('UxSms'), null);
	assert.equal(win11.getServiceRecord('UxSms'), null);
	assert.notEqual(win11.getServiceRecord('Appinfo'), null);
	assert.notEqual(win11.getServiceRecord('TermService'), null);
});

test('SCM boots auto-start services in dependency and ServiceGroupOrder order', () => {
	const scm = new ServiceControlManager({ era: 'win7' });
	assert.ok(SERVICE_GROUP_ORDER.includes('COM Infrastructure'));
	assert.ok(SERVICE_GROUP_ORDER.includes('Event Log'));

	const report = scm.bootAutoStartServices();
	assert.equal(report.failed.length, 0);

	const idx = (name) => report.started.indexOf(name);
	assert.ok(idx('DcomLaunch') >= 0);
	assert.ok(idx('RpcSs') > idx('DcomLaunch'), 'RpcSs must start after DcomLaunch');
	assert.ok(idx('Themes') > idx('RpcSs'), 'Themes must start after RpcSs');
	assert.ok(idx('UxSms') > idx('Themes'), 'UxSms must start after Themes');
	assert.ok(idx('Dhcp') > idx('EventLog'), 'Dhcp must start after EventLog');
	assert.ok(idx('Dnscache') > idx('Dhcp'), 'Dnscache must start after Dhcp');
	assert.ok(idx('AudioSrv') > idx('RpcSs'), 'AudioSrv must start after RpcSs');
	assert.ok(idx('AudioSrv') > idx('PlugPlay'), 'AudioSrv must start after PlugPlay');

	// Demand-start services stay stopped until explicitly started.
	assert.equal(scm.getServiceRecord('Appinfo')?.status.currentState, ServiceState.SERVICE_STOPPED);
	assert.equal(scm.getServiceRecord('TermService')?.status.currentState, ServiceState.SERVICE_STOPPED);
});

test('SCM handle lifecycle, state machine, pause/continue, create/delete, and dependency guards', () => {
	const scm = new ServiceControlManager({ era: 'win10' });
	const hScm = scm.openSCManager(null, null, ScmAccess.SC_MANAGER_ALL_ACCESS);
	assert.equal(hScm.ok, true);

	// Starting Dnscache automatically starts EventLog and Dhcp first.
	const hDns = scm.openService(hScm.value, 'Dnscache', ServiceAccess.SERVICE_ALL_ACCESS);
	assert.equal(hDns.ok, true);
	const startRes = scm.startService(hDns.value);
	assert.equal(startRes.ok, true);
	assert.equal(startRes.value.currentState, ServiceState.SERVICE_RUNNING);

	const dnsRec = scm.getServiceRecord('Dnscache');
	assert.deepEqual(dnsRec.stateHistory, [
		ServiceState.SERVICE_STOPPED,
		ServiceState.SERVICE_START_PENDING,
		ServiceState.SERVICE_RUNNING,
	]);
	assert.equal(scm.getServiceRecord('EventLog')?.status.currentState, ServiceState.SERVICE_RUNNING);
	assert.equal(scm.getServiceRecord('Dhcp')?.status.currentState, ServiceState.SERVICE_RUNNING);

	// Cannot stop Dhcp while Dnscache depends on it and is running.
	const hDhcp = scm.openService(hScm.value, 'Dhcp', ServiceAccess.SERVICE_ALL_ACCESS);
	const stopDhcpBlocked = scm.controlService(hDhcp.value, ServiceControl.SERVICE_CONTROL_STOP);
	assert.equal(stopDhcpBlocked.ok, false);
	assert.equal(stopDhcpBlocked.error, ScmError.ERROR_DEPENDENT_SERVICES_RUNNING);

	// Stop Dnscache first, then Dhcp stops cleanly.
	const stopDns = scm.controlService(hDns.value, ServiceControl.SERVICE_CONTROL_STOP);
	assert.equal(stopDns.ok, true);
	assert.equal(stopDns.value.currentState, ServiceState.SERVICE_STOPPED);

	const stopDhcpOk = scm.controlService(hDhcp.value, ServiceControl.SERVICE_CONTROL_STOP);
	assert.equal(stopDhcpOk.ok, true);
	assert.equal(stopDhcpOk.value.currentState, ServiceState.SERVICE_STOPPED);

	// LanmanWorkstation supports PAUSE and CONTINUE.
	const hWks = scm.openService(hScm.value, 'LanmanWorkstation', ServiceAccess.SERVICE_ALL_ACCESS);
	assert.equal(scm.startService(hWks.value).ok, true);
	const paused = scm.controlService(hWks.value, ServiceControl.SERVICE_CONTROL_PAUSE);
	assert.equal(paused.ok, true);
	assert.equal(paused.value.currentState, ServiceState.SERVICE_PAUSED);
	const queried = scm.queryServiceStatusEx(hWks.value);
	assert.equal(queried.ok, true);
	assert.equal(queried.value.currentState, ServiceState.SERVICE_PAUSED);
	const resumed = scm.controlService(hWks.value, ServiceControl.SERVICE_CONTROL_CONTINUE);
	assert.equal(resumed.ok, true);
	assert.equal(resumed.value.currentState, ServiceState.SERVICE_RUNNING);

	// Create, enumerate, start, stop, and delete a custom service.
	const hCustom = scm.createService(hScm.value, {
		serviceName: 'VibeAgent',
		displayName: 'vibeOS Agent Service',
		serviceType: ServiceType.SERVICE_WIN32_OWN_PROCESS,
		startType: ServiceStartType.SERVICE_DEMAND_START,
		errorControl: ServiceErrorControl.SERVICE_ERROR_NORMAL,
		binaryPathName: 'C:\\Windows\\System32\\vibeagent.exe',
		dependencies: ['RpcSs'],
		controlsAccepted: ServiceAccept.SERVICE_ACCEPT_STOP | ServiceAccept.SERVICE_ACCEPT_SHUTDOWN,
	});
	assert.equal(hCustom.ok, true);
	assert.equal(scm.startService(hCustom.value, ['--daemon']).ok, true);

	const activeEnum = scm.enumServicesStatusEx(hScm.value, { serviceState: 'active' });
	assert.equal(activeEnum.ok, true);
	assert.ok(activeEnum.value.some((s) => s.serviceName === 'VibeAgent'));

	assert.equal(scm.controlService(hCustom.value, ServiceControl.SERVICE_CONTROL_STOP).ok, true);
	assert.equal(scm.deleteService(hCustom.value).ok, true);
	assert.equal(scm.closeServiceHandle(hCustom.value), true);
	assert.equal(scm.getServiceRecord('VibeAgent'), null);

	// Circular dependency detection.
	const hCycleA = scm.createService(hScm.value, {
		serviceName: 'CycleA',
		displayName: 'Cycle A',
		serviceType: ServiceType.SERVICE_WIN32_OWN_PROCESS,
		startType: ServiceStartType.SERVICE_DEMAND_START,
		errorControl: ServiceErrorControl.SERVICE_ERROR_NORMAL,
		binaryPathName: 'C:\\Windows\\System32\\a.exe',
		dependencies: ['CycleB'],
	});
	const hCycleB = scm.createService(hScm.value, {
		serviceName: 'CycleB',
		displayName: 'Cycle B',
		serviceType: ServiceType.SERVICE_WIN32_OWN_PROCESS,
		startType: ServiceStartType.SERVICE_DEMAND_START,
		errorControl: ServiceErrorControl.SERVICE_ERROR_NORMAL,
		binaryPathName: 'C:\\Windows\\System32\\b.exe',
		dependencies: ['CycleA'],
	});
	assert.equal(hCycleA.ok, true);
	assert.equal(hCycleB.ok, true);
	const cycleRes = scm.startService(hCycleA.value);
	assert.equal(cycleRes.ok, false);
	assert.equal(cycleRes.error, ScmError.ERROR_CIRCULAR_DEPENDENCY);

	// Sync to NtRegistry.
	const reg = new NtRegistry();
	scm.syncToRegistry(reg);
	assert.equal(
		reg.queryString('HKLM\\SYSTEM\\CurrentControlSet\\Services\\RpcSs', 'DisplayName'),
		'Remote Procedure Call (RPC)',
	);

	scm.closeServiceHandle(hDns.value);
	scm.closeServiceHandle(hDhcp.value);
	scm.closeServiceHandle(hWks.value);
	scm.closeServiceHandle(hCycleA.value);
	scm.closeServiceHandle(hCycleB.value);
	scm.closeServiceHandle(hScm.value);
});

test('svchost.exe groups DLL services into authentic -k instances with Task Manager PIDs and health hooks', () => {
	const scm = new ServiceControlManager({ era: 'win7' });
	const svchost = new SvchostManager({ systemRoot: 'C:\\Windows', scmPid: scm.scmPid });
	const observedEvents = [];
	const unsub = svchost.onEvent((ev) => observedEvents.push(ev));

	svchost.attachToScm(scm);
	const boot = scm.bootAutoStartServices();
	assert.equal(boot.failed.length, 0);

	// All 5 authentic svchost groups should be running on Win7.
	for (const group of Object.keys(SVCHOST_DEFAULT_GROUPS)) {
		const host = svchost.getHostByGroup(group);
		assert.notEqual(host, null, `expected svchost -k ${group} to be running`);
		assert.equal(host.commandLine, `C:\\Windows\\System32\\svchost.exe -k ${group}`);
		assert.ok(host.services.length > 0, `expected services in ${group}`);
	}

	// Services in the same group share the same PID.
	const themesPid = scm.getServiceRecord('Themes')?.status.processId;
	const schedulePid = scm.getServiceRecord('Schedule')?.status.processId;
	const netsvcsHost = svchost.getHostByGroup('netsvcs');
	assert.equal(themesPid, netsvcsHost.pid);
	assert.equal(schedulePid, netsvcsHost.pid);

	// UxSms and SysMain share LocalSystemNetworkRestricted on Win7.
	const lsnrHost = svchost.getHostByGroup('LocalSystemNetworkRestricted');
	assert.ok(lsnrHost.services.includes('UxSms'));
	assert.ok(lsnrHost.services.includes('SysMain'));

	// Task Manager process records match live svchost hosts.
	const procs = svchost.getTaskManagerProcesses();
	assert.equal(procs.length, 5);
	assert.ok(procs.every((p) => p.imageName === 'svchost.exe' && p.sessionName === 'Services' && p.exitCode === null));

	// Health reporting and crash event hook.
	const crashed = svchost.reportHealth('AudioSrv', false, 'Audio endpoint stalled');
	assert.equal(crashed.healthy, false);
	assert.equal(crashed.state, 'crashed');
	assert.ok(observedEvents.some((e) => e.type === 'service-crashed' && e.serviceName === 'AudioSrv'));

	const recovered = svchost.reportHealth('AudioSrv', true, 'Recovered');
	assert.equal(recovered.healthy, true);
	assert.equal(recovered.state, 'running');

	// Stopping all services in LocalSystemNetworkRestricted shuts down that empty host.
	const hScm = scm.openSCManager();
	const hUx = scm.openService(hScm.value, 'UxSms');
	const hSys = scm.openService(hScm.value, 'SysMain');
	assert.equal(scm.controlService(hUx.value, ServiceControl.SERVICE_CONTROL_STOP).ok, true);
	assert.equal(scm.controlService(hSys.value, ServiceControl.SERVICE_CONTROL_STOP).ok, true);
	assert.equal(svchost.getHostByGroup('LocalSystemNetworkRestricted'), null);
	assert.ok(
		observedEvents.some((e) => e.type === 'host-stopped' && e.group === 'LocalSystemNetworkRestricted'),
	);

	unsub();
});

test('lsass.exe SID lookups, logonUser, checkTokenMembership, and getTokenInformation', () => {
	const lsass = new LocalSecurityAuthority({
		machineName: 'VIBEOS-NT',
		defaultUsername: 'vida',
		defaultPassword: 'secret',
	});
	lsass.registerUser('guestuser', { password: 'pw', isAdmin: false });

	const policy = lsass.lsaOpenPolicy();
	assert.equal(policy.ok, true);
	assert.equal(policy.status, NtStatus.STATUS_SUCCESS);

	// Lookup names -> SIDs.
	const lookupNames = lsass.lsaLookupNames(policy.value, [
		'NT AUTHORITY\\SYSTEM',
		'NT AUTHORITY\\LOCAL SERVICE',
		'NT AUTHORITY\\NETWORK SERVICE',
		'BUILTIN\\Administrators',
		'vida',
	]);
	assert.equal(lookupNames.ok, true);
	assert.equal(lookupNames.value[0].sid, WellKnownSids.SYSTEM);
	assert.equal(lookupNames.value[1].sid, WellKnownSids.LOCAL_SERVICE);
	assert.equal(lookupNames.value[2].sid, WellKnownSids.NETWORK_SERVICE);
	assert.equal(lookupNames.value[3].sid, WellKnownSids.ADMINISTRATORS);
	assert.equal(lookupNames.value[4].sid, lsass.interactiveUserSid);
	assert.equal(lookupNames.value[4].use, SidNameUse.SidTypeUser);

	// Lookup SIDs -> names.
	const lookupSids = lsass.lsaLookupSids(policy.value, [
		WellKnownSids.SYSTEM,
		WellKnownSids.ADMINISTRATORS,
		lsass.interactiveUserSid,
	]);
	assert.equal(lookupSids.ok, true);
	assert.equal(lookupSids.value[0].name, 'SYSTEM');
	assert.equal(lookupSids.value[1].name, 'Administrators');
	assert.equal(lookupSids.value[2].name, 'vida');
	assert.equal(lsass.lsaClose(policy.value), true);

	// Wrong password fails.
	const badLogon = lsass.logonUser('vida', '.', 'wrong', LogonType.LOGON32_LOGON_INTERACTIVE);
	assert.equal(badLogon.ok, false);
	assert.equal(badLogon.status, NtStatus.STATUS_ACCESS_DENIED);

	// Valid interactive admin logon.
	const adminLogon = lsass.logonUser('vida', '.', 'secret', LogonType.LOGON32_LOGON_INTERACTIVE);
	assert.equal(adminLogon.ok, true);
	const hAdmin = adminLogon.value.tokenHandle;

	const isAdmin = lsass.checkTokenMembership(hAdmin, WellKnownSids.ADMINISTRATORS);
	assert.equal(isAdmin.ok, true);
	assert.equal(isAdmin.value, true);

	const tokenUser = lsass.getTokenInformation(hAdmin, TokenInformationClass.TokenUser);
	assert.equal(tokenUser.value.user.sid, lsass.interactiveUserSid);

	const tokenGroups = lsass.getTokenInformation(hAdmin, TokenInformationClass.TokenGroups);
	assert.ok(tokenGroups.value.groups.some((g) => g.sid === WellKnownSids.ADMINISTRATORS));

	const tokenPrivs = lsass.getTokenInformation(hAdmin, TokenInformationClass.TokenPrivileges);
	const privNames = tokenPrivs.value.privileges.map((p) => p.name);
	assert.ok(privNames.includes('SeDebugPrivilege'));
	assert.ok(privNames.includes('SeShutdownPrivilege'));
	assert.ok(privNames.includes('SeBackupPrivilege'));

	// Enable SeDebugPrivilege via adjustTokenPrivilege.
	assert.equal(lsass.adjustTokenPrivilege(hAdmin, 'SeDebugPrivilege', true).ok, true);
	const updatedPrivs = lsass.getTokenInformation(hAdmin, TokenInformationClass.TokenPrivileges);
	const debugPriv = updatedPrivs.value.privileges.find((p) => p.name === 'SeDebugPrivilege');
	assert.ok((debugPriv.attributes & PrivilegeAttributes.SE_PRIVILEGE_ENABLED) !== 0);

	// Standard user is NOT in Administrators.
	const stdLogon = lsass.logonUser('guestuser', 'VIBEOS-NT', 'pw');
	assert.equal(stdLogon.ok, true);
	assert.equal(
		lsass.checkTokenMembership(stdLogon.value.tokenHandle, WellKnownSids.ADMINISTRATORS).value,
		false,
	);
	assert.equal(
		lsass.checkTokenMembership(stdLogon.value.tokenHandle, WellKnownSids.USERS).value,
		true,
	);

	// SYSTEM service token has elevated integrity and SeDebugPrivilege enabled.
	const sysToken = lsass.createServiceToken(WellKnownSids.SYSTEM);
	assert.equal(sysToken.ok, true);
	const sysIntegrity = lsass.getTokenInformation(
		sysToken.value.tokenHandle,
		TokenInformationClass.TokenIntegrityLevel,
	);
	assert.equal(sysIntegrity.value.label.sid, WellKnownSids.INTEGRITY_SYSTEM);

	assert.equal(lsass.closeToken(hAdmin), true);
	assert.equal(lsass.closeToken(stdLogon.value.tokenHandle), true);
	assert.equal(lsass.closeToken(sysToken.value.tokenHandle), true);
});

test('userinit.exe loads user profile, executes Run/RunOnce hooks, launches era shells, and exits 0', async () => {
	const lsass = new LocalSecurityAuthority({ defaultUsername: 'vida', defaultPassword: '' });
	const logon = lsass.logonUser('vida', '.', '');
	assert.equal(logon.ok, true);

	// Verify era shell handoff across Win3.1, Win95, Win2K, WinXP, Win7, Win10, Win11.
	const eras = [
		{ era: 'win31', expectedShell: 'progman.exe', expectedProfile: 'C:\\WINDOWS' },
		{ era: 'win95', expectedShell: 'explorer.exe', expectedProfile: 'C:\\WINDOWS\\Profiles\\vida' },
		{ era: 'win2k', expectedShell: 'explorer.exe', expectedProfile: 'C:\\Documents and Settings\\vida' },
		{ era: 'winxp', expectedShell: 'explorer.exe', expectedProfile: 'C:\\Documents and Settings\\vida' },
		{ era: 'win7', expectedShell: 'explorer.exe', expectedProfile: 'C:\\Users\\vida' },
		{ era: 'win10', expectedShell: 'explorer.exe', expectedProfile: 'C:\\Users\\vida' },
		{ era: 'win11', expectedShell: 'explorer.exe', expectedProfile: 'C:\\Users\\vida' },
	];

	for (const { era, expectedShell, expectedProfile } of eras) {
		const res = await runUserinit({ era, token: logon.value.token });
		assert.equal(res.exitCode, 0);
		assert.equal(res.profileLoaded, true);
		assert.equal(res.shell.imageName, expectedShell);
		assert.equal(res.env.USERPROFILE, expectedProfile);
		assert.equal(res.env.HOMEDRIVE, 'C:');
		assert.ok(res.env.APPDATA.length > 0);
		assert.ok(res.env.LOCALAPPDATA.length > 0);
	}

	// Verify HKLM/HKCU Run and RunOnce execution and RunOnce cleanup.
	const reg = new NtRegistry();
	reg.setValue(RUN_REGISTRY_KEYS.HKLM_RUN, 'SecurityHealth', {
		type: RegValueType.REG_SZ,
		data: 'C:\\Windows\\System32\\SecurityHealthSystray.exe',
	});
	reg.setValue(RUN_REGISTRY_KEYS.HKLM_RUN_ONCE, 'FirstBootSetup', {
		type: RegValueType.REG_SZ,
		data: 'C:\\Windows\\System32\\oobe.exe',
	});
	reg.setValue(RUN_REGISTRY_KEYS.HKCU_RUN, 'OneDrive', {
		type: RegValueType.REG_SZ,
		data: 'C:\\Users\\vida\\AppData\\Local\\OneDrive.exe /background',
	});
	reg.setValue(RUN_REGISTRY_KEYS.HKCU_RUN_ONCE, 'WelcomeTour', {
		type: RegValueType.REG_SZ,
		data: 'C:\\Windows\\System32\\welcome.exe',
	});

	const launchedCommands = [];
	const launchedShells = [];
	const spawnedProcesses = [];
	let mockPid = 1500;
	const mockKernel = {
		spawnProcessRecord(imageName, commandLine, parentPid = 0) {
			const rec = {
				pid: mockPid,
				parentPid,
				imageName,
				commandLine,
				sessionName: 'Console',
				sessionId: 1,
				memUsageKb: 4096,
				exitCode: null,
				startedAt: Date.now(),
			};
			mockPid += 4;
			spawnedProcesses.push(rec);
			return rec;
		},
	};

	const result = await runUserinit({
		era: 'win11',
		token: logon.value.token,
		registry: reg,
		kernel: mockKernel,
		onLaunchCommand: (hook) => {
			launchedCommands.push(`${hook.source}:${hook.name}`);
		},
		onLaunchShell: (shell) => {
			launchedShells.push(shell.imageName);
		},
	});

	assert.equal(result.exitCode, 0);
	assert.deepEqual(launchedCommands, [
		'HKLM\\Run:SecurityHealth',
		'HKLM\\RunOnce:FirstBootSetup',
		'HKCU\\Run:OneDrive',
		'HKCU\\RunOnce:WelcomeTour',
	]);
	assert.deepEqual(launchedShells, ['explorer.exe']);

	// RunOnce entries must be removed from registry, Run entries preserved.
	assert.notEqual(reg.queryValue(RUN_REGISTRY_KEYS.HKLM_RUN, 'SecurityHealth'), null);
	assert.equal(reg.queryValue(RUN_REGISTRY_KEYS.HKLM_RUN_ONCE, 'FirstBootSetup'), null);
	assert.notEqual(reg.queryValue(RUN_REGISTRY_KEYS.HKCU_RUN, 'OneDrive'), null);
	assert.equal(reg.queryValue(RUN_REGISTRY_KEYS.HKCU_RUN_ONCE, 'WelcomeTour'), null);

	// HKCU\Environment populated with profile paths.
	assert.equal(reg.queryString(RUN_REGISTRY_KEYS.HKCU_ENV, 'USERPROFILE'), 'C:\\Users\\vida');
	assert.equal(
		reg.queryString(RUN_REGISTRY_KEYS.HKCU_ENV, 'APPDATA'),
		'C:\\Users\\vida\\AppData\\Roaming',
	);
	assert.equal(
		reg.queryString(RUN_REGISTRY_KEYS.HKCU_ENV, 'LOCALAPPDATA'),
		'C:\\Users\\vida\\AppData\\Local',
	);

	// userinit.exe process record exited cleanly with code 0.
	const userinitProc = spawnedProcesses.find((p) => p.imageName === 'userinit.exe');
	assert.notEqual(userinitProc, undefined);
	assert.equal(userinitProc.exitCode, 0);
});

test('SCM bootAutoStartServicesParallel launches topological dependency waves concurrently with bootMetrics', async () => {
	const scm = new ServiceControlManager({ era: 'win7' });
	const waves = scm.computeAutoStartWaves();
	assert.ok(waves.length >= 4, `expected at least 4 dependency waves on Win7, got ${waves.length}`);

	// Wave 0 holds independent roots (DcomLaunch, EventLog, PlugPlay).
	assert.ok(waves[0].includes('DcomLaunch'));
	assert.ok(waves[0].includes('EventLog'));
	assert.ok(waves[0].includes('PlugPlay'));

	// Wave 1 unlocks RpcSs (after DcomLaunch) and Dhcp (after EventLog).
	assert.ok(waves[1].includes('RpcSs'));
	assert.ok(waves[1].includes('Dhcp'));

	// Wave 2 unlocks Themes, AudioSrv, Dnscache, SamSs, LanmanWorkstation, CryptSvc, Schedule, SysMain.
	assert.ok(waves[2].includes('Themes'));
	assert.ok(waves[2].includes('AudioSrv'));
	assert.ok(waves[2].includes('Dnscache'));

	// Wave 3 unlocks UxSms (after Themes).
	assert.ok(waves[3].includes('UxSms'));

	let inFlight = 0;
	let maxInFlight = 0;
	const perServiceDelayMs = 8;
	const report = await scm.bootAutoStartServicesParallel(async () => {
		inFlight++;
		if (inFlight > maxInFlight) maxInFlight = inFlight;
		await new Promise((r) => setTimeout(r, perServiceDelayMs));
		inFlight--;
	});

	assert.equal(report.failed.length, 0);
	assert.equal(report.started.length, waves.flat().length);
	assert.ok(maxInFlight >= 3, `expected >= 3 services starting concurrently, saw ${maxInFlight}`);
	assert.ok(report.bootMetrics);
	assert.equal(report.bootMetrics.mode, 'parallel-waves');
	assert.equal(report.bootMetrics.waveCount, waves.length);
	assert.ok(report.bootMetrics.maxConcurrency >= 3);
	assert.equal(report.bootMetrics.waves.length, waves.length);

	// Wall-clock time for 4 waves (~32ms) must be much lower than sequential sum (14 * 8ms = 112ms).
	const sequentialFloorMs = report.started.length * perServiceDelayMs;
	assert.ok(
		report.bootMetrics.totalDurationMs < sequentialFloorMs * 0.75,
		`expected parallel wave boot (${report.bootMetrics.totalDurationMs.toFixed(1)}ms) faster than sequential (${sequentialFloorMs}ms)`,
	);
});

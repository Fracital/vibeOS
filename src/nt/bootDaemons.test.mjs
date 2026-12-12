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

const {
	SmssManager,
	InMemoryProcessTable,
	ImageSubsystemType,
	SM_STATUS_SUCCESS,
	SM_API_PORT_NAME,
} = await import('./smss.ts');

const {
	CsrApiNumber,
	CSR_STATUS_SUCCESS,
	CSR_STATUS_ACCESS_DENIED,
	ATTACH_PARENT_PROCESS,
	HardErrorResponseOption,
	HardErrorResponse,
	WM_QUERYENDSESSION,
	WM_ENDSESSION,
	EndSessionFlags,
} = await import('./csrss.ts');

const {
	BUGCHECK_CRITICAL_PROCESS_DIED,
	eraUsesWininit,
} = await import('./wininit.ts');

const ALL_REQUIRED_ERAS = ['NT4', 'Win2K', 'WinXP', 'Win7', 'Win10', 'Win11'];

test('boots full smss -> csrss -> wininit/winlogon chain across NT4, Win2K, WinXP, Win7, Win10, Win11', () => {
	for (const era of ALL_REQUIRED_ERAS) {
		const winlogonStarts = [];
		const smss = new SmssManager({
			era,
			winlogonHook: {
				startWinlogon(ctx) {
					winlogonStarts.push(ctx);
				},
			},
		});

		const report = smss.boot();

		// smss.exe must be a direct child of System (PID 4) in Session 0 with 4-aligned PID.
		assert.equal(report.smssProcess.parentPid, 4, `${era}: smss parentPid`);
		assert.equal(report.smssProcess.sessionId, 0, `${era}: smss sessionId`);
		assert.equal(report.smssProcess.pid % 4, 0, `${era}: smss 4-aligned PID`);
		assert.equal(report.smssProcess.imageName, 'smss.exe');

		// Session 0 and Session 1 exist and are active, each with its own csrss.exe.
		assert.equal(report.sessions.length, 2, `${era}: two sessions`);
		const s0 = smss.getSession(0);
		const s1 = smss.getSession(1);
		assert.ok(s0 && s1);
		assert.equal(s0.state, 'active');
		assert.equal(s1.state, 'active');
		assert.equal(s1.interactive, true);

		const csrss0 = smss.getCsrss(0);
		const csrss1 = smss.getCsrss(1);
		assert.ok(csrss0 && csrss1);
		assert.equal(csrss0.isRunning(), true);
		assert.equal(csrss1.isRunning(), true);
		assert.equal(csrss0.sessionApiPortName, '\\Windows\\ApiPort');
		assert.equal(csrss1.sessionApiPortName, '\\Sessions\\1\\Windows\\ApiPort');
		assert.notEqual(csrss0.pid, csrss1.pid);

		// DOS Devices verified.
		assert.equal(report.dosDevices['C:'], '\\Device\\HarddiskVolume1');
		assert.equal(report.dosDevices['A:'], '\\Device\\Floppy0');
		assert.equal(report.dosDevices['D:'], '\\Device\\CdRom0');
		assert.equal(report.dosDevices.NUL, '\\Device\\Null');
		assert.equal(report.dosDevices.CON, '\\Device\\ConDrv');

		// Environment verified.
		const expectedRoot = era === 'NT4' || era === 'Win2K' ? 'C:\\WINNT' : 'C:\\Windows';
		assert.equal(report.environment.SystemRoot, expectedRoot);
		assert.equal(report.environment.ComSpec, `${expectedRoot}\\system32\\cmd.exe`);
		assert.ok(report.environment.Path.includes(`${expectedRoot}\\system32`));
		assert.equal(report.environment.TEMP, `${expectedRoot}\\TEMP`);
		assert.equal(report.environment.TMP, `${expectedRoot}\\TEMP`);
		assert.equal(report.environment.OS, 'Windows_NT');
		assert.equal(report.environment.NUMBER_OF_PROCESSORS, '4');

		// BootExecute, KnownDlls, SubSystems verified.
		assert.equal(report.bootExecuteResults.length, 1);
		assert.equal(report.bootExecuteResults[0].command, 'autocheck autochk *');
		assert.equal(report.bootExecuteResults[0].exitStatus, SM_STATUS_SUCCESS);
		assert.ok(report.knownDlls.some((d) => d.name === 'ntdll.dll'));
		assert.ok(report.knownDlls.some((d) => d.name === 'kernel32.dll'));
		const winSubsys = report.subsystems.find((s) => s.name === 'Windows');
		assert.ok(winSubsys);
		assert.equal(winSubsys.connected, true);
		assert.ok(winSubsys.commandLine.includes('csrss.exe'));

		// Era-specific wininit vs winlogon topology.
		if (eraUsesWininit(era)) {
			assert.equal(s0.interactive, false, `${era}: Session 0 isolation`);
			assert.ok(report.wininit && report.wininitBoot, `${era}: wininit started`);
			assert.equal(s0.controllerImage, 'wininit.exe');
			assert.equal(s1.controllerImage, 'winlogon.exe');
			assert.equal(report.wininitBoot.servicesProcess.imageName, 'services.exe');
			assert.equal(report.wininitBoot.servicesProcess.parentPid, report.wininit.pid);
			assert.equal(report.wininitBoot.lsassProcess.imageName, 'lsass.exe');
			assert.equal(report.wininitBoot.lsassProcess.parentPid, report.wininit.pid);

			if (era === 'Win7') {
				assert.ok(report.wininitBoot.lsmProcess, 'Win7 spawns lsm.exe');
				assert.equal(report.wininitBoot.lsmProcess.imageName, 'lsm.exe');
				assert.equal(report.wininitBoot.fontdrvhostProcess, null);
			} else if (era === 'Win10' || era === 'Win11') {
				assert.equal(report.wininitBoot.lsmProcess, null);
				assert.ok(report.wininitBoot.fontdrvhostProcess, `${era} spawns fontdrvhost.exe`);
				assert.equal(report.wininitBoot.fontdrvhostProcess.imageName, 'fontdrvhost.exe');
			}

			assert.equal(winlogonStarts.length, 1);
			assert.equal(winlogonStarts[0].sessionId, 1);
		} else {
			assert.equal(report.wininit, null, `${era}: no wininit.exe`);
			assert.equal(report.wininitBoot, null);
			assert.equal(s0.controllerImage, 'winlogon.exe');
			assert.ok(report.winlogonProcess);
			assert.equal(report.winlogonProcess.parentPid, report.smssProcess.pid);
			assert.equal(report.winlogonProcess.sessionId, 0);
			assert.equal(winlogonStarts.length, 1);
			assert.equal(winlogonStarts[0].sessionId, 0);
		}

		smss.shutdown();
	}
});

test('processes PendingFileRenameOperations and plugs into ObjectManager and ALPC hooks', () => {
	const createdDirs = [];
	const createdLinks = [];
	const createdSections = [];
	const mappedDrives = [];
	const createdPorts = [];
	const renames = [];
	const deletes = [];

	const smss = new SmssManager({
		era: 'Win11',
		pendingFileRenameOperations: [
			'\\??\\C:\\Windows\\Temp\\old.dll',
			'\\??\\C:\\Windows\\System32\\new.dll',
			'\\??\\C:\\Windows\\Temp\\obsolete.tmp',
			'',
		],
		fileRenameHook: {
			rename(src, dst) {
				renames.push({ src, dst });
				return true;
			},
			remove(src) {
				deletes.push(src);
				return true;
			},
		},
		objectManager: {
			createDirectory(path) {
				createdDirs.push(path);
				return 0;
			},
			createSymbolicLink(linkPath, targetPath) {
				createdLinks.push({ linkPath, targetPath });
				return 0;
			},
			createSection(sectionPath, imagePath) {
				createdSections.push({ sectionPath, imagePath });
				return 0;
			},
			setDrive(letter, target) {
				mappedDrives.push({ letter, target });
			},
		},
		alpc: {
			createPort(portName, sessionId, ownerPid, handler) {
				createdPorts.push({ portName, sessionId, ownerPid });
				return {
					portName,
					sessionId,
					ownerPid,
					send: handler,
					close() {},
				};
			},
		},
	});

	const report = smss.boot();

	assert.equal(report.pendingRenameResults.length, 2);
	assert.equal(report.pendingRenameResults[0].action, 'rename');
	assert.equal(report.pendingRenameResults[1].action, 'delete');
	assert.deepEqual(renames, [
		{
			src: '\\??\\C:\\Windows\\Temp\\old.dll',
			dst: '\\??\\C:\\Windows\\System32\\new.dll',
		},
	]);
	assert.deepEqual(deletes, ['\\??\\C:\\Windows\\Temp\\obsolete.tmp']);

	assert.ok(createdDirs.includes('\\GLOBAL??'));
	assert.ok(createdDirs.includes('\\KnownDlls'));
	assert.ok(createdDirs.includes('\\Sessions\\0\\BaseNamedObjects'));
	assert.ok(
		createdLinks.some(
			(l) => l.linkPath === '\\GLOBAL??\\C:' && l.targetPath === '\\Device\\HarddiskVolume1',
		),
	);
	assert.ok(createdSections.some((s) => s.sectionPath === '\\KnownDlls\\kernelbase.dll'));
	assert.ok(mappedDrives.some((d) => d.letter === 'C'));
	assert.ok(createdPorts.some((p) => p.portName === SM_API_PORT_NAME));
	assert.ok(createdPorts.some((p) => p.portName === '\\Windows\\ApiPort' && p.sessionId === 0));
	assert.ok(
		createdPorts.some(
			(p) => p.portName === '\\Sessions\\1\\Windows\\ApiPort' && p.sessionId === 1,
		),
	);

	// Verify SM APIs: SmConnectToSm, SmExecuteProgram, SmSessionComplete.
	const conn = smss.SmConnectToSm(
		ImageSubsystemType.IMAGE_SUBSYSTEM_POSIX_CUI,
		'\\PsxApiPort',
		900,
	);
	assert.equal(conn.status, SM_STATUS_SUCCESS);
	assert.equal(conn.sessionManagerPid, report.smssProcess.pid);

	const exec = smss.SmExecuteProgram('C:\\Windows\\System32\\cmd.exe', '/c ver', 1);
	assert.equal(exec.status, SM_STATUS_SUCCESS);
	assert.ok(exec.process);
	assert.equal(exec.process.imageName, 'cmd.exe');
	assert.equal(exec.process.sessionId, 1);

	assert.equal(smss.SmSessionComplete(1, SM_STATUS_SUCCESS), SM_STATUS_SUCCESS);
	smss.shutdown();
});

test('csrss.exe manages consoles, CsrClientCallServer, NtRaiseHardError, and deterministic shutdown', () => {
	const smss = new SmssManager({
		era: 'Win10',
		onHardError(entry) {
			if (entry.errorStatus === 0xc0000135) {
				return HardErrorResponse.ResponseOk;
			}
			return undefined;
		},
	});
	smss.boot();
	const csrss1 = smss.getCsrss(1);
	assert.ok(csrss1);

	// Register parent and child processes + threads via CsrClientCallServer.
	const r1 = csrss1.CsrClientCallServer({
		apiNumber: CsrApiNumber.CSR_API_CREATE_PROCESS,
		clientPid: 2000,
		clientTid: 2004,
		payload: { imageName: 'cmd.exe', parentPid: 1000 },
	});
	assert.equal(r1.status, CSR_STATUS_SUCCESS);

	const r2 = csrss1.CsrClientCallServer({
		apiNumber: CsrApiNumber.CSR_API_CREATE_PROCESS,
		clientPid: 2008,
		clientTid: 2012,
		payload: { imageName: 'notepad.exe', parentPid: 2000 },
	});
	assert.equal(r2.status, CSR_STATUS_SUCCESS);

	const t2 = csrss1.CsrClientCallServer({
		apiNumber: CsrApiNumber.CSR_API_CREATE_THREAD,
		clientPid: 2008,
		payload: { tid: 2016 },
	});
	assert.equal(t2.status, CSR_STATUS_SUCCESS);
	assert.equal(csrss1.getProcess(2008).threads.size, 2);

	// Console lifecycle: AllocConsole -> double alloc denied -> AttachConsole(ATTACH_PARENT_PROCESS) -> FreeConsole.
	const alloc = csrss1.AllocConsole(2000, { title: 'Command Prompt' });
	assert.equal(alloc.status, CSR_STATUS_SUCCESS);
	assert.ok(alloc.console);
	assert.equal(csrss1.AllocConsole(2000).status, CSR_STATUS_ACCESS_DENIED);

	const attach = csrss1.AttachConsole(2008, ATTACH_PARENT_PROCESS);
	assert.equal(attach.status, CSR_STATUS_SUCCESS);
	assert.equal(attach.console.consoleId, alloc.console.consoleId);
	assert.equal(attach.console.attachedPids.size, 2);

	assert.equal(csrss1.FreeConsole(2000), CSR_STATUS_SUCCESS);
	assert.equal(csrss1.listConsoles().length, 1);
	assert.equal(csrss1.FreeConsole(2008), CSR_STATUS_SUCCESS);
	assert.equal(csrss1.listConsoles().length, 0);

	// NtRaiseHardError structured queue.
	const he1 = csrss1.NtRaiseHardError(
		0xc0000135,
		['missing.dll'],
		HardErrorResponseOption.OptionOk,
		2008,
	);
	assert.equal(he1.status, CSR_STATUS_SUCCESS);
	assert.equal(he1.response, HardErrorResponse.ResponseOk);
	assert.equal(he1.entry.resolved, true);

	const he2 = csrss1.NtRaiseHardError(
		0xc0000005,
		['0x00000000'],
		HardErrorResponseOption.OptionAbortRetryIgnore,
		2008,
	);
	assert.equal(he2.entry.resolved, false);
	assert.equal(csrss1.resolveHardError(he2.entry.id, HardErrorResponse.ResponseIgnore), true);
	assert.equal(csrss1.getHardErrorQueue().length, 2);

	// Deterministic shutdown ordering: higher shutdownLevel shuts down first.
	assert.equal(csrss1.SetProcessShutdownParameters(2008, 0x0400, 0), CSR_STATUS_SUCCESS);
	assert.equal(csrss1.SetProcessShutdownParameters(2000, 0x0100, 0), CSR_STATUS_SUCCESS);

	// Veto test: notepad (PID 2008) vetoes WM_QUERYENDSESSION -> shutdown aborts and sends WM_ENDSESSION(false).
	csrss1.registerShutdownHandler(2008, (ev) => {
		if (ev.message === WM_QUERYENDSESSION) return false;
	});
	const vetoed = csrss1.shutdownSession({ flags: EndSessionFlags.ENDSESSION_LOGOFF });
	assert.equal(vetoed.completed, false);
	assert.equal(vetoed.abortedByPid, 2008);
	assert.equal(vetoed.events[0].message, WM_QUERYENDSESSION);
	assert.equal(vetoed.events[0].pid, 2008);
	assert.equal(vetoed.events[0].accepted, false);
	assert.equal(vetoed.events[1].message, WM_ENDSESSION);
	assert.equal(vetoed.events[1].ending, false);

	// Forced shutdown completes in exact descending shutdownLevel order (2008 -> winlogon(0x280) -> 2000).
	const forced = csrss1.shutdownSession({
		flags: EndSessionFlags.ENDSESSION_CRITICAL,
		force: true,
	});
	assert.equal(forced.completed, true);
	assert.equal(forced.abortedByPid, null);
	const idxNotepad = forced.orderedPids.indexOf(2008);
	const idxCmd = forced.orderedPids.indexOf(2000);
	assert.ok(idxNotepad >= 0 && idxCmd >= 0 && idxNotepad < idxCmd);

	smss.shutdown();
});

test('wininit.exe tracks critical processes and emits CRITICAL_PROCESS_DIED (0x000000EF) on termination', () => {
	const bugchecks = [];
	const processTable = new InMemoryProcessTable();
	const smss = new SmssManager({
		era: 'Win11',
		processTable,
		onBugcheck(payload) {
			bugchecks.push(payload);
		},
	});

	const report = smss.boot();
	const wininit = report.wininit;
	assert.ok(wininit && report.wininitBoot);

	const criticalNames = new Set(
		wininit.listCriticalProcesses().map((c) => c.imageName.toLowerCase()),
	);
	for (const expected of [
		'smss.exe',
		'csrss.exe',
		'wininit.exe',
		'services.exe',
		'lsass.exe',
		'winlogon.exe',
	]) {
		assert.ok(criticalNames.has(expected), `critical list contains ${expected}`);
	}

	// Terminating a non-critical process (fontdrvhost.exe) must NOT trigger a bugcheck.
	assert.ok(report.wininitBoot.fontdrvhostProcess);
	processTable.terminateProcess(report.wininitBoot.fontdrvhostProcess.pid, 0);
	assert.equal(bugchecks.length, 0);

	// Terminating lsass.exe must emit CRITICAL_PROCESS_DIED (0x000000EF).
	processTable.terminateProcess(report.wininitBoot.lsassProcess.pid, 0xc0000005);
	assert.equal(bugchecks.length, 1);
	assert.equal(bugchecks[0].code, BUGCHECK_CRITICAL_PROCESS_DIED);
	assert.equal(bugchecks[0].code, 0x000000ef);
	assert.equal(bugchecks[0].codeName, 'CRITICAL_PROCESS_DIED');
	assert.equal(bugchecks[0].imageName, 'lsass.exe');
	assert.equal(bugchecks[0].pid, report.wininitBoot.lsassProcess.pid);
	assert.equal(wininit.getLastBugcheck().code, 0x000000ef);

	smss.shutdown();
});

test('sub-millisecond boot time and high-resolution bootMetrics across eras', () => {
	// Warm up JIT once so steady-state measurement is not skewed by initial compile.
	new SmssManager({ era: 'Win10' }).boot();

	const samples = [];
	for (const era of ALL_REQUIRED_ERAS) {
		const smss = new SmssManager({ era });
		const report = smss.boot();
		assert.ok(report.bootMetrics.steps.length >= 10, `${era}: recorded boot steps`);
		assert.ok(report.bootMetrics.bootDurationMs >= 0);
		samples.push({ era, ms: report.bootMetrics.bootDurationMs });
		smss.shutdown();
	}

	const median = [...samples.map((s) => s.ms)].sort((a, b) => a - b)[
		Math.floor(samples.length / 2)
	];
	assert.ok(
		median < 1.0,
		`expected sub-millisecond median boot time, got ${median.toFixed(4)}ms (${JSON.stringify(samples)})`,
	);
});

test('bootParallel runs independent SMSS phases concurrently and records parallelPhases bootMetrics across eras', async () => {
	for (const era of ALL_REQUIRED_ERAS) {
		let winlogonStarted = false;
		const smss = new SmssManager({
			era,
			skipBootExecute: true,
			winlogonHook: {
				async startWinlogon() {
					await new Promise((r) => setTimeout(r, 1));
					winlogonStarted = true;
				},
			},
		});

		const report = await smss.bootParallel();
		assert.equal(winlogonStarted, true, `${era}: winlogon hook ran`);
		assert.equal(report.bootExecuteResults.length, 0, `${era}: skipBootExecute clears BootExecute`);
		assert.equal(report.sessions.length, 2, `${era}: Session 0 and Session 1`);
		assert.equal(smss.getSession(0)?.state, 'active');
		assert.equal(smss.getSession(1)?.state, 'active');
		assert.ok(report.bootMetrics.parallelPhases && report.bootMetrics.parallelPhases.length === 4);
		assert.ok((report.bootMetrics.parallelSpeedup ?? 0) >= 1);

		const phaseNames = report.bootMetrics.parallelPhases.map((p) => p.phase);
		assert.deepEqual(phaseNames, [
			'root-init',
			'subsystem-env-init',
			'session-csrss-init',
			'session-controllers',
		]);
		assert.equal(report.bootMetrics.parallelPhases[1].parallel, true);
		assert.equal(report.bootMetrics.parallelPhases[2].parallel, true);
		assert.equal(report.bootMetrics.parallelPhases[3].parallel, eraUsesWininit(era));

		if (eraUsesWininit(era)) {
			assert.ok(report.wininit && report.wininitBoot);
			assert.ok(report.winlogonProcess);
			const criticalNames = new Set(
				report.wininit.listCriticalProcesses().map((c) => c.imageName.toLowerCase()),
			);
			assert.ok(criticalNames.has('winlogon.exe'));
		}

		smss.shutdown();
	}
});

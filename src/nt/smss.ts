// Session Manager Subsystem (smss.exe).
// Runs as a child of System (PID 4) in Session 0, processes BootExecute, PendingFileRenameOperations,
// DOS Devices, Environment, KnownDlls, SubSystems, creates Session 0 and Session 1,
// spawns csrss.exe + wininit.exe (Vista+) or winlogon.exe (NT4/Win2K/XP), and exposes SM APIs.

import {
	CSR_STATUS_SUCCESS,
	CsrssServer,
	type CsrAlpcHook,
	type HardErrorEntry,
	type HardErrorResponseCode,
} from './csrss';
import {
	WininitDaemon,
	eraUsesWininit,
	type BugcheckPayload,
	type WininitBootResult,
	type WininitEra,
	type WininitObjectManagerHook,
	type WininitProcessRecord,
	type WininitProcessTableHook,
} from './wininit';

export const SM_STATUS_SUCCESS = 0x00000000;
export const SM_STATUS_UNSUCCESSFUL = 0xc0000001;
export const SM_STATUS_INVALID_PARAMETER = 0xc000000d;
export const SM_STATUS_OBJECT_NAME_NOT_FOUND = 0xc0000034;

export const SM_API_PORT_NAME = '\\SmApiPort';

export const ImageSubsystemType = {
	IMAGE_SUBSYSTEM_NATIVE: 1,
	IMAGE_SUBSYSTEM_WINDOWS_GUI: 2,
	IMAGE_SUBSYSTEM_WINDOWS_CUI: 3,
	IMAGE_SUBSYSTEM_OS2_CUI: 5,
	IMAGE_SUBSYSTEM_POSIX_CUI: 7,
} as const;

export type ImageSubsystemTypeCode =
	(typeof ImageSubsystemType)[keyof typeof ImageSubsystemType];

export type WindowsBootEra = WininitEra;

export type SmssProcessRecord = WininitProcessRecord;

export interface SmssProcessTableHook extends WininitProcessTableHook {}

export interface SmssObjectManagerHook extends WininitObjectManagerHook {
	createSection?(sectionPath: string, imagePath: string): number;
	setDrive?(letter: string, target: string): void;
}

export interface SmssFileRenameHook {
	rename?(source: string, destination: string): boolean;
	remove?(source: string): boolean;
}

export interface SmssWinlogonHook {
	startWinlogon(context: {
		pid: number;
		parentPid: number;
		sessionId: number;
		era: WindowsBootEra;
		systemRoot: string;
		environment: Record<string, string>;
	}): void | Promise<void>;
}

export interface PendingFileRenameOp {
	source: string;
	destination: string | null;
}

export interface ProcessedFileRenameResult {
	source: string;
	destination: string | null;
	action: 'rename' | 'delete';
	status: number;
}

export interface BootExecuteResult {
	command: string;
	program: string;
	arguments: string;
	exitStatus: number;
	detail: string;
}

export interface KnownDllEntry {
	name: string;
	sectionPath: string;
	imagePath: string;
}

export interface SubsystemRegistration {
	name: string;
	subsystemType: ImageSubsystemTypeCode;
	commandLine: string;
	required: boolean;
	sbApiPortName: string | null;
	connected: boolean;
	clientPid: number | null;
}

export interface SmSessionRecord {
	sessionId: number;
	name: string;
	interactive: boolean;
	state: 'initializing' | 'active' | 'terminating' | 'terminated';
	csrssPid: number | null;
	controllerPid: number | null;
	controllerImage: 'wininit.exe' | 'winlogon.exe' | null;
	createdAt: number;
	completedAt: number | null;
	completionStatus: number | null;
}

export interface SmConnectionRecord {
	portHandle: number;
	subsystemType: ImageSubsystemTypeCode;
	sbApiPortName: string;
	clientPid: number;
	connectedAt: number;
}

export interface BootMetricStep {
	name: string;
	startedAtMs: number;
	durationMs: number;
	status: number;
	detail?: string;
}

export interface SmssParallelPhaseMetric {
	phase: string;
	parallel: boolean;
	tasks: string[];
	startedAtMs: number;
	durationMs: number;
	sequentialSumMs: number;
}

export interface SmssBootMetrics {
	startedAtMs: number;
	completedAtMs: number;
	bootDurationMs: number;
	steps: BootMetricStep[];
	parallelPhases?: SmssParallelPhaseMetric[];
	parallelSpeedup?: number;
}

export interface SmssBootReport {
	era: WindowsBootEra;
	smssProcess: SmssProcessRecord;
	sessions: SmSessionRecord[];
	csrssServers: Map<number, CsrssServer>;
	wininit: WininitDaemon | null;
	wininitBoot: WininitBootResult | null;
	winlogonProcess: SmssProcessRecord | null;
	dosDevices: Record<string, string>;
	environment: Record<string, string>;
	knownDlls: KnownDllEntry[];
	subsystems: SubsystemRegistration[];
	bootExecuteResults: BootExecuteResult[];
	pendingRenameResults: ProcessedFileRenameResult[];
	bootMetrics: SmssBootMetrics;
}

export interface SmssOptions {
	era?: WindowsBootEra;
	systemRoot?: string;
	processorCount?: number;
	bootExecute?: string[];
	skipBootExecute?: boolean;
	pendingFileRenameOperations?: Array<PendingFileRenameOp | string>;
	dosDevices?: Record<string, string>;
	environment?: Record<string, string>;
	knownDlls?: string[];
	processTable?: SmssProcessTableHook;
	objectManager?: SmssObjectManagerHook;
	alpc?: CsrAlpcHook;
	fileRenameHook?: SmssFileRenameHook;
	winlogonHook?: SmssWinlogonHook;
	onHardError?: (entry: HardErrorEntry) => HardErrorResponseCode | undefined;
	onBugcheck?: (payload: BugcheckPayload) => void;
}

const DEFAULT_DOS_DEVICES: Record<string, string> = {
	'C:': '\\Device\\HarddiskVolume1',
	'A:': '\\Device\\Floppy0',
	'D:': '\\Device\\CdRom0',
	NUL: '\\Device\\Null',
	CON: '\\Device\\ConDrv',
};

const BASE_KNOWN_DLLS = [
	'ntdll.dll',
	'kernel32.dll',
	'advapi32.dll',
	'gdi32.dll',
	'user32.dll',
	'rpcrt4.dll',
	'ole32.dll',
	'oleaut32.dll',
	'shell32.dll',
	'msvcrt.dll',
	'ws2_32.dll',
];

function defaultSystemRootForEra(era: WindowsBootEra): string {
	if (era === 'NT4' || era === 'Win2K') {
		return 'C:\\WINNT';
	}
	return 'C:\\Windows';
}

function defaultKnownDllsForEra(era: WindowsBootEra): string[] {
	const list = [...BASE_KNOWN_DLLS];
	if (eraUsesWininit(era)) {
		list.push('sechost.dll');
	}
	if (era === 'Win7' || era === 'Win8.1' || era === 'Win10' || era === 'Win11') {
		list.push('kernelbase.dll');
	}
	return list;
}

function normalizePendingRenames(
	raw?: Array<PendingFileRenameOp | string>,
): PendingFileRenameOp[] {
	if (!raw || raw.length === 0) return [];
	if (typeof raw[0] === 'string') {
		const strings = raw as string[];
		const ops: PendingFileRenameOp[] = [];
		for (let i = 0; i < strings.length; i += 2) {
			const source = strings[i];
			const dest = strings[i + 1] ?? '';
			if (!source) continue;
			ops.push({
				source,
				destination: dest.length > 0 ? dest : null,
			});
		}
		return ops;
	}
	return (raw as PendingFileRenameOp[]).map((op) => ({
		source: op.source,
		destination: op.destination && op.destination.length > 0 ? op.destination : null,
	}));
}

function extractImageName(imagePath: string): string {
	const normalized = imagePath.replace(/\//g, '\\');
	const parts = normalized.split('\\');
	return parts[parts.length - 1] || imagePath;
}

/**
 * Standalone NT-style 4-aligned process table with PID 0 (Idle) and PID 4 (System).
 * Can be replaced by a kernel process table hook when integrating with ntoskrnl.ts.
 */
export class InMemoryProcessTable implements SmssProcessTableHook {
	private readonly processes = new Map<number, SmssProcessRecord>();
	private readonly terminationListeners = new Set<(proc: SmssProcessRecord) => void>();
	private nextPid = 260;

	constructor() {
		const now = Date.now();
		this.processes.set(0, {
			pid: 0,
			parentPid: 0,
			imageName: 'System Idle Process',
			imagePath: '',
			commandLine: '',
			sessionId: 0,
			sessionName: 'Services',
			critical: true,
			startedAt: now,
			exitCode: null,
			terminatedAt: null,
		});
		this.processes.set(4, {
			pid: 4,
			parentPid: 0,
			imageName: 'System',
			imagePath: '\\SystemRoot\\System32\\ntoskrnl.exe',
			commandLine: 'ntoskrnl.exe',
			sessionId: 0,
			sessionName: 'Services',
			critical: true,
			startedAt: now,
			exitCode: null,
			terminatedAt: null,
		});
	}

	spawnProcess(spec: {
		parentPid: number;
		imageName: string;
		imagePath: string;
		commandLine: string;
		sessionId: number;
		sessionName: string;
		critical?: boolean;
		pid?: number;
	}): SmssProcessRecord {
		let pid = spec.pid;
		if (pid == null) {
			while (this.processes.has(this.nextPid)) {
				this.nextPid += 4;
			}
			pid = this.nextPid;
			this.nextPid += 4;
		} else if (pid >= this.nextPid) {
			this.nextPid = Math.ceil((pid + 4) / 4) * 4;
		}
		const record: SmssProcessRecord = {
			pid,
			parentPid: spec.parentPid,
			imageName: spec.imageName,
			imagePath: spec.imagePath,
			commandLine: spec.commandLine,
			sessionId: spec.sessionId,
			sessionName: spec.sessionName,
			critical: spec.critical ?? false,
			startedAt: Date.now(),
			exitCode: null,
			terminatedAt: null,
		};
		this.processes.set(pid, record);
		return record;
	}

	getProcess(pid: number): SmssProcessRecord | undefined {
		return this.processes.get(pid);
	}

	listProcesses(): SmssProcessRecord[] {
		return [...this.processes.values()];
	}

	terminateProcess(pid: number, exitCode = 0): SmssProcessRecord | undefined {
		const proc = this.processes.get(pid);
		if (!proc || proc.exitCode !== null) return undefined;
		proc.exitCode = exitCode;
		proc.terminatedAt = Date.now();
		for (const listener of this.terminationListeners) {
			listener(proc);
		}
		return proc;
	}

	onProcessTerminated(listener: (proc: SmssProcessRecord) => void): () => void {
		this.terminationListeners.add(listener);
		return () => {
			this.terminationListeners.delete(listener);
		};
	}
}

export class SmssManager {
	readonly era: WindowsBootEra;
	readonly systemRoot: string;
	readonly processTable: SmssProcessTableHook;

	private readonly processorCount: number;
	private readonly bootExecuteList: string[];
	private readonly pendingRenames: PendingFileRenameOp[];
	private readonly customDosDevices: Record<string, string>;
	private readonly customEnvironment: Record<string, string>;
	private readonly configuredKnownDlls: string[];
	private readonly objectManager?: SmssObjectManagerHook;
	private readonly alpc?: CsrAlpcHook;
	private readonly fileRenameHook?: SmssFileRenameHook;
	private readonly winlogonHook?: SmssWinlogonHook;
	private readonly onHardError?: (entry: HardErrorEntry) => HardErrorResponseCode | undefined;
	private readonly onBugcheck?: (payload: BugcheckPayload) => void;

	private smssProcess: SmssProcessRecord | null = null;
	private readonly dosDevices = new Map<string, string>();
	private readonly environment = new Map<string, string>();
	private readonly knownDlls = new Map<string, KnownDllEntry>();
	private readonly subsystems = new Map<string, SubsystemRegistration>();
	private readonly sessions = new Map<number, SmSessionRecord>();
	private readonly csrssServers = new Map<number, CsrssServer>();
	private readonly smConnections = new Map<number, SmConnectionRecord>();
	private wininit: WininitDaemon | null = null;
	private wininitBoot: WininitBootResult | null = null;
	private winlogonProcess: SmssProcessRecord | null = null;
	private nextPortHandle = 0x200;
	private bootMetrics: SmssBootMetrics = {
		startedAtMs: 0,
		completedAtMs: 0,
		bootDurationMs: 0,
		steps: [],
	};
	private bootReport: SmssBootReport | null = null;

	constructor(options: SmssOptions = {}) {
		this.era = options.era ?? 'Win10';
		this.systemRoot = options.systemRoot ?? defaultSystemRootForEra(this.era);
		this.processorCount = options.processorCount ?? 4;
		this.bootExecuteList = options.bootExecute
			? [...options.bootExecute]
			: options.skipBootExecute
				? []
				: ['autocheck autochk *'];
		this.pendingRenames = normalizePendingRenames(options.pendingFileRenameOperations);
		this.customDosDevices = { ...(options.dosDevices ?? {}) };
		this.customEnvironment = { ...(options.environment ?? {}) };
		this.configuredKnownDlls = options.knownDlls
			? [...options.knownDlls]
			: defaultKnownDllsForEra(this.era);
		this.processTable = options.processTable ?? new InMemoryProcessTable();
		this.objectManager = options.objectManager;
		this.alpc = options.alpc;
		this.fileRenameHook = options.fileRenameHook;
		this.winlogonHook = options.winlogonHook;
		this.onHardError = options.onHardError;
		this.onBugcheck = options.onBugcheck;
	}

	private runStep<T>(name: string, fn: () => { result: T; status?: number; detail?: string }): T {
		const startedAtMs = performance.now();
		const { result, status = SM_STATUS_SUCCESS, detail } = fn();
		const durationMs = performance.now() - startedAtMs;
		this.bootMetrics.steps.push({
			name,
			startedAtMs,
			durationMs,
			status,
			detail,
		});
		return result;
	}

	boot(): SmssBootReport {
		if (this.bootReport) {
			return this.bootReport;
		}

		const bootStart = performance.now();
		this.bootMetrics = {
			startedAtMs: bootStart,
			completedAtMs: bootStart,
			bootDurationMs: 0,
			steps: [],
		};

		// 1. Spawn smss.exe as direct child of System (PID 4) in Session 0.
		const smssProcess = this.runStep('spawnSmss', () => {
			const proc = this.processTable.spawnProcess({
				parentPid: 4,
				imageName: 'smss.exe',
				imagePath: '\\SystemRoot\\System32\\smss.exe',
				commandLine: '\\SystemRoot\\System32\\smss.exe',
				sessionId: 0,
				sessionName: 'Services',
				critical: true,
			});
			this.smssProcess = proc;
			return { result: proc, detail: `PID ${proc.pid} (parent PID 4)` };
		});

		// 2. Initialize NT object directories and \SmApiPort.
		this.runStep('initObjectNamespace', () => {
			this.objectManager?.createDirectory?.('\\GLOBAL??');
			this.objectManager?.createDirectory?.('\\KnownDlls');
			this.objectManager?.createDirectory?.('\\Sessions');
			this.objectManager?.createDirectory?.('\\Windows');
			if (this.alpc) {
				this.alpc.createPort(SM_API_PORT_NAME, 0, smssProcess.pid, (msg) => {
					if (msg && typeof msg === 'object' && 'op' in msg) {
						const req = msg as {
							op: string;
							subsystemType?: ImageSubsystemTypeCode;
							sbApiPortName?: string;
							clientPid?: number;
							sessionId?: number;
							status?: number;
						};
						if (req.op === 'SmConnectToSm' && req.subsystemType != null && req.sbApiPortName) {
							return this.SmConnectToSm(req.subsystemType, req.sbApiPortName, req.clientPid);
						}
						if (req.op === 'SmSessionComplete' && req.sessionId != null) {
							return { status: this.SmSessionComplete(req.sessionId, req.status) };
						}
					}
					return { status: SM_STATUS_INVALID_PARAMETER };
				});
			}
			return { result: undefined, detail: SM_API_PORT_NAME };
		});

		// 3. Process DOS Devices (\GLOBAL?? symbolic links).
		this.runStep('createDosDevices', () => {
			const merged = { ...DEFAULT_DOS_DEVICES, ...this.customDosDevices };
			for (const [name, target] of Object.entries(merged)) {
				this.dosDevices.set(name, target);
				this.objectManager?.createSymbolicLink?.(`\\GLOBAL??\\${name}`, target);
				if (/^[A-Za-z]:$/.test(name) && this.objectManager?.setDrive) {
					this.objectManager.setDrive(name[0], target);
				}
			}
			return { result: this.dosDevices.size, detail: `${this.dosDevices.size} devices` };
		});

		// 4. Build initial system Environment block.
		this.runStep('loadEnvironment', () => {
			const sys32 = `${this.systemRoot}\\system32`;
			const defaults: Record<string, string> = {
				SystemRoot: this.systemRoot,
				ComSpec: `${sys32}\\cmd.exe`,
				Path: `${sys32};${this.systemRoot};${sys32}\\Wbem`,
				TEMP: `${this.systemRoot}\\TEMP`,
				TMP: `${this.systemRoot}\\TEMP`,
				OS: 'Windows_NT',
				NUMBER_OF_PROCESSORS: String(this.processorCount),
			};
			const merged = { ...defaults, ...this.customEnvironment };
			for (const [k, v] of Object.entries(merged)) {
				this.environment.set(k, v);
			}
			return { result: this.environment.size, detail: `SystemRoot=${this.systemRoot}` };
		});

		// 5. Process PendingFileRenameOperations before paging and subsystems start.
		const pendingRenameResults = this.runStep('processPendingFileRenames', () => {
			const results: ProcessedFileRenameResult[] = [];
			for (const op of this.pendingRenames) {
				if (op.destination === null) {
					const ok = this.fileRenameHook?.remove
						? this.fileRenameHook.remove(op.source)
						: true;
					results.push({
						source: op.source,
						destination: null,
						action: 'delete',
						status: ok ? SM_STATUS_SUCCESS : SM_STATUS_UNSUCCESSFUL,
					});
				} else {
					const ok = this.fileRenameHook?.rename
						? this.fileRenameHook.rename(op.source, op.destination)
						: true;
					results.push({
						source: op.source,
						destination: op.destination,
						action: 'rename',
						status: ok ? SM_STATUS_SUCCESS : SM_STATUS_UNSUCCESSFUL,
					});
				}
			}
			return { result: results, detail: `${results.length} operations` };
		});

		// 6. Execute BootExecute native commands (default: autocheck autochk *).
		const bootExecuteResults = this.runStep('runBootExecute', () => {
			const results: BootExecuteResult[] = [];
			for (const rawCmd of this.bootExecuteList) {
				const trimmed = rawCmd.trim();
				if (!trimmed) continue;
				const parts = trimmed.split(/\s+/);
				const program = parts[0];
				const args = parts.slice(1).join(' ');
				const detail =
					program.toLowerCase() === 'autocheck'
						? `verified volumes (${args || '*'})`
						: `executed ${program}`;
				results.push({
					command: trimmed,
					program,
					arguments: args,
					exitStatus: SM_STATUS_SUCCESS,
					detail,
				});
			}
			return { result: results, detail: `${results.length} commands` };
		});

		// 7. Map KnownDlls sections into \KnownDlls.
		this.runStep('loadKnownDlls', () => {
			for (const dll of this.configuredKnownDlls) {
				const sectionPath = `\\KnownDlls\\${dll}`;
				const imagePath = `${this.systemRoot}\\System32\\${dll}`;
				this.knownDlls.set(dll.toLowerCase(), {
					name: dll,
					sectionPath,
					imagePath,
				});
				this.objectManager?.createSection?.(sectionPath, imagePath);
			}
			return { result: this.knownDlls.size, detail: `${this.knownDlls.size} sections` };
		});

		// 8. Register SubSystems (Windows -> csrss.exe).
		this.runStep('initSubsystems', () => {
			const csrssCmd =
				`${this.systemRoot}\\System32\\csrss.exe ObjectDirectory=\\Windows ` +
				'SharedSection=1024,3072,512 Windows=On SubSystemType=Windows ' +
				'ServerDll=basesrv,1 ServerDll=winsrv:UserServerDllInitialization,3 ' +
				'ServerDll=winsrv:ConServerDllInitialization,2 ProfileControl=Off MaxRequestThreads=16';
			this.subsystems.set('Windows', {
				name: 'Windows',
				subsystemType: ImageSubsystemType.IMAGE_SUBSYSTEM_WINDOWS_GUI,
				commandLine: csrssCmd,
				required: true,
				sbApiPortName: null,
				connected: false,
				clientPid: null,
			});
			return { result: this.subsystems.size, detail: 'Windows -> csrss.exe' };
		});

		// 9. Create Session 0 (non-interactive services on Vista+, legacy console on NT4/2K/XP).
		const usesWininit = eraUsesWininit(this.era);
		const session0 = this.runStep('createSession0', () => {
			const rec: SmSessionRecord = {
				sessionId: 0,
				name: 'Services',
				interactive: !usesWininit,
				state: 'initializing',
				csrssPid: null,
				controllerPid: null,
				controllerImage: null,
				createdAt: Date.now(),
				completedAt: null,
				completionStatus: null,
			};
			this.sessions.set(0, rec);
			return { result: rec, detail: rec.interactive ? 'Session 0 (Legacy Interactive)' : 'Session 0 (Services)' };
		});

		// 10. Spawn Session 0 csrss.exe.
		const csrss0 = this.runStep('spawnSession0Csrss', () => {
			return { result: this.spawnCsrssForSession(0), detail: 'Session 0 \\Windows\\ApiPort' };
		});
		session0.csrssPid = csrss0.pid;

		// 11. Create Session 1 (interactive desktop) and spawn Session 1 csrss.exe.
		const session1 = this.runStep('createSession1', () => {
			const rec: SmSessionRecord = {
				sessionId: 1,
				name: 'Console',
				interactive: true,
				state: 'initializing',
				csrssPid: null,
				controllerPid: null,
				controllerImage: null,
				createdAt: Date.now(),
				completedAt: null,
				completionStatus: null,
			};
			this.sessions.set(1, rec);
			return { result: rec, detail: 'Session 1 (Interactive Desktop)' };
		});

		const csrss1 = this.runStep('spawnSession1Csrss', () => {
			return {
				result: this.spawnCsrssForSession(1),
				detail: 'Session 1 \\Sessions\\1\\Windows\\ApiPort',
			};
		});
		session1.csrssPid = csrss1.pid;

		// 12. Spawn era-appropriate session controllers:
		// Vista/Win7/Win8.1/Win10/Win11: wininit.exe (Session 0) + winlogon.exe (Session 1).
		// NT4/Win2K/XP: winlogon.exe (Session 0) directly from smss.exe.
		const sys32 = `${this.systemRoot}\\System32`;
		const envObj = this.getEnvironment();

		if (usesWininit) {
			this.runStep('spawnWininit', () => {
				const wininitProc = this.processTable.spawnProcess({
					parentPid: smssProcess.pid,
					imageName: 'wininit.exe',
					imagePath: `${sys32}\\wininit.exe`,
					commandLine: `${sys32}\\wininit.exe`,
					sessionId: 0,
					sessionName: 'Services',
					critical: true,
				});
				session0.controllerPid = wininitProc.pid;
				session0.controllerImage = 'wininit.exe';
				csrss0.registerProcess(wininitProc.pid, wininitProc.imageName, smssProcess.pid);

				const daemon = new WininitDaemon({
					pid: wininitProc.pid,
					parentPid: smssProcess.pid,
					era: this.era,
					systemRoot: this.systemRoot,
					environment: envObj,
					processTable: this.processTable,
					objectManager: this.objectManager,
					onBugcheck: this.onBugcheck,
				});
				const bootRes = daemon.start();
				for (const spawned of bootRes.spawnedProcesses) {
					csrss0.registerProcess(spawned.pid, spawned.imageName, wininitProc.pid);
				}
				this.wininit = daemon;
				this.wininitBoot = bootRes;
				return { result: bootRes, detail: `wininit.exe PID ${wininitProc.pid}` };
			});

			this.runStep('spawnSession1Winlogon', () => {
				const winlogonProc = this.processTable.spawnProcess({
					parentPid: smssProcess.pid,
					imageName: 'winlogon.exe',
					imagePath: `${sys32}\\winlogon.exe`,
					commandLine: `${sys32}\\winlogon.exe`,
					sessionId: 1,
					sessionName: 'Console',
					critical: true,
				});
				session1.controllerPid = winlogonProc.pid;
				session1.controllerImage = 'winlogon.exe';
				csrss1.registerProcess(winlogonProc.pid, winlogonProc.imageName, smssProcess.pid);
				this.wininit?.markProcessCritical(winlogonProc.pid, winlogonProc.imageName, 1, true);
				this.winlogonProcess = winlogonProc;
				this.winlogonHook?.startWinlogon({
					pid: winlogonProc.pid,
					parentPid: smssProcess.pid,
					sessionId: 1,
					era: this.era,
					systemRoot: this.systemRoot,
					environment: envObj,
				});
				return { result: winlogonProc, detail: `winlogon.exe PID ${winlogonProc.pid} (Session 1)` };
			});
		} else {
			this.runStep('spawnLegacyWinlogon', () => {
				const winlogonProc = this.processTable.spawnProcess({
					parentPid: smssProcess.pid,
					imageName: 'winlogon.exe',
					imagePath: `${sys32}\\winlogon.exe`,
					commandLine: `${sys32}\\winlogon.exe`,
					sessionId: 0,
					sessionName: 'Services',
					critical: true,
				});
				session0.controllerPid = winlogonProc.pid;
				session0.controllerImage = 'winlogon.exe';
				csrss0.registerProcess(winlogonProc.pid, winlogonProc.imageName, smssProcess.pid);
				this.winlogonProcess = winlogonProc;
				this.winlogonHook?.startWinlogon({
					pid: winlogonProc.pid,
					parentPid: smssProcess.pid,
					sessionId: 0,
					era: this.era,
					systemRoot: this.systemRoot,
					environment: envObj,
				});
				return { result: winlogonProc, detail: `winlogon.exe PID ${winlogonProc.pid} (Session 0)` };
			});
		}

		// 13. Complete Session 0 and Session 1 initialization.
		this.SmSessionComplete(0, SM_STATUS_SUCCESS);
		this.SmSessionComplete(1, SM_STATUS_SUCCESS);

		const completedAtMs = performance.now();
		this.bootMetrics.completedAtMs = completedAtMs;
		this.bootMetrics.bootDurationMs = completedAtMs - bootStart;

		this.bootReport = {
			era: this.era,
			smssProcess,
			sessions: this.listSessions(),
			csrssServers: new Map(this.csrssServers),
			wininit: this.wininit,
			wininitBoot: this.wininitBoot,
			winlogonProcess: this.winlogonProcess,
			dosDevices: this.getDosDevices(),
			environment: this.getEnvironment(),
			knownDlls: this.getKnownDlls(),
			subsystems: this.getSubsystems(),
			bootExecuteResults,
			pendingRenameResults,
			bootMetrics: this.getBootMetrics(),
		};
		return this.bootReport;
	}

	private async runStepAsync<T>(
		name: string,
		fn: () => Promise<{ result: T; status?: number; detail?: string }> | { result: T; status?: number; detail?: string },
	): Promise<{ result: T; durationMs: number }> {
		const startedAtMs = performance.now();
		const { result, status = SM_STATUS_SUCCESS, detail } = await fn();
		const durationMs = performance.now() - startedAtMs;
		this.bootMetrics.steps.push({
			name,
			startedAtMs,
			durationMs,
			status,
			detail,
		});
		return { result, durationMs };
	}

	// Parallelized NT HLE boot pipeline: runs independent subsystem init waves
	// (DOS devices, environment, pending renames, BootExecute, KnownDlls, SubSystems),
	// Session 0 + Session 1 CSRSS init, and Session 0 wininit + Session 1 winlogon
	// concurrently via Promise.all, recording per-phase parallel timings in bootMetrics.
	async bootParallel(): Promise<SmssBootReport> {
		if (this.bootReport) {
			return this.bootReport;
		}

		const bootStart = performance.now();
		const parallelPhases: SmssParallelPhaseMetric[] = [];
		this.bootMetrics = {
			startedAtMs: bootStart,
			completedAtMs: bootStart,
			bootDurationMs: 0,
			steps: [],
			parallelPhases,
			parallelSpeedup: 1,
		};

		// Phase 1 (serial root): spawn smss.exe and initialize NT object directories + \SmApiPort.
		const p1Start = performance.now();
		const smssStep = await this.runStepAsync('spawnSmss', () => {
			const proc = this.processTable.spawnProcess({
				parentPid: 4,
				imageName: 'smss.exe',
				imagePath: '\\SystemRoot\\System32\\smss.exe',
				commandLine: '\\SystemRoot\\System32\\smss.exe',
				sessionId: 0,
				sessionName: 'Services',
				critical: true,
			});
			this.smssProcess = proc;
			return { result: proc, detail: `PID ${proc.pid} (parent PID 4)` };
		});
		const smssProcess = smssStep.result;

		const nsStep = await this.runStepAsync('initObjectNamespace', () => {
			this.objectManager?.createDirectory?.('\\GLOBAL??');
			this.objectManager?.createDirectory?.('\\KnownDlls');
			this.objectManager?.createDirectory?.('\\Sessions');
			this.objectManager?.createDirectory?.('\\Windows');
			if (this.alpc) {
				this.alpc.createPort(SM_API_PORT_NAME, 0, smssProcess.pid, (msg) => {
					if (msg && typeof msg === 'object' && 'op' in msg) {
						const req = msg as {
							op: string;
							subsystemType?: ImageSubsystemTypeCode;
							sbApiPortName?: string;
							clientPid?: number;
							sessionId?: number;
							status?: number;
						};
						if (req.op === 'SmConnectToSm' && req.subsystemType != null && req.sbApiPortName) {
							return this.SmConnectToSm(req.subsystemType, req.sbApiPortName, req.clientPid);
						}
						if (req.op === 'SmSessionComplete' && req.sessionId != null) {
							return { status: this.SmSessionComplete(req.sessionId, req.status) };
						}
					}
					return { status: SM_STATUS_INVALID_PARAMETER };
				});
			}
			return { result: undefined, detail: SM_API_PORT_NAME };
		});
		parallelPhases.push({
			phase: 'root-init',
			parallel: false,
			tasks: ['spawnSmss', 'initObjectNamespace'],
			startedAtMs: p1Start,
			durationMs: performance.now() - p1Start,
			sequentialSumMs: smssStep.durationMs + nsStep.durationMs,
		});

		// Phase 2 (parallel wave): DOS devices, environment, pending renames, BootExecute, KnownDlls, SubSystems.
		const p2Start = performance.now();
		const [dosStep, envStep, renameStep, bootExecStep, knownStep, subsysStep] = await Promise.all([
			this.runStepAsync('createDosDevices', () => {
				const merged = { ...DEFAULT_DOS_DEVICES, ...this.customDosDevices };
				for (const [name, target] of Object.entries(merged)) {
					this.dosDevices.set(name, target);
					this.objectManager?.createSymbolicLink?.(`\\GLOBAL??\\${name}`, target);
					if (/^[A-Za-z]:$/.test(name) && this.objectManager?.setDrive) {
						this.objectManager.setDrive(name[0], target);
					}
				}
				return { result: this.dosDevices.size, detail: `${this.dosDevices.size} devices` };
			}),
			this.runStepAsync('loadEnvironment', () => {
				const sys32 = `${this.systemRoot}\\system32`;
				const defaults: Record<string, string> = {
					SystemRoot: this.systemRoot,
					ComSpec: `${sys32}\\cmd.exe`,
					Path: `${sys32};${this.systemRoot};${sys32}\\Wbem`,
					TEMP: `${this.systemRoot}\\TEMP`,
					TMP: `${this.systemRoot}\\TEMP`,
					OS: 'Windows_NT',
					NUMBER_OF_PROCESSORS: String(this.processorCount),
				};
				const merged = { ...defaults, ...this.customEnvironment };
				for (const [k, v] of Object.entries(merged)) {
					this.environment.set(k, v);
				}
				return { result: this.environment.size, detail: `SystemRoot=${this.systemRoot}` };
			}),
			this.runStepAsync('processPendingFileRenames', () => {
				const results: ProcessedFileRenameResult[] = [];
				for (const op of this.pendingRenames) {
					if (op.destination === null) {
						const ok = this.fileRenameHook?.remove
							? this.fileRenameHook.remove(op.source)
							: true;
						results.push({
							source: op.source,
							destination: null,
							action: 'delete',
							status: ok ? SM_STATUS_SUCCESS : SM_STATUS_UNSUCCESSFUL,
						});
					} else {
						const ok = this.fileRenameHook?.rename
							? this.fileRenameHook.rename(op.source, op.destination)
							: true;
						results.push({
							source: op.source,
							destination: op.destination,
							action: 'rename',
							status: ok ? SM_STATUS_SUCCESS : SM_STATUS_UNSUCCESSFUL,
						});
					}
				}
				return { result: results, detail: `${results.length} operations` };
			}),
			this.runStepAsync('runBootExecute', () => {
				const results: BootExecuteResult[] = [];
				for (const rawCmd of this.bootExecuteList) {
					const trimmed = rawCmd.trim();
					if (!trimmed) continue;
					const parts = trimmed.split(/\s+/);
					const program = parts[0];
					const args = parts.slice(1).join(' ');
					const detail =
						program.toLowerCase() === 'autocheck'
							? `verified volumes (${args || '*'})`
							: `executed ${program}`;
					results.push({
						command: trimmed,
						program,
						arguments: args,
						exitStatus: SM_STATUS_SUCCESS,
						detail,
					});
				}
				return { result: results, detail: `${results.length} commands` };
			}),
			this.runStepAsync('loadKnownDlls', () => {
				for (const dll of this.configuredKnownDlls) {
					const sectionPath = `\\KnownDlls\\${dll}`;
					const imagePath = `${this.systemRoot}\\System32\\${dll}`;
					this.knownDlls.set(dll.toLowerCase(), {
						name: dll,
						sectionPath,
						imagePath,
					});
					this.objectManager?.createSection?.(sectionPath, imagePath);
				}
				return { result: this.knownDlls.size, detail: `${this.knownDlls.size} sections` };
			}),
			this.runStepAsync('initSubsystems', () => {
				const csrssCmd =
					`${this.systemRoot}\\System32\\csrss.exe ObjectDirectory=\\Windows ` +
					'SharedSection=1024,3072,512 Windows=On SubSystemType=Windows ' +
					'ServerDll=basesrv,1 ServerDll=winsrv:UserServerDllInitialization,3 ' +
					'ServerDll=winsrv:ConServerDllInitialization,2 ProfileControl=Off MaxRequestThreads=16';
				this.subsystems.set('Windows', {
					name: 'Windows',
					subsystemType: ImageSubsystemType.IMAGE_SUBSYSTEM_WINDOWS_GUI,
					commandLine: csrssCmd,
					required: true,
					sbApiPortName: null,
					connected: false,
					clientPid: null,
				});
				return { result: this.subsystems.size, detail: 'Windows -> csrss.exe' };
			}),
		]);
		const pendingRenameResults = renameStep.result;
		const bootExecuteResults = bootExecStep.result;
		parallelPhases.push({
			phase: 'subsystem-env-init',
			parallel: true,
			tasks: [
				'createDosDevices',
				'loadEnvironment',
				'processPendingFileRenames',
				'runBootExecute',
				'loadKnownDlls',
				'initSubsystems',
			],
			startedAtMs: p2Start,
			durationMs: performance.now() - p2Start,
			sequentialSumMs:
				dosStep.durationMs +
				envStep.durationMs +
				renameStep.durationMs +
				bootExecStep.durationMs +
				knownStep.durationMs +
				subsysStep.durationMs,
		});

		// Phase 3 (parallel wave): create Session 0 + csrss0 and Session 1 + csrss1 concurrently.
		const usesWininit = eraUsesWininit(this.era);
		const p3Start = performance.now();
		const [s0Bundle, s1Bundle] = await Promise.all([
			(async () => {
				const s0Step = await this.runStepAsync('createSession0', () => {
					const rec: SmSessionRecord = {
						sessionId: 0,
						name: 'Services',
						interactive: !usesWininit,
						state: 'initializing',
						csrssPid: null,
						controllerPid: null,
						controllerImage: null,
						createdAt: Date.now(),
						completedAt: null,
						completionStatus: null,
					};
					this.sessions.set(0, rec);
					return { result: rec, detail: rec.interactive ? 'Session 0 (Legacy Interactive)' : 'Session 0 (Services)' };
				});
				const c0Step = await this.runStepAsync('spawnSession0Csrss', () => ({
					result: this.spawnCsrssForSession(0),
					detail: 'Session 0 \\Windows\\ApiPort',
				}));
				s0Step.result.csrssPid = c0Step.result.pid;
				return {
					session: s0Step.result,
					csrss: c0Step.result,
					seqMs: s0Step.durationMs + c0Step.durationMs,
				};
			})(),
			(async () => {
				const s1Step = await this.runStepAsync('createSession1', () => {
					const rec: SmSessionRecord = {
						sessionId: 1,
						name: 'Console',
						interactive: true,
						state: 'initializing',
						csrssPid: null,
						controllerPid: null,
						controllerImage: null,
						createdAt: Date.now(),
						completedAt: null,
						completionStatus: null,
					};
					this.sessions.set(1, rec);
					return { result: rec, detail: 'Session 1 (Interactive Desktop)' };
				});
				const c1Step = await this.runStepAsync('spawnSession1Csrss', () => ({
					result: this.spawnCsrssForSession(1),
					detail: 'Session 1 \\Sessions\\1\\Windows\\ApiPort',
				}));
				s1Step.result.csrssPid = c1Step.result.pid;
				return {
					session: s1Step.result,
					csrss: c1Step.result,
					seqMs: s1Step.durationMs + c1Step.durationMs,
				};
			})(),
		]);
		const session0 = s0Bundle.session;
		const csrss0 = s0Bundle.csrss;
		const session1 = s1Bundle.session;
		const csrss1 = s1Bundle.csrss;
		parallelPhases.push({
			phase: 'session-csrss-init',
			parallel: true,
			tasks: ['createSession0+spawnSession0Csrss', 'createSession1+spawnSession1Csrss'],
			startedAtMs: p3Start,
			durationMs: performance.now() - p3Start,
			sequentialSumMs: s0Bundle.seqMs + s1Bundle.seqMs,
		});

		// Phase 4 (parallel wave on Vista+): spawn wininit.exe (Session 0) and winlogon.exe (Session 1) concurrently.
		const sys32 = `${this.systemRoot}\\System32`;
		const envObj = this.getEnvironment();
		const p4Start = performance.now();

		if (usesWininit) {
			const [wininitStep, winlogonStep] = await Promise.all([
				this.runStepAsync('spawnWininit', () => {
					const wininitProc = this.processTable.spawnProcess({
						parentPid: smssProcess.pid,
						imageName: 'wininit.exe',
						imagePath: `${sys32}\\wininit.exe`,
						commandLine: `${sys32}\\wininit.exe`,
						sessionId: 0,
						sessionName: 'Services',
						critical: true,
					});
					session0.controllerPid = wininitProc.pid;
					session0.controllerImage = 'wininit.exe';
					csrss0.registerProcess(wininitProc.pid, wininitProc.imageName, smssProcess.pid);

					const daemon = new WininitDaemon({
						pid: wininitProc.pid,
						parentPid: smssProcess.pid,
						era: this.era,
						systemRoot: this.systemRoot,
						environment: envObj,
						processTable: this.processTable,
						objectManager: this.objectManager,
						onBugcheck: this.onBugcheck,
					});
					const bootRes = daemon.start();
					for (const spawned of bootRes.spawnedProcesses) {
						csrss0.registerProcess(spawned.pid, spawned.imageName, wininitProc.pid);
					}
					this.wininit = daemon;
					this.wininitBoot = bootRes;
					return { result: bootRes, detail: `wininit.exe PID ${wininitProc.pid}` };
				}),
				this.runStepAsync('spawnSession1Winlogon', async () => {
					const winlogonProc = this.processTable.spawnProcess({
						parentPid: smssProcess.pid,
						imageName: 'winlogon.exe',
						imagePath: `${sys32}\\winlogon.exe`,
						commandLine: `${sys32}\\winlogon.exe`,
						sessionId: 1,
						sessionName: 'Console',
						critical: true,
					});
					session1.controllerPid = winlogonProc.pid;
					session1.controllerImage = 'winlogon.exe';
					csrss1.registerProcess(winlogonProc.pid, winlogonProc.imageName, smssProcess.pid);
					this.winlogonProcess = winlogonProc;
					await this.winlogonHook?.startWinlogon({
						pid: winlogonProc.pid,
						parentPid: smssProcess.pid,
						sessionId: 1,
						era: this.era,
						systemRoot: this.systemRoot,
						environment: envObj,
					});
					return { result: winlogonProc, detail: `winlogon.exe PID ${winlogonProc.pid} (Session 1)` };
				}),
			]);
			if (this.winlogonProcess) {
				this.wininit?.markProcessCritical(
					this.winlogonProcess.pid,
					this.winlogonProcess.imageName,
					1,
					true,
				);
			}
			parallelPhases.push({
				phase: 'session-controllers',
				parallel: true,
				tasks: ['spawnWininit', 'spawnSession1Winlogon'],
				startedAtMs: p4Start,
				durationMs: performance.now() - p4Start,
				sequentialSumMs: wininitStep.durationMs + winlogonStep.durationMs,
			});
		} else {
			const legacyStep = await this.runStepAsync('spawnLegacyWinlogon', async () => {
				const winlogonProc = this.processTable.spawnProcess({
					parentPid: smssProcess.pid,
					imageName: 'winlogon.exe',
					imagePath: `${sys32}\\winlogon.exe`,
					commandLine: `${sys32}\\winlogon.exe`,
					sessionId: 0,
					sessionName: 'Services',
					critical: true,
				});
				session0.controllerPid = winlogonProc.pid;
				session0.controllerImage = 'winlogon.exe';
				csrss0.registerProcess(winlogonProc.pid, winlogonProc.imageName, smssProcess.pid);
				this.winlogonProcess = winlogonProc;
				await this.winlogonHook?.startWinlogon({
					pid: winlogonProc.pid,
					parentPid: smssProcess.pid,
					sessionId: 0,
					era: this.era,
					systemRoot: this.systemRoot,
					environment: envObj,
				});
				return { result: winlogonProc, detail: `winlogon.exe PID ${winlogonProc.pid} (Session 0)` };
			});
			parallelPhases.push({
				phase: 'session-controllers',
				parallel: false,
				tasks: ['spawnLegacyWinlogon'],
				startedAtMs: p4Start,
				durationMs: performance.now() - p4Start,
				sequentialSumMs: legacyStep.durationMs,
			});
		}

		// Phase 5: Complete Session 0 and Session 1 initialization.
		this.SmSessionComplete(0, SM_STATUS_SUCCESS);
		this.SmSessionComplete(1, SM_STATUS_SUCCESS);

		const completedAtMs = performance.now();
		const totalDurationMs = Math.max(0.0001, completedAtMs - bootStart);
		const totalSeqMs = parallelPhases.reduce((acc, p) => acc + p.sequentialSumMs, 0);
		this.bootMetrics.completedAtMs = completedAtMs;
		this.bootMetrics.bootDurationMs = completedAtMs - bootStart;
		this.bootMetrics.parallelSpeedup = totalSeqMs > 0 ? Math.max(1, totalSeqMs / totalDurationMs) : 1;

		this.bootReport = {
			era: this.era,
			smssProcess,
			sessions: this.listSessions(),
			csrssServers: new Map(this.csrssServers),
			wininit: this.wininit,
			wininitBoot: this.wininitBoot,
			winlogonProcess: this.winlogonProcess,
			dosDevices: this.getDosDevices(),
			environment: this.getEnvironment(),
			knownDlls: this.getKnownDlls(),
			subsystems: this.getSubsystems(),
			bootExecuteResults,
			pendingRenameResults,
			bootMetrics: this.getBootMetrics(),
		};
		return this.bootReport;
	}

	private spawnCsrssForSession(sessionId: number): CsrssServer {
		const smssPid = this.smssProcess?.pid ?? 260;
		const subsys = this.subsystems.get('Windows');
		const sys32 = `${this.systemRoot}\\System32`;
		const proc = this.processTable.spawnProcess({
			parentPid: smssPid,
			imageName: 'csrss.exe',
			imagePath: `${sys32}\\csrss.exe`,
			commandLine: subsys?.commandLine ?? `${sys32}\\csrss.exe`,
			sessionId,
			sessionName: sessionId === 0 ? 'Services' : 'Console',
			critical: true,
		});

		const server = new CsrssServer({
			pid: proc.pid,
			parentPid: smssPid,
			sessionId,
			alpc: this.alpc,
			onHardError: this.onHardError,
		});
		server.start();
		this.csrssServers.set(sessionId, server);
		this.SmConnectToSm(
			ImageSubsystemType.IMAGE_SUBSYSTEM_WINDOWS_GUI,
			server.sessionApiPortName,
			proc.pid,
		);
		return server;
	}

	SmConnectToSm(
		subsystemType: ImageSubsystemTypeCode,
		sbApiPortName: string,
		clientPid = 0,
	): { status: number; portHandle: number; sessionManagerPid: number } {
		if (!sbApiPortName) {
			return {
				status: SM_STATUS_INVALID_PARAMETER,
				portHandle: -1,
				sessionManagerPid: this.smssProcess?.pid ?? 0,
			};
		}
		const portHandle = this.nextPortHandle;
		this.nextPortHandle += 4;
		const record: SmConnectionRecord = {
			portHandle,
			subsystemType,
			sbApiPortName,
			clientPid,
			connectedAt: Date.now(),
		};
		this.smConnections.set(portHandle, record);

		for (const subsys of this.subsystems.values()) {
			if (subsys.subsystemType === subsystemType) {
				subsys.connected = true;
				subsys.sbApiPortName = sbApiPortName;
				subsys.clientPid = clientPid;
			}
		}

		return {
			status: SM_STATUS_SUCCESS,
			portHandle,
			sessionManagerPid: this.smssProcess?.pid ?? 0,
		};
	}

	SmExecuteProgram(
		imagePath: string,
		args = '',
		sessionId = 0,
	): { status: number; process?: SmssProcessRecord } {
		const trimmed = imagePath.trim();
		if (!trimmed) {
			return { status: SM_STATUS_INVALID_PARAMETER };
		}
		const imageName = extractImageName(trimmed);
		const commandLine = args ? `${trimmed} ${args}` : trimmed;
		const session = this.sessions.get(sessionId);
		const proc = this.processTable.spawnProcess({
			parentPid: this.smssProcess?.pid ?? 260,
			imageName,
			imagePath: trimmed,
			commandLine,
			sessionId,
			sessionName: session?.name ?? (sessionId === 0 ? 'Services' : 'Console'),
			critical: false,
		});
		const csrss = this.csrssServers.get(sessionId);
		if (csrss && csrss.isRunning()) {
			csrss.registerProcess(proc.pid, proc.imageName, proc.parentPid);
		}
		return {
			status: CSR_STATUS_SUCCESS,
			process: proc,
		};
	}

	SmSessionComplete(sessionId: number, status = SM_STATUS_SUCCESS): number {
		const session = this.sessions.get(sessionId);
		if (!session) {
			return SM_STATUS_OBJECT_NAME_NOT_FOUND;
		}
		session.state = status === SM_STATUS_SUCCESS ? 'active' : 'terminated';
		session.completedAt = Date.now();
		session.completionStatus = status;
		return SM_STATUS_SUCCESS;
	}

	getBootMetrics(): SmssBootMetrics {
		return {
			startedAtMs: this.bootMetrics.startedAtMs,
			completedAtMs: this.bootMetrics.completedAtMs,
			bootDurationMs: this.bootMetrics.bootDurationMs,
			steps: this.bootMetrics.steps.map((s) => ({ ...s })),
			...(this.bootMetrics.parallelPhases
				? {
						parallelPhases: this.bootMetrics.parallelPhases.map((p) => ({
							...p,
							tasks: [...p.tasks],
						})),
						parallelSpeedup: this.bootMetrics.parallelSpeedup,
					}
				: {}),
		};
	}

	getDosDevices(): Record<string, string> {
		return Object.fromEntries(this.dosDevices.entries());
	}

	getEnvironment(): Record<string, string> {
		return Object.fromEntries(this.environment.entries());
	}

	getKnownDlls(): KnownDllEntry[] {
		return [...this.knownDlls.values()];
	}

	getSubsystems(): SubsystemRegistration[] {
		return [...this.subsystems.values()];
	}

	getSession(sessionId: number): SmSessionRecord | undefined {
		return this.sessions.get(sessionId);
	}

	listSessions(): SmSessionRecord[] {
		return [...this.sessions.values()];
	}

	getCsrss(sessionId: number): CsrssServer | undefined {
		return this.csrssServers.get(sessionId);
	}

	getWininit(): WininitDaemon | null {
		return this.wininit;
	}

	getSmConnections(): SmConnectionRecord[] {
		return [...this.smConnections.values()];
	}

	shutdown(): void {
		this.wininit?.stop();
		for (const csrss of this.csrssServers.values()) {
			csrss.stop();
		}
	}
}

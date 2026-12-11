// Windows Start-Up Application (wininit.exe) for Vista/Win7/8.1/10/11 Session 0.
// Initializes the Session 0 user-mode environment, spawns services.exe, lsass.exe,
// and era-specific Session 0 daemons (lsm.exe on Vista/Win7/8.1, fontdrvhost.exe on Win10/11),
// and monitors critical system processes for CRITICAL_PROCESS_DIED (0x000000EF) bugchecks.

export const BUGCHECK_CRITICAL_PROCESS_DIED = 0x000000ef;

export type WininitEra = 'NT4' | 'Win2K' | 'WinXP' | 'Vista' | 'Win7' | 'Win8.1' | 'Win10' | 'Win11';

export const DEFAULT_CRITICAL_IMAGE_NAMES = [
	'smss.exe',
	'csrss.exe',
	'wininit.exe',
	'services.exe',
	'lsass.exe',
	'winlogon.exe',
] as const;

export interface WininitProcessRecord {
	pid: number;
	parentPid: number;
	imageName: string;
	imagePath: string;
	commandLine: string;
	sessionId: number;
	sessionName: string;
	critical: boolean;
	startedAt: number;
	exitCode: number | null;
	terminatedAt: number | null;
}

export interface WininitProcessTableHook {
	spawnProcess(spec: {
		parentPid: number;
		imageName: string;
		imagePath: string;
		commandLine: string;
		sessionId: number;
		sessionName: string;
		critical?: boolean;
		pid?: number;
	}): WininitProcessRecord;
	getProcess(pid: number): WininitProcessRecord | undefined;
	listProcesses(): WininitProcessRecord[];
	terminateProcess?(pid: number, exitCode?: number): WininitProcessRecord | undefined;
	onProcessTerminated?(listener: (proc: WininitProcessRecord) => void): () => void;
}

export interface WininitObjectManagerHook {
	createDirectory?(path: string): number;
	createSymbolicLink?(linkPath: string, targetPath: string): number;
}

export interface CriticalProcessEntry {
	pid: number;
	imageName: string;
	sessionId: number;
	breakOnTermination: boolean;
	registeredAt: number;
}

export interface BugcheckPayload {
	code: number;
	codeName: 'CRITICAL_PROCESS_DIED';
	parameters: [number, number, number, number];
	pid: number;
	imageName: string;
	sessionId: number;
	exitCode: number;
	timestamp: number;
	era: WininitEra;
	message: string;
}

export interface Session0EnvironmentState {
	initialized: boolean;
	windowStation: string;
	desktop: string;
	baseNamedObjects: string;
	tempDirectory: string;
	environment: Record<string, string>;
}

export interface WininitBootResult {
	wininitPid: number;
	sessionId: number;
	era: WininitEra;
	session0Environment: Session0EnvironmentState;
	servicesProcess: WininitProcessRecord;
	lsassProcess: WininitProcessRecord;
	lsmProcess: WininitProcessRecord | null;
	fontdrvhostProcess: WininitProcessRecord | null;
	spawnedProcesses: WininitProcessRecord[];
	criticalProcesses: CriticalProcessEntry[];
	durationMs: number;
}

export interface WininitOptions {
	pid: number;
	parentPid?: number;
	era: WininitEra;
	systemRoot?: string;
	environment?: Record<string, string>;
	processTable: WininitProcessTableHook;
	objectManager?: WininitObjectManagerHook;
	onBugcheck?: (payload: BugcheckPayload) => void;
}

export function eraUsesWininit(era: WininitEra): boolean {
	return era === 'Vista' || era === 'Win7' || era === 'Win8.1' || era === 'Win10' || era === 'Win11';
}

export function eraUsesLsm(era: WininitEra): boolean {
	return era === 'Vista' || era === 'Win7' || era === 'Win8.1';
}

export function eraUsesFontDrvHost(era: WininitEra): boolean {
	return era === 'Win10' || era === 'Win11';
}

export function isDefaultCriticalImageName(imageName: string): boolean {
	const lower = imageName.trim().toLowerCase();
	return (DEFAULT_CRITICAL_IMAGE_NAMES as readonly string[]).includes(lower);
}

export class WininitDaemon {
	readonly pid: number;
	readonly parentPid: number;
	readonly sessionId = 0;
	readonly era: WininitEra;
	readonly systemRoot: string;

	private readonly processTable: WininitProcessTableHook;
	private readonly objectManager?: WininitObjectManagerHook;
	private readonly baseEnvironment: Record<string, string>;
	private readonly criticalProcesses = new Map<number, CriticalProcessEntry>();
	private readonly bugcheckListeners = new Set<(payload: BugcheckPayload) => void>();
	private readonly bugchecks: BugcheckPayload[] = [];
	private unsubscribeTermination: (() => void) | null = null;
	private started = false;
	private bootResult: WininitBootResult | null = null;

	constructor(options: WininitOptions) {
		this.pid = options.pid;
		this.parentPid = options.parentPid ?? 260;
		this.era = options.era;
		this.systemRoot = options.systemRoot ?? 'C:\\Windows';
		this.processTable = options.processTable;
		this.objectManager = options.objectManager;
		this.baseEnvironment = { ...(options.environment ?? {}) };
		if (options.onBugcheck) {
			this.bugcheckListeners.add(options.onBugcheck);
		}
	}

	onBugcheck(listener: (payload: BugcheckPayload) => void): () => void {
		this.bugcheckListeners.add(listener);
		return () => {
			this.bugcheckListeners.delete(listener);
		};
	}

	markProcessCritical(
		pid: number,
		imageName: string,
		sessionId = 0,
		breakOnTermination = true,
	): CriticalProcessEntry {
		const entry: CriticalProcessEntry = {
			pid,
			imageName,
			sessionId,
			breakOnTermination,
			registeredAt: Date.now(),
		};
		this.criticalProcesses.set(pid, entry);
		return entry;
	}

	unmarkProcessCritical(pid: number): boolean {
		return this.criticalProcesses.delete(pid);
	}

	isProcessCritical(pid: number): boolean {
		const entry = this.criticalProcesses.get(pid);
		return entry?.breakOnTermination === true;
	}

	listCriticalProcesses(): CriticalProcessEntry[] {
		return [...this.criticalProcesses.values()];
	}

	getBugchecks(): BugcheckPayload[] {
		return [...this.bugchecks];
	}

	getLastBugcheck(): BugcheckPayload | null {
		return this.bugchecks.length > 0 ? this.bugchecks[this.bugchecks.length - 1] : null;
	}

	getBootResult(): WininitBootResult | null {
		return this.bootResult;
	}

	start(): WininitBootResult {
		if (this.started && this.bootResult) {
			return this.bootResult;
		}
		if (!eraUsesWininit(this.era)) {
			throw new Error(`wininit.exe is not used in era ${this.era}; use winlogon.exe directly`);
		}

		const t0 = performance.now();
		this.started = true;

		// Initialize Session 0 user-mode namespace and non-interactive window station.
		const baseNamedObjects = '\\Sessions\\0\\BaseNamedObjects';
		const windowStation = 'Service-0x0-3e7$';
		const desktop = 'Default';
		const tempDirectory = `${this.systemRoot}\\TEMP`;

		this.objectManager?.createDirectory?.('\\Sessions\\0');
		this.objectManager?.createDirectory?.(baseNamedObjects);
		this.objectManager?.createDirectory?.('\\Sessions\\0\\Windows');
		this.objectManager?.createDirectory?.('\\Sessions\\0\\Windows\\WindowStations');
		this.objectManager?.createDirectory?.(
			`\\Sessions\\0\\Windows\\WindowStations\\${windowStation}`,
		);

		const session0Env: Record<string, string> = {
			...this.baseEnvironment,
			SystemRoot: this.systemRoot,
			TEMP: tempDirectory,
			TMP: tempDirectory,
			SESSIONNAME: 'Services',
			USERNAME: 'SYSTEM',
		};

		const session0Environment: Session0EnvironmentState = {
			initialized: true,
			windowStation,
			desktop,
			baseNamedObjects,
			tempDirectory,
			environment: session0Env,
		};

		// Register already-running critical boot processes (smss.exe, csrss.exe, wininit.exe, etc.).
		for (const proc of this.processTable.listProcesses()) {
			if (proc.exitCode === null && (proc.critical || isDefaultCriticalImageName(proc.imageName))) {
				this.markProcessCritical(proc.pid, proc.imageName, proc.sessionId, true);
			}
		}
		this.markProcessCritical(this.pid, 'wininit.exe', 0, true);

		const sys32 = `${this.systemRoot}\\System32`;
		const spawnedProcesses: WininitProcessRecord[] = [];

		// 1. Spawn Service Control Manager (services.exe) in Session 0.
		const servicesProcess = this.processTable.spawnProcess({
			parentPid: this.pid,
			imageName: 'services.exe',
			imagePath: `${sys32}\\services.exe`,
			commandLine: `${sys32}\\services.exe`,
			sessionId: 0,
			sessionName: 'Services',
			critical: true,
		});
		this.markProcessCritical(servicesProcess.pid, servicesProcess.imageName, 0, true);
		spawnedProcesses.push(servicesProcess);

		// 2. Spawn Local Security Authority Subsystem Service (lsass.exe) in Session 0.
		const lsassProcess = this.processTable.spawnProcess({
			parentPid: this.pid,
			imageName: 'lsass.exe',
			imagePath: `${sys32}\\lsass.exe`,
			commandLine: `${sys32}\\lsass.exe`,
			sessionId: 0,
			sessionName: 'Services',
			critical: true,
		});
		this.markProcessCritical(lsassProcess.pid, lsassProcess.imageName, 0, true);
		spawnedProcesses.push(lsassProcess);

		// 3. Era-specific Session 0 daemon: lsm.exe on Vista/Win7/Win8.1, fontdrvhost.exe on Win10/Win11.
		let lsmProcess: WininitProcessRecord | null = null;
		let fontdrvhostProcess: WininitProcessRecord | null = null;

		if (eraUsesLsm(this.era)) {
			lsmProcess = this.processTable.spawnProcess({
				parentPid: this.pid,
				imageName: 'lsm.exe',
				imagePath: `${sys32}\\lsm.exe`,
				commandLine: `${sys32}\\lsm.exe`,
				sessionId: 0,
				sessionName: 'Services',
				critical: true,
			});
			this.markProcessCritical(lsmProcess.pid, lsmProcess.imageName, 0, true);
			spawnedProcesses.push(lsmProcess);
		} else if (eraUsesFontDrvHost(this.era)) {
			fontdrvhostProcess = this.processTable.spawnProcess({
				parentPid: this.pid,
				imageName: 'fontdrvhost.exe',
				imagePath: `${sys32}\\fontdrvhost.exe`,
				commandLine: 'fontdrvhost.exe',
				sessionId: 0,
				sessionName: 'Services',
				critical: false,
			});
			spawnedProcesses.push(fontdrvhostProcess);
		}

		// Subscribe to process termination events so critical process deaths trigger 0x000000EF.
		if (this.processTable.onProcessTerminated) {
			this.unsubscribeTermination = this.processTable.onProcessTerminated((proc) => {
				this.handleProcessTermination(proc.pid, proc.exitCode ?? 1);
			});
		}

		const durationMs = performance.now() - t0;
		this.bootResult = {
			wininitPid: this.pid,
			sessionId: 0,
			era: this.era,
			session0Environment,
			servicesProcess,
			lsassProcess,
			lsmProcess,
			fontdrvhostProcess,
			spawnedProcesses,
			criticalProcesses: this.listCriticalProcesses(),
			durationMs,
		};
		return this.bootResult;
	}

	stop(): void {
		if (this.unsubscribeTermination) {
			this.unsubscribeTermination();
			this.unsubscribeTermination = null;
		}
		this.started = false;
	}

	handleProcessTermination(pid: number, exitCode = 1): BugcheckPayload | null {
		const entry = this.criticalProcesses.get(pid);
		if (!entry || !entry.breakOnTermination) {
			return null;
		}
		const payload: BugcheckPayload = {
			code: BUGCHECK_CRITICAL_PROCESS_DIED,
			codeName: 'CRITICAL_PROCESS_DIED',
			parameters: [pid >>> 0, 0, entry.sessionId >>> 0, exitCode >>> 0],
			pid,
			imageName: entry.imageName,
			sessionId: entry.sessionId,
			exitCode,
			timestamp: Date.now(),
			era: this.era,
			message: `CRITICAL_PROCESS_DIED (0x000000EF): ${entry.imageName} (PID ${pid}, Session ${entry.sessionId}) terminated unexpectedly with exit code 0x${(exitCode >>> 0).toString(16).padStart(8, '0')}`,
		};
		this.bugchecks.push(payload);
		for (const listener of this.bugcheckListeners) {
			listener(payload);
		}
		return payload;
	}
}

// Client/Server Runtime Subsystem (csrss.exe), modeled on ReactOS/LibreNT subsystems/win32/csrsrv/.
// Hosts \Windows\ApiPort per session, console attachment, CSR process/thread registration,
// NtRaiseHardError structured error queue, and deterministic shutdown ordering.

export const CSR_STATUS_SUCCESS = 0x00000000;
export const CSR_STATUS_UNSUCCESSFUL = 0xc0000001;
export const CSR_STATUS_NOT_IMPLEMENTED = 0xc0000002;
export const CSR_STATUS_INVALID_PARAMETER = 0xc000000d;
export const CSR_STATUS_ACCESS_DENIED = 0xc0000022;
export const CSR_STATUS_OBJECT_NAME_NOT_FOUND = 0xc0000034;
export const CSR_STATUS_OBJECT_NAME_COLLISION = 0xc0000035;
export const CSR_STATUS_PORT_DISCONNECTED = 0xc0000037;

export const ATTACH_PARENT_PROCESS = -1;
export const DEFAULT_SHUTDOWN_LEVEL = 0x0280;
export const MIN_SHUTDOWN_LEVEL = 0x0000;
export const MAX_SHUTDOWN_LEVEL = 0x04ff;
export const SHUTDOWN_NORETRY = 0x00000001;

export const WM_QUERYENDSESSION = 0x0011;
export const WM_ENDSESSION = 0x0016;

export const EndSessionFlags = {
	ENDSESSION_NONE: 0x00000000,
	ENDSESSION_CLOSEAPP: 0x00000001,
	ENDSESSION_CRITICAL: 0x40000000,
	ENDSESSION_LOGOFF: 0x80000000,
} as const;

export const HardErrorResponseOption = {
	OptionAbortRetryIgnore: 0,
	OptionOk: 1,
	OptionOkCancel: 2,
	OptionRetryCancel: 3,
	OptionYesNo: 4,
	OptionYesNoCancel: 5,
	OptionShutdownSystem: 6,
} as const;

export type HardErrorResponseOptionCode =
	(typeof HardErrorResponseOption)[keyof typeof HardErrorResponseOption];

export const HardErrorResponse = {
	ResponseReturnToCaller: 0,
	ResponseNotHandled: 1,
	ResponseAbort: 2,
	ResponseCancel: 3,
	ResponseIgnore: 4,
	ResponseNo: 5,
	ResponseOk: 6,
	ResponseRetry: 7,
	ResponseYes: 8,
} as const;

export type HardErrorResponseCode = (typeof HardErrorResponse)[keyof typeof HardErrorResponse];

export const CsrApiNumber = {
	CSR_API_CREATE_PROCESS: 0x00010000,
	CSR_API_CREATE_THREAD: 0x00010001,
	CSR_API_TERMINATE_PROCESS: 0x00010002,
	CSR_API_EXIT_THREAD: 0x00010003,
	CSR_API_GET_SHUTDOWN_PARAMETERS: 0x00010004,
	CSR_API_SET_SHUTDOWN_PARAMETERS: 0x00010005,
	CSR_API_ALLOC_CONSOLE: 0x00020000,
	CSR_API_ATTACH_CONSOLE: 0x00020001,
	CSR_API_FREE_CONSOLE: 0x00020002,
	CSR_API_RAISE_HARD_ERROR: 0x00030000,
	CSR_API_SHUTDOWN_PROCESSES: 0x00030001,
} as const;

export type CsrApiNumberCode = (typeof CsrApiNumber)[keyof typeof CsrApiNumber];

export interface CsrAlpcPortEndpoint {
	portName: string;
	sessionId: number;
	ownerPid: number;
	send(message: unknown): unknown;
	close(): void;
}

export interface CsrAlpcHook {
	createPort(
		portName: string,
		sessionId: number,
		ownerPid: number,
		handler: (message: unknown) => unknown,
	): CsrAlpcPortEndpoint;
	closePort?(portName: string): void;
}

export interface CsrThreadRecord {
	tid: number;
	pid: number;
	registeredAt: number;
}

export interface CsrProcessRecord {
	pid: number;
	parentPid: number;
	sessionId: number;
	imageName: string;
	shutdownLevel: number;
	shutdownFlags: number;
	consoleId: number | null;
	threads: Map<number, CsrThreadRecord>;
	registeredAt: number;
}

export interface CsrConsoleRecord {
	consoleId: number;
	sessionId: number;
	ownerPid: number;
	attachedPids: Set<number>;
	title: string;
	width: number;
	height: number;
	outputLines: string[];
	createdAt: number;
}

export interface HardErrorEntry {
	id: number;
	errorStatus: number;
	parameters: Array<string | number>;
	validResponseOptions: HardErrorResponseOptionCode;
	sourcePid: number;
	sessionId: number;
	timestamp: number;
	response: HardErrorResponseCode;
	resolved: boolean;
	message: string;
}

export interface CsrShutdownMessageEvent {
	message: typeof WM_QUERYENDSESSION | typeof WM_ENDSESSION;
	messageName: 'WM_QUERYENDSESSION' | 'WM_ENDSESSION';
	pid: number;
	imageName: string;
	shutdownLevel: number;
	shutdownFlags: number;
	ending: boolean;
	flags: number;
	accepted: boolean;
}

export interface CsrShutdownResult {
	status: number;
	sessionId: number;
	completed: boolean;
	abortedByPid: number | null;
	orderedPids: number[];
	events: CsrShutdownMessageEvent[];
}

export type CsrShutdownHandler = (event: {
	message: typeof WM_QUERYENDSESSION | typeof WM_ENDSESSION;
	pid: number;
	imageName: string;
	ending: boolean;
	flags: number;
}) => boolean | void;

export interface CsrClientRequest {
	apiNumber: CsrApiNumberCode;
	clientPid: number;
	clientTid?: number;
	payload?: Record<string, unknown>;
}

export interface CsrClientReply {
	status: number;
	apiNumber: CsrApiNumberCode;
	data?: Record<string, unknown>;
}

export interface CsrssOptions {
	pid: number;
	parentPid?: number;
	sessionId: number;
	alpc?: CsrAlpcHook;
	onHardError?: (entry: HardErrorEntry) => HardErrorResponseCode | undefined;
}

function formatHardErrorMessage(errorStatus: number, parameters: Array<string | number>): string {
	const hex = `0x${(errorStatus >>> 0).toString(16).padStart(8, '0')}`;
	if (parameters.length === 0) {
		return `HardError ${hex}`;
	}
	return `HardError ${hex}: ${parameters.map((p) => String(p)).join(', ')}`;
}

export class CsrssServer {
	readonly pid: number;
	readonly parentPid: number;
	readonly sessionId: number;
	readonly apiPortName: string;
	readonly sessionApiPortName: string;

	private readonly alpc?: CsrAlpcHook;
	private readonly onHardError?: (entry: HardErrorEntry) => HardErrorResponseCode | undefined;
	private readonly processes = new Map<number, CsrProcessRecord>();
	private readonly consoles = new Map<number, CsrConsoleRecord>();
	private readonly shutdownHandlers = new Map<number, CsrShutdownHandler>();
	private readonly hardErrors: HardErrorEntry[] = [];
	private readonly ports: CsrAlpcPortEndpoint[] = [];

	private nextConsoleId = 1;
	private nextHardErrorId = 1;
	private running = false;

	constructor(options: CsrssOptions) {
		this.pid = options.pid;
		this.parentPid = options.parentPid ?? 260;
		this.sessionId = options.sessionId;
		this.apiPortName = '\\Windows\\ApiPort';
		this.sessionApiPortName =
			this.sessionId === 0
				? '\\Windows\\ApiPort'
				: `\\Sessions\\${this.sessionId}\\Windows\\ApiPort`;
		this.alpc = options.alpc;
		this.onHardError = options.onHardError;
	}

	start(): void {
		if (this.running) return;
		this.running = true;

		if (this.alpc) {
			const handler = (message: unknown): unknown => {
				if (message && typeof message === 'object' && 'apiNumber' in message) {
					return this.CsrClientCallServer(message as CsrClientRequest);
				}
				return {
					status: CSR_STATUS_INVALID_PARAMETER,
					apiNumber: 0,
				};
			};
			this.ports.push(
				this.alpc.createPort(this.sessionApiPortName, this.sessionId, this.pid, handler),
			);
			if (this.sessionApiPortName !== this.apiPortName) {
				this.ports.push(
					this.alpc.createPort(this.apiPortName, this.sessionId, this.pid, handler),
				);
			}
		}
	}

	stop(): void {
		if (!this.running) return;
		this.running = false;
		for (const port of this.ports) {
			port.close();
			this.alpc?.closePort?.(port.portName);
		}
		this.ports.length = 0;
	}

	isRunning(): boolean {
		return this.running;
	}

	listHostedPorts(): string[] {
		if (!this.running) return [];
		if (this.sessionApiPortName === this.apiPortName) {
			return [this.apiPortName];
		}
		return [this.sessionApiPortName, this.apiPortName];
	}

	registerProcess(
		pid: number,
		imageName: string,
		parentPid = 0,
		initialTid?: number,
	): { status: number; process?: CsrProcessRecord } {
		if (!this.running) {
			return { status: CSR_STATUS_PORT_DISCONNECTED };
		}
		if (pid <= 0) {
			return { status: CSR_STATUS_INVALID_PARAMETER };
		}
		if (this.processes.has(pid)) {
			return { status: CSR_STATUS_OBJECT_NAME_COLLISION };
		}
		const now = Date.now();
		const threads = new Map<number, CsrThreadRecord>();
		if (initialTid != null && initialTid > 0) {
			threads.set(initialTid, { tid: initialTid, pid, registeredAt: now });
		}
		const record: CsrProcessRecord = {
			pid,
			parentPid,
			sessionId: this.sessionId,
			imageName,
			shutdownLevel: DEFAULT_SHUTDOWN_LEVEL,
			shutdownFlags: 0,
			consoleId: null,
			threads,
			registeredAt: now,
		};
		this.processes.set(pid, record);
		return { status: CSR_STATUS_SUCCESS, process: record };
	}

	registerThread(pid: number, tid: number): { status: number; thread?: CsrThreadRecord } {
		if (!this.running) {
			return { status: CSR_STATUS_PORT_DISCONNECTED };
		}
		const proc = this.processes.get(pid);
		if (!proc) {
			return { status: CSR_STATUS_OBJECT_NAME_NOT_FOUND };
		}
		if (tid <= 0) {
			return { status: CSR_STATUS_INVALID_PARAMETER };
		}
		if (proc.threads.has(tid)) {
			return { status: CSR_STATUS_OBJECT_NAME_COLLISION };
		}
		const thread: CsrThreadRecord = {
			tid,
			pid,
			registeredAt: Date.now(),
		};
		proc.threads.set(tid, thread);
		return { status: CSR_STATUS_SUCCESS, thread };
	}

	unregisterThread(pid: number, tid: number): number {
		const proc = this.processes.get(pid);
		if (!proc) return CSR_STATUS_OBJECT_NAME_NOT_FOUND;
		if (!proc.threads.delete(tid)) {
			return CSR_STATUS_OBJECT_NAME_NOT_FOUND;
		}
		return CSR_STATUS_SUCCESS;
	}

	unregisterProcess(pid: number): number {
		const proc = this.processes.get(pid);
		if (!proc) return CSR_STATUS_OBJECT_NAME_NOT_FOUND;
		if (proc.consoleId != null) {
			this.FreeConsole(pid);
		}
		this.shutdownHandlers.delete(pid);
		this.processes.delete(pid);
		return CSR_STATUS_SUCCESS;
	}

	getProcess(pid: number): CsrProcessRecord | undefined {
		return this.processes.get(pid);
	}

	listProcesses(): CsrProcessRecord[] {
		return [...this.processes.values()];
	}

	AllocConsole(
		pid: number,
		options?: { title?: string; width?: number; height?: number },
	): { status: number; console?: CsrConsoleRecord } {
		if (!this.running) {
			return { status: CSR_STATUS_PORT_DISCONNECTED };
		}
		const proc = this.processes.get(pid);
		if (!proc) {
			return { status: CSR_STATUS_OBJECT_NAME_NOT_FOUND };
		}
		if (proc.consoleId != null) {
			return { status: CSR_STATUS_ACCESS_DENIED };
		}
		const consoleId = this.nextConsoleId++;
		const record: CsrConsoleRecord = {
			consoleId,
			sessionId: this.sessionId,
			ownerPid: pid,
			attachedPids: new Set([pid]),
			title: options?.title ?? proc.imageName,
			width: options?.width ?? 80,
			height: options?.height ?? 25,
			outputLines: [],
			createdAt: Date.now(),
		};
		this.consoles.set(consoleId, record);
		proc.consoleId = consoleId;
		return { status: CSR_STATUS_SUCCESS, console: record };
	}

	AttachConsole(pid: number, targetPid: number): { status: number; console?: CsrConsoleRecord } {
		if (!this.running) {
			return { status: CSR_STATUS_PORT_DISCONNECTED };
		}
		const proc = this.processes.get(pid);
		if (!proc) {
			return { status: CSR_STATUS_OBJECT_NAME_NOT_FOUND };
		}
		if (proc.consoleId != null) {
			return { status: CSR_STATUS_ACCESS_DENIED };
		}
		const resolvedTargetPid = targetPid === ATTACH_PARENT_PROCESS ? proc.parentPid : targetPid;
		const targetProc = this.processes.get(resolvedTargetPid);
		if (!targetProc || targetProc.consoleId == null) {
			return { status: CSR_STATUS_OBJECT_NAME_NOT_FOUND };
		}
		const con = this.consoles.get(targetProc.consoleId);
		if (!con) {
			return { status: CSR_STATUS_OBJECT_NAME_NOT_FOUND };
		}
		con.attachedPids.add(pid);
		proc.consoleId = con.consoleId;
		return { status: CSR_STATUS_SUCCESS, console: con };
	}

	FreeConsole(pid: number): number {
		const proc = this.processes.get(pid);
		if (!proc) {
			return CSR_STATUS_OBJECT_NAME_NOT_FOUND;
		}
		if (proc.consoleId == null) {
			return CSR_STATUS_INVALID_PARAMETER;
		}
		const con = this.consoles.get(proc.consoleId);
		proc.consoleId = null;
		if (con) {
			con.attachedPids.delete(pid);
			if (con.attachedPids.size === 0) {
				this.consoles.delete(con.consoleId);
			}
		}
		return CSR_STATUS_SUCCESS;
	}

	getConsoleForProcess(pid: number): CsrConsoleRecord | undefined {
		const proc = this.processes.get(pid);
		if (!proc || proc.consoleId == null) return undefined;
		return this.consoles.get(proc.consoleId);
	}

	listConsoles(): CsrConsoleRecord[] {
		return [...this.consoles.values()];
	}

	SetProcessShutdownParameters(pid: number, level: number, flags = 0): number {
		const proc = this.processes.get(pid);
		if (!proc) {
			return CSR_STATUS_OBJECT_NAME_NOT_FOUND;
		}
		if (!Number.isInteger(level) || level < MIN_SHUTDOWN_LEVEL || level > MAX_SHUTDOWN_LEVEL) {
			return CSR_STATUS_INVALID_PARAMETER;
		}
		proc.shutdownLevel = level;
		proc.shutdownFlags = flags >>> 0;
		return CSR_STATUS_SUCCESS;
	}

	GetProcessShutdownParameters(
		pid: number,
	): { status: number; level?: number; flags?: number } {
		const proc = this.processes.get(pid);
		if (!proc) {
			return { status: CSR_STATUS_OBJECT_NAME_NOT_FOUND };
		}
		return {
			status: CSR_STATUS_SUCCESS,
			level: proc.shutdownLevel,
			flags: proc.shutdownFlags,
		};
	}

	registerShutdownHandler(pid: number, handler: CsrShutdownHandler): number {
		if (!this.processes.has(pid)) {
			return CSR_STATUS_OBJECT_NAME_NOT_FOUND;
		}
		this.shutdownHandlers.set(pid, handler);
		return CSR_STATUS_SUCCESS;
	}

	/**
	 * Deterministic Win32 session shutdown sequence:
	 * sorts registered processes by descending shutdownLevel (tie-break descending pid),
	 * sends WM_QUERYENDSESSION, and then WM_ENDSESSION.
	 */
	shutdownSession(options?: {
		flags?: number;
		force?: boolean;
		onMessage?: CsrShutdownHandler;
	}): CsrShutdownResult {
		const flags = options?.flags ?? EndSessionFlags.ENDSESSION_NONE;
		const force = options?.force ?? false;
		const ordered = [...this.processes.values()].sort((a, b) => {
			if (b.shutdownLevel !== a.shutdownLevel) {
				return b.shutdownLevel - a.shutdownLevel;
			}
			return b.pid - a.pid;
		});

		const orderedPids = ordered.map((p) => p.pid);
		const events: CsrShutdownMessageEvent[] = [];
		const queried: CsrProcessRecord[] = [];
		let abortedByPid: number | null = null;

		for (const proc of ordered) {
			const handler = this.shutdownHandlers.get(proc.pid) ?? options?.onMessage;
			const response = handler?.({
				message: WM_QUERYENDSESSION,
				pid: proc.pid,
				imageName: proc.imageName,
				ending: true,
				flags,
			});
			const vetoed = response === false && !force && (proc.shutdownFlags & SHUTDOWN_NORETRY) === 0;
			events.push({
				message: WM_QUERYENDSESSION,
				messageName: 'WM_QUERYENDSESSION',
				pid: proc.pid,
				imageName: proc.imageName,
				shutdownLevel: proc.shutdownLevel,
				shutdownFlags: proc.shutdownFlags,
				ending: true,
				flags,
				accepted: !vetoed,
			});
			queried.push(proc);
			if (vetoed) {
				abortedByPid = proc.pid;
				break;
			}
		}

		const ending = abortedByPid === null;
		const endTargets = ending ? ordered : queried;
		for (const proc of endTargets) {
			const handler = this.shutdownHandlers.get(proc.pid) ?? options?.onMessage;
			handler?.({
				message: WM_ENDSESSION,
				pid: proc.pid,
				imageName: proc.imageName,
				ending,
				flags,
			});
			events.push({
				message: WM_ENDSESSION,
				messageName: 'WM_ENDSESSION',
				pid: proc.pid,
				imageName: proc.imageName,
				shutdownLevel: proc.shutdownLevel,
				shutdownFlags: proc.shutdownFlags,
				ending,
				flags,
				accepted: ending,
			});
		}

		return {
			status: ending ? CSR_STATUS_SUCCESS : CSR_STATUS_UNSUCCESSFUL,
			sessionId: this.sessionId,
			completed: ending,
			abortedByPid,
			orderedPids,
			events,
		};
	}

	NtRaiseHardError(
		errorStatus: number,
		parameters: Array<string | number> = [],
		validResponseOptions: HardErrorResponseOptionCode = HardErrorResponseOption.OptionOk,
		sourcePid = 0,
	): { status: number; response: HardErrorResponseCode; entry: HardErrorEntry } {
		const entry: HardErrorEntry = {
			id: this.nextHardErrorId++,
			errorStatus: errorStatus >>> 0,
			parameters: [...parameters],
			validResponseOptions,
			sourcePid,
			sessionId: this.sessionId,
			timestamp: Date.now(),
			response: HardErrorResponse.ResponseNotHandled,
			resolved: false,
			message: formatHardErrorMessage(errorStatus, parameters),
		};

		if (this.onHardError) {
			const handled = this.onHardError(entry);
			if (handled != null) {
				entry.response = handled;
				entry.resolved = true;
			}
		}

		this.hardErrors.push(entry);
		return {
			status: CSR_STATUS_SUCCESS,
			response: entry.response,
			entry,
		};
	}

	getHardErrorQueue(): HardErrorEntry[] {
		return [...this.hardErrors];
	}

	resolveHardError(id: number, response: HardErrorResponseCode): boolean {
		const entry = this.hardErrors.find((e) => e.id === id);
		if (!entry) return false;
		entry.response = response;
		entry.resolved = true;
		return true;
	}

	drainHardErrors(): HardErrorEntry[] {
		return this.hardErrors.splice(0, this.hardErrors.length);
	}

	CsrClientCallServer(request: CsrClientRequest): CsrClientReply {
		if (!this.running) {
			return {
				status: CSR_STATUS_PORT_DISCONNECTED,
				apiNumber: request.apiNumber,
			};
		}
		const payload = request.payload ?? {};

		switch (request.apiNumber) {
			case CsrApiNumber.CSR_API_CREATE_PROCESS: {
				const imageName = typeof payload.imageName === 'string' ? payload.imageName : 'unknown.exe';
				const parentPid = typeof payload.parentPid === 'number' ? payload.parentPid : 0;
				const res = this.registerProcess(
					request.clientPid,
					imageName,
					parentPid,
					request.clientTid,
				);
				return {
					status: res.status,
					apiNumber: request.apiNumber,
					data: res.process
						? {
								pid: res.process.pid,
								sessionId: res.process.sessionId,
								shutdownLevel: res.process.shutdownLevel,
							}
						: undefined,
				};
			}

			case CsrApiNumber.CSR_API_CREATE_THREAD: {
				const tid =
					typeof payload.tid === 'number' ? payload.tid : (request.clientTid ?? 0);
				const res = this.registerThread(request.clientPid, tid);
				return {
					status: res.status,
					apiNumber: request.apiNumber,
					data: res.thread ? { pid: res.thread.pid, tid: res.thread.tid } : undefined,
				};
			}

			case CsrApiNumber.CSR_API_TERMINATE_PROCESS: {
				const status = this.unregisterProcess(request.clientPid);
				return { status, apiNumber: request.apiNumber };
			}

			case CsrApiNumber.CSR_API_EXIT_THREAD: {
				const tid =
					typeof payload.tid === 'number' ? payload.tid : (request.clientTid ?? 0);
				const status = this.unregisterThread(request.clientPid, tid);
				return { status, apiNumber: request.apiNumber };
			}

			case CsrApiNumber.CSR_API_SET_SHUTDOWN_PARAMETERS: {
				const level = typeof payload.level === 'number' ? payload.level : DEFAULT_SHUTDOWN_LEVEL;
				const flags = typeof payload.flags === 'number' ? payload.flags : 0;
				const status = this.SetProcessShutdownParameters(request.clientPid, level, flags);
				return { status, apiNumber: request.apiNumber };
			}

			case CsrApiNumber.CSR_API_GET_SHUTDOWN_PARAMETERS: {
				const res = this.GetProcessShutdownParameters(request.clientPid);
				return {
					status: res.status,
					apiNumber: request.apiNumber,
					data:
						res.status === CSR_STATUS_SUCCESS
							? { level: res.level, flags: res.flags }
							: undefined,
				};
			}

			case CsrApiNumber.CSR_API_ALLOC_CONSOLE: {
				const title = typeof payload.title === 'string' ? payload.title : undefined;
				const res = this.AllocConsole(request.clientPid, { title });
				return {
					status: res.status,
					apiNumber: request.apiNumber,
					data: res.console ? { consoleId: res.console.consoleId } : undefined,
				};
			}

			case CsrApiNumber.CSR_API_ATTACH_CONSOLE: {
				const targetPid =
					typeof payload.targetPid === 'number'
						? payload.targetPid
						: ATTACH_PARENT_PROCESS;
				const res = this.AttachConsole(request.clientPid, targetPid);
				return {
					status: res.status,
					apiNumber: request.apiNumber,
					data: res.console ? { consoleId: res.console.consoleId } : undefined,
				};
			}

			case CsrApiNumber.CSR_API_FREE_CONSOLE: {
				const status = this.FreeConsole(request.clientPid);
				return { status, apiNumber: request.apiNumber };
			}

			case CsrApiNumber.CSR_API_RAISE_HARD_ERROR: {
				const errorStatus = typeof payload.errorStatus === 'number' ? payload.errorStatus : 0;
				const parameters = Array.isArray(payload.parameters)
					? (payload.parameters as Array<string | number>)
					: [];
				const validResponseOptions =
					typeof payload.validResponseOptions === 'number'
						? (payload.validResponseOptions as HardErrorResponseOptionCode)
						: HardErrorResponseOption.OptionOk;
				const res = this.NtRaiseHardError(
					errorStatus,
					parameters,
					validResponseOptions,
					request.clientPid,
				);
				return {
					status: res.status,
					apiNumber: request.apiNumber,
					data: {
						id: res.entry.id,
						response: res.response,
						message: res.entry.message,
					},
				};
			}

			case CsrApiNumber.CSR_API_SHUTDOWN_PROCESSES: {
				const flags = typeof payload.flags === 'number' ? payload.flags : EndSessionFlags.ENDSESSION_NONE;
				const force = payload.force === true;
				const res = this.shutdownSession({ flags, force });
				return {
					status: res.status,
					apiNumber: request.apiNumber,
					data: {
						completed: res.completed,
						abortedByPid: res.abortedByPid,
						orderedPids: res.orderedPids,
					},
				};
			}

			default:
				return {
					status: CSR_STATUS_NOT_IMPLEMENTED,
					apiNumber: request.apiNumber,
				};
		}
	}
}

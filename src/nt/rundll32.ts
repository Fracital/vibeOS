// Pure JS/TS Win32 rundll32.exe command-line parser and HLE dispatcher.
// Implements built-in HLE handlers for common Windows rundll32 entrypoints
// (Control_RunDLL, FileProtocolHandler, LockWorkStation, SetSuspendState,
// EditEnvironmentVariables, PrintUIEntry) and a fallback hook for loading real
// guest DLLs via peLoader.ts.

import {
	ControlPanelRegistry,
	createControlPanelWindow,
	defaultControlPanelRegistry,
	normalizeControlPanelEra,
	type ControlPanelEraInput,
	type ControlPanelWindowHandle,
	type ControlPanelWindowOptions,
	type CPlInvokeResult,
} from './controlPanelHost';

// ============================================================================
// Parsed Command-Line & Action Types
// ============================================================================

export interface ParsedRundll32Command {
	rawCommandLine: string;
	rawDllPath: string;
	dllName: string;
	entryPoint: string;
	ordinal: number | null;
	argsString: string;
	args: string[];
}

export interface ParsedControlRunDllArgs {
	rawArgs: string;
	rawAppletPath: string | null;
	applet: string | null;
	subIndex: number;
	tab: number | string | undefined;
}

export interface SuspendStateRequest {
	hibernate: boolean;
	forceCritical: boolean;
	disableWakeEvent: boolean;
}

export interface FileProtocolRequest {
	target: string;
	kind: 'url' | 'file';
	scheme: string | null;
}

export interface PrintUIEntryRequest {
	rawArgs: string;
	action:
		| 'install-local'
		| 'install-network'
		| 'install-wizard'
		| 'delete-local'
		| 'delete-network'
		| 'properties'
		| 'preferences'
		| 'queue'
		| 'set-default'
		| 'unknown';
	printerName: string | null;
	infPath: string | null;
	quiet: boolean;
	flags: string[];
}

export interface Rundll32GuestFallbackRequest {
	command: ParsedRundll32Command;
	dllName: string;
	rawDllPath: string;
	entryPoint: string;
	ordinal: number | null;
	argsString: string;
	args: string[];
}

export interface Rundll32DispatchResult {
	ok: boolean;
	handled: boolean;
	via: 'hle' | 'guest-fallback' | 'unhandled' | 'parse-error';
	exitCode: number;
	command: ParsedRundll32Command | null;
	action?: string;
	controlPanelWindow?: ControlPanelWindowHandle | null;
	cplResult?: CPlInvokeResult | null;
	payload?: Record<string, unknown>;
	error?: string;
}

export interface Rundll32HostHooks {
	era?: ControlPanelEraInput;
	registry?: ControlPanelRegistry;
	controlPanelOptions?: ControlPanelWindowOptions;
	onOpenControlPanel?: (request: {
		era: ControlPanelEraInput;
		parsed: ParsedControlRunDllArgs;
		window: ControlPanelWindowHandle;
		cplResult: CPlInvokeResult | null;
	}) => void;
	onFileProtocolHandler?: (request: FileProtocolRequest) => boolean | void | Promise<boolean | void>;
	onLockWorkStation?: () => boolean | void | Promise<boolean | void>;
	onSetSuspendState?: (request: SuspendStateRequest) => boolean | void | Promise<boolean | void>;
	onEditEnvironmentVariables?: (
		window: ControlPanelWindowHandle,
		cplResult: CPlInvokeResult,
	) => boolean | void | Promise<boolean | void>;
	onPrintUIEntry?: (request: PrintUIEntryRequest) => boolean | void | Promise<boolean | void>;
	fallbackGuestLoader?: (
		request: Rundll32GuestFallbackRequest,
	) => Rundll32DispatchResult | Promise<Rundll32DispatchResult>;
}

export type Rundll32HleHandler = (
	command: ParsedRundll32Command,
	hooks: Rundll32HostHooks,
) => Rundll32DispatchResult | Promise<Rundll32DispatchResult>;

// ============================================================================
// Command-Line Tokenization & Parsing
// ============================================================================

export function splitWin32Args(input: string): string[] {
	const args: string[] = [];
	let i = 0;
	const n = input.length;

	while (i < n) {
		while (i < n && (input[i] === ' ' || input[i] === '\t')) i++;
		if (i >= n) break;

		let current = '';
		let inQuotes = false;

		while (i < n) {
			const ch = input[i];
			if (ch === '"') {
				if (inQuotes && input[i + 1] === '"') {
					current += '"';
					i += 2;
					continue;
				}
				inQuotes = !inQuotes;
				i++;
				continue;
			}
			if (!inQuotes && (ch === ' ' || ch === '\t')) break;
			current += ch;
			i++;
		}
		args.push(current);
	}
	return args;
}

function stripOptionalQuotes(value: string): string {
	const trimmed = value.trim();
	if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
		return trimmed.slice(1, -1);
	}
	return trimmed;
}

function normalizeDllName(rawDllPath: string): string {
	const unquoted = stripOptionalQuotes(rawDllPath);
	const lastSlash = Math.max(unquoted.lastIndexOf('\\'), unquoted.lastIndexOf('/'));
	const base = (lastSlash >= 0 ? unquoted.slice(lastSlash + 1) : unquoted).toLowerCase();
	if (!base) return '';
	// Keep explicit module extensions (.dll, .cpl, .exe, .ocx, .drv); otherwise append .dll.
	if (/\.[a-z0-9]{1,5}$/i.test(base)) return base;
	return `${base}.dll`;
}

function readTokenUntil(
	str: string,
	start: number,
	delimiters: readonly string[],
): { token: string; nextIndex: number; delimiter: string | null } {
	let i = start;
	const n = str.length;
	while (i < n && (str[i] === ' ' || str[i] === '\t')) i++;

	let out = '';
	let inQuotes = false;
	while (i < n) {
		const ch = str[i];
		if (ch === '"') {
			inQuotes = !inQuotes;
			i++;
			continue;
		}
		if (!inQuotes && delimiters.includes(ch)) {
			return { token: out, nextIndex: i, delimiter: ch };
		}
		out += ch;
		i++;
	}
	return { token: out, nextIndex: i, delimiter: null };
}

function isRundll32ExeToken(token: string): boolean {
	const norm = token.trim().toLowerCase().replace(/\//g, '\\');
	const base = norm.includes('\\') ? norm.slice(norm.lastIndexOf('\\') + 1) : norm;
	return base === 'rundll32' || base === 'rundll32.exe';
}

export function parseRundll32CommandLine(commandLine: string): ParsedRundll32Command | null {
	const raw = commandLine.trim();
	if (!raw) return null;

	let cursor = 0;

	// Strip optional leading rundll32 / rundll32.exe (quoted or unquoted).
	const firstProbe = readTokenUntil(raw, cursor, [' ', '\t', ',']);
	if (firstProbe.delimiter !== ',' && isRundll32ExeToken(firstProbe.token)) {
		cursor = firstProbe.nextIndex;
		while (cursor < raw.length && (raw[cursor] === ' ' || raw[cursor] === '\t')) cursor++;
	}

	if (cursor >= raw.length) return null;

	// Parse DLL path (quoted paths may contain spaces or commas).
	const dllProbe = readTokenUntil(raw, cursor, [',', ' ', '\t']);
	const rawDllPath = dllProbe.token.trim();
	if (!rawDllPath) return null;

	cursor = dllProbe.nextIndex;

	// Consume whitespace and optional comma between DLL name and entry point.
	while (cursor < raw.length && (raw[cursor] === ' ' || raw[cursor] === '\t')) cursor++;
	if (cursor < raw.length && raw[cursor] === ',') {
		cursor++;
		while (cursor < raw.length && (raw[cursor] === ' ' || raw[cursor] === '\t')) cursor++;
	}

	if (cursor >= raw.length) return null;

	// Parse entrypoint name (or #ordinal).
	const entryProbe = readTokenUntil(raw, cursor, [' ', '\t']);
	const entryPoint = entryProbe.token.trim();
	if (!entryPoint) return null;

	cursor = entryProbe.nextIndex;
	while (cursor < raw.length && (raw[cursor] === ' ' || raw[cursor] === '\t')) cursor++;
	const argsString = raw.slice(cursor).trim();

	let ordinal: number | null = null;
	if (/^#\d+$/.test(entryPoint)) {
		ordinal = Number.parseInt(entryPoint.slice(1), 10);
	}

	const dllName = normalizeDllName(rawDllPath);
	if (!dllName) return null;

	return {
		rawCommandLine: commandLine,
		rawDllPath,
		dllName,
		entryPoint,
		ordinal,
		argsString,
		args: splitWin32Args(argsString),
	};
}

// ============================================================================
// Control_RunDLL & PrintUIEntry Argument Parsers
// ============================================================================

export function parseControlRunDllArgs(argsString: string): ParsedControlRunDllArgs {
	const trimmed = argsString.trim();
	if (!trimmed) {
		return {
			rawArgs: argsString,
			rawAppletPath: null,
			applet: null,
			subIndex: 0,
			tab: undefined,
		};
	}

	// Split by commas outside quotes: <applet.cpl>[,@idx[,tab]]
	const parts: string[] = [];
	let current = '';
	let inQuotes = false;
	for (let i = 0; i < trimmed.length; i++) {
		const ch = trimmed[i];
		if (ch === '"') {
			inQuotes = !inQuotes;
			continue;
		}
		if (ch === ',' && !inQuotes) {
			parts.push(current.trim());
			current = '';
			continue;
		}
		current += ch;
	}
	parts.push(current.trim());

	const rawAppletPath = parts[0] || null;
	let applet: string | null = null;
	if (rawAppletPath) {
		const lastSlash = Math.max(rawAppletPath.lastIndexOf('\\'), rawAppletPath.lastIndexOf('/'));
		applet = (lastSlash >= 0 ? rawAppletPath.slice(lastSlash + 1) : rawAppletPath).toLowerCase();
	}

	let subIndex = 0;
	let tab: number | string | undefined;

	if (parts.length >= 2 && parts[1]) {
		const second = parts[1];
		if (second.startsWith('@')) {
			const parsedIdx = Number.parseInt(second.slice(1), 10);
			if (Number.isFinite(parsedIdx) && parsedIdx >= 0) subIndex = parsedIdx;
		} else if (parts.length === 2) {
			// Two-part form: desk.cpl,3 or desk.cpl,Settings
			tab = /^\d+$/.test(second) ? Number.parseInt(second, 10) : second;
		} else {
			const parsedIdx = Number.parseInt(second, 10);
			if (Number.isFinite(parsedIdx) && parsedIdx >= 0) subIndex = parsedIdx;
		}
	}

	if (parts.length >= 3 && parts[2]) {
		const third = parts[2];
		tab = /^\d+$/.test(third) ? Number.parseInt(third, 10) : third;
	}

	return {
		rawArgs: argsString,
		rawAppletPath,
		applet,
		subIndex,
		tab,
	};
}

export function parsePrintUIEntryArgs(argsString: string): PrintUIEntryRequest {
	const tokens = splitWin32Args(argsString);
	const flags: string[] = [];
	let action: PrintUIEntryRequest['action'] = 'unknown';
	let printerName: string | null = null;
	let infPath: string | null = null;
	let quiet = false;

	for (let i = 0; i < tokens.length; i++) {
		const tok = tokens[i];
		if (!tok.startsWith('/')) continue;
		const lower = tok.toLowerCase();
		flags.push(tok);

		switch (lower) {
			case '/il':
				action = 'install-local';
				break;
			case '/in':
				action = 'install-network';
				break;
			case '/ip':
				action = 'install-wizard';
				break;
			case '/dl':
				action = 'delete-local';
				break;
			case '/dn':
				action = 'delete-network';
				break;
			case '/p':
				action = 'properties';
				break;
			case '/e':
				action = 'preferences';
				break;
			case '/o':
				action = 'queue';
				break;
			case '/y':
				action = 'set-default';
				break;
			case '/q':
				quiet = true;
				break;
			case '/n':
				if (i + 1 < tokens.length) {
					printerName = tokens[++i];
				}
				break;
			case '/f':
				if (i + 1 < tokens.length) {
					infPath = tokens[++i];
				}
				break;
		}
	}

	return {
		rawArgs: argsString,
		action,
		printerName,
		infPath,
		quiet,
		flags,
	};
}

function parseWin32BoolFlag(raw: string | undefined, defaultValue = false): boolean {
	if (raw === undefined || raw.trim() === '') return defaultValue;
	const norm = raw.trim().toLowerCase();
	if (norm === '1' || norm === 'true' || norm === 'yes') return true;
	if (norm === '0' || norm === 'false' || norm === 'no') return false;
	const num = Number.parseInt(norm, 10);
	return Number.isFinite(num) ? num !== 0 : defaultValue;
}

// ============================================================================
// Built-In HLE Dispatchers
// ============================================================================

function handleControlRunDll(
	command: ParsedRundll32Command,
	hooks: Rundll32HostHooks,
): Rundll32DispatchResult {
	const era = normalizeControlPanelEra(hooks.era ?? 'winxp');
	const registry = hooks.registry ?? defaultControlPanelRegistry;
	const parsed = parseControlRunDllArgs(command.argsString);

	let cplResult: CPlInvokeResult | null = null;
	const cpWindow = createControlPanelWindow(era, {
		...hooks.controlPanelOptions,
		registry,
	});

	if (parsed.applet) {
		cplResult = cpWindow.openApplet(parsed.applet, parsed.subIndex, parsed.tab);
		if (!cplResult.ok) {
			return {
				ok: false,
				handled: true,
				via: 'hle',
				exitCode: 1,
				command,
				action: 'Control_RunDLL',
				controlPanelWindow: cpWindow,
				cplResult,
				error: cplResult.error,
			};
		}
	}

	hooks.onOpenControlPanel?.({
		era,
		parsed,
		window: cpWindow,
		cplResult,
	});

	return {
		ok: true,
		handled: true,
		via: 'hle',
		exitCode: 0,
		command,
		action: 'Control_RunDLL',
		controlPanelWindow: cpWindow,
		cplResult,
		payload: {
			era,
			applet: parsed.applet,
			subIndex: parsed.subIndex,
			tab: parsed.tab ?? null,
		},
	};
}

async function handleFileProtocolHandler(
	command: ParsedRundll32Command,
	hooks: Rundll32HostHooks,
): Promise<Rundll32DispatchResult> {
	const target = stripOptionalQuotes(command.argsString);
	if (!target) {
		return {
			ok: false,
			handled: true,
			via: 'hle',
			exitCode: 1,
			command,
			action: 'FileProtocolHandler',
			error: 'Missing URL or file path argument for FileProtocolHandler',
		};
	}

	const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(target);
	// Distinguish URL schemes (http:, https:, mailto:, file:) from Windows drive letters (C:\...).
	const isDrivePath = /^[a-z]:[\\/]/i.test(target);
	const scheme = schemeMatch && !isDrivePath ? schemeMatch[1].toLowerCase() : null;
	const kind: 'url' | 'file' = scheme && scheme !== 'file' ? 'url' : 'file';
	const request: FileProtocolRequest = { target, kind, scheme };

	const hookResult = await hooks.onFileProtocolHandler?.(request);
	const ok = hookResult !== false;

	return {
		ok,
		handled: true,
		via: 'hle',
		exitCode: ok ? 0 : 1,
		command,
		action: 'FileProtocolHandler',
		payload: { target, kind, scheme },
	};
}

async function handleLockWorkStation(
	command: ParsedRundll32Command,
	hooks: Rundll32HostHooks,
): Promise<Rundll32DispatchResult> {
	const hookResult = await hooks.onLockWorkStation?.();
	const ok = hookResult !== false;
	return {
		ok,
		handled: true,
		via: 'hle',
		exitCode: ok ? 0 : 1,
		command,
		action: 'LockWorkStation',
		payload: { locked: ok },
	};
}

async function handleSetSuspendState(
	command: ParsedRundll32Command,
	hooks: Rundll32HostHooks,
): Promise<Rundll32DispatchResult> {
	// powrprof.dll,SetSuspendState 0,1,0 or powrprof.dll,SetSuspendState 1 0 0
	const rawParts = command.argsString
		.split(/[,\s]+/)
		.map((s) => s.trim())
		.filter(Boolean);
	const request: SuspendStateRequest = {
		hibernate: parseWin32BoolFlag(rawParts[0], false),
		forceCritical: parseWin32BoolFlag(rawParts[1], false),
		disableWakeEvent: parseWin32BoolFlag(rawParts[2], false),
	};
	const hookResult = await hooks.onSetSuspendState?.(request);
	const ok = hookResult !== false;
	return {
		ok,
		handled: true,
		via: 'hle',
		exitCode: ok ? 0 : 1,
		command,
		action: 'SetSuspendState',
		payload: { ...request },
	};
}

async function handleEditEnvironmentVariables(
	command: ParsedRundll32Command,
	hooks: Rundll32HostHooks,
): Promise<Rundll32DispatchResult> {
	const era = normalizeControlPanelEra(hooks.era ?? 'winxp');
	const registry = hooks.registry ?? defaultControlPanelRegistry;
	const cpWindow = createControlPanelWindow(era, {
		...hooks.controlPanelOptions,
		registry,
	});
	const cplResult = cpWindow.openApplet('sysdm.cpl', 0, 'advanced');
	const hookResult = await hooks.onEditEnvironmentVariables?.(cpWindow, cplResult);
	hooks.onOpenControlPanel?.({
		era,
		parsed: {
			rawArgs: 'sysdm.cpl,@0,advanced',
			rawAppletPath: 'sysdm.cpl',
			applet: 'sysdm.cpl',
			subIndex: 0,
			tab: 'advanced',
		},
		window: cpWindow,
		cplResult,
	});
	const ok = cplResult.ok && hookResult !== false;
	return {
		ok,
		handled: true,
		via: 'hle',
		exitCode: ok ? 0 : 1,
		command,
		action: 'EditEnvironmentVariables',
		controlPanelWindow: cpWindow,
		cplResult,
		payload: { era, tab: 'advanced' },
	};
}

async function handlePrintUIEntry(
	command: ParsedRundll32Command,
	hooks: Rundll32HostHooks,
): Promise<Rundll32DispatchResult> {
	const request = parsePrintUIEntryArgs(command.argsString);
	const hookResult = await hooks.onPrintUIEntry?.(request);
	const ok = hookResult !== false;
	return {
		ok,
		handled: true,
		via: 'hle',
		exitCode: ok ? 0 : 1,
		command,
		action: 'PrintUIEntry',
		payload: { ...request },
	};
}

// ============================================================================
// Rundll32Dispatcher Class & Convenience API
// ============================================================================

export class Rundll32Dispatcher {
	private readonly handlers = new Map<string, Rundll32HleHandler>();

	constructor() {
		this.registerBuiltInHandlers();
	}

	private makeKey(dllName: string, entryPoint: string): string {
		return `${normalizeDllName(dllName)}!${entryPoint.trim().toLowerCase()}`;
	}

	registerHandler(dllName: string, entryPoint: string, handler: Rundll32HleHandler): void {
		this.handlers.set(this.makeKey(dllName, entryPoint), handler);
	}

	hasHandler(dllName: string, entryPoint: string): boolean {
		return this.handlers.has(this.makeKey(dllName, entryPoint));
	}

	private registerBuiltInHandlers(): void {
		this.registerHandler('shell32.dll', 'Control_RunDLL', handleControlRunDll);
		this.registerHandler('shell32.dll', 'Control_RunDLLW', handleControlRunDll);
		this.registerHandler('shell32.dll', 'Control_RunDLLA', handleControlRunDll);
		this.registerHandler('shell32.dll', 'Control_RunDLLAsUser', handleControlRunDll);

		this.registerHandler('url.dll', 'FileProtocolHandler', handleFileProtocolHandler);
		this.registerHandler('url.dll', 'OpenURL', handleFileProtocolHandler);

		this.registerHandler('user32.dll', 'LockWorkStation', handleLockWorkStation);

		this.registerHandler('powrprof.dll', 'SetSuspendState', handleSetSuspendState);

		this.registerHandler('sysdm.cpl', 'EditEnvironmentVariables', handleEditEnvironmentVariables);

		this.registerHandler('printui.dll', 'PrintUIEntry', handlePrintUIEntry);
		this.registerHandler('printui.dll', 'PrintUIEntryW', handlePrintUIEntry);
		this.registerHandler('printui.dll', 'PrintUIEntryA', handlePrintUIEntry);
	}

	async dispatch(
		commandLine: string,
		hooks: Rundll32HostHooks = {},
	): Promise<Rundll32DispatchResult> {
		const parsed = parseRundll32CommandLine(commandLine);
		if (!parsed) {
			return {
				ok: false,
				handled: false,
				via: 'parse-error',
				exitCode: 1,
				command: null,
				error: `Invalid rundll32 command line: ${commandLine}`,
			};
		}

		const handler = this.handlers.get(this.makeKey(parsed.dllName, parsed.entryPoint));
		if (handler) {
			return await handler(parsed, hooks);
		}

		if (hooks.fallbackGuestLoader) {
			const fallbackResult = await hooks.fallbackGuestLoader({
				command: parsed,
				dllName: parsed.dllName,
				rawDllPath: parsed.rawDllPath,
				entryPoint: parsed.entryPoint,
				ordinal: parsed.ordinal,
				argsString: parsed.argsString,
				args: parsed.args,
			});
			return {
				...fallbackResult,
				via: 'guest-fallback',
				command: parsed,
			};
		}

		return {
			ok: false,
			handled: false,
			via: 'unhandled',
			exitCode: 1,
			command: parsed,
			error: `No HLE handler or guest DLL loader for ${parsed.dllName},${parsed.entryPoint}`,
		};
	}
}

export const defaultRundll32Dispatcher = new Rundll32Dispatcher();

export async function runDll32(
	commandLine: string,
	hooks: Rundll32HostHooks = {},
): Promise<Rundll32DispatchResult> {
	return defaultRundll32Dispatcher.dispatch(commandLine, hooks);
}

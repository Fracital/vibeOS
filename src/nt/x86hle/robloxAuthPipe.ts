// Host-to-guest IPC client for Roblox Studio's QLocalServer notification bus.
//
// Disassembly of RobloxStudioBeta.exe (PE32, ImageBase 0x00400000) shows:
// - NotificationManager constructs UIThreadNotifier (0xfc5b62, 0xfc6142) with
//   process name "RBX_STUDIO_NS" (0x3f843ac), pid = GetCurrentProcessId(),
//   and BuildIdentifier = "<baseUrl>-<appName>" (0xfc72c0..0xfc7304, e.g.
//   "https://roblox.int.eli.gift-Studio").
// - UIThreadNotifier::startListening (0xfc7e90) formats "{}-{}" ->
//   "RBX_STUDIO_NS-<pid>" and calls QLocalServer::listen(), creating the Win32
//   overlapped byte-stream named pipe "\\\\.\\pipe\\RBX_STUDIO_NS-<pid>".
// - Client messages (0xfc8950 serializer, 0xfc7610 deserializer, 0xfc8350
//   validator) are raw UTF-8 JSON written directly to the pipe (read via
//   QIODevice::readAll() at 0xfc8332) with fields:
//   SchemaVersion (1), BuildIdentifier, Event, Message, ProcessContext (2),
//   Channel (0), ProcessId (decimal string).
// - External OAuth callbacks use Event "ExternalLoginFlow" (0x3eecbb0,
//   registered at 0x90f66b, sent at 0xbfdaf9) with Message serialized by
//   LaunchAuthConfig::serialize (0xfcdcb0): JSON object { code?, state?, userid? }.

import type { GuestMemory } from './memory';
import type { X86HleKernel } from './runner';
import type { Win32PipeManager } from './winPipes';

export const ROBLOX_STUDIO_PIPE_PREFIX = 'RBX_STUDIO_NS';
export const ROBLOX_STUDIO_PIPE_REGEX = /^rbx_studio_ns-(\d+)$/i;
export const ROBLOX_STUDIO_AUTH_EVENT = 'ExternalLoginFlow';
export const ROBLOX_STUDIO_SCHEMA_VERSION = 1;
export const ROBLOX_STUDIO_PROCESS_CONTEXT_EXTERNAL = 2;

export const RBX_PROCESSES_SERVER_PIPE = 'rbxProcessesServer';
export const RBX_RESPONSE_SUCCESS = 'rbxResponseSuccess';
export const RBX_RESPONSE_FAIL = 'rbxResponseFail';

export interface RobloxStudioTestModeLaunchEvent {
	exePath: string;
	rawParameters: string;
	parentPid: number | null;
	parentSessionGuid: string;
	instanceId: string;
	baseUrl: string | null;
	channel: string | null;
	task: string | null;
	localPlaceFile: string | null;
	port: number | null;
	args: string[];
	syntheticPid: number;
	syntheticTid: number;
}

let syntheticChildSeq = 0;

export function allocSyntheticTestModeProcessInfo(): {
	hProcess: number;
	hThread: number;
	dwProcessId: number;
	dwThreadId: number;
} {
	syntheticChildSeq++;
	return {
		hProcess: (0x5100 + syntheticChildSeq * 8) >>> 0,
		hThread: (0x5104 + syntheticChildSeq * 8) >>> 0,
		dwProcessId: (4300 + syntheticChildSeq * 4) >>> 0,
		dwThreadId: (4304 + syntheticChildSeq * 4) >>> 0,
	};
}

const testModeLaunchListeners = new Set<(event: RobloxStudioTestModeLaunchEvent) => void>();

export function onRobloxTestModeLaunch(
	listener: (event: RobloxStudioTestModeLaunchEvent) => void,
): () => void {
	testModeLaunchListeners.add(listener);
	return () => {
		testModeLaunchListeners.delete(listener);
	};
}

export function notifyRobloxTestModeLaunch(event: RobloxStudioTestModeLaunchEvent): void {
	for (const listener of testModeLaunchListeners) {
		try {
			listener(event);
		} catch {
			// Listener errors must not break guest CreateProcessW completion.
		}
	}
}

function tokenizeWin32Args(raw: string): string[] {
	const out: string[] = [];
	let cur = '';
	let inQuote = false;
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i];
		if (ch === '"') {
			inQuote = !inQuote;
		} else if (!inQuote && /\s/.test(ch)) {
			if (cur.length > 0) {
				out.push(cur);
				cur = '';
			}
		} else {
			cur += ch;
		}
	}
	if (cur.length > 0) out.push(cur);
	return out;
}

/**
 * Detects a Roblox Studio Test Mode child spawn (Start Server / Start Player /
 * Start Server and Player via ChildProcessHandler::launchChildStudio 0x2e72ca0)
 * strictly by CLI flags `-parentSessionGuid` and `-instanceId`, never by exe name.
 */
export function parseRobloxStudioTestModeArgs(
	exePath: string,
	rawParameters: string,
): Omit<RobloxStudioTestModeLaunchEvent, 'syntheticPid' | 'syntheticTid'> | null {
	const args = tokenizeWin32Args(rawParameters);
	let parentPid: number | null = null;
	let parentSessionGuid: string | null = null;
	let instanceId: string | null = null;
	let baseUrl: string | null = null;
	let channel: string | null = null;
	let task: string | null = null;
	let localPlaceFile: string | null = null;
	let port: number | null = null;

	for (let i = 0; i < args.length; i++) {
		const flag = args[i].toLowerCase();
		const next = i + 1 < args.length ? args[i + 1] : null;
		if (flag === '-parentsessionguid' && next !== null) {
			parentSessionGuid = next;
			i++;
		} else if (flag === '-instanceid' && next !== null) {
			instanceId = next;
			i++;
		} else if (flag === '-parentpid' && next !== null) {
			const n = Number.parseInt(next, 10);
			if (Number.isFinite(n)) parentPid = n;
			i++;
		} else if (flag === '-baseurl' && next !== null) {
			baseUrl = next;
			i++;
		} else if (flag === '-channel' && next !== null) {
			channel = next;
			i++;
		} else if (flag === '-task' && next !== null) {
			task = next;
			i++;
		} else if (flag === '-localplacefile' && next !== null) {
			localPlaceFile = next;
			i++;
		} else if (flag === '-port' && next !== null) {
			const n = Number.parseInt(next, 10);
			if (Number.isFinite(n)) port = n;
			i++;
		}
	}

	if (!parentSessionGuid || !instanceId) return null;
	return {
		exePath,
		rawParameters,
		parentPid,
		parentSessionGuid,
		instanceId,
		baseUrl,
		channel,
		task,
		localPlaceFile,
		port,
		args,
	};
}

export function handleRbxProcessesServerMessage(reqBytes: Uint8Array): Uint8Array {
	const text = utf8Decoder.decode(reqBytes).trim();
	if (
		text.startsWith('rbxRequestDeleteChildProcesses') ||
		text.startsWith('rbxRequestGracefulClose') ||
		text.startsWith('rbxRequestStartPlayer_')
	) {
		return new TextEncoder().encode(RBX_RESPONSE_SUCCESS);
	}
	return new TextEncoder().encode(RBX_RESPONSE_SUCCESS);
}

export function installRbxProcessesServerPipeHandler(
	pipes: Win32PipeManager,
	onMessage?: (message: string) => void,
): void {
	pipes.setPipeRequestHandler(RBX_PROCESSES_SERVER_PIPE, (req) => {
		const text = utf8Decoder.decode(req);
		onMessage?.(text);
		return handleRbxProcessesServerMessage(req);
	});
}

export interface RobloxLaunchAuthPayload {
	code?: string;
	state?: string;
	userid?: string;
}

export interface RobloxNotificationEnvelope {
	SchemaVersion: number;
	BuildIdentifier: string;
	Event: string;
	Message: string;
	ProcessContext: number;
	Channel: number;
	ProcessId: string;
}

export interface RobloxAuthDeliveryResult {
	delivered: boolean;
	pipeName?: string;
	buildIdentifier?: string;
	buildIdentifierSource?: 'option' | 'heap' | 'cmdline' | 'default';
	bytesWritten?: number;
	error?: number;
	reason?: string;
}

const RBX_STUDIO_NS_BYTES = new TextEncoder().encode(ROBLOX_STUDIO_PIPE_PREFIX);
const utf8Decoder = new TextDecoder();

function decodeQueryComponent(raw: string): string {
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
}

export function parseRobloxStudioAuthUri(rawUri: string): RobloxLaunchAuthPayload | null {
	const trimmed = rawUri.trim();
	if (!/^roblox-studio-auth(?:-in)?:\/+/i.test(trimmed)) return null;
	const qIdx = trimmed.indexOf('?');
	if (qIdx < 0) return null;
	const query = trimmed.slice(qIdx + 1).split('#')[0];
	// Decode with RFC 3986 percent-decoding (decodeURIComponent) rather than
	// application/x-www-form-urlencoded so literal '+' in OAuth state values
	// is preserved while '%2B', '%2F', '%3D', etc. are decoded properly.
	let code: string | undefined;
	let state: string | undefined;
	for (const part of query.split('&')) {
		if (!part) continue;
		const eq = part.indexOf('=');
		const rawKey = eq >= 0 ? part.slice(0, eq) : part;
		const rawVal = eq >= 0 ? part.slice(eq + 1) : '';
		const key = decodeQueryComponent(rawKey);
		const val = decodeQueryComponent(rawVal);
		if (key === 'code') code = val;
		else if (key === 'state') state = val;
	}
	// sub_FCCE80 (0x00fccf53..0x00fccfd0) and sub_90D9D0 (0x0090da43) require
	// ExternalPKCE mode (2): both `code` and `state` must be present and
	// `userid` must be omitted (setting `userid` with `code`/`state` fails
	// validation with "Got invalid Launch Auth Config!").
	if (!code || !state) return null;
	return { code, state };
}

export function buildRobloxStudioNotificationEnvelope(opts: {
	buildIdentifier: string;
	event: string;
	message: string;
	processId: number | string;
	processContext?: number;
	channel?: number;
	schemaVersion?: number;
}): string {
	const envelope: RobloxNotificationEnvelope = {
		SchemaVersion: opts.schemaVersion ?? ROBLOX_STUDIO_SCHEMA_VERSION,
		BuildIdentifier: opts.buildIdentifier,
		Event: opts.event,
		Message: opts.message,
		ProcessContext: opts.processContext ?? ROBLOX_STUDIO_PROCESS_CONTEXT_EXTERNAL,
		Channel: opts.channel ?? 0,
		ProcessId: String(opts.processId),
	};
	return JSON.stringify(envelope);
}

function readMsvcStdString32(mem: GuestMemory, addr: number): string | null {
	if (addr < 0x10000 || addr + 24 > mem.byteLength) return null;
	const len = mem.readU32(addr + 16) >>> 0;
	const cap = mem.readU32(addr + 20) >>> 0;
	if (len === 0 || len > 4096 || cap < 15 || cap > 65536 || len > cap) return null;
	const dataPtr = cap >= 16 ? (mem.readU32(addr) >>> 0) : addr;
	if (dataPtr < 0x10000 || dataPtr + len > mem.byteLength) return null;
	return utf8Decoder.decode(mem.readBytes(dataPtr, len));
}

/**
 * Reads the live UIThreadNotifier::m_buildIdentifier std::string from a running
 * RobloxStudioBeta.exe guest heap (offset +0x30 from the notifier object, right
 * after pid at +0x14 and SSO std::string "RBX_STUDIO_NS" at +0x18).
 */
export function readRobloxStudioBuildIdentifier(
	mem: GuestMemory,
	expectedPid?: number,
): string | null {
	mem.refreshViews?.();
	const u8 = mem.u8;
	const limit = u8.byteLength - 64;
	// Heap allocations for RobloxStudioBeta.exe live above the PE image (0x0640_0000+);
	// fall back to lower heap addresses when testing or with smaller images.
	const ranges: ReadonlyArray<readonly [number, number]> = [
		[0x0640_0000, limit],
		[0x0001_0000, Math.min(0x0640_0000, limit)],
	];
	for (const [start, end] of ranges) {
		for (let i = start; i < end; i++) {
			if (
				u8[i] !== RBX_STUDIO_NS_BYTES[0] ||
				u8[i + 1] !== RBX_STUDIO_NS_BYTES[1] ||
				u8[i + 2] !== RBX_STUDIO_NS_BYTES[2] ||
				u8[i + 3] !== RBX_STUDIO_NS_BYTES[3]
			) {
				continue;
			}
			let matched = true;
			for (let j = 4; j < RBX_STUDIO_NS_BYTES.length; j++) {
				if (u8[i + j] !== RBX_STUDIO_NS_BYTES[j]) {
					matched = false;
					break;
				}
			}
			if (!matched) continue;
			const objBase = i - 0x18;
			if (objBase < 0x10000) continue;
			const pid = mem.readU32(objBase + 0x14) >>> 0;
			if (expectedPid !== undefined && pid !== expectedPid) continue;
			if (pid === 0 || pid > 0x00ff_ffff) continue;
			const procName = readMsvcStdString32(mem, objBase + 0x18);
			if (procName !== ROBLOX_STUDIO_PIPE_PREFIX) continue;
			const buildId = readMsvcStdString32(mem, objBase + 0x30);
			if (buildId && buildId.includes('-')) {
				return buildId;
			}
		}
	}
	return null;
}

export function inferBuildIdentifierFromCommandLine(commandLine: string): string {
	const m = /-baseUrl\s+(?:"([^"]+)"|'([^']+)'|(\S+))/i.exec(commandLine);
	const rawBase = (m?.[1] ?? m?.[2] ?? m?.[3] ?? 'https://roblox.int.eli.gift').replace(/\/+$/, '');
	return `${rawBase}-Studio`;
}

export function deliverRobloxStudioAuthCallback(
	kernel: Pick<X86HleKernel, 'mem' | 'win32' | 'writeNamedPipe'>,
	uri: string,
	options: { buildIdentifier?: string; commandLine?: string } = {},
): RobloxAuthDeliveryResult {
	const payload = parseRobloxStudioAuthUri(uri);
	if (!payload) {
		return { delivered: false, reason: 'invalid-auth-uri' };
	}

	const pipeName = kernel.win32.pipes.findListeningNamedPipe(ROBLOX_STUDIO_PIPE_REGEX);
	if (!pipeName) {
		return { delivered: false, reason: 'no-listening-pipe' };
	}

	const pidMatch = ROBLOX_STUDIO_PIPE_REGEX.exec(pipeName);
	const pid = pidMatch ? Number.parseInt(pidMatch[1], 10) : 0;

	let buildIdentifier: string;
	let buildIdentifierSource: 'option' | 'heap' | 'cmdline' | 'default';
	if (options.buildIdentifier) {
		buildIdentifier = options.buildIdentifier;
		buildIdentifierSource = 'option';
	} else {
		const heapBuildId = readRobloxStudioBuildIdentifier(kernel.mem, pid > 0 ? pid : undefined);
		if (heapBuildId) {
			buildIdentifier = heapBuildId;
			buildIdentifierSource = 'heap';
		} else {
			const rawCmd = options.commandLine ?? kernel.win32.env.get('VIBEOS_CMDLINE') ?? '';
			buildIdentifier = inferBuildIdentifierFromCommandLine(rawCmd);
			buildIdentifierSource = /-baseUrl\s+/i.test(rawCmd) ? 'cmdline' : 'default';
		}
	}

	const envelope = buildRobloxStudioNotificationEnvelope({
		buildIdentifier,
		event: ROBLOX_STUDIO_AUTH_EVENT,
		message: JSON.stringify(payload),
		processId: pid > 0 ? pid : 0,
	});

	const writeRes = kernel.writeNamedPipe(pipeName, envelope, { closeAfterWrite: true });
	return {
		delivered: writeRes.ok,
		pipeName,
		buildIdentifier,
		buildIdentifierSource,
		bytesWritten: writeRes.bytesWritten,
		error: writeRes.error,
		reason: writeRes.ok ? undefined : `pipe-write-error-${writeRes.error}`,
	};
}

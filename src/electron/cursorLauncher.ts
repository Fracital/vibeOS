// Launches the real official Cursor 3.33.38 Desktop Electron app
// (out/main.js -> BrowserWindow -> preload.js -> workbench.html ->
// workbench.desktop.main.js) inside a vibeOS DesktopWindow, unpacking
// public/electron-apps/cursor/ into CacheStorage and wiring fetch,
// XMLHttpRequest, and Electron net.fetch/net.request to the Yimikami/cursor-byok
// gateway backed by puterAiBackend.
import { Terminal as XtermTerminal } from '@xterm/xterm';
import { SearchAddon as XtermSearchAddon } from '@xterm/addon-search';
import { getKernel, KERNEL_HOME, KERNEL_SHELL, type KernelProcess } from '../dom/kernel';
import { TerminalPtyPort, registerTerminalPort } from '../dom/terminalPty';
import { assetUrl, type DesktopAPI, type DesktopWindow } from '../dom/types';
import { parseAsar, type AsarArchive } from './asar';
import { bootAsarArchive } from './loader';
import { registerPtyBackend, type IPty, type IPtySpawnOptions } from './nativeModuleShims';
import { createVscodePtyHostHandler } from './ptyHost';
import { puterChat, VIBEOS_DEMO_USER } from './puterAiBackend';
import { registerUtilityProcessHandler, type ElectronAppRuntime } from './runtime';

const CURSOR_VERSION = '3.33.38';
const CURSOR_CACHE_NAME = `vibeos-cursor-desktop-${CURSOR_VERSION}`;
const CURSOR_MANIFEST_PATH = '/electron-apps/cursor/bundle-manifest.json';
const CURSOR_BASE_PATH = '/electron-apps/cursor/';
const CURSOR_APP_PREFIX = '/electron-apps/cursor/app/';
const CURSOR_SW_PATH = '/electron-apps/cursor/app/sw.js';
const CURSOR_ICON_PATH = '/electron-apps/cursor/icon.png';
const CURSOR_SENTINEL_PATH = `${CURSOR_APP_PREFIX}out/vs/workbench/workbench.desktop.main.js`;
const CURSOR_DEFAULT_MODEL_ID = 'claude-sonnet-5-5';

export interface LaunchCursorOptions {
	folder?: string;
	file?: string;
	icon?: string;
}

export interface CursorByokModel {
	id: string;
	name: string;
	provider: string;
	defaultOn: boolean;
	supportsAgent: boolean;
	contextWindow: number;
}

export interface CursorByokGateway {
	readonly protocol: 'cursor-byok';
	readonly account: {
		name: string;
		email: string;
		membershipType: 'ultra';
		subscriptionStatus: 'active';
	};
	readonly models: readonly CursorByokModel[];
	handleRequest(
		path: string,
		body?: Record<string, unknown> | Uint8Array,
		init?: RequestInit
	): Promise<Response>;
}

interface CursorBundleManifest {
	version: string;
	commit: string;
	format: string;
	parts: Array<{ file: string; bytes: number }>;
}

declare global {
	interface Window {
		__vibeosCursorByok?: CursorByokGateway;
		__vibeosInstallCursorNetHooks?: (targetWin: Window) => void;
		__vibeosXterm?: {
			Terminal: typeof XtermTerminal;
			SearchAddon: typeof XtermSearchAddon;
		};
	}
}

const CURSOR_BYOK_MODELS: readonly CursorByokModel[] = [
	{
		id: 'claude-opus-5-5',
		name: 'Claude Opus 5.5',
		provider: 'anthropic-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 1000000,
	},
	{
		id: 'claude-sonnet-5-5',
		name: 'Claude Sonnet 5.5',
		provider: 'anthropic-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 1000000,
	},
	{
		id: 'claude-haiku-5-5',
		name: 'Claude Haiku 5.5',
		provider: 'anthropic-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 1000000,
	},
	{
		id: 'claude-opus-5',
		name: 'Claude Opus 5',
		provider: 'anthropic-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 1000000,
	},
	{
		id: 'claude-sonnet-5',
		name: 'Claude Sonnet 5',
		provider: 'anthropic-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 1000000,
	},
	{
		id: 'claude-fable-5-2',
		name: 'Claude Fable 5.2',
		provider: 'anthropic-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 1000000,
	},
	{
		id: 'claude-fable-5-1',
		name: 'Claude Fable 5.1',
		provider: 'anthropic-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 1000000,
	},
	{
		id: 'claude-fable-5',
		name: 'Claude Fable 5',
		provider: 'anthropic-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 1000000,
	},
	{
		id: 'claude-opus-4-8',
		name: 'Claude Opus 4.8',
		provider: 'anthropic-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 1000000,
	},
	{
		id: 'claude-opus-4-7',
		name: 'Claude Opus 4.7',
		provider: 'anthropic-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 1000000,
	},
	{
		id: 'claude-opus-4-6',
		name: 'Claude Opus 4.6',
		provider: 'anthropic-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 1000000,
	},
	{
		id: 'claude-sonnet-4-6',
		name: 'Claude Sonnet 4.6',
		provider: 'anthropic-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 1000000,
	},
	{
		id: 'claude-haiku-4-5-20251001',
		name: 'Claude Haiku 4.5',
		provider: 'anthropic-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 200000,
	},
	{
		id: 'gemini-3.8-flash',
		name: 'Gemini 3.8 Flash',
		provider: 'google-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 1000000,
	},
	{
		id: 'gemini-3.1-pro-preview',
		name: 'Gemini 3.1 Pro',
		provider: 'google-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 1000000,
	},
	{
		id: 'gpt-5',
		name: 'GPT-5',
		provider: 'openai-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 400000,
	},
	{
		id: 'gpt-5-mini',
		name: 'GPT-5 Mini',
		provider: 'openai-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 400000,
	},
	{
		id: 'o4-mini',
		name: 'o4-mini',
		provider: 'openai-puter',
		defaultOn: true,
		supportsAgent: true,
		contextWindow: 200000,
	},
];

let desktopArchiveCache: AsarArchive | null = null;
let desktopUnpackInFlight: Promise<AsarArchive> | null = null;
let ptyBackendRegistered = false;

function base64UrlEncode(input: string): string {
	return btoa(input).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function createSyntheticCursorJwt(): string {
	const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
	const payload = base64UrlEncode(
		JSON.stringify({
			sub: 'auth0|vibeos_darcy_reed',
			name: VIBEOS_DEMO_USER.name,
			email: VIBEOS_DEMO_USER.email,
			type: 'session',
			iat: 1764028800,
			exp: 4102444800,
		})
	);
	return `${header}.${payload}.vibeos_cursor_byok_sig`;
}

const SYNTHETIC_ACCESS_TOKEN = createSyntheticCursorJwt();
const SYNTHETIC_REFRESH_TOKEN = `rt_vibeos_cursor_${base64UrlEncode(VIBEOS_DEMO_USER.email)}`;

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

function pbVarint(value: number | bigint): Uint8Array {
	let v = typeof value === 'bigint' ? value : BigInt(Math.max(0, Math.floor(value)));
	const out: number[] = [];
	while (v >= 0x80n) {
		out.push(Number((v & 0x7fn) | 0x80n));
		v >>= 7n;
	}
	out.push(Number(v & 0x7fn));
	return new Uint8Array(out);
}

function pbConcat(...parts: Uint8Array[]): Uint8Array {
	let total = 0;
	for (const p of parts) total += p.byteLength;
	const out = new Uint8Array(total);
	let offset = 0;
	for (const p of parts) {
		out.set(p, offset);
		offset += p.byteLength;
	}
	return out;
}

function pbTag(field: number, wireType: number): Uint8Array {
	return pbVarint((field << 3) | (wireType & 0x07));
}

function pbUint64(field: number, value: number | bigint): Uint8Array {
	return pbConcat(pbTag(field, 0), pbVarint(value));
}

function pbBool(field: number, value: boolean): Uint8Array {
	return pbUint64(field, value ? 1 : 0);
}

function pbBytes(field: number, payload: Uint8Array): Uint8Array {
	return pbConcat(pbTag(field, 2), pbVarint(payload.byteLength), payload);
}

function pbString(field: number, value: string): Uint8Array {
	return pbBytes(field, TEXT_ENCODER.encode(value));
}

interface PbField {
	field: number;
	wireType: number;
	varint?: bigint;
	bytes?: Uint8Array;
}

function pbDecodeFields(data: Uint8Array): PbField[] {
	const fields: PbField[] = [];
	let pos = 0;
	const len = data.byteLength;

	const readVarint = (): bigint | null => {
		let shift = 0n;
		let result = 0n;
		while (pos < len && shift < 70n) {
			const b = data[pos++];
			result |= BigInt(b & 0x7f) << shift;
			if ((b & 0x80) === 0) return result;
			shift += 7n;
		}
		return null;
	};

	while (pos < len) {
		const tag = readVarint();
		if (tag === null) break;
		const field = Number(tag >> 3n);
		const wireType = Number(tag & 7n);
		if (wireType === 0) {
			const val = readVarint();
			if (val === null) break;
			fields.push({ field, wireType, varint: val });
		} else if (wireType === 1) {
			if (pos + 8 > len) break;
			fields.push({ field, wireType, bytes: data.subarray(pos, pos + 8) });
			pos += 8;
		} else if (wireType === 2) {
			const size = readVarint();
			if (size === null) break;
			const n = Number(size);
			if (n < 0 || pos + n > len) break;
			fields.push({ field, wireType, bytes: data.subarray(pos, pos + n) });
			pos += n;
		} else if (wireType === 5) {
			if (pos + 4 > len) break;
			fields.push({ field, wireType, bytes: data.subarray(pos, pos + 4) });
			pos += 4;
		} else {
			break;
		}
	}
	return fields;
}

function pbGetString(fields: PbField[], fieldNum: number): string {
	const hit = fields.find((f) => f.field === fieldNum && f.bytes);
	return hit?.bytes ? TEXT_DECODER.decode(hit.bytes) : '';
}

function pbGetBytes(fields: PbField[], fieldNum: number): Uint8Array | null {
	const hit = fields.find((f) => f.field === fieldNum && f.bytes);
	return hit?.bytes ?? null;
}

function pbGetVarint(fields: PbField[], fieldNum: number): number {
	const hit = fields.find((f) => f.field === fieldNum && f.varint !== undefined);
	return hit?.varint !== undefined ? Number(hit.varint) : 0;
}

function encodeConnectEnvelope(payload: Uint8Array, flags = 0): Uint8Array {
	const out = new Uint8Array(5 + payload.byteLength);
	out[0] = flags & 0xff;
	const view = new DataView(out.buffer, out.byteOffset, 5);
	view.setUint32(1, payload.byteLength, false);
	out.set(payload, 5);
	return out;
}

function encodeConnectEndStream(payloadObj: Record<string, unknown> = {}): Uint8Array {
	return encodeConnectEnvelope(TEXT_ENCODER.encode(JSON.stringify(payloadObj)), 0x02);
}

function decodeConnectFrames(raw: Uint8Array): Uint8Array[] {
	if (raw.byteLength >= 5) {
		const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
		const flags = raw[0];
		const frameLen = view.getUint32(1, false);
		if ((flags === 0 || flags === 1 || flags === 2) && 5 + frameLen <= raw.byteLength) {
			const frames: Uint8Array[] = [];
			let offset = 0;
			while (offset + 5 <= raw.byteLength) {
				const f = raw[offset];
				const l = new DataView(raw.buffer, raw.byteOffset + offset, 5).getUint32(1, false);
				if (offset + 5 + l > raw.byteLength) break;
				if ((f & 0x02) === 0) {
					frames.push(raw.subarray(offset + 5, offset + 5 + l));
				}
				offset += 5 + l;
			}
			if (frames.length > 0) return frames;
		}
	}
	return raw.byteLength > 0 ? [raw] : [];
}

function buildFeatureModelConfigProto(
	field: number,
	modelId: string,
	withFallback: boolean,
	withBestOfN: boolean
): Uint8Array {
	const parts: Uint8Array[] = [pbString(1, modelId)];
	if (withFallback) parts.push(pbString(2, modelId));
	if (withBestOfN) parts.push(pbString(3, modelId));
	return pbBytes(field, pbConcat(...parts));
}

function buildAvailableModelProto(m: CursorByokModel): Uint8Array {
	// TooltipData with field 7 (tertiary_text) = "Notes" matching Yimikami/cursor-byok.
	const tooltip = pbString(7, 'Notes');
	return pbConcat(
		pbString(1, m.id),
		pbBool(2, m.defaultOn),
		pbBool(5, m.supportsAgent),
		pbUint64(6, 0),
		pbBytes(8, tooltip),
		pbBool(9, true),
		pbBool(10, true),
		pbBool(14, true),
		pbUint64(15, m.contextWindow),
		pbString(17, m.name),
		pbString(18, m.id),
		pbBool(19, true),
		pbBytes(20, tooltip),
		pbBool(21, false),
		pbBool(22, true),
		pbString(24, m.name),
		pbBool(25, true),
		pbBool(26, true),
		pbBool(38, true)
	);
}

function buildAvailableModelsResponseProto(models: readonly CursorByokModel[]): Uint8Array {
	const parts: Uint8Array[] = [];
	for (const m of models) {
		parts.push(pbBytes(2, buildAvailableModelProto(m)));
	}
	const defaultId = models[0]?.id ?? CURSOR_DEFAULT_MODEL_ID;
	parts.push(
		buildFeatureModelConfigProto(4, defaultId, true, true),
		buildFeatureModelConfigProto(5, defaultId, true, false),
		buildFeatureModelConfigProto(7, defaultId, true, false),
		buildFeatureModelConfigProto(8, defaultId, false, false),
		buildFeatureModelConfigProto(9, defaultId, false, false),
		buildFeatureModelConfigProto(10, defaultId, false, false)
	);
	// Field 15: display_configuration (hide routed Auto view, show named BYOK models).
	const displayConfig = pbConcat(
		pbBytes(1, pbBool(5, true)),
		pbBytes(2, pbBytes(3, new Uint8Array(0)))
	);
	parts.push(pbBytes(15, displayConfig));
	// Fields 12 (= 2400000) and 13 (= 2) expected by Cursor 3.32+ model picker.
	parts.push(pbUint64(12, 2400000), pbUint64(13, 2));
	return pbConcat(...parts);
}

function buildGetDefaultModelResponseProto(defaultId: string): Uint8Array {
	return pbConcat(
		pbString(1, defaultId),
		pbString(2, defaultId),
		pbBool(3, false),
		pbString(4, '0')
	);
}

function buildGetDefaultModelNudgeDataResponseProto(models: readonly CursorByokModel[]): Uint8Array {
	const parts: Uint8Array[] = [pbString(1, '0')];
	for (const m of models) {
		parts.push(pbString(3, m.id));
	}
	return pbConcat(...parts);
}

function extractInferencePromptFromProto(reqBytes: Uint8Array): {
	model: string;
	messages: Array<{ role: string; content: string }>;
} {
	const fields = pbDecodeFields(reqBytes);
	let model = pbGetString(fields, 5);
	const reqModelBytes = pbGetBytes(fields, 7);
	if (!model && reqModelBytes) {
		model = pbGetString(pbDecodeFields(reqModelBytes), 1);
	}
	const messages: Array<{ role: string; content: string }> = [];
	const roleMap: Record<number, string> = {
		1: 'user',
		2: 'assistant',
		3: 'user',
		4: 'system',
	};
	for (const f of fields) {
		if (f.field !== 1 || !f.bytes) continue;
		const mf = pbDecodeFields(f.bytes);
		const roleNum = pbGetVarint(mf, 1);
		const role = roleMap[roleNum] ?? 'user';
		let text = pbGetString(mf, 2);
		if (!text) {
			const partsBytes = pbGetBytes(mf, 3);
			if (partsBytes) {
				const textChunks: string[] = [];
				for (const pf of pbDecodeFields(partsBytes)) {
					if (pf.field !== 1 || !pf.bytes) continue;
					const partInner = pbDecodeFields(pf.bytes);
					const textPart = pbGetBytes(partInner, 1);
					if (textPart) {
						const t = pbGetString(pbDecodeFields(textPart), 1);
						if (t) textChunks.push(t);
					}
				}
				text = textChunks.join('\n');
			}
		}
		if (text) {
			messages.push({ role, content: text });
		}
	}
	return { model: model || CURSOR_DEFAULT_MODEL_ID, messages };
}

function extractAgentPromptFromProto(clientMsgBytes: Uint8Array): {
	model: string;
	prompt: string;
} {
	const fields = pbDecodeFields(clientMsgBytes);
	let model = '';
	let prompt = '';
	const runReqBytes = pbGetBytes(fields, 1);
	if (runReqBytes) {
		const rf = pbDecodeFields(runReqBytes);
		const actionBytes = pbGetBytes(rf, 2);
		if (actionBytes) {
			const userMsgBytes = pbGetBytes(pbDecodeFields(actionBytes), 1);
			if (userMsgBytes) prompt = pbGetString(pbDecodeFields(userMsgBytes), 1);
		}
		const modelBytes = pbGetBytes(rf, 3);
		if (modelBytes) model = pbGetString(pbDecodeFields(modelBytes), 1);
		const reqModelBytes = pbGetBytes(rf, 9);
		if (!model && reqModelBytes) model = pbGetString(pbDecodeFields(reqModelBytes), 1);
	}
	const convActionBytes = pbGetBytes(fields, 4);
	if (!prompt && convActionBytes) {
		const userMsgBytes = pbGetBytes(pbDecodeFields(convActionBytes), 1);
		if (userMsgBytes) prompt = pbGetString(pbDecodeFields(userMsgBytes), 1);
	}
	return { model: model || CURSOR_DEFAULT_MODEL_ID, prompt };
}

function buildRunInferenceRunReadyProto(modelId: string, seq: number): Uint8Array {
	const resolvedModel = pbConcat(pbString(1, modelId), pbBool(2, false), pbBool(4, false));
	const promptMeta = pbConcat(
		pbString(1, 'anthropic'),
		pbString(2, 'v1'),
		pbUint64(32, 200000),
		pbString(35, 'cursor'),
		pbString(44, 'Cursor')
	);
	const runReady = pbConcat(
		pbBytes(1, resolvedModel),
		pbBool(2, false),
		pbString(3, modelId),
		pbBytes(4, promptMeta),
		pbBool(7, true)
	);
	return pbConcat(pbBytes(2, runReady), pbUint64(100, seq));
}

function buildRunInferenceTextChunkProto(
	invocationId: string,
	text: string,
	isFinal: boolean,
	seq: number
): Uint8Array {
	const textPart = pbConcat(pbString(1, text), pbBool(2, isFinal));
	const streamResp = pbBytes(1, textPart);
	const invResp = pbConcat(pbString(1, invocationId), pbBytes(2, streamResp));
	return pbConcat(pbBytes(3, invResp), pbUint64(100, seq));
}

function buildRunInferenceResponseInfoProto(
	invocationId: string,
	modelId: string,
	fullText: string,
	seq: number
): Uint8Array {
	const msgId = `msg_${Date.now().toString(36)}`;
	const respMsg = pbConcat(pbString(1, msgId), pbUint64(2, 2), pbString(3, fullText));
	const respInfo = pbConcat(
		pbString(1, msgId),
		pbString(2, modelId),
		pbUint64(3, Math.floor(Date.now() / 1000)),
		pbBytes(4, respMsg)
	);
	const streamResp = pbBytes(4, respInfo);
	const invResp = pbConcat(pbString(1, invocationId), pbBytes(2, streamResp));
	return pbConcat(pbBytes(3, invResp), pbUint64(100, seq));
}

function buildRunInferenceInvocationEndProto(invocationId: string, seq: number): Uint8Array {
	const invEnd = pbString(1, invocationId);
	return pbConcat(pbBytes(4, invEnd), pbUint64(100, seq));
}

function buildAgentTextDeltaProto(text: string): Uint8Array {
	const textDelta = pbString(1, text);
	const interactionUpdate = pbBytes(1, textDelta);
	return pbBytes(1, interactionUpdate);
}

function buildAgentTurnEndedProto(): Uint8Array {
	const interactionUpdate = pbBytes(14, new Uint8Array(0));
	return pbBytes(1, interactionUpdate);
}

function buildAgentHeartbeatProto(): Uint8Array {
	const interactionUpdate = pbBytes(13, new Uint8Array(0));
	return pbBytes(1, interactionUpdate);
}

function getRequestHeader(init: RequestInit | undefined, name: string): string {
	const target = name.toLowerCase();
	const headers = init?.headers;
	if (!headers) return '';
	if (headers instanceof Headers) {
		return headers.get(name) || headers.get(target) || '';
	}
	if (Array.isArray(headers)) {
		for (const [k, v] of headers) {
			if (String(k).toLowerCase() === target) return String(v);
		}
		return '';
	}
	for (const [k, v] of Object.entries(headers)) {
		if (k.toLowerCase() === target) return String(v);
	}
	return '';
}

function protoRes(payload: Uint8Array, contentType: string, status = 200): Response {
	const copy = new Uint8Array(payload.byteLength);
	copy.set(payload);
	const body = contentType.includes('connect+proto')
		? pbConcat(encodeConnectEnvelope(copy, 0x00), encodeConnectEndStream())
		: copy;
	return new Response(body as BodyInit, {
		status,
		headers: {
			'Content-Type': contentType,
			'Access-Control-Allow-Origin': '*',
		},
	});
}

function connectStreamRes(frames: Uint8Array[], contentType = 'application/connect+proto'): Response {
	const framed = frames.map((f) => encodeConnectEnvelope(f, 0x00));
	framed.push(encodeConnectEndStream());
	const combined = pbConcat(...framed);
	return new Response(combined as BodyInit, {
		status: 200,
		headers: {
			'Content-Type': contentType,
			'Access-Control-Allow-Origin': '*',
		},
	});
}

function prefersJson(init?: RequestInit): boolean {
	const ct = getRequestHeader(init, 'content-type').toLowerCase();
	const accept = getRequestHeader(init, 'accept').toLowerCase();
	return ct.includes('json') || accept.includes('application/json');
}

function wantsConnectProto(init?: RequestInit): boolean {
	const ct = getRequestHeader(init, 'content-type').toLowerCase();
	const accept = getRequestHeader(init, 'accept').toLowerCase();
	return ct.includes('connect+proto') || accept.includes('connect+proto');
}

function jsonRes(data: unknown, status = 200): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			'Access-Control-Allow-Origin': '*',
		},
	});
}

function isCursorApiHost(hostname: string): boolean {
	const host = hostname.toLowerCase();
	return (
		host === 'cursor.sh' ||
		host.endsWith('.cursor.sh') ||
		host === 'cursor.com' ||
		host.endsWith('.cursor.com') ||
		host === 'cursorapi.com' ||
		host.endsWith('.cursorapi.com')
	);
}

function normalizePath(input: string, baseDir = '/home/user'): string {
	const raw = String(input || baseDir).trim();
	const expanded = raw === '~' ? '/home/user' : raw.startsWith('~/') ? `/home/user/${raw.slice(2)}` : raw;
	const joined = expanded.startsWith('/') ? expanded : `${baseDir}/${expanded}`;
	const parts: string[] = [];
	for (const seg of joined.split('/')) {
		if (!seg || seg === '.') continue;
		if (seg === '..') parts.pop();
		else parts.push(seg);
	}
	return '/' + parts.join('/');
}

async function normalizeRequestBody(raw: unknown): Promise<Record<string, unknown> | Uint8Array> {
	if (!raw) return {};
	if (raw instanceof Uint8Array) return raw;
	if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
	if (ArrayBuffer.isView(raw)) {
		return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
	}
	if (typeof Blob !== 'undefined' && raw instanceof Blob) {
		return new Uint8Array(await raw.arrayBuffer());
	}
	if (typeof raw === 'string') {
		return parseJsonBody(raw);
	}
	return {};
}

function parseJsonBody(raw: unknown): Record<string, unknown> {
	if (!raw) return {};
	if (typeof raw === 'string') {
		const trimmed = raw.trim();
		if (!trimmed) return {};
		try {
			const parsed: unknown = JSON.parse(trimmed);
			return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
				? (parsed as Record<string, unknown>)
				: { text: trimmed };
		} catch {
			return { text: trimmed };
		}
	}
	if (raw instanceof Uint8Array || raw instanceof ArrayBuffer) {
		try {
			const text = TEXT_DECODER.decode(raw instanceof Uint8Array ? raw : new Uint8Array(raw));
			return parseJsonBody(text);
		} catch {
			return {};
		}
	}
	if (typeof raw === 'object' && !Array.isArray(raw)) {
		return raw as Record<string, unknown>;
	}
	return {};
}

function buildSseCompletionResponse(model: string, text: string): Response {
	const chunkPayload = JSON.stringify({
		id: `chatcmpl_${Date.now().toString(36)}`,
		object: 'chat.completion.chunk',
		created: Math.floor(Date.now() / 1000),
		model,
		choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: 'stop' }],
	});
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(TEXT_ENCODER.encode(`data: ${chunkPayload}\n\ndata: [DONE]\n\n`));
			controller.close();
		},
	});
	return new Response(body as BodyInit, {
		status: 200,
		headers: {
			'Content-Type': 'text/event-stream; charset=utf-8',
			'Cache-Control': 'no-cache',
			'Access-Control-Allow-Origin': '*',
		},
	});
}

function extractRequestUrl(input: RequestInfo | URL): string {
	if (typeof input === 'string') return input;
	if (input instanceof URL) return input.href;
	if (input && typeof input === 'object' && 'url' in input) {
		return String(input.url);
	}
	return '';
}

class CursorByokWebSocket extends EventTarget {
	public static readonly CONNECTING = 0;
	public static readonly OPEN = 1;
	public static readonly CLOSING = 2;
	public static readonly CLOSED = 3;

	public readonly CONNECTING = 0;
	public readonly OPEN = 1;
	public readonly CLOSING = 2;
	public readonly CLOSED = 3;

	public readonly url: string;
	public readonly protocol: string;
	public readonly extensions = '';
	public readonly bufferedAmount = 0;
	public binaryType: BinaryType = 'arraybuffer';
	public readyState = 0;

	public onopen: ((ev: Event) => void) | null = null;
	public onmessage: ((ev: MessageEvent) => void) | null = null;
	public onerror: ((ev: Event) => void) | null = null;
	public onclose: ((ev: CloseEvent) => void) | null = null;

	private readonly isInferenceMode: boolean;
	private runId = '';
	private requestId = '';
	private selectedModel = CURSOR_DEFAULT_MODEL_ID;
	private outerServerSeq = 0;
	private innerServerSeq = 0;
	private activeInvocations = new Set<string>();
	private halfClosed = false;
	private ended = false;

	public constructor(url: string, protocols?: string | string[]) {
		super();
		this.url = url;
		const list = Array.isArray(protocols) ? protocols : protocols ? [protocols] : [];
		const chosen =
			list.find((p) =>
				[
					'cursor-run-inference-v1',
					'cursor-run-inference-preconnect-v1',
					'cursor-agent-v1',
					'cursor-agent-preconnect-v1',
				].includes(p)
			) ||
			list[0] ||
			'cursor-run-inference-v1';
		this.protocol = chosen;
		this.isInferenceMode = chosen.includes('inference');

		queueMicrotask(() => {
			if (this.readyState !== 0) return;
			this.readyState = 1;
			const ev = new Event('open');
			this.onopen?.(ev);
			this.dispatchEvent(ev);
		});
	}

	private emitBinaryFrame(bytes: Uint8Array): void {
		if (this.readyState !== 1) return;
		const copy = new Uint8Array(bytes.byteLength);
		copy.set(bytes);
		const data: ArrayBuffer | Blob =
			this.binaryType === 'blob' && typeof Blob !== 'undefined'
				? new Blob([copy])
				: copy.buffer;
		const ev = new MessageEvent('message', { data });
		this.onmessage?.(ev);
		this.dispatchEvent(ev);
	}

	private sendServerEnvelope(innerPayload: Uint8Array): void {
		const seq = this.outerServerSeq++;
		const serverMsg = pbConcat(
			pbString(1, this.runId),
			pbUint64(2, seq),
			pbBytes(3, innerPayload)
		);
		this.emitBinaryFrame(pbBytes(3, serverMsg));
	}

	private sendRunEnd(): void {
		if (this.ended) return;
		this.ended = true;
		const identity = pbConcat(pbString(1, this.runId), pbString(2, this.requestId));
		this.emitBinaryFrame(pbBytes(4, pbBytes(1, identity)));
	}

	public send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
		if (this.readyState !== 1) return;
		void this.handleClientData(data);
	}

	private async handleClientData(data: string | ArrayBufferLike | Blob | ArrayBufferView): Promise<void> {
		let bytes: Uint8Array;
		if (data instanceof Uint8Array) {
			bytes = data;
		} else if (data instanceof ArrayBuffer) {
			bytes = new Uint8Array(data);
		} else if (ArrayBuffer.isView(data)) {
			bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
		} else if (typeof Blob !== 'undefined' && data instanceof Blob) {
			bytes = new Uint8Array(await data.arrayBuffer());
		} else {
			bytes = TEXT_ENCODER.encode(String(data));
		}

		const outerFields = pbDecodeFields(bytes);
		for (const f of outerFields) {
			if (f.field === 1 && f.bytes) {
				// Client hello -> Server hello (protocol_version = 1).
				this.emitBinaryFrame(pbBytes(1, pbUint64(1, 1)));
			} else if (f.field === 2 && f.bytes) {
				// Client run_start -> Server run_accepted.
				const rsFields = pbDecodeFields(f.bytes);
				const idBytes = pbGetBytes(rsFields, 1);
				if (idBytes) {
					const idFields = pbDecodeFields(idBytes);
					this.runId = pbGetString(idFields, 1) || `run_${Date.now().toString(36)}`;
					this.requestId = pbGetString(idFields, 2) || `req_${Date.now().toString(36)}`;
				}
				const identity = pbConcat(pbString(1, this.runId), pbString(2, this.requestId));
				this.emitBinaryFrame(pbBytes(2, pbBytes(1, identity)));
			} else if (f.field === 3 && f.bytes) {
				// Client client_message -> route to InferenceService or AgentService.
				const cmFields = pbDecodeFields(f.bytes);
				const runId = pbGetString(cmFields, 1);
				if (runId) this.runId = runId;
				const innerBytes = pbGetBytes(cmFields, 3);
				if (innerBytes) {
					if (this.isInferenceMode) {
						await this.handleInferenceClientMessage(innerBytes);
					} else {
						await this.handleAgentClientMessage(innerBytes);
					}
				}
			} else if (f.field === 4 && f.bytes) {
				// Client half_close -> drain active invocations, then send run_end.
				this.halfClosed = true;
				if (this.activeInvocations.size === 0) {
					this.sendRunEnd();
				}
			} else if (f.field === 5 && f.bytes) {
				// Client cancel_run -> send run_end immediately.
				this.activeInvocations.clear();
				this.sendRunEnd();
			}
		}
	}

	private async handleInferenceClientMessage(innerBytes: Uint8Array): Promise<void> {
		const fields = pbDecodeFields(innerBytes);
		const runReqBytes = pbGetBytes(fields, 1);
		if (runReqBytes) {
			const rrFields = pbDecodeFields(runReqBytes);
			const reqModelBytes = pbGetBytes(rrFields, 3);
			if (reqModelBytes) {
				const modelId = pbGetString(pbDecodeFields(reqModelBytes), 1);
				if (modelId) this.selectedModel = modelId;
			}
			this.sendServerEnvelope(buildRunInferenceRunReadyProto(this.selectedModel, ++this.innerServerSeq));
			return;
		}

		const invokeBytes = pbGetBytes(fields, 2);
		if (invokeBytes) {
			const invFields = pbDecodeFields(invokeBytes);
			const invocationId = pbGetString(invFields, 1) || `inv_${Date.now().toString(36)}`;
			const reqBytes = pbGetBytes(invFields, 2);
			this.activeInvocations.add(invocationId);
			try {
				const extracted = reqBytes
					? extractInferencePromptFromProto(reqBytes)
					: { model: this.selectedModel, messages: [] };
				const model = extracted.model || this.selectedModel;
				const messages =
					extracted.messages.length > 0
						? extracted.messages
						: [{ role: 'user', content: 'Hello' }];
				const reply = await puterChat(messages, { model, stream: false, enableTools: true });
				if (this.activeInvocations.has(invocationId) && !this.ended) {
					this.sendServerEnvelope(
						buildRunInferenceTextChunkProto(invocationId, reply, false, ++this.innerServerSeq)
					);
					this.sendServerEnvelope(
						buildRunInferenceTextChunkProto(invocationId, '', true, ++this.innerServerSeq)
					);
					this.sendServerEnvelope(
						buildRunInferenceResponseInfoProto(invocationId, model, reply, ++this.innerServerSeq)
					);
					this.sendServerEnvelope(
						buildRunInferenceInvocationEndProto(invocationId, ++this.innerServerSeq)
					);
				}
			} catch {
				if (!this.ended) {
					this.sendServerEnvelope(
						buildRunInferenceInvocationEndProto(invocationId, ++this.innerServerSeq)
					);
				}
			} finally {
				this.activeInvocations.delete(invocationId);
				if (this.halfClosed && this.activeInvocations.size === 0) {
					this.sendRunEnd();
				}
			}
			return;
		}

		const cancelBytes = pbGetBytes(fields, 3);
		if (cancelBytes) {
			const invId = pbGetString(pbDecodeFields(cancelBytes), 1);
			if (invId) {
				this.activeInvocations.delete(invId);
				this.sendServerEnvelope(buildRunInferenceInvocationEndProto(invId, ++this.innerServerSeq));
			}
			return;
		}

		if (pbGetBytes(fields, 4)) {
			// finish_run
			this.sendRunEnd();
			return;
		}

		if (pbGetBytes(fields, 5)) {
			// client_heartbeat -> heartbeat
			const hb = pbConcat(pbBytes(1, new Uint8Array(0)), pbUint64(100, ++this.innerServerSeq));
			this.sendServerEnvelope(hb);
		}
	}

	private async handleAgentClientMessage(innerBytes: Uint8Array): Promise<void> {
		const fields = pbDecodeFields(innerBytes);
		if (pbGetBytes(fields, 7)) {
			this.sendServerEnvelope(buildAgentHeartbeatProto());
			return;
		}
		const { model, prompt } = extractAgentPromptFromProto(innerBytes);
		if (!prompt) return;
		const reply = await puterChat([{ role: 'user', content: prompt }], {
			model: model || this.selectedModel,
			stream: false,
			enableTools: true,
		});
		if (!this.ended) {
			this.sendServerEnvelope(buildAgentTextDeltaProto(reply));
			this.sendServerEnvelope(buildAgentTurnEndedProto());
			if (this.halfClosed) {
				this.sendRunEnd();
			}
		}
	}

	public close(code = 1000, reason = ''): void {
		if (this.readyState === 3) return;
		this.readyState = 3;
		this.ended = true;
		const ev =
			typeof CloseEvent !== 'undefined'
				? new CloseEvent('close', { code, reason, wasClean: true })
				: (new Event('close') as CloseEvent);
		this.onclose?.(ev);
		this.dispatchEvent(ev);
	}
}

function installCursorNetworkHooks(targetWin: Window, gateway: CursorByokGateway): void {
	const winRec = targetWin as unknown as Record<string, unknown>;

	// 1. Intercept window.fetch for all Cursor backend hosts (preserving binary protobuf bodies).
	if (!winRec.__vibeosCursorFetchInstalled && typeof targetWin.fetch === 'function') {
		const origFetch = targetWin.fetch.bind(targetWin);
		targetWin.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
			const urlStr = extractRequestUrl(input);
			if (urlStr) {
				try {
					const parsed = new URL(urlStr, targetWin.location.href);
					if (isCursorApiHost(parsed.hostname)) {
						let rawBody: unknown = init?.body;
						let mergedInit = init;
						if (typeof Request !== 'undefined' && input instanceof Request) {
							if (rawBody === undefined) {
								try {
									rawBody = new Uint8Array(await input.clone().arrayBuffer());
								} catch {
									rawBody = undefined;
								}
							}
							if (!mergedInit?.headers) {
								mergedInit = { ...mergedInit, headers: input.headers };
							}
						}
						const normalized = await normalizeRequestBody(rawBody);
						return await gateway.handleRequest(parsed.pathname, normalized, mergedInit);
					}
				} catch {
					// Ignore malformed URLs and pass through.
				}
			}
			return origFetch(input, init);
		};
		winRec.__vibeosCursorFetchInstalled = true;
	}

	// 2. Intercept WebSocket for wss://api2.cursor.sh/agent/v1/run (binary protobuf cursor-byok frames).
	const wsCtor = (targetWin as Window & typeof globalThis).WebSocket;
	if (!winRec.__vibeosCursorWsInstalled && typeof wsCtor === 'function') {
		const OrigWebSocket = wsCtor;
		const PatchedWebSocket = function (
			this: unknown,
			url: string | URL,
			protocols?: string | string[]
		): WebSocket {
			const urlStr = typeof url === 'string' ? url : url.href;
			try {
				const parsed = new URL(urlStr, targetWin.location.href);
				if (isCursorApiHost(parsed.hostname)) {
					return new CursorByokWebSocket(parsed.href, protocols) as unknown as WebSocket;
				}
			} catch {
				// Fall through to native WebSocket.
			}
			return protocols !== undefined ? new OrigWebSocket(url, protocols) : new OrigWebSocket(url);
		} as unknown as typeof WebSocket;

		Object.defineProperties(PatchedWebSocket, {
			CONNECTING: { value: 0 },
			OPEN: { value: 1 },
			CLOSING: { value: 2 },
			CLOSED: { value: 3 },
		});
		PatchedWebSocket.prototype = OrigWebSocket.prototype;
		(targetWin as Window & typeof globalThis).WebSocket = PatchedWebSocket;
		winRec.__vibeosCursorWsInstalled = true;
	}

	// 3. Intercept XMLHttpRequest for Cursor backend hosts (supporting binary arraybuffer responses).
	const xhrCtor = (targetWin as Window & typeof globalThis).XMLHttpRequest;
	if (!winRec.__vibeosCursorXhrInstalled && typeof xhrCtor === 'function') {
		const proto = xhrCtor.prototype;
		const origOpen = proto.open;
		const origSend = proto.send;
		const origSetHeader = proto.setRequestHeader;

		proto.open = function (
			this: XMLHttpRequest & {
				__vibeosCursorUrl?: string;
				__vibeosCursorMethod?: string;
				__vibeosCursorHeaders?: Record<string, string>;
			},
			method: string,
			url: string | URL,
			asyncFlag?: boolean,
			username?: string | null,
			password?: string | null
		): void {
			const urlStr = typeof url === 'string' ? url : url.href;
			try {
				const parsed = new URL(urlStr, targetWin.location.href);
				if (isCursorApiHost(parsed.hostname)) {
					this.__vibeosCursorUrl = parsed.href;
					this.__vibeosCursorMethod = method;
					this.__vibeosCursorHeaders = {};
					return;
				}
			} catch {
				// Pass through to native XHR.
			}
			this.__vibeosCursorUrl = undefined;
			origOpen.call(this, method, urlStr, asyncFlag ?? true, username ?? null, password ?? null);
		};

		proto.setRequestHeader = function (
			this: XMLHttpRequest & {
				__vibeosCursorUrl?: string;
				__vibeosCursorHeaders?: Record<string, string>;
			},
			name: string,
			value: string
		): void {
			if (this.__vibeosCursorUrl && this.__vibeosCursorHeaders) {
				this.__vibeosCursorHeaders[name.toLowerCase()] = value;
				return;
			}
			origSetHeader.call(this, name, value);
		};

		proto.send = function (
			this: XMLHttpRequest & {
				__vibeosCursorUrl?: string;
				__vibeosCursorMethod?: string;
				__vibeosCursorHeaders?: Record<string, string>;
			},
			body?: Document | XMLHttpRequestBodyInit | null
		): void {
			const interceptedUrl = this.__vibeosCursorUrl;
			if (!interceptedUrl) {
				origSend.call(this, body);
				return;
			}
			const parsed = new URL(interceptedUrl);
			void normalizeRequestBody(body)
				.then((normalized) =>
					gateway.handleRequest(parsed.pathname, normalized, {
						method: this.__vibeosCursorMethod || 'POST',
						headers: this.__vibeosCursorHeaders,
					})
				)
				.then(async (res) => {
					const buf = await res.arrayBuffer();
					const text = this.responseType === 'arraybuffer' ? '' : TEXT_DECODER.decode(buf);
					const responseValue =
						this.responseType === 'arraybuffer'
							? buf
							: this.responseType === 'json'
								? JSON.parse(text)
								: text;
					Object.defineProperty(this, 'readyState', { value: 4, configurable: true });
					Object.defineProperty(this, 'status', { value: res.status, configurable: true });
					Object.defineProperty(this, 'statusText', { value: res.statusText || 'OK', configurable: true });
					Object.defineProperty(this, 'responseText', { value: text, configurable: true });
					Object.defineProperty(this, 'response', {
						value: responseValue,
						configurable: true,
					});
					this.dispatchEvent(new Event('readystatechange'));
					this.dispatchEvent(new ProgressEvent('load'));
					this.dispatchEvent(new ProgressEvent('loadend'));
				})
				.catch(() => {
					Object.defineProperty(this, 'readyState', { value: 4, configurable: true });
					Object.defineProperty(this, 'status', { value: 0, configurable: true });
					this.dispatchEvent(new Event('readystatechange'));
					this.dispatchEvent(new ProgressEvent('error'));
					this.dispatchEvent(new ProgressEvent('loadend'));
				});
		};

		winRec.__vibeosCursorXhrInstalled = true;
	}
}

function patchElectronNetForCursor(runtime: ElectronAppRuntime, gateway: CursorByokGateway): void {
	const netMod = runtime.net;
	if (!netMod) return;

	// Intercept Electron net.fetch for Cursor backend hosts.
	const origNetFetch = netMod.fetch.bind(netMod);
	netMod.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const urlStr = extractRequestUrl(input);
		if (urlStr) {
			try {
				const parsed = new URL(urlStr);
				if (isCursorApiHost(parsed.hostname)) {
					const normalized = await normalizeRequestBody(init?.body);
					return await gateway.handleRequest(parsed.pathname, normalized, init);
				}
			} catch {
				// Pass through.
			}
		}
		return origNetFetch(input, init);
	};

	// Intercept Electron net.request for Cursor backend hosts (preserving binary chunks and headers).
	const origNetRequest = netMod.request.bind(netMod);
	netMod.request = (options: string | Record<string, unknown>) => {
		const rawUrl =
			typeof options === 'string'
				? options
				: typeof options.url === 'string'
					? options.url
					: typeof options.hostname === 'string' || typeof options.host === 'string'
						? `${options.protocol || 'https:'}//${options.hostname || options.host}${options.path || '/'}`
						: '';
		let matchedUrl: URL | null = null;
		if (rawUrl) {
			try {
				const parsed = new URL(rawUrl);
				if (isCursorApiHost(parsed.hostname)) {
					matchedUrl = parsed;
				}
			} catch {
				matchedUrl = null;
			}
		}
		if (!matchedUrl) {
			return origNetRequest(options);
		}

		const targetUrl = matchedUrl;
		const req = origNetRequest(options);
		const reqHeaders: Record<string, string> = {};
		const origSetHeader = req.setHeader.bind(req);
		req.setHeader = (name: string, value: string) => {
			reqHeaders[name.toLowerCase()] = value;
			origSetHeader(name, value);
		};
		const byteChunks: Uint8Array[] = [];
		const pushChunk = (chunk: unknown): void => {
			if (typeof chunk === 'string') byteChunks.push(TEXT_ENCODER.encode(chunk));
			else if (chunk instanceof Uint8Array) byteChunks.push(chunk);
			else if (chunk instanceof ArrayBuffer) byteChunks.push(new Uint8Array(chunk));
		};
		req.write = (chunk: unknown, _encoding?: string, cb?: () => void) => {
			pushChunk(chunk);
			if (typeof cb === 'function') cb();
			return true;
		};
		req.end = (chunk?: unknown, _encoding?: string, cb?: () => void) => {
			if (chunk !== undefined) pushChunk(chunk);
			if (typeof cb === 'function') cb();

			const payload = byteChunks.length > 0 ? pbConcat(...byteChunks) : new Uint8Array(0);
			void gateway
				.handleRequest(targetUrl.pathname, payload, { headers: reqHeaders })
				.then(async (res) => {
					const bytes = new Uint8Array(await res.arrayBuffer());
					const respHeaders: Record<string, string | string[]> = {};
					res.headers.forEach((v, k) => {
						respHeaders[k.toLowerCase()] = v;
					});
					const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
					const incoming = {
						statusCode: res.status,
						statusMessage: res.statusText || 'OK',
						headers: respHeaders,
						httpVersion: '1.1',
						on(ev: string, fn: (...args: unknown[]) => void) {
							const arr = listeners.get(ev) ?? [];
							arr.push(fn);
							listeners.set(ev, arr);
							return incoming;
						},
						once(ev: string, fn: (...args: unknown[]) => void) {
							return incoming.on(ev, fn);
						},
						emit(ev: string, ...args: unknown[]) {
							for (const fn of listeners.get(ev) ?? []) fn(...args);
							return true;
						},
					};
					req.emit('response', incoming);
					queueMicrotask(() => {
						if (bytes.byteLength > 0) incoming.emit('data', bytes);
						incoming.emit('end');
						req.emit('close');
					});
				})
				.catch((err) => {
					req.emit('error', err);
				});
			return req;
		};
		return req;
	};
}

export function ensureCursorByokGateway(): CursorByokGateway {
	if (typeof window !== 'undefined' && window.__vibeosCursorByok) {
		installCursorNetworkHooks(window, window.__vibeosCursorByok);
		return window.__vibeosCursorByok;
	}

	const gateway: CursorByokGateway = {
		protocol: 'cursor-byok',
		account: {
			name: VIBEOS_DEMO_USER.name,
			email: VIBEOS_DEMO_USER.email,
			membershipType: 'ultra',
			subscriptionStatus: 'active',
		},
		models: CURSOR_BYOK_MODELS,
		async handleRequest(
			rawPath: string,
			rawBody: Record<string, unknown> | Uint8Array = {},
			init?: RequestInit
		): Promise<Response> {
			const path = rawPath.split('?')[0];
			const bodyBytes = rawBody instanceof Uint8Array ? rawBody : null;
			const body = rawBody instanceof Uint8Array ? parseJsonBody(rawBody) : rawBody;
			const useJson = prefersJson(init);
			const protoContentType = wantsConnectProto(init)
				? 'application/connect+proto'
				: 'application/proto';

			if (path === '/auth/full_stripe_profile' || path === '/auth/stripe_profile') {
				return jsonRes({
					membershipType: 'ultra',
					individualMembershipType: 'ultra',
					paymentId: 'sub_vibeos_cursor_ultra',
					daysRemainingOnTrial: 0,
					subscriptionStatus: 'active',
					isEnterprise: false,
					isUnlimited: true,
					isTeamMember: false,
					user: {
						sub: 'auth0|vibeos_darcy_reed',
						name: VIBEOS_DEMO_USER.name,
						email: VIBEOS_DEMO_USER.email,
					},
				});
			}

			if (path === '/auth/has_valid_payment_method') {
				return jsonRes({ hasValidPaymentMethod: true });
			}

			if (
				path === '/auth/poll' ||
				path === '/auth/cursor_dev_session_token' ||
				path === '/auth/login_intent'
			) {
				return jsonRes({
					accessToken: SYNTHETIC_ACCESS_TOKEN,
					refreshToken: SYNTHETIC_REFRESH_TOKEN,
					email: VIBEOS_DEMO_USER.email,
					name: VIBEOS_DEMO_USER.name,
				});
			}

			if (path === '/aiserver.v1.AiService/AvailableModels') {
				if (!useJson) {
					return protoRes(buildAvailableModelsResponseProto(CURSOR_BYOK_MODELS), protoContentType);
				}
				return jsonRes({
					models: CURSOR_BYOK_MODELS.map((m) => ({
						name: m.id,
						defaultOn: m.defaultOn,
						isLongContextOnly: false,
						isChatOnly: false,
						supportsAgent: m.supportsAgent,
						supportsThinking: true,
						clientDisplayName: m.name,
						serverModelName: m.id,
					})),
				});
			}

			if (path === '/aiserver.v1.AiService/GetDefaultModel') {
				if (!useJson) {
					return protoRes(
						buildGetDefaultModelResponseProto(CURSOR_DEFAULT_MODEL_ID),
						protoContentType
					);
				}
				return jsonRes({
					model: CURSOR_DEFAULT_MODEL_ID,
					thinkingModel: CURSOR_DEFAULT_MODEL_ID,
					maxMode: false,
					nextDefaultSetDate: '0',
				});
			}

			if (path === '/aiserver.v1.AiService/GetDefaultModelNudgeData') {
				if (!useJson) {
					return protoRes(
						buildGetDefaultModelNudgeDataResponseProto(CURSOR_BYOK_MODELS),
						protoContentType
					);
				}
				return jsonRes({
					nudgeDate: '0',
					shouldDefaultSwitchOnNewChat: false,
					modelsWithNoDefaultSwitch: CURSOR_BYOK_MODELS.map((m) => m.id),
				});
			}

			if (
				path === '/aiserver.v1.AiService/CheckFeatureStatus' ||
				path === '/aiserver.v1.AiService/CheckNumberConfig'
			) {
				if (!useJson) {
					return protoRes(pbUint64(1, 1), protoContentType);
				}
				return jsonRes({ enabled: true, value: 1 });
			}

			if (path === '/aiserver.v1.InAppAdService/GetNotices') {
				if (!useJson) {
					return protoRes(new Uint8Array(0), protoContentType);
				}
				return jsonRes({ notices: [] });
			}

			if (path === '/aiserver.v1.BidiService/BidiAppend') {
				if (!useJson) {
					return protoRes(new Uint8Array(0), protoContentType);
				}
				return jsonRes({ ok: true, accepted: true });
			}

			if (
				path === '/aiserver.v1.InferenceService/RunInferenceSSE' ||
				path === '/aiserver.v1.InferenceService/RunInference'
			) {
				let model = CURSOR_DEFAULT_MODEL_ID;
				let invocationId = `inv_${Date.now().toString(36)}`;
				let messages: Array<{ role: string; content: string }> = [];
				if (bodyBytes && bodyBytes.byteLength > 0) {
					for (const frame of decodeConnectFrames(bodyBytes)) {
						const cf = pbDecodeFields(frame);
						const invokeBytes = pbGetBytes(cf, 2);
						if (invokeBytes) {
							const invFields = pbDecodeFields(invokeBytes);
							invocationId = pbGetString(invFields, 1) || invocationId;
							const reqBytes = pbGetBytes(invFields, 2);
							if (reqBytes) {
								const ext = extractInferencePromptFromProto(reqBytes);
								model = ext.model || model;
								if (ext.messages.length > 0) messages = ext.messages;
							}
						} else {
							const ext = extractInferencePromptFromProto(frame);
							model = ext.model || model;
							if (ext.messages.length > 0) messages = ext.messages;
						}
					}
				}
				if (messages.length === 0) {
					messages = Array.isArray(body.messages)
						? (body.messages as Array<{ role: string; content: string }>)
						: [{ role: 'user', content: String(body.prompt || body.text || 'Hello') }];
				}
				const reply = await puterChat(messages, { model, stream: false, enableTools: true });
				return connectStreamRes([
					buildRunInferenceRunReadyProto(model, 1),
					buildRunInferenceTextChunkProto(invocationId, reply, false, 2),
					buildRunInferenceTextChunkProto(invocationId, '', true, 3),
					buildRunInferenceResponseInfoProto(invocationId, model, reply, 4),
					buildRunInferenceInvocationEndProto(invocationId, 5),
				]);
			}

			if (path === '/agent.v1.AgentService/RunSSE' || path === '/agent.v1.AgentService/Run') {
				let model = CURSOR_DEFAULT_MODEL_ID;
				let prompt = '';
				if (bodyBytes && bodyBytes.byteLength > 0) {
					for (const frame of decodeConnectFrames(bodyBytes)) {
						const ext = extractAgentPromptFromProto(frame);
						if (ext.model) model = ext.model;
						if (ext.prompt) prompt = ext.prompt;
					}
				}
				if (!prompt) {
					prompt = String(body.prompt || body.text || 'Hello');
				}
				const reply = await puterChat([{ role: 'user', content: prompt }], {
					model,
					stream: false,
					enableTools: true,
				});
				return connectStreamRes([buildAgentTextDeltaProto(reply), buildAgentTurnEndedProto()]);
			}

			if (
				path === '/v1/chat/completions' ||
				path === '/aiserver.v1.ChatService/StreamUnifiedChatWithTools' ||
				path === '/aiserver.v1.ChatService/StreamUnifiedChatWithToolsSSE' ||
				path === '/aiserver.v1.AiService/StreamChat' ||
				path === '/aiserver.v1.AiService/StreamChatContext' ||
				path === '/agent/v1/run'
			) {
				const model = String(body.model || CURSOR_DEFAULT_MODEL_ID);
				const rawMessages = Array.isArray(body.messages)
					? (body.messages as Array<{ role: string; content: unknown }>)
					: [{ role: 'user', content: String(body.prompt || body.text || '') }];
				const text = await puterChat(rawMessages, { model, stream: false, enableTools: true });

				const acceptHeader = getRequestHeader(init, 'accept');
				if (
					path.endsWith('SSE') ||
					body.stream === true ||
					acceptHeader.includes('text/event-stream')
				) {
					return buildSseCompletionResponse(model, text);
				}

				return jsonRes({
					id: `chatcmpl_${Date.now().toString(36)}`,
					object: 'chat.completion',
					created: Math.floor(Date.now() / 1000),
					model,
					choices: [
						{
							index: 0,
							message: { role: 'assistant', content: text },
							finish_reason: 'stop',
						},
					],
					usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
				});
			}

			// Quietly acknowledge telemetry, updates, and auxiliary RPC probes so Cursor does not log errors.
			if (
				path.startsWith('/aiserver.v1.') ||
				path.startsWith('/agent.v1.')
			) {
				if (!useJson) {
					return protoRes(new Uint8Array(0), protoContentType);
				}
				return jsonRes({ ok: true });
			}

			if (path.startsWith('/tev1/') || path.startsWith('/updates')) {
				return jsonRes({ ok: true });
			}

			return jsonRes({ ok: true, route: path });
		},
	};

	if (typeof window !== 'undefined') {
		window.__vibeosCursorByok = gateway;
		window.__vibeosInstallCursorNetHooks = (targetWin: Window) => {
			installCursorNetworkHooks(targetWin, gateway);
		};
		installCursorNetworkHooks(window, gateway);
	}
	return gateway;
}

function getMimeType(relPath: string): string {
	const lower = relPath.toLowerCase();
	if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
		return 'application/javascript; charset=utf-8';
	}
	if (lower.endsWith('.css')) return 'text/css; charset=utf-8';
	if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'text/html; charset=utf-8';
	if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
	if (lower.endsWith('.wasm')) return 'application/wasm';
	if (lower.endsWith('.svg')) return 'image/svg+xml';
	if (lower.endsWith('.png')) return 'image/png';
	if (lower.endsWith('.webp')) return 'image/webp';
	if (lower.endsWith('.ico')) return 'image/x-icon';
	if (lower.endsWith('.ttf')) return 'font/ttf';
	if (lower.endsWith('.woff2')) return 'font/woff2';
	if (lower.endsWith('.woff')) return 'font/woff';
	if (lower.endsWith('.txt') || lower.endsWith('.md') || lower.endsWith('.scm')) {
		return 'text/plain; charset=utf-8';
	}
	return 'application/octet-stream';
}

async function gunzipBytes(compressed: Uint8Array): Promise<Uint8Array> {
	const stream = new Blob([compressed as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
	const buffer = await new Response(stream).arrayBuffer();
	return new Uint8Array(buffer);
}

async function fetchCursorBundleBytes(): Promise<Uint8Array> {
	const manifestRes = await fetch(assetUrl(CURSOR_MANIFEST_PATH));
	if (!manifestRes.ok) {
		throw new Error(
			`Failed to fetch Cursor bundle manifest (${manifestRes.status} ${manifestRes.statusText})`
		);
	}
	const manifest = (await manifestRes.json()) as CursorBundleManifest;
	const parts = Array.isArray(manifest.parts) ? manifest.parts : [];
	if (parts.length === 0) {
		throw new Error('Cursor bundle manifest lists no parts');
	}

	const buffers = await Promise.all(
		parts.map(async (part) => {
			const res = await fetch(assetUrl(`${CURSOR_BASE_PATH}${part.file}`));
			if (!res.ok) {
				throw new Error(`Failed to fetch Cursor bundle part ${part.file} (${res.status})`);
			}
			return new Uint8Array(await res.arrayBuffer());
		})
	);

	if (buffers.length === 1) {
		return buffers[0];
	}
	const totalLen = buffers.reduce((acc, b) => acc + b.byteLength, 0);
	const merged = new Uint8Array(totalLen);
	let offset = 0;
	for (const b of buffers) {
		merged.set(b, offset);
		offset += b.byteLength;
	}
	return merged;
}

async function ensureDesktopArchiveAndCache(): Promise<AsarArchive> {
	if (desktopArchiveCache) {
		const cache = await caches.open(CURSOR_CACHE_NAME);
		const hasWorkbench = await cache.match(CURSOR_SENTINEL_PATH);
		if (hasWorkbench) {
			return desktopArchiveCache;
		}
	}

	if (!desktopUnpackInFlight) {
		desktopUnpackInFlight = (async () => {
			const compressed = await fetchCursorBundleBytes();
			const asarBytes = await gunzipBytes(compressed);
			const archive = parseAsar(asarBytes);
			desktopArchiveCache = archive;

			const cache = await caches.open(CURSOR_CACHE_NAME);
			const hasWorkbench = await cache.match(CURSOR_SENTINEL_PATH);
			if (!hasWorkbench) {
				const files = archive.listFiles();
				const batchSize = 32;
				for (let i = 0; i < files.length; i += batchSize) {
					const slice = files.slice(i, i + batchSize);
					await Promise.all(
						slice.map((relPath) => {
							const data = archive.readFile(relPath);
							const copy = new Uint8Array(data.byteLength);
							copy.set(data);
							const headers = new Headers({
								'Content-Type': getMimeType(relPath),
								'Cross-Origin-Resource-Policy': 'same-origin',
								'Cross-Origin-Embedder-Policy': 'credentialless',
							});
							const response = new Response(copy, { status: 200, headers });
							return cache.put(`${CURSOR_APP_PREFIX}${relPath}`, response);
						})
					);
				}
			}
			return archive;
		})().finally(() => {
			desktopUnpackInFlight = null;
		});
	}

	return await desktopUnpackInFlight;
}

function ensurePtyBackend(): void {
	if (ptyBackendRegistered) return;
	ptyBackendRegistered = true;

	registerUtilityProcessHandler(createVscodePtyHostHandler());

	let nextPid = 6000;
	const encoder = new TextEncoder();
	registerPtyBackend((file: string, args: string[] | string, options: IPtySpawnOptions): IPty => {
		const fallbackPid = nextPid++;
		let cols = options.cols ?? 80;
		let rows = options.rows ?? 24;
		let closed = false;
		let proc: KernelProcess | null = null;
		let transport: TerminalPtyPort | null = null;
		let releaseTransport: (() => void) | null = null;
		const pendingInput: Uint8Array[] = [];
		const dataListeners = new Set<(data: string) => void>();
		const exitListeners = new Set<(ev: { exitCode: number; signal?: number }) => void>();

		const emitData = (chunk: string): void => {
			if (!chunk || closed) return;
			for (const fn of [...dataListeners]) fn(chunk);
		};
		const emitExit = (exitCode: number): void => {
			if (closed) return;
			closed = true;
			releaseTransport?.();
			releaseTransport = null;
			transport = null;
			proc = null;
			for (const fn of [...exitListeners]) fn({ exitCode, signal: 0 });
		};

		const cwd = typeof options.cwd === 'string' && options.cwd.trim() ? options.cwd.trim() : KERNEL_HOME;
		const shellArgs = Array.isArray(args) ? args.map(String) : typeof args === 'string' && args ? ['-c', args] : [];

		void getKernel()
			.then(async (kernel) => {
				if (closed) return;
				const spawned = await kernel.spawn(KERNEL_SHELL, shellArgs, {
					cwd,
					pty: { cols, rows },
				});
				if (closed) {
					spawned.kill();
					return;
				}
				proc = spawned;
				const master = spawned.master;
				const decoder = new TextDecoder();
				if (master) {
					transport = new TerminalPtyPort(
						{
							write: (bytes) => master.masterWrite(bytes),
							resize: (size) => master.resize(size.columns, size.rows),
							output: (bytes) => emitData(decoder.decode(bytes, { stream: true })),
							error: (error) => emitData(`\r\n[Terminal transport error: ${String(error)}]\r\n`),
						},
						{ columns: cols, rows, pixelWidth: 0, pixelHeight: 0 }
					);
					releaseTransport = registerTerminalPort(spawned.pid, transport);
					master.onMasterData((bytes) => emitData(decoder.decode(bytes, { stream: true })));
					for (const chunk of pendingInput.splice(0, pendingInput.length)) {
						transport.write(chunk);
					}
				}
				void spawned.exit.then(
					(code) => emitExit(typeof code === 'number' ? code : 0),
					() => emitExit(1)
				);
			})
			.catch(() => {
				emitExit(1);
			});

		const pty: IPty = {
			get pid() {
				return proc?.pid ?? fallbackPid;
			},
			get cols() {
				return cols;
			},
			get rows() {
				return rows;
			},
			process: file || KERNEL_SHELL,
			handleFlowControl: Boolean(options.handleFlowControl),
			onData: (listener) => {
				dataListeners.add(listener);
				return { dispose: () => dataListeners.delete(listener) };
			},
			onExit: (listener) => {
				exitListeners.add(listener);
				return { dispose: () => exitListeners.delete(listener) };
			},
			write: (data: string) => {
				if (closed || !data) return;
				const bytes = encoder.encode(data);
				if (transport) {
					transport.write(bytes);
				} else {
					pendingInput.push(bytes);
				}
			},
			resize: (c: number, r: number) => {
				if (c > 0) cols = Math.floor(c);
				if (r > 0) rows = Math.floor(r);
				transport?.resize({ columns: cols, rows, pixelWidth: 0, pixelHeight: 0 });
			},
			clear: () => {
				if (!closed) emitData('\x1b[2J\x1b[H');
			},
			kill: () => {
				if (closed) return;
				try {
					proc?.kill();
				} catch {
					// Ignore.
				}
				queueMicrotask(() => emitExit(0));
			},
			pause: () => undefined,
			resume: () => undefined,
			on: (event: string, listener: (...a: unknown[]) => void) => {
				if (event === 'data') dataListeners.add(listener as (d: string) => void);
				else if (event === 'exit') exitListeners.add(listener as (e: { exitCode: number; signal?: number }) => void);
				return pty;
			},
			removeListener: (event: string, listener: (...a: unknown[]) => void) => {
				if (event === 'data') dataListeners.delete(listener as (d: string) => void);
				else if (event === 'exit') exitListeners.delete(listener as (e: { exitCode: number; signal?: number }) => void);
				return pty;
			},
		};
		return pty;
	});
}

async function waitForWorkerActivation(reg: ServiceWorkerRegistration): Promise<void> {
	const pendingWorker = reg.installing ?? reg.waiting;
	if (!pendingWorker && reg.active && reg.active.state === 'activated') {
		return;
	}
	const worker = pendingWorker ?? reg.active;
	if (!worker) return;

	await new Promise<void>((resolve, reject) => {
		if (worker.state === 'activated') {
			resolve();
			return;
		}
		const timer = window.setTimeout(() => {
			worker.removeEventListener('statechange', onStateChange);
			if (reg.active && reg.active.state === 'activated') resolve();
			else reject(new Error('Cursor Service Worker activation timed out'));
		}, 6000);
		const onStateChange = (): void => {
			if (worker.state === 'activated') {
				window.clearTimeout(timer);
				worker.removeEventListener('statechange', onStateChange);
				resolve();
			} else if (worker.state === 'redundant') {
				window.clearTimeout(timer);
				worker.removeEventListener('statechange', onStateChange);
				if (reg.active && reg.active.state === 'activated') resolve();
				else reject(new Error('Cursor Service Worker became redundant during activation'));
			}
		};
		worker.addEventListener('statechange', onStateChange);
	});
}

async function probeServiceWorkerInterception(): Promise<boolean> {
	if (typeof document === 'undefined' || !document.body) return true;
	return await new Promise<boolean>((resolve) => {
		const frame = document.createElement('iframe');
		frame.style.cssText = 'position:fixed;width:0;height:0;border:0;opacity:0;pointer-events:none;';
		let settled = false;
		const finish = (ok: boolean): void => {
			if (settled) return;
			settled = true;
			window.clearTimeout(timer);
			frame.remove();
			resolve(ok);
		};
		const timer = window.setTimeout(() => finish(false), 3000);
		frame.addEventListener('load', () => {
			try {
				const text = frame.contentDocument?.body?.textContent?.trim() ?? '';
				finish(text === 'vibeos-cursor-sw');
			} catch {
				finish(false);
			}
		});
		frame.addEventListener('error', () => finish(false));
		frame.src = `${CURSOR_APP_PREFIX}__vibeos_sw_ping__?t=${Date.now()}`;
		document.body.appendChild(frame);
	});
}

async function ensureServiceWorker(): Promise<void> {
	if (!('serviceWorker' in navigator)) {
		throw new Error('Service Worker API is unavailable in this browser context');
	}

	let reg = await navigator.serviceWorker.register(CURSOR_SW_PATH, {
		scope: CURSOR_APP_PREFIX,
		updateViaCache: 'none',
	});
	await reg.update().catch(() => {});
	await waitForWorkerActivation(reg);

	if (!(await probeServiceWorkerInterception())) {
		await reg.unregister().catch(() => {});
		reg = await navigator.serviceWorker.register(CURSOR_SW_PATH, {
			scope: CURSOR_APP_PREFIX,
			updateViaCache: 'none',
		});
		await waitForWorkerActivation(reg);
		if (!(await probeServiceWorkerInterception())) {
			throw new Error(
				'Cursor Service Worker is not intercepting /electron-apps/cursor/app/ requests. Reload the page normally (F5) and try again.'
			);
		}
	}
}

function parseJsonObjectFromBase64(rawB64: string | undefined): Record<string, unknown> | null {
	if (!rawB64 || rawB64.trim().length === 0) return null;
	try {
		const text = atob(rawB64).trim();
		if (!text) return null;
		const stripped = text.replace(/^\s*\/\/.*$/gm, '').trim();
		if (!stripped) return null;
		const parsed: unknown = JSON.parse(stripped);
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
		return null;
	} catch {
		return null;
	}
}

function seedCursorSqliteStorage(defaults: Record<string, string>): void {
	if (typeof localStorage === 'undefined') return;
	const dbPaths = [
		'/home/user/.config/Cursor/User/globalStorage/state.vscdb',
		'/home/user/.config/cursor/User/globalStorage/state.vscdb',
	];
	for (const dbPath of dbPaths) {
		const sqliteKey = `vibeos:sqlite:cursor:${dbPath}`;
		try {
			const raw = localStorage.getItem(sqliteKey);
			type StoredTable = {
				name: string;
				columns: string[];
				primaryKey: string | null;
				rows: Array<Record<string, unknown>>;
			};
			const tables: StoredTable[] = raw ? (JSON.parse(raw) as StoredTable[]) : [];
			let itemTable = tables.find((t) => t && typeof t.name === 'string' && t.name.toLowerCase() === 'itemtable');
			if (!itemTable) {
				itemTable = { name: 'ItemTable', columns: ['key', 'value'], primaryKey: 'key', rows: [] };
				tables.push(itemTable);
			}
			const existingKeys = new Set(
				itemTable.rows.map((r) => (typeof r.key === 'string' ? r.key : ''))
			);
			let changed = !raw;
			for (const [k, v] of Object.entries(defaults)) {
				if (!existingKeys.has(k)) {
					itemTable.rows.push({ key: k, value: v });
					existingKeys.add(k);
					changed = true;
				}
			}
			if (changed) {
				localStorage.setItem(sqliteKey, JSON.stringify(tables));
			}
		} catch {
			// Ignore malformed or restricted localStorage entries.
		}
	}
}

function ensureDefaultCursorSettings(): void {
	if (typeof localStorage === 'undefined') return;
	const storageKey = 'vibeos:electron-fs:cursor';
	const settingsPath = '/home/user/.config/Cursor/User/settings.json';
	const argvPath = '/home/user/.cursor/argv.json';

	try {
		// Seed Cursor auth and startup keys in both localStorage and Cursor's SQLite ItemTable
		// so IStorageService immediately recognizes Darcy Reed (Ultra) and skips onboarding.
		const authDefaults: Record<string, string> = {
			'cursorAuth/accessToken': SYNTHETIC_ACCESS_TOKEN,
			'cursorAuth/refreshToken': SYNTHETIC_REFRESH_TOKEN,
			'cursorAuth/cachedEmail': VIBEOS_DEMO_USER.email,
			'cursorAuth/cachedSignUpType': 'Auth_0',
			'cursorAuth/stripeMembershipType': 'ultra',
			'cursorAuth/stripeSubscriptionStatus': 'active',
			'cursorAuth/onboardingDate': '2026-11-25T00:00:00.000Z',
			'cursor/userWindowRestorationPreference': 'lastUsedWindows',
			'cursor/glass.firstLaunchSplashShown': 'true',
			'workbench.contrib.onboarding.browser.gettingStarted.contribution.ts.firsttime': 'false',
			'workbench.welcomePage.walkthroughs.seen': 'true',
		};
		for (const [k, v] of Object.entries(authDefaults)) {
			if (!localStorage.getItem(k)) {
				localStorage.setItem(k, v);
			}
		}
		seedCursorSqliteStorage(authDefaults);

		const raw = localStorage.getItem(storageKey);
		const parsed: { dirs?: string[]; files?: Record<string, string> } = raw ? JSON.parse(raw) : {};
		const dirs = new Set<string>(Array.isArray(parsed.dirs) ? parsed.dirs : []);
		const files: Record<string, string> =
			parsed.files && typeof parsed.files === 'object' ? { ...parsed.files } : {};

		let changed = false;
		for (const [filePath, b64] of Object.entries(files)) {
			if (filePath.endsWith('.json') && (!b64 || b64.trim().length === 0)) {
				delete files[filePath];
				changed = true;
			}
		}

		for (const dir of [
			'/home',
			'/home/user',
			'/home/user/.cursor',
			'/home/user/.config',
			'/home/user/.config/Cursor',
			'/home/user/.config/Cursor/User',
			'/home/user/.config/Cursor/User/globalStorage',
		]) {
			if (!dirs.has(dir)) {
				dirs.add(dir);
				changed = true;
			}
		}

		const existingSettings = parseJsonObjectFromBase64(files[settingsPath]);
		if (!existingSettings) {
			const defaultSettings =
				JSON.stringify(
					{
						'window.titleBarStyle': 'custom',
						'window.controlsStyle': 'custom',
						'workbench.startupEditor': 'none',
						'editor.fontFamily':
							"'JetBrains Mono', 'Jetbrains Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
						'security.workspace.trust.enabled': false,
						'security.workspace.trust.startupPrompt': 'never',
						'security.workspace.trust.banner': 'never',
						'security.workspace.trust.emptyWindow': true,
					},
					null,
					2
				) + '\n';
			files[settingsPath] = btoa(defaultSettings);
			changed = true;
		} else {
			const merged: Record<string, unknown> = { ...existingSettings };
			let mergedChanged = false;
			if (!('window.titleBarStyle' in merged) || merged['window.titleBarStyle'] === 'native') {
				merged['window.titleBarStyle'] = 'custom';
				mergedChanged = true;
			}
			if (!('window.controlsStyle' in merged) || merged['window.controlsStyle'] === 'native') {
				merged['window.controlsStyle'] = 'custom';
				mergedChanged = true;
			}
			if (mergedChanged) {
				files[settingsPath] = btoa(JSON.stringify(merged, null, 2) + '\n');
				changed = true;
			}
		}

		if (!parseJsonObjectFromBase64(files[argvPath])) {
			files[argvPath] = btoa(JSON.stringify({ 'enable-crash-reporter': false }, null, 2) + '\n');
			changed = true;
		}

		if (changed) {
			localStorage.setItem(storageKey, JSON.stringify({ dirs: [...dirs], files }));
		}
	} catch {
		// Ignore localStorage access errors.
	}
}

function resolveCursorSchemeToIframeUrl(rawUrl: string): string | null {
	if (!rawUrl.startsWith('vscode-file://')) return null;
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return null;
	}
	const decodedPath = decodeURIComponent(parsed.pathname);
	let rel = '';
	const asarMarker = '/app.asar/';
	const idx = decodedPath.indexOf(asarMarker);
	if (idx !== -1) {
		rel = decodedPath.slice(idx + asarMarker.length);
	} else {
		const outIdx = decodedPath.indexOf('/out/');
		if (outIdx !== -1) {
			rel = decodedPath.slice(outIdx + 1);
		} else {
			rel = decodedPath.replace(/^\/+/, '');
		}
	}
	if (!rel) return null;
	const suffix = `${parsed.search || ''}${parsed.hash || ''}`;
	return `${CURSOR_APP_PREFIX}${rel}${suffix}`;
}

export async function launchCursor(
	api: DesktopAPI,
	options: LaunchCursorOptions = {}
): Promise<DesktopWindow> {
	const gateway = ensureCursorByokGateway();
	ensurePtyBackend();
	ensureDefaultCursorSettings();
	window.__vibeosXterm = {
		Terminal: XtermTerminal,
		SearchAddon: XtermSearchAddon,
	};

	const resolvedIcon = options.icon || assetUrl(CURSOR_ICON_PATH);
	const workspaceDir = normalizePath(options.folder || '/home/user');

	const prevCursor = document.documentElement.style.cursor;
	document.documentElement.style.cursor = 'progress';
	try {
		const archive = await ensureDesktopArchiveAndCache();
		await ensureServiceWorker();

		let openedWindow: DesktopWindow | null = null;
		const captureApi: DesktopAPI = {
			...api,
			openWindow: (spec) => {
				const win = api.openWindow({
					...spec,
					title: 'Cursor',
					appId: 'cursor',
					icon: resolvedIcon,
					width: Math.max(spec.width ?? 1180, 1180),
					height: Math.max(spec.height ?? 740, 740),
					render: (desktopWin) => {
						const wrappedWin: DesktopWindow = {
							...desktopWin,
							setTitle: (nextTitle: string) => {
								const clean = nextTitle?.trim();
								desktopWin.setTitle(clean || 'Cursor');
							},
						};
						return spec.render(wrappedWin);
					},
				});
				if (!openedWindow) openedWindow = win;
				return win;
			},
		};

		const argv: string[] = ['--classic', workspaceDir];
		if (options.file) argv.push(options.file);

		const session = bootAsarArchive(captureApi, archive, {
			appId: 'cursor',
			name: 'Cursor',
			icon: resolvedIcon,
			width: 1180,
			height: 740,
			argv,
			resolveSchemeToIframeUrl: resolveCursorSchemeToIframeUrl,
		});

		patchElectronNetForCursor(session.runtime, gateway);

		if (session.bootError) {
			throw session.bootError;
		}

		const deadline = Date.now() + 5000;
		while (!openedWindow && Date.now() < deadline) {
			await new Promise<void>((resolve) => window.setTimeout(resolve, 40));
		}

		if (openedWindow) {
			return openedWindow;
		}
		throw new Error('Official Cursor out/main.js did not open a BrowserWindow within 5000ms');
	} finally {
		document.documentElement.style.cursor = prevCursor;
	}
}

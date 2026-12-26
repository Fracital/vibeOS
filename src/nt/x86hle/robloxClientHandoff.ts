// Real Roblox Studio -> Roblox WebClient.wasm client handoff.
//
// Decompiled RobloxStudioBeta.exe (0.578.0.5780566, PE32 i386, ImageBase 0x00400000):
// - StartServerAndPlayerVerb@Studio@RBX::doIt (0xc796b0) and
//   StartPlayerVerb@Studio@RBX::doIt (0xc792e0) invoke
//   ChildProcessHandler::launchChildStudio (0x2e72ca0), which spawns
//   RobloxStudioBeta.exe via QProcess::start (0x2e74380) or direct
//   CreateProcessW (0x2b3fad0) with:
//     -parentPid <pid> -parentSessionGuid <guid> -instanceId <id>
//     -baseUrl <url> -channel <ch> -task StartServer|StartPlayer
//     -localPlaceFile <path.rbxl|.rbxlx> -port <port>
// - Studio never spawns RobloxPlayerBeta.exe (0 string references in binary).
// - On https://roblox.int.eli.gift, holyWisp's rcc_rooms C11 server accepts the real
//   place bytes at POST /rcc/places/<name>, creates a live room at
//   POST /rcc/rooms, mints a join ticket at POST /rcc/rooms/<id>/join, and
//   boots the real WebClient.wasm (0.745.0.7451145) at /play-frame connected
//   over wss://<host>/wt-relay?room=<id>&ticket=<ticket>.

import type { RobloxStudioTestModeLaunchEvent } from './robloxAuthPipe';

export const ROBLOX_BINARY_PLACE_MAGIC = new Uint8Array([0x3c, 0x72, 0x6f, 0x62, 0x6c, 0x6f, 0x78, 0x21]); // "<roblox!"

export type RobloxPlaceKind = 'rbxl' | 'rbxlx';

export interface NtVfsReaderLike {
	objectManager: {
		windowsToPosix(winPath: string): string;
	};
	fs: {
		readFileBytes(posixPath: string): Promise<Uint8Array>;
	};
}

export interface RobloxRccUploadResult {
	name: string;
	file: string;
	size: number;
	classes: number;
	instances: number;
}

export interface RobloxRccRoomResult {
	id: string;
	place: string;
	title: string;
	state: string;
	players: number;
	maxPlayers: number;
	join: string;
	ws: string;
}

export interface RobloxRccJoinResult {
	roomId: string;
	placeId: string;
	joinUrl: string;
	ws: string;
	ticket: string;
	isGuest: boolean;
	username: string;
	players: number;
	maxPlayers: number;
	instanceCount: number;
	servicePropCount: number;
	replayEvents: number;
}

export interface RobloxPlayFrameParams {
	baseUrl: string;
	roomId: string;
	ticket: string;
	placeId?: string | number;
	title?: string;
	creator?: string;
	wsRelayUrl?: string;
	wtRelayUrl?: string;
}

export interface RobloxClientHandoffOptions {
	ntKernel?: NtVfsReaderLike | null;
	placeBytes?: Uint8Array | null;
	placeName?: string;
	fetchImpl?: typeof fetch;
	baseUrlOverride?: string;
	maxPlayers?: number;
	fallbackPlace?: string;
}

export interface RobloxClientHandoffResult {
	ok: boolean;
	stage: 'read_place' | 'upload_place' | 'create_room' | 'join_room' | 'ready';
	baseUrl: string;
	placeKind?: RobloxPlaceKind;
	placeBytesLength?: number;
	uploadedPlace?: RobloxRccUploadResult;
	room?: RobloxRccRoomResult;
	join?: RobloxRccJoinResult;
	playFrameUrl?: string;
	usedFallbackPlace?: boolean;
	httpStatus?: number;
	errorCode?: string;
	error?: string;
	stop: () => Promise<void>;
}

export function detectRobloxPlaceKind(bytes: Uint8Array): RobloxPlaceKind | null {
	if (!bytes || bytes.byteLength < 8) return null;
	let isBinary = true;
	for (let i = 0; i < ROBLOX_BINARY_PLACE_MAGIC.byteLength; i++) {
		if (bytes[i] !== ROBLOX_BINARY_PLACE_MAGIC[i]) {
			isBinary = false;
			break;
		}
	}
	if (isBinary) return 'rbxl';

	// Strip optional UTF-8 BOM and leading whitespace for XML .rbxlx / legacy XML .rbxl.
	let offset = 0;
	if (bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
		offset = 3;
	}
	while (offset < bytes.byteLength && offset < 64) {
		const b = bytes[offset];
		if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) {
			offset++;
		} else {
			break;
		}
	}
	const head = new TextDecoder().decode(bytes.subarray(offset, Math.min(bytes.byteLength, offset + 256)));
	if (/^(?:<\?xml[\s\S]*?\?>\s*)?<roblox\b/i.test(head)) {
		return 'rbxlx';
	}
	return null;
}

export function sanitizeRccPlaceToken(raw: string, ext: RobloxPlaceKind): string {
	const base = raw
		.replace(/^.*[\\/]/, '')
		.replace(/\.(?:rbxlx|rbxl|rbxmx|rbxm)$/i, '')
		.replace(/[^A-Za-z0-9_.-]+/g, '_')
		.replace(/^[^A-Za-z0-9]+/, '')
		.slice(0, 80);
	const stem = base.length > 0 ? base : 'studio_place';
	return `${stem}.${ext}`;
}

export const DEFAULT_NUMERIC_PLACE_ID = 1818;

export function resolveNumericPlaceId(raw?: string | number | null): string {
	if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
		return String(Math.floor(raw));
	}
	if (typeof raw === 'string') {
		const trimmed = raw.trim();
		if (/^\d+$/.test(trimmed) && Number(trimmed) > 0) {
			return trimmed;
		}
	}
	return String(DEFAULT_NUMERIC_PLACE_ID);
}

export function buildRobloxPlayFrameUrl(params: RobloxPlayFrameParams): string {
	const base = params.baseUrl.replace(/\/+$/, '');
	const origin = new URL(base);
	const url = new URL('/play-frame', origin);
	url.searchParams.set('roomId', params.roomId);
	url.searchParams.set('ticket', params.ticket);
	// WebClient.wasm requires a positive numeric startup placeId (non-numeric strings
	// trigger "[LIFECYCLE] no startup place id; exiting"); roomId + ticket bind the
	// actual uploaded Studio place on rcc_rooms.
	url.searchParams.set('placeId', resolveNumericPlaceId(params.placeId));
	if (params.title) {
		url.searchParams.set('title', params.title);
	}
	if (params.creator) {
		url.searchParams.set('creator', params.creator);
	}
	const wsProto = origin.protocol === 'https:' ? 'wss:' : 'ws:';
	const wsRelayUrl =
		params.wsRelayUrl ??
		`${wsProto}//${origin.host}/rcc/rooms/${encodeURIComponent(params.roomId)}/ws?ticket=${encodeURIComponent(params.ticket)}`;
	const wtRelayUrl =
		params.wtRelayUrl ??
		`${wsProto}//${origin.host}/wt-relay?room=${encodeURIComponent(params.roomId)}&ticket=${encodeURIComponent(params.ticket)}`;
	url.searchParams.set('wsRelayUrl', wsRelayUrl);
	url.searchParams.set('wtRelayUrl', wtRelayUrl);
	return url.toString();
}

async function readJsonSafe(resp: Response): Promise<Record<string, unknown> | null> {
	try {
		const text = await resp.text();
		if (!text) return null;
		const parsed = JSON.parse(text);
		return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

export async function handoffStudioPlaceToWebClient(
	event: RobloxStudioTestModeLaunchEvent,
	options: RobloxClientHandoffOptions = {},
): Promise<RobloxClientHandoffResult> {
	const baseUrl = (options.baseUrlOverride ?? event.baseUrl ?? 'https://roblox.int.eli.gift').replace(/\/+$/, '');
	const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
	const noopStop = async (): Promise<void> => {};

	let placeBytes: Uint8Array | null = options.placeBytes ?? null;
	if (!placeBytes && event.localPlaceFile && options.ntKernel) {
		try {
			const posixPath = options.ntKernel.objectManager.windowsToPosix(event.localPlaceFile);
			placeBytes = await options.ntKernel.fs.readFileBytes(posixPath);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			if (!options.fallbackPlace) {
				return {
					ok: false,
					stage: 'read_place',
					baseUrl,
					error: `Failed to read guest place ${event.localPlaceFile}: ${msg}`,
					stop: noopStop,
				};
			}
		}
	}

	let placeKind: RobloxPlaceKind | undefined;
	let uploadedPlace: RobloxRccUploadResult | undefined;
	let targetPlaceName: string | null = null;
	let usedFallbackPlace = false;

	if (placeBytes) {
		const detected = detectRobloxPlaceKind(placeBytes);
		if (!detected) {
			return {
				ok: false,
				stage: 'read_place',
				baseUrl,
				placeBytesLength: placeBytes.byteLength,
				error: `Invalid place payload (${placeBytes.byteLength} bytes): expected binary <roblox! or XML <roblox`,
				stop: noopStop,
			};
		}
		placeKind = detected;
		const rawName = options.placeName ?? `studio_${event.instanceId || 'test'}`;
		const fileName = sanitizeRccPlaceToken(rawName, detected);
		const uploadResp = await fetchImpl(`${baseUrl}/rcc/places/${encodeURIComponent(fileName)}`, {
			method: 'POST',
			headers: {
				'content-type': 'application/octet-stream',
				'x-place-name': fileName,
			},
			body: placeBytes as BodyInit,
		});
		const uploadBody = await readJsonSafe(uploadResp);
		if (uploadResp.ok && uploadBody && typeof uploadBody.name === 'string') {
			uploadedPlace = {
				name: uploadBody.name,
				file: String(uploadBody.file ?? fileName),
				size: Number(uploadBody.size ?? placeBytes.byteLength),
				classes: Number(uploadBody.classes ?? 0),
				instances: Number(uploadBody.instances ?? 0),
			};
			targetPlaceName = uploadedPlace.name;
		} else {
			const errCode = typeof uploadBody?.code === 'string' ? uploadBody.code : undefined;
			const errMsg =
				typeof uploadBody?.message === 'string'
					? uploadBody.message
					: typeof uploadBody?.error === 'string'
						? uploadBody.error
						: `HTTP ${uploadResp.status}`;
			if (options.fallbackPlace) {
				targetPlaceName = options.fallbackPlace;
				usedFallbackPlace = true;
			} else {
				return {
					ok: false,
					stage: 'upload_place',
					baseUrl,
					placeKind,
					placeBytesLength: placeBytes.byteLength,
					httpStatus: uploadResp.status,
					errorCode: errCode,
					error: `POST /rcc/places/${fileName} failed (${uploadResp.status}): ${errMsg}`,
					stop: noopStop,
				};
			}
		}
	} else if (options.fallbackPlace) {
		targetPlaceName = options.fallbackPlace;
		usedFallbackPlace = true;
	} else {
		return {
			ok: false,
			stage: 'read_place',
			baseUrl,
			error: 'No localPlaceFile or placeBytes provided by Studio test-mode launch',
			stop: noopStop,
		};
	}

	const title = event.task
		? `Studio ${event.task} (${targetPlaceName})`
		: `Studio Test (${targetPlaceName})`;
	const roomResp = await fetchImpl(`${baseUrl}/rcc/rooms`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			place: targetPlaceName,
			title,
			maxPlayers: options.maxPlayers ?? 12,
		}),
	});
	const roomBody = await readJsonSafe(roomResp);
	if (!roomResp.ok || !roomBody || typeof roomBody.id !== 'string') {
		const errMsg = typeof roomBody?.error === 'string' ? roomBody.error : `HTTP ${roomResp.status}`;
		return {
			ok: false,
			stage: 'create_room',
			baseUrl,
			placeKind,
			placeBytesLength: placeBytes?.byteLength,
			uploadedPlace,
			usedFallbackPlace,
			httpStatus: roomResp.status,
			error: `POST /rcc/rooms failed (${roomResp.status}): ${errMsg}`,
			stop: noopStop,
		};
	}

	const room: RobloxRccRoomResult = {
		id: roomBody.id,
		place: String(roomBody.place ?? targetPlaceName),
		title: String(roomBody.title ?? title),
		state: String(roomBody.state ?? 'open'),
		players: Number(roomBody.players ?? 0),
		maxPlayers: Number(roomBody.maxPlayers ?? (options.maxPlayers ?? 12)),
		join: String(roomBody.join ?? `/rcc/rooms/${roomBody.id}/join`),
		ws: String(roomBody.ws ?? `/rcc/rooms/${roomBody.id}/ws`),
	};

	const stop = async (): Promise<void> => {
		try {
			await fetchImpl(`${baseUrl}/rcc/rooms/${encodeURIComponent(room.id)}`, {
				method: 'DELETE',
			});
		} catch {
			// Best-effort room teardown.
		}
	};

	const joinResp = await fetchImpl(`${baseUrl}/rcc/rooms/${encodeURIComponent(room.id)}/join`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: '{}',
	});
	const joinBody = await readJsonSafe(joinResp);
	if (!joinResp.ok || !joinBody || typeof joinBody.ticket !== 'string') {
		const errMsg = typeof joinBody?.error === 'string' ? joinBody.error : `HTTP ${joinResp.status}`;
		await stop();
		return {
			ok: false,
			stage: 'join_room',
			baseUrl,
			placeKind,
			placeBytesLength: placeBytes?.byteLength,
			uploadedPlace,
			room,
			usedFallbackPlace,
			httpStatus: joinResp.status,
			error: `POST /rcc/rooms/${room.id}/join failed (${joinResp.status}): ${errMsg}`,
			stop: noopStop,
		};
	}

	const join: RobloxRccJoinResult = {
		roomId: String(joinBody.roomId ?? room.id),
		placeId: String(joinBody.placeId ?? room.place),
		joinUrl: String(joinBody.joinUrl ?? ''),
		ws: String(joinBody.ws ?? joinBody.joinUrl ?? ''),
		ticket: joinBody.ticket,
		isGuest: Boolean(joinBody.isGuest),
		username: String(joinBody.username ?? 'Guest'),
		players: Number(joinBody.players ?? 0),
		maxPlayers: Number(joinBody.maxPlayers ?? room.maxPlayers),
		instanceCount: Number(joinBody.instanceCount ?? 0),
		servicePropCount: Number(joinBody.servicePropCount ?? 0),
		replayEvents: Number(joinBody.replayEvents ?? 0),
	};

	const playFrameUrl = buildRobloxPlayFrameUrl({
		baseUrl,
		roomId: join.roomId,
		ticket: join.ticket,
		placeId: join.placeId,
		title: room.title,
		creator: 'Roblox Studio',
	});

	return {
		ok: true,
		stage: 'ready',
		baseUrl,
		placeKind,
		placeBytesLength: placeBytes?.byteLength,
		uploadedPlace,
		room,
		join,
		playFrameUrl,
		usedFallbackPlace,
		stop,
	};
}

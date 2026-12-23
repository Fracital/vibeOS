// Edit-Mode Viewport Bridge (Seam 3 + Seam 5) between RobloxStudioBeta.exe
// (schema 1.2.0, NoGraphics) and the local-rcc-ext + WebClient.wasm viewport.
//
// Wire contract matches /home/dev/src/vibeos-fanout/local-rcc-ext/src/session.c:
// - POST /delta accepts JSON with op: "create" (single or "instances" batch),
//   "set" (id, prop, value, optional class), "reparent" (id, parent),
//   "delete" (id or ref), "camera" (cframe, optional fov), and "snapshot" (rbxl_path).
//   Note: create payloads use "class" (not "className").
// - "event" is typed here for Seam 3 completeness; session.c currently emits
//   events internally for "camera" via rcc_delta_encode_event.
// - POST /snapshot in local-rcc-ext/src/main.c currently delegates to
//   rcc_server_apply_delta_json (expecting {"op":"snapshot","rbxl_path":"..."}).
//   sendSnapshot(rbxlBytes) posts raw application/octet-stream bytes for binary
//   snapshot endpoints, while sendSnapshotPath(rbxlPath) matches session.c verbatim.

export const STUDIO_VIEWPORT_SCHEMA_VERSION = '1.2.0';
export const STUDIO_GRAPHICS_MODE_NO_GRAPHICS = 9;
export const DEFAULT_LOCAL_RCC_BASE_URL = 'http://127.0.0.1:53640';
export const DEFAULT_CAMERA_FOV = 70;

export const STUDIO_VIEWPORT_VAS = {
	SERVER_REPLICATOR: 0x47b66dc,
	JOIN_DATA_ITEM_V2: 0x47b9e8c,
	CHANGE_PROPERTY_ITEM: 0x47b91b4,
	EVENT_INVOCATION_ITEM: 0x47b952c,
	INSTANCE_REMOVAL_ITEM: 0x47beacc,
	SCENE_UPDATER: 0x10edb50,
	SCENE_UPDATER_UPDATE_CFRAME: 0x10f4a50,
	SERIALIZER_BINARY_WRITER: 0x1582220,
	SERIALIZER_OSTREAM_WRITER: 0x1583350,
	QOGRE_WIDGET_CTOR: 0xbf1c30,
	QOGRE_WIDGET_VTABLE: 0x3f36a74,
	GRAPHICS_MODE_GLOBAL: 0x5cb8b04,
} as const;

export type RobloxDeltaPropValue =
	| string
	| boolean
	| number
	| readonly [number, number, number]
	| readonly number[];

export type RobloxDeltaProps = Record<string, RobloxDeltaPropValue>;

export interface RobloxCreateInstanceSpec {
	id?: number;
	class: string;
	parent?: number | string;
	props?: RobloxDeltaProps;
}

export interface RobloxCreateSingleDelta extends RobloxCreateInstanceSpec {
	op: 'create';
}

export interface RobloxCreateBatchDelta {
	op: 'create';
	instances: readonly RobloxCreateInstanceSpec[];
}

export type RobloxCreateDelta = RobloxCreateSingleDelta | RobloxCreateBatchDelta;

export interface RobloxSetDelta {
	op: 'set';
	id: number;
	prop: string;
	value: RobloxDeltaPropValue;
	class?: string;
}

export interface RobloxReparentDelta {
	op: 'reparent';
	id: number;
	parent: number | string;
}

export interface RobloxDeleteDelta {
	op: 'delete';
	id: number;
	ref?: number;
}

export interface RobloxEventDelta {
	op: 'event';
	id: number;
	name: string;
	class?: string;
	args?: readonly unknown[];
}

export interface RobloxCameraDelta {
	op: 'camera';
	cframe: readonly number[];
	fov?: number;
}

export interface RobloxSnapshotPathDelta {
	op: 'snapshot';
	rbxl_path: string;
}

export type RobloxDeltaEvent =
	| RobloxCreateDelta
	| RobloxSetDelta
	| RobloxReparentDelta
	| RobloxDeleteDelta
	| RobloxEventDelta
	| RobloxCameraDelta;

export interface RobloxBridgeResponse {
	ok: boolean;
	id?: number;
	created?: number;
	bytes?: number;
	cam_event_id?: number;
	error?: string;
	[key: string]: unknown;
}

export interface QOgreWidgetRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface OverlayCanvasRect {
	cssLeft: number;
	cssTop: number;
	cssWidth: number;
	cssHeight: number;
	pixelWidth: number;
	pixelHeight: number;
	devicePixelRatio: number;
	visible: boolean;
}

export type FetchLike = (
	input: string | URL | Request,
	init?: RequestInit,
) => Promise<Response>;

export interface RobloxViewportBridgeOptions {
	baseUrl?: string;
	fetchImpl?: FetchLike;
	scheduleFlush?: (cb: () => void) => void;
	maxBatchSize?: number;
	onError?: (err: Error, delta?: RobloxDeltaEvent) => void;
}

const IDENTITY_ROTATION = [1, 0, 0, 0, 1, 0, 0, 0, 1] as const;

export function normalizeCameraCFrame(cframe: readonly number[]): number[] {
	if (!Array.isArray(cframe) || cframe.length < 3) {
		throw new RangeError(`camera cframe must have at least 3 numbers, got ${cframe?.length ?? 0}`);
	}
	const out = new Array<number>(12);
	const copyCount = cframe.length >= 12 ? 12 : 3;
	for (let i = 0; i < 12; i++) {
		const v = i < copyCount ? cframe[i] : IDENTITY_ROTATION[i - 3];
		if (typeof v !== 'number' || !Number.isFinite(v)) {
			throw new RangeError(`camera cframe[${i}] must be a finite number`);
		}
		out[i] = v;
	}
	return out;
}

export function computeOverlayRect(
	qogreRect: QOgreWidgetRect,
	devicePixelRatio = 1,
): OverlayCanvasRect {
	const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
	const cssLeft = Number.isFinite(qogreRect.x) ? qogreRect.x : 0;
	const cssTop = Number.isFinite(qogreRect.y) ? qogreRect.y : 0;
	const cssWidth = Number.isFinite(qogreRect.width) ? Math.max(0, qogreRect.width) : 0;
	const cssHeight = Number.isFinite(qogreRect.height) ? Math.max(0, qogreRect.height) : 0;
	const pixelWidth = Math.round(cssWidth * dpr);
	const pixelHeight = Math.round(cssHeight * dpr);
	return {
		cssLeft,
		cssTop,
		cssWidth,
		cssHeight,
		pixelWidth,
		pixelHeight,
		devicePixelRatio: dpr,
		visible: cssWidth > 0 && cssHeight > 0,
	};
}

function defaultScheduleFlush(cb: () => void): void {
	if (typeof queueMicrotask === 'function') {
		queueMicrotask(cb);
	} else {
		Promise.resolve().then(cb);
	}
}

function isSingleCreate(delta: RobloxDeltaEvent): delta is RobloxCreateSingleDelta {
	return delta.op === 'create' && !('instances' in delta);
}

function stripCreateOp(delta: RobloxCreateSingleDelta): RobloxCreateInstanceSpec {
	const spec: RobloxCreateInstanceSpec = { class: delta.class };
	if (delta.id !== undefined) spec.id = delta.id;
	if (delta.parent !== undefined) spec.parent = delta.parent;
	if (delta.props !== undefined) spec.props = delta.props;
	return spec;
}

// Collapse consecutive single create ops into one local-rcc-ext batch create payload.
function coalesceDeltas(deltas: readonly RobloxDeltaEvent[]): RobloxDeltaEvent[] {
	const out: RobloxDeltaEvent[] = [];
	for (let i = 0; i < deltas.length; i++) {
		const cur = deltas[i];
		if (!isSingleCreate(cur)) {
			out.push(cur);
			continue;
		}
		let end = i + 1;
		while (end < deltas.length && isSingleCreate(deltas[end])) {
			end++;
		}
		if (end - i >= 2) {
			const instances: RobloxCreateInstanceSpec[] = [];
			for (let j = i; j < end; j++) {
				instances.push(stripCreateOp(deltas[j] as RobloxCreateSingleDelta));
			}
			out.push({ op: 'create', instances });
			i = end - 1;
		} else {
			out.push(cur);
		}
	}
	return out;
}

function normalizeBaseUrl(raw: string): string {
	return raw.replace(/\/+$/, '');
}

async function parseBridgeResponse(resp: Response, path: string): Promise<RobloxBridgeResponse> {
	const text = await resp.text();
	let parsed: unknown = null;
	if (text.length > 0) {
		try {
			parsed = JSON.parse(text);
		} catch {
			parsed = null;
		}
	}
	if (!resp.ok) {
		const detail =
			parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error: unknown }).error === 'string'
				? (parsed as { error: string }).error
				: text || resp.statusText;
		throw new Error(`local-rcc ${path} failed (${resp.status}): ${detail}`);
	}
	if (parsed && typeof parsed === 'object') {
		return parsed as RobloxBridgeResponse;
	}
	return { ok: true };
}

export class RobloxViewportBridge {
	readonly baseUrl: string;
	private readonly fetchImpl: FetchLike;
	private readonly scheduleFlushFn: (cb: () => void) => void;
	private readonly maxBatchSize: number;
	private readonly onError?: (err: Error, delta?: RobloxDeltaEvent) => void;

	private queue: RobloxDeltaEvent[] = [];
	private flushScheduled = false;
	private inFlight: Promise<unknown> = Promise.resolve();
	private isDisposed = false;

	constructor(options: RobloxViewportBridgeOptions = {}) {
		this.baseUrl = normalizeBaseUrl(options.baseUrl ?? DEFAULT_LOCAL_RCC_BASE_URL);
		this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
		this.scheduleFlushFn = options.scheduleFlush ?? defaultScheduleFlush;
		this.maxBatchSize = options.maxBatchSize ?? 0;
		this.onError = options.onError;
	}

	get disposed(): boolean {
		return this.isDisposed;
	}

	get pendingCount(): number {
		return this.queue.length;
	}

	enqueueDelta(delta: RobloxDeltaEvent): void {
		if (this.isDisposed) return;
		this.queue.push(delta);
		if (this.maxBatchSize > 0 && this.queue.length >= this.maxBatchSize) {
			const p = this.flush();
			if (this.onError) p.catch(() => {});
			return;
		}
		if (!this.flushScheduled) {
			this.flushScheduled = true;
			this.scheduleFlushFn(() => {
				if (this.isDisposed) {
					this.flushScheduled = false;
					return;
				}
				const p = this.flush();
				if (this.onError) p.catch(() => {});
			});
		}
	}

	flush(): Promise<RobloxBridgeResponse[]> {
		this.flushScheduled = false;
		if (this.isDisposed || this.queue.length === 0) {
			return Promise.resolve([]);
		}
		const rawBatch = this.queue.splice(0);
		const coalesced = coalesceDeltas(rawBatch);

		const run = async (): Promise<RobloxBridgeResponse[]> => {
			const results: RobloxBridgeResponse[] = [];
			for (const delta of coalesced) {
				try {
					const res = await this.postJson('/delta', delta);
					results.push(res);
				} catch (err) {
					const error = err instanceof Error ? err : new Error(String(err));
					this.onError?.(error, delta);
					throw error;
				}
			}
			return results;
		};

		const next = this.inFlight.then(run, run);
		this.inFlight = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}

	async sendSnapshot(rbxlBytes: Uint8Array): Promise<RobloxBridgeResponse> {
		if (!(rbxlBytes instanceof Uint8Array)) {
			throw new TypeError('sendSnapshot expects a Uint8Array');
		}
		const body = new Uint8Array(rbxlBytes.byteLength);
		body.set(rbxlBytes);
		const resp = await this.fetchImpl(`${this.baseUrl}/snapshot`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/octet-stream' },
			body,
		});
		return parseBridgeResponse(resp, '/snapshot');
	}

	async sendSnapshotPath(rbxlPath: string): Promise<RobloxBridgeResponse> {
		if (!rbxlPath) {
			throw new RangeError('rbxlPath must be a non-empty string');
		}
		const payload: RobloxSnapshotPathDelta = { op: 'snapshot', rbxl_path: rbxlPath };
		return this.postJson('/snapshot', payload);
	}

	async syncCamera(
		cframe: readonly number[],
		fov = DEFAULT_CAMERA_FOV,
	): Promise<RobloxBridgeResponse> {
		if (typeof fov !== 'number' || !Number.isFinite(fov) || fov <= 0) {
			throw new RangeError(`camera fov must be a positive finite number, got ${fov}`);
		}
		const normalized = normalizeCameraCFrame(cframe);
		const payload: RobloxCameraDelta = { op: 'camera', cframe: normalized, fov };
		return this.postJson('/delta', payload);
	}

	computeOverlayRect(qogreRect: QOgreWidgetRect, devicePixelRatio = 1): OverlayCanvasRect {
		return computeOverlayRect(qogreRect, devicePixelRatio);
	}

	dispose(): void {
		this.isDisposed = true;
		this.flushScheduled = false;
		this.queue.length = 0;
	}

	private async postJson(path: string, payload: unknown): Promise<RobloxBridgeResponse> {
		const resp = await this.fetchImpl(`${this.baseUrl}${path}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(payload),
		});
		return parseBridgeResponse(resp, path);
	}
}

// Seam 4: Roblox Studio Toolbox drag-and-drop envelope builder, QOgreWidget
// coordinate/event translator, and drag lifecycle state machine.
//
// Virtual addresses below are verified against RobloxStudioBeta.exe schema 1.2.0
// (PE32, ImageBase 0x00400000).

export const STUDIO_DND_INPUT_VAS = {
	DROP_HANDLER: 0xc9b7f0,
	SERIALIZER_BINARY_DESERIALIZE: 0x15874b0,
	DATAMODEL_INSERT: 0x1bca980,
	QOGRE_MOUSE_PRESS: 0xbf4270,
	QOGRE_MOUSE_MOVE: 0xbf41a0,
	QOGRE_MOUSE_RELEASE: 0xbf43d0,
	QOGRE_WHEEL: 0xbf4ab0,
	QOGRE_KEY: 0xbf3bb0,
} as const;

export const STUDIO_MIME_TYPE = 'application/x-roblox-studio';
export const ROBLOX_BINARY_MAGIC_TEXT = '<roblox!';
export const ROBLOX_BINARY_MAGIC = new Uint8Array([
	0x3c, 0x72, 0x6f, 0x62, 0x6c, 0x6f, 0x78, 0x21,
]);
// Standard Roblox binary format signature bytes immediately following "<roblox!".
export const ROBLOX_BINARY_EXTENDED_SIGNATURE = new Uint8Array([
	0x89, 0xff, 0x0d, 0x0a, 0x1a, 0x0a,
]);

export type StudioAssetKind = 'rbxm' | 'rbxl';

export interface StudioMimePayload {
	readonly mimeType: typeof STUDIO_MIME_TYPE;
	readonly kind: StudioAssetKind;
	readonly assetId: number | undefined;
	readonly bytes: Uint8Array;
	readonly byteLength: number;
	readonly headerMagic: typeof ROBLOX_BINARY_MAGIC_TEXT;
	readonly hasExtendedSignature: boolean;
	readonly dropHandlerVa: typeof STUDIO_DND_INPUT_VAS.DROP_HANDLER;
	readonly deserializeVa: typeof STUDIO_DND_INPUT_VAS.SERIALIZER_BINARY_DESERIALIZE;
	readonly insertVa: typeof STUDIO_DND_INPUT_VAS.DATAMODEL_INSERT;
}

export function hasRobloxBinaryMagic(bytes: Uint8Array): boolean {
	if (!(bytes instanceof Uint8Array) || bytes.byteLength < ROBLOX_BINARY_MAGIC.byteLength) {
		return false;
	}
	for (let i = 0; i < ROBLOX_BINARY_MAGIC.byteLength; i++) {
		if (bytes[i] !== ROBLOX_BINARY_MAGIC[i]) {
			return false;
		}
	}
	return true;
}

function hasRobloxExtendedSignature(bytes: Uint8Array): boolean {
	const offset = ROBLOX_BINARY_MAGIC.byteLength;
	if (bytes.byteLength < offset + ROBLOX_BINARY_EXTENDED_SIGNATURE.byteLength) {
		return false;
	}
	for (let i = 0; i < ROBLOX_BINARY_EXTENDED_SIGNATURE.byteLength; i++) {
		if (bytes[offset + i] !== ROBLOX_BINARY_EXTENDED_SIGNATURE[i]) {
			return false;
		}
	}
	return true;
}

/**
 * Build a QMimeData("application/x-roblox-studio") descriptor after validating
 * that `bytes` carries the real `<roblox!` binary header.
 */
export function buildStudioMimePayload(
	bytes: Uint8Array,
	kind: StudioAssetKind,
	assetId?: number,
): StudioMimePayload {
	if (kind !== 'rbxm' && kind !== 'rbxl') {
		throw new TypeError(`Invalid Studio asset kind: ${String(kind)}`);
	}
	if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
		throw new Error('Roblox binary payload must be a non-empty Uint8Array');
	}
	if (!hasRobloxBinaryMagic(bytes)) {
		throw new Error(
			`Invalid Roblox binary header: expected "${ROBLOX_BINARY_MAGIC_TEXT}" magic bytes`,
		);
	}
	if (assetId !== undefined) {
		if (!Number.isInteger(assetId) || assetId < 0) {
			throw new RangeError(`Invalid assetId: expected a non-negative integer, got ${assetId}`);
		}
	}

	const copy = bytes.slice();
	return {
		mimeType: STUDIO_MIME_TYPE,
		kind,
		assetId: assetId === 0 ? 0 : assetId,
		bytes: copy,
		byteLength: copy.byteLength,
		headerMagic: ROBLOX_BINARY_MAGIC_TEXT,
		hasExtendedSignature: hasRobloxExtendedSignature(copy),
		dropHandlerVa: STUDIO_DND_INPUT_VAS.DROP_HANDLER,
		deserializeVa: STUDIO_DND_INPUT_VAS.SERIALIZER_BINARY_DESERIALIZE,
		insertVa: STUDIO_DND_INPUT_VAS.DATAMODEL_INSERT,
	};
}

export interface CanvasPoint {
	x: number;
	y: number;
}

export interface CanvasRect {
	left: number;
	top: number;
	width: number;
	height: number;
}

export interface QogreSize {
	width: number;
	height: number;
}

export interface QogreMappedPoint {
	readonly x: number;
	readonly y: number;
	readonly logicalX: number;
	readonly logicalY: number;
	readonly clamped: boolean;
	readonly dpr: number;
}

function assertPositiveFinite(value: number, label: string): void {
	if (!Number.isFinite(value) || value <= 0) {
		throw new RangeError(`${label} must be a positive finite number, got ${value}`);
	}
}

function assertFinite(value: number, label: string): void {
	if (!Number.isFinite(value)) {
		throw new RangeError(`${label} must be a finite number, got ${value}`);
	}
}

function clamp(value: number, min: number, max: number): number {
	if (value < min) return min;
	if (value > max) return max;
	return value === 0 ? 0 : value;
}

/**
 * Map a browser client/canvas point to QOgreWidget coordinates with DPI scaling
 * and clamping to viewport bounds.
 *
 * `logicalX`/`logicalY` lie in `[0, qogreSize - 1]`.
 * `x`/`y` are scaled by `dpr` into `[0, round(qogreSize * dpr) - 1]`.
 */
export function mapCanvasPointerToQogre(
	point: CanvasPoint,
	canvasRect: CanvasRect,
	qogreSize: QogreSize,
	dpr = 1,
): QogreMappedPoint {
	assertFinite(point.x, 'point.x');
	assertFinite(point.y, 'point.y');
	assertFinite(canvasRect.left, 'canvasRect.left');
	assertFinite(canvasRect.top, 'canvasRect.top');
	assertPositiveFinite(canvasRect.width, 'canvasRect.width');
	assertPositiveFinite(canvasRect.height, 'canvasRect.height');
	assertPositiveFinite(qogreSize.width, 'qogreSize.width');
	assertPositiveFinite(qogreSize.height, 'qogreSize.height');
	assertPositiveFinite(dpr, 'dpr');

	const relX = point.x - canvasRect.left;
	const relY = point.y - canvasRect.top;

	const rawLogicalX = (relX / canvasRect.width) * qogreSize.width;
	const rawLogicalY = (relY / canvasRect.height) * qogreSize.height;

	const roundedLogicalX = Math.round(rawLogicalX);
	const roundedLogicalY = Math.round(rawLogicalY);
	const roundedPhysicalX = Math.round(rawLogicalX * dpr);
	const roundedPhysicalY = Math.round(rawLogicalY * dpr);

	const maxLogicalX = Math.max(0, Math.round(qogreSize.width) - 1);
	const maxLogicalY = Math.max(0, Math.round(qogreSize.height) - 1);
	const logicalX = clamp(roundedLogicalX, 0, maxLogicalX);
	const logicalY = clamp(roundedLogicalY, 0, maxLogicalY);

	const maxPhysicalX = Math.max(0, Math.round(qogreSize.width * dpr) - 1);
	const maxPhysicalY = Math.max(0, Math.round(qogreSize.height * dpr) - 1);
	const x = clamp(roundedPhysicalX, 0, maxPhysicalX);
	const y = clamp(roundedPhysicalY, 0, maxPhysicalY);

	const clamped =
		rawLogicalX < 0 ||
		rawLogicalY < 0 ||
		roundedLogicalX > maxLogicalX ||
		roundedLogicalY > maxLogicalY ||
		roundedPhysicalX > maxPhysicalX ||
		roundedPhysicalY > maxPhysicalY;

	return { x, y, logicalX, logicalY, clamped, dpr };
}

// Qt::MouseButton constants matching Qt4/Qt5 headers used by Studio 1.2.0.
export const QT_MOUSE_BUTTON = {
	NONE: 0x00000000,
	LEFT: 0x00000001,
	RIGHT: 0x00000002,
	MIDDLE: 0x00000004,
} as const;

// Qt::KeyboardModifier constants.
export const QT_MODIFIER = {
	NONE: 0x00000000,
	SHIFT: 0x02000000,
	CTRL: 0x04000000,
	ALT: 0x08000000,
	META: 0x10000000,
} as const;

export interface ModifierFlags {
	shiftKey?: boolean;
	ctrlKey?: boolean;
	altKey?: boolean;
	metaKey?: boolean;
}

function encodeQtModifiers(flags: ModifierFlags): number {
	let mask = QT_MODIFIER.NONE;
	if (flags.shiftKey) mask |= QT_MODIFIER.SHIFT;
	if (flags.ctrlKey) mask |= QT_MODIFIER.CTRL;
	if (flags.altKey) mask |= QT_MODIFIER.ALT;
	if (flags.metaKey) mask |= QT_MODIFIER.META;
	return mask;
}

function domButtonToQt(button: number): number {
	switch (button) {
		case 0:
			return QT_MOUSE_BUTTON.LEFT;
		case 1:
			return QT_MOUSE_BUTTON.MIDDLE;
		case 2:
			return QT_MOUSE_BUTTON.RIGHT;
		default:
			return QT_MOUSE_BUTTON.NONE;
	}
}

function domButtonsMaskToQt(buttons: number): number {
	let mask = QT_MOUSE_BUTTON.NONE;
	if ((buttons & 0x1) !== 0) mask |= QT_MOUSE_BUTTON.LEFT;
	if ((buttons & 0x2) !== 0) mask |= QT_MOUSE_BUTTON.RIGHT;
	if ((buttons & 0x4) !== 0) mask |= QT_MOUSE_BUTTON.MIDDLE;
	return mask;
}

export type QogrePointerEventKind = 'press' | 'move' | 'release';

export interface DomPointerEventLike extends ModifierFlags {
	kind: QogrePointerEventKind;
	clientX: number;
	clientY: number;
	button: number;
	buttons?: number;
}

export interface QogrePointerDispatch {
	readonly targetVa:
		| typeof STUDIO_DND_INPUT_VAS.QOGRE_MOUSE_PRESS
		| typeof STUDIO_DND_INPUT_VAS.QOGRE_MOUSE_MOVE
		| typeof STUDIO_DND_INPUT_VAS.QOGRE_MOUSE_RELEASE;
	readonly kind: QogrePointerEventKind;
	readonly position: QogreMappedPoint;
	readonly qtButton: number;
	readonly qtButtons: number;
	readonly qtModifiers: number;
}

export function translatePointerEvent(
	event: DomPointerEventLike,
	canvasRect: CanvasRect,
	qogreSize: QogreSize,
	dpr = 1,
): QogrePointerDispatch {
	const position = mapCanvasPointerToQogre(
		{ x: event.clientX, y: event.clientY },
		canvasRect,
		qogreSize,
		dpr,
	);
	let targetVa: QogrePointerDispatch['targetVa'];
	switch (event.kind) {
		case 'press':
			targetVa = STUDIO_DND_INPUT_VAS.QOGRE_MOUSE_PRESS;
			break;
		case 'move':
			targetVa = STUDIO_DND_INPUT_VAS.QOGRE_MOUSE_MOVE;
			break;
		case 'release':
			targetVa = STUDIO_DND_INPUT_VAS.QOGRE_MOUSE_RELEASE;
			break;
		default:
			throw new TypeError(`Invalid pointer event kind: ${String(event.kind)}`);
	}
	return {
		targetVa,
		kind: event.kind,
		position,
		qtButton: domButtonToQt(event.button),
		qtButtons: domButtonsMaskToQt(event.buttons ?? 0),
		qtModifiers: encodeQtModifiers(event),
	};
}

export interface DomWheelEventLike extends ModifierFlags {
	clientX: number;
	clientY: number;
	deltaX: number;
	deltaY: number;
	deltaMode?: number;
	buttons?: number;
}

export interface QogreWheelDispatch {
	readonly targetVa: typeof STUDIO_DND_INPUT_VAS.QOGRE_WHEEL;
	readonly position: QogreMappedPoint;
	readonly angleDeltaX: number;
	readonly angleDeltaY: number;
	readonly deltaMode: number;
	readonly qtButtons: number;
	readonly qtModifiers: number;
}

function scaleWheelDelta(delta: number, deltaMode: number): number {
	// Qt angle deltas use inverted sign relative to DOM WheelEvent deltas.
	let scaled: number;
	if (deltaMode === 1) {
		scaled = Math.round(-delta * 40); // DOM_DELTA_LINE
	} else if (deltaMode === 2) {
		scaled = Math.round(-delta * 120); // DOM_DELTA_PAGE
	} else {
		scaled = Math.round(-delta); // DOM_DELTA_PIXEL
	}
	return scaled === 0 ? 0 : scaled;
}

export function translateWheelEvent(
	event: DomWheelEventLike,
	canvasRect: CanvasRect,
	qogreSize: QogreSize,
	dpr = 1,
): QogreWheelDispatch {
	assertFinite(event.deltaX, 'event.deltaX');
	assertFinite(event.deltaY, 'event.deltaY');
	const deltaMode = event.deltaMode ?? 0;
	const position = mapCanvasPointerToQogre(
		{ x: event.clientX, y: event.clientY },
		canvasRect,
		qogreSize,
		dpr,
	);
	return {
		targetVa: STUDIO_DND_INPUT_VAS.QOGRE_WHEEL,
		position,
		angleDeltaX: scaleWheelDelta(event.deltaX, deltaMode),
		angleDeltaY: scaleWheelDelta(event.deltaY, deltaMode),
		deltaMode,
		qtButtons: domButtonsMaskToQt(event.buttons ?? 0),
		qtModifiers: encodeQtModifiers(event),
	};
}

const SPECIAL_QT_KEYS: Readonly<Record<string, number>> = {
	Escape: 0x01000000,
	Tab: 0x01000001,
	Backspace: 0x01000003,
	Enter: 0x01000004,
	Return: 0x01000004,
	Insert: 0x01000006,
	Delete: 0x01000007,
	Home: 0x01000010,
	End: 0x01000011,
	ArrowLeft: 0x01000012,
	ArrowUp: 0x01000013,
	ArrowRight: 0x01000014,
	ArrowDown: 0x01000015,
	PageUp: 0x01000016,
	PageDown: 0x01000017,
	Shift: 0x01000020,
	Control: 0x01000021,
	Meta: 0x01000022,
	Alt: 0x01000023,
	F1: 0x01000030,
	F2: 0x01000031,
	F3: 0x01000032,
	F4: 0x01000033,
	F5: 0x01000034,
	F6: 0x01000035,
	F7: 0x01000036,
	F8: 0x01000037,
	F9: 0x01000038,
	F10: 0x01000039,
	F11: 0x0100003a,
	F12: 0x0100003b,
	' ': 0x20,
};

function domKeyToQtKey(key: string): number {
	const special = SPECIAL_QT_KEYS[key];
	if (special !== undefined) {
		return special;
	}
	if (key.length === 1) {
		// Qt encodes ASCII letter key codes using uppercase values.
		return key.toUpperCase().charCodeAt(0);
	}
	return 0;
}

export type QogreKeyEventKind = 'press' | 'release';

export interface DomKeyEventLike extends ModifierFlags {
	kind: QogreKeyEventKind;
	key: string;
	code: string;
	repeat?: boolean;
}

export interface QogreKeyDispatch {
	readonly targetVa: typeof STUDIO_DND_INPUT_VAS.QOGRE_KEY;
	readonly kind: QogreKeyEventKind;
	readonly key: string;
	readonly code: string;
	readonly qtKey: number;
	readonly qtModifiers: number;
	readonly isAutoRepeat: boolean;
	readonly text: string;
}

export function translateKeyEvent(event: DomKeyEventLike): QogreKeyDispatch {
	if (event.kind !== 'press' && event.kind !== 'release') {
		throw new TypeError(`Invalid key event kind: ${String(event.kind)}`);
	}
	return {
		targetVa: STUDIO_DND_INPUT_VAS.QOGRE_KEY,
		kind: event.kind,
		key: event.key,
		code: event.code,
		qtKey: domKeyToQtKey(event.key),
		qtModifiers: encodeQtModifiers(event),
		isAutoRepeat: Boolean(event.repeat),
		text: event.kind === 'press' && event.key.length === 1 ? event.key : '',
	};
}

export type ToolboxDragState = 'idle' | 'dragging' | 'dropped' | 'cancelled';

export interface ToolboxDragSnapshot {
	readonly state: ToolboxDragState;
	readonly payload: StudioMimePayload | null;
	readonly origin: QogreMappedPoint | null;
	readonly current: QogreMappedPoint | null;
	readonly dropPoint: QogreMappedPoint | null;
	readonly cancelReason: string | null;
}

export interface ToolboxDropDispatch {
	readonly state: 'dropped';
	readonly payload: StudioMimePayload;
	readonly dropPoint: QogreMappedPoint;
	readonly dropHandlerVa: typeof STUDIO_DND_INPUT_VAS.DROP_HANDLER;
	readonly deserializeVa: typeof STUDIO_DND_INPUT_VAS.SERIALIZER_BINARY_DESERIALIZE;
	readonly insertVa: typeof STUDIO_DND_INPUT_VAS.DATAMODEL_INSERT;
}

/**
 * Explicit state machine for Toolbox-to-QOgreWidget drag operations:
 *   idle -> dragging -> dropped | cancelled
 * Completed (`dropped`) or `cancelled` controllers may start a new drag.
 */
export class ToolboxDragController {
	private state: ToolboxDragState = 'idle';
	private payload: StudioMimePayload | null = null;
	private origin: QogreMappedPoint | null = null;
	private current: QogreMappedPoint | null = null;
	private dropPoint: QogreMappedPoint | null = null;
	private cancelReason: string | null = null;

	getState(): ToolboxDragState {
		return this.state;
	}

	getSnapshot(): ToolboxDragSnapshot {
		return {
			state: this.state,
			payload: this.payload,
			origin: this.origin,
			current: this.current,
			dropPoint: this.dropPoint,
			cancelReason: this.cancelReason,
		};
	}

	beginDrag(payload: StudioMimePayload, startPoint: QogreMappedPoint): ToolboxDragSnapshot {
		if (this.state === 'dragging') {
			throw new Error('Cannot begin a new drag while a drag is already active');
		}
		this.state = 'dragging';
		this.payload = payload;
		this.origin = startPoint;
		this.current = startPoint;
		this.dropPoint = null;
		this.cancelReason = null;
		return this.getSnapshot();
	}

	updateDrag(point: QogreMappedPoint): ToolboxDragSnapshot {
		if (this.state !== 'dragging') {
			throw new Error(`Cannot update drag from state "${this.state}"`);
		}
		this.current = point;
		return this.getSnapshot();
	}

	commitDrop(point?: QogreMappedPoint): ToolboxDropDispatch {
		if (this.state !== 'dragging' || this.payload === null || this.current === null) {
			throw new Error(`Cannot commit drop from state "${this.state}"`);
		}
		const finalPoint = point ?? this.current;
		this.state = 'dropped';
		this.current = finalPoint;
		this.dropPoint = finalPoint;
		return {
			state: 'dropped',
			payload: this.payload,
			dropPoint: finalPoint,
			dropHandlerVa: this.payload.dropHandlerVa,
			deserializeVa: this.payload.deserializeVa,
			insertVa: this.payload.insertVa,
		};
	}

	cancelDrag(reason = 'cancelled'): ToolboxDragSnapshot {
		if (this.state !== 'dragging') {
			throw new Error(`Cannot cancel drag from state "${this.state}"`);
		}
		this.state = 'cancelled';
		this.cancelReason = reason;
		return this.getSnapshot();
	}
}

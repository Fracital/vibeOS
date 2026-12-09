// WebUSB MTP (Media Transfer Protocol / USB Still Imaging Bulk-Only Transport) client.
// Uses navigator.usb.requestDevice with class 0x06/0x01/0x01 and Android vendor-specific filters.

export interface UsbEndpointLike {
	endpointNumber: number;
	direction: 'in' | 'out';
	type: 'bulk' | 'interrupt' | 'isochronous';
	packetSize: number;
}

export interface UsbAlternateInterfaceLike {
	alternateSetting: number;
	interfaceClass: number;
	interfaceSubclass: number;
	interfaceProtocol: number;
	interfaceName?: string;
	endpoints: readonly UsbEndpointLike[];
}

export interface UsbInterfaceLike {
	interfaceNumber: number;
	alternates: readonly UsbAlternateInterfaceLike[];
}

export interface UsbConfigurationLike {
	configurationValue: number;
	interfaces: readonly UsbInterfaceLike[];
}

export interface UsbInTransferResultLike {
	status: 'ok' | 'stall' | 'babble';
	data?: DataView;
}

export interface UsbOutTransferResultLike {
	status: 'ok' | 'stall' | 'babble';
	bytesWritten: number;
}

export interface UsbDeviceLike {
	vendorId: number;
	productId: number;
	manufacturerName?: string;
	productName?: string;
	serialNumber?: string;
	opened: boolean;
	configuration: UsbConfigurationLike | null;
	configurations: readonly UsbConfigurationLike[];
	open(): Promise<void>;
	close(): Promise<void>;
	selectConfiguration(configurationValue: number): Promise<void>;
	claimInterface(interfaceNumber: number): Promise<void>;
	releaseInterface(interfaceNumber: number): Promise<void>;
	selectAlternateInterface(interfaceNumber: number, alternateSetting: number): Promise<void>;
	transferIn(endpointNumber: number, length: number): Promise<UsbInTransferResultLike>;
	transferOut(endpointNumber: number, data: BufferSource): Promise<UsbOutTransferResultLike>;
	clearHalt(direction: 'in' | 'out', endpointNumber: number): Promise<void>;
}

export interface UsbDeviceFilterLike {
	vendorId?: number;
	productId?: number;
	classCode?: number;
	subclassCode?: number;
	protocolCode?: number;
}

export interface UsbNavigatorLike {
	requestDevice(options: { filters: UsbDeviceFilterLike[] }): Promise<UsbDeviceLike>;
	getDevices(): Promise<UsbDeviceLike[]>;
}

export const MTP_CONTAINER_COMMAND = 0x0001;
export const MTP_CONTAINER_DATA = 0x0002;
export const MTP_CONTAINER_RESPONSE = 0x0003;
export const MTP_CONTAINER_EVENT = 0x0004;

export const MTP_OP_GET_DEVICE_INFO = 0x1001;
export const MTP_OP_OPEN_SESSION = 0x1002;
export const MTP_OP_CLOSE_SESSION = 0x1003;
export const MTP_OP_GET_STORAGE_IDS = 0x1004;
export const MTP_OP_GET_STORAGE_INFO = 0x1005;
export const MTP_OP_GET_OBJECT_HANDLES = 0x1007;
export const MTP_OP_GET_OBJECT_INFO = 0x1008;
export const MTP_OP_GET_OBJECT = 0x1009;
export const MTP_OP_DELETE_OBJECT = 0x100b;
export const MTP_OP_SEND_OBJECT_INFO = 0x100c;
export const MTP_OP_SEND_OBJECT = 0x100d;

export const MTP_RESP_OK = 0x2001;
export const MTP_RESP_GENERAL_ERROR = 0x2002;
export const MTP_RESP_SESSION_NOT_OPEN = 0x2003;
export const MTP_RESP_INVALID_TRANSACTION_ID = 0x2004;
export const MTP_RESP_OPERATION_NOT_SUPPORTED = 0x2005;
export const MTP_RESP_OBJECT_NOT_FOUND = 0x2009;
export const MTP_RESP_STORE_NOT_AVAILABLE = 0x2013;
export const MTP_RESP_SESSION_ALREADY_OPEN = 0x201e;

export const MTP_FORMAT_UNDEFINED = 0x3000;
export const MTP_FORMAT_ASSOCIATION = 0x3001;

export const MTP_ROOT_PARENT = 0xffffffff;
export const MTP_ALL_FORMATS = 0x00000000;

export const MTP_USB_FILTERS: UsbDeviceFilterLike[] = [
	// Standard USB Still Imaging / PTP / MTP interface
	{ classCode: 0x06, subclassCode: 0x01, protocolCode: 0x01 },
	// Android vendor-specific MTP interfaces
	{ classCode: 0xff, subclassCode: 0xff, protocolCode: 0x00 },
	{ vendorId: 0x18d1 }, // Google
	{ vendorId: 0x04e8 }, // Samsung
	{ vendorId: 0x2717 }, // Xiaomi
	{ vendorId: 0x2a70 }, // OnePlus
	{ vendorId: 0x22b8 }, // Motorola
	{ vendorId: 0x0fce }, // Sony
	{ vendorId: 0x12d1 }, // Huawei
	{ vendorId: 0x22d9 }, // Oppo
	{ vendorId: 0x2d95 }, // Vivo
];

export interface MtpDeviceInfo {
	standardVersion: number;
	vendorExtensionId: number;
	vendorExtensionVersion: number;
	vendorExtensionDesc: string;
	functionalMode: number;
	operationsSupported: number[];
	eventsSupported: number[];
	devicePropertiesSupported: number[];
	captureFormats: number[];
	playbackFormats: number[];
	manufacturer: string;
	model: string;
	deviceVersion: string;
	serialNumber: string;
}

export interface MtpStorageInfo {
	storageId: number;
	storageType: number;
	filesystemType: number;
	accessCapability: number;
	maxCapacity: number;
	freeSpaceInBytes: number;
	freeSpaceInObjects: number;
	storageDescription: string;
	volumeIdentifier: string;
}

export interface MtpObjectInfo {
	handle: number;
	storageId: number;
	objectFormat: number;
	protectionStatus: number;
	objectCompressedSize: number;
	thumbFormat: number;
	thumbCompressedSize: number;
	thumbPixWidth: number;
	thumbPixHeight: number;
	imagePixWidth: number;
	imagePixHeight: number;
	imageBitDepth: number;
	parentObject: number;
	associationType: number;
	associationDesc: number;
	sequenceNumber: number;
	filename: string;
	captureDate: string;
	modificationDate: string;
	keywords: string;
}

export interface MtpSendObjectInfoInput {
	filename: string;
	size: number;
	objectFormat?: number;
	associationType?: number;
}

export interface MtpContainer {
	length: number;
	type: number;
	code: number;
	transactionId: number;
	payload: Uint8Array;
}

class BinaryReader {
	private view: DataView;
	private bytes: Uint8Array;
	offset = 0;

	constructor(data: Uint8Array) {
		this.bytes = data;
		this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	}

	remaining(): number {
		return this.bytes.length - this.offset;
	}

	u8(): number {
		const v = this.view.getUint8(this.offset);
		this.offset += 1;
		return v;
	}

	u16(): number {
		const v = this.view.getUint16(this.offset, true);
		this.offset += 2;
		return v;
	}

	u32(): number {
		const v = this.view.getUint32(this.offset, true);
		this.offset += 4;
		return v;
	}

	u64(): number {
		const lo = this.view.getUint32(this.offset, true);
		const hi = this.view.getUint32(this.offset + 4, true);
		this.offset += 8;
		return hi * 0x100000000 + lo;
	}

	u16Array(): number[] {
		const count = this.u32();
		const out: number[] = [];
		for (let i = 0; i < count; i++) out.push(this.u16());
		return out;
	}

	u32Array(): number[] {
		const count = this.u32();
		const out: number[] = [];
		for (let i = 0; i < count; i++) out.push(this.u32());
		return out;
	}

	mtpString(): string {
		if (this.remaining() < 1) return '';
		const charCount = this.u8();
		if (charCount === 0) return '';
		let str = '';
		for (let i = 0; i < charCount; i++) {
			if (this.remaining() < 2) break;
			const code = this.u16();
			if (code !== 0) str += String.fromCharCode(code);
		}
		return str;
	}
}

export const encodeMtpString = (value: string): Uint8Array => {
	if (!value) return new Uint8Array([0]);
	const len = value.length + 1;
	const out = new Uint8Array(1 + len * 2);
	out[0] = len;
	const view = new DataView(out.buffer);
	for (let i = 0; i < value.length; i++) {
		view.setUint16(1 + i * 2, value.charCodeAt(i), true);
	}
	view.setUint16(1 + value.length * 2, 0, true);
	return out;
};

export const buildMtpContainer = (
	type: number,
	code: number,
	transactionId: number,
	payload: Uint8Array = new Uint8Array(0)
): Uint8Array => {
	const totalLen = 12 + payload.length;
	const buf = new Uint8Array(totalLen);
	const view = new DataView(buf.buffer);
	view.setUint32(0, totalLen, true);
	view.setUint16(4, type, true);
	view.setUint16(6, code, true);
	view.setUint32(8, transactionId, true);
	buf.set(payload, 12);
	return buf;
};

export const buildMtpCommand = (code: number, transactionId: number, params: number[] = []): Uint8Array => {
	const payload = new Uint8Array(params.length * 4);
	const view = new DataView(payload.buffer);
	for (let i = 0; i < params.length; i++) view.setUint32(i * 4, params[i] >>> 0, true);
	return buildMtpContainer(MTP_CONTAINER_COMMAND, code, transactionId, payload);
};

export const parseMtpContainerHeader = (bytes: Uint8Array): MtpContainer => {
	if (bytes.length < 12) throw new Error('MTP container shorter than 12 bytes');
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	return {
		length: view.getUint32(0, true),
		type: view.getUint16(4, true),
		code: view.getUint16(6, true),
		transactionId: view.getUint32(8, true),
		payload: bytes.subarray(12),
	};
};

const getNavigatorUsb = (): UsbNavigatorLike | null => {
	if (typeof navigator === 'undefined') return null;
	const usb = (navigator as unknown as { usb?: UsbNavigatorLike }).usb;
	return usb && typeof usb.requestDevice === 'function' ? usb : null;
};

export class MtpClient {
	readonly device: UsbDeviceLike;
	private interfaceNumber = -1;
	private bulkIn = -1;
	private bulkOut = -1;
	private bulkInPacketSize = 512;
	private sessionId = 0;
	private transactionId = 0;
	private queue: Promise<unknown> = Promise.resolve();

	constructor(device: UsbDeviceLike) {
		this.device = device;
	}

	static isSupported(): boolean {
		return getNavigatorUsb() !== null;
	}

	static async requestDevice(filters: UsbDeviceFilterLike[] = MTP_USB_FILTERS): Promise<MtpClient> {
		const usb = getNavigatorUsb();
		if (!usb) throw new Error('WebUSB is not available in this browser');
		const device = await usb.requestDevice({ filters });
		const client = new MtpClient(device);
		await client.connect();
		return client;
	}

	async connect(): Promise<void> {
		if (!this.device.opened) await this.device.open();
		if (!this.device.configuration && this.device.configurations.length > 0) {
			await this.device.selectConfiguration(this.device.configurations[0].configurationValue);
		}
		const cfg = this.device.configuration;
		if (!cfg) throw new Error('USB device has no active configuration');

		let chosenIface: UsbInterfaceLike | null = null;
		let chosenAlt: UsbAlternateInterfaceLike | null = null;

		// Prefer standard Still Imaging (0x06/0x01/0x01) or MTP-named vendor interface.
		for (const iface of cfg.interfaces) {
			for (const alt of iface.alternates) {
				const hasBulkIn = alt.endpoints.some((e) => e.type === 'bulk' && e.direction === 'in');
				const hasBulkOut = alt.endpoints.some((e) => e.type === 'bulk' && e.direction === 'out');
				if (!hasBulkIn || !hasBulkOut) continue;
				const isStillImaging =
					alt.interfaceClass === 0x06 && alt.interfaceSubclass === 0x01 && alt.interfaceProtocol === 0x01;
				const isMtpName = (alt.interfaceName ?? '').toUpperCase().includes('MTP');
				const isAndroidVendor =
					alt.interfaceClass === 0xff && alt.interfaceSubclass === 0xff && alt.interfaceProtocol === 0x00;
				if (isStillImaging || isMtpName) {
					chosenIface = iface;
					chosenAlt = alt;
					break;
				}
				if (isAndroidVendor && !chosenIface) {
					chosenIface = iface;
					chosenAlt = alt;
				}
			}
			if (chosenIface && chosenAlt && chosenAlt.interfaceClass === 0x06) break;
		}

		if (!chosenIface || !chosenAlt) {
			throw new Error('No MTP bulk interface found on USB device');
		}
		this.interfaceNumber = chosenIface.interfaceNumber;
		await this.device.claimInterface(this.interfaceNumber);
		if (chosenAlt.alternateSetting !== 0) {
			await this.device.selectAlternateInterface(this.interfaceNumber, chosenAlt.alternateSetting);
		}
		const inEp = chosenAlt.endpoints.find((e) => e.type === 'bulk' && e.direction === 'in')!;
		const outEp = chosenAlt.endpoints.find((e) => e.type === 'bulk' && e.direction === 'out')!;
		this.bulkIn = inEp.endpointNumber;
		this.bulkOut = outEp.endpointNumber;
		this.bulkInPacketSize = Math.max(64, inEp.packetSize || 512);
	}

	async disconnect(): Promise<void> {
		if (this.sessionId !== 0) {
			await this.closeSession().catch(() => {});
		}
		if (this.interfaceNumber >= 0 && this.device.opened) {
			await this.device.releaseInterface(this.interfaceNumber).catch(() => {});
		}
		if (this.device.opened) {
			await this.device.close().catch(() => {});
		}
		this.interfaceNumber = -1;
	}

	private serialized<T>(task: () => Promise<T>): Promise<T> {
		const next = this.queue.then(task, task);
		this.queue = next.catch(() => {});
		return next;
	}

	private async writeBulk(data: Uint8Array): Promise<void> {
		const copy = new Uint8Array(data.length);
		copy.set(data);
		const res = await this.device.transferOut(this.bulkOut, copy);
		if (res.status !== 'ok') {
			await this.device.clearHalt('out', this.bulkOut).catch(() => {});
			throw new Error('MTP bulk OUT transfer failed: ' + res.status);
		}
	}

	private async readContainer(): Promise<MtpContainer> {
		const initialSize = Math.max(16384, this.bulkInPacketSize * 32);
		const first = await this.device.transferIn(this.bulkIn, initialSize);
		if (first.status !== 'ok' || !first.data) {
			await this.device.clearHalt('in', this.bulkIn).catch(() => {});
			throw new Error('MTP bulk IN transfer failed: ' + first.status);
		}
		const firstBytes = new Uint8Array(first.data.buffer, first.data.byteOffset, first.data.byteLength);
		const header = parseMtpContainerHeader(firstBytes);
		const expectedTotal = header.length;
		if (expectedTotal <= firstBytes.length) {
			return {
				...header,
				payload: firstBytes.subarray(12, expectedTotal),
			};
		}
		// Multi-packet transfer: accumulate until expectedTotal bytes arrive.
		const full = new Uint8Array(expectedTotal);
		full.set(firstBytes, 0);
		let received = firstBytes.length;
		while (received < expectedTotal) {
			const remaining = expectedTotal - received;
			const chunkSize = Math.min(remaining, 1024 * 1024);
			const res = await this.device.transferIn(this.bulkIn, chunkSize);
			if (res.status !== 'ok' || !res.data || res.data.byteLength === 0) {
				throw new Error('MTP bulk IN short read');
			}
			const chunk = new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
			const copyLen = Math.min(chunk.length, expectedTotal - received);
			full.set(chunk.subarray(0, copyLen), received);
			received += copyLen;
		}
		return {
			length: expectedTotal,
			type: header.type,
			code: header.code,
			transactionId: header.transactionId,
			payload: full.subarray(12),
		};
	}

	private async transact(
		opCode: number,
		params: number[] = [],
		sendData?: Uint8Array
	): Promise<{ responseCode: number; responseParams: number[]; data: Uint8Array | null }> {
		return this.serialized(async () => {
			const txId = ++this.transactionId;
			await this.writeBulk(buildMtpCommand(opCode, txId, params));
			if (sendData) {
				await this.writeBulk(buildMtpContainer(MTP_CONTAINER_DATA, opCode, txId, sendData));
			}
			let data: Uint8Array | null = null;
			let container = await this.readContainer();
			if (container.type === MTP_CONTAINER_DATA) {
				data = container.payload;
				container = await this.readContainer();
			}
			if (container.type !== MTP_CONTAINER_RESPONSE) {
				throw new Error('Unexpected MTP container type: 0x' + container.type.toString(16));
			}
			const responseParams: number[] = [];
			const view = new DataView(
				container.payload.buffer,
				container.payload.byteOffset,
				container.payload.byteLength
			);
			for (let off = 0; off + 4 <= container.payload.length; off += 4) {
				responseParams.push(view.getUint32(off, true));
			}
			return { responseCode: container.code, responseParams, data };
		});
	}

	private assertOk(res: { responseCode: number }, opName: string): void {
		if (res.responseCode !== MTP_RESP_OK) {
			throw new Error(`MTP ${opName} failed with response 0x${res.responseCode.toString(16)}`);
		}
	}

	async openSession(sessionId = 1): Promise<void> {
		this.transactionId = 0;
		const res = await this.transact(MTP_OP_OPEN_SESSION, [sessionId]);
		if (res.responseCode !== MTP_RESP_OK && res.responseCode !== MTP_RESP_SESSION_ALREADY_OPEN) {
			this.assertOk(res, 'OpenSession');
		}
		this.sessionId = sessionId;
	}

	async closeSession(): Promise<void> {
		if (this.sessionId === 0) return;
		const res = await this.transact(MTP_OP_CLOSE_SESSION);
		this.sessionId = 0;
		if (res.responseCode !== MTP_RESP_OK && res.responseCode !== MTP_RESP_SESSION_NOT_OPEN) {
			this.assertOk(res, 'CloseSession');
		}
	}

	async getDeviceInfo(): Promise<MtpDeviceInfo> {
		const res = await this.transact(MTP_OP_GET_DEVICE_INFO);
		this.assertOk(res, 'GetDeviceInfo');
		if (!res.data) throw new Error('MTP GetDeviceInfo returned no data');
		const r = new BinaryReader(res.data);
		return {
			standardVersion: r.u16(),
			vendorExtensionId: r.u32(),
			vendorExtensionVersion: r.u16(),
			vendorExtensionDesc: r.mtpString(),
			functionalMode: r.u16(),
			operationsSupported: r.u16Array(),
			eventsSupported: r.u16Array(),
			devicePropertiesSupported: r.u16Array(),
			captureFormats: r.u16Array(),
			playbackFormats: r.u16Array(),
			manufacturer: r.mtpString(),
			model: r.mtpString(),
			deviceVersion: r.mtpString(),
			serialNumber: r.mtpString(),
		};
	}

	async getStorageIDs(): Promise<number[]> {
		const res = await this.transact(MTP_OP_GET_STORAGE_IDS);
		this.assertOk(res, 'GetStorageIDs');
		if (!res.data) return [];
		return new BinaryReader(res.data).u32Array();
	}

	async getStorageInfo(storageId: number): Promise<MtpStorageInfo> {
		const res = await this.transact(MTP_OP_GET_STORAGE_INFO, [storageId]);
		this.assertOk(res, 'GetStorageInfo');
		if (!res.data) throw new Error('MTP GetStorageInfo returned no data');
		const r = new BinaryReader(res.data);
		return {
			storageId,
			storageType: r.u16(),
			filesystemType: r.u16(),
			accessCapability: r.u16(),
			maxCapacity: r.u64(),
			freeSpaceInBytes: r.u64(),
			freeSpaceInObjects: r.u32(),
			storageDescription: r.mtpString(),
			volumeIdentifier: r.mtpString(),
		};
	}

	async getObjectHandles(
		storageId: number,
		format = MTP_ALL_FORMATS,
		parentHandle = MTP_ROOT_PARENT
	): Promise<number[]> {
		const res = await this.transact(MTP_OP_GET_OBJECT_HANDLES, [storageId, format, parentHandle]);
		this.assertOk(res, 'GetObjectHandles');
		if (!res.data) return [];
		return new BinaryReader(res.data).u32Array();
	}

	async getObjectInfo(handle: number): Promise<MtpObjectInfo> {
		const res = await this.transact(MTP_OP_GET_OBJECT_INFO, [handle]);
		this.assertOk(res, 'GetObjectInfo');
		if (!res.data) throw new Error('MTP GetObjectInfo returned no data');
		const r = new BinaryReader(res.data);
		return {
			handle,
			storageId: r.u32(),
			objectFormat: r.u16(),
			protectionStatus: r.u16(),
			objectCompressedSize: r.u32(),
			thumbFormat: r.u16(),
			thumbCompressedSize: r.u32(),
			thumbPixWidth: r.u32(),
			thumbPixHeight: r.u32(),
			imagePixWidth: r.u32(),
			imagePixHeight: r.u32(),
			imageBitDepth: r.u32(),
			parentObject: r.u32(),
			associationType: r.u16(),
			associationDesc: r.u32(),
			sequenceNumber: r.u32(),
			filename: r.mtpString(),
			captureDate: r.mtpString(),
			modificationDate: r.mtpString(),
			keywords: r.mtpString(),
		};
	}

	async getObject(handle: number): Promise<Uint8Array> {
		const res = await this.transact(MTP_OP_GET_OBJECT, [handle]);
		this.assertOk(res, 'GetObject');
		return res.data ?? new Uint8Array(0);
	}

	async sendObjectInfo(
		storageId: number,
		parentHandle: number,
		info: MtpSendObjectInfoInput
	): Promise<{ storageId: number; parentHandle: number; objectHandle: number }> {
		const nameBytes = encodeMtpString(info.filename);
		// Fixed 52-byte ObjectInfo header + filename + 3 empty strings (captureDate, modDate, keywords).
		const payload = new Uint8Array(52 + nameBytes.length + 3);
		const view = new DataView(payload.buffer);
		view.setUint32(0, storageId, true);
		view.setUint16(4, info.objectFormat ?? MTP_FORMAT_UNDEFINED, true);
		view.setUint16(6, 0, true); // protectionStatus
		view.setUint32(8, info.size >>> 0, true);
		view.setUint32(38, parentHandle === MTP_ROOT_PARENT ? 0 : parentHandle, true);
		view.setUint16(42, info.associationType ?? 0, true);
		payload.set(nameBytes, 52);
		const res = await this.transact(MTP_OP_SEND_OBJECT_INFO, [storageId, parentHandle], payload);
		this.assertOk(res, 'SendObjectInfo');
		return {
			storageId: res.responseParams[0] ?? storageId,
			parentHandle: res.responseParams[1] ?? parentHandle,
			objectHandle: res.responseParams[2] ?? 0,
		};
	}

	async sendObject(data: Uint8Array): Promise<void> {
		const res = await this.transact(MTP_OP_SEND_OBJECT, [], data);
		this.assertOk(res, 'SendObject');
	}

	async deleteObject(handle: number): Promise<void> {
		const res = await this.transact(MTP_OP_DELETE_OBJECT, [handle, 0]);
		this.assertOk(res, 'DeleteObject');
	}
}

// USB mass storage device (Bulk-Only Transport, SCSI transparent command set) for the UHCI root
// port 2. The guest sees a full-speed "USB drive" it can enumerate with the stock usbstor.sys /
// usb-storage drivers and mount. Backed by any IdeBlockDevice; writes to a read-only device go
// to a copy-on-write overlay so the base image stays untouched.

import { IDE_SECTOR_SIZE, type IdeBlockDevice } from './ide';

export const USB_STORAGE_VENDOR_ID = 0x0627;
export const USB_STORAGE_PRODUCT_ID = 0x0003;
export const USB_STORAGE_EP_IN = 1;
export const USB_STORAGE_EP_OUT = 2;
const BULK_MAX_PACKET = 64;

const CBW_SIGNATURE = 0x43425355; // "USBC"
const CSW_SIGNATURE = 0x53425355; // "USBS"
const CSW_PASSED = 0;
const CSW_FAILED = 1;
const CSW_PHASE_ERROR = 2;

// SCSI sense keys and additional sense codes
const SENSE_NONE = 0x00;
const SENSE_NOT_READY = 0x02;
const SENSE_ILLEGAL_REQUEST = 0x05;
const ASC_INVALID_OPCODE = 0x20;
const ASC_LBA_OUT_OF_RANGE = 0x21;
const ASC_INVALID_FIELD_IN_CDB = 0x24;
const ASC_MEDIUM_NOT_PRESENT = 0x3a;

export const USB_STORAGE_DEVICE_DESC = new Uint8Array([
	18, 0x01,
	0x10, 0x01, // bcdUSB 1.10
	0x00, 0x00, 0x00, // class per interface
	64, // bMaxPacketSize0
	USB_STORAGE_VENDOR_ID & 0xFF, USB_STORAGE_VENDOR_ID >>> 8,
	USB_STORAGE_PRODUCT_ID & 0xFF, USB_STORAGE_PRODUCT_ID >>> 8,
	0x00, 0x01, // bcdDevice 1.00
	1, 2, 3, // iManufacturer, iProduct, iSerialNumber (BOT requires a serial)
	1,
]);

export const USB_STORAGE_CONFIG_DESC = new Uint8Array([
	9, 0x02, 32, 0, 1, 1, 0, 0x80, 50,
	// interface: mass storage, SCSI transparent, bulk-only
	9, 0x04, 0, 0, 2, 0x08, 0x06, 0x50, 0,
	7, 0x05, 0x80 | USB_STORAGE_EP_IN, 0x02, BULK_MAX_PACKET, 0, 0,
	7, 0x05, USB_STORAGE_EP_OUT, 0x02, BULK_MAX_PACKET, 0, 0,
]);

function stringDesc(text: string): Uint8Array {
	const out = new Uint8Array(2 + text.length * 2);
	out[0] = out.length;
	out[1] = 0x03;
	for (let i = 0; i < text.length; i++) {
		out[2 + i * 2] = text.charCodeAt(i) & 0xFF;
		out[3 + i * 2] = text.charCodeAt(i) >>> 8;
	}
	return out;
}

const STRINGS: Uint8Array[] = [
	new Uint8Array([4, 0x03, 0x09, 0x04]),
	stringDesc('vibeDOS'),
	stringDesc('vibeOS USB Drive'),
	stringDesc('5649424553544F52'),
];

export type UsbInResult = Uint8Array | 'nak' | 'stall';

type Phase = 'cbw' | 'data-in' | 'data-out' | 'csw';

export interface UsbMassStorageOptions {
	readOnly?: boolean;
	vendor?: string;
	product?: string;
}

export class UsbMassStorageDevice {
	address = 0;
	configuration = 0;
	private pendingAddress = -1;
	private ctrlData: Uint8Array = new Uint8Array(0);
	private ctrlOffset = 0;

	private readonly device: IdeBlockDevice;
	private readonly readOnly: boolean;
	private readonly cow = new Map<number, Uint8Array>();
	private readonly vendor: string;
	private readonly product: string;

	// Bulk-Only Transport state
	private phase: Phase = 'cbw';
	private tag = 0;
	private expected = 0;
	private transferred = 0;
	private inData: Uint8Array = new Uint8Array(0);
	private inOffset = 0;
	private outData: Uint8Array = new Uint8Array(0);
	private outLba = 0;
	private outAccept = 0;
	private status = CSW_PASSED;
	private haltedIn = false;
	private haltedOut = false;
	private senseKey = SENSE_NONE;
	private senseAsc = 0;

	constructor(device: IdeBlockDevice, options?: UsbMassStorageOptions) {
		this.device = device;
		this.readOnly = (options?.readOnly ?? false) || (device.readOnly ?? false) || typeof device.writeSectors !== 'function';
		this.vendor = (options?.vendor ?? 'vibeOS').padEnd(8, ' ').slice(0, 8);
		this.product = (options?.product ?? 'USB Drive').padEnd(16, ' ').slice(0, 16);
	}

	get totalSectors(): number {
		return Math.floor(this.device.sizeBytes / IDE_SECTOR_SIZE);
	}

	// bus reset (port reset): back to the default address, unconfigured, BOT idle
	reset(): void {
		this.address = 0;
		this.configuration = 0;
		this.pendingAddress = -1;
		this.ctrlData = new Uint8Array(0);
		this.ctrlOffset = 0;
		this.resetBot();
	}

	private resetBot(): void {
		this.phase = 'cbw';
		this.inData = new Uint8Array(0);
		this.inOffset = 0;
		this.outData = new Uint8Array(0);
		this.haltedIn = false;
		this.haltedOut = false;
	}

	// SETUP stage on endpoint 0; false stalls the request
	setup(pkt: Uint8Array): boolean {
		const bmRequestType = pkt[0];
		const bRequest = pkt[1];
		const wValue = pkt[2] | (pkt[3] << 8);
		const wIndex = pkt[4] | (pkt[5] << 8);
		const wLength = pkt[6] | (pkt[7] << 8);
		this.ctrlData = new Uint8Array(0);
		this.ctrlOffset = 0;
		const reqType = (bmRequestType >>> 5) & 0x03;
		const reply = (bytes: ArrayLike<number>): boolean => {
			const b = Uint8Array.from(bytes);
			this.ctrlData = b.subarray(0, Math.min(b.length, wLength));
			return true;
		};

		if (reqType === 0) {
			switch (bRequest) {
				case 0x00: { // GET_STATUS
					const recipientEp = (bmRequestType & 0x1F) === 2;
					const halted = recipientEp && ((wIndex & 0x0F) === USB_STORAGE_EP_IN ? this.haltedIn : this.haltedOut);
					return reply([halted ? 1 : 0, 0]);
				}
				case 0x01: // CLEAR_FEATURE
					// ENDPOINT_HALT on a bulk endpoint, how the host recovers after a stall
					if ((bmRequestType & 0x1F) === 2 && wValue === 0) {
						if ((wIndex & 0x0F) === USB_STORAGE_EP_IN) this.haltedIn = false;
						if ((wIndex & 0x0F) === USB_STORAGE_EP_OUT) this.haltedOut = false;
					}
					return true;
				case 0x03: // SET_FEATURE
					return true;
				case 0x05: // SET_ADDRESS
					this.pendingAddress = wValue & 0x7F;
					return true;
				case 0x06: { // GET_DESCRIPTOR
					const type = wValue >>> 8;
					const index = wValue & 0xFF;
					if (type === 0x01) return reply(USB_STORAGE_DEVICE_DESC);
					if (type === 0x02) return reply(USB_STORAGE_CONFIG_DESC);
					if (type === 0x03 && index < STRINGS.length) return reply(STRINGS[index]);
					return false;
				}
				case 0x08: // GET_CONFIGURATION
					return reply([this.configuration]);
				case 0x09: // SET_CONFIGURATION
					this.configuration = wValue & 0xFF;
					this.resetBot();
					return true;
				case 0x0A: // GET_INTERFACE
					return reply([0]);
				case 0x0B: // SET_INTERFACE
					return true;
				default:
					return false;
			}
		}
		if (reqType === 1) {
			if (bRequest === 0xFE) return reply([0]); // GET MAX LUN: one LUN
			if (bRequest === 0xFF) { // Bulk-Only Mass Storage Reset
				this.resetBot();
				return true;
			}
		}
		return false;
	}

	// DATA or STATUS stage IN on endpoint 0
	controlIn(maxLen: number): Uint8Array {
		if (this.pendingAddress >= 0 && maxLen === 0) {
			this.address = this.pendingAddress;
			this.pendingAddress = -1;
			return new Uint8Array(0);
		}
		const n = Math.min(maxLen, this.ctrlData.length - this.ctrlOffset);
		const out = this.ctrlData.subarray(this.ctrlOffset, this.ctrlOffset + Math.max(0, n));
		this.ctrlOffset += Math.max(0, n);
		return out;
	}

	bulkOut(endpt: number, data: Uint8Array): 'ack' | 'stall' {
		if (endpt !== USB_STORAGE_EP_OUT || this.configuration === 0 || this.haltedOut) return 'stall';
		if (this.phase === 'cbw') {
			this.handleCbw(data);
			return 'ack';
		}
		if (this.phase === 'data-out') {
			const room = this.expected - this.transferred;
			const take = Math.min(room, data.length);
			if (this.transferred < this.outAccept) {
				const keep = Math.min(take, this.outAccept - this.transferred);
				this.outData.set(data.subarray(0, keep), this.transferred);
			}
			this.transferred += take;
			if (this.transferred >= this.expected) this.finishDataOut();
			return 'ack';
		}
		// an OUT where the device expects to send the CSW is a phase error (BOT 6.6.1)
		this.haltedOut = true;
		return 'stall';
	}

	bulkIn(endpt: number, maxLen: number): UsbInResult {
		if (endpt !== USB_STORAGE_EP_IN || this.configuration === 0) return 'stall';
		if (this.haltedIn) return 'stall';
		if (this.phase === 'data-in') {
			const remain = this.inData.length - this.inOffset;
			if (remain > 0) {
				const n = Math.min(maxLen, remain, this.expected - this.transferred);
				const out = this.inData.subarray(this.inOffset, this.inOffset + n);
				this.inOffset += n;
				this.transferred += n;
				if (this.inOffset >= this.inData.length && (this.transferred >= this.expected || n < maxLen)) {
					this.phase = 'csw';
				}
				return out;
			}
			// the device had less than the host asked for and the last packet was full size:
			// a zero-length packet ends the host's transfer before the CSW
			this.phase = 'csw';
			return new Uint8Array(0);
		}
		if (this.phase === 'csw') {
			const csw = new Uint8Array(13);
			const v = new DataView(csw.buffer);
			v.setUint32(0, CSW_SIGNATURE, true);
			v.setUint32(4, this.tag, true);
			v.setUint32(8, Math.max(0, this.expected - this.transferred), true);
			csw[12] = this.status;
			this.phase = 'cbw';
			return csw;
		}
		return 'nak';
	}

	private setSense(key: number, asc: number): void {
		this.senseKey = key;
		this.senseAsc = asc;
	}

	private handleCbw(data: Uint8Array): void {
		const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
		if (data.length !== 31 || v.getUint32(0, true) !== CBW_SIGNATURE) {
			// invalid CBW: stall both bulk endpoints until a reset recovery (BOT 6.6.1)
			this.haltedIn = true;
			this.haltedOut = true;
			return;
		}
		this.tag = v.getUint32(4, true);
		this.expected = v.getUint32(8, true);
		const dirIn = (data[12] & 0x80) !== 0;
		const cbLen = data[14] & 0x1F;
		const cb = data.subarray(15, 15 + Math.max(1, Math.min(16, cbLen)));
		this.transferred = 0;
		this.inData = new Uint8Array(0);
		this.inOffset = 0;
		this.outAccept = 0;
		this.status = CSW_PASSED;
		this.execute(cb, dirIn);
	}

	private replyIn(data: Uint8Array, dirIn: boolean): void {
		if (this.expected === 0) {
			this.phase = 'csw';
			return;
		}
		if (!dirIn) {
			// host wants to send while the device wants to send: phase error
			this.status = CSW_PHASE_ERROR;
			this.beginDiscardOut();
			return;
		}
		this.inData = data.subarray(0, Math.min(data.length, this.expected));
		this.phase = 'data-in';
	}

	// the command failed or moves no data but the host announced an OUT data phase: take and drop it
	private beginDiscardOut(): void {
		this.outAccept = 0;
		this.outData = new Uint8Array(0);
		this.phase = this.expected > 0 ? 'data-out' : 'csw';
	}

	private fail(key: number, asc: number, dirIn: boolean): void {
		this.setSense(key, asc);
		this.status = CSW_FAILED;
		if (this.expected === 0) {
			this.phase = 'csw';
		} else if (dirIn) {
			this.inData = new Uint8Array(0);
			this.phase = 'data-in';
		} else {
			this.beginDiscardOut();
		}
	}

	private noData(dirIn: boolean): void {
		this.setSense(SENSE_NONE, 0);
		if (this.expected === 0) this.phase = 'csw';
		else if (dirIn) this.replyIn(new Uint8Array(0), true);
		else this.beginDiscardOut();
	}

	private readBlocks(lba: number, count: number): Uint8Array {
		const data = this.device.readSectors(lba, count);
		if (this.cow.size > 0) {
			for (let i = 0; i < count; i++) {
				const s = this.cow.get(lba + i);
				if (s) data.set(s, i * IDE_SECTOR_SIZE);
			}
		}
		return data;
	}

	private writeBlocks(lba: number, data: Uint8Array): void {
		if (!this.readOnly && this.device.writeSectors) {
			this.device.writeSectors(lba, data);
			return;
		}
		const n = Math.floor(data.length / IDE_SECTOR_SIZE);
		for (let i = 0; i < n; i++) this.cow.set(lba + i, data.slice(i * IDE_SECTOR_SIZE, (i + 1) * IDE_SECTOR_SIZE));
	}

	private execute(cb: Uint8Array, dirIn: boolean): void {
		const op = cb[0];
		const total = this.totalSectors;
		switch (op) {
			case 0x00: // TEST UNIT READY
				if (total === 0) return this.fail(SENSE_NOT_READY, ASC_MEDIUM_NOT_PRESENT, dirIn);
				return this.noData(dirIn);
			case 0x03: { // REQUEST SENSE (fixed format)
				const s = new Uint8Array(18);
				s[0] = 0x70;
				s[2] = this.senseKey;
				s[7] = 10;
				s[12] = this.senseAsc;
				this.setSense(SENSE_NONE, 0);
				return this.replyIn(s.subarray(0, Math.min(18, cb[4] || 18)), dirIn);
			}
			case 0x12: { // INQUIRY
				if ((cb[1] & 0x01) !== 0) return this.fail(SENSE_ILLEGAL_REQUEST, ASC_INVALID_FIELD_IN_CDB, dirIn);
				const q = new Uint8Array(36);
				q[0] = 0x00; // direct access block device
				q[1] = 0x80; // removable medium
				q[2] = 0x04; // SPC-2
				q[3] = 0x02; // response data format 2
				q[4] = 31;
				for (let i = 0; i < 8; i++) q[8 + i] = this.vendor.charCodeAt(i);
				for (let i = 0; i < 16; i++) q[16 + i] = this.product.charCodeAt(i);
				for (let i = 0; i < 4; i++) q[32 + i] = '1.00'.charCodeAt(i);
				const alloc = (cb[3] << 8) | cb[4];
				return this.replyIn(q.subarray(0, Math.min(36, alloc)), dirIn);
			}
			case 0x1A: // MODE SENSE(6)
			case 0x5A: { // MODE SENSE(10)
				// header only, no block descriptors or pages; WP stays clear because writes always land
				// somewhere (the device, or the overlay when it is read-only)
				const wp = 0x00;
				if (op === 0x1A) {
					return this.replyIn(new Uint8Array([3, 0, wp, 0]).subarray(0, Math.max(0, Math.min(4, cb[4]))), dirIn);
				}
				const alloc = (cb[7] << 8) | cb[8];
				return this.replyIn(new Uint8Array([0, 6, 0, wp, 0, 0, 0, 0]).subarray(0, Math.min(8, alloc)), dirIn);
			}
			case 0x1B: // START STOP UNIT
			case 0x1E: // PREVENT ALLOW MEDIUM REMOVAL
			case 0x35: // SYNCHRONIZE CACHE(10)
			case 0x2F: // VERIFY(10)
				return this.noData(dirIn);
			case 0x23: { // READ FORMAT CAPACITIES (Windows XP usbstor asks before READ CAPACITY)
				const r = new Uint8Array(12);
				r[3] = 8;
				new DataView(r.buffer).setUint32(4, total, false);
				r[8] = 0x02; // formatted media
				r[10] = IDE_SECTOR_SIZE >>> 8;
				r[11] = IDE_SECTOR_SIZE & 0xFF;
				const alloc = (cb[7] << 8) | cb[8];
				return this.replyIn(r.subarray(0, Math.min(12, alloc)), dirIn);
			}
			case 0x25: { // READ CAPACITY(10)
				const r = new Uint8Array(8);
				const v = new DataView(r.buffer);
				v.setUint32(0, Math.max(0, total - 1), false);
				v.setUint32(4, IDE_SECTOR_SIZE, false);
				return this.replyIn(r, dirIn);
			}
			case 0x28: // READ(10)
			case 0x2A: { // WRITE(10)
				const v = new DataView(cb.buffer, cb.byteOffset, cb.byteLength);
				const lba = v.getUint32(2, false);
				const count = v.getUint16(7, false);
				if (lba + count > total) return this.fail(SENSE_ILLEGAL_REQUEST, ASC_LBA_OUT_OF_RANGE, dirIn);
				const bytes = count * IDE_SECTOR_SIZE;
				if (op === 0x28) {
					if (bytes > 0 && !dirIn) {
						this.status = CSW_PHASE_ERROR;
						return this.beginDiscardOut();
					}
					this.setSense(SENSE_NONE, 0);
					return this.replyIn(bytes > 0 ? this.readBlocks(lba, count) : new Uint8Array(0), dirIn);
				}
				if (bytes > 0 && dirIn) {
					this.status = CSW_PHASE_ERROR;
					this.inData = new Uint8Array(0);
					this.phase = 'data-in';
					return;
				}
				this.setSense(SENSE_NONE, 0);
				if (this.expected === 0 || bytes === 0) {
					this.phase = 'csw';
					return;
				}
				this.outLba = lba;
				this.outAccept = Math.min(bytes, this.expected);
				this.outData = new Uint8Array(this.outAccept);
				this.phase = 'data-out';
				return;
			}
			default:
				return this.fail(SENSE_ILLEGAL_REQUEST, ASC_INVALID_OPCODE, dirIn);
		}
	}

	private finishDataOut(): void {
		if (this.outAccept > 0 && this.status === CSW_PASSED) {
			const whole = Math.floor(this.outAccept / IDE_SECTOR_SIZE) * IDE_SECTOR_SIZE;
			if (whole > 0) this.writeBlocks(this.outLba, this.outData.subarray(0, whole));
		}
		this.outData = new Uint8Array(0);
		this.outAccept = 0;
		this.phase = 'csw';
	}
}

export { CSW_FAILED, CSW_PASSED, CSW_PHASE_ERROR };

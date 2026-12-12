import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { DosMemory } = await import('./memory.ts');
const { MemoryIdeBlockDevice } = await import('./ide.ts');
const { UsbHidTablet, USB_UHCI_IO_BASE } = await import('./usbTablet.ts');
const { UsbMassStorageDevice } = await import('./usbMassStorage.ts');

const IO = USB_UHCI_IO_BASE;
const FRAMES = 0x100000;
const TD = 0x101000;
const BUF = 0x102000;
const ACTIVE = 0x00800000;
const STALLED = 0x00400000;

function rig(sectors = 2048, readOnly = false) {
	const mem = new DosMemory({ memoryMb: 4 });
	const usb = new UsbHidTablet();
	usb.attachToMemory(mem);
	const img = new Uint8Array(sectors * 512);
	for (let i = 0; i < img.length; i++) img[i] = (i * 3 + (i >>> 9)) & 0xff;
	const drive = new UsbMassStorageDevice(new MemoryIdeBlockDevice(img, readOnly));
	usb.attachMassStorage(drive);
	for (let i = 0; i < 1024; i++) mem.writePhys32(FRAMES + i * 4, TD);
	mem.out32(IO + 0x08, FRAMES);
	// port 2: reset pulse, then enable
	assert.equal(mem.in16(IO + 0x12) & 0x01, 0x01, 'device connected on port 2');
	mem.out16(IO + 0x12, 0x0200);
	mem.out16(IO + 0x12, 0x0000);
	mem.out16(IO + 0x12, 0x0004 | 0x0002);
	mem.out16(IO + 0x00, 0x0001); // run
	return { mem, usb, img, drive };
}

const SETUP = 0x2d;
const IN = 0x69;
const OUT = 0xe1;

// runs one TD and returns { status, data }
function td(mem, usb, pid, addr, ep, bytes, len) {
	if (bytes) for (let i = 0; i < bytes.length; i++) mem.writePhys8(BUF + i, bytes[i]);
	const n = bytes ? bytes.length : len;
	const maxLen = n === 0 ? 0x7ff : n - 1;
	mem.writePhys32(TD, 1);
	mem.writePhys32(TD + 4, ACTIVE | (3 << 27));
	mem.writePhys32(TD + 8, pid | (addr << 8) | (ep << 15) | (maxLen << 21));
	mem.writePhys32(TD + 12, BUF);
	usb.processFrame();
	const st = mem.readPhys32(TD + 4);
	const act = (st & 0x7ff) === 0x7ff ? 0 : (st & 0x7ff) + 1;
	const data = new Uint8Array(act);
	for (let i = 0; i < act; i++) data[i] = mem.readPhys8(BUF + i);
	return { st, active: (st & ACTIVE) !== 0, stalled: (st & STALLED) !== 0, data };
}

function control(mem, usb, addr, setup, inLen) {
	assert.equal(td(mem, usb, SETUP, addr, 0, setup).stalled, false, `setup ${setup}`);
	let data = new Uint8Array(0);
	if (inLen > 0) {
		const chunks = [];
		let got = 0;
		while (got < inLen) {
			const r = td(mem, usb, IN, addr, 0, null, Math.min(64, inLen - got));
			chunks.push(r.data);
			got += r.data.length;
			if (r.data.length < 64) break;
		}
		data = Uint8Array.from(chunks.flatMap((c) => [...c]));
		td(mem, usb, OUT, addr, 0, new Uint8Array(0));
	} else {
		td(mem, usb, IN, addr, 0, null, 0);
	}
	return data;
}

function enumerate(mem, usb) {
	const dev = control(mem, usb, 0, [0x80, 6, 0, 1, 0, 0, 18, 0], 18);
	assert.equal(dev[0], 18);
	control(mem, usb, 0, [0x00, 5, 5, 0, 0, 0, 0, 0], 0); // SET_ADDRESS 5
	const cfg = control(mem, usb, 5, [0x80, 6, 0, 2, 0, 0, 255, 0], 255);
	assert.equal(cfg.length, 32);
	assert.equal(cfg[9 + 5], 0x08, 'mass storage class');
	assert.equal(cfg[9 + 6], 0x06, 'SCSI transparent');
	assert.equal(cfg[9 + 7], 0x50, 'bulk-only');
	control(mem, usb, 5, [0x00, 9, 1, 0, 0, 0, 0, 0], 0); // SET_CONFIGURATION 1
	const maxLun = control(mem, usb, 5, [0xa1, 0xfe, 0, 0, 0, 0, 1, 0], 1);
	assert.deepEqual([...maxLun], [0]);
}

let tagSeq = 1;
function cbw(len, dirIn, cb) {
	const b = new Uint8Array(31);
	const v = new DataView(b.buffer);
	v.setUint32(0, 0x43425355, true);
	v.setUint32(4, tagSeq++, true);
	v.setUint32(8, len, true);
	b[12] = dirIn ? 0x80 : 0;
	b[14] = cb.length;
	b.set(cb, 15);
	return b;
}

// one SCSI command through CBW, data phase and CSW
function scsi(mem, usb, cb, len, dirIn, outData) {
	const c = cbw(len, dirIn, cb);
	const tag = new DataView(c.buffer).getUint32(4, true);
	assert.equal(td(mem, usb, OUT, 5, 2, c).stalled, false);
	const got = [];
	if (len > 0 && dirIn) {
		for (;;) {
			const r = td(mem, usb, IN, 5, 1, null, 64);
			assert.equal(r.stalled, false);
			got.push(...r.data);
			if (r.data.length < 64 || got.length >= len) break;
		}
	} else if (len > 0) {
		for (let o = 0; o < outData.length; o += 64) {
			assert.equal(td(mem, usb, OUT, 5, 2, outData.subarray(o, o + 64)).stalled, false);
		}
	}
	const csw = td(mem, usb, IN, 5, 1, null, 13).data;
	const v = new DataView(csw.buffer);
	assert.equal(csw.length, 13);
	assert.equal(v.getUint32(0, true), 0x53425355, 'CSW signature');
	assert.equal(v.getUint32(4, true), tag, 'CSW tag');
	return { data: Uint8Array.from(got), residue: v.getUint32(8, true), status: csw[12] };
}

test('the drive enumerates on root port 2 as a bulk-only SCSI device', () => {
	const { mem, usb } = rig();
	enumerate(mem, usb);
});

test('INQUIRY, TEST UNIT READY, READ CAPACITY(10), MODE SENSE(6), PREVENT ALLOW', () => {
	const { mem, usb } = rig(2048);
	enumerate(mem, usb);
	const inq = scsi(mem, usb, [0x12, 0, 0, 0, 36, 0], 36, true);
	assert.equal(inq.status, 0);
	assert.equal(inq.data.length, 36);
	assert.equal(inq.data[1] & 0x80, 0x80, 'removable');
	assert.match(new TextDecoder().decode(inq.data.subarray(16, 32)), /USB Drive/);
	assert.equal(scsi(mem, usb, [0x00, 0, 0, 0, 0, 0], 0, false).status, 0);
	const cap = scsi(mem, usb, [0x25, 0, 0, 0, 0, 0, 0, 0, 0, 0], 8, true);
	const cv = new DataView(cap.data.buffer);
	assert.equal(cv.getUint32(0, false), 2047);
	assert.equal(cv.getUint32(4, false), 512);
	const ms = scsi(mem, usb, [0x1a, 0, 0x3f, 0, 192, 0], 192, true);
	assert.equal(ms.status, 0);
	assert.equal(ms.data.length, 4);
	assert.equal(ms.residue, 188, 'short reply reports the residue');
	assert.equal(scsi(mem, usb, [0x1e, 0, 0, 0, 1, 0], 0, false).status, 0);
});

test('WRITE(10) then READ(10) round trip, readable across a 64 byte packet boundary', () => {
	const { mem, usb, img } = rig(2048);
	enumerate(mem, usb);
	const data = new Uint8Array(1024);
	for (let i = 0; i < data.length; i++) data[i] = (i * 17 + 1) & 0xff;
	const w = scsi(mem, usb, [0x2a, 0, 0, 0, 0, 100, 0, 0, 2, 0], 1024, false, data);
	assert.equal(w.status, 0);
	assert.deepEqual(img.subarray(100 * 512, 102 * 512), data);
	const r = scsi(mem, usb, [0x28, 0, 0, 0, 0, 99, 0, 0, 3, 0], 1536, true);
	assert.equal(r.status, 0);
	assert.equal(r.residue, 0);
	assert.deepEqual(r.data.subarray(512), data);
});

test('read-only backing image: writes go to an overlay the next read returns', () => {
	const { mem, usb, img } = rig(64, true);
	enumerate(mem, usb);
	const before = img.slice(10 * 512, 11 * 512);
	const data = new Uint8Array(512).fill(0x5a);
	assert.equal(scsi(mem, usb, [0x2a, 0, 0, 0, 0, 10, 0, 0, 1, 0], 512, false, data).status, 0);
	assert.deepEqual(img.subarray(10 * 512, 11 * 512), before);
	const r = scsi(mem, usb, [0x28, 0, 0, 0, 0, 10, 0, 0, 1, 0], 512, true);
	assert.deepEqual(r.data, data);
});

test('unknown opcode and out-of-range READ fail with sense data from REQUEST SENSE', () => {
	const { mem, usb } = rig(64);
	enumerate(mem, usb);
	const bad = scsi(mem, usb, [0xe7, 0, 0, 0, 0, 0], 0, false);
	assert.equal(bad.status, 1);
	let sense = scsi(mem, usb, [0x03, 0, 0, 0, 18, 0], 18, true);
	assert.equal(sense.data[2] & 0x0f, 0x05, 'ILLEGAL REQUEST');
	assert.equal(sense.data[12], 0x20, 'invalid opcode');
	const oob = scsi(mem, usb, [0x28, 0, 0, 0, 0, 63, 0, 0, 2, 0], 1024, true);
	assert.equal(oob.status, 1);
	assert.equal(oob.residue, 1024);
	sense = scsi(mem, usb, [0x03, 0, 0, 0, 18, 0], 18, true);
	assert.equal(sense.data[12], 0x21, 'LBA out of range');
});

test('a bad CBW stalls the bulk pipes until reset recovery', () => {
	const { mem, usb } = rig(64);
	enumerate(mem, usb);
	assert.equal(td(mem, usb, OUT, 5, 2, new Uint8Array(31)).stalled, false);
	assert.equal(td(mem, usb, IN, 5, 1, null, 13).stalled, true);
	control(mem, usb, 5, [0x21, 0xff, 0, 0, 0, 0, 0, 0], 0); // Bulk-Only Mass Storage Reset
	control(mem, usb, 5, [0x02, 1, 0, 0, 0x81, 0, 0, 0], 0); // CLEAR_FEATURE HALT EP1 IN
	control(mem, usb, 5, [0x02, 1, 0, 0, 0x02, 0, 0, 0], 0); // CLEAR_FEATURE HALT EP2 OUT
	assert.equal(scsi(mem, usb, [0x00, 0, 0, 0, 0, 0], 0, false).status, 0);
});

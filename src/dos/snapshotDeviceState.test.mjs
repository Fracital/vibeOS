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

const { VibeDosMachine } = await import('./vibeDos.ts');
const {
	VBE_DISPI_IOPORT_INDEX,
	VBE_DISPI_IOPORT_DATA,
	VBE_DISPI_INDEX_CURRENT_VBE_MODE,
} = await import('./svga.ts');
const {
	VMMDEV_EVENT_DISPLAY_CHANGE_REQUEST,
	VMMDEV_EVENT_MOUSE_POSITION_CHANGED,
	VMMDEV_REQUEST_HEADER_VERSION,
	VMMDevReq_ReportGuestInfo,
	VMMDevReq_SetMouseStatus,
} = await import('./vboxVmmDev.ts');

function roundTrip(vm1) {
	const vm2 = new VibeDosMachine({ memoryMb: 16 });
	vm2.restoreState(vm1.saveState());
	return vm2;
}

// rewrites the JSON metadata of a VDS1 snapshot, to build the shape older snapshots had
function editMeta(buf, edit) {
	const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	const metaLen = view.getUint32(8, true);
	const meta = JSON.parse(new TextDecoder().decode(buf.subarray(12, 12 + metaLen)));
	edit(meta);
	const metaBytes = new TextEncoder().encode(JSON.stringify(meta));
	const rest = buf.subarray(12 + metaLen);
	const out = new Uint8Array(12 + metaBytes.byteLength + rest.byteLength);
	out.set(buf.subarray(0, 12), 0);
	new DataView(out.buffer).setUint32(8, metaBytes.byteLength, true);
	out.set(metaBytes, 12);
	out.set(rest, 12 + metaBytes.byteLength);
	return out;
}

function vmmRequest(vm, type, size, fill) {
	const req = 0x9000;
	const mem = vm.memory;
	for (let i = 0; i < size; i += 4) mem.writePhys32(req + i, 0);
	mem.writePhys32(req, size);
	mem.writePhys32(req + 4, VMMDEV_REQUEST_HEADER_VERSION);
	mem.writePhys32(req + 8, type);
	fill(mem, req);
	vm.vmmDev.handleRequest(req);
	return mem.readPhys32(req + 12) | 0;
}

test('VBoxVmmDev filter mask, pending events, mouse features and guest info survive a snapshot', () => {
	const vm1 = new VibeDosMachine({ memoryMb: 16 });
	vm1.vmmDev.setGuestFilterMask(VMMDEV_EVENT_DISPLAY_CHANGE_REQUEST | VMMDEV_EVENT_MOUSE_POSITION_CHANGED);
	vm1.requestDisplayResize(1600, 900);
	vm1.vmmDev.setMousePosition(1234, 4321);
	assert.equal(vmmRequest(vm1, VMMDevReq_SetMouseStatus, 28, (m, r) => m.writePhys32(r + 24, 0x11)), 0);
	assert.equal(vmmRequest(vm1, VMMDevReq_ReportGuestInfo, 32, (m, r) => {
		m.writePhys32(r + 24, 0x00010004);
		m.writePhys32(r + 28, 0x00037000);
	}), 0);

	const vm2 = roundTrip(vm1);
	assert.deepEqual(vm2.vmmDev.exportState(), vm1.vmmDev.exportState());
	assert.notEqual(vm2.vmmDev.getPendingHostEvents() & VMMDEV_EVENT_DISPLAY_CHANGE_REQUEST, 0);
	assert.equal(vm2.vmmDev.getGuestInfo().osType, 0x00037000);
	assert.equal(vm2.svga.getPreferredDisplaySize().width, 1600);
	assert.equal(vm2.svga.getPreferredDisplaySize().height, 900);
});

test('Hyper-V MSRs survive and the partition reference counter keeps counting from the captured value', () => {
	const vm1 = new VibeDosMachine({ memoryMb: 16 });
	const hv = vm1.hyperv;
	hv.writeMsr(0x40000000, 0x1234_5678, 0x0001_0400);
	hv.writeMsr(0x40000001, 0x0010_0001, 0);
	hv.writeMsr(0x40000071, 0x0000_00fe, 0x0100_0000);
	hv.writeMsr(0x40000070, 0, 0);
	// a large cycle term stands in for a guest that has been up for a long time
	const before = hv.readTimeRefCount(4_000_000_000);
	const beforeTicks = (BigInt(before.hi) << 32n) | BigInt(before.lo);

	const vm2 = roundTrip(vm1);
	const st1 = vm1.hyperv.exportState();
	const st2 = vm2.hyperv.exportState();
	for (const k of ['guestOsIdLo', 'guestOsIdHi', 'hypercallLo', 'hypercallHi', 'icrLo', 'icrHi', 'eoiCount']) {
		assert.equal(st2[k], st1[k], k);
	}
	const after = vm2.hyperv.readTimeRefCount(0);
	const afterTicks = (BigInt(after.hi) << 32n) | BigInt(after.lo);
	assert.ok(afterTicks > beforeTicks, `reference count went back: ${afterTicks} <= ${beforeTicks}`);
	// it must not stall at +1 per read either (the pre-fix behavior for a fresh wall base)
	const later = vm2.hyperv.readTimeRefCount(1_000_000);
	const laterTicks = (BigInt(later.hi) << 32n) | BigInt(later.lo);
	assert.ok(laterTicks - afterTicks >= 1_000_000n);
});

test('Hyper-V reference TSC and APIC assist pages keep their MSR, scale and armed EOI', () => {
	const vm1 = new VibeDosMachine({ memoryMb: 16 });
	const ram = vm1.memory.ram;
	vm1.hvRefTscPage.recalibrate(2_500_000_000, -12345n, ram);
	vm1.hvRefTscPage.writeMsr(0x0020_0001, 0, ram);
	vm1.hvApicAssistPage.writeMsr(0x0021_0001, 0, ram);
	assert.equal(vm1.hvApicAssistPage.armNoEoi(ram), true);

	const vm2 = roundTrip(vm1);
	assert.deepEqual(vm2.hvRefTscPage.exportState(), vm1.hvRefTscPage.exportState());
	assert.deepEqual(vm2.hvApicAssistPage.exportState(), vm1.hvApicAssistPage.exportState());
	assert.equal(vm2.hvRefTscPage.enabled, true);
	assert.equal(vm2.hvRefTscPage.gpa, 0x0020_0000n);
	assert.equal(vm2.hvRefTscPage.tscOffset, -12345n);
	assert.equal(vm2.hvRefTscPage.computeReferenceTime100ns(10_000_000_000n), vm1.hvRefTscPage.computeReferenceTime100ns(10_000_000_000n));

	// the guest clears NoEOIRequired after resume; the restored page must retire it
	const ram2 = vm2.memory.ram;
	new DataView(ram2.buffer, ram2.byteOffset + 0x0021_0000, 4).setUint32(0, 0, true);
	assert.equal(vm2.hvApicAssistPage.consumeEoiAssist(ram2), true);
});

test('x87 stack, tags, MMX file and AVX upper halves round-trip exactly', () => {
	const vm1 = new VibeDosMachine({ memoryMb: 16 });
	const x = vm1.cpu.x87;
	x.cw = 0x027f;
	x.push(Math.PI);
	x.push(-0);
	x.push(NaN);
	x.push(1e-310);
	x.fip = 0x1234_5678n;
	x.fop = 0x5d9;
	for (let i = 0; i < 64; i++) x.mmBytes[i] = (i * 7) & 0xff;
	for (let i = 0; i < 512; i++) vm1.cpu.ymm.data[i] = (i * 13 + 1) & 0xff;
	for (let i = 0; i < 256; i++) vm1.cpu.xsaveState.ymmHi[i] = (255 - i) & 0xff;

	const vm2 = roundTrip(vm1);
	const y = vm2.cpu.x87;
	for (let i = 0; i < 8; i++) assert.ok(Object.is(y.st[i], x.st[i]) || (Number.isNaN(y.st[i]) && Number.isNaN(x.st[i])), `st${i}`);
	assert.ok(Object.is(y.getSt(2), -0));
	assert.equal(y.top, x.top);
	assert.equal(y.cw, 0x027f);
	assert.equal(y.tw, x.tw);
	assert.equal(y.getStatusWord(), x.getStatusWord());
	assert.equal(y.fip, 0x1234_5678n);
	assert.equal(y.fop, 0x5d9);
	assert.deepEqual(Array.from(y.mmBytes), Array.from(x.mmBytes));
	assert.deepEqual(Array.from(vm2.cpu.ymm.data), Array.from(vm1.cpu.ymm.data));
	assert.deepEqual(Array.from(vm2.cpu.xsaveState.ymmHi), Array.from(vm1.cpu.xsaveState.ymmHi));
});

test('SB16 mid-block DMA, mixer and OPL3 voices resume and render the same samples', () => {
	const vm1 = new VibeDosMachine({ memoryMb: 16 });
	const mem = vm1.memory;
	const sb = 0x220;

	// 8-bit DMA channel 1: 4 KiB ramp at 0x20000, auto-init
	for (let i = 0; i < 4096; i++) mem.ram[0x20000 + i] = (i * 3) & 0xff;
	mem.out8(0x0a, 0x05);
	mem.out8(0x0c, 0);
	mem.out8(0x0b, 0x59);
	mem.out8(0x02, 0x00);
	mem.out8(0x02, 0x00);
	mem.out8(0x83, 0x02);
	mem.out8(0x03, 0xff);
	mem.out8(0x03, 0x0f);
	mem.out8(0x0a, 0x01);

	// mixer: master and voice to distinct levels
	mem.out8(sb + 4, 0x30);
	mem.out8(sb + 5, 0xa0);
	mem.out8(sb + 4, 0x32);
	mem.out8(sb + 5, 0xd0);
	// DSP: rate 11025, 8-bit auto-init block of 2048, speaker on
	for (const b of [0x41, 0x2b, 0x11, 0xc6, 0x00, 0xff, 0x07, 0xd1]) mem.out8(sb + 0x0c, b);

	// OPL3: one held note on channel 0
	const opl = (reg, val) => {
		mem.out8(0x388, reg);
		mem.out8(0x389, val);
	};
	opl(0x20, 0x21);
	opl(0x23, 0x21);
	opl(0x40, 0x10);
	opl(0x43, 0x00);
	opl(0x60, 0xf4);
	opl(0x63, 0xf4);
	opl(0x80, 0x77);
	opl(0x83, 0x77);
	opl(0xa0, 0x98);
	opl(0xb0, 0x31);

	// play into the middle of the first block
	vm1.audio.mixAudioSamples(700, 44100);
	const sbBefore = vm1.audio.sb16.exportState();
	assert.equal(sbBefore.dmaActive, true);
	assert.ok(sbBefore.dmaRemaining > 0 && sbBefore.dmaRemaining < 2048);

	const vm2 = roundTrip(vm1);
	assert.deepEqual(vm2.audio.exportState(), vm1.audio.exportState());
	const a = vm1.audio.mixAudioSamples(2048, 44100);
	const b = vm2.audio.mixAudioSamples(2048, 44100);
	assert.deepEqual(Array.from(b), Array.from(a));
	assert.ok(a.some((s) => s !== 0));
});

test('Bochs SVGA VBE mode number, BAR2 EDID size and hardware cursor survive a snapshot', () => {
	const vm1 = new VibeDosMachine({ memoryMb: 16 });
	vm1.memory.out16(VBE_DISPI_IOPORT_INDEX, VBE_DISPI_INDEX_CURRENT_VBE_MODE);
	vm1.memory.out16(VBE_DISPI_IOPORT_DATA, 0x0118);
	vm1.svga.setPreferredDisplaySize(1366, 768);
	const rgba = new Uint8Array(32 * 32 * 4).map((_, i) => (i * 5) & 0xff);
	vm1.svga.setHardwareCursor(true, 32, 32, 3, 4, rgba);
	vm1.svga.moveHardwareCursor(200, 150);

	const vm2 = roundTrip(vm1);
	vm2.memory.out16(VBE_DISPI_IOPORT_INDEX, VBE_DISPI_INDEX_CURRENT_VBE_MODE);
	assert.equal(vm2.memory.in16(VBE_DISPI_IOPORT_DATA), 0x0118);
	assert.deepEqual(Array.from(vm2.svga.getEdid()), Array.from(vm1.svga.getEdid()));
	const c1 = vm1.svga.getHardwareCursorState();
	const c2 = vm2.svga.getHardwareCursorState();
	for (const k of ['visible', 'x', 'y', 'hotX', 'hotY', 'width', 'height', 'hasBitmap']) assert.equal(c2[k], c1[k], k);
	assert.deepEqual(Array.from(vm2.svga.getHardwareCursorBitmap().rgba), Array.from(rgba));
	assert.equal(vm2.svga.mmioBase, vm1.svga.mmioBase);
});

test('DMA page latch and guest time counters survive a snapshot', () => {
	const vm1 = new VibeDosMachine({ memoryMb: 16 });
	vm1.memory.out8(0x84, 0x5a);
	vm1.memory.out8(0x8c, 0xa5);
	// a halted CPU with nothing pending takes the HLT warp path, which advances both counters
	vm1.cpu.halted = true;
	for (let i = 0; i < 5; i++) vm1.stepFrame(1000);
	const meta1 = vm1.exportMachineMeta();
	assert.ok(meta1.guestTimeNs > 0);

	const vm2 = roundTrip(vm1);
	assert.equal(vm2.memory.in8(0x84), 0x5a);
	assert.equal(vm2.memory.in8(0x8c), 0xa5);
	const meta2 = vm2.exportMachineMeta();
	assert.equal(meta2.guestTimeNs, meta1.guestTimeNs);
	assert.equal(meta2.rtcWarpAccumNs, meta1.rtcWarpAccumNs);
});

test('a snapshot without the 2026-12-11 sections still restores to power-on device state', () => {
	const vm1 = new VibeDosMachine({ memoryMb: 16 });
	vm1.memory.out8(0x84, 0x5a);
	vm1.vmmDev.setGuestFilterMask(0xff);
	vm1.hyperv.writeMsr(0x40000000, 1, 2);
	vm1.cpu.x87.push(2.5);
	vm1.svga.setHardwareCursor(true, 8, 8, 0, 0, new Uint8Array(256));
	const old = editMeta(vm1.saveState(), (meta) => {
		for (const k of ['vmmDev', 'hyperv', 'hvRefTscPage', 'hvApicAssistPage', 'audio']) delete meta[k];
		delete meta.dma.pageLatch;
		delete meta.cpu.x87;
		delete meta.cpu.ymm;
		delete meta.cpu.ymmHi;
		for (const k of ['currentVbeMode', 'mmioBase', 'preferredWidth', 'preferredHeight', 'hwCursor']) delete meta.svga[k];
		delete meta.machine.guestTimeNs;
		delete meta.machine.rtcWarpAccumNs;
	});
	// restore over a machine whose devices hold state, so defaults must come from the restore
	const vm2 = new VibeDosMachine({ memoryMb: 16 });
	vm2.memory.out8(0x84, 0x77);
	vm2.vmmDev.setGuestFilterMask(0x0f);
	vm2.hyperv.writeMsr(0x40000000, 9, 9);
	vm2.cpu.x87.push(1);
	vm2.svga.setHardwareCursor(true, 4, 4, 0, 0, new Uint8Array(64));
	vm2.restoreState(old);
	assert.equal(vm2.memory.in8(0x84), 0);
	assert.equal(vm2.vmmDev.getGuestFilterMask(), 0);
	assert.equal(vm2.hyperv.guestOsIdLo, 0);
	assert.equal(vm2.cpu.x87.tw, 0xffff);
	assert.equal(vm2.svga.getHardwareCursorState().visible, false);
	assert.equal(vm2.exportMachineMeta().guestTimeNs, 0);
});

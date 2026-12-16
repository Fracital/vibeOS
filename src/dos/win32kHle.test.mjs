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

const hle = await import('./guestKernelHle.ts');
const { Win32kHle } = await import('./win32kHle.ts');

const RAM_SIZE = 4 * 1024 * 1024;
const STACK_TOP = 0x3f0000;
const RET_ADDR = 0x7777;
const LFB_BASE = 0xe0000000;

// flat RAM, no paging; the framebuffer sits at LFB_BASE like the Bochs adapter's
class FakeCpu {
	constructor() {
		this.regs = new Uint32Array(8);
		this.eip = 0;
	}
	get is64() {
		return false;
	}
	get cpl() {
		return 0;
	}
	getReg(i) {
		return BigInt(this.regs[i]);
	}
	setReg(i, v) {
		this.regs[i] = Number(v & 0xffffffffn);
	}
	getIp() {
		return BigInt(this.eip);
	}
	setIp(v) {
		this.eip = Number(v & 0xffffffffn);
	}
	reg32(i) {
		return this.regs[i];
	}
	setReg32(i, v) {
		this.regs[i] = v >>> 0;
	}
	ip32() {
		return this.eip;
	}
	setIp32(v) {
		this.eip = v >>> 0;
	}
	translate(va) {
		return Number(va & 0xffffffffn);
	}
	translate32(va) {
		return va >>> 0;
	}
	addCycles() {}
	fsBase() {
		return 0n;
	}
	interruptsEnabled() {
		return false;
	}
	raiseInvalidOpcode() {
		throw new Error('#UD');
	}
}

function fakeLfb(size = 0x100000) {
	const vram = new Uint8Array(size);
	return {
		lfbBase: LFB_BASE,
		vramSize: size,
		vram,
		writes: 0,
		write8(o, v) {
			vram[o] = v;
			this.writes++;
		},
		write32(o, v) {
			new DataView(vram.buffer).setUint32(o, v >>> 0, true);
			this.writes++;
		},
	};
}

function machine() {
	const ram = new Uint8Array(RAM_SIZE);
	const lfb = fakeLfb();
	const host = {
		ram,
		ramSize: ram.length,
		wasmMemory: null,
		isShared: false,
		hasJitPages: false,
		jitCodePages: new Uint8Array(ram.length >>> 12),
		smcVersion: 0,
		onSmcWrite: null,
		readPhysFast8: (a) => (a < ram.length ? ram[a] : lfb.vram[a - LFB_BASE]),
		writePhysFast8: (a, v) => {
			if (a < ram.length) ram[a] = v & 0xff;
			else lfb.vram[a - LFB_BASE] = v & 0xff;
		},
		registerCallback: () => {},
	};
	const traps = new hle.GuestTrapManager(host);
	const w = new Win32kHle(traps, { lfb });
	const cpu = new FakeCpu();
	const ctx = new hle.GuestHleCallContext(traps.mem, () => {});
	const dv = new DataView(ram.buffer);
	// pushes stdcall arguments and a return address, binds the context as a trap would
	const call = (name, args, data = {}) => {
		let sp = STACK_TOP;
		for (let i = args.length - 1; i >= 0; i--) {
			sp -= 4;
			dv.setUint32(sp, args[i] >>> 0, true);
		}
		sp -= 4;
		dv.setUint32(sp, RET_ADDR, true);
		cpu.regs[4] = sp;
		const target = w.targets.get(name).target;
		const trap = { spec: { ...target.spec, name }, data, va: 0x100005n, cr3: 0n, is64: false, stats: { calls: 0 } };
		ctx.bind(cpu, trap);
		return { res: target.spec.handler(ctx), sp };
	};
	return { ram, lfb, w, cpu, ctx, dv, call };
}

test('vSrcAlignCopyMemory copies RAM to VRAM, VRAM to VRAM and overlapping RAM like memmove', () => {
	const m = machine();
	for (let i = 0; i < 5000; i++) m.ram[0x10000 + i] = (i * 7) & 0xff;
	let r = m.call('vSrcAlignCopyMemory', [LFB_BASE + 0x1001, 0x10000, 5000]);
	assert.equal(r.res, 'return');
	assert.equal(m.cpu.eip, RET_ADDR);
	assert.equal(m.cpu.regs[4], r.sp + 4 + 12);
	assert.deepEqual(m.lfb.vram.subarray(0x1001, 0x1001 + 5000), m.ram.subarray(0x10000, 0x10000 + 5000));
	// a scroll: the source overlaps the destination from below
	const before = m.lfb.vram.slice(0x1001, 0x1001 + 5000);
	m.call('vSrcAlignCopyMemory', [LFB_BASE + 0x1001 + 3200, LFB_BASE + 0x1001, 5000]);
	assert.deepEqual(m.lfb.vram.subarray(0x1001 + 3200, 0x1001 + 3200 + 5000), before);
	// overlapping RAM in both directions
	const ref = m.ram.slice(0x10000, 0x10000 + 5000);
	m.call('vSrcAlignCopyMemory', [0x10003, 0x10000, 4000]);
	assert.deepEqual(m.ram.subarray(0x10003, 0x10003 + 4000), ref.subarray(0, 4000));
	const ref2 = m.ram.slice(0x10003, 0x10003 + 4000);
	m.call('vSrcAlignCopyMemory', [0x10000, 0x10003, 4000]);
	assert.deepEqual(m.ram.subarray(0x10000, 0x10000 + 4000), ref2);
	// an unchanged destination is not written through the adapter again
	const writes = m.lfb.writes;
	m.call('vSrcAlignCopyMemory', [LFB_BASE + 0x1001, 0x80000, 0]);
	m.call('vSrcAlignCopyMemory', [LFB_BASE + 0x1001 + 3200, LFB_BASE + 0x1001 + 3200, 64]);
	assert.equal(m.lfb.writes, writes);
});

// the guest loop, transcribed: start pixels, whole source bytes, tail
function opaqueReference(ram, vram, pjSrcIn, srcLeft, deltaSrc, dstOff, dstLeft, dstRight, deltaDst, cy, uF, uB) {
	const ix = srcLeft & 7;
	const cx = dstRight - dstLeft;
	const put = (o, v) => new DataView(vram.buffer).setUint32(o, v >>> 0, true);
	for (let y = 0; y < cy; y++) {
		let s = pjSrcIn + (srcLeft >> 3) + y * deltaSrc;
		let d = dstOff + dstLeft * 4 + y * deltaDst;
		const end = d + cx * 4;
		if (ix) {
			let j = (ram[s++] << ix) & 0xff;
			const st = d + Math.min(cx, 8 - ix) * 4;
			while (d !== st) {
				put(d, j & 0x80 ? uF : uB);
				d += 4;
				j = (j << 1) & 0xff;
			}
		}
		while (end - d >= 32) {
			const j = ram[s++];
			for (let k = 0; k < 8; k++) put(d + 4 * k, (j >> (7 - k)) & 1 ? uF : uB);
			d += 32;
		}
		if (d !== end) {
			let j = ram[s++];
			while (d !== end) {
				put(d, j & 0x80 ? uF : uB);
				d += 4;
				j = (j << 1) & 0xff;
			}
		}
	}
}

test('vSrcOpaqCopyS1D32 matches the guest expansion for every start bit and width', () => {
	const m = machine();
	for (let i = 0; i < 4096; i++) m.ram[0x20000 + i] = (i * 37 + 11) & 0xff;
	const ref = new Uint8Array(m.lfb.vram.length);
	for (const srcLeft of [0, 1, 3, 7, 8, 13]) {
		for (const cx of [1, 2, 7, 8, 9, 15, 33]) {
			m.lfb.vram.fill(0x5a);
			ref.fill(0x5a);
			const args = [0x20000, srcLeft, 16, LFB_BASE + 0x4000, 5, 5 + cx, 3200, 6, 0x00112233, 0x00ffeedd];
			const r = m.call('vSrcOpaqCopyS1D32', [...args, 0]);
			assert.equal(r.res, 'return');
			opaqueReference(m.ram, ref, 0x20000, srcLeft, 16, 0x4000, 5, 5 + cx, 3200, 6, 0x00112233, 0x00ffeedd);
			assert.deepEqual(
				m.lfb.vram.subarray(0x4000, 0x4000 + 3200 * 6),
				ref.subarray(0x4000, 0x4000 + 3200 * 6),
				`srcLeft ${srcLeft} cx ${cx}`
			);
		}
	}
	// an empty rectangle would hang the guest loop, so the host hands it back instead
	assert.equal(m.call('vSrcOpaqCopyS1D32', [0x20000, 0, 16, LFB_BASE, 5, 5, 3200, 1, 0, 0, 0]).res, 'decline');
});

test('ProcessMouseInput records land win32k on the exact pixel at any screen size', () => {
	for (const [w, h] of [
		[800, 600],
		[1024, 768],
		[1280, 720],
		[1366, 768],
	]) {
		for (let x = 0; x < w; x++) {
			const lx = Math.ceil((x * 65536) / w);
			assert.equal(Math.floor((lx * w) / 65536), x, `${w} x=${x}`);
			assert.ok(lx <= 0xffff);
		}
		for (let y = 0; y < h; y++) assert.equal(Math.floor((Math.ceil((y * 65536) / h) * h) / 65536), y);
	}
	const m = machine();
	m.w.hostOwnsMouse = false;
	m.w.pushMouse(400, 300, 0, 0, 800, 600);
	m.w.pushMouse(401, 300, 0, 0, 800, 600);
	m.w.pushMouse(401, 300, 1, 0, 800, 600);
	m.w.pushMouse(500, 310, 1, 0, 800, 600);
	m.w.pushMouse(500, 310, 0, -120, 800, 600);
	// DEVICEINFO: iosb at 0x28, MOUSE_INPUT_DATA[10] at 0x58
	const info = 0x30000;
	m.dv.setInt32(info + 0x28, 0, true);
	m.dv.setUint32(info + 0x2c, 12, true);
	const r = m.call('ProcessMouseInput', [info], { iosb: 0x28, data: 0x58 });
	assert.equal(r.res, 'decline');
	assert.equal(m.dv.getUint32(info + 0x2c, true), 5 * 0x18);
	const rec = (k) => ({
		flags: m.dv.getUint16(info + 0x58 + k * 0x18 + 2, true),
		buttons: m.dv.getUint16(info + 0x58 + k * 0x18 + 4, true),
		data: m.dv.getInt16(info + 0x58 + k * 0x18 + 6, true),
		x: Math.floor((m.dv.getInt32(info + 0x58 + k * 0x18 + 12, true) * 800) / 65536),
		y: Math.floor((m.dv.getInt32(info + 0x58 + k * 0x18 + 16, true) * 600) / 65536),
	});
	// the two moves coalesce; left down, a drag move, left up, then the wheel
	assert.deepEqual(rec(0), { flags: 1, buttons: 0, data: 0, x: 401, y: 300 });
	assert.deepEqual(rec(1), { flags: 1, buttons: 1, data: 0, x: 401, y: 300 });
	assert.deepEqual(rec(2), { flags: 1, buttons: 0, data: 0, x: 500, y: 310 });
	assert.deepEqual(rec(3), { flags: 1, buttons: 2, data: 0, x: 500, y: 310 });
	assert.deepEqual(rec(4), { flags: 1, buttons: 0x400, data: -120, x: 500, y: 310 });
	assert.equal(m.w.pendingMouseRecords(), 0);
});

test('EngSetPointerShape keeps a monochrome pointer on the host and EngMovePointer follows it', () => {
	const m = machine();
	// SURFOBJ for a 32x32 AND/XOR mask (64 rows of 4 bytes): top-left pixel white, next black,
	// next inverted, the rest transparent
	const so = 0x40000;
	const bits = 0x41000;
	m.dv.setUint32(so + 0x10, 32, true);
	m.dv.setUint32(so + 0x14, 64, true);
	m.dv.setUint32(so + 0x20, bits, true);
	m.dv.setInt32(so + 0x24, 4, true);
	m.dv.setUint32(so + 0x2c, 1, true);
	for (let y = 0; y < 32; y++) m.dv.setUint32(bits + y * 4, 0xffffffff, true);
	m.ram[bits] = 0b00111111;
	m.ram[bits + 32 * 4] = 0b10100000;
	const pso = 0x42000;
	m.dv.setUint32(pso + 0x2c, 6, true);
	const r = m.call('EngSetPointerShape', [pso, so, 0, 0, 1, 2, 100, 120, 0, 1]);
	assert.equal(r.res, 'return');
	assert.equal(m.cpu.regs[0], 2);
	const c = m.w.cursorState();
	assert.equal(c.visible, true);
	assert.equal(c.x, 100);
	const s = c.shape;
	assert.deepEqual([s.kind, s.width, s.height, s.hotX, s.hotY, s.empty], ['mono', 32, 32, 1, 2, false]);
	assert.deepEqual([...s.rgba.subarray(0, 12)], [255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255]);
	assert.equal(s.rgba[15], 0);
	assert.equal(s.invert[2], 1);
	m.call('EngMovePointer', [pso, -1, -1, 0]);
	assert.equal(m.w.cursorState().visible, false);
	m.call('EngMovePointer', [pso, 300, 200, 0]);
	assert.deepEqual([m.w.cursorState().visible, m.w.cursorState().x, m.w.cursorState().y], [true, 300, 200]);
	assert.equal(m.w.hardwareCursorBitmap().width, 32);
	// a blank shape (the shipped XP disk's system cursors) is no hardware cursor for the host
	m.ram[bits] = 0xff;
	m.ram[bits + 32 * 4] = 0;
	m.call('EngSetPointerShape', [pso, so, 0, 0, 0, 0, 300, 200, 0, 1]);
	assert.equal(m.w.cursorState().shape.empty, true);
	assert.equal(m.w.hardwareCursorBitmap().visible, false);
});

test('vSrcCopyS32D32Identity scrolls overlapping VRAM rows like the guest row loop', () => {
	const m = machine();
	const pitch = 3200;
	const fill = () => {
		for (let i = 0; i < pitch * 40; i++) m.lfb.vram[i] = (i * 13 + (i >> 9)) & 0xff;
	};
	// reference: the guest's row order with a memmove per row
	const reference = (bi) => {
		const v = m.lfb.vram.slice();
		const back = bi.xDir < 0 ? bi.cx - 1 : 0;
		for (let y = 0; y < bi.cy; y++) {
			const s = bi.pjSrc - LFB_BASE + 4 * (bi.xs - back) + y * bi.dSrc;
			const d = bi.pjDst - LFB_BASE + 4 * (bi.xd - back) + y * bi.dDst;
			v.copyWithin(d, s, s + bi.cx * 4);
		}
		return v;
	};
	const psb = 0x50000;
	for (const bi of [
		// scroll up 3 rows, top down
		{
			pjSrc: LFB_BASE + 3 * pitch,
			pjDst: LFB_BASE,
			xDir: 1,
			cx: 300,
			cy: 30,
			dSrc: pitch,
			dDst: pitch,
			xs: 10,
			xd: 10,
		},
		// scroll down 5 rows, bottom up
		{
			pjSrc: LFB_BASE + 30 * pitch,
			pjDst: LFB_BASE + 35 * pitch,
			xDir: 1,
			cx: 300,
			cy: 30,
			dSrc: -pitch,
			dDst: -pitch,
			xs: 4,
			xd: 4,
		},
		// move right by 7 pixels in the same rows, right to left
		{
			pjSrc: LFB_BASE + 2 * pitch,
			pjDst: LFB_BASE + 2 * pitch,
			xDir: -1,
			cx: 100,
			cy: 10,
			dSrc: pitch,
			dDst: pitch,
			xs: 120,
			xd: 127,
		},
	]) {
		fill();
		const want = reference(bi);
		const dv = m.dv;
		dv.setUint32(psb + 0x04, bi.pjSrc, true);
		dv.setUint32(psb + 0x08, bi.pjDst, true);
		dv.setInt32(psb + 0x0c, bi.xDir, true);
		dv.setInt32(psb + 0x10, bi.cx, true);
		dv.setInt32(psb + 0x14, bi.cy, true);
		dv.setInt32(psb + 0x1c, bi.dSrc, true);
		dv.setInt32(psb + 0x20, bi.dDst, true);
		dv.setInt32(psb + 0x24, bi.xs, true);
		dv.setInt32(psb + 0x2c, bi.xd, true);
		assert.equal(m.call('vSrcCopyS32D32Identity', [psb]).res, 'return');
		assert.deepEqual(m.lfb.vram.subarray(0, pitch * 40), want.subarray(0, pitch * 40));
	}
});

test('ProcessKeyboardInput takes queued keys as records and rings once per batch', () => {
	const m = machine();
	const rings = [];
	m.w.ringKeyboard = (bytes) => rings.push(bytes);
	// 'a' make and break, then right arrow (E0 4D, E0 CD)
	for (const b of [0x1e, 0x9e, 0xe0, 0x4d, 0xe0, 0xcd]) m.w.pushScancode(b);
	assert.deepEqual(rings, [[0x1e]]);
	assert.equal(m.w.pendingKeyRecords(), 4);
	// DEVICEINFO: iosb at 0x28, KEYBOARD_INPUT_DATA[10] at 0x70; the doorbell delivered one record
	const info = 0x30000;
	m.dv.setInt32(info + 0x28, 0, true);
	m.dv.setUint32(info + 0x2c, 12, true);
	assert.equal(m.call('ProcessKeyboardInput', [info], { iosb: 0x28, data: 0x70 }).res, 'decline');
	assert.equal(m.dv.getUint32(info + 0x2c, true), 4 * 12);
	const rec = (k) => [m.dv.getUint16(info + 0x70 + k * 12 + 2, true), m.dv.getUint16(info + 0x70 + k * 12 + 4, true)];
	assert.deepEqual([rec(0), rec(1), rec(2), rec(3)], [[0x1e, 0], [0x1e, 1], [0x4d, 2], [0x4d, 3]]);
	// the next key rings again
	m.w.pushScancode(0x30);
	assert.deepEqual(rings, [[0x1e], [0x30]]);
	// a second doorbell for a batch already delivered hands win32k no records
	m.dv.setUint32(info + 0x2c, 12, true);
	m.call('ProcessKeyboardInput', [info], { iosb: 0x28, data: 0x70 });
	assert.equal(m.dv.getUint32(info + 0x2c, true), 12);
	m.dv.setUint32(info + 0x2c, 12, true);
	m.call('ProcessKeyboardInput', [info], { iosb: 0x28, data: 0x70 });
	assert.equal(m.dv.getUint32(info + 0x2c, true), 0);
});

test('vSrcTranCopyS1D32 writes set bits only', () => {
	const m = machine();
	for (let i = 0; i < 4096; i++) m.ram[0x20000 + i] = (i * 37 + 11) & 0xff;
	for (const srcLeft of [0, 3, 9]) {
		for (const cx of [1, 7, 8, 17]) {
			for (let i = 0; i < 3200 * 6; i++) m.lfb.vram[0x4000 + i] = (i * 5) & 0xff;
			const ref = m.lfb.vram.slice();
			const r = m.call('vSrcTranCopyS1D32', [0x20000, srcLeft, 16, LFB_BASE + 0x4000, 5, 5 + cx, 3200, 6, 0x00112233, 0x00ffeedd, 0]);
			assert.equal(r.res, 'return');
			const dv = new DataView(ref.buffer);
			for (let y = 0; y < 6; y++) {
				for (let i = 0; i < cx; i++) {
					const b = (srcLeft & 7) + i;
					const byte = m.ram[0x20000 + (srcLeft >> 3) + y * 16 + (b >> 3)];
					if ((byte >> (7 - (b & 7))) & 1) dv.setUint32(0x4000 + (5 + i) * 4 + y * 3200, 0x00112233, true);
				}
			}
			assert.deepEqual(m.lfb.vram.subarray(0x4000, 0x4000 + 3200 * 6), ref.subarray(0x4000, 0x4000 + 3200 * 6), `srcLeft ${srcLeft} cx ${cx}`);
		}
	}
});

test('32-bit EngSetPointerShape never falls back to guest software sprite on unconvertible shapes', () => {
	const m = machine();
	// Pass pso = 0 with non-zero psoMask so readPointerShape returns null (unconvertible).
	// Must STILL return SPS_ACCEPT_NOEXCLUDE (2) so win32k.sys never draws a ghost cursor!
	const rSet = m.call('EngSetPointerShape', [0, 0x20000, 0, 0, 4, 4, 250, 180, 0, 0]);
	assert.equal(rSet.res, 'return');
	assert.equal(m.cpu.regs[0], 2, 'must return SPS_ACCEPT_NOEXCLUDE (2)');
	assert.equal(m.w.cursorState().shape, null);
	assert.equal(m.w.hardwareCursorBitmap().visible, false);

	// Subsequent EngMovePointer must be swallowed by the host (never declined to guest sprite).
	const rMove = m.call('EngMovePointer', [0, 310, 220, 0]);
	assert.equal(rMove.res, 'return');
	assert.equal(m.cpu.regs[0], 0);
	assert.equal(m.w.cursorState().x, 310);
	assert.equal(m.w.cursorState().y, 220);
	assert.equal(m.w.cursorState().visible, true);

	// Hiding pointer (x = -1) hides host cursor and still returns 0.
	const rHide = m.call('EngMovePointer', [0, 0xffffffff, 0, 0]);
	assert.equal(rHide.res, 'return');
	assert.equal(m.w.cursorState().visible, false);
});

test('64-bit win32k EngSetPointerShape and EngMovePointer traps suppress guest software cursor across win32k modules', async () => {
	const hle64 = await import('./guestKernelHle64.ts');
	const ram = new hle64.FlatGuestRam64(64 * 1024);
	const kernel = new hle64.GuestKernelHle64(ram);

	for (const modName of ['win32k.sys', 'win32kfull.sys', 'win32kbase.sys']) {
		const setSpec = kernel.getSpec(modName, 'EngSetPointerShape');
		const moveSpec = kernel.getSpec(modName, 'EngMovePointer');
		assert.ok(setSpec, `${modName}!EngSetPointerShape must be registered`);
		assert.ok(moveSpec, `${modName}!EngMovePointer must be registered`);

		const cpu = new hle64.MockCpu64({ cpl: 0, cr3: 0n });
		const walker = new hle64.GuestPageWalker64(ram, 0n);
		// Mock ctx with MS x64 fastcall register/stack args.
		const fakeTrap = {
			key: `${modName}!EngSetPointerShape`,
			moduleName: modName,
			exportName: 'EngSetPointerShape',
			va: 0xfffff80000010000n,
			pa: 0n,
			originalBytes: new Uint8Array([0x90]),
			trapBytes: new Uint8Array([0x0f, 0x0b]),
			handler: setSpec.handler,
			userMode: false,
			active: true,
			stats: { hits: 0, declines: 0, retries: 0, savedUs: 0 },
		};
		const ctx = new hle64.Hle64CallContext(cpu, walker, fakeTrap);
		// Arg 0..3 in RCX, RDX, R8, R9; set psoMask (RDX) non-zero.
		cpu.setReg(hle64.REG64.RCX, 0x1000n);
		cpu.setReg(hle64.REG64.RDX, 0x2000n);
		cpu.setReg(hle64.REG64.R8, 0n);
		cpu.setReg(hle64.REG64.R9, 0n);

		const setAction = setSpec.handler(ctx);
		assert.deepEqual(setAction, { kind: 'return', value: 2n }, `${modName}!EngSetPointerShape must return SPS_ACCEPT_NOEXCLUDE (2n)`);

		// EngMovePointer(pso, x=412, y=288, prcl)
		cpu.setReg(hle64.REG64.RCX, 0x1000n);
		cpu.setReg(hle64.REG64.RDX, 412n);
		cpu.setReg(hle64.REG64.R8, 288n);
		cpu.setReg(hle64.REG64.R9, 0n);
		const moveAction = moveSpec.handler(ctx);
		assert.deepEqual(moveAction, { kind: 'return', value: 0n }, `${modName}!EngMovePointer must return 0n`);
		const st = kernel.getCursorState64();
		assert.equal(st.visible, true);
		assert.equal(st.x, 412);
		assert.equal(st.y, 288);
	}
});

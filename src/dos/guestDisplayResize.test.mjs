import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	GuestDisplayResizer,
	applyDynamicModePatches,
	scanGuestDynamicModes,
	updateNt4DmSlots,
} = await import('./guestDisplayResize.ts');
const {
	SVGA_LFB_BASE,
	VBE_DYNAMIC_MODE_32BPP,
	VBE_DYNAMIC_MODE_32BPP_ALT,
	BochsSvga,
} = await import('./svga.ts');
const { PcBios, VBE_MODES } = await import('./bios.ts');
const { DosMemory } = await import('./memory.ts');
const { VgaController } = await import('./vga.ts');
const { Cpu16 } = await import('./cpu16.ts');

function w16(ram, pa, v) {
	ram[pa] = v & 0xFF;
	ram[pa + 1] = (v >>> 8) & 0xFF;
}

function w32(ram, pa, v) {
	ram[pa] = v & 0xFF;
	ram[pa + 1] = (v >>> 8) & 0xFF;
	ram[pa + 2] = (v >>> 16) & 0xFF;
	ram[pa + 3] = (v >>> 24) & 0xFF;
}

function r16(ram, pa) {
	return ram[pa] | (ram[pa + 1] << 8);
}

function r32(ram, pa) {
	return (ram[pa] | (ram[pa + 1] << 8) | (ram[pa + 2] << 16) | (ram[pa + 3] << 24)) >>> 0;
}

function writeNt4ModeInfo(ram, pa, w, h, lfbBase = SVGA_LFB_BASE) {
	const pitch = w * 4;
	w16(ram, pa + 0x10, pitch);
	w16(ram, pa + 0x12, w);
	w16(ram, pa + 0x14, h);
	ram[pa + 0x18] = 1; // planes
	ram[pa + 0x19] = 32; // bpp
	w32(ram, pa + 0x28, lfbBase);
	w16(ram, pa + 0x32, pitch);
}

function writeFramebufDevmode(ram, pa, w, h, bpp = 32) {
	const name = 'framebuf\0';
	for (let i = 0; i < name.length; i++) {
		w16(ram, pa + i * 2, name.charCodeAt(i));
	}
	w16(ram, pa + 68, 220); // dmSize
	w32(ram, pa + 72, 0x001C_0000); // dmFields = DM_BITSPERPEL | DM_PELSWIDTH | DM_PELSHEIGHT
	w32(ram, pa + 168, bpp); // dmBitsPerPel
	w32(ram, pa + 172, w); // dmPelsWidth
	w32(ram, pa + 176, h); // dmPelsHeight
}

function buildNt4VbempRam() {
	const ram = new Uint8Array(0x40_0000);
	const mnBase = 0x12_0000;
	const modeNums = [
		0x4101, 0x4103, 0x4105, 0x4111, 0x4112, 0x4114,
		0x4115, 0x4117, 0x4118, 0x4140, 0x4141, 0x4142,
	];
	for (let i = 0; i < modeNums.length; i++) {
		w16(ram, mnBase + i * 2, modeNums[i]);
	}
	// Place the first mode info so its +0x28 LFB field (0xE0000000 LE) straddles a 4 KiB page boundary.
	const miBase = 0x13_0FD6;
	writeNt4ModeInfo(ram, miBase, 640, 480);
	writeNt4ModeInfo(ram, miBase + 0xFF, 800, 600);
	writeNt4ModeInfo(ram, miBase + 0x1FE, 1024, 768);

	// 4 cached "framebuf" DEVMODEW copies at initial 1024x768x32, matching real winnt4.vds.br.
	const dmAddrs = [0x18_0000, 0x19_0000, 0x1A_0000, 0x1B_0000];
	for (const addr of dmAddrs) {
		writeFramebufDevmode(ram, addr, 1024, 768, 32);
	}
	return { ram, mn9: mnBase + 18, mn10: mnBase + 20, mi0: miBase, mi1: miBase + 0xFF, dmAddrs };
}

test('NT 4.0 vbemp dynamic slot alternation restores inactive slot and avoids 0x4161 alias on 912x684 -> 816x612 -> 1280x720', () => {
	const { ram, mn9, mn10, mi0, mi1, dmAddrs } = buildNt4VbempRam();
	const cache = scanGuestDynamicModes(ram, SVGA_LFB_BASE);
	assert.deepEqual(cache.vbempNt4Pair, [
		[mi0, mn9],
		[mi1, mn10],
	]);
	assert.deepEqual(cache.nt4OrigMn, [0x4140, 0x4141]);

	// Resize #1: 1024x768 -> 912x684 (slot 0 -> 0x4161, slot 1 stays 0x4141).
	updateNt4DmSlots(ram, cache, [1024, 768]);
	assert.deepEqual(cache.initialNt4Dim, [1024, 768]);
	assert.equal(cache.nt4SlotParity, 0);
	applyDynamicModePatches(ram, cache, 912, 684, 16 << 20);
	assert.equal(r16(ram, mn9), 0x4000 | VBE_DYNAMIC_MODE_32BPP);
	assert.equal(r16(ram, mn10), 0x4141);
	assert.equal(r16(ram, mi0 + 0x10), 912 * 4);
	assert.equal(r16(ram, mi0 + 0x32), 912 * 4);
	assert.equal(r16(ram, mi0 + 0x12), 912);
	assert.equal(r16(ram, mi0 + 0x14), 684);

	// Guest switches to 912x684.
	cache.lastNt4Dim = [912, 684];

	// Resize #2: 912x684 -> 816x612 (slot 1 -> 0x4162, slot 0 restored to 0x4140 so no 0x4161 alias!).
	updateNt4DmSlots(ram, cache, [912, 684]);
	assert.equal(cache.nt4SlotParity, 1);
	assert.equal(cache.nt4DmSlot[1], dmAddrs[0]);
	assert.deepEqual(cache.nt4DmExtra[1], dmAddrs.slice(1));
	applyDynamicModePatches(ram, cache, 816, 612, 16 << 20);
	assert.equal(r16(ram, mn9), 0x4140);
	assert.equal(r16(ram, mn10), 0x4000 | VBE_DYNAMIC_MODE_32BPP_ALT);
	assert.notEqual(r16(ram, mn9), r16(ram, mn10));
	assert.equal(r16(ram, mi1 + 0x10), 816 * 4);
	assert.equal(r16(ram, mi1 + 0x32), 816 * 4);
	assert.equal(r16(ram, mi1 + 0x12), 816);
	assert.equal(r16(ram, mi1 + 0x14), 612);
	for (const addr of dmAddrs) {
		assert.equal(r32(ram, addr + 172), 816);
		assert.equal(r32(ram, addr + 176), 612);
	}

	// Guest switches to 816x612.
	cache.lastNt4Dim = [816, 612];

	// Resize #3: 816x612 -> 1280x720 (slot 0 -> 0x4161, slot 1 restored to 0x4141).
	updateNt4DmSlots(ram, cache, [816, 612]);
	assert.equal(cache.nt4SlotParity, 0);
	applyDynamicModePatches(ram, cache, 1280, 720, 16 << 20);
	assert.equal(r16(ram, mn9), 0x4000 | VBE_DYNAMIC_MODE_32BPP);
	assert.equal(r16(ram, mn10), 0x4141);
	assert.equal(r16(ram, mi0 + 0x10), 1280 * 4);
	assert.equal(r16(ram, mi0 + 0x32), 1280 * 4);
	assert.equal(r16(ram, mi0 + 0x12), 1280);
	assert.equal(r16(ram, mi0 + 0x14), 720);
});

test('PcBios INT 10h resolves dynamic alternate mode 0x0162 with matching SVGA pitch for 816x612 and 912x684', () => {
	assert.ok(VBE_MODES.some((m) => m.mode === VBE_DYNAMIC_MODE_32BPP_ALT && m.bpp === 32));

	const memory = new DosMemory(4 << 20);
	const vga = new VgaController(memory);
	const svga = new BochsSvga();
	svga.attachToMemory(memory);
	const bios = new PcBios(memory, vga);
	bios.setSvga(svga);
	const cpu = new Cpu16(memory);

	for (const [w, h] of [[912, 684], [816, 612], [1280, 720]]) {
		svga.setPreferredDisplaySize(w, h);
		cpu.reset();
		cpu.es = 0x2000;
		cpu.di = 0x0000;
		cpu.ax = 0x4F01;
		cpu.cx = VBE_DYNAMIC_MODE_32BPP_ALT;
		bios.handleInt10(cpu);
		assert.equal(cpu.ax, 0x004F);
		const buf = 0x20000;
		assert.equal(r16(memory.ram, buf + 0x10), w * 4);
		assert.equal(r16(memory.ram, buf + 0x12), w);
		assert.equal(r16(memory.ram, buf + 0x14), h);
		assert.equal(r16(memory.ram, buf + 0x32), w * 4);
		assert.equal(memory.ram[buf + 0x19], 32);

		cpu.ax = 0x4F02;
		cpu.bx = 0x4000 | VBE_DYNAMIC_MODE_32BPP_ALT;
		bios.handleInt10(cpu);
		assert.equal(cpu.ax, 0x004F);
		const mode = svga.getMode();
		assert.equal(mode.width, w);
		assert.equal(mode.height, h);
		assert.equal(mode.virtWidth, w);
		assert.equal(mode.bpp, 32);
	}
});

test('GuestDisplayResizer defers svga.setPreferredDisplaySize while ChangeDisplaySettings is in-flight', () => {
	const memory = new DosMemory(4 << 20);
	const svga = new BochsSvga();
	svga.attachToMemory(memory);
	svga.setPreferredDisplaySize(912, 684);
	// Enable SVGA at 1024x768x32 so request() accepts resize calls.
	svga.out16(0x01CE, 1); svga.out16(0x01CF, 1024);
	svga.out16(0x01CE, 2); svga.out16(0x01CF, 768);
	svga.out16(0x01CE, 3); svga.out16(0x01CF, 32);
	svga.out16(0x01CE, 4); svga.out16(0x01CF, 0x41);
	const cpu = new Cpu16(memory);
	cpu.mmu.cr0 = 0x8000_0001;
	const machine = {
		cpu,
		svga,
		memory,
		vmmDev: { getGuestFilterMask: () => 0, setDisplayChangeRequest: () => {} },
		displayResizer: null,
		displayResizer64: { isActive: () => false, request: () => {} },
	};
	const resizer = new GuestDisplayResizer();
	machine.displayResizer = resizer;
	assert.equal(resizer.isInFlight(), false);

	// Simulate an in-flight 912x684 ChangeDisplaySettings call while 816x612 arrives.
	resizer.inFlight = {
		requestedWidth: 912,
		requestedHeight: 684,
		width: 912,
		height: 684,
		bpp: 32,
		prevXres: 1024,
		prevYres: 768,
		shellState: null,
	};
	assert.equal(resizer.isInFlight(), true);

	resizer.request(machine, 816, 612, 32);
	// While in-flight, preferred display size MUST stay 912x684 so INT 10h matches vbemp slot.
	assert.deepEqual(svga.getPreferredDisplaySize(), { width: 912, height: 684 });
	assert.equal(resizer.pending.needsModePatch, true);

	// Once inFlight completes, poll() updates preferredDisplaySize atomically with mode patch.
	resizer.inFlight = null;
	resizer.sincePoll = 10_000_000;
	resizer.poll(machine, 10_000_000);
	assert.deepEqual(svga.getPreferredDisplaySize(), { width: 816, height: 612 });
	assert.equal(resizer.pending.needsModePatch, false);
});

test('NT 4.0 applyDynamicModePatches skips active DEVMODEW mutated to curSvga', () => {
	const { ram, dmAddrs } = buildNt4VbempRam();
	const cache = scanGuestDynamicModes(ram, SVGA_LFB_BASE);
	// Match winnt4 state after Resize #1 (912x684) and Resize #2 (816x612):
	// slot 0 owns dmAddrs[0] and dmAddrs[1], win32k.sys mutated dmAddrs[0] in place
	// to active curSvga (816x612), while dmAddrs[1] still holds 912x684.
	cache.nt4SlotParity = 0;
	cache.nt4DmSlot[0] = dmAddrs[0];
	cache.nt4DmExtra[0] = [dmAddrs[1]];
	w32(ram, dmAddrs[0] + 172, 816);
	w32(ram, dmAddrs[0] + 176, 612);
	w32(ram, dmAddrs[1] + 172, 912);
	w32(ram, dmAddrs[1] + 176, 684);

	applyDynamicModePatches(ram, cache, 1280, 720, 16 << 20, [816, 612]);

	// Active DEVMODEW matching curSvga must remain 816x612 so ChangeDisplaySettings
	// does not treat 1280x720 as Requested == Current (no-op).
	assert.equal(r32(ram, dmAddrs[0] + 172), 816);
	assert.equal(r32(ram, dmAddrs[0] + 176), 612);
	assert.equal(r32(ram, dmAddrs[1] + 172), 1280);
	assert.equal(r32(ram, dmAddrs[1] + 176), 720);
});

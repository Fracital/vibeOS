import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GuestDisplayResizer64, inspectUser32Pe64, translateVa64 } from './guestDisplayResize64.ts';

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

function w64(ram, pa, v) {
	w32(ram, pa, Number(v & 0xFFFFFFFFn));
	w32(ram, pa + 4, Number((v >> 32n) & 0xFFFFFFFFn));
}

function writeCstr(ram, pa, s) {
	for (let i = 0; i < s.length; i++) ram[pa + i] = s.charCodeAt(i);
	ram[pa + s.length] = 0;
}

function buildMappedPe64Rig() {
	const ram = new Uint8Array(0x40000);
	const pml4 = 0x1000;
	const pdpt = 0x2000;
	const pd = 0x3000;
	const pt = 0x4000;

	const user32Base = 0x7FF80000n;
	const stackBase = 0x7FF82000n; // 4KB writable stack page at VA +0x2000 -> PA 0x8000
	const stackPa = 0x8000;
	const imgPa0 = 0x6000;
	const imgPa1 = 0x7000;

	// Map PML4/PDPT/PD/PT for 0x7FF80000..0x7FF82FFF
	w64(ram, pml4 + Number((user32Base >> 39n) & 0x1FFn) * 8, BigInt(pdpt | 3));
	w64(ram, pdpt + Number((user32Base >> 30n) & 0x1FFn) * 8, BigInt(pd | 3));
	w64(ram, pd + Number((user32Base >> 21n) & 0x1FFn) * 8, BigInt(pt | 3));
	w64(ram, pt + Number((user32Base >> 12n) & 0x1FFn) * 8, BigInt(imgPa0 | 3));
	w64(ram, pt + Number(((user32Base + 0x1000n) >> 12n) & 0x1FFn) * 8, BigInt(imgPa1 | 3));
	w64(ram, pt + Number((stackBase >> 12n) & 0x1FFn) * 8, BigInt(stackPa | 3));

	// Minimal PE32+ USER32.dll header at imgPa0
	w16(ram, imgPa0, 0x5A4D);
	w32(ram, imgPa0 + 0x3C, 0x80);
	const pe = imgPa0 + 0x80;
	w32(ram, pe, 0x00004550);
	const opt = pe + 24;
	w16(ram, opt, 0x020B); // PE32+
	w32(ram, opt + 112, 0x200); // ExportDir RVA
	w32(ram, opt + 116, 0x200);

	// Export directory at RVA 0x200
	const exp = imgPa0 + 0x200;
	w32(ram, exp + 12, 0x300); // Name RVA
	writeCstr(ram, imgPa0 + 0x300, 'USER32.dll');
	w32(ram, exp + 24, 2); // NumberOfNames
	w32(ram, exp + 28, 0x240); // AddressOfFunctions
	w32(ram, exp + 32, 0x250); // AddressOfNames
	w32(ram, exp + 36, 0x260); // AddressOfNameOrdinals

	// Functions: [0] ChangeDisplaySettingsW -> RVA 0x1000, [1] GetMessageW -> RVA 0x1020
	w32(ram, imgPa0 + 0x240, 0x1000);
	w32(ram, imgPa0 + 0x244, 0x1020);
	w32(ram, imgPa0 + 0x250, 0x320);
	w32(ram, imgPa0 + 0x254, 0x340);
	w16(ram, imgPa0 + 0x260, 0);
	w16(ram, imgPa0 + 0x262, 1);
	writeCstr(ram, imgPa0 + 0x320, 'ChangeDisplaySettingsW');
	writeCstr(ram, imgPa0 + 0x340, 'GetMessageW');

	// .text page at imgPa1 (RVA 0x1000): GetMessageW prologue + INT3 slack at +0x100
	ram[imgPa1 + 0x20] = 0x48;
	ram[imgPa1 + 0x21] = 0x89;
	ram[imgPa1 + 0x22] = 0x5C;
	ram[imgPa1 + 0x100] = 0xCC;
	ram[imgPa1 + 0x101] = 0xCC;
	ram[imgPa1 + 0x102] = 0xCC;
	ram[imgPa1 + 0x103] = 0xCC;

	return { ram, cr3: BigInt(pml4), user32Base, stackBase, imgPa1 };
}

test('translateVa64 walks 4-level PML4 tables for 4KB and 2MB pages', () => {
	const { ram, cr3, user32Base } = buildMappedPe64Rig();
	assert.equal(translateVa64(ram, cr3, user32Base), 0x6000);
	assert.equal(translateVa64(ram, cr3, user32Base + 0x1020n), 0x7020);
	assert.equal(translateVa64(ram, cr3, 0x12345000n), -1);
});

test('GuestDisplayResizer64 discovers PE32+ USER32.dll, arms FE 38 C1, calls ChangeDisplaySettingsW with x64 ABI, and restores cleanly', () => {
	const { ram, cr3, user32Base, stackBase, imgPa1 } = buildMappedPe64Rig();
	const target = inspectUser32Pe64(ram, cr3, user32Base);
	assert.ok(target);
	assert.equal(target.changeVa, user32Base + 0x1000n);
	assert.equal(target.hooks[0].va, user32Base + 0x1020n);
	assert.equal(target.retVa, user32Base + 0x1100n);

	const regs = new BigUint64Array(16);
	regs[0] = 0x1111n;
	regs[1] = 0x2222n;
	regs[2] = 0x3333n;
	regs[4] = stackBase + 0x800n; // RSP inside writable page
	const invalidated = [];
	const cpu = {
		cpl: 3,
		isLongMode64: () => true,
		x64: {
			cr3,
			rip: 0n,
			rflags: 0x246n | (1n << 10n), // DF set
			regs,
			msr: { gsBase: 0n },
			jit: { invalidateCodePageNum: (pg) => invalidated.push(pg) },
		},
	};
	const machine = { cpu, memory: { ram } };

	const resizer = new GuestDisplayResizer64();
	resizer['target'] = target;
	resizer.request(machine, 1280, 720, 32);
	resizer.poll(machine, 10000);

	// Entry hook patched to FE 38 C1 and JIT page invalidated.
	assert.deepEqual(Array.from(ram.subarray(imgPa1 + 0x20, imgPa1 + 0x23)), [0xFE, 0x38, 0xC1]);
	assert.ok(invalidated.includes(imgPa1 >>> 12));

	// Simulate hitting FE 38 C1 (x64.ts advances RIP by 2 after 0xFE, so rip = trapVa + 3).
	const trapVa = user32Base + 0x1020n;
	cpu.x64.rip = trapVa + 3n;
	assert.equal(resizer.onEntryTrap(cpu, machine), true);

	// Microsoft x64 ABI checks: RCX=devmodeVa, RDX=0, RSP % 16 === 8, DF cleared, RIP=ChangeDisplaySettingsW.
	assert.equal(cpu.x64.rip, target.changeVa);
	assert.equal(cpu.x64.regs[2], 0n);
	assert.equal(cpu.x64.regs[4] & 0xFn, 8n);
	assert.equal(cpu.x64.rflags & (1n << 10n), 0n);

	// DEVMODEW fields at RCX: dmSize=220, dmPelsWidth=1280, dmPelsHeight=720, dmBitsPerPel=32.
	const dmPa = translateVa64(ram, cr3, cpu.x64.regs[1]);
	const dv = new DataView(ram.buffer, dmPa, 220);
	assert.equal(dv.getUint16(68, true), 220);
	assert.equal(dv.getUint32(168, true), 32);
	assert.equal(dv.getUint32(172, true), 1280);
	assert.equal(dv.getUint32(176, true), 720);

	// Entry hook restored and return trampoline patched to FE 38 C2.
	assert.deepEqual(Array.from(ram.subarray(imgPa1 + 0x20, imgPa1 + 0x23)), [0x48, 0x89, 0x5C]);
	assert.deepEqual(Array.from(ram.subarray(imgPa1 + 0x100, imgPa1 + 0x103)), [0xFE, 0x38, 0xC2]);

	// Simulate ChangeDisplaySettingsW returning DISP_CHANGE_SUCCESSFUL (0) to retVa.
	cpu.x64.regs[0] = 0n;
	assert.equal(resizer.onRetTrap(cpu, machine), true);
	assert.equal(cpu.x64.rip, trapVa);
	assert.equal(cpu.x64.regs[0], 0x1111n);
	assert.equal(cpu.x64.regs[1], 0x2222n);
	assert.equal(cpu.x64.regs[4], stackBase + 0x800n);
	assert.equal(resizer.isActive(), false);
	assert.deepEqual(Array.from(ram.subarray(imgPa1 + 0x100, imgPa1 + 0x103)), [0xCC, 0xCC, 0xCC]);
});

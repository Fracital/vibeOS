import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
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
	ABD64_CBSIZE,
	ABD64_LPARAM,
	ABD64_RC,
	ABD64_SIZE,
	ABD64_UEDGE,
	ABE64_TOP,
	ABM64_GETAUTOHIDEBAR,
	ABM64_GETSTATE,
	ABM64_GETTASKBARPOS,
	ABM64_NEW,
	ABM64_SETPOS,
	ABM64_SETSTATE,
	ABS64_ALWAYSONTOP,
	ABS64_AUTOHIDE,
	DEFAULT_QPC_FREQUENCY_HZ,
	DWM64_DEFAULT_COLORIZATION_COLOR,
	DWMWA64_NCRENDERING_ENABLED,
	DWMWA64_USE_IMMERSIVE_DARK_MODE,
	E_INVALIDARG_64,
	FlatGuestRam64,
	GuestKernelHle64,
	GuestPageWalker64,
	IMAGE_DOS_SIGNATURE,
	IMAGE_NT_OPTIONAL_HDR64_MAGIC,
	IMAGE_NT_SIGNATURE,
	IMAGE_SCN_MEM_EXECUTE,
	MockCpu64,
	NID64_CBSIZE,
	NID64_UFLAGS,
	NID64_W_DWINFOFLAGS,
	NID64_W_SZINFO,
	NID64_W_SZINFOTITLE,
	NID64_W_V2_SIZE,
	NIF64_ICON,
	NIF64_INFO,
	NIF64_REALTIME,
	NIF64_TIP,
	NIM64_ADD,
	NIM64_MODIFY,
	PAGE_SIZE_1G,
	PAGE_SIZE_2M,
	PAGE_SIZE_4K,
	REG64,
	S_OK_64,
	STATUS_SUCCESS,
	TRAP_OPCODE_INT3_NOP,
	TRAP_OPCODE_UD2,
	isCanonicalAddress64,
	parsePe64Header,
	resolvePe64Export,
	resolvePe64Exports,
} = await import('./guestKernelHle64.ts');

const PTE_P = 0x1n;
const PTE_RW = 0x2n;
const PTE_US = 0x4n;
const PTE_PS = 0x80n;

function writeU64Phys(ram, pa, value) {
	ram.view.setBigUint64(Number(pa), value, true);
}

// Helper that allocates 4 KiB page tables out of a FlatGuestRam64 and maps 4K, 2M, or 1G pages.
class PageTableBuilder64 {
	constructor(ram, cr3 = 0x1000n) {
		this.ram = ram;
		this.cr3 = cr3;
		this.nextTablePa = cr3 + 0x1000n;
	}

	allocTable() {
		const pa = this.nextTablePa;
		this.nextTablePa += 0x1000n;
		return pa;
	}

	ensureEntry(tablePa, index, flags) {
		const entryPa = tablePa + index * 8n;
		const existing = this.ram.view.getBigUint64(Number(entryPa), true);
		if ((existing & PTE_P) !== 0n) {
			return existing & 0x000FFFFFFFFFF000n;
		}
		const child = this.allocTable();
		writeU64Phys(this.ram, entryPa, child | flags);
		return child;
	}

	map4K(va, pa, flags = PTE_P | PTE_RW | PTE_US) {
		const pml4Idx = (va >> 39n) & 0x1FFn;
		const pdptIdx = (va >> 30n) & 0x1FFn;
		const pdIdx = (va >> 21n) & 0x1FFn;
		const ptIdx = (va >> 12n) & 0x1FFn;
		const pdpt = this.ensureEntry(this.cr3, pml4Idx, PTE_P | PTE_RW | PTE_US);
		const pd = this.ensureEntry(pdpt, pdptIdx, PTE_P | PTE_RW | PTE_US);
		const pt = this.ensureEntry(pd, pdIdx, PTE_P | PTE_RW | PTE_US);
		writeU64Phys(this.ram, pt + ptIdx * 8n, (pa & 0x000FFFFFFFFFF000n) | flags);
	}

	map2M(va, pa, flags = PTE_P | PTE_RW | PTE_US) {
		const pml4Idx = (va >> 39n) & 0x1FFn;
		const pdptIdx = (va >> 30n) & 0x1FFn;
		const pdIdx = (va >> 21n) & 0x1FFn;
		const pdpt = this.ensureEntry(this.cr3, pml4Idx, PTE_P | PTE_RW | PTE_US);
		const pd = this.ensureEntry(pdpt, pdptIdx, PTE_P | PTE_RW | PTE_US);
		writeU64Phys(this.ram, pd + pdIdx * 8n, (pa & 0x000FFFFFFFE00000n) | flags | PTE_PS);
	}

	map1G(va, pa, flags = PTE_P | PTE_RW) {
		const pml4Idx = (va >> 39n) & 0x1FFn;
		const pdptIdx = (va >> 30n) & 0x1FFn;
		const pdpt = this.ensureEntry(this.cr3, pml4Idx, PTE_P | PTE_RW | PTE_US);
		writeU64Phys(this.ram, pdpt + pdptIdx * 8n, (pa & 0x000FFFFFC0000000n) | flags | PTE_PS);
	}
}

// Builds a minimal PE32+ image in guest virtual memory with an executable .text section and
// an .edata export directory.
function writeSyntheticPe64(walker, imageBase, moduleName, exportsList) {
	const image = new Uint8Array(0x4000);
	const view = new DataView(image.buffer);

	// DOS header
	view.setUint16(0, IMAGE_DOS_SIGNATURE, true);
	const eLfanew = 0x80;
	view.setUint32(0x3C, eLfanew, true);

	// NT64 header
	view.setUint32(eLfanew, IMAGE_NT_SIGNATURE, true);
	view.setUint16(eLfanew + 4, 0x8664, true); // AMD64
	view.setUint16(eLfanew + 6, 2, true); // 2 sections: .text, .edata
	const optSize = 0xF0;
	view.setUint16(eLfanew + 20, optSize, true);

	// OptionalHeader64
	const opt = eLfanew + 24;
	view.setUint16(opt, IMAGE_NT_OPTIONAL_HDR64_MAGIC, true);
	view.setUint32(opt + 56, 0x4000, true); // SizeOfImage
	view.setUint32(opt + 108, 16, true); // NumberOfRvaAndSizes
	// IMAGE_DIRECTORY_ENTRY_EXPORT at RVA 0x2000, size 0x1000
	view.setUint32(opt + 112, 0x2000, true);
	view.setUint32(opt + 116, 0x1000, true);

	// Section 0: .text (RVA 0x1000, size 0x1000, executable)
	const sec0 = opt + optSize;
	image.set(Buffer.from('.text\0\0\0'), sec0);
	view.setUint32(sec0 + 8, 0x1000, true);
	view.setUint32(sec0 + 12, 0x1000, true);
	view.setUint32(sec0 + 16, 0x1000, true);
	view.setUint32(sec0 + 20, 0x1000, true);
	view.setUint32(sec0 + 36, IMAGE_SCN_MEM_EXECUTE | 0x40000020, true);

	// Section 1: .edata (RVA 0x2000, size 0x1000, read-only)
	const sec1 = sec0 + 40;
	image.set(Buffer.from('.edata\0\0'), sec1);
	view.setUint32(sec1 + 8, 0x1000, true);
	view.setUint32(sec1 + 12, 0x2000, true);
	view.setUint32(sec1 + 16, 0x1000, true);
	view.setUint32(sec1 + 20, 0x2000, true);
	view.setUint32(sec1 + 36, 0x40000040, true);

	// Export directory at 0x2000
	const expDir = 0x2000;
	const n = exportsList.length;
	const funcsRva = 0x2040;
	const namesRva = 0x2100;
	const ordsRva = 0x21C0;
	let strCursor = 0x2240;

	const writeCstr = (text) => {
		const rva = strCursor;
		for (let i = 0; i < text.length; i++) {
			image[strCursor++] = text.charCodeAt(i);
		}
		image[strCursor++] = 0;
		return rva;
	};

	const modNameRva = writeCstr(moduleName);
	view.setUint32(expDir + 12, modNameRva, true);
	view.setUint32(expDir + 16, 1, true); // Base ordinal
	view.setUint32(expDir + 20, n, true); // NumberOfFunctions
	view.setUint32(expDir + 24, n, true); // NumberOfNames
	view.setUint32(expDir + 28, funcsRva, true);
	view.setUint32(expDir + 32, namesRva, true);
	view.setUint32(expDir + 36, ordsRva, true);

	for (let i = 0; i < n; i++) {
		const item = exportsList[i];
		const fnNameRva = writeCstr(item.name);
		let fnRva;
		if (item.forwarder) {
			fnRva = writeCstr(item.forwarder);
		} else {
			fnRva = item.rva;
			const prologue = item.prologue ?? [0x48, 0x83, 0xEC, 0x28, 0xC3];
			image.set(prologue, fnRva);
		}
		view.setUint32(funcsRva + i * 4, fnRva, true);
		view.setUint32(namesRva + i * 4, fnNameRva, true);
		view.setUint16(ordsRva + i * 2, i, true);
	}

	assert.equal(walker.writeBytes(imageBase, image), true);
}

describe('GuestPageWalker64', () => {
	it('translates 4 KiB, 2 MiB, and 1 GiB pages and rejects non-canonical addresses', () => {
		const ram = new FlatGuestRam64(0x600000); // 6 MiB
		const pt = new PageTableBuilder64(ram, 0x1000n);

		const kernelVa4k = 0xFFFFF80000100000n;
		pt.map4K(kernelVa4k, 0x40000n, PTE_P | PTE_RW);

		const largeVa2m = 0xFFFFF80000200000n;
		pt.map2M(largeVa2m, 0x200000n, PTE_P | PTE_RW);

		const hugeVa1g = 0xFFFF800040000000n;
		pt.map1G(hugeVa1g, 0x00000000n, PTE_P | PTE_RW);

		const walker = new GuestPageWalker64(ram, pt.cr3);

		const res4k = walker.translateDetailed(kernelVa4k + 0x345n);
		assert.ok(res4k);
		assert.equal(res4k.pa, 0x40345n);
		assert.equal(res4k.pageSize, PAGE_SIZE_4K);
		assert.equal(res4k.user, false);

		const res2m = walker.translateDetailed(largeVa2m + 0x123456n);
		assert.ok(res2m);
		assert.equal(res2m.pa, 0x323456n);
		assert.equal(res2m.pageSize, PAGE_SIZE_2M);

		const res1g = walker.translateDetailed(hugeVa1g + 0x10000n);
		assert.ok(res1g);
		assert.equal(res1g.pa, 0x10000n);
		assert.equal(res1g.pageSize, PAGE_SIZE_1G);

		// Non-canonical VA must fail.
		assert.equal(isCanonicalAddress64(0x0001000000000000n), false);
		assert.equal(walker.translate(0x0001000000000000n), null);

		// User-mode check on supervisor-only page must fail.
		assert.equal(walker.translate(kernelVa4k, { user: true }), null);
	});

	it('performs cross-page reads and atomic probe-before-write', () => {
		const ram = new FlatGuestRam64(0x200000);
		const pt = new PageTableBuilder64(ram, 0x1000n);
		const baseVa = 0x00007FF700000000n;
		pt.map4K(baseVa, 0x30000n);
		pt.map4K(baseVa + 0x1000n, 0x35000n); // non-contiguous physical page

		const walker = new GuestPageWalker64(ram, pt.cr3);
		const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
		assert.equal(walker.writeBytes(baseVa + 0xFFCn, payload), true);
		const readBack = walker.readBytes(baseVa + 0xFFCn, 8);
		assert.deepEqual(readBack, payload);

		// Writing across the end of page 1 into unmapped page 2 must fail atomically.
		const badWrite = walker.writeBytes(baseVa + 0x1FFCn, new Uint8Array([9, 9, 9, 9, 9, 9, 9, 9]));
		assert.equal(badWrite, false);
		assert.equal(walker.readU32(baseVa + 0x1FFCn), 0);
	});
});

describe('PE32+ export resolver', () => {
	it('parses PE32+ headers and resolves normal and forwarded exports', () => {
		const ram = new FlatGuestRam64(0x200000);
		const pt = new PageTableBuilder64(ram, 0x1000n);
		const imageBase = 0xFFFFF80001000000n;
		for (let i = 0; i < 4; i++) {
			pt.map4K(imageBase + BigInt(i * 0x1000), 0x40000n + BigInt(i * 0x1000));
		}

		const walker = new GuestPageWalker64(ram, pt.cr3);
		writeSyntheticPe64(walker, imageBase, 'ntoskrnl.exe', [
			{ name: 'KeStallExecutionProcessor', rva: 0x1020 },
			{ name: 'KeQueryPerformanceCounter', rva: 0x1060 },
			{ name: 'ForwardedAlias', forwarder: 'HAL.HalQueryRealTimeClock' },
		]);

		const hdr = parsePe64Header(walker, imageBase);
		assert.ok(hdr);
		assert.equal(hdr.sizeOfImage, 0x4000);
		assert.equal(hdr.sections.length, 2);

		const table = resolvePe64Exports(walker, imageBase);
		assert.ok(table);
		assert.equal(table.moduleName, 'ntoskrnl.exe');
		assert.equal(table.exports.length, 3);

		const stall = resolvePe64Export(walker, imageBase, 'KeStallExecutionProcessor');
		assert.ok(stall);
		assert.equal(stall.va, imageBase + 0x1020n);
		assert.equal(stall.forwarded, false);

		const fwd = table.exportsByName.get('ForwardedAlias');
		assert.ok(fwd);
		assert.equal(fwd.forwarded, true);
		assert.equal(fwd.forwarder, 'HAL.HalQueryRealTimeClock');
	});
});

describe('GuestKernelHle64 trap bridge and Win11 boot accelerators', () => {
	function setupTestVm() {
		const ram = new FlatGuestRam64(0x400000);
		const pt = new PageTableBuilder64(ram, 0x1000n);
		const cr3 = pt.cr3;

		// Stack page at 0xFFFFF88000010000
		const stackBase = 0xFFFFF88000010000n;
		pt.map4K(stackBase, 0x80000n);
		// Scratch data page at 0xFFFFF88000020000
		const dataBase = 0xFFFFF88000020000n;
		pt.map4K(dataBase, 0x81000n);

		const mapImage = (vaBase, paBase) => {
			for (let i = 0; i < 4; i++) {
				pt.map4K(vaBase + BigInt(i * 0x1000), paBase + BigInt(i * 0x1000));
			}
		};

		const ntosBase = 0xFFFFF80001000000n;
		const ciBase = 0xFFFFF80002000000n;
		const newdevBase = 0x00007FF900100000n;
		const kbaseBase = 0x00007FF900200000n;
		const ntdllBase = 0x00007FF900300000n;

		mapImage(ntosBase, 0x100000n);
		mapImage(ciBase, 0x110000n);
		mapImage(newdevBase, 0x120000n);
		mapImage(kbaseBase, 0x130000n);
		mapImage(ntdllBase, 0x140000n);

		const walker = new GuestPageWalker64(ram, cr3);

		writeSyntheticPe64(walker, ntosBase, 'ntoskrnl.exe', [
			{ name: 'KeStallExecutionProcessor', rva: 0x1010, prologue: [0x48, 0x89, 0x5C, 0x24, 0x08] },
			{ name: 'KeQueryPerformanceCounter', rva: 0x1040, prologue: [0x48, 0x83, 0xEC, 0x28, 0x90] },
			{ name: 'DbgPrintEx', rva: 0x1080, prologue: [0x4C, 0x89, 0x4C, 0x24, 0x20] },
			{ name: 'KdRefreshDebuggerNotPresent', rva: 0x10C0, prologue: [0x48, 0x83, 0xEC, 0x28, 0xC3] },
		]);
		writeSyntheticPe64(walker, ciBase, 'ci.dll', [
			{ name: 'CiValidateImageHeader', rva: 0x1020 },
			{ name: 'CiCheckSignedFile', rva: 0x1060 },
		]);
		writeSyntheticPe64(walker, newdevBase, 'newdev.dll', [
			{ name: 'ClientSideInstall', rva: 0x1020 },
			{ name: 'InstallNewDevice', rva: 0x1060 },
			{ name: 'DiInstallDevice', rva: 0x10A0 },
		]);
		writeSyntheticPe64(walker, kbaseBase, 'kernelbase.dll', [
			{ name: 'Sleep', rva: 0x1020 },
		]);
		writeSyntheticPe64(walker, ntdllBase, 'ntdll.dll', [
			{ name: 'NtDelayExecution', rva: 0x1020 },
		]);

		const cpu = new MockCpu64();
		cpu.cr3 = cr3;
		cpu.cpl = 0;

		return { ram, walker, cpu, cr3, stackBase, dataBase, ntosBase, ciBase, newdevBase, kbaseBase, ntdllBase };
	}

	function setupCall(cpu, walker, targetVa, returnRip, rsp, args = []) {
		cpu.setRip(targetVa);
		cpu.setReg(REG64.RSP, rsp);
		assert.equal(walker.writeU64(rsp, returnRip), true);
		if (args.length > 0) cpu.setReg(REG64.RCX, args[0]);
		if (args.length > 1) cpu.setReg(REG64.RDX, args[1]);
		if (args.length > 2) cpu.setReg(REG64.R8, args[2]);
		if (args.length > 3) cpu.setReg(REG64.R9, args[3]);
		for (let i = 4; i < args.length; i++) {
			assert.equal(walker.writeU64(rsp + 0x28n + BigInt((i - 4) * 8), args[i]), true);
		}
	}

	it('reads MS x64 register and stack arguments, sets RAX, and pops return RIP', () => {
		const { ram, walker, cpu, cr3, stackBase, ntosBase } = setupTestVm();
		const hle = new GuestKernelHle64(ram, { registerDefaultWin11Traps: false });

		const customVa = ntosBase + 0x1200n;
		assert.equal(walker.writeBytes(customVa, new Uint8Array([0x55, 0x48, 0x8B, 0xEC])), true);

		hle.installTrapAtVa(customVa, cr3, {
			moduleName: 'test.sys',
			exportName: 'SumSixArgs',
			handler: (ctx) => {
				let sum = 0n;
				for (let i = 0; i < 6; i++) {
					const v = ctx.readArg(i);
					assert.notEqual(v, null);
					sum += v;
				}
				return { kind: 'return', value: sum };
			},
		});

		// Verify 2-byte UD2 trap opcode patched in RAM.
		assert.deepEqual(walker.readBytes(customVa, 2), TRAP_OPCODE_UD2);

		const rsp = stackBase + 0x800n;
		const retRip = 0xFFFFF80009991234n;
		setupCall(cpu, walker, customVa, retRip, rsp, [10n, 20n, 30n, 40n, 50n, 60n]);

		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), 210n);
		assert.equal(cpu.getRip(), retRip);
		assert.equal(cpu.getReg(REG64.RSP), rsp + 8n);

		// Verify original bytes restored on detachAll.
		assert.equal(hle.detachAll(), 1);
		assert.deepEqual(walker.readBytes(customVa, 2), new Uint8Array([0x55, 0x48]));
	});

	it('supports INT3 post-trap RIP dispatch and withUnpatched snapshotting', () => {
		const { ram, walker, cpu, cr3, stackBase, ntosBase } = setupTestVm();
		const hle = new GuestKernelHle64(ram, {
			trapOpcode: TRAP_OPCODE_INT3_NOP,
			registerDefaultWin11Traps: false,
		});

		const fnVa = ntosBase + 0x1300n;
		assert.equal(walker.writeBytes(fnVa, new Uint8Array([0x48, 0x83, 0xEC, 0x28])), true);
		hle.installTrapAtVa(fnVa, cr3, {
			moduleName: 'ntoskrnl.exe',
			exportName: 'FastPing',
			handler: () => ({ kind: 'return', value: 0x1337n }),
		});

		assert.deepEqual(walker.readBytes(fnVa, 2), TRAP_OPCODE_INT3_NOP);

		hle.withUnpatched(() => {
			assert.deepEqual(walker.readBytes(fnVa, 2), new Uint8Array([0x48, 0x83]));
		});
		assert.deepEqual(walker.readBytes(fnVa, 2), TRAP_OPCODE_INT3_NOP);

		const rsp = stackBase + 0x900n;
		const retRip = 0xFFFFF80008880000n;
		// Simulate RIP pointing past the 2-byte trap opcode.
		setupCall(cpu, walker, fnVa + 2n, retRip, rsp);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), 0x1337n);
		assert.equal(cpu.getRip(), retRip);
	});

	it('dispatches all Windows 11 boot-accelerator handlers and records telemetry', () => {
		const {
			ram,
			walker,
			cpu,
			cr3,
			stackBase,
			dataBase,
			ntosBase,
			ciBase,
			newdevBase,
			kbaseBase,
			ntdllBase,
		} = setupTestVm();
		const hle = new GuestKernelHle64(ram);

		assert.equal(hle.installModuleTraps('ntoskrnl.exe', ntosBase, cr3).length, 4);
		assert.equal(hle.installModuleTraps('ci.dll', ciBase, cr3).length, 2);
		assert.equal(hle.installModuleTraps('newdev.dll', newdevBase, cr3).length, 3);
		assert.equal(hle.installModuleTraps('kernelbase.dll', kbaseBase, cr3).length, 1);
		assert.equal(hle.installModuleTraps('ntdll.dll', ntdllBase, cr3).length, 1);

		const rsp = stackBase + 0xA00n;
		const retRip = 0xFFFFF80007770000n;

		// 1. KeStallExecutionProcessor(500 us)
		setupCall(cpu, walker, ntosBase + 0x1010n, retRip, rsp, [500n]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getRip(), retRip);

		// 2. KeQueryPerformanceCounter(&freq)
		const freqVa = dataBase + 0x10n;
		setupCall(cpu, walker, ntosBase + 0x1040n, retRip, rsp, [freqVa]);
		assert.equal(hle.handleTrap(cpu), true);
		const qpc1 = cpu.getReg(REG64.RAX);
		assert.equal(walker.readU64(freqVa), DEFAULT_QPC_FREQUENCY_HZ);

		setupCall(cpu, walker, ntosBase + 0x1040n, retRip, rsp, [0n]);
		assert.equal(hle.handleTrap(cpu), true);
		const qpc2 = cpu.getReg(REG64.RAX);
		assert.ok(qpc2 > qpc1);

		// 3. CiValidateImageHeader & CiCheckSignedFile -> STATUS_SUCCESS
		setupCall(cpu, walker, ciBase + 0x1020n, retRip, rsp, [0n]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), STATUS_SUCCESS);

		setupCall(cpu, walker, ciBase + 0x1060n, retRip, rsp, [0n]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), STATUS_SUCCESS);

		// 4. DbgPrintEx -> captures format string
		const fmtVa = dataBase + 0x100n;
		const msg = Buffer.from('Win11 boot stage %d ready\0', 'ascii');
		assert.equal(walker.writeBytes(fmtVa, msg), true);
		setupCall(cpu, walker, ntosBase + 0x1080n, retRip, rsp, [77n, 2n, fmtVa]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), STATUS_SUCCESS);
		assert.equal(hle.getDebugLog().length, 1);
		assert.equal(hle.getDebugLog()[0].componentId, 77);
		assert.equal(hle.getDebugLog()[0].format, 'Win11 boot stage %d ready');

		// 5. KdRefreshDebuggerNotPresent -> TRUE (1)
		setupCall(cpu, walker, ntosBase + 0x10C0n, retRip, rsp);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), 1n);

		// 6. User-mode traps at CPL 3: newdev!ClientSideInstall, kernelbase!Sleep, ntdll!NtDelayExecution
		cpu.cpl = 3;
		setupCall(cpu, walker, newdevBase + 0x1020n, retRip, rsp);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), 1n);

		setupCall(cpu, walker, kbaseBase + 0x1020n, retRip, rsp, [250n]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), 0n);

		// Relative 20 ms delay = -200,000 in 100ns units -> 20,000 us saved
		const delayVa = dataBase + 0x200n;
		const neg20ms = BigInt.asUintN(64, -200_000n);
		assert.equal(walker.writeU64(delayVa, neg20ms), true);
		setupCall(cpu, walker, ntdllBase + 0x1020n, retRip, rsp, [0n, delayVa]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), STATUS_SUCCESS);

		// Verify telemetry totals
		const telemetry = hle.getTelemetry();
		assert.equal(telemetry.totalHits, 10);
		assert.equal(telemetry.totalDeclines, 0);
		assert.equal(telemetry.perTrap['ntoskrnl.exe!KeStallExecutionProcessor'].hits, 1);
		assert.equal(telemetry.perTrap['ntoskrnl.exe!KeStallExecutionProcessor'].savedUs, 500);
		assert.equal(telemetry.perTrap['ntoskrnl.exe!KeQueryPerformanceCounter'].hits, 2);
		assert.equal(telemetry.perTrap['kernelbase.dll!Sleep'].savedUs, 250_000);
		assert.equal(telemetry.perTrap['ntdll.dll!NtDelayExecution'].savedUs, 20_000);
		assert.ok(telemetry.totalSavedUs >= 320_500);

		// Clean detach restores all 11 patched functions
		assert.equal(hle.detachAll(), 11);
		assert.deepEqual(
			walker.readBytes(ntosBase + 0x1010n, 2),
			new Uint8Array([0x48, 0x89]),
		);
	});

	it('dispatches 64-bit dwmapi.dll, shell32.dll, and user32.dll explorer HLE handlers at CPL 3', () => {
		const ram = new FlatGuestRam64(0x400000);
		const pt = new PageTableBuilder64(ram, 0x1000n);
		const cr3 = pt.cr3;

		const stackBase = 0x0000000000100000n;
		const dataBase = 0x0000000000200000n;
		pt.map4K(stackBase, 0x80000n);
		pt.map4K(dataBase, 0x81000n);
		pt.map4K(dataBase + 0x1000n, 0x82000n);

		const mapImage = (vaBase, paBase) => {
			for (let i = 0; i < 4; i++) {
				pt.map4K(vaBase + BigInt(i * 0x1000), paBase + BigInt(i * 0x1000));
			}
		};

		const dwmBase = 0x00007FF910000000n;
		const shellBase = 0x00007FF911000000n;
		const userBase = 0x00007FF912000000n;
		mapImage(dwmBase, 0x100000n);
		mapImage(shellBase, 0x110000n);
		mapImage(userBase, 0x120000n);

		const walker = new GuestPageWalker64(ram, cr3);
		writeSyntheticPe64(walker, dwmBase, 'dwmapi.dll', [
			{ name: 'DwmIsCompositionEnabled', rva: 0x1000 },
			{ name: 'DwmExtendFrameIntoClientArea', rva: 0x1040 },
			{ name: 'DwmEnableBlurBehindWindow', rva: 0x1080 },
			{ name: 'DwmGetWindowAttribute', rva: 0x10C0 },
			{ name: 'DwmSetWindowAttribute', rva: 0x1100 },
			{ name: 'DwmDefWindowProc', rva: 0x1140 },
			{ name: 'DwmGetColorizationColor', rva: 0x1180 },
			{ name: 'DwmFlush', rva: 0x11C0 },
		]);
		writeSyntheticPe64(walker, shellBase, 'shell32.dll', [
			{ name: 'Shell_NotifyIconW', rva: 0x1000 },
			{ name: 'Shell_NotifyIconA', rva: 0x1040 },
			{ name: 'SHAppBarMessage', rva: 0x1080 },
		]);
		writeSyntheticPe64(walker, userBase, 'user32.dll', [
			{ name: 'RegisterShellHookWindow', rva: 0x1000 },
			{ name: 'SetTaskmanWindow', rva: 0x1040 },
			{ name: 'SetProgmanWindow', rva: 0x1080 },
		]);

		const hle = new GuestKernelHle64(ram);
		assert.equal(hle.installModuleTraps('dwmapi.dll', dwmBase, cr3).length, 8);
		assert.equal(hle.installModuleTraps('shell32.dll', shellBase, cr3).length, 3);
		assert.equal(hle.installModuleTraps('user32.dll', userBase, cr3).length, 3);

		const cpu = new MockCpu64();
		cpu.cr3 = cr3;
		cpu.cpl = 3;
		const rsp = stackBase + 0x800n;
		const retRip = 0x00007FF700012345n;

		// 1. DwmIsCompositionEnabled
		const enabledVa = dataBase + 0x10n;
		assert.equal(walker.writeU32(enabledVa, 1), true);
		setupCall(cpu, walker, dwmBase + 0x1000n, retRip, rsp, [enabledVa]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), S_OK_64);
		assert.equal(walker.readU32(enabledVa), 0);

		setupCall(cpu, walker, dwmBase + 0x1000n, retRip, rsp, [0n]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), E_INVALIDARG_64);

		// 2. DwmExtendFrameIntoClientArea & DwmEnableBlurBehindWindow
		setupCall(cpu, walker, dwmBase + 0x1040n, retRip, rsp, [0x10001n, dataBase + 0x20n]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), S_OK_64);

		setupCall(cpu, walker, dwmBase + 0x1080n, retRip, rsp, [0x10001n, dataBase + 0x40n]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), S_OK_64);

		// 3. DwmSetWindowAttribute -> DwmGetWindowAttribute round-trip
		const inAttrVa = dataBase + 0x60n;
		const outAttrVa = dataBase + 0x70n;
		assert.equal(walker.writeU32(inAttrVa, 1), true);
		setupCall(cpu, walker, dwmBase + 0x1100n, retRip, rsp, [0x20002n, BigInt(DWMWA64_USE_IMMERSIVE_DARK_MODE), inAttrVa, 4n]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), S_OK_64);

		setupCall(cpu, walker, dwmBase + 0x10C0n, retRip, rsp, [0x20002n, BigInt(DWMWA64_USE_IMMERSIVE_DARK_MODE), outAttrVa, 4n]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), S_OK_64);
		assert.equal(walker.readU32(outAttrVa), 1);

		assert.equal(walker.writeU32(outAttrVa, 0xCAFEBABE), true);
		setupCall(cpu, walker, dwmBase + 0x10C0n, retRip, rsp, [0x20002n, BigInt(DWMWA64_NCRENDERING_ENABLED), outAttrVa, 4n]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(walker.readU32(outAttrVa), 0);

		// 4. DwmDefWindowProc -> FALSE (0n)
		setupCall(cpu, walker, dwmBase + 0x1140n, retRip, rsp, [0x20002n, 0x84n, 0n, 0n, dataBase + 0x80n]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), 0n);

		// 5. DwmGetColorizationColor & DwmFlush
		const colorVa = dataBase + 0x90n;
		const opaqueVa = dataBase + 0x94n;
		setupCall(cpu, walker, dwmBase + 0x1180n, retRip, rsp, [colorVa, opaqueVa]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), S_OK_64);
		assert.equal(walker.readU32(colorVa), DWM64_DEFAULT_COLORIZATION_COLOR);
		assert.equal(walker.readU32(opaqueVa), 1);

		setupCall(cpu, walker, dwmBase + 0x11C0n, retRip, rsp, []);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), S_OK_64);

		// 6. Shell_NotifyIconW: pure balloon NIM_MODIFY short-circuits; mixed NIF_ICON | NIF_INFO strips in-place and declines
		const nidPureVa = dataBase + 0x400n;
		assert.equal(walker.writeU32(nidPureVa + BigInt(NID64_CBSIZE), NID64_W_V2_SIZE), true);
		assert.equal(walker.writeU32(nidPureVa + BigInt(NID64_UFLAGS), NIF64_INFO | NIF64_REALTIME), true);
		setupCall(cpu, walker, shellBase + 0x1000n, retRip, rsp, [BigInt(NIM64_MODIFY), nidPureVa]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), 1n);
		assert.equal(hle.getBalloonsBlocked(), 1);

		const nidMixedVa = dataBase + 0x1000n;
		assert.equal(walker.writeU32(nidMixedVa + BigInt(NID64_CBSIZE), NID64_W_V2_SIZE), true);
		assert.equal(walker.writeU32(nidMixedVa + BigInt(NID64_UFLAGS), NIF64_ICON | NIF64_TIP | NIF64_INFO), true);
		assert.equal(walker.writeU32(nidMixedVa + BigInt(NID64_W_SZINFO), 0x00410042), true);
		assert.equal(walker.writeU32(nidMixedVa + BigInt(NID64_W_SZINFOTITLE), 0x00430044), true);
		assert.equal(walker.writeU32(nidMixedVa + BigInt(NID64_W_DWINFOFLAGS), 1), true);
		setupCall(cpu, walker, shellBase + 0x1000n, retRip, rsp, [BigInt(NIM64_ADD), nidMixedVa]);
		assert.equal(hle.handleTrap(cpu), false); // declines after stripping in-place
		assert.equal(walker.readU32(nidMixedVa + BigInt(NID64_UFLAGS)), NIF64_ICON | NIF64_TIP);
		assert.equal(walker.readU32(nidMixedVa + BigInt(NID64_W_SZINFO)), 0);
		assert.equal(walker.readU32(nidMixedVa + BigInt(NID64_W_SZINFOTITLE)), 0);
		assert.equal(walker.readU32(nidMixedVa + BigInt(NID64_W_DWINFOFLAGS)), 0);
		assert.equal(hle.getBalloonsBlocked(), 2);

		// 7. SHAppBarMessage with x64 APPBARDATA layout
		const abdVa = dataBase + 0x200n;
		assert.equal(walker.writeU32(abdVa + BigInt(ABD64_CBSIZE), ABD64_SIZE), true);
		setupCall(cpu, walker, shellBase + 0x1080n, retRip, rsp, [BigInt(ABM64_GETSTATE), abdVa]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), BigInt(ABS64_ALWAYSONTOP));

		assert.equal(walker.writeU64(abdVa + BigInt(ABD64_LPARAM), BigInt(ABS64_AUTOHIDE | ABS64_ALWAYSONTOP)), true);
		setupCall(cpu, walker, shellBase + 0x1080n, retRip, rsp, [BigInt(ABM64_SETSTATE), abdVa]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), 1n);

		setupCall(cpu, walker, shellBase + 0x1080n, retRip, rsp, [BigInt(ABM64_GETSTATE), abdVa]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), BigInt(ABS64_AUTOHIDE | ABS64_ALWAYSONTOP));

		assert.equal(walker.writeU32(abdVa + BigInt(ABD64_UEDGE), ABE64_TOP), true);
		assert.equal(walker.writeU32(abdVa + BigInt(ABD64_RC + 0), 0), true);
		assert.equal(walker.writeU32(abdVa + BigInt(ABD64_RC + 4), 0), true);
		assert.equal(walker.writeU32(abdVa + BigInt(ABD64_RC + 8), 1920), true);
		assert.equal(walker.writeU32(abdVa + BigInt(ABD64_RC + 12), 48), true);
		setupCall(cpu, walker, shellBase + 0x1080n, retRip, rsp, [BigInt(ABM64_SETPOS), abdVa]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), 1n);

		const abdOutVa = dataBase + 0x280n;
		assert.equal(walker.writeU32(abdOutVa + BigInt(ABD64_CBSIZE), ABD64_SIZE), true);
		setupCall(cpu, walker, shellBase + 0x1080n, retRip, rsp, [BigInt(ABM64_GETTASKBARPOS), abdOutVa]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), 1n);
		assert.equal(walker.readU32(abdOutVa + BigInt(ABD64_UEDGE)), ABE64_TOP);
		assert.equal(walker.readU32(abdOutVa + BigInt(ABD64_RC + 8)), 1920);
		assert.equal(walker.readU32(abdOutVa + BigInt(ABD64_RC + 12)), 48);

		setupCall(cpu, walker, shellBase + 0x1080n, retRip, rsp, [BigInt(ABM64_GETAUTOHIDEBAR), abdVa]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), 0n);

		setupCall(cpu, walker, shellBase + 0x1080n, retRip, rsp, [BigInt(ABM64_NEW), abdVa]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), 1n);

		// 8. user32.dll RegisterShellHookWindow, SetTaskmanWindow, SetProgmanWindow
		setupCall(cpu, walker, userBase + 0x1000n, retRip, rsp, [0x50001n]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), 1n);
		assert.equal(hle.shellHookWindows.has(0x50001n), true);

		setupCall(cpu, walker, userBase + 0x1040n, retRip, rsp, [0x50002n]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), 1n);
		assert.equal(hle.taskmanWindow, 0x50002n);

		setupCall(cpu, walker, userBase + 0x1080n, retRip, rsp, [0x50003n]);
		assert.equal(hle.handleTrap(cpu), true);
		assert.equal(cpu.getReg(REG64.RAX), 1n);
		assert.equal(hle.progmanWindow, 0x50003n);

		const telemetry = hle.getTelemetry();
		assert.equal(telemetry.perTrap['dwmapi.dll!DwmFlush'].hits, 1);
		assert.equal(telemetry.perTrap['dwmapi.dll!DwmFlush'].savedUs, 16_000);
		assert.equal(telemetry.perTrap['shell32.dll!Shell_NotifyIconW'].hits, 1);
		assert.equal(telemetry.perTrap['shell32.dll!Shell_NotifyIconW'].declines, 1);
		assert.equal(telemetry.perTrap['shell32.dll!SHAppBarMessage'].hits, 7);
		assert.equal(hle.detachAll(), 14);
	});
});

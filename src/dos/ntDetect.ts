// Hardware description the NT loader hands the kernel (LOADER_PARAMETER_BLOCK.ConfigurationRoot
// and ArcDiskInformation), built from the vibeDOS machine model instead of probing it from real
// mode: the AT system node with INT 13h drive parameters and ROM blocks, the PCI and ISA buses,
// the 8042 keyboard and PS/2 mouse, COM1 with the serial mouse, the InPort mouse, the floppy
// controller with drive A: and every BIOS hard disk (checksum-signature identifiers that the
// kernel matches against ArcDiskInformation to name the boot partition). NT 5.x also gets the
// PCI IRQ routing table and the ACPI BIOS node (RSDT address and the E820 map).

import type { VibeDosMachine } from './vibeDos';

export interface DetectHeap {
	// zeroed bytes in loader heap memory, returned as a physical offset and its KSEG0 address
	alloc(size: number, align?: number): { phys: number; va: number };
	readonly view: DataView;
	readonly ram: Uint8Array;
}

export interface BiosDiskInfo {
	drive: number;
	arcName: string;
	signature: number;
	checkSum: number;
	validPartitionTable: boolean;
	cylinders: number;
	heads: number;
	sectorsPerTrack: number;
}

export interface DetectOptions {
	ntMajor: number;
	ntMinor: number;
	// /FASTDETECT skips the serial mouse probe on COM ports, as NTDETECT does
	fastDetect: boolean;
}

// CONFIGURATION_CLASS
const SystemClass = 0;
const AdapterClass = 3;
const ControllerClass = 4;
const PeripheralClass = 5;

// CONFIGURATION_TYPE
const MultiFunctionAdapter = 12;
const DiskController = 13;
const SerialController = 17;
const PointerController = 21;
const KeyboardController = 22;
const OtherController = 24;
const DiskPeripheral = 25;
const FloppyDiskPeripheral = 26;
const PointerPeripheral = 31;
const KeyboardPeripheral = 32;
const RealModeIrqRoutingTable = 39;

// IDENTIFIER_FLAG
const ConsoleIn = 0x08;
const ConsoleOut = 0x10;
const Input = 0x20;
const Output = 0x40;
const Removable = 0x04;

const CmResourceTypePort = 1;
const CmResourceTypeInterrupt = 2;
const CmResourceTypeDma = 4;
const CmResourceTypeDeviceSpecific = 5;

const PIR_ROM_PHYS = 0xfe400;

// NTDETECT asks the PCI BIOS for the slot entries (INT 1Ah B10Eh) and writes its own header
// in front of them: signature, version and size, with the router, exclusive IRQ, compatible
// router, miniport and checksum fields left zero, so the HAL uses the routing it finds
function irqRoutingTable(ram: Uint8Array, length: number): Uint8Array {
	const t = ram.slice(PIR_ROM_PHYS, PIR_ROM_PHYS + length);
	t.fill(0, 8, 32);
	return t;
}

export function readBiosDisks(machine: VibeDosMachine): BiosDiskInfo[] {
	const out: BiosDiskInfo[] = [];
	for (let drive = 0x80; drive < 0x84; drive++) {
		const disk = machine.bios.getDisk(drive);
		if (!disk) continue;
		const mbr = disk.blockDevice.readSectors(0, 1);
		const dv = new DataView(mbr.buffer, mbr.byteOffset, mbr.byteLength);
		let sum = 0;
		for (let i = 0; i < 128; i++) sum = (sum + dv.getUint32(i * 4, true)) >>> 0;
		out.push({
			drive,
			arcName: `multi(0)disk(0)rdisk(${drive - 0x80})`,
			signature: dv.getUint32(0x1b8, true),
			checkSum: (~sum + 1) >>> 0,
			validPartitionTable: mbr[510] === 0x55 && mbr[511] === 0xaa,
			cylinders: disk.geometry.cylinders,
			heads: disk.geometry.heads,
			sectorsPerTrack: disk.geometry.sectorsPerTrack,
		});
	}
	return out;
}

class PartialList {
	private readonly parts: Uint8Array[] = [];

	port(start: number, length: number): this {
		const b = new Uint8Array(16);
		const v = new DataView(b.buffer);
		b[0] = CmResourceTypePort;
		b[1] = 1;
		v.setUint16(2, 1, true);
		v.setUint32(4, start, true);
		v.setUint32(12, length, true);
		this.parts.push(b);
		return this;
	}

	irq(level: number): this {
		const b = new Uint8Array(16);
		const v = new DataView(b.buffer);
		b[0] = CmResourceTypeInterrupt;
		v.setUint16(2, 1, true);
		v.setUint32(4, level, true);
		v.setUint32(8, level, true);
		v.setUint32(12, 0xffffffff, true);
		this.parts.push(b);
		return this;
	}

	dma(channel: number): this {
		const b = new Uint8Array(16);
		const v = new DataView(b.buffer);
		b[0] = CmResourceTypeDma;
		v.setUint32(4, channel, true);
		this.parts.push(b);
		return this;
	}

	specific(data: Uint8Array): this {
		const b = new Uint8Array(16 + data.byteLength);
		const v = new DataView(b.buffer);
		b[0] = CmResourceTypeDeviceSpecific;
		v.setUint32(4, data.byteLength, true);
		b.set(data, 16);
		this.parts.push(b);
		return this;
	}

	bytes(): Uint8Array {
		const total = 8 + this.parts.reduce((n, p) => n + p.byteLength, 0);
		const out = new Uint8Array(total);
		new DataView(out.buffer).setUint32(4, this.parts.length, true);
		let off = 8;
		for (const p of this.parts) {
			out.set(p, off);
			off += p.byteLength;
		}
		return out;
	}
}

interface NodeSpec {
	cls: number;
	type: number;
	flags?: number;
	key?: number;
	affinity?: number;
	id?: string;
	data?: Uint8Array;
	children?: NodeSpec[];
}

// CONFIGURATION_COMPONENT_DATA: Parent, Child, Sibling, CONFIGURATION_COMPONENT (36 bytes),
// ConfigurationData
function writeTree(heap: DetectHeap, spec: NodeSpec, parentVa: number): number {
	const node = heap.alloc(0x34, 4);
	const v = heap.view;
	v.setUint32(node.phys + 0x00, parentVa, true);
	v.setUint32(node.phys + 0x0c, spec.cls, true);
	v.setUint32(node.phys + 0x10, spec.type, true);
	v.setUint32(node.phys + 0x14, spec.flags ?? 0, true);
	v.setUint32(node.phys + 0x1c, spec.key ?? 0, true);
	v.setUint32(node.phys + 0x20, spec.affinity ?? 0xffffffff, true);
	if (spec.data && spec.data.byteLength > 0) {
		const d = heap.alloc(spec.data.byteLength, 4);
		heap.ram.set(spec.data, d.phys);
		v.setUint32(node.phys + 0x24, spec.data.byteLength, true);
		v.setUint32(node.phys + 0x30, d.va, true);
	}
	if (spec.id != null) {
		const s = heap.alloc(spec.id.length + 1, 4);
		for (let i = 0; i < spec.id.length; i++) heap.ram[s.phys + i] = spec.id.charCodeAt(i) & 0xff;
		v.setUint32(node.phys + 0x28, spec.id.length + 1, true);
		v.setUint32(node.phys + 0x2c, s.va, true);
	}
	let prevChild = -1;
	for (const child of spec.children ?? []) {
		const c = writeTree(heap, child, node.va);
		if (prevChild < 0) v.setUint32(node.phys + 0x04, c, true);
		else v.setUint32(((prevChild - 0x80000000) >>> 0) + 0x08, c, true);
		prevChild = c;
	}
	return node.va;
}

function u8s(...dwords: number[]): Uint8Array {
	const b = new Uint8Array(dwords.length * 4);
	const v = new DataView(b.buffer);
	dwords.forEach((d, i) => v.setUint32(i * 4, d >>> 0, true));
	return b;
}

function cmosRead(machine: VibeDosMachine, reg: number): number {
	machine.memory.out8(0x70, reg);
	return machine.memory.in8(0x71) & 0xff;
}

function findRsdt(ram: Uint8Array): number {
	const sig = 'RSD PTR ';
	for (let a = 0xe0000; a + 20 <= 0x100000; a += 16) {
		let ok = true;
		for (let i = 0; i < 8; i++) {
			if (ram[a + i] !== sig.charCodeAt(i)) {
				ok = false;
				break;
			}
		}
		if (ok) return (ram[a + 16] | (ram[a + 17] << 8) | (ram[a + 18] << 16) | (ram[a + 19] << 24)) >>> 0;
	}
	return 0;
}

function e820Entries(machine: VibeDosMachine): Array<{ base: number; length: number; type: number }> {
	const ram = machine.memory.ram;
	const ebdaSeg = ram[0x40e] | (ram[0x40f] << 8);
	const ebda = ebdaSeg > 0 ? ebdaSeg << 4 : 0x9fc00;
	const ramSize = machine.memory.ramSize >>> 0;
	const out = [
		{ base: 0, length: ebda, type: 1 },
		{ base: ebda, length: 0xa0000 - ebda, type: 2 },
		{ base: 0xa0000, length: 0x60000, type: 2 },
	];
	const highEnd = Math.min(ramSize, 0xe0000000);
	if (highEnd > 0x100000) out.push({ base: 0x100000, length: highEnd - 0x100000, type: 1 });
	out.push({ base: 0xe0000000, length: 0x20000000, type: 2 });
	return out;
}

export function buildConfigurationTree(machine: VibeDosMachine, heap: DetectHeap, disks: BiosDiskInfo[], opts: DetectOptions): number {
	const nt5 = opts.ntMajor >= 5;
	const ram = machine.memory.ram;

	// AT system node: INT 13h AH=08h parameters of every BIOS disk, then the option ROMs
	const int13 = new Uint8Array(12 * disks.length);
	const i13v = new DataView(int13.buffer);
	disks.forEach((d, i) => {
		i13v.setUint16(i * 12, d.drive, true);
		i13v.setUint32(i * 12 + 2, Math.min(1024, d.cylinders) - 1, true);
		i13v.setUint16(i * 12 + 6, d.sectorsPerTrack, true);
		i13v.setUint16(i * 12 + 8, d.heads - 1, true);
		i13v.setUint16(i * 12 + 10, disks.length, true);
	});
	const roms: number[] = [];
	if (ram[0xc0000] === 0x55 && ram[0xc0001] === 0xaa) roms.push(0xc0000, Math.max(0x800, ram[0xc0002] * 512));
	roms.push(0xf0000, 0x10000);
	const systemData = new PartialList().specific(int13).specific(u8s(...roms)).bytes();

	const isaChildren: NodeSpec[] = [];
	isaChildren.push({
		cls: ControllerClass,
		type: KeyboardController,
		flags: ConsoleIn | Input,
		data: new PartialList().port(0x60, 1).port(0x64, 1).irq(1).bytes(),
		children: [
			{
				cls: PeripheralClass,
				type: KeyboardPeripheral,
				flags: ConsoleIn | Input,
				id: 'PCAT_ENHANCED',
				data: new PartialList().specific(u8s(0, 4)).bytes(),
			},
		],
	});
	isaChildren.push({
		cls: ControllerClass,
		type: SerialController,
		flags: ConsoleIn | ConsoleOut | Input | Output,
		id: 'COM1',
		data: new PartialList().port(0x3f8, 7).irq(4).specific(u8s(0, 1843200)).bytes(),
		children: opts.fastDetect ? [] : [{ cls: PeripheralClass, type: PointerPeripheral, flags: Input, id: 'MICROSOFT SERIAL MOUSE' }],
	});
	isaChildren.push({
		cls: ControllerClass,
		type: PointerController,
		flags: Input,
		key: 1,
		data: new PartialList().port(0x23c, 4).irq(5).bytes(),
		children: [{ cls: PeripheralClass, type: PointerPeripheral, flags: Input, id: 'MICROSOFT INPORT MOUSE' }],
	});
	isaChildren.push({
		cls: ControllerClass,
		type: PointerController,
		flags: Input,
		data: new PartialList().irq(12).bytes(),
		children: [{ cls: PeripheralClass, type: PointerPeripheral, flags: Input, id: 'MICROSOFT PS2 MOUSE' }],
	});

	// drive A: from CMOS 10h; BIOS hard disks hang off the same disk controller, as NTDETECT
	// lists them, so multi(0)disk(0)rdisk(N) resolves
	const diskChildren: NodeSpec[] = [];
	const floppyType = cmosRead(machine, 0x10) >>> 4;
	if (floppyType !== 0) {
		const fd = new Uint8Array(33);
		const fdv = new DataView(fd.buffer);
		fdv.setUint16(0, 2, true);
		const density = floppyType === 4 ? 1440 : floppyType === 5 ? 2880 : floppyType === 3 ? 720 : floppyType === 2 ? 1200 : 360;
		fdv.setUint32(12, density, true);
		diskChildren.push({ cls: PeripheralClass, type: FloppyDiskPeripheral, id: 'FLOPPY1', data: new PartialList().specific(fd).bytes() });
	}
	disks.forEach((d, i) => {
		const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
		diskChildren.push({
			cls: PeripheralClass,
			type: DiskPeripheral,
			flags: Input | Output,
			key: i,
			id: `${hex(d.checkSum)}-${hex(d.signature)}-${d.validPartitionTable ? 'A' : 'X'}`,
			data: new PartialList().specific(u8s(512, Math.min(1024, d.cylinders), d.sectorsPerTrack, d.heads)).bytes(),
		});
	});
	isaChildren.push({
		cls: ControllerClass,
		type: DiskController,
		flags: Removable | Input | Output,
		data: new PartialList().port(0x3f0, 8).irq(6).dma(2).bytes(),
		children: diskChildren,
	});
	if (nt5) {
		isaChildren.push({
			cls: ControllerClass,
			type: OtherController,
			affinity: 0,
			id: 'PcCardController',
			data: new PartialList().specific(u8s(0x401, 0, 0, 0, 0, 0, 0, 0)).bytes(),
		});
	}

	const buses: NodeSpec[] = [];
	if (nt5) {
		const pirLen = ram[PIR_ROM_PHYS] === 0x24 && ram[PIR_ROM_PHYS + 1] === 0x50 ? ram[PIR_ROM_PHYS + 6] | (ram[PIR_ROM_PHYS + 7] << 8) : 0;
		buses.push({
			cls: AdapterClass,
			type: MultiFunctionAdapter,
			id: 'PCI BIOS',
			children:
				pirLen > 0
					? [
							{
								cls: PeripheralClass,
								type: RealModeIrqRoutingTable,
								id: 'PCI Real-mode IRQ Routing Table',
								data: new PartialList().specific(irqRoutingTable(ram, pirLen)).bytes(),
							},
						]
					: [],
		});
	}
	// PCI BIOS 2.10, one bus, configuration mechanism 1
	buses.push({ cls: AdapterClass, type: MultiFunctionAdapter, id: 'PCI', data: new PartialList().specific(new Uint8Array([2, 0x10, 1, 1])).bytes() });
	buses.push({ cls: AdapterClass, type: MultiFunctionAdapter, id: 'ISA', children: isaChildren });
	if (nt5) {
		const e820 = e820Entries(machine);
		const acpi = new Uint8Array(16 + 24 * e820.length);
		const av = new DataView(acpi.buffer);
		av.setUint32(0, findRsdt(ram), true);
		av.setUint32(8, e820.length, true);
		e820.forEach((e, i) => {
			const o = 16 + i * 24;
			av.setUint32(o, e.base >>> 0, true);
			av.setUint32(o + 4, Math.floor(e.base / 2 ** 32), true);
			av.setUint32(o + 8, e.length >>> 0, true);
			av.setUint32(o + 12, Math.floor(e.length / 2 ** 32), true);
			av.setUint32(o + 16, e.type, true);
		});
		buses.push({ cls: AdapterClass, type: MultiFunctionAdapter, id: 'ACPI BIOS', data: new PartialList().specific(acpi).bytes() });
	}

	return writeTree(
		heap,
		{
			cls: SystemClass,
			// MaximumType of the kernel's CONFIGURATION_TYPE enum: 2000 added docking information and
			// the IRQ routing table, XP the real-mode PCI enumeration
			type: opts.ntMajor > 5 || (opts.ntMajor === 5 && opts.ntMinor >= 1) ? 41 : nt5 ? 40 : 38,
			affinity: 0,
			id: 'AT/AT COMPATIBLE',
			data: systemData,
			children: buses,
		},
		0
	);
}

// ARC_DISK_INFORMATION with one ARC_DISK_SIGNATURE per BIOS disk (NT 5 adds IsGpt and the GPT
// signature, 0x28 bytes instead of 0x18)
export function buildArcDiskInformation(heap: DetectHeap, disks: BiosDiskInfo[], ntMajor: number): number {
	const v = heap.view;
	const head = heap.alloc(8, 4);
	v.setUint32(head.phys, head.va, true);
	v.setUint32(head.phys + 4, head.va, true);
	const entrySize = ntMajor >= 5 ? 0x28 : 0x18;
	for (const d of disks) {
		const e = heap.alloc(entrySize, 4);
		const name = heap.alloc(d.arcName.length + 1, 4);
		for (let i = 0; i < d.arcName.length; i++) heap.ram[name.phys + i] = d.arcName.charCodeAt(i);
		const tailVa = v.getUint32(head.phys + 4, true);
		v.setUint32(e.phys, head.va, true);
		v.setUint32(e.phys + 4, tailVa, true);
		v.setUint32(((tailVa - 0x80000000) >>> 0), e.va, true);
		v.setUint32(head.phys + 4, e.va, true);
		v.setUint32(e.phys + 8, d.signature, true);
		v.setUint32(e.phys + 12, name.va, true);
		v.setUint32(e.phys + 16, d.checkSum, true);
		heap.ram[e.phys + 20] = d.validPartitionTable ? 1 : 0;
	}
	return head.va;
}

// vibeDOS PCI configuration space bus (ports 0xCF8 CONFIG_ADDRESS and 0xCFC CONFIG_DATA).

import {
	AHCI_DEFAULT_IRQ,
	AHCI_DEVICE_ID,
	AHCI_MMIO_SIZE,
	AHCI_VENDOR_ID,
} from './ahci';
import type { DosMemory, IoPortHandler } from './memory';
import { NE2000_DEFAULT_IRQ, NE2000_IO_SIZE, NE2000_PCI_IO_BASE } from './ne2000';
import { SVGA_LFB_BASE, SVGA_MMIO_BASE, SVGA_MMIO_SIZE, SVGA_VRAM_SIZE } from './svga';
import {
	USB_UHCI_DEFAULT_IRQ,
	USB_UHCI_DEVICE_ID,
	USB_UHCI_IO_BASE,
	USB_UHCI_IO_SIZE,
	USB_UHCI_VENDOR_ID,
} from './usbTablet';
import {
	VBOX_VMMDEV_DEFAULT_IRQ,
	VBOX_VMMDEV_DEVICE_ID,
	VBOX_VMMDEV_IO_BASE,
	VBOX_VMMDEV_IO_SIZE,
	VBOX_VMMDEV_MMIO_BASE,
	VBOX_VMMDEV_MMIO_SIZE,
	VBOX_VMMDEV_VENDOR_ID,
} from './vboxVmmDev';

export const PCI_CONFIG_ADDRESS = 0x0CF8;
export const PCI_CONFIG_DATA = 0x0CFC;

export interface PciBarConfig {
	index: 0 | 1 | 2 | 3 | 4 | 5;
	base: number;
	size: number;
	isIo?: boolean;
	prefetchable?: boolean;
	onRelocate?: (newBase: number) => void;
}

export interface PciDeviceSpec {
	bus: number;
	slot: number;
	func: number;
	vendorId: number;
	deviceId: number;
	revisionId?: number;
	progIf?: number;
	subclass: number;
	classCode: number;
	headerType?: number;
	command?: number;
	status?: number;
	subsystemVendorId?: number;
	subsystemId?: number;
	interruptLine?: number;
	interruptPin?: number;
	bars?: PciBarConfig[];
}

export class PciDevice {
	readonly bus: number;
	readonly slot: number;
	readonly func: number;
	readonly config = new Uint8Array(256);
	private readonly bars = new Map<number, {
		size: number;
		mask: number;
		flags: number;
		probing: boolean;
		onRelocate?: (newBase: number) => void;
	}>();

	constructor(spec: PciDeviceSpec) {
		this.bus = spec.bus & 0xFF;
		this.slot = spec.slot & 0x1F;
		this.func = spec.func & 0x07;

		this.setU16Raw(0x00, spec.vendorId);
		this.setU16Raw(0x02, spec.deviceId);
		this.setU16Raw(0x04, spec.command ?? 0x0000);
		this.setU16Raw(0x06, spec.status ?? 0x0000);
		this.config[0x08] = (spec.revisionId ?? 0) & 0xFF;
		this.config[0x09] = (spec.progIf ?? 0) & 0xFF;
		this.config[0x0A] = spec.subclass & 0xFF;
		this.config[0x0B] = spec.classCode & 0xFF;
		this.config[0x0E] = (spec.headerType ?? 0x00) & 0xFF;
		this.setU16Raw(0x2C, spec.subsystemVendorId ?? spec.vendorId);
		this.setU16Raw(0x2E, spec.subsystemId ?? spec.deviceId);
		this.config[0x3C] = (spec.interruptLine ?? 0) & 0xFF;
		this.config[0x3D] = (spec.interruptPin ?? 0) & 0xFF;

		if (spec.bars) {
			for (const bar of spec.bars) {
				const off = 0x10 + bar.index * 4;
				const flags = bar.isIo ? 0x01 : (bar.prefetchable ? 0x08 : 0x00);
				const mask = (~(bar.size - 1)) >>> 0;
				const encoded = ((bar.base & mask) | flags) >>> 0;
				this.setU32Raw(off, encoded);
				this.bars.set(off, {
					size: bar.size,
					mask,
					flags,
					probing: false,
					onRelocate: bar.onRelocate,
				});
			}
		}
	}

	private setU16Raw(off: number, val: number): void {
		this.config[off] = val & 0xFF;
		this.config[off + 1] = (val >> 8) & 0xFF;
	}

	private setU32Raw(off: number, val: number): void {
		const v = val >>> 0;
		this.config[off] = v & 0xFF;
		this.config[off + 1] = (v >>> 8) & 0xFF;
		this.config[off + 2] = (v >>> 16) & 0xFF;
		this.config[off + 3] = (v >>> 24) & 0xFF;
	}

	private getU32Raw(off: number): number {
		return (
			this.config[off] |
			(this.config[off + 1] << 8) |
			(this.config[off + 2] << 16) |
			(this.config[off + 3] << 24)
		) >>> 0;
	}

	read8(offset: number): number {
		const off = offset & 0xFF;
		const barOff = off & 0xFC;
		const bar = this.bars.get(barOff);
		if (bar && bar.probing) {
			const val = (bar.mask | bar.flags) >>> 0;
			return (val >>> ((off & 3) * 8)) & 0xFF;
		}
		return this.config[off];
	}

	read16(offset: number): number {
		const off = offset & 0xFF;
		return this.read8(off) | (this.read8((off + 1) & 0xFF) << 8);
	}

	read32(offset: number): number {
		const off = offset & 0xFC;
		const bar = this.bars.get(off);
		if (bar && bar.probing) {
			return (bar.mask | bar.flags) >>> 0;
		}
		return this.getU32Raw(off);
	}

	private isReadOnlyByte(off: number): boolean {
		// Vendor ID, Device ID, Revision, Class Code, Header Type, Subsystem IDs
		if (off <= 0x03) return true;
		if (off >= 0x08 && off <= 0x0B) return true;
		if (off === 0x0E) return true;
		if (off >= 0x2C && off <= 0x2F) return true;
		if (off === 0x3D) return true;
		return false;
	}

	write8(offset: number, value: number): void {
		const off = offset & 0xFF;
		if (this.isReadOnlyByte(off)) return;
		if (off >= 0x10 && off < 0x28) {
			// BAR byte writes update only implemented BARs
			const barOff = off & 0xFC;
			const bar = this.bars.get(barOff);
			if (!bar) return;
			const cur = this.getU32Raw(barOff);
			const shift = (off & 3) * 8;
			const next = ((cur & ~(0xFF << shift)) | ((value & 0xFF) << shift)) >>> 0;
			this.write32(barOff, next);
			return;
		}
		this.config[off] = value & 0xFF;
	}

	write16(offset: number, value: number): void {
		const off = offset & 0xFF;
		this.write8(off, value & 0xFF);
		this.write8((off + 1) & 0xFF, (value >> 8) & 0xFF);
	}

	write32(offset: number, value: number): void {
		const off = offset & 0xFC;
		const v = value >>> 0;
		if (off >= 0x10 && off < 0x28) {
			const bar = this.bars.get(off);
			if (!bar) return;
			if (v === 0xFFFFFFFF || (v & bar.mask) === bar.mask) {
				bar.probing = true;
				return;
			}
			bar.probing = false;
			const aligned = (v & bar.mask) >>> 0;
			this.setU32Raw(off, (aligned | bar.flags) >>> 0);
			if (bar.onRelocate) {
				bar.onRelocate(aligned);
			}
			return;
		}
		for (let i = 0; i < 4; i++) {
			const byteOff = off + i;
			if (!this.isReadOnlyByte(byteOff)) {
				this.config[byteOff] = (v >>> (i * 8)) & 0xFF;
			}
		}
	}

	exportState(): {
		bus: number;
		slot: number;
		func: number;
		config: Uint8Array;
		probingBars: number[];
	} {
		const probingBars: number[] = [];
		for (const [off, bar] of this.bars) {
			if (bar.probing) probingBars.push(off);
		}
		probingBars.sort((a, b) => a - b);
		return {
			bus: this.bus,
			slot: this.slot,
			func: this.func,
			config: new Uint8Array(this.config),
			probingBars,
		};
	}

	importState(state: { config: Uint8Array; probingBars?: number[] }): void {
		this.config.set(state.config.subarray(0, Math.min(256, state.config.length)));
		const probing = new Set(state.probingBars ?? []);
		for (const [off, bar] of this.bars) {
			bar.probing = probing.has(off);
			if (bar.onRelocate) {
				const aligned = (this.getU32Raw(off) & bar.mask) >>> 0;
				bar.onRelocate(aligned);
			}
		}
	}
}

export interface PciBusOptions {
	vgaLfbBase?: number;
	vgaLfbSize?: number;
	onVgaBar0Relocate?: (newBase: number) => void;
	vgaMmioBase?: number;
	onVgaBar2Relocate?: (newBase: number) => void;
	nicIoBase?: number;
	nicIrq?: number;
	onNicBar0Relocate?: (newBase: number) => void;
	usbIoBase?: number;
	onUsbBar4Relocate?: (newBase: number) => void;
	ideBusMasterIoBase?: number;
	onIdeBar4Relocate?: (newBase: number) => void;
	ahciMmioBase?: number;
	ahciIrq?: number;
	onAhciBar5Relocate?: (newBase: number) => void;
	vmmDevIoBase?: number;
	vmmDevMmioBase?: number;
	vmmDevIrq?: number;
	onVmmDevBar0Relocate?: (newBase: number) => void;
	onVmmDevBar1Relocate?: (newBase: number) => void;
	/** Expose VirtualBox VMMDev (0x80EE:0xCAFE) on PCI 00:05.0. Disabled by default because
	 *  Windows has no inbox driver and raises "Found New Hardware: Base System Device" popups. */
	enableVmmDev?: boolean;
}

export interface PciIrqRouting {
	// the whole $PIR table (header and slot entries)
	table: Uint8Array;
	// the 16-byte slot entries alone, the format INT 1Ah AX=B10Eh returns
	entries: Uint8Array;
	// bitmap of the IRQs wired to PCI links
	pciIrqs: number;
}

function bdfKey(bus: number, slot: number, func: number): number {
	return ((bus & 0xFF) << 8) | ((slot & 0x1F) << 3) | (func & 0x07);
}

export class PciBus implements IoPortHandler {
	private configAddress = 0;
	private readonly devices = new Map<number, PciDevice>();

	constructor(options?: PciBusOptions) {
		const lfbBase = (options?.vgaLfbBase ?? SVGA_LFB_BASE) >>> 0;
		const lfbSize = (options?.vgaLfbSize ?? SVGA_VRAM_SIZE) >>> 0;

		// 00:00.0: Intel 82441FX (i440FX) Host Bridge
		this.addDevice(new PciDevice({
			bus: 0,
			slot: 0,
			func: 0,
			vendorId: 0x8086,
			deviceId: 0x1237,
			revisionId: 0x02,
			classCode: 0x06,
			subclass: 0x00,
			progIf: 0x00,
			headerType: 0x00,
			command: 0x0006,
			status: 0x0200,
		}));

		// 00:01.0: Intel 82371SB (PIIX3) ISA Bridge (multi-function)
		this.addDevice(new PciDevice({
			bus: 0,
			slot: 1,
			func: 0,
			vendorId: 0x8086,
			deviceId: 0x7000,
			revisionId: 0x00,
			classCode: 0x06,
			subclass: 0x01,
			progIf: 0x00,
			headerType: 0x80,
			command: 0x0007,
			status: 0x0200,
		}));

		// 00:01.1: Intel 82371SB (PIIX3) IDE Controller, legacy channels plus BMIDE at BAR4
		// (prog-if 0x80: bus master capable, both channels in compatibility mode)
		const ideDev = new PciDevice({
			bus: 0,
			slot: 1,
			func: 1,
			vendorId: 0x8086,
			deviceId: 0x7010,
			revisionId: 0x00,
			classCode: 0x01,
			subclass: 0x01,
			progIf: 0x80,
			headerType: 0x00,
			command: 0x0001,
			status: 0x0280,
			bars: [
				{
					index: 4,
					base: (options?.ideBusMasterIoBase ?? 0xC000) & 0xFFF0,
					size: 16,
					isIo: true,
					onRelocate: options?.onIdeBar4Relocate,
				},
			],
		});
		// PIIX3 IDETIM (0x40 primary, 0x42 secondary): set bit 15 (0x8000 IDE Decode Enable)
		// on primary so Win2k intelide.sys/pciidex.sys enumerates disk instead of STOP 0x7B.
		ideDev.config[0x40] = 0x00;
		ideDev.config[0x41] = 0x80;
		ideDev.config[0x42] = 0x00;
		ideDev.config[0x43] = 0x00;
		this.addDevice(ideDev);

		// 00:01.2: Intel 82371SB (PIIX3) USB 1.1 UHCI Controller (BAR4 I/O 0xC200, 32 bytes, IRQ 10)
		const usbIoBase = (options?.usbIoBase ?? USB_UHCI_IO_BASE) & 0xFFE0;
		const uhciDev = new PciDevice({
			bus: 0,
			slot: 1,
			func: 2,
			vendorId: USB_UHCI_VENDOR_ID,
			deviceId: USB_UHCI_DEVICE_ID,
			revisionId: 0x01,
			classCode: 0x0C,
			subclass: 0x03,
			progIf: 0x00,
			headerType: 0x00,
			command: 0x0005,
			status: 0x0280,
			interruptLine: USB_UHCI_DEFAULT_IRQ,
			interruptPin: 4,
			bars: [
				{
					index: 4,
					base: usbIoBase,
					size: USB_UHCI_IO_SIZE,
					isIo: true,
					onRelocate: options?.onUsbBar4Relocate,
				},
			],
		});
		uhciDev.config[0x60] = 0x10; // SBRN: USB 1.0/1.1 release number
		uhciDev.config[0xC0] = 0x00; // LEGSUP low
		uhciDev.config[0xC1] = 0x20; // LEGSUP high: PIRQD enabled, legacy SMI off
		this.addDevice(uhciDev);

		// 00:02.0: Bochs/QEMU VBE VGA adapter
		// BAR0 = 16 MiB prefetchable LFB at 0xE0000000
		// BAR2 = 4 KiB MMIO (QEMU stdvga EDID at 0x000..0x3FF, DISPI regs at 0x500..0x51F)
		const vgaMmioBase = (options?.vgaMmioBase ?? SVGA_MMIO_BASE) >>> 0;
		this.addDevice(new PciDevice({
			bus: 0,
			slot: 2,
			func: 0,
			vendorId: 0x1234,
			deviceId: 0x1111,
			revisionId: 0x02,
			classCode: 0x03,
			subclass: 0x00,
			progIf: 0x00,
			headerType: 0x00,
			command: 0x0003,
			status: 0x0000,
			bars: [
				{
					index: 0,
					base: lfbBase,
					size: lfbSize,
					isIo: false,
					prefetchable: true,
					onRelocate: options?.onVgaBar0Relocate,
				},
				{
					index: 2,
					base: vgaMmioBase,
					size: SVGA_MMIO_SIZE,
					isIo: false,
					prefetchable: false,
					onRelocate: options?.onVgaBar2Relocate,
				},
			],
		}));

		// 00:03.0: Realtek RTL8029AS / NE2000 PCI Ethernet NIC (BAR0 I/O 0xC101, 32 bytes, IRQ 11)
		const nicIoBase = (options?.nicIoBase ?? NE2000_PCI_IO_BASE) & 0xFFE0;
		this.addDevice(new PciDevice({
			bus: 0,
			slot: 3,
			func: 0,
			vendorId: 0x10EC,
			deviceId: 0x8029,
			revisionId: 0x00,
			classCode: 0x02,
			subclass: 0x00,
			progIf: 0x00,
			headerType: 0x00,
			command: 0x0001,
			status: 0x0200,
			interruptLine: options?.nicIrq ?? NE2000_DEFAULT_IRQ,
			interruptPin: 1,
			bars: [
				{
					index: 0,
					base: nicIoBase,
					size: NE2000_IO_SIZE,
					isIo: true,
					onRelocate: options?.onNicBar0Relocate,
				},
			],
		}));

		// 00:04.0: Intel ICH9 AHCI 1.2 SATA Controller (optional, enabled for Vista/Win7+ guests)
		if (options?.ahciMmioBase !== undefined) {
			this.addDevice(new PciDevice({
				bus: 0,
				slot: 4,
				func: 0,
				vendorId: AHCI_VENDOR_ID,
				deviceId: AHCI_DEVICE_ID,
				revisionId: 0x02,
				classCode: 0x01,
				subclass: 0x06,
				progIf: 0x01,
				headerType: 0x00,
				command: 0x0007, // IO + Memory + Bus Master
				status: 0x0200,
				interruptLine: options.ahciIrq ?? AHCI_DEFAULT_IRQ,
				interruptPin: 1,
				bars: [
					{
						index: 5,
						base: options.ahciMmioBase >>> 0,
						size: AHCI_MMIO_SIZE,
						isIo: false,
						prefetchable: false,
						onRelocate: options.onAhciBar5Relocate,
					},
				],
			}));
		}

		// 00:05.0: VirtualBox VMMDev (0x80EE:0xCAFE, BAR0 I/O 32B, BAR1 MMIO 4 KiB, IRQ 9)
		// Opt-in only: Windows has no inbox driver for 80EE:CAFE (class 08:80) and launches
		// "Found New Hardware: Base System Device" / driver-install popups when present.
		if (options?.enableVmmDev) {
			const vmmDevIoBase = (options?.vmmDevIoBase ?? VBOX_VMMDEV_IO_BASE) & 0xFFE0;
			const vmmDevMmioBase = (options?.vmmDevMmioBase ?? VBOX_VMMDEV_MMIO_BASE) >>> 0;
			this.addDevice(new PciDevice({
				bus: 0,
				slot: 5,
				func: 0,
				vendorId: VBOX_VMMDEV_VENDOR_ID,
				deviceId: VBOX_VMMDEV_DEVICE_ID,
				revisionId: 0x00,
				classCode: 0x08,
				subclass: 0x80,
				progIf: 0x00,
				headerType: 0x00,
				command: 0x0007, // IO + Memory + Bus Master
				status: 0x0200,
				interruptLine: options?.vmmDevIrq ?? VBOX_VMMDEV_DEFAULT_IRQ,
				interruptPin: 1,
				bars: [
					{
						index: 0,
						base: vmmDevIoBase,
						size: VBOX_VMMDEV_IO_SIZE,
						isIo: true,
						onRelocate: options?.onVmmDevBar0Relocate,
					},
					{
						index: 1,
						base: vmmDevMmioBase,
						size: VBOX_VMMDEV_MMIO_SIZE,
						isIo: false,
						prefetchable: false,
						onRelocate: options?.onVmmDevBar1Relocate,
					},
				],
			}));
		}
	}

	attachToMemory(memory: DosMemory): void {
		memory.registerIoPortRange(PCI_CONFIG_ADDRESS, PCI_CONFIG_DATA + 3, this);
	}

	addDevice(device: PciDevice): void {
		this.devices.set(bdfKey(device.bus, device.slot, device.func), device);
	}

	getDevice(bus: number, slot: number, func: number): PciDevice | null {
		return this.devices.get(bdfKey(bus, slot, func)) ?? null;
	}

	// Gives the functions that model QEMU devices QEMU's subsystem IDs. Windows keys an installed
	// PCI device by vendor, device, subsystem and revision, and the NT disk images were installed
	// under QEMU: with the vendor:device subsystem the PciDevice default reports, every function
	// looked like new hardware, VBEMP never bound to the VGA on Windows 2000, and XP raised a
	// Found New Hardware wizard per device. Older QEMU (the Windows 2000 and XP images) left the
	// i440FX and PIIX3 ISA bridges at 0000:0000; newer QEMU (Tiny 10) gives them 1AF4:1100 too.
	setQemuSubsystemIds(legacyBridges: boolean): void {
		const QEMU_MODELED = new Set([0x80861237, 0x80867000, 0x80867010, 0x80867020, 0x12341111, 0x10ec8029, 0x8086100e]);
		for (const dev of this.devices.values()) {
			const vendor = dev.config[0] | (dev.config[1] << 8);
			const device = dev.config[2] | (dev.config[3] << 8);
			const id = ((vendor << 16) | device) >>> 0;
			if (!QEMU_MODELED.has(id)) continue;
			const bridge = id === 0x80861237 || id === 0x80867000;
			const [sv, sd] = bridge && legacyBridges ? [0, 0] : [0x1af4, 0x1100];
			dev.config[0x2C] = sv & 0xFF;
			dev.config[0x2D] = sv >>> 8;
			dev.config[0x2E] = sd & 0xFF;
			dev.config[0x2F] = sd >>> 8;
		}
	}

	removeDevice(bus: number, slot: number, func: number): PciDevice | null {
		const key = bdfKey(bus, slot, func);
		const device = this.devices.get(key) ?? null;
		this.devices.delete(key);
		return device;
	}

	removeVmmDev(): PciDevice | null {
		for (const [key, dev] of this.devices) {
			const vendor = dev.config[0] | (dev.config[1] << 8);
			const device = dev.config[2] | (dev.config[3] << 8);
			if (vendor === VBOX_VMMDEV_VENDOR_ID && device === VBOX_VMMDEV_DEVICE_ID) {
				this.devices.delete(key);
				return dev;
			}
		}
		return null;
	}

	// PCI IRQ routing table ($PIR, PCI IRQ Routing Table Specification 1.0) for the devices'
	// fixed interrupt lines, with the PIIX3 PIRQ route control registers (0x60..0x63) set to
	// match. Windows 9x PCI.VXD and the NT HALs route PCI interrupts from this table; without
	// it Windows 98 leaves the RTL8029 unrouted and disables its I/O BAR. Each link allows only
	// the IRQ its device is wired to, because the emulated devices cannot be re-steered.
	buildIrqRouting(): PciIrqRouting {
		const router = this.getDevice(0, 1, 0);
		const linkIrqs: number[] = [];
		const slots = new Map<number, Array<{ link: number; bitmap: number }>>();
		const keys = Array.from(this.devices.keys()).sort((a, b) => a - b);
		for (const k of keys) {
			const dev = this.devices.get(k)!;
			if (dev.bus !== 0) continue;
			const pin = dev.config[0x3D];
			const irq = dev.config[0x3C];
			if (pin < 1 || pin > 4 || irq < 1 || irq > 15 || irq === 2) continue;
			let link = linkIrqs.indexOf(irq);
			if (link < 0) {
				if (linkIrqs.length === 4) continue;
				link = linkIrqs.push(irq) - 1;
			}
			let pins = slots.get(dev.slot);
			if (pins === undefined) {
				pins = [0, 1, 2, 3].map(() => ({ link: 0, bitmap: 0 }));
				slots.set(dev.slot, pins);
			}
			pins[pin - 1] = { link: 0x60 + link, bitmap: 1 << irq };
		}
		if (router !== null) {
			for (let i = 0; i < 4; i++) router.config[0x60 + i] = i < linkIrqs.length ? linkIrqs[i] : 0x80;
		}
		const slotList = Array.from(slots.keys()).sort((a, b) => a - b);
		const entries = new Uint8Array(slotList.length * 16);
		slotList.forEach((slot, i) => {
			const e = i * 16;
			entries[e] = 0;
			entries[e + 1] = slot << 3;
			slots.get(slot)!.forEach((p, j) => {
				entries[e + 2 + j * 3] = p.link;
				entries[e + 3 + j * 3] = p.bitmap & 0xFF;
				entries[e + 4 + j * 3] = (p.bitmap >>> 8) & 0xFF;
			});
			// slot number 0: the devices are on the system board
			entries[e + 14] = 0;
		});
		const table = new Uint8Array(32 + entries.length);
		table.set([0x24, 0x50, 0x49, 0x52], 0); // "$PIR"
		table[4] = 0x00;
		table[5] = 0x01; // version 1.0
		table[6] = table.length & 0xFF;
		table[7] = (table.length >>> 8) & 0xFF;
		table[8] = 0; // router bus
		table[9] = (1 << 3) | 0; // router 00:01.0 (PIIX3)
		// compatible router 8086:122E, the PIIX ID that Windows 9x and NT know the PIRQ layout of
		table.set([0x86, 0x80, 0x2E, 0x12], 12);
		table.set(entries, 32);
		let sum = 0;
		for (let i = 0; i < table.length; i++) sum += table[i];
		table[31] = (0x100 - (sum & 0xFF)) & 0xFF;
		let pciIrqs = 0;
		for (const irq of linkIrqs) pciIrqs |= 1 << irq;
		return { table, entries, pciIrqs };
	}

	private resolveTarget(dataPort: number): { device: PciDevice; offset: number } | null {
		if ((this.configAddress & 0x80000000) === 0) return null;
		const bus = (this.configAddress >>> 16) & 0xFF;
		const slot = (this.configAddress >>> 11) & 0x1F;
		const func = (this.configAddress >>> 8) & 0x07;
		const regBase = this.configAddress & 0xFC;
		const device = this.devices.get(bdfKey(bus, slot, func));
		if (!device) return null;
		const byteOff = (regBase + (dataPort - PCI_CONFIG_DATA)) & 0xFF;
		return { device, offset: byteOff };
	}

	in8(port: number): number {
		if (port >= PCI_CONFIG_ADDRESS && port <= PCI_CONFIG_ADDRESS + 3) {
			const shift = (port - PCI_CONFIG_ADDRESS) * 8;
			return (this.configAddress >>> shift) & 0xFF;
		}
		if (port >= PCI_CONFIG_DATA && port <= PCI_CONFIG_DATA + 3) {
			const target = this.resolveTarget(port);
			return target ? target.device.read8(target.offset) : 0xFF;
		}
		return 0xFF;
	}

	out8(port: number, value: number): void {
		const v = value & 0xFF;
		if (port >= PCI_CONFIG_ADDRESS && port <= PCI_CONFIG_ADDRESS + 3) {
			const shift = (port - PCI_CONFIG_ADDRESS) * 8;
			this.configAddress = ((this.configAddress & ~(0xFF << shift)) | (v << shift)) >>> 0;
			this.configAddress = (this.configAddress & 0x80FFFFFC) >>> 0;
			return;
		}
		if (port >= PCI_CONFIG_DATA && port <= PCI_CONFIG_DATA + 3) {
			const target = this.resolveTarget(port);
			if (target) target.device.write8(target.offset, v);
		}
	}

	in16(port: number): number {
		if (port === PCI_CONFIG_ADDRESS || port === PCI_CONFIG_ADDRESS + 2) {
			const shift = (port - PCI_CONFIG_ADDRESS) * 8;
			return (this.configAddress >>> shift) & 0xFFFF;
		}
		if (port >= PCI_CONFIG_DATA && port <= PCI_CONFIG_DATA + 2) {
			const target = this.resolveTarget(port);
			return target ? target.device.read16(target.offset) : 0xFFFF;
		}
		return this.in8(port) | (this.in8(port + 1) << 8);
	}

	out16(port: number, value: number): void {
		const v = value & 0xFFFF;
		if (port === PCI_CONFIG_ADDRESS || port === PCI_CONFIG_ADDRESS + 2) {
			const shift = (port - PCI_CONFIG_ADDRESS) * 8;
			this.configAddress = ((this.configAddress & ~(0xFFFF << shift)) | (v << shift)) >>> 0;
			this.configAddress = (this.configAddress & 0x80FFFFFC) >>> 0;
			return;
		}
		if (port >= PCI_CONFIG_DATA && port <= PCI_CONFIG_DATA + 2) {
			const target = this.resolveTarget(port);
			if (target) target.device.write16(target.offset, v);
			return;
		}
		this.out8(port, v & 0xFF);
		this.out8(port + 1, (v >> 8) & 0xFF);
	}

	in32(port: number): number {
		if (port === PCI_CONFIG_ADDRESS) {
			return this.configAddress >>> 0;
		}
		if (port === PCI_CONFIG_DATA) {
			const target = this.resolveTarget(PCI_CONFIG_DATA);
			return target ? target.device.read32(target.offset) : 0xFFFFFFFF;
		}
		return (this.in16(port) | (this.in16(port + 2) << 16)) >>> 0;
	}

	out32(port: number, value: number): void {
		const v = value >>> 0;
		if (port === PCI_CONFIG_ADDRESS) {
			this.configAddress = (v & 0x80FFFFFC) >>> 0;
			return;
		}
		if (port === PCI_CONFIG_DATA) {
			const target = this.resolveTarget(PCI_CONFIG_DATA);
			if (target) target.device.write32(target.offset, v);
			return;
		}
		this.out16(port, v & 0xFFFF);
		this.out16(port + 2, (v >>> 16) & 0xFFFF);
	}

	exportState(): {
		configAddress: number;
		devices: Array<ReturnType<PciDevice['exportState']>>;
	} {
		const keys = Array.from(this.devices.keys()).sort((a, b) => a - b);
		return {
			configAddress: this.configAddress >>> 0,
			devices: keys.map((k) => this.devices.get(k)!.exportState()),
		};
	}

	importState(state: ReturnType<PciBus['exportState']>): void {
		this.configAddress = state.configAddress >>> 0;
		for (const devState of state.devices) {
			const key = bdfKey(devState.bus, devState.slot, devState.func);
			const dev = this.devices.get(key);
			if (dev) {
				dev.importState(devState);
			}
		}
	}
}

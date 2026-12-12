// vibeDOS VirtualBox VMMDev PCI device (0x80EE:0xCAFE) for guest display resize,
// host time, mouse status, and guest additions info handshakes.

import type { DosMemory, IoPortHandler, MmioHandler } from './memory';

export const VBOX_VMMDEV_VENDOR_ID = 0x80EE;
export const VBOX_VMMDEV_DEVICE_ID = 0xCAFE;
export const VBOX_VMMDEV_IO_BASE = 0xC300;
export const VBOX_VMMDEV_IO_SIZE = 32;
export const VBOX_VMMDEV_MMIO_BASE = 0xFEBE0000;
export const VBOX_VMMDEV_MMIO_SIZE = 0x1000;
export const VBOX_VMMDEV_DEFAULT_IRQ = 9;

export const VMMDEV_MEMORY_VERSION = 0x00010003;
export const VMMDEV_REQUEST_HEADER_VERSION = 0x00010001;

// VMMDev request type IDs
export const VMMDevReq_GetMouseStatus = 1;
export const VMMDevReq_SetMouseStatus = 2;
export const VMMDevReq_GetHostTime = 10;
export const VMMDevReq_AcknowledgeEvents = 41;
export const VMMDevReq_CtlGuestFilterMask = 42;
export const VMMDevReq_ReportGuestInfo = 50;
export const VMMDevReq_GetDisplayChangeRequest = 51;
export const VMMDevReq_GetDisplayChangeRequest2 = 54;
export const VMMDevReq_ReportGuestInfo2 = 58;

// VMMDev host event bits
export const VMMDEV_EVENT_MOUSE_CAPABILITIES_CHANGED = 1 << 0;
export const VMMDEV_EVENT_HGCM = 1 << 1;
export const VMMDEV_EVENT_DISPLAY_CHANGE_REQUEST = 1 << 2;
export const VMMDEV_EVENT_SEAMLESS_MODE_CHANGE_REQUEST = 1 << 3;
export const VMMDEV_EVENT_BALLOON_CHANGE_REQUEST = 1 << 4;
export const VMMDEV_EVENT_MOUSE_POSITION_CHANGED = 1 << 5;
export const VMMDEV_EVENT_STATISTICS_INTERVAL_CHANGE_REQUEST = 1 << 6;
export const VMMDEV_EVENT_VRDP = 1 << 7;
export const VMMDEV_EVENT_DISPLAY_CHANGE_REQUEST2 = 1 << 8;

// VMMDev status codes
export const VINF_SUCCESS = 0;
export const VERR_INVALID_PARAMETER = -2;
export const VERR_NOT_SUPPORTED = -12;

export interface VBoxVmmDevState {
	hostEvents: number;
	guestFilterMask: number;
	displayWidth: number;
	displayHeight: number;
	displayBpp: number;
	displayIndex: number;
	mouseFeatures: number;
	mouseX: number;
	mouseY: number;
	guestInterfaceVersion: number;
	guestOsType: number;
	additionsMajor: number;
	additionsMinor: number;
	additionsBuild: number;
	additionsRevision: number;
	additionsFeatures: number;
}

export class VBoxVmmDev implements IoPortHandler {
	ioBase: number;
	mmioBase: number;
	readonly irq: number;
	onIrqRaised?: () => void;

	private memory: DosMemory | null = null;
	private hostEvents = 0;
	private guestFilterMask = 0;

	private displayWidth = 1280;
	private displayHeight = 720;
	private displayBpp = 32;
	private displayIndex = 0;

	private mouseFeatures = 0;
	private mouseX = 0;
	private mouseY = 0;

	private guestInterfaceVersion = 0;
	private guestOsType = 0;
	private additionsMajor = 0;
	private additionsMinor = 0;
	private additionsBuild = 0;
	private additionsRevision = 0;
	private additionsFeatures = 0;

	private readonly mmioHandler: MmioHandler;

	constructor(
		ioBase = VBOX_VMMDEV_IO_BASE,
		mmioBase = VBOX_VMMDEV_MMIO_BASE,
		irq = VBOX_VMMDEV_DEFAULT_IRQ,
	) {
		this.ioBase = ioBase & 0xFFE0;
		this.mmioBase = mmioBase >>> 0;
		this.irq = irq & 0x0F;

		this.mmioHandler = {
			read8: (offset) => this.readMmio8(offset),
			write8: (offset, value) => this.writeMmio8(offset, value),
			read16: (offset) => this.readMmio16(offset),
			write16: (offset, value) => this.writeMmio16(offset, value),
			read32: (offset) => this.readMmio32(offset),
			write32: (offset, value) => this.writeMmio32(offset, value),
		};
	}

	attachToMemory(memory: DosMemory): void {
		this.memory = memory;
		memory.registerIoPortRange(this.ioBase, this.ioBase + VBOX_VMMDEV_IO_SIZE - 1, this);
		memory.registerMmio(this.mmioBase, VBOX_VMMDEV_MMIO_SIZE, this.mmioHandler);
	}

	relocateIoBase(memory: DosMemory, newBase: number): void {
		const aligned = newBase & 0xFFE0;
		if (aligned < 0x100 || aligned === this.ioBase) return;
		memory.unregisterIoPortRange(this.ioBase, this.ioBase + VBOX_VMMDEV_IO_SIZE - 1);
		this.ioBase = aligned;
		memory.registerIoPortRange(this.ioBase, this.ioBase + VBOX_VMMDEV_IO_SIZE - 1, this);
	}

	relocateMmioBase(memory: DosMemory, newBase: number): void {
		const aligned = (newBase & ~0xFFF) >>> 0;
		// Never map MMIO over low RAM / IVT (e.g. BAR1 === 0 restored from older snapshots).
		if (aligned < 0x100000 || aligned === this.mmioBase) return;
		memory.unregisterMmio(this.mmioBase);
		this.mmioBase = aligned;
		memory.registerMmio(this.mmioBase, VBOX_VMMDEV_MMIO_SIZE, this.mmioHandler);
	}

	reset(): void {
		this.hostEvents = 0;
		this.guestFilterMask = 0;
		this.mouseFeatures = 0;
		this.guestInterfaceVersion = 0;
		this.guestOsType = 0;
		this.additionsMajor = 0;
		this.additionsMinor = 0;
		this.additionsBuild = 0;
		this.additionsRevision = 0;
		this.additionsFeatures = 0;
	}

	// BAR0/BAR1 bases come back through the PCI config restore; this is the register state a
	// guest additions driver negotiated (filter mask, pending events, mouse features, guest info)
	exportState(): VBoxVmmDevState {
		return {
			hostEvents: this.hostEvents >>> 0,
			guestFilterMask: this.guestFilterMask >>> 0,
			displayWidth: this.displayWidth >>> 0,
			displayHeight: this.displayHeight >>> 0,
			displayBpp: this.displayBpp >>> 0,
			displayIndex: this.displayIndex >>> 0,
			mouseFeatures: this.mouseFeatures >>> 0,
			mouseX: this.mouseX,
			mouseY: this.mouseY,
			guestInterfaceVersion: this.guestInterfaceVersion >>> 0,
			guestOsType: this.guestOsType >>> 0,
			additionsMajor: this.additionsMajor,
			additionsMinor: this.additionsMinor,
			additionsBuild: this.additionsBuild >>> 0,
			additionsRevision: this.additionsRevision >>> 0,
			additionsFeatures: this.additionsFeatures >>> 0,
		};
	}

	importState(state: VBoxVmmDevState): void {
		this.hostEvents = (state.hostEvents ?? 0) >>> 0;
		this.guestFilterMask = (state.guestFilterMask ?? 0) >>> 0;
		this.displayWidth = (state.displayWidth ?? 1280) >>> 0;
		this.displayHeight = (state.displayHeight ?? 720) >>> 0;
		this.displayBpp = (state.displayBpp ?? 32) >>> 0;
		this.displayIndex = (state.displayIndex ?? 0) >>> 0;
		this.mouseFeatures = (state.mouseFeatures ?? 0) >>> 0;
		this.mouseX = (state.mouseX ?? 0) & 0xFFFF;
		this.mouseY = (state.mouseY ?? 0) & 0xFFFF;
		this.guestInterfaceVersion = (state.guestInterfaceVersion ?? 0) >>> 0;
		this.guestOsType = (state.guestOsType ?? 0) >>> 0;
		this.additionsMajor = (state.additionsMajor ?? 0) & 0xFFFF;
		this.additionsMinor = (state.additionsMinor ?? 0) & 0xFFFF;
		this.additionsBuild = (state.additionsBuild ?? 0) >>> 0;
		this.additionsRevision = (state.additionsRevision ?? 0) >>> 0;
		this.additionsFeatures = (state.additionsFeatures ?? 0) >>> 0;
	}

	setGuestFilterMask(mask: number): void {
		this.guestFilterMask = mask >>> 0;
		this.raiseIrqIfPending();
	}

	getGuestFilterMask(): number {
		return this.guestFilterMask >>> 0;
	}

	getPendingHostEvents(): number {
		return this.hostEvents >>> 0;
	}

	setMousePosition(x: number, y: number): void {
		this.mouseX = Math.max(0, Math.min(0xFFFF, Math.round(x)));
		this.mouseY = Math.max(0, Math.min(0xFFFF, Math.round(y)));
		if ((this.guestFilterMask & VMMDEV_EVENT_MOUSE_POSITION_CHANGED) !== 0) {
			this.hostEvents = (this.hostEvents | VMMDEV_EVENT_MOUSE_POSITION_CHANGED) >>> 0;
			this.raiseIrqIfPending();
		}
	}

	getGuestInfo(): {
		interfaceVersion: number;
		osType: number;
		additionsMajor: number;
		additionsMinor: number;
		additionsBuild: number;
		additionsRevision: number;
		additionsFeatures: number;
	} {
		return {
			interfaceVersion: this.guestInterfaceVersion,
			osType: this.guestOsType,
			additionsMajor: this.additionsMajor,
			additionsMinor: this.additionsMinor,
			additionsBuild: this.additionsBuild,
			additionsRevision: this.additionsRevision,
			additionsFeatures: this.additionsFeatures,
		};
	}

	setDisplayChangeRequest(width: number, height: number, bpp = 32, display = 0): void {
		this.displayWidth = Math.max(1, Math.trunc(width)) >>> 0;
		this.displayHeight = Math.max(1, Math.trunc(height)) >>> 0;
		this.displayBpp = Math.max(8, Math.trunc(bpp)) >>> 0;
		this.displayIndex = Math.max(0, Math.trunc(display)) >>> 0;
		this.hostEvents = (
			this.hostEvents |
			VMMDEV_EVENT_DISPLAY_CHANGE_REQUEST |
			VMMDEV_EVENT_DISPLAY_CHANGE_REQUEST2
		) >>> 0;
		this.raiseIrqIfPending();
	}

	private hasFilteredEvents(): boolean {
		return ((this.hostEvents & this.guestFilterMask) >>> 0) !== 0;
	}

	private raiseIrqIfPending(): void {
		if (!this.hasFilteredEvents()) return;
		this.memory?.raiseIrq(this.irq);
		this.onIrqRaised?.();
	}

	// BAR1 MMIO (VMMDevMemory layout)
	private readMmio32(offset: number): number {
		const off = offset & 0xFFC;
		switch (off) {
			case 0x00: return VBOX_VMMDEV_MMIO_SIZE;
			case 0x04: return VMMDEV_MEMORY_VERSION;
			case 0x08: return this.hasFilteredEvents() ? 1 : 0; // V.V1_04.fHaveEvents
			case 0x0C: return this.hostEvents >>> 0;
			case 0x10: return this.guestFilterMask >>> 0;
			default: return 0;
		}
	}

	private writeMmio32(offset: number, value: number): void {
		const off = offset & 0xFFC;
		if (off === 0x10) {
			this.guestFilterMask = value >>> 0;
			this.raiseIrqIfPending();
		}
	}

	private readMmio16(offset: number): number {
		const aligned = offset & 0xFFC;
		const shift = (offset & 2) * 8;
		return (this.readMmio32(aligned) >>> shift) & 0xFFFF;
	}

	private writeMmio16(offset: number, value: number): void {
		const aligned = offset & 0xFFC;
		if (aligned === 0x10) {
			const shift = (offset & 2) * 8;
			const cur = this.guestFilterMask >>> 0;
			const mask = (0xFFFF << shift) >>> 0;
			this.guestFilterMask = ((cur & ~mask) | ((value & 0xFFFF) << shift)) >>> 0;
			this.raiseIrqIfPending();
		}
	}

	private readMmio8(offset: number): number {
		const aligned = offset & 0xFFC;
		const shift = (offset & 3) * 8;
		return (this.readMmio32(aligned) >>> shift) & 0xFF;
	}

	private writeMmio8(offset: number, value: number): void {
		const aligned = offset & 0xFFC;
		if (aligned === 0x10) {
			const shift = (offset & 3) * 8;
			const cur = this.guestFilterMask >>> 0;
			const mask = (0xFF << shift) >>> 0;
			this.guestFilterMask = ((cur & ~mask) | ((value & 0xFF) << shift)) >>> 0;
			this.raiseIrqIfPending();
		}
	}

	// BAR0 I/O Port Handler
	in8(_port: number): number {
		return 0;
	}

	out8(_port: number, _value: number): void {
		// Debug char port (BAR0 + 4) is accepted as a no-op.
	}

	in16(_port: number): number {
		return 0;
	}

	out16(_port: number, _value: number): void {
		// No 16-bit request submission; VMMDev uses 32-bit OUT DX, EAX at BAR0 + 0.
	}

	in32(_port: number): number {
		return 0;
	}

	out32(port: number, value: number): void {
		if (port === this.ioBase) {
			this.handleRequest(value >>> 0);
		}
	}

	handleRequest(reqPhys: number): void {
		const mem = this.memory;
		if (!mem) return;

		const size = mem.readPhys32(reqPhys + 0);
		const version = mem.readPhys32(reqPhys + 4);
		const reqType = mem.readPhys32(reqPhys + 8);

		if (size < 24 || version !== VMMDEV_REQUEST_HEADER_VERSION) {
			mem.writePhys32(reqPhys + 12, VERR_INVALID_PARAMETER >>> 0);
			return;
		}

		let rc = VINF_SUCCESS;

		switch (reqType) {
			case VMMDevReq_GetMouseStatus: {
				if (size < 36) {
					rc = VERR_INVALID_PARAMETER;
					break;
				}
				mem.writePhys32(reqPhys + 24, this.mouseFeatures >>> 0);
				mem.writePhys32(reqPhys + 28, this.mouseX >>> 0);
				mem.writePhys32(reqPhys + 32, this.mouseY >>> 0);
				break;
			}
			case VMMDevReq_SetMouseStatus: {
				if (size < 28) {
					rc = VERR_INVALID_PARAMETER;
					break;
				}
				this.mouseFeatures = mem.readPhys32(reqPhys + 24) >>> 0;
				break;
			}
			case VMMDevReq_GetHostTime: {
				if (size < 32) {
					rc = VERR_INVALID_PARAMETER;
					break;
				}
				const nowMs = BigInt(Date.now());
				mem.writePhys32(reqPhys + 24, Number(nowMs & 0xFFFFFFFFn) >>> 0);
				mem.writePhys32(reqPhys + 28, Number((nowMs >> 32n) & 0xFFFFFFFFn) >>> 0);
				break;
			}
			case VMMDevReq_AcknowledgeEvents: {
				if (size < 28) {
					rc = VERR_INVALID_PARAMETER;
					break;
				}
				mem.writePhys32(reqPhys + 24, this.hostEvents >>> 0);
				this.hostEvents = 0;
				break;
			}
			case VMMDevReq_CtlGuestFilterMask: {
				if (size < 32) {
					rc = VERR_INVALID_PARAMETER;
					break;
				}
				const orMask = mem.readPhys32(reqPhys + 24) >>> 0;
				const notMask = mem.readPhys32(reqPhys + 28) >>> 0;
				this.guestFilterMask = ((this.guestFilterMask | orMask) & ~notMask) >>> 0;
				this.raiseIrqIfPending();
				break;
			}
			case VMMDevReq_ReportGuestInfo: {
				if (size < 32) {
					rc = VERR_INVALID_PARAMETER;
					break;
				}
				this.guestInterfaceVersion = mem.readPhys32(reqPhys + 24) >>> 0;
				this.guestOsType = mem.readPhys32(reqPhys + 28) >>> 0;
				break;
			}
			case VMMDevReq_ReportGuestInfo2: {
				if (size < 40) {
					rc = VERR_INVALID_PARAMETER;
					break;
				}
				this.additionsMajor = mem.readPhys16(reqPhys + 24);
				this.additionsMinor = mem.readPhys16(reqPhys + 26);
				this.additionsBuild = mem.readPhys32(reqPhys + 28) >>> 0;
				this.additionsRevision = mem.readPhys32(reqPhys + 32) >>> 0;
				this.additionsFeatures = mem.readPhys32(reqPhys + 36) >>> 0;
				break;
			}
			case VMMDevReq_GetDisplayChangeRequest: {
				if (size < 40) {
					rc = VERR_INVALID_PARAMETER;
					break;
				}
				const eventAck = mem.readPhys32(reqPhys + 36);
				mem.writePhys32(reqPhys + 24, this.displayWidth >>> 0);
				mem.writePhys32(reqPhys + 28, this.displayHeight >>> 0);
				mem.writePhys32(reqPhys + 32, this.displayBpp >>> 0);
				if (eventAck !== 0) {
					this.hostEvents = (
						this.hostEvents &
						~(VMMDEV_EVENT_DISPLAY_CHANGE_REQUEST | VMMDEV_EVENT_DISPLAY_CHANGE_REQUEST2)
					) >>> 0;
				}
				break;
			}
			case VMMDevReq_GetDisplayChangeRequest2: {
				if (size < 44) {
					rc = VERR_INVALID_PARAMETER;
					break;
				}
				const eventAck = mem.readPhys32(reqPhys + 36);
				mem.writePhys32(reqPhys + 24, this.displayWidth >>> 0);
				mem.writePhys32(reqPhys + 28, this.displayHeight >>> 0);
				mem.writePhys32(reqPhys + 32, this.displayBpp >>> 0);
				mem.writePhys32(reqPhys + 40, this.displayIndex >>> 0);
				if (eventAck !== 0) {
					this.hostEvents = (
						this.hostEvents &
						~(VMMDEV_EVENT_DISPLAY_CHANGE_REQUEST | VMMDEV_EVENT_DISPLAY_CHANGE_REQUEST2)
					) >>> 0;
				}
				break;
			}
			default: {
				rc = VERR_NOT_SUPPORTED;
				break;
			}
		}

		mem.writePhys32(reqPhys + 12, rc >>> 0);
	}
}

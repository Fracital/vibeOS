// vibeDOS machine orchestrator: wires DosMemory, VgaController, BochsSvga, IdeController,
// PciBus, SerialMouse, InPortMouse, DualDmaController, AudioHardware, DosExtenders, Cpu16, PcBios, and DosKernel.

import {
	ACPI_PM1A_EVT_BLK,
	ACPI_PM_TMR_BLK,
	ACPI_PM_TMR_LEN,
	ACPI_RESET_REG_PORT,
	ACPI_SCI_INT,
	ACPI_SMI_CMD_PORT,
	AcpiPmDevice,
} from './acpi';
import { AhciController } from './ahci';
import {
	APIC_DELIVERY_FIXED,
	APIC_DELIVERY_INIT,
	APIC_DELIVERY_SIPI,
	APIC_SHORTHAND_ALL_EXCL,
	APIC_SHORTHAND_ALL_INCL,
	APIC_SHORTHAND_NONE,
	APIC_SHORTHAND_SELF,
	IoApic,
	LOCAL_APIC_BASE,
	LOCAL_APIC_SIZE,
	LocalApic,
} from './apic';
import { AudioHardware } from './audioHardware';
import {
	EL_TORITO_SECTOR_SIZE,
	PcBios,
	VBE_MODES,
	parseElToritoBootInfo,
	type DiskImage,
} from './bios';
import { Cpu16, FLAG_IF } from './cpu16';
import { DualDmaController } from './dma';
import { DosExtenders } from './dosExtenders';
import { DosKernel, MemoryDosFs, parseMzHeader, parseNeHeader, type DosFsLike } from './dosKernel';
import { patchWin9xHighMemory, type Win9xPatchResult } from './fatPatch';
import {
	CB_DISPLAY_RESIZE,
	CB_DISPLAY_RESIZE_RET,
	GuestDisplayResizer,
} from './guestDisplayResize';
import { GuestDisplayResizer64 } from './guestDisplayResize64';
import { HPET_BASE, HPET_SIZE, HpetDevice } from './hpet';
import { HyperVEnlightenments } from './hyperv';
import {
	HltIdleWarper,
	HyperVApicAssistPage,
	HyperVReferenceTscPage,
} from './hypervisorWasm';
import { IdeController, MemoryIdeBlockDevice, type IdeBlockDevice } from './ide';
import { DosMemory, type DosMemoryOptions } from './memory';
import {
	HOMING_FAST_STEP,
	MAX_UNACCEL_MOUSE_STEP,
	SubpixelDeltaAccumulator,
	buildCornerHomingSteps,
	computePaintedVideoRect,
	mapClientToGuestCoords,
	splitMouseDelta,
} from './mouseSync';
import { GuestKernelHle } from './guestKernelHle';
import { GuestKernelHle64, isNt52GuestHint, type GuestHle64Profile, type GuestPhysMemory64, type Hle64Telemetry } from './guestKernelHle64';
import { detectGuestKernelMouse } from './guestMouseSync';
import { probeBootDisk, type BootDiskProbe } from './bootDiskProbe';
import { ntDirectBootFromDisk, type NtDirectBootOutcome } from './ntDirectBootDisk';
import { E1000Nic, E1000_PCI_SLOT, createE1000PciDevice } from './e1000';
import type { GuestNic, NicModel } from './guestNic';
import { Ne2000Nic } from './ne2000';
import { PciBus, type PciDevice } from './pci';
import { InPortMouse, SerialMouse } from './serialMouse';
import {
	inspectVibeDosSnapshot,
	restoreVibeDosSnapshot,
	saveVibeDosSnapshot,
	type SnapshotSummary,
} from './snapshot';
import { BochsSvga, installRealModeVbeRom, type SvgaFrame } from './svga';
import { UsbHidTablet } from './usbTablet';
import { VMMDEV_EVENT_DISPLAY_CHANGE_REQUEST, VBoxVmmDev } from './vboxVmmDev';
import { VgaController, type VideoFrame } from './vga';
import { VmMouse } from './vmmouse';

export {
	AcpiPmDevice,
	AhciController,
	AudioHardware,
	BochsSvga,
	Cpu16,
	DosExtenders,
	DosKernel,
	DosMemory,
	DualDmaController,
	E1000Nic,
	HltIdleWarper,
	HpetDevice,
	HyperVApicAssistPage,
	HyperVEnlightenments,
	HyperVReferenceTscPage,
	IdeController,
	InPortMouse,
	IoApic,
	LocalApic,
	MemoryDosFs,
	MemoryIdeBlockDevice,
	Ne2000Nic,
	PcBios,
	PciBus,
	SerialMouse,
	SubpixelDeltaAccumulator,
	UsbHidTablet,
	VBoxVmmDev,
	VgaController,
	VmMouse,
	buildCornerHomingSteps,
	computePaintedVideoRect,
	inspectVibeDosSnapshot,
	mapClientToGuestCoords,
	parseMzHeader,
	parseNeHeader,
	restoreVibeDosSnapshot,
	saveVibeDosSnapshot,
	splitMouseDelta,
};
export type { DiskImage, DosFsLike, DosMemoryOptions, IdeBlockDevice, NtDirectBootOutcome, SnapshotSummary, SvgaFrame, VideoFrame };

export const VIBEOS_HOST_LAUNCH_PORT = 0x51A;
export const VIBEOS_HOST_LAUNCH_CPUID_LEAF = 0x40000099;

export interface VibeDosOptions {
	shared?: boolean;
	memoryBuffer?: ArrayBuffer | SharedArrayBuffer;
	memoryMb?: number;
	cpuCount?: number;
	cpuidMaxBasicLeaf?: number;
	nicIrq?: number;
	// 'e1000' puts the Intel 82540EM at 00:03.0 in place of the RTL8029 (Vista and later guests)
	nicModel?: NicModel;
	enableAhci?: boolean;
	hdaBytes?: Uint8Array | IdeBlockDevice;
	// guest kernel function HRT (guestKernelHle.ts), off unless true
	guestKernelHle?: boolean;
	// 64-bit guest kernel HRT profile (nt52 skips Win11-only ci/newdev/dwmapi traps)
	guestKernelHle64Profile?: GuestHle64Profile;
	// boot NTLDR disks through the TypeScript NT loader (ntDirectBootDisk.ts), on unless false
	directNtBoot?: boolean;
	// attach Microsoft Serial Mouse PnP device on COM1 (default true for DOS/Win16/9x;
	// disabled automatically on NT-family / modern guests that use PS/2, VMMouse, or USB tablet)
	serialMouseEnabled?: boolean;
	// expose VirtualBox VMMDev (0x80EE:0xCAFE) on PCI 00:05.0 (default false: Windows has no
	// inbox driver and raises "Found New Hardware: Base System Device" when present)
	enableVmmDev?: boolean;
	// callback invoked when the guest triggers a host app launch via port 0x51A or CPUID 0x40000099
	onHostLaunchApp?: (appId: string) => void;
}

export type VibeDosMachineOptions = VibeDosOptions;

export interface StepFrameResult {
	executed: number;
	halted: boolean;
	terminated: boolean;
	exitCode: number;
}

export class VibeDosMachine {
	readonly memory: DosMemory;
	readonly vga: VgaController;
	readonly svga: BochsSvga;
	readonly ide: IdeController;
	readonly ahci: AhciController | null;
	readonly nic: Ne2000Nic;
	readonly e1000: E1000Nic;
	nicModel: NicModel = 'ne2k';
	private nicModelExplicit = false;
	// what the last hard disk cold boot loads (bootDiskProbe.ts)
	bootProbe: BootDiskProbe | null = null;
	// outcome of the TypeScript NT loader on the last cold boot (ntDirectBootDisk.ts)
	ntDirectBootOutcome: NtDirectBootOutcome | null = null;
	private directNtBoot = true;
	private ne2000PciDevice: PciDevice | null = null;
	readonly pci: PciBus;
	readonly serialMouse: SerialMouse;
	private serialMouseExplicit = false;
	readonly inPortMouse: InPortMouse;
	readonly vmmouse: VmMouse;
	readonly usbTablet: UsbHidTablet;
	readonly vmmDev: VBoxVmmDev;
	readonly displayResizer = new GuestDisplayResizer();
	readonly displayResizer64 = new GuestDisplayResizer64();
	readonly enableVmmDev: boolean;
	readonly dma: DualDmaController;
	readonly audio: AudioHardware;
	readonly apic: LocalApic;
	readonly apApics: LocalApic[];
	private activeApic: LocalApic;
	readonly ioApic: IoApic;
	private readonly _activeApicVecs = new Uint32Array(8);
	private _remoteIrrCheckTick = 0;
	readonly hpet: HpetDevice;
	readonly acpiPm: AcpiPmDevice;
	readonly hyperv: HyperVEnlightenments;
	readonly hvRefTscPage: HyperVReferenceTscPage;
	readonly hvApicAssistPage: HyperVApicAssistPage;
	readonly hltWarper: HltIdleWarper;
	readonly cpuCount: number;
	readonly dosExtenders: DosExtenders;
	readonly cpu: Cpu16;
	readonly apCpus: Cpu16[];
	readonly bios: PcBios;
	readonly dos: DosKernel;
	readonly guestKernelHle: GuestKernelHle;
	readonly guestKernelHle64: GuestKernelHle64;

	// Optional SMP AP worker hook: when true, real Web Worker threads execute APs 1..externalApWorkerCount.
	externalApWorkers = false;
	externalApWorkerCount = 0;
	// an external AP worker got a SIPI and may run guest code that hits a trap it cannot dispatch
	externalApStarted = false;
	onSmpIpi: ((destApicId: number, deliveryMode: number, vector: number, shorthand: number) => void) | null = null;
	onHostLaunchApp: ((appId: string) => void) | null = null;
	private hostLaunchBuf: number[] = [];
	private pendingHostLaunches: string[] = [];

	// set when the guest asks for a machine reset (8042 0xFE, port 0x92 bit 0, ACPI 0xCF9). the hle
	// bios cannot post again in place, so execution stops and the host rebuilds the machine on the
	// same disk (which keeps the guest's disk writes), the way a reboot keeps a real disk.
	resetRequested = false;

	private pitInsnAccum = 0;
	private pitTickFrac = 0;
	private lastStepWallMs: number | null = null;
	private guestTimeNs = 0;
	private rtcWarpAccumNs = 0;
	private idleWarpCreditNs = 16_000_000;
	private usbFrameAccumNs = 0;
	private lastMouseX: number | null = null;
	private lastMouseY: number | null = null;
	private lastMouseButtons = 0;

	constructor(options?: VibeDosOptions) {
		const defaultMemoryMb = options?.hdaBytes ? 64 : 16;
		this.memory = new DosMemory({
			shared: options?.shared,
			buffer: options?.memoryBuffer,
			memoryMb: options?.memoryMb ?? defaultMemoryMb,
		});
		this.vga = new VgaController(this.memory);
		this.memory.video = this.vga;
		this.memory.onSystemReset = () => this.requestSystemReset();

		this.svga = new BochsSvga();
		this.svga.attachToMemory(this.memory);
		this.memory.svgaBanked = this.svga;

		this.ide = new IdeController();
		this.ide.attachToMemory(this.memory);

		this.ahci = options?.enableAhci ? new AhciController() : null;
		this.ahci?.attachToMemory(this.memory);

		this.nic = new Ne2000Nic(
			options?.nicIrq !== undefined ? { irq: options.nicIrq } : undefined,
		);
		this.nic.attachToMemory(this.memory);
		this.e1000 = new E1000Nic();

		this.vmmouse = new VmMouse();
		this.vmmouse.attachToMemory(this.memory);

		this.usbTablet = new UsbHidTablet();
		this.usbTablet.attachToMemory(this.memory);

		this.enableVmmDev = options?.enableVmmDev === true;
		this.vmmDev = new VBoxVmmDev();
		this.vmmDev.attachToMemory(this.memory);

		this.pci = new PciBus({
			vgaLfbBase: this.svga.lfbBase,
			vgaLfbSize: this.svga.vramSize,
			onVgaBar0Relocate: (newBase) => this.svga.relocateLfb(this.memory, newBase),
			vgaMmioBase: this.svga.mmioBase,
			onVgaBar2Relocate: (newBase) => this.svga.relocateMmio(this.memory, newBase),
			nicIoBase: this.nic.pciIoBase,
			nicIrq: this.nic.irq,
			onNicBar0Relocate: (newBase) => this.nic.relocatePciBase(this.memory, newBase),
			usbIoBase: this.usbTablet.ioBase,
			onUsbBar4Relocate: (newBase) => this.usbTablet.relocateIoBase(this.memory, newBase),
			ideBusMasterIoBase: this.ide.busMasterIoBase,
			onIdeBar4Relocate: (newBase) => this.ide.relocateBusMaster(this.memory, newBase),
			ahciMmioBase: this.ahci?.mmioBase,
			ahciIrq: this.ahci?.irq,
			onAhciBar5Relocate: this.ahci
				? (newBase) => this.ahci!.relocateMmio(this.memory, newBase)
				: undefined,
			vmmDevIoBase: this.vmmDev.ioBase,
			vmmDevMmioBase: this.vmmDev.mmioBase,
			vmmDevIrq: this.vmmDev.irq,
			onVmmDevBar0Relocate: (newBase) => this.vmmDev.relocateIoBase(this.memory, newBase),
			onVmmDevBar1Relocate: (newBase) => this.vmmDev.relocateMmioBase(this.memory, newBase),
			enableVmmDev: this.enableVmmDev,
		});
		this.pci.attachToMemory(this.memory);
		// Enable PIIX3 (00:01.1) Primary & Secondary IDE decode bits (reg 0x40/0x42 bit 15)
		// so Windows PCIIDE/INTELIDE drivers probe 0x1F0..0x1F7 and 0x170..0x177.
		this.memory.out32(0xCF8, 0x80000940);
		this.memory.out32(0xCFC, 0x80008000);

		this.serialMouseExplicit = options?.serialMouseEnabled !== undefined;
		this.serialMouse = new SerialMouse(0x3F8, 4, options?.serialMouseEnabled ?? true);
		this.serialMouse.attachToMemory(this.memory);

		this.inPortMouse = new InPortMouse(0x23C, 5, options?.serialMouseEnabled ?? true);
		this.inPortMouse.attachToMemory(this.memory);

		this.dma = new DualDmaController();
		this.dma.attachToMemory(this.memory);

		this.audio = new AudioHardware();
		this.audio.attachToMemory(this.memory, this.dma);

		this.cpuCount = Math.max(1, Math.min(32, Math.floor(options?.cpuCount ?? 1)));
		this.apic = new LocalApic(
			0,
			(destApicId, deliveryMode, vector, shorthand) =>
				this.handleIpi(this.apic, destApicId, deliveryMode, vector, shorthand),
			(vector) => this.ioApic.handleEoi(vector),
		);
		this.activeApic = this.apic;
		this.memory.registerMmio(LOCAL_APIC_BASE, LOCAL_APIC_SIZE, {
			read8: (offset: number) => this.activeApic.read8(offset),
			read16: (offset: number) => this.activeApic.read16(offset),
			read32: (offset: number) => this.activeApic.read32(offset),
			write8: (offset: number, value: number) => this.activeApic.write8(offset, value),
			write16: (offset: number, value: number) => this.activeApic.write16(offset, value),
			write32: (offset: number, value: number) => this.activeApic.write32(offset, value),
		});
		this.ioApic = new IoApic(this.cpuCount, (vector, dest, destMode, deliveryMode, level) => {
			// Route I/O APIC interrupts according to dest and destMode (physical vs logical)
			// so SMP OSes that migrate clock ownership (e.g. Win11 routing GSI 2 to an AP)
			// deliver to the targeted CPU instead of starving it and tripping 0x101.
			const matches: Array<{ cpu: Cpu16; apic: LocalApic }> = [];
			const matchApic = (apic: LocalApic): boolean =>
				destMode === 1
					? (((apic.ldr >>> 24) & dest) & 0xFF) !== 0
					: dest === 0xFF || apic.apicId === dest;
			if (matchApic(this.apic)) {
				matches.push({ cpu: this.cpu, apic: this.apic });
			}
			for (let i = 0; i < this.apCpus.length; i++) {
				if (matchApic(this.apApics[i])) {
					matches.push({ cpu: this.apCpus[i], apic: this.apApics[i] });
				}
			}
			if (matches.length === 0) {
				this.apic.raiseVector(vector, level);
				this.cpu.halted = false;
				return;
			}
			if (deliveryMode === 1) {
				// Lowest Priority: deliver to a single matching CPU with the lowest TPR.
				let best = matches[0];
				for (let i = 1; i < matches.length; i++) {
					if (matches[i].apic.tpr < best.apic.tpr) {
						best = matches[i];
					}
				}
				best.apic.raiseVector(vector, level);
				best.cpu.halted = false;
			} else {
				for (const target of matches) {
					target.apic.raiseVector(vector, level);
					target.cpu.halted = false;
				}
			}
		});
		this.ioApic.attachToMemory(this.memory);
		this.usbTablet.onIrqLower = (irq: number) => {
			if (((this.ioApic.redirLo[irq] >>> 15) & 0x01) !== 0) {
				this.ioApic.lowerIrq(irq);
			}
		};
		this.memory.onIrq = (irq: number) => {
			this.ioApic.raiseIrq(irq);
			const isLevel = ((this.ioApic.redirLo[irq] >>> 15) & 0x01) !== 0;
			if (!isLevel || irq !== this.usbTablet.irq || !this.usbTablet.isIrqAsserted()) {
				this.ioApic.lowerIrq(irq);
			}
			// ACPI MADT Interrupt Source Override maps ISA IRQ 0 (PIT) to I/O APIC GSI 2.
			// When HPET legacy replacement is off, PIT must also assert GSI 2 so APIC-mode
			// ACPI OSes (Win7/8.1/10/11) receive HalpClockInterrupt.
			if (irq === 0 && !this.hpet.isLegacyRoute()) {
				this.ioApic.raiseIrq(2);
				this.ioApic.lowerIrq(2);
			}
		};

		this.hpet = new HpetDevice({
			onIrq: (gsi) => {
				if (this.hpet.isLegacyRoute() && gsi === 2) {
					this.memory.raiseIrq(0);
				} else if (gsi < 16) {
					this.memory.raiseIrq(gsi);
				}
				// Always assert the GSI on the I/O APIC: APIC-mode OSes (Windows 7/10, Linux)
				// mask the 8259 PIC and program I/O APIC GSI 2 for HPET legacy Timer 0.
				this.ioApic.raiseIrq(gsi);
				this.ioApic.lowerIrq(gsi);
				this.cpu.halted = false;
			},
			onReadMainCounter: () => {
				if (this.hpet.isEnabled()) {
					this.hpet.tick(100);
				}
			},
		});
		this.memory.registerMmio(HPET_BASE, HPET_SIZE, this.hpet);

		this.acpiPm = new AcpiPmDevice({
			onSci: () => {
				this.memory.raiseIrq(ACPI_SCI_INT);
				this.cpu.halted = false;
			},
			onPowerOff: () => {
				this.cpu.halted = true;
				this.cpu.terminated = true;
			},
			onReset: () => this.requestSystemReset(),
		});

		this.hvRefTscPage = new HyperVReferenceTscPage(3_000_000_000);
		this.hvApicAssistPage = new HyperVApicAssistPage();
		this.apic.attachApicAssist(this.hvApicAssistPage, this.memory.ram);
		this.hltWarper = new HltIdleWarper({ cpuHz: 100_000_000, maxWarpNs: 8_000_000 });

		this.hyperv = new HyperVEnlightenments({
			maxVcpus: this.cpuCount,
			maxLogicalProcessors: this.cpuCount,
			gpuParavirt: true,
			onApicEoi: () => this.apic.write32(0x0B0, 0),
			onApicIcrWrite: (lo, hi) => {
				this.apic.write32(0x310, hi);
				this.apic.write32(0x300, lo);
			},
			onApicTprRead: () => this.apic.read32(0x080),
			onApicTprWrite: (val) => this.apic.write32(0x080, val),
		});

		this.dosExtenders = new DosExtenders(this.memory);

		this.cpu = new Cpu16(this.memory);
		this.onHostLaunchApp = options?.onHostLaunchApp ?? null;
		const handleHostLaunchCpuid = (sub: number) => {
			this.writeHostLaunchByte(sub & 0xFF);
			return { eax: 0x56494245, ebx: 0x4F534C43, ecx: 0, edx: 0 };
		};
		this.cpu.apicId = 0;
		this.cpu.cpuCount = this.cpuCount;
		this.cpu.cpuidMaxBasicLeaf = options?.cpuidMaxBasicLeaf;
		this.cpu.hyperv = this.hyperv;
		this.cpu.onHostLaunchCpuid = handleHostLaunchCpuid;
		this.cpu.hvRefTscPage = this.hvRefTscPage;
		this.cpu.hvApicAssistPage = this.hvApicAssistPage;
		this.cpu.localApic = this.apic;
		this.apic.getCr8 = () => (this.cpu.isLongMode64() ? Number(this.cpu.x64.cr8 & 0xfn) : this.apic.getCr8FromTpr());
		this.apic.setCr8 = (cr8) => {
			if (this.cpu.isLongMode64()) this.cpu.x64.cr8 = BigInt(cr8 & 0x0f);
		};
		this.apic.onPendingUnmasked = () => {
			if (this.cpu.isLongMode64()) this.cpu.x64.jit.notifyIrqUnmasked();
			else this.cpu.jit.notifyIrqUnmasked();
		};
		this.cpu.x64.jit.hasPendingIrq = () => this.memory.hasPendingIrq() || this.apic.hasPendingInterrupt();
		this.apCpus = [];
		this.apApics = [];
		for (let id = 1; id < this.cpuCount; id++) {
			const apApic = new LocalApic(
				id,
				(destApicId, deliveryMode, vector, shorthand) =>
					this.handleIpi(apApic, destApicId, deliveryMode, vector, shorthand),
				(vector) => this.ioApic.handleEoi(vector),
			);
			this.apApics.push(apApic);
			const ap = new Cpu16(this.memory, { isAp: true });
			ap.apicId = id;
			ap.cpuCount = this.cpuCount;
			apApic.getCr8 = () => (ap.isLongMode64() ? Number(ap.x64.cr8 & 0xfn) : apApic.getCr8FromTpr());
			apApic.setCr8 = (cr8) => {
				if (ap.isLongMode64()) ap.x64.cr8 = BigInt(cr8 & 0x0f);
			};
			apApic.onPendingUnmasked = () => {
				if (ap.isLongMode64()) ap.x64.jit.notifyIrqUnmasked();
				else ap.jit.notifyIrqUnmasked();
			};
			ap.x64.jit.hasPendingIrq = () => this.memory.hasPendingIrq() || apApic.hasPendingInterrupt();
			ap.cpuidMaxBasicLeaf = options?.cpuidMaxBasicLeaf;
			ap.hyperv = this.hyperv;
			ap.onHostLaunchCpuid = handleHostLaunchCpuid;
			ap.hvRefTscPage = this.hvRefTscPage;
			ap.hvApicAssistPage = this.hvApicAssistPage;
			ap.localApic = apApic;
			ap.halted = true;
			this.apCpus.push(ap);
		}
		this.bios = new PcBios(this.memory, this.vga);
		this.bios.installMpTable(this.cpuCount);
		this.bios.installPirTable(this.pci.buildIrqRouting());
		this.bios.installAcpiTables(this.cpuCount);
		// Bind full AcpiPmDevice over PM1a_EVT/CNT/PM_TMR, SMI_CMD (0xB2), and RESET_REG (0xCF9).
		this.memory.unregisterIoPortRange(ACPI_PM1A_EVT_BLK, ACPI_PM_TMR_BLK + ACPI_PM_TMR_LEN - 1);
		this.memory.registerIoPortRange(ACPI_PM1A_EVT_BLK, ACPI_PM_TMR_BLK + ACPI_PM_TMR_LEN - 1, this.acpiPm);
		this.memory.registerIoPortRange(ACPI_SMI_CMD_PORT, ACPI_SMI_CMD_PORT, this.acpiPm);
		this.memory.registerIoPortRange(ACPI_RESET_REG_PORT, ACPI_RESET_REG_PORT, this.acpiPm);
		this.memory.registerIoPortRange(VIBEOS_HOST_LAUNCH_PORT, VIBEOS_HOST_LAUNCH_PORT, {
			in8: () => 0x56,
			out8: (_port: number, val: number) => {
				this.writeHostLaunchByte(val);
			},
		});
		this.bios.setSvga(this.svga);
		this.svga.onLegacyVgaMode = (mode: number) => this.vga.setMode(mode);
		this.vmmDev.onIrqRaised = () => {
			this.cpu.halted = false;
		};
		installRealModeVbeRom(this.memory, VBE_MODES, this.svga);
		this.dos = new DosKernel(this.memory, this.bios);
		this.bios.attachDosExtenders(this.dosExtenders);
		this.guestKernelHle = new GuestKernelHle(this.memory, { enabled: options?.guestKernelHle ?? false, win32k: { lfb: this.svga } });
		this.memory.registerCallback<Cpu16>(CB_DISPLAY_RESIZE, (cpu) => {
			if (cpu.isLongMode64()) this.displayResizer64.onEntryTrap(cpu, this);
			else this.displayResizer.onEntryTrap(cpu, this);
		}, 'retf');
		this.memory.registerCallback<Cpu16>(CB_DISPLAY_RESIZE_RET, (cpu) => {
			if (cpu.isLongMode64()) this.displayResizer64.onRetTrap(cpu, this);
			else this.displayResizer.onRetTrap(cpu, this);
		}, 'retf');
		const phys64: GuestPhysMemory64 = {
			size: this.memory.ramSize,
			readPhysBytes: (pa: bigint, out: Uint8Array): boolean => {
				const start = Number(pa);
				if (pa < 0n || !Number.isSafeInteger(start) || start + out.length > this.memory.ramSize) {
					return false;
				}
				out.set(this.memory.ram.subarray(start, start + out.length));
				return true;
			},
			writePhysBytes: (pa: bigint, data: Uint8Array): boolean => {
				const start = Number(pa);
				if (pa < 0n || !Number.isSafeInteger(start) || start + data.length > this.memory.ramSize) {
					return false;
				}
				this.memory.ram.set(data, start);
				return true;
			},
			noteCodeWrite: (_pa: bigint, _len: number): void => {
				this.cpu.x64.jit.clearCache();
				for (const ap of this.apCpus) {
					ap.x64.jit.clearCache();
				}
			},
		};
		const hdaHint = options?.hdaBytes && !(options.hdaBytes instanceof Uint8Array)
			? (options.hdaBytes as { url?: string; label?: string }).url ?? (options.hdaBytes as { label?: string }).label
			: undefined;
		const hle64Profile: GuestHle64Profile = options?.guestKernelHle64Profile ?? (isNt52GuestHint(hdaHint) ? 'nt52' : 'auto');
		this.guestKernelHle64 = new GuestKernelHle64(phys64, { profile: hle64Profile });
		this.cpu.x64.hle64 = this.guestKernelHle64;
		for (const ap of this.apCpus) {
			ap.x64.hle64 = this.guestKernelHle64;
		}

		if (options?.hdaBytes) {
			this.attachHda(options.hdaBytes);
		}
		if (options?.nicModel) {
			this.nicModelExplicit = true;
			this.setNicModel(options.nicModel);
		}
		if (options?.directNtBoot !== undefined) {
			this.directNtBoot = options.directNtBoot;
		}
	}

	// the adapter the host network stack attaches to
	get netNic(): GuestNic {
		return this.nicModel === 'e1000' ? this.e1000 : this.nic;
	}

	// Swaps the PCI network function at 00:03.0 between the RTL8029 and the 82540EM and
	// rewrites the $PIR table to match. Call before the guest enumerates PCI: at cold boot, or from
	// snapshot restore before the PCI state is imported. The NE2000 keeps its ISA ports either way.
	setNicModel(model: NicModel): void {
		if (model === this.nicModel) return;
		this.nicModel = model;
		if (model === 'e1000') {
			this.ne2000PciDevice = this.pci.removeDevice(0, 3, 0);
			this.pci.addDevice(createE1000PciDevice(this.e1000, this.memory));
			this.e1000.attachToMemory(this.memory);
		} else {
			this.pci.removeDevice(0, E1000_PCI_SLOT, 0);
			this.e1000.detachFromMemory(this.memory);
			if (this.ne2000PciDevice) this.pci.addDevice(this.ne2000PciDevice);
		}
		this.bios.installPirTable(this.pci.buildIrqRouting());
	}

	mountDrive(letter: string, fs: DosFsLike): void {
		this.dos.mountDrive(letter, fs);
	}

	attachDiskImage(drive: number, imageBytes: Uint8Array, readOnly = false): DiskImage {
		const disk = this.bios.attachDisk(drive, imageBytes, readOnly);
		const d = drive & 0xFF;
		if (d === 0x80 || d === 0x81) {
			this.ide.attachDrive((d - 0x80) as 0 | 1, disk.blockDevice, { readOnly });
		}
		return disk;
	}

	attachHda(source: Uint8Array | IdeBlockDevice, readOnly = false): DiskImage {
		let disk: DiskImage;
		if (source instanceof Uint8Array) {
			disk = this.bios.attachDisk(0x80, source, readOnly);
		} else {
			disk = this.bios.attachBlockDevice(0x80, source, readOnly);
		}
		this.ide.attachDrive(0, disk.blockDevice, { readOnly: disk.readOnly });
		this.ahci?.attachDrive(disk.blockDevice, { readOnly: disk.readOnly });
		return disk;
	}

	// Load a 512-byte boot sector (MBR / VBR) or El Torito CD-ROM boot image and prepare real BIOS boot.
	bootDiskImage(
		imageBytes: Uint8Array | IdeBlockDevice,
		drive = 0x00,
		options?: { directNtBoot?: boolean },
	): boolean {
		const requestedDrive = drive & 0xFF;
		this.bios.setElToritoSpec(null);
		this.bootProbe = null;
		this.ntDirectBootOutcome = null;

		const readRange = (byteOff: number, byteLen: number): Uint8Array => {
			if (imageBytes instanceof Uint8Array) {
				const end = Math.min(imageBytes.byteLength, byteOff + byteLen);
				if (byteOff < 0 || byteOff >= imageBytes.byteLength) return new Uint8Array(0);
				return imageBytes.subarray(byteOff, end);
			}
			const startSector = Math.floor(byteOff / 512);
			const endSector = Math.ceil((byteOff + byteLen) / 512);
			const raw = imageBytes.readSectors(startSector, Math.max(0, endSector - startSector));
			const innerOff = byteOff - startSector * 512;
			return raw.subarray(innerOff, Math.min(raw.byteLength, innerOff + byteLen));
		};

		let payload: Uint8Array;
		let loadPhys = 0x7C00;
		let initCs = 0x0000;
		let initIp = 0x7C00;
		let bootDrive = requestedDrive;

		const elTorito = requestedDrive === 0xE0 ? parseElToritoBootInfo(imageBytes) : null;
		if (elTorito) {
			const totalSize = imageBytes instanceof Uint8Array ? imageBytes.byteLength : imageBytes.sizeBytes;
			const imageStartOff = elTorito.loadRba * EL_TORITO_SECTOR_SIZE;
			if (imageStartOff >= totalSize) return false;

			// Always expose the full ISO 9660 image on drive 0xE0 with 2048-byte sectors.
			if (imageBytes instanceof Uint8Array) {
				this.bios.attachDisk(0xE0, imageBytes, true, EL_TORITO_SECTOR_SIZE);
			} else {
				this.bios.attachBlockDevice(0xE0, imageBytes, true, EL_TORITO_SECTOR_SIZE);
			}

			const loadSegment = elTorito.loadSegment || 0x07C0;
			loadPhys = (loadSegment << 4) >>> 0;
			initCs = loadSegment === 0x07C0 ? 0x0000 : loadSegment;
			initIp = loadSegment === 0x07C0 ? 0x7C00 : 0x0000;

			if (elTorito.mediaType === 0) {
				// No Emulation (ISOLINUX / Syslinux / GRUB / Windows bootmgr)
				const loadBytes = Math.max(512, elTorito.sectorCount * 512);
				payload = readRange(imageStartOff, loadBytes);
				if (payload.byteLength === 0) return false;
				bootDrive = 0xE0;
			} else if (elTorito.mediaType >= 1 && elTorito.mediaType <= 3) {
				// Floppy Emulation: 1 = 1.2M, 2 = 1.44M, 3 = 2.88M
				const floppySize =
					elTorito.mediaType === 1
						? 1_228_800
						: elTorito.mediaType === 2
							? 1_474_560
							: 2_949_120;
				const floppyBytes = readRange(imageStartOff, Math.min(floppySize, totalSize - imageStartOff));
				if (floppyBytes.byteLength < 512) return false;
				this.bios.attachDisk(0x00, floppyBytes, true, 512);
				payload = floppyBytes.subarray(0, Math.min(floppyBytes.byteLength, Math.max(512, elTorito.sectorCount * 512)));
				bootDrive = 0x00;
			} else if (elTorito.mediaType === 4) {
				// Hard Disk Emulation
				const hddBytes = readRange(imageStartOff, totalSize - imageStartOff);
				if (hddBytes.byteLength < 512) return false;
				const disk = this.bios.attachDisk(0x80, hddBytes, true, 512);
				this.ide.attachDrive(0, disk.blockDevice, { readOnly: true });
				this.ahci?.attachDrive(disk.blockDevice, { readOnly: true });
				payload = hddBytes.subarray(0, Math.min(hddBytes.byteLength, Math.max(512, elTorito.sectorCount * 512)));
				bootDrive = 0x80;
			} else {
				return false;
			}

			this.bios.setElToritoSpec({
				mediaType: elTorito.mediaType,
				driveNumber: bootDrive,
				controllerIndex: 0,
				bootCatalogLba: elTorito.bootCatalogLba,
				loadRba: elTorito.loadRba,
				loadSegment,
				sectorCount: elTorito.sectorCount,
			});
		} else {
			let bootSector: Uint8Array;
			let totalSize: number;
			if (imageBytes instanceof Uint8Array) {
				if (imageBytes.length < 512) return false;
				totalSize = imageBytes.length;
				bootSector = imageBytes.subarray(0, 512);
			} else {
				if (imageBytes.sizeBytes < 512) return false;
				totalSize = imageBytes.sizeBytes;
				bootSector = imageBytes.readSectors(0, 1);
				if (bootSector.length < 512) return false;
			}
			const hasBootSig = bootSector[510] === 0x55 && bootSector[511] === 0xAA;
			// Early 160/180/320/360 KiB PC/86-DOS floppies predate the 0x55AA boot signature;
			// IBM 5150 BIOS booted sector 0 without checking bytes 510-511.
			const isLegacyFloppyBoot =
				requestedDrive < 0x80 &&
				(totalSize === 163840 || totalSize === 184320 || totalSize === 327680 || totalSize === 368640) &&
				(bootSector[0] === 0xEB ||
					bootSector[0] === 0xE9 ||
					bootSector[0] === 0xFA ||
					bootSector[0] === 0xFC ||
					bootSector[0] === 0x31 ||
					bootSector[0] === 0x33 ||
					bootSector[0] === 0xB8 ||
					bootSector[0] === 0xBC ||
					bootSector[0] === 0xEA);
			if (!hasBootSig && !isLegacyFloppyBoot) return false;

			// Hybrid ISO booted from CD-ROM slot falls back to HDD MBR boot on DL=0x80.
			const d = requestedDrive === 0xE0 ? 0x80 : requestedDrive;
			bootDrive = d;
			payload = bootSector;
			if (imageBytes instanceof Uint8Array) {
				const disk = this.bios.attachDisk(d, imageBytes, false);
				if (d === 0x80 || d === 0x81) {
					this.ide.attachDrive((d - 0x80) as 0 | 1, disk.blockDevice, { readOnly: false });
					if (d === 0x80) this.ahci?.attachDrive(disk.blockDevice);
				}
			} else {
				const disk = this.bios.attachBlockDevice(d, imageBytes, imageBytes.readOnly ?? false);
				if (d === 0x80 || d === 0x81) {
					this.ide.attachDrive((d - 0x80) as 0 | 1, disk.blockDevice, { readOnly: disk.readOnly });
					if (d === 0x80) this.ahci?.attachDrive(disk.blockDevice, { readOnly: disk.readOnly });
				}
			}
			if (d === 0x80) {
				this.bootProbe = probeBootDisk((lba, count) => readRange(lba * 512, count * 512));
				// Vista and later carry no RTL8029 driver but bind the 82540EM. An explicit nicModel
				// option wins, and a snapshot restored afterwards switches to the snapshot's adapter.
				if (!this.nicModelExplicit) this.setNicModel(this.bootProbe.loader === 'bootmgr' ? 'e1000' : 'ne2k');
				// NT images were installed under QEMU and know its PCI identity; NTLDR-era images
				// under an older QEMU with 0000:0000 bridges (see PciBus.setQemuSubsystemIds)
				if (this.bootProbe.loader === 'ntldr' || this.bootProbe.loader === 'bootmgr') {
					this.pci.setQemuSubsystemIds(this.bootProbe.loader === 'ntldr');
				}
				if (!this.serialMouseExplicit) {
					const isNtOrModern = this.bootProbe.loader === 'ntldr' || this.bootProbe.loader === 'bootmgr';
					this.serialMouse.setMouseAttached(!isNtOrModern);
					this.inPortMouse.setMouseAttached(!isNtOrModern);
				}
			}
		}

		this.cpu.reset();
		this.cpu.apicId = 0;
		this.cpu.cpuCount = this.cpuCount;
		this.apic.reset();
		this.ioApic.reset();
		this.hpet.reset();
		this.acpiPm.reset();
		this.hyperv.reset();
		this.hvRefTscPage.reset();
		this.hvApicAssistPage.reset();
		this.hltWarper.reset();
		this.vmmDev.reset();
		this.displayResizer.reset(this);
		this.displayResizer64.reset(this);
		this.guestKernelHle.onReset();
		this.guestKernelHle64.onReset();
		this.pitInsnAccum = 0;
		this.pitTickFrac = 0;
		this.lastStepWallMs = null;
		this.guestTimeNs = 0;
		this.rtcWarpAccumNs = 0;
		this.idleWarpCreditNs = 16_000_000;
		this.usbFrameAccumNs = 0;
		for (let i = 0; i < this.apCpus.length; i++) {
			const ap = this.apCpus[i];
			const id = i + 1;
			ap.reset();
			ap.apicId = id;
			ap.cpuCount = this.cpuCount;
			if (this.apApics[i]) {
				const apApic = this.apApics[i];
				apApic.getCr8 = () => (ap.isLongMode64() ? Number(ap.x64.cr8 & 0xfn) : apApic.getCr8FromTpr());
				this.apApics[i].setCr8 = (cr8) => {
					if (ap.isLongMode64()) ap.x64.cr8 = BigInt(cr8 & 0x0f);
				};
				apApic.onPendingUnmasked = () => {
					if (ap.isLongMode64()) ap.x64.jit.notifyIrqUnmasked();
					else ap.jit.notifyIrqUnmasked();
				};
				ap.x64.jit.hasPendingIrq = () => this.memory.hasPendingIrq() || apApic.hasPendingInterrupt();
			}
			ap.halted = true;
		}

		// When booting a real OS disk image, detach built-in DOS/extender hooks from the IVT
		// and clear the "EMMXXXX0" signature at F000:000A so guest OSes (e.g. Win95/98 V86MMGR
		// and HIMEM.SYS) see a clean bare-metal PC BIOS rather than a pre-installed EMS/XMS/DOS.
		for (let i = 0; i < 8; i++) {
			this.memory.write8(0xF000A + i, 0);
		}
		this.memory.setInterruptVector(0x67, 0x0000, 0x0000);
		const defaultIret = this.memory.getInterruptVector(0x1C);
		for (const vec of [0x20, 0x21, 0x27, 0x2F]) {
			this.memory.setInterruptVector(vec, defaultIret.seg, defaultIret.off);
		}

		for (let i = 0; i < payload.byteLength; i++) {
			this.memory.write8((loadPhys + i) >>> 0, payload[i]);
		}

		this.cpu.cs = initCs;
		this.cpu.ip = initIp;
		this.cpu.ds = 0x0000;
		this.cpu.es = 0x0000;
		this.cpu.ss = 0x0000;
		this.cpu.sp = 0x7C00;
		this.cpu.dx = bootDrive;
		this.cpu.halted = false;
		this.cpu.terminated = false;
		this.resetRequested = false;

		const allowDirectNtBoot = options?.directNtBoot ?? this.directNtBoot;
		if (allowDirectNtBoot && bootDrive === 0x80 && this.bootProbe?.loader === 'ntldr') {
			this.ntDirectBootOutcome = ntDirectBootFromDisk(this);
		}
		return true;
	}

	private requestSystemReset(): void {
		this.resetRequested = true;
		this.cpu.halted = true;
		this.cpu.terminated = true;
		for (const ap of this.apCpus) {
			ap.halted = true;
			ap.terminated = true;
		}
	}

	// Guest configuration edits a cold boot needs at this machine's RAM size (Windows 9x
	// SYSTEM.INI above 512 MiB). Call after the hard disk is attached and before the guest runs;
	// a restored snapshot carries its own running configuration. Null when drive 80h is absent
	// or not writable.
	applyColdBootDiskPatches(): Win9xPatchResult | null {
		const dev = this.bios.getDisk(0x80)?.blockDevice;
		if (!dev || dev.readOnly || typeof dev.writeSectors !== 'function') return null;
		const writeSectors = dev.writeSectors.bind(dev);
		return patchWin9xHighMemory(
			{ readSectors: (lba, count) => dev.readSectors(lba, count), writeSectors },
			this.memory.memoryMb,
		);
	}

	runProgram(path: string, args = ''): { ok: boolean; errorCode: number; pspSeg: number } {
		return this.dos.loadProgram(path, args, this.cpu, false);
	}

	private handleIpi(
		senderApic: LocalApic,
		destApicId: number,
		deliveryMode: number,
		vector: number,
		shorthand: number,
	): void {
		if (this.onSmpIpi) {
			if (deliveryMode === APIC_DELIVERY_SIPI) this.externalApStarted = true;
			this.onSmpIpi(destApicId, deliveryMode, vector, shorthand);
		}
		const externalCount = this.externalApWorkers
			? (this.externalApWorkerCount > 0 ? this.externalApWorkerCount : this.apCpus.length)
			: 0;
		const isLogical = (senderApic.icrLo & (1 << 11)) !== 0;

		const allEntries: Array<{ cpu: Cpu16; apic: LocalApic; isAp: boolean }> = [
			{ cpu: this.cpu, apic: this.apic, isAp: false },
		];
		for (let i = 0; i < this.apCpus.length; i++) {
			if (this.apCpus[i].apicId > externalCount) {
				allEntries.push({ cpu: this.apCpus[i], apic: this.apApics[i], isAp: true });
			}
		}

		const targets: Array<{ cpu: Cpu16; apic: LocalApic; isAp: boolean }> = [];
		if (shorthand === APIC_SHORTHAND_SELF) {
			for (const entry of allEntries) {
				if (entry.apic === senderApic) targets.push(entry);
			}
		} else if (shorthand === APIC_SHORTHAND_ALL_INCL) {
			targets.push(...allEntries);
		} else if (shorthand === APIC_SHORTHAND_ALL_EXCL) {
			for (const entry of allEntries) {
				if (entry.apic !== senderApic) targets.push(entry);
			}
		} else if (shorthand === APIC_SHORTHAND_NONE) {
			for (const entry of allEntries) {
				if (isLogical) {
					if ((((entry.apic.ldr >>> 24) & destApicId) & 0xFF) !== 0) {
						targets.push(entry);
					}
				} else if (entry.apic.apicId === destApicId) {
					targets.push(entry);
				}
			}
		}

		for (const target of targets) {
			const { cpu: ap, apic: targetApic, isAp } = target;
			const id = ap.apicId;
			if (deliveryMode === APIC_DELIVERY_INIT && isAp) {
				ap.reset();
				targetApic.reset();
				ap.apicId = id;
				ap.cpuCount = this.cpuCount;
				ap.halted = true;
			} else if (deliveryMode === APIC_DELIVERY_SIPI && isAp) {
				// Per Intel SDM Vol 3A, ignore a second SIPI if the AP has already left wait-for-SIPI state.
				if (!ap.halted) continue;
				ap.reset();
				ap.apicId = id;
				ap.cpuCount = this.cpuCount;
				ap.cycles = this.cpu.cycles;
				ap.cs = ((vector & 0xFF) << 8) & 0xFFFF;
				ap.ip = 0;
				ap.halted = false;
				if (!this.externalApWorkers && !this.cpu.halted) {
					const prevApic = this.activeApic;
					this.activeApic = targetApic;
					try {
						ap.run(4096);
					} finally {
						this.activeApic = prevApic;
					}
				}
			} else if (deliveryMode === APIC_DELIVERY_FIXED || deliveryMode === 1) {
				targetApic.raiseVector(vector & 0xFF, false);
				ap.halted = false;
			}
		}
	}

	private wallNowMs(): number {
		return typeof performance !== 'undefined' ? performance.now() : Date.now();
	}

	private advanceActiveTimers(
		timeInsns: number,
		wallNs: number,
		externalCount: number,
		alreadyTickedApCycles = 0,
	): void {
		const insnNs = timeInsns > 0 ? Math.max(100, timeInsns * 10) : 0;
		const elapsedNs = Math.max(insnNs, wallNs);
		if (elapsedNs <= 0 && timeInsns <= 0) return;

		if (wallNs > insnNs) {
			const extraTscCycles = Math.floor((elapsedNs - insnNs) / 10);
			if (extraTscCycles > 0) {
				this.cpu.cycles += extraTscCycles;
			}
		}

		// Default 18.2 Hz DOS timer (reload 0 / 65536) ticks quickly so real-mode boot
		// delays finish promptly; high-frequency OS timers (e.g. Win2K/XP 10ms reload=11949)
		// advance at real wall-clock rate (1.193182 MHz) when guest MIPS < 100, and ~84 insns/tick
		// in fast headless runs so bootvid DPCs never starve PASSIVE_LEVEL.
		const ch0Reload = this.memory.pit.channels[0].reload;
		const isRealMode18Hz = ch0Reload === 0 || ch0Reload >= 0x10000;
		let ticks = 0;
		if (wallNs > insnNs) {
			const realPitTicks = (elapsedNs * 1_193_182) / 1_000_000_000;
			const bootTicks = isRealMode18Hz && timeInsns > 0 ? timeInsns / 4 : 0;
			const totalTicks = Math.max(realPitTicks, bootTicks) + this.pitTickFrac;
			ticks = Math.floor(totalTicks);
			this.pitTickFrac = totalTicks - ticks;
			this.pitInsnAccum = 0;
		} else {
			const insnsPerTick = isRealMode18Hz ? 4 : 84;
			this.pitInsnAccum += timeInsns;
			ticks = Math.floor(this.pitInsnAccum / insnsPerTick);
			if (ticks > 0) {
				this.pitInsnAccum -= ticks * insnsPerTick;
			}
		}
		const pitFired = ticks > 0 && this.memory.pit.tick(ticks);
		if (pitFired) {
			this.memory.raiseIrq(0);
		}
		this.rtcWarpAccumNs += elapsedNs;
		if (this.rtcWarpAccumNs >= 15_625_000) {
			this.rtcWarpAccumNs %= 15_625_000;
			this.memory.tickRtc();
		}

		this.guestTimeNs += elapsedNs;
		if (this.usbTablet.isRunning()) {
			this.usbFrameAccumNs += elapsedNs;
			let usbFrames = 0;
			while (this.usbFrameAccumNs >= 1_000_000 && usbFrames < 8) {
				this.usbFrameAccumNs -= 1_000_000;
				this.usbTablet.processFrame();
				usbFrames++;
			}
			if (this.usbFrameAccumNs >= 1_000_000) {
				this.usbFrameAccumNs %= 1_000_000;
			}
		} else {
			this.usbFrameAccumNs = 0;
		}
		this.hpet.tick(elapsedNs);
		this.acpiPm.advanceNs(elapsedNs);
		const apicCycles = Math.max(timeInsns, Math.round(elapsedNs / 10));
		this.apic.tick(apicCycles);
		if (externalCount < this.apApics.length && apicCycles > alreadyTickedApCycles) {
			const extraApCycles = apicCycles - alreadyTickedApCycles;
			for (let i = externalCount; i < this.apApics.length; i++) {
				const apApic = this.apApics[i];
				apApic.tick(extraApCycles);
				if (apApic.hasPendingInterrupt()) {
					this.apCpus[i].halted = false;
				}
			}
		}
		if (this.ioApic.remoteIrr !== 0 && ((++this._remoteIrrCheckTick) & 63) === 0) {
			this.repairOrphanedRemoteIrr();
		}
	}

	/**
	 * Clears orphaned I/O APIC `remoteIrr` bits whose vectors are no longer present in any
	 * Local APIC IRR or ISR bitmap, preventing level-triggered PCI GSIs (such as USB UHCI
	 * mouse/tablet on winxp-x64) from wedging permanently.
	 */
	repairOrphanedRemoteIrr(): number {
		const active = this._activeApicVecs;
		for (let i = 0; i < 8; i++) {
			let bits = (this.apic.irr[i] | this.apic.isr[i]) >>> 0;
			for (let a = 0; a < this.apApics.length; a++) {
				bits = (bits | this.apApics[a].irr[i] | this.apApics[a].isr[i]) >>> 0;
			}
			active[i] = bits;
		}
		return this.ioApic.repairOrphanedRemoteIrr(active);
	}

	stepFrame(cycles = 50000, dtMs?: number): StepFrameResult {
		const startWallMs = this.wallNowMs();
		if (this.lastStepWallMs === null) {
			this.lastStepWallMs = startWallMs;
		}
		this.activeApic = this.apic;
		const externalCount = this.externalApWorkers
			? (this.externalApWorkerCount > 0 ? this.externalApWorkerCount : this.apCpus.length)
			: 0;
		let hasActiveInlineAp = false;
		if (externalCount < this.apCpus.length) {
			for (let i = externalCount; i < this.apCpus.length; i++) {
				const ap = this.apCpus[i];
				if (!ap.halted && !ap.terminated) {
					hasActiveInlineAp = true;
					break;
				}
			}
		}

		let executed = 0;
		if (!hasActiveInlineAp) {
			executed = this.cpu.run(cycles);
			if (externalCount < this.apCpus.length) {
				const apTick = Math.max(executed, 1);
				const apRunBudget = Math.max(executed, Math.min(cycles, 20_000));
				for (let i = externalCount; i < this.apCpus.length; i++) {
					const ap = this.apCpus[i];
					const apApic = this.apApics[i];
					if (!ap.halted && !ap.terminated) {
						ap.cycles = this.cpu.cycles;
						this.activeApic = apApic;
						ap.run(apRunBudget);
						if (ap.cycles > this.cpu.cycles) {
							this.cpu.cycles = ap.cycles;
						}
					}
					apApic.tick(apTick);
					if (apApic.hasPendingInterrupt()) {
						ap.halted = false;
					}
				}
				this.activeApic = this.apic;
			}
		} else {
			// Interleave BSP and active inline APs in synchronized quanta. Avoid collapsing
			// to tiny slices whenever IF=0 (spinlocks/syscalls); only tighten when an
			// interrupt or IPI is pending so delivery stays prompt without thrashing.
			while (executed < cycles && !this.cpu.terminated) {
				const bspIf = this.cpu.isLongMode64()
					? (this.cpu.x64.rflagsU32[0] & 0x200) !== 0
					: (this.cpu.eflags & FLAG_IF) !== 0;
				const tightBarrier = !this.cpu.halted && !bspIf;
				let quantum = 8192;
				if (tightBarrier) {
					let pendingIrqOrIpi = this.apic.hasPendingInterrupt() || this.memory.hasPendingIrq();
					if (!pendingIrqOrIpi) {
						for (let i = externalCount; i < this.apCpus.length; i++) {
							if (this.apApics[i].hasPendingInterrupt()) {
								pendingIrqOrIpi = true;
								break;
							}
						}
					}
					quantum = pendingIrqOrIpi ? 128 : 4096;
				}
				const slice = Math.min(quantum, cycles - executed);
				const baseTsc = this.cpu.cycles;

				if (this.cpu.halted && bspIf && (this.apic.hasPendingInterrupt() || this.memory.hasPendingIrq())) {
					this.cpu.halted = false;
				}
				let bspRan = 0;
				if (!this.cpu.halted) {
					this.activeApic = this.apic;
					bspRan = this.cpu.run(slice);
				}
				executed += Math.max(bspRan, slice);
				let roundMaxTsc = this.cpu.cycles;

				let anyApActive = false;
				for (let i = externalCount; i < this.apCpus.length; i++) {
					const ap = this.apCpus[i];
					const apApic = this.apApics[i];
					if (!ap.halted && !ap.terminated) {
						anyApActive = true;
						ap.cycles = baseTsc;
						this.activeApic = apApic;
						const apRan = ap.run(slice);
						if (ap.cycles > roundMaxTsc) {
							roundMaxTsc = ap.cycles;
						}
						apApic.tick(Math.max(apRan, 1));
					} else {
						apApic.tick(slice);
					}
					if (apApic.hasPendingInterrupt()) {
						ap.halted = false;
						anyApActive = true;
					}
				}
				this.cpu.cycles = roundMaxTsc;
				this.activeApic = this.apic;
				if (this.cpu.halted && this.apic.hasPendingInterrupt()) {
					this.cpu.halted = false;
				}
				if (this.cpu.halted && !anyApActive) break;
				if (!anyApActive) {
					// All APs went idle mid-frame: finish the remaining budget on BSP directly,
					// and keep AP LAPIC timers coherent with BSP cycles.
					const rem = cycles - executed;
					if (rem > 0) {
						const remRan = this.cpu.run(rem);
						executed += remRan;
						const remTick = Math.max(remRan, 1);
						for (let i = externalCount; i < this.apCpus.length; i++) {
							this.apApics[i].tick(remTick);
							if (this.apApics[i].hasPendingInterrupt()) {
								this.apCpus[i].halted = false;
							}
						}
					}
					break;
				}
			}
		}
		this.inPortMouse.tick();
		this.serialMouse.tick();
		this.memory.tick8042();
		let wallNs = 0;
		if (typeof dtMs === 'number' && Number.isFinite(dtMs) && dtMs >= 0) {
			wallNs = Math.min(100_000_000, Math.round(dtMs * 1_000_000));
			this.lastStepWallMs = this.wallNowMs();
		} else {
			const endRunWallMs = this.wallNowMs();
			const rawDtMs = endRunWallMs - this.lastStepWallMs;
			this.lastStepWallMs = endRunWallMs;
			if (rawDtMs > 0) {
				wallNs = Math.min(100_000_000, Math.round(rawDtMs * 1_000_000));
			}
		}
		let anyInlineApActive = false;
		for (let i = externalCount; i < this.apCpus.length; i++) {
			if (!this.apCpus[i].halted && !this.apCpus[i].terminated) {
				anyInlineApActive = true;
				break;
			}
		}
		if (this.cpu.halted && !anyInlineApActive) {
			// Account for any instructions executed before HLT (and any wall time elapsed while idle)
			// before checking HLT warp deadlines so pre-HLT work and >10ms idle waits never stall.
			const preHaltInsns = executed + this.guestKernelHle.takeTimeCycles();
			if (preHaltInsns > 0 || wallNs > 0) {
				this.advanceActiveTimers(preHaltInsns, wallNs, externalCount, Math.max(executed, 1));
			}
			// Warp directly to the nearest PIT / APIC / HPET interrupt deadline and, if an IRQ
			// wakes the CPU with remaining frame budget, resume execution inside the same frame
			// so KiIdleLoop / HalProcessorIdle waits do not stall a full host frame per HLT.
			this.idleWarpCreditNs = Math.min(32_000_000, this.idleWarpCreditNs + wallNs);
			for (let warpRound = 0; warpRound < 4 && this.cpu.halted && !this.cpu.terminated; warpRound++) {
				if (this.idleWarpCreditNs < 1_000_000) break;
				const ch0 = this.memory.pit.channels[0];
				const ticksToFire = ch0.count > 0 ? ch0.count : (ch0.reload > 0 ? ch0.reload : 0x10000);
				const pitNs = Math.max(1_000, Math.ceil((ticksToFire * 1_000_000_000) / 1_193_182));
				let minLapicCycles = this.apic.getNextTimerDeadlineCycles();
				for (let i = 0; i < this.apApics.length; i++) {
					const apCycles = this.apApics[i].getNextTimerDeadlineCycles();
					if (apCycles !== null && (minLapicCycles === null || apCycles < minLapicCycles)) {
						minLapicCycles = apCycles;
					}
				}
				const lapicCycles = minLapicCycles;
				const lapicNs = lapicCycles !== null ? Math.max(1_000, lapicCycles * 10) : null;
				const rawHpetNs = this.hpet.nextDeadlineNs();
				const hpetNs = rawHpetNs !== null ? Math.max(1_000, rawHpetNs) : null;
				const pendingIrq = this.memory.hasPendingIrq() || this.apic.hasPendingInterrupt();
				const ifEnabled = this.cpu.isLongMode64()
					? (this.cpu.x64.rflagsU32[0] & 0x200) !== 0
					: (this.cpu.eflags & FLAG_IF) !== 0;
				const decision = this.hltWarper.computeWarp(
					ifEnabled,
					{ pitNs, lapicNs, hpetNs },
					pendingIrq,
					this.guestTimeNs,
				);

				const rawWarpNs = decision.canWarp ? decision.warpNs : Math.max(1_000, Math.min(pitNs, 8_000_000));
				const warpNs = Math.min(rawWarpNs, this.idleWarpCreditNs);
				this.idleWarpCreditNs -= warpNs;
				const creditClamped = warpNs < rawWarpNs;
				this.guestTimeNs += warpNs;
				const effWarpCycles = decision.canWarp && decision.warpCycles > 0
					? (creditClamped ? Math.floor((decision.warpCycles * warpNs) / Math.max(1, rawWarpNs)) : decision.warpCycles)
					: 0;
				if (effWarpCycles > 0) {
					this.cpu.cycles += effWarpCycles;
				}

				this.pitInsnAccum = 0;
				this.pitTickFrac = 0;
				const pitAdvanceTicks =
					!creditClamped && (!decision.canWarp || (decision.source === 'pit' && !decision.clamped))
						? ticksToFire
						: Math.max(1, Math.min(ticksToFire, Math.ceil((warpNs * 1_193_182) / 1_000_000_000)));
				const pitFired = this.memory.pit.tick(pitAdvanceTicks);
				if (pitFired) {
					this.memory.raiseIrq(0);
				}
				this.rtcWarpAccumNs += warpNs;
				if (this.rtcWarpAccumNs >= 15_625_000) {
					this.rtcWarpAccumNs %= 15_625_000;
					this.memory.tickRtc();
				}
				this.hpet.tick(warpNs);
				this.acpiPm.advanceNs(warpNs);
				const apicCycles = decision.canWarp
					? (creditClamped ? Math.max(1, effWarpCycles) : Math.max(lapicCycles ?? 0, effWarpCycles, Math.max(10000, cycles)))
					: Math.max(10000, cycles);
				this.apic.tick(apicCycles);
				for (let i = 0; i < this.apApics.length; i++) {
					this.apApics[i].tick(apicCycles);
					if (this.apApics[i].hasPendingInterrupt()) {
						this.apCpus[i].halted = false;
					}
				}
				if (this.usbTablet.isRunning()) {
					this.usbTablet.processFrame();
				}

				// In Protected/Long Mode (Windows KiIdleLoop / HalProcessorIdle), if an interrupt is now
				// pending and IF=1, resume immediately within remaining budget instead of stalling a frame.
				const inOsMode = (this.cpu.mmu.cr0 & 1) !== 0 || this.cpu.isLongMode64();
				const woke = inOsMode && ifEnabled && (this.memory.hasPendingIrq() || this.apic.hasPendingInterrupt());
				if (!woke || executed >= cycles) break;
				const rem = cycles - executed;
				const resumed = this.cpu.run(rem);
				executed += resumed;
				if (resumed > 0) {
					this.advanceActiveTimers(resumed + this.guestKernelHle.takeTimeCycles(), 0, externalCount, 0);
				}
				// If BSP woke an inline AP (e.g. via clock IPI), stop warping so the AP runs
				// promptly instead of starving behind further guest-time warps (CLOCK_WATCHDOG_TIMEOUT).
				let apWoke = false;
				for (let i = externalCount; i < this.apCpus.length; i++) {
					if (!this.apCpus[i].halted && !this.apCpus[i].terminated) {
						apWoke = true;
						break;
					}
				}
				if (apWoke || resumed === 0) break;
			}
		} else {
			// stall loops skipped by guest kernel HRT still take their guest time
			const timeInsns = executed + this.guestKernelHle.takeTimeCycles();
			const alreadyTickedAp = externalCount < this.apCpus.length ? Math.max(executed, 1) : 0;
			this.advanceActiveTimers(timeInsns, wallNs, externalCount, alreadyTickedAp);
		}
		this.guestKernelHle.poll(this.cpu, executed, !this.externalApWorkers, !this.externalApWorkers || !this.externalApStarted);
		if (this.displayResizer.isActive()) {
			this.displayResizer.poll(this, executed);
		}
		if (this.displayResizer64.isActive()) {
			this.displayResizer64.poll(this, executed);
		}
		return {
			executed,
			halted: this.cpu.halted,
			terminated: this.cpu.terminated,
			exitCode: this.cpu.exitCode,
		};
	}

	runUntilExit(maxSteps = 5_000_000): StepFrameResult {
		let total = 0;
		const chunk = 50000;
		while (total < maxSteps && !this.cpu.terminated && !this.cpu.halted) {
			const stepCount = Math.min(chunk, maxSteps - total);
			const res = this.stepFrame(stepCount);
			total += res.executed;
			if (res.executed === 0) break;
		}
		return {
			executed: total,
			halted: this.cpu.halted,
			terminated: this.cpu.terminated,
			exitCode: this.cpu.exitCode,
		};
	}

	injectKey(scancode: number, ascii: number): void {
		this.hltWarper.notifyInput(this.guestTimeNs);
		this.bios.enqueueBiosKey(scancode, ascii);
		this.cpu.halted = false;
	}

	injectHardwareScancode(scancode: number): void {
		this.hltWarper.notifyInput(this.guestTimeNs);
		if (this.guestKernelHle.isEnabled() && this.guestKernelHle.win32k.isKeyboardTrapped()) {
			// win32k takes the key as a record (win32kHle.ts); a key per batch rings the guest
			this.guestKernelHle.win32k.ringKeyboard ??= (bytes) => {
				for (const b of bytes) this.memory.pushHardwareScancode(b);
				this.cpu.halted = false;
			};
			this.guestKernelHle.win32k.pushScancode(scancode);
			this.cpu.halted = false;
			return;
		}
		if (this.usbTablet.isKeyboardActive()) {
			this.usbTablet.injectUsbKeyScancode(scancode);
			this.cpu.halted = false;
			return;
		}
		this.memory.pushHardwareScancode(scancode);
		this.cpu.halted = false;
	}

	private hostDomCursorActive = true;

	setHostDomCursorActive(active: boolean): void {
		this.hostDomCursorActive = Boolean(active);
		this.bios.setHostDomCursorActive(this.hostDomCursorActive);
		this.svga.setHostDomCursorActive(this.hostDomCursorActive);
	}

	isHostDomCursorActive(): boolean {
		return this.hostDomCursorActive;
	}

	// Returns true only when the guest explicitly requests raw relative pointer capture
	// (e.g. a VMMouse guest switching to relative mode for a 3D game).
	isGuestRawCaptureActive(): boolean {
		return this.vmmouse.isRelativeRequested();
	}

	isAbsoluteMouseActive(): boolean {
		return this.vmmouse.isAbsoluteActive() || this.usbTablet.isActive() || this.isWin32kMouseActive();
	}

	// win32k's ProcessMouseInput is trapped (win32kHle.ts): the host's absolute records replace what
	// the PS/2 mouse delivers, so the PS/2 driver must be reading for its packets to ring the guest
	isWin32kMouseActive(): boolean {
		return (
			this.guestKernelHle.isEnabled() &&
			this.guestKernelHle.win32k.isInputTrapped() &&
			this.memory.isAuxEnabled() &&
			this.memory.isAuxReporting()
		);
	}

	// wheel through win32k's input path, in WHEEL_DELTA units (120 per notch, positive up)
	pushWin32kMouseWheel(delta: number): void {
		const screen = this.getScreenSize();
		this.guestKernelHle.win32k.pushMouse(this.lastMouseX ?? 0, this.lastMouseY ?? 0, this.lastMouseButtons, delta, screen.width, screen.height);
		this.ringWin32kMouse();
	}

	// one zero PS/2 packet completes win32k's pending mouse read; its records are replaced
	private ringWin32kMouse(): void {
		if (!this.memory.hasPendingAuxBytes()) this.memory.pushPs2MousePacket(0, 0, 0);
		this.cpu.halted = false;
	}

	isGuestMouseActive(): boolean {
		return (
			this.vmmouse.isAbsoluteActive() ||
			this.usbTablet.isActive() ||
			(this.memory.isAuxEnabled() && this.memory.isAuxReporting()) ||
			this.serialMouse.isListening() ||
			this.inPortMouse.isListening() ||
			this.bios.mouse.cursorVisible >= 0
		);
	}

	hasPendingMousePacket(): boolean {
		if (this.memory.isAuxEnabled() && this.memory.isAuxReporting()) {
			return this.memory.hasPendingAuxBytes();
		}
		if (this.serialMouse.isListening()) {
			return this.serialMouse.hasPendingPacket();
		}
		return false;
	}

	// Route relative mouse deltas to a single active hardware device (PS/2 > Serial > InPort)
	// so guests that probe both COM1 and PS/2 during Plug-and-Play never receive 2x duplicate motion.
	private dispatchRelativeMouse(
		dx: number,
		dy: number,
		btn: number,
		maxStep = MAX_UNACCEL_MOUSE_STEP
	): boolean {
		if (this.memory.isAuxEnabled() && this.memory.isAuxReporting()) {
			this.memory.pushPs2MousePacket(dx, -dy, btn, maxStep);
			return true;
		}
		if (this.serialMouse.isListening()) {
			this.serialMouse.onPointerMove(dx, dy, btn, maxStep);
			return true;
		}
		if (this.inPortMouse.isListening()) {
			this.inPortMouse.onPointerMove(dx, dy, btn);
			return true;
		}
		return false;
	}

	setMouseState(x: number, y: number, buttons: number): void {
		this.hltWarper.notifyInput(this.guestTimeNs);
		const btn = buttons & 0x07;
		const nx = Math.round(x);
		const ny = Math.round(y);
		const dx = this.lastMouseX === null ? 0 : nx - this.lastMouseX;
		const dy = this.lastMouseY === null ? 0 : ny - this.lastMouseY;
		const prevBtn = this.lastMouseButtons;
		const changed = dx !== 0 || dy !== 0 || btn !== prevBtn;
		this.lastMouseX = nx;
		this.lastMouseY = ny;
		this.lastMouseButtons = btn;

		if (this.isWin32kMouseActive()) {
			if (changed) {
				const screen = this.getScreenSize();
				this.guestKernelHle.win32k.pushMouse(nx, ny, btn, 0, screen.width, screen.height);
				this.ringWin32kMouse();
			}
			this.bios.setMouseState(nx, ny, btn, this.cpu);
			return;
		}

		if (this.vmmouse.isAbsoluteActive()) {
			const screen = this.getScreenSize();
			this.vmmouse.setAbsolutePosition(nx, ny, screen.width, screen.height, btn, 0);
			this.cpu.halted = false;
			this.bios.setMouseState(nx, ny, btn, this.cpu);
			return;
		}

		if (this.usbTablet.isActive()) {
			const screen = this.getScreenSize();
			this.usbTablet.setAbsolutePosition(nx, ny, screen.width, screen.height, btn, 0);
			this.cpu.halted = false;
			this.bios.setMouseState(nx, ny, btn, this.cpu);
			return;
		}

		if (changed) {
			if ((dx !== 0 || dy !== 0) && btn !== prevBtn) {
				// Keep button transitions separate from motion so direct clicks never turn into drags.
				this.dispatchRelativeMouse(dx, dy, prevBtn);
				this.dispatchRelativeMouse(0, 0, btn);
			} else {
				this.dispatchRelativeMouse(dx, dy, btn);
			}
			this.cpu.halted = false;
		}
		this.bios.setMouseState(nx, ny, btn, this.cpu);
	}

	// Pin the active relative guest mouse device (PS/2 > Serial > InPort) to (0, 0) using fast homing steps,
	// then walk to exact (x, y) using acceleration-safe micro-steps so the guest cursor snaps
	// 1:1 to the host pointer on entry, mode change, or driver initialization.
	// Skips corner-homing when an absolute hardware pointer (VMMouse or USB HID Tablet) is active.
	homeAndSyncMouse(x: number, y: number, buttons: number): void {
		this.hltWarper.notifyInput(this.guestTimeNs);
		const screen = this.getScreenSize();
		const maxX = Math.max(0, screen.width - 1);
		const maxY = Math.max(0, screen.height - 1);
		const tx = Math.max(0, Math.min(maxX, Math.round(x)));
		const ty = Math.max(0, Math.min(maxY, Math.round(y)));
		const btn = buttons & 0x07;

		if (this.isAbsoluteMouseActive()) {
			this.setMouseState(tx, ty, btn);
			return;
		}

		const homeDx = -(Math.max(1, screen.width) + 32);
		const homeDy = -(Math.max(1, screen.height) + 32);

		this.memory.resetPs2MouseFraction();
		this.serialMouse.resetFraction();
		this.inPortMouse.resetFraction();

		let hwActive = false;
		if (this.memory.isAuxEnabled() && this.memory.isAuxReporting()) {
			this.memory.pushPs2MousePacket(homeDx, -homeDy, 0, HOMING_FAST_STEP);
			this.memory.pushPs2MousePacket(tx, -ty, btn, MAX_UNACCEL_MOUSE_STEP);
			hwActive = true;
		} else if (this.serialMouse.isListening()) {
			this.serialMouse.onPointerMove(homeDx, homeDy, 0, HOMING_FAST_STEP);
			this.serialMouse.onPointerMove(tx, ty, btn, MAX_UNACCEL_MOUSE_STEP);
			hwActive = true;
		} else if (this.inPortMouse.isListening()) {
			this.inPortMouse.onPointerMove(homeDx, homeDy, 0);
			this.inPortMouse.onPointerMove(tx, ty, btn);
			hwActive = true;
		}

		this.lastMouseX = tx;
		this.lastMouseY = ty;
		this.lastMouseButtons = btn;
		if (hwActive) {
			this.cpu.halted = false;
		}
		this.bios.setMouseState(tx, ty, btn, this.cpu);
	}

	moveMouseDelta(dx: number, dy: number, buttons: number): void {
		this.hltWarper.notifyInput(this.guestTimeNs);
		const btn = buttons & 0x07;
		const screen = this.getScreenSize();
		const baseX = this.lastMouseX ?? this.bios.mouse.x;
		const baseY = this.lastMouseY ?? this.bios.mouse.y;
		const nx = Math.max(0, Math.min(Math.max(0, screen.width - 1), Math.round(baseX + dx)));
		const ny = Math.max(0, Math.min(Math.max(0, screen.height - 1), Math.round(baseY + dy)));
		const prevBtn = this.lastMouseButtons;
		const changed = dx !== 0 || dy !== 0 || btn !== prevBtn;
		this.lastMouseX = nx;
		this.lastMouseY = ny;
		this.lastMouseButtons = btn;

		if (this.vmmouse.isAbsoluteActive()) {
			this.vmmouse.setAbsolutePosition(nx, ny, screen.width, screen.height, btn, 0);
			this.cpu.halted = false;
			this.bios.setMouseState(nx, ny, btn, this.cpu);
			return;
		}

		if (this.usbTablet.isActive()) {
			this.usbTablet.setAbsolutePosition(nx, ny, screen.width, screen.height, btn, 0);
			this.cpu.halted = false;
			this.bios.setMouseState(nx, ny, btn, this.cpu);
			return;
		}

		if (changed) {
			// Relative Pointer Lock deltas emit full single-packet steps (up to +/-127)
			// instead of 2px micro-steps so Win9x/ME VMOUSE.VXD's 10-packet ring buffer
			// never overflows and Mouse Integration OFF stays crisp and 1:1.
			this.dispatchRelativeMouse(dx, dy, btn, 127);
			this.cpu.halted = false;
		}
		this.bios.setMouseState(nx, ny, btn, this.cpu);
	}

	injectMouse(x: number, y: number, buttons: number): void {
		this.setMouseState(x, y, buttons);
	}

	getScreenSize(): { width: number; height: number } {
		if (this.svga.isActiveForRender()) {
			const mode = this.svga.getActiveMode();
			return { width: mode.width, height: mode.height };
		}
		return { width: this.vga.width, height: this.vga.height };
	}

	requestDisplayResize(width: number, height: number): { width: number; height: number } {
		if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
			return this.svga.getPreferredDisplaySize();
		}
		if ((this.cpu.mmu.cr0 & 1) === 0 && !this.svga.isActiveForRender() && this.vga.isTextMode()) {
			this.vga.resizeTextMode(width, height);
		}
		// Clamp to desktop-safe bounds and snap width to a multiple of 8 (scanline alignment)
		// and height to a multiple of 2 so guest video drivers never reject the mode as invalid.
		const alignedW = Math.max(640, Math.min(2560, Math.round(width / 8) * 8));
		const alignedH = Math.max(480, Math.min(1600, Math.round(height / 2) * 2));
		// Do not mutate svga.preferredWidth/Height (which backs BIOS INT 10h 4F01h/4F02h for
		// dynamic modes 0x0160/0x0161/0x0162) while an earlier ChangeDisplaySettings call is
		// in-flight, or vbemp.sys reads the old ScreenStride while INT 10h sets the new xres.
		const deferSvgaPref = !this.cpu.isLongMode64() && this.displayResizer.isInFlight();
		const size = deferSvgaPref
			? { width: alignedW, height: alignedH }
			: this.svga.setPreferredDisplaySize(alignedW, alignedH);
		const activeMode = this.svga.isActiveForRender() ? this.svga.getActiveMode() : null;
		const bpp = activeMode && activeMode.bpp >= 16 ? activeMode.bpp : 32;
		this.vmmDev.setDisplayChangeRequest(size.width, size.height, bpp);
		if (
			(this.vmmDev.getGuestFilterMask() & VMMDEV_EVENT_DISPLAY_CHANGE_REQUEST) === 0 &&
			this.svga.isActiveForRender() &&
			(this.cpu.mmu.cr0 & 1) !== 0 &&
			(this.cpu.mmu.cr0 & 0x8000_0000) !== 0
		) {
			if (this.cpu.isLongMode64()) {
				this.displayResizer64.request(this, size.width, size.height, bpp);
			} else {
				this.displayResizer.request(this, size.width, size.height, bpp);
			}
		}
		return size;
	}

	isVideoDirty(): boolean {
		if (this.svga.isActiveForRender()) {
			return this.svga.dirty || (this.vga.dacDirty && this.svga.getActiveMode().bpp === 8);
		}
		return this.vga.dirty;
	}

	renderDirtyFrame(
		target?: Uint8ClampedArray | Uint8Array,
		forceFull = false,
		checkTextBlink = false,
	): { frame: VideoFrame; dirtyY0: number; dirtyY1: number } | null {
		if (this.svga.isActiveForRender()) {
			this.svga.tickModeSwitchHold();
			const mode = this.svga.getActiveMode();
			if (this.vga.dacDirty && mode.bpp === 8) {
				const dac = this.vga.dac;
				for (let i = 0; i < 256; i++) {
					const off = i * 3;
					const r6 = dac[off] & 0x3F;
					const g6 = dac[off + 1] & 0x3F;
					const b6 = dac[off + 2] & 0x3F;
					this.svga.setPaletteEntry(
						i,
						(r6 << 2) | (r6 >>> 4),
						(g6 << 2) | (g6 >>> 4),
						(b6 << 2) | (b6 >>> 4),
					);
				}
				this.vga.dacDirty = false;
			}
			if (!forceFull && !this.svga.dirty) return null;
			const y0 = forceFull ? 0 : Math.max(0, Math.min(mode.height, this.svga.dirtyY0));
			const y1 = forceFull ? mode.height : Math.max(y0, Math.min(mode.height, this.svga.dirtyY1));
			if (!forceFull && y1 <= y0) {
				this.svga.dirty = false;
				return null;
			}
			const f = this.svga.renderRgba(target, y0, y1);
			return {
				frame: {
					width: f.width,
					height: f.height,
					mode: 0x100 | (f.bpp & 0xFF),
					rgba: f.rgba,
				},
				dirtyY0: y0,
				dirtyY1: y1,
			};
		}
		const isText = this.vga.isTextMode();
		if (!forceFull && !this.vga.dirty && !(checkTextBlink && isText)) return null;
		const frame = this.vga.renderRgba(target);
		if (!forceFull) {
			if (isText) {
				const y0 = Math.max(0, Math.min(frame.height, this.vga.lastTextDirtyY0));
				const y1 = Math.max(y0, Math.min(frame.height, this.vga.lastTextDirtyY1));
				if (y1 <= y0) return null;
				return { frame, dirtyY0: y0, dirtyY1: y1 };
			}
			if (this.vga.isPlanarMode()) {
				const y0 = Math.max(0, Math.min(frame.height, this.vga.lastPlanarDirtyY0));
				const y1 = Math.max(y0, Math.min(frame.height, this.vga.lastPlanarDirtyY1));
				if (y1 <= y0) return null;
				return { frame, dirtyY0: y0, dirtyY1: y1 };
			}
		}
		return {
			frame,
			dirtyY0: 0,
			dirtyY1: frame.height,
		};
	}

	renderFrame(target?: Uint8ClampedArray | Uint8Array): VideoFrame {
		if (this.svga.isActiveForRender()) {
			this.svga.tickModeSwitchHold();
			if (this.vga.dacDirty && this.svga.getActiveMode().bpp === 8) {
				const dac = this.vga.dac;
				for (let i = 0; i < 256; i++) {
					const off = i * 3;
					const r6 = dac[off] & 0x3F;
					const g6 = dac[off + 1] & 0x3F;
					const b6 = dac[off + 2] & 0x3F;
					this.svga.setPaletteEntry(
						i,
						(r6 << 2) | (r6 >>> 4),
						(g6 << 2) | (g6 >>> 4),
						(b6 << 2) | (b6 >>> 4),
					);
				}
				this.vga.dacDirty = false;
			}
			const f = this.svga.renderRgba(target);
			return {
				width: f.width,
				height: f.height,
				mode: 0x100 | (f.bpp & 0xFF),
				rgba: f.rgba,
			};
		}
		return this.vga.renderRgba(target);
	}

	getVideoFrame(target?: Uint8ClampedArray | Uint8Array): VideoFrame {
		return this.renderFrame(target);
	}

	getConsoleOutput(): string {
		return this.bios.consoleOutput;
	}

	exportMachineMeta(): {
		cpuCount: number;
		pitInsnAccum: number;
		lastMouseX: number | null;
		lastMouseY: number | null;
		lastMouseButtons: number;
		guestTimeNs: number;
		rtcWarpAccumNs: number;
	} {
		return {
			cpuCount: this.cpuCount,
			pitInsnAccum: this.pitInsnAccum,
			lastMouseX: this.lastMouseX,
			lastMouseY: this.lastMouseY,
			lastMouseButtons: this.lastMouseButtons,
			guestTimeNs: this.guestTimeNs,
			rtcWarpAccumNs: this.rtcWarpAccumNs,
		};
	}

	importMachineMeta(meta: {
		cpuCount?: number;
		pitInsnAccum: number;
		lastMouseX: number | null;
		lastMouseY: number | null;
		lastMouseButtons: number;
		// optional: snapshots before 2026-12-11 restarted guest time at zero, which the HLT warper
		// input deadlines are measured against
		guestTimeNs?: number;
		rtcWarpAccumNs?: number;
	}): void {
		this.pitInsnAccum = meta.pitInsnAccum ?? 0;
		this.pitTickFrac = 0;
		this.lastStepWallMs = null;
		this.lastMouseX = meta.lastMouseX ?? null;
		this.lastMouseY = meta.lastMouseY ?? null;
		this.lastMouseButtons = meta.lastMouseButtons ?? 0;
		this.guestTimeNs = meta.guestTimeNs ?? 0;
		this.rtcWarpAccumNs = meta.rtcWarpAccumNs ?? 0;
	}

	getHle64Stats(): Hle64Telemetry {
		return this.guestKernelHle64.getTelemetry();
	}

	saveState(): Uint8Array {
		// snapshots never carry HRT trap bytes, so they restore on machines without the layer
		return this.guestKernelHle.withUnpatched(() =>
			this.guestKernelHle64.withUnpatched(() => saveVibeDosSnapshot(this)),
		);
	}

	restoreState(buf: Uint8Array): void {
		this.resetRequested = false;
		this.pitTickFrac = 0;
		this.lastStepWallMs = null;
		this.idleWarpCreditNs = 16_000_000;
		restoreVibeDosSnapshot(this, buf);
		this.guestKernelHle.onRestore();
		this.guestKernelHle64.onRestore();
		// Older Win98/WinME snapshots were saved before INT 15h AH=C2h enabled 8042 aux/IRQ12,
		// leaving VMOUSE.VXD hooked on IRQ12 while auxEnabled/auxReporting remained false.
		if (
			!this.memory.isAuxEnabled() &&
			!this.memory.isAuxReporting() &&
			!this.serialMouse.isListening() &&
			!this.inPortMouse.isListening() &&
			!this.vmmouse.isAbsoluteActive() &&
			!this.usbTablet.isActive()
		) {
			const scr = this.getScreenSize();
			const target = detectGuestKernelMouse(this.memory.ram, scr.width, scr.height);
			if (target && target.kind === 'win16-user' && target.addr >= 0x100000) {
				this.memory.enablePs2AuxMouse();
			}
		}
		this.cpu.jit.aotCompileReachable(this.cpu);
		for (let i = 0; i < this.apCpus.length; i++) {
			const ap = this.apCpus[i];
			if (!ap.halted && !ap.terminated) {
				ap.jit.aotCompileReachable(ap, { maxBlocks: 32, maxTimeMs: 4 });
			}
		}
	}

	writeHostLaunchByte(_value: number): void {
		// Guest-to-host app bouncing is disabled; guest applications run inside the VM.
		this.hostLaunchBuf.length = 0;
		this.pendingHostLaunches.length = 0;
	}

	takeHostLaunches(): string[] {
		this.pendingHostLaunches.length = 0;
		return [];
	}
}

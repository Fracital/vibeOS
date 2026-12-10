// Core Kernel, HAL/SMP, ACPI, PCI, PnP, Windows 9x VxD, Hyper-V/Paravirt, KMDF, and Security Drivers for vibeOS.
// Rewritten in pure TypeScript with real hardware/protocol state machines and zero Node-only dependencies.

import { NtStatus } from '../types';
import {
	DeviceType,
	IrpMajorFunction,
	type DeviceObject,
	type DriverInventoryEntry,
	type DriverObject,
	type DriverRegistration,
	type Irp,
	type WindowsDriverHost,
} from './driverHost';

// ============================================================================
// 1. HAL & SMP Subsystem (up to 64 logical processors, bypassing 2-CPU caps)
// ============================================================================

export const Irql = {
	PASSIVE_LEVEL: 0,
	APC_LEVEL: 1,
	DISPATCH_LEVEL: 2,
	DEVICE_IRQL_MIN: 3,
	DEVICE_IRQL_MAX: 26,
	PROFILE_LEVEL: 27,
	CLOCK_LEVEL: 28,
	IPI_LEVEL: 29,
	POWER_LEVEL: 30,
	HIGH_LEVEL: 31,
} as const;

export type IrqlLevel = number;

export const MAX_LOGICAL_PROCESSORS = 64;

export const BusDataType = {
	Cmos: 0,
	EisaConfiguration: 1,
	Pos: 2,
	CbusConfiguration: 3,
	PCIConfiguration: 4,
	VMEConfiguration: 5,
	NuBusConfiguration: 6,
	PCMCIAConfiguration: 7,
	MPIConfiguration: 8,
	MPSAConfiguration: 9,
	PNPISAConfiguration: 10,
} as const;

export interface KSpinLock {
	locked: boolean;
	ownerCpu: number;
	acquireCount: number;
	contentionCount: number;
}

export interface IpiEvent {
	readonly vector: number;
	readonly deliveryMode: 'fixed' | 'nmi' | 'init' | 'sipi';
	readonly timestampCounter: bigint;
}

export interface LogicalProcessorState {
	readonly cpuId: number;
	readonly apicId: number;
	online: boolean;
	currentIrql: IrqlLevel;
	eoiCount: number;
	inServiceVectors: Set<number>;
	pendingIpis: IpiEvent[];
	stalledMicroseconds: number;
}

export class HalSubsystem {
	readonly halName: string;
	readonly logicalProcessorCount: number;
	readonly processors: LogicalProcessorState[];
	readonly performanceFrequency: bigint = 10_000_000n;
	private perfCounterOffset: bigint = 0n;
	private readonly startMs: number = Date.now();
	private busHandler: ((bus: number, slot: number, offset: number, length: number, writeData?: Uint8Array) => Uint8Array) | null = null;

	constructor(halName: string, logicalProcessorCount = 64) {
		this.halName = halName;
		this.logicalProcessorCount = Math.max(1, Math.min(MAX_LOGICAL_PROCESSORS, logicalProcessorCount));
		this.processors = [];
		for (let i = 0; i < this.logicalProcessorCount; i++) {
			this.processors.push({
				cpuId: i,
				apicId: i,
				online: true,
				currentIrql: Irql.PASSIVE_LEVEL,
				eoiCount: 0,
				inServiceVectors: new Set<number>(),
				pendingIpis: [],
				stalledMicroseconds: 0,
			});
		}
	}

	attachPciBusHandler(
		handler: (bus: number, slot: number, offset: number, length: number, writeData?: Uint8Array) => Uint8Array,
	): void {
		this.busHandler = handler;
	}

	getActiveProcessorMask(): bigint {
		let mask = 0n;
		for (const cpu of this.processors) {
			if (cpu.online) {
				mask |= 1n << BigInt(cpu.cpuId);
			}
		}
		return mask;
	}

	private getCpu(cpuId: number): LogicalProcessorState {
		const cpu = this.processors[cpuId];
		if (!cpu) {
			throw new RangeError(`Invalid logical processor index: ${cpuId} (max ${this.logicalProcessorCount - 1})`);
		}
		return cpu;
	}

	KeGetCurrentIrql(cpuId = 0): IrqlLevel {
		return this.getCpu(cpuId).currentIrql;
	}

	KeRaiseIrql(newIrql: IrqlLevel, cpuId = 0): IrqlLevel {
		const cpu = this.getCpu(cpuId);
		if (newIrql < cpu.currentIrql || newIrql > Irql.HIGH_LEVEL) {
			throw new Error(`IRQL_NOT_GREATER_OR_EQUAL: current=${cpu.currentIrql}, target=${newIrql}`);
		}
		const oldIrql = cpu.currentIrql;
		cpu.currentIrql = newIrql;
		return oldIrql;
	}

	KeLowerIrql(newIrql: IrqlLevel, cpuId = 0): void {
		const cpu = this.getCpu(cpuId);
		if (newIrql > cpu.currentIrql || newIrql < Irql.PASSIVE_LEVEL) {
			throw new Error(`IRQL_NOT_LESS_OR_EQUAL: current=${cpu.currentIrql}, target=${newIrql}`);
		}
		cpu.currentIrql = newIrql;
	}

	KeInitializeSpinLock(): KSpinLock {
		return {
			locked: false,
			ownerCpu: -1,
			acquireCount: 0,
			contentionCount: 0,
		};
	}

	KeAcquireSpinLock(lock: KSpinLock, cpuId = 0): IrqlLevel {
		const oldIrql = this.KeRaiseIrql(Math.max(this.KeGetCurrentIrql(cpuId), Irql.DISPATCH_LEVEL), cpuId);
		if (lock.locked) {
			lock.contentionCount += 1;
			throw new Error(`Spinlock deadlock on CPU ${cpuId} (held by CPU ${lock.ownerCpu})`);
		}
		lock.locked = true;
		lock.ownerCpu = cpuId;
		lock.acquireCount += 1;
		return oldIrql;
	}

	KeTryToAcquireSpinLockAtDpcLevel(lock: KSpinLock, cpuId = 0): boolean {
		if (lock.locked) {
			lock.contentionCount += 1;
			return false;
		}
		lock.locked = true;
		lock.ownerCpu = cpuId;
		lock.acquireCount += 1;
		return true;
	}

	KeReleaseSpinLock(lock: KSpinLock, oldIrql: IrqlLevel, cpuId = 0): void {
		if (!lock.locked || lock.ownerCpu !== cpuId) {
			throw new Error(`Spinlock release mismatch on CPU ${cpuId}`);
		}
		lock.locked = false;
		lock.ownerCpu = -1;
		this.KeLowerIrql(oldIrql, cpuId);
	}

	KeQueryPerformanceCounter(): { counter: bigint; frequency: bigint } {
		const elapsedMs = BigInt(Math.max(0, Date.now() - this.startMs));
		// 10 MHz = 10,000 ticks per millisecond.
		this.perfCounterOffset += 1n;
		const counter = elapsedMs * 10_000n + this.perfCounterOffset;
		return { counter, frequency: this.performanceFrequency };
	}

	KeStallExecutionProcessor(microseconds: number, cpuId = 0): void {
		const us = Math.max(0, Math.floor(microseconds));
		const cpu = this.getCpu(cpuId);
		cpu.stalledMicroseconds += us;
		// Advance performance counter by 10 ticks per microsecond.
		this.perfCounterOffset += BigInt(us) * 10n;
	}

	HalRequestIpi(
		targetAffinityMask: bigint,
		vector: number,
		deliveryMode: 'fixed' | 'nmi' | 'init' | 'sipi' = 'fixed',
	): number {
		const { counter } = this.KeQueryPerformanceCounter();
		let delivered = 0;
		for (const cpu of this.processors) {
			if (!cpu.online) continue;
			if ((targetAffinityMask & (1n << BigInt(cpu.cpuId))) !== 0n) {
				cpu.pendingIpis.push({ vector: vector & 0xff, deliveryMode, timestampCounter: counter });
				cpu.inServiceVectors.add(vector & 0xff);
				delivered += 1;
			}
		}
		return delivered;
	}

	HalEndOfInterrupt(cpuId: number, vector?: number): number {
		const cpu = this.getCpu(cpuId);
		if (vector !== undefined) {
			cpu.inServiceVectors.delete(vector & 0xff);
		} else {
			cpu.inServiceVectors.clear();
		}
		cpu.eoiCount += 1;
		return cpu.eoiCount;
	}

	HalGetBusData(
		busDataType: number,
		busNumber: number,
		slotNumber: number,
		length: number,
	): Uint8Array {
		return this.HalGetBusDataByOffset(busDataType, busNumber, slotNumber, 0, length);
	}

	HalGetBusDataByOffset(
		busDataType: number,
		busNumber: number,
		slotNumber: number,
		offset: number,
		length: number,
	): Uint8Array {
		if (busDataType === BusDataType.PCIConfiguration && this.busHandler) {
			return this.busHandler(busNumber, slotNumber, offset, length);
		}
		const empty = new Uint8Array(length);
		empty.fill(0xff);
		return empty;
	}

	HalSetBusData(
		busDataType: number,
		busNumber: number,
		slotNumber: number,
		buffer: Uint8Array,
	): number {
		return this.HalSetBusDataByOffset(busDataType, busNumber, slotNumber, 0, buffer);
	}

	HalSetBusDataByOffset(
		busDataType: number,
		busNumber: number,
		slotNumber: number,
		offset: number,
		buffer: Uint8Array,
	): number {
		if (busDataType === BusDataType.PCIConfiguration && this.busHandler) {
			this.busHandler(busNumber, slotNumber, offset, buffer.byteLength, buffer);
			return buffer.byteLength;
		}
		return 0;
	}
}

// ============================================================================
// 2. ACPI Table Builder & Subsystem (acpi.sys)
// ============================================================================

export type AcpiPowerState = 'S0' | 'S1' | 'S3' | 'S4' | 'S5';

export interface AcpiDeviceEntry {
	readonly path: string;
	readonly hid: string;
	readonly description: string;
	status: number;
}

export interface AcpiThermalState {
	temperatureDeciKelvin: number;
	passiveTripDeciKelvin: number;
	criticalTripDeciKelvin: number;
}

export interface AcpiBatteryState {
	acOnline: boolean;
	charging: boolean;
	capacityPercent: number;
	remainingMwh: number;
	designCapacityMwh: number;
}

function writeAscii(buf: Uint8Array, offset: number, text: string, maxLen: number): void {
	for (let i = 0; i < maxLen; i++) {
		buf[offset + i] = i < text.length ? text.charCodeAt(i) & 0xff : 0x20;
	}
}

export function acpiChecksum(bytes: Uint8Array, length = bytes.byteLength): number {
	let sum = 0;
	for (let i = 0; i < length; i++) {
		sum = (sum + bytes[i]) & 0xff;
	}
	return sum;
}

function finalizeAcpiSdt(table: Uint8Array, signature: string, revision: number): Uint8Array {
	const view = new DataView(table.buffer, table.byteOffset, table.byteLength);
	writeAscii(table, 0, signature, 4);
	view.setUint32(4, table.byteLength, true);
	table[8] = revision & 0xff;
	table[9] = 0;
	writeAscii(table, 10, 'VIBEOS', 6);
	writeAscii(table, 16, 'VIBENT64', 8);
	view.setUint32(24, 1, true);
	writeAscii(table, 28, 'VIBE', 4);
	view.setUint32(32, 1, true);
	const sum = acpiChecksum(table);
	table[9] = (256 - sum) & 0xff;
	return table;
}

export class AcpiSubsystem {
	readonly rsdp: Uint8Array;
	readonly fadt: Uint8Array;
	readonly madt: Uint8Array;
	readonly hpet: Uint8Array;
	readonly dsdt: Uint8Array;
	readonly deviceTree: AcpiDeviceEntry[];
	powerState: AcpiPowerState = 'S0';
	readonly powerTransitions: Array<{ from: AcpiPowerState; to: AcpiPowerState; atMs: number }> = [];
	readonly thermal: AcpiThermalState = {
		temperatureDeciKelvin: 3152, // 42.05 C
		passiveTripDeciKelvin: 3582, // 85.05 C
		criticalTripDeciKelvin: 3732, // 100.05 C
	};
	readonly battery: AcpiBatteryState = {
		acOnline: true,
		charging: false,
		capacityPercent: 100,
		remainingMwh: 54000,
		designCapacityMwh: 54000,
	};

	constructor(logicalProcessorCount = 64) {
		const cpuCount = Math.max(1, Math.min(MAX_LOGICAL_PROCESSORS, logicalProcessorCount));

		// RSDP v2 (36 bytes) with both v1 (bytes 0..19) and extended (bytes 0..35) checksums.
		this.rsdp = new Uint8Array(36);
		const rsdpView = new DataView(this.rsdp.buffer);
		writeAscii(this.rsdp, 0, 'RSD PTR ', 8);
		writeAscii(this.rsdp, 9, 'VIBEOS', 6);
		this.rsdp[15] = 2;
		rsdpView.setUint32(16, 0x000e0000, true);
		rsdpView.setUint32(20, 36, true);
		rsdpView.setBigUint64(24, 0x00000000000e1000n, true);
		this.rsdp[8] = (256 - acpiChecksum(this.rsdp, 20)) & 0xff;
		this.rsdp[32] = (256 - acpiChecksum(this.rsdp, 36)) & 0xff;

		// FADT (FACP, 244 bytes, rev 4).
		const fadt = new Uint8Array(244);
		const fadtView = new DataView(fadt.buffer);
		fadtView.setUint32(36, 0x000e2000, true); // FIRMWARE_CTRL
		fadtView.setUint32(40, 0x000e3000, true); // DSDT
		fadtView.setUint16(46, 9, true); // SCI_INT = IRQ 9
		fadtView.setUint32(48, 0xb2, true); // SMI_CMD
		fadt[52] = 0xa0; // ACPI_ENABLE
		fadt[53] = 0xa1; // ACPI_DISABLE
		fadtView.setUint32(64, 0x0604, true); // PM1a_CNT_BLK
		fadtView.setUint32(76, 0x0608, true); // PM_TMR_BLK
		fadt[89] = 2; // PM1_CNT_LEN
		fadt[91] = 4; // PM_TMR_LEN
		fadtView.setUint32(112, 0x000005a5, true); // Flags (WBINVD, SLP_BUTTON, TMR_VAL_EXT, RESET_REG_SUP)
		this.fadt = finalizeAcpiSdt(fadt, 'FACP', 4);

		// MADT (APIC): 44-byte header + N*8 Processor Local APIC + 12-byte IOAPIC + 10-byte ISO.
		const madtLen = 44 + cpuCount * 8 + 12 + 10;
		const madt = new Uint8Array(madtLen);
		const madtView = new DataView(madt.buffer);
		madtView.setUint32(36, 0xfee00000, true); // Local APIC address
		madtView.setUint32(40, 1, true); // PCAT_COMPAT
		let off = 44;
		for (let i = 0; i < cpuCount; i++) {
			madt[off] = 0; // Type 0: Processor Local APIC
			madt[off + 1] = 8; // Length
			madt[off + 2] = i; // ACPI Processor UID
			madt[off + 3] = i; // APIC ID
			madtView.setUint32(off + 4, 1, true); // Enabled
			off += 8;
		}
		// IOAPIC
		madt[off] = 1;
		madt[off + 1] = 12;
		madt[off + 2] = 0;
		madtView.setUint32(off + 4, 0xfec00000, true);
		madtView.setUint32(off + 8, 0, true);
		off += 12;
		// Interrupt Source Override (IRQ 0 -> GSI 2)
		madt[off] = 2;
		madt[off + 1] = 10;
		madt[off + 2] = 0;
		madt[off + 3] = 0;
		madtView.setUint32(off + 4, 2, true);
		madtView.setUint16(off + 8, 0, true);
		this.madt = finalizeAcpiSdt(madt, 'APIC', 3);

		// HPET (56 bytes).
		const hpet = new Uint8Array(56);
		const hpetView = new DataView(hpet.buffer);
		hpetView.setUint32(36, 0x8086a201, true); // Event Timer Block ID
		hpet[40] = 0; // Address Space ID: System Memory
		hpet[41] = 64; // Register Bit Width
		hpetView.setBigUint64(44, 0x00000000fed00000n, true); // Base Address
		hpet[52] = 0; // HPET Number
		hpetView.setUint16(53, 128, true); // Minimum Clock Tick
		this.hpet = finalizeAcpiSdt(hpet, 'HPET', 1);

		// DSDT (header + minimal AML payload).
		const dsdt = new Uint8Array(64);
		// AML Scope(\_SB) placeholder bytes
		dsdt[36] = 0x10;
		dsdt[37] = 0x1b;
		writeAscii(dsdt, 38, '_SB_', 4);
		this.dsdt = finalizeAcpiSdt(dsdt, 'DSDT', 2);

		this.deviceTree = [
			{ path: '\\_SB.PCI0', hid: 'PNP0A08', description: 'PCI Express Root Bridge', status: 0x0f },
			{ path: '\\_SB.PWRB', hid: 'PNP0C0C', description: 'ACPI Power Button', status: 0x0f },
			{ path: '\\_SB.SLPB', hid: 'PNP0C0E', description: 'ACPI Sleep Button', status: 0x0f },
			{ path: '\\_SB.BAT0', hid: 'PNP0C0A', description: 'ACPI Control Method Battery', status: 0x0f },
			{ path: '\\_SB.AC0', hid: 'ACPI0003', description: 'ACPI AC Adapter', status: 0x0f },
			{ path: '\\_TZ.THRM', hid: 'ACPI0006', description: 'ACPI Thermal Zone', status: 0x0f },
			{ path: '\\_SB.HPET', hid: 'PNP0103', description: 'High Precision Event Timer', status: 0x0f },
		];
		for (let i = 0; i < cpuCount; i++) {
			this.deviceTree.push({
				path: `\\_PR.CPU${i}`,
				hid: 'ACPI0007',
				description: `ACPI Processor Object ${i}`,
				status: 0x0f,
			});
		}
	}

	getTable(signature: string): Uint8Array | null {
		switch (signature.toUpperCase()) {
			case 'RSDP':
				return this.rsdp;
			case 'FACP':
			case 'FADT':
				return this.fadt;
			case 'APIC':
			case 'MADT':
				return this.madt;
			case 'HPET':
				return this.hpet;
			case 'DSDT':
				return this.dsdt;
			default:
				return null;
		}
	}

	transitionPowerState(target: AcpiPowerState): AcpiPowerState {
		const prev = this.powerState;
		this.powerState = target;
		this.powerTransitions.push({ from: prev, to: target, atMs: Date.now() });
		return this.powerState;
	}

	getTemperatureCelsius(): number {
		return Number(((this.thermal.temperatureDeciKelvin - 2731.5) / 10).toFixed(2));
	}
}

// ============================================================================
// 3. PCI / PCIe Bus Driver Subsystem (pci.sys)
// ============================================================================

export interface PciBarDescriptor {
	readonly index: number;
	readonly isIo: boolean;
	readonly is64Bit: boolean;
	readonly size: number;
	baseAddress: number;
}

export interface PciDeviceConfig {
	readonly bus: number;
	readonly device: number;
	readonly func: number;
	readonly vendorId: number;
	readonly deviceId: number;
	readonly classCode: number;
	readonly subclass: number;
	readonly progIf: number;
	readonly description: string;
	readonly serviceName: string;
	readonly configSpace: Uint8Array;
	readonly bars: PciBarDescriptor[];
	irqLine: number;
	irqPin: number;
	msiEnabled: boolean;
	msiVector: number;
	msixEnabled: boolean;
	msixTableSize: number;
	msixVectors: number[];
}

export class PciBusSubsystem {
	private readonly devices = new Map<string, PciDeviceConfig>();
	private nextMmioBase = 0xe0000000;
	private nextIoBase = 0xc000;

	constructor() {
		this.addDevice({
			bus: 0,
			device: 0,
			func: 0,
			vendorId: 0x8086,
			deviceId: 0x29c0,
			classCode: 0x06,
			subclass: 0x00,
			progIf: 0x00,
			description: 'Intel Q35 PCI Express Host Bridge',
			serviceName: 'pci',
			barSizes: [],
			irqPin: 0,
		});
		this.addDevice({
			bus: 0,
			device: 1,
			func: 0,
			vendorId: 0x8086,
			deviceId: 0x2918,
			classCode: 0x06,
			subclass: 0x01,
			progIf: 0x00,
			description: 'Intel ICH9 LPC Interface Bridge',
			serviceName: 'isapnp',
			barSizes: [],
			irqPin: 0,
		});
		this.addDevice({
			bus: 0,
			device: 2,
			func: 0,
			vendorId: 0x1234,
			deviceId: 0x1111,
			classCode: 0x03,
			subclass: 0x00,
			progIf: 0x00,
			description: 'vibeOS Standard VGA / Display Adapter',
			serviceName: 'basicdisplay',
			barSizes: [{ size: 0x01000000, isIo: false }, { size: 0x1000, isIo: false }],
			irqPin: 1,
		});
		this.addDevice({
			bus: 0,
			device: 3,
			func: 0,
			vendorId: 0x8086,
			deviceId: 0x100e,
			classCode: 0x02,
			subclass: 0x00,
			progIf: 0x00,
			description: 'Intel PRO/1000 MT Gigabit Ethernet Controller',
			serviceName: 'e1000',
			barSizes: [{ size: 0x20000, isIo: false }, { size: 0x40, isIo: true }],
			irqPin: 2,
		});
		this.addDevice({
			bus: 0,
			device: 4,
			func: 0,
			vendorId: 0x1b36,
			deviceId: 0x000d,
			classCode: 0x0c,
			subclass: 0x03,
			progIf: 0x30,
			description: 'USB 3.0 xHCI Host Controller',
			serviceName: 'usbxhci',
			barSizes: [{ size: 0x4000, isIo: false }],
			irqPin: 3,
		});
		this.addDevice({
			bus: 0,
			device: 5,
			func: 0,
			vendorId: 0x8086,
			deviceId: 0x2668,
			classCode: 0x04,
			subclass: 0x03,
			progIf: 0x00,
			description: 'Intel High Definition Audio Controller',
			serviceName: 'hdaudbus',
			barSizes: [{ size: 0x4000, isIo: false }],
			irqPin: 4,
		});
		this.addDevice({
			bus: 0,
			device: 6,
			func: 0,
			vendorId: 0x1b36,
			deviceId: 0x0010,
			classCode: 0x01,
			subclass: 0x08,
			progIf: 0x02,
			description: 'NVMe Express Storage Controller',
			serviceName: 'stornvme',
			barSizes: [{ size: 0x4000, isIo: false }],
			irqPin: 1,
		});
		this.addDevice({
			bus: 0,
			device: 7,
			func: 0,
			vendorId: 0x1414,
			deviceId: 0x5353,
			classCode: 0x08,
			subclass: 0x80,
			progIf: 0x00,
			description: 'Microsoft Hyper-V VMBus PCI Device',
			serviceName: 'vmbus',
			barSizes: [{ size: 0x10000, isIo: false }],
			irqPin: 2,
		});
	}

	private makeKey(bus: number, device: number, func: number): string {
		return `${bus}:${device}:${func}`;
	}

	addDevice(spec: {
		bus: number;
		device: number;
		func: number;
		vendorId: number;
		deviceId: number;
		classCode: number;
		subclass: number;
		progIf: number;
		description: string;
		serviceName: string;
		barSizes: Array<{ size: number; isIo: boolean }>;
		irqPin: number;
	}): PciDeviceConfig {
		const configSpace = new Uint8Array(4096);
		const view = new DataView(configSpace.buffer);
		view.setUint16(0x00, spec.vendorId, true);
		view.setUint16(0x02, spec.deviceId, true);
		view.setUint16(0x04, 0x0007, true); // Command: IO + Memory + BusMaster
		view.setUint16(0x06, 0x0010, true); // Status: Capabilities List present
		configSpace[0x08] = 0x01; // Revision
		configSpace[0x09] = spec.progIf;
		configSpace[0x0a] = spec.subclass;
		configSpace[0x0b] = spec.classCode;
		configSpace[0x0e] = 0x00; // Header Type 0
		configSpace[0x34] = 0x50; // Capabilities pointer -> MSI at 0x50

		const irqLine = spec.irqPin > 0 ? 10 + ((spec.device + spec.irqPin) % 6) : 0xff;
		configSpace[0x3c] = irqLine;
		configSpace[0x3d] = spec.irqPin;

		// MSI Capability at 0x50 (Cap ID 0x05, next 0x70)
		configSpace[0x50] = 0x05;
		configSpace[0x51] = 0x70;
		view.setUint16(0x52, 0x0080, true); // 64-bit address capable

		// MSI-X Capability at 0x70 (Cap ID 0x11, next 0x00, 16 vectors)
		configSpace[0x70] = 0x11;
		configSpace[0x71] = 0x00;
		view.setUint16(0x72, 15, true); // Table size N-1 = 15 (16 vectors)

		const bars: PciBarDescriptor[] = [];
		for (let i = 0; i < Math.min(6, spec.barSizes.length); i++) {
			const entry = spec.barSizes[i];
			let base = 0;
			if (entry.isIo) {
				this.nextIoBase = (this.nextIoBase + entry.size - 1) & ~(entry.size - 1);
				base = this.nextIoBase;
				this.nextIoBase += entry.size;
				view.setUint32(0x10 + i * 4, (base & ~0x3) | 0x1, true);
			} else {
				this.nextMmioBase = (this.nextMmioBase + entry.size - 1) & ~(entry.size - 1);
				base = this.nextMmioBase;
				this.nextMmioBase += entry.size;
				view.setUint32(0x10 + i * 4, base & ~0xf, true);
			}
			bars.push({
				index: i,
				isIo: entry.isIo,
				is64Bit: false,
				size: entry.size,
				baseAddress: base,
			});
		}

		const cfg: PciDeviceConfig = {
			bus: spec.bus,
			device: spec.device,
			func: spec.func,
			vendorId: spec.vendorId,
			deviceId: spec.deviceId,
			classCode: spec.classCode,
			subclass: spec.subclass,
			progIf: spec.progIf,
			description: spec.description,
			serviceName: spec.serviceName,
			configSpace,
			bars,
			irqLine,
			irqPin: spec.irqPin,
			msiEnabled: false,
			msiVector: 0,
			msixEnabled: false,
			msixTableSize: 16,
			msixVectors: new Array<number>(16).fill(0),
		};

		this.devices.set(this.makeKey(spec.bus, spec.device, spec.func), cfg);
		return cfg;
	}

	enumerateDevices(): PciDeviceConfig[] {
		return Array.from(this.devices.values());
	}

	getDevice(bus: number, device: number, func: number): PciDeviceConfig | undefined {
		return this.devices.get(this.makeKey(bus, device, func));
	}

	readConfig32(bus: number, device: number, func: number, offset: number): number {
		const dev = this.getDevice(bus, device, func);
		if (!dev || offset < 0 || offset + 4 > dev.configSpace.byteLength) {
			return 0xffffffff;
		}
		const view = new DataView(dev.configSpace.buffer);
		return view.getUint32(offset, true);
	}

	writeConfig32(bus: number, device: number, func: number, offset: number, value: number): void {
		const dev = this.getDevice(bus, device, func);
		if (!dev || offset < 0 || offset + 4 > dev.configSpace.byteLength) return;
		const view = new DataView(dev.configSpace.buffer);

		// Handle standard PCI BAR sizing probe (writing 0xffffffff returns ~(size - 1)).
		if (offset >= 0x10 && offset <= 0x24 && (offset & 0x3) === 0) {
			const barIndex = (offset - 0x10) >>> 2;
			const bar = dev.bars[barIndex];
			if (!bar) {
				view.setUint32(offset, 0, true);
				return;
			}
			if ((value >>> 0) === 0xffffffff) {
				const mask = (~(bar.size - 1) >>> 0) | (bar.isIo ? 0x1 : 0x0);
				view.setUint32(offset, mask, true);
				return;
			}
			bar.baseAddress = bar.isIo ? value & ~0x3 : value & ~0xf;
			view.setUint32(offset, bar.baseAddress | (bar.isIo ? 0x1 : 0x0), true);
			return;
		}

		view.setUint32(offset, value >>> 0, true);
		if (offset === 0x3c) {
			dev.irqLine = value & 0xff;
		}
	}

	readConfigRange(bus: number, slotNumber: number, offset: number, length: number): Uint8Array {
		const device = slotNumber & 0x1f;
		const func = (slotNumber >>> 5) & 0x07;
		const dev = this.getDevice(bus, device, func);
		const out = new Uint8Array(length);
		if (!dev) {
			out.fill(0xff);
			return out;
		}
		for (let i = 0; i < length; i++) {
			const pos = offset + i;
			out[i] = pos >= 0 && pos < dev.configSpace.byteLength ? dev.configSpace[pos] : 0xff;
		}
		return out;
	}

	writeConfigRange(bus: number, slotNumber: number, offset: number, data: Uint8Array): void {
		const device = slotNumber & 0x1f;
		const func = (slotNumber >>> 5) & 0x07;
		const dev = this.getDevice(bus, device, func);
		if (!dev) return;
		for (let i = 0; i < data.byteLength; i++) {
			const pos = offset + i;
			if (pos >= 0 && pos < dev.configSpace.byteLength) {
				dev.configSpace[pos] = data[i];
			}
		}
	}

	enableMsi(bus: number, device: number, func: number, vector: number): boolean {
		const dev = this.getDevice(bus, device, func);
		if (!dev) return false;
		const view = new DataView(dev.configSpace.buffer);
		dev.msiEnabled = true;
		dev.msiVector = vector & 0xff;
		view.setUint16(0x52, view.getUint16(0x52, true) | 0x0001, true);
		view.setUint32(0x54, 0xfee00000, true);
		view.setUint16(0x5c, dev.msiVector, true);
		return true;
	}

	enableMsix(bus: number, device: number, func: number, vectors: readonly number[]): boolean {
		const dev = this.getDevice(bus, device, func);
		if (!dev) return false;
		const view = new DataView(dev.configSpace.buffer);
		dev.msixEnabled = true;
		view.setUint16(0x72, view.getUint16(0x72, true) | 0x8000, true);
		for (let i = 0; i < Math.min(dev.msixTableSize, vectors.length); i++) {
			dev.msixVectors[i] = vectors[i] & 0xff;
		}
		return true;
	}
}

// ============================================================================
// 4. Hyper-V VMBus Ring Buffer & GPADL Subsystem (vmbus.sys)
// ============================================================================

export class VmbusRingBuffer {
	readonly capacity: number;
	private readonly buffer: Uint8Array;
	private writeIndex = 0;
	private readIndex = 0;
	private usedBytes = 0;

	constructor(capacityBytes = 65536) {
		this.capacity = Math.max(256, capacityBytes);
		this.buffer = new Uint8Array(this.capacity);
	}

	get availableWriteSpace(): number {
		return this.capacity - this.usedBytes;
	}

	get availableReadBytes(): number {
		return this.usedBytes;
	}

	writePacket(payload: Uint8Array): boolean {
		const framedLen = 4 + payload.byteLength;
		if (framedLen > this.availableWriteSpace) return false;

		const header = new Uint8Array(4);
		new DataView(header.buffer).setUint32(0, payload.byteLength, true);
		this.writeRaw(header);
		this.writeRaw(payload);
		return true;
	}

	readPacket(): Uint8Array | null {
		if (this.usedBytes < 4) return null;
		const header = this.readRaw(4);
		const len = new DataView(header.buffer).getUint32(0, true);
		if (len > this.usedBytes) return null;
		return this.readRaw(len);
	}

	private writeRaw(data: Uint8Array): void {
		for (let i = 0; i < data.byteLength; i++) {
			this.buffer[this.writeIndex] = data[i];
			this.writeIndex = (this.writeIndex + 1) % this.capacity;
		}
		this.usedBytes += data.byteLength;
	}

	private readRaw(length: number): Uint8Array {
		const out = new Uint8Array(length);
		for (let i = 0; i < length; i++) {
			out[i] = this.buffer[this.readIndex];
			this.readIndex = (this.readIndex + 1) % this.capacity;
		}
		this.usedBytes -= length;
		return out;
	}
}

export interface VmbusGpadl {
	readonly handle: number;
	readonly channelId: number;
	readonly pfnList: bigint[];
	readonly totalBytes: number;
}

export interface VmbusChannel {
	readonly channelId: number;
	readonly interfaceTypeGuid: string;
	readonly instanceGuid: string;
	readonly name: string;
	open: boolean;
	readonly inboundRing: VmbusRingBuffer;
	readonly outboundRing: VmbusRingBuffer;
	readonly gpadls: Map<number, VmbusGpadl>;
}

export class VmbusSubsystem {
	private nextChannelId = 1;
	private nextGpadlHandle = 0x100;
	private readonly channels = new Map<number, VmbusChannel>();

	constructor() {
		// Pre-offer standard Hyper-V synthetic channels.
		this.offerChannel('ba6163d9-04a1-4d29-b605-72e2ffb1dc7f', '00000000-0000-0000-0000-000000000001', 'storvsc');
		this.offerChannel('f912ad6d-2b17-48ea-bd65-f927a61c7684', '00000000-0000-0000-0000-000000000002', 'hyperkbd');
		this.offerChannel('da0a7802-e377-4aac-8e77-0558eb1073f8', '00000000-0000-0000-0000-000000000003', 'hypervideo');
		this.offerChannel('f8615163-df3e-46c5-913f-f2d2f965ed0e', '00000000-0000-0000-0000-000000000004', 'netvsc');
	}

	offerChannel(interfaceTypeGuid: string, instanceGuid: string, name: string): VmbusChannel {
		const channel: VmbusChannel = {
			channelId: this.nextChannelId++,
			interfaceTypeGuid,
			instanceGuid,
			name,
			open: false,
			inboundRing: new VmbusRingBuffer(65536),
			outboundRing: new VmbusRingBuffer(65536),
			gpadls: new Map<number, VmbusGpadl>(),
		};
		this.channels.set(channel.channelId, channel);
		return channel;
	}

	listOffers(): VmbusChannel[] {
		return Array.from(this.channels.values());
	}

	getChannel(channelId: number): VmbusChannel | undefined {
		return this.channels.get(channelId);
	}

	openChannel(channelId: number): boolean {
		const ch = this.channels.get(channelId);
		if (!ch) return false;
		ch.open = true;
		return true;
	}

	closeChannel(channelId: number): boolean {
		const ch = this.channels.get(channelId);
		if (!ch) return false;
		ch.open = false;
		return true;
	}

	establishGpadl(channelId: number, pfnList: readonly bigint[]): VmbusGpadl | null {
		const ch = this.channels.get(channelId);
		if (!ch) return null;
		const gpadl: VmbusGpadl = {
			handle: this.nextGpadlHandle++,
			channelId,
			pfnList: [...pfnList],
			totalBytes: pfnList.length * 4096,
		};
		ch.gpadls.set(gpadl.handle, gpadl);
		return gpadl;
	}

	teardownGpadl(channelId: number, handle: number): boolean {
		const ch = this.channels.get(channelId);
		if (!ch) return false;
		return ch.gpadls.delete(handle);
	}
}

// ============================================================================
// 5. CNG Kernel Cryptography (cng.sys): CSPRNG + FIPS 180-4 SHA-256 + FIPS 197 AES-128
// ============================================================================

const SHA256_K = new Uint32Array([
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
	0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
	0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
	0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
	0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
	0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr32(x: number, n: number): number {
	return (x >>> n) | (x << (32 - n));
}

export function cngSha256(input: Uint8Array): Uint8Array {
	const bitLen = BigInt(input.byteLength) * 8n;
	const padLen = ((56 - ((input.byteLength + 1) % 64)) + 64) % 64;
	const padded = new Uint8Array(input.byteLength + 1 + padLen + 8);
	padded.set(input, 0);
	padded[input.byteLength] = 0x80;
	const lenView = new DataView(padded.buffer);
	lenView.setBigUint64(padded.byteLength - 8, bitLen, false);

	let h0 = 0x6a09e667;
	let h1 = 0xbb67ae85;
	let h2 = 0x3c6ef372;
	let h3 = 0xa54ff53a;
	let h4 = 0x510e527f;
	let h5 = 0x9b05688c;
	let h6 = 0x1f83d9ab;
	let h7 = 0x5be0cd19;

	const w = new Uint32Array(64);
	for (let offset = 0; offset < padded.byteLength; offset += 64) {
		for (let i = 0; i < 16; i++) {
			w[i] = lenView.getUint32(offset + i * 4, false);
		}
		for (let i = 16; i < 64; i++) {
			const s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3);
			const s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10);
			w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
		}

		let a = h0;
		let b = h1;
		let c = h2;
		let d = h3;
		let e = h4;
		let f = h5;
		let g = h6;
		let h = h7;

		for (let i = 0; i < 64; i++) {
			const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
			const ch = (e & f) ^ (~e & g);
			const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
			const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
			const maj = (a & b) ^ (a & c) ^ (b & c);
			const temp2 = (S0 + maj) >>> 0;

			h = g;
			g = f;
			f = e;
			e = (d + temp1) >>> 0;
			d = c;
			c = b;
			b = a;
			a = (temp1 + temp2) >>> 0;
		}

		h0 = (h0 + a) >>> 0;
		h1 = (h1 + b) >>> 0;
		h2 = (h2 + c) >>> 0;
		h3 = (h3 + d) >>> 0;
		h4 = (h4 + e) >>> 0;
		h5 = (h5 + f) >>> 0;
		h6 = (h6 + g) >>> 0;
		h7 = (h7 + h) >>> 0;
	}

	const digest = new Uint8Array(32);
	const outView = new DataView(digest.buffer);
	outView.setUint32(0, h0, false);
	outView.setUint32(4, h1, false);
	outView.setUint32(8, h2, false);
	outView.setUint32(12, h3, false);
	outView.setUint32(16, h4, false);
	outView.setUint32(20, h5, false);
	outView.setUint32(24, h6, false);
	outView.setUint32(28, h7, false);
	return digest;
}

const AES_SBOX = new Uint8Array([
	0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
	0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
	0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
	0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
	0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
	0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
	0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
	0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
	0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
	0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
	0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
	0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
	0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
	0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
	0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
	0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
]);

const AES_INV_SBOX = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
	AES_INV_SBOX[AES_SBOX[i]] = i;
}

const AES_RCON = new Uint8Array([0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36]);

function xtime(a: number): number {
	return ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff;
}

function gfMul(a: number, b: number): number {
	let p = 0;
	let aa = a;
	let bb = b;
	for (let i = 0; i < 8; i++) {
		if (bb & 1) p ^= aa;
		aa = xtime(aa);
		bb >>>= 1;
	}
	return p & 0xff;
}

function aes128ExpandKey(key: Uint8Array): Uint8Array {
	if (key.byteLength !== 16) {
		throw new RangeError('AES-128 requires a 16-byte key');
	}
	const roundKeys = new Uint8Array(176);
	roundKeys.set(key, 0);
	for (let i = 4; i < 44; i++) {
		let t0 = roundKeys[(i - 1) * 4];
		let t1 = roundKeys[(i - 1) * 4 + 1];
		let t2 = roundKeys[(i - 1) * 4 + 2];
		let t3 = roundKeys[(i - 1) * 4 + 3];
		if (i % 4 === 0) {
			const tmp = t0;
			t0 = AES_SBOX[t1] ^ AES_RCON[i / 4 - 1];
			t1 = AES_SBOX[t2];
			t2 = AES_SBOX[t3];
			t3 = AES_SBOX[tmp];
		}
		roundKeys[i * 4] = roundKeys[(i - 4) * 4] ^ t0;
		roundKeys[i * 4 + 1] = roundKeys[(i - 4) * 4 + 1] ^ t1;
		roundKeys[i * 4 + 2] = roundKeys[(i - 4) * 4 + 2] ^ t2;
		roundKeys[i * 4 + 3] = roundKeys[(i - 4) * 4 + 3] ^ t3;
	}
	return roundKeys;
}

export function cngAes128EncryptBlock(block: Uint8Array, key: Uint8Array): Uint8Array {
	if (block.byteLength !== 16) throw new RangeError('AES block must be 16 bytes');
	const rk = aes128ExpandKey(key);
	const s = new Uint8Array(block);

	const addRoundKey = (round: number): void => {
		const off = round * 16;
		for (let i = 0; i < 16; i++) s[i] ^= rk[off + i];
	};

	addRoundKey(0);
	for (let round = 1; round <= 10; round++) {
		for (let i = 0; i < 16; i++) s[i] = AES_SBOX[s[i]];
		// ShiftRows (column-major state)
		const t1 = s[1]; s[1] = s[5]; s[5] = s[9]; s[9] = s[13]; s[13] = t1;
		const t2a = s[2]; const t2b = s[6]; s[2] = s[10]; s[6] = s[14]; s[10] = t2a; s[14] = t2b;
		const t3 = s[15]; s[15] = s[11]; s[11] = s[7]; s[7] = s[3]; s[3] = t3;

		if (round < 10) {
			for (let c = 0; c < 4; c++) {
				const i = c * 4;
				const a0 = s[i]; const a1 = s[i + 1]; const a2 = s[i + 2]; const a3 = s[i + 3];
				s[i] = gfMul(a0, 2) ^ gfMul(a1, 3) ^ a2 ^ a3;
				s[i + 1] = a0 ^ gfMul(a1, 2) ^ gfMul(a2, 3) ^ a3;
				s[i + 2] = a0 ^ a1 ^ gfMul(a2, 2) ^ gfMul(a3, 3);
				s[i + 3] = gfMul(a0, 3) ^ a1 ^ a2 ^ gfMul(a3, 2);
			}
		}
		addRoundKey(round);
	}
	return s;
}

export function cngAes128DecryptBlock(block: Uint8Array, key: Uint8Array): Uint8Array {
	if (block.byteLength !== 16) throw new RangeError('AES block must be 16 bytes');
	const rk = aes128ExpandKey(key);
	const s = new Uint8Array(block);

	const addRoundKey = (round: number): void => {
		const off = round * 16;
		for (let i = 0; i < 16; i++) s[i] ^= rk[off + i];
	};

	addRoundKey(10);
	for (let round = 9; round >= 0; round--) {
		// InvShiftRows
		const t1 = s[13]; s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t1;
		const t2a = s[2]; const t2b = s[6]; s[2] = s[10]; s[6] = s[14]; s[10] = t2a; s[14] = t2b;
		const t3 = s[3]; s[3] = s[7]; s[7] = s[11]; s[11] = s[15]; s[15] = t3;
		for (let i = 0; i < 16; i++) s[i] = AES_INV_SBOX[s[i]];
		addRoundKey(round);
		if (round > 0) {
			for (let c = 0; c < 4; c++) {
				const i = c * 4;
				const a0 = s[i]; const a1 = s[i + 1]; const a2 = s[i + 2]; const a3 = s[i + 3];
				s[i] = gfMul(a0, 14) ^ gfMul(a1, 11) ^ gfMul(a2, 13) ^ gfMul(a3, 9);
				s[i + 1] = gfMul(a0, 9) ^ gfMul(a1, 14) ^ gfMul(a2, 11) ^ gfMul(a3, 13);
				s[i + 2] = gfMul(a0, 13) ^ gfMul(a1, 9) ^ gfMul(a2, 14) ^ gfMul(a3, 11);
				s[i + 3] = gfMul(a0, 11) ^ gfMul(a1, 13) ^ gfMul(a2, 9) ^ gfMul(a3, 14);
			}
		}
	}
	return s;
}

export function cngAes128CbcEncrypt(plaintext: Uint8Array, key: Uint8Array, iv: Uint8Array): Uint8Array {
	if (iv.byteLength !== 16) throw new RangeError('AES-CBC IV must be 16 bytes');
	const padLen = 16 - (plaintext.byteLength % 16);
	const padded = new Uint8Array(plaintext.byteLength + padLen);
	padded.set(plaintext, 0);
	padded.fill(padLen, plaintext.byteLength);

	const out = new Uint8Array(padded.byteLength);
	let prev: Uint8Array = new Uint8Array(iv);
	for (let off = 0; off < padded.byteLength; off += 16) {
		const xored = new Uint8Array(16);
		for (let i = 0; i < 16; i++) xored[i] = padded[off + i] ^ prev[i];
		const enc = cngAes128EncryptBlock(xored, key);
		out.set(enc, off);
		prev = enc;
	}
	return out;
}

export function cngAes128CbcDecrypt(ciphertext: Uint8Array, key: Uint8Array, iv: Uint8Array): Uint8Array {
	if (iv.byteLength !== 16) throw new RangeError('AES-CBC IV must be 16 bytes');
	if (ciphertext.byteLength === 0 || ciphertext.byteLength % 16 !== 0) {
		throw new RangeError('AES-CBC ciphertext length must be a positive multiple of 16');
	}
	const out = new Uint8Array(ciphertext.byteLength);
	let prev = new Uint8Array(iv);
	for (let off = 0; off < ciphertext.byteLength; off += 16) {
		const block = ciphertext.subarray(off, off + 16);
		const dec = cngAes128DecryptBlock(block, key);
		for (let i = 0; i < 16; i++) out[off + i] = dec[i] ^ prev[i];
		prev = new Uint8Array(block);
	}
	const padLen = out[out.byteLength - 1];
	if (padLen < 1 || padLen > 16) {
		throw new Error('Invalid PKCS7 padding');
	}
	return out.slice(0, out.byteLength - padLen);
}

let fallbackPrngState = 0x9e3779b97f4a7c15n ^ BigInt(Date.now());

export function cngGenRandom(length: number): Uint8Array {
	const buf = new Uint8Array(Math.max(0, length));
	if (buf.byteLength === 0) return buf;
	if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
		globalThis.crypto.getRandomValues(buf);
		return buf;
	}
	for (let i = 0; i < buf.byteLength; i++) {
		fallbackPrngState ^= fallbackPrngState >> 12n;
		fallbackPrngState ^= fallbackPrngState << 25n;
		fallbackPrngState ^= fallbackPrngState >> 27n;
		const val = (fallbackPrngState * 0x2545f4914f6cdd1dn) & 0xffffffffffffffffn;
		buf[i] = Number((val >> 56n) & 0xffn);
	}
	return buf;
}

// ============================================================================
// 6. KMDF (wdf01000.sys) Runtime State
// ============================================================================

export type WdfQueueDispatchType = 'sequential' | 'parallel' | 'manual';

export interface WdfIoQueue {
	readonly queueId: number;
	readonly dispatchType: WdfQueueDispatchType;
	readonly device: DeviceObject;
	readonly pendingRequests: Irp[];
	onIoDeviceControl?: (queue: WdfIoQueue, irp: Irp) => number;
}

export class KmdfRuntime {
	readonly version = '1.33';
	private nextQueueId = 1;
	private readonly queues = new Map<number, WdfIoQueue>();
	private readonly registeredDrivers = new Set<string>();

	WdfDriverCreate(driverObject: DriverObject): number {
		this.registeredDrivers.add(driverObject.name);
		return NtStatus.STATUS_SUCCESS;
	}

	WdfDeviceCreate(
		host: WindowsDriverHost,
		driverObject: DriverObject,
		deviceName: string,
		deviceType: number = DeviceType.FILE_DEVICE_UNKNOWN,
	): { status: number; device: DeviceObject | null } {
		const res = host.IoCreateDevice(driverObject, 64, deviceName, deviceType, 0, false);
		return { status: res.status, device: res.deviceObject };
	}

	WdfIoQueueCreate(
		device: DeviceObject,
		dispatchType: WdfQueueDispatchType,
		onIoDeviceControl?: (queue: WdfIoQueue, irp: Irp) => number,
	): WdfIoQueue {
		const queue: WdfIoQueue = {
			queueId: this.nextQueueId++,
			dispatchType,
			device,
			pendingRequests: [],
			onIoDeviceControl,
		};
		this.queues.set(queue.queueId, queue);
		return queue;
	}

	WdfRequestComplete(host: WindowsDriverHost, irp: Irp, status: number, information = 0): void {
		irp.ioStatus.status = status;
		irp.ioStatus.information = information;
		host.IoCompleteRequest(irp, 0);
	}

	getQueueCount(): number {
		return this.queues.size;
	}

	getDriverCount(): number {
		return this.registeredDrivers.size;
	}
}

// ============================================================================
// 7. IOCTL Codes for Core Drivers
// ============================================================================

export const CoreDriverIoctl = {
	IOCTL_BEEP_SET: 0x00010000,
	IOCTL_ACPI_GET_TABLE: 0x00320004,
	IOCTL_ACPI_SET_POWER_STATE: 0x00320008,
	IOCTL_ACPI_GET_THERMAL: 0x0032000c,
	IOCTL_ACPI_GET_BATTERY: 0x00320010,
	IOCTL_PCI_ENUMERATE: 0x002a0004,
	IOCTL_SERIAL_SET_BAUD_RATE: 0x001b0004,
	IOCTL_SERIAL_GET_BAUD_RATE: 0x001b0050,
	IOCTL_SERIAL_SET_LOOPBACK: 0x001b0080,
	IOCTL_MOUNTMGR_CREATE_POINT: 0x006dc000,
	IOCTL_MOUNTMGR_QUERY_POINTS: 0x006d0008,
	IOCTL_VBOXGUEST_GET_HOST_TIME: 0x00222004,
	IOCTL_VMGENCOUNTER_READ: 0x003e0004,
} as const;

const textEnc = new TextEncoder();
const textDec = new TextDecoder();

function writeJsonToIrp(irp: Irp, payload: unknown): number {
	const bytes = textEnc.encode(JSON.stringify(payload));
	if (!irp.outputBuffer) {
		irp.outputBuffer = bytes;
		irp.ioStatus.information = bytes.byteLength;
		return NtStatus.STATUS_SUCCESS;
	}
	const copyLen = Math.min(bytes.byteLength, irp.outputBuffer.byteLength);
	irp.outputBuffer.set(bytes.subarray(0, copyLen), 0);
	irp.ioStatus.information = copyLen;
	return copyLen < bytes.byteLength ? NtStatus.STATUS_BUFFER_OVERFLOW : NtStatus.STATUS_SUCCESS;
}

// ============================================================================
// 8. Driver Manifest (Zero-dependency metadata for getFullWindowsDriverInventory)
// ============================================================================

export const CORE_HAL_PNP_DRIVER_MANIFEST: readonly DriverInventoryEntry[] = [
	// HAL & SMP
	{ name: 'hal.dll', format: 'dll', era: 'cross_era', category: 'hal_smp', description: 'Windows Hardware Abstraction Layer (64-CPU SMP APIC)', aliases: ['hal'], module: 'coreHalPnpDrivers' },
	{ name: 'halacpi.dll', format: 'dll', era: 'win2000_xp', category: 'hal_smp', description: 'ACPI PC Hardware Abstraction Layer (SMP-unlocked)', aliases: ['halacpi'], module: 'coreHalPnpDrivers' },
	{ name: 'halmacpi.dll', format: 'dll', era: 'win2000_xp', category: 'hal_smp', description: 'ACPI Multiprocessor PC HAL (64-CPU SMP)', aliases: ['halmacpi'], module: 'coreHalPnpDrivers' },
	{ name: 'halmps.dll', format: 'dll', era: 'nt3_4', category: 'hal_smp', description: 'MPS Multiprocessor PC HAL (64-CPU SMP)', aliases: ['halmps'], module: 'coreHalPnpDrivers' },

	// ACPI & Bus / PnP / Win9x VxD
	{ name: 'acpi.sys', format: 'sys', era: 'cross_era', category: 'acpi_pnp_bus', description: 'ACPI bus, table, power state, thermal, and battery driver', aliases: ['acpi'], module: 'coreHalPnpDrivers' },
	{ name: 'pci.sys', format: 'sys', era: 'cross_era', category: 'acpi_pnp_bus', description: 'PCI/PCIe bus enumerator, BAR allocator, and MSI/MSI-X manager', aliases: ['pci'], module: 'coreHalPnpDrivers' },
	{ name: 'isapnp.sys', format: 'sys', era: 'win2000_xp', category: 'acpi_pnp_bus', description: 'ISA Plug and Play bus enumerator', aliases: ['isapnp'], module: 'coreHalPnpDrivers' },
	{ name: 'vmm.vxd', format: 'vxd', era: 'win9x', category: 'acpi_pnp_bus', description: 'Windows 9x Virtual Machine Manager', aliases: ['vmm32.vxd'], module: 'coreHalPnpDrivers' },
	{ name: 'vpicd.vxd', format: 'vxd', era: 'win9x', category: 'acpi_pnp_bus', description: 'Windows 9x Virtual Programmable Interrupt Controller', aliases: ['vpicd'], module: 'coreHalPnpDrivers' },
	{ name: 'vtd.vxd', format: 'vxd', era: 'win9x', category: 'acpi_pnp_bus', description: 'Windows 9x Virtual Timer Device', aliases: ['vtd'], module: 'coreHalPnpDrivers' },
	{ name: 'vdmad.vxd', format: 'vxd', era: 'win9x', category: 'acpi_pnp_bus', description: 'Windows 9x Virtual DMA Device', aliases: ['vdmad'], module: 'coreHalPnpDrivers' },
	{ name: 'configmg.vxd', format: 'vxd', era: 'win9x', category: 'acpi_pnp_bus', description: 'Windows 9x Configuration Manager PnP driver', aliases: ['configmg'], module: 'coreHalPnpDrivers' },

	// Hyper-V & Paravirt
	{ name: 'vmbus.sys', format: 'sys', era: 'vista_7', category: 'hyperv_paravirt', description: 'Hyper-V VMBus root bus, ring buffer, and GPADL driver', aliases: ['vmbus'], module: 'coreHalPnpDrivers' },
	{ name: 'vmbkmcl.sys', format: 'sys', era: 'win8_10', category: 'hyperv_paravirt', description: 'Hyper-V VMBus Kernel-Mode Client Library', aliases: ['vmbkmcl'], module: 'coreHalPnpDrivers' },
	{ name: 'winhv.sys', format: 'sys', era: 'vista_7', category: 'hyperv_paravirt', description: 'Windows Hypervisor Interface driver', aliases: ['winhv'], module: 'coreHalPnpDrivers' },
	{ name: 'hvix64.sys', format: 'sys', era: 'win8_10', category: 'hyperv_paravirt', description: 'Hyper-V Intel x64 hypervisor loader', aliases: ['hvax64.sys'], module: 'coreHalPnpDrivers' },
	{ name: 'storvsc.sys', format: 'sys', era: 'vista_7', category: 'hyperv_paravirt', description: 'Hyper-V Synthetic Storage VSC miniport', aliases: ['storvsc'], module: 'coreHalPnpDrivers' },
	{ name: 'hyperkbd.sys', format: 'sys', era: 'win8_10', category: 'hyperv_paravirt', description: 'Hyper-V Synthetic Keyboard driver', aliases: ['hyperkbd'], module: 'coreHalPnpDrivers' },
	{ name: 'hypervideo.sys', format: 'sys', era: 'win8_10', category: 'hyperv_paravirt', description: 'Hyper-V Synthetic Video driver', aliases: ['vmbusvideo.sys'], module: 'coreHalPnpDrivers' },
	{ name: 'vmgencounter.sys', format: 'sys', era: 'win8_10', category: 'hyperv_paravirt', description: 'Hyper-V VM Generation Counter driver', aliases: ['vmgencounter'], module: 'coreHalPnpDrivers' },
	{ name: 'vboxguest.sys', format: 'sys', era: 'cross_era', category: 'hyperv_paravirt', description: 'VirtualBox Guest Additions VMMDev driver', aliases: ['vboxguest'], module: 'coreHalPnpDrivers' },

	// System, KMDF & Security
	{ name: 'wdf01000.sys', format: 'sys', era: 'vista_7', category: 'kmdf_security_system', description: 'Kernel-Mode Driver Framework (KMDF) runtime', aliases: ['wdfldr.sys'], module: 'coreHalPnpDrivers' },
	{ name: 'ksecdd.sys', format: 'sys', era: 'cross_era', category: 'kmdf_security_system', description: 'Kernel Security Support Provider Interface driver', aliases: ['ksecdd'], module: 'coreHalPnpDrivers' },
	{ name: 'ksecpkg.sys', format: 'sys', era: 'vista_7', category: 'kmdf_security_system', description: 'Kernel Security Packages (NTLM, Kerberos, Schannel)', aliases: ['ksecpkg'], module: 'coreHalPnpDrivers' },
	{ name: 'cng.sys', format: 'sys', era: 'vista_7', category: 'kmdf_security_system', description: 'Cryptography Next Generation kernel provider (CSPRNG, SHA-256, AES)', aliases: ['cng'], module: 'coreHalPnpDrivers' },
	{ name: 'clfs.sys', format: 'sys', era: 'vista_7', category: 'kmdf_security_system', description: 'Common Log File System driver', aliases: ['clfs'], module: 'coreHalPnpDrivers' },
	{ name: 'mountmgr.sys', format: 'sys', era: 'win2000_xp', category: 'kmdf_security_system', description: 'Mount Point Manager driver', aliases: ['mountmgr'], module: 'coreHalPnpDrivers' },
	{ name: 'wmilib.sys', format: 'sys', era: 'win2000_xp', category: 'kmdf_security_system', description: 'Windows Management Instrumentation (WMI) library', aliases: ['wmilib'], module: 'coreHalPnpDrivers' },
	{ name: 'swenum.sys', format: 'sys', era: 'win2000_xp', category: 'kmdf_security_system', description: 'Plug and Play Software Device Enumerator', aliases: ['swenum'], module: 'coreHalPnpDrivers' },
	{ name: 'null.sys', format: 'sys', era: 'cross_era', category: 'kmdf_security_system', description: 'Null device driver (\\Device\\Null, NUL)', aliases: ['null'], module: 'coreHalPnpDrivers' },
	{ name: 'beep.sys', format: 'sys', era: 'cross_era', category: 'kmdf_security_system', description: 'System speaker beep driver (\\Device\\Beep)', aliases: ['beep'], module: 'coreHalPnpDrivers' },
	{ name: 'serial.sys', format: 'sys', era: 'cross_era', category: 'kmdf_security_system', description: '16550A UART Serial port driver (COM1)', aliases: ['serial'], module: 'coreHalPnpDrivers' },
	{ name: 'parport.sys', format: 'sys', era: 'cross_era', category: 'kmdf_security_system', description: 'Parallel port driver (LPT1)', aliases: ['parport'], module: 'coreHalPnpDrivers' },
	{ name: 'termdd.sys', format: 'sys', era: 'win2000_xp', category: 'kmdf_security_system', description: 'Terminal Server Device Driver', aliases: ['termdd'], module: 'coreHalPnpDrivers' },
	{ name: 'rdpdr.sys', format: 'sys', era: 'win2000_xp', category: 'kmdf_security_system', description: 'Remote Desktop Device Redirector driver', aliases: ['rdpdr'], module: 'coreHalPnpDrivers' },
	{ name: 'srv.sys', format: 'sys', era: 'nt3_4', category: 'kmdf_security_system', description: 'SMB1 / CIFS Lanman Server driver', aliases: ['srv'], module: 'coreHalPnpDrivers' },
	{ name: 'srv2.sys', format: 'sys', era: 'vista_7', category: 'kmdf_security_system', description: 'SMB2 / SMB3 Server driver', aliases: ['srvnet.sys'], module: 'coreHalPnpDrivers' },
];

// ============================================================================
// 9. Driver Registration Factory
// ============================================================================

export function createCoreHalPnpDrivers(): DriverRegistration[] {
	// Shared PCI and VMBus instances per host catalog creation so HAL <-> PCI and VMBus <-> VSC cooperate.
	const sharedPci = new PciBusSubsystem();
	const sharedVmbus = new VmbusSubsystem();
	const sharedKmdf = new KmdfRuntime();

	function makeHalRegistration(
		name: string,
		era: DriverRegistration['era'],
		description: string,
		aliases: readonly string[],
	): DriverRegistration {
		return {
			name,
			aliases,
			format: 'dll',
			era,
			category: 'hal_smp',
			description,
			driverEntry(driverObject: DriverObject, host: WindowsDriverHost): number {
				const hal = new HalSubsystem(name, MAX_LOGICAL_PROCESSORS);
				hal.attachPciBusHandler((bus, slot, offset, length, writeData) => {
					if (writeData) {
						sharedPci.writeConfigRange(bus, slot, offset, writeData);
						return writeData;
					}
					return sharedPci.readConfigRange(bus, slot, offset, length);
				});
				driverObject.exports = {
					hal,
					logicalProcessorCount: hal.logicalProcessorCount,
					KeGetCurrentIrql: (cpu?: number) => hal.KeGetCurrentIrql(cpu),
					KeRaiseIrql: (irql: IrqlLevel, cpu?: number) => hal.KeRaiseIrql(irql, cpu),
					KeLowerIrql: (irql: IrqlLevel, cpu?: number) => hal.KeLowerIrql(irql, cpu),
					KeInitializeSpinLock: () => hal.KeInitializeSpinLock(),
					KeAcquireSpinLock: (lock: KSpinLock, cpu?: number) => hal.KeAcquireSpinLock(lock, cpu),
					KeReleaseSpinLock: (lock: KSpinLock, oldIrql: IrqlLevel, cpu?: number) =>
						hal.KeReleaseSpinLock(lock, oldIrql, cpu),
					KeQueryPerformanceCounter: () => hal.KeQueryPerformanceCounter(),
					KeStallExecutionProcessor: (us: number, cpu?: number) =>
						hal.KeStallExecutionProcessor(us, cpu),
					HalRequestIpi: (mask: bigint, vector: number, mode?: 'fixed' | 'nmi' | 'init' | 'sipi') =>
						hal.HalRequestIpi(mask, vector, mode),
					HalEndOfInterrupt: (cpu: number, vector?: number) => hal.HalEndOfInterrupt(cpu, vector),
					HalGetBusData: (type: number, bus: number, slot: number, len: number) =>
						hal.HalGetBusData(type, bus, slot, len),
					HalSetBusData: (type: number, bus: number, slot: number, buf: Uint8Array) =>
						hal.HalSetBusData(type, bus, slot, buf),
				};
				host.createDeviceNode({
					instanceId: `ROOT\\ACPI_HAL\\${name.replace(/\./g, '_').toUpperCase()}`,
					hardwareIds: ['acpiapic', 'mps_mp'],
					deviceDesc: description,
					serviceName: name,
				});
				return NtStatus.STATUS_SUCCESS;
			},
		};
	}

	return [
		// ---- HAL & SMP ----
		makeHalRegistration('hal.dll', 'cross_era', 'Windows Hardware Abstraction Layer (64-CPU SMP APIC)', ['hal']),
		makeHalRegistration('halacpi.dll', 'win2000_xp', 'ACPI PC Hardware Abstraction Layer (SMP-unlocked)', ['halacpi']),
		makeHalRegistration('halmacpi.dll', 'win2000_xp', 'ACPI Multiprocessor PC HAL (64-CPU SMP)', ['halmacpi']),
		makeHalRegistration('halmps.dll', 'nt3_4', 'MPS Multiprocessor PC HAL (64-CPU SMP)', ['halmps']),

		// ---- ACPI & Bus / PnP ----
		{
			name: 'acpi.sys',
			aliases: ['acpi'],
			format: 'sys',
			era: 'cross_era',
			category: 'acpi_pnp_bus',
			description: 'ACPI bus, table, power state, thermal, and battery driver',
			driverEntry(driverObject, host) {
				const acpi = new AcpiSubsystem(MAX_LOGICAL_PROCESSORS);
				const created = host.IoCreateDevice(driverObject, 64, '\\Device\\ACPI', DeviceType.FILE_DEVICE_ACPI);
				if (!created.deviceObject) return created.status;
				host.IoCreateSymbolicLink('\\DosDevices\\ACPI', '\\Device\\ACPI');

				const acpiRoot = host.createDeviceNode({
					instanceId: 'ACPI_HAL\\PNP0C08\\0',
					hardwareIds: ['PNP0C08'],
					deviceDesc: 'Microsoft ACPI-Compliant System',
					serviceName: 'acpi',
					pdo: created.deviceObject,
				});
				for (const entry of acpi.deviceTree.slice(0, 7)) {
					host.createDeviceNode({
						instanceId: `ACPI\\${entry.hid}\\${entry.path.replace(/[^A-Za-z0-9]/g, '_')}`,
						hardwareIds: [`ACPI\\${entry.hid}`, entry.hid],
						deviceDesc: entry.description,
						parentInstanceId: acpiRoot.instanceId,
					});
				}

				driverObject.majorFunction[IrpMajorFunction.IRP_MJ_DEVICE_CONTROL] = (_dev, irp) => {
					if (irp.ioControlCode === CoreDriverIoctl.IOCTL_ACPI_GET_TABLE) {
						const sig = irp.inputBuffer ? textDec.decode(irp.inputBuffer).trim() : 'FADT';
						const table = acpi.getTable(sig);
						if (!table) return NtStatus.STATUS_OBJECT_NAME_NOT_FOUND;
						if (irp.outputBuffer) {
							const len = Math.min(table.byteLength, irp.outputBuffer.byteLength);
							irp.outputBuffer.set(table.subarray(0, len), 0);
							irp.ioStatus.information = len;
						}
						return NtStatus.STATUS_SUCCESS;
					}
					if (irp.ioControlCode === CoreDriverIoctl.IOCTL_ACPI_SET_POWER_STATE) {
						const target = (irp.inputBuffer ? textDec.decode(irp.inputBuffer).trim() : 'S0') as AcpiPowerState;
						acpi.transitionPowerState(target);
						return writeJsonToIrp(irp, { powerState: acpi.powerState });
					}
					if (irp.ioControlCode === CoreDriverIoctl.IOCTL_ACPI_GET_THERMAL) {
						return writeJsonToIrp(irp, {
							...acpi.thermal,
							celsius: acpi.getTemperatureCelsius(),
						});
					}
					if (irp.ioControlCode === CoreDriverIoctl.IOCTL_ACPI_GET_BATTERY) {
						return writeJsonToIrp(irp, acpi.battery);
					}
					return NtStatus.STATUS_INVALID_PARAMETER;
				};

				driverObject.exports = { acpi };
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'pci.sys',
			aliases: ['pci'],
			format: 'sys',
			era: 'cross_era',
			category: 'acpi_pnp_bus',
			description: 'PCI/PCIe bus enumerator, BAR allocator, and MSI/MSI-X manager',
			driverEntry(driverObject, host) {
				const created = host.IoCreateDevice(driverObject, 64, '\\Device\\PCI', DeviceType.FILE_DEVICE_BUS_EXTENDER);
				if (!created.deviceObject) return created.status;
				host.IoCreateSymbolicLink('\\DosDevices\\PCI', '\\Device\\PCI');

				const pciRoot = host.createDeviceNode({
					instanceId: 'ACPI\\PNP0A08\\0',
					hardwareIds: ['ACPI\\PNP0A08', 'PNP0A03'],
					deviceDesc: 'PCI Express Root Complex',
					serviceName: 'pci',
					pdo: created.deviceObject,
				});

				for (const dev of sharedPci.enumerateDevices()) {
					const ven = dev.vendorId.toString(16).padStart(4, '0').toUpperCase();
					const did = dev.deviceId.toString(16).padStart(4, '0').toUpperCase();
					host.createDeviceNode({
						instanceId: `PCI\\VEN_${ven}&DEV_${did}\\${dev.bus}_${dev.device}_${dev.func}`,
						hardwareIds: [`PCI\\VEN_${ven}&DEV_${did}`],
						deviceDesc: dev.description,
						serviceName: dev.serviceName,
						parentInstanceId: pciRoot.instanceId,
						resources: [
							...dev.bars.map((b) => ({
								type: (b.isIo ? 'port' : 'memory') as 'port' | 'memory',
								start: BigInt(b.baseAddress),
								length: BigInt(b.size),
							})),
							...(dev.irqLine !== 0xff
								? [{ type: 'irq' as const, start: BigInt(dev.irqLine), length: 1n }]
								: []),
						],
					});
				}

				driverObject.majorFunction[IrpMajorFunction.IRP_MJ_DEVICE_CONTROL] = (_dev, irp) => {
					if (irp.ioControlCode === CoreDriverIoctl.IOCTL_PCI_ENUMERATE) {
						const summary = sharedPci.enumerateDevices().map((d) => ({
							bus: d.bus,
							device: d.device,
							func: d.func,
							vendorId: d.vendorId,
							deviceId: d.deviceId,
							irqLine: d.irqLine,
							bars: d.bars,
						}));
						return writeJsonToIrp(irp, summary);
					}
					return NtStatus.STATUS_INVALID_PARAMETER;
				};

				driverObject.exports = { pci: sharedPci };
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'isapnp.sys',
			aliases: ['isapnp'],
			format: 'sys',
			era: 'win2000_xp',
			category: 'acpi_pnp_bus',
			description: 'ISA Plug and Play bus enumerator',
			driverEntry(driverObject, host) {
				const isaDevices = [
					{ csn: 1, pnpId: 'PNP0501', name: '16550A-compatible COM Port', port: 0x3f8, irq: 4, dma: -1 },
					{ csn: 2, pnpId: 'PNP0400', name: 'Standard LPT Printer Port', port: 0x378, irq: 7, dma: -1 },
					{ csn: 3, pnpId: 'PNP0303', name: 'IBM Enhanced PS/2 Keyboard', port: 0x60, irq: 1, dma: -1 },
					{ csn: 4, pnpId: 'PNP0F13', name: 'PS/2 Compatible Mouse', port: 0x60, irq: 12, dma: -1 },
					{ csn: 5, pnpId: 'PNP0B00', name: 'AT Real-Time Clock', port: 0x70, irq: 8, dma: -1 },
				];
				for (const d of isaDevices) {
					host.createDeviceNode({
						instanceId: `ISAPNP\\${d.pnpId}\\${d.csn}`,
						hardwareIds: [`ISAPNP\\${d.pnpId}`, d.pnpId],
						deviceDesc: d.name,
						resources: [
							{ type: 'port', start: BigInt(d.port), length: 8n },
							{ type: 'irq', start: BigInt(d.irq), length: 1n },
						],
					});
				}
				driverObject.exports = {
					enumerateCards: () => isaDevices,
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'vmm.vxd',
			aliases: ['vmm32.vxd'],
			format: 'vxd',
			era: 'win9x',
			category: 'acpi_pnp_bus',
			description: 'Windows 9x Virtual Machine Manager',
			driverEntry(driverObject) {
				let nextVmHandle = 1;
				let nextPageAddr = 0xc0000000;
				const vms = new Map<number, { handle: number; name: string; active: boolean }>();
				const pages = new Map<number, Uint8Array>();
				vms.set(nextVmHandle, { handle: nextVmHandle++, name: 'SYS_VM', active: true });

				driverObject.exports = {
					Get_Sys_VM_Handle: () => 1,
					Create_VM: (name: string) => {
						const handle = nextVmHandle++;
						vms.set(handle, { handle, name, active: true });
						return handle;
					},
					Destroy_VM: (handle: number) => handle !== 1 && vms.delete(handle),
					listVms: () => Array.from(vms.values()),
					_PageAllocate: (pageCount: number) => {
						const addr = nextPageAddr;
						nextPageAddr += pageCount * 4096;
						pages.set(addr, new Uint8Array(pageCount * 4096));
						return addr;
					},
					_PageFree: (addr: number) => pages.delete(addr),
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'vpicd.vxd',
			aliases: ['vpicd'],
			format: 'vxd',
			era: 'win9x',
			category: 'acpi_pnp_bus',
			description: 'Windows 9x Virtual Programmable Interrupt Controller',
			driverEntry(driverObject) {
				let irr = 0;
				let isr = 0;
				let imr = 0;
				driverObject.exports = {
					raiseIrq: (irq: number) => {
						const bit = 1 << (irq & 15);
						irr |= bit;
						if ((imr & bit) === 0) isr |= bit;
					},
					setMask: (mask: number) => {
						imr = mask & 0xffff;
					},
					eoi: (irq: number) => {
						const bit = 1 << (irq & 15);
						irr &= ~bit;
						isr &= ~bit;
					},
					getState: () => ({ irr, isr, imr }),
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'vtd.vxd',
			aliases: ['vtd'],
			format: 'vxd',
			era: 'win9x',
			category: 'acpi_pnp_bus',
			description: 'Windows 9x Virtual Timer Device',
			driverEntry(driverObject) {
				const bootMs = Date.now();
				let pitCounter = 0x10000;
				driverObject.exports = {
					VTD_Get_System_Time: () => Math.max(0, Date.now() - bootMs),
					VTD_Get_Real_Time: () => BigInt(Date.now()) * 1193n,
					setPitReload: (reload: number) => {
						pitCounter = reload & 0xffff;
					},
					getPitReload: () => pitCounter,
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'vdmad.vxd',
			aliases: ['vdmad'],
			format: 'vxd',
			era: 'win9x',
			category: 'acpi_pnp_bus',
			description: 'Windows 9x Virtual DMA Device',
			driverEntry(driverObject) {
				const channels = Array.from({ length: 8 }, (_, ch) => ({
					channel: ch,
					baseAddress: 0,
					count: 0,
					mode: 0,
					masked: true,
					locked: false,
				}));
				driverObject.exports = {
					setRegion: (ch: number, addr: number, count: number, mode = 0x48) => {
						const c = channels[ch & 7];
						c.baseAddress = addr >>> 0;
						c.count = count & 0xffff;
						c.mode = mode & 0xff;
						c.masked = false;
						return c;
					},
					lockChannel: (ch: number) => {
						channels[ch & 7].locked = true;
					},
					unlockChannel: (ch: number) => {
						channels[ch & 7].locked = false;
					},
					getChannel: (ch: number) => channels[ch & 7],
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'configmg.vxd',
			aliases: ['configmg'],
			format: 'vxd',
			era: 'win9x',
			category: 'acpi_pnp_bus',
			description: 'Windows 9x Configuration Manager PnP driver',
			driverEntry(driverObject, host) {
				driverObject.exports = {
					CM_Locate_DevNode: (instanceId: string) => host.getDeviceNode(instanceId) ?? null,
					CM_Get_Child: (instanceId: string) => host.getDeviceNode(instanceId)?.children[0] ?? null,
					CM_Get_Sibling: (instanceId: string) => {
						const node = host.getDeviceNode(instanceId);
						if (!node?.parent) return null;
						const idx = node.parent.children.indexOf(node);
						return idx >= 0 ? (node.parent.children[idx + 1] ?? null) : null;
					},
					CM_Get_Alloc_Log_Conf: (instanceId: string) => host.getDeviceNode(instanceId)?.resources ?? [],
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},

		// ---- Hyper-V & Paravirt ----
		{
			name: 'vmbus.sys',
			aliases: ['vmbus'],
			format: 'sys',
			era: 'vista_7',
			category: 'hyperv_paravirt',
			description: 'Hyper-V VMBus root bus, ring buffer, and GPADL driver',
			driverEntry(driverObject, host) {
				const created = host.IoCreateDevice(driverObject, 64, '\\Device\\VMBus', DeviceType.FILE_DEVICE_VMBUS);
				if (!created.deviceObject) return created.status;
				host.IoCreateSymbolicLink('\\DosDevices\\VMBus', '\\Device\\VMBus');
				driverObject.exports = { vmbus: sharedVmbus };
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'vmbkmcl.sys',
			aliases: ['vmbkmcl'],
			format: 'sys',
			era: 'win8_10',
			category: 'hyperv_paravirt',
			description: 'Hyper-V VMBus Kernel-Mode Client Library',
			driverEntry(driverObject) {
				driverObject.exports = {
					VmbChannelOpen: (channelId: number) => sharedVmbus.openChannel(channelId),
					VmbChannelClose: (channelId: number) => sharedVmbus.closeChannel(channelId),
					VmbChannelSendPacket: (channelId: number, payload: Uint8Array) =>
						sharedVmbus.getChannel(channelId)?.outboundRing.writePacket(payload) ?? false,
					VmbChannelReceivePacket: (channelId: number) =>
						sharedVmbus.getChannel(channelId)?.inboundRing.readPacket() ?? null,
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'winhv.sys',
			aliases: ['winhv'],
			format: 'sys',
			era: 'vista_7',
			category: 'hyperv_paravirt',
			description: 'Windows Hypervisor Interface driver',
			driverEntry(driverObject) {
				const hypercalls: Array<{ code: number; timestamp: number }> = [];
				driverObject.exports = {
					HvCallPostMessage: (connectionId: number, payload: Uint8Array) => {
						hypercalls.push({ code: 0x005c, timestamp: Date.now() });
						return { status: 0, connectionId, bytesPosted: payload.byteLength };
					},
					HvCallSignalEvent: (connectionId: number, flagNumber: number) => {
						hypercalls.push({ code: 0x005d, timestamp: Date.now() });
						return { status: 0, connectionId, flagNumber };
					},
					HvCallFlushVirtualAddressSpace: (addressSpace: bigint) => {
						hypercalls.push({ code: 0x0002, timestamp: Date.now() });
						return { status: 0, addressSpace };
					},
					getHypercallCount: () => hypercalls.length,
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'hvix64.sys',
			aliases: ['hvax64.sys'],
			format: 'sys',
			era: 'win8_10',
			category: 'hyperv_paravirt',
			description: 'Hyper-V Intel x64 hypervisor loader',
			driverEntry(driverObject) {
				const msrs = new Map<number, bigint>([
					[0x40000000, 0x000100040a000000n], // HV_X64_MSR_GUEST_OS_ID
					[0x40000001, 0x0000000000000001n], // HV_X64_MSR_HYPERCALL
				]);
				driverObject.exports = {
					cpuidHypervisorLeaf: () => ({
						maxLeaf: 0x40000006,
						vendor: 'Microsoft Hv',
						interfaceId: 'Hv#1',
					}),
					readMsr: (msr: number) => msrs.get(msr) ?? 0n,
					writeMsr: (msr: number, val: bigint) => {
						msrs.set(msr, val);
					},
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'storvsc.sys',
			aliases: ['storvsc'],
			format: 'sys',
			era: 'vista_7',
			category: 'hyperv_paravirt',
			description: 'Hyper-V Synthetic Storage VSC miniport',
			driverEntry(driverObject) {
				const sectorSize = 512;
				const sectorCount = 2048; // 1 MiB synthetic disk
				const disk = new Uint8Array(sectorSize * sectorCount);
				const channel = sharedVmbus.listOffers().find((c) => c.name === 'storvsc');
				if (channel) sharedVmbus.openChannel(channel.channelId);

				driverObject.exports = {
					sectorSize,
					sectorCount,
					executeScsi: (cdb: Uint8Array, writeData?: Uint8Array): Uint8Array => {
						const opcode = cdb[0];
						if (opcode === 0x12) {
							// INQUIRY
							const out = new Uint8Array(36);
							writeAscii(out, 8, 'Msft    ', 8);
							writeAscii(out, 16, 'Virtual Disk    ', 16);
							writeAscii(out, 32, '1.0 ', 4);
							return out;
						}
						if (opcode === 0x25) {
							// READ CAPACITY(10)
							const out = new Uint8Array(8);
							const view = new DataView(out.buffer);
							view.setUint32(0, sectorCount - 1, false);
							view.setUint32(4, sectorSize, false);
							return out;
						}
						if (opcode === 0x28) {
							// READ(10)
							const view = new DataView(cdb.buffer, cdb.byteOffset, cdb.byteLength);
							const lba = view.getUint32(2, false);
							const blocks = view.getUint16(7, false);
							return disk.slice(lba * sectorSize, (lba + blocks) * sectorSize);
						}
						if (opcode === 0x2a && writeData) {
							// WRITE(10)
							const view = new DataView(cdb.buffer, cdb.byteOffset, cdb.byteLength);
							const lba = view.getUint32(2, false);
							disk.set(writeData, lba * sectorSize);
							return new Uint8Array(0);
						}
						return new Uint8Array(0);
					},
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'hyperkbd.sys',
			aliases: ['hyperkbd'],
			format: 'sys',
			era: 'win8_10',
			category: 'hyperv_paravirt',
			description: 'Hyper-V Synthetic Keyboard driver',
			driverEntry(driverObject) {
				const queue: Array<{ makeCode: number; isBreak: boolean; isE0: boolean }> = [];
				let ledState = 0;
				driverObject.exports = {
					injectKey: (makeCode: number, isBreak = false, isE0 = false) => {
						queue.push({ makeCode: makeCode & 0xff, isBreak, isE0 });
					},
					popKey: () => queue.shift() ?? null,
					setLeds: (mask: number) => {
						ledState = mask & 0x07;
					},
					getLeds: () => ledState,
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'hypervideo.sys',
			aliases: ['vmbusvideo.sys'],
			format: 'sys',
			era: 'win8_10',
			category: 'hyperv_paravirt',
			description: 'Hyper-V Synthetic Video driver',
			driverEntry(driverObject) {
				let width = 1024;
				let height = 768;
				let bpp = 32;
				const dirtyRects: Array<{ x: number; y: number; w: number; h: number }> = [];
				driverObject.exports = {
					setMode: (w: number, h: number, bitsPerPixel = 32) => {
						width = w;
						height = h;
						bpp = bitsPerPixel;
					},
					getMode: () => ({ width, height, bpp }),
					markDirty: (x: number, y: number, w: number, h: number) => {
						dirtyRects.push({ x, y, w, h });
					},
					flushDirtyRects: () => dirtyRects.splice(0, dirtyRects.length),
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'vmgencounter.sys',
			aliases: ['vmgencounter'],
			format: 'sys',
			era: 'win8_10',
			category: 'hyperv_paravirt',
			description: 'Hyper-V VM Generation Counter driver',
			driverEntry(driverObject, host) {
				let genId = cngGenRandom(16);
				let generationCount = 1;
				const created = host.IoCreateDevice(
					driverObject,
					32,
					'\\Device\\VmGenCounter',
					DeviceType.FILE_DEVICE_VMBUS,
				);
				if (!created.deviceObject) return created.status;

				driverObject.majorFunction[IrpMajorFunction.IRP_MJ_DEVICE_CONTROL] = (_dev, irp) => {
					if (irp.ioControlCode === CoreDriverIoctl.IOCTL_VMGENCOUNTER_READ && irp.outputBuffer) {
						const len = Math.min(16, irp.outputBuffer.byteLength);
						irp.outputBuffer.set(genId.subarray(0, len), 0);
						irp.ioStatus.information = len;
						return NtStatus.STATUS_SUCCESS;
					}
					return NtStatus.STATUS_INVALID_PARAMETER;
				};

				driverObject.exports = {
					readGenerationId: () => new Uint8Array(genId),
					notifyRestore: () => {
						genId = cngGenRandom(16);
						generationCount += 1;
						return new Uint8Array(genId);
					},
					getGenerationCount: () => generationCount,
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'vboxguest.sys',
			aliases: ['vboxguest'],
			format: 'sys',
			era: 'cross_era',
			category: 'hyperv_paravirt',
			description: 'VirtualBox Guest Additions VMMDev driver',
			driverEntry(driverObject, host) {
				const created = host.IoCreateDevice(
					driverObject,
					64,
					'\\Device\\VBoxGuest',
					DeviceType.FILE_DEVICE_UNKNOWN,
				);
				if (!created.deviceObject) return created.status;
				host.IoCreateSymbolicLink('\\DosDevices\\VBoxGuest', '\\Device\\VBoxGuest');

				const guestInfo = {
					additionsVersion: '7.0.18',
					mouseIntegration: true,
					sharedClipboard: 'bidirectional',
				};

				driverObject.majorFunction[IrpMajorFunction.IRP_MJ_DEVICE_CONTROL] = (_dev, irp) => {
					if (irp.ioControlCode === CoreDriverIoctl.IOCTL_VBOXGUEST_GET_HOST_TIME) {
						return writeJsonToIrp(irp, { hostTimeMs: Date.now(), ...guestInfo });
					}
					return NtStatus.STATUS_INVALID_PARAMETER;
				};

				driverObject.exports = {
					getHostTimeMs: () => Date.now(),
					getGuestInfo: () => ({ ...guestInfo }),
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},

		// ---- System, KMDF & Security ----
		{
			name: 'wdf01000.sys',
			aliases: ['wdfldr.sys'],
			format: 'sys',
			era: 'vista_7',
			category: 'kmdf_security_system',
			description: 'Kernel-Mode Driver Framework (KMDF) runtime',
			driverEntry(driverObject) {
				driverObject.exports = {
					kmdf: sharedKmdf,
					version: sharedKmdf.version,
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'cng.sys',
			aliases: ['cng'],
			format: 'sys',
			era: 'vista_7',
			category: 'kmdf_security_system',
			description: 'Cryptography Next Generation kernel provider (CSPRNG, SHA-256, AES)',
			driverEntry(driverObject, host) {
				const created = host.IoCreateDevice(driverObject, 32, '\\Device\\CNG', DeviceType.FILE_DEVICE_KSEC);
				if (!created.deviceObject) return created.status;
				driverObject.exports = {
					BCryptGenRandom: cngGenRandom,
					sha256: cngSha256,
					aes128EncryptBlock: cngAes128EncryptBlock,
					aes128DecryptBlock: cngAes128DecryptBlock,
					aes128CbcEncrypt: cngAes128CbcEncrypt,
					aes128CbcDecrypt: cngAes128CbcDecrypt,
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'ksecdd.sys',
			aliases: ['ksecdd'],
			format: 'sys',
			era: 'cross_era',
			category: 'kmdf_security_system',
			description: 'Kernel Security Support Provider Interface driver',
			driverEntry(driverObject, host) {
				const created = host.IoCreateDevice(driverObject, 32, '\\Device\\KsecDD', DeviceType.FILE_DEVICE_KSEC);
				if (!created.deviceObject) return created.status;
				const sidTable = new Map<string, string>([
					['S-1-5-18', 'NT AUTHORITY\\SYSTEM'],
					['S-1-5-19', 'NT AUTHORITY\\LOCAL SERVICE'],
					['S-1-5-20', 'NT AUTHORITY\\NETWORK SERVICE'],
					['S-1-5-32-544', 'BUILTIN\\Administrators'],
				]);
				driverObject.exports = {
					SecLookupAccountSid: (sid: string) => sidTable.get(sid) ?? null,
					generateSessionKey: () => cngGenRandom(16),
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'ksecpkg.sys',
			aliases: ['ksecpkg'],
			format: 'sys',
			era: 'vista_7',
			category: 'kmdf_security_system',
			description: 'Kernel Security Packages (NTLM, Kerberos, Schannel)',
			driverEntry(driverObject) {
				const packages = ['NTLM', 'Kerberos', 'Negotiate', 'Schannel'];
				driverObject.exports = {
					listPackages: () => [...packages],
					createNtlmChallenge: () => cngGenRandom(8),
					computeNtlmResponse: (challenge: Uint8Array, passwordHash: Uint8Array) => {
						const combined = new Uint8Array(challenge.byteLength + passwordHash.byteLength);
						combined.set(challenge, 0);
						combined.set(passwordHash, challenge.byteLength);
						return cngSha256(combined).slice(0, 24);
					},
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'clfs.sys',
			aliases: ['clfs'],
			format: 'sys',
			era: 'vista_7',
			category: 'kmdf_security_system',
			description: 'Common Log File System driver',
			driverEntry(driverObject) {
				let nextLsn = 1n;
				let flushedLsn = 0n;
				const records = new Map<bigint, Uint8Array>();
				driverObject.exports = {
					appendRecord: (data: Uint8Array) => {
						const lsn = nextLsn++;
						records.set(lsn, new Uint8Array(data));
						return lsn;
					},
					readRecord: (lsn: bigint) => records.get(lsn) ?? null,
					flushToLsn: (lsn: bigint) => {
						if (lsn > flushedLsn) flushedLsn = lsn;
						return flushedLsn;
					},
					getFlushedLsn: () => flushedLsn,
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'mountmgr.sys',
			aliases: ['mountmgr'],
			format: 'sys',
			era: 'win2000_xp',
			category: 'kmdf_security_system',
			description: 'Mount Point Manager driver',
			driverEntry(driverObject, host) {
				const created = host.IoCreateDevice(
					driverObject,
					64,
					'\\Device\\MountPointManager',
					DeviceType.FILE_DEVICE_DISK,
				);
				if (!created.deviceObject) return created.status;
				host.IoCreateSymbolicLink('\\DosDevices\\MountPointManager', '\\Device\\MountPointManager');

				const mounts = new Map<string, string>([
					['\\DosDevices\\C:', '\\Device\\HarddiskVolume1'],
					['\\??\\Volume{00000000-0000-0000-0000-000000000001}', '\\Device\\HarddiskVolume1'],
				]);

				driverObject.majorFunction[IrpMajorFunction.IRP_MJ_DEVICE_CONTROL] = (_dev, irp) => {
					if (irp.ioControlCode === CoreDriverIoctl.IOCTL_MOUNTMGR_QUERY_POINTS) {
						return writeJsonToIrp(
							irp,
							Array.from(mounts.entries()).map(([symbolicLink, deviceName]) => ({
								symbolicLink,
								deviceName,
							})),
						);
					}
					if (irp.ioControlCode === CoreDriverIoctl.IOCTL_MOUNTMGR_CREATE_POINT && irp.inputBuffer) {
						const req = JSON.parse(textDec.decode(irp.inputBuffer)) as {
							symbolicLink: string;
							deviceName: string;
						};
						mounts.set(req.symbolicLink, req.deviceName);
						host.IoCreateSymbolicLink(req.symbolicLink, req.deviceName);
						return NtStatus.STATUS_SUCCESS;
					}
					return NtStatus.STATUS_INVALID_PARAMETER;
				};

				driverObject.exports = {
					createMountPoint: (symbolicLink: string, deviceName: string) => {
						mounts.set(symbolicLink, deviceName);
						host.IoCreateSymbolicLink(symbolicLink, deviceName);
					},
					deleteMountPoint: (symbolicLink: string) => mounts.delete(symbolicLink),
					queryMountPoints: () => Array.from(mounts.entries()),
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'wmilib.sys',
			aliases: ['wmilib'],
			format: 'sys',
			era: 'win2000_xp',
			category: 'kmdf_security_system',
			description: 'Windows Management Instrumentation (WMI) library',
			driverEntry(driverObject) {
				const blocks = new Map<string, Record<string, unknown>>();
				driverObject.exports = {
					registerGuid: (guid: string, initialData: Record<string, unknown>) => {
						blocks.set(guid.toLowerCase(), { ...initialData });
					},
					queryDataBlock: (guid: string) => blocks.get(guid.toLowerCase()) ?? null,
					setDataBlock: (guid: string, data: Record<string, unknown>) => {
						blocks.set(guid.toLowerCase(), { ...data });
					},
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'swenum.sys',
			aliases: ['swenum'],
			format: 'sys',
			era: 'win2000_xp',
			category: 'kmdf_security_system',
			description: 'Plug and Play Software Device Enumerator',
			driverEntry(driverObject, host) {
				const swDevices = new Map<string, { guid: string; name: string }>();
				driverObject.exports = {
					registerSoftwareDevice: (guid: string, name: string) => {
						swDevices.set(guid.toLowerCase(), { guid, name });
						host.createDeviceNode({
							instanceId: `SW\\{${guid}}\\${name}`,
							hardwareIds: [`SW\\{${guid}}`],
							deviceDesc: name,
							serviceName: 'swenum',
						});
					},
					listSoftwareDevices: () => Array.from(swDevices.values()),
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'null.sys',
			aliases: ['null'],
			format: 'sys',
			era: 'cross_era',
			category: 'kmdf_security_system',
			description: 'Null device driver (\\Device\\Null, NUL)',
			driverEntry(driverObject, host) {
				const created = host.IoCreateDevice(driverObject, 0, '\\Device\\Null', DeviceType.FILE_DEVICE_NULL);
				if (!created.deviceObject) return created.status;
				host.IoCreateSymbolicLink('\\DosDevices\\NUL', '\\Device\\Null');

				driverObject.majorFunction[IrpMajorFunction.IRP_MJ_WRITE] = (_dev, irp) => {
					irp.ioStatus.information = irp.inputBuffer?.byteLength ?? 0;
					return NtStatus.STATUS_SUCCESS;
				};
				driverObject.majorFunction[IrpMajorFunction.IRP_MJ_READ] = (_dev, irp) => {
					irp.ioStatus.information = 0;
					return NtStatus.STATUS_END_OF_FILE;
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'beep.sys',
			aliases: ['beep'],
			format: 'sys',
			era: 'cross_era',
			category: 'kmdf_security_system',
			description: 'System speaker beep driver (\\Device\\Beep)',
			driverEntry(driverObject, host) {
				const created = host.IoCreateDevice(driverObject, 0, '\\Device\\Beep', DeviceType.FILE_DEVICE_BEEP);
				if (!created.deviceObject) return created.status;
				host.IoCreateSymbolicLink('\\DosDevices\\Beep', '\\Device\\Beep');

				const history: Array<{ frequencyHz: number; durationMs: number }> = [];
				driverObject.majorFunction[IrpMajorFunction.IRP_MJ_DEVICE_CONTROL] = (_dev, irp) => {
					if (irp.ioControlCode === CoreDriverIoctl.IOCTL_BEEP_SET && irp.inputBuffer && irp.inputBuffer.byteLength >= 8) {
						const view = new DataView(
							irp.inputBuffer.buffer,
							irp.inputBuffer.byteOffset,
							irp.inputBuffer.byteLength,
						);
						const frequencyHz = view.getUint32(0, true);
						const durationMs = view.getUint32(4, true);
						history.push({ frequencyHz, durationMs });
						irp.ioStatus.information = 0;
						return NtStatus.STATUS_SUCCESS;
					}
					return NtStatus.STATUS_INVALID_PARAMETER;
				};
				driverObject.exports = { getBeepHistory: () => [...history] };
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'serial.sys',
			aliases: ['serial'],
			format: 'sys',
			era: 'cross_era',
			category: 'kmdf_security_system',
			description: '16550A UART Serial port driver (COM1)',
			driverEntry(driverObject, host) {
				const created = host.IoCreateDevice(
					driverObject,
					64,
					'\\Device\\Serial0',
					DeviceType.FILE_DEVICE_SERIAL_PORT,
				);
				if (!created.deviceObject) return created.status;
				host.IoCreateSymbolicLink('\\DosDevices\\COM1', '\\Device\\Serial0');

				let baudRate = 115200;
				let loopback = false;
				const txBuffer: number[] = [];
				const rxBuffer: number[] = [];

				driverObject.majorFunction[IrpMajorFunction.IRP_MJ_WRITE] = (_dev, irp) => {
					const data = irp.inputBuffer ?? new Uint8Array(0);
					for (let i = 0; i < data.byteLength; i++) {
						txBuffer.push(data[i]);
						if (loopback) rxBuffer.push(data[i]);
					}
					irp.ioStatus.information = data.byteLength;
					return NtStatus.STATUS_SUCCESS;
				};
				driverObject.majorFunction[IrpMajorFunction.IRP_MJ_READ] = (_dev, irp) => {
					if (!irp.outputBuffer) return NtStatus.STATUS_INVALID_PARAMETER;
					const count = Math.min(irp.outputBuffer.byteLength, rxBuffer.length);
					for (let i = 0; i < count; i++) {
						irp.outputBuffer[i] = rxBuffer.shift()!;
					}
					irp.ioStatus.information = count;
					return NtStatus.STATUS_SUCCESS;
				};
				driverObject.majorFunction[IrpMajorFunction.IRP_MJ_DEVICE_CONTROL] = (_dev, irp) => {
					if (irp.ioControlCode === CoreDriverIoctl.IOCTL_SERIAL_SET_BAUD_RATE && irp.inputBuffer && irp.inputBuffer.byteLength >= 4) {
						baudRate = new DataView(
							irp.inputBuffer.buffer,
							irp.inputBuffer.byteOffset,
							irp.inputBuffer.byteLength,
						).getUint32(0, true);
						return NtStatus.STATUS_SUCCESS;
					}
					if (irp.ioControlCode === CoreDriverIoctl.IOCTL_SERIAL_GET_BAUD_RATE && irp.outputBuffer && irp.outputBuffer.byteLength >= 4) {
						new DataView(
							irp.outputBuffer.buffer,
							irp.outputBuffer.byteOffset,
							irp.outputBuffer.byteLength,
						).setUint32(0, baudRate, true);
						irp.ioStatus.information = 4;
						return NtStatus.STATUS_SUCCESS;
					}
					if (irp.ioControlCode === CoreDriverIoctl.IOCTL_SERIAL_SET_LOOPBACK && irp.inputBuffer && irp.inputBuffer.byteLength >= 1) {
						loopback = irp.inputBuffer[0] !== 0;
						return NtStatus.STATUS_SUCCESS;
					}
					return NtStatus.STATUS_INVALID_PARAMETER;
				};

				driverObject.exports = {
					getBaudRate: () => baudRate,
					setLoopback: (enabled: boolean) => {
						loopback = enabled;
					},
					injectRxBytes: (bytes: Uint8Array) => {
						for (let i = 0; i < bytes.byteLength; i++) rxBuffer.push(bytes[i]);
					},
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'parport.sys',
			aliases: ['parport'],
			format: 'sys',
			era: 'cross_era',
			category: 'kmdf_security_system',
			description: 'Parallel port driver (LPT1)',
			driverEntry(driverObject, host) {
				const created = host.IoCreateDevice(
					driverObject,
					32,
					'\\Device\\ParallelPort0',
					DeviceType.FILE_DEVICE_PARALLEL_PORT,
				);
				if (!created.deviceObject) return created.status;
				host.IoCreateSymbolicLink('\\DosDevices\\LPT1', '\\Device\\ParallelPort0');

				const spool: number[] = [];
				driverObject.majorFunction[IrpMajorFunction.IRP_MJ_WRITE] = (_dev, irp) => {
					const data = irp.inputBuffer ?? new Uint8Array(0);
					for (let i = 0; i < data.byteLength; i++) spool.push(data[i]);
					irp.ioStatus.information = data.byteLength;
					return NtStatus.STATUS_SUCCESS;
				};
				driverObject.exports = {
					readSpool: () => new Uint8Array(spool),
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'termdd.sys',
			aliases: ['termdd'],
			format: 'sys',
			era: 'win2000_xp',
			category: 'kmdf_security_system',
			description: 'Terminal Server Device Driver',
			driverEntry(driverObject, host) {
				const created = host.IoCreateDevice(driverObject, 32, '\\Device\\Termdd', DeviceType.FILE_DEVICE_TERMSRV);
				if (!created.deviceObject) return created.status;
				const channels = new Map<string, Uint8Array[]>();
				driverObject.exports = {
					openVirtualChannel: (name: string) => {
						if (!channels.has(name)) channels.set(name, []);
						return true;
					},
					sendChannelData: (name: string, data: Uint8Array) => {
						const q = channels.get(name);
						if (!q) return false;
						q.push(new Uint8Array(data));
						return true;
					},
					recvChannelData: (name: string) => channels.get(name)?.shift() ?? null,
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'rdpdr.sys',
			aliases: ['rdpdr'],
			format: 'sys',
			era: 'win2000_xp',
			category: 'kmdf_security_system',
			description: 'Remote Desktop Device Redirector driver',
			driverEntry(driverObject, host) {
				const created = host.IoCreateDevice(driverObject, 32, '\\Device\\RdpDr', DeviceType.FILE_DEVICE_TERMSRV);
				if (!created.deviceObject) return created.status;
				const redirected = new Map<string, { type: 'drive' | 'printer' | 'serial'; path: string }>();
				driverObject.exports = {
					registerRedirectedDevice: (name: string, type: 'drive' | 'printer' | 'serial', path: string) => {
						redirected.set(name, { type, path });
					},
					listRedirectedDevices: () => Array.from(redirected.entries()),
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'srv.sys',
			aliases: ['srv'],
			format: 'sys',
			era: 'nt3_4',
			category: 'kmdf_security_system',
			description: 'SMB1 / CIFS Lanman Server driver',
			driverEntry(driverObject, host) {
				const created = host.IoCreateDevice(
					driverObject,
					32,
					'\\Device\\LanmanServer',
					DeviceType.FILE_DEVICE_NETWORK_FILE_SYSTEM,
				);
				if (!created.deviceObject) return created.status;
				const shares = new Map<string, string>([
					['IPC$', '\\\\?\\IPC'],
					['C$', 'C:\\'],
				]);
				driverObject.exports = {
					dialect: 'NT LM 0.12',
					addShare: (name: string, path: string) => shares.set(name.toUpperCase(), path),
					listShares: () => Array.from(shares.entries()),
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
		{
			name: 'srv2.sys',
			aliases: ['srvnet.sys'],
			format: 'sys',
			era: 'vista_7',
			category: 'kmdf_security_system',
			description: 'SMB2 / SMB3 Server driver',
			driverEntry(driverObject, host) {
				const created = host.IoCreateDevice(
					driverObject,
					32,
					'\\Device\\Srv2',
					DeviceType.FILE_DEVICE_NETWORK_FILE_SYSTEM,
				);
				if (!created.deviceObject) return created.status;
				const supportedDialects = [0x0202, 0x0210, 0x0300, 0x0302, 0x0311];
				const shares = new Map<string, string>([
					['IPC$', '\\\\?\\IPC'],
					['ADMIN$', 'C:\\Windows'],
				]);
				driverObject.exports = {
					negotiateDialect: (clientDialects: readonly number[]) => {
						const matches = clientDialects.filter((d) => supportedDialects.includes(d));
						return matches.length > 0 ? Math.max(...matches) : null;
					},
					signPacket: (sessionKey: Uint8Array, packet: Uint8Array) => {
						const combined = new Uint8Array(sessionKey.byteLength + packet.byteLength);
						combined.set(sessionKey, 0);
						combined.set(packet, sessionKey.byteLength);
						return cngSha256(combined).slice(0, 16);
					},
					addShare: (name: string, path: string) => shares.set(name.toUpperCase(), path),
					listShares: () => Array.from(shares.entries()),
				};
				return NtStatus.STATUS_SUCCESS;
			},
		},
	];
}

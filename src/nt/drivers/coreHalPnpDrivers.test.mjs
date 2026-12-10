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

const { NtStatus } = await import('../types.ts');
const {
	DeviceType,
	IrpMajorFunction,
	PoolType,
	WindowsDriverHost,
	getFullWindowsDriverInventory,
} = await import('./driverHost.ts');
const {
	BusDataType,
	CORE_HAL_PNP_DRIVER_MANIFEST,
	CoreDriverIoctl,
	Irql,
	MAX_LOGICAL_PROCESSORS,
	VmbusRingBuffer,
	acpiChecksum,
	cngAes128CbcDecrypt,
	cngAes128CbcEncrypt,
	cngAes128DecryptBlock,
	cngAes128EncryptBlock,
	cngGenRandom,
	cngSha256,
} = await import('./coreHalPnpDrivers.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

function toHex(bytes) {
	return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex) {
	const out = new Uint8Array(hex.length / 2);
	for (let i = 0; i < out.length; i++) {
		out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	}
	return out;
}

test('WindowsDriverHost: NT I/O Manager, device stack, IRPs, completion routines, and pool allocator', () => {
	const host = new WindowsDriverHost({ registerOptionalSiblingLoaders: false });
	let completionCalled = false;

	host.registerDriver({
		name: 'sampletest.sys',
		format: 'sys',
		era: 'win11',
		category: 'kmdf_security_system',
		description: 'Test WDM driver',
		driverEntry(drv, h) {
			const res = h.IoCreateDevice(drv, 32, '\\Device\\SampleTest', DeviceType.FILE_DEVICE_UNKNOWN);
			assert.equal(res.status, NtStatus.STATUS_SUCCESS);
			h.IoCreateSymbolicLink('\\DosDevices\\SampleTest', '\\Device\\SampleTest');
			drv.majorFunction[IrpMajorFunction.IRP_MJ_DEVICE_CONTROL] = (_dev, irp) => {
				if (irp.outputBuffer) {
					const msg = enc.encode('OK');
					irp.outputBuffer.set(msg, 0);
					irp.ioStatus.information = msg.byteLength;
				}
				return NtStatus.STATUS_SUCCESS;
			};
			return NtStatus.STATUS_SUCCESS;
		},
	});

	const loaded = host.loadDriver('C:\\Windows\\System32\\drivers\\SAMPLETEST.SYS');
	assert.equal(loaded.name, 'sampletest.sys');

	// Resolve via both \DosDevices\ and \??\ case-insensitively.
	const ptr1 = host.IoGetDeviceObjectPointer('\\??\\sampletest');
	assert.equal(ptr1.status, NtStatus.STATUS_SUCCESS);
	assert.ok(ptr1.deviceObject);

	const irp = host.IoAllocateIrp(ptr1.deviceObject.stackSize);
	irp.majorFunction = IrpMajorFunction.IRP_MJ_DEVICE_CONTROL;
	irp.outputBuffer = new Uint8Array(16);
	irp.stack[irp.currentLocation].completionRoutine = () => {
		completionCalled = true;
		return NtStatus.STATUS_SUCCESS;
	};
	const status = host.IoCallDriver(ptr1.deviceObject, irp);
	assert.equal(status, NtStatus.STATUS_SUCCESS);
	assert.equal(completionCalled, true);
	assert.equal(dec.decode(irp.outputBuffer.slice(0, irp.ioStatus.information)), 'OK');

	// Pool allocation, tag accounting, and tag mismatch detection.
	const alloc = host.ExAllocatePoolWithTag(PoolType.NonPagedPool, 128, 'VIBE');
	assert.equal(alloc.buffer.byteLength, 128);
	assert.equal(host.getPoolStats().byTag['VIBE'].bytes, 128);
	assert.throws(() => host.ExFreePoolWithTag(alloc, 'BAD!'));
	host.ExFreePoolWithTag(alloc, 'VIBE');
	assert.equal(host.getPoolStats().activeAllocations, 0);
	assert.throws(() => host.ExFreePoolWithTag(alloc, 'VIBE'));

	assert.equal(host.unloadDriver('sampletest.sys'), NtStatus.STATUS_SUCCESS);
	assert.equal(host.IoGetDeviceObjectPointer('\\Device\\SampleTest').status, NtStatus.STATUS_OBJECT_NAME_NOT_FOUND);
});

test('WindowsDriverHost: lazy sibling catalog loader and full driver inventory', async () => {
	const host = new WindowsDriverHost({ registerOptionalSiblingLoaders: false });
	host.registerLazyModuleLoader('mockDisplay', async () => [
		{
			name: 'display.drv',
			format: 'drv',
			era: 'win1x_3x',
			category: 'display_gpu',
			description: 'Mock Windows 3.1 display driver',
			driverEntry: () => NtStatus.STATUS_SUCCESS,
		},
	]);

	const drv = await host.loadDriverAsync('DISPLAY.DRV');
	assert.equal(drv.name, 'display.drv');
	assert.equal(drv.format, 'drv');

	const inv = getFullWindowsDriverInventory(host);
	assert.ok(inv.totalCount >= 70);
	assert.ok(inv.byEra.win1x_3x.length >= 4);
	assert.ok(inv.byEra.win9x.length >= 8);
	assert.ok(inv.byCategory.hal_smp.length >= 4);
	assert.ok(inv.byCategory.hyperv_paravirt.length >= 9);
});

test('HAL & SMP (hal.dll, halacpi.dll, halmacpi.dll, halmps.dll): 64 CPUs, IRQL, spinlocks, APIC IPI/EOI, bus data', () => {
	const host = new WindowsDriverHost({ registerOptionalSiblingLoaders: false });
	for (const halName of ['hal.dll', 'halacpi.dll', 'halmacpi.dll', 'halmps.dll']) {
		const drv = host.loadDriver(halName);
		assert.equal(drv.exports.logicalProcessorCount, MAX_LOGICAL_PROCESSORS);
	}

	const hal = host.getLoadedDriver('halmacpi.dll').exports.hal;
	assert.equal(hal.logicalProcessorCount, 64);
	// Full 64-bit active processor mask (bypasses any 2-CPU cap).
	assert.equal(hal.getActiveProcessorMask(), 0xffffffffffffffffn);

	// IRQL transitions
	assert.equal(hal.KeGetCurrentIrql(63), Irql.PASSIVE_LEVEL);
	const prev = hal.KeRaiseIrql(Irql.HIGH_LEVEL, 63);
	assert.equal(prev, Irql.PASSIVE_LEVEL);
	assert.equal(hal.KeGetCurrentIrql(63), Irql.HIGH_LEVEL);
	assert.throws(() => hal.KeRaiseIrql(Irql.DISPATCH_LEVEL, 63));
	hal.KeLowerIrql(Irql.PASSIVE_LEVEL, 63);

	// Spinlock acquire raises to DISPATCH_LEVEL, release restores.
	const lock = hal.KeInitializeSpinLock();
	const oldIrql = hal.KeAcquireSpinLock(lock, 12);
	assert.equal(hal.KeGetCurrentIrql(12), Irql.DISPATCH_LEVEL);
	assert.equal(hal.KeTryToAcquireSpinLockAtDpcLevel(lock, 13), false);
	hal.KeReleaseSpinLock(lock, oldIrql, 12);
	assert.equal(hal.KeGetCurrentIrql(12), Irql.PASSIVE_LEVEL);

	// Performance counter and stall
	const t1 = hal.KeQueryPerformanceCounter();
	hal.KeStallExecutionProcessor(500, 0);
	const t2 = hal.KeQueryPerformanceCounter();
	assert.ok(t2.counter >= t1.counter + 5000n);

	// Broadcast IPI to all 64 CPUs and EOI
	const delivered = hal.HalRequestIpi(0xffffffffffffffffn, 0xe1, 'fixed');
	assert.equal(delivered, 64);
	assert.equal(hal.processors[63].pendingIpis.length, 1);
	assert.equal(hal.HalEndOfInterrupt(63, 0xe1), 1);
	assert.equal(hal.processors[63].inServiceVectors.size, 0);

	// HalGetBusData reads live PCI config space (device 0:0.0 Intel Q35 0x8086:0x29c0).
	const pciHdr = hal.HalGetBusData(BusDataType.PCIConfiguration, 0, 0, 4);
	const view = new DataView(pciHdr.buffer);
	assert.equal(view.getUint16(0, true), 0x8086);
	assert.equal(view.getUint16(2, true), 0x29c0);
});

test('ACPI (acpi.sys), PCI (pci.sys), ISAPnP, and Windows 9x VxDs', () => {
	const host = new WindowsDriverHost({ registerOptionalSiblingLoaders: false });
	const acpiDrv = host.loadDriver('acpi.sys');
	const acpi = acpiDrv.exports.acpi;

	// Verify ACPI checksums for RSDP, FADT, MADT, HPET, DSDT.
	assert.equal(acpiChecksum(acpi.rsdp, 20), 0);
	assert.equal(acpiChecksum(acpi.rsdp, 36), 0);
	assert.equal(acpiChecksum(acpi.fadt), 0);
	assert.equal(acpiChecksum(acpi.madt), 0);
	assert.equal(acpiChecksum(acpi.hpet), 0);
	assert.equal(acpiChecksum(acpi.dsdt), 0);

	// Power state transitions & IOCTLs
	const s3Res = host.sendIoctl('\\Device\\ACPI', CoreDriverIoctl.IOCTL_ACPI_SET_POWER_STATE, enc.encode('S3'));
	assert.equal(s3Res.status, NtStatus.STATUS_SUCCESS);
	assert.equal(JSON.parse(dec.decode(s3Res.output)).powerState, 'S3');
	acpi.transitionPowerState('S0');

	const thermalRes = host.sendIoctl('\\Device\\ACPI', CoreDriverIoctl.IOCTL_ACPI_GET_THERMAL);
	assert.ok(JSON.parse(dec.decode(thermalRes.output)).celsius > 20);

	const batRes = host.sendIoctl('\\Device\\ACPI', CoreDriverIoctl.IOCTL_ACPI_GET_BATTERY);
	assert.equal(JSON.parse(dec.decode(batRes.output)).capacityPercent, 100);

	// PCI enumeration, BAR sizing probe, MSI/MSI-X
	const pciDrv = host.loadDriver('pci.sys');
	const pci = pciDrv.exports.pci;
	assert.ok(pci.enumerateDevices().length >= 8);
	// Probe BAR0 of device 0:2.0 (VGA 16 MiB BAR)
	const origBar0 = pci.readConfig32(0, 2, 0, 0x10);
	pci.writeConfig32(0, 2, 0, 0x10, 0xffffffff);
	const sizeMask = pci.readConfig32(0, 2, 0, 0x10);
	assert.equal(sizeMask >>> 0, 0xff000000);
	pci.writeConfig32(0, 2, 0, 0x10, origBar0);

	assert.equal(pci.enableMsi(0, 6, 0, 0x55), true);
	assert.equal(pci.getDevice(0, 6, 0).msiVector, 0x55);
	assert.equal(pci.enableMsix(0, 6, 0, [0x60, 0x61, 0x62]), true);
	assert.equal(pci.getDevice(0, 6, 0).msixVectors[2], 0x62);

	// ISAPnP & Win9x VxDs
	const isaDrv = host.loadDriver('isapnp.sys');
	assert.ok(isaDrv.exports.enumerateCards().length >= 5);

	const vmm = host.loadDriver('vmm.vxd').exports;
	const vm2 = vmm.Create_VM('DOS_BOX');
	assert.ok(vm2 > 1);
	const pageAddr = vmm._PageAllocate(4);
	assert.equal(vmm._PageFree(pageAddr), true);

	const vpic = host.loadDriver('vpicd.vxd').exports;
	vpic.raiseIrq(3);
	assert.equal((vpic.getState().isr & (1 << 3)) !== 0, true);
	vpic.eoi(3);
	assert.equal(vpic.getState().isr, 0);

	const vtd = host.loadDriver('vtd.vxd').exports;
	assert.ok(vtd.VTD_Get_Real_Time() > 0n);

	const vdmad = host.loadDriver('vdmad.vxd').exports;
	const ch2 = vdmad.setRegion(2, 0x00100000, 512);
	assert.equal(ch2.count, 512);

	const cm = host.loadDriver('configmg.vxd').exports;
	assert.ok(cm.CM_Locate_DevNode('HTREE\\ROOT\\0'));
});

test('Hyper-V & Paravirt drivers: VMBus ring wrap-around, GPADL, StorVSC SCSI, VMGenCounter, VBoxGuest', () => {
	const host = new WindowsDriverHost({ registerOptionalSiblingLoaders: false });
	const vmbus = host.loadDriver('vmbus.sys').exports.vmbus;

	// Ring buffer wrap-around test
	const ring = new VmbusRingBuffer(256);
	for (let i = 0; i < 20; i++) {
		const msg = enc.encode(`packet-${i}-payload-data`);
		assert.equal(ring.writePacket(msg), true);
		const readBack = ring.readPacket();
		assert.equal(dec.decode(readBack), `packet-${i}-payload-data`);
	}

	// Channel offer + GPADL
	const offers = vmbus.listOffers();
	assert.ok(offers.length >= 4);
	const gpadl = vmbus.establishGpadl(offers[0].channelId, [0x100n, 0x101n, 0x102n]);
	assert.equal(gpadl.totalBytes, 12288);
	assert.equal(vmbus.teardownGpadl(offers[0].channelId, gpadl.handle), true);

	// VMBKMCL, WinHv, Hvix64
	const vmbkmcl = host.loadDriver('vmbkmcl.sys').exports;
	assert.equal(vmbkmcl.VmbChannelOpen(offers[1].channelId), true);
	assert.equal(vmbkmcl.VmbChannelSendPacket(offers[1].channelId, enc.encode('hello')), true);

	const winhv = host.loadDriver('winhv.sys').exports;
	assert.equal(winhv.HvCallPostMessage(1, enc.encode('ping')).status, 0);
	assert.equal(winhv.getHypercallCount(), 1);

	const hvix64 = host.loadDriver('hvix64.sys').exports;
	assert.equal(hvix64.cpuidHypervisorLeaf().vendor, 'Microsoft Hv');

	// StorVSC SCSI INQUIRY + WRITE(10) + READ(10)
	const storvsc = host.loadDriver('storvsc.sys').exports;
	const inq = storvsc.executeScsi(new Uint8Array([0x12, 0, 0, 0, 36, 0]));
	assert.ok(dec.decode(inq).includes('Msft'));

	const writeCdb = new Uint8Array(10);
	writeCdb[0] = 0x2a;
	new DataView(writeCdb.buffer).setUint32(2, 4, false);
	new DataView(writeCdb.buffer).setUint16(7, 1, false);
	const sector = new Uint8Array(512);
	sector.set(enc.encode('VIBEOS_STORVSC_SECTOR_4'), 0);
	storvsc.executeScsi(writeCdb, sector);

	const readCdb = new Uint8Array(10);
	readCdb[0] = 0x28;
	new DataView(readCdb.buffer).setUint32(2, 4, false);
	new DataView(readCdb.buffer).setUint16(7, 1, false);
	const readSector = storvsc.executeScsi(readCdb);
	assert.equal(dec.decode(readSector.slice(0, 23)), 'VIBEOS_STORVSC_SECTOR_4');

	// HyperKbd, HyperVideo, VmGenCounter, VBoxGuest
	const hkbd = host.loadDriver('hyperkbd.sys').exports;
	hkbd.injectKey(0x1e, false, false);
	assert.equal(hkbd.popKey().makeCode, 0x1e);

	const hvid = host.loadDriver('hypervideo.sys').exports;
	hvid.setMode(1920, 1080, 32);
	assert.equal(hvid.getMode().width, 1920);

	const vmgc = host.loadDriver('vmgencounter.sys').exports;
	const g1 = toHex(vmgc.readGenerationId());
	const g2 = toHex(vmgc.notifyRestore());
	assert.notEqual(g1, g2);

	host.loadDriver('vboxguest.sys');
	const vboxRes = host.sendIoctl('\\Device\\VBoxGuest', CoreDriverIoctl.IOCTL_VBOXGUEST_GET_HOST_TIME);
	assert.equal(vboxRes.status, NtStatus.STATUS_SUCCESS);
	assert.equal(JSON.parse(dec.decode(vboxRes.output)).mouseIntegration, true);
});

test('CNG (cng.sys) cryptography: NIST SHA-256, NIST FIPS 197 AES-128, AES-CBC, and CSPRNG', () => {
	// NIST FIPS 180-4 SHA-256("abc")
	const digest = cngSha256(enc.encode('abc'));
	assert.equal(
		toHex(digest),
		'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
	);

	// NIST FIPS 197 Appendix C.1 AES-128 test vector
	const key = fromHex('000102030405060708090a0b0c0d0e0f');
	const pt = fromHex('00112233445566778899aabbccddeeff');
	const ct = cngAes128EncryptBlock(pt, key);
	assert.equal(toHex(ct), '69c4e0d86a7b0430d8cdb78070b4c55a');
	assert.equal(toHex(cngAes128DecryptBlock(ct, key)), toHex(pt));

	// AES-128-CBC round-trip
	const iv = fromHex('101112131415161718191a1b1c1d1e1f');
	const message = enc.encode('vibeOS kernel CNG AES-128-CBC test payload!');
	const encrypted = cngAes128CbcEncrypt(message, key, iv);
	const decrypted = cngAes128CbcDecrypt(encrypted, key, iv);
	assert.equal(dec.decode(decrypted), dec.decode(message));

	// CSPRNG
	const rand = cngGenRandom(32);
	assert.equal(rand.byteLength, 32);
	assert.ok(rand.some((b) => b !== 0));
});

test('System, KMDF, Security, Serial, Beep, Null, MountMgr, CLFS, RDP, and SMB drivers', () => {
	const host = new WindowsDriverHost({ registerOptionalSiblingLoaders: false });

	// Load every single driver in CORE_HAL_PNP_DRIVER_MANIFEST and verify 100% load cleanly.
	for (const entry of CORE_HAL_PNP_DRIVER_MANIFEST) {
		const drv = host.loadDriver(entry.name);
		assert.equal(drv.name, entry.name);
	}
	assert.equal(host.getLoadedDrivers().length, CORE_HAL_PNP_DRIVER_MANIFEST.length);

	// KMDF
	const kmdf = host.getLoadedDriver('wdf01000.sys').exports.kmdf;
	assert.equal(kmdf.version, '1.33');

	// KsecDD & KsecPkg
	assert.equal(
		host.getLoadedDriver('ksecdd.sys').exports.SecLookupAccountSid('S-1-5-18'),
		'NT AUTHORITY\\SYSTEM',
	);
	assert.ok(host.getLoadedDriver('ksecpkg.sys').exports.listPackages().includes('Kerberos'));

	// CLFS
	const clfs = host.getLoadedDriver('clfs.sys').exports;
	const lsn = clfs.appendRecord(enc.encode('tx-commit-1'));
	assert.equal(dec.decode(clfs.readRecord(lsn)), 'tx-commit-1');
	assert.equal(clfs.flushToLsn(lsn), lsn);

	// MountMgr
	const mpRes = host.sendIoctl('\\Device\\MountPointManager', CoreDriverIoctl.IOCTL_MOUNTMGR_QUERY_POINTS);
	assert.equal(mpRes.status, NtStatus.STATUS_SUCCESS);
	assert.ok(JSON.parse(dec.decode(mpRes.output)).some((m) => m.symbolicLink === '\\DosDevices\\C:'));

	// Null device
	const nulDev = host.IoGetDeviceObjectPointer('\\DosDevices\\NUL').deviceObject;
	const wIrp = host.IoAllocateIrp(1);
	wIrp.majorFunction = IrpMajorFunction.IRP_MJ_WRITE;
	wIrp.inputBuffer = enc.encode('discard me');
	assert.equal(host.IoCallDriver(nulDev, wIrp), NtStatus.STATUS_SUCCESS);
	assert.equal(wIrp.ioStatus.information, 10);

	// Beep device
	const beepIn = new Uint8Array(8);
	new DataView(beepIn.buffer).setUint32(0, 880, true);
	new DataView(beepIn.buffer).setUint32(4, 250, true);
	assert.equal(host.sendIoctl('\\Device\\Beep', CoreDriverIoctl.IOCTL_BEEP_SET, beepIn).status, NtStatus.STATUS_SUCCESS);
	assert.equal(host.getLoadedDriver('beep.sys').exports.getBeepHistory()[0].frequencyHz, 880);

	// Serial COM1 loopback
	const serialExp = host.getLoadedDriver('serial.sys').exports;
	serialExp.setLoopback(true);
	const com1 = host.IoGetDeviceObjectPointer('\\DosDevices\\COM1').deviceObject;
	const txIrp = host.IoAllocateIrp(1);
	txIrp.majorFunction = IrpMajorFunction.IRP_MJ_WRITE;
	txIrp.inputBuffer = enc.encode('ATZ\r\n');
	host.IoCallDriver(com1, txIrp);
	const rxIrp = host.IoAllocateIrp(1);
	rxIrp.majorFunction = IrpMajorFunction.IRP_MJ_READ;
	rxIrp.outputBuffer = new Uint8Array(16);
	host.IoCallDriver(com1, rxIrp);
	assert.equal(dec.decode(rxIrp.outputBuffer.slice(0, rxIrp.ioStatus.information)), 'ATZ\r\n');

	// SMB2/SMB3 dialect negotiation
	const srv2 = host.getLoadedDriver('srv2.sys').exports;
	assert.equal(srv2.negotiateDialect([0x0202, 0x0300, 0x0311]), 0x0311);
});

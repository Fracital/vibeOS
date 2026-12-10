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
	STORAGE_FS_DRIVERS,
	StorageNtStatus,
	IrpMajorFunction,
	StorageIoctl,
	FsctlCode,
	FileInfoClass,
	StorageBusType,
	MediaType,
	PartitionStyle,
	ScsiOpcode,
	FltPreOpCallbackStatus,
	FltPostOpCallbackStatus,
	MemoryBlockDevice,
	parseMbr,
	parseGpt,
	parseFatBpb,
	parseNtfsBootSector,
	parseIso9660,
	parseUdfVolume,
	createMbrDiskImage,
	createGptDiskImage,
	createFatVolumeImage,
	createNtfsVolumeImage,
	createIso9660Image,
	createUdfImage,
	createStorageFsDriverSuite,
} = await import('./storageFsDrivers.ts');

const { NtFileDisposition, FileAttributes } = await import('../types.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

const EXPECTED_DRIVERS = [
	'atapi.sys',
	'pciidex.sys',
	'intelide.sys',
	'storahci.sys',
	'msahci.sys',
	'stornvme.sys',
	'storport.sys',
	'scsiport.sys',
	'disk.sys',
	'partmgr.sys',
	'volmgr.sys',
	'cdrom.sys',
	'flpydisk.sys',
	'esdi_506.pdr',
	'ios.vxd',
	'voltrack.vxd',
	'ntfs.sys',
	'fastfat.sys',
	'cdfs.sys',
	'udfs.sys',
	'fltmgr.sys',
	'mup.sys',
	'rdbss.sys',
	'mrxsmb.sys',
	'mrxsmb20.sys',
	'vfat.vxd',
	'ifsmgr.vxd',
];

test('catalog and suite register all 27 required storage and filesystem drivers', () => {
	const suite = createStorageFsDriverSuite();
	assert.equal(STORAGE_FS_DRIVERS.length, 27);
	assert.equal(suite.listDrivers().length, 27);

	for (const name of EXPECTED_DRIVERS) {
		const drv = suite.getDriver(name);
		assert.ok(drv, `missing driver ${name}`);
		assert.equal(drv.filename, name);
		assert.equal(drv.loaded, true);
	}

	// Case-insensitive and full NT path lookup
	assert.equal(suite.getDriver('\\SystemRoot\\System32\\drivers\\NTFS.SYS')?.filename, 'ntfs.sys');
	assert.equal(suite.getDriver('C:\\Windows\\System32\\drivers\\StorAHCI.sys')?.filename, 'storahci.sys');

	// registerWithHost integration
	const registered = new Map();
	const count = suite.registerWithHost({
		registerDriver(filename, driver) {
			registered.set(filename, driver);
		},
	});
	assert.equal(count, 27);
	assert.equal(registered.size, 27);
});

test('MemoryBlockDevice sector read, write, flush, bounds, and read-only enforcement', () => {
	const dev = new MemoryBlockDevice({ id: 'disk0', sectorSize: 512, sectorCount: 16 });
	const payload = new Uint8Array(512);
	payload.set(enc.encode('VIBEOS_SECTOR_TEST'), 0);

	dev.writeSectors(3, payload);
	dev.flush();
	assert.equal(dev.writeOps, 1);
	assert.equal(dev.flushOps, 1);

	const readBack = dev.readSectors(3, 1);
	assert.equal(dec.decode(readBack.subarray(0, 18)), 'VIBEOS_SECTOR_TEST');
	assert.equal(dev.readOps, 1);

	assert.throws(() => dev.readSectors(20, 1), RangeError);

	const roDev = new MemoryBlockDevice({ id: 'ro0', sectorSize: 512, sectorCount: 4, readOnly: true });
	assert.throws(() => roDev.writeSectors(0, payload), /STATUS_MEDIA_WRITE_PROTECTED/);
});

test('storport.sys and scsiport.sys execute SCSI SRB CDBs (INQUIRY, READ_CAPACITY_10, READ_10, WRITE_10)', () => {
	const suite = createStorageFsDriverSuite();
	const dev = new MemoryBlockDevice({
		id: 'nvme0',
		sectorSize: 512,
		sectorCount: 128,
		busType: StorageBusType.BusTypeNvme,
		vendorId: 'VIBE',
		productId: 'NVME-SSD',
		productRevision: '2.0',
	});
	suite.stornvme.attachDevice(0, dev);

	// INQUIRY
	const inqRes = suite.stornvme.dispatchIrp({
		majorFunction: IrpMajorFunction.IRP_MJ_INTERNAL_DEVICE_CONTROL,
		srb: { pathId: 0, targetId: 0, lun: 0, cdb: new Uint8Array([ScsiOpcode.INQUIRY, 0, 0, 0, 36, 0]) },
	});
	assert.equal(inqRes.status, StorageNtStatus.STATUS_SUCCESS);
	assert.equal(dec.decode(inqRes.outputBuffer.subarray(8, 12)), 'VIBE');
	assert.equal(dec.decode(inqRes.outputBuffer.subarray(16, 24)), 'NVME-SSD');

	// READ_CAPACITY_10
	const capRes = suite.storport.dispatchIrp({
		majorFunction: IrpMajorFunction.IRP_MJ_INTERNAL_DEVICE_CONTROL,
		srb: { pathId: 0, targetId: 0, lun: 0, cdb: new Uint8Array([ScsiOpcode.READ_CAPACITY_10, 0, 0, 0, 0, 0, 0, 0, 0, 0]) },
	});
	assert.equal(capRes.status, StorageNtStatus.STATUS_SUCCESS);
	const capView = new DataView(capRes.outputBuffer.buffer);
	assert.equal(capView.getUint32(0, false), 127); // last LBA
	assert.equal(capView.getUint32(4, false), 512); // sector size

	// WRITE_10 + READ_10 at LBA 5
	const writeBuf = new Uint8Array(512);
	writeBuf.set(enc.encode('NVME_PAYLOAD'), 0);
	const writeCdb = new Uint8Array(10);
	writeCdb[0] = ScsiOpcode.WRITE_10;
	new DataView(writeCdb.buffer).setUint32(2, 5, false);
	new DataView(writeCdb.buffer).setUint16(7, 1, false);

	const wrRes = suite.storport.executeSrb({
		pathId: 0,
		targetId: 0,
		lun: 0,
		cdb: writeCdb,
		dataBuffer: writeBuf,
	});
	assert.equal(wrRes.status, StorageNtStatus.STATUS_SUCCESS);

	const readCdb = new Uint8Array(10);
	readCdb[0] = ScsiOpcode.READ_10;
	new DataView(readCdb.buffer).setUint32(2, 5, false);
	new DataView(readCdb.buffer).setUint16(7, 1, false);
	const rdRes = suite.storport.executeSrb({ pathId: 0, targetId: 0, lun: 0, cdb: readCdb });
	assert.equal(rdRes.status, StorageNtStatus.STATUS_SUCCESS);
	assert.equal(dec.decode(rdRes.outputBuffer.subarray(0, 12)), 'NVME_PAYLOAD');
});

test('partmgr.sys, volmgr.sys, and disk.sys parse MBR disk, mount volumes, and handle all disk/volume IOCTLs', () => {
	const suite = createStorageFsDriverSuite();
	const ntfsPart = createNtfsVolumeImage({ totalSectors: 1024, sectorsPerCluster: 8, volumeSerial: 0x1122334455667788n });
	const fatPart = createFatVolumeImage({
		fatType: 'FAT16',
		volumeLabel: 'DATAFAT16',
		files: { 'HELLO.TXT': 'Hello from FAT16 on MBR!' },
	});

	const mbrImg = createMbrDiskImage(10000, [
		{ bootable: true, partitionType: 0x07, startLba: 64, sectorCount: 1024, payload: ntfsPart },
		{ bootable: false, partitionType: 0x06, startLba: 1200, sectorCount: 8192, payload: fatPart },
	]);
	const diskDev = new MemoryBlockDevice({
		id: 'sata0',
		sectorSize: 512,
		initialData: mbrImg,
		busType: StorageBusType.BusTypeSata,
		vendorId: 'VIBEOS',
		productId: 'AHCI-DISK',
	});

	const parsed = parseMbr(diskDev);
	assert.ok(parsed);
	assert.equal(parsed.style, PartitionStyle.PARTITION_STYLE_MBR);
	assert.equal(parsed.partitions.length, 2);
	assert.equal(parsed.partitions[0].bootable, true);
	assert.equal(parsed.partitions[0].partitionType, 0x07);
	assert.equal(parsed.partitions[1].partitionType, 0x06);

	const attached = suite.attachBlockDevice(diskDev, { controller: 'storahci.sys', driveLetters: ['C:', 'D:'] });
	assert.equal(attached.volumes.length, 2);
	assert.equal(attached.volumes[0].driveLetter, 'C:');
	assert.equal(attached.volumes[0].fileSystemName, 'NTFS');
	assert.equal(attached.volumes[1].driveLetter, 'D:');
	assert.equal(attached.volumes[1].fileSystemName, 'FAT16');

	// IOCTL_DISK_GET_DRIVE_GEOMETRY
	const geomRes = suite.dispatchIrp('disk.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_DEVICE_CONTROL,
		deviceName: '\\Device\\Harddisk0\\DR0',
		ioctlCode: StorageIoctl.IOCTL_DISK_GET_DRIVE_GEOMETRY,
	});
	assert.equal(geomRes.status, StorageNtStatus.STATUS_SUCCESS);
	assert.equal(geomRes.outputBuffer.byteLength, 24);
	assert.equal(new DataView(geomRes.outputBuffer.buffer).getUint32(20, true), 512);

	// IOCTL_DISK_GET_DRIVE_GEOMETRY_EX
	const geomExRes = suite.dispatchIrp('disk.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_DEVICE_CONTROL,
		deviceName: '\\Device\\Harddisk0\\DR0',
		ioctlCode: StorageIoctl.IOCTL_DISK_GET_DRIVE_GEOMETRY_EX,
	});
	assert.equal(geomExRes.status, StorageNtStatus.STATUS_SUCCESS);
	assert.equal(geomExRes.outputBuffer.byteLength, 32);
	assert.equal(new DataView(geomExRes.outputBuffer.buffer).getBigInt64(24, true), BigInt(10000 * 512));

	// IOCTL_DISK_GET_LENGTH_INFO
	const lenRes = suite.dispatchIrp('disk.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_DEVICE_CONTROL,
		deviceName: '\\Device\\Harddisk0\\DR0',
		ioctlCode: StorageIoctl.IOCTL_DISK_GET_LENGTH_INFO,
	});
	assert.equal(lenRes.status, StorageNtStatus.STATUS_SUCCESS);
	assert.equal(new DataView(lenRes.outputBuffer.buffer).getBigInt64(0, true), BigInt(10000 * 512));

	// IOCTL_STORAGE_QUERY_PROPERTY
	const propRes = suite.dispatchIrp('disk.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_DEVICE_CONTROL,
		deviceName: '\\Device\\Harddisk0\\DR0',
		ioctlCode: StorageIoctl.IOCTL_STORAGE_QUERY_PROPERTY,
	});
	assert.equal(propRes.status, StorageNtStatus.STATUS_SUCCESS);
	const propView = new DataView(propRes.outputBuffer.buffer);
	assert.equal(propView.getUint32(28, true), StorageBusType.BusTypeSata);
	const propText = dec.decode(propRes.outputBuffer.subarray(40));
	assert.ok(propText.includes('AHCI-DISK'));

	// IOCTL_DISK_GET_PARTITION_INFO_EX via partmgr.sys
	const partRes = suite.dispatchIrp('partmgr.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_DEVICE_CONTROL,
		deviceName: '\\Device\\Harddisk0\\Partition1',
		ioctlCode: StorageIoctl.IOCTL_DISK_GET_PARTITION_INFO_EX,
	});
	assert.equal(partRes.status, StorageNtStatus.STATUS_SUCCESS);
	assert.equal(partRes.outputBuffer.byteLength, 144);
	const pView = new DataView(partRes.outputBuffer.buffer);
	assert.equal(pView.getUint32(0, true), PartitionStyle.PARTITION_STYLE_MBR);
	assert.equal(pView.getBigInt64(8, true), BigInt(64 * 512));
	assert.equal(pView.getBigInt64(16, true), BigInt(1024 * 512));

	// IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS via volmgr.sys
	const extRes = suite.dispatchIrp('volmgr.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_DEVICE_CONTROL,
		volumeId: 'C:',
		ioctlCode: StorageIoctl.IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS,
	});
	assert.equal(extRes.status, StorageNtStatus.STATUS_SUCCESS);
	const eView = new DataView(extRes.outputBuffer.buffer);
	assert.equal(eView.getUint32(0, true), 1); // NumberOfDiskExtents
	assert.equal(eView.getUint32(8, true), 0); // DiskNumber
	assert.equal(eView.getBigInt64(16, true), BigInt(64 * 512)); // StartingOffset
	assert.equal(eView.getBigInt64(24, true), BigInt(1024 * 512)); // ExtentLength

	// Verify FAT16 file was parsed directly from partition 2
	const openFat = suite.dispatchIrp('fastfat.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_CREATE,
		volumeId: attached.volumes[1].volumeId,
		path: '\\HELLO.TXT',
		disposition: NtFileDisposition.FILE_OPEN,
	});
	assert.equal(openFat.status, StorageNtStatus.STATUS_SUCCESS);
	const readFat = suite.dispatchIrp('fastfat.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_READ,
		volumeId: attached.volumes[1].volumeId,
		handle: openFat.handle,
		byteOffset: 0,
		length: 64,
	});
	assert.equal(readFat.status, StorageNtStatus.STATUS_SUCCESS);
	assert.equal(dec.decode(readFat.outputBuffer), 'Hello from FAT16 on MBR!');
});

test('partmgr.sys parses GPT disk with protective MBR, GUIDs, and UTF-16LE partition names', () => {
	const ntfsPart = createNtfsVolumeImage({ totalSectors: 512 });
	const diskGuid = '12345678-9ABC-DEF0-1234-56789ABCDEF0';
	const basicDataGuid = 'EBD0A0A2-B9E5-4433-87C0-68B6B72699C7';
	const partGuid = 'AABBCCDD-1122-3344-5566-778899AABBCC';

	const gptImg = createGptDiskImage(1024, diskGuid, [
		{
			typeGuid: basicDataGuid,
			uniqueGuid: partGuid,
			name: 'WindowsSystem',
			firstLba: 64,
			lastLba: 575,
			payload: ntfsPart,
		},
	]);

	const dev = new MemoryBlockDevice({ id: 'gpt0', sectorSize: 512, initialData: gptImg });
	const gpt = parseGpt(dev);
	assert.ok(gpt);
	assert.equal(gpt.style, PartitionStyle.PARTITION_STYLE_GPT);
	assert.equal(gpt.diskGuid, diskGuid);
	assert.equal(gpt.partitions.length, 1);
	assert.equal(gpt.partitions[0].name, 'WindowsSystem');
	assert.equal(gpt.partitions[0].typeGuid, basicDataGuid);
	assert.equal(gpt.partitions[0].uniqueGuid, partGuid);
	assert.equal(gpt.partitions[0].sectorCount, 512);

	const suite = createStorageFsDriverSuite();
	const res = suite.attachBlockDevice(dev, { driveLetters: ['G:'] });
	assert.equal(res.partitionTable.style, PartitionStyle.PARTITION_STYLE_GPT);
	assert.equal(res.volumes[0].fileSystemName, 'NTFS');
	assert.equal(res.volumes[0].driveLetter, 'G:');
});

test('cdrom.sys, cdfs.sys, and udfs.sys handle TOC, ISO9660 file reads, write protection, and UDF volumes', () => {
	const suite = createStorageFsDriverSuite();
	const isoImg = createIso9660Image({
		volumeId: 'WIN98_INSTALL',
		files: { 'README.TXT': 'Welcome to Windows 98 Setup!' },
	});
	const cdDev = new MemoryBlockDevice({
		id: 'cd0',
		sectorSize: 2048,
		initialData: isoImg,
		readOnly: true,
		removable: true,
		busType: StorageBusType.BusTypeAtapi,
	});

	const isoInfo = parseIso9660(cdDev);
	assert.ok(isoInfo);
	assert.equal(isoInfo.volumeId, 'WIN98_INSTALL');

	const attached = suite.attachBlockDevice(cdDev, { driveLetters: ['E:'] });
	assert.equal(attached.volumes[0].fileSystemName, 'CDFS');

	// IOCTL_CDROM_READ_TOC
	const tocRes = suite.dispatchIrp('cdrom.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_DEVICE_CONTROL,
		deviceName: '\\Device\\CdRom0',
		ioctlCode: StorageIoctl.IOCTL_CDROM_READ_TOC,
	});
	assert.equal(tocRes.status, StorageNtStatus.STATUS_SUCCESS);
	assert.equal(tocRes.outputBuffer[2], 1); // first track
	assert.equal(tocRes.outputBuffer[3], 1); // last track
	assert.equal(tocRes.outputBuffer[6], 1); // track 1
	assert.equal(tocRes.outputBuffer[14], 0xaa); // lead-out track

	// Read README.TXT through cdfs.sys
	const openRes = suite.dispatchIrp('cdfs.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_CREATE,
		volumeId: attached.volumes[0].volumeId,
		path: '\\README.TXT',
		disposition: NtFileDisposition.FILE_OPEN,
	});
	assert.equal(openRes.status, StorageNtStatus.STATUS_SUCCESS);
	const readRes = suite.dispatchIrp('cdfs.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_READ,
		volumeId: attached.volumes[0].volumeId,
		handle: openRes.handle,
		byteOffset: 0,
		length: 64,
	});
	assert.equal(dec.decode(readRes.outputBuffer), 'Welcome to Windows 98 Setup!');

	// CDFS write must fail with STATUS_MEDIA_WRITE_PROTECTED
	const writeRes = suite.dispatchIrp('cdfs.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_CREATE,
		volumeId: attached.volumes[0].volumeId,
		path: '\\NEW.TXT',
		disposition: NtFileDisposition.FILE_CREATE,
	});
	assert.equal(writeRes.status, StorageNtStatus.STATUS_MEDIA_WRITE_PROTECTED);

	// UDF volume detection and mount
	const udfImg = createUdfImage('VIBE_DVD_UDF');
	const udfDev = new MemoryBlockDevice({ id: 'dvd0', sectorSize: 2048, initialData: udfImg, readOnly: true });
	const udfInfo = parseUdfVolume(udfDev);
	assert.ok(udfInfo);
	assert.equal(udfInfo.nsrDescriptor, 'NSR03');
	assert.equal(udfInfo.volumeLabel, 'VIBE_DVD_UDF');

	const attachedUdf = suite.attachBlockDevice(udfDev, { driveLetters: ['F:'] });
	assert.equal(attachedUdf.volumes[0].fileSystemName, 'UDF');
});

test('flpydisk.sys, fastfat.sys (FAT12/FAT32), vfat.vxd, ifsmgr.vxd, ios.vxd, and voltrack.vxd work end-to-end', () => {
	const suite = createStorageFsDriverSuite();

	// FAT12 1.44MB floppy
	const floppyImg = createFatVolumeImage({
		fatType: 'FAT12',
		volumeLabel: 'BOOTDISK',
		files: { 'AUTOEXEC.BAT': '@ECHO OFF\r\nECHO VIBEOS\r\n' },
	});
	const bpb12 = parseFatBpb(floppyImg.subarray(0, 512));
	assert.equal(bpb12?.fatType, 'FAT12');

	const floppyDev = new MemoryBlockDevice({
		id: 'fd0',
		sectorSize: 512,
		initialData: floppyImg,
		removable: true,
		mediaType: MediaType.F3_1Pt44_512,
	});
	const attachedFloppy = suite.attachBlockDevice(floppyDev, { controller: 'flpydisk.sys', driveLetters: ['A:'] });
	assert.equal(attachedFloppy.volumes[0].driveLetter, 'A:');

	// Read via Win9x ifsmgr.vxd -> vfat.vxd with hook
	let hookCalls = 0;
	suite.ifsmgr.installHook(() => {
		hookCalls++;
	});
	const openBat = suite.ifsmgr.dispatchIrp({
		majorFunction: IrpMajorFunction.IRP_MJ_CREATE,
		volumeId: attachedFloppy.volumes[0].volumeId,
		path: 'A:\\AUTOEXEC.BAT',
		disposition: NtFileDisposition.FILE_OPEN,
	});
	assert.equal(openBat.status, StorageNtStatus.STATUS_SUCCESS);
	assert.equal(hookCalls, 1);

	// FAT32 BPB check
	const fat32Img = createFatVolumeImage({
		fatType: 'FAT32',
		volumeLabel: 'FAT32VOL',
		files: { 'TEST.TXT': 'FAT32 data' },
	});
	const bpb32 = parseFatBpb(fat32Img.subarray(0, 512));
	assert.equal(bpb32?.fatType, 'FAT32');
	assert.equal(bpb32?.rootCluster, 2);

	// Win9x ios.vxd + voltrack.vxd
	suite.esdi506.attachDevice(0, floppyDev);
	const iosRes = suite.ios.dispatchIrp({
		majorFunction: IrpMajorFunction.IRP_MJ_DEVICE_CONTROL,
		ioctlCode: StorageIoctl.IOCTL_STORAGE_QUERY_PROPERTY,
	});
	assert.equal(iosRes.status, StorageNtStatus.STATUS_SUCCESS);
	assert.equal(suite.ios.iorCount, 1);

	suite.voltrack.notifyMediaChange('A:');
	const vtRes = suite.voltrack.dispatchIrp({
		majorFunction: IrpMajorFunction.IRP_MJ_FILE_SYSTEM_CONTROL,
		volumeId: 'A:',
		fsctlCode: FsctlCode.FSCTL_LOCK_VOLUME,
	});
	assert.equal(vtRes.status, StorageNtStatus.STATUS_SUCCESS);
	assert.equal(suite.voltrack.lockedVolumes.has('A:'), true);
});

test('ntfs.sys handles full IRP lifecycle and FSCTL_GET_NTFS_VOLUME_DATA / FSCTL_IS_VOLUME_MOUNTED', () => {
	const suite = createStorageFsDriverSuite();
	const ntfsImg = createNtfsVolumeImage({ totalSectors: 8192, sectorsPerCluster: 8, volumeSerial: 0x0102030405060708n });
	const ntfsDev = new MemoryBlockDevice({ id: 'ntfs0', sectorSize: 512, initialData: ntfsImg });
	const bootInfo = parseNtfsBootSector(ntfsImg.subarray(0, 512));
	assert.equal(bootInfo?.bytesPerCluster, 4096);
	assert.equal(bootInfo?.bytesPerFileRecordSegment, 1024);

	const attached = suite.attachBlockDevice(ntfsDev, { driveLetters: ['C:'] });
	const volId = attached.volumes[0].volumeId;

	// FSCTL_GET_NTFS_VOLUME_DATA
	const vdRes = suite.dispatchIrp('ntfs.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_FILE_SYSTEM_CONTROL,
		volumeId: volId,
		fsctlCode: FsctlCode.FSCTL_GET_NTFS_VOLUME_DATA,
	});
	assert.equal(vdRes.status, StorageNtStatus.STATUS_SUCCESS);
	assert.equal(vdRes.outputBuffer.byteLength, 96);
	const vdView = new DataView(vdRes.outputBuffer.buffer);
	assert.equal(vdView.getBigUint64(0, true), 0x0102030405060708n);
	assert.equal(vdView.getBigUint64(8, true), 8192n);
	assert.equal(vdView.getUint32(40, true), 512);
	assert.equal(vdView.getUint32(44, true), 4096);

	// FSCTL_IS_VOLUME_MOUNTED
	const mountedRes = suite.dispatchIrp('ntfs.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_FILE_SYSTEM_CONTROL,
		volumeId: volId,
		fsctlCode: FsctlCode.FSCTL_IS_VOLUME_MOUNTED,
	});
	assert.equal(mountedRes.status, StorageNtStatus.STATUS_SUCCESS);

	// Create directory, create file, write, read, query info, rename, enumerate, delete-on-close
	const mkDir = suite.dispatchIrp('ntfs.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_CREATE,
		volumeId: volId,
		path: '\\Windows',
		disposition: NtFileDisposition.FILE_CREATE,
		createDirectory: true,
	});
	assert.equal(mkDir.status, StorageNtStatus.STATUS_SUCCESS);

	const createFile = suite.dispatchIrp('ntfs.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_CREATE,
		volumeId: volId,
		path: '\\Windows\\win.ini',
		disposition: NtFileDisposition.FILE_CREATE,
		fileAttributes: FileAttributes.FILE_ATTRIBUTE_ARCHIVE,
	});
	assert.equal(createFile.status, StorageNtStatus.STATUS_SUCCESS);

	const writeFile = suite.dispatchIrp('ntfs.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_WRITE,
		volumeId: volId,
		handle: createFile.handle,
		byteOffset: 0,
		inputBuffer: enc.encode('[windows]\r\nload=\r\n'),
	});
	assert.equal(writeFile.status, StorageNtStatus.STATUS_SUCCESS);
	assert.equal(writeFile.information, 18);

	const readFile = suite.dispatchIrp('ntfs.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_READ,
		volumeId: volId,
		handle: createFile.handle,
		byteOffset: 0,
		length: 64,
	});
	assert.equal(dec.decode(readFile.outputBuffer), '[windows]\r\nload=\r\n');

	const queryStd = suite.dispatchIrp('ntfs.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_QUERY_INFORMATION,
		volumeId: volId,
		handle: createFile.handle,
		fileInformationClass: FileInfoClass.FileStandardInformation,
	});
	assert.equal(queryStd.status, StorageNtStatus.STATUS_SUCCESS);
	assert.equal(queryStd.data.endOfFile, 18);

	// Rename win.ini -> system.ini
	const renameRes = suite.dispatchIrp('ntfs.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_SET_INFORMATION,
		volumeId: volId,
		handle: createFile.handle,
		fileInformationClass: FileInfoClass.FileRenameInformation,
		fileInfo: { fileName: '\\Windows\\system.ini' },
	});
	assert.equal(renameRes.status, StorageNtStatus.STATUS_SUCCESS);

	// Directory enumeration with wildcard
	const dirList = suite.dispatchIrp('ntfs.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_DIRECTORY_CONTROL,
		volumeId: volId,
		handle: mkDir.handle,
		searchPattern: '*.ini',
	});
	assert.equal(dirList.status, StorageNtStatus.STATUS_SUCCESS);
	assert.equal(dirList.data.length, 1);
	assert.equal(dirList.data[0].name, 'system.ini');

	// Delete on close
	suite.dispatchIrp('ntfs.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_SET_INFORMATION,
		volumeId: volId,
		handle: createFile.handle,
		fileInformationClass: FileInfoClass.FileDispositionInformation,
		fileInfo: { deleteFile: true },
	});
	const closeRes = suite.dispatchIrp('ntfs.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_CLOSE,
		volumeId: volId,
		handle: createFile.handle,
	});
	assert.equal(closeRes.status, StorageNtStatus.STATUS_SUCCESS);

	const reopenDeleted = suite.dispatchIrp('ntfs.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_CREATE,
		volumeId: volId,
		path: '\\Windows\\system.ini',
		disposition: NtFileDisposition.FILE_OPEN,
	});
	assert.equal(reopenDeleted.status, StorageNtStatus.STATUS_OBJECT_NAME_NOT_FOUND);
});

test('fltmgr.sys runs minifilters in altitude order and supports pre-op short-circuiting', () => {
	const suite = createStorageFsDriverSuite();
	suite.ntfs.mountVirtualVolume('C:');

	const trace = [];
	suite.fltmgr.registerMinifilter({
		name: 'LowAuditFilter',
		altitude: 140000,
		preOperation(data) {
			trace.push(`pre:low:${data.irp.path}`);
			return { status: FltPreOpCallbackStatus.FLT_PREOP_SUCCESS_WITH_CALLBACK, completionContext: 'low-ctx' };
		},
		postOperation(_data, ctx) {
			trace.push(`post:low:${ctx}`);
			return FltPostOpCallbackStatus.FLT_POSTOP_FINISHED_PROCESSING;
		},
	});

	suite.fltmgr.registerMinifilter({
		name: 'HighAvFilter',
		altitude: 328000,
		preOperation(data) {
			trace.push(`pre:high:${data.irp.path}`);
			if (data.irp.path?.toLowerCase().endsWith('.malware')) {
				data.ioStatus = { status: StorageNtStatus.STATUS_ACCESS_DENIED, information: 0 };
				return { status: FltPreOpCallbackStatus.FLT_PREOP_COMPLETE };
			}
			return { status: FltPreOpCallbackStatus.FLT_PREOP_SUCCESS_WITH_CALLBACK, completionContext: 'high-ctx' };
		},
		postOperation(_data, ctx) {
			trace.push(`post:high:${ctx}`);
			return FltPostOpCallbackStatus.FLT_POSTOP_FINISHED_PROCESSING;
		},
	});

	const okRes = suite.dispatchIrp('ntfs.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_CREATE,
		volumeId: 'C:',
		path: '\\safe.txt',
		disposition: NtFileDisposition.FILE_CREATE,
	});
	assert.equal(okRes.status, StorageNtStatus.STATUS_SUCCESS);
	assert.deepEqual(trace, ['pre:high:\\safe.txt', 'pre:low:\\safe.txt', 'post:low:low-ctx', 'post:high:high-ctx']);

	trace.length = 0;
	const blockedRes = suite.dispatchIrp('ntfs.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_CREATE,
		volumeId: 'C:',
		path: '\\evil.malware',
		disposition: NtFileDisposition.FILE_CREATE,
	});
	assert.equal(blockedRes.status, StorageNtStatus.STATUS_ACCESS_DENIED);
	assert.deepEqual(trace, ['pre:high:\\evil.malware']);
});

test('mup.sys, rdbss.sys, mrxsmb.sys, and mrxsmb20.sys route UNC paths across SMB1 and SMB2 shares', () => {
	const suite = createStorageFsDriverSuite();

	const smb2Share = suite.mrxsmb20.mountShare('filesrv', 'public');
	smb2Share.fs.seedFile('/notes.txt', 'SMB2 share content');

	const smb1Share = suite.mrxsmb.mountShare('win2k', 'legacy');
	smb1Share.fs.seedFile('/old.txt', 'SMB1 CIFS content');

	// Read from SMB2 share via mup.sys
	const open2 = suite.dispatchIrp('mup.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_CREATE,
		path: '\\\\filesrv\\public\\notes.txt',
		disposition: NtFileDisposition.FILE_OPEN,
	});
	assert.equal(open2.status, StorageNtStatus.STATUS_SUCCESS);
	const read2 = suite.dispatchIrp('mup.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_READ,
		path: '\\\\filesrv\\public\\notes.txt',
		handle: open2.handle,
		byteOffset: 0,
		length: 64,
	});
	assert.equal(dec.decode(read2.outputBuffer), 'SMB2 share content');

	// Read from SMB1 share via mup.sys fallback
	const open1 = suite.dispatchIrp('mup.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_CREATE,
		path: '\\\\win2k\\legacy\\old.txt',
		disposition: NtFileDisposition.FILE_OPEN,
	});
	assert.equal(open1.status, StorageNtStatus.STATUS_SUCCESS);
	const read1 = suite.dispatchIrp('mup.sys', {
		majorFunction: IrpMajorFunction.IRP_MJ_READ,
		path: '\\\\win2k\\legacy\\old.txt',
		handle: open1.handle,
		byteOffset: 0,
		length: 64,
	});
	assert.equal(dec.decode(read1.outputBuffer), 'SMB1 CIFS content');

	// Verify rdbss.sys cached both FCBs
	assert.ok(suite.rdbss.fcbCache.size >= 2);
});

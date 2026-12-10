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
	INPUT_USB_AUDIO_DRIVERS,
	InputIoctl,
	KeyFlags,
	KeyboardLedFlags,
	KsIoctl,
	KsPropertyAudio,
	MouseButtonFlags,
	MouseFlags,
	USB_HID_KEYBOARD_REPORT_DESCRIPTOR,
	USB_HID_TABLET_REPORT_DESCRIPTOR,
	UrbFunction,
	UsbDescriptorType,
	UsbIoctl,
	UsbStatus,
	createInputUsbAudioDriverSuite,
	denormalizeAbsoluteCoordinate,
	hidpGetUsageValue,
	hidpGetUsages,
	normalizeAbsoluteCoordinate,
	parseHidReportDescriptor,
} = await import('./inputUsbAudioDrivers.ts');

const { NtStatus } = await import('../types.ts');

const EXPECTED_DRIVERS = [
	// Input & HID (14)
	'i8042prt.sys',
	'kbdclass.sys',
	'mouclass.sys',
	'kbdhid.sys',
	'mouhid.sys',
	'hidclass.sys',
	'hidparse.sys',
	'hidusb.sys',
	'vmmouse.sys',
	'vboxmouse.sys',
	'vmouse.vxd',
	'vkd.vxd',
	'keyboard.drv',
	'mouse.drv',
	// USB (9)
	'usbuhci.sys',
	'usbohci.sys',
	'usbehci.sys',
	'usbxhci.sys',
	'usbhub.sys',
	'usbhub3.sys',
	'usbport.sys',
	'usbstor.sys',
	'usbccgp.sys',
	// Audio & KS (12)
	'portcls.sys',
	'ks.sys',
	'ksthunk.sys',
	'drmk.sys',
	'hdaudbus.sys',
	'hdaudio.sys',
	'ac97intc.sys',
	'sb16.sys',
	'es1371.sys',
	'sndblst.drv',
	'wdmaud.sys',
	'sysaudio.sys',
];

test('catalog and suite expose all 35 input, HID, USB, and audio drivers', () => {
	assert.equal(INPUT_USB_AUDIO_DRIVERS.length, 35);
	const suite = createInputUsbAudioDriverSuite();
	const loaded = suite.listLoadedDrivers();
	assert.equal(loaded.length, 35);

	for (const name of EXPECTED_DRIVERS) {
		const drv = suite.getDriver(name);
		assert.ok(drv, `missing driver ${name}`);
		assert.equal(drv.started, true, `driver ${name} should auto-start`);
		const pnpRes = suite.dispatchIrp(name, { majorFunction: 'IRP_MJ_PNP' });
		assert.equal(pnpRes.status, NtStatus.STATUS_SUCCESS);
	}

	suite.stopAll();
	assert.equal(suite.kbdclass.started, false);
	suite.startAll();
	assert.equal(suite.kbdclass.started, true);
});

test('kbdclass.sys, i8042prt.sys, vkd.vxd, and keyboard.drv handle scan codes and IOCTLs', () => {
	const suite = createInputUsbAudioDriverSuite();

	// Query keyboard attributes via IOCTL
	const attrRes = suite.dispatchIrp('kbdclass.sys', {
		majorFunction: 'IRP_MJ_DEVICE_CONTROL',
		ioctl: InputIoctl.IOCTL_KEYBOARD_QUERY_ATTRIBUTES,
	});
	assert.equal(attrRes.status, NtStatus.STATUS_SUCCESS);
	assert.equal(attrRes.output.numberOfKeysTotal, 104);

	// Set and query LED indicators
	const setLed = suite.dispatchIrp('kbdclass.sys', {
		majorFunction: 'IRP_MJ_DEVICE_CONTROL',
		ioctl: InputIoctl.IOCTL_KEYBOARD_SET_INDICATORS,
		inputBuffer: {
			unitId: 0,
			ledFlags: KeyboardLedFlags.KEYBOARD_CAPS_LOCK_ON | KeyboardLedFlags.KEYBOARD_NUM_LOCK_ON,
		},
	});
	assert.equal(setLed.status, NtStatus.STATUS_SUCCESS);
	const getLed = suite.dispatchIrp('kbdclass.sys', {
		majorFunction: 'IRP_MJ_DEVICE_CONTROL',
		ioctl: InputIoctl.IOCTL_KEYBOARD_QUERY_INDICATORS,
	});
	assert.equal(
		getLed.output.ledFlags,
		KeyboardLedFlags.KEYBOARD_CAPS_LOCK_ON | KeyboardLedFlags.KEYBOARD_NUM_LOCK_ON,
	);

	// Inject PS/2 Set 1 make, E0 arrow, and break scan codes via i8042prt
	suite.injectKeyScanCode(0x1e, false, false); // 'A' make
	suite.injectKeyScanCode(0x4d, false, true); // Right Arrow E0 make
	suite.injectKeyScanCode(0x1e, true, false); // 'A' break
	suite.vkd.forceKey(0x1c, false); // Enter via VxD
	suite.keyboardDrv.enable();
	suite.keyboardDrv.pushKeyEvent(0x39, false); // Space via Win16 keyboard.drv

	const readRes = suite.dispatchIrp('kbdclass.sys', {
		majorFunction: 'IRP_MJ_READ',
		outputLength: 12 * 10,
	});
	assert.equal(readRes.status, NtStatus.STATUS_SUCCESS);
	assert.equal(readRes.output.length, 5);
	assert.equal(readRes.output[0].makeCode, 0x1e);
	assert.equal(readRes.output[0].flags, KeyFlags.KEY_MAKE);
	assert.equal(readRes.output[1].makeCode, 0x4d);
	assert.equal(readRes.output[1].flags, KeyFlags.KEY_MAKE | KeyFlags.KEY_E0);
	assert.equal(readRes.output[2].flags, KeyFlags.KEY_BREAK);
	assert.equal(readRes.output[3].makeCode, 0x1c);
	assert.equal(readRes.output[4].makeCode, 0x39);
});

test('mouclass.sys, vmmouse, vboxmouse, vmouse, mouse.drv enforce 0..65535 1:1 absolute sync with zero drift', () => {
	const suite = createInputUsbAudioDriverSuite();

	// Query mouse attributes IOCTL
	const attrRes = suite.dispatchIrp('mouclass.sys', {
		majorFunction: 'IRP_MJ_DEVICE_CONTROL',
		ioctl: InputIoctl.IOCTL_MOUSE_QUERY_ATTRIBUTES,
	});
	assert.equal(attrRes.status, NtStatus.STATUS_SUCCESS);
	assert.equal(attrRes.output.numberOfButtons, 5);

	// Verify 1:1 round-trip zero drift across representative screen coordinates
	const width = 1920;
	const height = 1080;
	const points = [
		[0, 0],
		[960, 540],
		[1919, 1079],
		[123, 789],
		[1500, 42],
	];
	for (const [px, py] of points) {
		const absX = normalizeAbsoluteCoordinate(px, width);
		const absY = normalizeAbsoluteCoordinate(py, height);
		assert.ok(absX >= 0 && absX <= 65535);
		assert.ok(absY >= 0 && absY <= 65535);
		assert.equal(denormalizeAbsoluteCoordinate(absX, width), px);
		assert.equal(denormalizeAbsoluteCoordinate(absY, height), py);
	}

	// Test vmmouse, vboxmouse, vmouse.vxd, mouse.drv delivering absolute 0..65535 packets
	suite.vmmouse.injectBackdoorAbsolute(32768, 16384, MouseButtonFlags.MOUSE_LEFT_BUTTON_DOWN);
	suite.vboxmouse.setHostAbsolutePointer(65535, 65535, MouseButtonFlags.MOUSE_LEFT_BUTTON_UP);
	suite.vmouse.setCursorPosAbsolute(1000, 2000);
	suite.mouseDrv.enable();
	suite.mouseDrv.pushAbsoluteEvent(40000, 50000);

	const readRes = suite.dispatchIrp('mouclass.sys', {
		majorFunction: 'IRP_MJ_READ',
		outputLength: 24 * 10,
	});
	assert.equal(readRes.output.length, 4);
	for (const pkt of readRes.output) {
		assert.notEqual(pkt.flags & MouseFlags.MOUSE_MOVE_ABSOLUTE, 0);
	}
	assert.equal(readRes.output[0].lastX, 32768);
	assert.equal(readRes.output[0].lastY, 16384);
	assert.equal(readRes.output[1].lastX, 65535);
	assert.equal(readRes.output[1].lastY, 65535);
	assert.equal(suite.mouclass.lastAbsoluteX, 40000);
	assert.equal(suite.mouclass.lastAbsoluteY, 50000);
});

test('hidparse.sys parses binary HID report descriptors and extracts tablet & keyboard bitfields', () => {
	const tabletPreparsed = parseHidReportDescriptor(USB_HID_TABLET_REPORT_DESCRIPTOR);
	assert.equal(tabletPreparsed.caps.usagePage, 0x01);
	assert.equal(tabletPreparsed.caps.usage, 0x02);
	assert.equal(tabletPreparsed.caps.inputReportByteLength, 6);
	assert.equal(tabletPreparsed.caps.numberInputButtonCaps, 1);
	assert.equal(tabletPreparsed.caps.numberInputValueCaps, 3);

	// Craft 6-byte tablet report: buttons=0x05 (1 & 3), x=0xABCD (43981), y=0x1234 (4660), wheel=-2
	const tabletReport = new Uint8Array([0x05, 0xcd, 0xab, 0x34, 0x12, 0xfe]);
	assert.equal(hidpGetUsageValue(tabletPreparsed, 'input', 0x01, 0x30, tabletReport), 0xabcd);
	assert.equal(hidpGetUsageValue(tabletPreparsed, 'input', 0x01, 0x31, tabletReport), 0x1234);
	assert.equal(hidpGetUsageValue(tabletPreparsed, 'input', 0x01, 0x38, tabletReport), -2);
	assert.deepEqual(hidpGetUsages(tabletPreparsed, 'input', 0x09, tabletReport), [1, 3]);

	const kbdPreparsed = parseHidReportDescriptor(USB_HID_KEYBOARD_REPORT_DESCRIPTOR);
	assert.equal(kbdPreparsed.caps.usagePage, 0x01);
	assert.equal(kbdPreparsed.caps.usage, 0x06);
	assert.equal(kbdPreparsed.caps.inputReportByteLength, 8);
	assert.equal(kbdPreparsed.caps.outputReportByteLength, 1);

	// Left Shift (bit 1 -> 0xE1) + 'A' (0x04) + 'B' (0x05)
	const kbdReport = new Uint8Array([0x02, 0x00, 0x04, 0x05, 0x00, 0x00, 0x00, 0x00]);
	assert.deepEqual(hidpGetUsages(kbdPreparsed, 'input', 0x07, kbdReport), [0xe1, 0x04, 0x05]);
});

test('end-to-end USB HID tablet & keyboard pipeline through hidusb, hidclass, mouhid, kbdhid', () => {
	const suite = createInputUsbAudioDriverSuite();

	// IOCTL_HID_GET_COLLECTION_DESCRIPTOR on hidclass.sys
	const colRes = suite.dispatchIrp('hidclass.sys', {
		majorFunction: 'IRP_MJ_DEVICE_CONTROL',
		ioctl: InputIoctl.IOCTL_HID_GET_COLLECTION_DESCRIPTOR,
		deviceName: 'usb-hid-tablet',
	});
	assert.equal(colRes.status, NtStatus.STATUS_SUCCESS);
	assert.equal(colRes.output.caps.inputReportByteLength, 6);

	// Set & get HID feature report
	const featSet = suite.dispatchIrp('hidclass.sys', {
		majorFunction: 'IRP_MJ_DEVICE_CONTROL',
		ioctl: InputIoctl.IOCTL_HID_SET_FEATURE,
		deviceName: 'usb-hid-tablet',
		inputBuffer: new Uint8Array([0x01, 0x42, 0x99]),
	});
	assert.equal(featSet.status, NtStatus.STATUS_SUCCESS);
	const featGet = suite.dispatchIrp('hidclass.sys', {
		majorFunction: 'IRP_MJ_DEVICE_CONTROL',
		ioctl: InputIoctl.IOCTL_HID_GET_FEATURE,
		deviceName: 'usb-hid-tablet',
		inputBuffer: 0x01,
	});
	assert.deepEqual(Array.from(featGet.output), [0x01, 0x42, 0x99]);

	// Inject absolute mouse via full USB HID Tablet stack
	const mousePkt = suite.injectAbsoluteMouse(960, 540, 1920, 1080, 0x01, 1);
	assert.notEqual(mousePkt.flags & MouseFlags.MOUSE_MOVE_ABSOLUTE, 0);
	assert.equal(denormalizeAbsoluteCoordinate(mousePkt.lastX, 1920), 960);
	assert.equal(denormalizeAbsoluteCoordinate(mousePkt.lastY, 1080), 540);
	assert.notEqual(mousePkt.buttonFlags & MouseButtonFlags.MOUSE_LEFT_BUTTON_DOWN, 0);
	assert.notEqual(mousePkt.buttonFlags & MouseButtonFlags.MOUSE_WHEEL, 0);

	// Inject USB HID Keyboard report -> hidusb -> hidclass -> kbdhid -> kbdclass
	suite.usbKeyboard.enqueueKeyReport(0x00, [0x04]); // 'A'
	suite.hidusb.pollInterruptIn('usb-hid-keyboard');
	const keyPackets = suite.kbdclass.readPackets(4);
	assert.equal(keyPackets.length, 1);
	assert.equal(keyPackets[0].makeCode, 0x1e);
	assert.equal(keyPackets[0].flags, KeyFlags.KEY_MAKE);
});

test('USB hubs, host controllers, URBs, usbccgp, and usbstor SCSI Bulk-Only Transport', () => {
	const suite = createInputUsbAudioDriverSuite();

	// Enumerate xHCI root hub ports via usbhub3.sys IOCTL
	const hubInfo = suite.dispatchIrp('usbhub3.sys', {
		majorFunction: 'IRP_MJ_DEVICE_CONTROL',
		ioctl: UsbIoctl.IOCTL_USB_GET_NODE_INFORMATION,
	});
	assert.equal(hubInfo.status, NtStatus.STATUS_SUCCESS);
	assert.equal(hubInfo.output.numberOfPorts, 8);
	const connected = hubInfo.output.ports.filter((p) => p.connected);
	assert.equal(connected.length, 3);

	// Submit URB_FUNCTION_GET_DESCRIPTOR_FROM_DEVICE via IRP
	const descIrp = suite.dispatchIrp('usbxhci.sys', {
		majorFunction: 'IRP_MJ_INTERNAL_DEVICE_CONTROL',
		ioctl: UsbIoctl.IOCTL_INTERNAL_USB_SUBMIT_URB,
		inputBuffer: {
			function: UrbFunction.URB_FUNCTION_GET_DESCRIPTOR_FROM_DEVICE,
			deviceAddress: suite.usbTabletAddress,
			descriptorType: UsbDescriptorType.DEVICE,
		},
	});
	assert.equal(descIrp.status, NtStatus.STATUS_SUCCESS);
	assert.equal(descIrp.output.status, UsbStatus.USBD_STATUS_SUCCESS);
	assert.equal(descIrp.output.descriptor.productName, 'vibeOS USB HID Absolute Tablet');

	// Submit URB_FUNCTION_CONTROL_TRANSFER (GET_MAX_LUN on mass storage)
	const ctrlRes = suite.usbxhci.submitUrb({
		function: UrbFunction.URB_FUNCTION_CONTROL_TRANSFER,
		deviceAddress: suite.usbMassStorageAddress,
		setupPacket: { bmRequestType: 0xa1, bRequest: 0xfe, wValue: 0, wIndex: 0, wLength: 1 },
	});
	assert.equal(ctrlRes.status, UsbStatus.USBD_STATUS_SUCCESS);
	assert.equal(ctrlRes.transferBuffer[0], 0);

	// usbstor.sys SCSI INQUIRY, READ CAPACITY, WRITE(10), READ(10)
	const inq = suite.usbstor.inquiry();
	assert.ok(inq);
	assert.equal(inq.vendor, 'vibeOS');
	assert.equal(inq.removable, true);

	const cap = suite.usbstor.readCapacity();
	assert.ok(cap);
	assert.equal(cap.blockSize, 512);
	assert.equal(cap.lastLba, 255);

	const payload = new Uint8Array(512);
	payload.set(new TextEncoder().encode('VIBEOS_USB_STORAGE_OK'));
	assert.equal(suite.usbstor.writeSectors(4, payload), true);
	const readBack = suite.usbstor.readSectors(4, 1);
	assert.ok(readBack);
	assert.equal(
		new TextDecoder().decode(readBack.subarray(0, 21)),
		'VIBEOS_USB_STORAGE_OK',
	);

	// usbccgp.sys child PDO enumeration
	const children = suite.usbccgp.enumerateChildInterfaces(suite.usbMassStorage);
	assert.equal(children.length, 1);
	assert.equal(children[0].classCode, 0x08);
});

test('audio PCM ring buffer, KSPROPERTY_AUDIO_*, Web Audio pull hook, and hardware audio drivers', () => {
	const suite = createInputUsbAudioDriverSuite({ sampleRate: 48000, audioFormat: 'float32' });

	// Switch sample rate to 44100 via ksthunk.sys -> ks.sys -> portcls.sys
	const setRate = suite.dispatchIrp('ksthunk.sys', {
		majorFunction: 'IRP_MJ_DEVICE_CONTROL',
		ioctl: KsIoctl.IOCTL_KS_PROPERTY,
		inputBuffer: {
			propertySet: 'KSPROPSETID_Audio',
			propertyId: KsPropertyAudio.KSPROPERTY_AUDIO_SAMPLING_RATE,
			flags: 'set',
			value: 44100,
		},
	});
	assert.equal(setRate.status, NtStatus.STATUS_SUCCESS);
	assert.equal(suite.portcls.pcmBuffer.sampleRate, 44100);
	assert.equal(suite.ksthunk.thunkedCount, 1);

	// Write stereo 16-bit PCM via sb16.sys and pull through Web Audio callback
	const pcm16 = new Int16Array([16384, -16384, 8192, -8192]);
	assert.equal(suite.sb16.writeDmaPcm16(pcm16), 2);

	const pull = suite.portcls.createWebAudioPullCallback();
	const left = new Float32Array(4);
	const right = new Float32Array(4);
	const pulled = pull(left, right);
	assert.equal(pulled, 2);
	assert.ok(Math.abs(left[0] - 0.5) < 0.001);
	assert.ok(Math.abs(right[0] + 0.5) < 0.001);
	assert.equal(left[2], 0); // underrun zero-filled
	assert.equal(right[3], 0);

	// Test KSPROPERTY_AUDIO_MUTE via ks.sys
	suite.dispatchIrp('ks.sys', {
		majorFunction: 'IRP_MJ_DEVICE_CONTROL',
		ioctl: KsIoctl.IOCTL_KS_PROPERTY,
		inputBuffer: {
			propertySet: 'KSPROPSETID_Audio',
			propertyId: KsPropertyAudio.KSPROPERTY_AUDIO_MUTE,
			flags: 'set',
			value: true,
		},
	});
	suite.portcls.writePcm(new Float32Array([0.8, -0.8]));
	const mutedL = new Float32Array(1);
	const mutedR = new Float32Array(1);
	pull(mutedL, mutedR);
	assert.equal(mutedL[0], 0);
	assert.equal(mutedR[0], 0);

	// Unmute and set volume via KSPROPERTY_AUDIO_VOLUMELEVEL (-6 dB approx 0.5 linear)
	suite.dispatchIrp('ks.sys', {
		majorFunction: 'IRP_MJ_DEVICE_CONTROL',
		ioctl: KsIoctl.IOCTL_KS_PROPERTY,
		inputBuffer: {
			propertySet: 'KSPROPSETID_Audio',
			propertyId: KsPropertyAudio.KSPROPERTY_AUDIO_MUTE,
			flags: 'set',
			value: false,
		},
	});
	suite.dispatchIrp('ks.sys', {
		majorFunction: 'IRP_MJ_DEVICE_CONTROL',
		ioctl: KsIoctl.IOCTL_KS_PROPERTY,
		inputBuffer: {
			propertySet: 'KSPROPSETID_Audio',
			propertyId: KsPropertyAudio.KSPROPERTY_AUDIO_VOLUMELEVEL,
			flags: 'set',
			value: Math.round(-6.0206 * 65536),
		},
	});
	suite.es1371.submitPcm(new Float32Array([1.0, -1.0]));
	const volL = new Float32Array(1);
	const volR = new Float32Array(1);
	pull(volL, volR);
	assert.ok(Math.abs(volL[0] - 0.5) < 0.02);
	assert.ok(Math.abs(volR[0] + 0.5) < 0.02);

	// Verify HDAudio codec verb, AC97, DRMK, WdmAud, and SysAudio
	assert.equal(suite.hdaudio.getCodecVendorId(), 0x10ec0892);
	suite.ac97intc.writeMixerRegister(0x2c, 48000);
	assert.equal(suite.portcls.pcmBuffer.sampleRate, 48000);
	const drm = suite.drmk.createContentMixed([]);
	assert.equal(drm.rights.copyProtect, false);
	assert.equal(suite.drmk.destroyContent(drm.contentId), true);
	assert.equal(suite.wdmaud.getWaveOutDeviceCaps().channels, 2);
	assert.ok(suite.sysaudio.getAudioGraph().miniports.includes('hdaudio.sys'));
});

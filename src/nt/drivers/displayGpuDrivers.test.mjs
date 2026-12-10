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
	DISPLAY_GPU_DRIVERS,
	DirtyRectTracker,
	RgbaFramebuffer,
	Rop3,
	VideoIoctl,
	blitRgbaFast,
	createDisplayGpuDriverSuite,
	packRgba32,
} = await import('./displayGpuDrivers.ts');

const { NtStatus } = await import('../types.ts');

test('DISPLAY_GPU_DRIVERS catalog lists all 23 Win16/Win9x, XDDM, and WDDM drivers', () => {
	const expected = [
		'vga.drv',
		'supervga.drv',
		'svga256.drv',
		's3.drv',
		'cirrus.drv',
		'vdd.vxd',
		'vflatd.vxd',
		'ddraw.vxd',
		'videoprt.sys',
		'vga.sys',
		'vgapnp.sys',
		'vbe.sys',
		'framebuf.dll',
		'vboxvideo.sys',
		'vmx_svga.sys',
		'dxg.sys',
		'dxgkrnl.sys',
		'dxgmms1.sys',
		'dxgmms2.sys',
		'BasicDisplay.sys',
		'BasicRender.sys',
		'VBoxWddm.sys',
		'vgpu_wddm.sys',
	];

	assert.equal(DISPLAY_GPU_DRIVERS.length, expected.length);

	const suite = createDisplayGpuDriverSuite();
	for (const name of expected) {
		assert.ok(suite.getDescriptor(name), `missing descriptor for ${name}`);
		assert.ok(suite.getDriver(name), `missing instance for ${name}`);
		assert.ok(suite.getDriver(name.toUpperCase()), `case-insensitive lookup failed for ${name}`);
	}

	assert.equal(suite.selectDriversForWindows('1.0').era, 'win16');
	assert.equal(suite.selectDriversForWindows('98').era, 'win9x');
	assert.equal(suite.selectDriversForWindows('XP').era, 'nt-xddm');
	assert.equal(suite.selectDriversForWindows('7').era, 'wddm');
	assert.equal(suite.wddm.dxgkrnl.getMemoryManager().name, 'dxgmms1.sys');
	assert.equal(suite.selectDriversForWindows('11').era, 'wddm');
	assert.equal(suite.wddm.dxgkrnl.getMemoryManager().name, 'dxgmms2.sys');
});

test('Win16 / Win9x drivers: mode setting, palette, linear framebuffer, ROP3 BitBlt, hardware cursor', () => {
	const suite = createDisplayGpuDriverSuite();
	const { vgaDrv, supervgaDrv, svga256Drv, s3Drv, cirrusDrv } = suite.win16;

	// vga.drv 4bpp planar mode + palette update
	const vgaMode = vgaDrv.enable(0x12);
	assert.equal(vgaMode.width, 640);
	assert.equal(vgaMode.height, 480);
	assert.equal(vgaMode.bpp, 4);
	vgaDrv.setPaletteEntries(1, [{ r: 0x12, g: 0x34, b: 0x56 }]);
	vgaDrv.writeLinearPixel(10, 20, 1);
	assert.deepEqual(vgaDrv.scanout.getPixel(10, 20), [0x12, 0x34, 0x56, 255]);

	// supervga.drv 800x600 mode
	const svgaMode = supervgaDrv.enable(0x103);
	assert.equal(svgaMode.width, 800);
	assert.equal(svgaMode.height, 600);
	assert.equal(svgaMode.bpp, 8);

	// svga256.drv 1024x768 8bpp palette flush
	svga256Drv.enable(0x105);
	svga256Drv.setPaletteEntries(42, [{ r: 200, g: 100, b: 50 }]);
	svga256Drv.writeLinearPixel(5, 5, 42);
	assert.deepEqual(svga256Drv.scanout.getPixel(5, 5), [200, 100, 50, 255]);
	svga256Drv.setPaletteEntries(42, [{ r: 10, g: 20, b: 30 }]);
	assert.deepEqual(svga256Drv.scanout.getPixel(5, 5), [10, 20, 30, 255]);

	// s3.drv 32bpp mode + ROP3 BitBlt
	s3Drv.enable(0x118);
	assert.equal(s3Drv.accelerated2d, true);
	s3Drv.bitBlt(0, 0, 16, 16, null, 0, 0, Rop3.PATCOPY, packRgba32(10, 20, 30, 255));
	assert.deepEqual(s3Drv.scanout.getPixel(4, 4), [10, 20, 30, 255]);
	s3Drv.bitBlt(0, 0, 16, 16, null, 0, 0, Rop3.DSTINVERT);
	assert.deepEqual(s3Drv.scanout.getPixel(4, 4), [245, 235, 225, 255]);
	s3Drv.bitBlt(32, 32, 16, 16, s3Drv.scanout, 0, 0, Rop3.SRCCOPY);
	assert.deepEqual(s3Drv.scanout.getPixel(36, 36), [245, 235, 225, 255]);

	// cirrus.drv 24bpp mode + hardware cursor
	cirrusDrv.enable(0x115);
	cirrusDrv.moveCursor(120, 240, true);
	assert.equal(cirrusDrv.cursor.getState().x, 120);
	assert.equal(cirrusDrv.cursor.getState().y, 240);
	assert.equal(cirrusDrv.cursor.getState().visible, true);
});

test('Win9x VxDs: vdd.vxd, vflatd.vxd bank switching, and ddraw.vxd surfaces/blt/flip', () => {
	const { vddVxd, vflatdVxd, ddrawVxd } = createDisplayGpuDriverSuite().win16;

	// vdd.vxd VGA port virtualization per VM
	vddVxd.createVm(2);
	vddVxd.trapPortWrite(1, 0x3d4, 0x0f);
	vddVxd.trapPortWrite(2, 0x3d4, 0xaa);
	assert.equal(vddVxd.trapPortRead(1, 0x3d4), 0x0f);
	assert.equal(vddVxd.trapPortRead(2, 0x3d4), 0xaa);
	assert.equal(vddVxd.setFocus(2), true);
	assert.equal(vddVxd.getFocusedVm(), 2);

	// vflatd.vxd linear writes crossing 64 KiB bank boundary
	const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
	vflatdVxd.writeLinear(65532, payload);
	assert.ok(vflatdVxd.getBankSwitchCount() >= 1);
	const readBack = vflatdVxd.readLinear(65532, 8);
	assert.deepEqual(Array.from(readBack), [1, 2, 3, 4, 5, 6, 7, 8]);

	// ddraw.vxd primary + backbuffer + color-keyed blit + page flip
	const primary = ddrawVxd.createSurface(64, 64, { isPrimary: true, withBackBuffer: true });
	assert.ok(primary.backBufferId);
	const back = ddrawVxd.getSurface(primary.backBufferId);
	assert.ok(back);
	back.framebuffer.fillRect({ x: 0, y: 0, width: 64, height: 64 }, 10, 20, 30, 255);

	const sprite = ddrawVxd.createSurface(8, 8, { colorKey: packRgba32(255, 0, 255, 255) });
	sprite.framebuffer.fillRect({ x: 0, y: 0, width: 8, height: 8 }, 255, 0, 255, 255);
	sprite.framebuffer.setPixel(2, 2, 0, 255, 0, 255);

	ddrawVxd.blt(back.id, 10, 10, sprite.id, { x: 0, y: 0, width: 8, height: 8 }, { useColorKey: true });
	assert.deepEqual(back.framebuffer.getPixel(10, 10), [10, 20, 30, 255]);
	assert.deepEqual(back.framebuffer.getPixel(12, 12), [0, 255, 0, 255]);

	assert.equal(ddrawVxd.flip(primary.id), true);
	assert.deepEqual(primary.framebuffer.getPixel(12, 12), [0, 255, 0, 255]);
	assert.equal(ddrawVxd.waitForVerticalBlank(), 2);
});

test('NT XDDM drivers: videoprt.sys IOCTLs, vga/vgapnp/vbe/vboxvideo/vmx_svga, framebuf.dll, dxg.sys', () => {
	const { videoPort, vbeSys, vboxvideoSys, vmxSvgaSys, framebufDll, dxgSys } =
		createDisplayGpuDriverSuite().xddm;

	// IOCTL_VIDEO_QUERY_NUM_AVAIL_MODES & IOCTL_VIDEO_QUERY_AVAIL_MODES
	const numRes = videoPort.deviceIoControl('vbe.sys', VideoIoctl.IOCTL_VIDEO_QUERY_NUM_AVAIL_MODES);
	assert.equal(numRes.status, NtStatus.STATUS_SUCCESS);
	assert.ok(numRes.data.numModes >= 7);

	const modesRes = videoPort.deviceIoControl('vbe.sys', VideoIoctl.IOCTL_VIDEO_QUERY_AVAIL_MODES);
	assert.equal(modesRes.status, NtStatus.STATUS_SUCCESS);
	assert.equal(modesRes.data.length, numRes.data.numModes);

	// IOCTL_VIDEO_SET_CURRENT_MODE to 1920x1080x32
	const mode1080 = modesRes.data.find((m) => m.visScreenWidth === 1920 && m.visScreenHeight === 1080);
	assert.ok(mode1080);
	const setRes = videoPort.deviceIoControl('vbe.sys', VideoIoctl.IOCTL_VIDEO_SET_CURRENT_MODE, {
		requestedMode: mode1080.modeIndex,
	});
	assert.equal(setRes.status, NtStatus.STATUS_SUCCESS);
	assert.equal(vbeSys.getCurrentMode().visScreenWidth, 1920);

	// IOCTL_VIDEO_MAP_VIDEO_MEMORY
	const mapRes = videoPort.deviceIoControl('vbe.sys', VideoIoctl.IOCTL_VIDEO_MAP_VIDEO_MEMORY);
	assert.equal(mapRes.status, NtStatus.STATUS_SUCCESS);
	assert.equal(mapRes.data.rgba.width, 1920);
	assert.equal(vbeSys.isMemoryMapped(), true);

	// IOCTL_VIDEO_SET_POINTER_POSITION & IOCTL_VIDEO_SET_POINTER_ATTR
	const ptrPixels = new Uint8Array(16 * 16 * 4);
	ptrPixels.fill(255);
	assert.equal(
		videoPort.deviceIoControl('vbe.sys', VideoIoctl.IOCTL_VIDEO_SET_POINTER_ATTR, {
			flags: 0x04,
			width: 16,
			height: 16,
			widthInBytes: 64,
			enable: true,
			column: 333,
			row: 444,
			xHot: 2,
			yHot: 3,
			pixels: ptrPixels,
		}).status,
		NtStatus.STATUS_SUCCESS,
	);
	assert.equal(
		videoPort.deviceIoControl('vbe.sys', VideoIoctl.IOCTL_VIDEO_SET_POINTER_POSITION, {
			column: 512,
			row: 256,
		}).status,
		NtStatus.STATUS_SUCCESS,
	);
	const qPos = videoPort.deviceIoControl('vbe.sys', VideoIoctl.IOCTL_VIDEO_QUERY_POINTER_POSITION);
	assert.deepEqual(qPos.data, { column: 512, row: 256 });

	// IOCTL_VIDEO_SET_COLOR_REGISTERS on vgapnp.sys
	assert.equal(
		videoPort.deviceIoControl('vgapnp.sys', VideoIoctl.IOCTL_VIDEO_SET_COLOR_REGISTERS, {
			firstEntry: 3,
			entries: [{ r: 11, g: 22, b: 33 }],
		}).status,
		NtStatus.STATUS_SUCCESS,
	);
	assert.deepEqual(videoPort.getMiniport('vgapnp.sys').getPaletteEntry(3), { r: 11, g: 22, b: 33 });

	// framebuf.dll GDI path over vboxvideo.sys with dynamic resize mode
	const dynMode = vboxvideoSys.addDynamicMode(1720, 960, 32, 60);
	assert.ok(dynMode);
	assert.equal(framebufDll.drvEnablePDEV('vboxvideo.sys', dynMode.modeIndex).status, NtStatus.STATUS_SUCCESS);
	assert.equal(framebufDll.drvEnableSurface().status, NtStatus.STATUS_SUCCESS);
	framebufDll.drvBitBlt(10, 10, 20, 20, null, 0, 0, Rop3.PATCOPY, packRgba32(100, 150, 200, 255));
	assert.deepEqual(framebufDll.getSurface().getPixel(15, 15), [100, 150, 200, 255]);

	// vmx_svga.sys FIFO command log
	vmxSvgaSys.submitSvgaFifoCommand('SVGA_CMD_UPDATE', { x: 0, y: 0, width: 64, height: 64 });
	assert.equal(vmxSvgaSys.getSvgaFifoLog().length, 1);

	// dxg.sys DirectDraw kernel surface
	assert.equal(dxgSys.ddCreateDirectDrawObject(), 1);
	const ddPrimary = dxgSys.ddCreateSurface(32, 32, { isPrimary: true, withBackBuffer: true });
	assert.equal(dxgSys.ddFlip(ddPrimary.id), true);
});

test('WDDM drivers: VidPN 640x480..3840x2160 @ 60/120Hz, allocations, contexts, SubmitCommand, Present hooks, VSync, 1:1 cursor', async () => {
	const { dxgkrnl, dxgmms1, dxgmms2, basicDisplay, basicRender, vgpuWddm } =
		createDisplayGpuDriverSuite().wddm;

	// VidPN enumeration covers 640x480 through 3840x2160 at 60Hz and 120Hz
	const modes = dxgkrnl.enumerateVidPnModes('vgpu_wddm.sys');
	assert.ok(modes.some((m) => m.width === 640 && m.height === 480 && m.refreshHz === 60));
	assert.ok(modes.some((m) => m.width === 1920 && m.height === 1080 && m.refreshHz === 120));
	assert.ok(modes.some((m) => m.width === 3840 && m.height === 2160 && m.refreshHz === 60));
	assert.ok(modes.some((m) => m.width === 3840 && m.height === 2160 && m.refreshHz === 120));

	assert.equal(dxgkrnl.setVidPnMode(1280, 720, 120, 'vgpu_wddm.sys'), NtStatus.STATUS_SUCCESS);
	assert.equal(vgpuWddm.getActiveVidPnMode().refreshHz, 120);

	// dxgmms2.sys GPUVA & HAGS vs dxgmms1.sys
	assert.equal(dxgmms2.supportsGpuVa, true);
	assert.equal(dxgmms2.supportsHags, true);
	assert.equal(dxgmms1.supportsGpuVa, false);

	// BasicDisplay.sys (KMDOD) rejects 3D engine context; BasicRender.sys allows 3D render-only
	assert.equal(
		dxgkrnl.dxgkDdiCreateContext('3d', 'BasicDisplay.sys').status,
		NtStatus.STATUS_NOT_IMPLEMENTED,
	);
	assert.equal(
		dxgkrnl.dxgkDdiCreateContext('copy', 'BasicDisplay.sys').status,
		NtStatus.STATUS_SUCCESS,
	);
	assert.equal(basicDisplay.displayOnly, true);
	assert.equal(basicRender.renderOnly, true);
	const warpCtx = dxgkrnl.dxgkDdiCreateContext('3d', 'BasicRender.sys');
	assert.equal(warpCtx.status, NtStatus.STATUS_SUCCESS);

	// Create allocations + 3D context on vgpu_wddm.sys
	const srcAlloc = dxgkrnl.dxgkDdiCreateAllocation({
		width: 256,
		height: 256,
		usage: 'render-target',
	});
	assert.equal(srcAlloc.status, NtStatus.STATUS_SUCCESS);
	assert.ok(srcAlloc.allocation.gpuVirtualAddress >= 0x100000000n);

	const overlayAlloc = dxgkrnl.dxgkDdiCreateAllocation({
		width: 64,
		height: 64,
		usage: 'texture',
	});
	assert.equal(overlayAlloc.status, NtStatus.STATUS_SUCCESS);

	const ctxRes = dxgkrnl.dxgkDdiCreateContext('3d', 'vgpu_wddm.sys');
	assert.equal(ctxRes.status, NtStatus.STATUS_SUCCESS);

	// Submit GPU commands: ClearColor, FillRect, alpha-blended CopyRect, SignalFence
	const submitRes = dxgkrnl.dxgkDdiSubmitCommand(ctxRes.context.handle, [
		{ type: 'ClearColor', allocationHandle: srcAlloc.allocation.handle, r: 20, g: 40, b: 60, a: 255 },
		{
			type: 'FillRect',
			allocationHandle: overlayAlloc.allocation.handle,
			rect: { x: 0, y: 0, width: 64, height: 64 },
			r: 220,
			g: 40,
			b: 60,
			a: 128,
		},
		{
			type: 'CopyRect',
			srcAllocationHandle: overlayAlloc.allocation.handle,
			dstAllocationHandle: srcAlloc.allocation.handle,
			srcX: 0,
			srcY: 0,
			dstX: 10,
			dstY: 10,
			width: 32,
			height: 32,
			alphaBlend: true,
		},
		{ type: 'SignalFence', fenceValue: 7 },
	]);
	assert.equal(submitRes.status, NtStatus.STATUS_SUCCESS);
	assert.equal(dxgmms2.getMonitoredFence(ctxRes.context.handle), 7);

	// Verify alpha-blended pixel inside srcAlloc
	const [br, bg, bb] = srcAlloc.allocation.framebuffer.getPixel(12, 12);
	assert.ok(br > 110 && br < 130);
	assert.equal(bg, 40);
	assert.equal(bb, 60);

	// Present hooks + dirty-rect tracking
	const presented = [];
	const unsubPresent = dxgkrnl.onPresent((ev) => presented.push(ev));

	const presentRes = dxgkrnl.dxgkDdiPresent({
		contextHandle: ctxRes.context.handle,
		srcAllocationHandle: srcAlloc.allocation.handle,
		dstRect: { x: 100, y: 50, width: 256, height: 256 },
		subRects: [{ x: 10, y: 10, width: 32, height: 32 }],
	});
	assert.equal(presentRes.status, NtStatus.STATUS_SUCCESS);
	assert.equal(presented.length, 1);
	assert.equal(presented[0].driver, 'vgpu_wddm.sys');
	assert.equal(presented[0].dirtyRects.length >= 1, true);
	assert.deepEqual(vgpuWddm.scanout.getPixel(112, 62), [br, bg, bb, 255]);
	unsubPresent();

	// 1:1 zero-drift hardware cursor (DxgkDdiSetPointerShape + DxgkDdiSetPointerPosition)
	const cursorRgba = new Uint8Array(4 * 4 * 4);
	for (let i = 0; i < 16; i++) {
		cursorRgba[i * 4 + 0] = 255;
		cursorRgba[i * 4 + 1] = 255;
		cursorRgba[i * 4 + 2] = 0;
		cursorRgba[i * 4 + 3] = 255;
	}
	assert.equal(
		dxgkrnl.dxgkDdiSetPointerShape({
			vidPnSourceId: 0,
			width: 4,
			height: 4,
			xHot: 1,
			yHot: 1,
			pitch: 16,
			format: 'color-rgba',
			pixels: cursorRgba,
		}),
		NtStatus.STATUS_SUCCESS,
	);
	assert.equal(
		dxgkrnl.dxgkDdiSetPointerPosition({
			vidPnSourceId: 0,
			x: 200.9,
			y: 150.7,
			visible: true,
		}),
		NtStatus.STATUS_SUCCESS,
	);
	// Exact integer truncation with zero acceleration drift
	const curState = vgpuWddm.cursor.getState();
	assert.equal(curState.x, 200);
	assert.equal(curState.y, 150);
	assert.equal(curState.xHot, 1);
	assert.equal(curState.yHot, 1);

	const compBounds = vgpuWddm.cursor.compositeInto(vgpuWddm.scanout);
	assert.deepEqual(compBounds, { x: 199, y: 149, width: 4, height: 4 });
	assert.deepEqual(vgpuWddm.scanout.getPixel(200, 150), [255, 255, 0, 255]);

	// VSync counter & async waitForVSync()
	let vsyncSeen = 0;
	const unsubVsync = dxgkrnl.onVSync(() => {
		vsyncSeen++;
	});
	const waiter = dxgkrnl.waitForVSync();
	const vsEv = dxgkrnl.triggerVSync('vgpu_wddm.sys', 123456);
	const awaited = await waiter;
	assert.equal(vsEv.vsyncCount, 1);
	assert.equal(awaited.vsyncCount, 1);
	assert.equal(awaited.refreshHz, 120);
	assert.equal(vsyncSeen, 1);
	unsubVsync();

	// Destroy allocations frees VRAM accounting
	assert.equal(dxgkrnl.dxgkDdiDestroyAllocation(srcAlloc.allocation.handle), NtStatus.STATUS_SUCCESS);
	assert.equal(dxgkrnl.dxgkDdiDestroyAllocation(overlayAlloc.allocation.handle), NtStatus.STATUS_SUCCESS);
	assert.equal(dxgmms2.getStats().allocationCount, 0);
	assert.equal(dxgmms2.getStats().localUsedBytes, 0);
});

test('DirtyRectTracker coalescing and fast overlapping blitRgbaFast', () => {
	const tracker = new DirtyRectTracker(100, 100, 4);
	tracker.mark({ x: 10, y: 10, width: 10, height: 10 });
	tracker.mark({ x: 15, y: 15, width: 10, height: 10 });
	assert.deepEqual(tracker.peek(), [{ x: 10, y: 10, width: 15, height: 15 }]);

	// Overlapping vertical copy within the same framebuffer (dy > sy)
	const fb = new RgbaFramebuffer(32, 32);
	fb.fillRect({ x: 0, y: 0, width: 10, height: 4 }, 0, 200, 100, 255);
	fb.fillRect({ x: 0, y: 4, width: 10, height: 4 }, 200, 0, 50, 255);
	blitRgbaFast(fb, 0, 2, fb, 0, 0, 10, 8);
	assert.deepEqual(fb.getPixel(5, 2), [0, 200, 100, 255]);
	assert.deepEqual(fb.getPixel(5, 6), [200, 0, 50, 255]);
});

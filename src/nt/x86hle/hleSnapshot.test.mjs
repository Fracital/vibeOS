import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { brotliCompressSync, brotliDecompressSync, gzipSync, gunzipSync } from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { NtKernel } = await import('../ntoskrnl.ts');
const { X86HleKernel } = await import('./runner.ts');
const { TEB_ADDR, PAGE_SIZE } = await import('./memory.ts');
const {
	HLE_SNAPSHOT_MAGIC,
	HLE2_SNAPSHOT_MAGIC,
	HLE_SNAPSHOT_VERSION,
	HLE2_SNAPSHOT_VERSION,
	saveX86HleSnapshot,
	saveX86HleSnapshotBytes,
	encodeHleSnapshot,
	encodeHle2Snapshot,
	encodeHeapBlocksBinary,
	decodeHeapBlocksBinary,
	decodeHleSnapshot,
	decodeHleSnapshotFromChunks,
	restoreX86HleSnapshot,
	splitSnapshotChunks,
	joinSnapshotChunks,
	isHleSnapshotMagic,
	isHle2SnapshotMagic,
} = await import('./hleSnapshot.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user', '/etc']);

	function ensureParents(p) {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	}

	return {
		async readFile(path) {
			const b = files.get(path);
			if (!b) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
			return dec.decode(b);
		},
		async writeFile(path, data) {
			ensureParents(path);
			files.set(path, enc.encode(data));
		},
		async readFileBytes(path) {
			const b = files.get(path);
			if (!b) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
			return new Uint8Array(b);
		},
		async writeFileBytes(path, data) {
			ensureParents(path);
			files.set(path, new Uint8Array(data));
		},
		async readdir(path) {
			if (!dirs.has(path)) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
			const prefix = path === '/' ? '/' : path + '/';
			const names = new Set();
			for (const d of dirs) {
				if (d !== path && d.startsWith(prefix)) {
					const seg = d.slice(prefix.length).split('/')[0];
					if (seg) names.add(seg);
				}
			}
			for (const f of files.keys()) {
				if (f.startsWith(prefix)) {
					const seg = f.slice(prefix.length).split('/')[0];
					if (seg) names.add(seg);
				}
			}
			return [...names];
		},
		async mkdir(path, opts) {
			if (opts?.recursive) ensureParents(path);
			dirs.add(path);
		},
		async rm(path) {
			files.delete(path);
			dirs.delete(path);
		},
		async unlink(path) {
			files.delete(path);
		},
		async stat(path) {
			if (dirs.has(path)) return { size: 0, isDirectory: true, isFile: false, mtime: Date.now() };
			const b = files.get(path);
			if (b) return { size: b.byteLength, isDirectory: false, isFile: true, mtime: Date.now() };
			throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
		},
		async exists(path) {
			return files.has(path) || dirs.has(path);
		},
	};
}

async function makeKernel(commandLine = 'C:\\Apps\\Studio\\RobloxStudioBeta.exe') {
	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	return new X86HleKernel({
		kernel: nt,
		commandLine,
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
	});
}

test('hleSnapshot round-trips sparse RAM, CPU regs, threads, import thunks, handles, named pipe, and painted window framebuffer', async () => {
	const k1 = await makeKernel();

	// 1. CPU registers, x87, MMX, XMM, segments.
	k1.cpu.regs[0] = 0x1122_3344; // EAX
	k1.cpu.regs[1] = 0x5566_7788; // ECX
	k1.cpu.regs[2] = 0x99aa_bbcc; // EDX
	k1.cpu.regs[3] = 0x0000_0042; // EBX
	k1.cpu.regs[4] = 0x001f_e800; // ESP
	k1.cpu.regs[5] = 0x001f_e840; // EBP
	k1.cpu.regs[6] = 0xdead_beef; // ESI
	k1.cpu.regs[7] = 0xcafe_babe; // EDI
	k1.cpu.eip = 0x0040_2000;
	k1.cpu.eflags = 0x0000_0246;
	k1.cpu.segs[4] = 0x003b;
	k1.cpu.st[0] = 3.141592653589793;
	k1.cpu.fpuTop = 5;
	k1.cpu.mxcsr = 0x1fa0;
	k1.cpu.mmU8[0] = 0xaa;
	k1.cpu.mmU8[7] = 0x55;
	k1.cpu.xmmU8[0] = 0x12;
	k1.cpu.xmmU8[15] = 0xef;

	// 2. Sparse RAM pages (including real x86 code for resume test).
	const codeAddr = 0x0040_2000;
	// 01 d8 = add eax, ebx; 41 = inc ecx; 90 = nop
	k1.mem.writeU8(codeAddr + 0, 0x01);
	k1.mem.writeU8(codeAddr + 1, 0xd8);
	k1.mem.writeU8(codeAddr + 2, 0x41);
	k1.mem.writeU8(codeAddr + 3, 0x90);
	k1.mem.writeU32(TEB_ADDR + 0x34, 123); // lastError
	const highDataAddr = 0x00c0_5004;
	k1.mem.writeU32(highDataAddr, 0xfeed_face);

	// 3. ImportTable thunk map.
	const t1 = k1.imports.register('kernel32.dll', 'GetCurrentProcessId');
	const t2 = k1.imports.register('user32.dll', 'CreateWindowExW');
	const t3 = k1.imports.register('ws2_32.dll', '#115', 115);

	// 4. Secondary thread + named event + TLS.
	const mainThread = k1.threads.getThreadByTid(k1.threads.mainTid);
	assert.ok(mainThread);
	mainThread.tls.set(3, 0x0088_1234);
	const created = k1.threads.createThread(0x0040_3000, 0x0000_0007, 0, 0x4 /* CREATE_SUSPENDED */);
	const eventHandle = k1.threads.createEvent(true, true, 'RBX_TEST_EVENT');
	k1.threads.futex[0] = 77;

	// 5. Win32 handles, env, loaded modules, and painted window framebuffer.
	k1.win32.env.set('ROBLOX_TEST', 'yes');
	k1.win32.loadedModules.set('qt5core.dll', 0x6200_0000);
	k1.win32.moduleNamesByHandle.set(0x6200_0000, 'qt5core.dll');

	const win32Int = k1.win32;
	const hwnd = 0x0002_0004;
	const width = 4;
	const height = 2;
	const rgba = new Uint8ClampedArray(width * height * 4);
	for (let i = 0; i < rgba.length; i += 4) {
		rgba[i] = 0x20 + i;
		rgba[i + 1] = 0x40;
		rgba[i + 2] = 0x80;
		rgba[i + 3] = 0xff;
	}
	const u32 = new Uint32Array(rgba.buffer);
	win32Int.windows.set(hwnd, {
		hwnd,
		parentHwnd: 0,
		ownerHwnd: 0,
		className: 'Qt5QWindowIcon',
		text: 'Roblox Studio',
		style: 0x10cf_0000,
		exStyle: 0,
		x: 10,
		y: 20,
		width,
		height,
		visible: true,
		enabled: true,
		children: [],
		surface: { width, height, rgba, u32, dirty: false },
	});
	win32Int.activeHwnd = hwnd;
	win32Int.focusHwnd = hwnd;

	// 6. Named pipe state (\\.\pipe\RBX_STUDIO_NS-1200).
	const pipeName = '\\\\.\\pipe\\RBX_STUDIO_NS-1200';
	const pipeServer = k1.win32.pipes.createNamedPipe(pipeName, 3, 0, 1, 4096, 4096, 0);
	assert.notEqual(pipeServer, 0xffff_ffff);
	assert.equal(k1.win32.pipes.findListeningNamedPipe(/^RBX_STUDIO_NS-\d+$/i), 'rbx_studio_ns-1200');

	// Save + encode + compress (gzip) + chunk + rejoin + decode + restore.
	const rawBytes = saveX86HleSnapshotBytes(k1, {
		appId: 'roblox-studio',
		stage: 'menu',
		codec: 'gzip',
		compress: (b) => new Uint8Array(gzipSync(b)),
	});
	assert.equal(isHleSnapshotMagic(rawBytes), false);

	const { manifest, chunks } = splitSnapshotChunks(rawBytes, {
		maxChunkBytes: 4096,
		baseName: 'studio-menu.hle1.gz',
		appId: 'roblox-studio',
		stage: 'menu',
		codec: 'gzip',
	});
	assert.equal(manifest.format, 'HLE1');
	assert.equal(manifest.version, HLE_SNAPSHOT_VERSION);
	assert.ok(chunks.length >= 1);

	const rejoined = joinSnapshotChunks(chunks.map((c) => c.bytes));
	const decoded = decodeHleSnapshot(rejoined, { decompress: (b) => new Uint8Array(gunzipSync(b)) });
	assert.equal(decoded.header.appId, 'roblox-studio');
	assert.equal(decoded.header.stage, 'menu');
	assert.equal(decoded.header.windowTitle, 'Roblox Studio');

	const k2 = await makeKernel('C:\\placeholder.exe');
	let fbCallback = null;
	k2.win32.callbacks.onFramebufferUpdate = (cbHwnd, cbW, cbH, cbRgba) => {
		fbCallback = { hwnd: cbHwnd, width: cbW, height: cbH, rgba: new Uint8Array(cbRgba) };
	};

	const t0 = performance.now();
	restoreX86HleSnapshot(k2, decoded);
	const restoreMs = performance.now() - t0;
	assert.ok(restoreMs < 2000, `restore took ${restoreMs}ms (expected < 2000ms)`);

	// Verify CPU state.
	assert.equal(k2.cpu.regs[0], 0x1122_3344);
	assert.equal(k2.cpu.regs[1], 0x5566_7788);
	assert.equal(k2.cpu.regs[2], 0x99aa_bbcc);
	assert.equal(k2.cpu.regs[3], 0x0000_0042);
	assert.equal(k2.cpu.regs[4], 0x001f_e800);
	assert.equal(k2.cpu.regs[7], 0xcafe_babe);
	assert.equal(k2.cpu.eip, codeAddr);
	assert.equal(k2.cpu.eflags, 0x0000_0246);
	assert.equal(k2.cpu.segs[4], 0x003b);
	assert.equal(k2.cpu.st[0], 3.141592653589793);
	assert.equal(k2.cpu.fpuTop, 5);
	assert.equal(k2.cpu.mxcsr, 0x1fa0);
	assert.equal(k2.cpu.mmU8[0], 0xaa);
	assert.equal(k2.cpu.mmU8[7], 0x55);
	assert.equal(k2.cpu.xmmU8[0], 0x12);
	assert.equal(k2.cpu.xmmU8[15], 0xef);

	// Verify RAM + lastError.
	assert.equal(k2.mem.readU32(highDataAddr), 0xfeed_face);
	assert.equal(k2.mem.readU32(TEB_ADDR + 0x34), 123);

	// Verify ImportTable thunk map.
	assert.equal(k2.imports.getThunkCount(), 3);
	assert.equal(k2.imports.resolve(t1.thunkAddr)?.funcName, 'GetCurrentProcessId');
	assert.equal(k2.imports.resolve(t2.thunkAddr)?.funcName, 'CreateWindowExW');
	assert.equal(k2.imports.resolve(t3.thunkAddr)?.ordinal, 115);

	// Verify threads, TLS, futex, and named event.
	assert.equal(k2.threads.getThreadByTid(k1.threads.mainTid)?.tls.get(3), 0x0088_1234);
	const restoredThread = k2.threads.getThreadByTid(created.tid);
	assert.ok(restoredThread);
	assert.equal(restoredThread.startAddr, 0x0040_3000);
	assert.equal(restoredThread.suspended, true);
	assert.equal(k2.threads.futex[0], 77);
	assert.ok(eventHandle);

	// Verify Win32 handles, env, loaded modules, and painted framebuffer.
	assert.equal(k2.win32.env.get('ROBLOX_TEST'), 'yes');
	assert.equal(k2.win32.loadedModules.get('qt5core.dll'), 0x6200_0000);
	assert.ok(fbCallback);
	assert.equal(fbCallback.hwnd, hwnd);
	assert.equal(fbCallback.width, width);
	assert.equal(fbCallback.height, height);
	assert.deepEqual(Array.from(fbCallback.rgba), Array.from(rgba));

	// Verify named pipe \\.\pipe\RBX_STUDIO_NS-1200 survived restore.
	assert.equal(k2.win32.pipes.findListeningNamedPipe(/^RBX_STUDIO_NS-\d+$/i), 'rbx_studio_ns-1200');
	assert.equal(k2.win32.pipes.isPipeOrDeviceHandle(pipeServer), true);

	// Verify restored CPU resumes execution cleanly from EIP.
	const step1 = k2.cpu.step();
	assert.equal(step1.kind, 'ok');
	assert.equal(k2.cpu.regs[0], (0x1122_3344 + 0x0000_0042) >>> 0);
	const step2 = k2.cpu.step();
	assert.equal(step2.kind, 'ok');
	assert.equal(k2.cpu.regs[1], 0x5566_7789);
	assert.equal(k2.cpu.eip, codeAddr + 3);
});

test('hleSnapshot supports brotli compression and magic detection', async () => {
	const k1 = await makeKernel('C:\\app.exe');
	const snap = saveX86HleSnapshot(k1, { appId: 'demo', stage: 'running', codec: 'brotli' });
	const raw = encodeHleSnapshot(snap);
	assert.equal(isHleSnapshotMagic(raw), true);
	assert.equal(dec.decode(raw.subarray(0, 8)), HLE_SNAPSHOT_MAGIC);

	const compressed = new Uint8Array(brotliCompressSync(raw));
	assert.equal(isHleSnapshotMagic(compressed), false);
	assert.throws(() => decodeHleSnapshot(compressed), /options\.decompress/);

	const decoded = decodeHleSnapshot(compressed, {
		decompress: (b) => new Uint8Array(brotliDecompressSync(b)),
	});
	assert.equal(decoded.header.appId, 'demo');
	assert.equal(decoded.header.codec, 'brotli');
	assert.ok(decoded.pageBlob.byteLength >= PAGE_SIZE);
});

test('hleSnapshot restores ByteRingBuffer and PipeChannel prototypes into an empty X86HleKernel', async () => {
	const k1 = await makeKernel();
	const pipeName = '\\\\.\\pipe\\RBX_STUDIO_NS-1200';
	const serverHandle = k1.win32.pipes.createNamedPipe(pipeName, 3, 0, 1, 4096, 4096, 0);
	assert.notEqual(serverHandle, 0xffff_ffff);

	const rawBytes = saveX86HleSnapshotBytes(k1, {
		appId: 'roblox-studio',
		stage: 'pipe-proto',
		codec: 'none',
	});
	const decoded = decodeHleSnapshot(rawBytes);

	const k2 = await makeKernel('C:\\placeholder.exe');
	assert.equal(k2.win32.pipes.findListeningNamedPipe(/^RBX_STUDIO_NS-\d+$/i), null);
	restoreX86HleSnapshot(k2, decoded);

	const payload = enc.encode('roblox-studio://test');
	const writeRes = k2.win32.pipes.writeToNamedPipeAsClient(pipeName, payload, { closeAfterWrite: false });
	assert.equal(writeRes.ok, true);
	assert.equal(writeRes.bytesWritten, payload.byteLength);

	const readRes = k2.win32.pipes.readHandle(serverHandle, 128);
	assert.equal(readRes.ok, true);
	assert.deepEqual(Array.from(readRes.data), Array.from(payload));
});

test('decodeHleSnapshotFromChunks restores bit-identical RAM and bitmaps across arbitrary chunk boundaries', async () => {
	const k1 = await makeKernel('C:\\chunked.exe');
	const addrA = 0x0050_1000;
	const addrB = 0x0050_5000;
	k1.mem.writeU32(addrA, 0x1234_abcd);
	k1.mem.writeU32(addrB, 0xdead_beef);
	k1.cpu.regs[0] = 0x7788_99aa;

	const rawBytes = saveX86HleSnapshotBytes(k1, {
		appId: 'chunked-test',
		stage: 'running',
		codec: 'none',
	});

	// Split at awkward non-page-aligned boundaries (1733 bytes) so header, pageBlob, and bitmapBlob all span chunks.
	const chunks = [];
	for (let off = 0; off < rawBytes.byteLength; off += 1733) {
		chunks.push(rawBytes.slice(off, Math.min(rawBytes.byteLength, off + 1733)));
	}
	assert.ok(chunks.length > 5);

	const decoded = decodeHleSnapshotFromChunks(chunks);
	assert.ok(Array.isArray(decoded.pageChunks) && decoded.pageChunks.length > 1);
	assert.equal(decoded.pageBlob.byteLength, 0);

	const k2 = await makeKernel('C:\\placeholder.exe');
	restoreX86HleSnapshot(k2, decoded);
	assert.equal(k2.mem.readU32(addrA), 0x1234_abcd);
	assert.equal(k2.mem.readU32(addrB), 0xdead_beef);
	assert.equal(k2.cpu.regs[0], 0x7788_99aa);
});

test('synthetic HLE module handles do not collide with real PE DLLs at 0x10000000 after snapshot restore', async () => {
	const k1 = await makeKernel('C:\\studio.exe');
	// Simulate a real PE DLL mapped at the standard 0x1000_0000 ImageBase (e.g. libfbxsdk.dll)
	// that does not export Direct3DCreate9.
	const realDllBase = 0x1000_0000;
	k1.win32.loadedModules.set('libfbxsdk.dll', realDllBase);
	k1.win32.moduleNamesByHandle.set(realDllBase, 'libfbxsdk.dll');

	const rawBytes = saveX86HleSnapshotBytes(k1, {
		appId: 'handle-collision-test',
		stage: 'running',
		codec: 'none',
	});
	const decoded = decodeHleSnapshot(rawBytes);

	const k2 = await makeKernel('C:\\studio.exe');
	restoreX86HleSnapshot(k2, decoded);
	k2.moduleLoader.registerExistingModule('libfbxsdk.dll', {
		loadBase: realDllBase,
		sizeOfImage: 0x0010_0000,
		entryPoint: realDllBase + 0x1000,
		stackTop: 0,
		stackLimit: 0,
		relocationsApplied: 0,
		resolvedImports: [],
		info: {
			eLfanew: 0x80,
			machine: 0x14c,
			machineName: 'i386 (x86)',
			numberOfSections: 0,
			timeDateStamp: 0,
			characteristics: 0x2102,
			isDll: true,
			isExecutable: true,
			isPe32Plus: false,
			entryPointRva: 0x1000,
			imageBase: BigInt(realDllBase),
			sectionAlignment: 0x1000,
			fileAlignment: 0x200,
			majorOsVersion: 6,
			minorOsVersion: 0,
			sizeOfImage: 0x0010_0000,
			sizeOfHeaders: 0x400,
			subsystem: 2,
			subsystemName: 'WINDOWS_GUI',
			dllCharacteristics: 0,
			dataDirectories: [],
			sections: [],
			imports: [],
		},
	});

	// Call LoadLibraryA("d3d9.dll") and GetProcAddress(hMod, "Direct3DCreate9") via HLE dispatch.
	const strDll = 0x0050_0100;
	const strProc = 0x0050_0140;
	k2.mem.writeCString(strDll, 'd3d9.dll');
	k2.mem.writeCString(strProc, 'Direct3DCreate9');

	const loadLibThunk = k2.imports.register('kernel32.dll', 'LoadLibraryA').thunkAddr;
	const getProcThunk = k2.imports.register('kernel32.dll', 'GetProcAddress').thunkAddr;

	k2.cpu.regs[4] = 0x001f_e000;
	k2.mem.writeU32(k2.cpu.regs[4], 0x0040_1234);
	k2.mem.writeU32(k2.cpu.regs[4] + 4, strDll);
	await k2.win32.dispatch(k2.cpu, loadLibThunk);
	const hD3d9 = k2.cpu.regs[0] >>> 0;
	assert.notEqual(hD3d9, 0);
	assert.notEqual(hD3d9, realDllBase);

	k2.cpu.regs[4] = 0x001f_e000;
	k2.mem.writeU32(k2.cpu.regs[4], 0x0040_1238);
	k2.mem.writeU32(k2.cpu.regs[4] + 4, hD3d9);
	k2.mem.writeU32(k2.cpu.regs[4] + 8, strProc);
	await k2.win32.dispatch(k2.cpu, getProcThunk);
	const pDirect3DCreate9 = k2.cpu.regs[0] >>> 0;
	assert.notEqual(pDirect3DCreate9, 0);
	const resolved = k2.imports.resolve(pDirect3DCreate9);
	assert.equal(resolved?.dllName.toLowerCase(), 'd3d9.dll');
	assert.equal(resolved?.funcName, 'Direct3DCreate9');
});

test('hleSnapshot base64-encodes committedBits and RLE-encodes pageIndices with full round-trip fidelity', async () => {
	const k1 = await makeKernel('C:\\compact.exe');
	const vBase = 0x0300_0000;
	const vBits = new Uint32Array([0x0000_00ff, 0xdead_beef, 0x8000_0001]);
	const iBase = 0x0400_0000;
	const iBits = new Uint32Array([0x1234_5678, 0xffff_0000]);
	const plainBase = 0x0500_0000;

	k1.mem.virtualBlocks.set(vBase, {
		base: vBase,
		size: 0x0006_0000,
		protect: 0x04,
		state: 0x1000,
		committedBits: vBits,
	});
	k1.mem.virtualBlocks.set(plainBase, {
		base: plainBase,
		size: 0x1000,
		protect: 0x04,
		state: 0x1000,
	});
	k1.mem.imageBlocks.set(iBase, {
		base: iBase,
		size: 0x0004_0000,
		protect: 0x20,
		state: 0x1000,
		committedBits: iBits,
	});

	// Write contiguous page runs so RLE compression is exercised.
	for (let p = 0; p < 8; p++) {
		k1.mem.writeU32(0x0050_0000 + p * PAGE_SIZE, 0xa000_0000 + p);
	}
	k1.mem.writeU32(0x0052_0000, 0xb000_0001);
	k1.mem.writeU32(0x0052_1000, 0xb000_0002);

	const snap = saveX86HleSnapshot(k1, { appId: 'compact-test', stage: 'running', codec: 'none' });
	const expectedPages = [...snap.header.mem.pageIndices];
	const rawBytes = encodeHleSnapshot(snap);

	// Inspect raw wire JSON header directly.
	const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
	const headerLen = view.getUint32(8, true);
	const wireHeader = JSON.parse(dec.decode(rawBytes.subarray(12, 12 + headerLen)));

	const wireV = new Map(wireHeader.mem.virtualBlocks).get(vBase);
	assert.equal(wireV.committedBits.__hleType, 'Uint32Array');
	assert.equal(typeof wireV.committedBits.b64, 'string');
	assert.equal(wireV.committedBits.data, undefined);

	const wirePlain = new Map(wireHeader.mem.virtualBlocks).get(plainBase);
	assert.equal(Object.hasOwn(wirePlain, 'committedBits'), false);

	const wireI = new Map(wireHeader.mem.imageBlocks).get(iBase);
	assert.equal(wireI.committedBits.__hleType, 'Uint32Array');
	assert.equal(typeof wireI.committedBits.b64, 'string');

	// Verify RLE format [start, count] runs and smaller length than flat list.
	assert.ok(Array.isArray(wireHeader.mem.pageIndices));
	assert.ok(Array.isArray(wireHeader.mem.pageIndices[0]));
	assert.equal(wireHeader.mem.pageIndices[0].length, 2);
	assert.ok(wireHeader.mem.pageIndices.length < expectedPages.length);

	// Verify decode + restore round-trip.
	const decoded = decodeHleSnapshot(rawBytes);
	assert.deepEqual(decoded.header.mem.pageIndices, expectedPages);

	const k2 = await makeKernel('C:\\placeholder.exe');
	restoreX86HleSnapshot(k2, decoded);

	const restoredV = k2.mem.virtualBlocks.get(vBase);
	assert.ok(restoredV?.committedBits instanceof Uint32Array);
	assert.deepEqual(Array.from(restoredV.committedBits), Array.from(vBits));

	const restoredPlain = k2.mem.virtualBlocks.get(plainBase);
	assert.ok(restoredPlain);
	assert.equal(restoredPlain.committedBits, undefined);

	const restoredI = k2.mem.imageBlocks.get(iBase);
	assert.ok(restoredI?.committedBits instanceof Uint32Array);
	assert.deepEqual(Array.from(restoredI.committedBits), Array.from(iBits));
});

test('hleSnapshot restores legacy plain-object and data-array committedBits and flat pageIndices', async () => {
	const k1 = await makeKernel('C:\\legacy.exe');
	const snap = saveX86HleSnapshot(k1, { appId: 'legacy-test', stage: 'running', codec: 'none' });
	const expectedPages = [...snap.header.mem.pageIndices];

	const vPlainBase = 0x0600_0000;
	const vDataBase = 0x0610_0000;
	const iPlainBase = 0x0620_0000;

	const legacyHeader = structuredClone(snap.header);
	legacyHeader.mem.pageIndices = expectedPages; // flat legacy number[]
	legacyHeader.mem.virtualBlocks.push([
		vPlainBase,
		{
			base: vPlainBase,
			size: 0x10000,
			protect: 0x04,
			state: 0x1000,
			committedBits: { '0': 0x11223344, '1': 0x55667788 },
		},
	]);
	legacyHeader.mem.virtualBlocks.push([
		vDataBase,
		{
			base: vDataBase,
			size: 0x10000,
			protect: 0x04,
			state: 0x1000,
			committedBits: { __hleType: 'Uint32Array', data: [0xaabbccdd, 0x0000000f] },
		},
	]);
	legacyHeader.mem.imageBlocks.push([
		iPlainBase,
		{
			base: iPlainBase,
			size: 0x10000,
			protect: 0x20,
			state: 0x1000,
			committedBits: { '0': 0x99887766, '2': 0x01020304 },
		},
	]);

	// Build raw HLE1 bytes manually with legacy JSON header (bypassing RLE rewrite).
	const headerBytes = enc.encode(JSON.stringify(legacyHeader));
	const total = 8 + 4 + headerBytes.byteLength + 4 + snap.pageBlob.byteLength + 4 + snap.bitmapBlob.byteLength;
	const raw = new Uint8Array(total);
	const view = new DataView(raw.buffer);
	let pos = 0;
	for (let i = 0; i < 8; i++) raw[pos++] = HLE_SNAPSHOT_MAGIC.charCodeAt(i);
	view.setUint32(pos, headerBytes.byteLength, true); pos += 4;
	raw.set(headerBytes, pos); pos += headerBytes.byteLength;
	view.setUint32(pos, snap.pageBlob.byteLength, true); pos += 4;
	raw.set(snap.pageBlob, pos); pos += snap.pageBlob.byteLength;
	view.setUint32(pos, snap.bitmapBlob.byteLength, true); pos += 4;
	raw.set(snap.bitmapBlob, pos);

	const decoded = decodeHleSnapshot(raw);
	assert.deepEqual(decoded.header.mem.pageIndices, expectedPages);

	const k2 = await makeKernel('C:\\placeholder.exe');
	restoreX86HleSnapshot(k2, decoded);

	const restoredVPlain = k2.mem.virtualBlocks.get(vPlainBase);
	assert.ok(restoredVPlain?.committedBits instanceof Uint32Array);
	assert.deepEqual(Array.from(restoredVPlain.committedBits), [0x11223344, 0x55667788]);

	const restoredVData = k2.mem.virtualBlocks.get(vDataBase);
	assert.ok(restoredVData?.committedBits instanceof Uint32Array);
	assert.deepEqual(Array.from(restoredVData.committedBits), [0xaabbccdd, 0x0000000f]);

	const restoredIPlain = k2.mem.imageBlocks.get(iPlainBase);
	assert.ok(restoredIPlain?.committedBits instanceof Uint32Array);
	assert.deepEqual(Array.from(restoredIPlain.committedBits), [0x99887766, 0, 0x01020304]);

	// Verify page 0 guard is preserved even when absent from legacy header.
	const page0 = k2.mem.virtualBlocks.get(0);
	assert.ok(page0);
	assert.equal(page0.protect, 0x04);
});

test('hleSnapshot rejects Uint32Array base64 payloads whose byte length is not a multiple of 4', async () => {
	const k1 = await makeKernel('C:\\bad-b64.exe');
	const snap = saveX86HleSnapshot(k1, { appId: 'bad-b64', stage: 'running', codec: 'none' });
	const badBase = 0x0700_0000;
	snap.header.mem.virtualBlocks.push([
		badBase,
		{
			base: badBase,
			size: 0x1000,
			protect: 0x04,
			state: 0x1000,
			// Buffer.from([1, 2, 3]).toString('base64') === 'AQID' (3 bytes, not divisible by 4)
			committedBits: { __hleType: 'Uint32Array', b64: 'AQID' },
		},
	]);

	const rawBytes = encodeHleSnapshot(snap);
	const decoded = decodeHleSnapshot(rawBytes);
	const k2 = await makeKernel('C:\\placeholder.exe');
	assert.throws(
		() => restoreX86HleSnapshot(k2, decoded),
		/multiple of 4/,
	);
});

test('hleSnapshot round-trips modernDlls mutexThreadLocks and mutexTypes across restore', async () => {
	const k1 = await makeKernel('C:\\mutex.exe');
	const m1 = k1.win32.modernDlls;
	assert.ok(m1);
	const mtx = 0x0080_1234;
	m1.mutexLocks.set(mtx, 2);
	m1.mutexThreadLocks.set(mtx, new Map([[0x4d8, 2]]));
	m1.mutexTypes.set(mtx, 0x101); // recursive plain mutex
	m1.condVars.add(0x0080_5678);

	const snap = saveX86HleSnapshot(k1, { appId: 'mutex-test', stage: 'running', codec: 'none' });
	const rawBytes = encodeHleSnapshot(snap);
	const decoded = decodeHleSnapshot(rawBytes);

	const k2 = await makeKernel('C:\\placeholder.exe');
	restoreX86HleSnapshot(k2, decoded);

	const m2 = k2.win32.modernDlls;
	assert.ok(m2);
	assert.equal(m2.mutexLocks.get(mtx), 2);
	assert.equal(m2.mutexThreadLocks.get(mtx)?.get(0x4d8), 2);
	assert.equal(m2.mutexTypes.get(mtx), 0x101);
	assert.equal(m2.condVars.has(0x0080_5678), true);
});

test('hleSnapshot round-trips EGL state so eglMakeCurrent/eglQuerySurface/eglSwapBuffers succeed without EGL_BAD_DISPLAY', async () => {
	const { EGL_TRUE, EGL_SUCCESS, EGL_WIDTH, EGL_HEIGHT } = await import('./win3d.ts');
	const k1 = await makeKernel('C:\\studio.exe');
	const win3d1 = k1.win32.libernt?.win3d;
	assert.ok(win3d1);

	const callEgl = (kernel, fn, args = []) => {
		const sp = 0x001f_e000;
		kernel.cpu.regs[4] = sp;
		kernel.mem.writeU32(sp, 0x0040_1234);
		for (let i = 0; i < args.length; i++) kernel.mem.writeU32(sp + 4 + i * 4, args[i] >>> 0);
		const readArg = (c, idx) => kernel.mem.readU32((c.regs[4] + 4 + idx * 4) >>> 0);
		const returnStdcall = (c, ret, argc) => {
			c.regs[0] = ret >>> 0;
			c.regs[4] = (c.regs[4] + 4 + argc * 4) >>> 0;
		};
		assert.equal(kernel.win32.libernt.win3d.dispatch('libEGL.dll', fn, kernel.cpu, kernel.mem, readArg, returnStdcall), true);
		return kernel.cpu.regs[0] >>> 0;
	};

	const dpy = callEgl(k1, 'eglGetDisplay', [0]);
	assert.notEqual(dpy, 0);
	assert.equal(callEgl(k1, 'eglInitialize', [dpy, 0, 0]), EGL_TRUE);
	const pCfg = k1.mem.heapAlloc(4, true);
	const pNum = k1.mem.heapAlloc(4, true);
	assert.equal(callEgl(k1, 'eglChooseConfig', [dpy, 0, pCfg, 1, pNum]), EGL_TRUE);
	const cfg = k1.mem.readU32(pCfg);
	const surf = callEgl(k1, 'eglCreateWindowSurface', [dpy, cfg, 0x10078, 0]);
	const ctx = callEgl(k1, 'eglCreateContext', [dpy, cfg, 0, 0]);
	assert.equal(callEgl(k1, 'eglMakeCurrent', [dpy, surf, surf, ctx]), EGL_TRUE);

	const rawBytes = saveX86HleSnapshotBytes(k1, { appId: 'egl-snap-test', stage: 'running', codec: 'none' });
	const decoded = decodeHleSnapshot(rawBytes);
	assert.ok(decoded.header.win32.eglState);

	const k2 = await makeKernel('C:\\placeholder.exe');
	restoreX86HleSnapshot(k2, decoded);

	assert.equal(callEgl(k2, 'eglMakeCurrent', [dpy, surf, surf, ctx]), EGL_TRUE);
	assert.equal(callEgl(k2, 'eglGetError', []), EGL_SUCCESS);

	const pVal = k2.mem.heapAlloc(4, true);
	assert.equal(callEgl(k2, 'eglQuerySurface', [dpy, surf, EGL_WIDTH, pVal]), EGL_TRUE);
	assert.ok(k2.mem.readU32(pVal) > 0);
	assert.equal(callEgl(k2, 'eglQuerySurface', [dpy, surf, EGL_HEIGHT, pVal]), EGL_TRUE);
	assert.ok(k2.mem.readU32(pVal) > 0);

	assert.equal(callEgl(k2, 'eglSwapBuffers', [dpy, surf]), EGL_TRUE);
	assert.equal(callEgl(k2, 'eglGetError', []), EGL_SUCCESS);

	// Backward compatibility: older snapshots lacking win32.eglState still restore cleanly.
	const legacyDecoded = decodeHleSnapshot(rawBytes);
	delete legacyDecoded.header.win32.eglState;
	const k3 = await makeKernel('C:\\placeholder.exe');
	assert.doesNotThrow(() => restoreX86HleSnapshot(k3, legacyDecoded));
});

test('HLE2 binary heapBlocks section round-trips losslessly (including key overrides and optional fields) and restores via chunked path', async () => {
	const entries = [
		[0x0800_0000, { addr: 0x0800_0000, size: 256, bucket: 4, free: false }],
		[0x0800_0110, {
			addr: 0x0800_0110,
			size: 64,
			bucket: 2,
			free: true,
			rawAddr: 0x0800_0100,
			rawSize: 96,
			hasCanary: true,
			requestedSize: 49,
			allocSeq: 123456,
			freeCount: 7,
			lastTouchedSeq: 654321,
		}],
		[0x0800_0200, {
			addr: 0x0800_0210,
			size: 8192,
			bucket: -1,
			free: false,
			hasCanary: false,
			rawAddr: 0x0800_0200,
			rawSize: 8224,
		}],
	];
	const bin = encodeHeapBlocksBinary(entries);
	const decodedEntries = decodeHeapBlocksBinary(bin);
	assert.deepEqual(decodedEntries, entries);

	// Full snapshot HLE2 round-trip (single buffer and arbitrary chunk boundaries).
	const k1 = await makeKernel('C:\\hle2-test.exe');
	const p1 = k1.mem.heapAlloc(48, true);
	const p2 = k1.mem.heapAlloc(5000, false);
	k1.mem.writeU32(p1, 0xdead_beef);
	k1.mem.writeU32(p2, 0xcafe_babe);
	const snap = saveX86HleSnapshot(k1, { appId: 'hle2-test' });
	const hle2Bytes = encodeHle2Snapshot(snap);
	assert.equal(isHleSnapshotMagic(hle2Bytes), true);
	assert.equal(isHle2SnapshotMagic(hle2Bytes), true);
	assert.equal(dec.decode(hle2Bytes.subarray(0, 8)), HLE2_SNAPSHOT_MAGIC);

	const d2 = decodeHleSnapshot(hle2Bytes);
	assert.equal(d2.header.version, HLE2_SNAPSHOT_VERSION);
	assert.deepEqual(d2.header.mem.heapBlocks, snap.header.mem.heapBlocks);

	// Also verify HLE1 encode/decode remains untouched as default.
	const hle1Bytes = encodeHleSnapshot(snap);
	assert.equal(isHle2SnapshotMagic(hle1Bytes), false);
	assert.equal(dec.decode(hle1Bytes.subarray(0, 8)), HLE_SNAPSHOT_MAGIC);
	const d1 = decodeHleSnapshot(hle1Bytes);
	assert.equal(d1.header.version, HLE_SNAPSHOT_VERSION);
	assert.deepEqual(d1.header.mem.heapBlocks, snap.header.mem.heapBlocks);

	// Chunked HLE2 decode + direct binary restore (without materializing header.mem.heapBlocks array).
	const split = [
		hle2Bytes.subarray(0, 17),
		hle2Bytes.subarray(17, 1024),
		hle2Bytes.subarray(1024, Math.floor(hle2Bytes.byteLength / 2)),
		hle2Bytes.subarray(Math.floor(hle2Bytes.byteLength / 2)),
	];
	const chunkDecoded = decodeHleSnapshotFromChunks(split);
	assert.ok(chunkDecoded.heapBlob && chunkDecoded.heapBlob.byteLength > 0);
	assert.equal(chunkDecoded.header.mem.heapBlocks.length, 0);

	const k2 = await makeKernel('C:\\placeholder.exe');
	restoreX86HleSnapshot(k2, chunkDecoded);
	assert.equal(k2.mem.readU32(p1), 0xdead_beef);
	assert.equal(k2.mem.readU32(p2), 0xcafe_babe);
	assert.equal(k2.mem.heapBlocks.size, k1.mem.heapBlocks.size);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	GuestMemory,
	HLE_THUNK_BASE,
	STACK_TOP,
	TEB_ADDR,
} = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const {
	FAST_OP,
	HLE_EXIT_HLE_THUNK,
	HLE_EXIT_INT3,
	WasmHleEngine,
	instantiateVibeHleWasmFromBytes,
} = await import('./wasmHleEngine.ts');

const wasmPath = fileURLToPath(new URL('../../../public/vibedos-wasm/vibe-hle.wasm', import.meta.url));

const REQUIRED_EXPORTS = [
	'memory',
	'hle_alloc',
	'hle_free',
	'hle_create',
	'hle_destroy',
	'hle_ram_ptr',
	'hle_ram_len',
	'hle_ensure_ram',
	'hle_add_high_mapping',
	'hle_clear_high_mappings',
	'hle_invalidate_code',
	'hle_state_ptr',
	'hle_sync_in',
	'hle_sync_out',
	'hle_register_fast_thunk',
	'hle_set_tick_count',
	'hle_run_burst',
	'hle_fb_resize',
	'hle_fb_ptr',
	'hle_fb_byte_len',
	'hle_fb_width',
	'hle_fb_height',
	'hle_fb_dirty_l',
	'hle_fb_dirty_t',
	'hle_fb_dirty_r',
	'hle_fb_dirty_b',
	'hle_fb_clear_dirty',
	'hle_fb_blit_dib32',
	'hle_fb_copy_rgba',
];

test('vibe-hle.wasm instantiates with zero imports and exposes the complete C ABI', async () => {
	assert.ok(fs.existsSync(wasmPath), `missing compiled wasm at ${wasmPath}`);
	const bytes = fs.readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0, 'vibe-hle.wasm must have zero host imports');

	const ex = await instantiateVibeHleWasmFromBytes(bytes);
	for (const name of REQUIRED_EXPORTS) {
		assert.ok(name in ex, `missing export ${name} in vibe-hle.wasm`);
	}
});

test('vibe-hle.wasm executes x86-32 loop + fast in-WASM Win32/CRT HLE on zero-copy GuestMemory', async () => {
	const bytes = fs.readFileSync(wasmPath);
	const ex = await instantiateVibeHleWasmFromBytes(bytes);
	const engine = new WasmHleEngine(ex, 16, 32);

	try {
		const mem = new GuestMemory(16, 32, { wasmBackend: engine.createRamBackend() });
		assert.equal(mem.wasmMemory, ex.memory, 'GuestMemory must bind zero-copy to vibe-hle.wasm linear memory');

		// Seed TEB fields at TEB_ADDR: TID at +0x24, TLS slot 3 at +0xE10 + 12
		mem.writeU32(TEB_ADDR + 0x24, 0x1337);
		mem.writeU32(TEB_ADDR + 0xE10 + 3 * 4, 0xCAFEBABE);

		// Register fast in-WASM thunks
		const thunkGetTid = HLE_THUNK_BASE;
		const thunkTlsGet = HLE_THUNK_BASE + 4;
		const thunkMemcpy = HLE_THUNK_BASE + 8;
		const thunkUnregistered = HLE_THUNK_BASE + 12;
		engine.registerFastThunk(thunkGetTid, FAST_OP.GET_CURRENT_THREAD_ID);
		engine.registerFastThunk(thunkTlsGet, FAST_OP.TLS_GET_VALUE);
		engine.registerFastThunk(thunkMemcpy, FAST_OP.MEMCPY);

		// Source buffer at 0x500000, dest buffer at 0x501000
		const srcBuf = 0x500000;
		const dstBuf = 0x501000;
		for (let i = 0; i < 16; i++) mem.u8[srcBuf + i] = 0x40 + i;

		// Emit x86-32 program at 0x401000:
		//   mov eax, 100        ; B8 64 00 00 00
		//   xor ecx, ecx        ; 31 C9
		// loop:
		//   add ecx, eax        ; 01 C1
		//   dec eax             ; 48
		//   jnz loop            ; 75 FB
		//   mov esi, ecx        ; 89 CE          (esi = 5050)
		//   mov eax, thunkGetTid; B8 <imm32>
		//   call eax            ; FF D0          (eax = 0x1337 via in-WASM fast HLE)
		//   mov ebx, eax        ; 89 C3          (ebx = 0x1337)
		//   push 3              ; 6A 03
		//   mov eax, thunkTlsGet; B8 <imm32>
		//   call eax            ; FF D0          (eax = 0xCAFEBABE via in-WASM fast HLE)
		//   mov edi, eax        ; 89 C7          (edi = 0xCAFEBABE)
		//   push 16             ; 6A 10
		//   push srcBuf         ; 68 <imm32>
		//   push dstBuf         ; 68 <imm32>
		//   mov eax, thunkMemcpy; B8 <imm32>
		//   call eax            ; FF D0          (cdecl memcpy in WASM)
		//   add esp, 12         ; 83 C4 0C
		//   int3                ; CC
		const code = [];
		const pushU32 = (v) => {
			code.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
		};
		code.push(0xb8); pushU32(100);
		code.push(0x31, 0xc9);
		code.push(0x01, 0xc1, 0x48, 0x75, 0xfb);
		code.push(0x89, 0xce);
		code.push(0xb8); pushU32(thunkGetTid);
		code.push(0xff, 0xd0);
		code.push(0x89, 0xc3);
		code.push(0x6a, 0x03);
		code.push(0xb8); pushU32(thunkTlsGet);
		code.push(0xff, 0xd0);
		code.push(0x89, 0xc7);
		code.push(0x6a, 0x10);
		code.push(0x68); pushU32(srcBuf);
		code.push(0x68); pushU32(dstBuf);
		code.push(0xb8); pushU32(thunkMemcpy);
		code.push(0xff, 0xd0);
		code.push(0x83, 0xc4, 0x0c);
		code.push(0xcc);

		mem.u8.set(code, 0x401000);

		const cpu = new X86Cpu(mem);
		cpu.eip = 0x401000;
		cpu.esp = STACK_TOP;
		cpu.fsBase = TEB_ADDR;

		const res = engine.runBurstForCpu(cpu, 10_000, 0);
		assert.equal(res.exitReason, HLE_EXIT_INT3);
		assert.equal(res.fastHleHits, 3, 'all 3 fast HLE calls must execute inside WASM with zero JS exits');
		assert.equal(cpu.esi >>> 0, 5050);
		assert.equal(cpu.ebx >>> 0, 0x1337);
		assert.equal(cpu.edi >>> 0, 0xcafebabe);
		for (let i = 0; i < 16; i++) {
			assert.equal(mem.u8[dstBuf + i], 0x40 + i, `memcpy byte ${i} mismatch`);
		}

		// Verify unregistered thunk exits cleanly back to JS with EXIT_HLE_THUNK
		cpu.eip = thunkUnregistered;
		const exitRes = engine.runBurstForCpu(cpu, 100, 0);
		assert.equal(exitRes.exitReason, HLE_EXIT_HLE_THUNK);
		assert.equal(exitRes.exitParam >>> 0, thunkUnregistered >>> 0);
	} finally {
		engine.destroy();
	}
});

test('vibe-hle.wasm blits guest BGRX DIBSection into WASM-owned 16-byte aligned RGBA8888 framebuffer', async () => {
	const bytes = fs.readFileSync(wasmPath);
	const ex = await instantiateVibeHleWasmFromBytes(bytes);
	const engine = new WasmHleEngine(ex, 16, 32);

	try {
		const mem = new GuestMemory(16, 32, { wasmBackend: engine.createRamBackend() });
		const w = 8;
		const h = 4;
		const dibAddr = 0x520000;

		// Write BGRX pixel (B=0x10, G=0x20, R=0x30, X=0x00) at (2, 1)
		const off = dibAddr + (1 * w + 2) * 4;
		mem.u8[off + 0] = 0x10;
		mem.u8[off + 1] = 0x20;
		mem.u8[off + 2] = 0x30;
		mem.u8[off + 3] = 0x00;

		const ok = engine.blitGuestDib32ToFramebuffer(dibAddr, w, h, 0, 0, 0, 0, w, h, true, true);
		assert.equal(ok, true);

		const fb = engine.getFramebufferView();
		assert.equal(fb.width, w);
		assert.equal(fb.height, h);
		assert.equal(fb.ptr % 16, 0, 'WASM framebuffer must be 16-byte aligned');
		assert.equal(fb.rgba.buffer, ex.memory.buffer, 'framebuffer view must be zero-copy over WASM memory');
		assert.deepEqual(fb.dirty, { l: 0, t: 0, r: w, b: h });

		const px = (1 * w + 2) * 4;
		assert.equal(fb.rgba[px + 0], 0x30); // R
		assert.equal(fb.rgba[px + 1], 0x20); // G
		assert.equal(fb.rgba[px + 2], 0x10); // B
		assert.equal(fb.rgba[px + 3], 0xff); // forced opaque A
	} finally {
		engine.destroy();
	}
});

test('vibe-hle.wasm executes qt_memfill32_sse2 64-byte SSE2 loop via SIMD128 bulk fill', async () => {
	const bytes = fs.readFileSync(wasmPath);
	const ex = await instantiateVibeHleWasmFromBytes(bytes);
	const engine = new WasmHleEngine(ex, 16, 32);

	try {
		const mem = new GuestMemory(16, 32, { wasmBackend: engine.createRamBackend() });
		const dst = 0x540000;
		const iters = 32; // 32 * 64 = 2048 bytes = 512 pixels
		const fillVal = 0xff336699;
		const code = [
			0x0f, 0x11, 0x01,
			0x0f, 0x11, 0x41, 0x10,
			0x0f, 0x11, 0x41, 0x20,
			0x0f, 0x11, 0x41, 0x30,
			0x8b, 0xc8,
			0x8d, 0x41, 0x40,
			0x3b, 0xc6,
			0x76, 0xe8,
			0xcc,
		];
		mem.u8.set(code, 0x402000);

		const cpu = new X86Cpu(mem);
		cpu.eip = 0x402000;
		cpu.esp = STACK_TOP;
		cpu.ecx = dst;
		cpu.eax = dst + 64;
		cpu.esi = dst + iters * 64;
		cpu.xmmU32[0] = fillVal;
		cpu.xmmU32[1] = fillVal;
		cpu.xmmU32[2] = fillVal;
		cpu.xmmU32[3] = fillVal;

		const res = engine.runBurstForCpu(cpu, 10_000, 0);
		assert.equal(res.exitReason, HLE_EXIT_INT3);
		assert.equal(engine.totalBulkFillCalls, 1);
		assert.equal(engine.totalBulkFillPixels, iters * 16);
		assert.equal(cpu.ecx >>> 0, dst + iters * 64);
		assert.equal(cpu.eax >>> 0, dst + (iters + 1) * 64);
		assert.equal(mem.readU32(dst), fillVal);
		assert.equal(mem.readU32(dst + iters * 64 - 4), fillVal);
		assert.equal(mem.readU32(dst + iters * 64), 0, 'must not write past loop end');
	} finally {
		engine.destroy();
	}
});

test('WasmHleEngine keeps GuestMemory views attached after framebuffer growth and delivers OAuth pipe payload', async () => {
	const { deliverRobloxStudioAuthCallback } = await import('./robloxAuthPipe.ts');
	const { X86HleKernel } = await import('./runner.ts');
	const { NtKernel } = await import('../ntoskrnl.ts');
	const bytes = fs.readFileSync(wasmPath);
	const ex = await instantiateVibeHleWasmFromBytes(bytes);
	const engine = new WasmHleEngine(ex, 64, 256);
	try {
		const memFs = {
			exists: async () => false,
			isDirectory: async () => false,
			stat: async () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); },
			mkdir: async () => {},
			readdir: async () => [],
			readFileBytes: async () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); },
			readFile: async () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); },
			writeFileBytes: async () => {},
			writeFile: async () => {},
			unlink: async () => {},
			rmdir: async () => {},
			rename: async () => {},
		};
		const nt = new NtKernel(memFs);
		await nt.init();
		const kernel = new X86HleKernel({ kernel: nt, pid: 1200, memoryMb: 64, maxMemoryMb: 256 });
		engine.attachToKernel(kernel, { registerFastHle: true });

		// Stage a UIThreadNotifier-shaped object in guest RAM before WASM memory grows.
		const objBase = 0x0040_0000;
		kernel.mem.writeU32(objBase + 0x14, 1200);
		const nameBytes = new TextEncoder().encode('RBX_STUDIO_NS');
		kernel.mem.writeBytes(objBase + 0x18, nameBytes);
		kernel.mem.writeU32(objBase + 0x18 + 16, nameBytes.length);
		kernel.mem.writeU32(objBase + 0x18 + 20, 15);
		const buildStr = 'https://roblox.int.eli.gift-Studio';
		const buildBuf = 0x0040_1000;
		const buildBytes = new TextEncoder().encode(buildStr);
		kernel.mem.writeBytes(buildBuf, buildBytes);
		kernel.mem.writeU32(objBase + 0x30, buildBuf);
		kernel.mem.writeU32(objBase + 0x30 + 16, buildBytes.length);
		kernel.mem.writeU32(objBase + 0x30 + 20, 47);

		// Create listening pipe \\.\pipe\RBX_STUDIO_NS-1200.
		const pipeHandle = kernel.win32.pipes.createNamedPipe(
			'\\\\.\\pipe\\RBX_STUDIO_NS-1200',
			0x4000_0003,
			0,
			255,
			4096,
			4096,
			0,
		);
		assert.notEqual(pipeHandle, 0xffff_ffff);

		// Force WASM linear memory growth via large framebuffer upload.
		const rgba = new Uint8ClampedArray(1280 * 800 * 4);
		assert.equal(engine.uploadRgbaToFramebuffer(rgba, 1280, 800), true);
		assert.equal(kernel.mem.u8.buffer, ex.memory.buffer, 'GuestMemory u8 must stay attached after WASM grow');
		assert.ok(kernel.mem.u8.byteLength >= 64 * 1024 * 1024);

		// Deliver OAuth callback over the real named pipe and read it back from guest side.
		const res = deliverRobloxStudioAuthCallback(
			kernel,
			'roblox-studio-auth-in:/?code=test_code_xyz&state=test_state_123',
		);
		assert.equal(res.delivered, true);
		assert.equal(res.pipeName, 'rbx_studio_ns-1200');
		assert.equal(res.buildIdentifier, buildStr);
		assert.equal(res.buildIdentifierSource, 'heap');

		const readRes = kernel.win32.pipes.readHandle(pipeHandle, 4096);
		assert.equal(readRes.ok, true);
		const parsed = JSON.parse(new TextDecoder().decode(readRes.data));
		assert.equal(parsed.SchemaVersion, 1);
		assert.equal(parsed.BuildIdentifier, buildStr);
		assert.equal(parsed.Event, 'ExternalLoginFlow');
		assert.equal(parsed.ProcessContext, 2);
		assert.equal(parsed.Channel, 0);
		assert.equal(parsed.ProcessId, '1200');
		assert.deepEqual(JSON.parse(parsed.Message), {
			code: 'test_code_xyz',
			state: 'test_state_123',
		});
		kernel.dispose();
	} finally {
		engine.destroy();
	}
});

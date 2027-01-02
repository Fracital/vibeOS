import assert from 'node:assert/strict';
import test from 'node:test';
import { VibeWasmJitHost } from './vibeWasmJitHost.ts';

const ST_EIP_IDX = 32 >> 2;
const ST_EXECUTED_IDX = 40 >> 2;
const ST_EXIT_REASON_IDX = 44 >> 2;
const ST_CR3_IDX = 72 >> 2;
const ST_CS_BASE_IDX = 76 >> 2;
const ST_MODE_FLAGS_IDX = 96 >> 2;
const ST_CODE_EPOCH_IDX = 104 >> 2;

const EXIT_SMC = 5;
const EXIT_BAIL = 2;
const MODE_IS32 = 1 << 0;
const MODE_ELIGIBLE = 1 << 3;
const MODE_A20 = 1 << 10;

function makeMockCore(modeFlags, exitReason, ranInsns, physPage = 0x0b000) {
	const mem = new WebAssembly.Memory({ initial: 2 });
	const u32 = new Uint32Array(mem.buffer);
	const statePtr = 256;
	const metaPtr = 1024;
	const sBase = statePtr >>> 2;
	let nextAlloc = 2048;
	let compileCalls = 0;
	let invalidatedPages = [];
	let interpSteps = [];
	let halted = false;
	const origModule = WebAssembly.Module;
	const origInstance = WebAssembly.Instance;
	const origCompile = WebAssembly.compile;

	// Minimal valid WASM module bytes
	const dummyWasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
	let runCalls = 0;

	const x = {
		memory: mem,
		vibe_alloc: (len) => {
			const p = nextAlloc;
			nextAlloc += (len + 15) & ~15;
			return p;
		},
		vibe_free: () => {},
		vibe_is_halted: () => (halted ? 1 : 0),
		vibe_run_ms: (_h, max) => {
			interpSteps.push(max);
			return Math.min(max, 8);
		},
		vibe_run_ms_aligned: (_h, max) => {
			interpSteps.push(max);
			return Math.min(max, 1024);
		},
		vibe_jit_state_ptr: () => statePtr,
		vibe_jit_sync_in: () => {
			const v = new Uint32Array(mem.buffer);
			v[sBase + ST_EIP_IDX] = 0x00c2;
			v[sBase + ST_CR3_IDX] = 0;
			v[sBase + ST_CS_BASE_IDX] = 0x0bbd0;
			v[sBase + ST_MODE_FLAGS_IDX] = modeFlags;
			v[sBase + ST_CODE_EPOCH_IDX] = 0;
			return 1;
		},
		vibe_jit_sync_out: () => {},
		vibe_jit_fill_tlb: () => 0,
		vibe_jit_compile_batch: (_h, _sp, _sc, outLenPtr) => {
			compileCalls++;
			const ptr = x.vibe_alloc(dummyWasm.length);
			new Uint8Array(mem.buffer, ptr, dummyWasm.length).set(dummyWasm);
			new Uint32Array(mem.buffer)[outLenPtr >>> 2] = dummyWasm.length;
			const mv = new Uint32Array(mem.buffer);
			const mBase = metaPtr >>> 2;
			mv[mBase] = 1; // 1 entry
			mv[mBase + 1] = 1; // 1 page
			mv[mBase + 2] = 0x00c2;
			mv[mBase + 3] = 0;
			mv[mBase + 4] = physPage;
			return ptr;
		},
		vibe_jit_meta_ptr: () => metaPtr,
		vibe_jit_meta_len: () => 5,
		vibe_jit_invalidate_page: (_h, p) => {
			invalidatedPages.push(p >>> 0);
		},
		vibe_jit_take_dirty_pages: () => 0,
		vibe_jit_flush_code: () => {},
	};

	const patch = () => {
		WebAssembly.compile = undefined;
		WebAssembly.Module = function MockModule() {};
		WebAssembly.Instance = function MockInstance() {
			return {
				exports: {
					run: () => {
						runCalls++;
						const v = new Uint32Array(mem.buffer);
						v[sBase + ST_EIP_IDX] = 0x00c2;
						v[sBase + ST_EXIT_REASON_IDX] = exitReason;
						v[sBase + ST_EXECUTED_IDX] = ranInsns;
						return ranInsns;
					},
				},
			};
		};
	};
	const restore = () => {
		WebAssembly.Module = origModule;
		WebAssembly.Instance = origInstance;
		WebAssembly.compile = origCompile;
	};
	return {
		x,
		patch,
		restore,
		get compileCalls() { return compileCalls; },
		get runCalls() { return runCalls; },
		get invalidatedPages() { return invalidatedPages; },
		get interpSteps() { return interpSteps; },
	};
}

test('real16 uses HOT_THRESHOLD_REAL16=32 and evicts/blacklists after 2 low-yield EXIT_SMC traps', () => {
	const m = makeMockCore(MODE_ELIGIBLE | MODE_A20, EXIT_SMC, 0, 0x0b000);
	m.patch();
	const host = new VibeWasmJitHost(m.x, 1);
	try {
		// 31 warmup calls must not compile yet.
		for (let i = 0; i < 31; i++) {
			host.runMs(1, 50);
		}
		assert.equal(m.compileCalls, 0);
		// 32nd hit compiles, executes once (EXIT_SMC, 0 insns), 33rd hits EXIT_SMC again and drops the batch.
		host.runMs(1, 50);
		assert.equal(m.compileCalls, 1);
		assert.equal(m.runCalls, 1);
		host.runMs(1, 50);
		assert.equal(m.runCalls, 2);
		assert.deepEqual(m.invalidatedPages, [0x0b000]);
		// Subsequent calls stay on interpreter without re-entering or recompiling.
		for (let i = 0; i < 40; i++) {
			host.runMs(1, 50);
		}
		assert.equal(m.compileCalls, 1);
		assert.equal(m.runCalls, 2);
	} finally {
		host.dispose();
		m.restore();
	}
});

test('real16 evicts/blacklists after 2 low-yield EXIT_BAIL traps', () => {
	const m = makeMockCore(MODE_ELIGIBLE | MODE_A20, EXIT_BAIL, 4, 0x0b000);
	m.patch();
	const host = new VibeWasmJitHost(m.x, 1);
	try {
		for (let i = 0; i < 32; i++) {
			host.runMs(1, 50);
		}
		assert.equal(m.compileCalls, 1);
		assert.equal(m.runCalls, 1);
		// Second low-yield EXIT_BAIL blacklists the entry and invalidates the 1-entry batch page.
		host.runMs(10, 50);
		assert.equal(m.runCalls, 2);
		assert.deepEqual(m.invalidatedPages, [0x0b000]);
		host.runMs(10, 50);
		assert.equal(m.runCalls, 2);
		assert.equal(m.compileCalls, 1);
	} finally {
		host.dispose();
		m.restore();
	}
});

test('32-bit mode keeps HOT_THRESHOLD=16 and does not blacklist on low-yield EXIT_BAIL', () => {
	const m = makeMockCore(MODE_ELIGIBLE | MODE_IS32, EXIT_BAIL, 4, 0x10000);
	m.patch();
	const host = new VibeWasmJitHost(m.x, 1);
	try {
		for (let i = 0; i < 16; i++) {
			host.runMs(1, 50);
		}
		assert.equal(m.compileCalls, 1);
		assert.equal(m.runCalls, 1);
		host.runMs(10, 50);
		host.runMs(10, 50);
		assert.equal(m.runCalls, 3);
		assert.deepEqual(m.invalidatedPages, []);
	} finally {
		host.dispose();
		m.restore();
	}
});

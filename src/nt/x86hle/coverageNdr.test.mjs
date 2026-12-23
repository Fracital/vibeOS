import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { GuestMemory } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { NtKernel } = await import('../ntoskrnl.ts');
const { Win32HleSubsystem } = await import('./win32Hle.ts');
const { def } = await import('./apiCoverageCore.ts');
await import('./apiCoverage.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user']);
	const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
	return {
		async readFile(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return dec.decode(b);
		},
		async writeFile(p, d) {
			files.set(p, enc.encode(d));
		},
		async readFileBytes(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return new Uint8Array(b);
		},
		async writeFileBytes(p, d) {
			files.set(p, new Uint8Array(d));
		},
		async readdir() {
			return [];
		},
		async mkdir(p) {
			dirs.add(p);
		},
		async rename(a, b) {
			if (files.has(a)) {
				files.set(b, files.get(a));
				files.delete(a);
			}
		},
		async rm(p) {
			files.delete(p);
			dirs.delete(p);
		},
		async exists(p) {
			return files.has(p) || dirs.has(p);
		},
		async stat(p) {
			if (dirs.has(p)) return { isDirectory: true, size: 0, mtimeMs: 1_700_000_000_000 };
			const b = files.get(p);
			if (b) return { isDirectory: false, size: b.length, mtimeMs: 1_700_000_000_000 };
			throw enoent(p);
		},
	};
}

// guest-visible helpers for the tests: an allocator pair that records what the engine asks
// for, a fake IRpcChannelBuffer, a base stub's Invoke, and an /Oi manager routine
const T = {};
const resetT = () => {
	Object.assign(T, {
		allocs: [],
		frees: [],
		getBuffer: [],
		sent: null,
		reply: 0,
		replyLength: 0,
		sendHr: 0,
		sendStatus: 0,
		freeBuffers: 0,
		invokes: [],
		invokeHr: 0,
		mgr: null,
	});
};
const TD = 'vibe-ndrtest.dll';
def(TD, 'Alloc', 1, (c) => {
	const p = c.mem.heapAlloc(Math.max(1, c.arg(0)), true);
	T.allocs.push({ p, size: c.arg(0) });
	c.ret(p);
});
def(TD, 'Free', 1, (c) => {
	T.frees.push(c.arg(0));
	c.ret(0);
});
def(TD, 'QueryInterface', 3, (c) => c.ret(0x8000_4002));
def(TD, 'AddRef', 1, (c) => {
	const n = c.mem.readU32(c.arg(0) + 4) + 1;
	c.mem.writeU32(c.arg(0) + 4, n);
	c.ret(n);
});
def(TD, 'Release', 1, (c) => {
	const n = c.mem.readU32(c.arg(0) + 4) - 1;
	c.mem.writeU32(c.arg(0) + 4, n);
	c.ret(n);
});
// GetBuffer(this, RPCOLEMESSAGE*, REFIID)
def(TD, 'GetBuffer', 3, (c) => {
	const msg = c.arg(1);
	const len = c.mem.readU32(msg + 12);
	const raw = c.mem.heapAlloc(len + 16, true);
	const p = (raw + 7) & ~7;
	c.mem.writeU32(msg + 8, p);
	T.getBuffer.push({ len, riid: c.arg(2), dataRep: c.mem.readU32(msg + 4), buffer: p });
	c.ret(0);
});
// SendReceive(this, RPCOLEMESSAGE*, ULONG *pStatus)
def(TD, 'SendReceive', 3, (c) => {
	const msg = c.arg(1);
	const len = c.mem.readU32(msg + 12);
	T.sent = [...c.mem.readBytes(c.mem.readU32(msg + 8), len)];
	if (T.reply) {
		c.mem.writeU32(msg + 8, T.reply);
		c.mem.writeU32(msg + 12, T.replyLength);
	}
	c.mem.writeU32(c.arg(2), T.sendStatus);
	c.ret(T.sendHr);
});
def(TD, 'FreeBuffer', 2, (c) => {
	T.freeBuffers++;
	c.ret(0);
});
// GetDestCtx(this, DWORD*, void**)
def(TD, 'GetDestCtx', 3, (c) => {
	c.mem.writeU32(c.arg(1), 3);
	c.mem.writeU32(c.arg(2), 0);
	c.ret(0);
});
def(TD, 'IsConnected', 1, (c) => c.ret(0));
// IRpcStubBuffer::Invoke(this, RPCOLEMESSAGE*, IRpcChannelBuffer*)
def(TD, 'Invoke', 3, (c) => {
	T.invokes.push([c.arg(0), c.arg(1), c.arg(2)]);
	c.ret(T.invokeHr);
});
def(TD, 'Mgr', 3, (c) => c.ret(T.mgr(c)));

async function createSubsystem() {
	resetT();
	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const mem = new GuestMemory();
	mem.initTebPeb(0x0040_0000, 1200, 1204);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const win32 = new Win32HleSubsystem(kernel, mem, imports, {});
	const stackBase = mem.heapAlloc(1 << 18, true);
	const stackTop = (stackBase + (1 << 18) - 0x100) >>> 0;
	cpu.esp = stackTop;

	async function call(dll, fn, args = []) {
		cpu.esp = (stackTop - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, 0xdead_beef);
		for (let i = 0; i < args.length; i++) mem.writeU32(cpu.esp + 4 + i * 4, args[i] >>> 0);
		const espBefore = cpu.esp;
		await win32.dispatch(cpu, imports.register(dll, fn).thunkAddr);
		assert.equal(cpu.eip >>> 0, 0xdead_beef, `${fn} returns to caller`);
		return { eax: cpu.eax >>> 0, popped: (cpu.esp - espBefore - 4) >>> 0 };
	}
	const thunk = (fn) => imports.register(TD, fn).thunkAddr;
	const bytes = (list) => {
		const p = mem.heapAlloc(list.length + 16, true);
		mem.writeBytes(p, new Uint8Array(list));
		return p;
	};
	const dwords = (list) => {
		const p = mem.heapAlloc(list.length * 4 + 4, true);
		list.forEach((v, i) => mem.writeU32(p + i * 4, v >>> 0));
		return p;
	};
	const strA = (s) => bytes([...enc.encode(s), 0]);
	const strW = (s) => {
		const p = mem.heapAlloc((s.length + 1) * 2, true);
		mem.writeWString(p, s, s.length + 1);
		return p;
	};
	// an 8-aligned scratch buffer
	const buffer = (n = 256) => (mem.heapAlloc(n + 8, true) + 7) & ~7;
	const read = (p, n) => [...mem.readBytes(p, n)];
	const stubDesc = () => {
		const desc = mem.heapAlloc(0x50, true);
		mem.writeU32(desc, mem.heapAlloc(0x44, true));
		mem.writeU32(desc + 4, thunk('Alloc'));
		mem.writeU32(desc + 8, thunk('Free'));
		mem.writeU32(desc + 0x28, 0x0005_0002);
		return desc;
	};
	// a stub message over [buf, buf+length), as the initialize routines leave it
	const stubMsg = ({ client, buf, length = 256 }) => {
		const sm = mem.heapAlloc(0xdc, true);
		const msg = mem.heapAlloc(0x2c, true);
		mem.writeU32(msg + 8, buf);
		mem.writeU32(msg + 12, length);
		mem.writeU32(sm, msg);
		mem.writeU32(sm + 4, buf);
		mem.writeU32(sm + 8, buf);
		mem.writeU32(sm + 0x0c, buf + length);
		mem.writeU32(sm + 0x20, client ? 1 : 0);
		mem.writeU32(sm + 0x48, thunk('Alloc'));
		mem.writeU32(sm + 0x4c, thunk('Free'));
		mem.writeU32(sm + 0x60, stubDesc());
		return sm;
	};
	const smBuffer = (sm) => mem.readU32(sm + 4);
	// an unhandled exception filter in guest code (the filter must be a guest address) that
	// appends each ExceptionCode to a list and returns EXCEPTION_CONTINUE_EXECUTION (-1)
	const excCount = mem.heapAlloc(4, true);
	const excList = mem.heapAlloc(64, true);
	const watchExceptions = () => {
		const filter = bytes([
			0x8b, 0x44, 0x24, 0x04, 0x8b, 0x00, 0x8b, 0x00, 0x8b, 0x0d, ...le(excCount), 0x89, 0x04, 0x8d, ...le(excList),
			0x41, 0x89, 0x0d, ...le(excCount), 0x83, 0xc8, 0xff, 0xc2, 0x04, 0x00,
		]);
		return call('kernel32.dll', 'SetUnhandledExceptionFilter', [filter]);
	};
	const exceptions = () => Array.from({ length: mem.readU32(excCount) }, (_, i) => mem.readU32(excList + i * 4));
	return { mem, cpu, call, thunk, bytes, dwords, strA, strW, buffer, read, stubDesc, stubMsg, smBuffer, watchExceptions, exceptions };
}

const RPC = 'rpcrt4.dll';
const le = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];

test('NDR conformant strings: sizes, wire bytes, in-buffer and allocated unmarshalling', async () => {
	const t = await createSubsystem();
	const { mem, call, bytes, strA, strW, buffer, read, stubMsg, smBuffer } = t;
	const cstr = bytes([0x22, 0x5c]);
	const buf = buffer();
	const sm = stubMsg({ client: true, buf });
	const s = strA('hello');
	let r = await call(RPC, 'NdrConformantStringBufferSize', [sm, s, cstr]);
	assert.equal(r.popped, 12);
	assert.equal(mem.readU32(sm + 0x14), 18);
	r = await call(RPC, 'NdrConformantStringMarshall', [sm, s, cstr]);
	assert.equal(r.popped, 12);
	assert.equal(r.eax, 0);
	assert.deepEqual(read(buf, 18), [6, 0, 0, 0, 0, 0, 0, 0, 6, 0, 0, 0, ...enc.encode('hello'), 0]);
	assert.equal(smBuffer(sm), buf + 18);

	// the server points into the buffer
	const srv = stubMsg({ client: false, buf, length: 18 });
	const pp = mem.heapAlloc(4, true);
	r = await call(RPC, 'NdrConformantStringUnmarshall', [srv, pp, cstr, 0]);
	assert.equal(r.popped, 16);
	assert.equal(mem.readU32(pp), buf + 12);
	assert.equal(smBuffer(srv), buf + 18);
	// the client copies into a block from pfnAllocate when told to allocate
	const cli = stubMsg({ client: true, buf, length: 18 });
	mem.writeU32(pp, 0);
	await call(RPC, 'NdrConformantStringUnmarshall', [cli, pp, cstr, 1]);
	assert.deepEqual(T.allocs.map((a) => a.size), [6]);
	assert.equal(mem.readU32(pp), T.allocs[0].p);
	assert.equal(mem.readCString(mem.readU32(pp)), 'hello');

	// wide string, marshalled after one byte so the counts realign to 4
	const wstr = bytes([0x25, 0x5c]);
	const wbuf = buffer();
	const wsm = stubMsg({ client: true, buf: wbuf });
	mem.writeU32(wsm + 4, wbuf + 1);
	await call(RPC, 'NdrConformantStringMarshall', [wsm, strW('hi'), wstr]);
	assert.deepEqual(read(wbuf + 4, 18), [3, 0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0x68, 0, 0x69, 0, 0, 0]);

	// [size_is(16), string]: the max count comes from the conformance, the server allocates it
	const sized = bytes([0x22, 0x44, 0x40, 0x00, 0x10, 0x00]);
	const sbuf = buffer();
	const ssm = stubMsg({ client: true, buf: sbuf });
	await call(RPC, 'NdrConformantStringMarshall', [ssm, strA('abc'), sized]);
	assert.deepEqual(read(sbuf, 16), [16, 0, 0, 0, 0, 0, 0, 0, 4, 0, 0, 0, 0x61, 0x62, 0x63, 0]);
	const ssrv = stubMsg({ client: false, buf: sbuf, length: 16 });
	mem.writeU32(pp, 0);
	await call(RPC, 'NdrConformantStringUnmarshall', [ssrv, pp, sized, 0]);
	assert.equal(T.allocs.at(-1).size, 16);
	assert.equal(mem.readCString(mem.readU32(pp)), 'abc');

	// a string longer than its size_is, and a string without its terminator, raise RPC_X_INVALID_BOUND
	await t.watchExceptions();
	r = await call(RPC, 'NdrConformantStringBufferSize', [ssm, strA('seventeen chars!!'), sized]);
	assert.equal(r.popped, 12);
	assert.deepEqual(t.exceptions(), [1734]);
	mem.writeU8(buf + 17, 0x21);
	const bad = stubMsg({ client: false, buf, length: 18 });
	r = await call(RPC, 'NdrConformantStringUnmarshall', [bad, pp, cstr, 0]);
	assert.equal(r.popped, 16);
	assert.deepEqual(t.exceptions(), [1734, 1734]);
});

// struct { long n; [size_is(n)] long *p; }
const sizedStructFormat = (op = 0x00) => [
	// 0: FC_PSTRUCT, align 4, 8 bytes, pointer layout
	0x16, 0x03, 0x08, 0x00, 0x4b, 0x5c, 0x46, 0x5c, 0x04, 0x00, 0x04, 0x00, 0x12, 0x00, 0x08, 0x00, 0x5b,
	// member layout
	0x08, 0x08, 0x5c, 0x5b, 0x00,
	// 22: FC_CARRAY of longs sized by the long at offset 0 of the embedding struct
	0x1b, 0x03, 0x04, 0x00, 0x18, op, 0x00, 0x00, 0x08, 0x5b,
	// 32: a unique pointer to the struct (offset field at 34 back to 0)
	0x12, 0x00, 0xde, 0xff,
];

test('NDR simple struct with a size_is pointer: wire bytes, server reuse, client allocation, free', async () => {
	const t = await createSubsystem();
	const { mem, call, bytes, dwords, buffer, read, stubMsg, smBuffer } = t;
	const fmt = bytes(sizedStructFormat());
	const arr = dwords([10, 20, 30]);
	const st = dwords([3, arr]);
	const buf = buffer();
	const sm = stubMsg({ client: true, buf });
	await call(RPC, 'NdrSimpleStructBufferSize', [sm, st, fmt]);
	assert.equal(mem.readU32(sm + 0x14), 24);
	const r = await call(RPC, 'NdrSimpleStructMarshall', [sm, st, fmt]);
	assert.equal(r.popped, 12);
	assert.deepEqual(read(buf, 24), [...le(3), ...le(0x20000), ...le(3), ...le(10), ...le(20), ...le(30)]);
	assert.equal(smBuffer(sm), buf + 24);

	// server: the struct and the array stay in the buffer, the pointer slot is rewritten
	const wire = buffer();
	mem.copyBlock(wire, buf, 24);
	const srv = stubMsg({ client: false, buf: wire, length: 24 });
	const pp = mem.heapAlloc(4, true);
	assert.equal((await call(RPC, 'NdrSimpleStructUnmarshall', [srv, pp, fmt, 0])).popped, 16);
	assert.equal(mem.readU32(pp), wire);
	assert.equal(mem.readU32(wire + 4), wire + 12);
	assert.equal(T.allocs.length, 0);

	// client: new struct and array blocks
	const cli = stubMsg({ client: true, buf, length: 24 });
	mem.writeU32(pp, 0);
	await call(RPC, 'NdrSimpleStructUnmarshall', [cli, pp, fmt, 1]);
	assert.deepEqual(T.allocs.map((a) => a.size), [8, 12]);
	const out = mem.readU32(pp);
	assert.equal(out, T.allocs[0].p);
	assert.equal(mem.readU32(out), 3);
	assert.equal(mem.readU32(out + 4), T.allocs[1].p);
	assert.deepEqual([0, 4, 8].map((o) => mem.readU32(T.allocs[1].p + o)), [10, 20, 30]);

	// NdrPointerFree on a unique pointer to the struct frees the array, then the struct
	assert.equal((await call(RPC, 'NdrPointerFree', [cli, out, fmt + 32])).popped, 12);
	assert.deepEqual(T.frees, [T.allocs[1].p, out]);

	// [size_is(n+1)]: FC_ADD_1
	const add1 = bytes(sizedStructFormat(0x57));
	const abuf = buffer();
	const asm = stubMsg({ client: true, buf: abuf });
	await call(RPC, 'NdrSimpleStructMarshall', [asm, dwords([2, arr]), add1]);
	assert.deepEqual(read(abuf, 24), [...le(2), ...le(0x20000), ...le(3), ...le(10), ...le(20), ...le(30)]);
});

test('NDR top level conformant array: count from the stack through FC_DEREFERENCE, or from MaxCount', async () => {
	const t = await createSubsystem();
	const { mem, call, bytes, dwords, buffer, read, stubMsg, smBuffer } = t;
	// FC_CARRAY, long elements, FC_TOP_LEVEL_CONFORMANCE | FC_LONG, FC_DEREFERENCE, stack offset 4
	const fmt = bytes([0x1b, 0x03, 0x04, 0x00, 0x28, 0x54, 0x04, 0x00, 0x08, 0x5b]);
	const n = dwords([2]);
	const stack = dwords([0, n]);
	const arr = dwords([7, 8]);
	const buf = buffer();
	const sm = stubMsg({ client: true, buf });
	mem.writeU32(sm + 0x50, stack);
	assert.equal((await call(RPC, 'NdrConformantArrayBufferSize', [sm, arr, fmt])).popped, 12);
	assert.equal(mem.readU32(sm + 0x14), 12);
	assert.equal((await call(RPC, 'NdrConformantArrayMarshall', [sm, arr, fmt])).popped, 12);
	assert.deepEqual(read(buf, 12), [...le(2), ...le(7), ...le(8)]);
	assert.equal(mem.readU32(sm + 0x3c), 2, 'MaxCount');

	// /Os stubs leave StackTop NULL and store the count in MaxCount themselves
	const os = stubMsg({ client: true, buf: buffer() });
	mem.writeU32(os + 0x3c, 1);
	await call(RPC, 'NdrConformantArrayMarshall', [os, arr, fmt]);
	assert.deepEqual(read(mem.readU32(os + 8), 8), [...le(1), ...le(7)]);

	const cli = stubMsg({ client: true, buf, length: 12 });
	const pp = mem.heapAlloc(4, true);
	assert.equal((await call(RPC, 'NdrConformantArrayUnmarshall', [cli, pp, fmt, 1])).popped, 16);
	assert.deepEqual(T.allocs.map((a) => a.size), [8]);
	assert.deepEqual([mem.readU32(mem.readU32(pp)), mem.readU32(mem.readU32(pp) + 4)], [7, 8]);
	assert.equal(smBuffer(cli), buf + 12);
});

test('NDR embedded unique pointers: NULL and non-NULL, sequential referent ids', async () => {
	const t = await createSubsystem();
	const { mem, call, bytes, dwords, buffer, read, stubMsg } = t;
	// struct { short a; long *p; }
	const fmt = bytes([
		0x16, 0x03, 0x08, 0x00, 0x4b, 0x5c, 0x46, 0x5c, 0x04, 0x00, 0x04, 0x00, 0x12, 0x08, 0x08, 0x5c, 0x5b,
		0x06, 0x3e, 0x08, 0x5b,
	]);
	const v = dwords([0x1122_3344]);
	const st = dwords([7, v]);
	let buf = buffer();
	let sm = stubMsg({ client: true, buf });
	await call(RPC, 'NdrSimpleStructBufferSize', [sm, st, fmt]);
	assert.equal(mem.readU32(sm + 0x14), 24, 'struct plus the 16-byte simple pointee estimate');
	await call(RPC, 'NdrSimpleStructMarshall', [sm, st, fmt]);
	assert.deepEqual(read(buf, 12), [7, 0, 0, 0, ...le(0x20000), 0x44, 0x33, 0x22, 0x11]);

	const nul = dwords([7, 0]);
	buf = buffer();
	sm = stubMsg({ client: true, buf });
	await call(RPC, 'NdrSimpleStructBufferSize', [sm, nul, fmt]);
	assert.equal(mem.readU32(sm + 0x14), 8);
	await call(RPC, 'NdrSimpleStructMarshall', [sm, nul, fmt]);
	assert.deepEqual(read(buf, 8), [7, 0, 0, 0, 0, 0, 0, 0]);
	assert.equal(mem.readU32(sm + 4), buf + 8);
	// a NULL pointer on the wire unmarshals to NULL in a freshly allocated struct
	const cli = stubMsg({ client: true, buf, length: 8 });
	const pp = mem.heapAlloc(4, true);
	await call(RPC, 'NdrSimpleStructUnmarshall', [cli, pp, fmt, 1]);
	assert.equal(mem.readU32(mem.readU32(pp)), 7);
	assert.equal(mem.readU32(mem.readU32(pp) + 4), 0);

	// struct { long *p; long *q; }: ids 0x20000 and 0x20004, pointees in layout order
	const two = bytes([
		0x16, 0x03, 0x08, 0x00, 0x4b, 0x5c, 0x46, 0x5c, 0x00, 0x00, 0x00, 0x00, 0x12, 0x08, 0x08, 0x5c, 0x46, 0x5c,
		0x04, 0x00, 0x04, 0x00, 0x12, 0x08, 0x08, 0x5c, 0x5b, 0x08, 0x08, 0x5b,
	]);
	buf = buffer();
	sm = stubMsg({ client: true, buf });
	await call(RPC, 'NdrSimpleStructMarshall', [sm, dwords([dwords([1]), dwords([2])]), two]);
	assert.deepEqual(read(buf, 16), [...le(0x20000), ...le(0x20004), ...le(1), ...le(2)]);
	const srv = stubMsg({ client: false, buf, length: 16 });
	mem.writeU32(pp, 0);
	await call(RPC, 'NdrSimpleStructUnmarshall', [srv, pp, two, 0]);
	assert.equal(mem.readU32(pp), buf);
	assert.deepEqual([mem.readU32(buf), mem.readU32(buf + 4)], [buf + 8, buf + 12]);
});

test('NDR fixed arrays: alignment, large arrays, arrays of unique pointers', async () => {
	const t = await createSubsystem();
	const { mem, call, bytes, dwords, buffer, read, stubMsg, smBuffer } = t;
	const sm4 = bytes([0x1d, 0x03, 0x10, 0x00, 0x08, 0x5b]);
	const buf = buffer();
	const sm = stubMsg({ client: true, buf });
	mem.writeU32(sm + 4, buf + 2);
	const arr = dwords([1, 2, 3, 4]);
	assert.equal((await call(RPC, 'NdrFixedArrayMarshall', [sm, arr, sm4])).popped, 12);
	assert.deepEqual(read(buf + 2, 18), [0, 0, ...le(1), ...le(2), ...le(3), ...le(4)]);
	assert.equal(smBuffer(sm), buf + 20);
	// the client unmarshals into the caller's array
	const cli = stubMsg({ client: true, buf: buf + 4, length: 16 });
	const dest = mem.heapAlloc(16, true);
	const pp = dwords([dest]);
	assert.equal((await call(RPC, 'NdrFixedArrayUnmarshall', [cli, pp, sm4, 0])).popped, 16);
	assert.deepEqual([0, 4, 8, 12].map((o) => mem.readU32(dest + o)), [1, 2, 3, 4]);
	assert.equal(T.allocs.length, 0);

	// FC_LGFARRAY of two hypers aligns to 8
	const lg = bytes([0x1e, 0x07, 0x10, 0x00, 0x00, 0x00, 0x0b, 0x5b]);
	const lbuf = buffer();
	const lsm = stubMsg({ client: true, buf: lbuf });
	mem.writeU32(lsm + 4, lbuf + 4);
	await call(RPC, 'NdrFixedArrayMarshall', [lsm, dwords([1, 2, 3, 4]), lg]);
	assert.deepEqual(read(lbuf + 8, 16), [...le(1), ...le(2), ...le(3), ...le(4)]);
	assert.equal(smBuffer(lsm), lbuf + 24);

	// long *a[2] with FC_FIXED_REPEAT: ids in the array, then the non-NULL pointee
	const ptrs = bytes([
		0x1d, 0x03, 0x08, 0x00, 0x4b, 0x5c, 0x47, 0x5c, 0x02, 0x00, 0x04, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00,
		0x00, 0x00, 0x12, 0x08, 0x08, 0x5c, 0x5b, 0x08, 0x5b,
	]);
	const pbuf = buffer();
	const psm = stubMsg({ client: true, buf: pbuf });
	await call(RPC, 'NdrFixedArrayMarshall', [psm, dwords([dwords([0x55]), 0]), ptrs]);
	assert.deepEqual(read(pbuf, 12), [...le(0x20000), 0, 0, 0, 0, ...le(0x55)]);
	const psrv = stubMsg({ client: false, buf: pbuf, length: 12 });
	const out = mem.heapAlloc(4, true);
	await call(RPC, 'NdrFixedArrayUnmarshall', [psrv, out, ptrs, 0]);
	assert.equal(mem.readU32(out), pbuf);
	assert.deepEqual([mem.readU32(pbuf), mem.readU32(pbuf + 4)], [pbuf + 8, 0]);
});

test('NDR top level pointers: unique NULL and non-NULL, NULL ref pointer raises', async () => {
	const t = await createSubsystem();
	const { mem, call, bytes, strA, buffer, read, stubMsg } = t;
	const up = bytes([0x12, 0x08, 0x22, 0x5c]);
	let buf = buffer();
	let sm = stubMsg({ client: true, buf });
	assert.equal((await call(RPC, 'NdrPointerBufferSize', [sm, 0, up])).popped, 12);
	assert.equal(mem.readU32(sm + 0x14), 4);
	await call(RPC, 'NdrPointerBufferSize', [sm, strA('ab'), up]);
	assert.equal(mem.readU32(sm + 0x14), 4 + 4 + 4 + 8 + 3);
	assert.equal((await call(RPC, 'NdrPointerMarshall', [sm, 0, up])).popped, 12);
	assert.deepEqual(read(buf, 4), [0, 0, 0, 0]);
	await call(RPC, 'NdrPointerMarshall', [sm, strA('ab'), up]);
	assert.deepEqual(read(buf + 4, 19), [...le(0x20000), 3, 0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0x61, 0x62, 0]);

	const cli = stubMsg({ client: true, buf, length: 23 });
	const pp = mem.heapAlloc(4, true);
	mem.writeU32(pp, 0x1234);
	assert.equal((await call(RPC, 'NdrPointerUnmarshall', [cli, pp, up, 0])).popped, 16);
	assert.equal(mem.readU32(pp), 0);
	await call(RPC, 'NdrPointerUnmarshall', [cli, pp, up, 0]);
	assert.equal(mem.readCString(mem.readU32(pp)), 'ab');
	assert.deepEqual(T.allocs.map((a) => a.size), [3]);

	await t.watchExceptions();
	buf = buffer();
	sm = stubMsg({ client: true, buf });
	const rp = bytes([0x11, 0x08, 0x08, 0x5c]);
	const r = await call(RPC, 'NdrPointerMarshall', [sm, 0, rp]);
	assert.equal(r.popped, 12);
	assert.deepEqual(t.exceptions(), [1780]);
});

// a CStdProxyBuffer whose interface pointer (`This`) holds the fake channel
function proxySetup(t, withChannel = true) {
	const { mem, thunk, dwords } = t;
	const vtbl = dwords(
		['QueryInterface', 'AddRef', 'Release', 'GetBuffer', 'SendReceive', 'FreeBuffer', 'GetDestCtx', 'IsConnected'].map(
			thunk
		)
	);
	const channel = dwords([vtbl, 1]);
	const iid = mem.heapAlloc(16, true);
	mem.writeU32(iid, 0x1234_5678);
	const proxyVtbl = dwords([iid, 0, 0, 0]);
	const pb = dwords([0, proxyVtbl + 4, 1, 0, withChannel ? channel : 0, 0]);
	return { self: pb + 4, channel, iid };
}

test('NDR proxy plumbing over IRpcChannelBuffer', async () => {
	const t = await createSubsystem();
	const { mem, call, bytes, dwords, strA, stubDesc } = t;
	const { self, channel, iid } = proxySetup(t);
	const msg = mem.heapAlloc(0x2c, true);
	const sm = mem.heapAlloc(0xdc, true);
	mem.writeU32(sm + 0x70, 0xffff_ffff);
	const desc = stubDesc();
	let r = await call(RPC, 'NdrProxyInitialize', [self, msg, sm, desc, 5]);
	assert.equal(r.popped, 20);
	assert.equal(mem.readU32(msg + 0x10), 5, 'ProcNum without RPC_FLAGS_VALID_BIT');
	assert.equal(mem.readU32(msg + 0x18), mem.readU32(desc));
	assert.equal(mem.readU32(sm), msg);
	assert.equal(mem.readU32(sm + 0x20), 1, 'IsClient');
	assert.equal(mem.readU32(sm + 0x48), mem.readU32(desc + 4));
	assert.equal(mem.readU32(sm + 0x60), desc);
	assert.equal(mem.readU32(sm + 0x70), 0xffff_0000, 'flag bits cleared');
	assert.equal(mem.readU32(sm + 0x84), channel);
	assert.equal(mem.readU32(sm + 0x74), 3, 'dwDestContext from the channel');
	assert.equal(mem.readU32(channel + 4), 2, 'the channel is AddRef-ed');

	const cstr = bytes([0x22, 0x5c]);
	const s = strA('hey');
	await call(RPC, 'NdrConformantStringBufferSize', [sm, s, cstr]);
	assert.equal((await call(RPC, 'NdrProxyGetBuffer', [self, sm])).popped, 8);
	assert.equal(T.getBuffer.length, 1);
	assert.deepEqual([T.getBuffer[0].len, T.getBuffer[0].riid, T.getBuffer[0].dataRep], [16, iid, 0x10]);
	assert.equal(mem.readU32(sm + 4), T.getBuffer[0].buffer);
	assert.equal(mem.readU8(sm + 0x38), 1, 'fBufferValid');
	assert.equal(mem.readU32(sm + 0x9c), 2, 'PROXY_MARSHAL');
	await call(RPC, 'NdrConformantStringMarshall', [sm, s, cstr]);

	const reply = dwords([0x2a]);
	Object.assign(T, { reply, replyLength: 4 });
	assert.equal((await call(RPC, 'NdrProxySendReceive', [self, sm])).popped, 8);
	assert.deepEqual(T.sent, [4, 0, 0, 0, 0, 0, 0, 0, 4, 0, 0, 0, 0x68, 0x65, 0x79, 0]);
	assert.deepEqual([4, 8, 0x0c].map((o) => mem.readU32(sm + o)), [reply, reply, reply + 4]);
	assert.equal(mem.readU32(sm + 0x9c), 4, 'PROXY_UNMARSHAL');

	// [out] long *: unmarshalled into the caller's variable, then cleared after a failure
	const outFmt = bytes([0x11, 0x0c, 0x08, 0x5c]);
	const out = mem.heapAlloc(4, true);
	const pp = dwords([out]);
	await call(RPC, 'NdrPointerUnmarshall', [sm, pp, outFmt, 0]);
	assert.equal(mem.readU32(out), 0x2a);
	assert.equal((await call(RPC, 'NdrClearOutParameters', [sm, outFmt, out])).popped, 12);
	assert.equal(mem.readU32(out), 0);

	assert.equal((await call(RPC, 'NdrProxyFreeBuffer', [self, sm])).popped, 8);
	assert.equal(T.freeBuffers, 1);
	assert.equal(mem.readU32(channel + 4), 1);
	assert.equal(mem.readU32(sm + 0x84), 0);

	// SendReceive failures: RPC_E_FAULT raises the server status, other HRESULTs themselves
	await t.watchExceptions();
	await call(RPC, 'NdrProxyInitialize', [self, msg, sm, desc, 3]);
	await call(RPC, 'NdrProxyGetBuffer', [self, sm]);
	Object.assign(T, { reply: 0, sendHr: 0x8001_0104, sendStatus: 1783 });
	r = await call(RPC, 'NdrProxySendReceive', [self, sm]);
	assert.equal(r.popped, 8);
	T.sendHr = 0x8007_0005;
	await call(RPC, 'NdrProxySendReceive', [self, sm]);
	assert.deepEqual(t.exceptions(), [1783, 0x8007_0005]);

	// a proxy without a channel raises CO_E_OBJNOTCONNECTED
	const lone = proxySetup(t, false);
	r = await call(RPC, 'NdrProxyInitialize', [lone.self, msg, sm, desc, 3]);
	assert.equal(r.popped, 20);
	assert.equal(t.exceptions().at(-1), 0x8004_01fd);
});

test('NDR stub plumbing: initialize, reply buffer, forwarding to the base stub', async () => {
	const t = await createSubsystem();
	const { mem, call, dwords, thunk, buffer, stubDesc } = t;
	const { channel, iid } = proxySetup(t);
	const req = buffer();
	const msg = mem.heapAlloc(0x2c, true);
	mem.writeU32(msg + 8, req);
	mem.writeU32(msg + 12, 12);
	const sm = mem.heapAlloc(0xdc, true);
	let r = await call(RPC, 'NdrStubInitialize', [msg, sm, stubDesc(), channel]);
	assert.equal(r.popped, 16);
	assert.deepEqual([4, 8, 0x0c].map((o) => mem.readU32(sm + o)), [req, req, req + 12]);
	assert.equal(mem.readU32(sm + 0x20), 0, 'IsClient');
	assert.equal(mem.readU32(sm + 0x84), channel);
	assert.equal(mem.readU32(sm + 0x74), 3);

	// CInterfaceStubHeader { piid, pServerInfo, DispatchTableCount, pDispatchTable } before the vtable
	const vt = dwords([iid, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
	const stub = dwords([vt + 16, 1]);
	mem.writeU32(sm + 0x14, 8);
	r = await call(RPC, 'NdrStubGetBuffer', [stub, channel, sm]);
	assert.equal(r.popped, 12);
	assert.deepEqual([T.getBuffer[0].len, T.getBuffer[0].riid, T.getBuffer[0].dataRep], [8, iid, 0x10]);
	assert.equal(mem.readU32(sm + 4), T.getBuffer[0].buffer);

	// CStdStubBuffer2: lpForwardingVtbl, pBaseStubBuffer, lpVtbl (This), ...
	const baseVt = dwords([0, 0, 0, 0, 0, thunk('Invoke')]);
	const base = dwords([baseVt, 1]);
	const stub2 = dwords([0, base, vt + 16, 1]);
	const phase = mem.heapAlloc(4, true);
	r = await call(RPC, 'NdrStubForwardingFunction', [stub2 + 8, channel, msg, phase]);
	assert.equal(r.popped, 16);
	assert.deepEqual(T.invokes, [[base, msg, channel]]);
	await t.watchExceptions();
	T.invokeHr = 0x8000_4001;
	await call(RPC, 'NdrStubForwardingFunction', [stub2 + 8, channel, msg, phase]);
	assert.deepEqual(t.exceptions(), [0x8000_4001]);
});

test('NdrServerCall: /Oi interpretation of in, string, out and return parameters', async () => {
	const t = await createSubsystem();
	const { mem, call, bytes, dwords, thunk, buffer, stubDesc } = t;
	// long Proc([in] long a, [in, string] char *s, [out] long *len)
	const proc = bytes([
		0x33, 0x40, 0x00, 0x00, 0x10, 0x00, 0x4e, 0x08, 0x4d, 0x01, 0x00, 0x00, 0x51, 0x01, 0x04, 0x00, 0x53, 0x08,
	]);
	const types = bytes([0x11, 0x08, 0x22, 0x5c, 0x11, 0x0c, 0x08, 0x5c]);
	const desc = stubDesc();
	mem.writeU32(desc + 0x20, types);
	const offsets = bytes([0, 0]);
	const info = dwords([desc, dwords([thunk('Mgr')]), proc, offsets, 0, 0, 0, 0]);
	const iface = mem.heapAlloc(0x44, true);
	mem.writeU32(iface + 0x3c, info);
	const req = buffer();
	mem.writeBytes(req, new Uint8Array([...le(5), ...le(4), 0, 0, 0, 0, ...le(4), 0x61, 0x62, 0x63, 0]));
	const msg = mem.heapAlloc(0x2c, true);
	mem.writeU32(msg + 8, req);
	mem.writeU32(msg + 12, 20);
	mem.writeU32(msg + 0x18, iface);
	let seen = null;
	T.mgr = (c) => {
		const [a, s, out] = [c.arg(0), c.arg(1), c.arg(2)];
		seen = { a, s, out, text: c.mem.readCString(s) };
		c.mem.writeU32(out, a + 3);
		return a * 100;
	};
	const r = await call(RPC, 'NdrServerCall', [msg]);
	assert.equal(r.popped, 4);
	assert.deepEqual([seen.a, seen.s, seen.text], [5, req + 16, 'abc']);
	assert.deepEqual(T.allocs.map((x) => x.size), [4]);
	assert.equal(seen.out, T.allocs[0].p);
	const reply = mem.readU32(msg + 8);
	assert.equal(reply & 7, 0);
	assert.equal(mem.readU32(msg + 12), 8);
	assert.deepEqual([mem.readU32(reply), mem.readU32(reply + 4)], [8, 500]);
	assert.deepEqual(T.frees, [], 'nothing outside the stack and the request buffer was allocated');
});

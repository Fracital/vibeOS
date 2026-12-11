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

const enc = new TextEncoder();
const dec = new TextDecoder();

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user']);
	const ensureParents = (p) => {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	};
	const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
	return {
		async readFile(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return dec.decode(b);
		},
		async writeFile(p, d) {
			ensureParents(p);
			files.set(p, enc.encode(d));
		},
		async readFileBytes(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return new Uint8Array(b);
		},
		async writeFileBytes(p, d) {
			ensureParents(p);
			files.set(p, new Uint8Array(d));
		},
		async readdir(p) {
			const prefix = p === '/' ? '/' : p + '/';
			const names = new Set();
			for (const d of dirs) if (d !== p && d.startsWith(prefix)) names.add(d.slice(prefix.length).split('/')[0]);
			for (const f of files.keys()) if (f.startsWith(prefix)) names.add(f.slice(prefix.length).split('/')[0]);
			return [...names].filter(Boolean);
		},
		async mkdir(p, o) {
			if (o?.recursive) ensureParents(p + '/x');
			dirs.add(p);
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

const { def } = await import('./apiCoverageCore.ts');

async function createSubsystem() {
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
		return { eax: cpu.eax >>> 0, edx: cpu.edx >>> 0, popped: (cpu.esp - espBefore - 4) >>> 0 };
	}
	const strW = (s) => {
		const p = mem.heapAlloc((s.length + 1) * 2, true);
		mem.writeWString(p, s, s.length + 1);
		return p;
	};
	const g = async (fn, args = []) => (await call(G, fn, args)).eax;
	// a memory DC with a 32bpp bitmap of w x h, filled white
	const canvas = async (w = 64, h = 64) => {
		const hdc = await g('CreateCompatibleDC', [0]);
		const bmp = await g('CreateBitmap', [w, h, 1, 32, 0]);
		await g('SelectObject', [hdc, bmp]);
		await g('PatBlt', [hdc, 0, 0, w, h, 0x00ff_0062]); // WHITENESS
		return hdc;
	};
	const pixel = (hdc, x, y) => g('GetPixel', [hdc, x, y]);
	const bits = async (fn, h) => {
		const n = await g(fn, fn === 'GetMetaFileBitsEx' ? [h, 0, 0] : [h, 0, 0]);
		const p = mem.heapAlloc(n, true);
		assert.equal(await g(fn, [h, n, p]), n);
		return mem.readBytes(p, n);
	};
	return { kernel, mem, cpu, win32, imports, call, strW, g, canvas, pixel, bits };
}

const G = 'gdi32.dll';
const RED = 0x0000ff;
const BLUE = 0xff0000;

// WMF records as [function, ...words]
function wmf(records) {
	const body = [];
	let max = 3;
	for (const [fn, ...w] of records) {
		const size = 3 + w.length;
		max = Math.max(max, size);
		body.push(size & 0xffff, size >>> 16, fn, ...w);
	}
	body.push(3, 0, 0);
	const total = 9 + body.length;
	const words = [1, 9, 0x300, total & 0xffff, total >>> 16, 4, max & 0xffff, max >>> 16, 0, ...body];
	const b = new Uint8Array(words.length * 2);
	const v = new DataView(b.buffer);
	words.forEach((x, i) => v.setUint16(i * 2, x & 0xffff, true));
	return b;
}

const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);

// function codes of every record in WMF bits
function wmfFunctions(b) {
	const v = view(b);
	const out = [];
	let off = 18;
	while (off + 6 <= b.length) {
		const size = v.getUint32(off, true);
		out.push(v.getUint16(off + 4, true));
		if (size < 3) break;
		off += size * 2;
	}
	return out;
}

function emfTypes(b) {
	const v = view(b);
	const out = [];
	let off = 0;
	while (off + 8 <= b.length) {
		out.push(v.getUint32(off, true));
		const size = v.getUint32(off + 4, true);
		if (size < 8) break;
		off += size;
	}
	return out;
}

test('gdi32 metafiles: CloseMetaFile bits are a well-formed WMF, empty or drawn', async () => {
	const { g, bits, canvas, pixel } = await createSubsystem();
	const empty = await g('CreateMetaFileW', [0]);
	assert.ok(empty !== 0);
	const hEmpty = await g('CloseMetaFile', [empty]);
	assert.ok(hEmpty !== 0);
	const eb = await bits('GetMetaFileBitsEx', hEmpty);
	assert.equal(eb.length, 24);
	assert.deepEqual(
		[0, 2, 4].map((o) => view(eb).getUint16(o, true)),
		[1, 9, 0x300]
	);
	assert.equal(view(eb).getUint32(6, true) * 2, eb.length);
	assert.deepEqual(wmfFunctions(eb), [0]);
	assert.equal(await g('CloseMetaFile', [empty]), 0, 'the DC is gone after CloseMetaFile');

	// a filled rectangle drawn by the engine becomes a raster record pair
	const mdc = await g('CreateMetaFileA', [0]);
	const brush = await g('CreateSolidBrush', [RED]);
	await g('SelectObject', [mdc, brush]);
	await g('Rectangle', [mdc, 10, 10, 30, 20]);
	const hmf = await g('CloseMetaFile', [mdc]);
	const b = await bits('GetMetaFileBitsEx', hmf);
	assert.equal(view(b).getUint32(6, true) * 2, b.length);
	const fns = wmfFunctions(b);
	assert.equal(fns[fns.length - 1], 0);
	assert.ok(fns.includes(0x0f43), 'META_STRETCHDIB');

	const dst = await canvas();
	assert.equal(await g('PlayMetaFile', [dst, hmf]), 1);
	assert.equal(await pixel(dst, 20, 15), RED);
	assert.equal(await pixel(dst, 5, 5), 0xffffff, 'pixels outside the drawing stay');
	assert.equal(await g('DeleteMetaFile', [hmf]), 1);
	assert.equal(await g('DeleteMetaFile', [hmf]), 0);
	assert.equal(await g('PlayMetaFile', [dst, hmf]), 0);
});

test('gdi32 metafiles: PlayMetaFile replays objects, mapping and primitives', async () => {
	const { g, mem, canvas, pixel } = await createSubsystem();
	const b = wmf([
		[0x02fc, 0, RED & 0xffff, RED >>> 16, 0], // CREATEBRUSHINDIRECT -> slot 0
		[0x02fa, 5, 0, 0, 0, 0], // CREATEPENINDIRECT PS_NULL -> slot 1
		[0x012d, 0],
		[0x012d, 1],
		[0x020b, 100, 100], // SETWINDOWORG (y, x)
		[0x041b, 120, 120, 110, 110], // RECTANGLE (b, r, t, l) -> device 10..20
		[0x01f0, 0], // DELETEOBJECT slot 0
		[0x02fc, 0, BLUE & 0xffff, BLUE >>> 16, 0], // reuses slot 0
		[0x012d, 0],
		[0x0324, 3, 130, 130, 150, 130, 130, 150], // POLYGON
	]);
	const p = mem.heapAlloc(b.length, true);
	mem.writeBytes(p, b);
	const hmf = await g('SetMetaFileBitsEx', [b.length, p]);
	assert.ok(hmf !== 0);
	const dst = await canvas();
	assert.equal(await g('PlayMetaFile', [dst, hmf]), 1);
	assert.equal(await pixel(dst, 15, 15), RED);
	assert.equal(await pixel(dst, 34, 34), BLUE);
	assert.equal(await pixel(dst, 40, 10), 0xffffff);
	// the DC state is restored after playback
	const org = mem.heapAlloc(8, true);
	await g('GetWindowOrgEx', [dst, org]);
	assert.equal(mem.readI32(org), 0);

	// bits round trip exactly; a malformed header is refused
	const out = mem.heapAlloc(b.length, true);
	assert.equal(await g('GetMetaFileBitsEx', [hmf, b.length, out]), b.length);
	assert.deepEqual([...mem.readBytes(out, b.length)], [...b]);
	mem.writeU16(p + 2, 7);
	assert.equal(await g('SetMetaFileBitsEx', [b.length, p]), 0);
	assert.equal(mem.getLastError(), 13);
});

test('gdi32 metafiles: CopyMetaFile writes the file GetMetaFile reads back, placeable too', async () => {
	const { g, mem, strW, kernel, bits } = await createSubsystem();
	const b = wmf([[0x0201, 0x1234, 0x56]]);
	const p = mem.heapAlloc(b.length, true);
	mem.writeBytes(p, b);
	const hmf = await g('SetMetaFileBitsEx', [b.length, p]);
	const copy = await g('CopyMetaFileW', [hmf, strW('C:\\pic.wmf')]);
	assert.ok(copy !== 0 && copy !== hmf);
	const onDisk = await kernel.fs.readFileBytes(kernel.objectManager.windowsToPosix('C:\\pic.wmf'));
	assert.deepEqual([...onDisk], [...b]);
	const back = await g('GetMetaFileW', [strW('C:\\pic.wmf')]);
	assert.deepEqual([...(await bits('GetMetaFileBitsEx', back))], [...b]);
	assert.ok((await g('CopyMetaFileA', [hmf, 0])) !== 0, 'a memory copy');

	const placeable = new Uint8Array(22 + b.length);
	new DataView(placeable.buffer).setUint32(0, 0x9ac6_cdd7, true);
	placeable.set(b, 22);
	await kernel.fs.writeFileBytes(kernel.objectManager.windowsToPosix('C:\\clip.wmf'), placeable);
	const fromPlaceable = await g('GetMetaFileW', [strW('C:\\clip.wmf')]);
	assert.deepEqual([...(await bits('GetMetaFileBitsEx', fromPlaceable))], [...b]);
	assert.equal(await g('GetMetaFileW', [strW('C:\\missing.wmf')]), 0);
	assert.equal(mem.getLastError(), 2);
});

test('gdi32 metafiles: EnumMetaFile hands every record to the callback, PlayMetaFileRecord draws it', async () => {
	const { g, mem, imports, canvas, pixel } = await createSubsystem();
	const seen = [];
	def('vibe-test.dll', 'MetaEnumProc', 5, async (c) => {
		const mr = c.arg(2);
		seen.push(c.mem.readU16(mr + 4));
		await c.callHle(G, 'PlayMetaFileRecord', [c.arg(0), c.arg(1), mr, c.arg(3)]);
		c.ret(1);
	});
	const b = wmf([
		[0x02fc, 0, RED & 0xffff, RED >>> 16, 0],
		[0x012d, 0],
		[0x041b, 20, 20, 4, 4],
	]);
	const p = mem.heapAlloc(b.length, true);
	mem.writeBytes(p, b);
	const hmf = await g('SetMetaFileBitsEx', [b.length, p]);
	const dst = await canvas();
	const proc = imports.register('vibe-test.dll', 'MetaEnumProc').thunkAddr;
	assert.equal(await g('EnumMetaFile', [dst, hmf, proc, 0]), 1);
	assert.deepEqual(seen, [0x02fc, 0x012d, 0x041b, 0]);
	assert.equal(await pixel(dst, 10, 10), RED);
});

test('gdi32 enhanced metafiles: header, description, bits and playback into a rectangle', async () => {
	const { g, mem, strW, bits, canvas, pixel, kernel } = await createSubsystem();
	// frame of 0..1000 x 0..1000 hundredths of a millimetre
	const frame = mem.heapAlloc(16, true);
	[0, 0, 1000, 1000].forEach((v, i) => mem.writeU32(frame + i * 4, v));
	const desc = mem.heapAlloc(64, true);
	mem.writeWString(desc, 'App', 4);
	mem.writeWString(desc + 8, 'Pic', 4);
	const edc = await g('CreateEnhMetaFileW', [0, strW('C:\\pic.emf'), frame, desc]);
	assert.ok(edc !== 0);
	await g('SelectObject', [edc, await g('CreateSolidBrush', [BLUE])]);
	await g('Rectangle', [edc, 0, 0, 10, 10]);
	const hemf = await g('CloseEnhMetaFile', [edc]);
	assert.ok(hemf !== 0);
	const eb = await bits('GetEnhMetaFileBits', hemf);
	const v = view(eb);
	assert.equal(v.getUint32(40, true), 0x464d_4520);
	assert.equal(v.getUint32(48, true), eb.length);
	const types = emfTypes(eb);
	assert.equal(types[0], 1);
	assert.equal(types[types.length - 1], 14);
	assert.equal(v.getUint32(52, true), types.length);
	assert.ok(types.includes(81), 'EMR_STRETCHDIBITS');
	assert.deepEqual(
		[24, 28, 32, 36].map((o) => v.getInt32(o, true)),
		[0, 0, 1000, 1000]
	);
	const onDisk = await kernel.fs.readFileBytes(kernel.objectManager.windowsToPosix('C:\\pic.emf'));
	assert.equal(onDisk.length, eb.length);

	const hdr = mem.heapAlloc(108, true);
	assert.equal(await g('GetEnhMetaFileHeader', [hemf, 0, 0]), v.getUint32(4, true));
	assert.equal(await g('GetEnhMetaFileHeader', [hemf, 108, hdr]), 108);
	assert.equal(mem.readU32(hdr + 48), eb.length);
	assert.equal(await g('GetEnhMetaFileDescriptionW', [hemf, 0, 0]), 9);
	const d = mem.heapAlloc(32, true);
	assert.equal(await g('GetEnhMetaFileDescriptionA', [hemf, 16, d]), 9);
	assert.equal(mem.readCString(d), 'App');
	assert.equal(mem.readCString(d + 4), 'Pic');
	assert.equal(await g('GetEnhMetaFilePaletteEntries', [hemf, 0, 0]), 0);

	// the 10x10 square fills the left part of the frame; scaled 2x into the target
	const dst = await canvas();
	const rc = mem.heapAlloc(16, true);
	const framePx = Math.round((10 * 96) / 25.4) + 1;
	[0, 0, framePx * 2, framePx * 2].forEach((x, i) => mem.writeU32(rc + i * 4, x));
	assert.equal(await g('PlayEnhMetaFile', [dst, hemf, rc]), 1);
	assert.equal(await pixel(dst, 10, 10), BLUE);
	assert.equal(await pixel(dst, 30, 30), 0xffffff);

	// bits round trip, and a disk copy reads back
	const p = mem.heapAlloc(eb.length, true);
	mem.writeBytes(p, eb);
	const again = await g('SetEnhMetaFileBits', [eb.length, p]);
	assert.deepEqual([...(await bits('GetEnhMetaFileBits', again))], [...eb]);
	assert.ok((await g('CopyEnhMetaFileW', [again, strW('C:\\copy.emf')])) !== 0);
	const fromDisk = await g('GetEnhMetaFileW', [strW('C:\\copy.emf')]);
	assert.equal((await bits('GetEnhMetaFileBits', fromDisk)).length, eb.length);
	assert.equal(await g('DeleteEnhMetaFile', [again]), 1);
	assert.equal(await g('DeleteEnhMetaFile', [again]), 0);
});

test('gdi32 enhanced metafiles: WMF and EMF convert both ways and keep their drawing', async () => {
	const { g, mem, bits, canvas, pixel } = await createSubsystem();
	const b = wmf([
		[0x02fc, 0, RED & 0xffff, RED >>> 16, 0],
		[0x012d, 0],
		[0x041b, 30, 30, 2, 2],
	]);
	const p = mem.heapAlloc(b.length, true);
	mem.writeBytes(p, b);
	const hemf = await g('SetWinMetaFileBits', [b.length, p, 0, 0]);
	assert.ok(hemf !== 0);
	const eb = await bits('GetEnhMetaFileBits', hemf);
	assert.deepEqual(emfTypes(eb), [1, 39, 37, 43, 40, 14]);
	const n = await g('GetWinMetaFileBits', [hemf, 0, 0, 1, 0]);
	const out = mem.heapAlloc(n, true);
	assert.equal(await g('GetWinMetaFileBits', [hemf, n, out, 1, 0]), n);
	const wb = mem.readBytes(out, n);
	assert.deepEqual(wmfFunctions(wb), [0x0103, 0x02fc, 0x012d, 0x041b, 0x01f0, 0]);
	const hmf = await g('SetMetaFileBitsEx', [n, out]);
	const dst = await canvas();
	await g('PlayMetaFile', [dst, hmf]);
	assert.equal(await pixel(dst, 16, 16), RED);
	assert.equal(await pixel(dst, 40, 40), 0xffffff);
});

test('gdi32 metafiles: a metafile played into a metafile DC is copied as vector records', async () => {
	const { g, mem, bits } = await createSubsystem();
	const b = wmf([[0x041b, 30, 30, 2, 2]]);
	const p = mem.heapAlloc(b.length, true);
	mem.writeBytes(p, b);
	const src = await g('SetMetaFileBitsEx', [b.length, p]);
	const mdc = await g('CreateMetaFileW', [0]);
	await g('PlayMetaFile', [mdc, src]);
	const out = await bits('GetMetaFileBitsEx', await g('CloseMetaFile', [mdc]));
	assert.deepEqual(wmfFunctions(out), [0x001e, 0x041b, 0x0127, 0]);
});

test('gdi32 paths: bracket state, ArcTo segments, GetPath and regions', async () => {
	const { g, call, mem, canvas } = await createSubsystem();
	const hdc = await canvas();
	assert.equal(await g('EndPath', [hdc]), 0);
	assert.equal(mem.getLastError(), 1003);
	const r = await call(G, 'BeginPath', [hdc]);
	assert.equal(r.popped, 4);
	assert.equal(r.eax, 1);
	assert.equal(await g('StrokePath', [hdc]), 0, 'the path is still open');
	await g('MoveToEx', [hdc, 10, 30, 0]);
	assert.equal((await call(G, 'ArcTo', [hdc, 10, 10, 50, 50, 50, 30, 10, 30])).popped, 36);
	assert.equal(await g('CloseFigure', [hdc]), 1);
	assert.equal(await g('EndPath', [hdc]), 1);
	const count = await g('GetPath', [hdc, 0, 0, 0]);
	assert.ok(count > 4);
	const pts = mem.heapAlloc(count * 8, true);
	const types = mem.heapAlloc(count, true);
	assert.equal(await g('GetPath', [hdc, pts, types, count - 1]), 0xffff_ffff);
	assert.equal(await g('GetPath', [hdc, pts, types, count]), count);
	assert.equal(mem.readU8(types), 6); // PT_MOVETO
	assert.equal(mem.readU8(types + count - 1) & 1, 1); // PT_CLOSEFIGURE
	// the arc runs counterclockwise from (50, 30) over the top to (10, 30)
	assert.equal(mem.readI32(pts + 8), 50);
	const rgn = await g('PathToRegion', [hdc]);
	assert.ok(rgn !== 0);
	const box = mem.heapAlloc(16, true);
	await g('GetRgnBox', [rgn, box]);
	const [l, t, rr, b] = [0, 4, 8, 12].map((o) => mem.readI32(box + o));
	assert.ok(
		l >= 10 && l <= 11 && rr >= 49 && rr <= 50 && t >= 10 && t <= 11 && b >= 29 && b <= 31,
		`${l} ${t} ${rr} ${b}`
	);
	assert.equal(await g('GetPath', [hdc, 0, 0, 0]), 0xffff_ffff, 'PathToRegion consumed the path');
	await g('BeginPath', [hdc]);
	assert.equal(await g('AbortPath', [hdc]), 1);
	assert.equal(await g('CloseFigure', [hdc]), 0);
	// an empty bracket leaves the clip alone
	await g('BeginPath', [hdc]);
	await g('EndPath', [hdc]);
	assert.equal(await g('SelectClipPath', [hdc, 5]), 1);
});

test('gdi32 regions and placement: CreatePolyPolygonRgn, GetCharacterPlacementW, PlgBlt', async () => {
	const { g, call, mem, strW, canvas, pixel } = await createSubsystem();
	// two squares, the second inside the first: ALTERNATE punches a hole
	const pts = mem.heapAlloc(64, true);
	[0, 0, 40, 0, 40, 40, 0, 40, 10, 10, 30, 10, 30, 30, 10, 30].forEach((v, i) => mem.writeU32(pts + i * 4, v));
	const counts = mem.heapAlloc(8, true);
	mem.writeU32(counts, 4);
	mem.writeU32(counts + 4, 4);
	const rgn = await g('CreatePolyPolygonRgn', [pts, counts, 2, 1]);
	assert.ok(rgn !== 0);
	assert.equal(await g('PtInRegion', [rgn, 5, 5]), 1);
	assert.equal(await g('PtInRegion', [rgn, 20, 20]), 0);
	const wind = await g('CreatePolyPolygonRgn', [pts, counts, 2, 2]);
	assert.equal(await g('PtInRegion', [wind, 20, 20]), 1);
	assert.equal(await g('CreatePolyPolygonRgn', [pts, counts, 2, 9]), 0);

	const hdc = await canvas();
	const s = strW('Hello');
	const size = mem.heapAlloc(8, true);
	await g('GetTextExtentPoint32W', [hdc, s, 5, size]);
	const res = mem.heapAlloc(36, true);
	const dx = mem.heapAlloc(20, true);
	const caret = mem.heapAlloc(20, true);
	mem.writeU32(res, 36);
	mem.writeU32(res + 12, dx);
	mem.writeU32(res + 16, caret);
	mem.writeU32(res + 28, 5);
	const r = await call(G, 'GetCharacterPlacementW', [hdc, s, 5, 0, res, 0]);
	assert.equal(r.popped, 24);
	assert.equal(r.eax & 0xffff, mem.readU32(size));
	assert.equal(mem.readU32(res + 28), 5);
	assert.equal(mem.readU32(caret), 0);
	assert.equal(mem.readU32(caret + 4), mem.readU32(dx));

	// PlgBlt: axis-aligned copy and a 90 degree turn
	const src = await canvas(8, 8);
	await g('SelectObject', [src, await g('CreateSolidBrush', [RED])]);
	await g('PatBlt', [src, 0, 0, 4, 8, 0x00f0_0021]); // left half red
	const corners = mem.heapAlloc(24, true);
	[10, 10, 18, 10, 10, 18].forEach((v, i) => mem.writeU32(corners + i * 4, v));
	assert.equal(await g('PlgBlt', [hdc, corners, src, 0, 0, 8, 8, 0, 0, 0]), 1);
	assert.equal(await pixel(hdc, 11, 14), RED);
	assert.equal(await pixel(hdc, 16, 14), 0xffffff);
	// upper-left at (48, 10), x axis pointing down, y axis pointing left
	[48, 10, 48, 18, 40, 10].forEach((v, i) => mem.writeU32(corners + i * 4, v));
	assert.equal(await g('PlgBlt', [hdc, corners, src, 0, 0, 8, 8, 0, 0, 0]), 1);
	assert.equal(await pixel(hdc, 46, 11), RED);
	assert.equal(await pixel(hdc, 46, 17), 0xffffff);
});

test('gdi32 leftovers: stretch mode, font enumeration, bitmap attributes, script strings', async () => {
	const { g, call, mem, strW, canvas } = await createSubsystem();
	const hdc = await canvas();
	const r = await call(G, 'GetStretchBltMode', [hdc]);
	assert.equal(r.popped, 4);
	assert.equal(r.eax, 3);
	assert.equal(await g('GetStretchBltMode', [0x1234]), 0);
	assert.equal(await g('SetFontEnumeration', [2]), 0);
	assert.equal(await g('SetFontEnumeration', [0]), 2);
	const bmp = await g('CreateBitmap', [4, 4, 1, 32, 0]);
	assert.equal(await g('SetBitmapAttributes', [bmp, 1]), bmp);
	assert.equal(await g('ClearBitmapAttributes', [bmp, 1]), bmp);
	assert.equal(await g('SetBitmapAttributes', [hdc, 1]), 0);
	const pp = mem.heapAlloc(4, true);
	const sa = await call(G, 'ScriptStringAnalyse', [hdc, strW('ab cd'), 5, 0, -1, 0, 0, 0, 0, 0, 0, 0, pp]);
	assert.equal(sa.popped, 52);
	assert.equal(sa.eax, 0);
	const attrs = await g('ScriptString_pLogAttr', [mem.readU32(pp)]);
	assert.deepEqual([...mem.readBytes(attrs, 5)], [12, 4, 6, 13, 4]);
	assert.equal(await g('ScriptStringFree', [pp]), 0);
	assert.equal(mem.readU32(pp), 0);
	assert.equal(await g('GdiDrawStream', [hdc, 0, 0]), 0);
	assert.equal(await g('D3DKMTOpenAdapterFromLuid', [pp]), 0xc000_000d);
});

// ole32 exports without another handler in the Win32 HLE, with the COM objects
// they hand out implemented here: IMalloc over CoTaskMem*, IStream over an
// HGLOBAL, a file or memory, IBindCtx, IRunningObjectTable, the OLE and data
// advise holders, and an IDataObject over the Win32 clipboard. In-process
// interface marshaling (CoMarshalInterThreadInterfaceInStream and friends)
// carries the interface pointer itself: every thread shares one address space.

import { CoverageCall, ComClass, callComMethod, def, defConst, readGuid, writeGuid } from './apiCoverageCore';

const OLE = 'ole32.dll';
const S_OK = 0;
const S_FALSE = 1;
const E_NOTIMPL = 0x8000_4001;
const E_NOINTERFACE = 0x8000_4002;
const E_POINTER = 0x8000_4003;
const E_FAIL = 0x8000_4005;
const E_INVALIDARG = 0x8007_0057;
const E_OUTOFMEMORY = 0x8007_000e;
const STG_E_INVALIDFUNCTION = 0x8003_0001;
const STG_E_READFAULT = 0x8003_001e;
const STG_E_FILENOTFOUND = 0x8003_0002;
const REGDB_E_CLASSNOTREG = 0x8004_0154;
const MK_E_UNAVAILABLE = 0x8004_01e3;
const OLE_E_ADVISENOTSUPPORTED = 0x8004_0003;
const CONNECT_E_NOCONNECTION = 0x8004_0200;
const DV_E_FORMATETC = 0x8004_0064;
const DRAGDROP_S_DROP = 0x0004_0100;
const DRAGDROP_S_CANCEL = 0x0004_0101;
const DRAGDROP_E_NOTREGISTERED = 0x8004_0100;
const DRAGDROP_E_ALREADYREGISTERED = 0x8004_0101;

// Per-kernel HWND -> IDropTarget* registry shared with liberntDlls.ts RegisterDragDrop/RevokeDragDrop.
const dropTargetRegistries = new WeakMap<object, Map<number, number>>();

function getDropTargetMap(kernel: object): Map<number, number> {
	let m = dropTargetRegistries.get(kernel);
	if (!m) {
		m = new Map();
		dropTargetRegistries.set(kernel, m);
	}
	return m;
}

export function registerDropTarget(kernel: object, hwnd: number, pDropTarget: number): number {
	const h = hwnd >>> 0;
	const dt = pDropTarget >>> 0;
	if (h === 0 || dt === 0) return E_INVALIDARG;
	const m = getDropTargetMap(kernel);
	if (m.has(h)) return DRAGDROP_E_ALREADYREGISTERED;
	m.set(h, dt);
	return S_OK;
}

export function revokeDropTarget(kernel: object, hwnd: number): number {
	const h = hwnd >>> 0;
	const m = dropTargetRegistries.get(kernel);
	if (!m || !m.has(h)) return DRAGDROP_E_NOTREGISTERED;
	const prev = m.get(h)!;
	m.delete(h);
	return prev;
}

export function getDropTarget(kernel: object, hwnd: number): number {
	const m = dropTargetRegistries.get(kernel);
	if (!m) return 0;
	return m.get(hwnd >>> 0) ?? 0;
}
const OLEOBJ_E_NOVERBS = 0x8004_0180;
const OLE_S_USEREG = 0x0004_0000;

const IID_ISEQUENTIALSTREAM = '{0C733A30-2A1C-11CE-ADE5-00AA0044773D}';
const IID_ISTREAM = '{0000000C-0000-0000-C000-000000000046}';
const IID_IMALLOC = '{00000002-0000-0000-C000-000000000046}';
const IID_IBINDCTX = '{0000000E-0000-0000-C000-000000000046}';
const IID_IRUNNINGOBJECTTABLE = '{00000010-0000-0000-C000-000000000046}';
const IID_IOLEADVISEHOLDER = '{00000111-0000-0000-C000-000000000046}';
const IID_IDATAADVISEHOLDER = '{00000110-0000-0000-C000-000000000046}';
const IID_IDATAOBJECT = '{0000010E-0000-0000-C000-000000000046}';
const IID_IPERSISTSTREAM = '{00000109-0000-0000-C000-000000000046}';
const CLSID_NULL = '{00000000-0000-0000-0000-000000000000}';

const comRelease = (c: CoverageCall, p: number): Promise<number> =>
	p === 0 ? Promise.resolve(0) : callComMethod(c, p, 2, []);
const comAddRef = (c: CoverageCall, p: number): Promise<number> =>
	p === 0 ? Promise.resolve(0) : callComMethod(c, p, 1, []);
const comQi = async (c: CoverageCall, p: number, iid: string, ppv: number): Promise<number> => {
	const g = c.scratch(16);
	writeGuid(c.mem, g, iid);
	const r = await callComMethod(c, p, 0, [g, ppv]);
	c.mem.heapFree(g);
	return r;
};
const taskStr = async (c: CoverageCall, s: string): Promise<number> => {
	const p = await c.callHle('ole32.dll', 'CoTaskMemAlloc', [(s.length + 1) * 2]);
	if (p !== 0) c.mem.writeWString(p, s, s.length + 1);
	return p;
};

// ---------------------------------------------------------------------------
// IMalloc

const mallocClass = new ComClass<object>(
	'IMalloc',
	[IID_IMALLOC],
	[
		{ name: 'Alloc', argc: 1, fn: async (c) => c.ret(await c.callHle('ole32.dll', 'CoTaskMemAlloc', [c.arg(1)])) },
		{
			name: 'Realloc',
			argc: 2,
			fn: async (c) => c.ret(await c.callHle('ole32.dll', 'CoTaskMemRealloc', [c.arg(1), c.arg(2)])),
		},
		{
			name: 'Free',
			argc: 1,
			fn: async (c) => {
				await c.callHle('ole32.dll', 'CoTaskMemFree', [c.arg(1)]);
				c.ret(0);
			},
		},
		{ name: 'GetSize', argc: 1, fn: (c) => c.ret(c.arg(1) === 0 ? 0xffff_ffff : c.mem.heapSize(c.arg(1))) },
		{ name: 'DidAlloc', argc: 1, fn: (c) => c.ret(c.arg(1) === 0 ? 0xffff_ffff : 1) },
		{ name: 'HeapMinimize', argc: 0, fn: (c) => c.ret(0) },
	]
);
let theMalloc = 0;
def(OLE, 'CoGetMalloc', 2, (c) => {
	if (c.arg(1) === 0) return c.ret(E_INVALIDARG);
	if (theMalloc === 0) {
		theMalloc = mallocClass.create(c, {});
		// the task allocator is never freed
		c.mem.writeU32(theMalloc + 4, 0x4000_0000);
	}
	c.mem.writeU32(c.arg(1), theMalloc);
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// IStream

interface StreamData {
	bytes: Uint8Array;
	size: number;
	hglobal: number;
	deleteOnRelease: boolean;
	posixPath: string | null;
	writable: boolean;
	dirty: boolean;
	refs: number;
	name: string;
}
interface StreamState {
	data: StreamData;
	pos: number;
}

const ensureCap = (d: StreamData, n: number): void => {
	if (n <= d.bytes.length) return;
	const next = new Uint8Array(Math.max(n, d.bytes.length * 2, 256));
	next.set(d.bytes.subarray(0, d.size));
	d.bytes = next;
};

// the HGLOBAL mirrors the stream so GetHGlobalFromStream and the caller's own GlobalLock see the bytes
const syncHGlobal = async (c: CoverageCall, d: StreamData): Promise<void> => {
	if (d.hglobal === 0) return;
	let cap = await c.callHle('kernel32.dll', 'GlobalSize', [d.hglobal]);
	if (cap < d.size) {
		const h = await c.callHle('kernel32.dll', 'GlobalReAlloc', [d.hglobal, Math.max(d.size, 1), 0x2]); // GMEM_MOVEABLE
		if (h !== 0) d.hglobal = h;
		cap = await c.callHle('kernel32.dll', 'GlobalSize', [d.hglobal]);
	}
	const p = await c.callHle('kernel32.dll', 'GlobalLock', [d.hglobal]);
	if (p !== 0) {
		c.mem.writeBytes(p, d.bytes.subarray(0, Math.min(d.size, cap)));
		await c.callHle('kernel32.dll', 'GlobalUnlock', [d.hglobal]);
	}
};
const flushFile = async (c: CoverageCall, d: StreamData): Promise<void> => {
	if (d.posixPath && d.dirty) {
		await c.host.kernel.fs.writeFileBytes(d.posixPath, d.bytes.slice(0, d.size));
		d.dirty = false;
	}
};

const streamClass: ComClass<StreamState> = new ComClass<StreamState>(
	'IStream',
	[IID_ISEQUENTIALSTREAM, IID_ISTREAM],
	[
		{
			name: 'Read',
			argc: 3,
			fn: (c, _self, s) => {
				const [pv, cb, pcbRead] = [c.arg(1), c.arg(2), c.arg(3)];
				const n = Math.max(0, Math.min(cb, s.data.size - s.pos));
				if (n > 0) c.mem.writeBytes(pv, s.data.bytes.subarray(s.pos, s.pos + n));
				s.pos += n;
				if (pcbRead !== 0) c.mem.writeU32(pcbRead, n);
				c.ret(n < cb ? S_FALSE : S_OK);
			},
		},
		{
			name: 'Write',
			argc: 3,
			fn: async (c, _self, s) => {
				const [pv, cb, pcbWritten] = [c.arg(1), c.arg(2), c.arg(3)];
				if (!s.data.writable) return c.ret(0x8003_0005); // STG_E_ACCESSDENIED
				ensureCap(s.data, s.pos + cb);
				if (cb > 0) s.data.bytes.set(c.mem.readBytes(pv, cb), s.pos);
				s.pos += cb;
				s.data.size = Math.max(s.data.size, s.pos);
				s.data.dirty = true;
				if (pcbWritten !== 0) c.mem.writeU32(pcbWritten, cb);
				await syncHGlobal(c, s.data);
				c.ret(S_OK);
			},
		},
		{
			name: 'Seek',
			argc: 4,
			fn: (c, _self, s) => {
				// dlibMove is a LARGE_INTEGER in two stack slots, then dwOrigin and plibNewPosition
				const move = Number(BigInt.asIntN(64, (BigInt(c.arg(2)) << 32n) | BigInt(c.arg(1))));
				const origin = c.arg(3);
				const out = c.arg(4);
				const base = origin === 0 ? 0 : origin === 1 ? s.pos : origin === 2 ? s.data.size : -1;
				if (base < 0) return c.ret(STG_E_INVALIDFUNCTION);
				const next = base + move;
				if (next < 0) return c.ret(STG_E_INVALIDFUNCTION);
				s.pos = next;
				if (out !== 0) c.mem.writeU64(out, BigInt(next));
				c.ret(S_OK);
			},
		},
		{
			name: 'SetSize',
			argc: 2,
			fn: async (c, _self, s) => {
				const n = c.arg(1);
				ensureCap(s.data, n);
				if (n > s.data.size) s.data.bytes.fill(0, s.data.size, n);
				s.data.size = n;
				s.data.dirty = true;
				await syncHGlobal(c, s.data);
				c.ret(S_OK);
			},
		},
		{
			name: 'CopyTo',
			argc: 5,
			fn: async (c, _self, s) => {
				const [dst, cb, pRead, pWritten] = [c.arg(1), c.arg(2), c.arg(4), c.arg(5)];
				const want = c.arg(3) !== 0 ? s.data.size : cb;
				const n = Math.max(0, Math.min(want, s.data.size - s.pos));
				const tmp = c.scratch(n);
				c.mem.writeBytes(tmp, s.data.bytes.subarray(s.pos, s.pos + n));
				const w = c.scratch(4);
				const r = await callComMethod(c, dst, 4, [tmp, n, w]);
				const written = c.mem.readU32(w);
				c.mem.heapFree(tmp);
				c.mem.heapFree(w);
				s.pos += n;
				if (pRead !== 0) c.mem.writeU64(pRead, BigInt(n));
				if (pWritten !== 0) c.mem.writeU64(pWritten, BigInt(written));
				c.ret(r);
			},
		},
		{
			name: 'Commit',
			argc: 1,
			fn: async (c, _self, s) => {
				await flushFile(c, s.data);
				c.ret(S_OK);
			},
		},
		{ name: 'Revert', argc: 0, fn: (c) => c.ret(S_OK) },
		{ name: 'LockRegion', argc: 5, fn: (c) => c.ret(STG_E_INVALIDFUNCTION) },
		{ name: 'UnlockRegion', argc: 5, fn: (c) => c.ret(STG_E_INVALIDFUNCTION) },
		{
			name: 'Stat',
			argc: 2,
			fn: async (c, _self, s) => {
				const p = c.arg(1);
				if (p === 0) return c.ret(E_POINTER);
				c.mem.zero(p, 72);
				// STATFLAG_NONAME 1
				if ((c.arg(2) & 1) === 0 && s.data.name !== '') c.mem.writeU32(p, await taskStr(c, s.data.name));
				c.mem.writeU32(p + 4, 2); // STGTY_STREAM
				c.mem.writeU64(p + 8, BigInt(s.data.size));
				for (const o of [16, 24, 32]) c.writeFileTime(p + o, Date.now());
				c.mem.writeU32(p + 40, s.data.writable ? 2 : 0); // STGM_READWRITE
				c.ret(S_OK);
			},
		},
		{
			name: 'Clone',
			argc: 1,
			fn: (c, _self, s) => {
				if (c.arg(1) === 0) return c.ret(E_POINTER);
				s.data.refs++;
				c.mem.writeU32(c.arg(1), streamClass.create(c, { data: s.data, pos: s.pos }));
				c.ret(S_OK);
			},
		},
	]
);
streamClass.onFinalRelease = async (c, _self, s) => {
	s.data.refs--;
	if (s.data.refs > 0) return;
	await flushFile(c, s.data);
	if (s.data.hglobal !== 0 && s.data.deleteOnRelease) await c.callHle('kernel32.dll', 'GlobalFree', [s.data.hglobal]);
};

const newStream = (c: CoverageCall, init: Partial<StreamData> & { bytes: Uint8Array }): number =>
	streamClass.create(c, {
		data: {
			size: init.bytes.length,
			hglobal: 0,
			deleteOnRelease: false,
			posixPath: null,
			writable: true,
			dirty: false,
			refs: 1,
			name: '',
			...init,
		},
		pos: 0,
	});

def(OLE, 'CreateStreamOnHGlobal', 3, async (c) => {
	const [hIn, del, pp] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pp === 0) return c.ret(E_INVALIDARG);
	let h = hIn;
	let bytes = new Uint8Array(0);
	if (h === 0) {
		h = await c.callHle('kernel32.dll', 'GlobalAlloc', [0x42, 0]); // GHND
		if (h === 0) return c.ret(E_OUTOFMEMORY);
	} else {
		const size = await c.callHle('kernel32.dll', 'GlobalSize', [h]);
		const p = await c.callHle('kernel32.dll', 'GlobalLock', [h]);
		if (p !== 0 && size > 0) bytes = c.mem.readBytes(p, size).slice();
		await c.callHle('kernel32.dll', 'GlobalUnlock', [h]);
	}
	c.mem.writeU32(pp, newStream(c, { bytes, hglobal: h, deleteOnRelease: del !== 0 }));
	c.ret(S_OK);
});
def(OLE, 'GetHGlobalFromStream', 2, async (c) => {
	const s = streamClass.stateOf(c.arg(0));
	if (c.arg(1) === 0) return c.ret(E_INVALIDARG);
	if (!s || s.data.hglobal === 0) return c.ret(E_INVALIDARG);
	await syncHGlobal(c, s.data);
	c.mem.writeU32(c.arg(1), s.data.hglobal);
	c.ret(S_OK);
});

// STGM_WRITE 1, STGM_READWRITE 2, STGM_CREATE 0x1000, STGM_DELETEONRELEASE 0x04000000
const openFileStream = async (c: CoverageCall, path: string, mode: number, create: boolean): Promise<number> => {
	const pp = c.arg(c.fn === 'SHCreateStreamOnFileEx' ? 5 : 2);
	if (pp === 0) return E_INVALIDARG;
	const full = c.fullPath(path);
	const posix = c.winToPosix(full);
	let bytes = new Uint8Array(0);
	const exists = await c.host.kernel.fs.exists(posix);
	if ((mode & 0x1000) === 0 && !create) {
		if (!exists) return 0x8007_0002;
		bytes = (await c.host.kernel.fs.readFileBytes(posix)).slice();
	} else if (!exists || mode & 0x1000) {
		await c.host.kernel.fs.writeFileBytes(posix, bytes);
	} else {
		bytes = (await c.host.kernel.fs.readFileBytes(posix)).slice();
	}
	const name = full.split('\\').pop() ?? '';
	c.mem.writeU32(pp, newStream(c, { bytes, posixPath: posix, writable: (mode & 3) !== 0, name }));
	return S_OK;
};
def('shlwapi.dll', ['SHCreateStreamOnFileA', 'SHCreateStreamOnFileW'], 3, async (c) =>
	c.ret(await openFileStream(c, c.argStr(0), c.arg(1), false))
);
// SHCreateStreamOnFileEx(file, mode, attributes, fCreate, template, ppstm)
def('shlwapi.dll', 'SHCreateStreamOnFileEx', 6, async (c) =>
	c.ret(await openFileStream(c, c.argStr(0, true), c.arg(1), c.arg(3) !== 0))
);

// ---------------------------------------------------------------------------
// class ids in streams, OLE persistence through IPersistStream

const writeClass = async (c: CoverageCall, pstm: number, clsid: number): Promise<number> => {
	const w = c.scratch(4);
	const r = await callComMethod(c, pstm, 4, [clsid, 16, w]);
	const n = c.mem.readU32(w);
	c.mem.heapFree(w);
	return r !== S_OK ? r : n === 16 ? S_OK : 0x8003_001d; // STG_E_WRITEFAULT
};
def(OLE, 'WriteClassStm', 2, async (c) => {
	if (c.arg(0) === 0 || c.arg(1) === 0) return c.ret(E_INVALIDARG);
	c.ret(await writeClass(c, c.arg(0), c.arg(1)));
});
def(OLE, 'ReadClassStm', 2, async (c) => {
	if (c.arg(0) === 0 || c.arg(1) === 0) return c.ret(E_INVALIDARG);
	const n = c.scratch(4);
	await callComMethod(c, c.arg(0), 3, [c.arg(1), 16, n]);
	const got = c.mem.readU32(n);
	c.mem.heapFree(n);
	c.ret(got === 16 ? S_OK : STG_E_READFAULT);
});
def(OLE, 'OleSaveToStream', 2, async (c) => {
	const [pps, pstm] = [c.arg(0), c.arg(1)];
	if (pstm === 0) return c.ret(E_INVALIDARG);
	const clsid = c.scratch(16);
	if (pps === 0) {
		writeGuid(c.mem, clsid, CLSID_NULL);
		const r = await writeClass(c, pstm, clsid);
		c.mem.heapFree(clsid);
		return c.ret(r === S_OK ? STG_E_INVALIDFUNCTION : r);
	}
	let r = await callComMethod(c, pps, 3, [clsid]); // IPersist::GetClassID
	if (r === S_OK) r = await writeClass(c, pstm, clsid);
	if (r === S_OK) r = await callComMethod(c, pps, 6, [pstm, 1]); // IPersistStream::Save(pStm, TRUE)
	c.mem.heapFree(clsid);
	c.ret(r);
});
def(OLE, 'OleLoadFromStream', 3, async (c) => {
	const [pstm, riid, ppv] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pstm === 0 || ppv === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(ppv, 0);
	const clsid = c.scratch(16);
	const n = c.scratch(4);
	await callComMethod(c, pstm, 3, [clsid, 16, n]);
	if (c.mem.readU32(n) !== 16) {
		c.mem.heapFree(clsid);
		c.mem.heapFree(n);
		return c.ret(STG_E_READFAULT);
	}
	const iidPs = c.scratch(16);
	writeGuid(c.mem, iidPs, IID_IPERSISTSTREAM);
	const pps = c.scratch(4);
	// CLSCTX_INPROC_SERVER | CLSCTX_INPROC_HANDLER | CLSCTX_LOCAL_SERVER
	let r = await c.callHle('ole32.dll', 'CoCreateInstance', [clsid, 0, 7, iidPs, pps]);
	const ps = c.mem.readU32(pps);
	if (r === S_OK && ps !== 0) {
		r = await callComMethod(c, ps, 5, [pstm]); // IPersistStream::Load
		if (r === S_OK) r = await callComMethod(c, ps, 0, [riid, ppv]);
		await comRelease(c, ps);
	}
	for (const p of [clsid, n, iidPs, pps]) c.mem.heapFree(p);
	c.ret(r);
});

// ---------------------------------------------------------------------------
// in-process marshaling: the stream carries the interface pointer

const MARSHAL_TAG = 0x5642_4d4b;
const marshalInto = async (c: CoverageCall, pstm: number, punk: number): Promise<number> => {
	const buf = c.scratch(8);
	c.mem.writeU32(buf, MARSHAL_TAG);
	c.mem.writeU32(buf + 4, punk);
	const r = await callComMethod(c, pstm, 4, [buf, 8, 0]);
	c.mem.heapFree(buf);
	if (r === S_OK) await comAddRef(c, punk);
	return r;
};
const unmarshalFrom = async (c: CoverageCall, pstm: number): Promise<number> => {
	const buf = c.scratch(8);
	const n = c.scratch(4);
	await callComMethod(c, pstm, 3, [buf, 8, n]);
	const ok = c.mem.readU32(n) === 8 && c.mem.readU32(buf) === MARSHAL_TAG;
	const punk = ok ? c.mem.readU32(buf + 4) : 0;
	c.mem.heapFree(buf);
	c.mem.heapFree(n);
	return punk;
};
def(OLE, 'CoMarshalInterThreadInterfaceInStream', 3, async (c) => {
	const [, punk, ppstm] = [c.arg(0), c.arg(1), c.arg(2)];
	if (punk === 0 || ppstm === 0) return c.ret(E_INVALIDARG);
	const s = newStream(c, { bytes: new Uint8Array(0) });
	await marshalInto(c, s, punk);
	streamClass.stateOf(s)!.pos = 0;
	c.mem.writeU32(ppstm, s);
	c.ret(S_OK);
});
def(OLE, 'CoGetInterfaceAndReleaseStream', 3, async (c) => {
	const [pstm, riid, ppv] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pstm === 0 || ppv === 0) return c.ret(E_INVALIDARG);
	const punk = await unmarshalFrom(c, pstm);
	await comRelease(c, pstm);
	if (punk === 0) return c.ret(E_INVALIDARG);
	const r = await callComMethod(c, punk, 0, [riid, ppv]);
	await comRelease(c, punk);
	c.ret(r);
});
def(OLE, 'CoMarshalInterface', 6, async (c) => c.ret(await marshalInto(c, c.arg(0), c.arg(2))));
def(OLE, 'CoUnmarshalInterface', 3, async (c) => {
	const punk = await unmarshalFrom(c, c.arg(0));
	if (punk === 0) return c.ret(E_INVALIDARG);
	const r = await callComMethod(c, punk, 0, [c.arg(1), c.arg(2)]);
	await comRelease(c, punk);
	c.ret(r);
});
def(OLE, 'CoReleaseMarshalData', 1, async (c) => {
	const punk = await unmarshalFrom(c, c.arg(0));
	if (punk !== 0) await comRelease(c, punk);
	c.ret(S_OK);
});

// wire marshaling of handles inside one process: WDT_INPROC_CALL then the handle
const WDT_INPROC_CALL = 0x4874_6457;
for (const t of ['HWND', 'HMENU', 'HICON', 'HBITMAP', 'HDC', 'HGLOBAL', 'HBRUSH', 'HACCEL', 'HPALETTE']) {
	def(OLE, `${t}_UserSize`, 3, (c) => c.ret(((c.arg(1) + 3) & ~3) + 8));
	def(OLE, `${t}_UserMarshal`, 3, (c) => {
		const p = (c.arg(1) + 3) & ~3;
		c.mem.writeU32(p, WDT_INPROC_CALL);
		c.mem.writeU32(p + 4, c.mem.readU32(c.arg(2)));
		c.ret(p + 8);
	});
	def(OLE, `${t}_UserUnmarshal`, 3, (c) => {
		const p = (c.arg(1) + 3) & ~3;
		c.mem.writeU32(c.arg(2), c.mem.readU32(p + 4));
		c.ret(p + 8);
	});
	def(OLE, `${t}_UserFree`, 2, (c) => c.ret(0));
}

// ---------------------------------------------------------------------------
// IBindCtx and the running object table

interface RotEntry {
	punk: number;
	pmk: number;
	id: number;
}
const rot = new Map<number, RotEntry>();
let nextRot = 1;
const rotClass = new ComClass<object>(
	'IRunningObjectTable',
	[IID_IRUNNINGOBJECTTABLE],
	[
		{
			name: 'Register',
			argc: 4,
			fn: async (c) => {
				const [, punk, pmk, pdw] = [c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
				if (punk === 0 || pdw === 0) return c.ret(E_INVALIDARG);
				await comAddRef(c, punk);
				const id = nextRot++;
				rot.set(id, { punk, pmk, id });
				c.mem.writeU32(pdw, id);
				c.ret(S_OK);
			},
		},
		{
			name: 'Revoke',
			argc: 1,
			fn: async (c) => {
				const e = rot.get(c.arg(1));
				if (!e) return c.ret(E_INVALIDARG);
				rot.delete(c.arg(1));
				await comRelease(c, e.punk);
				c.ret(S_OK);
			},
		},
		// moniker comparison needs IMoniker::IsEqual; registered objects match by pointer
		{
			name: 'IsRunning',
			argc: 1,
			fn: (c) => c.ret([...rot.values()].some((e) => e.pmk === c.arg(1)) ? S_OK : S_FALSE),
		},
		{
			name: 'GetObject',
			argc: 2,
			fn: async (c) => {
				const e = [...rot.values()].find((x) => x.pmk === c.arg(1));
				if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), e ? e.punk : 0);
				if (!e) return c.ret(MK_E_UNAVAILABLE);
				await comAddRef(c, e.punk);
				c.ret(S_OK);
			},
		},
		{ name: 'NoteChangeTime', argc: 2, fn: (c) => c.ret(rot.has(c.arg(1)) ? S_OK : E_INVALIDARG) },
		{ name: 'GetTimeOfLastChange', argc: 2, fn: (c) => c.ret(MK_E_UNAVAILABLE) },
		{ name: 'EnumRunning', argc: 1, fn: (c) => c.ret(E_NOTIMPL) },
	]
);
let theRot = 0;
const getRot = (c: CoverageCall): number => {
	if (theRot === 0) {
		theRot = rotClass.create(c, {});
		c.mem.writeU32(theRot + 4, 0x4000_0000);
	}
	return theRot;
};
def(OLE, 'GetRunningObjectTable', 2, (c) => {
	if (c.arg(1) === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(c.arg(1), getRot(c));
	c.ret(S_OK);
});

interface BindCtxState {
	params: Map<string, number>;
	bound: number[];
	opts: Uint8Array;
}
const bindCtxClass = new ComClass<BindCtxState>(
	'IBindCtx',
	[IID_IBINDCTX],
	[
		{
			name: 'RegisterObjectBound',
			argc: 1,
			fn: async (c, _s, st) => {
				if (c.arg(1) === 0) return c.ret(E_INVALIDARG);
				await comAddRef(c, c.arg(1));
				st.bound.push(c.arg(1));
				c.ret(S_OK);
			},
		},
		{
			name: 'RevokeObjectBound',
			argc: 1,
			fn: async (c, _s, st) => {
				const i = st.bound.indexOf(c.arg(1));
				if (i < 0) return c.ret(0x8004_01e6); // MK_E_NOTBOUND
				st.bound.splice(i, 1);
				await comRelease(c, c.arg(1));
				c.ret(S_OK);
			},
		},
		{
			name: 'ReleaseBoundObjects',
			argc: 0,
			fn: async (c, _s, st) => {
				for (const p of st.bound.splice(0)) await comRelease(c, p);
				c.ret(S_OK);
			},
		},
		{
			name: 'SetBindOptions',
			argc: 1,
			fn: (c, _s, st) => {
				const p = c.arg(1);
				if (p === 0) return c.ret(E_INVALIDARG);
				const n = Math.min(c.mem.readU32(p), 64);
				st.opts = c.mem.readBytes(p, n).slice();
				c.ret(S_OK);
			},
		},
		{
			name: 'GetBindOptions',
			argc: 1,
			fn: (c, _s, st) => {
				const p = c.arg(1);
				if (p === 0) return c.ret(E_INVALIDARG);
				const want = c.mem.readU32(p);
				const n = Math.min(want, st.opts.length);
				c.mem.writeBytes(p, st.opts.subarray(0, n));
				c.mem.writeU32(p, want);
				c.ret(S_OK);
			},
		},
		{
			name: 'GetRunningObjectTable',
			argc: 1,
			fn: (c) => {
				if (c.arg(1) === 0) return c.ret(E_INVALIDARG);
				c.mem.writeU32(c.arg(1), getRot(c));
				c.ret(S_OK);
			},
		},
		{
			name: 'RegisterObjectParam',
			argc: 2,
			fn: async (c, _s, st) => {
				const key = c.str(c.arg(1), true);
				const old = st.params.get(key);
				await comAddRef(c, c.arg(2));
				st.params.set(key, c.arg(2));
				if (old) await comRelease(c, old);
				c.ret(S_OK);
			},
		},
		{
			name: 'GetObjectParam',
			argc: 2,
			fn: async (c, _s, st) => {
				const v = st.params.get(c.str(c.arg(1), true));
				if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), v ?? 0);
				if (!v) return c.ret(E_FAIL);
				await comAddRef(c, v);
				c.ret(S_OK);
			},
		},
		{ name: 'EnumObjectParam', argc: 1, fn: (c) => c.ret(E_NOTIMPL) },
		{
			name: 'RevokeObjectParam',
			argc: 1,
			fn: async (c, _s, st) => {
				const key = c.str(c.arg(1), true);
				const v = st.params.get(key);
				if (!v) return c.ret(E_FAIL);
				st.params.delete(key);
				await comRelease(c, v);
				c.ret(S_OK);
			},
		},
	]
);
bindCtxClass.onFinalRelease = async (c, _s, st) => {
	for (const p of st.bound) await comRelease(c, p);
	for (const p of st.params.values()) await comRelease(c, p);
};
const defaultBindOpts = (): Uint8Array => {
	// BIND_OPTS2: cbStruct, grfFlags, grfMode (STGM_READWRITE), dwTickCountDeadline, ...
	const b = new Uint8Array(32);
	new DataView(b.buffer).setUint32(0, 32, true);
	new DataView(b.buffer).setUint32(8, 2, true);
	return b;
};
def(OLE, 'CreateBindCtx', 2, (c) => {
	if (c.arg(1) === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(c.arg(1), bindCtxClass.create(c, { params: new Map(), bound: [], opts: defaultBindOpts() }));
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// advise holders: sinks receive IAdviseSink calls (OnDataChange 3, OnRename 5, OnSave 6, OnClose 7)

interface AdviseState {
	sinks: Map<number, { sink: number; data?: number; advf?: number }>;
	next: number;
}
const adviseMethods = (data: boolean) => [
	{
		name: 'Advise',
		argc: data ? 5 : 2,
		fn: async (c: CoverageCall, _s: number, st: AdviseState) => {
			const sink = data ? c.arg(4) : c.arg(1);
			const pdw = data ? c.arg(5) : c.arg(2);
			if (sink === 0 || pdw === 0) return c.ret(E_INVALIDARG);
			await comAddRef(c, sink);
			const id = st.next++;
			st.sinks.set(id, { sink, advf: data ? c.arg(3) : 0 });
			c.mem.writeU32(pdw, id);
			c.ret(S_OK);
		},
	},
	{
		name: 'Unadvise',
		argc: 1,
		fn: async (c: CoverageCall, _s: number, st: AdviseState) => {
			const e = st.sinks.get(c.arg(1));
			if (!e) return c.ret(CONNECT_E_NOCONNECTION);
			st.sinks.delete(c.arg(1));
			await comRelease(c, e.sink);
			c.ret(S_OK);
		},
	},
	{ name: 'EnumAdvise', argc: 1, fn: (c: CoverageCall) => c.ret(E_NOTIMPL) },
];
const oleAdviseClass = new ComClass<AdviseState>(
	'IOleAdviseHolder',
	[IID_IOLEADVISEHOLDER],
	[
		...adviseMethods(false),
		{
			name: 'SendOnRename',
			argc: 1,
			fn: async (c, _s, st) => {
				for (const e of st.sinks.values()) await callComMethod(c, e.sink, 5, [c.arg(1)]);
				c.ret(S_OK);
			},
		},
		{
			name: 'SendOnSave',
			argc: 0,
			fn: async (c, _s, st) => {
				for (const e of st.sinks.values()) await callComMethod(c, e.sink, 6, []);
				c.ret(S_OK);
			},
		},
		{
			name: 'SendOnClose',
			argc: 0,
			fn: async (c, _s, st) => {
				for (const e of st.sinks.values()) await callComMethod(c, e.sink, 7, []);
				c.ret(S_OK);
			},
		},
	]
);
const dataAdviseClass = new ComClass<AdviseState>(
	'IDataAdviseHolder',
	[IID_IDATAADVISEHOLDER],
	[
		...adviseMethods(true),
		{
			name: 'SendOnDataChange',
			argc: 3,
			fn: async (c, _s, st) => {
				// ADVF_NODATA 1: no STGMEDIUM; this holder always sends the change without data
				const fmt = c.scratch(20);
				const med = c.scratch(12);
				for (const e of st.sinks.values()) await callComMethod(c, e.sink, 3, [fmt, med]);
				c.mem.heapFree(fmt);
				c.mem.heapFree(med);
				c.ret(S_OK);
			},
		},
	]
);
for (const cls of [oleAdviseClass, dataAdviseClass]) {
	cls.onFinalRelease = async (c, _s, st) => {
		for (const e of st.sinks.values()) await comRelease(c, e.sink);
	};
}
def(OLE, 'CreateOleAdviseHolder', 1, (c) => {
	if (c.arg(0) === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(c.arg(0), oleAdviseClass.create(c, { sinks: new Map(), next: 1 }));
	c.ret(S_OK);
});
def(OLE, 'CreateDataAdviseHolder', 1, (c) => {
	if (c.arg(0) === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(c.arg(0), dataAdviseClass.create(c, { sinks: new Map(), next: 1 }));
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// OLE clipboard: an IDataObject over the Win32 clipboard, or the object last set

// FORMATETC: cfFormat (WORD), ptd, dwAspect, lindex, tymed; STGMEDIUM: tymed, hGlobal, pUnkForRelease
const TYMED_HGLOBAL = 1;
const clipObjClass = new ComClass<object>(
	'IDataObjectClipboard',
	[IID_IDATAOBJECT],
	[
		{
			name: 'GetData',
			argc: 2,
			fn: async (c) => {
				const [fe, med] = [c.arg(1), c.arg(2)];
				if (fe === 0 || med === 0) return c.ret(E_INVALIDARG);
				const cf = c.mem.readU16(fe);
				if ((c.mem.readU32(fe + 16) & TYMED_HGLOBAL) === 0) return c.ret(DV_E_FORMATETC);
				if (!(await c.callHle('user32.dll', 'OpenClipboard', [0]))) return c.ret(0x8004_00d0); // CLIPBRD_E_CANT_OPEN
				const h = await c.callHle('user32.dll', 'GetClipboardData', [cf]);
				let copy = 0;
				if (h !== 0) {
					const size = await c.callHle('kernel32.dll', 'GlobalSize', [h]);
					copy = await c.callHle('kernel32.dll', 'GlobalAlloc', [0x42, size]);
					const src = await c.callHle('kernel32.dll', 'GlobalLock', [h]);
					const dst = await c.callHle('kernel32.dll', 'GlobalLock', [copy]);
					if (src !== 0 && dst !== 0) c.mem.copyBlock(dst, src, size);
					await c.callHle('kernel32.dll', 'GlobalUnlock', [copy]);
					await c.callHle('kernel32.dll', 'GlobalUnlock', [h]);
				}
				await c.callHle('user32.dll', 'CloseClipboard', []);
				if (copy === 0) return c.ret(DV_E_FORMATETC);
				c.mem.writeU32(med, TYMED_HGLOBAL);
				c.mem.writeU32(med + 4, copy);
				c.mem.writeU32(med + 8, 0);
				c.ret(S_OK);
			},
		},
		{ name: 'GetDataHere', argc: 2, fn: (c) => c.ret(E_NOTIMPL) },
		{
			name: 'QueryGetData',
			argc: 1,
			fn: async (c) => {
				const fe = c.arg(1);
				if (fe === 0) return c.ret(E_INVALIDARG);
				c.ret(
					(await c.callHle('user32.dll', 'IsClipboardFormatAvailable', [c.mem.readU16(fe)]))
						? S_OK
						: DV_E_FORMATETC
				);
			},
		},
		{
			name: 'GetCanonicalFormatEtc',
			argc: 2,
			fn: (c) => {
				if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2) + 4, 0);
				c.ret(0x0004_0130); // DATA_S_SAMEFORMATETC
			},
		},
		{ name: 'SetData', argc: 3, fn: (c) => c.ret(E_NOTIMPL) },
		{ name: 'EnumFormatEtc', argc: 2, fn: (c) => c.ret(E_NOTIMPL) },
		{ name: 'DAdvise', argc: 4, fn: (c) => c.ret(OLE_E_ADVISENOTSUPPORTED) },
		{ name: 'DUnadvise', argc: 1, fn: (c) => c.ret(OLE_E_ADVISENOTSUPPORTED) },
		{ name: 'EnumDAdvise', argc: 1, fn: (c) => c.ret(OLE_E_ADVISENOTSUPPORTED) },
	]
);
let clipboardObject = 0;
def(OLE, 'OleSetClipboard', 1, async (c) => {
	if (clipboardObject !== 0) await comRelease(c, clipboardObject);
	clipboardObject = c.arg(0);
	if (clipboardObject !== 0) await comAddRef(c, clipboardObject);
	c.ret(S_OK);
});
def(OLE, 'OleGetClipboard', 1, async (c) => {
	if (c.arg(0) === 0) return c.ret(E_INVALIDARG);
	if (clipboardObject !== 0) {
		await comAddRef(c, clipboardObject);
		c.mem.writeU32(c.arg(0), clipboardObject);
		return c.ret(S_OK);
	}
	c.mem.writeU32(c.arg(0), clipObjClass.create(c, {}));
	c.ret(S_OK);
});

// Single-shot in-process OLE drag-and-drop against registered IDropTarget windows.
// Without a nested modal mouse loop, resolve the target window under the current
// cursor (walking parents) and invoke DragEnter -> QueryContinueDrag -> Drop/DragLeave.
def(OLE, 'DoDragDrop', 4, async (c) => {
	const pDataObj = c.arg(0) >>> 0;
	const pDropSource = c.arg(1) >>> 0;
	const dwOKEffects = c.arg(2) >>> 0;
	const pdwEffect = c.arg(3) >>> 0;
	if (pdwEffect !== 0) c.mem.writeU32(pdwEffect, 0);
	if (pDataObj === 0 || pDropSource === 0) return c.ret(E_INVALIDARG);

	const ptPtr = c.scratch(8);
	const effPtr = c.scratch(4);
	try {
		await c.callHle('user32.dll', 'GetCursorPos', [ptPtr]);
		const x = c.mem.readU32(ptPtr) | 0;
		const y = c.mem.readU32(ptPtr + 4) | 0;
		let hwnd = (await c.callHle('user32.dll', 'WindowFromPoint', [x, y])) >>> 0;
		let pDropTarget = 0;
		const visited = new Set<number>();
		while (hwnd !== 0 && !visited.has(hwnd)) {
			visited.add(hwnd);
			pDropTarget = getDropTarget(c.host.kernel, hwnd);
			if (pDropTarget !== 0) break;
			hwnd = (await c.callHle('user32.dll', 'GetParent', [hwnd])) >>> 0;
		}
		if (pDropTarget === 0) {
			return c.ret(DRAGDROP_S_CANCEL);
		}
		c.mem.writeU32(effPtr, dwOKEffects);
		const hrEnter = (await callComMethod(c, pDropTarget, 3, [pDataObj, 0, x, y, effPtr])) >>> 0;
		const effect = c.mem.readU32(effPtr) >>> 0;
		if (hrEnter !== S_OK || effect === 0) {
			await callComMethod(c, pDropTarget, 5, []);
			return c.ret(DRAGDROP_S_CANCEL);
		}
		const hrCont = (await callComMethod(c, pDropSource, 3, [0, 0])) >>> 0;
		if (hrCont === DRAGDROP_S_DROP) {
			c.mem.writeU32(effPtr, effect & dwOKEffects);
			await callComMethod(c, pDropTarget, 6, [pDataObj, 0, x, y, effPtr]);
			if (pdwEffect !== 0) c.mem.writeU32(pdwEffect, c.mem.readU32(effPtr) >>> 0);
			return c.ret(DRAGDROP_S_DROP);
		}
		await callComMethod(c, pDropTarget, 5, []);
		return c.ret(DRAGDROP_S_CANCEL);
	} finally {
		c.mem.heapFree(effPtr);
		c.mem.heapFree(ptPtr);
	}
});

def(OLE, 'OleDuplicateData', 3, async (c) => {
	const [h, cf] = [c.arg(0), c.arg(1)];
	if (h === 0) return c.ret(0);
	// CF_BITMAP 2, CF_PALETTE 9, CF_ENHMETAFILE 14 are GDI handles, not memory
	if (cf === 2) return c.ret(await c.callHle('user32.dll', 'CopyImage', [h, 0, 0, 0, 0]));
	if (cf === 9 || cf === 14) return c.ret(0);
	const size = await c.callHle('kernel32.dll', 'GlobalSize', [h]);
	const copy = await c.callHle('kernel32.dll', 'GlobalAlloc', [c.arg(2) || 0x42, size]);
	const src = await c.callHle('kernel32.dll', 'GlobalLock', [h]);
	const dst = await c.callHle('kernel32.dll', 'GlobalLock', [copy]);
	if (src !== 0 && dst !== 0) c.mem.copyBlock(dst, src, size);
	await c.callHle('kernel32.dll', 'GlobalUnlock', [copy]);
	await c.callHle('kernel32.dll', 'GlobalUnlock', [h]);
	c.ret(copy);
});

// ---------------------------------------------------------------------------
// registry-backed class queries

const clsidKey = (c: CoverageCall, p: number): string => `HKEY_CLASSES_ROOT\\CLSID\\${readGuid(c.mem, p)}`;
def(OLE, 'OleRegGetUserType', 3, async (c) => {
	const [clsid, form, pp] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pp === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(pp, 0);
	const reg = c.host.kernel.registry;
	const key = clsidKey(c, clsid);
	// USERCLASSTYPE_FULL 1 reads the CLSID default value, the others AuxUserType\<form>
	const name =
		(form !== 1 ? reg.queryString(`${key}\\AuxUserType\\${form}`, '', '') : '') || reg.queryString(key, '', '');
	if (name === '') return c.ret(REGDB_E_CLASSNOTREG);
	c.mem.writeU32(pp, await taskStr(c, name));
	c.ret(S_OK);
});
def(OLE, 'OleRegGetMiscStatus', 3, (c) => {
	const [clsid, aspect, pdw] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pdw === 0) return c.ret(E_INVALIDARG);
	const reg = c.host.kernel.registry;
	const key = `${clsidKey(c, clsid)}\\MiscStatus`;
	const v = reg.queryString(`${key}\\${aspect}`, '', '') || reg.queryString(key, '', '');
	c.mem.writeU32(pdw, v !== '' ? Number(v) >>> 0 : 0);
	c.ret(reg.hasKey(clsidKey(c, clsid)) ? S_OK : REGDB_E_CLASSNOTREG);
});
def(OLE, 'OleRegEnumVerbs', 2, (c) => {
	if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), 0);
	c.ret(OLEOBJ_E_NOVERBS);
});
def(OLE, 'ProgIDFromCLSID', 2, async (c) => {
	if (c.arg(1) === 0) return c.ret(E_INVALIDARG);
	const v = c.host.kernel.registry.queryString(`${clsidKey(c, c.arg(0))}\\ProgID`, '', '');
	c.mem.writeU32(c.arg(1), 0);
	if (v === '') return c.ret(REGDB_E_CLASSNOTREG);
	c.mem.writeU32(c.arg(1), await taskStr(c, v));
	c.ret(S_OK);
});
def(OLE, 'CoTreatAsClass', 2, (c) => c.ret(S_OK));
def(OLE, 'CoGetTreatAsClass', 2, (c) => {
	if (c.arg(1) === 0) return c.ret(E_INVALIDARG);
	c.mem.copyBlock(c.arg(1), c.arg(0), 16);
	c.ret(S_FALSE);
});
// extension -> ProgID -> CLSID
def(OLE, 'GetClassFile', 2, (c) => {
	const name = c.argStr(0, true);
	const dot = name.lastIndexOf('.');
	const reg = c.host.kernel.registry;
	const progId = dot >= 0 ? reg.queryString(`HKEY_CLASSES_ROOT\\${name.slice(dot)}`, '', '') : '';
	const clsid = progId ? reg.queryString(`HKEY_CLASSES_ROOT\\${progId}\\CLSID`, '', '') : '';
	if (clsid === '' || c.arg(1) === 0 || !writeGuid(c.mem, c.arg(1), clsid)) return c.ret(0x8004_01e6); // MK_E_INVALIDEXTENSION
	c.ret(S_OK);
});
def(OLE, 'StgIsStorageFile', 1, async (c) => {
	try {
		const b = await c.host.kernel.fs.readFileBytes(c.winToPosix(c.fullPath(c.argStr(0, true))));
		const sig = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
		c.ret(sig.every((v, i) => b[i] === v) ? S_OK : S_FALSE);
	} catch {
		c.ret(STG_E_FILENOTFOUND);
	}
});
def(OLE, 'StgIsStorageILockBytes', 1, (c) => c.ret(S_FALSE));

// ---------------------------------------------------------------------------
// container helpers that only need to succeed for an in-process object

def(OLE, ['OleSetContainedObject', 'OleNoteObjectVisible'], 2, (c) => c.ret(S_OK));
def(OLE, 'OleLockRunning', 3, (c) => c.ret(S_OK));
def(OLE, 'OleRun', 1, (c) => c.ret(S_OK));
def(OLE, 'OleIsRunning', 1, (c) => c.ret(c.arg(0) !== 0 ? 1 : 0));
def(OLE, 'CoAllowSetForegroundWindow', 2, (c) => c.ret(S_OK));
def(OLE, 'CoSetProxyBlanket', 8, (c) => c.ret(S_OK));
def(OLE, 'CoQueryProxyBlanket', 8, (c) => c.ret(E_NOINTERFACE));
def(OLE, 'CoIsOle1Class', 1, (c) => c.ret(0));
defConst(OLE, 'OleBuildVersion', 0, (23 << 16) | 2600);
defConst(OLE, 'CoGetCurrentProcess', 0, 1);
let serverRefs = 0;
def(OLE, 'CoAddRefServerProcess', 0, (c) => c.ret(++serverRefs));
def(OLE, 'CoReleaseServerProcess', 0, (c) => c.ret((serverRefs = Math.max(0, serverRefs - 1))));
def(OLE, 'CoResumeClassObjects', 0, (c) => c.ret(S_OK));
// Windows 8 and later: WordPad registers an IActivationFilter right after OleInitialize and quits
// when it fails. Activation here never consults it (every in-process server is allowed, as the
// filter would allow the ones WordPad embeds); the reference is held for the process lifetime.
def(OLE, 'CoRegisterActivationFilter', 1, async (c) => {
	const filter = c.arg(0);
	if (filter === 0) return c.ret(E_INVALIDARG);
	await callComMethod(c, filter, 1, []); // AddRef
	c.ret(S_OK);
});
def(OLE, 'CoRegisterInitializeSpy', 2, (c) => {
	if (c.arg(1) !== 0) c.mem.writeU64(c.arg(1), 1n);
	c.ret(S_OK);
});
def(OLE, 'CoRevokeInitializeSpy', 2, (c) => c.ret(S_OK));
def(OLE, 'CoLoadLibrary', 2, async (c) => c.ret(await c.callHle('kernel32.dll', 'LoadLibraryW', [c.arg(0)])));
def(OLE, 'CoFileTimeNow', 1, async (c) => {
	if (c.arg(0) === 0) return c.ret(E_INVALIDARG);
	await c.callHle('kernel32.dll', 'GetSystemTimeAsFileTime', [c.arg(0)]);
	c.ret(S_OK);
});
// COWAIT_WAITALL 1; a timeout is RPC_S_CALLPENDING
def(OLE, 'CoWaitForMultipleHandles', 5, async (c) => {
	const [flags, timeout, n, handles, pIdx] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (n === 0 || handles === 0) return c.ret(E_INVALIDARG);
	const r = await c.callHle('kernel32.dll', 'WaitForMultipleObjects', [n, handles, flags & 1, timeout]);
	if (r === 0x102) return c.ret(0x8001_0115);
	if (pIdx !== 0) c.mem.writeU32(pIdx, r < n ? r : r - 0x80);
	c.ret(r === 0xffff_ffff ? E_FAIL : S_OK);
});

def(OLE, 'OleCreateMenuDescriptor', 2, (c) => c.ret(c.arg(0) !== 0 ? c.scratch(32) : 0));
def(OLE, 'OleDestroyMenuDescriptor', 1, (c) => {
	if (c.arg(0) !== 0) c.mem.heapFree(c.arg(0));
	c.ret(S_OK);
});
def(OLE, 'OleSetMenuDescriptor', 5, (c) => c.ret(S_OK));
def(OLE, 'OleTranslateAccelerator', 3, (c) => c.ret(S_FALSE));

// accelerator lookup in an ACCEL table for WM_KEYDOWN, WM_SYSKEYDOWN and WM_CHAR
def(OLE, 'IsAccelerator', 4, (c) => {
	const [hAccel, , msg, pCmd] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const entries = c.host.accelTables.get(hAccel);
	if (!entries || msg === 0) return c.ret(0);
	const id = c.mem.readU32(msg + 4);
	const key = c.mem.readU32(msg + 8);
	if (id !== 0x100 && id !== 0x104 && id !== 0x102) return c.ret(0);
	const ks = c.host.keyState;
	const mods = (ks[0x10] & 0x80 ? 4 : 0) | (ks[0x11] & 0x80 ? 8 : 0) | (ks[0x12] & 0x80 || id === 0x104 ? 16 : 0);
	for (const e of entries) {
		const virt = (e.fVirt & 1) !== 0;
		if (virt !== (id !== 0x102) || e.key !== key) continue;
		if (virt && (e.fVirt & 0x1c) !== mods) continue;
		if (pCmd !== 0) c.mem.writeU16(pCmd, e.cmd);
		return c.ret(1);
	}
	c.ret(0);
});

// PROPVARIANT copies: VT_BSTR 8, VT_LPSTR 30, VT_LPWSTR 31, VT_CLSID 72; plain values copy by value
def(OLE, 'PropVariantCopy', 2, async (c) => {
	const [dst, src] = [c.arg(0), c.arg(1)];
	if (dst === 0 || src === 0) return c.ret(E_INVALIDARG);
	c.mem.copyBlock(dst, src, 16);
	const vt = c.mem.readU16(src);
	const p = c.mem.readU32(src + 8);
	if (p === 0) return c.ret(S_OK);
	if (vt === 8) {
		c.mem.writeU32(
			dst + 8,
			await c.callHle('oleaut32.dll', 'SysAllocStringLen', [
				p,
				await c.callHle('oleaut32.dll', 'SysStringLen', [p]),
			])
		);
	} else if (vt === 30 || vt === 31) {
		const s = c.str(p, vt === 31);
		const bytes = (s.length + 1) * (vt === 31 ? 2 : 1);
		const q = await c.callHle('ole32.dll', 'CoTaskMemAlloc', [bytes]);
		c.putStr(q, s, s.length + 1, vt === 31);
		c.mem.writeU32(dst + 8, q);
	} else if (vt === 72) {
		const q = await c.callHle('ole32.dll', 'CoTaskMemAlloc', [16]);
		c.mem.copyBlock(q, p, 16);
		c.mem.writeU32(dst + 8, q);
	} else if (vt === 13 || vt === 9) {
		await comAddRef(c, p); // VT_UNKNOWN, VT_DISPATCH
	}
	c.ret(S_OK);
});
def(OLE, 'FreePropVariantArray', 2, async (c) => {
	for (let i = 0; i < c.arg(0); i++) await c.callHle('ole32.dll', 'PropVariantClear', [c.arg(1) + i * 16]);
	c.ret(S_OK);
});

// icons for OLE objects come from metafile pictures, which this HLE does not draw
def(OLE, 'OleGetIconOfClass', 3, (c) => c.ret(0));
def(OLE, 'OleGetIconOfFile', 2, (c) => c.ret(0));
def(OLE, 'OleMetafilePictFromIconAndLabel', 4, (c) => c.ret(0));

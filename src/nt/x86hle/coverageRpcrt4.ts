// rpcrt4.dll exports without another handler in the Win32 HLE: the COM
// proxy/stub entry points every MIDL-generated proxy DLL imports (stub
// buffers, the PSFactoryBuffer class object, proxy DLL self-registration),
// binding handles over string bindings, a local RPC server registry, and RPC
// exceptions raised the way kernel32 RaiseException raises them.
//
// No RPC transport exists in this process: there is no endpoint mapper, no
// LRPC or named pipe server to reach, and no cross-apartment COM channel. The
// NDR client engines (NdrClientCall2 and friends) therefore report
// RPC_S_SERVER_UNAVAILABLE, as an HRESULT for object methods, without trying
// to marshal anything, and the NDR server engine reports RPC_S_CANNOT_SUPPORT.
// UuidCreate and the UUID string helpers live in modernWin32Dlls.ts.

import { CoverageCall, callComMethod, def, defCdecl, IID_IUNKNOWN, readGuid } from './apiCoverageCore';

const RPC = 'rpcrt4.dll';
const COM = 'vibe-com.dll';

const S_OK = 0;
const S_FALSE = 1;
const E_NOTIMPL = 0x8000_4001;
const E_NOINTERFACE = 0x8000_4002;
const E_POINTER = 0x8000_4003;
const E_OUTOFMEMORY = 0x8007_000e;
const CLASS_E_CLASSNOTAVAILABLE = 0x8004_0111;

const RPC_S_OK = 0;
const RPC_S_INVALID_ARG = 87;
const RPC_S_OUT_OF_MEMORY = 14;
const RPC_S_INVALID_STRING_BINDING = 1700;
const RPC_S_WRONG_KIND_OF_BINDING = 1701;
const RPC_S_INVALID_BINDING = 1702;
const RPC_S_PROTSEQ_NOT_SUPPORTED = 1703;
const RPC_S_INVALID_RPC_PROTSEQ = 1704;
const RPC_S_INVALID_STRING_UUID = 1705;
const RPC_S_ALREADY_LISTENING = 1713;
const RPC_S_NO_PROTSEQS_REGISTERED = 1714;
const RPC_S_NOT_LISTENING = 1715;
const RPC_S_UNKNOWN_IF = 1717;
const RPC_S_NO_BINDINGS = 1718;
const RPC_S_SERVER_UNAVAILABLE = 1722;
const RPC_S_NO_CALL_ACTIVE = 1725;
const RPC_S_PROCNUM_OUT_OF_RANGE = 1745;
const RPC_S_CANNOT_SUPPORT = 1764;
const EPT_S_NOT_REGISTERED = 1753;
const RPC_S_INVALID_ASYNC_HANDLE = 1897;

const hresultFromWin32 = (e: number): number => (e === 0 ? 0 : (0x8007_0000 | (e & 0xffff)) >>> 0);

const IID_IPSFACTORYBUFFER = '{D5F569D0-593B-101A-B569-08002B2DBF4A}';
const IID_IRPCSTUBBUFFER = '{D5F56AFC-593B-101A-B569-08002B2DBF4A}';

// ---------------------------------------------------------------------------
// NDR allocators: the OLE task allocator

def(RPC, 'NdrOleAllocate', 1, async (c) => c.ret(await c.callHle('ole32.dll', 'CoTaskMemAlloc', [c.arg(0)])));
def(RPC, 'NdrOleFree', 1, async (c) => {
	if (c.arg(0) !== 0) await c.callHle('ole32.dll', 'CoTaskMemFree', [c.arg(0)]);
	c.ret(0);
});

// ---------------------------------------------------------------------------
// MIDL tables (x86 layouts from rpcproxy.h)
//
// ProxyFileInfo: pProxyVtblList, pStubVtblList, pNamesArray, pDelegatedIIDs, pIIDLookupRtn,
//   TableSize (u16 at +20), TableVersion (u16 at +22), pAsyncIIDLookup, fillers
// CInterfaceStubVtbl: header { piid, pServerInfo, DispatchTableCount, pDispatchTable } (16 bytes),
//   then the 10-entry IRpcStubBufferVtbl
// CStdStubBuffer: lpVtbl, RefCount, pvServerObject, pCallFactoryVtbl, pAsyncIID, pPSFactory, pRMBVtbl
// CStdPSFactoryBuffer: lpVtbl, RefCount, pProxyFileList, Filler1

interface ProxyInterface {
	iid: string;
	name: string;
	stubVtbl: number;
	methods: number;
	baseIid: string | null;
}

export function proxyInterfaces(c: CoverageCall, fileList: number): ProxyInterface[] {
	const out: ProxyInterface[] = [];
	if (fileList === 0) return out;
	for (let f = 0; f < 256; f++) {
		const info = c.mem.readU32(fileList + f * 4);
		if (info === 0) break;
		const stubs = c.mem.readU32(info + 4);
		const names = c.mem.readU32(info + 8);
		const delegated = c.mem.readU32(info + 12);
		const count = c.mem.readU16(info + 20);
		for (let i = 0; i < count; i++) {
			const sv = c.mem.readU32(stubs + i * 4);
			if (sv === 0) continue;
			const piid = c.mem.readU32(sv);
			const pBase = delegated !== 0 ? c.mem.readU32(delegated + i * 4) : 0;
			out.push({
				iid: readGuid(c.mem, piid),
				name: names !== 0 ? c.mem.readCString(c.mem.readU32(names + i * 4), 256) : '',
				stubVtbl: sv,
				methods: c.mem.readU32(sv + 8),
				baseIid: pBase !== 0 ? readGuid(c.mem, pBase) : null,
			});
		}
	}
	return out;
}

// the proxy/stub CLSID: the one given, or the first interface's IID as MIDL's dlldata.c does
const proxyClsid = (c: CoverageCall, fileList: number, pclsid: number): string | null => {
	if (pclsid !== 0) return readGuid(c.mem, pclsid);
	return proxyInterfaces(c, fileList)[0]?.iid ?? null;
};

// ---------------------------------------------------------------------------
// CStdStubBuffer methods, reached through the stub vtables MIDL emits

const stubHeader = (c: CoverageCall, self: number): number => c.mem.readU32(self) - 16;
const stubIid = (c: CoverageCall, self: number): string => readGuid(c.mem, c.mem.readU32(stubHeader(c, self)));

def(RPC, 'CStdStubBuffer_QueryInterface', 3, (c) => {
	const [self, riid, ppv] = [c.arg(0), c.arg(1), c.arg(2)];
	if (ppv === 0) return c.ret(E_POINTER);
	const iid = riid !== 0 ? readGuid(c.mem, riid) : '';
	if (iid !== IID_IUNKNOWN && iid !== IID_IRPCSTUBBUFFER) {
		c.mem.writeU32(ppv, 0);
		return c.ret(E_NOINTERFACE);
	}
	c.mem.writeU32(self + 4, c.mem.readU32(self + 4) + 1);
	c.mem.writeU32(ppv, self);
	c.ret(S_OK);
});
def(RPC, 'CStdStubBuffer_AddRef', 1, (c) => {
	const n = c.mem.readU32(c.arg(0) + 4) + 1;
	c.mem.writeU32(c.arg(0) + 4, n);
	c.ret(n);
});
def(RPC, 'CStdStubBuffer_Connect', 2, async (c) => {
	const [self, unk] = [c.arg(0), c.arg(1)];
	if (unk === 0) return c.ret(E_POINTER);
	const ppv = c.scratch(4);
	try {
		const hr = await callComMethod(c, unk, 0, [c.mem.readU32(stubHeader(c, self)), ppv]);
		if (hr >>> 0 >= 0x8000_0000) return c.ret(hr);
		const old = c.mem.readU32(self + 8);
		c.mem.writeU32(self + 8, c.mem.readU32(ppv));
		if (old !== 0) await callComMethod(c, old, 2, []);
		c.ret(S_OK);
	} finally {
		c.mem.heapFree(ppv);
	}
});
const disconnect = async (c: CoverageCall, self: number): Promise<void> => {
	const old = c.mem.readU32(self + 8);
	c.mem.writeU32(self + 8, 0);
	if (old !== 0) await callComMethod(c, old, 2, []);
};
def(RPC, 'CStdStubBuffer_Disconnect', 1, async (c) => {
	await disconnect(c, c.arg(0));
	c.ret(0);
});
// RPC_MESSAGE: Handle, DataRepresentation, Buffer, BufferLength, ProcNum (+16), ...
def(RPC, 'CStdStubBuffer_Invoke', 3, async (c) => {
	const [self, msg, channel] = [c.arg(0), c.arg(1), c.arg(2)];
	const hdr = stubHeader(c, self);
	const table = c.mem.readU32(hdr + 12);
	const proc = c.mem.readU32(msg + 16) & 0x7fff;
	if (proc >= c.mem.readU32(hdr + 8)) return c.ret(hresultFromWin32(RPC_S_PROCNUM_OUT_OF_RANGE));
	// a stubless (/Oicf) interface has no dispatch table: its requests need the NDR server engine
	if (table === 0) return c.ret(hresultFromWin32(RPC_S_CANNOT_SUPPORT));
	const phase = c.scratch(4);
	try {
		await c.callGuest(c.mem.readU32(table + proc * 4), [self, channel, msg, phase]);
	} finally {
		c.mem.heapFree(phase);
	}
	c.ret(S_OK);
});
def(RPC, 'CStdStubBuffer_IsIIDSupported', 2, (c) => {
	const [self, riid] = [c.arg(0), c.arg(1)];
	c.ret(riid !== 0 && readGuid(c.mem, riid) === stubIid(c, self) ? self : 0);
});
def(RPC, 'CStdStubBuffer_CountRefs', 1, (c) => c.ret(c.mem.readU32(c.arg(0) + 4)));
def(RPC, 'CStdStubBuffer_DebugServerQueryInterface', 2, (c) => {
	const [self, ppv] = [c.arg(0), c.arg(1)];
	if (ppv === 0) return c.ret(E_POINTER);
	const srv = c.mem.readU32(self + 8);
	c.mem.writeU32(ppv, srv);
	c.ret(srv !== 0 ? S_OK : 0x8001_0108); // RPC_E_DISCONNECTED
});
def(RPC, 'CStdStubBuffer_DebugServerRelease', 2, (c) => c.ret(0));

// final release: disconnect from the server, release the factory, free the object
const stubRelease = async (c: CoverageCall, self: number, factory: number): Promise<void> => {
	const n = Math.max(0, c.mem.readU32(self + 4) - 1);
	c.mem.writeU32(self + 4, n);
	if (n === 0) {
		await disconnect(c, self);
		if (factory !== 0) await callComMethod(c, factory, 2, []);
		const vtbl = c.mem.readU32(self);
		c.mem.writeU32(self, 0);
		await c.callHle('ole32.dll', 'CoTaskMemFree', [vtbl - 16]);
		await c.callHle('ole32.dll', 'CoTaskMemFree', [self]);
	}
	c.ret(n);
};
def(RPC, ['NdrCStdStubBuffer_Release', 'NdrCStdStubBuffer2_Release'], 2, (c) => stubRelease(c, c.arg(0), c.arg(1)));
// the Release slot a delegating stub vtable leaves empty
def(COM, 'CStdStubBuffer::Release', 1, (c) => stubRelease(c, c.arg(0), c.mem.readU32(c.arg(0) + 20)));

// slots of IRpcStubBufferVtbl, used to fill the zero entries of a delegating stub vtable
const STUB_SLOTS: Array<[string, string]> = [
	[RPC, 'CStdStubBuffer_QueryInterface'],
	[RPC, 'CStdStubBuffer_AddRef'],
	[COM, 'CStdStubBuffer::Release'],
	[RPC, 'CStdStubBuffer_Connect'],
	[RPC, 'CStdStubBuffer_Disconnect'],
	[RPC, 'CStdStubBuffer_Invoke'],
	[RPC, 'CStdStubBuffer_IsIIDSupported'],
	[RPC, 'CStdStubBuffer_CountRefs'],
	[RPC, 'CStdStubBuffer_DebugServerQueryInterface'],
	[RPC, 'CStdStubBuffer_DebugServerRelease'],
];

// ---------------------------------------------------------------------------
// the PSFactoryBuffer class object over the guest's CStdPSFactoryBuffer

const PSF_METHODS = ['QueryInterface', 'AddRef', 'Release', 'CreateProxy', 'CreateStub'];
const psfVtables = new WeakMap<object, number>();
const psfVtable = (c: CoverageCall): number => {
	let v = psfVtables.get(c.host);
	if (v === undefined) {
		v = c.mem.heapAlloc(PSF_METHODS.length * 4, true);
		PSF_METHODS.forEach((m, i) =>
			c.mem.writeU32(v! + i * 4, c.host.imports.register(COM, `CStdPSFactory::${m}`).thunkAddr)
		);
		psfVtables.set(c.host, v);
	}
	return v;
};
const psfQuery = (c: CoverageCall, self: number, riid: number, ppv: number): number => {
	if (ppv === 0) return E_POINTER;
	const iid = riid !== 0 ? readGuid(c.mem, riid) : '';
	if (iid !== IID_IUNKNOWN && iid !== IID_IPSFACTORYBUFFER) {
		c.mem.writeU32(ppv, 0);
		return E_NOINTERFACE;
	}
	c.mem.writeU32(self + 4, c.mem.readU32(self + 4) + 1);
	c.mem.writeU32(ppv, self);
	return S_OK;
};
def(COM, 'CStdPSFactory::QueryInterface', 3, (c) => c.ret(psfQuery(c, c.arg(0), c.arg(1), c.arg(2))));
def(COM, 'CStdPSFactory::AddRef', 1, (c) => {
	const n = c.mem.readU32(c.arg(0) + 4) + 1;
	c.mem.writeU32(c.arg(0) + 4, n);
	c.ret(n);
});
def(COM, 'CStdPSFactory::Release', 1, (c) => {
	const n = Math.max(0, c.mem.readU32(c.arg(0) + 4) - 1);
	c.mem.writeU32(c.arg(0) + 4, n);
	c.ret(n);
});
// a proxy needs an RPC channel to a stub in another apartment, which this process never has
def(COM, 'CStdPSFactory::CreateProxy', 5, (c) => {
	const [self, , riid, ppProxy, ppv] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (ppProxy !== 0) c.mem.writeU32(ppProxy, 0);
	if (ppv !== 0) c.mem.writeU32(ppv, 0);
	const iid = riid !== 0 ? readGuid(c.mem, riid) : '';
	const known = proxyInterfaces(c, c.mem.readU32(self + 8)).some((i) => i.iid === iid);
	c.ret(known ? E_NOTIMPL : E_NOINTERFACE);
});
// CreateStub(This, riid, pUnkServer, ppStub): a CStdStubBuffer over a private copy of the
// MIDL stub vtable, so the empty slots of a delegating vtable can be filled
def(COM, 'CStdPSFactory::CreateStub', 4, async (c) => {
	const [self, riid, unk, ppStub] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (ppStub === 0) return c.ret(E_POINTER);
	c.mem.writeU32(ppStub, 0);
	const iid = riid !== 0 ? readGuid(c.mem, riid) : '';
	const itf = proxyInterfaces(c, c.mem.readU32(self + 8)).find((i) => i.iid === iid);
	if (!itf) return c.ret(E_NOINTERFACE);
	const vt = await c.callHle('ole32.dll', 'CoTaskMemAlloc', [16 + 40]);
	const obj = await c.callHle('ole32.dll', 'CoTaskMemAlloc', [28]);
	if (vt === 0 || obj === 0) return c.ret(E_OUTOFMEMORY);
	c.mem.copyBlock(vt, itf.stubVtbl, 16 + 40);
	STUB_SLOTS.forEach(([dll, fn], i) => {
		if (c.mem.readU32(vt + 16 + i * 4) === 0)
			c.mem.writeU32(vt + 16 + i * 4, c.host.imports.register(dll, fn).thunkAddr);
	});
	c.mem.zero(obj, 28);
	c.mem.writeU32(obj, vt + 16);
	c.mem.writeU32(obj + 4, 1);
	c.mem.writeU32(obj + 20, self);
	c.mem.writeU32(self + 4, c.mem.readU32(self + 4) + 1);
	if (unk !== 0) {
		const ppv = c.scratch(4);
		try {
			const hr = await callComMethod(c, unk, 0, [c.mem.readU32(itf.stubVtbl), ppv]);
			if (hr >>> 0 >= 0x8000_0000) {
				c.mem.writeU32(obj + 4, 1);
				await c.callHle(COM, 'CStdStubBuffer::Release', [obj]);
				return c.ret(hr);
			}
			c.mem.writeU32(obj + 8, c.mem.readU32(ppv));
		} finally {
			c.mem.heapFree(ppv);
		}
	}
	c.mem.writeU32(ppStub, obj);
	c.ret(S_OK);
});

// NdrDllGetClassObject(rclsid, riid, ppv, pProxyFileList, pclsid, pPSFactoryBuffer)
def(RPC, 'NdrDllGetClassObject', 6, (c) => {
	const [rclsid, riid, ppv, files, pclsid, factory] = Array.from({ length: 6 }, (_, i) => c.arg(i));
	if (ppv === 0) return c.ret(E_POINTER);
	c.mem.writeU32(ppv, 0);
	const clsid = proxyClsid(c, files, pclsid);
	if (rclsid === 0 || clsid === null || readGuid(c.mem, rclsid) !== clsid || factory === 0) {
		return c.ret(CLASS_E_CLASSNOTAVAILABLE);
	}
	if (c.mem.readU32(factory) === 0) {
		c.mem.writeU32(factory, psfVtable(c));
		c.mem.writeU32(factory + 4, 0);
		c.mem.writeU32(factory + 8, files);
	}
	c.ret(psfQuery(c, factory, riid, ppv));
});
def(RPC, 'NdrDllCanUnloadNow', 1, (c) => c.ret(c.arg(0) === 0 || c.mem.readU32(c.arg(0) + 4) === 0 ? S_OK : S_FALSE));

// NdrDllRegisterProxy(hDll, pProxyFileList, pclsid): HKCR\Interface\{iid} with ProxyStubClsid32,
// NumMethods and BaseInterface, and HKCR\CLSID\{clsid}\InprocServer32 naming the proxy DLL
def(RPC, 'NdrDllRegisterProxy', 3, async (c) => {
	const [hDll, files, pclsid] = [c.arg(0), c.arg(1), c.arg(2)];
	const itfs = proxyInterfaces(c, files);
	const clsid = proxyClsid(c, files, pclsid);
	if (clsid === null) return c.ret(E_NOINTERFACE);
	const buf = c.scratch(1040);
	let module = '';
	try {
		if ((await c.callHle('kernel32.dll', 'GetModuleFileNameW', [hDll, buf, 520])) > 0)
			module = c.mem.readWString(buf, 520);
	} finally {
		c.mem.heapFree(buf);
	}
	const reg = c.host.kernel.registry;
	const sz = (data: string) => ({ type: 1 as const, data });
	for (const itf of itfs) {
		const key = `HKCR\\Interface\\${itf.iid}`;
		reg.setValue(key, '', sz(itf.name));
		reg.setValue(`${key}\\ProxyStubClsid32`, '', sz(clsid));
		if (itf.methods) reg.setValue(`${key}\\NumMethods`, '', sz(String(itf.methods)));
		if (itf.baseIid) reg.setValue(`${key}\\BaseInterface`, '', sz(itf.baseIid));
	}
	const ckey = `HKCR\\CLSID\\${clsid}`;
	reg.setValue(ckey, '', sz('PSFactoryBuffer'));
	reg.setValue(`${ckey}\\InprocServer32`, '', sz(module));
	reg.setValue(`${ckey}\\InprocServer32`, 'ThreadingModel', sz('Both'));
	await reg.save(c.host.kernel.fs);
	c.ret(S_OK);
});
def(RPC, 'NdrDllUnregisterProxy', 3, async (c) => {
	const [, files, pclsid] = [c.arg(0), c.arg(1), c.arg(2)];
	const reg = c.host.kernel.registry;
	for (const itf of proxyInterfaces(c, files)) reg.deleteKey(`HKCR\\Interface\\${itf.iid}`);
	const clsid = proxyClsid(c, files, pclsid);
	if (clsid !== null) reg.deleteKey(`HKCR\\CLSID\\${clsid}`);
	await reg.save(c.host.kernel.fs);
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// proxy objects. CStdProxyBuffer: lpVtbl, pProxyVtbl (the interface pointer callers hold),
// RefCount, pUnkOuter (+12), pChannel, pPSFactory; IUnknown goes to the outer object.

const proxyOuter = (c: CoverageCall, itf: number): number => c.mem.readU32(itf + 8);
def(RPC, 'IUnknown_QueryInterface_Proxy', 3, async (c) => {
	const outer = proxyOuter(c, c.arg(0));
	if (outer === 0) return c.ret(E_NOINTERFACE);
	c.ret(await callComMethod(c, outer, 0, [c.arg(1), c.arg(2)]));
});
def(RPC, 'IUnknown_AddRef_Proxy', 1, async (c) => {
	const outer = proxyOuter(c, c.arg(0));
	c.ret(outer === 0 ? 0 : await callComMethod(c, outer, 1, []));
});
def(RPC, 'IUnknown_Release_Proxy', 1, async (c) => {
	const outer = proxyOuter(c, c.arg(0));
	c.ret(outer === 0 ? 0 : await callComMethod(c, outer, 2, []));
});
def(RPC, 'NdrProxyErrorHandler', 1, (c) => {
	const code = c.arg(0);
	c.ret(code >>> 0 >= 0x8000_0000 ? code : hresultFromWin32(code));
});
// the native data representation (little endian, ASCII, IEEE) needs no conversion
def(RPC, 'NdrConvert', 2, (c) => c.ret(0));

// ---------------------------------------------------------------------------
// string bindings: [uuid@]protseq:[address][[endpoint][,options]]

interface StringBinding {
	uuid: string;
	protseq: string;
	address: string;
	endpoint: string;
	options: string;
}

export function composeStringBinding(b: StringBinding): string {
	let s = '';
	if (b.uuid) s += `${b.uuid}@`;
	if (b.protseq) s += `${b.protseq}:`;
	s += b.address;
	if (b.endpoint || b.options) s += `[${b.endpoint}${b.options ? `,${b.options}` : ''}]`;
	return s;
}

export function parseStringBinding(text: string): StringBinding | number {
	let rest = text;
	let uuid = '';
	const at = rest.indexOf('@');
	const colon = rest.indexOf(':');
	if (at >= 0 && (colon < 0 || at < colon)) {
		uuid = rest.slice(0, at);
		rest = rest.slice(at + 1);
		if (uuid && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid)) {
			return RPC_S_INVALID_STRING_UUID;
		}
	}
	const c2 = rest.indexOf(':');
	if (c2 < 0) return RPC_S_INVALID_STRING_BINDING;
	const protseq = rest.slice(0, c2);
	rest = rest.slice(c2 + 1);
	let address = rest;
	let endpoint = '';
	let options = '';
	const br = rest.indexOf('[');
	if (br >= 0) {
		if (!rest.endsWith(']')) return RPC_S_INVALID_STRING_BINDING;
		address = rest.slice(0, br);
		const opts: string[] = [];
		rest.slice(br + 1, -1)
			.split(',')
			.forEach((tok, i) => {
				const t = tok.trim();
				if (!t) return;
				if (/^endpoint=/i.test(t)) endpoint = t.slice(9);
				else if (i === 0 && !t.includes('=')) endpoint = t;
				else opts.push(t);
			});
		options = opts.join(',');
	}
	return { uuid, protseq, address, endpoint, options };
}

// protocol sequences the RPC runtime knows; the others are syntax it rejects
const PROTSEQS = new Set([
	'ncacn_np',
	'ncacn_ip_tcp',
	'ncalrpc',
	'ncacn_http',
	'ncadg_ip_udp',
	'ncacn_nb_tcp',
	'ncacn_spx',
	'ncadg_ipx',
	'ncacn_hvsocket',
]);
const checkProtseq = (p: string): number =>
	PROTSEQS.has(p.toLowerCase())
		? RPC_S_OK
		: /^nca(cn|dg|lrpc)/i.test(p)
			? RPC_S_PROTSEQ_NOT_SUPPORTED
			: RPC_S_INVALID_RPC_PROTSEQ;

interface Binding extends StringBinding {
	server: boolean;
	authLevel: number;
	authnSvc: number;
	principal: string;
}
interface RpcState {
	bindings: Map<number, Binding>;
	protseqs: Array<{ protseq: string; endpoint: string }>;
	interfaces: Set<number>;
	endpoints: Set<number>;
	listening: boolean;
	asyncCalls: Map<number, number>;
}
const RPC_STATES = new WeakMap<object, RpcState>();
const rpcState = (c: CoverageCall): RpcState => {
	let s = RPC_STATES.get(c.host);
	if (!s) {
		s = {
			bindings: new Map(),
			protseqs: [],
			interfaces: new Set(),
			endpoints: new Set(),
			listening: false,
			asyncCalls: new Map(),
		};
		RPC_STATES.set(c.host, s);
	}
	return s;
};
const newBinding = (c: CoverageCall, b: Binding): number => {
	const h = c.mem.heapAlloc(16, true);
	rpcState(c).bindings.set(h, b);
	return h;
};

const optStr = (c: CoverageCall, p: number, wide: boolean): string => (p === 0 ? '' : c.str(p, wide, 1024));
for (const wide of [true, false]) {
	const sfx = wide ? 'W' : 'A';
	// RpcStringBindingCompose(ObjUuid, Protseq, NetworkAddr, Endpoint, Options, StringBinding*)
	def(RPC, `RpcStringBindingCompose${sfx}`, 6, (c) => {
		const out = c.arg(5);
		if (out === 0) return c.ret(RPC_S_INVALID_ARG);
		const [uuid, protseq, address, endpoint, options] = [0, 1, 2, 3, 4].map((i) => optStr(c, c.arg(i), wide));
		const p = c.allocStr(composeStringBinding({ uuid, protseq, address, endpoint, options }), wide);
		if (p === 0) return c.ret(RPC_S_OUT_OF_MEMORY);
		c.mem.writeU32(out, p);
		c.ret(RPC_S_OK);
	});
	// RpcStringBindingParse(StringBinding, ObjUuid*, Protseq*, NetworkAddr*, Endpoint*, NetworkOptions*):
	// each requested part comes back as a string RpcStringFree releases, empty when absent
	def(RPC, `RpcStringBindingParse${sfx}`, 6, (c) => {
		const parsed = parseStringBinding(c.str(c.arg(0), wide, 1024));
		const outs = [1, 2, 3, 4, 5].map((i) => c.arg(i));
		if (typeof parsed === 'number') {
			for (const o of outs) if (o !== 0) c.mem.writeU32(o, 0);
			return c.ret(parsed);
		}
		const parts = [parsed.uuid, parsed.protseq, parsed.address, parsed.endpoint, parsed.options];
		outs.forEach((o, i) => {
			if (o !== 0) c.mem.writeU32(o, c.allocStr(parts[i], wide));
		});
		c.ret(RPC_S_OK);
	});
	def(RPC, `RpcBindingFromStringBinding${sfx}`, 2, (c) => {
		const out = c.arg(1);
		if (out === 0) return c.ret(RPC_S_INVALID_ARG);
		c.mem.writeU32(out, 0);
		const parsed = parseStringBinding(c.str(c.arg(0), wide, 1024));
		if (typeof parsed === 'number') return c.ret(parsed);
		const st = checkProtseq(parsed.protseq);
		if (st !== RPC_S_OK) return c.ret(st);
		c.mem.writeU32(out, newBinding(c, { ...parsed, server: false, authLevel: 0, authnSvc: 0, principal: '' }));
		c.ret(RPC_S_OK);
	});
	def(RPC, `RpcBindingToStringBinding${sfx}`, 2, (c) => {
		const b = rpcState(c).bindings.get(c.arg(0));
		if (!b) return c.ret(RPC_S_INVALID_BINDING);
		if (c.arg(1) === 0) return c.ret(RPC_S_INVALID_ARG);
		c.mem.writeU32(c.arg(1), c.allocStr(composeStringBinding(b), wide));
		c.ret(RPC_S_OK);
	});
	// RpcBindingSetAuthInfo(Binding, ServerPrincName, AuthnLevel, AuthnSvc, AuthIdentity, AuthzSvc)
	def(RPC, `RpcBindingSetAuthInfo${sfx}`, 6, (c) => {
		const b = rpcState(c).bindings.get(c.arg(0));
		if (!b) return c.ret(RPC_S_INVALID_BINDING);
		b.principal = optStr(c, c.arg(1), wide);
		b.authLevel = c.arg(2);
		b.authnSvc = c.arg(3);
		c.ret(RPC_S_OK);
	});
	// ...Ex adds SecurityQos
	def(RPC, `RpcBindingSetAuthInfoEx${sfx}`, 7, (c) => {
		const b = rpcState(c).bindings.get(c.arg(0));
		if (!b) return c.ret(RPC_S_INVALID_BINDING);
		b.principal = optStr(c, c.arg(1), wide);
		b.authLevel = c.arg(2);
		b.authnSvc = c.arg(3);
		c.ret(RPC_S_OK);
	});
}
def(RPC, 'RpcBindingFree', 1, (c) => {
	const pp = c.arg(0);
	if (pp === 0) return c.ret(RPC_S_INVALID_BINDING);
	const h = c.mem.readU32(pp);
	if (!rpcState(c).bindings.delete(h)) return c.ret(RPC_S_INVALID_BINDING);
	c.mem.heapFree(h);
	c.mem.writeU32(pp, 0);
	c.ret(RPC_S_OK);
});
def(RPC, 'RpcBindingCopy', 2, (c) => {
	const b = rpcState(c).bindings.get(c.arg(0));
	if (!b) return c.ret(RPC_S_INVALID_BINDING);
	if (c.arg(1) === 0) return c.ret(RPC_S_INVALID_ARG);
	c.mem.writeU32(c.arg(1), newBinding(c, { ...b }));
	c.ret(RPC_S_OK);
});
def(RPC, 'RpcBindingVectorFree', 1, (c) => {
	const pp = c.arg(0);
	if (pp === 0 || c.mem.readU32(pp) === 0) return c.ret(RPC_S_INVALID_ARG);
	const vec = c.mem.readU32(pp);
	const st = rpcState(c);
	const n = c.mem.readU32(vec);
	for (let i = 0; i < n; i++) {
		const h = c.mem.readU32(vec + 4 + i * 4);
		if (st.bindings.delete(h)) c.mem.heapFree(h);
	}
	c.mem.heapFree(vec);
	c.mem.writeU32(pp, 0);
	c.ret(RPC_S_OK);
});

// ---------------------------------------------------------------------------
// RPC server registry. Nothing can connect, so a listening server simply never receives a call.

const useProtseq = (c: CoverageCall, protseq: string, endpoint: string): number => {
	const st = checkProtseq(protseq);
	if (st !== RPC_S_OK) return st;
	const s = rpcState(c);
	if (!s.protseqs.some((p) => p.protseq === protseq && p.endpoint === endpoint))
		s.protseqs.push({ protseq, endpoint });
	return RPC_S_OK;
};
def(RPC, ['RpcServerUseProtseqW', 'RpcServerUseProtseqA'], 3, (c) =>
	c.ret(useProtseq(c, c.str(c.arg(0), c.fn.endsWith('W'), 64), ''))
);
def(RPC, ['RpcServerUseProtseqEpW', 'RpcServerUseProtseqEpA'], 4, (c) => {
	const wide = c.fn.endsWith('W');
	c.ret(useProtseq(c, c.str(c.arg(0), wide, 64), c.str(c.arg(2), wide, 256)));
});
def(RPC, 'RpcServerRegisterIf', 3, (c) => {
	if (c.arg(0) === 0) return c.ret(RPC_S_INVALID_ARG);
	rpcState(c).interfaces.add(c.arg(0));
	c.ret(RPC_S_OK);
});
def(RPC, 'RpcServerUnregisterIf', 3, (c) => {
	const s = rpcState(c);
	if (c.arg(0) === 0) {
		s.interfaces.clear();
		return c.ret(RPC_S_OK);
	}
	c.ret(s.interfaces.delete(c.arg(0)) ? RPC_S_OK : RPC_S_UNKNOWN_IF);
});
// a blocking listen would wait for RpcMgmtStopServerListening forever; with no possible callers
// it returns at once, as if stopped
def(RPC, 'RpcServerListen', 3, (c) => {
	const s = rpcState(c);
	if (s.protseqs.length === 0) return c.ret(RPC_S_NO_PROTSEQS_REGISTERED);
	if (s.listening) return c.ret(RPC_S_ALREADY_LISTENING);
	s.listening = (c.arg(2) & 0xff) !== 0;
	c.ret(RPC_S_OK);
});
def(RPC, 'RpcMgmtWaitServerListen', 0, (c) => {
	const s = rpcState(c);
	if (!s.listening) return c.ret(RPC_S_NOT_LISTENING);
	s.listening = false;
	c.ret(RPC_S_OK);
});
def(RPC, 'RpcMgmtStopServerListening', 1, (c) => {
	if (c.arg(0) !== 0)
		return c.ret(rpcState(c).bindings.has(c.arg(0)) ? RPC_S_SERVER_UNAVAILABLE : RPC_S_INVALID_BINDING);
	rpcState(c).listening = false;
	c.ret(RPC_S_OK);
});
def(RPC, 'RpcServerInqBindings', 1, (c) => {
	const pp = c.arg(0);
	if (pp === 0) return c.ret(RPC_S_INVALID_ARG);
	const s = rpcState(c);
	if (s.protseqs.length === 0) {
		c.mem.writeU32(pp, 0);
		return c.ret(RPC_S_NO_BINDINGS);
	}
	const vec = c.mem.heapAlloc(4 + s.protseqs.length * 4, true);
	c.mem.writeU32(vec, s.protseqs.length);
	const host = c.host.env.get('COMPUTERNAME') ?? 'VIBEOS';
	s.protseqs.forEach((p, i) =>
		c.mem.writeU32(
			vec + 4 + i * 4,
			newBinding(c, {
				uuid: '',
				protseq: p.protseq,
				address: host,
				endpoint: p.endpoint,
				options: '',
				server: true,
				authLevel: 0,
				authnSvc: 0,
				principal: '',
			})
		)
	);
	c.mem.writeU32(pp, vec);
	c.ret(RPC_S_OK);
});
def(RPC, ['RpcEpRegisterA', 'RpcEpRegisterW'], 4, (c) => {
	if (c.arg(0) === 0 || c.arg(1) === 0) return c.ret(RPC_S_INVALID_ARG);
	rpcState(c).endpoints.add(c.arg(0));
	c.ret(RPC_S_OK);
});
def(RPC, 'RpcEpUnregister', 3, (c) => c.ret(rpcState(c).endpoints.delete(c.arg(0)) ? RPC_S_OK : EPT_S_NOT_REGISTERED));
def(RPC, ['RpcServerRegisterAuthInfoA', 'RpcServerRegisterAuthInfoW'], 4, (c) => c.ret(RPC_S_OK));
// these describe the caller of the server call in progress; no call ever is
const callerQuery = (c: CoverageCall): number => {
	const h = c.arg(0);
	if (h === 0) return RPC_S_NO_CALL_ACTIVE;
	const b = rpcState(c).bindings.get(h);
	return !b ? RPC_S_INVALID_BINDING : !b.server ? RPC_S_WRONG_KIND_OF_BINDING : RPC_S_NO_CALL_ACTIVE;
};
def(RPC, ['RpcBindingInqAuthClientA', 'RpcBindingInqAuthClientW'], 6, (c) => c.ret(callerQuery(c)));
def(RPC, 'I_RpcBindingInqLocalClientPID', 2, (c) => c.ret(callerQuery(c)));

// ---------------------------------------------------------------------------
// exceptions

// RpcRaiseException(status) is RaiseException(status, EXCEPTION_NONCONTINUABLE, 0, NULL): the
// one-argument frame is widened in place to RaiseException's four, so when it pops 16 bytes
// of arguments ESP lands where this export's own return would have left it
def(RPC, 'RpcRaiseException', 1, (c) => {
	const cpu = c.cpu;
	const esp = cpu.esp >>> 0;
	const ret = c.mem.readU32(esp);
	const status = c.mem.readU32(esp + 4);
	const frame = (esp - 12) >>> 0;
	c.mem.writeU32(frame, ret);
	c.mem.writeU32(frame + 4, status);
	c.mem.writeU32(frame + 8, 1);
	c.mem.writeU32(frame + 12, 0);
	c.mem.writeU32(frame + 16, 0);
	cpu.esp = frame;
	return c.tailCall('kernel32.dll', 'RaiseException');
});
// codes an RPC exception handler must not swallow: they signal a broken process, not a failed call
const FATAL_EXCEPTIONS = new Set([
	0xc000_0005, // STATUS_ACCESS_VIOLATION
	0xc000_0194, // STATUS_POSSIBLE_DEADLOCK
	0xc000_00aa, // STATUS_INSTRUCTION_MISALIGNMENT
	0x8000_0002, // STATUS_DATATYPE_MISALIGNMENT
	0xc000_0096, // STATUS_PRIVILEGED_INSTRUCTION
	0xc000_001d, // STATUS_ILLEGAL_INSTRUCTION
	0x8000_0003, // STATUS_BREAKPOINT
	0xc000_00fd, // STATUS_STACK_OVERFLOW
	0xc000_0235, // STATUS_HANDLE_NOT_CLOSABLE
	0xc000_0409, // STATUS_STACK_BUFFER_OVERRUN
	0xc000_0420, // STATUS_ASSERTION_FAILURE
	0x8000_0001, // STATUS_GUARD_PAGE_VIOLATION
	0xc000_02c9, // STATUS_REG_NAT_CONSUMPTION
]);
def(RPC, 'I_RpcExceptionFilter', 1, (c) => c.ret(FATAL_EXCEPTIONS.has(c.arg(0)) ? 0 : 1));

// ---------------------------------------------------------------------------
// NDR engines without a transport (see the header comment)

// the second byte of an Oi/Oif procedure header holds Oi_OBJECT_PROC (0x04) for COM methods
const clientCallFailure = (c: CoverageCall): number => {
	const fmt = c.arg(1);
	const object = fmt !== 0 && (c.mem.readU8(fmt + 1) & 0x04) !== 0;
	return object ? hresultFromWin32(RPC_S_SERVER_UNAVAILABLE) : RPC_S_SERVER_UNAVAILABLE;
};
defCdecl(RPC, ['NdrClientCall2', 'NdrClientCall'], (c) => c.ret(clientCallFailure(c)));
defCdecl(RPC, 'NdrDcomAsyncClientCall', (c) => c.ret(hresultFromWin32(RPC_S_SERVER_UNAVAILABLE)));
// a non-object async procedure takes its PRPC_ASYNC_STATE first; RpcAsyncCompleteCall reports the failure
defCdecl(RPC, 'NdrAsyncClientCall', (c) => {
	const pAsync = c.arg(2);
	if (pAsync !== 0) rpcState(c).asyncCalls.set(pAsync, RPC_S_SERVER_UNAVAILABLE);
	c.ret(RPC_S_SERVER_UNAVAILABLE);
});
def(RPC, ['NdrStubCall2', 'NdrStubCall'], 4, (c) => c.ret(RPC_S_CANNOT_SUPPORT));

// USER_MARSHAL_CB: Flags, pStubMsg, pReserve, Signature ('USRC'), CBType, pFormat, pTypeFormat
def(RPC, 'NdrGetUserMarshalInfo', 3, (c) => {
	const [pFlags, level, info] = [c.arg(0), c.arg(1), c.arg(2)];
	if (level !== 1 || pFlags === 0 || info === 0) return c.ret(RPC_S_INVALID_ARG);
	if (c.mem.readU32(pFlags + 12) !== 0x5553_5243) return c.ret(RPC_S_INVALID_ARG);
	const msg = c.mem.readU32(pFlags + 4);
	c.mem.zero(info, 44);
	c.mem.writeU32(info, 1);
	if (msg !== 0) {
		const buf = c.mem.readU32(msg + 4);
		c.mem.writeU32(info + 4, buf);
		c.mem.writeU32(info + 8, Math.max(0, c.mem.readU32(msg + 12) - buf));
	}
	c.mem.writeU32(info + 12, c.host.imports.register(RPC, 'NdrOleAllocate').thunkAddr);
	c.mem.writeU32(info + 16, c.host.imports.register(RPC, 'NdrOleFree').thunkAddr);
	c.ret(RPC_S_OK);
});

// RPC_ASYNC_STATE: Size, Signature, Lock, Flags, StubInfo, UserInfo, RuntimeInfo, Event, ...
const RPC_ASYNC_SIGNATURE = 0x4359_5341;
def(RPC, 'RpcAsyncInitializeHandle', 2, (c) => {
	const [p, size] = [c.arg(0), c.arg(1)];
	if (p === 0 || size < 52) return c.ret(RPC_S_INVALID_ARG);
	c.mem.writeU32(p, size);
	c.mem.writeU32(p + 4, RPC_ASYNC_SIGNATURE);
	for (const off of [8, 12, 16, 24, 28]) c.mem.writeU32(p + off, 0);
	rpcState(c).asyncCalls.delete(p);
	c.ret(RPC_S_OK);
});
def(RPC, 'RpcAsyncCompleteCall', 2, (c) => {
	const p = c.arg(0);
	if (p === 0 || c.mem.readU32(p + 4) !== RPC_ASYNC_SIGNATURE) return c.ret(RPC_S_INVALID_ASYNC_HANDLE);
	c.ret(rpcState(c).asyncCalls.get(p) ?? RPC_S_SERVER_UNAVAILABLE);
});
def(RPC, 'RpcAsyncCancelCall', 2, (c) => {
	const p = c.arg(0);
	if (p === 0 || c.mem.readU32(p + 4) !== RPC_ASYNC_SIGNATURE) return c.ret(RPC_S_INVALID_ASYNC_HANDLE);
	c.ret(RPC_S_OK);
});

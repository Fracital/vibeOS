// In-process COM server activation for the Win32 HLE: CoCreateInstance and CoGetClassObject
// for a CLSID that no HLE class or CoRegisterClassObject registration covers.
//
// Follows ole32's path for CLSCTX_INPROC_SERVER: HKCR\CLSID\{clsid}\TreatAs, then
// InprocServer32's default value (REG_EXPAND_SZ expanded), LoadLibrary of that DLL, its
// DllGetClassObject(rclsid, IID_IClassFactory, &pcf), and IClassFactory::CreateInstance.
// Factories are cached per CLSID for the life of the process, like the apartment's class
// cache. Only DLLs with a real PE image are activated: an HLE-only module has no
// DllGetClassObject of its own, and the unresolved-import fallback would return S_OK
// without writing the out pointer.

import type { GuestMemory } from '../x86hle/memory';

export const S_OK = 0;
export const E_NOINTERFACE = 0x8000_4002;
export const E_POINTER = 0x8000_4003;
export const CLASS_E_CLASSNOTAVAILABLE = 0x8004_0111;
export const REGDB_E_CLASSNOTREG = 0x8004_0154;
export const CO_E_DLLNOTFOUND = 0x8004_01f8;
export const CO_E_ERRORINDLL = 0x8004_01f9;

// {00000001-0000-0000-C000-000000000046}
const IID_ICLASSFACTORY = [0x0000_0001, 0x0000_0000, 0x0000_00c0, 0x4600_0000];

export interface InprocServerHost {
	mem: GuestMemory;
	// registry lookups under HKCR (the merged HKLM\Software\Classes and HKCU view)
	queryString(path: string, valueName: string): string | null;
	expandEnv(text: string): string;
	// LoadLibrary of the server; 0 when it cannot be loaded
	loadLibrary(path: string): Promise<number>;
	// export of a real PE image only; 0 for HLE pseudo modules or a missing export
	realProcAddress(hModule: number, name: string): number;
	invokeStdcall(fnAddr: number, args: number[]): Promise<number>;
	// optional trace of what was activated, for the startup profiler
	onActivate?(clsid: string, server: string, hr: number): void;
}

export function formatClsid(mem: GuestMemory, p: number): string {
	const h = (v: number, n: number) => (v >>> 0).toString(16).padStart(n, '0');
	const tail = [...mem.readBytes(p + 8, 8)].map((b) => h(b, 2)).join('');
	return `{${h(mem.readU32(p), 8)}-${h(mem.readU16(p + 4), 4)}-${h(mem.readU16(p + 6), 4)}-${tail.slice(0, 4)}-${tail.slice(4)}}`.toUpperCase();
}

export function writeClsid(mem: GuestMemory, p: number, clsid: string): boolean {
	const m = /^\{?([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})\}?$/i.exec(clsid.trim());
	if (!m) return false;
	mem.writeU32(p, parseInt(m[1], 16) >>> 0);
	mem.writeU16(p + 4, parseInt(m[2], 16));
	mem.writeU16(p + 6, parseInt(m[3], 16));
	const tail = m[4] + m[5];
	for (let i = 0; i < 8; i++) mem.writeU8(p + 8 + i, parseInt(tail.slice(i * 2, i * 2 + 2), 16));
	return true;
}

export type InprocShimFactory = (
	clsid: string,
	riid: string,
	pUnkOuter: number,
	mem: GuestMemory,
) => Promise<{ objPtr: number; hr: number }> | { objPtr: number; hr: number };

export class InprocServerActivator {
	private readonly factories = new Map<string, number>();
	private readonly failures = new Map<string, number>();
	private readonly shims = new Map<string, InprocShimFactory>();

	private readonly host: InprocServerHost;

	// no parameter property: Node's type stripping (the bench tools) rejects them
	constructor(host: InprocServerHost) {
		this.host = host;
	}

	// Register an in-process TypeScript COM shim for a CLSID (e.g. CLSID_WebBrowser).
	registerShim(clsid: string, factory: InprocShimFactory): void {
		this.shims.set(clsid.trim().toUpperCase(), factory);
		this.failures.delete(clsid.trim().toUpperCase());
	}

	hasShim(clsid: string): boolean {
		return this.shims.has(clsid.trim().toUpperCase());
	}

	// TreatAs chains (at most 8 hops, as ole32 limits them) end at the CLSID that is activated
	private resolveTreatAs(clsid: string): string {
		let cur = clsid;
		for (let i = 0; i < 8; i++) {
			const next = this.host.queryString(`HKCR\\CLSID\\${cur}\\TreatAs`, '');
			if (!next || next.toUpperCase() === cur) break;
			cur = next.toUpperCase();
		}
		return cur;
	}

	serverPath(clsid: string): string | null {
		const raw = this.host.queryString(`HKCR\\CLSID\\${clsid}\\InprocServer32`, '');
		if (!raw) return null;
		const path = this.host.expandEnv(raw.trim().replace(/^"(.*)"$/, '$1'));
		return path || null;
	}

	// IClassFactory for the CLSID at rclsidPtr, AddRef'd once for the cache; 0 plus an HRESULT
	async getClassFactory(rclsidPtr: number): Promise<{ factory: number; hr: number }> {
		const { mem } = this.host;
		const requested = formatClsid(mem, rclsidPtr);
		const clsid = this.resolveTreatAs(requested);
		const cached = this.factories.get(clsid);
		if (cached) return { factory: cached, hr: S_OK };
		const failed = this.failures.get(clsid);
		if (failed !== undefined) return { factory: 0, hr: failed };
		const fail = (hr: number, server = '') => {
			this.failures.set(clsid, hr);
			this.host.onActivate?.(clsid, server, hr);
			return { factory: 0, hr };
		};
		const server = this.serverPath(clsid);
		if (!server) return fail(REGDB_E_CLASSNOTREG);
		const hModule = await this.host.loadLibrary(server);
		if (hModule === 0) return fail(CO_E_DLLNOTFOUND, server);
		const getClassObject = this.host.realProcAddress(hModule, 'DllGetClassObject');
		if (getClassObject === 0) return fail(CO_E_ERRORINDLL, server);

		// CLSID, IID and the out pointer in one scratch block: 16 + 16 + 4 bytes
		const scratch = mem.heapAlloc(40, true);
		if (scratch === 0) return fail(CO_E_ERRORINDLL, server);
		try {
			if (!writeClsid(mem, scratch, clsid)) mem.writeBytes(scratch, mem.readBytes(rclsidPtr, 16));
			IID_ICLASSFACTORY.forEach((v, i) => mem.writeU32(scratch + 16 + i * 4, v >>> 0));
			mem.writeU32(scratch + 32, 0);
			const hr = (await this.host.invokeStdcall(getClassObject, [scratch, scratch + 16, scratch + 32])) >>> 0;
			const factory = mem.readU32(scratch + 32) >>> 0;
			if (hr !== S_OK || factory === 0) return fail(hr !== S_OK ? hr : CLASS_E_CLASSNOTAVAILABLE, server);
			this.factories.set(clsid, factory);
			this.host.onActivate?.(clsid, server, S_OK);
			return { factory, hr: S_OK };
		} finally {
			mem.heapFree(scratch);
		}
	}

	// CoGetClassObject: QueryInterface the cached factory for riid into *ppv
	async getClassObject(rclsidPtr: number, riidPtr: number, ppv: number): Promise<number> {
		if (ppv === 0) return E_POINTER;
		this.host.mem.writeU32(ppv, 0);
		const { factory, hr } = await this.getClassFactory(rclsidPtr);
		if (factory === 0) return hr;
		const qi = this.vtableSlot(factory, 0);
		if (qi === 0) return E_NOINTERFACE;
		return (await this.host.invokeStdcall(qi, [factory, riidPtr, ppv])) >>> 0;
	}

	// CoCreateInstance: IClassFactory::CreateInstance(pUnkOuter, riid, ppv)
	async createInstance(rclsidPtr: number, pUnkOuter: number, riidPtr: number, ppv: number): Promise<number> {
		if (ppv === 0) return E_POINTER;
		const { mem } = this.host;
		mem.writeU32(ppv, 0);
		const requested = formatClsid(mem, rclsidPtr);
		const clsid = this.resolveTreatAs(requested);
		const shim = this.shims.get(clsid);
		if (shim) {
			const riid = riidPtr !== 0 ? formatClsid(mem, riidPtr) : '';
			const res = await shim(clsid, riid, pUnkOuter >>> 0, mem);
			if (res.hr === S_OK && res.objPtr !== 0) {
				mem.writeU32(ppv, res.objPtr >>> 0);
			}
			this.host.onActivate?.(clsid, 'vibeos-inproc-shim', res.hr);
			return res.hr >>> 0;
		}
		const { factory, hr } = await this.getClassFactory(rclsidPtr);
		if (factory === 0) return hr;
		const create = this.vtableSlot(factory, 3);
		if (create === 0) return CLASS_E_CLASSNOTAVAILABLE;
		return (await this.host.invokeStdcall(create, [factory, pUnkOuter >>> 0, riidPtr, ppv])) >>> 0;
	}

	private vtableSlot(obj: number, slot: number): number {
		const { mem } = this.host;
		if (!mem.isMapped(obj, 4)) return 0;
		const vt = mem.readU32(obj) >>> 0;
		if (vt === 0 || !mem.isMapped(vt + slot * 4, 4)) return 0;
		return mem.readU32(vt + slot * 4) >>> 0;
	}
}

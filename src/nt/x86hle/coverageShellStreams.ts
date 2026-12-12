// shlwapi, shell32 and oleaut32 exports that no other handler takes: the accept
// language query, registry streams, the stream concatenator, the default shell
// folder view, the AutoPlay cancel moniker and type library creation.

import { type CoverageCall, ComClass, IID_IUNKNOWN, callComMethod, def, readGuid, writeGuid } from './apiCoverageCore';

const SH = 'shlwapi.dll';
const SH32 = 'shell32.dll';
const U32 = 'user32.dll';
const K32 = 'kernel32.dll';
const ADV = 'advapi32.dll';
const OLE = 'ole32.dll';
const COM = 'vibe-com.dll';

const S_OK = 0;
const S_FALSE = 1;
const E_NOTIMPL = 0x8000_4001;
const E_NOINTERFACE = 0x8000_4002;
const E_POINTER = 0x8000_4003;
const E_FAIL = 0x8000_4005;
const E_INVALIDARG = 0x8007_0057;
const E_OUTOFMEMORY = 0x8007_000e;
const STG_E_INVALIDFUNCTION = 0x8003_0001;
const STG_E_INVALIDPARAMETER = 0x8003_0057;
const STG_E_INVALIDPOINTER = 0x8003_0009;
const ERROR_SUCCESS = 0;
const MAX_PATH = 260;
const HKEY_CURRENT_USER = 0x8000_0001;
const MAXIMUM_ALLOWED = 0x0200_0000;
const REG_BINARY = 3;

const IID_IStream = '{0000000C-0000-0000-C000-000000000046}';

const free = (c: CoverageCall, ...ptrs: number[]): void => {
	for (const p of ptrs) if (p !== 0) c.mem.heapFree(p);
};

const tmpW = (c: CoverageCall, s: string): number => c.allocStr(s, true);

const guidArg = (c: CoverageCall, guid: string): number => {
	const p = c.scratch(16);
	writeGuid(c.mem, p, guid);
	return p;
};

const addRef = (c: CoverageCall, obj: number): Promise<number> => callComMethod(c, obj, 1, []);
const release = (c: CoverageCall, obj: number): Promise<number> => callComMethod(c, obj, 2, []);

// registers name and Ordinal#n of a shlwapi export together
function regSh(n: number, name: string, argc: number, h: (c: CoverageCall) => void | Promise<void>): void {
	def(SH, n ? [name, `Ordinal#${n}`] : [name], argc, h);
}

// ---------------------------------------------------------------------------
// shlwapi #14/#15 GetAcceptLanguagesA/W(psz, pcch): the user's Accept-Language
// list from HKCU\Software\Microsoft\Internet Explorer\International, or the
// RFC 1766 tag of the user default locale when the value is missing. The
// catalog's ordinal table pops four arguments for these; the export takes two.

const LANG_ENGLISH = 0x09;
const LANG_CHINESE = 0x04;
const LANG_ARABIC = 0x01;
const LOCALE_SISO639LANGNAME = 0x59;
const LOCALE_SISO3166CTRYNAME = 0x5a;

// RFC 1766 name of an LCID: the ISO 639 language, plus the ISO 3166 country for
// the non-default sublanguages and for English, Chinese and Arabic; lower case
async function lcidToRfc1766(c: CoverageCall, lcid: number): Promise<string | null> {
	const buf = c.scratch(32);
	try {
		const n = await c.callHle(K32, 'GetLocaleInfoA', [lcid, LOCALE_SISO639LANGNAME, buf, 32]);
		if (n === 0) return null;
		let s = c.mem.readCString(buf, 32);
		const prim = lcid & 0x3ff;
		const sub = (lcid >>> 10) & 0x3f;
		if (((prim === LANG_ENGLISH || prim === LANG_CHINESE || prim === LANG_ARABIC) && sub === 1) || sub > 1) {
			const m = await c.callHle(K32, 'GetLocaleInfoA', [lcid, LOCALE_SISO3166CTRYNAME, buf, 32]);
			if (m !== 0) s += `-${c.mem.readCString(buf, 32)}`;
		}
		return s.toLowerCase();
	} finally {
		free(c, buf);
	}
}

// the ANSI worker both exports share: psz gets *pcch bytes at most
async function acceptLanguagesA(c: CoverageCall, psz: number, pcch: number): Promise<number> {
	if (psz === 0 || pcch === 0 || c.mem.readU32(pcch) === 0) return E_FAIL;
	const ph = c.scratch(4);
	const key = tmpW(c, 'Software\\Microsoft\\Internet Explorer\\International');
	try {
		if ((await c.callHle(ADV, 'RegOpenKeyExW', [HKEY_CURRENT_USER, key, 0, MAXIMUM_ALLOWED, ph])) !== ERROR_SUCCESS)
			return E_FAIL;
		const hk = c.mem.readU32(ph);
		if (hk === 0) return E_FAIL;
		const name = c.allocStr('AcceptLanguage', false);
		const err = await c.callHle(ADV, 'RegQueryValueExA', [hk, name, 0, 0, psz, pcch]);
		free(c, name);
		let hr: number;
		if (err !== ERROR_SUCCESS) {
			const lcid = await c.callHle(K32, 'GetUserDefaultLCID', []);
			const tag = await lcidToRfc1766(c, lcid);
			const cap = c.mem.readU32(pcch);
			if (tag !== null && tag.length < cap) {
				c.mem.writeCString(psz, tag, cap);
				c.mem.writeU32(pcch, tag.length);
				hr = S_OK;
			} else {
				c.mem.writeU32(pcch, 0);
				hr = tag === null ? E_FAIL : E_INVALIDARG;
			}
		} else {
			// an empty value means the browser sends no Accept-Language header
			hr = c.mem.readU8(psz) === 0 ? S_FALSE : S_OK;
		}
		await c.callHle(ADV, 'RegCloseKey', [hk]);
		return hr;
	} finally {
		free(c, ph, key);
	}
}

regSh(14, 'GetAcceptLanguagesA', 2, async (c) => c.ret(await acceptLanguagesA(c, c.arg(0), c.arg(1))));

regSh(15, 'GetAcceptLanguagesW', 2, async (c) => {
	const [pwz, pcch] = [c.arg(0), c.arg(1)];
	if (pwz === 0 || pcch === 0 || c.mem.readU32(pcch) === 0) return c.ret(E_FAIL);
	const cap = c.mem.readU32(pcch);
	const psz = c.scratch(cap);
	const pn = c.scratch(4);
	c.mem.writeU32(pn, cap);
	const hr = await acceptLanguagesA(c, psz, pn);
	if ((hr | 0) >= 0) {
		// MultiByteToWideChar into cap - 1 characters, then a NUL after what it wrote
		const n = await c.callHle(K32, 'MultiByteToWideChar', [0, 0, psz, 0xffff_ffff, pwz, cap - 1]);
		c.mem.writeU32(pcch, n);
		c.mem.writeU16(pwz + n * 2, 0);
	}
	free(c, psz, pn);
	c.ret(hr);
});

// ---------------------------------------------------------------------------
// registry streams: SHOpenRegStream2A/W read a value into a memory stream and,
// unless opened STGM_READ, write the stream back as REG_BINARY on the final
// Release (an empty stream deletes the value, and the key too when the value
// was the default one and the key is left empty). SHOpenRegStreamA/W hand out
// the shared empty stream instead of NULL, as shell32 relied on since Windows 95.

const STGM_READ = 0;
const STGM_WRITE = 1;
const STGM_RWMASK = 3;

interface MemStream {
	buf: Uint8Array;
	size: number;
	pos: number;
	mode: number;
	hkey: number;
	value: string;
}

const growTo = (s: MemStream, n: number): void => {
	if (n <= s.buf.length) return;
	const next = new Uint8Array(n);
	next.set(s.buf.subarray(0, s.size));
	s.buf = next;
};

async function writeToReg(c: CoverageCall, s: MemStream): Promise<void> {
	const name = s.value !== '' ? tmpW(c, s.value) : 0;
	if (s.size > 0) {
		const data = c.scratch(s.size);
		c.mem.writeBytes(data, s.buf.subarray(0, s.size));
		await c.callHle(ADV, 'RegSetValueExW', [s.hkey, name, 0, REG_BINARY, data, s.size]);
		free(c, data);
	} else {
		await c.callHle(ADV, 'RegDeleteValueW', [s.hkey, name]);
		if (s.value === '') {
			// the key belongs to the stream only when the stream used its default value
			const counts = c.scratch(8);
			const r = await c.callHle(ADV, 'RegQueryInfoKeyW', [s.hkey, 0, 0, 0, counts, 0, 0, counts + 4, 0, 0, 0, 0]);
			if (r === ERROR_SUCCESS && c.mem.readU32(counts) === 0 && c.mem.readU32(counts + 4) === 0) {
				const empty = tmpW(c, '');
				await c.callHle(ADV, 'RegDeleteKeyW', [s.hkey, empty]);
				free(c, empty);
			}
			free(c, counts);
		}
	}
	free(c, name);
}

const memStream: ComClass<MemStream> = new ComClass<MemStream>('ShlwapiRegStream', [IID_IStream], [
	{
		name: 'Read',
		argc: 3,
		fn: (c, _self, s) => {
			const [pv, cb, pcb] = [c.arg(1), c.arg(2), c.arg(3)];
			let n = 0;
			if (cb !== 0 && s.pos < s.size) {
				n = Math.min(cb, s.size - s.pos);
				c.mem.writeBytes(pv, s.buf.subarray(s.pos, s.pos + n));
				s.pos += n;
			}
			if (pcb !== 0) c.mem.writeU32(pcb, n);
			c.ret(S_OK);
		},
	},
	{
		name: 'Write',
		argc: 3,
		fn: (c, _self, s) => {
			const [pv, cb, pcb] = [c.arg(1), c.arg(2), c.arg(3)];
			if (cb !== 0) {
				// grow with 4 KiB of slack, zero the gap a seek past the end left
				if (s.pos + cb > s.buf.length) growTo(s, s.pos + cb + 0x1000);
				if (s.pos > s.size) s.buf.fill(0, s.size, s.pos);
				s.buf.set(c.mem.readBytes(pv, cb), s.pos);
				s.pos += cb;
				if (s.pos > s.size) s.size = s.pos;
			}
			if (pcb !== 0) c.mem.writeU32(pcb, cb);
			c.ret(S_OK);
		},
	},
	{
		name: 'Seek',
		argc: 4,
		fn: (c, _self, s) => {
			// only the low part of the LARGE_INTEGER moves the 32-bit position
			const move = c.argI(1);
			const origin = c.arg(3);
			const out = c.arg(4);
			let next: number;
			if (origin === 0) next = move;
			else if (origin === 1) next = (s.pos + move) | 0;
			else if (origin === 2) next = (s.size + move) | 0;
			else return c.ret(STG_E_INVALIDPARAMETER);
			if (next < 0) return c.ret(STG_E_INVALIDFUNCTION);
			s.pos = next;
			if (out !== 0) c.mem.writeU64(out, BigInt(next));
			c.ret(S_OK);
		},
	},
	{
		name: 'SetSize',
		argc: 2,
		fn: (c, _self, s) => {
			const n = c.arg(1);
			if (n > s.size) {
				growTo(s, n);
				s.buf.fill(0, s.size, n);
			}
			s.size = n;
			c.ret(S_OK);
		},
	},
	{
		name: 'CopyTo',
		argc: 5,
		fn: async (c, _self, s) => {
			const [dst, cbLo, cbHi, pRead, pWritten] = [c.arg(1), c.arg(2), c.arg(3), c.arg(4), c.arg(5)];
			let n = Math.max(0, s.size - s.pos);
			if (cbHi === 0 && cbLo < n) n = cbLo;
			let written = 0;
			let hr = S_OK;
			if (n > 0) {
				const tmp = c.scratch(n);
				const pw = c.scratch(4);
				c.mem.writeBytes(tmp, s.buf.subarray(s.pos, s.pos + n));
				hr = await callComMethod(c, dst, 4, [tmp, n, pw]);
				written = c.mem.readU32(pw);
				free(c, tmp, pw);
				s.pos += n;
			}
			if (pRead !== 0) c.mem.writeU64(pRead, BigInt(n));
			if (pWritten !== 0) c.mem.writeU64(pWritten, BigInt(written));
			c.ret(hr);
		},
	},
	{ name: 'Commit', argc: 1, fn: (c) => c.ret(E_NOTIMPL) },
	{ name: 'Revert', argc: 0, fn: (c) => c.ret(E_NOTIMPL) },
	{ name: 'LockRegion', argc: 5, fn: (c) => c.ret(E_NOTIMPL) },
	{ name: 'UnlockRegion', argc: 5, fn: (c) => c.ret(E_NOTIMPL) },
	{
		name: 'Stat',
		argc: 2,
		fn: (c, _self, s) => {
			const p = c.arg(1);
			if (p === 0) return c.ret(STG_E_INVALIDPOINTER);
			// no name, no times, no locks: only the type, size and open mode
			c.mem.zero(p, 72);
			c.mem.writeU32(p + 4, 2); // STGTY_STREAM
			c.mem.writeU32(p + 8, s.size);
			c.mem.writeU32(p + 40, s.mode);
			c.ret(S_OK);
		},
	},
	{
		name: 'Clone',
		argc: 1,
		fn: (c) => {
			if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), 0);
			c.ret(E_NOTIMPL);
		},
	},
]);
memStream.onFinalRelease = async (c, _self, s) => {
	if (s.hkey === 0) return;
	await writeToReg(c, s);
	await c.callHle(ADV, 'RegCloseKey', [s.hkey]);
	s.hkey = 0;
};

async function openRegStream(c: CoverageCall, hkey: number, sub: string | null, value: string | null, mode: number): Promise<number> {
	if (hkey === 0) return 0;
	const s: MemStream = { buf: new Uint8Array(0), size: 0, pos: 0, mode, hkey: 0, value: value ?? '' };
	const ph = c.scratch(4);
	const rw = mode & STGM_RWMASK;
	if (sub !== null && sub !== '') {
		const p = tmpW(c, sub);
		const err =
			rw !== STGM_READ
				? await c.callHle(ADV, 'RegCreateKeyExW', [hkey, p, 0, 0, 0, MAXIMUM_ALLOWED, 0, ph, 0])
				: await c.callHle(ADV, 'RegOpenKeyExW', [hkey, p, 0, MAXIMUM_ALLOWED, ph]);
		free(c, p);
		if (err === ERROR_SUCCESS) s.hkey = c.mem.readU32(ph);
	} else if ((await c.callHle(ADV, 'RegOpenKeyExW', [hkey, 0, 0, MAXIMUM_ALLOWED, ph])) === ERROR_SUCCESS) {
		s.hkey = c.mem.readU32(ph);
	}
	free(c, ph);
	if (s.hkey === 0) return 0;
	if (rw !== STGM_WRITE) {
		const name = value !== null ? tmpW(c, value) : 0;
		const pcb = c.scratch(8);
		if ((await c.callHle(ADV, 'RegQueryValueExW', [s.hkey, name, 0, pcb + 4, 0, pcb])) === ERROR_SUCCESS) {
			const cb = c.mem.readU32(pcb);
			if (cb > 0) {
				const data = c.scratch(cb);
				await c.callHle(ADV, 'RegQueryValueExW', [s.hkey, name, 0, pcb + 4, data, pcb]);
				s.buf = c.mem.readBytes(data, cb).slice();
				s.size = Math.min(cb, c.mem.readU32(pcb));
				free(c, data);
			}
		}
		free(c, name, pcb);
	}
	// a read-only stream never writes back, so its key is closed right away
	if (rw === STGM_READ) {
		await c.callHle(ADV, 'RegCloseKey', [s.hkey]);
		s.hkey = 0;
	}
	return memStream.create(c, s);
}

// the shared empty stream: every method fails, AddRef and Release are constant
const NULL_STREAM_METHODS: Array<[string, number, (c: CoverageCall) => void]> = [
	['QueryInterface', 3, (c) => {
		const ppv = c.arg(2);
		const iid = c.arg(1) !== 0 ? readGuid(c.mem, c.arg(1)) : '';
		const ok = iid === IID_IStream || iid === IID_IUNKNOWN;
		if (ppv !== 0) c.mem.writeU32(ppv, ok ? c.arg(0) : 0);
		c.ret(ok ? S_OK : E_NOINTERFACE);
	}],
	['AddRef', 1, (c) => c.ret(2)],
	['Release', 1, (c) => c.ret(1)],
	['Read', 4, (c) => {
		if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), 0);
		c.ret(E_NOTIMPL);
	}],
	['Write', 4, (c) => {
		if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), 0);
		c.ret(E_NOTIMPL);
	}],
	['Seek', 5, (c) => {
		if (c.arg(4) !== 0) c.mem.writeU64(c.arg(4), 0n);
		c.ret(E_NOTIMPL);
	}],
	['SetSize', 3, (c) => c.ret(E_NOTIMPL)],
	['CopyTo', 6, (c) => {
		if (c.arg(4) !== 0) c.mem.writeU64(c.arg(4), 0n);
		if (c.arg(5) !== 0) c.mem.writeU64(c.arg(5), 0n);
		c.ret(E_NOTIMPL);
	}],
	['Commit', 2, (c) => c.ret(E_NOTIMPL)],
	['Revert', 1, (c) => c.ret(E_NOTIMPL)],
	['LockRegion', 6, (c) => c.ret(E_NOTIMPL)],
	['UnlockRegion', 6, (c) => c.ret(E_NOTIMPL)],
	['Stat', 3, (c) => c.ret(E_NOTIMPL)],
	['Clone', 2, (c) => {
		if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), 0);
		c.ret(E_NOTIMPL);
	}],
];
for (const [m, argc, h] of NULL_STREAM_METHODS) def(COM, `ShlwapiNullStream::${m}`, argc, h);
const nullStreams = new WeakMap<object, number>();
function constNullStream(c: CoverageCall): number {
	let obj = nullStreams.get(c.mem) ?? 0;
	if (obj === 0) {
		const vt = c.mem.heapAlloc(NULL_STREAM_METHODS.length * 4, true);
		NULL_STREAM_METHODS.forEach(([m], i) =>
			c.mem.writeU32(vt + i * 4, c.host.imports.register(COM, `ShlwapiNullStream::${m}`).thunkAddr)
		);
		obj = c.mem.heapAlloc(8, true);
		c.mem.writeU32(obj, vt);
		nullStreams.set(c.mem, obj);
	}
	return obj;
}

// the A forms convert through MAX_PATH buffers and fail when a name does not fit
const regStreamNames = (c: CoverageCall, wide: boolean): { sub: string | null; value: string | null } | null => {
	const read = (p: number): string | null | undefined => {
		if (p === 0) return null;
		const s = c.str(p, wide, 0x8000);
		return !wide && s.length >= MAX_PATH ? undefined : s;
	};
	const sub = read(c.arg(1));
	const value = read(c.arg(2));
	if (sub === undefined || value === undefined) return null;
	return { sub, value };
};

def(SH, ['SHOpenRegStream2A', 'SHOpenRegStream2W'], 4, async (c) => {
	const n = regStreamNames(c, c.wide);
	c.ret(n === null ? 0 : await openRegStream(c, c.arg(0), n.sub, n.value, c.arg(3)));
});

def(SH, ['SHOpenRegStreamA', 'SHOpenRegStreamW'], 4, async (c) => {
	const n = regStreamNames(c, c.wide);
	const s = n === null ? 0 : await openRegStream(c, c.arg(0), n.sub, n.value, c.arg(3));
	c.ret(s !== 0 ? s : constNullStream(c));
});

// ---------------------------------------------------------------------------
// SHCreateStreamWrapper(IStream *aStreams[], UINT cStreams, DWORD grfMode,
// IStream **ppstm): a read-only stream that reads its (at most five) streams one
// after another. The IE 5 shlwapi of Windows 98, ME and 2000 has it; from XP on
// the export only clears *ppstm and fails, the wrapper having moved to shdocvw.

interface WrapState {
	streams: number[];
	cur: number;
}

const wrapClass: ComClass<WrapState> = new ComClass<WrapState>('ShlwapiStreamWrap', [IID_IStream], [
	{
		name: 'Read',
		argc: 3,
		fn: async (c, _self, s) => {
			let [pv, left] = [c.arg(1), c.arg(2)];
			const pcb = c.arg(3);
			let total = 0;
			let hr = S_OK;
			const pn = c.scratch(4);
			while (left > 0 && s.cur < s.streams.length) {
				c.mem.writeU32(pn, 0);
				hr = await callComMethod(c, s.streams[s.cur], 3, [pv, left, pn]);
				if ((hr | 0) < 0) break;
				const n = c.mem.readU32(pn);
				left -= n;
				total += n;
				pv = (pv + n) >>> 0;
				if (left > 0) {
					s.cur++;
					hr = S_OK;
				}
			}
			free(c, pn);
			if (pcb !== 0) c.mem.writeU32(pcb, total);
			c.ret((hr | 0) >= 0 && left > 0 ? S_FALSE : hr);
		},
	},
	{
		name: 'Write',
		argc: 3,
		fn: (c) => {
			if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), 0);
			c.ret(E_NOTIMPL);
		},
	},
	{ name: 'Seek', argc: 4, fn: (c) => c.ret(E_NOTIMPL) },
	{ name: 'SetSize', argc: 2, fn: (c) => c.ret(E_NOTIMPL) },
	{
		name: 'CopyTo',
		argc: 5,
		fn: async (c, self, _s) => {
			const [dst, pRead, pWritten] = [c.arg(1), c.arg(4), c.arg(5)];
			let left = c.arg(2);
			if (pRead !== 0) c.mem.writeU64(pRead, 0n);
			if (pWritten !== 0) c.mem.writeU64(pWritten, 0n);
			const buf = c.scratch(512);
			const pn = c.scratch(4);
			let hr = S_OK;
			let read = 0;
			let written = 0;
			while (left > 0) {
				hr = await callComMethod(c, self, 3, [buf, Math.min(left, 512), pn]);
				const n = c.mem.readU32(pn);
				if ((hr | 0) < 0 || n === 0) break;
				read += n;
				left -= n;
				hr = await callComMethod(c, dst, 4, [buf, n, pn]);
				const w = c.mem.readU32(pn);
				written += w;
				if ((hr | 0) < 0 || w === 0) break;
			}
			if (pRead !== 0) c.mem.writeU32(pRead, read);
			if (pWritten !== 0) c.mem.writeU32(pWritten, written);
			free(c, buf, pn);
			c.ret(hr);
		},
	},
	{ name: 'Commit', argc: 1, fn: (c) => c.ret(S_OK) },
	{ name: 'Revert', argc: 0, fn: (c) => c.ret(E_NOTIMPL) },
	{ name: 'LockRegion', argc: 5, fn: (c) => c.ret(E_NOTIMPL) },
	{ name: 'UnlockRegion', argc: 5, fn: (c) => c.ret(E_NOTIMPL) },
	{ name: 'Stat', argc: 2, fn: (c) => c.ret(E_NOTIMPL) },
	{ name: 'Clone', argc: 1, fn: (c) => c.ret(E_NOTIMPL) },
]);
wrapClass.onFinalRelease = async (c, _self, s) => {
	for (const st of s.streams) await release(c, st);
	s.streams = [];
};

const IE5_SHLWAPI = /^win(98|me|2k)$/;
const MAX_WRAPPED_STREAMS = 5;

def(SH, 'SHCreateStreamWrapper', 4, async (c) => {
	const [arr, count, mode, ppstm] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (ppstm !== 0) c.mem.writeU32(ppstm, 0);
	if (ppstm === 0) return c.ret(E_POINTER);
	if (!IE5_SHLWAPI.test(c.host.compatProfile)) return c.ret(E_FAIL);
	if (mode !== 0) return c.ret(E_INVALIDARG); // STGM_READ only
	if (count > MAX_WRAPPED_STREAMS) return c.ret(E_FAIL);
	const streams: number[] = [];
	for (let i = 0; i < count; i++) {
		const st = c.mem.readU32(arr + i * 4);
		await addRef(c, st);
		streams.push(st);
	}
	c.mem.writeU32(ppstm, wrapClass.create(c, { streams, cur: 0 }));
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// shell32 SHCreateShellFolderView(const SFV_CREATE*, IShellView**): the default
// view of a folder. CreateViewWindow puts a SHELLDLL_DefView window in the
// browser's window with a SysListView32 child holding the folder's items (the
// child PIDLs ride in each item's lParam), and the folder's IShellFolderViewCB
// hears SFVM_WINDOWCREATED and SFVM_SIZE as from the shell's own view.

const IID_IShellView = '{000214E3-0000-0000-C000-000000000046}';
const IID_IOleWindow = '{00000114-0000-0000-C000-000000000046}';

const SFVM_WINDOWCREATED = 15;
const SFVM_DEFVIEWMODE = 27;
const SFVM_SIZE = 57;
const SHCONTF_FOLDERS = 0x20;
const SHCONTF_NONFOLDERS = 0x40;
const SHCONTF_INCLUDEHIDDEN = 0x80;
const SHGDN_INFOLDER = 1;
const FWF_AUTOARRANGE = 0x1;
const FWF_SINGLESEL = 0x40;
const FWF_SHOWSELALWAYS = 0x2000;
const FWF_NOCLIENTEDGE = 0x200;
const FVM_ICON = 1;
const FVM_SMALLICON = 2;
const FVM_LIST = 3;
const FVM_DETAILS = 4;
const WS_CHILD = 0x4000_0000;
const WS_VISIBLE = 0x1000_0000;
const WS_CLIPSIBLINGS = 0x0400_0000;
const WS_CLIPCHILDREN = 0x0200_0000;
const WS_TABSTOP = 0x0001_0000;
const WS_EX_CLIENTEDGE = 0x200;
const WM_SIZE = 0x0005;
const WM_SETFOCUS = 0x0007;
const LVS_REPORT = 0x1;
const LVS_SMALLICON = 0x2;
const LVS_LIST = 0x3;
const LVS_SINGLESEL = 0x4;
const LVS_SHOWSELALWAYS = 0x8;
const LVS_SHAREIMAGELISTS = 0x40;
const LVS_AUTOARRANGE = 0x100;
const LVS_EDITLABELS = 0x200;
const LVM_DELETEALLITEMS = 0x1009;
const LVM_GETITEMCOUNT = 0x1004;
const LVM_GETNEXTITEM = 0x100c;
const LVM_ENSUREVISIBLE = 0x1013;
const LVM_SETITEMSTATE = 0x102b;
const LVM_GETITEMW = 0x104b;
const LVM_INSERTITEMW = 0x104d;
const LVM_INSERTCOLUMNW = 0x1061;
const LVIF_TEXT = 0x1;
const LVIF_STATE = 0x8;
const LVIF_PARAM = 0x4;
const LVIS_FOCUSED = 0x1;
const LVIS_SELECTED = 0x2;
const LVNI_SELECTED = 0x2;
const LISTVIEW_ID = 1;

interface ViewState {
	folder: number;
	outer: number;
	cb: number;
	browser: number;
	hwnd: number;
	list: number;
	viewMode: number;
	flags: number;
	pidls: number[];
}

const viewsByHwnd = new Map<number, ViewState>();

// IShellFolderViewCB::MessageSFVCB(uMsg, wParam, lParam)
const sfvcb = (c: CoverageCall, v: ViewState, msg: number, wParam: number, lParam: number): Promise<number> =>
	v.cb !== 0 ? callComMethod(c, v.cb, 3, [msg, wParam, lParam]) : Promise.resolve(E_NOTIMPL);

// STRRET from IShellFolder::GetDisplayNameOf as text; the WSTR form is freed
async function strretText(c: CoverageCall, sr: number, pidl: number): Promise<string> {
	const type = c.mem.readU32(sr);
	if (type === 0) {
		const p = c.mem.readU32(sr + 4);
		const s = c.mem.readWString(p, MAX_PATH * 4);
		await c.callHle(OLE, 'CoTaskMemFree', [p]);
		return s;
	}
	if (type === 1) return c.mem.readCString((pidl + c.mem.readU32(sr + 4)) >>> 0, MAX_PATH);
	return c.mem.readCString(sr + 4, MAX_PATH);
}

async function freePidls(c: CoverageCall, v: ViewState): Promise<void> {
	for (const p of v.pidls) await c.callHle(OLE, 'CoTaskMemFree', [p]);
	v.pidls = [];
}

// enumerates the folder into the list view
async function fillView(c: CoverageCall, v: ViewState): Promise<void> {
	await c.callHle(U32, 'SendMessageW', [v.list, LVM_DELETEALLITEMS, 0, 0]);
	await freePidls(c, v);
	const pp = c.scratch(4);
	const flags = SHCONTF_FOLDERS | SHCONTF_NONFOLDERS | (v.flags & 0x1000_0000 ? SHCONTF_INCLUDEHIDDEN : 0);
	const hr = await callComMethod(c, v.folder, 4, [v.hwnd, flags, pp]); // EnumObjects
	const en = c.mem.readU32(pp);
	if ((hr | 0) < 0 || en === 0) return free(c, pp);
	const fetched = c.scratch(4);
	const sr = c.scratch(264);
	const item = c.scratch(40);
	for (;;) {
		if ((await callComMethod(c, en, 3, [1, pp, fetched])) !== S_OK || c.mem.readU32(fetched) === 0) break; // Next
		const pidl = c.mem.readU32(pp);
		let name = '';
		c.mem.zero(sr, 264);
		if ((await callComMethod(c, v.folder, 11, [pidl, SHGDN_INFOLDER, sr])) === S_OK) name = await strretText(c, sr, pidl);
		const text = tmpW(c, name);
		c.mem.zero(item, 40);
		c.mem.writeU32(item, LVIF_TEXT | LVIF_PARAM);
		c.mem.writeU32(item + 4, v.pidls.length);
		c.mem.writeU32(item + 20, text);
		c.mem.writeU32(item + 32, pidl);
		await c.callHle(U32, 'SendMessageW', [v.list, LVM_INSERTITEMW, 0, item]);
		free(c, text);
		v.pidls.push(pidl);
	}
	await release(c, en);
	free(c, pp, fetched, sr, item);
}

// the list view items with the given LVNI flags (0: all), as child PIDLs
async function viewPidls(c: CoverageCall, v: ViewState, lvni: number): Promise<number[]> {
	if (v.list === 0) return [];
	const out: number[] = [];
	const item = c.scratch(40);
	let i = -1;
	for (;;) {
		i = (await c.callHle(U32, 'SendMessageW', [v.list, LVM_GETNEXTITEM, i >>> 0, lvni])) | 0;
		if (i < 0) break;
		c.mem.zero(item, 40);
		c.mem.writeU32(item, LVIF_PARAM);
		c.mem.writeU32(item + 4, i);
		if ((await c.callHle(U32, 'SendMessageW', [v.list, LVM_GETITEMW, 0, item])) !== 0) out.push(c.mem.readU32(item + 32));
	}
	free(c, item);
	return out;
}

def(COM, 'ShellDefView::WndProc', 4, async (c) => {
	const [hwnd, msg, wParam, lParam] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const v = viewsByHwnd.get(hwnd);
	if (v !== undefined && v.list !== 0) {
		if (msg === WM_SIZE) {
			await c.callHle(U32, 'MoveWindow', [v.list, 0, 0, lParam & 0xffff, lParam >>> 16, 1]);
			await sfvcb(c, v, SFVM_SIZE, 0, 0);
			return c.ret(0);
		}
		if (msg === WM_SETFOCUS) {
			await c.callHle(U32, 'SetFocus', [v.list]);
			return c.ret(0);
		}
	}
	c.ret(await c.callHle(U32, 'DefWindowProcW', [hwnd, msg, wParam, lParam]));
});

const defViewClassFor = new WeakMap<object, boolean>();
async function registerDefViewClass(c: CoverageCall): Promise<void> {
	if (defViewClassFor.get(c.mem)) return;
	const wc = c.scratch(40);
	const name = tmpW(c, 'SHELLDLL_DefView');
	c.mem.writeU32(wc, 0x8); // CS_DBLCLKS
	c.mem.writeU32(wc + 4, c.host.imports.register(COM, 'ShellDefView::WndProc').thunkAddr);
	c.mem.writeU32(wc + 24, await c.callHle(U32, 'LoadCursorW', [0, 32512])); // IDC_ARROW
	c.mem.writeU32(wc + 28, 6); // COLOR_WINDOW + 1
	c.mem.writeU32(wc + 36, name);
	await c.callHle(U32, 'RegisterClassW', [wc]);
	defViewClassFor.set(c.mem, true);
	free(c, wc);
}

const listStyle = (mode: number, flags: number): number => {
	let s = WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_TABSTOP | LVS_SHAREIMAGELISTS | LVS_EDITLABELS;
	if (mode === FVM_SMALLICON) s |= LVS_SMALLICON;
	else if (mode === FVM_LIST) s |= LVS_LIST;
	else if (mode === FVM_DETAILS) s |= LVS_REPORT;
	if (flags & FWF_AUTOARRANGE) s |= LVS_AUTOARRANGE;
	if (flags & FWF_SINGLESEL) s |= LVS_SINGLESEL;
	if (flags & FWF_SHOWSELALWAYS) s |= LVS_SHOWSELALWAYS;
	return s >>> 0;
};

const shellView: ComClass<ViewState> = new ComClass<ViewState>('ShellDefView', [IID_IOleWindow, IID_IShellView], [
	{
		name: 'GetWindow',
		argc: 1,
		fn: (c, _self, v) => {
			if (c.arg(1) === 0) return c.ret(E_INVALIDARG);
			c.mem.writeU32(c.arg(1), v.hwnd);
			c.ret(S_OK);
		},
	},
	{ name: 'ContextSensitiveHelp', argc: 1, fn: (c) => c.ret(E_NOTIMPL) },
	{ name: 'TranslateAccelerator', argc: 1, fn: (c) => c.ret(S_FALSE) },
	{ name: 'EnableModeless', argc: 1, fn: (c) => c.ret(E_NOTIMPL) },
	{
		name: 'UIActivate',
		argc: 1,
		fn: async (c, _self, v) => {
			// SVUIA_ACTIVATE_FOCUS puts the keyboard focus in the item list
			if (c.arg(1) === 2 && v.list !== 0) await c.callHle(U32, 'SetFocus', [v.list]);
			c.ret(S_OK);
		},
	},
	{
		name: 'Refresh',
		argc: 0,
		fn: async (c, _self, v) => {
			if (v.list !== 0) await fillView(c, v);
			c.ret(S_OK);
		},
	},
	{
		name: 'CreateViewWindow',
		argc: 5,
		fn: async (c, _self, v) => {
			const [pfs, psb, prc, phwnd] = [c.arg(2), c.arg(3), c.arg(4), c.arg(5)];
			if (phwnd === 0) return c.ret(E_INVALIDARG);
			c.mem.writeU32(phwnd, 0);
			if (psb === 0 || prc === 0) return c.ret(E_INVALIDARG);
			if (v.hwnd !== 0) return c.ret(E_FAIL);
			const ph = c.scratch(4);
			const hr = await callComMethod(c, psb, 3, [ph]); // IOleWindow::GetWindow
			const parent = c.mem.readU32(ph);
			free(c, ph);
			if ((hr | 0) < 0) return c.ret(hr);
			v.viewMode = pfs !== 0 ? c.mem.readU32(pfs) : FVM_ICON;
			v.flags = pfs !== 0 ? c.mem.readU32(pfs + 4) : 0;
			const pm = c.scratch(4);
			c.mem.writeU32(pm, v.viewMode);
			if ((await sfvcb(c, v, SFVM_DEFVIEWMODE, 0, pm)) === S_OK && pfs === 0) v.viewMode = c.mem.readU32(pm);
			free(c, pm);
			v.browser = psb;
			await addRef(c, psb);
			await registerDefViewClass(c);
			const [l, t, r, b] = [0, 4, 8, 12].map((o) => c.mem.readI32(prc + o));
			const cls = tmpW(c, 'SHELLDLL_DefView');
			const empty = tmpW(c, '');
			const exStyle = v.flags & FWF_NOCLIENTEDGE ? 0 : WS_EX_CLIENTEDGE;
			v.hwnd = await c.callHle(U32, 'CreateWindowExW', [
				exStyle, cls, empty, WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS | WS_TABSTOP,
				l, t, r - l, b - t, parent, 0, 0, 0,
			]);
			if (v.hwnd === 0) {
				free(c, cls, empty);
				return c.ret(E_OUTOFMEMORY);
			}
			viewsByHwnd.set(v.hwnd, v);
			const lvCls = tmpW(c, 'SysListView32');
			v.list = await c.callHle(U32, 'CreateWindowExW', [
				0, lvCls, empty, listStyle(v.viewMode, v.flags), 0, 0, r - l, b - t, v.hwnd, LISTVIEW_ID, 0, 0,
			]);
			free(c, cls, lvCls);
			if (v.list !== 0 && v.viewMode === FVM_DETAILS) {
				// LVCOLUMNW { mask LVCF_FMT|LVCF_WIDTH|LVCF_TEXT, fmt, cx, pszText }
				const col = c.scratch(32);
				const nameText = tmpW(c, 'Name');
				c.mem.writeU32(col, 0x7);
				c.mem.writeU32(col + 8, 180);
				c.mem.writeU32(col + 12, nameText);
				await c.callHle(U32, 'SendMessageW', [v.list, LVM_INSERTCOLUMNW, 0, col]);
				free(c, col, nameText);
			}
			free(c, empty);
			if (v.list !== 0) await fillView(c, v);
			await sfvcb(c, v, SFVM_WINDOWCREATED, v.hwnd, 0);
			c.mem.writeU32(phwnd, v.hwnd);
			c.ret(S_OK);
		},
	},
	{
		name: 'DestroyViewWindow',
		argc: 0,
		fn: async (c, _self, v) => {
			if (v.hwnd !== 0) {
				viewsByHwnd.delete(v.hwnd);
				await c.callHle(U32, 'DestroyWindow', [v.hwnd]);
			}
			v.hwnd = 0;
			v.list = 0;
			await freePidls(c, v);
			if (v.browser !== 0) await release(c, v.browser);
			v.browser = 0;
			c.ret(S_OK);
		},
	},
	{
		name: 'GetCurrentInfo',
		argc: 1,
		fn: (c, _self, v) => {
			const p = c.arg(1);
			if (p === 0) return c.ret(E_INVALIDARG);
			c.mem.writeU32(p, v.viewMode);
			c.mem.writeU32(p + 4, v.flags);
			c.ret(S_OK);
		},
	},
	{ name: 'AddPropertySheetPages', argc: 3, fn: (c) => c.ret(S_OK) },
	{ name: 'SaveViewState', argc: 0, fn: (c) => c.ret(S_OK) },
	{
		name: 'SelectItem',
		argc: 2,
		fn: async (c, _self, v) => {
			const [pidl, flags] = [c.arg(1), c.arg(2)];
			if (v.list === 0) return c.ret(E_FAIL);
			const item = c.scratch(40);
			const setState = async (i: number, state: number, mask: number): Promise<void> => {
				c.mem.zero(item, 40);
				c.mem.writeU32(item + 12, state);
				c.mem.writeU32(item + 16, mask);
				await c.callHle(U32, 'SendMessageW', [v.list, LVM_SETITEMSTATE, i >>> 0, item]);
			};
			if (flags & 0x4) await setState(-1, 0, LVIS_SELECTED); // SVSI_DESELECTOTHERS
			let idx = -1;
			if (pidl !== 0) {
				for (let i = 0; i < v.pidls.length; i++) {
					const r = await callComMethod(c, v.folder, 7, [0, pidl, v.pidls[i]]); // CompareIDs
					if ((r | 0) >= 0 && (r & 0xffff) === 0) {
						idx = i;
						break;
					}
				}
			}
			if (idx < 0) {
				free(c, item);
				return c.ret(pidl === 0 && (flags & 0x4) !== 0 ? S_OK : E_FAIL);
			}
			let state = flags & 0x1 ? LVIS_SELECTED : 0; // SVSI_SELECT
			let mask = LVIS_SELECTED;
			if (flags & 0x10) {
				state |= LVIS_FOCUSED; // SVSI_FOCUSED
				mask |= LVIS_FOCUSED;
			}
			await setState(idx, state, mask);
			if (flags & 0x8) await c.callHle(U32, 'SendMessageW', [v.list, LVM_ENSUREVISIBLE, idx, 0]);
			free(c, item);
			c.ret(S_OK);
		},
	},
	{
		name: 'GetItemObject',
		argc: 3,
		fn: async (c, self, v) => {
			const [uItem, riid, ppv] = [c.arg(1), c.arg(2), c.arg(3)];
			if (ppv === 0) return c.ret(E_POINTER);
			c.mem.writeU32(ppv, 0);
			const which = uItem & 0xf;
			if (which === 0) {
				// SVGIO_BACKGROUND: the view itself, else the folder's background object
				const hr = await callComMethod(c, self, 0, [riid, ppv]);
				if (hr === S_OK) return c.ret(hr);
				return c.ret(await callComMethod(c, v.folder, 8, [v.hwnd, riid, ppv])); // CreateViewObject
			}
			if (which !== 1 && which !== 2) return c.ret(E_INVALIDARG);
			const pidls = await viewPidls(c, v, which === 1 ? LVNI_SELECTED : 0);
			if (pidls.length === 0) return c.ret(E_FAIL);
			const apidl = c.scratch(pidls.length * 4);
			pidls.forEach((p, i) => c.mem.writeU32(apidl + i * 4, p));
			const hr = await callComMethod(c, v.folder, 10, [v.hwnd, pidls.length, apidl, riid, 0, ppv]); // GetUIObjectOf
			free(c, apidl);
			c.ret(hr);
		},
	},
]);
shellView.onFinalRelease = async (c, _self, v) => {
	if (v.hwnd !== 0) {
		viewsByHwnd.delete(v.hwnd);
		await c.callHle(U32, 'DestroyWindow', [v.hwnd]);
	}
	await freePidls(c, v);
	for (const o of [v.browser, v.cb, v.outer, v.folder]) if (o !== 0) await release(c, o);
};

def(SH32, 'SHCreateShellFolderView', 2, async (c) => {
	const [pcsfv, ppsv] = [c.arg(0), c.arg(1)];
	if (ppsv === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(ppsv, 0);
	if (pcsfv === 0 || c.mem.readU32(pcsfv) !== 16) return c.ret(E_INVALIDARG);
	const [folder, outer, cb] = [c.mem.readU32(pcsfv + 4), c.mem.readU32(pcsfv + 8), c.mem.readU32(pcsfv + 12)];
	if (folder === 0) return c.ret(E_INVALIDARG);
	for (const o of [folder, outer, cb]) if (o !== 0) await addRef(c, o);
	const v: ViewState = { folder, outer, cb, browser: 0, hwnd: 0, list: 0, viewMode: FVM_ICON, flags: 0, pidls: [] };
	c.mem.writeU32(ppsv, shellView.create(c, v));
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// shell32 SHCreateQueryCancelAutoPlayMoniker(IMoniker**): the class moniker of
// CLSID_QueryCancelAutoPlay, the name an application registers in the running
// object table to veto AutoPlay. The moniker is a full class moniker: it binds
// through CoGetClassObject, persists as its CLSID, and shows "clsid:...:".

const CLSID_QueryCancelAutoPlay = '{331F1768-05A9-4DDD-B86E-DAE34DDC998A}';
const CLSID_ClassMoniker = '{0000031A-0000-0000-C000-000000000046}';
const IID_IPersist = '{0000010C-0000-0000-C000-000000000046}';
const IID_IPersistStream = '{00000109-0000-0000-C000-000000000046}';
const IID_IMoniker = '{0000000F-0000-0000-C000-000000000046}';
const MKSYS_CLASSMONIKER = 7;
const MK_S_REDUCED_TO_SELF = 0x0004_01e2;
const MK_E_NOTBINDABLE = 0x8004_01e8;
const MK_E_NEEDGENERIC = 0x8004_01e2;
const MK_E_SYNTAX = 0x8004_01e4;
const MK_S_US = 0x0004_01e6;
const MK_E_NOPREFIX = 0x8004_01ee;
const MK_E_UNAVAILABLE = 0x8004_01e3;
const CLSCTX_ALL = 0x17;

interface ClassMoniker {
	clsid: string;
}

const monikerDisplay = (m: ClassMoniker): string => `clsid:${m.clsid.slice(1, -1)}:`;

const classMoniker: ComClass<ClassMoniker> = new ComClass<ClassMoniker>(
	'ShellClassMoniker',
	[IID_IPersist, IID_IPersistStream, IID_IMoniker],
	[
		{
			name: 'GetClassID',
			argc: 1,
			fn: (c) => {
				if (c.arg(1) === 0) return c.ret(E_POINTER);
				writeGuid(c.mem, c.arg(1), CLSID_ClassMoniker);
				c.ret(S_OK);
			},
		},
		{ name: 'IsDirty', argc: 0, fn: (c) => c.ret(S_FALSE) },
		{
			name: 'Load',
			argc: 1,
			fn: async (c, _self, m) => {
				// CLSID, then the length of the extra data (none here) that follows it
				const buf = c.scratch(20);
				const pn = c.scratch(4);
				const hr = await callComMethod(c, c.arg(1), 3, [buf, 20, pn]);
				if (hr === S_OK && c.mem.readU32(pn) === 20) m.clsid = readGuid(c.mem, buf);
				free(c, buf, pn);
				c.ret(hr === S_OK && c.mem.readU32(pn) !== 20 ? E_FAIL : hr);
			},
		},
		{
			name: 'Save',
			argc: 2,
			fn: async (c, _self, m) => {
				const buf = c.scratch(20);
				writeGuid(c.mem, buf, m.clsid);
				c.mem.writeU32(buf + 16, 0);
				const hr = await callComMethod(c, c.arg(1), 4, [buf, 20, 0]);
				free(c, buf);
				c.ret(hr);
			},
		},
		{
			name: 'GetSizeMax',
			argc: 1,
			fn: (c) => {
				if (c.arg(1) === 0) return c.ret(E_POINTER);
				c.mem.writeU64(c.arg(1), 20n);
				c.ret(S_OK);
			},
		},
		{
			name: 'BindToObject',
			argc: 4,
			fn: async (c, _self, m) => {
				const [pmkLeft, riid, ppv] = [c.arg(2), c.arg(3), c.arg(4)];
				if (ppv === 0) return c.ret(E_POINTER);
				c.mem.writeU32(ppv, 0);
				if (pmkLeft !== 0) return c.ret(MK_E_NOTBINDABLE);
				const clsid = guidArg(c, m.clsid);
				const hr = await c.callHle(OLE, 'CoGetClassObject', [clsid, CLSCTX_ALL, 0, riid, ppv]);
				free(c, clsid);
				c.ret(hr);
			},
		},
		{
			name: 'BindToStorage',
			argc: 4,
			fn: async (c, self) => c.ret(await callComMethod(c, self, 8, [c.arg(1), c.arg(2), c.arg(3), c.arg(4)])),
		},
		{
			name: 'Reduce',
			argc: 4,
			fn: async (c, self) => {
				const pp = c.arg(3);
				if (pp === 0) return c.ret(E_POINTER);
				await addRef(c, self);
				c.mem.writeU32(pp, self);
				c.ret(MK_S_REDUCED_TO_SELF);
			},
		},
		{
			name: 'ComposeWith',
			argc: 3,
			fn: async (c, self) => {
				const [pmkRight, fOnlyIfNotGeneric, pp] = [c.arg(1), c.arg(2), c.arg(3)];
				if (pp === 0) return c.ret(E_POINTER);
				c.mem.writeU32(pp, 0);
				if (fOnlyIfNotGeneric !== 0) return c.ret(MK_E_NEEDGENERIC);
				c.ret(await c.callHle(OLE, 'CreateGenericComposite', [self, pmkRight, pp]));
			},
		},
		{
			name: 'Enum',
			argc: 2,
			fn: (c) => {
				if (c.arg(2) === 0) return c.ret(E_POINTER);
				c.mem.writeU32(c.arg(2), 0);
				c.ret(S_OK);
			},
		},
		{
			name: 'IsEqual',
			argc: 1,
			fn: (c, _self, m) => {
				const other = classMoniker.stateOf(c.arg(1));
				c.ret(other !== undefined && other.clsid === m.clsid ? S_OK : S_FALSE);
			},
		},
		{
			name: 'Hash',
			argc: 1,
			fn: (c, _self, m) => {
				if (c.arg(1) === 0) return c.ret(E_POINTER);
				c.mem.writeU32(c.arg(1), parseInt(m.clsid.slice(1, 9), 16) >>> 0);
				c.ret(S_OK);
			},
		},
		{ name: 'IsRunning', argc: 3, fn: (c) => c.ret(E_NOTIMPL) },
		{ name: 'GetTimeOfLastChange', argc: 3, fn: (c) => c.ret(MK_E_UNAVAILABLE) },
		{
			name: 'Inverse',
			argc: 1,
			fn: async (c) => {
				if (c.arg(1) === 0) return c.ret(E_POINTER);
				c.ret(await c.callHle(OLE, 'CreateAntiMoniker', [c.arg(1)]));
			},
		},
		{
			name: 'CommonPrefixWith',
			argc: 2,
			fn: async (c, self, m) => {
				const pp = c.arg(2);
				if (pp === 0) return c.ret(E_POINTER);
				c.mem.writeU32(pp, 0);
				const other = classMoniker.stateOf(c.arg(1));
				if (other !== undefined && other.clsid === m.clsid) {
					await addRef(c, self);
					c.mem.writeU32(pp, self);
					return c.ret(MK_S_US);
				}
				c.ret(MK_E_NOPREFIX);
			},
		},
		{
			name: 'RelativePathTo',
			argc: 2,
			fn: (c) => {
				if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), 0);
				c.ret(E_NOTIMPL);
			},
		},
		{
			name: 'GetDisplayName',
			argc: 3,
			fn: async (c, _self, m) => {
				const pp = c.arg(3);
				if (pp === 0) return c.ret(E_POINTER);
				const text = monikerDisplay(m);
				const p = await c.callHle(OLE, 'CoTaskMemAlloc', [(text.length + 1) * 2]);
				if (p === 0) return c.ret(E_OUTOFMEMORY);
				c.mem.writeWString(p, text, text.length + 1);
				c.mem.writeU32(pp, p);
				c.ret(S_OK);
			},
		},
		{
			name: 'ParseDisplayName',
			argc: 5,
			fn: (c) => {
				if (c.arg(5) !== 0) c.mem.writeU32(c.arg(5), 0);
				c.ret(MK_E_SYNTAX);
			},
		},
		{
			name: 'IsSystemMoniker',
			argc: 1,
			fn: (c) => {
				if (c.arg(1) === 0) return c.ret(E_POINTER);
				c.mem.writeU32(c.arg(1), MKSYS_CLASSMONIKER);
				c.ret(S_OK);
			},
		},
	]
);
export function createClassMoniker(c: CoverageCall, clsid: string): number {
	return classMoniker.create(c, { clsid: clsid.toUpperCase() });
}

def(SH32, 'SHCreateQueryCancelAutoPlayMoniker', 1, (c) => {
	const pp = c.arg(0);
	if (pp === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(pp, createClassMoniker(c, CLSID_QueryCancelAutoPlay));
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// uxtheme GetCurrentThemeName(pszName, cch, pszColor, cchColor, pszSize,
// cchSize): the visual style file, color and size scheme in HKCU ThemeManager
// when a style is loaded, else HRESULT_FROM_WIN32(ERROR_NOT_FOUND) as on the
// classic look. shell32's SHGetShellStyleHInstance asks it for the theme's
// ShellStyle.dll before falling back to the one in system32.

const THEME_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\ThemeManager';

def('uxtheme.dll', 'GetCurrentThemeName', 6, async (c) => {
	const [pName, cchName, pColor, cchColor, pSize, cchSize] = [0, 1, 2, 3, 4, 5].map((i) => c.arg(i));
	if (pName === 0) return c.ret(E_POINTER);
	const reg = c.host.kernel.registry;
	const active = reg.queryString(THEME_KEY, 'ThemeActive', '0');
	const dll = reg.queryString(THEME_KEY, 'DllName', '');
	if (active !== '1' || dll === '') return c.ret(0x8007_0490);
	const src = tmpW(c, dll);
	const out = c.scratch(MAX_PATH * 2);
	const n = await c.callHle(K32, 'ExpandEnvironmentStringsW', [src, out, MAX_PATH]);
	const path = n > 0 && n <= MAX_PATH ? c.mem.readWString(out, MAX_PATH) : dll;
	free(c, src, out);
	c.putStr(pName, path, cchName | 0, true);
	if (pColor !== 0) c.putStr(pColor, reg.queryString(THEME_KEY, 'ColorName', ''), cchColor | 0, true);
	if (pSize !== 0) c.putStr(pSize, reg.queryString(THEME_KEY, 'SizeName', ''), cchSize | 0, true);
	c.ret(S_OK);
});

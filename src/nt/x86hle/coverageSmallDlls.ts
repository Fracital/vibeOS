// lz32, version, userenv and shcore exports that no other handler takes.
//
// lz32 expands the "SZDD" files COMPRESS.EXE writes (setup disks: FILE.EX_): LZ77
// with a 4 KB window primed with spaces. LZInit reads the whole compressed file
// through its HFILE and keeps the expanded bytes behind an LZ handle (0x400 to
// 0x40f, the range lz32 uses); a file without the SZDD header passes through as
// the plain HFILE. VerInstallFile copies and expands with the same code.

import { CoverageCall, def, defBoth, defForward } from './apiCoverageCore';
import { HKEY_LOCAL_MACHINE, regClose, regDeleteKey, regOpen, regRead, regReadDword, fromUtf16 } from './coveragePowrprof';

const LZ = 'lz32.dll';
const K32 = 'kernel32.dll';

const LZERROR_BADINHANDLE = -1;
const LZERROR_BADOUTHANDLE = -2;
const LZERROR_WRITE = -4;
const LZERROR_GLOBALLOC = -5;
const LZERROR_BADVALUE = -7;
const LZERROR_UNKNOWNALG = -8;
const HFILE_ERROR = 0xffff_ffff;

const OF_READ = 0;
const OF_WRITE = 1;
const OF_READWRITE = 2;
const OF_CREATE = 0x1000;
const OFSTRUCT_SIZE = 136;

const SZDD_MAGIC = [0x53, 0x5a, 0x44, 0x44, 0x88, 0xf0, 0x27, 0x33];

// header: magic, compression mode 'A', the replaced last character of the name, expanded size
export function szddInfo(b: Uint8Array): { mode: number; lastChar: number; size: number } | null {
	if (b.length < 14 || SZDD_MAGIC.some((v, i) => b[i] !== v)) return null;
	return { mode: b[8], lastChar: b[9], size: (b[10] | (b[11] << 8) | (b[12] << 16) | (b[13] << 24)) >>> 0 };
}

// flag bytes, LSB first: 1 is a literal, 0 a (position, length) pair into the window
export function szddExpand(b: Uint8Array): Uint8Array {
	const info = szddInfo(b);
	if (!info) return b;
	const out = new Uint8Array(info.size);
	const win = new Uint8Array(4096).fill(0x20);
	let wp = 4096 - 16;
	let o = 0;
	let i = 14;
	while (i < b.length && o < out.length) {
		const flags = b[i++];
		for (let bit = 0; bit < 8 && i < b.length && o < out.length; bit++) {
			if (flags & (1 << bit)) {
				const v = b[i++];
				out[o++] = v;
				win[wp] = v;
				wp = (wp + 1) & 0xfff;
			} else {
				if (i + 1 >= b.length) break;
				const lo = b[i++];
				const hi = b[i++];
				let pos = lo | ((hi & 0xf0) << 4);
				const len = (hi & 0x0f) + 3;
				for (let k = 0; k < len && o < out.length; k++) {
					const v = win[pos];
					pos = (pos + 1) & 0xfff;
					out[o++] = v;
					win[wp] = v;
					wp = (wp + 1) & 0xfff;
				}
			}
		}
	}
	return out;
}

interface LzFile {
	hf: number;
	data: Uint8Array;
	pos: number;
}
const LZ_BASE = 0x400;
const MAX_LZFILES = 16;
const lzFiles = new Map<number, LzFile>();
const isLz = (h: number): boolean => h >= LZ_BASE && h < LZ_BASE + MAX_LZFILES;
const ret32 = (c: CoverageCall, v: number): void => c.ret(v >>> 0);

// the whole file behind an HFILE, from its start; the handle is left at its end
async function readAll(c: CoverageCall, hf: number): Promise<Uint8Array | null> {
	const rec = c.host.fileHandles.get(hf);
	if (!rec) return null;
	try {
		const b = await c.host.kernel.fs.readFileBytes(rec.posixPath);
		rec.position = b.length;
		return b;
	} catch {
		return null;
	}
}

async function lzInit(c: CoverageCall, hf: number): Promise<number> {
	const data = await readAll(c, hf);
	if (data === null) return LZERROR_BADINHANDLE;
	const info = szddInfo(data);
	if (!info) {
		c.host.fileHandles.get(hf)!.position = 0;
		return hf;
	}
	if (info.mode !== 0x41) return LZERROR_UNKNOWNALG;
	let slot = -1;
	for (let i = 0; i < MAX_LZFILES; i++) {
		if (!lzFiles.has(LZ_BASE + i)) {
			slot = LZ_BASE + i;
			break;
		}
	}
	if (slot < 0) return LZERROR_GLOBALLOC;
	lzFiles.set(slot, { hf, data: szddExpand(data), pos: 0 });
	return slot;
}

def(LZ, 'LZInit', 1, async (c) => ret32(c, await lzInit(c, c.arg(0))));
def(LZ, ['LZStart', 'LZDone'], 0, (c) => c.ret(1));

// "SETUP.EX_" -> "SETUP.EXE": the header keeps the character the trailing "_" stands for
const mangle = (name: string): string => {
	const dot = name.lastIndexOf('.');
	const slash = Math.max(name.lastIndexOf('\\'), name.lastIndexOf('/'));
	if (dot <= slash) return `${name}._`;
	const ext = name.slice(dot + 1);
	return ext.length < 3 ? `${name}_` : `${name.slice(0, -1)}_`;
};

async function openFileA(c: CoverageCall, name: string, ofs: number, style: number): Promise<number> {
	const p = c.allocStr(name, false);
	try {
		return await c.callHle(K32, 'OpenFile', [p, ofs, style]);
	} finally {
		c.mem.heapFree(p);
	}
}

// LZOpenFile(name, LPOFSTRUCT, style): OpenFile, then the compressed name when the
// plain one is missing, then LZInit for reading
def(LZ, ['LZOpenFileA', 'LZOpenFileW'], 3, async (c) => {
	const name = c.argStr(0);
	const style = c.arg(2) & 0xffff;
	const ofs = c.arg(1) !== 0 ? c.arg(1) : c.scratch(OFSTRUCT_SIZE);
	try {
		let hf = await openFileA(c, name, ofs, style);
		if (hf === HFILE_ERROR && (style & (OF_WRITE | OF_READWRITE | OF_CREATE)) === 0) hf = await openFileA(c, mangle(name), ofs, style);
		if (hf === HFILE_ERROR) return ret32(c, LZERROR_BADINHANDLE);
		if (style & (OF_WRITE | OF_READWRITE | OF_CREATE) || style & 0x4200) return ret32(c, hf);
		const lz = await lzInit(c, hf);
		if (lz < 0) await c.callHle(K32, '_lclose', [hf]);
		ret32(c, lz);
	} finally {
		if (c.arg(1) === 0) c.mem.heapFree(ofs);
	}
});

def(LZ, 'LZRead', 3, async (c) => {
	const [h, buf, cb] = [c.arg(0), c.arg(1), c.argI(2)];
	if (!isLz(h)) return ret32(c, await c.callHle(K32, '_lread', [h, buf, cb]));
	const f = lzFiles.get(h);
	if (!f) return ret32(c, LZERROR_BADINHANDLE);
	if (cb < 0) return ret32(c, LZERROR_BADVALUE);
	const n = Math.max(0, Math.min(cb, f.data.length - f.pos));
	if (n > 0) c.mem.writeBytes(buf, f.data.subarray(f.pos, f.pos + n));
	f.pos += n;
	ret32(c, n);
});

def(LZ, 'LZSeek', 3, async (c) => {
	const [h, off, origin] = [c.arg(0), c.argI(1), c.arg(2)];
	if (!isLz(h)) return ret32(c, await c.callHle(K32, '_llseek', [h, off, origin]));
	const f = lzFiles.get(h);
	if (!f) return ret32(c, LZERROR_BADINHANDLE);
	const base = origin === 0 ? 0 : origin === 1 ? f.pos : origin === 2 ? f.data.length : -1;
	if (base < 0 || base + off < 0 || base + off > f.data.length) return ret32(c, LZERROR_BADVALUE);
	f.pos = base + off;
	ret32(c, f.pos);
});

async function lzClose(c: CoverageCall, h: number): Promise<void> {
	const f = lzFiles.get(h);
	if (f) {
		lzFiles.delete(h);
		await c.callHle(K32, '_lclose', [f.hf]);
	} else if (!isLz(h)) await c.callHle(K32, '_lclose', [h]);
}
def(LZ, 'LZClose', 1, async (c) => {
	await lzClose(c, c.arg(0));
	c.ret(0);
});

// expanded bytes of an LZ handle or a plain HFILE (which is LZInit'd for the copy)
async function lzCopy(c: CoverageCall, src: number, dst: number): Promise<number> {
	let lz = src;
	let opened = false;
	if (!isLz(src)) {
		lz = await lzInit(c, src);
		if (lz < 0) return lz;
		opened = lz !== src;
	}
	let data: Uint8Array;
	const f = lzFiles.get(lz);
	if (f) data = f.data.subarray(f.pos);
	else {
		const all = await readAll(c, lz);
		if (all === null) return LZERROR_BADINHANDLE;
		data = all;
	}
	if (!c.host.fileHandles.has(dst)) return LZERROR_BADOUTHANDLE;
	const buf = c.scratch(data.length);
	try {
		c.mem.writeBytes(buf, data);
		const n = await c.callHle(K32, '_lwrite', [dst, buf, data.length]);
		if (n === HFILE_ERROR || n !== data.length) return LZERROR_WRITE;
	} finally {
		c.mem.heapFree(buf);
	}
	if (f) f.pos += data.length;
	// an LZ state opened for the copy is closed with it, and with it the source HFILE
	if (opened) await lzClose(c, lz);
	return data.length;
}
def(LZ, ['LZCopy', 'CopyLZFile'], 2, async (c) => ret32(c, await lzCopy(c, c.arg(0), c.arg(1))));

// GetExpandedName(lpszSource, lpszBuffer): the name a compressed file expands to
def(LZ, ['GetExpandedNameA', 'GetExpandedNameW'], 2, async (c) => {
	const name = c.argStr(0);
	const ofs = c.scratch(OFSTRUCT_SIZE);
	const hf = await openFileA(c, name, ofs, OF_READ);
	c.mem.heapFree(ofs);
	if (hf === HFILE_ERROR) return ret32(c, LZERROR_BADINHANDLE);
	const data = await readAll(c, hf);
	await c.callHle(K32, '_lclose', [hf]);
	const info = data ? szddInfo(data) : null;
	let out = name;
	if (info && info.lastChar !== 0 && name.endsWith('_')) {
		const base = name.slice(Math.max(name.lastIndexOf('\\'), name.lastIndexOf('/')) + 1);
		let ch = String.fromCharCode(info.lastChar);
		// a lowercase name gets a lowercase character back
		if (base === base.toLowerCase() && base !== base.toUpperCase()) ch = ch.toLowerCase();
		out = name.slice(0, -1) + ch;
	}
	c.putStr(c.arg(1), out, out.length + 1);
	c.ret(1);
});

// ---------------------------------------------------------------------------
// version.dll: VerFindFile and VerInstallFile

const VFFF_ISSHAREDFILE = 1;
const VFF_CURNEDEST = 1;
const VFF_FILEINUSE = 2;
const VFF_BUFFTOOSMALL = 4;
const VIFF_FORCEINSTALL = 1;
const VIFF_DONTDELETEOLD = 2;
const VIF_TEMPFILE = 0x1;
const VIF_MISMATCH = 0x2;
const VIF_SRCOLD = 0x4;
const VIF_DIFFLANG = 0x8;
const VIF_DIFFTYPE = 0x20;
const VIF_WRITEPROT = 0x40;
const VIF_FILEINUSE = 0x80;
const VIF_OUTOFSPACE = 0x100;
const VIF_CANNOTCREATE = 0x800;
const VIF_CANNOTDELETE = 0x1000;
const VIF_CANNOTRENAME = 0x2000;
const VIF_CANNOTDELETECUR = 0x4000;
const VIF_CANNOTREADSRC = 0x10000;
const VIF_BUFFTOOSMALL = 0x40000;

const joinPath = (dir: string, file: string): string => (dir === '' || dir.endsWith('\\') || dir.endsWith(':') ? dir + file : `${dir}\\${file}`);

const dirOf = async (c: CoverageCall, fn: 'GetWindowsDirectoryW' | 'GetSystemDirectoryW'): Promise<string> => {
	const p = c.scratch(520);
	try {
		const n = await c.callHle(K32, fn, [p, 260]);
		return n > 0 ? c.mem.readWString(p, 260) : '';
	} finally {
		c.mem.heapFree(p);
	}
};

async function fileAttributes(c: CoverageCall, path: string): Promise<number> {
	const p = c.allocStr(path, true);
	try {
		return await c.callHle(K32, 'GetFileAttributesW', [p]);
	} finally {
		c.mem.heapFree(p);
	}
}
const fileExists = async (c: CoverageCall, path: string): Promise<boolean> => (await fileAttributes(c, path)) !== 0xffff_ffff;

async function pathCall(c: CoverageCall, fn: string, ...paths: string[]): Promise<number> {
	const ps = paths.map((s) => c.allocStr(s, true));
	try {
		return await c.callHle(K32, fn, ps);
	} finally {
		ps.forEach((p) => c.mem.heapFree(p));
	}
}

// VerFindFile(flags, file, winDir, appDir, curDir, *curDirLen, destDir, *destDirLen)
def('version.dll', ['VerFindFileA', 'VerFindFileW'], 8, async (c) => {
	const flags = c.arg(0);
	const file = c.argStr(1);
	const appDir = c.argStr(3);
	const [pCur, pCurLen, pDest, pDestLen] = [c.arg(4), c.arg(5), c.arg(6), c.arg(7)];
	// the Windows directory is the real one, whatever the caller passes
	const winDir = await dirOf(c, 'GetWindowsDirectoryW');
	const sysDir = (await dirOf(c, 'GetSystemDirectoryW')) || winDir;
	const dirs = flags & VFFF_ISSHAREDFILE ? [winDir, sysDir, appDir] : [appDir, winDir, sysDir];
	let cur = '';
	for (const d of dirs) {
		if (await fileExists(c, joinPath(d, file))) {
			cur = d.length > 3 ? d.replace(/\\$/, '') : d;
			break;
		}
	}
	if (cur === '' && (await fileExists(c, c.fullPath(file)))) {
		const full = c.fullPath(file);
		cur = full.slice(0, Math.max(3, full.lastIndexOf('\\')));
	}
	let r = 0;
	const curLen = pCurLen !== 0 ? c.mem.readU32(pCurLen) : 0;
	if (curLen > cur.length) c.putStr(pCur, cur, curLen);
	else r |= VFF_BUFFTOOSMALL;
	if (pCurLen !== 0) c.mem.writeU32(pCurLen, cur.length + 1);
	if (pDest !== 0) {
		// shared files go to the system directory when it sits inside the Windows directory
		const shared = sysDir.toLowerCase().startsWith(`${winDir.toLowerCase()}\\`) ? sysDir : winDir;
		const dest = flags & VFFF_ISSHAREDFILE ? shared : appDir;
		const destLen = pDestLen !== 0 ? c.mem.readU32(pDestLen) : 0;
		if (destLen > dest.length) {
			const d = dest.length > 1 && dest.endsWith('\\') ? dest.slice(0, -1) : dest;
			c.putStr(pDest, d, destLen);
			if (cur.toLowerCase() !== d.toLowerCase()) r |= VFF_CURNEDEST;
		} else r |= VFF_BUFFTOOSMALL;
		if (pDestLen !== 0) c.mem.writeU32(pDestLen, dest.length + 1);
	}
	if (cur !== '' && (await fileInUse(c, joinPath(cur, file)))) r |= VFF_FILEINUSE;
	c.ret(r);
});

// a file another open handle holds without sharing; the VFS has no share modes, so none is
const fileInUse = async (_c: CoverageCall, _path: string): Promise<boolean> => false;

interface VersionFacts {
	ms: number;
	ls: number;
	type: number;
	subtype: number;
	trans: Array<[number, number]>;
}

async function versionFacts(c: CoverageCall, path: string): Promise<VersionFacts | null> {
	const pPath = c.allocStr(path, true);
	try {
		const size = await c.callHle('version.dll', 'GetFileVersionInfoSizeW', [pPath, 0]);
		if (size === 0) return null;
		const block = c.scratch(size);
		const pp = c.scratch(8);
		try {
			if (!(await c.callHle('version.dll', 'GetFileVersionInfoW', [pPath, 0, size, block]))) return null;
			const root = c.allocStr('\\', true);
			const ok = await c.callHle('version.dll', 'VerQueryValueW', [block, root, pp, pp + 4]);
			c.mem.heapFree(root);
			if (!ok || c.mem.readU32(pp + 4) < 52) return null;
			const fi = c.mem.readU32(pp);
			const facts: VersionFacts = {
				ms: c.mem.readU32(fi + 8),
				ls: c.mem.readU32(fi + 12),
				type: c.mem.readU32(fi + 40),
				subtype: c.mem.readU32(fi + 44),
				trans: [],
			};
			const tq = c.allocStr('\\VarFileInfo\\Translation', true);
			if (await c.callHle('version.dll', 'VerQueryValueW', [block, tq, pp, pp + 4])) {
				const p = c.mem.readU32(pp);
				const n = Math.floor(c.mem.readU32(pp + 4) / 4);
				for (let i = 0; i < n; i++) facts.trans.push([c.mem.readU16(p + i * 4), c.mem.readU16(p + i * 4 + 2)]);
			}
			c.mem.heapFree(tq);
			return facts;
		} finally {
			c.mem.heapFree(block);
			c.mem.heapFree(pp);
		}
	} finally {
		c.mem.heapFree(pPath);
	}
}

// VerInstallFile(flags, srcName, dstName, srcDir, dstDir, curDir, tmpFile, *tmpFileLen)
def('version.dll', ['VerInstallFileA', 'VerInstallFileW'], 8, async (c) => {
	const flags = c.arg(0);
	const [srcName, dstName, srcDir, dstDir, curDir] = [1, 2, 3, 4, 5].map((i) => c.argStr(i));
	const [pTmp, pTmpLen] = [c.arg(6), c.arg(7)];
	const fs = c.host.kernel.fs;
	let r = 0;
	let src: Uint8Array;
	try {
		src = szddExpand(await fs.readFileBytes(c.winToPosix(c.fullPath(joinPath(srcDir, srcName)))));
	} catch {
		return c.ret(VIF_CANNOTREADSRC);
	}
	const dstFile = joinPath(dstDir, dstName);
	const dstAttr = await fileAttributes(c, dstFile);
	const dstThere = dstAttr !== 0xffff_ffff;
	if (dstThere && dstAttr & 1) return c.ret(VIF_WRITEPROT);
	// a forced retry reuses the temp file a previous call left
	let tmpName = '';
	const prevTmp = pTmp !== 0 ? c.str(pTmp) : '';
	let haveTmp = false;
	if (flags & VIFF_FORCEINSTALL && prevTmp !== '' && (await fileExists(c, joinPath(dstDir, prevTmp)))) {
		tmpName = prevTmp;
		haveTmp = true;
	}
	if (!haveTmp) {
		for (let i = 0; ; i++) {
			if (i > 0xfff) return c.ret(VIF_CANNOTCREATE);
			tmpName = `temp.${i.toString(16).toUpperCase().padStart(3, '0')}`;
			if (!(await fileExists(c, joinPath(dstDir, tmpName)))) break;
		}
		try {
			await fs.writeFileBytes(c.winToPosix(c.fullPath(joinPath(dstDir, tmpName))), src);
		} catch {
			return c.ret(VIF_CANNOTCREATE | VIF_OUTOFSPACE);
		}
	}
	const tmpFile = joinPath(dstDir, tmpName);
	if (dstThere) {
		if (!(flags & VIFF_FORCEINSTALL)) {
			const dv = await versionFacts(c, dstFile);
			if (dv) {
				const sv = await versionFacts(c, tmpFile);
				if (!sv) r |= VIF_MISMATCH | VIF_SRCOLD;
				else {
					if (dv.ms > sv.ms || (dv.ms === sv.ms && dv.ls > sv.ls)) r |= VIF_MISMATCH | VIF_SRCOLD;
					if (dv.type !== sv.type || dv.subtype !== sv.subtype) r |= VIF_MISMATCH | VIF_DIFFTYPE;
					if (dv.trans.length && sv.trans.length) {
						for (const [lang, cp] of dv.trans) {
							const hit = sv.trans.some(([l, p]) => l === lang && ((cp === 0 && p !== 1200) || cp === p));
							if (!hit) {
								r |= VIF_MISMATCH | VIF_DIFFLANG;
								break;
							}
						}
					}
				}
			}
		}
		if (await fileInUse(c, dstFile)) r |= VIF_FILEINUSE;
		if (!r && !(await pathCall(c, 'DeleteFileW', dstFile))) {
			await pathCall(c, 'DeleteFileW', tmpFile);
			return c.ret(VIF_CANNOTDELETE);
		}
	}
	if (r) {
		const len = pTmpLen !== 0 ? c.mem.readU32(pTmpLen) : 0;
		if (len > tmpName.length) {
			c.putStr(pTmp, tmpName, len);
			r |= VIF_TEMPFILE;
		} else {
			r |= VIF_BUFFTOOSMALL;
			await pathCall(c, 'DeleteFileW', tmpFile);
		}
		if (pTmpLen !== 0) c.mem.writeU32(pTmpLen, tmpName.length + 1);
		return c.ret(r);
	}
	// the copy in the old location goes, unless asked to keep it
	if (!(flags & VIFF_DONTDELETEOLD) && curDir !== '' && curDir.toLowerCase() !== dstDir.toLowerCase()) {
		const old = joinPath(curDir, dstName);
		if ((await fileExists(c, old)) && !(await pathCall(c, 'DeleteFileW', old))) r |= VIF_CANNOTDELETECUR;
	}
	if (!(await pathCall(c, 'MoveFileW', tmpFile, dstFile))) {
		r |= VIF_CANNOTRENAME;
		await pathCall(c, 'DeleteFileW', tmpFile);
	}
	c.ret(r);
});

// ---------------------------------------------------------------------------
// userenv

const PROFILE_LIST = 'SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList';
const HKEY_USERS = 0x8000_0003;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_FILE_NOT_FOUND = 2;

async function removeTree(c: CoverageCall, posix: string): Promise<void> {
	const fs = c.host.kernel.fs;
	const st = await fs.stat(posix);
	if (st.isDirectory) for (const e of await fs.readdir(posix)) await removeTree(c, `${posix}/${e}`);
	await fs.rm(posix);
}

// DeleteProfileW(SID string, profile path, computer name): the profile directory and its
// ProfileList entry; a loaded profile (its hive under HKEY_USERS) cannot go
def('userenv.dll', 'DeleteProfileW', 3, async (c) => {
	if (c.arg(0) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const sid = c.argStr(0, true);
	if (c.arg(2) !== 0) {
		const host = c.argStr(2, true).replace(/^\\\\/, '').toLowerCase();
		const pName = c.scratch(64);
		const pLen = c.scratch(4);
		c.mem.writeU32(pLen, 32);
		await c.callHle(K32, 'GetComputerNameW', [pName, pLen]);
		const me = c.mem.readWString(pName, 32).toLowerCase();
		c.mem.heapFree(pName);
		c.mem.heapFree(pLen);
		// no remote registry service is reachable
		if (host !== me) return c.fail(53); // ERROR_BAD_NETPATH
	}
	const loaded = await regOpen(c, HKEY_USERS, sid);
	if (loaded !== 0) {
		await regClose(c, loaded);
		return c.fail(ERROR_INVALID_PARAMETER);
	}
	const h = await regOpen(c, HKEY_LOCAL_MACHINE, `${PROFILE_LIST}\\${sid}`);
	if (h === 0) return c.fail(ERROR_FILE_NOT_FOUND);
	const flagsV = await regReadDword(c, h, 'Flags');
	let path = c.arg(1) !== 0 ? c.argStr(1, true) : '';
	let state: number | null = 0;
	if (path === '') {
		const img = await regRead(c, h, 'ProfileImagePath');
		state = await regReadDword(c, h, 'State');
		path = img ? fromUtf16(img.data) : '';
	}
	await regClose(c, h);
	// PI_HIDEPROFILE
	if (flagsV !== null && flagsV & 0x8) return c.fail(ERROR_INVALID_PARAMETER);
	if (state === null) return c.fail(ERROR_FILE_NOT_FOUND);
	path = path.replace(/%([^%]+)%/g, (m, v: string) => c.host.env.get(v.toUpperCase()) ?? m);
	try {
		await removeTree(c, c.winToPosix(c.fullPath(path)));
	} catch {
		// a profile whose directory is already gone still loses its registry entry
	}
	const list = await regOpen(c, HKEY_LOCAL_MACHINE, PROFILE_LIST);
	const err = list !== 0 ? await regDeleteKey(c, list, sid) : ERROR_FILE_NOT_FOUND;
	await regClose(c, list);
	if (err !== 0) return c.fail(err);
	c.ret(1);
});

const SHA_K = new Uint32Array([
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
	0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
	0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
	0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256(data: Uint8Array): Uint8Array {
	const len = data.length;
	const padded = new Uint8Array((len + 9 + 63) & ~63);
	padded.set(data);
	padded[len] = 0x80;
	const dv = new DataView(padded.buffer);
	dv.setUint32(padded.length - 8, Math.floor(len / 0x2000_0000), false);
	dv.setUint32(padded.length - 4, (len * 8) >>> 0, false);
	const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
	const w = new Uint32Array(64);
	const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));
	for (let off = 0; off < padded.length; off += 64) {
		for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
		for (let i = 16; i < 64; i++) {
			const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
			const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
			w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
		}
		let [a, b, cc, d, e, f, g, hh] = h;
		for (let i = 0; i < 64; i++) {
			const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + SHA_K[i] + w[i]) >>> 0;
			const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & cc) ^ (b & cc))) >>> 0;
			hh = g;
			g = f;
			f = e;
			e = (d + t1) >>> 0;
			d = cc;
			cc = b;
			b = a;
			a = (t1 + t2) >>> 0;
		}
		h[0] += a;
		h[1] += b;
		h[2] += cc;
		h[3] += d;
		h[4] += e;
		h[5] += f;
		h[6] += g;
		h[7] += hh;
	}
	const out = new Uint8Array(32);
	const odv = new DataView(out.buffer);
	for (let i = 0; i < 8; i++) odv.setUint32(i * 4, h[i], false);
	return out;
}

// DeriveAppContainerSidFromAppContainerName(name, PSID*): S-1-15-2 followed by the first
// seven little-endian DWORDs of SHA-256 over the lowercased UTF-16 name; FreeSid frees it
def('userenv.dll', 'DeriveAppContainerSidFromAppContainerName', 2, (c) => {
	const [pName, pp] = [c.arg(0), c.arg(1)];
	const E_INVALIDARG = 0x8007_0057;
	if (pName === 0 || pp === 0) return c.ret(E_INVALIDARG);
	const name = c.str(pName, true, 1024);
	if (name.length === 0 || name.length > 64) return c.ret(E_INVALIDARG);
	const lower = name.toLowerCase();
	const bytes = new Uint8Array(lower.length * 2);
	for (let i = 0; i < lower.length; i++) {
		bytes[i * 2] = lower.charCodeAt(i) & 0xff;
		bytes[i * 2 + 1] = lower.charCodeAt(i) >> 8;
	}
	const hash = sha256(bytes);
	const sid = c.mem.heapAlloc(8 + 8 * 4, true);
	c.mem.writeU8(sid, 1);
	c.mem.writeU8(sid + 1, 8);
	c.mem.writeU8(sid + 7, 15); // SECURITY_APP_PACKAGE_AUTHORITY
	c.mem.writeU32(sid + 8, 2); // SECURITY_APP_PACKAGE_BASE_RID
	for (let i = 0; i < 7; i++) {
		const v = (hash[i * 4] | (hash[i * 4 + 1] << 8) | (hash[i * 4 + 2] << 16) | (hash[i * 4 + 3] << 24)) >>> 0;
		c.mem.writeU32(sid + 12 + i * 4, v);
	}
	c.mem.writeU32(pp, sid);
	c.ret(0);
});

// ---------------------------------------------------------------------------
// shcore: Windows 8.1 moved these here from shell32 and shlwapi

defForward('shcore.dll', 'CommandLineToArgvW', 'shell32.dll', 'CommandLineToArgvW');
defForward('shcore.dll', 'SHQueryValueExW', 'shlwapi.dll', 'SHQueryValueExW');

// ---------------------------------------------------------------------------
// wintab32: Wacom/tablet digitizer API probed by Qt5 qwindows.dll on startup.
// Returning 0 with exact stdcall arity reports no tablet attached and avoids
// stack corruption from unknown-arity fallback thunks.

defBoth('wintab32.dll', ['WTInfoA', 'WTInfoW', 'WTOpenA', 'WTOpenW', 'WTPacket', 'WTGetA', 'WTGetW', 'WTSetA', 'WTSetW'], 3, (c) => {
	c.ret(0);
});
defBoth('wintab32.dll', ['WTEnable', 'WTOverlap', 'WTQueueSizeSet', 'WTQueuePacketsEx'], 2, (c) => {
	c.ret(0);
});
defBoth('wintab32.dll', ['WTClose', 'WTQueueSizeGet'], 1, (c) => {
	c.ret(0);
});

// ---------------------------------------------------------------------------
// advapi32 security helpers probed by Qt5Core.dll on Windows startup

defBoth('advapi32.dll', 'BuildTrusteeWithSidW', 2, (c) => {
	const pTrustee = c.arg(0);
	if (pTrustee !== 0) {
		if (c.x64) {
			const pSid = c.arg64(1);
			// x64 TRUSTEE_W is 32 bytes: ptstrName sits at offset 24 (after 4-byte padding).
			for (let i = 0; i < 32; i += 4) c.mem.writeU32(pTrustee + i, 0);
			c.mem.writeU64(pTrustee + 24, pSid);
		} else {
			const pSid = c.arg(1);
			for (let i = 0; i < 20; i += 4) c.mem.writeU32(pTrustee + i, 0);
			// TRUSTEE_W.ptstrName at offset 16 (TRUSTEE_IS_SID = 0, TRUSTEE_IS_UNKNOWN = 0)
			c.mem.writeU32(pTrustee + 16, pSid);
		}
	}
	c.ret(0);
});
defBoth('advapi32.dll', 'DuplicateToken', 3, (c) => {
	const pOut = c.arg(2);
	if (pOut !== 0) {
		if (c.x64) {
			const existing = c.arg64(0);
			c.mem.writeU64(pOut, existing !== 0n ? existing : 0x4242n);
		} else {
			const existing = c.arg(0);
			c.mem.writeU32(pOut, existing !== 0 ? existing : 0x4242);
		}
	}
	c.ret(1);
});

// ---------------------------------------------------------------------------
// dwmapi: DwmDefWindowProc defers all hit-testing/caption messages back to DefWindowProc

def('dwmapi.dll', 'DwmDefWindowProc', 5, (c) => {
	const plResult = c.arg(4);
	if (plResult !== 0) c.mem.writeU32(plResult, 0);
	c.ret(0);
});

// ---------------------------------------------------------------------------
// dbghelp: stack/symbol/minidump helpers (no PDBs or crash dump writer in HRT)

const DBG = 'dbghelp.dll';
const ERROR_NOT_SUPPORTED_DBG = 50;
const ERROR_MOD_NOT_FOUND_DBG = 126;
const ERROR_INVALID_ADDRESS_DBG = 487;

def(DBG, 'MiniDumpWriteDump', 7, (c) => c.fail(ERROR_NOT_SUPPORTED_DBG));
def(DBG, 'StackWalk64', 9, (c) => c.ret(0));
// DWORD64 occupies 2 stack dwords on x86
def(DBG, 'SymFromAddrW', 5, (c) => c.fail(ERROR_MOD_NOT_FOUND_DBG));
def(DBG, 'SymFunctionTableAccess64', 3, (c) => c.ret(0));
def(DBG, 'SymGetLineFromAddr64', 5, (c) => c.fail(ERROR_INVALID_ADDRESS_DBG));
def(DBG, 'SymGetLineFromAddrW64', 5, (c) => c.fail(ERROR_INVALID_ADDRESS_DBG));
def(DBG, 'SymGetModuleBase64', 3, (c) => {
	c.cpu.edx = 0;
	c.ret(0);
});
def(DBG, 'SymGetSymFromAddr64', 5, (c) => c.fail(ERROR_MOD_NOT_FOUND_DBG));

// ---------------------------------------------------------------------------
// mfplat: minimal real COM IMFMediaBuffer / IMFMediaType / IMFSample + MFTEnumEx

const MF = 'mfplat.dll';
const S_OK_MF = 0;
const E_POINTER_MF = 0x8000_4003;
const E_INVALIDARG_MF = 0x8007_0057;
const E_NOTIMPL_MF = 0x8000_4001;
const MF_E_ATTRIBUTENOTFOUND = 0xc00d_36e6;

interface MfBufferState {
	obj: number;
	vtbl: number;
	refs: number;
	dataPtr: number;
	maxLen: number;
	curLen: number;
}
interface MfSampleState {
	obj: number;
	vtbl: number;
	refs: number;
	buffers: number[];
	time: bigint;
	duration: bigint;
}
interface MfTypeState {
	obj: number;
	vtbl: number;
	refs: number;
	items: Map<string, { kind: 'u32' | 'u64' | 'f64' | 'guid' | 'bytes'; value: number | bigint | Uint8Array }>;
}

const mfBuffers = new Map<number, MfBufferState>();
const mfSamples = new Map<number, MfSampleState>();
const mfTypes = new Map<number, MfTypeState>();

function makeMfVtbl(c: CoverageCall, tag: string, slots: Array<[string, number]>): number {
	const vtbl = c.mem.heapAlloc(slots.length * 4, true);
	slots.forEach(([name, _argc], idx) => {
		const thunk = c.host.imports.register('vibe-mf.dll', `${tag}_${name}`).thunkAddr;
		c.mem.writeU32(vtbl + idx * 4, thunk);
	});
	return vtbl;
}

function guidKey(c: CoverageCall, pGuid: number): string {
	const b = c.mem.readBytes(pGuid, 16);
	let s = '';
	for (let i = 0; i < 16; i++) s += b[i].toString(16).padStart(2, '0');
	return s;
}

const MF_BUF_SLOTS: Array<[string, number]> = [
	['QI', 3],
	['AddRef', 1],
	['Release', 1],
	['Lock', 4],
	['Unlock', 1],
	['GetCurrentLength', 2],
	['SetCurrentLength', 2],
	['GetMaxLength', 2],
];

def('vibe-mf.dll', 'buf_QI', 3, (c) => {
	const ppv = c.arg(2);
	if (ppv === 0) return c.ret(E_POINTER_MF);
	const st = mfBuffers.get(c.arg(0));
	if (!st) return c.ret(E_INVALIDARG_MF);
	st.refs++;
	c.mem.writeU32(ppv, st.obj);
	c.ret(S_OK_MF);
});
def('vibe-mf.dll', 'buf_AddRef', 1, (c) => {
	const st = mfBuffers.get(c.arg(0));
	c.ret(st ? ++st.refs : 0);
});
def('vibe-mf.dll', 'buf_Release', 1, (c) => {
	const st = mfBuffers.get(c.arg(0));
	if (!st) return c.ret(0);
	const left = --st.refs;
	if (left <= 0) {
		mfBuffers.delete(st.obj);
		c.mem.heapFree(st.dataPtr);
		c.mem.heapFree(st.vtbl);
		c.mem.heapFree(st.obj);
		return c.ret(0);
	}
	c.ret(left);
});
def('vibe-mf.dll', 'buf_Lock', 4, (c) => {
	const st = mfBuffers.get(c.arg(0));
	const [ppBuf, pMax, pCur] = [c.arg(1), c.arg(2), c.arg(3)];
	if (!st || ppBuf === 0) return c.ret(E_POINTER_MF);
	c.mem.writeU32(ppBuf, st.dataPtr);
	if (pMax !== 0) c.mem.writeU32(pMax, st.maxLen);
	if (pCur !== 0) c.mem.writeU32(pCur, st.curLen);
	c.ret(S_OK_MF);
});
def('vibe-mf.dll', 'buf_Unlock', 1, (c) => c.ret(mfBuffers.has(c.arg(0)) ? S_OK_MF : E_INVALIDARG_MF));
def('vibe-mf.dll', 'buf_GetCurrentLength', 2, (c) => {
	const st = mfBuffers.get(c.arg(0));
	if (!st || c.arg(1) === 0) return c.ret(E_POINTER_MF);
	c.mem.writeU32(c.arg(1), st.curLen);
	c.ret(S_OK_MF);
});
def('vibe-mf.dll', 'buf_SetCurrentLength', 2, (c) => {
	const st = mfBuffers.get(c.arg(0));
	const len = c.arg(1);
	if (!st || len > st.maxLen) return c.ret(E_INVALIDARG_MF);
	st.curLen = len;
	c.ret(S_OK_MF);
});
def('vibe-mf.dll', 'buf_GetMaxLength', 2, (c) => {
	const st = mfBuffers.get(c.arg(0));
	if (!st || c.arg(1) === 0) return c.ret(E_POINTER_MF);
	c.mem.writeU32(c.arg(1), st.maxLen);
	c.ret(S_OK_MF);
});

function createMfBuffer(c: CoverageCall, maxLen: number, ppOut: number): number {
	if (ppOut === 0) return E_POINTER_MF;
	const allocLen = Math.max(1, maxLen);
	const dataPtr = c.mem.heapAlloc(allocLen, true);
	const vtbl = makeMfVtbl(c, 'buf', MF_BUF_SLOTS);
	const obj = c.mem.heapAlloc(4, true);
	c.mem.writeU32(obj, vtbl);
	mfBuffers.set(obj, { obj, vtbl, refs: 1, dataPtr, maxLen, curLen: 0 });
	c.mem.writeU32(ppOut, obj);
	return S_OK_MF;
}

def(MF, 'MFCreateMemoryBuffer', 2, (c) => c.ret(createMfBuffer(c, c.arg(0), c.arg(1))));
def(MF, 'MFCreateAlignedMemoryBuffer', 3, (c) => c.ret(createMfBuffer(c, c.arg(0), c.arg(2))));

const MF_TYPE_SLOTS: Array<[string, number]> = [
	['QI', 3],
	['AddRef', 1],
	['Release', 1],
	['GetItem', 3],
	['GetItemType', 3],
	['CompareItem', 4],
	['Compare', 4],
	['GetUINT32', 3],
	['GetUINT64', 3],
	['GetDouble', 3],
	['GetGUID', 3],
	['GetStringLength', 3],
	['GetString', 5],
	['GetAllocatedString', 4],
	['GetBlobSize', 3],
	['GetBlob', 5],
	['GetAllocatedBlob', 4],
	['GetUnknown', 4],
	['SetItem', 3],
	['DeleteItem', 2],
	['DeleteAllItems', 1],
	['SetUINT32', 3],
	['SetUINT64', 3],
	['SetDouble', 4],
	['SetGUID', 3],
	['SetString', 3],
	['SetBlob', 4],
	['SetUnknown', 3],
	['LockStore', 1],
	['UnlockStore', 1],
	['GetCount', 2],
	['GetItemByIndex', 4],
	['CopyAllItems', 2],
	['GetMajorType', 2],
];

for (const [name, argc] of MF_TYPE_SLOTS) {
	if (name === 'QI') {
		def('vibe-mf.dll', 'type_QI', argc, (c) => {
			const st = mfTypes.get(c.arg(0));
			if (!st || c.arg(2) === 0) return c.ret(E_POINTER_MF);
			st.refs++;
			c.mem.writeU32(c.arg(2), st.obj);
			c.ret(S_OK_MF);
		});
	} else if (name === 'AddRef') {
		def('vibe-mf.dll', 'type_AddRef', argc, (c) => {
			const st = mfTypes.get(c.arg(0));
			c.ret(st ? ++st.refs : 0);
		});
	} else if (name === 'Release') {
		def('vibe-mf.dll', 'type_Release', argc, (c) => {
			const st = mfTypes.get(c.arg(0));
			if (!st) return c.ret(0);
			const left = --st.refs;
			if (left <= 0) {
				mfTypes.delete(st.obj);
				c.mem.heapFree(st.vtbl);
				c.mem.heapFree(st.obj);
				return c.ret(0);
			}
			c.ret(left);
		});
	} else if (name === 'SetUINT32') {
		def('vibe-mf.dll', 'type_SetUINT32', argc, (c) => {
			const st = mfTypes.get(c.arg(0));
			if (!st || c.arg(1) === 0) return c.ret(E_INVALIDARG_MF);
			st.items.set(guidKey(c, c.arg(1)), { kind: 'u32', value: c.arg(2) });
			c.ret(S_OK_MF);
		});
	} else if (name === 'GetUINT32') {
		def('vibe-mf.dll', 'type_GetUINT32', argc, (c) => {
			const st = mfTypes.get(c.arg(0));
			if (!st || c.arg(1) === 0 || c.arg(2) === 0) return c.ret(E_INVALIDARG_MF);
			const item = st.items.get(guidKey(c, c.arg(1)));
			if (!item || item.kind !== 'u32') return c.ret(MF_E_ATTRIBUTENOTFOUND);
			c.mem.writeU32(c.arg(2), item.value as number);
			c.ret(S_OK_MF);
		});
	} else if (name === 'SetGUID') {
		def('vibe-mf.dll', 'type_SetGUID', argc, (c) => {
			const st = mfTypes.get(c.arg(0));
			if (!st || c.arg(1) === 0 || c.arg(2) === 0) return c.ret(E_INVALIDARG_MF);
			st.items.set(guidKey(c, c.arg(1)), { kind: 'guid', value: c.mem.readBytes(c.arg(2), 16).slice() });
			c.ret(S_OK_MF);
		});
	} else if (name === 'GetGUID') {
		def('vibe-mf.dll', 'type_GetGUID', argc, (c) => {
			const st = mfTypes.get(c.arg(0));
			if (!st || c.arg(1) === 0 || c.arg(2) === 0) return c.ret(E_INVALIDARG_MF);
			const item = st.items.get(guidKey(c, c.arg(1)));
			if (!item || item.kind !== 'guid') return c.ret(MF_E_ATTRIBUTENOTFOUND);
			c.mem.writeBytes(c.arg(2), item.value as Uint8Array);
			c.ret(S_OK_MF);
		});
	} else if (name === 'GetCount') {
		def('vibe-mf.dll', 'type_GetCount', argc, (c) => {
			const st = mfTypes.get(c.arg(0));
			if (!st || c.arg(1) === 0) return c.ret(E_POINTER_MF);
			c.mem.writeU32(c.arg(1), st.items.size);
			c.ret(S_OK_MF);
		});
	} else if (name === 'DeleteAllItems') {
		def('vibe-mf.dll', 'type_DeleteAllItems', argc, (c) => {
			const st = mfTypes.get(c.arg(0));
			if (st) st.items.clear();
			c.ret(S_OK_MF);
		});
	} else {
		def('vibe-mf.dll', `type_${name}`, argc, (c) => c.ret(E_NOTIMPL_MF));
	}
}

def(MF, 'MFCreateMediaType', 1, (c) => {
	const ppOut = c.arg(0);
	if (ppOut === 0) return c.ret(E_POINTER_MF);
	const vtbl = makeMfVtbl(c, 'type', MF_TYPE_SLOTS);
	const obj = c.mem.heapAlloc(4, true);
	c.mem.writeU32(obj, vtbl);
	mfTypes.set(obj, { obj, vtbl, refs: 1, items: new Map() });
	c.mem.writeU32(ppOut, obj);
	c.ret(S_OK_MF);
});

const MF_SAMPLE_SLOTS: Array<[string, number]> = [
	['QI', 3],
	['AddRef', 1],
	['Release', 1],
];

for (const [name, argc] of MF_SAMPLE_SLOTS) {
	if (name === 'QI') {
		def('vibe-mf.dll', 'sample_QI', argc, (c) => {
			const st = mfSamples.get(c.arg(0));
			if (!st || c.arg(2) === 0) return c.ret(E_POINTER_MF);
			st.refs++;
			c.mem.writeU32(c.arg(2), st.obj);
			c.ret(S_OK_MF);
		});
	} else if (name === 'AddRef') {
		def('vibe-mf.dll', 'sample_AddRef', argc, (c) => {
			const st = mfSamples.get(c.arg(0));
			c.ret(st ? ++st.refs : 0);
		});
	} else if (name === 'Release') {
		def('vibe-mf.dll', 'sample_Release', argc, (c) => {
			const st = mfSamples.get(c.arg(0));
			if (!st) return c.ret(0);
			const left = --st.refs;
			if (left <= 0) {
				mfSamples.delete(st.obj);
				c.mem.heapFree(st.vtbl);
				c.mem.heapFree(st.obj);
				return c.ret(0);
			}
			c.ret(left);
		});
	}
}

def(MF, 'MFCreateSample', 1, (c) => {
	const ppOut = c.arg(0);
	if (ppOut === 0) return c.ret(E_POINTER_MF);
	const vtbl = makeMfVtbl(c, 'sample', MF_SAMPLE_SLOTS);
	const obj = c.mem.heapAlloc(4, true);
	c.mem.writeU32(obj, vtbl);
	mfSamples.set(obj, { obj, vtbl, refs: 1, buffers: [], time: 0n, duration: 0n });
	c.mem.writeU32(ppOut, obj);
	c.ret(S_OK_MF);
});

def(MF, 'MFTEnumEx', 6, (c) => {
	const [pppActivate, pNum] = [c.arg(4), c.arg(5)];
	if (pppActivate === 0 || pNum === 0) return c.ret(E_POINTER_MF);
	c.mem.writeU32(pppActivate, 0);
	c.mem.writeU32(pNum, 0);
	c.ret(S_OK_MF);
});

// ---------------------------------------------------------------------------
// msdmo: DMO_MEDIA_TYPE allocation and cleanup (72 bytes on x86)

const MSDMO = 'msdmo.dll';

def(MSDMO, 'MoInitMediaType', 2, (c) => {
	const [pmt, cbFormat] = [c.arg(0), c.arg(1)];
	if (pmt === 0) return c.ret(E_POINTER_MF);
	c.mem.zero(pmt, 72);
	if (cbFormat > 0) {
		const pbFormat = c.mem.heapAlloc(cbFormat, true);
		c.mem.writeU32(pmt + 64, cbFormat);
		c.mem.writeU32(pmt + 68, pbFormat);
	}
	c.ret(S_OK_MF);
});

def(MSDMO, 'MoFreeMediaType', 1, (c) => {
	const pmt = c.arg(0);
	if (pmt === 0) return c.ret(E_POINTER_MF);
	const pbFormat = c.mem.readU32(pmt + 68);
	if (pbFormat !== 0) c.mem.heapFree(pbFormat);
	c.mem.writeU32(pmt + 64, 0);
	c.mem.writeU32(pmt + 68, 0);
	c.mem.writeU32(pmt + 60, 0);
	c.ret(S_OK_MF);
});

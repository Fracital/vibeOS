// kernel32 profile (.ini) functions backed by the files in the prefix: GetPrivateProfileString
// and friends read win.ini, system.ini and an application's own .ini from disk, list section
// and key names for a NULL section or key, and write changes back to the file. On NT eras a
// section listed under Windows NT\CurrentVersion\IniFileMapping is read from the registry
// key it names instead, as kernel32 does: Media Player on NT 3.1 reads its MCI devices from
// system.ini [MCI32], which NT keeps in HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\MCI32.
//
// Lookups are case-insensitive; the case of the first spelling written is kept.

import { CoverageCall, defBoth as def } from './apiCoverageCore';
import { RegValueType } from '../types';

const K32 = 'kernel32.dll';

interface IniSection {
	name: string;
	entries: Map<string, { name: string; value: string }>;
}

interface IniFile {
	posix: string;
	sections: Map<string, IniSection>;
}

const states = new WeakMap<object, Map<string, IniFile>>();
function filesOf(c: CoverageCall): Map<string, IniFile> {
	let m = states.get(c.host);
	if (!m) {
		m = new Map();
		states.set(c.host, m);
	}
	return m;
}

const isNt = (profile: string): boolean => !['win95', 'win98', 'winme'].includes(profile);

function windowsDir(c: CoverageCall): string {
	return (c.host.env.get('WINDIR') ?? c.host.env.get('windir') ?? 'C:\\Windows').replace(/\\+$/, '');
}

// a bare file name lives in the Windows directory; anything with a path resolves as a path
function iniPath(c: CoverageCall, file: string): string {
	const name = file || 'win.ini';
	return /[\\/:]/.test(name) ? c.fullPath(name) : `${windowsDir(c)}\\${name}`;
}

function parseIni(text: string, posix: string): IniFile {
	const out: IniFile = { posix, sections: new Map() };
	let cur: IniSection | null = null;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith(';')) continue;
		const sec = /^\[([^\]]*)\]/.exec(line);
		if (sec) {
			const name = sec[1].trim();
			cur = out.sections.get(name.toLowerCase()) ?? { name, entries: new Map() };
			out.sections.set(name.toLowerCase(), cur);
			continue;
		}
		if (!cur) continue;
		const eq = line.indexOf('=');
		const key = (eq >= 0 ? line.slice(0, eq) : line).trim();
		const value = eq >= 0 ? line.slice(eq + 1).trim() : '';
		if (!cur.entries.has(key.toLowerCase())) cur.entries.set(key.toLowerCase(), { name: key, value });
	}
	return out;
}

function serializeIni(file: IniFile): string {
	const parts: string[] = [];
	for (const s of file.sections.values()) {
		parts.push(`[${s.name}]`);
		for (const e of s.entries.values()) parts.push(`${e.name}=${e.value}`);
		parts.push('');
	}
	return parts.join('\r\n');
}

async function loadIni(c: CoverageCall, winPath: string): Promise<IniFile> {
	const key = winPath.toLowerCase();
	const files = filesOf(c);
	const cached = files.get(key);
	if (cached) return cached;
	let posix = c.winToPosix(winPath);
	const fs = c.host.kernel.fs;
	if (!(await fs.exists(posix))) {
		// file names are case-insensitive: SYSTEM.INI is system.ini
		const slash = posix.lastIndexOf('/');
		const want = posix.slice(slash + 1).toLowerCase();
		try {
			const hit = (await fs.readdir(posix.slice(0, slash))).find((n) => n.toLowerCase() === want);
			if (hit) posix = `${posix.slice(0, slash)}/${hit}`;
		} catch {
			// no such directory
		}
	}
	let text = '';
	try {
		text = new TextDecoder('latin1').decode(await fs.readFileBytes(posix));
	} catch {
		// a file that does not exist reads as empty and is created by the first write
	}
	const ini = parseIni(text, posix);
	files.set(key, ini);
	return ini;
}

async function saveIni(c: CoverageCall, ini: IniFile): Promise<boolean> {
	try {
		const bytes = Uint8Array.from(serializeIni(ini), (ch) => ch.charCodeAt(0) & 0xff);
		await c.host.kernel.fs.writeFileBytes(ini.posix, bytes);
		return true;
	} catch {
		return false;
	}
}

// IniFileMapping: where a section of a file lives in the registry, or null
interface RegMapping {
	keyPath: string;
	exclusive: boolean;
}
// a section mapped key by key is a subkey of the file's IniFileMapping key whose values name
// keys (system.ini [boot] shell goes to Winlogon) and whose default covers the rest
function mappingFor(c: CoverageCall, file: string, section: string, key: string | null = null): RegMapping | null {
	if (!isNt(c.host.compatProfile) || /[\\/:]/.test(file)) return null;
	const reg = c.host.kernel.registry;
	const base = `HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\IniFileMapping\\${file || 'win.ini'}`;
	if (!reg.hasKey(base)) return null;
	let spec = null;
	if (reg.hasKey(`${base}\\${section}`)) {
		if (key !== null) spec = reg.queryValue(`${base}\\${section}`, key);
		spec ??= reg.queryValue(`${base}\\${section}`, '');
	} else {
		spec = reg.queryValue(base, section) ?? reg.queryValue(base, '');
	}
	if (!spec || (spec.type !== RegValueType.REG_SZ && spec.type !== RegValueType.REG_EXPAND_SZ)) return null;
	let s = String(spec.data);
	let exclusive = false;
	while (/^[!#@]/.test(s)) {
		if (s[0] === '@') exclusive = true;
		s = s.slice(1);
	}
	const m = /^(SYS|USR):(.*)$/i.exec(s);
	if (!m) return null;
	const root = m[1].toUpperCase() === 'SYS' ? 'HKLM\\SOFTWARE' : 'HKCU\\Software';
	return { keyPath: `${root}\\${m[2]}`, exclusive };
}

function regString(value: { type: number; data: unknown } | null): string | null {
	if (!value) return null;
	if (value.type === RegValueType.REG_SZ || value.type === RegValueType.REG_EXPAND_SZ) return String(value.data);
	if (value.type === RegValueType.REG_DWORD) return String(value.data);
	return null;
}

export async function readValue(c: CoverageCall, file: string, section: string, key: string): Promise<string | null> {
	const map = mappingFor(c, file, section, key);
	if (map) {
		const v = regString(c.host.kernel.registry.queryValue(map.keyPath, key));
		if (v !== null || map.exclusive) return v;
	}
	const ini = await loadIni(c, iniPath(c, file));
	return ini.sections.get(section.toLowerCase())?.entries.get(key.toLowerCase())?.value ?? null;
}

export async function listKeys(c: CoverageCall, file: string, section: string): Promise<Array<{ name: string; value: string }>> {
	const out: Array<{ name: string; value: string }> = [];
	const map = mappingFor(c, file, section);
	if (map) {
		for (const v of c.host.kernel.registry.enumValues(map.keyPath) ?? []) {
			const s = regString(v.value);
			if (v.name && s !== null) out.push({ name: v.name, value: s });
		}
		if (out.length > 0 || map.exclusive) return out;
	}
	const ini = await loadIni(c, iniPath(c, file));
	for (const e of ini.sections.get(section.toLowerCase())?.entries.values() ?? []) out.push(e);
	return out;
}

async function listSections(c: CoverageCall, file: string): Promise<string[]> {
	const ini = await loadIni(c, iniPath(c, file));
	return [...ini.sections.values()].map((s) => s.name);
}

async function writeValue(c: CoverageCall, file: string, section: string, key: string | null, value: string | null): Promise<boolean> {
	const map = mappingFor(c, file, section, key);
	if (map) {
		const reg = c.host.kernel.registry;
		if (key === null) return reg.deleteKey(map.keyPath) || true;
		if (value === null) return reg.deleteValue(map.keyPath, key) || true;
		reg.createKey(map.keyPath);
		return reg.setValue(map.keyPath, key, { type: RegValueType.REG_SZ, data: value });
	}
	const ini = await loadIni(c, iniPath(c, file));
	const lower = section.toLowerCase();
	if (key === null) {
		ini.sections.delete(lower);
		return saveIni(c, ini);
	}
	let sec = ini.sections.get(lower);
	if (!sec) {
		if (value === null) return true;
		sec = { name: section, entries: new Map() };
		ini.sections.set(lower, sec);
	}
	if (value === null) sec.entries.delete(key.toLowerCase());
	else {
		const prev = sec.entries.get(key.toLowerCase());
		sec.entries.set(key.toLowerCase(), { name: prev?.name ?? key, value });
	}
	return saveIni(c, ini);
}

// a list of NUL-terminated strings ending in an extra NUL; when it does not fit, the copy is
// cut and the return value is nSize - 2, as kernel32 reports it
function putList(c: CoverageCall, dst: number, nSize: number, items: string[]): number {
	const unit = c.wide ? 2 : 1;
	const put = (i: number, ch: number): void => (c.wide ? c.mem.writeU16(dst + i * unit, ch) : c.mem.writeU8(dst + i, ch & 0xff));
	if (dst === 0 || nSize === 0) return 0;
	if (nSize === 1) {
		put(0, 0);
		return 0;
	}
	let pos = 0;
	for (const s of items) {
		for (let k = 0; k <= s.length; k++) {
			if (pos >= nSize - 2) {
				put(nSize - 2, 0);
				put(nSize - 1, 0);
				return nSize - 2;
			}
			put(pos++, k < s.length ? s.charCodeAt(k) : 0);
		}
	}
	put(pos, 0);
	return pos;
}

// a single string; when cut, the return value is nSize - 1
function putString(c: CoverageCall, dst: number, nSize: number, s: string): number {
	if (dst === 0 || nSize === 0) return 0;
	const text = s.length >= nSize ? s.slice(0, nSize - 1) : s;
	c.putStr(dst, text, nSize);
	return text.length;
}

// a value written in matching quotes is returned without them
function unquote(v: string): string {
	return v.length >= 2 && (v[0] === '"' || v[0] === "'") && v[v.length - 1] === v[0] ? v.slice(1, -1) : v;
}

async function getString(c: CoverageCall, pSection: number, pKey: number, pDefault: number, dst: number, nSize: number, file: string): Promise<number> {
	if (pSection === 0) return putList(c, dst, nSize, await listSections(c, file));
	const section = c.str(pSection);
	if (pKey === 0) return putList(c, dst, nSize, (await listKeys(c, file, section)).map((e) => e.name));
	const v = await readValue(c, file, section, c.str(pKey));
	const text = v !== null ? unquote(v) : pDefault !== 0 ? c.str(pDefault).replace(/\s+$/, '') : '';
	return putString(c, dst, nSize, text);
}

async function getInt(c: CoverageCall, pSection: number, pKey: number, nDefault: number, file: string): Promise<number> {
	if (pSection === 0 || pKey === 0) return nDefault;
	const v = await readValue(c, file, c.str(pSection), c.str(pKey));
	if (v === null) return nDefault;
	const t = unquote(v).trim();
	const m = /^0x([0-9a-f]+)/i.exec(t) ?? /^(-?\d+)/.exec(t);
	if (!m) return 0;
	return (t.toLowerCase().startsWith('0x') ? parseInt(m[1], 16) : parseInt(m[1], 10)) | 0;
}

def(K32, ['GetPrivateProfileStringA', 'GetPrivateProfileStringW'], 6, async (c) => {
	c.ret(await getString(c, c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4), c.arg(5) !== 0 ? c.argStr(5) : 'win.ini'));
});

def(K32, ['GetProfileStringA', 'GetProfileStringW'], 5, async (c) => {
	c.ret(await getString(c, c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4), 'win.ini'));
});

def(K32, ['GetPrivateProfileIntA', 'GetPrivateProfileIntW'], 4, async (c) => {
	c.ret((await getInt(c, c.arg(0), c.arg(1), c.argI(2), c.arg(3) !== 0 ? c.argStr(3) : 'win.ini')) >>> 0);
});

def(K32, ['GetProfileIntA', 'GetProfileIntW'], 3, async (c) => {
	c.ret((await getInt(c, c.arg(0), c.arg(1), c.argI(2), 'win.ini')) >>> 0);
});

async function writeString(c: CoverageCall, pSection: number, pKey: number, pValue: number, file: string): Promise<number> {
	if (pSection === 0) return 0;
	const ok = await writeValue(c, file, c.str(pSection), pKey !== 0 ? c.str(pKey) : null, pKey !== 0 && pValue !== 0 ? c.str(pValue) : null);
	return ok ? 1 : 0;
}

def(K32, ['WritePrivateProfileStringA', 'WritePrivateProfileStringW'], 4, async (c) => {
	c.ret(await writeString(c, c.arg(0), c.arg(1), c.arg(2), c.arg(3) !== 0 ? c.argStr(3) : 'win.ini'));
});

def(K32, ['WriteProfileStringA', 'WriteProfileStringW'], 3, async (c) => {
	c.ret(await writeString(c, c.arg(0), c.arg(1), c.arg(2), 'win.ini'));
});

async function getSection(c: CoverageCall, pSection: number, dst: number, nSize: number, file: string): Promise<number> {
	if (pSection === 0) return putList(c, dst, nSize, []);
	const entries = await listKeys(c, file, c.str(pSection));
	return putList(c, dst, nSize, entries.map((e) => (e.value !== '' || e.name.includes('=') ? `${e.name}=${e.value}` : e.name)));
}

def(K32, ['GetPrivateProfileSectionA', 'GetPrivateProfileSectionW'], 4, async (c) => {
	c.ret(await getSection(c, c.arg(0), c.arg(1), c.arg(2), c.arg(3) !== 0 ? c.argStr(3) : 'win.ini'));
});

def(K32, ['GetProfileSectionA', 'GetProfileSectionW'], 3, async (c) => {
	c.ret(await getSection(c, c.arg(0), c.arg(1), c.arg(2), 'win.ini'));
});

def(K32, ['GetPrivateProfileSectionNamesA', 'GetPrivateProfileSectionNamesW'], 3, async (c) => {
	c.ret(putList(c, c.arg(0), c.arg(1), await listSections(c, c.arg(2) !== 0 ? c.argStr(2) : 'win.ini')));
});

// WritePrivateProfileSection replaces the section with "key=value" strings; NULL deletes it
async function writeSection(c: CoverageCall, pSection: number, pData: number, file: string): Promise<number> {
	if (pSection === 0) return 0;
	const section = c.str(pSection);
	if (!(await writeValue(c, file, section, null, null))) return 0;
	if (pData === 0) return 1;
	const unit = c.wide ? 2 : 1;
	let off = 0;
	for (let i = 0; i < 4096; i++) {
		const s = c.str(pData + off * unit);
		if (!s) break;
		off += s.length + 1;
		const eq = s.indexOf('=');
		const key = (eq >= 0 ? s.slice(0, eq) : s).trim();
		if (!(await writeValue(c, file, section, key, eq >= 0 ? s.slice(eq + 1).trim() : ''))) return 0;
	}
	return 1;
}

def(K32, ['WritePrivateProfileSectionA', 'WritePrivateProfileSectionW'], 3, async (c) => {
	c.ret(await writeSection(c, c.arg(0), c.arg(1), c.arg(2) !== 0 ? c.argStr(2) : 'win.ini'));
});

def(K32, ['WriteProfileSectionA', 'WriteProfileSectionW'], 2, async (c) => {
	c.ret(await writeSection(c, c.arg(0), c.arg(1), 'win.ini'));
});

// structs are stored as hex bytes followed by a one-byte checksum (the low byte of their sum)
def(K32, ['GetPrivateProfileStructA', 'GetPrivateProfileStructW'], 5, async (c) => {
	const [pSection, pKey, dst, size] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (pSection === 0 || pKey === 0 || dst === 0) return c.ret(0);
	const v = await readValue(c, c.arg(4) !== 0 ? c.argStr(4) : 'win.ini', c.str(pSection), c.str(pKey));
	if (v === null || v.length !== (size + 1) * 2 || !/^[0-9a-f]+$/i.test(v)) return c.ret(0);
	let sum = 0;
	for (let i = 0; i < size; i++) {
		const b = parseInt(v.slice(i * 2, i * 2 + 2), 16);
		sum = (sum + b) & 0xff;
		c.mem.writeU8(dst + i, b);
	}
	c.ret(parseInt(v.slice(size * 2), 16) === sum ? 1 : 0);
});

def(K32, ['WritePrivateProfileStructA', 'WritePrivateProfileStructW'], 5, async (c) => {
	const [pSection, pKey, src, size] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (pSection === 0) return c.ret(0);
	let hex = '';
	let sum = 0;
	if (src !== 0) {
		for (let i = 0; i < size; i++) {
			const b = c.mem.readU8(src + i);
			sum = (sum + b) & 0xff;
			hex += b.toString(16).toUpperCase().padStart(2, '0');
		}
		hex += sum.toString(16).toUpperCase().padStart(2, '0');
	}
	const file = c.arg(4) !== 0 ? c.argStr(4) : 'win.ini';
	const ok = await writeValue(c, file, c.str(pSection), pKey !== 0 ? c.str(pKey) : null, pKey !== 0 && src !== 0 ? hex : null);
	c.ret(ok ? 1 : 0);
});

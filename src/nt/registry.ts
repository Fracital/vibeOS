// Windows Registry (HKLM, HKCU, HKCR, HKU) with Wine-format .reg persistence.

import {
	RegValueType,
	WINDOWS_VERSION_PROFILES,
	type NtFsLike,
	type RegHiveName,
	type RegValue,
	type WindowsVersionKey,
} from './types';
import { getWebView2RegistryEntries } from './x86hle/webview2';

interface RegKeyNode {
	name: string;
	subkeys: Map<string, RegKeyNode>; // lowercased key -> node
	values: Map<string, { name: string; value: RegValue }>; // lowercased name -> entry
	// content of a mounted hive that nobody has looked at yet; run once on first access
	lazy?: () => void;
}

// One key of a hive mounted with attachLazySource: its values and its subkeys, each of which
// is again a source read only when something opens it.
export interface RegLazySource {
	load(): {
		values: Array<{ name: string; value: RegValue }>;
		subkeys: Array<{ name: string; source: RegLazySource }>;
	};
}

const HIVE_ALIASES: Record<string, RegHiveName> = {
	HKLM: 'HKLM',
	HKEY_LOCAL_MACHINE: 'HKLM',
	HKCU: 'HKCU',
	HKEY_CURRENT_USER: 'HKCU',
	HKCR: 'HKCR',
	HKEY_CLASSES_ROOT: 'HKCR',
	HKU: 'HKU',
	HKEY_USERS: 'HKU',
};

const HIVE_FULL_NAMES: Record<RegHiveName, string> = {
	HKLM: 'HKEY_LOCAL_MACHINE',
	HKCU: 'HKEY_CURRENT_USER',
	HKCR: 'HKEY_CLASSES_ROOT',
	HKU: 'HKEY_USERS',
};

function makeNode(name: string): RegKeyNode {
	return { name, subkeys: new Map(), values: new Map() };
}

function escapeRegString(value: string): string {
	return value
		.replace(/\\/g, '\\\\')
		.replace(/"/g, '\\"')
		.replace(/\r/g, '\\r')
		.replace(/\n/g, '\\n');
}

function unescapeRegString(raw: string): string {
	let out = '';
	for (let i = 0; i < raw.length; i++) {
		if (raw[i] === '\\' && i + 1 < raw.length) {
			const next = raw[++i];
			if (next === 'n') out += '\n';
			else if (next === 'r') out += '\r';
			else if (next === 't') out += '\t';
			else out += next;
		} else {
			out += raw[i];
		}
	}
	return out;
}

function utf16LeEncode(str: string): Uint8Array {
	const bytes = new Uint8Array((str.length + 1) * 2);
	for (let i = 0; i < str.length; i++) {
		const code = str.charCodeAt(i);
		bytes[i * 2] = code & 0xff;
		bytes[i * 2 + 1] = (code >> 8) & 0xff;
	}
	return bytes;
}

function utf16LeDecode(bytes: Uint8Array): string {
	let out = '';
	for (let i = 0; i + 1 < bytes.length; i += 2) {
		const code = bytes[i] | (bytes[i + 1] << 8);
		if (code === 0) break;
		out += String.fromCharCode(code);
	}
	return out;
}

function encodeMultiSz(items: string[]): Uint8Array {
	const joined = items.join('\0') + '\0';
	return utf16LeEncode(joined);
}

function decodeMultiSz(bytes: Uint8Array): string[] {
	const result: string[] = [];
	let cur = '';
	for (let i = 0; i + 1 < bytes.length; i += 2) {
		const code = bytes[i] | (bytes[i + 1] << 8);
		if (code === 0) {
			if (cur.length === 0) break;
			result.push(cur);
			cur = '';
		} else {
			cur += String.fromCharCode(code);
		}
	}
	return result;
}

function bytesToHexCsv(bytes: Uint8Array): string {
	return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(',');
}

function hexCsvToBytes(csv: string): Uint8Array {
	const parts = csv
		.split(',')
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
	const out = new Uint8Array(parts.length);
	for (let i = 0; i < parts.length; i++) {
		out[i] = parseInt(parts[i], 16) & 0xff;
	}
	return out;
}

export function normalizeRegistryPath(rawPath: string): { hive: RegHiveName; segments: string[] } | null {
	let p = rawPath.trim().replace(/\//g, '\\').replace(/^\\+/, '').replace(/\\+$/, '');
	if (!p) return null;

	// Support NT kernel registry paths: \Registry\Machine\... and \Registry\User\...
	if (/^Registry\\Machine(\\|$)/i.test(p)) {
		p = 'HKLM' + p.slice('Registry\\Machine'.length);
	} else if (/^Registry\\User(\\|$)/i.test(p)) {
		p = 'HKCU' + p.slice('Registry\\User'.length);
	}

	const parts = p.split('\\').filter(Boolean);
	if (parts.length === 0) return null;
	const hive = HIVE_ALIASES[parts[0].toUpperCase()];
	if (!hive) return null;
	return { hive, segments: parts.slice(1) };
}

export function formatRegValue(value: RegValue): string {
	switch (value.type) {
		case RegValueType.REG_SZ:
			return `"${escapeRegString(value.data)}"`;
		case RegValueType.REG_EXPAND_SZ:
			return `hex(2):${bytesToHexCsv(utf16LeEncode(value.data))}`;
		case RegValueType.REG_DWORD:
			return `dword:${(value.data >>> 0).toString(16).padStart(8, '0')}`;
		case RegValueType.REG_BINARY:
			return `hex:${bytesToHexCsv(value.data)}`;
		case RegValueType.REG_MULTI_SZ:
			return `hex(7):${bytesToHexCsv(encodeMultiSz(value.data))}`;
		case RegValueType.REG_QWORD: {
			const buf = new Uint8Array(8);
			const view = new DataView(buf.buffer);
			view.setBigUint64(0, value.data, true);
			return `hex(b):${bytesToHexCsv(buf)}`;
		}
		case RegValueType.REG_NONE:
			return `hex(0):${bytesToHexCsv(value.data)}`;
	}
}

export function regTypeName(type: number): string {
	switch (type) {
		case RegValueType.REG_SZ:
			return 'REG_SZ';
		case RegValueType.REG_EXPAND_SZ:
			return 'REG_EXPAND_SZ';
		case RegValueType.REG_BINARY:
			return 'REG_BINARY';
		case RegValueType.REG_DWORD:
			return 'REG_DWORD';
		case RegValueType.REG_MULTI_SZ:
			return 'REG_MULTI_SZ';
		case RegValueType.REG_QWORD:
			return 'REG_QWORD';
		default:
			return 'REG_NONE';
	}
}

export class NtRegistry {
	private readonly prefix: string;
	private readonly hives: Record<RegHiveName, RegKeyNode>;
	private dirty = false;

	constructor(prefix = '/home/user/.wine') {
		this.prefix = prefix.replace(/\/+$/, '');
		this.hives = {
			HKLM: makeNode('HKLM'),
			HKCU: makeNode('HKCU'),
			HKCR: makeNode('HKCR'),
			HKU: makeNode('HKU'),
		};
		this.seedDefaults();
	}

	private seedDefaults(): void {
		const profile = WINDOWS_VERSION_PROFILES.win11;
		this.setValue('HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion', 'ProductName', {
			type: RegValueType.REG_SZ,
			data: profile.productName,
		});
		this.setValue('HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion', 'CurrentVersion', {
			type: RegValueType.REG_SZ,
			data: profile.currentVersion,
		});
		this.setValue('HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion', 'CurrentMajorVersionNumber', {
			type: RegValueType.REG_DWORD,
			data: profile.majorVersion,
		});
		this.setValue('HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion', 'CurrentMinorVersionNumber', {
			type: RegValueType.REG_DWORD,
			data: profile.minorVersion,
		});
		this.setValue('HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion', 'CurrentBuild', {
			type: RegValueType.REG_SZ,
			data: profile.buildNumber,
		});
		this.setValue('HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion', 'CurrentBuildNumber', {
			type: RegValueType.REG_SZ,
			data: profile.buildNumber,
		});
		this.setValue('HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion', 'EditionID', {
			type: RegValueType.REG_SZ,
			data: profile.editionId,
		});
		this.setValue('HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion', 'ReleaseId', {
			type: RegValueType.REG_SZ,
			data: profile.releaseId,
		});
		this.setValue('HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion', 'SystemRoot', {
			type: RegValueType.REG_SZ,
			data: 'C:\\Windows',
		});
		this.setValue('HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion', 'RegisteredOwner', {
			type: RegValueType.REG_SZ,
			data: 'Darcy Reed',
		});
		this.setValue('HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion', 'RegisteredOrganization', {
			type: RegValueType.REG_SZ,
			data: 'vibeOS / LiberNT',
		});
		this.setValue('HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon', 'DefaultUserName', {
			type: RegValueType.REG_SZ,
			data: 'user',
		});
		this.setValue('HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon', 'DisplayName', {
			type: RegValueType.REG_SZ,
			data: 'Darcy Reed',
		});
		const acctPicKey = 'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\AccountPicture\\Users\\S-1-5-21-1001';
		const acctPicGuestPath = 'C:\\ProgramData\\Microsoft\\User Account Pictures\\user.png';
		for (const sz of ['Image32', 'Image40', 'Image48', 'Image96', 'Image192', 'Image448']) {
			this.setValue(acctPicKey, sz, {
				type: RegValueType.REG_SZ,
				data: acctPicGuestPath,
			});
		}
		this.setValue(acctPicKey, 'DisplayName', {
			type: RegValueType.REG_SZ,
			data: 'Darcy Reed',
		});
		this.setValue(acctPicKey, 'SourceAssetUrl', {
			type: RegValueType.REG_SZ,
			data: '/electron-apps/claude/avatar.png',
		});
		this.setValue('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\AccountPicture', 'SourceId', {
			type: RegValueType.REG_SZ,
			data: acctPicGuestPath,
		});

		const envKey = 'HKLM\\System\\CurrentControlSet\\Control\\Session Manager\\Environment';
		this.setValue(envKey, 'OS', { type: RegValueType.REG_SZ, data: 'Windows_NT' });
		this.setValue(envKey, 'SystemRoot', { type: RegValueType.REG_EXPAND_SZ, data: 'C:\\Windows' });
		this.setValue(envKey, 'WINDIR', { type: RegValueType.REG_EXPAND_SZ, data: 'C:\\Windows' });
		this.setValue(envKey, 'ComSpec', {
			type: RegValueType.REG_EXPAND_SZ,
			data: 'C:\\Windows\\System32\\cmd.exe',
		});
		this.setValue(envKey, 'PATH', {
			type: RegValueType.REG_EXPAND_SZ,
			data: 'C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem',
		});
		this.setValue(envKey, 'PATHEXT', {
			type: RegValueType.REG_SZ,
			data: '.COM;.EXE;.BAT;.CMD',
		});
		this.setValue(envKey, 'TEMP', {
			type: RegValueType.REG_EXPAND_SZ,
			data: 'C:\\Users\\user\\AppData\\Local\\Temp',
		});
		this.setValue(envKey, 'TMP', {
			type: RegValueType.REG_EXPAND_SZ,
			data: 'C:\\Users\\user\\AppData\\Local\\Temp',
		});
		this.setValue(envKey, 'PROCESSOR_ARCHITECTURE', { type: RegValueType.REG_SZ, data: 'AMD64' });

		this.setValue('HKLM\\Software\\LiberNT\\Unkernel', 'KernelName', {
			type: RegValueType.REG_SZ,
			data: 'vibeOS NT Compatibility Layer',
		});
		this.setValue('HKLM\\Software\\LiberNT\\Unkernel', 'RuntimeBridge', {
			type: RegValueType.REG_SZ,
			data: 'nt-compat-ts',
		});
		this.setValue('HKLM\\Software\\LiberNT\\Unkernel', 'Architecture', {
			type: RegValueType.REG_SZ,
			data: 'TypeScript-NT',
		});

		this.setValue('HKCU\\Environment', 'USERPROFILE', { type: RegValueType.REG_SZ, data: 'C:\\Users\\user' });
		this.setValue('HKCU\\Environment', 'TEMP', {
			type: RegValueType.REG_EXPAND_SZ,
			data: 'C:\\Users\\user\\AppData\\Local\\Temp',
		});
		this.setValue('HKCU\\Environment', 'TMP', {
			type: RegValueType.REG_EXPAND_SZ,
			data: 'C:\\Users\\user\\AppData\\Local\\Temp',
		});
		this.setValue('HKCU\\Software\\Wine', 'Version', { type: RegValueType.REG_SZ, data: 'win11' });
		// Pre-seed DxDiag WHQL check preference so dxdiag.exe does not block on a first-run prompt.
		this.setValue('HKCU\\Software\\Microsoft\\DirectX Diagnostic Tool', 'Allow WHQL Checks', {
			type: RegValueType.REG_DWORD,
			data: 0,
		});
		// Pre-seed standard Windows audio/multimedia, shell folders, and Audacity/wxWidgets registry keys.
		this.setValue('HKCU\\Software\\Audacity\\Audacity', 'Initialized', {
			type: RegValueType.REG_DWORD,
			data: 1,
		});
		this.setValue('HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Drivers32', 'wave', {
			type: RegValueType.REG_SZ,
			data: 'wdmaud.drv',
		});
		this.setValue('HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Drivers32', 'mixer', {
			type: RegValueType.REG_SZ,
			data: 'wdmaud.drv',
		});
		this.setValue('HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Drivers32', 'midi', {
			type: RegValueType.REG_SZ,
			data: 'wdmaud.drv',
		});
		this.setValue('HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Drivers32', 'aux', {
			type: RegValueType.REG_SZ,
			data: 'wdmaud.drv',
		});
		this.setValue('HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Multimedia\\Audio', 'DefaultPlayback', {
			type: RegValueType.REG_SZ,
			data: 'Speakers (vibeOS Audio)',
		});
		this.setValue('HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Multimedia\\Audio', 'DefaultCapture', {
			type: RegValueType.REG_SZ,
			data: 'Microphone (vibeOS Audio)',
		});
		const shellFoldersKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Shell Folders';
		this.setValue(shellFoldersKey, 'AppData', {
			type: RegValueType.REG_SZ,
			data: 'C:\\Users\\user\\AppData\\Roaming',
		});
		this.setValue(shellFoldersKey, 'Local AppData', {
			type: RegValueType.REG_SZ,
			data: 'C:\\Users\\user\\AppData\\Local',
		});
		this.setValue(shellFoldersKey, 'Personal', {
			type: RegValueType.REG_SZ,
			data: 'C:\\Users\\user\\Documents',
		});
		this.setValue(shellFoldersKey, 'Desktop', {
			type: RegValueType.REG_SZ,
			data: 'C:\\Users\\user\\Desktop',
		});
		const userShellFoldersKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders';
		this.setValue(userShellFoldersKey, 'AppData', {
			type: RegValueType.REG_EXPAND_SZ,
			data: '%USERPROFILE%\\AppData\\Roaming',
		});
		this.setValue(userShellFoldersKey, 'Local AppData', {
			type: RegValueType.REG_EXPAND_SZ,
			data: '%USERPROFILE%\\AppData\\Local',
		});
		this.setValue(userShellFoldersKey, 'Personal', {
			type: RegValueType.REG_EXPAND_SZ,
			data: '%USERPROFILE%\\Documents',
		});
		this.setValue(userShellFoldersKey, 'Desktop', {
			type: RegValueType.REG_EXPAND_SZ,
			data: '%USERPROFILE%\\Desktop',
		});
		this.setValue('HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Shell Folders', 'Common AppData', {
			type: RegValueType.REG_SZ,
			data: 'C:\\ProgramData',
		});

		this.setValue('HKCR\\.txt', '', { type: RegValueType.REG_SZ, data: 'txtfile' });
		this.setValue('HKCR\\txtfile\\shell\\open\\command', '', {
			type: RegValueType.REG_EXPAND_SZ,
			data: 'C:\\Windows\\System32\\notepad.exe "%1"',
		});
		this.setValue('HKCR\\.exe', '', { type: RegValueType.REG_SZ, data: 'exefile' });
		this.setValue('HKCR\\exefile\\shell\\open\\command', '', {
			type: RegValueType.REG_SZ,
			data: '"%1" %*',
		});
		this.setValue('HKCR\\.com', '', { type: RegValueType.REG_SZ, data: 'comfile' });
		this.setValue('HKCR\\comfile\\shell\\open\\command', '', {
			type: RegValueType.REG_SZ,
			data: '"%1" %*',
		});
		this.setValue('HKCR\\.bat', '', { type: RegValueType.REG_SZ, data: 'batfile' });
		this.setValue('HKCR\\batfile\\shell\\open\\command', '', {
			type: RegValueType.REG_SZ,
			data: '"%1" %*',
		});
		this.setValue('HKCR\\batfile\\shell\\edit\\command', '', {
			type: RegValueType.REG_EXPAND_SZ,
			data: 'C:\\Windows\\System32\\notepad.exe "%1"',
		});
		this.setValue('HKCR\\.cmd', '', { type: RegValueType.REG_SZ, data: 'cmdfile' });
		this.setValue('HKCR\\cmdfile\\shell\\open\\command', '', {
			type: RegValueType.REG_SZ,
			data: '"%1" %*',
		});
		this.setValue('HKCR\\cmdfile\\shell\\edit\\command', '', {
			type: RegValueType.REG_EXPAND_SZ,
			data: 'C:\\Windows\\System32\\notepad.exe "%1"',
		});
		this.setValue('HKCR\\.reg', '', { type: RegValueType.REG_SZ, data: 'regfile' });
		this.setValue('HKCR\\regfile\\shell\\open\\command', '', {
			type: RegValueType.REG_EXPAND_SZ,
			data: 'regedit.exe "%1"',
		});
		this.setValue('HKCR\\regfile\\shell\\edit\\command', '', {
			type: RegValueType.REG_EXPAND_SZ,
			data: 'C:\\Windows\\System32\\notepad.exe "%1"',
		});
		this.setValue('HKCR\\.bmp', '', { type: RegValueType.REG_SZ, data: 'Paint.Picture' });
		this.setValue('HKCR\\Paint.Picture\\shell\\open\\command', '', {
			type: RegValueType.REG_EXPAND_SZ,
			data: 'C:\\Windows\\System32\\mspaint.exe "%1"',
		});
		this.setValue('HKCR\\.rtf', '', { type: RegValueType.REG_SZ, data: 'rtffile' });
		this.setValue('HKCR\\rtffile\\shell\\open\\command', '', {
			type: RegValueType.REG_EXPAND_SZ,
			data: 'C:\\Windows\\System32\\wordpad.exe "%1"',
		});

		for (const entry of getWebView2RegistryEntries()) {
			const fullKey = `${entry.root}\\${entry.subKey}`;
			this.setValue(fullKey, 'pv', { type: RegValueType.REG_SZ, data: entry.values.pv });
			this.setValue(fullKey, 'name', { type: RegValueType.REG_SZ, data: entry.values.name });
			this.setValue(fullKey, 'location', { type: RegValueType.REG_SZ, data: entry.values.location });
		}
		this.dirty = false;
	}

	private materialize(node: RegKeyNode): void {
		const load = node.lazy;
		if (load === undefined) return;
		node.lazy = undefined;
		load();
	}

	// Mounts a hive (or one key of it) at rawPath without reading it: each key's values and
	// subkeys are read from the source the first time a lookup passes through that key. A Windows
	// 7 SOFTWARE hive has 79,000 keys and 119,000 values; parsing all of them took 635 ms in Node
	// on every launch, while an app reads a few hundred.
	attachLazySource(rawPath: string, source: RegLazySource): boolean {
		const wasDirty = this.dirty;
		const res = this.ensureNode(rawPath);
		this.dirty = wasDirty;
		if (!res) return false;
		this.chainLazy(res.node, source);
		return true;
	}

	// sources stack: an earlier mount (or the seeded defaults) applies first, a later one overrides
	private chainLazy(node: RegKeyNode, source: RegLazySource): void {
		const prev = node.lazy;
		node.lazy = () => {
			if (prev) prev();
			const data = source.load();
			for (const v of data.values) node.values.set(v.name.toLowerCase(), { name: v.name, value: v.value });
			for (const sk of data.subkeys) {
				if (!sk.name) continue;
				const key = sk.name.toLowerCase();
				let child = node.subkeys.get(key);
				if (!child) {
					child = makeNode(sk.name);
					node.subkeys.set(key, child);
				}
				this.chainLazy(child, sk.source);
			}
		};
	}

	private findNode(rawPath: string): RegKeyNode | null {
		const parsed = normalizeRegistryPath(rawPath);
		if (!parsed) return null;
		let node = this.hives[parsed.hive];
		for (const seg of parsed.segments) {
			this.materialize(node);
			const next = node.subkeys.get(seg.toLowerCase());
			if (!next) return null;
			node = next;
		}
		this.materialize(node);
		return node;
	}

	private ensureNode(rawPath: string): { node: RegKeyNode; created: boolean } | null {
		const parsed = normalizeRegistryPath(rawPath);
		if (!parsed) return null;
		let node = this.hives[parsed.hive];
		let created = false;
		for (const seg of parsed.segments) {
			this.materialize(node);
			const key = seg.toLowerCase();
			let next = node.subkeys.get(key);
			if (!next) {
				next = makeNode(seg);
				node.subkeys.set(key, next);
				created = true;
				this.dirty = true;
			}
			node = next;
		}
		this.materialize(node);
		return { node, created };
	}

	hasKey(rawPath: string): boolean {
		return this.findNode(rawPath) !== null;
	}

	createKey(rawPath: string): { created: boolean } | null {
		const res = this.ensureNode(rawPath);
		return res ? { created: res.created } : null;
	}

	deleteKey(rawPath: string): boolean {
		const parsed = normalizeRegistryPath(rawPath);
		if (!parsed || parsed.segments.length === 0) return false;
		let parent = this.hives[parsed.hive];
		for (let i = 0; i < parsed.segments.length - 1; i++) {
			this.materialize(parent);
			const next = parent.subkeys.get(parsed.segments[i].toLowerCase());
			if (!next) return false;
			parent = next;
		}
		this.materialize(parent);
		const target = parsed.segments[parsed.segments.length - 1].toLowerCase();
		const deleted = parent.subkeys.delete(target);
		if (deleted) this.dirty = true;
		return deleted;
	}

	queryValue(rawPath: string, valueName: string): RegValue | null {
		const node = this.findNode(rawPath);
		if (!node) return null;
		const entry = node.values.get(valueName.toLowerCase());
		return entry ? entry.value : null;
	}

	queryString(rawPath: string, valueName: string, fallback = ''): string {
		const val = this.queryValue(rawPath, valueName);
		if (!val) return fallback;
		if (val.type === RegValueType.REG_SZ || val.type === RegValueType.REG_EXPAND_SZ) {
			return val.data;
		}
		if (val.type === RegValueType.REG_DWORD) return String(val.data);
		if (val.type === RegValueType.REG_QWORD) return val.data.toString();
		return fallback;
	}

	setValue(rawPath: string, valueName: string, value: RegValue): boolean {
		const res = this.ensureNode(rawPath);
		if (!res) return false;
		res.node.values.set(valueName.toLowerCase(), { name: valueName, value });
		this.dirty = true;
		return true;
	}

	deleteValue(rawPath: string, valueName: string): boolean {
		const node = this.findNode(rawPath);
		if (!node) return false;
		const deleted = node.values.delete(valueName.toLowerCase());
		if (deleted) this.dirty = true;
		return deleted;
	}

	enumSubKeys(rawPath: string): string[] | null {
		const node = this.findNode(rawPath);
		if (!node) return null;
		return [...node.subkeys.values()].map((n) => n.name).sort((a, b) => a.localeCompare(b));
	}

	enumValues(rawPath: string): Array<{ name: string; value: RegValue }> | null {
		const node = this.findNode(rawPath);
		if (!node) return null;
		return [...node.values.values()].sort((a, b) => a.name.localeCompare(b.name));
	}

	setWindowsVersion(versionKey: WindowsVersionKey): void {
		const profile = WINDOWS_VERSION_PROFILES[versionKey];
		const cv = 'HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion';
		this.setValue(cv, 'ProductName', { type: RegValueType.REG_SZ, data: profile.productName });
		this.setValue(cv, 'CurrentVersion', { type: RegValueType.REG_SZ, data: profile.currentVersion });
		this.setValue(cv, 'CurrentMajorVersionNumber', {
			type: RegValueType.REG_DWORD,
			data: profile.majorVersion,
		});
		this.setValue(cv, 'CurrentMinorVersionNumber', {
			type: RegValueType.REG_DWORD,
			data: profile.minorVersion,
		});
		this.setValue(cv, 'CurrentBuild', { type: RegValueType.REG_SZ, data: profile.buildNumber });
		this.setValue(cv, 'CurrentBuildNumber', { type: RegValueType.REG_SZ, data: profile.buildNumber });
		this.setValue(cv, 'CSDVersion', { type: RegValueType.REG_SZ, data: profile.csdVersion });
		this.setValue(cv, 'EditionID', { type: RegValueType.REG_SZ, data: profile.editionId });
		this.setValue(cv, 'ReleaseId', { type: RegValueType.REG_SZ, data: profile.releaseId });
		this.setValue('HKCU\\Software\\Wine', 'Version', { type: RegValueType.REG_SZ, data: versionKey });
	}

	getWindowsVersionKey(): WindowsVersionKey {
		const v = this.queryString('HKCU\\Software\\Wine', 'Version', 'win11').toLowerCase();
		if (v === 'win11' || v === 'win10' || v === 'win7' || v === 'winxp') return v;
		return 'win11';
	}

	private serializeHiveTree(
		hive: RegHiveName,
		node: RegKeyNode,
		prefixSegments: string[],
		lines: string[],
		wineFormat: boolean,
	): void {
		// save() writes only what was read or changed: keys still pending in a mounted hive are
		// in the hive already. A reg export asks for everything, so it reads them in.
		if (!wineFormat) this.materialize(node);
		if (prefixSegments.length > 0) {
			const section = wineFormat
				? `[${prefixSegments.join('\\\\')}] ${Math.floor(Date.now() / 1000)}`
				: `[${HIVE_FULL_NAMES[hive]}\\${prefixSegments.join('\\')}]`;
			lines.push(section);
			for (const { name, value } of [...node.values.values()].sort((a, b) => a.name.localeCompare(b.name))) {
				const keyPart = name === '' ? '@' : `"${escapeRegString(name)}"`;
				lines.push(`${keyPart}=${formatRegValue(value)}`);
			}
			lines.push('');
		}
		for (const sub of [...node.subkeys.values()].sort((a, b) => a.name.localeCompare(b.name))) {
			this.serializeHiveTree(hive, sub, [...prefixSegments, sub.name], lines, wineFormat);
		}
	}

	serializeWineRegFile(hive: 'HKLM' | 'HKCU'): string {
		const lines = ['WINE REGISTRY Version 2', `;; All keys relative to ${HIVE_FULL_NAMES[hive]}`, ''];
		this.serializeHiveTree(hive, this.hives[hive], [], lines, true);
		return lines.join('\n');
	}

	exportRegText(rootPath?: string): string {
		const lines = ['Windows Registry Editor Version 5.00', ''];
		if (!rootPath) {
			for (const hive of ['HKLM', 'HKCU', 'HKCR', 'HKU'] as RegHiveName[]) {
				this.serializeHiveTree(hive, this.hives[hive], [], lines, false);
			}
			return lines.join('\n');
		}
		const parsed = normalizeRegistryPath(rootPath);
		if (!parsed) return lines.join('\n');
		const node = this.findNode(rootPath);
		if (!node) return lines.join('\n');
		this.serializeHiveTree(parsed.hive, node, parsed.segments, lines, false);
		return lines.join('\n');
	}

	importRegText(text: string, defaultHive?: RegHiveName): number {
		const rawLines = text.replace(/\r\n/g, '\n').split('\n');
		// Join backslash-continued lines
		const lines: string[] = [];
		for (let i = 0; i < rawLines.length; i++) {
			let line = rawLines[i];
			while (line.endsWith('\\') && i + 1 < rawLines.length) {
				line = line.slice(0, -1) + rawLines[++i].trimStart();
			}
			lines.push(line);
		}

		let currentKey: string | null = null;
		let count = 0;
		for (const raw of lines) {
			const line = raw.trim();
			if (!line || line.startsWith(';') || line.startsWith('WINE REGISTRY') || line.startsWith('Windows Registry Editor')) {
				continue;
			}
			if (line.startsWith('[')) {
				const closeIdx = line.indexOf(']');
				if (closeIdx < 0) continue;
				const header = line.slice(1, closeIdx).replace(/\\\\/g, '\\');
				if (header.startsWith('-')) {
					const target = defaultHive ? `${defaultHive}\\${header.slice(1)}` : header.slice(1);
					this.deleteKey(target);
					currentKey = null;
					continue;
				}
				const parsed = normalizeRegistryPath(header);
				if (parsed) {
					currentKey = `${parsed.hive}\\${parsed.segments.join('\\')}`;
				} else if (defaultHive) {
					currentKey = `${defaultHive}\\${header}`;
				} else {
					currentKey = null;
				}
				if (currentKey) {
					this.createKey(currentKey);
				}
				continue;
			}
			if (!currentKey) continue;

			let valueName: string;
			let rhs: string;
			if (line.startsWith('@=')) {
				valueName = '';
				rhs = line.slice(2).trim();
			} else if (line.startsWith('"')) {
				let endQuote = 1;
				while (endQuote < line.length) {
					if (line[endQuote] === '\\') {
						endQuote += 2;
						continue;
					}
					if (line[endQuote] === '"') break;
					endQuote++;
				}
				const eqIdx = line.indexOf('=', endQuote + 1);
				if (eqIdx < 0) continue;
				valueName = unescapeRegString(line.slice(1, endQuote));
				rhs = line.slice(eqIdx + 1).trim();
			} else {
				continue;
			}

			if (rhs === '-') {
				this.deleteValue(currentKey, valueName);
				continue;
			}

			const parsedVal = parseRegValueLiteral(rhs);
			if (parsedVal) {
				this.setValue(currentKey, valueName, parsedVal);
				count++;
			}
		}
		return count;
	}

	async load(fs: NtFsLike): Promise<void> {
		const sysPath = `${this.prefix}/system.reg`;
		const usrPath = `${this.prefix}/user.reg`;
		if (await fs.exists(sysPath)) {
			const text = await fs.readFile(sysPath);
			this.importRegText(text, 'HKLM');
		}
		if (await fs.exists(usrPath)) {
			const text = await fs.readFile(usrPath);
			this.importRegText(text, 'HKCU');
		}
		this.dirty = false;
	}

	async save(fs: NtFsLike, force = false): Promise<void> {
		if (!this.dirty && !force) {
			const sysExists = await fs.exists(`${this.prefix}/system.reg`);
			const usrExists = await fs.exists(`${this.prefix}/user.reg`);
			if (sysExists && usrExists) return;
		}
		if (!(await fs.exists(this.prefix))) {
			await fs.mkdir(this.prefix, { recursive: true });
		}
		await fs.writeFile(`${this.prefix}/system.reg`, this.serializeWineRegFile('HKLM'));
		await fs.writeFile(`${this.prefix}/user.reg`, this.serializeWineRegFile('HKCU'));
		this.dirty = false;
	}
}

function parseRegValueLiteral(rhs: string): RegValue | null {
	if (rhs.startsWith('"') && rhs.endsWith('"') && rhs.length >= 2) {
		return { type: RegValueType.REG_SZ, data: unescapeRegString(rhs.slice(1, -1)) };
	}
	if (rhs.startsWith('dword:')) {
		const num = parseInt(rhs.slice('dword:'.length), 16);
		return { type: RegValueType.REG_DWORD, data: Number.isFinite(num) ? num >>> 0 : 0 };
	}
	if (rhs.startsWith('hex(2):')) {
		const bytes = hexCsvToBytes(rhs.slice('hex(2):'.length));
		return { type: RegValueType.REG_EXPAND_SZ, data: utf16LeDecode(bytes) };
	}
	if (rhs.startsWith('hex(7):')) {
		const bytes = hexCsvToBytes(rhs.slice('hex(7):'.length));
		return { type: RegValueType.REG_MULTI_SZ, data: decodeMultiSz(bytes) };
	}
	if (rhs.startsWith('hex(b):')) {
		const bytes = hexCsvToBytes(rhs.slice('hex(b):'.length));
		const buf = new Uint8Array(8);
		buf.set(bytes.subarray(0, 8));
		const view = new DataView(buf.buffer);
		return { type: RegValueType.REG_QWORD, data: view.getBigUint64(0, true) };
	}
	if (rhs.startsWith('hex:')) {
		return { type: RegValueType.REG_BINARY, data: hexCsvToBytes(rhs.slice('hex:'.length)) };
	}
	if (rhs.startsWith('hex(0):')) {
		return { type: RegValueType.REG_NONE, data: hexCsvToBytes(rhs.slice('hex(0):'.length)) };
	}
	return null;
}

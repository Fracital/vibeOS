// Reads the SYSTEM hive the way the NT boot loader does before the kernel runs: picks the
// control set from Select\Default (and writes it to Select\Current in the in-memory image the
// kernel receives), names the NLS tables and the OEM HAL font, and builds the boot driver list
// (Start=0 services plus the boot file system) in ServiceGroupOrder and GroupOrderList tag
// order. Works on the raw regf image without parsing the whole hive, so a 2 MB XP hive costs a
// few dozen cell reads.

const HBIN_BASE = 0x1000;
const REG_SZ = 1;
const REG_EXPAND_SZ = 2;
const REG_BINARY = 3;
const REG_DWORD = 4;
const REG_MULTI_SZ = 7;

// tag values a driver without a GroupOrderList position sorts with
const LOAD_LAST = 0xffffffff;
const LOAD_NEXT_TO_LAST = 0xfffffffe;

export interface HiveValue {
	type: number;
	data: Uint8Array;
	// byte offset of the value data in the hive image (inline DWORDs point into the vk cell)
	dataOffset: number;
}

export interface BootDriverEntry {
	serviceName: string;
	// ImagePath as stored (REG_EXPAND_SZ bytes including the terminating NUL), or the default
	// System32\Drivers\<service>.sys when the value is absent
	filePath: string;
	filePathBytes: number;
	registryPath: string;
	group: string;
	tag: number;
	errorControl: number;
}

export interface NlsFileNames {
	ansi: string | null;
	oem: string | null;
	caseTable: string | null;
	oemHalFont: string | null;
}

export class BootHive {
	readonly bytes: Uint8Array;
	private readonly view: DataView;
	readonly rootCell: number;

	constructor(bytes: Uint8Array) {
		this.bytes = bytes;
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		if (bytes.byteLength < HBIN_BASE + 32 || this.view.getUint32(0, true) !== 0x66676572) {
			throw new Error('SYSTEM hive has no regf header');
		}
		this.rootCell = this.view.getUint32(0x24, true);
	}

	// sequence numbers differ when the hive was being written at power-off; the kernel then
	// needs SYSTEM.LOG, which this loader does not replay
	get isDirty(): boolean {
		return this.view.getUint32(4, true) !== this.view.getUint32(8, true);
	}

	private cell(offset: number): number {
		const abs = HBIN_BASE + offset + 4;
		if (offset < 0 || abs + 4 > this.bytes.byteLength) throw new Error(`hive cell 0x${offset.toString(16)} out of range`);
		return abs;
	}

	private sig(abs: number): string {
		return String.fromCharCode(this.bytes[abs], this.bytes[abs + 1]);
	}

	keyName(nk: number): string {
		const a = this.cell(nk);
		const len = this.view.getUint16(a + 0x48, true);
		const flags = this.view.getUint16(a + 2, true);
		let s = '';
		if (flags & 0x20) {
			for (let i = 0; i < len; i++) s += String.fromCharCode(this.bytes[a + 0x4c + i]);
		} else {
			for (let i = 0; i + 1 < len; i += 2) s += String.fromCharCode(this.view.getUint16(a + 0x4c + i, true));
		}
		return s;
	}

	subkeys(nk: number): number[] {
		const a = this.cell(nk);
		if (this.sig(a) !== 'nk') throw new Error(`hive cell 0x${nk.toString(16)} is not a key`);
		const count = this.view.getUint32(a + 0x14, true);
		if (count === 0) return [];
		const out: number[] = [];
		this.collectList(this.view.getUint32(a + 0x1c, true), out, 0);
		return out;
	}

	private collectList(list: number, out: number[], depth: number): void {
		if (depth > 2) return;
		const a = this.cell(list);
		const kind = this.sig(a);
		const n = this.view.getUint16(a + 2, true);
		if (kind === 'lf' || kind === 'lh') {
			for (let i = 0; i < n; i++) out.push(this.view.getUint32(a + 4 + i * 8, true));
		} else if (kind === 'li') {
			for (let i = 0; i < n; i++) out.push(this.view.getUint32(a + 4 + i * 4, true));
		} else if (kind === 'ri') {
			for (let i = 0; i < n; i++) this.collectList(this.view.getUint32(a + 4 + i * 4, true), out, depth + 1);
		}
	}

	subkey(nk: number, name: string): number {
		const low = name.toLowerCase();
		for (const k of this.subkeys(nk)) {
			if (this.keyName(k).toLowerCase() === low) return k;
		}
		return -1;
	}

	path(nk: number, ...names: string[]): number {
		let cur = nk;
		for (const n of names) {
			if (cur < 0) return -1;
			cur = this.subkey(cur, n);
		}
		return cur;
	}

	value(nk: number, name: string): HiveValue | null {
		if (nk < 0) return null;
		const a = this.cell(nk);
		const count = this.view.getUint32(a + 0x24, true);
		if (count === 0) return null;
		const list = this.cell(this.view.getUint32(a + 0x28, true));
		const low = name.toLowerCase();
		for (let i = 0; i < count; i++) {
			const vk = this.cell(this.view.getUint32(list + i * 4, true));
			if (this.sig(vk) !== 'vk') continue;
			const nameLen = this.view.getUint16(vk + 2, true);
			const flags = this.view.getUint16(vk + 0x10, true);
			let vname = '';
			if (flags & 1) {
				for (let j = 0; j < nameLen; j++) vname += String.fromCharCode(this.bytes[vk + 0x14 + j]);
			} else {
				for (let j = 0; j + 1 < nameLen; j += 2) vname += String.fromCharCode(this.view.getUint16(vk + 0x14 + j, true));
			}
			if (vname.toLowerCase() !== low) continue;
			const rawLen = this.view.getUint32(vk + 4, true);
			const type = this.view.getUint32(vk + 0x0c, true);
			if (rawLen & 0x80000000) {
				const len = Math.min(4, rawLen & 0x7fffffff);
				return { type, data: this.bytes.subarray(vk + 8, vk + 8 + len), dataOffset: vk + 8 };
			}
			const d = this.cell(this.view.getUint32(vk + 8, true));
			if (this.sig(d) === 'db' && rawLen > 16344) return null;
			return { type, data: this.bytes.subarray(d, d + rawLen), dataOffset: d };
		}
		return null;
	}
}

export function hiveString(v: HiveValue | null): string | null {
	if (!v || (v.type !== REG_SZ && v.type !== REG_EXPAND_SZ)) return null;
	let s = '';
	for (let i = 0; i + 1 < v.data.byteLength; i += 2) {
		const c = v.data[i] | (v.data[i + 1] << 8);
		if (c === 0) break;
		s += String.fromCharCode(c);
	}
	return s;
}

export function hiveDword(v: HiveValue | null): number | null {
	if (!v || v.data.byteLength < 4 || (v.type !== REG_DWORD && v.type !== REG_BINARY)) return null;
	return (v.data[0] | (v.data[1] << 8) | (v.data[2] << 16) | (v.data[3] << 24)) >>> 0;
}

function hiveMultiSz(v: HiveValue | null): string[] {
	if (!v || v.type !== REG_MULTI_SZ) return [];
	const out: string[] = [];
	let cur = '';
	for (let i = 0; i + 1 < v.data.byteLength; i += 2) {
		const c = v.data[i] | (v.data[i + 1] << 8);
		if (c === 0) {
			if (cur.length === 0) break;
			out.push(cur);
			cur = '';
		} else {
			cur += String.fromCharCode(c);
		}
	}
	if (cur.length > 0) out.push(cur);
	return out;
}

// Select\Default names the control set a normal boot uses; the loader also copies it into
// Select\Current so CurrentControlSet resolves before the kernel's own CmpFindControlSet runs.
export function selectControlSet(hive: BootHive): number {
	const select = hive.subkey(hive.rootCell, 'Select');
	if (select < 0) throw new Error('SYSTEM hive has no Select key');
	const def = hive.value(select, 'Default');
	const index = hiveDword(def);
	if (index == null || index < 1 || index > 999) throw new Error('Select\\Default is not a control set number');
	const cs = hive.subkey(hive.rootCell, `ControlSet${String(index).padStart(3, '0')}`);
	if (cs < 0) throw new Error(`SYSTEM hive has no ControlSet${String(index).padStart(3, '0')}`);
	const cur = hive.value(select, 'Current');
	if (cur && cur.type === REG_DWORD && cur.data.byteLength >= 4) {
		new DataView(hive.bytes.buffer, hive.bytes.byteOffset).setUint32(cur.dataOffset, index, true);
	}
	return cs;
}

// Legacy serial/InPort/bus mouse enumerators and Windows Update services disabled in the
// in-memory SYSTEM hive at boot so NT never probes COM1/0x23C or prompts for missing drivers.
export const BOOT_HIVE_DISABLED_DRIVER_SERVICES = [
	'serenum',
	'sermouse',
	'inport',
	'busmouse',
	'wuauserv',
] as const;

// Background boot-thrashing services disabled (Start = 4) in the in-memory SYSTEM hive.
export const BOOT_HIVE_PARALLEL_DISABLED_SERVICES = [
	'WSearch',
	'SysMain',
	'DiagTrack',
	'dmwappushservice',
	'BITS',
	'MapsBroker',
	'DoSvc',
] as const;

export interface ZeroPopupHardwareKeySpec {
	hive: 'SYSTEM' | 'SOFTWARE' | 'HKCU';
	fullPath: string;
	path: readonly string[];
	value: string;
	data: number;
}

// SYSTEM hive (relative to ControlSet) keys that suppress PlugPlay UI prompts.
export const ZERO_POPUP_SYSTEM_DWORDS: ReadonlyArray<ZeroPopupHardwareKeySpec> = [
	{
		hive: 'SYSTEM',
		fullPath: 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\PlugPlay\\Parameters\\SuppressUI',
		path: ['Services', 'PlugPlay', 'Parameters'],
		value: 'SuppressUI',
		data: 1,
	},
];

// SOFTWARE hive keys that eliminate the Found New Hardware Wizard and driver-search
// prompts across Windows 2000, XP, 2003, Vista, 7, 8.1, 10, and 11.
export const ZERO_POPUP_SOFTWARE_DWORDS: ReadonlyArray<ZeroPopupHardwareKeySpec> = [
	{
		hive: 'SOFTWARE',
		fullPath: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\DeviceInstall\\Settings\\SuppressNewHWUI',
		path: ['Policies', 'Microsoft', 'Windows', 'DeviceInstall', 'Settings'],
		value: 'SuppressNewHWUI',
		data: 1,
	},
	{
		hive: 'SOFTWARE',
		fullPath: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\DeviceInstall\\Settings\\SuppressNewHWUINotification',
		path: ['Policies', 'Microsoft', 'Windows', 'DeviceInstall', 'Settings'],
		value: 'SuppressNewHWUINotification',
		data: 1,
	},
	{
		hive: 'SOFTWARE',
		fullPath: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\DeviceInstall\\Settings\\DisableSendGenericDriverNotFoundToWER',
		path: ['Policies', 'Microsoft', 'Windows', 'DeviceInstall', 'Settings'],
		value: 'DisableSendGenericDriverNotFoundToWER',
		data: 1,
	},
	{
		hive: 'SOFTWARE',
		fullPath: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\DeviceInstaller\\DisableNewHardwareWizard',
		path: ['Microsoft', 'Windows', 'CurrentVersion', 'DeviceInstaller'],
		value: 'DisableNewHardwareWizard',
		data: 1,
	},
	{
		hive: 'SOFTWARE',
		fullPath: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer\\NoNewHardwareWizard',
		path: ['Microsoft', 'Windows', 'CurrentVersion', 'Policies', 'Explorer'],
		value: 'NoNewHardwareWizard',
		data: 1,
	},
	{
		hive: 'SOFTWARE',
		fullPath: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\DriverSearching\\DontSearchFloppies',
		path: ['Policies', 'Microsoft', 'Windows', 'DriverSearching'],
		value: 'DontSearchFloppies',
		data: 1,
	},
	{
		hive: 'SOFTWARE',
		fullPath: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\DriverSearching\\DontSearchCDs',
		path: ['Policies', 'Microsoft', 'Windows', 'DriverSearching'],
		value: 'DontSearchCDs',
		data: 1,
	},
	{
		hive: 'SOFTWARE',
		fullPath: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\DriverSearching\\DontSearchWindowsUpdate',
		path: ['Policies', 'Microsoft', 'Windows', 'DriverSearching'],
		value: 'DontSearchWindowsUpdate',
		data: 1,
	},
	{
		hive: 'SOFTWARE',
		fullPath: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\DriverSearching\\DontPromptForWindowsUpdate',
		path: ['Policies', 'Microsoft', 'Windows', 'DriverSearching'],
		value: 'DontPromptForWindowsUpdate',
		data: 1,
	},
	{
		hive: 'SOFTWARE',
		fullPath: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\DriverSearching\\SearchOrderConfig',
		path: ['Policies', 'Microsoft', 'Windows', 'DriverSearching'],
		value: 'SearchOrderConfig',
		data: 0,
	},
	{
		hive: 'SOFTWARE',
		fullPath: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\DriverSearching\\SearchOrderConfig',
		path: ['Microsoft', 'Windows', 'CurrentVersion', 'DriverSearching'],
		value: 'SearchOrderConfig',
		data: 0,
	},
];

// HKCU (NTUSER.DAT) keys that disable taskbar hardware / tray balloon notifications.
export const ZERO_POPUP_USER_DWORDS: ReadonlyArray<ZeroPopupHardwareKeySpec> = [
	{
		hive: 'HKCU',
		fullPath: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced\\EnableBalloonTips',
		path: ['Software', 'Microsoft', 'Windows', 'CurrentVersion', 'Explorer', 'Advanced'],
		value: 'EnableBalloonTips',
		data: 0,
	},
];

export const ZERO_POPUP_HARDWARE_KEYS: ReadonlyArray<ZeroPopupHardwareKeySpec> = [
	...ZERO_POPUP_SYSTEM_DWORDS,
	...ZERO_POPUP_SOFTWARE_DWORDS,
	...ZERO_POPUP_USER_DWORDS,
];

export interface ParallelStartupBootHiveResult {
	disabledServices: string[];
	bootExecuteCleared: boolean;
	tunedKeys: string[];
}

export function setBootHiveDword(hive: BootHive, nk: number, valueName: string, value: number): boolean {
	if (nk < 0) return false;
	const v = hive.value(nk, valueName);
	if (!v || v.type !== REG_DWORD || v.data.byteLength < 4) return false;
	new DataView(hive.bytes.buffer, hive.bytes.byteOffset).setUint32(v.dataOffset, value >>> 0, true);
	return true;
}

export function setBootHiveString(hive: BootHive, nk: number, valueName: string, value: string): boolean {
	if (nk < 0) return false;
	const v = hive.value(nk, valueName);
	if (!v || (v.type !== REG_SZ && v.type !== REG_EXPAND_SZ)) return false;
	const needed = (value.length + 1) * 2;
	if (needed > v.data.byteLength) return false;
	hive.bytes.fill(0, v.dataOffset, v.dataOffset + v.data.byteLength);
	for (let i = 0; i < value.length; i++) {
		const c = value.charCodeAt(i);
		hive.bytes[v.dataOffset + i * 2] = c & 0xff;
		hive.bytes[v.dataOffset + i * 2 + 1] = (c >>> 8) & 0xff;
	}
	return true;
}

export function clearBootHiveMultiSz(hive: BootHive, nk: number, valueName: string): boolean {
	if (nk < 0) return false;
	const v = hive.value(nk, valueName);
	if (!v || (v.type !== REG_MULTI_SZ && v.type !== REG_SZ && v.type !== REG_EXPAND_SZ)) return false;
	hive.bytes.fill(0, v.dataOffset, v.dataOffset + v.data.byteLength);
	return true;
}

export function suppressBootHiveDriverPopups(hive: BootHive, controlSet: number): string[] {
	const services = hive.subkey(controlSet, 'Services');
	if (services < 0) return [];
	const disabled: string[] = [];
	for (const name of BOOT_HIVE_DISABLED_DRIVER_SERVICES) {
		const svc = hive.subkey(services, name);
		if (svc >= 0 && setBootHiveDword(hive, svc, 'Start', 4)) {
			disabled.push(name);
		}
	}
	return disabled;
}

// Apply all in-memory SYSTEM hive parallel-startup and zero-delay boot unlocks before
// KiSystemStartup receives the hive image.
export function applyParallelStartupBootHive(
	hive: BootHive,
	controlSet: number,
): ParallelStartupBootHiveResult {
	const disabledServices = suppressBootHiveDriverPopups(hive, controlSet);
	const services = hive.subkey(controlSet, 'Services');
	if (services >= 0) {
		for (const name of BOOT_HIVE_PARALLEL_DISABLED_SERVICES) {
			const svc = hive.subkey(services, name);
			if (svc >= 0 && setBootHiveDword(hive, svc, 'Start', 4)) {
				disabledServices.push(name);
			}
		}
	}

	const tunedKeys: string[] = [];
	const sessionMgr = hive.path(controlSet, 'Control', 'Session Manager');
	const bootExecuteCleared = clearBootHiveMultiSz(hive, sessionMgr, 'BootExecute');
	if (bootExecuteCleared) {
		tunedKeys.push('Control\\Session Manager\\BootExecute');
	}

	const dwordTargets: ReadonlyArray<{ path: readonly string[]; value: string; data: number }> = [
		{ path: ['Control', 'Session Manager', 'Memory Management', 'PrefetchParameters'], value: 'EnablePrefetcher', data: 3 },
		{ path: ['Control', 'Session Manager', 'Memory Management', 'PrefetchParameters'], value: 'EnableSuperfetch', data: 0 },
		{ path: ['Control', 'Session Manager', 'Executive'], value: 'AdditionalCriticalWorkerThreads', data: 4 },
		{ path: ['Control', 'Session Manager', 'Executive'], value: 'AdditionalDelayedWorkerThreads', data: 4 },
		{ path: ['Services', 'Tcpip', 'Parameters'], value: 'DisableDHCPMediaSense', data: 1 },
		{ path: ['Control'], value: 'ServicesPipeTimeout', data: 60000 },
		{ path: ['Control', 'PriorityControl'], value: 'Win32PrioritySeparation', data: 0x26 },
		...ZERO_POPUP_SYSTEM_DWORDS,
	];

	for (const target of dwordTargets) {
		const nk = hive.path(controlSet, ...target.path);
		if (setBootHiveDword(hive, nk, target.value, target.data)) {
			tunedKeys.push(`${target.path.join('\\')}\\${target.value}`);
		}
	}

	const controlKey = hive.path(controlSet, 'Control');
	if (setBootHiveString(hive, controlKey, 'WaitToKillServiceTimeout', '1000')) {
		tunedKeys.push('Control\\WaitToKillServiceTimeout');
	}

	return { disabledServices, bootExecuteCleared, tunedKeys };
}

// Patch an in-memory SOFTWARE hive to disable the Found New Hardware Wizard and
// driver search prompts across Win 2000 through Win 11.
export function suppressBootHiveSoftwareNewHwPopups(hive: BootHive): string[] {
	const patched: string[] = [];
	for (const spec of ZERO_POPUP_SOFTWARE_DWORDS) {
		const nk = hive.path(hive.rootCell, ...spec.path);
		if (setBootHiveDword(hive, nk, spec.value, spec.data)) {
			patched.push(`${spec.path.join('\\')}\\${spec.value}`);
		}
	}
	return patched;
}

// Patch an in-memory NTUSER.DAT (HKCU) hive to disable taskbar balloon tips.
export function suppressBootHiveUserBalloonTips(hive: BootHive): string[] {
	const patched: string[] = [];
	for (const spec of ZERO_POPUP_USER_DWORDS) {
		const nk = hive.path(hive.rootCell, ...spec.path);
		if (setBootHiveDword(hive, nk, spec.value, spec.data)) {
			patched.push(`${spec.path.join('\\')}\\${spec.value}`);
		}
	}
	return patched;
}

export function findNlsFileNames(hive: BootHive, controlSet: number): NlsFileNames {
	const codePage = hive.path(controlSet, 'Control', 'NLS', 'CodePage');
	const language = hive.path(controlSet, 'Control', 'NLS', 'Language');
	const viaCodePage = (selector: string): string | null => {
		const id = hiveString(hive.value(codePage, selector));
		return id ? hiveString(hive.value(codePage, id)) : null;
	};
	const langId = hiveString(hive.value(language, 'Default'));
	return {
		ansi: viaCodePage('ACP'),
		oem: viaCodePage('OEMCP'),
		caseTable: langId ? hiveString(hive.value(language, langId)) : null,
		oemHalFont: hiveString(hive.value(codePage, 'OEMHAL')),
	};
}

// Start=0 services in hive order, the boot file system appended, then sorted by
// ServiceGroupOrder (stable) and within each group by GroupOrderList tag position.
export function findBootDrivers(hive: BootHive, controlSet: number, bootFileSystem: string | null): BootDriverEntry[] {
	const services = hive.subkey(controlSet, 'Services');
	if (services < 0) return [];
	const groupOrderList = hive.path(controlSet, 'Control', 'GroupOrderList');

	const tagIndex = (svc: number, group: string): number => {
		const tag = hiveDword(hive.value(svc, 'Tag'));
		if (tag == null) return LOAD_LAST;
		const order = hive.value(groupOrderList, group);
		if (!order || order.data.byteLength < 4) return LOAD_NEXT_TO_LAST;
		const dv = new DataView(order.data.buffer, order.data.byteOffset, order.data.byteLength);
		const count = dv.getUint32(0, true);
		for (let i = 1; i <= count && i * 4 + 4 <= order.data.byteLength; i++) {
			if (dv.getUint32(i * 4, true) === tag) return i;
		}
		return LOAD_NEXT_TO_LAST;
	};

	const entryFor = (svc: number): BootDriverEntry => {
		const name = hive.keyName(svc);
		const image = hive.value(svc, 'ImagePath');
		const imageText = hiveString(image);
		const group = hiveString(hive.value(svc, 'Group')) ?? '';
		const filePath = imageText && imageText.length > 0 ? imageText : `System32\\Drivers\\${name}.sys`;
		return {
			serviceName: name,
			filePath,
			filePathBytes: imageText && image ? image.data.byteLength : filePath.length * 2,
			registryPath: `\\Registry\\Machine\\System\\CurrentControlSet\\Services\\${name}`,
			group,
			tag: tagIndex(svc, group),
			errorControl: hiveDword(hive.value(svc, 'ErrorControl')) ?? 0,
		};
	};

	const list: BootDriverEntry[] = [];
	for (const svc of hive.subkeys(services)) {
		if (hiveDword(hive.value(svc, 'Start')) === 0) list.push(entryFor(svc));
	}
	if (bootFileSystem) {
		const already = list.some((d) => d.serviceName.toLowerCase() === bootFileSystem.toLowerCase());
		const svc = hive.subkey(services, bootFileSystem);
		if (!already && svc >= 0) {
			const e = entryFor(svc);
			e.errorControl = 3;
			list.push(e);
		}
	}

	const order = hiveMultiSz(hive.value(hive.path(controlSet, 'Control', 'ServiceGroupOrder'), 'List'));
	const rank = new Map<string, number>();
	order.forEach((g, i) => {
		if (!rank.has(g.toLowerCase())) rank.set(g.toLowerCase(), i);
	});
	const groupRank = (d: BootDriverEntry): number => rank.get(d.group.toLowerCase()) ?? order.length;
	// the loader moves each group's members to the list head one by one, which reverses their
	// hive order; drivers in no listed group keep their order at the end
	const sorted = list
		.map((d, i) => ({ d, i, r: groupRank(d) }))
		.sort((a, b) => a.r - b.r || (a.r < order.length ? b.i - a.i : a.i - b.i))
		.map((x) => x.d);

	// insertion sort by tag inside each run of one group, matching the loader's stable reorder
	let start = 0;
	while (start < sorted.length) {
		let end = start + 1;
		while (end < sorted.length && sorted[end].group.toLowerCase() === sorted[start].group.toLowerCase()) end++;
		for (let i = start + 1; i < end; i++) {
			const cur = sorted[i];
			let j = i - 1;
			while (j >= start && sorted[j].tag > cur.tag) {
				sorted[j + 1] = sorted[j];
				j--;
			}
			sorted[j + 1] = cur;
		}
		start = end;
	}
	return sorted;
}

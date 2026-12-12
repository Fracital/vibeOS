// In-place edits of Windows registry hive files (regf), used by the startup rewrite tooling to
// turn off services, drivers and Run entries in a guest disk overlay before boot. Edits never
// allocate cells: a REG_DWORD is rewritten inside its value cell and a value is removed by
// compacting its key's value list, so hive bins, cell sizes and the free list stay valid and
// the base block is untouched. Callers refuse a dirty hive (sequence numbers differ) because
// Windows would replay its .LOG1/.LOG2 over the edit.

const HBIN_START = 0x1000;

function u16(b: Uint8Array, o: number): number {
	return b[o] | (b[o + 1] << 8);
}

function u32(b: Uint8Array, o: number): number {
	return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

function w32(b: Uint8Array, o: number, v: number): void {
	b[o] = v & 0xff;
	b[o + 1] = (v >>> 8) & 0xff;
	b[o + 2] = (v >>> 16) & 0xff;
	b[o + 3] = (v >>> 24) & 0xff;
}

export interface HiveEdit {
	// byte range of the hive file that changed
	offset: number;
	length: number;
	note: string;
}

export class RegistryHive {
	readonly bytes: Uint8Array;
	readonly edits: HiveEdit[] = [];

	constructor(bytes: Uint8Array) {
		if (u32(bytes, 0) !== 0x66676572) throw new Error('hive: missing regf signature');
		this.bytes = bytes;
	}

	get clean(): boolean {
		return u32(this.bytes, 4) === u32(this.bytes, 8);
	}

	get rootCell(): number {
		return u32(this.bytes, 0x24);
	}

	// file offset of a cell's payload (after the 4-byte size)
	private payload(cell: number): number {
		return HBIN_START + cell + 4;
	}

	private keyName(nk: number): string {
		const b = this.bytes;
		const flags = u16(b, nk + 2);
		const len = u16(b, nk + 0x48);
		let s = '';
		if ((flags & 0x20) !== 0) {
			for (let i = 0; i < len; i++) s += String.fromCharCode(b[nk + 0x4c + i]);
		} else {
			for (let i = 0; i + 1 < len; i += 2) s += String.fromCharCode(u16(b, nk + 0x4c + i));
		}
		return s;
	}

	private subkeyCells(listCell: number, out: number[], depth = 0): void {
		if (listCell === 0xffffffff || depth > 4) return;
		const b = this.bytes;
		const p = this.payload(listCell);
		const sig = String.fromCharCode(b[p], b[p + 1]);
		const n = u16(b, p + 2);
		if (sig === 'lf' || sig === 'lh') {
			for (let i = 0; i < n; i++) out.push(u32(b, p + 4 + i * 8));
		} else if (sig === 'li') {
			for (let i = 0; i < n; i++) out.push(u32(b, p + 4 + i * 4));
		} else if (sig === 'ri') {
			for (let i = 0; i < n; i++) this.subkeyCells(u32(b, p + 4 + i * 4), out, depth + 1);
		}
	}

	subkeys(keyCell: number): { name: string; cell: number }[] {
		const nk = this.payload(keyCell);
		const cells: number[] = [];
		if (u32(this.bytes, nk + 0x14) > 0) this.subkeyCells(u32(this.bytes, nk + 0x1c), cells);
		return cells.map((cell) => ({ name: this.keyName(this.payload(cell)), cell }));
	}

	// "ControlSet001\Services\Foo" relative to the hive root; null when missing
	findKey(path: string): number | null {
		let cell = this.rootCell;
		for (const part of path.split('\\').filter(Boolean)) {
			const want = part.toLowerCase();
			const next = this.subkeys(cell).find((k) => k.name.toLowerCase() === want);
			if (!next) return null;
			cell = next.cell;
		}
		return cell;
	}

	private valueListCell(keyCell: number): { count: number; list: number } {
		const nk = this.payload(keyCell);
		return { count: u32(this.bytes, nk + 0x24), list: u32(this.bytes, nk + 0x28) };
	}

	values(keyCell: number): { name: string; cell: number; type: number; size: number; inline: boolean }[] {
		const b = this.bytes;
		const { count, list } = this.valueListCell(keyCell);
		if (count === 0 || list === 0xffffffff) return [];
		const lp = this.payload(list);
		const out: { name: string; cell: number; type: number; size: number; inline: boolean }[] = [];
		for (let i = 0; i < count; i++) {
			const cell = u32(b, lp + i * 4);
			const vk = this.payload(cell);
			if (b[vk] !== 0x76 || b[vk + 1] !== 0x6b) continue;
			const nameLen = u16(b, vk + 2);
			const rawSize = u32(b, vk + 4);
			const flags = u16(b, vk + 0x10);
			let name = '';
			if ((flags & 1) !== 0) {
				for (let j = 0; j < nameLen; j++) name += String.fromCharCode(b[vk + 0x14 + j]);
			} else {
				for (let j = 0; j + 1 < nameLen; j += 2) name += String.fromCharCode(u16(b, vk + 0x14 + j));
			}
			out.push({ name, cell, type: u32(b, vk + 0x0c), size: rawSize & 0x7fffffff, inline: (rawSize & 0x80000000) !== 0 });
		}
		return out;
	}

	// raw data of a value (REG_SZ is UTF-16LE with its NUL); null when the key or value is missing.
	// Data past 16 KiB sits in a big-data (db) list that this reader does not follow.
	getValueData(keyPath: string, valueName: string): { type: number; data: Uint8Array } | null {
		const key = this.findKey(keyPath);
		if (key === null) return null;
		const v = this.values(key).find((x) => x.name.toLowerCase() === valueName.toLowerCase());
		if (!v) return null;
		const vk = this.payload(v.cell);
		if (v.inline) return { type: v.type, data: this.bytes.slice(vk + 8, vk + 8 + Math.min(4, v.size)) };
		if (v.size > 16344) return null;
		const at = this.payload(u32(this.bytes, vk + 8));
		return { type: v.type, data: this.bytes.slice(at, at + v.size) };
	}

	getString(keyPath: string, valueName: string): string | null {
		const v = this.getValueData(keyPath, valueName);
		if (!v || (v.type !== 1 && v.type !== 2 && v.type !== 7)) return null;
		let s = '';
		for (let i = 0; i + 1 < v.data.length; i += 2) s += String.fromCharCode(u16(v.data, i));
		return s.replace(/\0+$/, '').replace(/\0/g, '|');
	}

	getDword(keyPath: string, valueName: string): number | null {
		const key = this.findKey(keyPath);
		if (key === null) return null;
		const v = this.values(key).find((x) => x.name.toLowerCase() === valueName.toLowerCase());
		if (!v || v.type !== 4 || v.size !== 4) return null;
		const vk = this.payload(v.cell);
		return v.inline ? u32(this.bytes, vk + 8) : u32(this.bytes, this.payload(u32(this.bytes, vk + 8)));
	}

	// rewrite an existing REG_DWORD; returns the previous value or null when it does not exist
	setDword(keyPath: string, valueName: string, data: number): number | null {
		const key = this.findKey(keyPath);
		if (key === null) return null;
		const v = this.values(key).find((x) => x.name.toLowerCase() === valueName.toLowerCase());
		if (!v || v.type !== 4 || v.size !== 4) return null;
		const vk = this.payload(v.cell);
		const at = v.inline ? vk + 8 : this.payload(u32(this.bytes, vk + 8));
		const prev = u32(this.bytes, at);
		if (prev !== data) {
			w32(this.bytes, at, data >>> 0);
			this.edits.push({ offset: at, length: 4, note: `${keyPath}\\${valueName}: ${prev} -> ${data}` });
		}
		return prev;
	}

	// rewrite an existing REG_SZ/REG_EXPAND_SZ in place when the new UTF-16LE NUL-terminated text fits
	setStringInPlace(keyPath: string, valueName: string, text: string): boolean {
		const key = this.findKey(keyPath);
		if (key === null) return false;
		const v = this.values(key).find((x) => x.name.toLowerCase() === valueName.toLowerCase());
		if (!v || (v.type !== 1 && v.type !== 2)) return false;
		const need = (text.length + 1) * 2;
		const cap = v.inline ? Math.min(4, v.size) : v.size;
		if (need > cap || (!v.inline && v.size > 16344)) return false;
		const vk = this.payload(v.cell);
		const at = v.inline ? vk + 8 : this.payload(u32(this.bytes, vk + 8));
		this.bytes.fill(0, at, at + cap);
		for (let i = 0; i < text.length; i++) {
			const c = text.charCodeAt(i);
			this.bytes[at + i * 2] = c & 0xff;
			this.bytes[at + i * 2 + 1] = (c >>> 8) & 0xff;
		}
		this.edits.push({ offset: at, length: cap, note: `${keyPath}\\${valueName}: -> ${JSON.stringify(text)}` });
		return true;
	}

	// clear an existing REG_MULTI_SZ (such as BootExecute) in place by zeroing its UTF-16LE buffer
	clearMultiSzInPlace(keyPath: string, valueName: string): boolean {
		const key = this.findKey(keyPath);
		if (key === null) return false;
		const v = this.values(key).find((x) => x.name.toLowerCase() === valueName.toLowerCase());
		if (!v || (v.type !== 7 && v.type !== 1 && v.type !== 2)) return false;
		if (!v.inline && v.size > 16344) return false;
		const cap = v.inline ? Math.min(4, v.size) : v.size;
		if (cap === 0) return true;
		const vk = this.payload(v.cell);
		const at = v.inline ? vk + 8 : this.payload(u32(this.bytes, vk + 8));
		this.bytes.fill(0, at, at + cap);
		this.edits.push({ offset: at, length: cap, note: `${keyPath}\\${valueName}: cleared` });
		return true;
	}

	// drop a value from its key by compacting the value list; the vk cell is left allocated
	deleteValue(keyPath: string, valueName: string): boolean {
		const key = this.findKey(keyPath);
		if (key === null) return false;
		const vals = this.values(key);
		const idx = vals.findIndex((x) => x.name.toLowerCase() === valueName.toLowerCase());
		if (idx < 0) return false;
		const nk = this.payload(key);
		const { count, list } = this.valueListCell(key);
		const lp = this.payload(list);
		const cells: number[] = [];
		for (let i = 0; i < count; i++) cells.push(u32(this.bytes, lp + i * 4));
		const victim = vals[idx].cell;
		const kept = cells.filter((c) => c !== victim);
		kept.forEach((c, i) => w32(this.bytes, lp + i * 4, c));
		w32(this.bytes, lp + kept.length * 4, 0);
		w32(this.bytes, nk + 0x24, kept.length);
		this.edits.push({ offset: lp, length: count * 4, note: `${keyPath}: value list without ${valueName}` });
		this.edits.push({ offset: nk + 0x24, length: 4, note: `${keyPath}: ${count} -> ${kept.length} values` });
		return true;
	}

	// the control set the boot uses (SYSTEM\Select\Current), e.g. "ControlSet001"
	currentControlSet(): string {
		const cur = this.getDword('Select', 'Current') ?? 1;
		return `ControlSet${String(cur).padStart(3, '0')}`;
	}
}

// Legacy mouse/serial PnP enumerators and Windows Update services that trigger
// "Found New Hardware", "Insert Disk", or driver-search timeouts with no guest drivers.
export const DRIVER_POPUP_DISABLED_SERVICES = [
	'serenum',
	'sermouse',
	'inport',
	'busmouse',
	'wuauserv',
] as const;

// SOFTWARE hive REG_DWORD policy settings that suppress Found New Hardware Wizard,
// newdev.dll prompts, floppy/CD/Windows Update driver searches, and tray balloons.
export const DRIVER_POPUP_SOFTWARE_DWORDS: ReadonlyArray<{
	key: string;
	value: string;
	data: number;
}> = [
	{ key: 'Policies\\Microsoft\\Windows\\DeviceInstall\\Settings', value: 'SuppressNewHWUI', data: 1 },
	{ key: 'Policies\\Microsoft\\Windows\\DeviceInstall\\Settings', value: 'SuppressNewHWUINotification', data: 1 },
	{ key: 'Policies\\Microsoft\\Windows\\DeviceInstall\\Settings', value: 'DisableSendGenericDriverNotFoundToWER', data: 1 },
	{ key: 'Microsoft\\Windows\\CurrentVersion\\DeviceInstaller', value: 'DisableNewHardwareWizard', data: 1 },
	{ key: 'Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer', value: 'NoNewHardwareWizard', data: 1 },
	{ key: 'Policies\\Microsoft\\Windows\\DriverSearching', value: 'DontSearchFloppies', data: 1 },
	{ key: 'Policies\\Microsoft\\Windows\\DriverSearching', value: 'DontSearchCDs', data: 1 },
	{ key: 'Policies\\Microsoft\\Windows\\DriverSearching', value: 'DontSearchWindowsUpdate', data: 1 },
	{ key: 'Policies\\Microsoft\\Windows\\DriverSearching', value: 'DontPromptForWindowsUpdate', data: 1 },
	{ key: 'Policies\\Microsoft\\Windows\\DriverSearching', value: 'SearchOrderConfig', data: 0 },
	{ key: 'Microsoft\\Windows\\CurrentVersion\\DriverSearching', value: 'SearchOrderConfig', data: 0 },
	{ key: 'Microsoft\\Windows\\CurrentVersion\\DriverSearching', value: 'DontSearchWindowsUpdate', data: 1 },
	{ key: 'Microsoft\\Windows\\CurrentVersion\\DriverSearching', value: 'DontPromptForWindowsUpdate', data: 1 },
	{ key: 'Microsoft\\Windows\\CurrentVersion\\Device Metadata', value: 'PreventDeviceMetadataFromNetwork', data: 1 },
];

export interface HiveDwordWriter {
	ensureKey(path: string): number;
	setDword(key: number, name: string, v: number): void;
}

export interface HiveValueWriter extends HiveDwordWriter {
	setString(key: number, name: string, s: string, type?: number): void;
	setValue?(key: number, name: string, type: number, data: Uint8Array): void;
}

// Background boot-thrashing services disabled (Start = 4) across NT 4 through Win 11
// so startup disk and CPU bandwidth go to the shell instead of indexing or telemetry.
export const PARALLEL_STARTUP_DISABLED_SERVICES = [
	'WSearch',
	'SysMain',
	'DiagTrack',
	'dmwappushservice',
	'BITS',
	'MapsBroker',
	'DoSvc',
] as const;

export const ALL_BOOT_DISABLED_SERVICES = [
	...DRIVER_POPUP_DISABLED_SERVICES,
	...PARALLEL_STARTUP_DISABLED_SERVICES,
] as const;

// SYSTEM hive REG_DWORD keys (relative to CurrentControlSet) that enable parallel kernel
// worker threads, fast service startup, no DHCP media-sense stall, and foreground UI priority.
export const PARALLEL_STARTUP_SYSTEM_DWORDS: ReadonlyArray<{
	key: string;
	value: string;
	data: number;
}> = [
	{ key: 'Control\\Session Manager\\Memory Management\\PrefetchParameters', value: 'EnablePrefetcher', data: 3 },
	{ key: 'Control\\Session Manager\\Memory Management\\PrefetchParameters', value: 'EnableSuperfetch', data: 0 },
	{ key: 'Control\\Session Manager\\Executive', value: 'AdditionalCriticalWorkerThreads', data: 4 },
	{ key: 'Control\\Session Manager\\Executive', value: 'AdditionalDelayedWorkerThreads', data: 4 },
	{ key: 'Services\\Tcpip\\Parameters', value: 'DisableDHCPMediaSense', data: 1 },
	{ key: 'Control', value: 'ServicesPipeTimeout', data: 60000 },
	{ key: 'Control\\PriorityControl', value: 'Win32PrioritySeparation', data: 0x26 },
	{ key: 'Services\\PlugPlay\\Parameters', value: 'SuppressUI', data: 1 },
];

// SYSTEM hive REG_SZ keys (relative to CurrentControlSet) for fast service teardown.
export const PARALLEL_STARTUP_SYSTEM_STRINGS: ReadonlyArray<{
	key: string;
	value: string;
	data: string;
}> = [
	{ key: 'Control', value: 'WaitToKillServiceTimeout', data: '1000' },
];

// SOFTWARE hive REG_DWORD keys that remove Win 8/10/11 Explorer startup serialization,
// synchronous Group Policy blocking, first-logon animation, and logon script delays.
export const PARALLEL_STARTUP_SOFTWARE_DWORDS: ReadonlyArray<{
	key: string;
	value: string;
	data: number;
}> = [
	{ key: 'Microsoft\\Windows\\CurrentVersion\\Explorer\\Serialize', value: 'StartupDelayInMSec', data: 0 },
	{ key: 'Microsoft\\Windows NT\\CurrentVersion\\Winlogon', value: 'SyncForegroundPolicy', data: 0 },
	{ key: 'Microsoft\\Windows NT\\CurrentVersion\\Winlogon', value: 'DisableFirstRunCustomize', data: 1 },
	{ key: 'Microsoft\\Windows\\CurrentVersion\\Policies\\System', value: 'EnableFirstLogonAnimation', data: 0 },
	{ key: 'Microsoft\\Windows\\CurrentVersion\\Policies\\System', value: 'DelayedDesktopSwitchTimeout', data: 0 },
	{ key: 'Microsoft\\Windows\\CurrentVersion\\Policies\\System', value: 'VerboseStatus', data: 0 },
	{ key: 'Policies\\Microsoft\\Windows\\System', value: 'EnableLogonScriptDelay', data: 0 },
	{ key: 'Policies\\Microsoft\\Windows\\System', value: 'RunLogonScriptSync', data: 0 },
	{ key: 'Policies\\Microsoft\\Windows\\System', value: 'AsyncScriptDelay', data: 0 },
];

// SOFTWARE hive REG_SZ keys for instant auto-logon and disabling background boot defrag.
export const PARALLEL_STARTUP_SOFTWARE_STRINGS: ReadonlyArray<{
	key: string;
	value: string;
	data: string;
}> = [
	{ key: 'Microsoft\\Windows NT\\CurrentVersion\\Winlogon', value: 'AutoAdminLogon', data: '1' },
	{ key: 'Microsoft\\Dfrg\\BootOptimizeFunction', value: 'Enable', data: 'N' },
];

export interface ParallelStartupSystemPatchResult {
	disabledServices: string[];
	bootExecuteCleared: boolean;
	dwordsApplied: number;
	stringsApplied: number;
}

export interface ParallelStartupSoftwarePatchResult {
	dwordsApplied: number;
	stringsApplied: number;
	driverPopupsApplied: number;
}

// Disable serenum, sermouse, inport, busmouse and wuauserv (Start = 4) in place in a SYSTEM hive.
export function suppressDriverPopupsInSystemHive(
	hive: RegistryHive,
	controlSet = hive.currentControlSet(),
): string[] {
	const disabled: string[] = [];
	for (const svc of DRIVER_POPUP_DISABLED_SERVICES) {
		if (hive.setDword(`${controlSet}\\Services\\${svc}`, 'Start', 4) !== null) {
			disabled.push(svc);
		}
	}
	return disabled;
}

// Apply all authentic Windows parallel-startup and zero-delay keys to a SYSTEM hive.
// Pass a HiveWriter to create missing keys and values; omit it for in-place updates only.
export function applyParallelStartupSystemHive(
	hive: RegistryHive,
	writer?: HiveValueWriter,
	controlSet = hive.currentControlSet(),
): ParallelStartupSystemPatchResult {
	const disabledServices = suppressDriverPopupsInSystemHive(hive, controlSet);
	for (const svc of PARALLEL_STARTUP_DISABLED_SERVICES) {
		if (hive.setDword(`${controlSet}\\Services\\${svc}`, 'Start', 4) !== null) {
			disabledServices.push(svc);
		}
	}

	// Clear BootExecute (autocheck autochk *) to prevent 10s dirty-volume CHKDSK stalls.
	const smPath = `${controlSet}\\Control\\Session Manager`;
	let bootExecuteCleared = hive.clearMultiSzInPlace(smPath, 'BootExecute');
	if (!bootExecuteCleared && writer?.setValue) {
		const smKey = writer.ensureKey(smPath);
		writer.setValue(smKey, 'BootExecute', 7, new Uint8Array(4));
		bootExecuteCleared = true;
	}

	let dwordsApplied = 0;
	for (const entry of PARALLEL_STARTUP_SYSTEM_DWORDS) {
		const fullKey = `${controlSet}\\${entry.key}`;
		if (writer) {
			const key = writer.ensureKey(fullKey);
			writer.setDword(key, entry.value, entry.data);
			dwordsApplied++;
		} else if (hive.setDword(fullKey, entry.value, entry.data) !== null) {
			dwordsApplied++;
		}
	}

	let stringsApplied = 0;
	for (const entry of PARALLEL_STARTUP_SYSTEM_STRINGS) {
		const fullKey = `${controlSet}\\${entry.key}`;
		if (writer) {
			const key = writer.ensureKey(fullKey);
			writer.setString(key, entry.value, entry.data, 1);
			stringsApplied++;
		} else if (hive.setStringInPlace(fullKey, entry.value, entry.data)) {
			stringsApplied++;
		}
	}

	return { disabledServices, bootExecuteCleared, dwordsApplied, stringsApplied };
}

// Patch SOFTWARE hive policy values to suppress Found New Hardware / driver-search popups.
// Pass a HiveWriter to create missing policy keys and values; omit it for in-place updates only.
export function suppressDriverPopupsInSoftwareHive(
	hive: RegistryHive,
	writer?: HiveDwordWriter,
): number {
	let applied = 0;
	for (const entry of DRIVER_POPUP_SOFTWARE_DWORDS) {
		if (writer) {
			const key = writer.ensureKey(entry.key);
			writer.setDword(key, entry.value, entry.data);
			applied++;
		} else if (hive.setDword(entry.key, entry.value, entry.data) !== null) {
			applied++;
		}
	}
	return applied;
}

// Apply all authentic Windows parallel-startup, zero-delay Explorer, async GPO, and
// driver-popup suppression keys to a SOFTWARE hive.
export function applyParallelStartupSoftwareHive(
	hive: RegistryHive,
	writer?: HiveValueWriter,
): ParallelStartupSoftwarePatchResult {
	let dwordsApplied = 0;
	for (const entry of PARALLEL_STARTUP_SOFTWARE_DWORDS) {
		if (writer) {
			const key = writer.ensureKey(entry.key);
			writer.setDword(key, entry.value, entry.data);
			dwordsApplied++;
		} else if (hive.setDword(entry.key, entry.value, entry.data) !== null) {
			dwordsApplied++;
		}
	}

	let stringsApplied = 0;
	for (const entry of PARALLEL_STARTUP_SOFTWARE_STRINGS) {
		if (writer) {
			const key = writer.ensureKey(entry.key);
			writer.setString(key, entry.value, entry.data, 1);
			stringsApplied++;
		} else if (hive.setStringInPlace(entry.key, entry.value, entry.data)) {
			stringsApplied++;
		}
	}

	const driverPopupsApplied = suppressDriverPopupsInSoftwareHive(hive, writer);
	return { dwordsApplied, stringsApplied, driverPopupsApplied };
}

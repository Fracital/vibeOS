// powrprof.dll: power schemes and policies of an XP machine on AC power with no battery.
//
// The XP scheme API keeps its state where XP setup puts it: the user half of each
// scheme (USER_POWER_POLICY, name, description) under HKCU\Control Panel\PowerCfg,
// the machine half (MACHINE_POWER_POLICY) and LastID under HKLM ...\Controls
// Folder\PowerCfg, both read and written through the advapi32 registry handlers,
// so a scheme written here shows up in regedit and in powercfg.cpl. A profile that
// has none of these keys gets the six XP schemes on first use, byte for byte.
//
// SetActivePwrScheme hands the merged policy to the power policy manager, which
// checks it against the machine's power capabilities (GetPwrCapabilities) the way
// the kernel does; GetCurrentPowerPolicies and ValidatePowerPolicies read that
// checked copy back.
//
// The Vista Power* API answers from the three Windows 7 desktop schemes with their
// real scheme, subgroup and setting GUIDs. A value written with PowerWrite*ValueIndex
// goes to the registry path Windows 7 uses and wins over the default.

import { CoverageCall, def, readGuid, writeGuid } from './apiCoverageCore';

const PP = 'powrprof.dll';
const ADV = 'advapi32.dll';

export const HKEY_CURRENT_USER = 0x8000_0001;
export const HKEY_LOCAL_MACHINE = 0x8000_0002;
const KEY_ALL_ACCESS = 0xf003f;
export const REG_SZ = 1;
export const REG_BINARY = 3;
export const REG_DWORD = 4;

const ERROR_SUCCESS = 0;
const ERROR_FILE_NOT_FOUND = 2;
const ERROR_ACCESS_DENIED = 5;
const ERROR_NOT_ENOUGH_MEMORY = 8;
const ERROR_INVALID_DATA = 13;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_MORE_DATA = 234;
const ERROR_NO_MORE_ITEMS = 259;
const ERROR_REVISION_MISMATCH = 1306;

// ---------------------------------------------------------------------------
// registry access through the advapi32 handlers, shared by the packs that keep
// their state in the registry

export const utf16 = (s: string): Uint8Array => {
	const out = new Uint8Array(s.length * 2);
	for (let i = 0; i < s.length; i++) {
		out[i * 2] = s.charCodeAt(i) & 0xff;
		out[i * 2 + 1] = s.charCodeAt(i) >> 8;
	}
	return out;
};

export const fromUtf16 = (b: Uint8Array): string => {
	let s = '';
	for (let i = 0; i + 1 < b.length; i += 2) {
		const ch = b[i] | (b[i + 1] << 8);
		if (ch === 0) break;
		s += String.fromCharCode(ch);
	}
	return s;
};

// opens (or creates) root\path; returns the key handle, 0 on failure with the error in lastRegError
export let lastRegError = 0;
export async function regOpen(c: CoverageCall, root: number, path: string, create = false): Promise<number> {
	const out = c.scratch(4);
	const p = c.allocStr(path, true);
	try {
		const err = create
			? await c.callHle(ADV, 'RegCreateKeyExW', [root, p, 0, 0, 0, KEY_ALL_ACCESS, 0, out, 0])
			: await c.callHle(ADV, 'RegOpenKeyExW', [root, p, 0, KEY_ALL_ACCESS, out]);
		lastRegError = err;
		return err === ERROR_SUCCESS ? c.mem.readU32(out) : 0;
	} finally {
		c.mem.heapFree(p);
		c.mem.heapFree(out);
	}
}

export async function regClose(c: CoverageCall, h: number): Promise<void> {
	if (h !== 0) await c.callHle(ADV, 'RegCloseKey', [h]);
}

export async function regRead(c: CoverageCall, h: number, name: string): Promise<{ type: number; data: Uint8Array } | null> {
	const pName = c.allocStr(name, true);
	const pType = c.scratch(4);
	const pcb = c.scratch(4);
	try {
		c.mem.writeU32(pcb, 0);
		let err = await c.callHle(ADV, 'RegQueryValueExW', [h, pName, 0, pType, 0, pcb]);
		if (err !== ERROR_SUCCESS) {
			lastRegError = err;
			return null;
		}
		const size = c.mem.readU32(pcb);
		const buf = c.scratch(size);
		try {
			err = await c.callHle(ADV, 'RegQueryValueExW', [h, pName, 0, pType, buf, pcb]);
			lastRegError = err;
			if (err !== ERROR_SUCCESS) return null;
			return { type: c.mem.readU32(pType), data: c.mem.readBytes(buf, c.mem.readU32(pcb)).slice() };
		} finally {
			c.mem.heapFree(buf);
		}
	} finally {
		c.mem.heapFree(pName);
		c.mem.heapFree(pType);
		c.mem.heapFree(pcb);
	}
}

export async function regWrite(c: CoverageCall, h: number, name: string, type: number, data: Uint8Array): Promise<number> {
	const pName = c.allocStr(name, true);
	const buf = c.scratch(data.length);
	try {
		c.mem.writeBytes(buf, data);
		return await c.callHle(ADV, 'RegSetValueExW', [h, pName, 0, type, buf, data.length]);
	} finally {
		c.mem.heapFree(pName);
		c.mem.heapFree(buf);
	}
}

export async function regReadSz(c: CoverageCall, h: number, name: string): Promise<string | null> {
	const v = await regRead(c, h, name);
	return v && (v.type === REG_SZ || v.type === 2) ? fromUtf16(v.data) : null;
}

export const regWriteSz = (c: CoverageCall, h: number, name: string, s: string): Promise<number> =>
	regWrite(c, h, name, REG_SZ, utf16(`${s}\0`));

export async function regReadDword(c: CoverageCall, h: number, name: string): Promise<number | null> {
	const v = await regRead(c, h, name);
	return v && v.type === REG_DWORD && v.data.length >= 4
		? (v.data[0] | (v.data[1] << 8) | (v.data[2] << 16) | (v.data[3] << 24)) >>> 0
		: null;
}

export const regWriteDword = (c: CoverageCall, h: number, name: string, v: number): Promise<number> =>
	regWrite(c, h, name, REG_DWORD, new Uint8Array([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24]));

export async function regEnumKey(c: CoverageCall, h: number, index: number): Promise<string | null> {
	const buf = c.scratch(520);
	const pcch = c.scratch(4);
	try {
		c.mem.writeU32(pcch, 256);
		const err = await c.callHle(ADV, 'RegEnumKeyExW', [h, index, buf, pcch, 0, 0, 0, 0]);
		return err === ERROR_SUCCESS ? c.mem.readWString(buf, 256) : null;
	} finally {
		c.mem.heapFree(buf);
		c.mem.heapFree(pcch);
	}
}

export async function regDeleteKey(c: CoverageCall, h: number, sub: string): Promise<number> {
	const p = c.allocStr(sub, true);
	try {
		return await c.callHle(ADV, 'RegDeleteKeyW', [h, p]);
	} finally {
		c.mem.heapFree(p);
	}
}

// ---------------------------------------------------------------------------
// XP scheme store

const USER_POWERCFG = 'Control Panel\\PowerCfg';
const MACH_POWERCFG = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Controls Folder\\PowerCfg';
const USER_POLICIES = `${USER_POWERCFG}\\PowerPolicies`;
const MACH_POLICIES = `${MACH_POWERCFG}\\PowerPolicies`;
const GLOBAL_KEY = 'GlobalPowerPolicy';
const NEWSCHEME = 0xffff_ffff;

const USER_SIZE = 80; // USER_POWER_POLICY
const MACH_SIZE = 64; // MACHINE_POWER_POLICY
const GUSER_SIZE = 176; // GLOBAL_USER_POWER_POLICY
const GMACH_SIZE = 16; // GLOBAL_MACHINE_POWER_POLICY
const POLICY_SIZE = USER_SIZE + MACH_SIZE; // POWER_POLICY
const GLOBAL_SIZE = GUSER_SIZE + GMACH_SIZE; // GLOBAL_POWER_POLICY

const hex = (s: string): Uint8Array => new Uint8Array(s.trim().split(/[\s,]+/).map((b) => parseInt(b, 16)));

// the per-user and per-machine halves an XP Professional desktop install writes
const XP_SCHEMES: ReadonlyArray<{ name: string; desc: string; user: string; mach: string }> = [
	{
		name: 'Home/Office Desk',
		desc: 'This scheme is suited to most home or desktop computers that are left plugged in all the time.',
		user: '01 00 00 00 02 00 00 00 01 00 00 00 00 00 00 00 02 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 2C 01 00 00 32 32 00 03 04 00 00 00 04 00 00 00 00 00 00 00 00 00 00 00 B0 04 00 00 2C 01 00 00 00 00 00 00 58 02 00 00 01 01 64 50 64 64 00 00',
		mach: '01 00 00 00 02 00 00 00 04 00 00 00 02 00 00 00 02 00 00 00 00 00 00 00 84 03 00 00 00 00 00 00 84 03 00 00 32 32 00 00 02 00 00 00 04 00 00 C0 00 00 00 00 02 00 00 00 04 00 00 C0 00 00 00 00',
	},
	{
		name: 'Portable/Laptop',
		desc: 'This scheme is designed for extended battery life for portable computers on the road.',
		user: '01 00 00 00 02 00 00 00 01 00 00 00 00 00 00 00 02 00 00 00 01 00 00 00 00 00 00 00 B0 04 00 00 2C 01 00 00 32 32 03 03 04 00 00 00 04 00 00 00 00 00 00 00 00 00 00 00 84 03 00 00 2C 01 00 00 08 07 00 00 2C 01 00 00 01 01 64 50 64 64 00 00',
		mach: '01 00 00 00 02 00 00 00 03 00 00 00 03 00 00 00 03 00 00 00 60 09 00 00 2C 01 00 00 80 25 00 00 F4 1A 00 00 32 32 00 00 02 00 00 00 04 00 00 C0 00 00 00 00 02 00 00 00 04 00 00 C0 00 00 00 00',
	},
	{
		name: 'Presentation',
		desc: 'This scheme keeps the monitor on for doing presentations.',
		user: '01 00 00 00 02 00 00 00 01 00 00 00 00 00 00 00 02 00 00 00 01 00 00 00 00 00 00 00 00 00 00 00 84 03 00 00 32 32 03 02 04 00 00 00 04 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 2C 01 00 00 01 01 50 50 64 64 00 00',
		mach: '01 00 00 00 02 00 00 00 03 00 00 00 02 00 00 00 02 00 00 00 00 00 00 00 84 03 00 00 00 00 00 00 9C 18 00 00 32 32 00 00 02 00 00 00 04 00 00 C0 00 00 00 00 02 00 00 00 04 00 00 C0 00 00 00 00',
	},
	{
		name: 'Always On',
		desc: 'This scheme keeps the computer running so that it can be accessed from the network.  Use this scheme if you do not have network wakeup hardware.',
		user: '01 00 00 00 02 00 00 00 01 00 00 00 00 00 00 00 02 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 32 32 00 00 04 00 00 00 04 00 00 00 00 00 00 00 00 00 00 00 B0 04 00 00 84 03 00 00 00 00 00 00 08 07 00 00 00 01 64 64 64 64 00 00',
		mach: '01 00 00 00 02 00 00 00 04 00 00 00 02 00 00 00 02 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 5A 5A 00 00 02 00 00 00 04 00 00 C0 00 00 00 00 02 00 00 00 04 00 00 C0 00 00 00 00',
	},
	{
		name: 'Minimal Power Management',
		desc: 'This scheme keeps the computer on and optimizes it for high performance.',
		user: '01 00 00 00 02 00 00 00 01 00 00 00 00 00 00 00 02 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 2C 01 00 00 32 32 03 03 04 00 00 00 04 00 00 00 00 00 00 00 00 00 00 00 84 03 00 00 2C 01 00 00 00 00 00 00 84 03 00 00 00 01 64 64 64 64 00 00',
		mach: '01 00 00 00 02 00 00 00 04 00 00 00 02 00 00 00 02 00 00 00 00 00 00 00 08 07 00 00 00 00 00 00 04 29 00 00 5A 5A 00 00 02 00 00 00 04 00 00 C0 00 00 00 00 02 00 00 00 04 00 00 C0 00 00 00 00',
	},
	{
		name: 'Max Battery',
		desc: 'This scheme is extremely aggressive for saving power.',
		user: '01 00 00 00 02 00 00 00 01 00 00 00 00 00 00 00 02 00 00 00 05 00 00 00 00 00 00 00 B0 04 00 00 78 00 00 00 32 32 03 02 04 00 00 00 04 00 00 00 00 00 00 00 00 00 00 00 84 03 00 00 3C 00 00 00 00 00 00 00 B4 00 00 00 01 01 64 32 64 64 00 00',
		mach: '01 00 00 00 02 00 00 00 04 00 00 00 03 00 00 00 03 00 00 00 DC 05 00 00 B4 00 00 00 DC 05 00 00 98 0D 00 00 32 0A 00 00 02 00 00 00 04 00 00 C0 00 00 00 00 02 00 00 00 04 00 00 C0 00 00 00 00',
	},
];
const XP_GLOBAL_USER =
	'01 00 00 00 06 00 00 00 03 00 00 00 00 00 00 00 06 00 00 00 03 00 00 00 00 00 00 00 02 00 00 00 03 00 00 00 00 00 00 00 02 00 00 00 03 00 00 00 00 00 00 00 02 00 00 00 01 00 00 00 00 00 00 00 02 00 00 00 01 00 00 00 00 00 00 00 01 00 00 00 03 00 00 00 02 00 00 00 00 00 00 C0 01 00 00 00 05 00 00 00 01 00 00 00 0A 00 00 00 00 00 00 00 03 00 00 00 01 00 00 00 01 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 16 00 00 00';
const XP_GLOBAL_MACH = '01 00 00 00 01 00 00 00 01 00 00 00 03 00 00 00';

// a profile (or a machine) that never had the power keys gets what XP setup writes
const seeded = new WeakSet<object>();
async function ensureStore(c: CoverageCall): Promise<void> {
	if (seeded.has(c.host.kernel)) return;
	seeded.add(c.host.kernel);
	let hm = await regOpen(c, HKEY_LOCAL_MACHINE, MACH_POWERCFG, true);
	if (hm !== 0 && (await regReadSz(c, hm, 'LastID')) === null) {
		await regWriteSz(c, hm, 'LastID', '5');
		await regWriteSz(c, hm, 'DiskSpinDownMax', '3600');
		await regWriteSz(c, hm, 'DiskSpinDownMin', '3');
		const g = await regOpen(c, hm, GLOBAL_KEY, true);
		await regWrite(c, g, 'Policies', REG_BINARY, hex(XP_GLOBAL_MACH));
		await regClose(c, g);
		for (let i = 0; i < XP_SCHEMES.length; i++) {
			const k = await regOpen(c, hm, `PowerPolicies\\${i}`, true);
			await regWrite(c, k, 'Policies', REG_BINARY, hex(XP_SCHEMES[i].mach));
			await regClose(c, k);
		}
	}
	await regClose(c, hm);
	hm = await regOpen(c, HKEY_CURRENT_USER, USER_POWERCFG, true);
	if (hm !== 0 && (await regReadSz(c, hm, 'CurrentPowerPolicy')) === null) {
		await regWriteSz(c, hm, 'CurrentPowerPolicy', '0');
		const g = await regOpen(c, hm, GLOBAL_KEY, true);
		await regWrite(c, g, 'Policies', REG_BINARY, hex(XP_GLOBAL_USER));
		await regClose(c, g);
		for (let i = 0; i < XP_SCHEMES.length; i++) {
			const k = await regOpen(c, hm, `PowerPolicies\\${i}`, true);
			await regWriteSz(c, k, 'Name', XP_SCHEMES[i].name);
			await regWriteSz(c, k, 'Description', XP_SCHEMES[i].desc);
			await regWrite(c, k, 'Policies', REG_BINARY, hex(XP_SCHEMES[i].user));
			await regClose(c, k);
		}
	}
	await regClose(c, hm);
}

// the integer parse powrprof applies to registry strings: optional '-', then digits
const strToInt = (s: string | null): number | null => {
	const m = s === null ? null : /^(-?)(\d+)/.exec(s);
	return m ? (m[1] ? -parseInt(m[2], 10) : parseInt(m[2], 10)) | 0 : null;
};

const u32 = (b: Uint8Array, o: number): number => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const put32 = (b: Uint8Array, o: number, v: number): void => {
	b[o] = v & 0xff;
	b[o + 1] = (v >>> 8) & 0xff;
	b[o + 2] = (v >>> 16) & 0xff;
	b[o + 3] = (v >>> 24) & 0xff;
};

// reads the user and machine halves of one key name ("3" or "GlobalPowerPolicy");
// returns the registry error on failure
async function readHalves(
	c: CoverageCall,
	userPath: string,
	machPath: string,
	key: string,
	userSize: number,
	machSize: number
): Promise<{ user: Uint8Array; mach: Uint8Array; name: string | null; desc: string | null } | number> {
	const hu = await regOpen(c, HKEY_CURRENT_USER, `${userPath}\\${key}`);
	if (hu === 0) return lastRegError || ERROR_FILE_NOT_FOUND;
	try {
		const hm = await regOpen(c, HKEY_LOCAL_MACHINE, `${machPath}\\${key}`);
		if (hm === 0) return lastRegError || ERROR_FILE_NOT_FOUND;
		try {
			const u = await regRead(c, hu, 'Policies');
			if (!u) return lastRegError || ERROR_FILE_NOT_FOUND;
			const m = await regRead(c, hm, 'Policies');
			if (!m) return lastRegError || ERROR_FILE_NOT_FOUND;
			// RegQueryValueEx into a fixed struct: a larger value is ERROR_MORE_DATA
			if (u.data.length > userSize || m.data.length > machSize) return ERROR_MORE_DATA;
			const user = new Uint8Array(userSize);
			user.set(u.data);
			const mach = new Uint8Array(machSize);
			mach.set(m.data);
			return { user, mach, name: await regReadSz(c, hu, 'Name'), desc: await regReadSz(c, hu, 'Description') };
		} finally {
			await regClose(c, hm);
		}
	} finally {
		await regClose(c, hu);
	}
}

async function writeHalves(
	c: CoverageCall,
	userPath: string,
	machPath: string,
	key: string,
	user: Uint8Array,
	mach: Uint8Array,
	name: string | null,
	desc: string | null
): Promise<number> {
	const hu = await regOpen(c, HKEY_CURRENT_USER, `${userPath}\\${key}`, true);
	if (hu === 0) return lastRegError || ERROR_ACCESS_DENIED;
	const hm = await regOpen(c, HKEY_LOCAL_MACHINE, `${machPath}\\${key}`, true);
	try {
		if (hm === 0) return lastRegError || ERROR_ACCESS_DENIED;
		let err = await regWrite(c, hu, 'Policies', REG_BINARY, user);
		if (err === ERROR_SUCCESS) err = await regWrite(c, hm, 'Policies', REG_BINARY, mach);
		if (err === ERROR_SUCCESS && name !== null) err = await regWriteSz(c, hu, 'Name', name);
		if (err === ERROR_SUCCESS && desc !== null) err = await regWriteSz(c, hu, 'Description', desc);
		return err;
	} finally {
		await regClose(c, hu);
		await regClose(c, hm);
	}
}

async function readScheme(c: CoverageCall, id: number): Promise<Uint8Array | number> {
	const r = await readHalves(c, USER_POLICIES, MACH_POLICIES, String(id | 0), USER_SIZE, MACH_SIZE);
	if (typeof r === 'number') return r;
	if (u32(r.user, 0) !== 1 || u32(r.mach, 0) !== 1) return ERROR_REVISION_MISMATCH;
	const pp = new Uint8Array(POLICY_SIZE);
	pp.set(r.user);
	pp.set(r.mach, USER_SIZE);
	return pp;
}

async function readGlobal(c: CoverageCall): Promise<Uint8Array | number> {
	const r = await readHalves(c, USER_POWERCFG, MACH_POWERCFG, GLOBAL_KEY, GUSER_SIZE, GMACH_SIZE);
	if (typeof r === 'number') return r;
	if (u32(r.user, 0) !== 1 || u32(r.mach, 0) !== 1) return ERROR_REVISION_MISMATCH;
	const g = new Uint8Array(GLOBAL_SIZE);
	g.set(r.user);
	g.set(r.mach, GUSER_SIZE);
	return g;
}

async function activeSchemeId(c: CoverageCall): Promise<number | null> {
	const h = await regOpen(c, HKEY_CURRENT_USER, USER_POWERCFG);
	if (h === 0) return null;
	try {
		return strToInt(await regReadSz(c, h, 'CurrentPowerPolicy'));
	} finally {
		await regClose(c, h);
	}
}

// ---------------------------------------------------------------------------
// the power policy manager's view: SYSTEM_POWER_POLICY for AC and DC

interface Action {
	action: number;
	flags: number;
	eventCode: number;
}
interface Level {
	enable: number;
	spare: Uint8Array;
	batteryLevel: number;
	policy: Action;
	minSystemState: number;
}
interface SysPolicy {
	revision: number;
	powerButton: Action;
	sleepButton: Action;
	lidClose: Action;
	lidOpenWake: number;
	idle: Action;
	idleTimeout: number;
	idleSensitivity: number;
	dynamicThrottle: number;
	minSleep: number;
	maxSleep: number;
	reducedLatencySleep: number;
	winLogonFlags: number;
	dozeS4Timeout: number;
	broadcastCapacityResolution: number;
	discharge: Level[];
	videoTimeout: number;
	videoDimDisplay: number;
	spindownTimeout: number;
	optimizeForPower: number;
	fanThrottleTolerance: number;
	forcedThrottle: number;
	minThrottle: number;
	overThrottled: Action;
}

const readAction = (b: Uint8Array, o: number): Action => ({ action: u32(b, o), flags: u32(b, o + 4), eventCode: u32(b, o + 8) });
const writeAction = (b: Uint8Array, o: number, a: Action): void => {
	put32(b, o, a.action);
	put32(b, o + 4, a.flags);
	put32(b, o + 8, a.eventCode);
};
// SYSTEM_POWER_LEVEL { BOOLEAN Enable; UCHAR Spare[3]; ULONG BatteryLevel; POWER_ACTION_POLICY; SYSTEM_POWER_STATE }
const readLevel = (b: Uint8Array, o: number): Level => ({
	enable: b[o],
	spare: b.slice(o + 1, o + 4),
	batteryLevel: u32(b, o + 4),
	policy: readAction(b, o + 8),
	minSystemState: u32(b, o + 20),
});
const writeLevel = (b: Uint8Array, o: number, l: Level): void => {
	b[o] = l.enable;
	b.set(l.spare, o + 1);
	put32(b, o + 4, l.batteryLevel);
	writeAction(b, o + 8, l.policy);
	put32(b, o + 20, l.minSystemState);
};

const GU = 0; // GLOBAL_USER_POWER_POLICY within GLOBAL_POWER_POLICY
const GM = GUSER_SIZE;
const UU = 0; // USER_POWER_POLICY within POWER_POLICY
const MM = USER_SIZE;
const WINLOGON_LOCK_ON_SLEEP = 1;
const ENABLE_PASSWORD_LOGON = 0x04;
const ENABLE_VIDEO_DIM_DISPLAY = 0x10;

// merges a global and a scheme policy into the AC and DC system policies (revision 1 only)
function mergeToSystem(g: Uint8Array, pp: Uint8Array): { ac: SysPolicy; dc: SysPolicy } | null {
	if (u32(g, GU) !== 1 || u32(g, GM) !== 1 || u32(pp, UU) !== 1 || u32(pp, MM) !== 1) return null;
	const flags = u32(g, GU + 172);
	const make = (dc: boolean): SysPolicy => {
		const o = dc ? 1 : 0;
		const discharge: Level[] = [];
		for (let i = 0; i < 4; i++) {
			const l = readLevel(g, GU + 76 + i * 24);
			l.policy.eventCode = (l.policy.eventCode | (i << 16)) >>> 0;
			discharge.push(l);
		}
		return {
			revision: u32(pp, UU),
			idle: readAction(pp, UU + 4 + o * 12),
			idleTimeout: u32(pp, UU + 28 + o * 4),
			idleSensitivity: pp[UU + 36 + o],
			dynamicThrottle: pp[UU + 38 + o],
			minSleep: u32(pp, MM + 4 + o * 4),
			maxSleep: u32(pp, UU + 40 + o * 4),
			reducedLatencySleep: u32(pp, MM + 12 + o * 4),
			dozeS4Timeout: u32(pp, MM + 28 + o * 4),
			videoTimeout: u32(pp, UU + 56 + o * 4),
			spindownTimeout: u32(pp, UU + 64 + o * 4),
			optimizeForPower: pp[UU + 72 + o],
			fanThrottleTolerance: pp[UU + 74 + o],
			forcedThrottle: pp[UU + 76 + o],
			minThrottle: pp[MM + 36 + o],
			overThrottled: readAction(pp, MM + 40 + o * 12),
			powerButton: readAction(g, GU + 4 + o * 12),
			sleepButton: readAction(g, GU + 28 + o * 12),
			lidClose: readAction(g, GU + 52 + o * 12),
			lidOpenWake: u32(g, GM + 4 + o * 4),
			broadcastCapacityResolution: u32(g, GM + 12),
			winLogonFlags: flags & ENABLE_PASSWORD_LOGON ? WINLOGON_LOCK_ON_SLEEP : 0,
			videoDimDisplay: dc && flags & ENABLE_VIDEO_DIM_DISPLAY ? 1 : 0,
			discharge,
		};
	};
	return { ac: make(false), dc: make(true) };
}

// writes the system policies back into a global and a scheme policy (either may be
// skipped); fields the system policy does not carry keep what the buffer held
function splitFromSystem(ac: SysPolicy, dc: SysPolicy, g: Uint8Array | null, pp: Uint8Array | null): void {
	if (pp) {
		put32(pp, UU, 1);
		put32(pp, MM, 1);
		for (const [o, s] of [
			[0, ac],
			[1, dc],
		] as const) {
			writeAction(pp, UU + 4 + o * 12, s.idle);
			put32(pp, UU + 28 + o * 4, s.idleTimeout);
			pp[UU + 36 + o] = s.idleSensitivity;
			pp[UU + 38 + o] = s.dynamicThrottle;
			put32(pp, MM + 4 + o * 4, s.minSleep);
			put32(pp, UU + 40 + o * 4, s.maxSleep);
			put32(pp, MM + 12 + o * 4, s.reducedLatencySleep);
			put32(pp, MM + 20 + o * 4, 0); // DozeTimeout
			put32(pp, MM + 28 + o * 4, s.dozeS4Timeout);
			put32(pp, UU + 56 + o * 4, s.videoTimeout);
			put32(pp, UU + 64 + o * 4, s.spindownTimeout);
			pp[UU + 72 + o] = s.optimizeForPower;
			pp[UU + 74 + o] = s.fanThrottleTolerance;
			pp[UU + 76 + o] = s.forcedThrottle;
			pp[MM + 36 + o] = s.minThrottle;
			writeAction(pp, MM + 40 + o * 12, s.overThrottled);
		}
	}
	if (g) {
		put32(g, GU, 1);
		put32(g, GM, 1);
		for (const [o, s] of [
			[0, ac],
			[1, dc],
		] as const) {
			writeAction(g, GU + 4 + o * 12, s.powerButton);
			writeAction(g, GU + 28 + o * 12, s.sleepButton);
			writeAction(g, GU + 52 + o * 12, s.lidClose);
			put32(g, GM + 4 + o * 4, s.lidOpenWake);
			put32(g, GM + 12, s.broadcastCapacityResolution);
		}
		let flags = u32(g, GU + 172);
		flags = (dc.winLogonFlags | ac.winLogonFlags) & WINLOGON_LOCK_ON_SLEEP ? flags | ENABLE_PASSWORD_LOGON : flags & ~ENABLE_PASSWORD_LOGON;
		flags = dc.videoDimDisplay ? flags | ENABLE_VIDEO_DIM_DISPLAY : flags & ~ENABLE_VIDEO_DIM_DISPLAY;
		put32(g, GU + 172, flags >>> 0);
		for (let i = 0; i < 4; i++) writeLevel(g, GU + 76 + i * 24, dc.discharge[i]);
	}
}

interface Caps {
	s1: boolean;
	s2: boolean;
	s3: boolean;
	s4: boolean;
	s5: boolean;
	hiberFile: boolean;
	thermalControl: boolean;
	processorThrottle: boolean;
}

// SYSTEM_POWER_CAPABILITIES as GetPwrCapabilities reports them
async function capabilities(c: CoverageCall): Promise<Caps> {
	const p = c.scratch(76);
	try {
		await c.callHle(PP, 'GetPwrCapabilities', [p]);
		const b = (i: number): boolean => c.mem.readU8(p + i) !== 0;
		return {
			s1: b(3),
			s2: b(4),
			s3: b(5),
			s4: b(6),
			s5: b(7),
			hiberFile: b(8),
			thermalControl: b(13),
			processorThrottle: b(14),
		};
	} finally {
		c.mem.heapFree(p);
	}
}

const ACTION_NONE = 0;
const ACTION_SLEEP = 2;
const ACTION_HIBERNATE = 3;
const ACTION_SHUTDOWN = 4;
const ACTION_SHUTDOWN_OFF = 6;
const POWER_ACTION_CRITICAL = 0x8000_0000;
const S_WORKING = 1;
const S_S1 = 2;
const S_S2 = 3;
const S_S3 = 4;
const S_HIBERNATE = 5;
const S_SHUTDOWN = 6;

class InvalidPolicy extends Error {}

// the power policy manager's check of one policy against the platform: actions the
// machine cannot do are demoted, sleep states it lacks are substituted, and the
// throttle and idle values are brought into range
function verifyPolicy(p: SysPolicy, caps: Caps): void {
	if (p.revision !== 1) throw new InvalidPolicy();
	const sleepCount = (caps.s1 ? 1 : 0) + (caps.s2 ? 1 : 0) + (caps.s3 ? 1 : 0);
	const hiber = caps.s4 && caps.hiberFile;
	const action = (a: Action): void => {
		if (a.flags & POWER_ACTION_CRITICAL) a.flags = ((a.flags & ~3) | 4) >>> 0;
		for (;;) {
			const last = a.action;
			switch (a.action) {
				case ACTION_NONE:
				case ACTION_SHUTDOWN:
				case 5: // ShutdownReset
				case 7: // WarmEject
					break;
				case 1: // Reserved
					a.action = ACTION_SLEEP;
					break;
				case ACTION_SLEEP:
					if (sleepCount < 1) a.action = ACTION_NONE;
					break;
				case ACTION_HIBERNATE:
					if (!hiber) a.action = ACTION_SLEEP;
					break;
				case ACTION_SHUTDOWN_OFF:
					if (!caps.s5) a.action = ACTION_SHUTDOWN;
					break;
				default:
					throw new InvalidPolicy();
			}
			if (last === a.action) return;
		}
	};
	// lightest supported state at or below the request, else the next deeper one up to S3
	const state = (s: number): number => {
		if (s === 0 || s >= S_SHUTDOWN) throw new InvalidPolicy();
		if (s === S_WORKING) return s;
		if (s === S_HIBERNATE && !hiber) s = S_S3;
		if (s === S_S3 && !caps.s3) s = S_S2;
		if (s === S_S2 && !caps.s2) s = S_S1;
		if (s === S_S1 && !caps.s1) s = S_WORKING;
		if (s !== S_WORKING) return s;
		s = S_S1;
		if (s === S_S1 && !caps.s1) s = S_S2;
		if (s === S_S2 && !caps.s2) s = S_S3;
		if (s === S_S3 && !caps.s3) s = S_HIBERNATE;
		if (s === S_HIBERNATE) s = S_WORKING;
		return s;
	};
	if (p.maxSleep > S_S3) p.maxSleep = S_S3;
	// the default administrator policy: S1 to hibernate, any video and spindown timeout
	if (p.minSleep < S_S1) p.minSleep = S_S1;
	if (p.maxSleep > S_HIBERNATE) p.maxSleep = S_HIBERNATE;
	action(p.powerButton);
	action(p.sleepButton);
	action(p.lidClose);
	action(p.idle);
	p.lidOpenWake = state(p.lidOpenWake);
	p.minSleep = state(p.minSleep);
	p.maxSleep = state(p.maxSleep);
	p.reducedLatencySleep = state(p.reducedLatencySleep);
	for (const d of p.discharge) {
		if (!d.enable) continue;
		action(d.policy);
		d.minSystemState = state(d.minSystemState);
		if (d.policy.action === ACTION_SLEEP && d.minSystemState > S_S3) d.minSystemState = state(S_S3);
		if (d.batteryLevel > 100) d.batteryLevel = 100;
	}
	action(p.overThrottled);
	if (!caps.processorThrottle) {
		p.optimizeForPower = 0;
		p.fanThrottleTolerance = 100;
		p.forcedThrottle = 100;
	}
	if (!caps.thermalControl) p.fanThrottleTolerance = 100;
	if (!p.broadcastCapacityResolution) p.broadcastCapacityResolution = 100;
	if (p.idle.action === ACTION_HIBERNATE && !caps.s5) p.idle.action = ACTION_NONE;
	if (p.idle.action === ACTION_NONE) p.idleTimeout = 0;
	if (p.idleTimeout && p.idleTimeout < 60) p.idleTimeout = 60;
	if (p.idleSensitivity > 90) p.idleSensitivity = 90;
	if (p.idleTimeout > 0 && p.idleSensitivity === 0) p.idleSensitivity = 90;
	if (p.maxSleep < p.minSleep) p.maxSleep = p.minSleep;
	if (p.reducedLatencySleep > p.minSleep) p.reducedLatencySleep = p.minSleep;
	const throttle = (t: number, min: number): number => Math.max(Math.min(t, 100), min);
	p.minThrottle = 0;
	p.fanThrottleTolerance = throttle(p.fanThrottleTolerance, 20);
	p.minThrottle = throttle(p.minThrottle, 20);
	p.forcedThrottle = throttle(p.forcedThrottle, p.minThrottle);
	if (p.fanThrottleTolerance !== 100 || p.forcedThrottle !== 100) p.optimizeForPower = 1;
}

async function verifySystem(c: CoverageCall, sys: { ac: SysPolicy; dc: SysPolicy }): Promise<boolean> {
	const caps = await capabilities(c);
	try {
		verifyPolicy(sys.ac, caps);
		verifyPolicy(sys.dc, caps);
		return true;
	} catch (e) {
		if (e instanceof InvalidPolicy) return false;
		throw e;
	}
}

// the policies the power manager currently applies, per machine; the logon applies
// the active scheme (LoadCurrentPwrScheme), which is where a fresh machine starts
const current = new WeakMap<object, { ac: SysPolicy; dc: SysPolicy }>();
async function currentSystem(c: CoverageCall): Promise<{ ac: SysPolicy; dc: SysPolicy } | number> {
	const have = current.get(c.host.kernel);
	if (have) return structuredClone(have);
	const id = await activeSchemeId(c);
	if (id === null) return ERROR_FILE_NOT_FOUND;
	const pp = await readScheme(c, id);
	if (typeof pp === 'number') return pp;
	const g = await readGlobal(c);
	if (typeof g === 'number') return g;
	const sys = mergeToSystem(g, pp);
	if (!sys) return ERROR_REVISION_MISMATCH;
	if (!(await verifySystem(c, sys))) return ERROR_INVALID_DATA;
	current.set(c.host.kernel, structuredClone(sys));
	return sys;
}

const BOOL_RET = async (c: CoverageCall, fn: () => Promise<number | true>): Promise<void> => {
	await ensureStore(c);
	const r = await fn();
	if (r === true) return c.ret(1);
	c.fail(r);
};

// ---------------------------------------------------------------------------
// XP scheme API (BOOLEAN results; the strings are UTF-16, powrprof is a Unicode DLL)

def(PP, 'GetActivePwrScheme', 1, (c) =>
	BOOL_RET(c, async () => {
		if (c.arg(0) === 0) return ERROR_INVALID_PARAMETER;
		const id = await activeSchemeId(c);
		if (id === null) return lastRegError || ERROR_FILE_NOT_FOUND;
		c.mem.writeU32(c.arg(0), id >>> 0);
		return true;
	})
);

def(PP, 'ReadPwrScheme', 2, (c) =>
	BOOL_RET(c, async () => {
		const pp = await readScheme(c, c.arg(0));
		if (typeof pp === 'number') return pp;
		if (c.arg(1) === 0) return ERROR_INVALID_PARAMETER;
		c.mem.writeBytes(c.arg(1), pp);
		return true;
	})
);

def(PP, 'ReadGlobalPwrPolicy', 1, (c) =>
	BOOL_RET(c, async () => {
		const g = await readGlobal(c);
		if (typeof g === 'number') return g;
		if (c.arg(0) === 0) return ERROR_INVALID_PARAMETER;
		c.mem.writeBytes(c.arg(0), g);
		return true;
	})
);

// PWRSCHEMESENUMPROC(uiID, dwNameSize, lpszName, dwDescSize, lpszDesc, pPowerPolicy, lParam) -> BOOLEAN
def(PP, 'EnumPwrSchemes', 2, async (c) => {
	const [fn, lParam] = [c.arg(0), c.arg(1)];
	if (fn === 0) return c.fail(ERROR_INVALID_PARAMETER);
	await ensureStore(c);
	const hu = await regOpen(c, HKEY_CURRENT_USER, USER_POLICIES);
	if (hu === 0) return c.ret(0);
	const names: string[] = [];
	for (let i = 0; ; i++) {
		const n = await regEnumKey(c, hu, i);
		if (n === null) break;
		names.push(n);
	}
	await regClose(c, hu);
	// callback data lives only for the call: MAX_NAME_SIZE and MAX_DESC_SIZE buffers
	const nameBuf = c.scratch(66);
	const descBuf = c.scratch(1026);
	const ppBuf = c.scratch(POLICY_SIZE);
	let oneOk = false;
	try {
		for (const key of names) {
			const id = strToInt(key);
			if (id === null) continue;
			const r = await readHalves(c, USER_POLICIES, MACH_POLICIES, key, USER_SIZE, MACH_SIZE);
			if (typeof r === 'number' || r.name === null) continue;
			if (u32(r.user, 0) !== 1 || u32(r.mach, 0) !== 1) {
				c.mem.setLastError(ERROR_REVISION_MISMATCH);
				continue;
			}
			const name = r.name.slice(0, 32);
			c.mem.writeWString(nameBuf, name, 33);
			let pDesc = 0;
			let descSize = 1026;
			if (r.desc !== null) {
				const d = r.desc.slice(0, 512);
				c.mem.writeWString(descBuf, d, 513);
				pDesc = descBuf;
				descSize = (d.length + 1) * 2;
			}
			c.mem.writeBytes(ppBuf, r.user);
			c.mem.writeBytes(ppBuf + USER_SIZE, r.mach);
			const more = (await c.callGuest(fn, [id >>> 0, (name.length + 1) * 2, nameBuf, descSize, pDesc, ppBuf, lParam])) & 0xff;
			if (!more) {
				c.mem.setLastError(ERROR_NOT_ENOUGH_MEMORY);
				break;
			}
			oneOk = true;
		}
	} finally {
		c.mem.heapFree(nameBuf);
		c.mem.heapFree(descBuf);
		c.mem.heapFree(ppBuf);
	}
	c.ret(oneOk ? 1 : 0);
});

// WritePwrScheme(PUINT puiID, LPWSTR name, LPWSTR desc, PPOWER_POLICY): NEWSCHEME takes LastID + 1
def(PP, 'WritePwrScheme', 4, (c) =>
	BOOL_RET(c, async () => {
		const [pId, pName, pDesc, ppp] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
		if (ppp === 0) return ERROR_INVALID_PARAMETER;
		const pp = c.mem.readBytes(ppp, POLICY_SIZE).slice();
		if (u32(pp, UU) !== 1 || u32(pp, MM) !== 1) return ERROR_REVISION_MISMATCH;
		if (pId === 0 && pName === 0) return ERROR_INVALID_PARAMETER;
		let key = pName !== 0 ? c.str(pName, true) : '';
		if (pId !== 0) {
			let id = c.mem.readU32(pId);
			if (id === NEWSCHEME) {
				const hm = await regOpen(c, HKEY_LOCAL_MACHINE, MACH_POWERCFG, true);
				if (hm === 0) return lastRegError || ERROR_ACCESS_DENIED;
				try {
					id = ((strToInt(await regReadSz(c, hm, 'LastID')) ?? 5) + 1) >>> 0;
					const err = await regWriteSz(c, hm, 'LastID', String(id | 0));
					if (err !== ERROR_SUCCESS) return err;
				} finally {
					await regClose(c, hm);
				}
				c.mem.writeU32(pId, id);
			}
			key = String(id | 0);
		}
		const err = await writeHalves(
			c,
			USER_POLICIES,
			MACH_POLICIES,
			key,
			pp.slice(0, USER_SIZE),
			pp.slice(USER_SIZE),
			pName !== 0 && pId !== 0 ? c.str(pName, true) : null,
			pDesc !== 0 ? c.str(pDesc, true) : null
		);
		return err === ERROR_SUCCESS ? true : err;
	})
);

def(PP, 'WriteGlobalPwrPolicy', 1, (c) =>
	BOOL_RET(c, async () => {
		if (c.arg(0) === 0) return ERROR_INVALID_PARAMETER;
		const g = c.mem.readBytes(c.arg(0), GLOBAL_SIZE).slice();
		if (u32(g, GU) !== 1 || u32(g, GM) !== 1) return ERROR_REVISION_MISMATCH;
		const err = await writeHalves(c, USER_POWERCFG, MACH_POWERCFG, GLOBAL_KEY, g.slice(0, GUSER_SIZE), g.slice(GUSER_SIZE), null, null);
		return err === ERROR_SUCCESS ? true : err;
	})
);

// only the user half goes; the active scheme cannot be deleted
def(PP, 'DeletePwrScheme', 1, (c) =>
	BOOL_RET(c, async () => {
		const id = c.arg(0) | 0;
		const cur = await activeSchemeId(c);
		if (cur === null) return lastRegError || ERROR_FILE_NOT_FOUND;
		if (cur === id) return ERROR_ACCESS_DENIED;
		const hu = await regOpen(c, HKEY_CURRENT_USER, USER_POLICIES);
		if (hu === 0) return lastRegError || ERROR_FILE_NOT_FOUND;
		try {
			const err = await regDeleteKey(c, hu, String(id));
			return err === ERROR_SUCCESS ? true : err;
		} finally {
			await regClose(c, hu);
		}
	})
);

// SetActivePwrScheme(UINT id, PGLOBAL_POWER_POLICY, PPOWER_POLICY): either policy may be
// NULL (read from the store); both are written to the store and applied
def(PP, 'SetActivePwrScheme', 3, (c) =>
	BOOL_RET(c, async () => {
		const id = c.arg(0);
		const pp: Uint8Array | number = c.arg(2) !== 0 ? c.mem.readBytes(c.arg(2), POLICY_SIZE).slice() : await readScheme(c, id);
		if (typeof pp === 'number') return pp;
		const g: Uint8Array | number = c.arg(1) !== 0 ? c.mem.readBytes(c.arg(1), GLOBAL_SIZE).slice() : await readGlobal(c);
		if (typeof g === 'number') return g;
		const sys = mergeToSystem(g, pp);
		if (!sys) return ERROR_REVISION_MISMATCH;
		let err = await writeHalves(c, USER_POLICIES, MACH_POLICIES, String(id | 0), pp.slice(0, USER_SIZE), pp.slice(USER_SIZE), null, null);
		if (err !== ERROR_SUCCESS) return err;
		err = await writeHalves(c, USER_POWERCFG, MACH_POWERCFG, GLOBAL_KEY, g.slice(0, GUSER_SIZE), g.slice(GUSER_SIZE), null, null);
		if (err !== ERROR_SUCCESS) return err;
		if (!(await verifySystem(c, sys))) return ERROR_INVALID_DATA;
		current.set(c.host.kernel, structuredClone(sys));
		const h = await regOpen(c, HKEY_CURRENT_USER, USER_POWERCFG, true);
		if (h === 0) return lastRegError || ERROR_ACCESS_DENIED;
		try {
			err = await regWriteSz(c, h, 'CurrentPowerPolicy', String(id | 0));
		} finally {
			await regClose(c, h);
		}
		return err === ERROR_SUCCESS ? true : err;
	})
);

def(PP, 'GetCurrentPowerPolicies', 2, (c) =>
	BOOL_RET(c, async () => {
		const sys = await currentSystem(c);
		if (typeof sys === 'number') return sys;
		const [pg, pp] = [c.arg(0), c.arg(1)];
		const g = pg !== 0 ? c.mem.readBytes(pg, GLOBAL_SIZE).slice() : null;
		const p = pp !== 0 ? c.mem.readBytes(pp, POLICY_SIZE).slice() : null;
		splitFromSystem(sys.ac, sys.dc, g, p);
		if (g) c.mem.writeBytes(pg, g);
		if (p) c.mem.writeBytes(pp, p);
		return true;
	})
);

// ValidatePowerPolicies(PGLOBAL_POWER_POLICY, PPOWER_POLICY): both in/out; a NULL one
// stands for the current policy
def(PP, 'ValidatePowerPolicies', 2, (c) =>
	BOOL_RET(c, async () => {
		const cur = await currentSystem(c);
		if (typeof cur === 'number') return cur;
		const curG = new Uint8Array(GLOBAL_SIZE);
		const curP = new Uint8Array(POLICY_SIZE);
		splitFromSystem(cur.ac, cur.dc, curG, curP);
		const [pg, pp] = [c.arg(0), c.arg(1)];
		const g = pg !== 0 ? c.mem.readBytes(pg, GLOBAL_SIZE).slice() : curG;
		const p = pp !== 0 ? c.mem.readBytes(pp, POLICY_SIZE).slice() : curP;
		const sys = mergeToSystem(g, p);
		if (!sys) return ERROR_REVISION_MISMATCH;
		if (!(await verifySystem(c, sys))) return ERROR_INVALID_DATA;
		splitFromSystem(sys.ac, sys.dc, g, p);
		if (pg !== 0) c.mem.writeBytes(pg, g);
		if (pp !== 0) c.mem.writeBytes(pp, p);
		return true;
	})
);

// writing LastID back is the test XP uses: it fails for a user without HKLM write access
def(PP, 'CanUserWritePwrScheme', 0, (c) =>
	BOOL_RET(c, async () => {
		const hm = await regOpen(c, HKEY_LOCAL_MACHINE, MACH_POWERCFG);
		if (hm === 0) return lastRegError || ERROR_FILE_NOT_FOUND;
		try {
			const id = await regReadSz(c, hm, 'LastID');
			if (id === null) return lastRegError || ERROR_FILE_NOT_FOUND;
			const err = await regWriteSz(c, hm, 'LastID', id);
			return err === ERROR_SUCCESS ? true : err;
		} finally {
			await regClose(c, hm);
		}
	})
);

def(PP, 'GetPwrDiskSpindownRange', 2, async (c) => {
	const [pMax, pMin] = [c.arg(0), c.arg(1)];
	if (pMax === 0 || pMin === 0) return c.fail(ERROR_INVALID_PARAMETER);
	await ensureStore(c);
	const hm = await regOpen(c, HKEY_LOCAL_MACHINE, MACH_POWERCFG);
	if (hm === 0) return c.ret(0);
	const max = strToInt(await regReadSz(c, hm, 'DiskSpinDownMax'));
	const min = max === null ? null : strToInt(await regReadSz(c, hm, 'DiskSpinDownMin'));
	await regClose(c, hm);
	if (max !== null) c.mem.writeU32(pMax, max >>> 0);
	if (min !== null) c.mem.writeU32(pMin, min >>> 0);
	c.ret(max !== null && min !== null ? 1 : 0);
});

// an override exists when the user key carries AdminMaxSleep or AdminMaxVideoTimeout;
// ADMINISTRATOR_POWER_POLICY { MinSleep, MaxSleep, MinVideoTimeout, MaxVideoTimeout,
// MinSpindownTimeout, MaxSpindownTimeout }
def(PP, 'IsAdminOverrideActive', 1, async (c) => {
	await ensureStore(c);
	const h = await regOpen(c, HKEY_CURRENT_USER, USER_POWERCFG);
	let maxSleep: number | null = null;
	let maxVideo: number | null = null;
	if (h !== 0) {
		maxSleep = strToInt(await regReadSz(c, h, 'AdminMaxSleep'));
		maxVideo = strToInt(await regReadSz(c, h, 'AdminMaxVideoTimeout'));
		await regClose(c, h);
	}
	if (maxSleep === null && maxVideo === null) return c.ret(0);
	const p = c.arg(0);
	if (p !== 0) {
		const vals = [S_S1, maxSleep ?? S_HIBERNATE, 0, maxVideo ?? 0xffff_ffff, 0, 0xffff_ffff];
		vals.forEach((v, i) => c.mem.writeU32(p + i * 4, v >>> 0));
	}
	c.ret(1);
});

const capsCall = (test: (k: Caps) => boolean) => async (c: CoverageCall) => c.ret(test(await capabilities(c)) ? 1 : 0);
def(PP, 'IsPwrShutdownAllowed', 0, capsCall((k) => k.s5));
def(PP, 'IsPwrSuspendAllowed', 0, capsCall((k) => k.s1 || k.s2 || k.s3));
def(PP, 'IsPwrHibernateAllowed', 0, capsCall((k) => k.s4 && k.hiberFile));

// ---------------------------------------------------------------------------
// Vista Power* API over the Windows 7 desktop schemes

const SCHEME_BALANCED = '381b4222-f694-41f0-9685-ff5bb260df2e';
const SCHEME_HIGH = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c';
const SCHEME_SAVER = 'a1841308-3541-4fab-bc81-f71556f20b4a';
const NO_SUBGROUP = 'fea3413e-7e05-4911-9a71-700331f1c294';

const SCHEMES: ReadonlyArray<{ guid: string; name: string; desc: string }> = [
	{ guid: SCHEME_BALANCED, name: 'Balanced', desc: 'Automatically balances performance with energy consumption on capable hardware.' },
	{ guid: SCHEME_HIGH, name: 'High performance', desc: 'Favors performance, but may use more energy.' },
	{ guid: SCHEME_SAVER, name: 'Power saver', desc: "Saves energy by reducing your computer's performance where possible." },
];

interface Possible {
	value: number;
	name: string;
	desc: string;
}
interface Setting {
	guid: string;
	name: string;
	desc: string;
	// a range setting: min, max, increment and units
	range?: { min: number; max: number; inc: number; units: string };
	possible?: Possible[];
	// AC and DC values for Balanced, High performance, Power saver
	values: [number, number, number, number, number, number];
}
interface Subgroup {
	guid: string;
	name: string;
	desc: string;
	settings: Setting[];
}

const SECONDS = { min: 0, max: 0xffff_ffff, inc: 1, units: 'Seconds' };
const PERCENT = { min: 0, max: 100, inc: 1, units: '%' };
const offOn = (off: string, on: string): Possible[] => [
	{ value: 0, name: off, desc: off },
	{ value: 1, name: on, desc: on },
];
const buttonActions: Possible[] = [
	{ value: 0, name: 'Do nothing', desc: 'Do nothing' },
	{ value: 1, name: 'Sleep', desc: 'Sleep' },
	{ value: 2, name: 'Hibernate', desc: 'Hibernate' },
	{ value: 3, name: 'Shut down', desc: 'Shut down' },
];

const SUBGROUPS: ReadonlyArray<Subgroup> = [
	{
		guid: NO_SUBGROUP,
		name: 'Settings belonging to no subgroup',
		desc: 'Settings in this subgroup are not part of any other subgroup.',
		settings: [
			{
				guid: '0e796bdb-100d-47d6-a2d5-f7d2daa51f51',
				name: 'Require a password on wakeup',
				desc: 'Specify whether or not a password is required to unlock the system when it wakes from sleep.',
				possible: [
					{ value: 0, name: 'No', desc: 'Do not require a password on wakeup' },
					{ value: 1, name: 'Yes', desc: 'Require a password on wakeup' },
				],
				values: [1, 1, 1, 1, 1, 1],
			},
		],
	},
	{
		guid: '0012ee47-9041-4b5d-9b77-535fba8b1442',
		name: 'Hard disk',
		desc: 'Configure power management settings for hard disks.',
		settings: [
			{
				guid: '6738e2c4-e8a5-4a42-b16a-e040e769756e',
				name: 'Turn off hard disk after',
				desc: 'Specify the time after which the hard disk is turned off.',
				range: SECONDS,
				values: [1200, 600, 1200, 1200, 1200, 600],
			},
		],
	},
	{
		guid: '238c9fa8-0aad-41ed-83f4-97be242c8f20',
		name: 'Sleep',
		desc: 'Configure sleep and wake settings.',
		settings: [
			{
				guid: '29f6c1db-86da-48c5-9fdb-f2b67b1f44da',
				name: 'Sleep after',
				desc: 'Specify the time after which the computer goes to sleep.',
				range: SECONDS,
				values: [1800, 900, 0, 3600, 900, 600],
			},
			{
				guid: '94ac6d29-73ce-41a6-809f-6363ba21b47e',
				name: 'Allow hybrid sleep',
				desc: 'Specify whether the computer uses hybrid sleep, which saves the open programs and documents to disk and keeps them in memory.',
				possible: offOn('Off', 'On'),
				values: [1, 1, 1, 1, 1, 1],
			},
			{
				guid: '9d7815a6-7ee4-497e-8888-515a05f02364',
				name: 'Hibernate after',
				desc: 'Specify the time after which the computer hibernates.',
				range: SECONDS,
				values: [0, 0, 0, 0, 0, 0],
			},
			{
				guid: 'bd3b718a-0680-4d9d-8ab2-e1d2b4ac806d',
				name: 'Allow wake timers',
				desc: 'Specify whether timed events can wake the computer from sleep.',
				possible: offOn('Disable', 'Enable'),
				values: [1, 1, 1, 1, 1, 1],
			},
		],
	},
	{
		guid: '4f971e89-eebd-4455-a8de-9e59040e7347',
		name: 'Power buttons and lid',
		desc: 'Configure what the power buttons and the lid do.',
		settings: [
			{
				guid: '7648efa3-dd9c-4e3e-b566-50f929386280',
				name: 'Power button action',
				desc: 'Specify the action the computer takes when the power button is pressed.',
				possible: buttonActions,
				values: [3, 3, 3, 3, 3, 3],
			},
			{
				guid: '96996bc0-ad50-47ec-923b-6f41874dd9eb',
				name: 'Sleep button action',
				desc: 'Specify the action the computer takes when the sleep button is pressed.',
				possible: buttonActions,
				values: [1, 1, 1, 1, 1, 1],
			},
		],
	},
	{
		guid: '54533251-82be-4824-96c1-47b60b740d00',
		name: 'Processor power management',
		desc: 'Configure the processor power management settings.',
		settings: [
			{
				guid: '893dee8e-2bef-41e0-89c6-b55d0929964c',
				name: 'Minimum processor state',
				desc: 'Specify the minimum performance state of the processor, in percent.',
				range: PERCENT,
				values: [5, 5, 100, 5, 5, 5],
			},
			{
				guid: 'bc5038f7-23e0-4960-96da-33abaf5935ec',
				name: 'Maximum processor state',
				desc: 'Specify the maximum performance state of the processor, in percent.',
				range: PERCENT,
				values: [100, 100, 100, 100, 100, 100],
			},
		],
	},
	{
		guid: '7516b95f-f776-4464-8c53-06167f40cc99',
		name: 'Display',
		desc: 'Configure the display power management settings.',
		settings: [
			{
				guid: '3c0bc021-c8a8-4e07-a973-6b14cbcb2b7e',
				name: 'Turn off display after',
				desc: 'Specify the time after which the display is turned off.',
				range: SECONDS,
				values: [600, 300, 900, 600, 300, 120],
			},
		],
	},
];

const POWER_SCHEMES_KEY = 'SYSTEM\\CurrentControlSet\\Control\\Power\\User\\PowerSchemes';
const ACCESS_SCHEME = 16;
const ACCESS_SUBGROUP = 17;
const ACCESS_INDIVIDUAL_SETTING = 18;

const guidArg = (c: CoverageCall, i: number): string | null => (c.arg(i) === 0 ? null : readGuid(c.mem, c.arg(i)).slice(1, -1).toLowerCase());
const findScheme = (g: string | null) => SCHEMES.find((s) => s.guid === g);
const findSubgroup = (g: string | null) => SUBGROUPS.find((s) => s.guid === (g ?? NO_SUBGROUP));
const findSetting = (sub: string | null, set: string | null): Setting | undefined =>
	findSubgroup(sub)?.settings.find((s) => s.guid === set);

// fills a caller buffer of *pSize bytes: a NULL buffer only asks for the size
const fillBuffer = (c: CoverageCall, buf: number, pSize: number, data: Uint8Array): number => {
	if (pSize === 0) return ERROR_INVALID_PARAMETER;
	const have = c.mem.readU32(pSize);
	c.mem.writeU32(pSize, data.length);
	if (buf === 0) return ERROR_SUCCESS;
	if (have < data.length) return ERROR_MORE_DATA;
	c.mem.writeBytes(buf, data);
	return ERROR_SUCCESS;
};
const dword = (v: number): Uint8Array => new Uint8Array([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24]);
const guidBytes = (c: CoverageCall, g: string): Uint8Array => {
	const p = c.scratch(16);
	writeGuid(c.mem, p, g);
	const b = c.mem.readBytes(p, 16).slice();
	c.mem.heapFree(p);
	return b;
};

async function activeVistaScheme(c: CoverageCall): Promise<string> {
	const h = await regOpen(c, HKEY_LOCAL_MACHINE, POWER_SCHEMES_KEY);
	if (h === 0) return SCHEME_BALANCED;
	const v = await regReadSz(c, h, 'ActivePowerScheme');
	await regClose(c, h);
	return v && findScheme(v.toLowerCase()) ? v.toLowerCase() : SCHEME_BALANCED;
}

async function settingValue(c: CoverageCall, scheme: string, sub: string | null, set: Setting, dc: boolean): Promise<number> {
	const h = await regOpen(c, HKEY_LOCAL_MACHINE, `${POWER_SCHEMES_KEY}\\${scheme}\\${sub ?? NO_SUBGROUP}\\${set.guid}`);
	if (h !== 0) {
		const v = await regReadDword(c, h, dc ? 'DCSettingIndex' : 'ACSettingIndex');
		await regClose(c, h);
		if (v !== null) return v;
	}
	return set.values[SCHEMES.findIndex((s) => s.guid === scheme) * 2 + (dc ? 1 : 0)];
}

// PowerGetActiveScheme(HKEY, GUID **): the GUID is LocalAlloc'd for the caller to LocalFree
def(PP, 'PowerGetActiveScheme', 2, async (c) => {
	if (c.arg(1) === 0) return c.ret(ERROR_INVALID_PARAMETER);
	const p = await c.callHle('kernel32.dll', 'LocalAlloc', [0, 16]);
	if (p === 0) return c.ret(ERROR_NOT_ENOUGH_MEMORY);
	writeGuid(c.mem, p, await activeVistaScheme(c));
	c.mem.writeU32(c.arg(1), p);
	c.ret(ERROR_SUCCESS);
});

def(PP, 'PowerSetActiveScheme', 2, async (c) => {
	const g = guidArg(c, 1);
	if (!findScheme(g)) return c.ret(ERROR_FILE_NOT_FOUND);
	const h = await regOpen(c, HKEY_LOCAL_MACHINE, POWER_SCHEMES_KEY, true);
	if (h === 0) return c.ret(lastRegError || ERROR_ACCESS_DENIED);
	const err = await regWriteSz(c, h, 'ActivePowerScheme', g as string);
	await regClose(c, h);
	c.ret(err);
});

// PowerEnumerate(HKEY, SchemeGuid, SubGroupGuid, AccessFlags, Index, Buffer, BufferSize*)
def(PP, 'PowerEnumerate', 7, (c) => {
	const [flags, index, buf, pSize] = [c.arg(3), c.arg(4), c.arg(5), c.arg(6)];
	let list: string[];
	if (flags === ACCESS_SCHEME) list = SCHEMES.map((s) => s.guid);
	else if (flags === ACCESS_SUBGROUP) {
		if (c.arg(1) !== 0 && !findScheme(guidArg(c, 1))) return c.ret(ERROR_FILE_NOT_FOUND);
		list = SUBGROUPS.filter((s) => s.guid !== NO_SUBGROUP).map((s) => s.guid);
	} else if (flags === ACCESS_INDIVIDUAL_SETTING) {
		const sub = findSubgroup(guidArg(c, 2));
		if (!sub) return c.ret(ERROR_FILE_NOT_FOUND);
		list = sub.settings.map((s) => s.guid);
	} else return c.ret(ERROR_INVALID_PARAMETER);
	if (index >= list.length) return c.ret(ERROR_NO_MORE_ITEMS);
	c.ret(fillBuffer(c, buf, pSize, guidBytes(c, list[index])));
});

const readValue = (dc: boolean) => async (c: CoverageCall) => {
	const scheme = guidArg(c, 1);
	if (!findScheme(scheme)) return c.ret(ERROR_FILE_NOT_FOUND);
	const set = findSetting(guidArg(c, 2), guidArg(c, 3));
	if (!set) return c.ret(ERROR_FILE_NOT_FOUND);
	const v = await settingValue(c, scheme as string, guidArg(c, 2), set, dc);
	if (c.arg(4) !== 0) c.mem.writeU32(c.arg(4), REG_DWORD);
	c.ret(fillBuffer(c, c.arg(5), c.arg(6), dword(v)));
};
def(PP, 'PowerReadACValue', 7, readValue(false));
def(PP, 'PowerReadDCValue', 7, readValue(true));

const readIndex = (dc: boolean) => async (c: CoverageCall) => {
	const scheme = guidArg(c, 1);
	if (!findScheme(scheme)) return c.ret(ERROR_FILE_NOT_FOUND);
	const set = findSetting(guidArg(c, 2), guidArg(c, 3));
	if (!set) return c.ret(ERROR_FILE_NOT_FOUND);
	if (c.arg(4) === 0) return c.ret(ERROR_INVALID_PARAMETER);
	c.mem.writeU32(c.arg(4), await settingValue(c, scheme as string, guidArg(c, 2), set, dc));
	c.ret(ERROR_SUCCESS);
};
def(PP, 'PowerReadACValueIndex', 5, readIndex(false));
def(PP, 'PowerReadDCValueIndex', 5, readIndex(true));

const writeIndex = (dc: boolean) => async (c: CoverageCall) => {
	const scheme = guidArg(c, 1);
	if (!findScheme(scheme)) return c.ret(ERROR_FILE_NOT_FOUND);
	const sub = guidArg(c, 2);
	const set = findSetting(sub, guidArg(c, 3));
	if (!set) return c.ret(ERROR_FILE_NOT_FOUND);
	const v = c.arg(4);
	if (set.range && (v < set.range.min || v > set.range.max)) return c.ret(ERROR_INVALID_PARAMETER);
	if (set.possible && !set.possible.some((p) => p.value === v)) return c.ret(ERROR_INVALID_PARAMETER);
	const h = await regOpen(c, HKEY_LOCAL_MACHINE, `${POWER_SCHEMES_KEY}\\${scheme}\\${sub ?? NO_SUBGROUP}\\${set.guid}`, true);
	if (h === 0) return c.ret(lastRegError || ERROR_ACCESS_DENIED);
	const err = await regWriteDword(c, h, dc ? 'DCSettingIndex' : 'ACSettingIndex', v);
	await regClose(c, h);
	c.ret(err);
};
def(PP, 'PowerWriteACValueIndex', 5, writeIndex(false));
def(PP, 'PowerWriteDCValueIndex', 5, writeIndex(true));

// the deepest GUID given names the object: setting, else subgroup, else scheme
const describe = (pick: 'name' | 'desc') => (c: CoverageCall) => {
	const [scheme, sub, set] = [guidArg(c, 1), guidArg(c, 2), guidArg(c, 3)];
	let text: string | undefined;
	if (set !== null) text = findSetting(sub, set)?.[pick];
	else if (sub !== null) text = findSubgroup(sub)?.[pick];
	else if (scheme !== null) text = findScheme(scheme)?.[pick];
	if (text === undefined) return c.ret(ERROR_FILE_NOT_FOUND);
	c.ret(fillBuffer(c, c.arg(4), c.arg(5), utf16(`${text}\0`)));
};
def(PP, 'PowerReadFriendlyName', 6, describe('name'));
def(PP, 'PowerReadDescription', 6, describe('desc'));

// PowerReadPossibleValue(HKEY, SubGroup, Setting, Type*, Index, Buffer, BufferSize*)
def(PP, 'PowerReadPossibleValue', 7, (c) => {
	const p = findSetting(guidArg(c, 1), guidArg(c, 2))?.possible?.[c.arg(4)];
	if (!p) return c.ret(ERROR_FILE_NOT_FOUND);
	if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), REG_DWORD);
	c.ret(fillBuffer(c, c.arg(5), c.arg(6), dword(p.value)));
});
const possibleText = (pick: 'name' | 'desc') => (c: CoverageCall) => {
	const p = findSetting(guidArg(c, 1), guidArg(c, 2))?.possible?.[c.arg(3)];
	if (!p) return c.ret(ERROR_FILE_NOT_FOUND);
	c.ret(fillBuffer(c, c.arg(4), c.arg(5), utf16(`${p[pick]}\0`)));
};
def(PP, 'PowerReadPossibleFriendlyName', 6, possibleText('name'));
def(PP, 'PowerReadPossibleDescription', 6, possibleText('desc'));

const rangeField = (pick: 'min' | 'max' | 'inc') => (c: CoverageCall) => {
	const r = findSetting(guidArg(c, 1), guidArg(c, 2))?.range;
	if (!r) return c.ret(ERROR_FILE_NOT_FOUND);
	if (c.arg(3) === 0) return c.ret(ERROR_INVALID_PARAMETER);
	c.mem.writeU32(c.arg(3), r[pick] >>> 0);
	c.ret(ERROR_SUCCESS);
};
def(PP, 'PowerReadValueMin', 4, rangeField('min'));
def(PP, 'PowerReadValueMax', 4, rangeField('max'));
def(PP, 'PowerReadValueIncrement', 4, rangeField('inc'));

def(PP, 'PowerReadValueUnitsSpecifier', 5, (c) => {
	const r = findSetting(guidArg(c, 1), guidArg(c, 2))?.range;
	if (!r) return c.ret(ERROR_FILE_NOT_FOUND);
	c.ret(fillBuffer(c, c.arg(3), c.arg(4), utf16(`${r.units}\0`)));
});

// none of these settings carries ATTRIBUTE_HIDE (1)
def(PP, 'PowerReadSettingAttributes', 2, (c) => c.ret(0));

// PowerOpenSystemPowerKey(PHKEY, REGSAM, BOOL OpenExisting): the key the schemes live under
def(PP, 'PowerOpenSystemPowerKey', 3, async (c) => {
	if (c.arg(0) === 0) return c.ret(ERROR_INVALID_PARAMETER);
	const h = await regOpen(c, HKEY_LOCAL_MACHINE, POWER_SCHEMES_KEY, c.arg(2) === 0);
	c.mem.writeU32(c.arg(0), h);
	c.ret(h !== 0 ? ERROR_SUCCESS : lastRegError || ERROR_FILE_NOT_FOUND);
});

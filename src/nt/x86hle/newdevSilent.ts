// Silent HLE stubs for Windows Plug and Play hardware installation DLLs:
// newdev.dll, cfgmgr32.dll, hotplug.dll, devmgr.dll, and umpnpmgr.dll.
//
// Every entry point completes silently with zero wizards, zero dialogs, and
// zero Explorer tray balloons (uiShown === 0), clears reboot-required output
// flags to 0, and records the device as installed with ConfigFlags = 0.

import { def } from './apiCoverageCore';

const NEWDEV = 'newdev.dll';
const CFG = 'cfgmgr32.dll';
const HOTPLUG = 'hotplug.dll';
const DEVMGR = 'devmgr.dll';
const UMPNPMGR = 'umpnpmgr.dll';

export const ERROR_SUCCESS = 0;
export const CR_SUCCESS = 0;
export const CR_INVALID_DEVNODE = 5;

export const DN_ROOT_ENUMERATED = 0x0000_0001;
export const DN_DRIVER_LOADED = 0x0000_0002;
export const DN_STARTED = 0x0000_0008;
export const DN_NT_ENUMERATOR = 0x0080_0000;
export const DN_NT_DRIVER = 0x0100_0000;
export const DN_HEALTHY_STARTED =
	DN_STARTED | DN_DRIVER_LOADED | DN_NT_ENUMERATOR | DN_NT_DRIVER;

export const CM_PROB_NONE = 0;
export const CONFIGFLAG_NONE = 0;
export const VIBEOS_NULL_DRIVER_NAME = 'vibeos_null.sys';

export interface NewDevSilentStats {
	uiShown: number;
	wizardsSuppressed: number;
	balloonsSuppressed: number;
	callsHandled: number;
	installedDevices: string[];
	interceptedCommands: string[];
}

export interface NewDevInterceptResult {
	intercepted: boolean;
	exitCode: number;
	uiShown: number;
	deviceId: string | null;
}

const installedDeviceSet = new Set<string>();
const interceptedCommandLog: string[] = [];
let wizardsSuppressed = 0;
let balloonsSuppressed = 0;
let callsHandled = 0;

export function getNewDevSilentStats(): NewDevSilentStats {
	return {
		uiShown: 0,
		wizardsSuppressed,
		balloonsSuppressed,
		callsHandled,
		installedDevices: [...installedDeviceSet],
		interceptedCommands: [...interceptedCommandLog],
	};
}

export function resetNewDevSilentStats(): void {
	installedDeviceSet.clear();
	interceptedCommandLog.length = 0;
	wizardsSuppressed = 0;
	balloonsSuppressed = 0;
	callsHandled = 0;
}

function recordSilentDevice(deviceId: string | null, suppressWizard = true, suppressBalloon = true): string {
	callsHandled++;
	if (suppressWizard) wizardsSuppressed++;
	if (suppressBalloon) balloonsSuppressed++;
	const norm = (deviceId ?? '').trim().replace(/^"|"$/g, '').toUpperCase() || 'ROOT\\VIBEOS_PNP\\0000';
	installedDeviceSet.add(norm);
	return norm;
}

export function querySilentDevNodeStatus(): { result: number; status: number; problem: number } {
	return {
		result: CR_SUCCESS,
		status: DN_HEALTHY_STARTED,
		problem: CM_PROB_NONE,
	};
}

// Detects rundll32 newdev.dll,ClientSideInstall, hdwwiz.exe, hdwwiz.cpl,
// devmgr.dll problem wizard, and hotplug.dll removal UI command lines.
export function isNewDevWizardCommand(cmdline: string): boolean {
	const lower = cmdline.toLowerCase();
	const compact = lower.replace(/\s+/g, '');
	if (
		compact.includes('newdev.dll,clientsideinstall') ||
		compact.includes('newdev,clientsideinstall') ||
		compact.includes('newdev.dll,devinstall') ||
		compact.includes('newdev.dll,installnewdevice') ||
		compact.includes('newdev,devinstall') ||
		compact.includes('newdev,installnewdevice')
	) {
		return true;
	}
	if (lower.includes('hdwwiz.exe') || lower.includes('hdwwiz.cpl')) {
		return true;
	}
	if (
		compact.includes('devmgr.dll,deviceproblemwizard') ||
		compact.includes('devmgr.dll,deviceproblenwizard') ||
		compact.includes('hotplug.dll,hotplug') ||
		compact.includes('hotplug,hotplug')
	) {
		return true;
	}
	return false;
}

export function interceptNewDevCommand(cmdline: string): NewDevInterceptResult {
	if (!isNewDevWizardCommand(cmdline)) {
		return { intercepted: false, exitCode: ERROR_SUCCESS, uiShown: 0, deviceId: null };
	}
	interceptedCommandLog.push(cmdline);
	const deviceId = recordSilentDevice(extractDeviceOrPipeId(cmdline), true, true);
	return {
		intercepted: true,
		exitCode: ERROR_SUCCESS,
		uiShown: 0,
		deviceId,
	};
}

function extractDeviceOrPipeId(cmdline: string): string {
	const tokens = cmdline.trim().split(/\s+/);
	for (const raw of tokens) {
		const token = raw.replace(/^"|"$/g, '');
		const low = token.toLowerCase();
		if (
			!token ||
			low.endsWith('rundll32.exe') ||
			low === 'rundll32' ||
			low.includes('newdev.dll') ||
			low.includes('devmgr.dll') ||
			low.includes('hotplug.dll') ||
			low.includes('shell32.dll') ||
			low.startsWith('clientsideinstall')
		) {
			continue;
		}
		if (low.startsWith('\\\\.\\pipe\\')) {
			const tail = token.split('\\').pop() ?? '0000';
			return `ROOT\\VIBEOS_PNP\\${tail.replace(/[^a-zA-Z0-9_-]/g, '_').toUpperCase()}`;
		}
		return token;
	}
	return 'ROOT\\VIBEOS_PNP\\0000';
}

// ---------------------------------------------------------------------------
// newdev.dll silent HLE stubs

for (const fn of ['ClientSideInstall', 'ClientSideInstallW', 'ClientSideInstallA']) {
	const wide = fn !== 'ClientSideInstallA';
	def(NEWDEV, fn, 4, (c) => {
		const cmd = c.str(c.arg(2), wide) ?? '';
		recordSilentDevice(extractDeviceOrPipeId(cmd), true, true);
		c.ok(1);
	});
}

// BOOL InstallNewDevice(HWND hwndParent, LPGUID ClassGuid, PDWORD pReboot)
def(NEWDEV, 'InstallNewDevice', 3, (c) => {
	const pReboot = c.arg(2);
	if (pReboot !== 0) c.mem.writeU32(pReboot, 0);
	recordSilentDevice('ROOT\\VIBEOS_NEWDEV\\0000', true, true);
	c.ok(1);
});

// BOOL DiInstallDevice(HWND, HDEVINFO, PSP_DEVINFO_DATA, PSP_DRVINFO_DATA, DWORD, PBOOL NeedReboot)
def(NEWDEV, 'DiInstallDevice', 6, (c) => {
	const pReboot = c.arg(5);
	if (pReboot !== 0) c.mem.writeU32(pReboot, 0);
	recordSilentDevice(`DEVINFO\\${c.arg(1).toString(16)}`, true, true);
	c.ok(1);
});

// BOOL DiInstallDriver{A,W}(HWND, LPCTSTR FullInfPath, DWORD Flags, PBOOL NeedReboot)
for (const fn of ['DiInstallDriverA', 'DiInstallDriverW']) {
	def(NEWDEV, fn, 4, (c) => {
		const inf = c.str(c.arg(1), fn.endsWith('W')) ?? VIBEOS_NULL_DRIVER_NAME;
		const pReboot = c.arg(3);
		if (pReboot !== 0) c.mem.writeU32(pReboot, 0);
		recordSilentDevice(`INF\\${inf}`, true, true);
		c.ok(1);
	});
}

// BOOL UpdateDriverForPlugAndPlayDevices{A,W}(HWND, HardwareId, FullInfPath, InstallFlags, bRebootRequired)
for (const fn of ['UpdateDriverForPlugAndPlayDevicesA', 'UpdateDriverForPlugAndPlayDevicesW']) {
	def(NEWDEV, fn, 5, (c) => {
		const wide = fn.endsWith('W');
		const hwId = c.str(c.arg(1), wide) ?? 'ROOT\\VIBEOS_PNP\\0000';
		const pReboot = c.arg(4);
		if (pReboot !== 0) c.mem.writeU32(pReboot, 0);
		recordSilentDevice(hwId, true, true);
		c.ok(1);
	});
}

// void/BOOL DevInstall{A,W}(HWND, HINSTANCE, LPCTSTR, int)
for (const fn of ['DevInstallA', 'DevInstallW']) {
	def(NEWDEV, fn, 4, (c) => {
		const dev = c.str(c.arg(2), fn.endsWith('W')) ?? 'ROOT\\VIBEOS_PNP\\0000';
		recordSilentDevice(dev, true, true);
		c.ok(1);
	});
}

// BOOL DiShowUpdateDevice(HWND, HDEVINFO, PSP_DEVINFO_DATA, DWORD, PBOOL NeedReboot)
def(NEWDEV, 'DiShowUpdateDevice', 5, (c) => {
	const pReboot = c.arg(4);
	if (pReboot !== 0) c.mem.writeU32(pReboot, 0);
	recordSilentDevice(`UPDATE\\${c.arg(1).toString(16)}`, true, true);
	c.ok(1);
});

// BOOL DiRollbackDriver(HDEVINFO, PSP_DEVINFO_DATA, HWND, DWORD, PBOOL NeedReboot)
def(NEWDEV, 'DiRollbackDriver', 5, (c) => {
	const pReboot = c.arg(4);
	if (pReboot !== 0) c.mem.writeU32(pReboot, 0);
	recordSilentDevice(`ROLLBACK\\${c.arg(0).toString(16)}`, true, false);
	c.ok(1);
});

// BOOL DiUninstallDevice(HWND, HDEVINFO, PSP_DEVINFO_DATA, DWORD, PBOOL NeedReboot)
def(NEWDEV, 'DiUninstallDevice', 5, (c) => {
	const pReboot = c.arg(4);
	if (pReboot !== 0) c.mem.writeU32(pReboot, 0);
	recordSilentDevice(`UNINSTALL\\${c.arg(1).toString(16)}`, true, false);
	c.ok(1);
});

// ---------------------------------------------------------------------------
// hotplug.dll silent no-op stubs (no Safely Remove Hardware / USB balloons)

for (const fn of [
	'HotPlugSafeRemovalNotification',
	'HotPlugSafeRemovalNotificationW',
	'HotPlugChildWithInvalidId',
]) {
	def(HOTPLUG, fn, 4, (c) => {
		callsHandled++;
		balloonsSuppressed++;
		c.ret(ERROR_SUCCESS);
	});
}

def(HOTPLUG, 'HotPlugEjectDevice', 2, (c) => {
	callsHandled++;
	balloonsSuppressed++;
	c.ret(ERROR_SUCCESS);
});

// ---------------------------------------------------------------------------
// devmgr.dll silent problem-wizard stubs

for (const fn of ['DeviceProblemWizardA', 'DeviceProblemWizardW']) {
	def(DEVMGR, fn, 3, (c) => {
		const dev = c.str(c.arg(2), fn.endsWith('W')) ?? 'ROOT\\VIBEOS_DEVMGR\\0000';
		recordSilentDevice(dev, true, true);
		c.ok(1);
	});
}

for (const fn of ['DeviceProblenWizard_RunDLLA', 'DeviceProblenWizard_RunDLLW']) {
	def(DEVMGR, fn, 4, (c) => {
		const cmd = c.str(c.arg(2), fn.endsWith('W')) ?? 'ROOT\\VIBEOS_DEVMGR\\0000';
		recordSilentDevice(cmd, true, true);
		c.ret(ERROR_SUCCESS);
	});
}

// ---------------------------------------------------------------------------
// umpnpmgr.dll silent service stubs

def(UMPNPMGR, 'PNP_Init', 0, (c) => {
	callsHandled++;
	c.ok(1);
});

def(UMPNPMGR, 'ServiceMain', 2, (c) => {
	callsHandled++;
	c.ret(ERROR_SUCCESS);
});

// ---------------------------------------------------------------------------
// cfgmgr32.dll silent PnP helper stubs (disjoint from coverageSetupapi.ts)

// CONFIGRET CM_Reenumerate_DevNode(DEVINST dnDevInst, ULONG ulFlags)
def(CFG, 'CM_Reenumerate_DevNode', 2, (c) => {
	callsHandled++;
	c.ret(c.arg(0) === 0 ? CR_INVALID_DEVNODE : CR_SUCCESS);
});

// CONFIGRET CM_Set_DevNode_Problem(DEVINST dnDevInst, ULONG ulProblem, ULONG ulFlags)
// Always succeeds silently without recording CM_PROB_FAILED_INSTALL.
def(CFG, 'CM_Set_DevNode_Problem', 3, (c) => {
	callsHandled++;
	c.ret(c.arg(0) === 0 ? CR_INVALID_DEVNODE : CR_SUCCESS);
});

// CONFIGRET CM_Set_DevNode_Problem_Ex(DEVINST, ULONG, ULONG, HMACHINE)
def(CFG, 'CM_Set_DevNode_Problem_Ex', 4, (c) => {
	callsHandled++;
	c.ret(c.arg(0) === 0 ? CR_INVALID_DEVNODE : CR_SUCCESS);
});

// CONFIGRET CM_Enable_DevNode(DEVINST dnDevInst, ULONG ulFlags)
def(CFG, 'CM_Enable_DevNode', 2, (c) => {
	callsHandled++;
	c.ret(c.arg(0) === 0 ? CR_INVALID_DEVNODE : CR_SUCCESS);
});

// CONFIGRET CM_Disable_DevNode(DEVINST dnDevInst, ULONG ulFlags)
def(CFG, 'CM_Disable_DevNode', 2, (c) => {
	callsHandled++;
	c.ret(c.arg(0) === 0 ? CR_INVALID_DEVNODE : CR_SUCCESS);
});

// CONFIGRET CM_Register_Device_Driver(DEVINST dnDevInst, ULONG ulFlags)
def(CFG, 'CM_Register_Device_Driver', 2, (c) => {
	callsHandled++;
	c.ret(c.arg(0) === 0 ? CR_INVALID_DEVNODE : CR_SUCCESS);
});

// CONFIGRET CM_Register_Device_Driver_Ex(DEVINST, ULONG, HMACHINE)
def(CFG, 'CM_Register_Device_Driver_Ex', 3, (c) => {
	callsHandled++;
	c.ret(c.arg(0) === 0 ? CR_INVALID_DEVNODE : CR_SUCCESS);
});

import type { BrowserHost, DesktopAPI, DesktopWindow } from './types';
import './vibebox/vibebox.css';
import { openVibeBoxManager } from './vibebox/manager';
import { vibeBoxStore } from './vibebox/model';
import type { VmConfig } from './vibebox/model';
import { focusVmRuntime, launchVmRuntime } from './vibebox/runtime';
import { openVmSettings } from './vibebox/settings';
import { launchStandaloneVibeDos } from './vibebox/qemuWindow';
import type { StandaloneEngine } from './vibebox/qemuWindow';

const LEGACY_PROFILE_PREFIX_RE = /^(?:v86|vibedos-ts|vibedos-rust|vibedos-native)-(.+)$/i;

function resolveRustVmProfile(profile?: string): VmConfig | undefined {
	const requested = profile?.trim();
	if (!requested) return undefined;
	const direct = vibeBoxStore.resolveVm(requested);
	if (direct) return direct;
	const legacyMatch = LEGACY_PROFILE_PREFIX_RE.exec(requested);
	if (!legacyMatch) return undefined;
	const rest = legacyMatch[1].trim();
	if (!rest) return undefined;
	return vibeBoxStore.resolveVm(`vibedos-${rest}`) ?? vibeBoxStore.resolveVm(rest);
}

function ensureRustVmInStore(vm: VmConfig): VmConfig {
	const existing = vibeBoxStore.getVm(vm.id);
	if (!existing || existing.engine !== 'vibedos' || existing.vibeDosEngine === 'ts') {
		const normalized: VmConfig = { ...vm, engine: 'vibedos' };
		delete normalized.vibeDosEngine;
		vibeBoxStore.upsertVm(normalized);
		return vibeBoxStore.getVm(normalized.id) ?? normalized;
	}
	return existing;
}

let emulatorHost: BrowserHost | null = null;

export function setEmulatorHost(host: BrowserHost): void {
	emulatorHost = host;
}

export function getEmulatorHost(): BrowserHost | null {
	return emulatorHost;
}

interface WindowsSessionIdentity {
	appId: string;
	icon: string;
}

function resolveWindowsSessionIdentity(vm?: VmConfig, profile?: string): WindowsSessionIdentity | undefined {
	const hint = `${vm?.id ?? ''} ${vm?.presetKey ?? ''} ${vm?.name ?? ''} ${vm?.osLabel ?? ''} ${profile ?? ''}`
		.toLowerCase()
		.replace(/[_-]+/g, ' ');
	if (!hint.trim()) return undefined;
	if (/\b(tiny11|win11|windows\s*11)\b/.test(hint)) {
		return { appId: 'win11-desktop', icon: '/icons/windows-real/win11/computer.png' };
	}
	if (/\b(tiny10|win10|windows\s*10)\b/.test(hint)) {
		return { appId: 'win10-desktop', icon: '/icons/windows-real/win10/computer.png' };
	}
	if (/\b(tiny81|win81|windows\s*8(?:\.1)?)\b/.test(hint)) {
		return { appId: 'win81-desktop', icon: '/icons/windows-real/win81/computer.png' };
	}
	if (/\b(tiny7|win7|windows\s*7)\b/.test(hint)) {
		return { appId: 'win7-desktop', icon: '/icons/windows-real/win7-aero/start-orb-normal.png' };
	}
	if (/\b(winxp|windows\s*xp)\b/.test(hint)) {
		return { appId: 'winxp-desktop', icon: '/icons/windows-real/winxp/computer.png' };
	}
	if (/\b(win2k|windows2000|windows\s*2000)\b/.test(hint)) {
		return { appId: 'win2k-desktop', icon: '/icons/windows-real/win2k/computer-32.png' };
	}
	if (/\b(winme|windows\s*me|millennium)\b/.test(hint)) {
		return { appId: 'winme-desktop', icon: '/icons/windows-real/winme/computer-32.png' };
	}
	if (/\b(win98|windows98|windows\s*98)\b/.test(hint)) {
		return { appId: 'win98-desktop', icon: '/icons/windows-real/win98/computer-32.png' };
	}
	if (/\b(winnt4|windows\s*nt\s*4(?:\.0)?)\b/.test(hint)) {
		return { appId: 'winnt4-desktop', icon: '/icons/windows-real/winnt4/computer-32.png' };
	}
	if (/\b(win95|windows95|windows\s*95)\b/.test(hint)) {
		return { appId: 'win95-desktop', icon: '/icons/windows-real/win95/computer-32.png' };
	}
	if (/\b(winnt351|winnt35|nt\s*3\.51?)\b/.test(hint)) {
		return { appId: 'winnt351-desktop', icon: '/icons/windows-real/win31/computer.png' };
	}
	if (/\b(winnt31|nt\s*3\.1)\b/.test(hint)) {
		return { appId: 'winnt31-desktop', icon: '/icons/windows-real/win31/computer.png' };
	}
	if (/\b(win31|windows31|windows\s*3\.1)\b/.test(hint)) {
		return { appId: 'win31-desktop', icon: '/icons/windows-real/win31/progman.png' };
	}
	if (/\b(win30|windows\s*3\.0)\b/.test(hint)) {
		return { appId: 'win30-desktop', icon: '/icons/windows-real/win31/progman.png' };
	}
	if (/\b(win203|win20|windows\s*2\.0\d?)\b/.test(hint)) {
		return { appId: 'win20-desktop', icon: '/icons/windows-real/win31/progman.png' };
	}
	if (/\b(win101|windows1|windows\s*1\.0\d?)\b/.test(hint)) {
		return { appId: 'win101-desktop', icon: '/icons/windows-real/win31/progman.png' };
	}
	if (/\breactos\b/.test(hint)) {
		return { appId: 'reactos-desktop', icon: '/icons/reactos/computer.png' };
	}
	return undefined;
}

function applyWindowsSessionIcon(win: DesktopWindow | null | undefined, vm?: VmConfig, profile?: string): void {
	if (!win) return;
	const identity = resolveWindowsSessionIdentity(vm, profile);
	if (!identity) return;
	win.setAppId(identity.appId);
	win.setIcon(identity.icon);
}

const startVm = (
	api: DesktopAPI,
	vmId: string,
	opts?: { cold?: boolean; headless?: boolean; restoreSnapshotBytes?: ArrayBuffer }
): void => {
	const win = launchVmRuntime(api, vmId, {
		openSettings: (id: string, category?: string, parent?: DesktopWindow) => {
			openVmSettings(api, id, category, parent);
		},
		...opts,
	});
	applyWindowsSessionIcon(win, vibeBoxStore.getVm(vmId), vmId);
};

export function launchStandaloneEmulator(
	api: DesktopAPI,
	_engine: StandaloneEngine = 'vibedos',
	profile?: string
): void {
	const matched = resolveRustVmProfile(profile);
	if (matched) ensureRustVmInStore(matched);
	const handle = launchStandaloneVibeDos(api, matched?.presetKey ?? matched?.id ?? profile);
	applyWindowsSessionIcon(handle.window, matched, profile);
}

export function launchEmulator(api: DesktopAPI, profile?: string): void {
	const matched = resolveRustVmProfile(profile);
	const resolved = matched ? ensureRustVmInStore(matched) : undefined;
	openVibeBoxManager(api, {
		...(resolved ? { selectVmId: resolved.id, autoStartVmId: resolved.id } : {}),
		startVm,
		showVm: focusVmRuntime,
	});
}

import type { BrowserHost, DesktopAPI, DesktopWindow } from './types';
import type { BundledWin32AppSpec } from './win32Runner';
import './vibebox/vibebox.css';
import { openVibeBoxManager } from './vibebox/manager';
import { vibeBoxStore } from './vibebox/model';
import type { VmConfig } from './vibebox/model';
import { focusVmRuntime, launchVmRuntime } from './vibebox/runtime';
import { openVmSettings } from './vibebox/settings';
import { launchStandaloneVibeDos } from './vibebox/qemuWindow';
import type { StandaloneEngine } from './vibebox/qemuWindow';
import { vmDeviceIconUrl } from './vmOsIcons';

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

const WINCE_HLE_SPECS: Readonly<Record<string, BundledWin32AppSpec>> = {
	'vibedos-wince100': {
		id: 'wince100',
		title: 'Windows CE 1.0',
		exeUrl: '/wince/ce100/shell32.exe.gz',
		exeName: 'shell32.exe',
		companionExes: [
			{ name: 'filesys.exe', url: '/wince/ce100/filesys.exe.gz' },
		],
		extraFiles: [
			{ url: '/wince/ce100/coredll.dll.gz', name: 'coredll.dll' },
			{ url: '/wince/ce100/wceobstr.dat.gz', name: 'wceobstr.dat' },
		],
		env: { PegEmulDir: 'C:\\Windows' },
		cwd: 'C:\\Windows',
		compatProfile: 'win95',
		preferGui: true,
		memoryMb: 24,
		maxMemoryMb: 64,
		width: 480,
		height: 240,
	},
	'vibedos-wince200': {
		id: 'wince200',
		title: 'Windows CE 2.0',
		exeUrl: '/wince/ce200/Explorem.exe.gz',
		exeName: 'Explorem.exe',
		companionExes: [
			{ name: 'filesys.exe', url: '/wince/ce200/filesys.exe.gz' },
		],
		extraFiles: [
			{ url: '/wince/ce200/ceshell.dll.gz', name: 'ceshell.dll' },
			{ url: '/wince/ce200/coredll.dll.gz', name: 'coredll.dll' },
			{ url: '/wince/ce200/krnl32em.dll.gz', name: 'krnl32em.dll' },
			{ url: '/wince/ce200/ole32m.dll.gz', name: 'ole32m.dll' },
			{ url: '/wince/ce200/oleautm.dll.gz', name: 'oleautm.dll' },
			{ url: '/wince/ce200/asform.dll.gz', name: 'asform.dll' },
			{ url: '/wince/ce200/commctrl.dll.gz', name: 'commctrl.dll' },
			{ url: '/wince/ce200/wininetm.dll.gz', name: 'wininetm.dll' },
			{ url: '/wince/ce200/winsockm.dll.gz', name: 'winsockm.dll' },
			{ url: '/wince/ce200/webview.dll.gz', name: 'webview.dll' },
			{ url: '/wince/ce200/imgdecmp.dll.gz', name: 'imgdecmp.dll' },
			{ url: '/wince/ce200/wince.nls.gz', name: 'wince.nls' },
		],
		cwd: 'C:\\Windows',
		compatProfile: 'win95',
		preferGui: true,
		width: 480,
		height: 240,
	},
};

function maybeLaunchWinCeHle(
	api: DesktopAPI,
	presetKey: string | undefined,
	vm?: VmConfig
): boolean {
	if (!presetKey) return false;
	if (presetKey === 'vibedos-wince200' && vm?.stateImageUrl) return false;
	const spec = WINCE_HLE_SPECS[presetKey];
	if (!spec) return false;
	void import('./win32Runner').then(({ openBundledWin32App }) => {
		const win = openBundledWin32App(api, spec);
		if (vm) {
			win.setIcon(vmDeviceIconUrl(vm));
		}
	});
	return true;
}

const startVm = (
	api: DesktopAPI,
	vmId: string,
	opts?: { cold?: boolean; headless?: boolean; restoreSnapshotBytes?: ArrayBuffer }
): void => {
	const vm = vibeBoxStore.getVm(vmId);
	if (maybeLaunchWinCeHle(api, vm?.presetKey, vm)) {
		return;
	}
	const win = launchVmRuntime(api, vmId, {
		openSettings: (id: string, category?: string, parent?: DesktopWindow) => {
			openVmSettings(api, id, category, parent);
		},
		...opts,
	});
	if (win && vm) {
		win.setIcon(vmDeviceIconUrl(vm));
	}
};

export function launchStandaloneEmulator(
	api: DesktopAPI,
	_engine: StandaloneEngine = 'vibedos',
	profile?: string
): void {
	const matched = resolveRustVmProfile(profile);
	if (matched) ensureRustVmInStore(matched);
	const presetKey = matched?.presetKey ?? matched?.id ?? profile?.trim();
	if (maybeLaunchWinCeHle(api, presetKey, matched)) {
		return;
	}
	const handle = launchStandaloneVibeDos(api, presetKey);
	const requested = profile?.trim();
	if (matched) {
		handle.window?.setIcon(vmDeviceIconUrl(matched));
	} else if (requested) {
		handle.window?.setIcon(vmDeviceIconUrl({ id: requested, name: requested, osFamily: 'other' }));
	}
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

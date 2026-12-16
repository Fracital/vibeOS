import type { BrowserHost, DesktopAPI, DesktopWindow } from './types';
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
	const vm = vibeBoxStore.getVm(vmId);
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
	const handle = launchStandaloneVibeDos(api, matched?.presetKey ?? matched?.id ?? profile);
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

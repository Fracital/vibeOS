import type { DesktopAPI, DesktopWindow } from './types';
import './vibebox/vibebox.css';
import { openVibeBoxManager } from './vibebox/manager';
import { vibeBoxStore } from './vibebox/model';
import { focusVmRuntime, launchVmRuntime } from './vibebox/runtime';
import { openVmSettings } from './vibebox/settings';
import { setEmulatorHost } from './vibebox/v86Bridge';
import { launchStandaloneVibeDos, openQemuWindow } from './vibebox/qemuWindow';
import type { StandaloneEngine } from './vibebox/qemuWindow';

export { setEmulatorHost };

const startVm = (
	api: DesktopAPI,
	vmId: string,
	opts?: { cold?: boolean; headless?: boolean; restoreSnapshotBytes?: ArrayBuffer }
): void => {
	launchVmRuntime(api, vmId, {
		openSettings: (id: string, category?: string, parent?: DesktopWindow) => {
			openVmSettings(api, id, category, parent);
		},
		...opts,
	});
};

export function launchStandaloneEmulator(
	api: DesktopAPI,
	engine: StandaloneEngine,
	profile?: string
): void {
	if (engine === 'vibedos') {
		launchStandaloneVibeDos(api, profile);
		return;
	}
	const requested = profile?.trim();
	const matched = requested ? vibeBoxStore.resolveVm(requested) : undefined;
	openQemuWindow(api, {
		engine,
		...(matched ? { config: matched, autoStart: true } : {}),
	});
}

export function launchEmulator(api: DesktopAPI, profile?: string): void {
	const requested = profile?.trim();
	const matched = requested ? vibeBoxStore.resolveVm(requested) : undefined;
	if (matched && !vibeBoxStore.getVm(matched.id)) {
		vibeBoxStore.upsertVm(matched);
	}
	openVibeBoxManager(api, {
		...(matched ? { selectVmId: matched.id, autoStartVmId: matched.id } : {}),
		startVm,
		showVm: focusVmRuntime,
	});
}

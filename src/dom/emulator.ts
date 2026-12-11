import type { BrowserHost, DesktopAPI, DesktopWindow } from './types';
import './vibebox/vibebox.css';
import { openVibeBoxManager } from './vibebox/manager';
import { vibeBoxStore } from './vibebox/model';
import { focusVmRuntime, launchVmRuntime } from './vibebox/runtime';
import { openVmSettings } from './vibebox/settings';
import { launchStandaloneVibeDos } from './vibebox/qemuWindow';
import type { StandaloneEngine } from './vibebox/qemuWindow';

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
	launchVmRuntime(api, vmId, {
		openSettings: (id: string, category?: string, parent?: DesktopWindow) => {
			openVmSettings(api, id, category, parent);
		},
		...opts,
	});
};

export function launchStandaloneEmulator(
	api: DesktopAPI,
	_engine: StandaloneEngine = 'vibedos',
	profile?: string
): void {
	launchStandaloneVibeDos(api, profile);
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

// the vibeBox menu entry: the manager opened on the Rust engine edition, with the legacy
// edition one tab away
export function launchVibeBox(api: DesktopAPI): void {
	openVibeBoxManager(api, {
		edition: 'native',
		startVm,
		showVm: focusVmRuntime,
	});
}

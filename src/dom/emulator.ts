import type { DesktopAPI, DesktopWindow } from './types';
import './vibebox/vibebox.css';
import { openVibeBoxManager } from './vibebox/manager';
import { vibeBoxStore } from './vibebox/model';
import { focusVmRuntime, launchVmRuntime } from './vibebox/runtime';
import { openVmSettings } from './vibebox/settings';
import { setEmulatorHost } from './vibebox/v86Bridge';
import { openQemuWindow } from './vibebox/qemuWindow';
import type { StandaloneEngine } from './vibebox/qemuWindow';

export { setEmulatorHost };

const startVm = (api: DesktopAPI, vmId: string): void => {
	launchVmRuntime(api, vmId, {
		openSettings: (id: string, category?: string, parent?: DesktopWindow) => {
			openVmSettings(api, id, category, parent);
		},
	});
};

export function launchStandaloneEmulator(api: DesktopAPI, engine: StandaloneEngine): void {
	openQemuWindow(api, { engine });
}

export function launchEmulator(api: DesktopAPI, profile?: string): void {
	const requested = profile?.trim();
	const matched = requested
		? vibeBoxStore.getVm(requested) ?? vibeBoxStore.getVms().find((v) => v.presetKey === requested)
		: undefined;
	openVibeBoxManager(api, {
		...(matched ? { selectVmId: matched.id, autoStartVmId: matched.id } : {}),
		startVm,
		showVm: focusVmRuntime,
	});
}

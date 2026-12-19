// Native vibeBox: the browser vibeBox manager opened the way the page's System menu opens it
// (src/dom/emulator.ts launchEmulator), on the native DesktopAPI.
import type { DesktopAPI, DesktopWindow } from '../../../../src/dom/types';
import { resolveHostLaunchTarget } from '../../../../src/dom/vibebox/hostLaunchAppResolver';
import { registerInVmAppLauncherDelegate } from '../../../../src/dom/vibebox/inVmAppHost';
import { openVibeBoxManager } from '../../../../src/dom/vibebox/manager';
import { vibeBoxStore } from '../../../../src/dom/vibebox/model';
import { focusVmRuntime, launchVmRuntime } from '../../../../src/dom/vibebox/runtime';
import { openVmSettings } from '../../../../src/dom/vibebox/settings';
import { createNativeDesktop } from './shims/nativeDesktop';
import { host, on } from './shims/vn';

const api = createNativeDesktop();

registerInVmAppLauncherDelegate(async (appId, hostApi) => {
	const key = appId.trim().toLowerCase();
	if (
		key === 'iexplore' ||
		key === 'internet-explorer' ||
		key === 'vapp-internet-explorer' ||
		key === 'msedge' ||
		key === 'edge' ||
		key === 'browser'
	) {
		hostApi.openBrowser('https://www.google.com');
		return;
	}
	const resolved = resolveHostLaunchTarget(appId)?.appId ?? appId.trim();
	host('app.launch', { appId: resolved });
});

const startVm = (
	desktop: DesktopAPI,
	vmId: string,
	opts?: { cold?: boolean; headless?: boolean; restoreSnapshotBytes?: ArrayBuffer }
): void => {
	launchVmRuntime(desktop, vmId, {
		openSettings: (id: string, category?: string, parent?: DesktopWindow) => {
			openVmSettings(desktop, id, category, parent);
		},
		...opts,
	});
};

const openManager = (profile?: string): void => {
	const requested = profile?.trim();
	const matched = requested ? vibeBoxStore.resolveVm(requested) : undefined;
	if (matched && !vibeBoxStore.getVm(matched.id)) vibeBoxStore.upsertVm(matched);
	openVibeBoxManager(api, {
		...(matched ? { selectVmId: matched.id, autoStartVmId: matched.id } : {}),
		startVm,
		showVm: focusVmRuntime,
	});
};

// vibebox [preset]: the host passes the preset to select and start (vbui/mod.rs)
on('open', (msg: { profile?: string }) => openManager(msg?.profile));

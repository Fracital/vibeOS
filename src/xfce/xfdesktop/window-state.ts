// Authoritative WM state comes from PlatformServices.windowState (8931eb7).
import type { PlatformServices, WindowInfo, WindowState, WindowStateProvider } from '../../vgtk/platform/index.ts';
export type { WindowStateProvider, WindowState } from '../../vgtk/platform/index.ts';

export function windowStateProvider(services: PlatformServices): WindowStateProvider | undefined {
	return services.windowState;
}

export function windowWithState(window: WindowInfo, provider?: WindowStateProvider): WindowInfo & Partial<WindowState> {
	const state = provider?.get(window.id);
	return state ? { ...window, ...state } : window;
}

export function stackedWindows(windows: readonly WindowInfo[], provider?: WindowStateProvider): (WindowInfo & Partial<WindowState>)[] {
	const entries = windows.map(window => windowWithState(window, provider));
	// Incomplete provider snapshots retain the original listing order.
	if (entries.every(window => window.stackingIndex !== undefined)) {
		entries.sort((a, b) => a.stackingIndex! - b.stackingIndex!);
	}
	return entries;
}

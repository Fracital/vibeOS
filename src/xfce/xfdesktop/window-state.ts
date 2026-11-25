// Structural consumer of PlatformServices.windowState from vgtk 8931eb7.
// The old port branch can compile before the shared API merge. Only read
// authoritative provider fields; never manufacture missing WM metadata.
import type { PlatformServices, WindowInfo } from '../../vgtk/platform/index.ts';

export interface WindowState {
	readonly id: string;
	readonly group: string | null;
	readonly capabilities: readonly string[];
	readonly stackingIndex: number;
	readonly skipPager: boolean;
	readonly skipTaskbar: boolean;
	readonly shaded: boolean;
	readonly minimized: boolean;
	readonly maximized: boolean;
	readonly fullscreen: boolean;
	readonly workspace: number;
}

export interface WindowStateProvider {
	get(id: string): WindowState | undefined;
	list(): readonly WindowState[];
	subscribe(callback: (event: { type: 'changed'; state: WindowState } | { type: 'removed'; id: string }) => void): () => void;
}

export function windowStateProvider(services: PlatformServices & { windowState?: WindowStateProvider }): WindowStateProvider | undefined {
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

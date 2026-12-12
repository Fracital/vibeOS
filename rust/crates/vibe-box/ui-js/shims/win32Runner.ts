// The manager's Fast Desktop start opens the Win32 HLE desktop of the page (Program Manager or
// Explorer on the TypeScript NT stack, one Web Worker per program). Native vibeBox has no Workers
// to run that stack in yet; Start: Full VM runs the machine itself.
import type { DesktopAPI } from '../../../../../src/dom/types';

export type RealProgmanDesktopEdition = 'win20' | 'win30' | 'win31' | 'winnt31' | 'winnt351';

export function openRealProgmanDesktop(_api: DesktopAPI, edition: RealProgmanDesktopEdition, _icon: string): void {
	console.warn(`vibeBox native: the ${edition} Fast Desktop (Win32 HLE) runs in the browser build only; use Start: Full VM`);
}

export function openRealExplorerDesktop(_api: DesktopAPI, profile: unknown, _icon: string): void {
	console.warn(`vibeBox native: the ${String(profile)} Fast Desktop (Win32 HLE) runs in the browser build only; use Start: Full VM`);
}

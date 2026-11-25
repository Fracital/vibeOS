import type { Unsubscribe } from './platform';
export interface Allocation { x: number; y: number; width: number; height: number }
export interface MonitorInfo extends Allocation {
	id: string;
	workarea: Allocation;
	scale: number;
	primary: boolean;
}
export interface DockStrut {
	monitorId: string;
	edge: 'top' | 'bottom' | 'left' | 'right';
	size: number;
	start: number;
	end: number;
}
export interface DisplayInfo {
	monitors(): MonitorInfo[];
	subscribe(callback: (monitors: MonitorInfo[]) => void): Unsubscribe;
	activeMonitor(): string | undefined;
}
export interface DisplayHost extends DisplayInfo {
	mountDesktop(id: string, element: HTMLElement, monitorId: string): Unsubscribe;
	mountPopup(id: string, element: HTMLElement, monitorId: string): Unsubscribe;
	mountDock(id: string, element: HTMLElement, monitorId: string): Unsubscribe;
	setStrut(id: string, strut: DockStrut): void;
	clearStrut(id: string): void;
}

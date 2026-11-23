export interface DesktopWindow {
	element: HTMLElement;
	content: HTMLElement;
	controls: HTMLElement;
	setTitle(title: string): void;
	setIcon(icon: string): void;
	// moves the window to another taskbar group (the application id)
	setAppId(appId: string): void;
	setSize(width: number, height: number): void;
	focus(): void;
	minimize(): void;
	toggleMaximize(): void;
	isMaximized(): boolean;
	bindDrag(handle: HTMLElement): () => void;
	close(): void;
	// outer bounds in the windows layer's coordinates, kept inside the
	// workarea; ignored while maximized
	setBounds(left: number, top: number, width: number, height: number): void;
	// a transient window stays above its parent; a modal one also takes
	// the activation of its parent (xfwm4 behavior)
	setTransientFor(parent: DesktopWindow | null): void;
	setModal(modal: boolean): void;
}

export interface WindowSpec {
	title: string;
	appId?: string;
	icon?: string;
	width?: number;
	height?: number;
	minWidth?: number;
	minHeight?: number;
	position?: 'center';
	x?: number;
	y?: number;
	resizable?: boolean;
	chrome?: boolean;
	render: (window: DesktopWindow) => void | (() => void);
	beforeClose?: () => boolean;
}

export interface DesktopAPI {
	openWindow(spec: WindowSpec): DesktopWindow;
	openWebApp(title: string, url: string, icon?: string, width?: number, height?: number): DesktopWindow;
	openBrowser(url?: string): void;
	openEmulator(profile?: string): void;
	openAppManager(): void;
	installWebApp?(url: string, kind: 'stomp' | 'pwa', doc?: Document | null): Promise<void>;
	changeWallpaper(value: string): void;
	getWallpaper(): string;
	panel?: {
		listItems(): Array<{
			id: string;
			title: string;
			icon: string;
			pinned: boolean;
			pinnable: boolean;
			running: boolean;
		}>;
		pin(id: string, value: boolean): void;
		move(id: string, direction: 'up' | 'down'): void;
		plugins?: {
			list(): Array<{ id: string; type: string; title: string; removable: boolean }>;
				add(type: 'showdesktop' | 'clock' | 'directorymenu' | 'separator'): void;
			remove(id: string): void;
			move(id: string, direction: 'left' | 'right'): void;
		};
	};
}

export interface AppEntry {
	label: string;
	genericName?: string;
	icon: string;
	description?: string;
	action?: () => void;
	children?: AppEntry[];
}

export const iconUrl = (name: string): string => (/^(https?:\/\/|\/|data:image\/|blob:)/i.test(name) ? name : `/tango/${name}`);

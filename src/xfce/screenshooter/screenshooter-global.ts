// xfce4-screenshooter 1.11.1, lib/screenshooter-global.h (GPL-2.0-or-later).
export const Action = { None: 0, Save: 1, Clipboard: 2, Open: 4, CustomAction: 8 } as const;
export type Action = number; // upstream action is a bitmask
export const Region = { Unspecified: 0, Fullscreen: 1, ActiveWindow: 2, Select: 3 } as const;
export type Region = (typeof Region)[keyof typeof Region];
export interface ScreenshotData {
	region: Region;
	showSaveDialog: number;
	showMouse: number;
	showBorder: number;
	delay: number;
	action: Action;
	actionSpecified: boolean;
	regionSpecified: boolean;
	timestamp: boolean;
	pathIsDir: boolean;
	showInFolder: boolean;
	screenshotDir: string | null;
	title: string;
	app: string;
	customActionName: string;
	customActionCommand: string;
	appInfo: string | null;
	lastUser: string;
	lastExtension: string;
	screenshot: Uint8Array | null;
	finalizeCallback: (actionExecuted: boolean) => void;
}
export const RESPONSE_PREFERENCES = 0;

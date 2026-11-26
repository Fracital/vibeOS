// xfce4-screenshooter 1.11.1, lib/screenshooter-utils.c (GPL-2.0-or-later).
import { Action, Region, type ScreenshotData } from './screenshooter-global.ts';
export interface DirectoryInfo { exists: boolean; directory: boolean; writable: boolean; executable: boolean }
export interface FileQueries {
	queryDirectory(uri: string): Promise<DirectoryInfo>;
	exists(uri: string): Promise<boolean>;
}
export function getDatetime(format: string, now = new Date()): string {
	const pad = (n: number) => String(n).padStart(2, '0');
	const parts: Record<string, string> = {
		Y: String(now.getFullYear()).padStart(4, '0'), m: pad(now.getMonth() + 1), d: pad(now.getDate()),
		H: pad(now.getHours()), M: pad(now.getMinutes()), S: pad(now.getSeconds()), '%': '%'
	};
	return format.replace(/%([YmdHMS%])/g, (match, key: string) => parts[key] ?? match);
}
export async function screenshooterIsDirectoryWritable(path: string, fs: FileQueries): Promise<boolean> {
	try {
		const info = await fs.queryDirectory(path);
		return info.exists && info.directory && info.writable && info.executable;
	} catch {
		return false;
	}
}
export async function screenshooterCopyToClipboard(screenshot: Uint8Array, clipboard: {setImage(png: Uint8Array): Promise<void>; store(): Promise<void>}): Promise<void> {
	await clipboard.setImage(screenshot);
	await clipboard.store();
}
export type RcEntries = Record<string, string>;
const intEntry = (rc: RcEntries, key: string, fallback: number): number => {
	const value = rc[key];
	if (value === undefined || !/^[+-]?\d+/.test(value)) return fallback;
	return Number.parseInt(value, 10);
};
const boolEntry = (rc: RcEntries, key: string, fallback: boolean): boolean => {
	const value = rc[key];
	if (value === undefined) return fallback;
	return value === 'true' || value === 'TRUE' || value === '1';
};
export async function screenshooterReadRcFile(rc: RcEntries, sd: ScreenshotData, defaultUri: string, fs: FileQueries): Promise<void> {
	const delay = intEntry(rc, 'delay', 0);
	const region = intEntry(rc, 'region', Region.Fullscreen);
	const action = intEntry(rc, 'action', Action.Save);
	const showMouse = intEntry(rc, 'show_mouse', 1);
	const showBorder = intEntry(rc, 'show_border', 1);
	const timestamp = boolEntry(rc, 'timestamp', true);
	const showInFolder = boolEntry(rc, 'show_in_folder', false);
	const app = rc.app ?? 'none';
	const lastCustomActionCommand = rc.custom_action_command ?? 'none';
	const lastUser = rc.last_user ?? '';
	const lastExtension = rc.last_extension ?? 'png';
	const screenshotDir = rc.screenshot_dir ?? defaultUri;
	const title = rc.title ?? 'Screenshot';
	Object.assign(sd, {delay, region, action, showMouse, showBorder, timestamp, screenshotDir, title, app,
		appInfo:null, lastUser, lastExtension, showInFolder, customActionCommand:lastCustomActionCommand});
	if (!await screenshooterIsDirectoryWritable(screenshotDir, fs)) sd.screenshotDir = defaultUri;
}
export function screenshooterWriteRcFile(rc: RcEntries, sd: ScreenshotData): RcEntries {
	const entries = {...rc};
	entries.app = sd.app;
	entries.custom_action_command = sd.customActionCommand;
	entries.last_user = sd.lastUser;
	entries.last_extension = sd.lastExtension;
	entries.show_in_folder = String(sd.showInFolder);
	if (sd.pathIsDir && sd.screenshotDir !== null) entries.screenshot_dir = sd.screenshotDir;
	if (!sd.actionSpecified) entries.action = String(sd.action);
	if (!sd.regionSpecified) {
		entries.delay = String(sd.delay);
		entries.region = String(sd.region);
		entries.show_mouse = String(sd.showMouse);
		entries.show_border = String(sd.showBorder);
	}
	delete entries.enable_imgur_upload;
	return entries;
}
export async function screenshooterOpenScreenshot(screenshotPath: string, application: string, appInfo: string | null, launch: { app(id:string,path:string):Promise<void>; command(command:string):Promise<void> }): Promise<void> {
	if (application === 'none') return;
	if (appInfo !== null) await launch.app(appInfo, screenshotPath);
	else if (application !== null) await launch.command(application + ' "' + screenshotPath + '"');
}
export function screenshooterGetHomeUri(homePath: string): string { return 'file://' + homePath; }
export function screenshooterGetXdgImageDirUri(pictures: string | null, home: string): string {
	if (pictures === null) return screenshooterGetHomeUri(home);
	return 'file://' + pictures;
}
export function screenshooterIsRemoteUri(uri: string | null): boolean {
	if (uri === null) return false;
	return !uri.startsWith('file:');
}
export async function screenshooterGetFilenameForUri(uri: string | null, title: string, extension: string, timestamp: boolean, fs: Pick<FileQueries,'exists'>, now = new Date()): Promise<string | null> {
	if (uri === null) return null;
	const datetime = getDatetime('%Y-%m-%d_%H-%M-%S', now);
	const stem = timestamp ? title + '_' + datetime : title;
	const child = (name: string) => uri.replace(/\/$/, '') + '/' + encodeURIComponent(name);
	let baseName = stem + '.' + extension;
	if (!await fs.exists(child(baseName))) return baseName;
	for (let i = 1; ; i++) {
		baseName = stem + '-' + i + '.' + extension;
		if (!await fs.exists(child(baseName))) return baseName;
	}
}

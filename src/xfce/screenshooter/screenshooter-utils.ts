// xfce4-screenshooter 1.11.1, lib/screenshooter-utils.c (GPL-2.0-or-later).
import { Action, Region, type ScreenshotData } from './screenshooter-global.ts';
import type { XfceRcSimple } from './xfceRc.ts';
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
// A failed g_file_query_info (a missing or non-local URI) warns before the
// caller's own "Invalid directory" warning.
export async function screenshooterIsDirectoryWritable(path: string, fs: FileQueries, warning: (message: string) => void = () => {}): Promise<boolean> {
	let info: DirectoryInfo;
	try {
		info = await fs.queryDirectory(path);
	} catch {
		info = {exists: false, directory: false, writable: false, executable: false};
	}
	if (!info.exists) {
		warning('Failed to query file info: ' + path);
		return false;
	}
	return info.directory && info.writable && info.executable;
}
export async function screenshooterCopyToClipboard(screenshot: Uint8Array, clipboard: {setImage(png: Uint8Array): Promise<void>; store(): Promise<void>}): Promise<void> {
	await clipboard.setImage(screenshot);
	await clipboard.store();
}
// The rc file is read without a group, so XfceRcSimple reads and writes the
// group of the last [section] in the file, as upstream does.
export async function screenshooterReadRcFile(rc: XfceRcSimple | null, sd: ScreenshotData, defaultUri: string, fs: FileQueries, warning: (message: string) => void = () => {}): Promise<void> {
	let delay = 0, region: number = Region.Fullscreen, action: number = Action.Save, showMouse = 1, showBorder = 1;
	let timestamp = true, showInFolder = false, screenshotDir = defaultUri, title = 'Screenshot', app = 'none';
	let lastUser = '', lastExtension = 'png', lastCustomActionCommand = 'none';
	if (rc) {
		delay = rc.readIntEntry('delay', 0);
		region = rc.readIntEntry('region', Region.Fullscreen);
		action = rc.readIntEntry('action', Action.Save);
		showMouse = rc.readIntEntry('show_mouse', 1);
		showBorder = rc.readIntEntry('show_border', 1);
		timestamp = rc.readBoolEntry('timestamp', true);
		showInFolder = rc.readBoolEntry('show_in_folder', false);
		app = rc.readEntry('app', 'none');
		lastCustomActionCommand = rc.readEntry('custom_action_command', 'none');
		lastUser = rc.readEntry('last_user', '');
		lastExtension = rc.readEntry('last_extension', 'png');
		screenshotDir = rc.readEntry('screenshot_dir', defaultUri);
		title = rc.readEntry('title', 'Screenshot');
	}
	Object.assign(sd, {delay, region: region as Region, action, showMouse, showBorder, timestamp, screenshotDir, title, app,
		appInfo: null, lastUser, lastExtension, showInFolder, customActionCommand: lastCustomActionCommand});
	if (!await screenshooterIsDirectoryWritable(screenshotDir, fs, warning)) {
		warning('Invalid directory or permissions: ' + screenshotDir);
		sd.screenshotDir = defaultUri;
	}
}
export function screenshooterWriteRcFile(rc: XfceRcSimple, sd: ScreenshotData): void {
	rc.writeEntry('app', sd.app);
	rc.writeEntry('custom_action_command', sd.customActionCommand);
	rc.writeEntry('last_user', sd.lastUser);
	rc.writeEntry('last_extension', sd.lastExtension);
	rc.writeBoolEntry('show_in_folder', sd.showInFolder);
	// do not save if screenshot_dir is not path, i.e. specified from cli
	if (sd.pathIsDir) rc.writeEntry('screenshot_dir', sd.screenshotDir ?? '');
	// do not save if action was specified from cli
	if (!sd.actionSpecified) rc.writeIntEntry('action', sd.action);
	// do not save if region was specified from cli
	if (!sd.regionSpecified) {
		rc.writeIntEntry('delay', sd.delay);
		rc.writeIntEntry('region', sd.region);
		rc.writeIntEntry('show_mouse', sd.showMouse);
		rc.writeIntEntry('show_border', sd.showBorder);
	}
	// clean up rc, remove this after some releases
	rc.deleteEntry('enable_imgur_upload');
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

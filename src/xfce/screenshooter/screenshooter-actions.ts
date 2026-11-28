// xfce4-screenshooter 1.11.1, lib/screenshooter-actions.c (GPL-2.0-or-later).
import { Action, Region, type ScreenshotData } from './screenshooter-global.ts';
import { screenshooterGetImageFormats, screenshooterImageFormatMatchExtension, type WritableFormat } from './screenshooter-format.ts';
import { screenshooterGetFilenameForUri, type FileQueries } from './screenshooter-utils.ts';
import { gBuildFilename } from './screenshooter-save.ts';
export interface ActionServices {
	// gtk_dialog_run on screenshooter_actions_dialog_new; help responses are
	// handled inside, as cb_help_response stops their emission
	actionsDialog(sd: ScreenshotData): Promise<number>;
	regionDialogShow(sd: ScreenshotData): Promise<void>;
	copyToClipboard(png: Uint8Array): Promise<void>;
	saveScreenshotTo(png: Uint8Array, uri: string | null): Promise<string | null>;
	saveScreenshot(png: Uint8Array, uri: string, filename: string, extension: string, dialog: boolean, preview: boolean): Promise<string | null>;
	// screenshooter_get_xdg_image_dir_uri
	defaultUri: string;
	// g_file_get_uri (g_file_new_for_path (g_get_tmp_dir ()))
	tempUri: string;
	files: Pick<FileQueries, 'exists'>;
	showFileInFolder(path: string | null): Promise<void>;
	openScreenshot(path: string, application: string, appInfo: string | null): Promise<void>;
	customActionExecute(path: string, name: string, command: string): Promise<void>;
	formats: readonly WritableFormat[];
	capture(region: Region, delay: number, showMouse: number, showBorder: number): Promise<Uint8Array | null>;
	sleep(ms: number): Promise<void>;
}
const pathGetDirname = (path: string) => { const i = path.lastIndexOf('/'); return i < 0 ? '.' : i === 0 ? '/' : path.slice(0, i).replace(/\/+$/, '') || '/'; };
// action_idle: returns TRUE to run again, as the GSource does.
export async function actionIdle(sd: ScreenshotData, services: ActionServices): Promise<boolean> {
	const png = sd.screenshot;
	if (!png) throw new Error('No screenshot');
	let saveLocation: string | null = null;
	if (!sd.actionSpecified) {
		const response = await services.actionsDialog(sd);
		if (response === -6 || response === -4 || response === -7) {
			sd.screenshot = null; sd.finalizeCallback(false); return false;
		}
		// If the user clicked 'Back' button
		if (response === -2) { sd.screenshot = null; await services.regionDialogShow(sd); return false; }
	}
	if (sd.action & Action.Clipboard) await services.copyToClipboard(png);
	if (sd.action & Action.Save) {
		if (!sd.pathIsDir) saveLocation = await services.saveScreenshotTo(png, sd.screenshotDir);
		else {
			sd.screenshotDir ??= services.defaultUri;
			const name = await screenshooterGetFilenameForUri(sd.screenshotDir, sd.title, sd.lastExtension, sd.timestamp, services.files);
			if (name !== null) saveLocation = await services.saveScreenshot(png, sd.screenshotDir, name, sd.lastExtension, true, true);
			if (saveLocation) sd.screenshotDir = gBuildFilename('file://', pathGetDirname(saveLocation));
			// Show actions dialog again if no action was specified from CLI
			else if (!sd.actionSpecified) return true;
		}
		if (sd.showInFolder) await services.showFileInFolder(saveLocation);
	} else {
		const name = await screenshooterGetFilenameForUri(services.tempUri, sd.title, sd.lastExtension, sd.timestamp, services.files);
		if (name !== null) saveLocation = await services.saveScreenshot(png, services.tempUri, name, sd.lastExtension, false, false);
		if (saveLocation) {
			if (sd.action & Action.Open) await services.openScreenshot(saveLocation, sd.app, sd.appInfo);
			else if (sd.action & Action.CustomAction) await services.customActionExecute(saveLocation, sd.customActionName, sd.customActionCommand);
		}
	}
	// Persist last used file extension
	if (saveLocation) {
		for (const format of screenshooterGetImageFormats(services.formats)) {
			if (format.supported && screenshooterImageFormatMatchExtension(format, saveLocation)) { sd.lastExtension = format.extensions[0]; break; }
		}
	}
	sd.finalizeCallback(true);
	sd.screenshot = null;
	return false;
}
export async function takeScreenshotIdle(sd: ScreenshotData, services: ActionServices): Promise<void> {
	sd.screenshot = await services.capture(sd.region, sd.delay, sd.showMouse, sd.showBorder);
	if (sd.screenshot !== null) { while (await actionIdle(sd, services)) { /* g_idle_add returned TRUE */ } }
	else sd.finalizeCallback(false);
}
export async function screenshooterTakeScreenshot(sd: ScreenshotData, immediate: boolean, services: ActionServices): Promise<void> {
	// The delay will be applied after the rectangle selection
	if (sd.region !== Region.Select && !(sd.delay === 0 && immediate)) await services.sleep(sd.delay === 0 ? 200 : sd.delay * 1000);
	await takeScreenshotIdle(sd, services);
}

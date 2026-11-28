// xfce4-screenshooter 1.11.1, src/main.c (GPL-2.0-or-later).
import { Action, Region, type ScreenshotData } from './screenshooter-global.ts';
import { screenshooterGetImageFormats, type WritableFormat } from './screenshooter-format.ts';
import { screenshooterReadRcFile, screenshooterWriteRcFile, type FileQueries } from './screenshooter-utils.ts';
import { parseOptions, gtkGroup, type OptionContext, type OptionEntry } from './goption.ts';
import { XfceRcSimple } from './xfceRc.ts';

export const PACKAGE = 'xfce4-screenshooter';
export const PACKAGE_NAME = 'xfce4-screenshooter';
export const PACKAGE_STRING = 'xfce4-screenshooter 1.11.1';
// static GOptionEntry entries[], in source order.
export const entries: readonly OptionEntry[] = [
	{long: 'clipboard', short: 'c', inMain: true, arg: 'none', description: 'Copy the screenshot to the clipboard'},
	{long: 'delay', short: 'd', inMain: true, arg: 'int', description: 'Delay in seconds before taking the screenshot'},
	{long: 'fullscreen', short: 'f', inMain: true, arg: 'none', description: 'Take a screenshot of the entire screen'},
	{long: 'mouse', short: 'm', inMain: true, arg: 'none', description: 'Display the mouse on the screenshot'},
	{long: 'no-border', inMain: true, arg: 'none', description: 'Removes the window border from the screenshot'},
	{long: 'open', short: 'o', inMain: true, arg: 'string', description: 'Application to open the screenshot'},
	{long: 'region', short: 'r', inMain: true, arg: 'none', description: 'Select a region to be captured by clicking a point of the screen without releasing the mouse button, dragging your mouse to the other corner of the region, and releasing the mouse button.'},
	{long: 'save', short: 's', inMain: true, arg: 'filename', description: 'File path or directory where the screenshot will be saved, accepts png, jpg and bmp extensions. webp, jxl and avif are only supported if their respective pixbuf loaders are installed.'},
	{long: 'show in folder', short: 'S', inMain: true, arg: 'none', description: 'Show the saved file in the folder.'},
	{long: 'version', short: 'V', inMain: true, arg: 'none', description: 'Version information'},
	{long: 'window', short: 'w', inMain: true, arg: 'none', description: 'Take a screenshot of the active window'},
	{long: 'supported-formats', inMain: true, arg: 'none', description: 'Lists supported image formats, results can vary depending on installed pixbuf loaders'},
];
export const optionContext = (prgname: string): OptionContext => ({prgname, main: entries, groups: [gtkGroup]});

export interface MainServices {
	env?: Readonly<Record<string, string>>;
	stdout(message: string): void;
	stderr(message: string): void;
	// g_warning through the default GLib writer
	warning(message: string): void;
	formats: readonly WritableFormat[];
	// xfce_resource_save_location (XFCE_RESOURCE_CONFIG, "xfce4/xfce4-screenshooter", TRUE)
	readRc(): Promise<string | null>;
	writeRc(text: string): Promise<void>;
	// screenshooter_get_xdg_image_dir_uri
	defaultUri: string;
	fileQueries: FileQueries;
	// g_file_get_uri (g_file_new_for_commandline_arg (path))
	commandlineUri(path: string): string;
	// g_file_test (path, G_FILE_TEST_IS_DIR)
	isDirectory(path: string): Promise<boolean>;
	takeScreenshot(sd: ScreenshotData, immediate: boolean): Promise<void>;
	regionDialogShow(sd: ScreenshotData): Promise<void>;
}
// The one GTK module the session build links into every xfconf program
// (gtk-settings-sync-loader.c). Loading it leaves its failed
// gtk_module_display_init lookup as the last g_module_error.
const SESSION_MODULE = 'xfsettingsd-gtk-settings-sync';
const SESSION_MODULE_ERROR = "'gtk_module_display_init': undefined symbol: gtk_module_display_init";
const timestamp = (now = new Date()) => {
	const pad = (n: number, w = 2) => String(n).padStart(w, '0');
	return pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds()) + '.' + pad(now.getMilliseconds(), 3);
};
// gtk_init_with_args after parsing: _gtk_modules_init (GTK3_MODULES, then
// GTK_MODULES, then --gtk-module, gtk_split_file_list), then the Broadway
// display (:wasm is the in-process display; anything else needs a socket
// the session does not have). Returns the GError message, or null.
export function gtkInit(env: Readonly<Record<string, string>>, values: Map<string, unknown>, stderr: (text: string) => void, home = env.HOME ?? '/'): string | null {
	const list = [env.GTK3_MODULES, env.GTK_MODULES, ...((values.get('gtk-module') as string[] | undefined) ?? [])].filter((v): v is string => v !== undefined);
	const loaded = new Set<string>();
	let lastError: string | null = null;
	for (const raw of list.join(':').split(':')) {
		let name = raw.trim();
		if (!name) continue;
		if (name.startsWith('~/')) name = home + name.slice(1);
		if (loaded.has(name)) continue;
		if (name === SESSION_MODULE) { loaded.add(name); lastError = SESSION_MODULE_ERROR; continue; }
		// module_is_blacklisted (name, FALSE): no message
		if (name === 'gail' || name === 'atk-bridge') continue;
		stderr('Gtk-Message: ' + timestamp() + ': Failed to load module "' + name + '"' + (lastError ? ': ' + lastError : '') + '\n');
	}
	const arg = values.get('display') as string | undefined;
	const display = arg ?? env.BROADWAY_DISPLAY;
	if (display !== undefined && display !== ':wasm') return 'Cannot open display: ' + (arg ?? '(null)');
	return null;
}
export function newScreenshotData(): ScreenshotData {
	return {region: Region.Unspecified, showSaveDialog: 0, showMouse: 0, showBorder: 0, delay: 0, action: Action.None, actionSpecified: false, regionSpecified: false, timestamp: false, pathIsDir: true, showInFolder: false, screenshotDir: null, title: '', app: '', customActionName: 'none', customActionCommand: '', appInfo: null, lastUser: '', lastExtension: '', screenshot: null, finalizeCallback: () => {}};
}
// cb_finalize: gtk_main_quit
export function cbFinalize(_actionExecuted: boolean, quit: () => void): void { quit(); }
export async function main(argv: readonly string[], services: MainServices): Promise<number> {
	const prgname = (argv[0] ?? PACKAGE).slice((argv[0] ?? PACKAGE).lastIndexOf('/') + 1) || PACKAGE;
	const parsed = parseOptions(optionContext(prgname), argv.length ? argv : [PACKAGE], {stderr: services.stderr});
	if (parsed.kind === 'help') { services.stdout(parsed.text); return 0; }
	const failed = parsed.kind === 'error' ? parsed.message : gtkInit(services.env ?? {}, parsed.values, services.stderr);
	if (failed !== null) {
		services.stdout(PACKAGE + ': ' + failed + '\nTry ' + PACKAGE_NAME + ' --help to see a full list of available command line options.\n');
		return 1;
	}
	if (parsed.kind !== 'ok') return 1;
	const flag = (name: string) => parsed.values.get(name) === true;
	const text = (name: string) => { const value = parsed.values.get(name); return typeof value === 'string' ? value : null; };
	const window = flag('window'), fullscreen = flag('fullscreen'), region = flag('region'), mouse = flag('mouse');
	const noBorder = flag('no-border'), clipboard = flag('clipboard'), version = flag('version'), supportedFormats = flag('supported-formats');
	const application = text('open');
	let screenshotDir = text('save'), showInFolder = flag('show in folder');
	const delay = (parsed.values.get('delay') as number | undefined) ?? 0;
	const conflict = (a: string, b: string) => { services.stderr('Conflicting options: --' + a + ' and --' + b + ' cannot be used at the same time.\n'); return 1; };
	if (window && fullscreen) return conflict('window', 'fullscreen');
	if (window && region) return conflict('window', 'region');
	if (fullscreen && region) return conflict('fullscreen', 'region');
	if (application !== null && screenshotDir !== null) return conflict('open', 'save');
	const specified = fullscreen || window || region;
	const ignore = (name: string) => services.stderr('The --' + name + ' option is only used when --fullscreen, --window or --region is given. It will be ignored.\n');
	if (application !== null && !specified) ignore('open');
	if (screenshotDir !== null && !specified) { ignore('save'); screenshotDir = null; }
	if (clipboard && !specified) ignore('clipboard');
	if (delay && !specified) ignore('delay');
	if (mouse && !specified) ignore('mouse');
	if (screenshotDir === null && showInFolder) {
		services.stderr('The -S option is only used when --save is given.It will be ignored.\n');
		showInFolder = false;
	}
	if (version) { services.stdout(PACKAGE_STRING + '\n'); return 0; }
	if (supportedFormats) {
		for (const format of screenshooterGetImageFormats(services.formats)) services.stdout('[' + (format.supported ? 'x' : ' ') + '] ' + format.name + ' (' + format.extensions.join(', ') + ')\n');
		return 0;
	}
	const sd = newScreenshotData();
	// xfce_rc_simple_open (file, TRUE) gives NULL for a missing file
	const rcText = await services.readRc();
	await screenshooterReadRcFile(rcText === null ? null : new XfceRcSimple(rcText, true), sd, services.defaultUri, services.fileQueries, services.warning);
	sd.actionSpecified = false;
	let quit!: () => void;
	const finalized = new Promise<void>(resolve => { quit = resolve; });
	sd.finalizeCallback = executed => cbFinalize(executed, quit);
	if (specified) {
		sd.regionSpecified = true;
		sd.region = window ? Region.ActiveWindow : fullscreen ? Region.Fullscreen : Region.Select;
		sd.showMouse = mouse ? 1 : 0;
		sd.showBorder = noBorder ? 0 : 1;
		sd.delay = delay;
		if (application !== null) { sd.app = application; sd.action = Action.Open; sd.actionSpecified = true; }
		else if (screenshotDir !== null) { sd.action = Action.Save; sd.actionSpecified = true; sd.showInFolder = showInFolder; }
		if (clipboard) {
			// if no other action was specified, reset the value loaded from prefs
			if (!sd.actionSpecified) sd.action = Action.None;
			sd.action |= Action.Clipboard;
			sd.actionSpecified = true;
		}
		if (!sd.app) sd.app = 'none';
		if (screenshotDir !== null) {
			sd.actionSpecified = true;
			sd.screenshotDir = services.commandlineUri(screenshotDir);
			sd.pathIsDir = await services.isDirectory(screenshotDir);
		}
		await services.takeScreenshot(sd, true);
	} else await services.regionDialogShow(sd);
	await finalized;
	const writable = new XfceRcSimple(await services.readRc(), false);
	screenshooterWriteRcFile(writable, sd);
	if (writable.dirty) await services.writeRc(writable.serialize());
	return 0;
}

// Worker side of the libxfce4ui dialogs the three settings programs run:
// xfce_dialog_show_help (xfwm_settings_response, wm_tweaks_dialog_response,
// workspace_dialog_response) through src/xfce/libxfce4ui/xfce-dialogs.ts,
// on the guest file system and launcher. A message dialog is built in the
// view from its XfceMessageDialogSpec; the worker waits for the response
// the view sends back.
import type { FileSystem, IconLookup, Launcher } from '../../vgtk/platform/types.ts';
import { showHelp, type HelpHost, type XfceMessageDialogSpec } from '../libxfce4ui/xfce-dialogs.ts';

// GTK_ICON_SIZE_DIALOG for the dialog image, GTK_ICON_SIZE_BUTTON for the
// image of a mixed button (xfce-dialogs.view.ts)
export function specIcons(spec: XfceMessageDialogSpec): {name: string; size: number}[] {
	const icons = spec.icon !== undefined ? [{name: spec.icon, size: 48}] : [];
	for (const button of spec.buttons) if (button.type === 'mixed' && button.icon) icons.push({name: button.icon, size: 16});
	return icons;
}
export const iconKey = (name: string, size: number): string => name + '@' + size;

export interface DialogRequest { id: number; spec: XfceMessageDialogSpec; icons: Record<string, string> }

// The 'xfce-dialog' round trip: the view answers with 'xfce-dialog-toggled'
// for each check button toggle and one 'xfce-dialog-response'.
export class DialogBridge {
	private next = 1;
	private readonly pending = new Map<number, {resolve: (response: number) => void; toggled?: (active: boolean) => void}>();
	private readonly send: (type: string, payload: DialogRequest) => void;
	private readonly icons: IconLookup;
	constructor(send: (type: string, payload: DialogRequest) => void, icons: IconLookup) {
		this.send = send;
		this.icons = icons;
	}
	async run(spec: XfceMessageDialogSpec, toggled?: (active: boolean) => void): Promise<number> {
		const icons: Record<string, string> = {};
		for (const {name, size} of specIcons(spec)) {
			try {
				const icon = await this.icons.lookup(name, size, 1, { gicon: true });
				if (icon?.url) icons[iconKey(name, size)] = icon.url;
			} catch { /* the image stays empty */ }
		}
		const id = this.next++;
		return new Promise(resolve => {
			this.pending.set(id, {resolve, toggled});
			this.send('xfce-dialog', {id, spec, icons});
		});
	}
	toggled(id: number, active: boolean): void { this.pending.get(id)?.toggled?.(active); }
	response(id: number, response: number): void {
		const pending = this.pending.get(id);
		this.pending.delete(id);
		pending?.resolve(response);
	}
	// a window that goes away closes its dialogs: GTK_RESPONSE_DELETE_EVENT
	dispose(): void {
		for (const id of [...this.pending.keys()]) this.response(id, -4);
	}
}

export type HelpLog = (level: 'critical' | 'message', domain: string, text: string) => void;

// The HelpHost of xfce_dialog_show_help on the guest services.
export function helpHost(fs: FileSystem, launcher: Launcher, env: Readonly<Record<string, string>>,
	bridge: DialogBridge, log?: HelpLog): HelpHost {
	const missing = (error: unknown) => /ENOENT|not found|no such file/i.test(String(error));
	return {
		env,
		cwd: env.PWD,
		// XfceRc reads a regular file only
		async readFile(path) {
			try {
				const info = await fs.stat(path);
				if (info.directory) return undefined;
				return new TextDecoder().decode(await fs.readFile(path));
			} catch (error) {
				if (missing(error)) return undefined;
				throw error;
			}
		},
		writeFileAtomic: (path, text) => fs.writeFileAtomic(path, new TextEncoder().encode(text)),
		mkdir: path => fs.mkdir(path, true),
		log,
		// g_file_test (G_FILE_TEST_IS_EXECUTABLE) && !G_FILE_TEST_IS_DIR
		async isExecutable(path) {
			try {
				const info = await fs.stat(path);
				return !info.directory && info.executable === true;
			} catch { return false; }
		},
		async spawn(argv, childEnv) { await launcher.spawn(argv, {env: childEnv}); },
		showUri: uri => launcher.openUri(uri),
		question: (spec, toggled) => bridge.run(spec, toggled),
		message: spec => bridge.run(spec),
	};
}

export class Help {
	private readonly host: HelpHost;
	private readonly page: string;
	private readonly prgname: string;
	constructor(host: HelpHost, page: string, prgname: string) {
		this.host = host;
		this.page = page;
		this.prgname = prgname;
	}
	// xfce_dialog_show_help (GTK_WINDOW (dialog), "xfwm4", page, NULL). The
	// programs never call g_set_application_name, so the application name
	// is the prgname and the question has the generic primary text.
	show(): Promise<void> {
		return showHelp(this.host, {component: 'xfwm4', page: this.page, applicationName: this.prgname, prgname: this.prgname, parent: true});
	}
}

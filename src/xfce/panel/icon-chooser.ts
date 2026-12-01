// Worker half of the XfceIconChooserDialog the panel plugins open
// (applications_menu_plugin_configure_plugin_icon_chooser,
// directory_menu_plugin_configure_plugin_icon_chooser and the Whisker Menu
// choose_icon): xfce_icon_chooser_model_get_for_widget over the guest icon
// theme, the 48 px XfceCellRendererIcon lookups, the image folder listings
// and xfce_panel_set_image_from_source of the dialogs' icon buttons.
import type { CloneValue } from '../../vgtk/index.ts';
import type { PlatformServices } from '../../vgtk/platform/index.ts';
import { listGuestDirectory } from '../../vgtk/platform/choosers.ts';
import { xfceIconChooserModelGetForIconTheme, xfceIconChooserModelThemeChanged } from '../../vgtk/widgets/xfce/iconChooserModel.ts';

export type IconChooserRequest =
	| { kind: 'model'; dialog: number }
	| { kind: 'icons'; dialog: number; names: string[]; size: number; scale: number }
	| { kind: 'folder'; dialog: number; path: string; generation: number }
	| { kind: 'resolve'; request: number; source: string; size: number; scale: number };

// gtk_icon_theme_get_for_screen search path: ~/.icons, the XDG data dirs'
// icons and /usr/share/pixmaps, as the platform icon lookup uses
export function iconThemeSearchPath(env: Readonly<Record<string, string>>): string[] {
	const dataDirs = [env.XDG_DATA_HOME || (env.HOME ?? '') + '/.local/share', ...(env.XDG_DATA_DIRS || '/usr/share').split(':')];
	return [(env.HOME ?? '') + '/.icons', ...dataDirs.map(dir => dir + '/icons'), '/usr/share/pixmaps'];
}

// the icon theme "changed" signal reloads the model
const watched = new WeakSet<object>();

export async function handleIconChooserMessage(services: PlatformServices, request: IconChooserRequest, send: (payload: CloneValue) => void): Promise<void> {
	if (!watched.has(services.icons)) {
		watched.add(services.icons);
		services.icons.subscribe(() => xfceIconChooserModelThemeChanged());
	}
	if (request.kind === 'model') {
		const theme = await services.xfconf.channel('xsettings').getProperty<string>('/Net/IconThemeName');
		const items = await xfceIconChooserModelGetForIconTheme(services.fs, iconThemeSearchPath(services.env ?? {}), typeof theme === 'string' && theme ? theme : undefined);
		send({ kind: 'model', dialog: request.dialog, items } as unknown as CloneValue);
	} else if (request.kind === 'icons') {
		const urls: Record<string, string> = {};
		await Promise.all(request.names.filter(name => typeof name === 'string').map(async name => {
			// XfceCellRendererIcon: gtk_icon_theme_lookup_icon_for_scale with FORCE_SIZE
			const url = (await services.icons.lookup(name, request.size, request.scale))?.url;
			if (url) urls[name] = url;
		}));
		send({ kind: 'icons', dialog: request.dialog, urls });
	} else if (request.kind === 'folder') {
		let entries: unknown[] = [];
		try { entries = await listGuestDirectory(services.fs, request.path); } catch { entries = []; }
		send({ kind: 'folder', dialog: request.dialog, path: request.path, generation: request.generation, entries } as unknown as CloneValue);
	} else if (request.kind === 'resolve') {
		// xfce_panel_set_image_from_source: an absolute path is a file,
		// anything else an icon name; the icon lookup takes both
		const url = request.source ? (await services.icons.lookup(request.source, request.size, request.scale))?.url ?? '' : '';
		send({ kind: 'resolve', request: request.request, url });
	}
}

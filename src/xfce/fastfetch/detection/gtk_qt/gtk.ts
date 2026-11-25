// fastfetch 2.71.0 src/detection/gtk_qt/gtk.c, Xfce settings branch.
// GTK version-specific files and Xfconf. Qt, GNOME and KDE are not ported.
import { property, type Guest } from '../../guest';
export async function ffDetectGTK(guest: Guest, key: string, gtkKey: string) {
	const result: string[] = [];
	const xfconf = await guest.xfconf('xsettings', key);
	const configHome = guest.env.XDG_CONFIG_HOME || guest.identity.homeDir.replace(/\/$/,'') + '/.config';
	for (const version of [2,3,4]) {
		const value = typeof xfconf === 'string' ? xfconf : '';
		if (value) {result.push(value);continue;}
		const file = version === 2 ? guest.identity.homeDir.replace(/\/$/,'') + '/.gtkrc-2.0' : configHome + '/gtk-' + version + '.0/settings.ini';
		result.push(property(await guest.readText(file) ?? '',gtkKey,'='));
	}
	return result;
}
export function ffAppendGTK(values: string[]) {
	const groups = new Map<string,number[]>();
	values.forEach((value,i) => {if(value)groups.set(value,[...(groups.get(value) ?? []), i+2]);});
	return [...groups].map(([value,versions]) => value + ' [GTK' + versions.join('/') + ']').join(', ');
}

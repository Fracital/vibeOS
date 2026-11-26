// Thunar 4.21.7 c5787ce8, thunar-browser.c poke_file_internal,
// poke_shortcut_file_finish and poke_location_file_finish.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Actual mount operations are optional until the guest volume provider lands.
import { GioError, ThunarFileCache, type ThunarFile, type FileLocation } from './thunar-file';

export interface BrowserMountOperations {
	mountMountable(file: ThunarFile): Promise<void>;
	mountEnclosingVolume(file: ThunarFile): Promise<void>;
}
export interface PokedFile { location: FileLocation; source: ThunarFile; target: ThunarFile }
export async function pokeFile(files: ThunarFileCache, source: ThunarFile, mounts?: BrowserMountOperations): Promise<PokedFile> {
	const location = {uri: source.uri, path: source.path};
	const seen = new Set<string>();
	let file = source;
	while (true) {
		if (seen.has(file.uri)) throw new GioError('TOO_MANY_LINKS','Too many levels of symbolic links');
		seen.add(file.uri);
		if (file.isShortcut() || file.isMountable()) {
			if (file.isMountable() && !file.isMounted()) {
				if (!mounts) throw new GioError('NOT_SUPPORTED','Operation not supported');
				try { await mounts.mountMountable(file); }
				catch (e) { if (!(e instanceof GioError && e.code === 'ALREADY_MOUNTED')) throw e; }
				await files.reload(file);
			}
			const targetLocation = file.getTargetLocation();
			if (targetLocation === null) throw new GioError('NOT_FOUND','File does not exist');
			const target = await files.getAsync(targetLocation);
			// Mounted mountables finish with their resolved target; shortcuts
			// recursively poke their target (see the respective finish handlers).
			if (file.isMountable()) return {location,source,target};
			file = target;
			continue;
		}
		if (!file.isMounted()) {
			if (!mounts) throw new GioError('NOT_SUPPORTED','Operation not supported');
			try { await mounts.mountEnclosingVolume(file); }
			catch (e) { if (!(e instanceof GioError && e.code === 'ALREADY_MOUNTED')) throw e; }
			await files.reload(file);
			if (!file.isMounted()) throw new GioError('NOT_MOUNTED','The location is not mounted');
		}
		return {location,source,target:file};
	}
}
export async function pokeLocation(files: ThunarFileCache, location: FileLocation, mounts?: BrowserMountOperations): Promise<PokedFile> {
	const result = await pokeFile(files,await files.getAsync(location),mounts);
	return {...result,location};
}

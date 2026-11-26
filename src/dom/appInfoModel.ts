// GDesktopAppInfo associations are not menu membership. The XDG config
// files are evaluated in precedence order, and NoDisplay apps still have
// handlers. Hidden entries shadow lower-priority desktop IDs.
import { splitList, type DesktopEntry } from './desktopEntry';

export interface AppInfo {
	id: string;
	name: string;
	displayName: string;
	description: string;
	icon: string;
	executable: string;
	commandline: string;
	supportsFiles: boolean;
	supportsUris: boolean;
	shouldShow: boolean;
	// Thunar includes NoDisplay MIME handlers in Open With.
	thunarShouldShow: boolean;
}

export interface AssociationLayer {
	// Desktop-specific mimeapps files may contain defaults only.
	text: string;
	defaultsOnly?: boolean;
	// mimeinfo.cache or a cache built from the actual directory's entries.
	cache?: boolean;
}

export interface AppInfoSource {
	entries: readonly DesktopEntry[];
	layers: readonly AssociationLayer[];
	desktops: readonly string[];
	executable(entry: DesktopEntry): boolean | Promise<boolean>;
	canonicalType(mime: string): string;
	parentTypes(mime: string): readonly string[];
}

const code = (argv: readonly string[], codes: string): boolean =>
	argv.some(arg => new RegExp('(?:^|[^%])(?:%%)*%[' + codes + ']').test(arg));

export const appInfoEqual = (a: AppInfo, b: AppInfo): boolean => a.id === b.id;
export const appInfoShouldShow = (app: AppInfo): boolean => app.shouldShow;
export const thunarAppInfoShouldShow = (app: AppInfo): boolean => app.thunarShouldShow;

export const desktopAppInfo = (entry: DesktopEntry, desktops: readonly string[], allowHidden = false): AppInfo | null => {
	if ((!allowHidden && entry.hidden) || entry.type !== 'Application' || !entry.argv?.length) return null;
	const thunarShouldShow =
		(!entry.onlyShowIn.length || entry.onlyShowIn.some(desktop => desktops.includes(desktop))) &&
		!entry.notShowIn.some(desktop => desktops.includes(desktop));
	return {
		id: entry.id, name: entry.name, displayName: entry.name, description: entry.comment,
		icon: entry.icon, executable: entry.argv[0], commandline: entry.exec,
		supportsFiles: code(entry.argv, 'fF'), supportsUris: code(entry.argv, 'uU'),
		shouldShow: !entry.noDisplay && thunarShouldShow, thunarShouldShow,
	};
};

// update-desktop-database builds the MIME cache from the actual desktop
// entries, sorted by ID. This is not inferred from categories or names.
export const desktopMimeCache = (entries: readonly DesktopEntry[]): string => {
	const types = new Map<string, Set<string>>();
	for (const entry of entries) {
		if (!desktopAppInfo(entry, [])) continue;
		for (const type of entry.mimeTypes) {
			let ids = types.get(type);
			if (!ids) types.set(type, ids = new Set());
			ids.add(entry.id);
		}
	}
	return '[MIME Cache]\n' + [...types].sort(([a], [b]) => a.localeCompare(b, 'en'))
		.map(([type, ids]) => type + '=' + [...ids].sort().join(';') + ';\n').join('');
};

// MIME keys contain '/', unlike desktop-entry keys. Parse the key-file
// groups with their MIME names intact and use the same list escaping rules.
const parseAssociationFile = (text: string): Map<string, Map<string, string[]>> => {
	const result = new Map<string, Map<string, string[]>>();
	let group: Map<string, string[]> | undefined;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith('#')) continue;
		const header = /^\[([^\]]+)\]$/.exec(line);
		if (header) {
			group = result.get(header[1]);
			if (!group) result.set(header[1], group = new Map());
			continue;
		}
		const at = line.indexOf('=');
		if (at < 0 || !group) continue;
		const mime = line.slice(0, at).trim();
		if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mime) || group.has(mime)) continue;
		group.set(mime, splitList(line.slice(at + 1).trim()).filter(Boolean));
	}
	return result;
};

export class AppInfoModel {
	private readonly entries: Map<string, DesktopEntry>;
	private readonly layers: Array<{ file: ReturnType<typeof parseAssociationFile>; defaultsOnly: boolean; cache: boolean }>;
	private readonly info = new Map<string, Promise<AppInfo | null>>();
	constructor(private readonly source: AppInfoSource) {
		this.entries = new Map(source.entries.map(entry => [entry.id, entry]));
		this.layers = source.layers.map(layer => ({
			file: parseAssociationFile(layer.text), defaultsOnly: !!layer.defaultsOnly, cache: !!layer.cache,
		}));
	}
	private lookup(id: string, allowHidden = false): Promise<AppInfo | null> {
		const key = (allowHidden ? "default:" : "associated:") + id;
		let cached = this.info.get(key);
		if (!cached) {
			cached = (async () => {
				const entry = this.entries.get(id);
				if (!entry) return null;
				const info = desktopAppInfo(entry, this.source.desktops, allowHidden);
				return info && await this.source.executable(entry) ? info : null;
			})();
			this.info.set(key, cached);
		}
		return cached;
	}
	private types(mime: string): string[] {
		const result: string[] = [];
		const seen = new Set<string>();
		const pending = [this.source.canonicalType(mime)];
		while (pending.length) {
			const type = pending.shift()!;
			if (seen.has(type)) continue;
			seen.add(type);
			result.push(type);
			pending.push(...this.source.parentTypes(type).map(parent => this.source.canonicalType(parent)));
		}
		return result;
	}
	private ids(group: string, mime: string, layer: (typeof this.layers)[number]): string[] {
		const values = layer.file.get(group);
		if (!values) return [];
		const ids: string[] = [];
		for (const [type, apps] of values) {
			if (this.source.canonicalType(type) === mime) ids.push(...apps);
		}
		return ids;
	}
	private associations(mime: string): string[] {
		const result = new Set<string>(), removed = new Set<string>();
		for (const layer of this.layers) {
			if (layer.cache) {
				for (const id of this.ids('MIME Cache', mime, layer)) if (!removed.has(id)) result.add(id);
			} else if (!layer.defaultsOnly) {
				for (const id of this.ids('Added Associations', mime, layer)) if (!removed.has(id)) result.add(id);
				for (const id of this.ids('Removed Associations', mime, layer)) removed.add(id);
			}
		}
		return [...result];
	}
	async allForType(mime: string): Promise<AppInfo[]> {
		const ids = new Set(this.types(mime).flatMap(type => this.associations(type)));
		const found = await Promise.all([...ids].map(id => this.lookup(id)));
		return found.filter((app): app is AppInfo => app !== null);
	}
	async defaultForType(mime: string, mustSupportUris = false): Promise<AppInfo | null> {
		for (const type of this.types(mime)) {
			const ids = new Set<string>();
			// GIO permits explicit defaults even without a declared association,
			// including a default also listed under Removed Associations.
			for (const layer of this.layers) {
				if (!layer.cache) for (const id of this.ids('Default Applications', type, layer)) ids.add(id);
			}
			for (const id of ids) {
				const app = await this.lookup(id, true);
				if (app && (!mustSupportUris || app.supportsUris)) return app;
			}
			for (const id of this.associations(type)) {
				const app = await this.lookup(id);
				if (app && (!mustSupportUris || app.supportsUris)) return app;
			}
		}
		return null;
	}
}

export interface XdgAssociationPaths {
	configHome: string;
	configDirs: readonly string[];
	dataHome: string;
	dataDirs: readonly string[];
	desktops: readonly string[];
}

export const associationPaths = (xdg: XdgAssociationPaths): Array<{ path: string; defaultsOnly?: boolean; cache?: boolean }> => {
	const result: Array<{ path: string; defaultsOnly?: boolean; cache?: boolean }> = [];
	const directories = [
		{ path: xdg.configHome, data: false }, ...xdg.configDirs.map(path => ({path,data:false})),
		{ path: xdg.dataHome + '/applications', data: true },
		...xdg.dataDirs.map(path => ({path:path+'/applications',data:true})),
	];
	for (const {path,data} of directories) {
		for (const desktop of xdg.desktops)
			result.push({ path: path + '/' + desktop.toLowerCase() + '-mimeapps.list', defaultsOnly: true });
		result.push({ path: path + '/mimeapps.list' });
		if (data) result.push({ path: path + '/mimeinfo.cache', cache: true });
	}
	return result;
};

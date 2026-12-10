// Session GAppInfo service backed by XDG desktop entries and ~/.config/mimeapps.list.
// Persists default, last-used, removed associations and custom command launchers
// through PlatformServices.fs (GuestVfs) and refreshes the in-memory AppInfoModel.
import {
	AppInfoModel,
	associationPaths,
	desktopAppInfo,
	desktopMimeCache,
	type AppInfo,
	type AssociationLayer,
} from '../../dom/appInfoModel';
import {
	desktopEntryFromText,
	joinList,
	serializeDesktopFile,
	splitList,
	type DesktopEntry as DomDesktopEntry,
} from '../../dom/desktopEntry';
import { GuestMimeGlobs, parseMimeAliases } from './guestMime';
import {
	BUILTIN_MIME_ALIASES,
	getBuiltinMimeParents,
	lookupBuiltinMimeType,
	shouldPreferBuiltinOverGlobs2,
} from './mimeRegistry';
import {
	isWindowsDrivePath,
	queryWindowsFileAssociations,
	windowsRecommendedAppToAppInfo,
} from '../../nt/windowsFileAssoc';
import type { AppInfoService, DesktopEntry, FileSystem, Launcher } from './types';

export interface WindowsAssocQueryResult {
	defaultApp: AppInfo | null;
	recommendedApps: AppInfo[];
}

export interface GuestAppInfoOptions {
	queryWindowsAssoc?: (uri: string) => Promise<WindowsAssocQueryResult | null>;
}

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();
const skippedDesktopIds = new Set(['vibeos-gtk-client.desktop', 'gtk3-demo.desktop']);

export interface ParsedMimeapps {
	groups: Map<string, Map<string, string[]>>;
}

export function parseMimeappsText(text: string): ParsedMimeapps {
	const groups = new Map<string, Map<string, string[]>>();
	let current: Map<string, string[]> | undefined;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith('#')) continue;
		const header = /^\[([^\]]+)\]$/.exec(line);
		if (header) {
			current = groups.get(header[1]);
			if (!current) groups.set(header[1], current = new Map());
			continue;
		}
		const at = line.indexOf('=');
		if (at < 0 || !current) continue;
		const key = line.slice(0, at).trim();
		if (!key) continue;
		const values = splitList(line.slice(at + 1).trim()).filter(Boolean);
		if (!current.has(key)) current.set(key, values);
	}
	return { groups };
}

export function serializeMimeapps(parsed: ParsedMimeapps): string {
	const sections: string[] = [];
	for (const [groupName, entries] of parsed.groups) {
		if (!entries.size) continue;
		const lines = ['[' + groupName + ']'];
		for (const [mime, ids] of entries) {
			const clean = ids.filter(Boolean);
			if (!clean.length) continue;
			lines.push(mime + '=' + joinList(clean));
		}
		if (lines.length > 1) sections.push(lines.join('\n'));
	}
	return sections.length ? sections.join('\n\n') + '\n' : '';
}

function parseMimeSubclasses(text: string): Map<string, string[]> {
	const result = new Map<string, string[]>();
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith('#')) continue;
		const [child, parent] = line.split(/\s+/);
		if (!child?.includes('/') || !parent?.includes('/')) continue;
		let parents = result.get(child);
		if (!parents) result.set(child, parents = []);
		if (!parents.includes(parent)) parents.push(parent);
	}
	return result;
}

function uriToLocalPath(uri: string): string | null {
	const match = /^file:\/\/(?:localhost)?(\/[^?#]*)$/i.exec(uri);
	if (!match) return null;
	try {
		return decodeURIComponent(match[1]);
	} catch {
		return match[1];
	}
}

function domToPlatformEntry(entry: DomDesktopEntry): DesktopEntry {
	return {
		id: entry.id,
		path: entry.path,
		name: entry.name,
		genericName: entry.genericName || undefined,
		comment: entry.comment || undefined,
		icon: entry.icon || undefined,
		exec: entry.exec || undefined,
		tryExec: entry.tryExec || undefined,
		terminal: entry.terminal,
		pathDirectory: entry.workingDirectory || undefined,
		categories: entry.categories,
		keywords: entry.keywords,
		hidden: entry.hidden,
		noDisplay: entry.noDisplay,
		onlyShowIn: entry.onlyShowIn,
		notShowIn: entry.notShowIn,
		startupNotify: entry.startupNotify,
		actions: entry.actions,
	};
}

function randomSuffix(): string {
	const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
	let out = '';
	for (let i = 0; i < 6; i++) out += chars[Math.floor(Math.random() * chars.length)];
	return out;
}

function sanitizeDesktopBase(name: string): string {
	const clean = name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
	return clean.slice(0, 40) || 'custom';
}

interface AppInfoIndex {
	model: AppInfoModel;
	entries: Map<string, DomDesktopEntry>;
	aliases: Map<string, string>;
	globs: GuestMimeGlobs | null;
	userDesktopIds: Set<string>;
}

export class GuestAppInfoService implements AppInfoService {
	private readonly fs: FileSystem;
	private readonly env: Readonly<Record<string, string>>;
	private readonly launcher: Pick<Launcher, 'launch' | 'spawn' | 'openUri'>;
	private readonly home: string;
	private readonly configHome: string;
	private readonly configDirs: string[];
	private readonly dataHome: string;
	private readonly dataDirs: string[];
	private readonly desktops: string[];
	private readonly locale: string;
	private readonly userAppsDir: string;
	private readonly mimeappsPath: string;
	private readonly queryWindowsAssoc?: (uri: string) => Promise<WindowsAssocQueryResult | null>;
	private indexCache?: { gen: number; promise: Promise<AppInfoIndex> };
	private readonly customUserIds = new Set<string>();
	private writeQueue: Promise<void> = Promise.resolve();

	constructor(
		fs: FileSystem,
		env: Readonly<Record<string, string>>,
		launcher: Pick<Launcher, 'launch' | 'spawn' | 'openUri'>,
		options?: GuestAppInfoOptions,
	) {
		this.fs = fs;
		this.env = env;
		this.launcher = launcher;
		this.queryWindowsAssoc = options?.queryWindowsAssoc;
		this.home = env.HOME && env.HOME.startsWith('/') ? env.HOME : '/home/user';
		this.configHome = env.XDG_CONFIG_HOME || this.home + '/.config';
		this.configDirs = (env.XDG_CONFIG_DIRS || '/etc/xdg').split(':').filter(p => p.startsWith('/'));
		this.dataHome = env.XDG_DATA_HOME || this.home + '/.local/share';
		this.dataDirs = (env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(p => p.startsWith('/'));
		this.desktops = (env.XDG_CURRENT_DESKTOP || 'XFCE').split(':').filter(Boolean);
		this.locale = env.LC_MESSAGES || env.LC_ALL || env.LANG || 'C';
		this.userAppsDir = this.dataHome + '/applications';
		this.mimeappsPath = this.configHome + '/mimeapps.list';
	}

	private currentGen(): number {
		const genFn = (this.fs as { changeGeneration?: () => number | undefined }).changeGeneration;
		return typeof genFn === 'function' ? (genFn.call(this.fs) ?? -1) : -1;
	}

	invalidate(): void {
		this.indexCache = undefined;
	}

	private async readText(path: string): Promise<string | null> {
		try {
			return textDecoder.decode(await this.fs.readFile(path));
		} catch {
			return null;
		}
	}

	private async scanAppsDir(dir: string, prefix: string, out: Map<string, DomDesktopEntry>): Promise<void> {
		let names: string[];
		try {
			names = await this.fs.readDir(dir);
		} catch {
			return;
		}
		const valid = names.filter(name => name && !name.includes('/') && name !== '.' && name !== '..');
		const results = await Promise.all(
			valid.map(async name => {
				const filePath = dir + '/' + name;
				try {
					const info = await this.fs.stat(filePath);
					if (info.directory) return { dir: true as const, name, filePath };
					if (!name.endsWith('.desktop') || skippedDesktopIds.has(name)) return undefined;
					const id = prefix + name;
					if (out.has(id)) return undefined;
					const text = await this.readText(filePath);
					if (text === null) return undefined;
					const entry = desktopEntryFromText(id, filePath, text, this.locale);
					return entry ? { dir: false as const, id, entry } : undefined;
				} catch {
					return undefined;
				}
			})
		);
		const subdirs: { name: string; filePath: string }[] = [];
		for (const item of results) {
			if (!item) continue;
			if (item.dir) subdirs.push({ name: item.name, filePath: item.filePath });
			else if (!out.has(item.id)) out.set(item.id, item.entry);
		}
		for (const sub of subdirs) await this.scanAppsDir(sub.filePath, prefix + sub.name + '-', out);
	}

	private async buildIndex(): Promise<AppInfoIndex> {
		const appRoots = [this.dataHome, ...this.dataDirs];
		const entriesByRoot = new Map<string, DomDesktopEntry[]>();
		const mergedEntries = new Map<string, DomDesktopEntry>();
		const userDesktopIds = new Set<string>();

		const rootBatches = await Promise.all(
			appRoots.map(async root => {
				const dir = root + '/applications';
				const local = new Map<string, DomDesktopEntry>();
				await this.scanAppsDir(dir, '', local);
				return { dir, list: [...local.values()] };
			})
		);

		for (const { dir, list } of rootBatches) {
			entriesByRoot.set(dir, list);
			for (const entry of list) {
				if (dir === this.userAppsDir) userDesktopIds.add(entry.id);
				if (!mergedEntries.has(entry.id)) mergedEntries.set(entry.id, entry);
			}
		}

		for (const id of userDesktopIds) {
			if (id.startsWith('userapp-')) this.customUserIds.add(id);
		}

		const [aliasesText, subclassesText, globsText] = await Promise.all([
			this.readText('/usr/share/mime/aliases'),
			this.readText('/usr/share/mime/subclasses'),
			this.readText('/usr/share/mime/globs2'),
		]);
		const aliases = parseMimeAliases(aliasesText ?? '');
		for (const [from, to] of Object.entries(BUILTIN_MIME_ALIASES)) {
			if (!aliases.has(from)) aliases.set(from, to);
		}
		const subclasses = parseMimeSubclasses(subclassesText ?? '');
		const globs = globsText ? new GuestMimeGlobs(globsText, aliases) : null;

		const specs = associationPaths({
			configHome: this.configHome,
			configDirs: this.configDirs,
			dataHome: this.dataHome,
			dataDirs: this.dataDirs,
			desktops: this.desktops,
		});

		const layers: AssociationLayer[] = await Promise.all(
			specs.map(async spec => {
				const text = await this.readText(spec.path);
				if (text !== null) {
					return { text, defaultsOnly: spec.defaultsOnly, cache: spec.cache };
				}
				if (spec.cache && spec.path.endsWith('/mimeinfo.cache')) {
					const dir = spec.path.slice(0, -'/mimeinfo.cache'.length);
					const dirEntries = entriesByRoot.get(dir);
					if (dirEntries?.length) {
						return { text: desktopMimeCache(dirEntries), cache: true };
					}
				}
				return { text: '', defaultsOnly: spec.defaultsOnly, cache: spec.cache };
			})
		);

		const canonicalType = (mime: string): string => aliases.get(mime) ?? mime;
		const parentTypes = (mime: string): readonly string[] => {
			const out: string[] = [];
			const push = (parent: string): void => {
				if (parent !== mime && !out.includes(parent)) out.push(parent);
			};
			const direct = subclasses.get(mime);
			if (direct) {
				for (const parent of direct) push(parent);
			}
			for (const parent of getBuiltinMimeParents(mime)) push(parent);
			return out;
		};

		const model = new AppInfoModel({
			entries: [...mergedEntries.values()],
			layers,
			desktops: this.desktops,
			executable: () => true,
			canonicalType,
			parentTypes,
		});

		return { model, entries: mergedEntries, aliases, globs, userDesktopIds };
	}

	private async getIndex(): Promise<AppInfoIndex> {
		const gen = this.currentGen();
		if (this.indexCache && (gen < 0 || this.indexCache.gen === gen)) {
			return this.indexCache.promise;
		}
		const promise = this.buildIndex().catch(error => {
			if (this.indexCache?.promise === promise) this.indexCache = undefined;
			throw error;
		});
		this.indexCache = { gen, promise };
		return promise;
	}

	private enqueueWrite(task: () => Promise<void>): Promise<void> {
		const next = this.writeQueue.catch(() => {}).then(task);
		this.writeQueue = next;
		return next;
	}

	private async writeTextAtomic(path: string, content: string): Promise<void> {
		const parent = path.slice(0, path.lastIndexOf('/')) || '/';
		await this.fs.mkdir(parent, true);
		const bytes = textEncoder.encode(content);
		if (typeof this.fs.writeFileAtomic === 'function') {
			await this.fs.writeFileAtomic(path, bytes);
		} else {
			await this.fs.writeFile(path, bytes);
		}
	}

	private async ensureSaved(app: AppInfo): Promise<string> {
		if (app.id) return app.id;
		const base = sanitizeDesktopBase(app.name || app.executable || 'custom');
		let id = 'userapp-' + base + '-' + randomSuffix() + '.desktop';
		for (let attempt = 0; attempt < 8; attempt++) {
			try {
				await this.fs.stat(this.userAppsDir + '/' + id);
				id = 'userapp-' + base + '-' + randomSuffix() + '.desktop';
			} catch {
				break;
			}
		}
		const execLine = app.commandline || (app.executable ? app.executable + ' %f' : '');
		if (!execLine) throw Error('Custom application has no command line');
		const content = serializeDesktopFile([
			['Encoding', 'UTF-8'],
			['Version', '1.0'],
			['Type', 'Application'],
			['NoDisplay', true],
			['Exec', execLine],
			['Name', app.name || base],
			['Comment', app.description || 'Custom definition for ' + (app.name || base)],
		]);
		await this.writeTextAtomic(this.userAppsDir + '/' + id, content);
		app.id = id;
		this.customUserIds.add(id);
		this.invalidate();
		return id;
	}

	private async updateMimeapps(mutate: (parsed: ParsedMimeapps, canonicalMime: string) => void, mime: string): Promise<void> {
		const index = await this.getIndex();
		const canonicalMime = index.aliases.get(mime) ?? mime;
		const existingText = (await this.readText(this.mimeappsPath)) ?? '';
		const parsed = parseMimeappsText(existingText);
		mutate(parsed, canonicalMime);
		const serialized = serializeMimeapps(parsed);
		await this.writeTextAtomic(this.mimeappsPath, serialized);
		this.invalidate();
		await this.getIndex();
	}

	private async resolveWindowsAssocForUri(uri: string): Promise<WindowsAssocQueryResult | null> {
		if (!isWindowsDrivePath(uri)) return null;
		if (this.queryWindowsAssoc) {
			try {
				const remote = await this.queryWindowsAssoc(uri);
				if (remote) return remote;
			} catch {
				// Fall back to local built-in Windows association table.
			}
		}
		const localPath = uriToLocalPath(uri) ?? uri;
		const recs = queryWindowsFileAssociations(localPath);
		if (!recs.length) return null;
		const apps = recs.map(windowsRecommendedAppToAppInfo);
		const defaultIdx = recs.findIndex(r => r.isDefault);
		return {
			defaultApp: defaultIdx >= 0 ? apps[defaultIdx] : apps[0] ?? null,
			recommendedApps: apps,
		};
	}

	async defaultForType(mime: string, mustSupportUris = false): Promise<AppInfo | null> {
		const index = await this.getIndex();
		return index.model.defaultForType(mime, mustSupportUris);
	}

	async allForType(mime: string): Promise<AppInfo[]> {
		const index = await this.getIndex();
		return index.model.allForType(mime);
	}

	async defaultForUri(uri: string, mime?: string | null, mustSupportUris = false): Promise<AppInfo | null> {
		const winAssoc = await this.resolveWindowsAssocForUri(uri);
		if (winAssoc?.defaultApp) return winAssoc.defaultApp;
		if (mime) {
			const app = await this.defaultForType(mime, mustSupportUris);
			if (app) return app;
		}
		return this.queryDefaultHandler(uri);
	}

	async recommendedForUri(uri: string, mime?: string | null): Promise<AppInfo[]> {
		const [winAssoc, xdgApps] = await Promise.all([
			this.resolveWindowsAssocForUri(uri),
			mime ? this.allForType(mime) : Promise.resolve([] as AppInfo[]),
		]);
		if (!winAssoc?.recommendedApps.length) return xdgApps;
		const merged: AppInfo[] = [];
		const seen = new Set<string>();
		for (const app of winAssoc.recommendedApps) {
			if (app.id && seen.has(app.id)) continue;
			if (app.id) seen.add(app.id);
			merged.push(app);
		}
		for (const app of xdgApps) {
			if (app.id && seen.has(app.id)) continue;
			if (app.id) seen.add(app.id);
			merged.push(app);
		}
		return merged;
	}

	async getAll(): Promise<AppInfo[]> {
		const index = await this.getIndex();
		const out: AppInfo[] = [];
		for (const entry of index.entries.values()) {
			const info = desktopAppInfo(entry, this.desktops);
			if (info) out.push(info);
		}
		return out;
	}

	async queryDefaultHandler(uri: string): Promise<AppInfo | null> {
		const winAssoc = await this.resolveWindowsAssocForUri(uri);
		if (winAssoc?.defaultApp) return winAssoc.defaultApp;
		const index = await this.getIndex();
		const localPath = uriToLocalPath(uri);
		if (localPath !== null) {
			const base = localPath.slice(localPath.lastIndexOf('/') + 1);
			let mime: string | undefined;
			if (shouldPreferBuiltinOverGlobs2(base)) {
				mime = lookupBuiltinMimeType(base);
			}
			if (!mime) {
				try {
					const st = await this.fs.stat(localPath);
					mime = st.mimeType;
				} catch {
					// Fall through to glob matching on basename.
				}
			}
			if ((!mime || mime === 'application/octet-stream') && index.globs) {
				mime = index.globs.match(base);
			}
			if (!mime || mime === 'application/octet-stream') {
				mime = lookupBuiltinMimeType(base);
			}
			if (!mime) return null;
			return index.model.defaultForType(mime, false);
		}
		const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(uri)?.[1]?.toLowerCase();
		if (!scheme) return null;
		return index.model.defaultForType('x-scheme-handler/' + scheme, true);
	}

	async launchAppInfo(app: AppInfo, uris: readonly string[]): Promise<boolean> {
		const index = await this.getIndex();
		const files = uris.map(uri => uriToLocalPath(uri) ?? uri);
		const existing = app.id ? index.entries.get(app.id) : undefined;
		const entry: DesktopEntry = existing
			? domToPlatformEntry(existing)
			: {
				id: app.id || 'custom.desktop',
				path: app.id ? this.userAppsDir + '/' + app.id : '',
				name: app.name || app.executable,
				comment: app.description || undefined,
				icon: app.icon || undefined,
				exec: app.commandline || (app.executable ? app.executable + ' %f' : ''),
				categories: [],
				keywords: [],
				noDisplay: !app.shouldShow,
			};
		await this.launcher.launch(entry, { files, uris: [...uris] });
		return true;
	}

	async setAsDefaultForType(app: AppInfo, mime: string): Promise<void> {
		if (!mime || !mime.includes('/')) throw Error('Invalid MIME type: ' + mime);
		await this.enqueueWrite(async () => {
			const id = await this.ensureSaved(app);
			await this.updateMimeapps((parsed, canonicalMime) => {
				let defaults = parsed.groups.get('Default Applications');
				if (!defaults) parsed.groups.set('Default Applications', defaults = new Map());
				defaults.set(canonicalMime, [id]);

				let added = parsed.groups.get('Added Associations');
				if (!added) parsed.groups.set('Added Associations', added = new Map());
				const prevAdded = added.get(canonicalMime) ?? [];
				added.set(canonicalMime, [id, ...prevAdded.filter(item => item !== id)]);

				const removed = parsed.groups.get('Removed Associations');
				if (removed?.has(canonicalMime)) {
					const nextRemoved = removed.get(canonicalMime)!.filter(item => item !== id);
					if (nextRemoved.length) removed.set(canonicalMime, nextRemoved);
					else removed.delete(canonicalMime);
				}
			}, mime);
		});
	}

	async setAsLastUsedForType(app: AppInfo, mime: string): Promise<void> {
		if (!mime || !mime.includes('/')) throw Error('Invalid MIME type: ' + mime);
		await this.enqueueWrite(async () => {
			const id = await this.ensureSaved(app);
			await this.updateMimeapps((parsed, canonicalMime) => {
				let added = parsed.groups.get('Added Associations');
				if (!added) parsed.groups.set('Added Associations', added = new Map());
				const prevAdded = added.get(canonicalMime) ?? [];
				added.set(canonicalMime, [id, ...prevAdded.filter(item => item !== id)]);

				const removed = parsed.groups.get('Removed Associations');
				if (removed?.has(canonicalMime)) {
					const nextRemoved = removed.get(canonicalMime)!.filter(item => item !== id);
					if (nextRemoved.length) removed.set(canonicalMime, nextRemoved);
					else removed.delete(canonicalMime);
				}
			}, mime);
		});
	}

	async removeSupportsType(app: AppInfo, mime: string): Promise<void> {
		if (!app.id || !mime || !mime.includes('/')) return;
		const id = app.id;
		await this.enqueueWrite(async () => {
			await this.updateMimeapps((parsed, canonicalMime) => {
				const added = parsed.groups.get('Added Associations');
				if (added?.has(canonicalMime)) {
					const nextAdded = added.get(canonicalMime)!.filter(item => item !== id);
					if (nextAdded.length) added.set(canonicalMime, nextAdded);
					else added.delete(canonicalMime);
				}

				const defaults = parsed.groups.get('Default Applications');
				if (defaults?.has(canonicalMime)) {
					const nextDefaults = defaults.get(canonicalMime)!.filter(item => item !== id);
					if (nextDefaults.length) defaults.set(canonicalMime, nextDefaults);
					else defaults.delete(canonicalMime);
				}

				let removed = parsed.groups.get('Removed Associations');
				if (!removed) parsed.groups.set('Removed Associations', removed = new Map());
				const prevRemoved = removed.get(canonicalMime) ?? [];
				if (!prevRemoved.includes(id)) removed.set(canonicalMime, [...prevRemoved, id]);
			}, mime);
		});
	}

	canRemoveSupportsType(app: AppInfo): boolean {
		return Boolean(app.id);
	}

	canDelete(app: AppInfo): boolean {
		return Boolean(app.id && (app.id.startsWith('userapp-') || this.customUserIds.has(app.id)));
	}

	async delete(app: AppInfo): Promise<boolean> {
		if (!this.canDelete(app)) return false;
		const id = app.id;
		let deleted = false;
		await this.enqueueWrite(async () => {
			try {
				await this.fs.unlink(this.userAppsDir + '/' + id);
				this.customUserIds.delete(id);
				this.invalidate();
				await this.getIndex();
				deleted = true;
			} catch {
				deleted = false;
			}
		});
		return deleted;
	}
}

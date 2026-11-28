// common/xfce-notify-log-util.c: guest history icons and cache management.
import type { PlatformServices } from '../../../vgtk/platform/index.ts';
import { getDesktopIcon } from '../xfce-notify-log-util.ts';
import type { HistoryEntry } from './history.ts';

export function iconCachePath(env: Readonly<Record<string, string>>): string | undefined {
	const cache = env.XDG_CACHE_HOME || (env.HOME ? env.HOME + '/.cache' : '');
	return cache.startsWith('/') ? cache.replace(/\/+$/, '') + '/xfce4/notifyd/icons' : undefined;
}
// GThemedIcon with use-default-fallbacks: the name, then each shorter
// dash-separated prefix, then the -symbolic forms of all of those.
export function themedFallbacks(name: string): string[] {
	const base = name.endsWith('-symbolic') ? name.slice(0, -'-symbolic'.length) : name;
	const names = [base];
	for (let at = base.lastIndexOf('-'); at > 0; at = base.lastIndexOf('-', at - 1)) names.push(base.slice(0, at));
	const symbolic = names.map(n => n + '-symbolic');
	return name.endsWith('-symbolic') ? [...symbolic, ...names] : [...names, ...symbolic];
}
function basename(name: string): boolean { return !!name && name !== '.' && name !== '..' && !/[\/\\\0]/.test(name); }
export class ConfigAssets {
	private readonly leases = new Map<string, { url: string; releaseId: string }>();
	private stopped = false;
	private readonly services: PlatformServices;
	constructor(services: PlatformServices) { this.services = services; }
	private get scale() {
		const d = this.services.display;
		return d?.monitors().find(m => m.id === d.activeMonitor())?.scale ?? 1;
	}
	async file(path: string): Promise<string | null> {
		if (!path.startsWith('/') || this.stopped) return null;
		const existing = this.leases.get(path); if (existing) return existing.url;
		try {
			if ((await this.services.fs.stat(path)).directory) return null;
			const lease = await this.services.fs.openUrl(path);
			if (this.stopped) { this.services.fs.releaseUrl(lease.releaseId); return null; }
			const prior = this.leases.get(path);
			if (prior) { this.services.fs.releaseUrl(lease.releaseId); return prior.url; }
			this.leases.set(path, lease); return lease.url;
		} catch { return null; }
	}
	async icon(name: string, size: number): Promise<string | null> {
		if (!name) return null;
		if (name.startsWith('/')) return this.file(name);
		if (!basename(name)) return null;
		return (await this.services.icons.lookup(name, size, this.scale).catch(() => undefined))?.url ?? null;
	}
	// xfce4_notifyd_known_application_insert_row at GTK_ICON_SIZE_LARGE_TOOLBAR:
	// the desktop Icon (an existing absolute file, else themed), then the
	// app ID, its " ."-to-dash form and that form lowercased, each themed
	// name with g_themed_icon_new_with_default_fallbacks.
	async application(id: string, icon: string | null): Promise<string | null> {
		if (icon?.startsWith('/')) {
			const url = await this.file(icon);
			if (url) return url;
		}
		const dashed = id.replace(/[ .]/g, '-');
		for (const name of [icon?.startsWith('/') ? null : icon, id, dashed, dashed.toLowerCase()]) {
			if (!name) continue;
			for (const candidate of themedFallbacks(name)) {
				const url = await this.icon(candidate, 24);
				if (url) return url;
			}
		}
		return null;
	}
	async history(entry: HistoryEntry): Promise<{ iconUrl: string | null; unreadUrl: string | null }> {
		const cache = iconCachePath(this.services.env);
		let iconUrl = entry.iconId.startsWith('/') ? await this.file(entry.iconId) : null;
		if (!iconUrl && cache && basename(entry.iconId)) iconUrl = await this.file(cache + '/' + entry.iconId + '.png');
		if (!iconUrl) iconUrl = await this.icon(entry.iconId, 24);
		if (!iconUrl && entry.appId) {
			const entries = await this.services.garcon.listApplications();
			iconUrl = await this.icon(getDesktopIcon(entry.appId, entries) ?? '', 24);
		}
		const unreadUrl = entry.isRead ? null : await this.icon('org.xfce.notification.unread-emblem-symbolic', 24);
		return { iconUrl, unreadUrl };
	}
	async cacheSize(): Promise<string | null> {
		const cache = iconCachePath(this.services.env); if (!cache) return null;
		try {
			const entries = await this.services.fs.readDir(cache);
			let size = 0, count = 0;
			for (const name of entries.filter(basename)) {
				const stat = await this.services.fs.stat(cache + '/' + name);
				if (!stat.directory) { count++; size += stat.size; }
			}
			// Guest FS exposes file bytes, not the allocated block count used by
			// g_file_measure_disk_usage; do not pretend this is exact disk usage.
			return count + ' icons / ' + (size / 1e6).toFixed(1) + ' MB';
		} catch { return null; }
	}
	async clearCache(): Promise<void> {
		const cache = iconCachePath(this.services.env); if (!cache) return;
		const names = await this.services.fs.readDir(cache).catch(() => []);
		for (const name of names.filter(basename)) {
			const path = cache + '/' + name;
			if ((await this.services.fs.stat(path)).directory) continue;
			await this.services.fs.unlink(path);
			const lease = this.leases.get(path);
			if (lease) { this.services.fs.releaseUrl(lease.releaseId); this.leases.delete(path); }
		}
		await this.services.fs.unlink(cache).catch(() => undefined);
	}
	dispose(): void {
		this.stopped = true;
		for (const lease of this.leases.values()) this.services.fs.releaseUrl(lease.releaseId);
		this.leases.clear();
	}
}

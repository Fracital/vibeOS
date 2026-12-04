// Site metadata and vibeOS-installed web applications. A browser-origin PWA install
// cannot be initiated silently from inside an iframe, so the PWA entries here are
// installed into the vibeOS application launcher, not the host operating system.

import { assetUrl } from './types';
import {
	installUserApplication,
	nativeIconsDir,
	provideIcon,
	removeUserApplication,
	vibeosDesktopId,
	vibeosDesktopText,
} from './appRegistry';
import { getKernel, KERNEL_HOME } from './kernel';

// a host that embeds the desktop shows sites through its proxy only: a request of the host's
// own page to another site would bypass it, so metadata then comes from the documents alone
let directFetch = true;
export const setDirectFetch = (enabled: boolean): void => { directFetch = enabled; };
const mayFetch = (url: string): boolean => {
	try { return directFetch || new URL(url, location.href).origin === location.origin; } catch { return false; }
};

type ProxyFetcher = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;
let proxyFetch: ProxyFetcher | null = null;
export const setProxyFetch = (fetcher: ProxyFetcher | null): void => { proxyFetch = fetcher; };

export interface SiteInfo {
	url: string;
	title: string;
	description: string;
	icon: string;
	manifestUrl?: string;
	startUrl?: string;
}

export interface InstalledSite extends SiteInfo {
	id: string;
	kind: 'stomp' | 'pwa';
	installedAt: number;
	desktopIcon?: string;
	binPath?: string;
}

export interface InstallSiteOptions {
	title?: string;
}

const siteCacheKey = 'vibeos.sites.v1';
const installsKey = 'vibeos.installed-apps.v1';
// (a function: the host names its files only once it boots the desktop, after this module loaded)
const tangoFallback = (): string => assetUrl('/tango/mimetypes/16/html.png');
const cacheAge = 7 * 24 * 3600 * 1000;
const maxApps = 80;
const memoryStorage = new Map<string, string>();

const readJson = (key: string): unknown => {
	try {
		const text = localStorage.getItem(key) ?? memoryStorage.get(key);
		return text == null ? null : JSON.parse(text);
	}catch {
		try { return JSON.parse(memoryStorage.get(key) || 'null'); } catch { return null; }
	}
};

const store = (key: string, value: unknown): void => {
	const text = JSON.stringify(value);
	memoryStorage.set(key, text);
	try { localStorage.setItem(key, text); } catch { /* private browsing */ }
};

const trim = (value: unknown, limit: number): string => typeof value === 'string' ?
	value.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit) : '';

export const normalizedSiteUrl = (value: string): string => {
	if(typeof value !== 'string')throw new Error('Enter a valid web URL');
	const raw = value.trim();
	if(!raw || raw.length > 2048 || /[\x00-\x1f\x7f\\]/.test(raw) || /^[/?#]/.test(raw)){
		throw new Error('Enter a valid web URL');
	}
	let url: URL;
	try { url = new URL(/^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : 'https://' + raw); }
	catch { throw new Error('Enter a valid web URL'); }
	if(!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password){
		throw new Error('Only HTTP and HTTPS websites can be installed');
	}
	url.hash = '';
	if(url.href.length > 2048)throw new Error('Website URL is too long');
	return url.href;
};

const safeResource = (value: unknown, base: string, sameOrigin = false): string | undefined => {
	if(typeof value !== 'string' || !value.trim() || value.length > 2048 ||
		/[\x00-\x1f\x7f\\]/.test(value))return undefined;
	try {
		const url = new URL(value, base);
		const original = new URL(base);
		if(!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password)return;
		if(original.protocol === 'https:' && url.protocol !== 'https:')return;
		if(sameOrigin && original.origin !== url.origin)return;
		url.hash = '';
		if(url.href.length > 2048)return;
		return url.href;
	} catch { return undefined; }
};

const safeDataImage = (value: unknown): string | undefined => {
	if(typeof value !== 'string')return undefined;
	const trimmed = value.trim();
	if(!trimmed || trimmed.length > 131_072 || /[\x00-\x1f\x7f]/.test(trimmed))return undefined;
	return /^data:image\/(?:png|jpeg|jpg|gif|webp|svg\+xml|x-icon|vnd\.microsoft\.icon)(?:;charset=[^;,]+)?(?:;base64)?,/i.test(trimmed) ? trimmed : undefined;
};

const safeIconResource = (value: unknown, base: string): string | undefined =>
	safeDataImage(value) ?? safeResource(value, base);

const safeStoredIcon = (value: unknown, base: string): string | undefined => {
	if(typeof value !== 'string' || !value.trim())return undefined;
	if(value === tangoFallback())return value;
	if(value.startsWith('/tango/') || value.startsWith('/stomp-bookmarks/icons/'))return value;
	return safeIconResource(value, base);
};

const safeDesktopIconPath = (value: unknown): string | undefined => {
	if(typeof value !== 'string')return undefined;
	if(!value.startsWith(nativeIconsDir + '/') || value.includes('..'))return undefined;
	return /^[A-Za-z0-9_./-]+$/.test(value) ? value : undefined;
};

const safeBinPath = (value: unknown): string | undefined => {
	if(typeof value !== 'string' || value.includes('..'))return undefined;
	if(!value.startsWith('/usr/local/bin/') && !value.startsWith(KERNEL_HOME + '/.local/bin/'))return undefined;
	return /^[A-Za-z0-9_./-]+$/.test(value) ? value : undefined;
};

const iconFormatScore = (src: string, type: string): number => {
	const hint = (type + ' ' + src.split(/[?#]/)[0]).toLowerCase();
	if(hint.includes('svg'))return 40;
	if(hint.includes('png'))return 30;
	if(hint.includes('webp'))return 15;
	if(hint.includes('jpeg') || hint.includes('jpg'))return 10;
	return 0;
};

const rankIconCandidate = (src: string, sizes: string, type: string): number => {
	const format = iconFormatScore(src, type);
	const lowerSizes = sizes.toLowerCase();
	if(lowerSizes.includes('any') || format === 40)return 120 + format;
	let best = 0;
	for(const match of lowerSizes.matchAll(/(\d+)x(\d+)/g)){
		const dim = Math.min(Number(match[1]), Number(match[2]));
		let score = dim;
		if(dim >= 48 && dim <= 192)score = 100 - Math.abs(dim - 128) / 2;
		else if(dim > 192)score = 50 - Math.min(40, (dim - 192) / 16);
		if(score > best)best = score;
	}
	return best + format;
};

const textContent = (doc: Document, ...selectors: string[]): string => {
	for(const selector of selectors) {
		const element = doc.querySelector(selector);
		if(!element)continue;
		const value = trim(element.getAttribute('content') ?? element.textContent, 300);
		if(value)return value;
	}
	return '';
};

const linkValue = (doc: Document, rel: string, base: string): string | undefined => {
	const links = [...doc.querySelectorAll<HTMLLinkElement>('link[rel][href]')];
	const matches = links.filter((node) => {
		const tokens = node.rel.toLowerCase().split(/\s+/);
		return tokens.includes(rel) || (rel === 'apple-touch-icon' &&
			tokens.some(token => token.startsWith('apple-touch-icon-')));
	});
	if(rel === 'manifest'){
		for(const node of matches) {
			const href = safeResource(node.getAttribute('href'), base, true);
			if(href)return href;
		}
		return undefined;
	}
	const ranked = matches.map((node) => {
		const href = safeIconResource(node.getAttribute('href'), base);
		if(!href)return null;
		const sizes = node.getAttribute('sizes') || node.sizes?.value || '';
		const type = node.getAttribute('type') || '';
		return {href, rank: rankIconCandidate(href, sizes, type)};
	}).filter((item): item is {href: string; rank: number} => item !== null)
		.sort((a, b) => b.rank - a.rank);
	return ranked[0]?.href;
};

const pageInfo = (url: string, doc: Document): SiteInfo => {
	const parsed = new URL(url);
	const originName = parsed.hostname.replace(/^www\./, '');
	const title = textContent(doc, 'meta[property="og:title"]', 'meta[name="twitter:title"]', 'title') || originName;
	const description = textContent(doc, 'meta[property="og:description"]', 'meta[name="description"]', 'meta[name="twitter:description"]');
	const icon = linkValue(doc, 'apple-touch-icon', url) || linkValue(doc, 'icon', url) ||
		safeIconResource(doc.querySelector('meta[property="og:image"]')?.getAttribute('content'), url) ||
		safeResource('/favicon.ico', parsed.origin) ||
		tangoFallback();
	const manifestUrl = linkValue(doc, 'manifest', url);
	return {url, title: trim(title, 120), description: trim(description, 280), icon, ...(manifestUrl ? {manifestUrl} : {})};
};

const isSiteInfo = (input: unknown): input is SiteInfo => {
	if(input === null || typeof input !== 'object' || Array.isArray(input))return false;
	const item = input as Record<string, unknown>;
	return typeof item.url === 'string' && typeof item.title === 'string' && typeof item.description === 'string' && typeof item.icon === 'string';
};

const cleanSiteInfo = (input: SiteInfo): SiteInfo | null => {
	try {
		const url = normalizedSiteUrl(input.url);
		const host = new URL(url).hostname;
		const manifestUrl = safeResource(input.manifestUrl, url, true);
		const startUrl = safeResource(input.startUrl, url, true);
		return {
			url,
			title: trim(input.title, 120) || host,
			description: trim(input.description, 280),
			icon: safeStoredIcon(input.icon, url) ?? tangoFallback(),
			...(manifestUrl ? {manifestUrl} : {}),
			...(startUrl ? {startUrl} : {}),
		};
	} catch { return null; }
};

type CachedEntry = {site: SiteInfo; updatedAt: number};

const readCache = (): Record<string, CachedEntry> => {
	const data = readJson(siteCacheKey);
	if(!data || typeof data !== 'object' || Array.isArray(data))return {};
	const entries: Record<string, CachedEntry> = Object.create(null);
	for(const value of Object.values(data).slice(0, 160)) {
		if(!value || typeof value !== 'object')continue;
		const entry = value as Record<string, unknown>;
		if(!isSiteInfo(entry.site) || typeof entry.updatedAt !== 'number' ||
			!Number.isFinite(entry.updatedAt) || entry.updatedAt < 0 ||
			entry.updatedAt > Date.now() + 86_400_000)continue;
		const site = cleanSiteInfo(entry.site);
		if(site)entries[site.url] = {site, updatedAt: entry.updatedAt};
	}
	return entries;
};

export const cachedSiteInfo = (value: string): SiteInfo | null => {
	try {
		const url = normalizedSiteUrl(value);
		return readCache()[url]?.site ?? null;
	} catch { return null; }
};

const saveSite = (site: SiteInfo) => {
	const cache = readCache();
	const previous = cache[site.url];
	cache[site.url] = {site, updatedAt: Date.now()};
	const newest = Object.entries(cache).sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, 100);
	store(siteCacheKey, Object.fromEntries(newest));
	if(!previous || JSON.stringify(previous.site) !== JSON.stringify(site)){
		dispatchAppsChanged();
	}
};

const dispatchAppsChanged = (): void => {
	if(typeof window !== 'undefined' && typeof Event !== 'undefined'){
		window.dispatchEvent(new Event('vibeos:apps-changed'));
	}
};

const fetchResource = async (url: string, timeoutMs = 4000): Promise<Response | null> => {
	if(mayFetch(url)){
		try {
			const response = await fetch(url, {signal: AbortSignal.timeout(timeoutMs), credentials: 'omit', redirect: 'follow'});
			if(response.ok)return response;
		} catch { /* fall back to proxy fetch if available */ }
	}
	if(proxyFetch){
		try {
			const response = await proxyFetch(url, {signal: AbortSignal.timeout(timeoutMs + 500)});
			if(response.ok)return response;
		} catch { /* remote resource unavailable */ }
	}
	return null;
};

const inspectManifest = async (site: SiteInfo): Promise<SiteInfo> => {
	if(!site.manifestUrl)return site;
	try {
		const response = await fetchResource(site.manifestUrl, 4000);
		if(!response || Number(response.headers.get('content-length') || 0) > 256_000)return site;
		const source = await response.text();
		if(source.length > 256_000)return site;
		const json: unknown = JSON.parse(source);
		if(!json || typeof json !== 'object' || Array.isArray(json))return site;
		const manifest = json as Record<string, unknown>;
		const resolvedStart = safeResource(manifest.start_url, site.manifestUrl);
		const startUrl = resolvedStart && new URL(resolvedStart).origin === new URL(site.url).origin ?
			resolvedStart : undefined;
		const title = trim(manifest.name, 120) || trim(manifest.short_name, 120) || site.title;
		const description = trim(manifest.description, 280) || site.description;
		let icon = site.icon;
		if(Array.isArray(manifest.icons)){
			const icons = manifest.icons.filter((item): item is Record<string, unknown> =>
				item !== null && typeof item === 'object' && !Array.isArray(item));
			const ranked = icons.map((item) => {
				const value = safeIconResource(item.src, site.manifestUrl!);
				if(!value)return null;
				const sizes = typeof item.sizes === 'string' ? item.sizes : '';
				const type = typeof item.type === 'string' ? item.type : '';
				return {value, rank: rankIconCandidate(value, sizes, type)};
			}).filter((item): item is {value: string; rank: number} => item !== null)
				.sort((a, b) => b.rank - a.rank);
			if(ranked[0]?.value)icon = ranked[0].value;
		}
		return {...site, title, description, icon, ...(startUrl ? {startUrl} : {})};
	} catch { return site; }
};

export async function inspectSite(value: string, doc?: Document | null): Promise<SiteInfo> {
	const url = normalizedSiteUrl(value);
	const previous = readCache()[url];
	if(!doc && previous && Date.now() - previous.updatedAt < cacheAge)return previous.site;
	let page: Document | null = doc ?? null;
	if(!page && mayFetch(url)) {
		try {
			const response = await fetch(url, {credentials: 'omit', signal: AbortSignal.timeout(4500), redirect: 'follow'});
			const type = response.headers.get('content-type') || '';
			if(response.ok && (!type || /html|xml/i.test(type)) &&
				Number(response.headers.get('content-length') || 0) < 500_000) {
				const html = await response.text();
				if(html.length < 500_000)page = new DOMParser().parseFromString(html, 'text/html');
			}
		} catch { /* Most remote sites do not expose CORS metadata; the STomp frame can. */ }
	}
	const fallbackFavicon = safeResource('/favicon.ico', new URL(url).origin) ?? tangoFallback();
	let site = page ? pageInfo(url, page) : previous?.site ?? {
		url, title: new URL(url).hostname.replace(/^www\./, ''), description: '', icon: fallbackFavicon,
	};
	site = await inspectManifest(site);
	const cleaned = cleanSiteInfo(site);
	if(!cleaned)throw new Error('Site metadata is not a valid HTTP or HTTPS page');
	saveSite(cleaned);
	return cleaned;
}

const isInstalled = (input: unknown): input is InstalledSite => {
	if(!isSiteInfo(input))return false;
	const item = input as unknown as Record<string, unknown>;
	return typeof item.id === 'string' && item.id.length >= 8 && item.id.length <= 250 &&
		typeof item.installedAt === 'number' && Number.isFinite(item.installedAt) &&
		item.installedAt >= 0 && item.installedAt <= Date.now() + 86_400_000 &&
		(item.kind === 'stomp' || item.kind === 'pwa');
};

export const installedSites = (): InstalledSite[] => {
	const values = readJson(installsKey);
	if(!Array.isArray(values))return [];
	const seen = new Set<string>();
	const usedIds = new Set<string>();
	return values.filter(isInstalled).slice(0, maxApps * 3).flatMap((value) => {
		const site = cleanSiteInfo(value);
		if(!site)return [];
		const key = value.kind + ':' + site.url;
		if(seen.has(key) || usedIds.has(value.id))return [];
		seen.add(key);
		usedIds.add(value.id);
		const desktopIcon = safeDesktopIconPath(value.desktopIcon);
		const binPath = safeBinPath(value.binPath);
		if(desktopIcon)provideIcon(desktopIcon, site.icon);
		return [{
			...site,
			id: value.id,
			kind: value.kind,
			installedAt: value.installedAt,
			...(desktopIcon ? {desktopIcon} : {}),
			...(binPath ? {binPath} : {}),
		}];
	}).slice(0, maxApps);
};

export const siteSlug = (site: Pick<SiteInfo, 'title' | 'url'>): string => {
	const fromTitle = site.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
	if(fromTitle)return fromTitle;
	try {
		const host = new URL(site.url).hostname.replace(/^www\./i, '').toLowerCase()
			.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
		if(host)return host;
	} catch { /* fallback below */ }
	return 'web-app';
};

const makeSiteId = (slug: string, existing: readonly InstalledSite[]): string => {
	const used = new Set(existing.map((entry) => entry.id));
	const base = slug.slice(0, 40) || 'web-app';
	if(base.length >= 8 && /^[a-z0-9-]{8,60}$/.test(base) && !used.has(base))return base;
	const suffix = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ?
		crypto.randomUUID().slice(0, 8) : Date.now().toString(36).slice(-6) + Math.random().toString(36).slice(2, 4));
	const candidate = `${base}-${suffix}`.slice(0, 60);
	return !used.has(candidate) && candidate.length >= 8 ? candidate : `${base}-app-${suffix}`.slice(0, 60);
};

const iconExtension = (mime: string, source: string, bytes: Uint8Array): string => {
	const lowerMime = mime.toLowerCase();
	if(lowerMime.includes('svg'))return '.svg';
	if(lowerMime.includes('png'))return '.png';
	if(lowerMime.includes('webp'))return '.webp';
	if(lowerMime.includes('jpeg') || lowerMime.includes('jpg'))return '.jpg';
	if(lowerMime.includes('gif'))return '.gif';
	if(lowerMime.includes('icon'))return '.ico';
	if(bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)return '.png';
	if(bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && bytes[3] === 0x00)return '.ico';
	if(bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)return '.jpg';
	const path = source.split(/[?#]/)[0].toLowerCase();
	if(path.endsWith('.svg'))return '.svg';
	if(path.endsWith('.webp'))return '.webp';
	if(path.endsWith('.jpg') || path.endsWith('.jpeg'))return '.jpg';
	if(path.endsWith('.gif'))return '.gif';
	if(path.endsWith('.ico'))return '.ico';
	return '.png';
};

const decodeDataImage = (uri: string): {bytes: Uint8Array; mime: string} | null => {
	const match = /^data:(image\/[a-z0-9.+-]+)(?:;charset=[^;,]+)?(;base64)?,(.*)$/i.exec(uri);
	if(!match)return null;
	const mime = match[1].toLowerCase();
	const isBase64 = Boolean(match[2]);
	const payload = match[3];
	try {
		if(isBase64){
			const binary = atob(payload);
			const bytes = new Uint8Array(binary.length);
			for(let i = 0; i < binary.length; i++)bytes[i] = binary.charCodeAt(i);
			return {bytes, mime};
		}
		return {bytes: new TextEncoder().encode(decodeURIComponent(payload)), mime};
	} catch {
		return null;
	}
};

const bytesToDataUrl = (bytes: Uint8Array, mime: string): string | null => {
	if(bytes.length === 0 || bytes.length > 96_000)return null;
	let binary = '';
	const chunk = 0x8000;
	for(let i = 0; i < bytes.length; i += chunk){
		binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
	}
	try {
		return `data:${mime};base64,${btoa(binary)}`;
	} catch {
		return null;
	}
};

const stageSiteIcon = async (appId: string, iconSource: string): Promise<{desktopIcon?: string; previewIcon?: string}> => {
	if(!iconSource || iconSource === tangoFallback())return {};
	let bytes: Uint8Array | null = null;
	let mime = '';
	if(iconSource.startsWith('data:image/')){
		const decoded = decodeDataImage(iconSource);
		if(!decoded || !decoded.bytes.length || decoded.bytes.length > 512_000)return {};
		bytes = decoded.bytes;
		mime = decoded.mime;
	} else if(/^https?:\/\//i.test(iconSource)){
		const response = await fetchResource(iconSource, 4000);
		if(!response)return {};
		const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
		const looksImage = !contentType || contentType.startsWith('image/') ||
			/\.(?:png|svg|ico|webp|jpe?g|gif)(?:[?#]|$)/i.test(iconSource);
		if(!looksImage || Number(response.headers.get('content-length') || 0) > 512_000)return {};
		const data = new Uint8Array(await response.arrayBuffer());
		if(!data.length || data.length > 512_000)return {};
		bytes = data;
		mime = contentType.startsWith('image/') ? contentType : '';
	} else {
		return {};
	}
	const ext = iconExtension(mime, iconSource, bytes);
	const resolvedMime = mime || (ext === '.svg' ? 'image/svg+xml' : ext === '.ico' ? 'image/x-icon' : ext === '.jpg' ? 'image/jpeg' : `image/${ext.slice(1)}`);
	const previewIcon = iconSource.startsWith('data:image/') ? iconSource : (bytesToDataUrl(bytes, resolvedMime) ?? iconSource);
	try {
		const kernel = await getKernel();
		await kernel.fs.mkdir(nativeIconsDir, {recursive: true});
		const fileBase = vibeosDesktopId(appId).replace(/\.desktop$/, '');
		const guestPath = `${nativeIconsDir}/${fileBase}${ext}`;
		await kernel.fs.writeFileBytes(guestPath, bytes);
		provideIcon(guestPath, previewIcon);
		return {desktopIcon: guestPath, previewIcon};
	} catch {
		return {previewIcon};
	}
};

const writeSiteCliLauncher = async (site: InstalledSite): Promise<string | undefined> => {
	const slug = siteSlug(site);
	const appId = siteAppId(site);
	const script = `#!/bin/sh\nexec vibeos-open ${appId} "$@"\n`;
	const dirs = ['/usr/local/bin', KERNEL_HOME + '/.local/bin'];
	try {
		const kernel = await getKernel();
		for(const dir of dirs){
			try {
				await kernel.fs.mkdir(dir, {recursive: true});
				const binPath = `${dir}/${slug}`;
				await kernel.fs.writeFile(binPath, script);
				await kernel.vfs.chmod(binPath, 0o755);
				return binPath;
			} catch {
				// Try next writable bin directory.
			}
		}
	} catch {
		// Kernel filesystem may not be booted yet.
	}
	return undefined;
};

const removeSiteArtifacts = async (site: InstalledSite): Promise<void> => {
	if(!site.desktopIcon && !site.binPath)return;
	try {
		const kernel = await getKernel();
		if(site.desktopIcon && await kernel.fs.exists(site.desktopIcon)){
			await kernel.fs.rm(site.desktopIcon);
		}
		if(site.binPath && await kernel.fs.exists(site.binPath)){
			await kernel.fs.rm(site.binPath);
		}
	} catch {
		// Ignore cleanup failures if files are already removed or kernel is absent.
	}
};

// the application id and desktop file of an installed site in the user's
// applications folder (src/dom/appRegistry.ts): vibeos-site-<id>.desktop,
// Exec=vibeos-open site-<id>
export const siteAppId = (site: InstalledSite): string => {
	if(/^[a-z0-9-]{8,60}$/.test(site.id))return 'site-' + site.id;
	let hash = 2166136261;
	for(let i = 0; i < site.id.length; i++){
		hash ^= site.id.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return 'site-' + (hash >>> 0).toString(16);
};
export const siteDesktopFile = (site: InstalledSite): {name: string; text: string} => {
	const id = siteAppId(site);
	if(site.desktopIcon)provideIcon(site.desktopIcon, site.icon);
	return {
		name: vibeosDesktopId(id),
		text: vibeosDesktopText({
			id,
			name: site.title,
			comment: site.description || site.url,
			icon: site.desktopIcon || site.icon || 'mimetypes/16/html.png',
			categories: ['Network', site.kind === 'pwa' ? 'X-vibeOS-PWA' : 'X-vibeOS-STomp'],
		}),
	};
};
const writeSiteDesktopFile = (site: InstalledSite): void => {
	const file = siteDesktopFile(site);
	void installUserApplication(file.name, file.text).catch((error: unknown) => console.warn('vibeOS: could not write ' + file.name, error));
};

export async function installSite(
	value: string,
	kind: 'stomp' | 'pwa',
	doc?: Document | null,
	options?: InstallSiteOptions,
): Promise<InstalledSite> {
	if(kind !== 'stomp' && kind !== 'pwa')throw new Error('Unknown web application type');
	const url = normalizedSiteUrl(value);
	const inspected = await inspectSite(value, doc);
	const customTitle = options?.title ? trim(options.title, 120) : '';
	const site: SiteInfo = customTitle ? {...inspected, title: customTitle} : inspected;
	const previous = installedSites();
	const current = previous.find(entry => entry.kind === kind && entry.url === url);
	if(!current && previous.length >= maxApps)throw new Error('Installed app limit reached');
	const slug = siteSlug(site);
	const id = current?.id ?? makeSiteId(slug, previous);
	let app: InstalledSite = {...site, id, kind, installedAt: current?.installedAt ?? Date.now()};
	if(kind === 'pwa'){
		const staged = await stageSiteIcon(siteAppId(app), app.icon);
		if(staged.desktopIcon)app = {...app, desktopIcon: staged.desktopIcon};
		const binPath = await writeSiteCliLauncher(app);
		if(binPath)app = {...app, binPath};
	}
	store(installsKey, [...previous.filter((entry) => entry.id !== id), app].slice(-maxApps));
	writeSiteDesktopFile(app);
	dispatchAppsChanged();
	return app;
}

export const uninstallSite = (id: string): void => {
	const current = installedSites();
	const next = current.filter(entry => entry.id !== id);
	if(next.length === current.length)return;
	store(installsKey, next);
	for(const site of current)if(site.id === id){
		const name = siteDesktopFile(site).name;
		void removeUserApplication(name).catch((error: unknown) => console.warn('vibeOS: could not remove ' + name, error));
		void removeSiteArtifacts(site);
	}
	dispatchAppsChanged();
};

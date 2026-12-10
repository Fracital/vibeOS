// Remmina 1.4.x GTK3 Arc-Dark remote desktop client port for vibeOS.
// Implements the connection manager, tabbed profile editor, .remmina/.rdp/.vv INI I/O,
// Wisp binary TCP transport, RFB 3.8 VNC client (with DES VNC Auth and Canvas rendering),
// SSH session launcher, and RDP/SPICE handshake probes.
import type { DesktopAPI, DesktopWindow } from './types';

if (typeof document !== 'undefined') {
	void import('./remmina.css');
}

export type RemminaProtocol = 'RDP' | 'VNC' | 'SSH' | 'SPICE' | 'WWW';
export type RemminaResolutionMode = 'client' | 'custom';
export type RemminaSoundMode = 'off' | 'local' | 'remote';
export type RemminaSecurityMode = 'negotiate' | 'tls' | 'nla' | 'rdp';
export type RemminaSshAuthType = 'password' | 'identity' | 'auto';

export interface RemminaProfile {
	id: string;
	filename: string;
	name: string;
	group: string;
	protocol: RemminaProtocol;
	server: string;
	username: string;
	password: string;
	domain: string;
	labels: string;
	resolutionMode: RemminaResolutionMode;
	resolutionWidth: number;
	resolutionHeight: number;
	colorDepth: 8 | 16 | 24 | 32;
	quality: 0 | 1 | 2 | 9;
	sound: RemminaSoundMode;
	security: RemminaSecurityMode;
	shareFolder: string;
	disableClipboard: boolean;
	console: boolean;
	sshTunnelEnabled: boolean;
	sshTunnelLoopback: boolean;
	sshTunnelServer: string;
	sshTunnelUsername: string;
	sshTunnelAuth: RemminaSshAuthType;
	sshTunnelPrivateKey: string;
	viewOnly: boolean;
	scale: boolean;
	lastUsed: string;
}

export interface RemminaPreferences {
	wispRelayUrl: string;
	defaultResolutionWidth: number;
	defaultResolutionHeight: number;
	autoGrabKeyboard: boolean;
	defaultScale: boolean;
}

export interface QuickConnectTarget {
	protocol: RemminaProtocol;
	host: string;
	port: number;
	username: string;
	password: string;
	domain: string;
	server: string;
	wsUrl?: string;
	rawUrl?: string;
}

export const DEFAULT_WISP_RELAY = 'wss://holywisp.fracit.al/';
export const REMMINA_PROFILES_DIR = '/home/user/.local/share/remmina';
export const REMMINA_PICTURES_DIR = '/home/user/Pictures';
const STORAGE_PROFILES_KEY = 'vibeos:remmina:profiles:v1';
const STORAGE_PREFS_KEY = 'vibeos:remmina:prefs:v1';

export const PROTOCOL_DEFAULT_PORT: Record<RemminaProtocol, number> = {
	RDP: 3389,
	VNC: 5900,
	SSH: 22,
	SPICE: 5900,
	WWW: 443,
};

export const REMMINA_ICON_DATA_URI =
	'data:image/svg+xml;utf8,' +
	encodeURIComponent(
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">' +
			'<circle cx="24" cy="24" r="21" fill="#2f343f" stroke="#5294e2" stroke-width="3"/>' +
			'<path d="M14 17l10 6-10 6v-4.2L18.2 23 14 21.2V17z" fill="#5294e2"/>' +
			'<path d="M34 31l-10-6 10-6v4.2L29.8 25 34 26.8V31z" fill="#4e9a51"/>' +
			'</svg>'
	);

const DEFAULT_PREFERENCES: RemminaPreferences = {
	wispRelayUrl: DEFAULT_WISP_RELAY,
	defaultResolutionWidth: 1280,
	defaultResolutionHeight: 720,
	autoGrabKeyboard: false,
	defaultScale: true,
};

// ============================================================================
// Profile Creation, INI / RDP / VV Parsing & Serialization
// ============================================================================

const VALID_PROTOCOLS: ReadonlySet<string> = new Set(['RDP', 'VNC', 'SSH', 'SPICE', 'WWW']);

export const normalizeProtocol = (value: string | undefined, fallback: RemminaProtocol = 'RDP'): RemminaProtocol => {
	const upper = (value ?? '').trim().toUpperCase();
	if (VALID_PROTOCOLS.has(upper)) return upper as RemminaProtocol;
	if (upper === 'HTTP' || upper === 'HTTPS' || upper === 'WEB') return 'WWW';
	return fallback;
};

const makeProfileId = (): string => {
	if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
		return crypto.randomUUID();
	}
	return 'remmina-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
};

export const slugifyProfileFilename = (profile: Pick<RemminaProfile, 'group' | 'protocol' | 'name' | 'server'>): string => {
	const slug = (s: string): string =>
		s
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '')
			.slice(0, 32);
	const parts = [
		slug(profile.group || 'default'),
		slug(profile.protocol || 'rdp'),
		slug(profile.name || profile.server || 'connection'),
	].filter(Boolean);
	return `${parts.join('_') || 'connection'}.remmina`;
};

export const createDefaultProfile = (overrides: Partial<RemminaProfile> = {}): RemminaProfile => {
	const protocol = normalizeProtocol(overrides.protocol, 'RDP');
	const base: RemminaProfile = {
		id: overrides.id ?? makeProfileId(),
		filename: overrides.filename ?? '',
		name: overrides.name ?? 'New Connection',
		group: overrides.group ?? '',
		protocol,
		server: overrides.server ?? '',
		username: overrides.username ?? '',
		password: overrides.password ?? '',
		domain: overrides.domain ?? '',
		labels: overrides.labels ?? '',
		resolutionMode: overrides.resolutionMode ?? 'client',
		resolutionWidth: overrides.resolutionWidth ?? 1280,
		resolutionHeight: overrides.resolutionHeight ?? 720,
		colorDepth: overrides.colorDepth ?? 24,
		quality: overrides.quality ?? 2,
		sound: overrides.sound ?? 'off',
		security: overrides.security ?? 'negotiate',
		shareFolder: overrides.shareFolder ?? '',
		disableClipboard: overrides.disableClipboard ?? false,
		console: overrides.console ?? false,
		sshTunnelEnabled: overrides.sshTunnelEnabled ?? false,
		sshTunnelLoopback: overrides.sshTunnelLoopback ?? false,
		sshTunnelServer: overrides.sshTunnelServer ?? '',
		sshTunnelUsername: overrides.sshTunnelUsername ?? '',
		sshTunnelAuth: overrides.sshTunnelAuth ?? 'password',
		sshTunnelPrivateKey: overrides.sshTunnelPrivateKey ?? '',
		viewOnly: overrides.viewOnly ?? false,
		scale: overrides.scale ?? true,
		lastUsed: overrides.lastUsed ?? '',
	};
	if (!base.filename) {
		base.filename = slugifyProfileFilename(base);
	}
	return base;
};

const parseBool = (val: string | undefined, fallback = false): boolean => {
	if (val == null || val === '') return fallback;
	const lower = val.trim().toLowerCase();
	return lower === '1' || lower === 'true' || lower === 'yes';
};

const parseIntClamped = (val: string | undefined, fallback: number, min: number, max: number): number => {
	if (val == null || val === '') return fallback;
	const parsed = Number.parseInt(val.trim(), 10);
	if (!Number.isFinite(parsed)) return fallback;
	return Math.max(min, Math.min(max, parsed));
};

export const parseRemminaIni = (text: string, filename = ''): RemminaProfile => {
	const map: Record<string, string> = {};
	let inSection = false;
	let sawAnySection = false;

	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith('#') || line.startsWith(';')) continue;
		if (line.startsWith('[') && line.endsWith(']')) {
			sawAnySection = true;
			inSection = line.slice(1, -1).trim().toLowerCase() === 'remmina';
			continue;
		}
		if (sawAnySection && !inSection) continue;
		const eq = line.indexOf('=');
		if (eq <= 0) continue;
		const key = line.slice(0, eq).trim().toLowerCase();
		const value = line.slice(eq + 1).trim();
		map[key] = value;
	}

	const protocol = normalizeProtocol(map.protocol, 'RDP');
	const rawDepth = parseIntClamped(map.colordepth, 24, 8, 32);
	const colorDepth: 8 | 16 | 24 | 32 =
		rawDepth <= 8 ? 8 : rawDepth <= 16 ? 16 : rawDepth <= 24 ? 24 : 32;
	const rawQuality = parseIntClamped(map.quality, 2, 0, 9);
	const quality: 0 | 1 | 2 | 9 =
		rawQuality === 0 ? 0 : rawQuality === 1 ? 1 : rawQuality >= 9 ? 9 : 2;
	const soundRaw = (map.sound ?? 'off').toLowerCase();
	const sound: RemminaSoundMode =
		soundRaw === 'local' || soundRaw === 'remote' ? soundRaw : 'off';
	const secRaw = (map.security ?? 'negotiate').toLowerCase();
	const security: RemminaSecurityMode =
		secRaw === 'tls' || secRaw === 'nla' || secRaw === 'rdp' ? secRaw : 'negotiate';
	const sshAuthNum = map.ssh_tunnel_auth ?? '0';
	const sshTunnelAuth: RemminaSshAuthType =
		sshAuthNum === '1' || sshAuthNum === 'identity'
			? 'identity'
			: sshAuthNum === '2' || sshAuthNum === 'auto'
				? 'auto'
				: 'password';

	const resModeRaw = (map.resolution_mode ?? '0').toLowerCase();
	const resolutionMode: RemminaResolutionMode =
		resModeRaw === '1' || resModeRaw === 'custom' ? 'custom' : 'client';

	return createDefaultProfile({
		id: map.vibeos_id || undefined,
		filename: filename || undefined,
		name: map.name || map.server || 'Imported Connection',
		group: map.group ?? '',
		protocol,
		server: map.server ?? '',
		username: map.username ?? '',
		password: map.password ?? '',
		domain: map.domain ?? '',
		labels: map.labels ?? '',
		resolutionMode,
		resolutionWidth: parseIntClamped(map.resolution_width, 1280, 320, 7680),
		resolutionHeight: parseIntClamped(map.resolution_height, 720, 240, 4320),
		colorDepth,
		quality,
		sound,
		security,
		shareFolder: map.sharefolder ?? '',
		disableClipboard: parseBool(map.disableclipboard, false),
		console: parseBool(map.console, false),
		sshTunnelEnabled: parseBool(map.ssh_tunnel_enabled, false),
		sshTunnelLoopback: parseBool(map.ssh_tunnel_loopback, false),
		sshTunnelServer: map.ssh_tunnel_server ?? '',
		sshTunnelUsername: map.ssh_tunnel_username ?? '',
		sshTunnelAuth,
		sshTunnelPrivateKey: map.ssh_tunnel_privatekey ?? '',
		viewOnly: parseBool(map.viewonly, false),
		scale: parseBool(map.scale, true),
		lastUsed: map.last_used ?? '',
	});
};

export const serializeRemminaIni = (profile: RemminaProfile): string => {
	const sshAuthCode = profile.sshTunnelAuth === 'identity' ? '1' : profile.sshTunnelAuth === 'auto' ? '2' : '0';
	const lines = [
		'[remmina]',
		`name=${profile.name}`,
		`group=${profile.group}`,
		`protocol=${profile.protocol}`,
		`server=${profile.server}`,
		`username=${profile.username}`,
		`password=${profile.password}`,
		`domain=${profile.domain}`,
		`labels=${profile.labels}`,
		`resolution_mode=${profile.resolutionMode === 'custom' ? '1' : '0'}`,
		`resolution_width=${profile.resolutionWidth}`,
		`resolution_height=${profile.resolutionHeight}`,
		`colordepth=${profile.colorDepth}`,
		`quality=${profile.quality}`,
		`sound=${profile.sound}`,
		`security=${profile.security}`,
		`sharefolder=${profile.shareFolder}`,
		`disableclipboard=${profile.disableClipboard ? '1' : '0'}`,
		`console=${profile.console ? '1' : '0'}`,
		`ssh_tunnel_enabled=${profile.sshTunnelEnabled ? '1' : '0'}`,
		`ssh_tunnel_loopback=${profile.sshTunnelLoopback ? '1' : '0'}`,
		`ssh_tunnel_server=${profile.sshTunnelServer}`,
		`ssh_tunnel_username=${profile.sshTunnelUsername}`,
		`ssh_tunnel_auth=${sshAuthCode}`,
		`ssh_tunnel_privatekey=${profile.sshTunnelPrivateKey}`,
		`viewonly=${profile.viewOnly ? '1' : '0'}`,
		`scale=${profile.scale ? '1' : '0'}`,
		`last_used=${profile.lastUsed}`,
		`vibeos_id=${profile.id}`,
		'',
	];
	return lines.join('\n');
};

export const parseRdpFile = (text: string, filename = ''): RemminaProfile => {
	const kv: Record<string, string> = {};
	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) continue;
		const match = /^([^:]+):[isb]:(.*)$/i.exec(line);
		if (!match) continue;
		kv[match[1].trim().toLowerCase()] = match[2].trim();
	}
	const server = kv['full address'] ?? '';
	const width = parseIntClamped(kv.desktopwidth, 1280, 320, 7680);
	const height = parseIntClamped(kv.desktopheight, 720, 240, 4320);
	const bpp = parseIntClamped(kv['session bpp'], 24, 8, 32);
	const colorDepth: 8 | 16 | 24 | 32 = bpp <= 8 ? 8 : bpp <= 16 ? 16 : bpp <= 24 ? 24 : 32;
	const baseName = filename.replace(/\.rdp$/i, '') || server || 'Imported RDP';
	return createDefaultProfile({
		name: baseName,
		protocol: 'RDP',
		server,
		username: kv.username ?? '',
		domain: kv.domain ?? '',
		resolutionMode: kv.desktopwidth && kv.desktopheight ? 'custom' : 'client',
		resolutionWidth: width,
		resolutionHeight: height,
		colorDepth,
		console: kv.administrative === '1' || kv['connect to console'] === '1',
	});
};

export const parseVvFile = (text: string, filename = ''): RemminaProfile => {
	const kv: Record<string, string> = {};
	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith('[') || line.startsWith('#')) continue;
		const eq = line.indexOf('=');
		if (eq <= 0) continue;
		kv[line.slice(0, eq).trim().toLowerCase()] = line.slice(eq + 1).trim();
	}
	const type = (kv.type ?? 'spice').toLowerCase();
	const protocol: RemminaProtocol = type === 'vnc' ? 'VNC' : 'SPICE';
	const host = kv.host ?? '';
	const port = kv.port ?? kv['tls-port'] ?? String(PROTOCOL_DEFAULT_PORT[protocol]);
	const server = host ? `${host}:${port}` : '';
	return createDefaultProfile({
		name: kv.title || filename.replace(/\.vv$/i, '') || server || 'Imported SPICE',
		protocol,
		server,
		password: kv.password ?? '',
	});
};

// ============================================================================
// Quick Connect URL / Host[:Port] Parser
// ============================================================================

export const parseQuickConnect = (
	rawInput: string,
	defaultProtocol: RemminaProtocol = 'RDP'
): QuickConnectTarget => {
	const trimmed = rawInput.trim();
	let protocol: RemminaProtocol = defaultProtocol;
	let host = '';
	let port = PROTOCOL_DEFAULT_PORT[protocol];
	let username = '';
	let password = '';
	let domain = '';
	let wsUrl: string | undefined;
	let rawUrl: string | undefined;

	if (!trimmed) {
		return { protocol, host: '', port, username: '', password: '', domain: '', server: '' };
	}

	// Direct WebSocket VNC / websockify endpoint
	if (/^wss?:\/\//i.test(trimmed)) {
		protocol = 'VNC';
		wsUrl = trimmed;
		try {
			const parsed = new URL(trimmed);
			host = parsed.hostname;
			port = parsed.port ? Number.parseInt(parsed.port, 10) : parsed.protocol === 'wss:' ? 443 : 80;
			username = decodeURIComponent(parsed.username);
			password = decodeURIComponent(parsed.password);
		} catch {
			host = trimmed;
			port = 5900;
		}
		return { protocol, host, port, username, password, domain, server: trimmed, wsUrl };
	}

	// HTTP(S) web target
	if (/^https?:\/\//i.test(trimmed)) {
		protocol = 'WWW';
		rawUrl = trimmed;
		try {
			const parsed = new URL(trimmed);
			host = parsed.hostname;
			port = parsed.port ? Number.parseInt(parsed.port, 10) : parsed.protocol === 'https:' ? 443 : 80;
		} catch {
			host = trimmed;
			port = 443;
		}
		return { protocol, host, port, username, password, domain, server: trimmed, rawUrl };
	}

	// Scheme-prefixed remote desktop URI: rdp://, vnc://, ssh://, spice://, www://
	const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(trimmed);
	let rest = trimmed;
	if (schemeMatch) {
		protocol = normalizeProtocol(schemeMatch[1], defaultProtocol);
		port = PROTOCOL_DEFAULT_PORT[protocol];
		rest = schemeMatch[2].replace(/\/+$/, '');
	}

	// Strip optional path suffix for non-WWW schemes
	if (protocol !== 'WWW') {
		const slashIdx = rest.indexOf('/');
		if (slashIdx >= 0) {
			rest = rest.slice(0, slashIdx);
		}
	} else {
		rawUrl = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${rest}`;
	}

	// Extract optional [domain\]user[:pass]@ authority prefix
	const atIdx = rest.lastIndexOf('@');
	if (atIdx >= 0) {
		const userInfo = rest.slice(0, atIdx);
		rest = rest.slice(atIdx + 1);
		const colonIdx = userInfo.indexOf(':');
		const rawUser = colonIdx >= 0 ? userInfo.slice(0, colonIdx) : userInfo;
		if (colonIdx >= 0) {
			password = decodeURIComponent(userInfo.slice(colonIdx + 1));
		}
		const decodedUser = decodeURIComponent(rawUser);
		const backslashIdx = decodedUser.indexOf('\\');
		if (backslashIdx >= 0) {
			domain = decodedUser.slice(0, backslashIdx);
			username = decodedUser.slice(backslashIdx + 1);
		} else {
			username = decodedUser;
		}
	}

	// Extract host and port (supporting IPv6 [::1]:5900, VNC host::5901, VNC display host:1)
	if (rest.startsWith('[')) {
		const closeBracket = rest.indexOf(']');
		if (closeBracket > 0) {
			host = rest.slice(1, closeBracket);
			const after = rest.slice(closeBracket + 1);
			const portMatch = /^::?(\d+)$/.exec(after);
			if (portMatch) {
				port = Number.parseInt(portMatch[1], 10);
			}
		} else {
			host = rest;
		}
	} else if (rest.includes('::')) {
		const idx = rest.lastIndexOf('::');
		host = rest.slice(0, idx);
		const parsedPort = Number.parseInt(rest.slice(idx + 2), 10);
		if (Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535) {
			port = parsedPort;
		}
	} else {
		const colonIdx = rest.lastIndexOf(':');
		if (colonIdx > 0 && /^\d+$/.test(rest.slice(colonIdx + 1))) {
			host = rest.slice(0, colonIdx);
			const parsedNum = Number.parseInt(rest.slice(colonIdx + 1), 10);
			if (protocol === 'VNC' && parsedNum >= 0 && parsedNum < 100) {
				// Standard VNC display number (:0 -> 5900, :1 -> 5901)
				port = 5900 + parsedNum;
			} else if (parsedNum > 0 && parsedNum <= 65535) {
				port = parsedNum;
			}
		} else {
			host = rest;
		}
	}

	const hostPart = host.includes(':') ? `[${host}]` : host;
	const server =
		protocol === 'WWW'
			? rawUrl ?? trimmed
			: port === PROTOCOL_DEFAULT_PORT[protocol]
				? hostPart
				: `${hostPart}:${port}`;

	return { protocol, host, port, username, password, domain, server, wsUrl, rawUrl };
};

// ============================================================================
// Profile Store (VFS + localStorage + testable in-memory adapter)
// ============================================================================

export interface RemminaStorageAdapter {
	loadAll(): Promise<RemminaProfile[]>;
	saveProfile(profile: RemminaProfile): Promise<void>;
	deleteProfile(profile: RemminaProfile): Promise<void>;
}

export const createStarterProfiles = (): RemminaProfile[] => [
	createDefaultProfile({
		id: 'preset-local-vnc',
		filename: 'local_vnc_desktop.remmina',
		name: 'Local VNC Desktop',
		group: 'Local',
		protocol: 'VNC',
		server: 'localhost:5900',
		colorDepth: 24,
		quality: 2,
		scale: true,
	}),
	createDefaultProfile({
		id: 'preset-local-ssh',
		filename: 'local_ssh_shell.remmina',
		name: 'Local SSH Shell',
		group: 'Local',
		protocol: 'SSH',
		server: 'localhost:22',
		username: 'user',
	}),
];

export class RemminaProfileStore {
	private profiles: RemminaProfile[] = [];
	private adapter: RemminaStorageAdapter | null;

	constructor(adapter: RemminaStorageAdapter | null = null, initial: RemminaProfile[] = []) {
		this.adapter = adapter;
		this.profiles = initial.map((p) => ({ ...p }));
	}

	async load(seedIfEmpty = true): Promise<RemminaProfile[]> {
		if (this.adapter) {
			this.profiles = await this.adapter.loadAll();
		}
		if (seedIfEmpty && this.profiles.length === 0) {
			const starters = createStarterProfiles();
			for (const p of starters) {
				this.profiles.push(p);
				if (this.adapter) {
					await this.adapter.saveProfile(p);
				}
			}
		}
		return this.list();
	}

	list(): RemminaProfile[] {
		return this.profiles.map((p) => ({ ...p }));
	}

	get(id: string): RemminaProfile | undefined {
		const found = this.profiles.find((p) => p.id === id);
		return found ? { ...found } : undefined;
	}

	async create(input: Partial<RemminaProfile>): Promise<RemminaProfile> {
		const profile = createDefaultProfile(input);
		profile.filename = this.ensureUniqueFilename(profile.filename, profile.id);
		this.profiles.push(profile);
		if (this.adapter) await this.adapter.saveProfile(profile);
		return { ...profile };
	}

	async update(id: string, patch: Partial<RemminaProfile>): Promise<RemminaProfile | null> {
		const idx = this.profiles.findIndex((p) => p.id === id);
		if (idx < 0) return null;
		const prev = this.profiles[idx];
		const updated: RemminaProfile = {
			...prev,
			...patch,
			id: prev.id,
			filename: prev.filename,
		};
		this.profiles[idx] = updated;
		if (this.adapter) await this.adapter.saveProfile(updated);
		return { ...updated };
	}

	async duplicate(id: string): Promise<RemminaProfile | null> {
		const source = this.profiles.find((p) => p.id === id);
		if (!source) return null;
		const copy = createDefaultProfile({
			...source,
			id: undefined,
			filename: undefined,
			name: `${source.name} (copy)`,
			lastUsed: '',
		});
		copy.filename = this.ensureUniqueFilename(copy.filename, copy.id);
		this.profiles.push(copy);
		if (this.adapter) await this.adapter.saveProfile(copy);
		return { ...copy };
	}

	async remove(id: string): Promise<boolean> {
		const idx = this.profiles.findIndex((p) => p.id === id);
		if (idx < 0) return false;
		const [removed] = this.profiles.splice(idx, 1);
		if (this.adapter) await this.adapter.deleteProfile(removed);
		return true;
	}

	async touchLastUsed(id: string, isoTimestamp = new Date().toISOString()): Promise<RemminaProfile | null> {
		return this.update(id, { lastUsed: isoTimestamp });
	}

	filter(query: string): RemminaProfile[] {
		const q = query.trim().toLowerCase();
		if (!q) return this.list();
		return this.profiles
			.filter((p) =>
				[p.name, p.group, p.protocol, p.server, p.username, p.labels]
					.join(' ')
					.toLowerCase()
					.includes(q)
			)
			.map((p) => ({ ...p }));
	}

	async importText(text: string, filename = ''): Promise<RemminaProfile> {
		const lower = filename.toLowerCase();
		let parsed: RemminaProfile;
		if (lower.endsWith('.rdp') || /^full address:s:/im.test(text)) {
			parsed = parseRdpFile(text, filename);
		} else if (lower.endsWith('.vv') || /^\[virt-viewer\]/im.test(text)) {
			parsed = parseVvFile(text, filename);
		} else {
			parsed = parseRemminaIni(text, filename);
		}
		return this.create({ ...parsed, id: undefined });
	}

	exportAllIni(): string {
		return this.profiles
			.map((p) => `# ${p.filename}\n${serializeRemminaIni(p)}`)
			.join('\n');
	}

	private ensureUniqueFilename(baseFilename: string, selfId: string): string {
		const existing = new Set(
			this.profiles.filter((p) => p.id !== selfId).map((p) => p.filename)
		);
		if (!existing.has(baseFilename)) return baseFilename;
		const stem = baseFilename.replace(/\.remmina$/i, '');
		let n = 2;
		while (existing.has(`${stem}-${n}.remmina`)) n++;
		return `${stem}-${n}.remmina`;
	}
}

const createBrowserStorageAdapter = (): RemminaStorageAdapter => {
	const readLocalFallback = (): RemminaProfile[] => {
		try {
			const raw = localStorage.getItem(STORAGE_PROFILES_KEY);
			if (!raw) return [];
			const arr = JSON.parse(raw);
			if (!Array.isArray(arr)) return [];
			return arr.map((item) => createDefaultProfile(item as Partial<RemminaProfile>));
		} catch {
			return [];
		}
	};

	const writeLocalFallback = (profiles: RemminaProfile[]): void => {
		try {
			localStorage.setItem(STORAGE_PROFILES_KEY, JSON.stringify(profiles));
		} catch {
			// Ignore quota errors in restricted storage contexts.
		}
	};

	return {
		async loadAll(): Promise<RemminaProfile[]> {
			try {
				const { getKernel } = await import('./kernel');
				const kernel = await getKernel();
				if (await kernel.fs.exists(REMMINA_PROFILES_DIR)) {
					const entries = await kernel.fs.readdir(REMMINA_PROFILES_DIR);
					const profiles: RemminaProfile[] = [];
					for (const name of entries) {
						if (!name.endsWith('.remmina')) continue;
						try {
							const text = await kernel.fs.readFile(`${REMMINA_PROFILES_DIR}/${name}`);
							profiles.push(parseRemminaIni(text, name));
						} catch {
							// Skip unreadable profile files.
						}
					}
					if (profiles.length > 0) {
						writeLocalFallback(profiles);
						return profiles;
					}
				}
			} catch {
				// Kernel VFS not ready; fall back to localStorage.
			}
			return readLocalFallback();
		},

		async saveProfile(profile: RemminaProfile): Promise<void> {
			const current = readLocalFallback().filter((p) => p.id !== profile.id);
			current.push(profile);
			writeLocalFallback(current);
			try {
				const { getKernel } = await import('./kernel');
				const kernel = await getKernel();
				await kernel.fs.mkdir(REMMINA_PROFILES_DIR, { recursive: true });
				await kernel.fs.writeFile(
					`${REMMINA_PROFILES_DIR}/${profile.filename}`,
					serializeRemminaIni(profile)
				);
			} catch {
				// VFS unavailable; localStorage already updated.
			}
		},

		async deleteProfile(profile: RemminaProfile): Promise<void> {
			const current = readLocalFallback().filter((p) => p.id !== profile.id);
			writeLocalFallback(current);
			try {
				const { getKernel } = await import('./kernel');
				const kernel = await getKernel();
				const fullPath = `${REMMINA_PROFILES_DIR}/${profile.filename}`;
				if (await kernel.fs.exists(fullPath)) {
					await kernel.fs.rm(fullPath);
				}
			} catch {
				// VFS unavailable; localStorage already updated.
			}
		},
	};
};

const loadPreferences = (): RemminaPreferences => {
	try {
		const raw = localStorage.getItem(STORAGE_PREFS_KEY);
		if (!raw) return { ...DEFAULT_PREFERENCES };
		const parsed = JSON.parse(raw) as Partial<RemminaPreferences>;
		return {
			wispRelayUrl: parsed.wispRelayUrl || DEFAULT_WISP_RELAY,
			defaultResolutionWidth: parsed.defaultResolutionWidth || 1280,
			defaultResolutionHeight: parsed.defaultResolutionHeight || 720,
			autoGrabKeyboard: Boolean(parsed.autoGrabKeyboard),
			defaultScale: parsed.defaultScale ?? true,
		};
	} catch {
		return { ...DEFAULT_PREFERENCES };
	}
};

const savePreferences = (prefs: RemminaPreferences): void => {
	try {
		localStorage.setItem(STORAGE_PREFS_KEY, JSON.stringify(prefs));
	} catch {
		// Ignore storage write errors.
	}
};

// ============================================================================
// Wisp v1 Binary TCP Stream Transport & Direct WebSocket Transport
// ============================================================================

export const WISP_PACKET_CONNECT = 0x01;
export const WISP_PACKET_DATA = 0x02;
export const WISP_PACKET_CONTINUE = 0x03;
export const WISP_PACKET_CLOSE = 0x04;
export const WISP_STREAM_TCP = 0x01;

export const WISP_CLOSE_REASONS: Readonly<Record<number, string>> = {
	0x01: 'Unknown error',
	0x02: 'Voluntary closure',
	0x03: 'Unexpected network error',
	0x41: 'Invalid connection info',
	0x42: 'Destination host unreachable',
	0x43: 'Connection timed out',
	0x44: 'Connection refused by remote host',
	0x47: 'TCP data transfer error',
	0x48: 'Destination blocked by Wisp relay (direct IP or restricted port)',
	0x49: 'Connection throttled by Wisp relay',
};

export const encodeWispConnect = (streamId: number, host: string, port: number): Uint8Array => {
	const hostBytes = new TextEncoder().encode(host);
	const buf = new Uint8Array(8 + hostBytes.length);
	const view = new DataView(buf.buffer);
	buf[0] = WISP_PACKET_CONNECT;
	view.setUint32(1, streamId, true);
	buf[5] = WISP_STREAM_TCP;
	view.setUint16(6, port, true);
	buf.set(hostBytes, 8);
	return buf;
};

export const encodeWispData = (streamId: number, payload: Uint8Array): Uint8Array => {
	const buf = new Uint8Array(5 + payload.length);
	const view = new DataView(buf.buffer);
	buf[0] = WISP_PACKET_DATA;
	view.setUint32(1, streamId, true);
	buf.set(payload, 5);
	return buf;
};

export const encodeWispClose = (streamId: number, reason = 0x02): Uint8Array => {
	const buf = new Uint8Array(6);
	const view = new DataView(buf.buffer);
	buf[0] = WISP_PACKET_CLOSE;
	view.setUint32(1, streamId, true);
	buf[5] = reason;
	return buf;
};

export interface DecodedWispPacket {
	type: number;
	streamId: number;
	payload: Uint8Array;
}

export const decodeWispPacket = (raw: Uint8Array): DecodedWispPacket | null => {
	if (raw.byteLength < 5) return null;
	const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
	return {
		type: raw[0],
		streamId: view.getUint32(1, true),
		payload: raw.subarray(5),
	};
};

export interface ByteStream {
	onOpen: (() => void) | null;
	onData: ((chunk: Uint8Array) => void) | null;
	onClose: ((reason: string) => void) | null;
	onError: ((err: string) => void) | null;
	send(data: Uint8Array): void;
	close(): void;
}

export class WispTcpSocket implements ByteStream {
	onOpen: (() => void) | null = null;
	onData: ((chunk: Uint8Array) => void) | null = null;
	onClose: ((reason: string) => void) | null = null;
	onError: ((err: string) => void) | null = null;

	private ws: WebSocket;
	private streamId = 1;
	private closed = false;
	private connected = false;
	private pendingSends: Uint8Array[] = [];

	constructor(relayUrl: string, host: string, port: number) {
		this.ws = new WebSocket(relayUrl);
		this.ws.binaryType = 'arraybuffer';

		this.ws.onopen = () => {
			if (this.closed) return;
			this.ws.send(encodeWispConnect(this.streamId, host, port));
			this.connected = true;
			for (const chunk of this.pendingSends) {
				this.ws.send(encodeWispData(this.streamId, chunk));
			}
			this.pendingSends = [];
			this.onOpen?.();
		};

		this.ws.onmessage = (event) => {
			if (this.closed) return;
			const data =
				event.data instanceof ArrayBuffer
					? new Uint8Array(event.data)
					: event.data instanceof Uint8Array
						? event.data
						: null;
			if (!data) return;
			const packet = decodeWispPacket(data);
			if (!packet) return;
			if (packet.type === WISP_PACKET_DATA && packet.streamId === this.streamId) {
				this.onData?.(packet.payload);
			} else if (packet.type === WISP_PACKET_CLOSE && packet.streamId === this.streamId) {
				const code = packet.payload.length > 0 ? packet.payload[0] : 0x01;
				const reason = WISP_CLOSE_REASONS[code] ?? `Closed (Wisp reason 0x${code.toString(16)})`;
				this.closed = true;
				try {
					this.ws.close();
				} catch {
					// Ignore close error.
				}
				this.onClose?.(reason);
			}
		};

		this.ws.onerror = () => {
			if (this.closed) return;
			this.onError?.(`Unable to reach Wisp relay ${relayUrl}`);
		};

		this.ws.onclose = (ev) => {
			if (this.closed) return;
			this.closed = true;
			this.onClose?.(ev.reason || `Wisp socket closed (code ${ev.code})`);
		};
	}

	send(data: Uint8Array): void {
		if (this.closed) return;
		if (!this.connected) {
			this.pendingSends.push(data);
			return;
		}
		if (this.ws.readyState === WebSocket.OPEN) {
			this.ws.send(encodeWispData(this.streamId, data));
		}
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		try {
			if (this.ws.readyState === WebSocket.OPEN) {
				this.ws.send(encodeWispClose(this.streamId, 0x02));
			}
			this.ws.close();
		} catch {
			// Ignore close error.
		}
	}
}

export class DirectWebSocketStream implements ByteStream {
	onOpen: (() => void) | null = null;
	onData: ((chunk: Uint8Array) => void) | null = null;
	onClose: ((reason: string) => void) | null = null;
	onError: ((err: string) => void) | null = null;

	private ws: WebSocket;
	private closed = false;

	constructor(wsUrl: string) {
		this.ws = new WebSocket(wsUrl, ['binary']);
		this.ws.binaryType = 'arraybuffer';
		this.ws.onopen = () => {
			if (!this.closed) this.onOpen?.();
		};
		this.ws.onmessage = (event) => {
			if (this.closed) return;
			if (event.data instanceof ArrayBuffer) {
				this.onData?.(new Uint8Array(event.data));
			}
		};
		this.ws.onerror = () => {
			if (!this.closed) this.onError?.(`WebSocket connection error (${wsUrl})`);
		};
		this.ws.onclose = (ev) => {
			if (this.closed) return;
			this.closed = true;
			this.onClose?.(ev.reason || `WebSocket closed (code ${ev.code})`);
		};
	}

	send(data: Uint8Array): void {
		if (!this.closed && this.ws.readyState === WebSocket.OPEN) {
			this.ws.send(data);
		}
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		try {
			this.ws.close();
		} catch {
			// Ignore close error.
		}
	}
}

// ============================================================================
// Pure TypeScript DES ECB for RFB VNC Authentication (Security Type 2)
// ============================================================================

const DES_IP = [
	58, 50, 42, 34, 26, 18, 10, 2, 60, 52, 44, 36, 28, 20, 12, 4,
	62, 54, 46, 38, 30, 22, 14, 6, 64, 56, 48, 40, 32, 24, 16, 8,
	57, 49, 41, 33, 25, 17, 9, 1, 59, 51, 43, 35, 27, 19, 11, 3,
	61, 53, 45, 37, 29, 21, 13, 5, 63, 55, 47, 39, 31, 23, 15, 7,
];

const DES_FP = [
	40, 8, 48, 16, 56, 24, 64, 32, 39, 7, 47, 15, 55, 23, 63, 31,
	38, 6, 46, 14, 54, 22, 62, 30, 37, 5, 45, 13, 53, 21, 61, 29,
	36, 4, 44, 12, 52, 20, 60, 28, 35, 3, 43, 11, 51, 19, 59, 27,
	34, 2, 42, 10, 50, 18, 58, 26, 33, 1, 41, 9, 49, 17, 57, 25,
];

const DES_E = [
	32, 1, 2, 3, 4, 5, 4, 5, 6, 7, 8, 9,
	8, 9, 10, 11, 12, 13, 12, 13, 14, 15, 16, 17,
	16, 17, 18, 19, 20, 21, 20, 21, 22, 23, 24, 25,
	24, 25, 26, 27, 28, 29, 28, 29, 30, 31, 32, 1,
];

const DES_P = [
	16, 7, 20, 21, 29, 12, 28, 17, 1, 15, 23, 26, 5, 18, 31, 10,
	2, 8, 24, 14, 32, 27, 3, 9, 19, 13, 30, 6, 22, 11, 4, 25,
];

const DES_PC1 = [
	57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18,
	10, 2, 59, 51, 43, 35, 27, 19, 11, 3, 60, 52, 44, 36,
	63, 55, 47, 39, 31, 23, 15, 7, 62, 54, 46, 38, 30, 22,
	14, 6, 61, 53, 45, 37, 29, 21, 13, 5, 28, 20, 12, 4,
];

const DES_PC2 = [
	14, 17, 11, 24, 1, 5, 3, 28, 15, 6, 21, 10,
	23, 19, 12, 4, 26, 8, 16, 7, 27, 20, 13, 2,
	41, 52, 31, 37, 47, 55, 30, 40, 51, 45, 33, 48,
	44, 49, 39, 56, 34, 53, 46, 42, 50, 36, 29, 32,
];

const DES_SHIFTS = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];

const DES_SBOX: readonly (readonly number[])[] = [
	[
		14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7,
		0, 15, 7, 4, 14, 2, 13, 1, 10, 6, 12, 11, 9, 5, 3, 8,
		4, 1, 14, 8, 13, 6, 2, 11, 15, 12, 9, 7, 3, 10, 5, 0,
		15, 12, 8, 2, 4, 9, 1, 7, 5, 11, 3, 14, 10, 0, 6, 13,
	],
	[
		15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10,
		3, 13, 4, 7, 15, 2, 8, 14, 12, 0, 1, 10, 6, 9, 11, 5,
		0, 14, 7, 11, 10, 4, 13, 1, 5, 8, 12, 6, 9, 3, 2, 15,
		13, 8, 10, 1, 3, 15, 4, 2, 11, 6, 7, 12, 0, 5, 14, 9,
	],
	[
		10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8,
		13, 7, 0, 9, 3, 4, 6, 10, 2, 8, 5, 14, 12, 11, 15, 1,
		13, 6, 4, 9, 8, 15, 3, 0, 11, 1, 2, 12, 5, 10, 14, 7,
		1, 10, 13, 0, 6, 9, 8, 7, 4, 15, 14, 3, 11, 5, 2, 12,
	],
	[
		7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15,
		13, 8, 11, 5, 6, 15, 0, 3, 4, 7, 2, 12, 1, 10, 14, 9,
		10, 6, 9, 0, 12, 11, 7, 13, 15, 1, 3, 14, 5, 2, 8, 4,
		3, 15, 0, 6, 10, 1, 13, 8, 9, 4, 5, 11, 12, 7, 2, 14,
	],
	[
		2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9,
		14, 11, 2, 12, 4, 7, 13, 1, 5, 0, 15, 10, 3, 9, 8, 6,
		4, 2, 1, 11, 10, 13, 7, 8, 15, 9, 12, 5, 6, 3, 0, 14,
		11, 8, 12, 7, 1, 14, 2, 13, 6, 15, 0, 9, 10, 4, 5, 3,
	],
	[
		12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11,
		10, 15, 4, 2, 7, 12, 9, 5, 6, 1, 13, 14, 0, 11, 3, 8,
		9, 14, 15, 5, 2, 8, 12, 3, 7, 0, 4, 10, 1, 13, 11, 6,
		4, 3, 2, 12, 9, 5, 15, 10, 11, 14, 1, 7, 6, 0, 8, 13,
	],
	[
		4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1,
		13, 0, 11, 7, 4, 9, 1, 10, 14, 3, 5, 12, 2, 15, 8, 6,
		1, 4, 11, 13, 12, 3, 7, 14, 10, 15, 6, 8, 0, 5, 9, 2,
		6, 11, 13, 8, 1, 4, 10, 7, 9, 5, 0, 15, 14, 2, 3, 12,
	],
	[
		13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7,
		1, 15, 13, 8, 10, 3, 7, 4, 12, 5, 6, 11, 0, 14, 9, 2,
		7, 11, 4, 1, 9, 12, 14, 2, 0, 6, 10, 13, 15, 3, 5, 8,
		2, 1, 14, 7, 4, 10, 8, 13, 15, 12, 9, 0, 3, 5, 6, 11,
	],
];

const permuteBits = (bits: Uint8Array, table: readonly number[]): Uint8Array => {
	const out = new Uint8Array(table.length);
	for (let i = 0; i < table.length; i++) {
		out[i] = bits[table[i] - 1];
	}
	return out;
};

const bytesToBits = (bytes: Uint8Array): Uint8Array => {
	const bits = new Uint8Array(bytes.length * 8);
	for (let i = 0; i < bytes.length; i++) {
		const b = bytes[i];
		for (let j = 0; j < 8; j++) {
			bits[i * 8 + j] = (b >>> (7 - j)) & 1;
		}
	}
	return bits;
};

const bitsToBytes = (bits: Uint8Array): Uint8Array => {
	const bytes = new Uint8Array(bits.length / 8);
	for (let i = 0; i < bytes.length; i++) {
		let b = 0;
		for (let j = 0; j < 8; j++) {
			b = (b << 1) | bits[i * 8 + j];
		}
		bytes[i] = b;
	}
	return bytes;
};

const reverseByteBits = (b: number): number => {
	let r = 0;
	for (let i = 0; i < 8; i++) {
		r = (r << 1) | ((b >>> i) & 1);
	}
	return r;
};

const desGenerateSubkeys = (keyBytes: Uint8Array): Uint8Array[] => {
	const keyBits = permuteBits(bytesToBits(keyBytes), DES_PC1);
	let c = keyBits.slice(0, 28);
	let d = keyBits.slice(28, 56);
	const subkeys: Uint8Array[] = [];
	for (let round = 0; round < 16; round++) {
		const shift = DES_SHIFTS[round];
		const cNext = new Uint8Array(28);
		const dNext = new Uint8Array(28);
		for (let i = 0; i < 28; i++) {
			cNext[i] = c[(i + shift) % 28];
			dNext[i] = d[(i + shift) % 28];
		}
		c = cNext;
		d = dNext;
		const cd = new Uint8Array(56);
		cd.set(c, 0);
		cd.set(d, 28);
		subkeys.push(permuteBits(cd, DES_PC2));
	}
	return subkeys;
};

const desEncryptBlock = (block8: Uint8Array, subkeys: Uint8Array[]): Uint8Array => {
	const ip = permuteBits(bytesToBits(block8), DES_IP);
	let left = ip.slice(0, 32);
	let right = ip.slice(32, 64);

	for (let round = 0; round < 16; round++) {
		const expanded = permuteBits(right, DES_E);
		const k = subkeys[round];
		const sOut = new Uint8Array(32);
		for (let box = 0; box < 8; box++) {
			const off = box * 6;
			const b0 = expanded[off] ^ k[off];
			const b1 = expanded[off + 1] ^ k[off + 1];
			const b2 = expanded[off + 2] ^ k[off + 2];
			const b3 = expanded[off + 3] ^ k[off + 3];
			const b4 = expanded[off + 4] ^ k[off + 4];
			const b5 = expanded[off + 5] ^ k[off + 5];
			const row = (b0 << 1) | b5;
			const col = (b1 << 3) | (b2 << 2) | (b3 << 1) | b4;
			const val = DES_SBOX[box][row * 16 + col];
			sOut[box * 4] = (val >>> 3) & 1;
			sOut[box * 4 + 1] = (val >>> 2) & 1;
			sOut[box * 4 + 2] = (val >>> 1) & 1;
			sOut[box * 4 + 3] = val & 1;
		}
		const pOut = permuteBits(sOut, DES_P);
		const nextRight = new Uint8Array(32);
		for (let i = 0; i < 32; i++) {
			nextRight[i] = left[i] ^ pOut[i];
		}
		left = right;
		right = nextRight;
	}

	const combined = new Uint8Array(64);
	combined.set(right, 0);
	combined.set(left, 32);
	return bitsToBytes(permuteBits(combined, DES_FP));
};

// Standard RFB VNC Authentication: bit-reversed 8-byte key, DES-ECB over two 8-byte halves.
export const vncDesEncryptChallenge = (challenge: Uint8Array, password: string): Uint8Array => {
	const rawKey = new Uint8Array(8);
	const pwBytes = new TextEncoder().encode(password);
	for (let i = 0; i < 8; i++) {
		rawKey[i] = i < pwBytes.length ? reverseByteBits(pwBytes[i]) : 0;
	}
	const subkeys = desGenerateSubkeys(rawKey);
	const out = new Uint8Array(16);
	out.set(desEncryptBlock(challenge.subarray(0, 8), subkeys), 0);
	out.set(desEncryptBlock(challenge.subarray(8, 16), subkeys), 8);
	return out;
};

// ============================================================================
// RFB 3.8 (VNC) Protocol Encoder & Incremental Stream Parser
// ============================================================================

export const RFB_ENCODING_RAW = 0;
export const RFB_ENCODING_COPYRECT = 1;
export const RFB_ENCODING_DESKTOP_SIZE = -223;

export interface RfbPixelFormat {
	bitsPerPixel: number;
	depth: number;
	bigEndian: boolean;
	trueColor: boolean;
	redMax: number;
	greenMax: number;
	blueMax: number;
	redShift: number;
	greenShift: number;
	blueShift: number;
}

export const RFB_RGBA32_PIXEL_FORMAT: RfbPixelFormat = {
	bitsPerPixel: 32,
	depth: 24,
	bigEndian: false,
	trueColor: true,
	redMax: 255,
	greenMax: 255,
	blueMax: 255,
	redShift: 0,
	greenShift: 8,
	blueShift: 16,
};

export interface RfbServerInit {
	width: number;
	height: number;
	pixelFormat: RfbPixelFormat;
	name: string;
}

export type RfbRect =
	| { encoding: 'raw'; x: number; y: number; width: number; height: number; data: Uint8Array }
	| { encoding: 'copyrect'; x: number; y: number; width: number; height: number; srcX: number; srcY: number }
	| { encoding: 'desktopsize'; width: number; height: number };

export type RfbEvent =
	| { type: 'version'; major: number; minor: number; raw: string }
	| { type: 'security-types'; types: number[] }
	| { type: 'vnc-challenge'; challenge: Uint8Array }
	| { type: 'security-result'; ok: boolean; reason?: string }
	| { type: 'server-init'; init: RfbServerInit }
	| { type: 'framebuffer-update'; rects: RfbRect[] }
	| { type: 'bell' }
	| { type: 'server-cut-text'; text: string }
	| { type: 'error'; message: string };

export const encodeSetPixelFormat = (pf: RfbPixelFormat): Uint8Array => {
	const buf = new Uint8Array(20);
	const view = new DataView(buf.buffer);
	buf[0] = 0; // SetPixelFormat
	buf[4] = pf.bitsPerPixel;
	buf[5] = pf.depth;
	buf[6] = pf.bigEndian ? 1 : 0;
	buf[7] = pf.trueColor ? 1 : 0;
	view.setUint16(8, pf.redMax, false);
	view.setUint16(10, pf.greenMax, false);
	view.setUint16(12, pf.blueMax, false);
	buf[14] = pf.redShift;
	buf[15] = pf.greenShift;
	buf[16] = pf.blueShift;
	return buf;
};

export const encodeSetEncodings = (encodings: readonly number[]): Uint8Array => {
	const buf = new Uint8Array(4 + encodings.length * 4);
	const view = new DataView(buf.buffer);
	buf[0] = 2; // SetEncodings
	view.setUint16(2, encodings.length, false);
	for (let i = 0; i < encodings.length; i++) {
		view.setInt32(4 + i * 4, encodings[i], false);
	}
	return buf;
};

export const encodeFramebufferUpdateRequest = (
	incremental: boolean,
	x: number,
	y: number,
	width: number,
	height: number
): Uint8Array => {
	const buf = new Uint8Array(10);
	const view = new DataView(buf.buffer);
	buf[0] = 3; // FramebufferUpdateRequest
	buf[1] = incremental ? 1 : 0;
	view.setUint16(2, x, false);
	view.setUint16(4, y, false);
	view.setUint16(6, width, false);
	view.setUint16(8, height, false);
	return buf;
};

export const encodeKeyEvent = (down: boolean, keysym: number): Uint8Array => {
	const buf = new Uint8Array(8);
	const view = new DataView(buf.buffer);
	buf[0] = 4; // KeyEvent
	buf[1] = down ? 1 : 0;
	view.setUint32(4, keysym >>> 0, false);
	return buf;
};

export const encodePointerEvent = (buttonMask: number, x: number, y: number): Uint8Array => {
	const buf = new Uint8Array(6);
	const view = new DataView(buf.buffer);
	buf[0] = 5; // PointerEvent
	buf[1] = buttonMask & 0xff;
	view.setUint16(2, Math.max(0, Math.min(65535, Math.round(x))), false);
	view.setUint16(4, Math.max(0, Math.min(65535, Math.round(y))), false);
	return buf;
};

export const encodeClientCutText = (text: string): Uint8Array => {
	const bytes = new TextEncoder().encode(text);
	const buf = new Uint8Array(8 + bytes.length);
	const view = new DataView(buf.buffer);
	buf[0] = 6; // ClientCutText
	view.setUint32(4, bytes.length, false);
	buf.set(bytes, 8);
	return buf;
};

export const decodeRawRectToRgba = (
	raw: Uint8Array,
	width: number,
	height: number,
	pf: RfbPixelFormat
): Uint8ClampedArray => {
	const pixelCount = width * height;
	const out = new Uint8ClampedArray(pixelCount * 4);
	const bppBytes = Math.max(1, pf.bitsPerPixel >> 3);

	// Fast path for 32bpp little-endian RGBX (requested via RFB_RGBA32_PIXEL_FORMAT)
	if (
		bppBytes === 4 &&
		!pf.bigEndian &&
		pf.redMax === 255 &&
		pf.greenMax === 255 &&
		pf.blueMax === 255 &&
		pf.redShift === 0 &&
		pf.greenShift === 8 &&
		pf.blueShift === 16
	) {
		for (let i = 0; i < pixelCount; i++) {
			const p = i * 4;
			out[p] = raw[p];
			out[p + 1] = raw[p + 1];
			out[p + 2] = raw[p + 2];
			out[p + 3] = 255;
		}
		return out;
	}

	const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
	const rScale = pf.redMax > 0 ? 255 / pf.redMax : 0;
	const gScale = pf.greenMax > 0 ? 255 / pf.greenMax : 0;
	const bScale = pf.blueMax > 0 ? 255 / pf.blueMax : 0;

	for (let i = 0; i < pixelCount; i++) {
		const off = i * bppBytes;
		let px = 0;
		if (bppBytes === 4) {
			px = view.getUint32(off, !pf.bigEndian);
		} else if (bppBytes === 2) {
			px = view.getUint16(off, !pf.bigEndian);
		} else {
			px = raw[off];
		}
		const dst = i * 4;
		out[dst] = Math.round(((px >>> pf.redShift) & pf.redMax) * rScale);
		out[dst + 1] = Math.round(((px >>> pf.greenShift) & pf.greenMax) * gScale);
		out[dst + 2] = Math.round(((px >>> pf.blueShift) & pf.blueMax) * bScale);
		out[dst + 3] = 255;
	}
	return out;
};

type RfbParserPhase =
	| 'version'
	| 'security-types'
	| 'vnc-challenge'
	| 'security-result'
	| 'server-init'
	| 'messages';

export class RfbStreamParser {
	private buf: Uint8Array = new Uint8Array(0);
	private phase: RfbParserPhase = 'version';
	private protocolMinor = 8;
	private pixelFormat: RfbPixelFormat = { ...RFB_RGBA32_PIXEL_FORMAT };

	setPixelFormat(pf: RfbPixelFormat): void {
		this.pixelFormat = { ...pf };
	}

	expectVncChallenge(): void {
		this.phase = 'vnc-challenge';
	}

	expectSecurityResult(): void {
		this.phase = 'security-result';
	}

	expectServerInit(): void {
		this.phase = 'server-init';
	}

	feed(chunk: Uint8Array): RfbEvent[] {
		if (chunk.byteLength > 0) {
			const merged = new Uint8Array(this.buf.byteLength + chunk.byteLength);
			merged.set(this.buf, 0);
			merged.set(chunk, this.buf.byteLength);
			this.buf = merged;
		}
		const events: RfbEvent[] = [];

		while (true) {
			const before = this.buf.byteLength;
			const prevPhase = this.phase;
			const evt = this.step();
			if (evt) {
				events.push(evt);
				if (evt.type === 'error') break;
				continue;
			}
			if (this.buf.byteLength === before && this.phase === prevPhase) break;
		}
		return events;
	}

	private consume(n: number): Uint8Array {
		const slice = this.buf.slice(0, n);
		this.buf = this.buf.slice(n);
		return slice;
	}

	private step(): RfbEvent | null {
		const view = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength);

		if (this.phase === 'version') {
			if (this.buf.byteLength < 12) return null;
			const raw = new TextDecoder().decode(this.consume(12));
			const match = /^RFB (\d{3})\.(\d{3})\n$/.exec(raw);
			if (!match) {
				return { type: 'error', message: `Invalid RFB server banner: ${JSON.stringify(raw)}` };
			}
			const major = Number.parseInt(match[1], 10);
			const minor = Number.parseInt(match[2], 10);
			this.protocolMinor = minor;
			this.phase = 'security-types';
			return { type: 'version', major, minor, raw };
		}

		if (this.phase === 'security-types') {
			if (this.protocolMinor < 7) {
				if (this.buf.byteLength < 4) return null;
				const secType = view.getUint32(0, false);
				if (secType === 0) {
					if (this.buf.byteLength < 8) return null;
					const reasonLen = view.getUint32(4, false);
					if (this.buf.byteLength < 8 + reasonLen) return null;
					const reason = new TextDecoder().decode(this.buf.subarray(8, 8 + reasonLen));
					this.consume(8 + reasonLen);
					return { type: 'error', message: reason || 'RFB connection rejected by server' };
				}
				this.consume(4);
				this.phase = secType === 2 ? 'vnc-challenge' : 'server-init';
				return { type: 'security-types', types: [secType] };
			}

			if (this.buf.byteLength < 1) return null;
			const count = this.buf[0];
			if (count === 0) {
				if (this.buf.byteLength < 5) return null;
				const reasonLen = view.getUint32(1, false);
				if (this.buf.byteLength < 5 + reasonLen) return null;
				const reason = new TextDecoder().decode(this.buf.subarray(5, 5 + reasonLen));
				this.consume(5 + reasonLen);
				return { type: 'error', message: reason || 'No RFB security types supported' };
			}
			if (this.buf.byteLength < 1 + count) return null;
			const bytes = this.consume(1 + count);
			const types = Array.from(bytes.subarray(1));
			this.phase = 'security-result';
			return { type: 'security-types', types };
		}

		if (this.phase === 'vnc-challenge') {
			if (this.buf.byteLength < 16) return null;
			const challenge = this.consume(16);
			this.phase = 'security-result';
			return { type: 'vnc-challenge', challenge };
		}

		if (this.phase === 'security-result') {
			if (this.buf.byteLength < 4) return null;
			const status = view.getUint32(0, false);
			if (status === 0) {
				this.consume(4);
				this.phase = 'server-init';
				return { type: 'security-result', ok: true };
			}
			if (this.protocolMinor >= 8) {
				if (this.buf.byteLength < 8) return null;
				const reasonLen = view.getUint32(4, false);
				if (this.buf.byteLength < 8 + reasonLen) return null;
				const reason = new TextDecoder().decode(this.buf.subarray(8, 8 + reasonLen));
				this.consume(8 + reasonLen);
				return { type: 'security-result', ok: false, reason };
			}
			this.consume(4);
			return { type: 'security-result', ok: false, reason: 'Authentication failed' };
		}

		if (this.phase === 'server-init') {
			if (this.buf.byteLength < 24) return null;
			const nameLen = view.getUint32(20, false);
			if (this.buf.byteLength < 24 + nameLen) return null;
			const width = view.getUint16(0, false);
			const height = view.getUint16(2, false);
			const pixelFormat: RfbPixelFormat = {
				bitsPerPixel: this.buf[4],
				depth: this.buf[5],
				bigEndian: this.buf[6] !== 0,
				trueColor: this.buf[7] !== 0,
				redMax: view.getUint16(8, false),
				greenMax: view.getUint16(10, false),
				blueMax: view.getUint16(12, false),
				redShift: this.buf[14],
				greenShift: this.buf[15],
				blueShift: this.buf[16],
			};
			const name = new TextDecoder().decode(this.buf.subarray(24, 24 + nameLen));
			this.consume(24 + nameLen);
			this.pixelFormat = pixelFormat;
			this.phase = 'messages';
			return {
				type: 'server-init',
				init: { width, height, pixelFormat, name },
			};
		}

		// Server-to-client messages phase
		if (this.buf.byteLength < 1) return null;
		const msgType = this.buf[0];

		if (msgType === 0) {
			// FramebufferUpdate
			if (this.buf.byteLength < 4) return null;
			const numRects = view.getUint16(2, false);
			let offset = 4;
			const rects: RfbRect[] = [];
			const bppBytes = Math.max(1, this.pixelFormat.bitsPerPixel >> 3);

			for (let i = 0; i < numRects; i++) {
				if (this.buf.byteLength < offset + 12) return null;
				const x = view.getUint16(offset, false);
				const y = view.getUint16(offset + 2, false);
				const width = view.getUint16(offset + 4, false);
				const height = view.getUint16(offset + 6, false);
				const encoding = view.getInt32(offset + 8, false);
				offset += 12;

				if (encoding === RFB_ENCODING_RAW) {
					const dataLen = width * height * bppBytes;
					if (this.buf.byteLength < offset + dataLen) return null;
					const data = this.buf.slice(offset, offset + dataLen);
					offset += dataLen;
					rects.push({ encoding: 'raw', x, y, width, height, data });
				} else if (encoding === RFB_ENCODING_COPYRECT) {
					if (this.buf.byteLength < offset + 4) return null;
					const srcX = view.getUint16(offset, false);
					const srcY = view.getUint16(offset + 2, false);
					offset += 4;
					rects.push({ encoding: 'copyrect', x, y, width, height, srcX, srcY });
				} else if (encoding === RFB_ENCODING_DESKTOP_SIZE) {
					rects.push({ encoding: 'desktopsize', width, height });
				} else {
					return { type: 'error', message: `Unsupported RFB encoding ${encoding}` };
				}
			}
			this.consume(offset);
			return { type: 'framebuffer-update', rects };
		}

		if (msgType === 1) {
			// SetColourMapEntries
			if (this.buf.byteLength < 6) return null;
			const count = view.getUint16(4, false);
			const total = 6 + count * 6;
			if (this.buf.byteLength < total) return null;
			this.consume(total);
			return null;
		}

		if (msgType === 2) {
			// Bell
			this.consume(1);
			return { type: 'bell' };
		}

		if (msgType === 3) {
			// ServerCutText
			if (this.buf.byteLength < 8) return null;
			const len = view.getUint32(4, false);
			if (this.buf.byteLength < 8 + len) return null;
			const text = new TextDecoder().decode(this.buf.subarray(8, 8 + len));
			this.consume(8 + len);
			return { type: 'server-cut-text', text };
		}

		return { type: 'error', message: `Unknown RFB server message type ${msgType}` };
	}
}

// ============================================================================
// X11 Keysym Mapping & Special Key Combinations
// ============================================================================

const SPECIAL_KEYSYMS: Readonly<Record<string, number>> = {
	Backspace: 0xff08,
	Tab: 0xff09,
	Enter: 0xff0d,
	Escape: 0xff1b,
	Insert: 0xff63,
	Delete: 0xffff,
	Home: 0xff50,
	End: 0xff57,
	PageUp: 0xff55,
	PageDown: 0xff56,
	ArrowLeft: 0xff51,
	ArrowUp: 0xff52,
	ArrowRight: 0xff53,
	ArrowDown: 0xff54,
	F1: 0xffbe,
	F2: 0xffbf,
	F3: 0xffc0,
	F4: 0xffc1,
	F5: 0xffc2,
	F6: 0xffc3,
	F7: 0xffc4,
	F8: 0xffc5,
	F9: 0xffc6,
	F10: 0xffc7,
	F11: 0xffc8,
	F12: 0xffc9,
	ShiftLeft: 0xffe1,
	ShiftRight: 0xffe2,
	ControlLeft: 0xffe3,
	ControlRight: 0xffe4,
	AltLeft: 0xffe9,
	AltRight: 0xffea,
	MetaLeft: 0xffeb,
	MetaRight: 0xffec,
	PrintScreen: 0xff61,
	Pause: 0xff13,
	CapsLock: 0xffe5,
};

export const domKeyToX11Keysym = (key: string, code = ''): number | null => {
	if (code && SPECIAL_KEYSYMS[code] !== undefined) return SPECIAL_KEYSYMS[code];
	if (SPECIAL_KEYSYMS[key] !== undefined) return SPECIAL_KEYSYMS[key];
	if (key === 'Shift') return 0xffe1;
	if (key === 'Control') return 0xffe3;
	if (key === 'Alt') return 0xffe9;
	if (key === 'Meta') return 0xffeb;
	if (key.length === 1) {
		const cp = key.codePointAt(0)!;
		if (cp >= 0x20 && cp <= 0xff) return cp;
		return 0x01000000 | cp;
	}
	return null;
};

export const KEY_COMBINATIONS: ReadonlyArray<{ label: string; keysyms: readonly number[] }> = [
	{ label: 'Ctrl+Alt+Del', keysyms: [0xffe3, 0xffe9, 0xffff] },
	{ label: 'Ctrl+Alt+Backspace', keysyms: [0xffe3, 0xffe9, 0xff08] },
	{ label: 'Alt+Tab', keysyms: [0xffe9, 0xff09] },
	{ label: 'Super', keysyms: [0xffeb] },
	{ label: 'PrintScreen', keysyms: [0xff61] },
];

// ============================================================================
// RDP (TPKT/X.224) & SPICE (REDQ) Handshake Builders & Parsers
// ============================================================================

export const buildRdpX224ConnectRequest = (requestedProtocols = 0x00000003): Uint8Array => {
	// TPKT (4) + X.224 CR (7) + RDP_NEG_REQ (8) = 19 bytes
	const buf = new Uint8Array(19);
	const view = new DataView(buf.buffer);
	buf[0] = 0x03; // TPKT version 3
	buf[1] = 0x00;
	view.setUint16(2, 19, false); // TPKT length
	buf[4] = 14; // X.224 length indicator
	buf[5] = 0xe0; // CR TPDU
	buf[11] = 0x01; // TYPE_RDP_NEG_REQ
	buf[12] = 0x00; // flags
	view.setUint16(13, 8, true); // length
	view.setUint32(15, requestedProtocols, true); // PROTOCOL_SSL | PROTOCOL_HYBRID
	return buf;
};

export const parseRdpX224Response = (
	bytes: Uint8Array
): { ok: boolean; protocol?: string; error?: string } => {
	if (bytes.byteLength < 11 || bytes[0] !== 0x03 || bytes[5] !== 0xd0) {
		return { ok: false, error: 'Server did not reply with a valid X.224 Connection Confirm (0xD0).' };
	}
	if (bytes.byteLength >= 19) {
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const negType = bytes[11];
		const value = view.getUint32(15, true);
		if (negType === 0x02) {
			const protoName =
				value === 0
					? 'Standard RDP Security'
					: value === 1
						? 'TLS 1.0/1.2 (PROTOCOL_SSL)'
						: value === 2
							? 'CredSSP / NLA (PROTOCOL_HYBRID)'
							: `Protocol 0x${value.toString(16)}`;
			return { ok: true, protocol: protoName };
		}
		if (negType === 0x03) {
			const failureNames: Record<number, string> = {
				1: 'SSL_REQUIRED_BY_SERVER',
				2: 'SSL_NOT_ALLOWED_BY_SERVER',
				3: 'SSL_CERT_NOT_ON_SERVER',
				4: 'INCONSISTENT_FLAGS',
				5: 'HYBRID_REQUIRED_BY_SERVER (CredSSP/NLA)',
				6: 'SSL_WITH_USER_AUTH_REQUIRED_BY_SERVER',
			};
			return {
				ok: false,
				error: `RDP Negotiation Failure: ${failureNames[value] ?? `code ${value}`}`,
			};
		}
	}
	return { ok: true, protocol: 'Standard RDP Security' };
};

export const buildSpiceRedLinkMess = (): Uint8Array => {
	// RedLinkHeader (16) + RedLinkMess (20) = 36 bytes
	const buf = new Uint8Array(36);
	const view = new DataView(buf.buffer);
	// Magic "REDQ"
	buf[0] = 0x52;
	buf[1] = 0x45;
	buf[2] = 0x44;
	buf[3] = 0x51;
	view.setUint32(4, 2, true); // major version 2
	view.setUint32(8, 2, true); // minor version 2
	view.setUint32(12, 20, true); // body size
	view.setUint32(16, 0, true); // connection_id (0 = new session)
	buf[20] = 1; // channel_type: SPICE_CHANNEL_MAIN
	buf[21] = 0; // channel_id
	view.setUint32(22, 0, true); // num_common_caps
	view.setUint32(26, 0, true); // num_channel_caps
	view.setUint32(30, 18, true); // caps_offset
	return buf;
};

export const parseSpiceLinkReply = (bytes: Uint8Array): { ok: boolean; detail: string } => {
	if (bytes.byteLength < 16) {
		return { ok: false, detail: 'Incomplete SPICE header received.' };
	}
	const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
	if (magic !== 'REDQ') {
		return { ok: false, detail: `Unexpected SPICE magic ${JSON.stringify(magic)} (expected REDQ).` };
	}
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const major = view.getUint32(4, true);
	const minor = view.getUint32(8, true);
	const errCode = bytes.byteLength >= 20 ? view.getUint32(16, true) : 0;
	if (errCode !== 0) {
		return { ok: false, detail: `SPICE v${major}.${minor} link error code ${errCode}.` };
	}
	return {
		ok: true,
		detail: `SPICE v${major}.${minor} REDQ handshake accepted (SASL/RSA ticket channel requires native spice-gtk).`,
	};
};

// ============================================================================
// DOM & SVG Helpers
// ============================================================================

const el = <K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className = '',
	text = ''
): HTMLElementTagNameMap[K] => {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text) node.textContent = text;
	return node;
};

const svgIcon = (paths: string, size = 14): SVGSVGElement => {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('width', String(size));
	svg.setAttribute('height', String(size));
	svg.setAttribute('viewBox', '0 0 16 16');
	svg.setAttribute('fill', 'currentColor');
	svg.setAttribute('aria-hidden', 'true');
	svg.innerHTML = paths;
	return svg;
};

const ICONS = {
	plus: '<path d="M7.2 2.5h1.6v4.7h4.7v1.6H8.8v4.7H7.2V8.8H2.5V7.2h4.7V2.5z"/>',
	search: '<path d="M6.8 2a4.8 4.8 0 1 0 2.95 8.58l3.33 3.33 1.13-1.13-3.33-3.33A4.8 4.8 0 0 0 6.8 2zm0 1.6a3.2 3.2 0 1 1 0 6.4 3.2 3.2 0 0 1 0-6.4z"/>',
	list: '<rect x="2" y="3" width="12" height="1.8" rx="0.4"/><rect x="2" y="7.1" width="12" height="1.8" rx="0.4"/><rect x="2" y="11.2" width="12" height="1.8" rx="0.4"/>',
	tree: '<rect x="2" y="2.5" width="5" height="2" rx="0.4"/><rect x="5" y="6.8" width="9" height="1.8" rx="0.4"/><rect x="5" y="11" width="9" height="1.8" rx="0.4"/><rect x="3" y="4.5" width="1.2" height="7.4"/>',
	menu: '<rect x="2" y="3" width="12" height="1.6" rx="0.5"/><rect x="2" y="7.2" width="12" height="1.6" rx="0.5"/><rect x="2" y="11.4" width="12" height="1.6" rx="0.5"/>',
	play: '<path d="M4.5 3L13 8l-8.5 5V3z"/>',
	pin: '<path d="M9.8 2.2l4 4-1.2 1.2-1-.3-2.4 2.4.4 2.3-1.1 1.1-2.6-2.6-3.1 3.1-1-1 3.1-3.1-2.6-2.6 1.1-1.1 2.3.4 2.4-2.4-.3-1 1.2-1.2z"/>',
	fullscreen: '<path d="M2 2h4.5v1.6H3.6v2.9H2V2zm7.5 0H14v4.5h-1.6V3.6H9.5V2zM2 9.5h1.6v2.9h2.9V14H2V9.5zm10.4 0H14V14H9.5v-1.6h2.9V9.5z"/>',
	dynres: '<path d="M2 3h12v8H2V3zm1.5 1.5v5h9v-5h-9zM5.5 12.5h5V14h-5v-1.5z"/>',
	scale: '<path d="M2 2h12v12H2V2zm1.5 1.5v9h9v-9h-9zm1.5 1.5h3v1.5H6.5V8H5V5zm6 6H8V9.5h1.5V8H11v3z"/>',
	keyboard: '<path d="M1.5 4h13a.5.5 0 0 1 .5.5v7a.5.5 0 0 1-.5.5h-13a.5.5 0 0 1-.5-.5v-7a.5.5 0 0 1 .5-.5zm1.5 2v1.4h1.4V6H3zm2.4 0v1.4h1.4V6H5.4zm2.4 0v1.4h1.4V6H7.8zm2.4 0v1.4h1.4V6h-1.4zm2.4 0v1.4H14V6h-1.4zM4.5 9.2v1.4h7V9.2h-7z"/>',
	keys: '<path d="M2 3.5h5v4H2v-4zm7 0h5v4H9v-4zM5.5 8.8h5v4h-5v-4z"/>',
	camera: '<path d="M5.5 3L4.4 4.5H2.5A1.5 1.5 0 0 0 1 6v6a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 15 12V6a1.5 1.5 0 0 0-1.5-1.5h-1.9L10.5 3h-5zM8 6.2a2.8 2.8 0 1 1 0 5.6 2.8 2.8 0 0 1 0-5.6z"/>',
	eye: '<path d="M8 3.5C4.2 3.5 1.5 8 1.5 8s2.7 4.5 6.5 4.5S14.5 8 14.5 8 11.8 3.5 8 3.5zm0 7.2a2.7 2.7 0 1 1 0-5.4 2.7 2.7 0 0 1 0 5.4z"/>',
	disconnect: '<path d="M7.2 2h1.6v6H7.2V2zm3.2 1.6a5.2 5.2 0 1 1-4.8 0l.7 1.4a3.6 3.6 0 1 0 3.4 0l.7-1.4z"/>',
} as const;

const formatLastUsed = (iso: string): string => {
	if (!iso) return 'Never';
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return iso;
	const yyyy = d.getFullYear();
	const mm = String(d.getMonth() + 1).padStart(2, '0');
	const dd = String(d.getDate()).padStart(2, '0');
	const hh = String(d.getHours()).padStart(2, '0');
	const min = String(d.getMinutes()).padStart(2, '0');
	return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
};

const formatScreenshotTimestamp = (): string => {
	const d = new Date();
	const pad = (n: number): string => String(n).padStart(2, '0');
	return (
		`${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_` +
		`${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
	);
};

// ============================================================================
// Live Tabbed Remote Session Window
// ============================================================================

interface SessionTabState {
	id: string;
	profile: RemminaProfile;
	target: QuickConnectTarget;
	status: 'connecting' | 'connected' | 'error' | 'disconnected';
	statusText: string;
	logs: string[];
	scaled: boolean;
	dynamicResolution: boolean;
	grabKeyboard: boolean;
	viewOnly: boolean;
	stream: ByteStream | null;
	parser: RfbStreamParser | null;
	canvas: HTMLCanvasElement | null;
	ctx: CanvasRenderingContext2D | null;
	fbWidth: number;
	fbHeight: number;
	pointerMask: number;
	viewportEl: HTMLElement | null;
	overlayEl: HTMLElement | null;
	logEl: HTMLElement | null;
	titleEl: HTMLElement | null;
	dotEl: HTMLElement | null;
	tabEl: HTMLElement | null;
}

class RemminaSessionManager {
	private desktop: DesktopAPI;
	private getPrefs: () => RemminaPreferences;
	private onFocusManager: () => void;
	private win: DesktopWindow | null = null;
	private rootEl: HTMLElement | null = null;
	private tabsBarEl: HTMLElement | null = null;
	private bodyEl: HTMLElement | null = null;
	private vtoolbarZoneEl: HTMLElement | null = null;
	private vtoolbarEl: HTMLElement | null = null;
	private tabs: SessionTabState[] = [];
	private activeTabId: string | null = null;
	private toolbarPinned = true;
	private openDropdownEl: HTMLElement | null = null;
	private toastTimer: ReturnType<typeof setTimeout> | null = null;
	private toastEl: HTMLElement | null = null;

	constructor(
		desktop: DesktopAPI,
		getPrefs: () => RemminaPreferences,
		onFocusManager: () => void
	) {
		this.desktop = desktop;
		this.getPrefs = getPrefs;
		this.onFocusManager = onFocusManager;
	}

	openSession(profile: RemminaProfile): void {
		const target = parseQuickConnect(profile.server, profile.protocol);
		const prefs = this.getPrefs();
		const mergedTarget: QuickConnectTarget = {
			...target,
			protocol: profile.protocol,
			username: profile.username || target.username,
			password: profile.password || target.password,
			domain: profile.domain || target.domain,
		};

		this.ensureWindow();
		const tab: SessionTabState = {
			id: 'tab-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
			profile: { ...profile },
			target: mergedTarget,
			status: 'connecting',
			statusText: `Connecting to ${mergedTarget.host || profile.server}...`,
			logs: [],
			scaled: profile.scale ?? prefs.defaultScale,
			dynamicResolution: false,
			grabKeyboard: prefs.autoGrabKeyboard,
			viewOnly: profile.viewOnly,
			stream: null,
			parser: null,
			canvas: null,
			ctx: null,
			fbWidth: profile.resolutionWidth || 1024,
			fbHeight: profile.resolutionHeight || 768,
			pointerMask: 0,
			viewportEl: null,
			overlayEl: null,
			logEl: null,
			titleEl: null,
			dotEl: null,
			tabEl: null,
		};

		this.tabs.push(tab);
		this.buildTabUi(tab);
		this.activateTab(tab.id);
		this.connectTab(tab);
		this.win?.focus();
	}

	disposeAll(): void {
		for (const tab of this.tabs) {
			tab.stream?.close();
			tab.stream = null;
		}
		this.tabs = [];
		this.activeTabId = null;
		if (this.toastTimer) {
			clearTimeout(this.toastTimer);
			this.toastTimer = null;
		}
		this.win = null;
	}

	private ensureWindow(): void {
		if (this.win) return;
		this.win = this.desktop.openWindow({
			title: 'Remmina Remote Desktop Session',
			appId: 'remmina',
			icon: REMMINA_ICON_DATA_URI,
			width: 960,
			height: 640,
			minWidth: 520,
			minHeight: 360,
			position: 'center',
			render: (w) => {
				const root = el('div', 'vo-remmina-session-root');
				const tabsBar = el('div', 'vo-remmina-session-tabs');
				const body = el('div', 'vo-remmina-session-body');

				const vtoolbarZone = el('div', 'vo-remmina-vtoolbar-zone');
				const vtoolbar = el('div', 'vo-remmina-vtoolbar');
				vtoolbarZone.appendChild(vtoolbar);
				body.appendChild(vtoolbarZone);

				root.append(tabsBar, body);
				w.content.appendChild(root);

				this.rootEl = root;
				this.tabsBarEl = tabsBar;
				this.bodyEl = body;
				this.vtoolbarZoneEl = vtoolbarZone;
				this.vtoolbarEl = vtoolbar;

				const onDocPointerDown = (ev: PointerEvent): void => {
					if (
						this.openDropdownEl &&
						!this.openDropdownEl.contains(ev.target as Node)
					) {
						this.closeDropdown();
					}
				};
				document.addEventListener('pointerdown', onDocPointerDown, true);

				this.renderToolbar();

				return () => {
					document.removeEventListener('pointerdown', onDocPointerDown, true);
					this.disposeAll();
				};
			},
		});
	}

	private getActiveTab(): SessionTabState | undefined {
		return this.tabs.find((t) => t.id === this.activeTabId);
	}

	private closeDropdown(): void {
		if (this.openDropdownEl) {
			this.openDropdownEl.remove();
			this.openDropdownEl = null;
		}
		this.vtoolbarZoneEl?.classList.remove('is-menu-open');
	}

	private showToast(message: string): void {
		if (!this.rootEl) return;
		if (!this.toastEl) {
			this.toastEl = el('div', 'vo-remmina-toast');
			this.rootEl.appendChild(this.toastEl);
		}
		this.toastEl.textContent = message;
		this.toastEl.style.display = 'block';
		if (this.toastTimer) clearTimeout(this.toastTimer);
		this.toastTimer = setTimeout(() => {
			if (this.toastEl) this.toastEl.style.display = 'none';
		}, 3200);
	}

	private renderToolbar(): void {
		if (!this.vtoolbarEl || !this.vtoolbarZoneEl) return;
		this.vtoolbarEl.innerHTML = '';
		this.vtoolbarZoneEl.classList.toggle('is-unpinned', !this.toolbarPinned);
		const tab = this.getActiveTab();

		const addToolBtn = (
			iconSvg: string,
			title: string,
			active: boolean,
			onClick: (btn: HTMLButtonElement) => void,
			danger = false
		): HTMLButtonElement => {
			const btn = el('button', 'vo-remmina-vtool-btn');
			btn.type = 'button';
			btn.title = title;
			btn.classList.toggle('is-active', active);
			btn.classList.toggle('is-danger', danger);
			btn.appendChild(svgIcon(iconSvg, 14));
			btn.addEventListener('click', () => onClick(btn));
			this.vtoolbarEl!.appendChild(btn);
			return btn;
		};

		addToolBtn(
			ICONS.pin,
			this.toolbarPinned ? 'Unpin toolbar (auto-hide)' : 'Pin toolbar',
			this.toolbarPinned,
			() => {
				this.toolbarPinned = !this.toolbarPinned;
				this.renderToolbar();
			}
		);

		addToolBtn(
			ICONS.fullscreen,
			'Toggle Fullscreen',
			Boolean(this.win?.isFullscreen?.()),
			() => {
				if (this.win?.toggleFullscreen) {
					this.win.toggleFullscreen();
				} else {
					this.win?.toggleMaximize();
				}
				this.renderToolbar();
			}
		);

		addToolBtn(
			ICONS.dynres,
			'Toggle Dynamic Resolution Update',
			Boolean(tab?.dynamicResolution),
			() => {
				if (!tab) return;
				tab.dynamicResolution = !tab.dynamicResolution;
				this.showToast(
					tab.dynamicResolution
						? 'Dynamic resolution update enabled'
						: 'Dynamic resolution update disabled'
				);
				this.renderToolbar();
			}
		);

		addToolBtn(
			ICONS.scale,
			tab?.scaled ? 'Scaled Mode (Fit to Window)' : '1:1 Native Resolution Mode',
			Boolean(tab?.scaled),
			() => {
				if (!tab) return;
				tab.scaled = !tab.scaled;
				tab.viewportEl?.classList.toggle('is-scaled', tab.scaled);
				this.showToast(tab.scaled ? 'Scaled mode: Fit to window' : 'Scaled mode: 1:1 native');
				this.renderToolbar();
			}
		);

		addToolBtn(
			ICONS.keyboard,
			'Grab All Keyboard Events',
			Boolean(tab?.grabKeyboard),
			() => {
				if (!tab) return;
				tab.grabKeyboard = !tab.grabKeyboard;
				if (tab.grabKeyboard) tab.canvas?.focus();
				this.showToast(
					tab.grabKeyboard ? 'Keyboard grabbed by remote session' : 'Keyboard grab released'
				);
				this.renderToolbar();
			}
		);

		addToolBtn(ICONS.keys, 'Send Key Combinations', false, (btn) => {
			if (this.openDropdownEl) {
				this.closeDropdown();
				return;
			}
			const active = this.getActiveTab();
			if (!active || !this.rootEl) return;
			const menu = el('div', 'vo-remmina-menu');
			const rect = btn.getBoundingClientRect();
			const rootRect = this.rootEl.getBoundingClientRect();
			menu.style.left = `${rect.right - rootRect.left + 4}px`;
			menu.style.top = `${rect.top - rootRect.top}px`;

			for (const combo of KEY_COMBINATIONS) {
				const item = el('button', 'vo-remmina-menu-item', combo.label);
				item.type = 'button';
				item.addEventListener('click', () => {
					this.sendKeyCombo(active, combo.keysyms, combo.label);
					this.closeDropdown();
				});
				menu.appendChild(item);
			}
			this.rootEl.appendChild(menu);
			this.openDropdownEl = menu;
			this.vtoolbarZoneEl?.classList.add('is-menu-open');
		});

		addToolBtn(ICONS.camera, 'Take Screenshot', false, () => {
			const active = this.getActiveTab();
			if (active) void this.takeScreenshot(active);
		});

		addToolBtn(
			ICONS.eye,
			'Toggle View-Only Mode',
			Boolean(tab?.viewOnly),
			() => {
				if (!tab) return;
				tab.viewOnly = !tab.viewOnly;
				this.showToast(tab.viewOnly ? 'View-only mode enabled' : 'Interactive input enabled');
				this.renderToolbar();
			}
		);

		this.vtoolbarEl.appendChild(el('div', 'vo-remmina-vtool-spacer'));
		this.vtoolbarEl.appendChild(el('div', 'vo-remmina-vtool-sep'));

		addToolBtn(
			ICONS.disconnect,
			'Disconnect / Close Tab',
			false,
			() => {
				if (tab) this.closeTab(tab.id);
			},
			true
		);
	}

	private renderTabsBar(): void {
		if (!this.tabsBarEl) return;
		this.tabsBarEl.innerHTML = '';

		for (const tab of this.tabs) {
			const tabBtn = el(
				'div',
				'vo-remmina-session-tab' + (tab.id === this.activeTabId ? ' is-active' : '')
			);
			const dot = el('span', `vo-remmina-tab-dot state-${tab.status}`);
			const label = el(
				'span',
				'vo-remmina-tab-label',
				`${tab.profile.protocol}: ${tab.profile.name || tab.target.host}`
			);
			const closeBtn = el('button', 'vo-remmina-tab-close', 'x');
			closeBtn.type = 'button';
			closeBtn.title = 'Close session tab';
			closeBtn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				this.closeTab(tab.id);
			});

			tabBtn.addEventListener('click', () => this.activateTab(tab.id));
			tabBtn.append(dot, label, closeBtn);
			tab.dotEl = dot;
			tab.tabEl = tabBtn;
			this.tabsBarEl.appendChild(tabBtn);
		}

		const addBtn = el('button', 'vo-remmina-icon-btn');
		addBtn.type = 'button';
		addBtn.title = 'Open Connection Manager';
		addBtn.style.width = '24px';
		addBtn.style.height = '24px';
		addBtn.appendChild(svgIcon(ICONS.plus, 12));
		addBtn.addEventListener('click', () => this.onFocusManager());
		this.tabsBarEl.appendChild(addBtn);
	}

	private buildTabUi(tab: SessionTabState): void {
		if (!this.bodyEl) return;
		const viewport = el('div', 'vo-remmina-viewport' + (tab.scaled ? ' is-scaled' : ''));
		viewport.style.display = 'none';

		if (tab.profile.protocol === 'WWW') {
			const url = tab.target.rawUrl || tab.profile.server;
			const frame = el('iframe', 'vo-remmina-www-frame');
			frame.src = url;
			viewport.appendChild(frame);
		} else {
			const canvas = el('canvas', 'vo-remmina-canvas');
			canvas.width = tab.fbWidth;
			canvas.height = tab.fbHeight;
			canvas.tabIndex = 0;
			const ctx = canvas.getContext('2d');
			if (ctx) {
				ctx.fillStyle = '#181a20';
				ctx.fillRect(0, 0, canvas.width, canvas.height);
			}
			tab.canvas = canvas;
			tab.ctx = ctx;
			this.bindVncInputEvents(tab, canvas);
			viewport.appendChild(canvas);

			const overlay = el('div', 'vo-remmina-overlay-card');
			const box = el('div', 'vo-remmina-overlay-box');
			const title = el('div', 'vo-remmina-overlay-title');
			const badge = el(
				'span',
				`vo-remmina-proto-badge proto-${tab.profile.protocol.toLowerCase()}`,
				tab.profile.protocol
			);
			const titleSpan = el('span', '', tab.statusText);
			title.append(badge, titleSpan);

			const logEl = el('div', 'vo-remmina-log');
			const actions = el('div', 'vo-remmina-overlay-actions');

			if (tab.profile.protocol === 'SSH') {
				const openTermBtn = el('button', 'vo-remmina-btn is-primary', 'Open Interactive Terminal');
				openTermBtn.type = 'button';
				openTermBtn.addEventListener('click', () => {
					void this.launchSshTerminal(tab);
				});
				actions.appendChild(openTermBtn);
			}

			const reconnectBtn = el('button', 'vo-remmina-btn', 'Reconnect');
			reconnectBtn.type = 'button';
			reconnectBtn.addEventListener('click', () => this.connectTab(tab));

			const closeBtn = el('button', 'vo-remmina-btn', 'Close');
			closeBtn.type = 'button';
			closeBtn.addEventListener('click', () => this.closeTab(tab.id));

			actions.append(reconnectBtn, closeBtn);
			box.append(title, logEl, actions);
			overlay.appendChild(box);
			viewport.appendChild(overlay);

			tab.overlayEl = overlay;
			tab.logEl = logEl;
			tab.titleEl = titleSpan;
		}

		tab.viewportEl = viewport;
		this.bodyEl.appendChild(viewport);
		this.renderTabsBar();
	}

	private activateTab(tabId: string): void {
		this.activeTabId = tabId;
		for (const tab of this.tabs) {
			const isActive = tab.id === tabId;
			if (tab.viewportEl) {
				tab.viewportEl.style.display = isActive ? 'flex' : 'none';
			}
		}
		const active = this.getActiveTab();
		if (active) {
			this.win?.setTitle(`${active.profile.name || active.target.host} (${active.profile.protocol}) - Remmina`);
		}
		this.renderTabsBar();
		this.renderToolbar();
	}

	private closeTab(tabId: string): void {
		const idx = this.tabs.findIndex((t) => t.id === tabId);
		if (idx < 0) return;
		const [removed] = this.tabs.splice(idx, 1);
		removed.stream?.close();
		removed.stream = null;
		removed.viewportEl?.remove();

		if (this.tabs.length === 0) {
			const w = this.win;
			this.win = null;
			w?.close();
			return;
		}

		if (this.activeTabId === tabId) {
			const next = this.tabs[Math.max(0, idx - 1)];
			this.activateTab(next.id);
		} else {
			this.renderTabsBar();
		}
	}

	private appendLog(tab: SessionTabState, line: string): void {
		tab.logs.push(line);
		if (tab.logEl) {
			tab.logEl.textContent = tab.logs.join('\n');
			tab.logEl.scrollTop = tab.logEl.scrollHeight;
		}
	}

	private setTabStatus(tab: SessionTabState, status: SessionTabState['status'], text: string): void {
		tab.status = status;
		tab.statusText = text;
		if (tab.titleEl) tab.titleEl.textContent = text;
		if (tab.dotEl) tab.dotEl.className = `vo-remmina-tab-dot state-${status}`;
	}

	private openTransport(tab: SessionTabState): ByteStream {
		if (tab.target.wsUrl) {
			this.appendLog(tab, `Opening direct WebSocket to ${tab.target.wsUrl}...`);
			return new DirectWebSocketStream(tab.target.wsUrl);
		}
		const relay = this.getPrefs().wispRelayUrl || DEFAULT_WISP_RELAY;
		this.appendLog(tab, `Opening Wisp TCP tunnel via ${relay} -> ${tab.target.host}:${tab.target.port}...`);
		return new WispTcpSocket(relay, tab.target.host, tab.target.port);
	}

	private connectTab(tab: SessionTabState): void {
		tab.stream?.close();
		tab.stream = null;
		tab.logs = [];
		if (tab.logEl) tab.logEl.textContent = '';

		if (tab.profile.protocol === 'WWW') {
			this.setTabStatus(tab, 'connected', `Loaded ${tab.target.rawUrl || tab.profile.server}`);
			return;
		}

		if (!tab.target.host) {
			this.setTabStatus(tab, 'error', 'No server host specified');
			this.appendLog(tab, 'Error: server address is empty.');
			return;
		}

		if (tab.overlayEl) tab.overlayEl.style.display = 'flex';
		this.setTabStatus(tab, 'connecting', `Connecting to ${tab.target.host}:${tab.target.port}...`);

		if (tab.profile.protocol === 'VNC') {
			this.connectVnc(tab);
		} else if (tab.profile.protocol === 'SSH') {
			this.connectSsh(tab);
		} else if (tab.profile.protocol === 'RDP') {
			this.connectRdp(tab);
		} else if (tab.profile.protocol === 'SPICE') {
			this.connectSpice(tab);
		}
	}

	private connectVnc(tab: SessionTabState): void {
		const stream = this.openTransport(tab);
		const parser = new RfbStreamParser();
		tab.stream = stream;
		tab.parser = parser;

		let negotiatedMinor = 8;

		stream.onOpen = () => {
			this.appendLog(tab, 'TCP stream open. Waiting for RFB protocol banner...');
		};

		stream.onData = (chunk) => {
			const events = parser.feed(chunk);
			for (const ev of events) {
				if (ev.type === 'version') {
					this.appendLog(tab, `Server RFB version: ${ev.major}.${ev.minor}`);
					negotiatedMinor = ev.minor >= 8 ? 8 : ev.minor >= 7 ? 7 : 3;
					const clientBanner = `RFB 003.00${negotiatedMinor}\n`;
					stream.send(new TextEncoder().encode(clientBanner));
				} else if (ev.type === 'security-types') {
					this.appendLog(tab, `Server security types: [${ev.types.join(', ')}]`);
					if (ev.types.includes(1)) {
						if (negotiatedMinor >= 7) stream.send(new Uint8Array([1]));
						if (negotiatedMinor === 7) {
							parser.expectServerInit();
							stream.send(new Uint8Array([1])); // ClientInit shared=1
						} else if (negotiatedMinor >= 8) {
							parser.expectSecurityResult();
						} else {
							stream.send(new Uint8Array([1])); // RFB 3.3 ClientInit
						}
					} else if (ev.types.includes(2)) {
						this.appendLog(tab, 'Negotiating VNC Authentication (DES challenge-response)...');
						parser.expectVncChallenge();
						if (negotiatedMinor >= 7) stream.send(new Uint8Array([2]));
					} else {
						this.setTabStatus(tab, 'error', 'No supported VNC security type');
						this.appendLog(tab, `Server requires unsupported security types: ${ev.types.join(', ')}`);
						stream.close();
					}
				} else if (ev.type === 'vnc-challenge') {
					const response = vncDesEncryptChallenge(ev.challenge, tab.target.password || '');
					stream.send(response);
				} else if (ev.type === 'security-result') {
					if (!ev.ok) {
						this.setTabStatus(tab, 'error', 'VNC authentication failed');
						this.appendLog(tab, `Authentication rejected: ${ev.reason || 'invalid password'}`);
						stream.close();
					} else {
						this.appendLog(tab, 'Authentication succeeded. Sending ClientInit...');
						stream.send(new Uint8Array([1])); // shared=1
					}
				} else if (ev.type === 'server-init') {
					const { width, height, name } = ev.init;
					tab.fbWidth = width;
					tab.fbHeight = height;
					if (tab.canvas) {
						tab.canvas.width = width;
						tab.canvas.height = height;
					}
					this.appendLog(tab, `Connected to desktop "${name}" (${width}x${height}).`);
					this.setTabStatus(tab, 'connected', `${name || tab.target.host} (${width}x${height})`);
					if (tab.overlayEl) tab.overlayEl.style.display = 'none';

					// Request 32bpp RGBA pixel format and Raw/CopyRect/DesktopSize encodings
					stream.send(encodeSetPixelFormat(RFB_RGBA32_PIXEL_FORMAT));
					parser.setPixelFormat(RFB_RGBA32_PIXEL_FORMAT);
					stream.send(
						encodeSetEncodings([
							RFB_ENCODING_RAW,
							RFB_ENCODING_COPYRECT,
							RFB_ENCODING_DESKTOP_SIZE,
						])
					);
					stream.send(encodeFramebufferUpdateRequest(false, 0, 0, width, height));
					tab.canvas?.focus();
				} else if (ev.type === 'framebuffer-update') {
					this.applyVncRects(tab, ev.rects);
					stream.send(encodeFramebufferUpdateRequest(true, 0, 0, tab.fbWidth, tab.fbHeight));
				} else if (ev.type === 'server-cut-text') {
					if (!tab.profile.disableClipboard && navigator.clipboard?.writeText) {
						void navigator.clipboard.writeText(ev.text).catch(() => {});
					}
				} else if (ev.type === 'error') {
					this.setTabStatus(tab, 'error', 'RFB protocol error');
					this.appendLog(tab, `RFB error: ${ev.message}`);
					if (tab.overlayEl) tab.overlayEl.style.display = 'flex';
					stream.close();
				}
			}
		};

		stream.onError = (msg) => {
			this.setTabStatus(tab, 'error', 'Connection error');
			this.appendLog(tab, `Transport error: ${msg}`);
			if (tab.overlayEl) tab.overlayEl.style.display = 'flex';
		};

		stream.onClose = (reason) => {
			if (tab.status !== 'error') {
				this.setTabStatus(tab, 'disconnected', `Disconnected: ${reason}`);
			}
			this.appendLog(tab, `Stream closed: ${reason}`);
			if (tab.overlayEl) tab.overlayEl.style.display = 'flex';
		};
	}

	private applyVncRects(tab: SessionTabState, rects: RfbRect[]): void {
		const ctx = tab.ctx;
		const canvas = tab.canvas;
		if (!ctx || !canvas) return;

		for (const rect of rects) {
			if (rect.encoding === 'desktopsize') {
				tab.fbWidth = rect.width;
				tab.fbHeight = rect.height;
				canvas.width = rect.width;
				canvas.height = rect.height;
			} else if (rect.encoding === 'copyrect') {
				if (rect.width > 0 && rect.height > 0) {
					const img = ctx.getImageData(rect.srcX, rect.srcY, rect.width, rect.height);
					ctx.putImageData(img, rect.x, rect.y);
				}
			} else if (rect.encoding === 'raw') {
				if (rect.width > 0 && rect.height > 0) {
					const rgba = decodeRawRectToRgba(
						rect.data,
						rect.width,
						rect.height,
						RFB_RGBA32_PIXEL_FORMAT
					);
					const imageData = ctx.createImageData(rect.width, rect.height);
					imageData.data.set(rgba);
					ctx.putImageData(imageData, rect.x, rect.y);
				}
			}
		}
	}

	private connectSsh(tab: SessionTabState): void {
		const userPrefix = tab.target.username ? `${tab.target.username}@` : '';
		const portFlag = tab.target.port !== 22 ? ` -p ${tab.target.port}` : '';
		const sshCmd = `ssh ${userPrefix}${tab.target.host}${portFlag}`;
		this.appendLog(tab, `SSH command: ${sshCmd}`);

		const stream = this.openTransport(tab);
		tab.stream = stream;
		let bannerReceived = false;

		stream.onOpen = () => {
			this.appendLog(tab, 'TCP stream connected. Probing SSH server banner...');
			stream.send(new TextEncoder().encode('SSH-2.0-Remmina_vibeOS\r\n'));
		};

		stream.onData = (chunk) => {
			const text = new TextDecoder().decode(chunk).trim();
			if (!bannerReceived && text.startsWith('SSH-')) {
				bannerReceived = true;
				this.setTabStatus(tab, 'connected', `SSH server reachable (${text.split(/\r?\n/)[0]})`);
				this.appendLog(tab, `Remote banner: ${text.split(/\r?\n/)[0]}`);
				this.appendLog(tab, 'Click "Open Interactive Terminal" to start an interactive shell session.');
				stream.close();
			}
		};

		stream.onError = (msg) => {
			this.setTabStatus(tab, 'error', 'SSH connection error');
			this.appendLog(tab, `Transport error: ${msg}`);
		};

		stream.onClose = (reason) => {
			if (!bannerReceived && tab.status !== 'error') {
				this.setTabStatus(tab, 'error', `SSH unreachable: ${reason}`);
				this.appendLog(tab, `Closed before SSH banner: ${reason}`);
			}
		};
	}

	private async launchSshTerminal(tab: SessionTabState): Promise<void> {
		try {
			const { openShellTerminal } = await import('./terminal');
			openShellTerminal(this.desktop);
			const userPrefix = tab.target.username ? `${tab.target.username}@` : '';
			const portFlag = tab.target.port !== 22 ? ` -p ${tab.target.port}` : '';
			const cmd = `ssh ${userPrefix}${tab.target.host}${portFlag}`;
			if (navigator.clipboard?.writeText) {
				void navigator.clipboard.writeText(cmd).catch(() => {});
			}
			this.showToast(`Terminal opened (copied: ${cmd})`);
		} catch (err) {
			this.appendLog(tab, `Could not open terminal: ${String(err)}`);
		}
	}

	private connectRdp(tab: SessionTabState): void {
		const stream = this.openTransport(tab);
		tab.stream = stream;
		let gotReply = false;

		const reqProto =
			tab.profile.security === 'rdp'
				? 0x00000000
				: tab.profile.security === 'tls'
					? 0x00000001
					: tab.profile.security === 'nla'
						? 0x00000002
						: 0x00000003;

		stream.onOpen = () => {
			this.appendLog(tab, `TCP connected to ${tab.target.host}:${tab.target.port}. Sending X.224 Connection Request...`);
			stream.send(buildRdpX224ConnectRequest(reqProto));
		};

		stream.onData = (chunk) => {
			if (gotReply) return;
			gotReply = true;
			const result = parseRdpX224Response(chunk);
			if (result.ok) {
				this.appendLog(tab, `X.224 Connection Confirm received: ${result.protocol}.`);
				this.appendLog(
					tab,
					'Full RDP TLS/CredSSP NLA session requires native FreeRDP bindings; VNC (RFB 3.8) and SSH sessions run natively in browser.'
				);
				this.setTabStatus(tab, 'error', `RDP server requires ${result.protocol}`);
			} else {
				this.appendLog(tab, result.error || 'RDP handshake failed.');
				this.setTabStatus(tab, 'error', 'RDP handshake failed');
			}
			stream.close();
		};

		stream.onError = (msg) => {
			this.setTabStatus(tab, 'error', 'RDP transport error');
			this.appendLog(tab, `Transport error: ${msg}`);
		};

		stream.onClose = (reason) => {
			if (!gotReply && tab.status !== 'error') {
				this.setTabStatus(tab, 'error', `RDP connection failed: ${reason}`);
				this.appendLog(tab, `Stream closed: ${reason}`);
			}
		};
	}

	private connectSpice(tab: SessionTabState): void {
		const stream = this.openTransport(tab);
		tab.stream = stream;
		let gotReply = false;

		stream.onOpen = () => {
			this.appendLog(tab, `TCP connected to ${tab.target.host}:${tab.target.port}. Sending SPICE REDQ LinkMess...`);
			stream.send(buildSpiceRedLinkMess());
		};

		stream.onData = (chunk) => {
			if (gotReply) return;
			gotReply = true;
			const res = parseSpiceLinkReply(chunk);
			this.appendLog(tab, res.detail);
			this.setTabStatus(tab, 'error', res.ok ? 'SPICE handshake complete (native client needed)' : 'SPICE handshake failed');
			stream.close();
		};

		stream.onError = (msg) => {
			this.setTabStatus(tab, 'error', 'SPICE transport error');
			this.appendLog(tab, `Transport error: ${msg}`);
		};

		stream.onClose = (reason) => {
			if (!gotReply && tab.status !== 'error') {
				this.setTabStatus(tab, 'error', `SPICE connection failed: ${reason}`);
				this.appendLog(tab, `Stream closed: ${reason}`);
			}
		};
	}

	private sendKeyCombo(tab: SessionTabState, keysyms: readonly number[], label: string): void {
		if (tab.profile.protocol !== 'VNC' || tab.status !== 'connected' || !tab.stream) {
			this.showToast(`Cannot send ${label}: VNC session not connected`);
			return;
		}
		if (tab.viewOnly) {
			this.showToast('View-only mode is enabled');
			return;
		}
		for (const ks of keysyms) {
			tab.stream.send(encodeKeyEvent(true, ks));
		}
		for (let i = keysyms.length - 1; i >= 0; i--) {
			tab.stream.send(encodeKeyEvent(false, keysyms[i]));
		}
		this.showToast(`Sent ${label}`);
	}

	private bindVncInputEvents(tab: SessionTabState, canvas: HTMLCanvasElement): void {
		const mapCoords = (ev: MouseEvent): { x: number; y: number } => {
			const rect = canvas.getBoundingClientRect();
			const scaleX = rect.width > 0 ? tab.fbWidth / rect.width : 1;
			const scaleY = rect.height > 0 ? tab.fbHeight / rect.height : 1;
			return {
				x: Math.max(0, Math.min(tab.fbWidth - 1, Math.round((ev.clientX - rect.left) * scaleX))),
				y: Math.max(0, Math.min(tab.fbHeight - 1, Math.round((ev.clientY - rect.top) * scaleY))),
			};
		};

		const buttonBit = (button: number): number =>
			button === 0 ? 1 : button === 1 ? 2 : button === 2 ? 4 : 0;

		canvas.addEventListener('mousemove', (ev) => {
			if (tab.viewOnly || tab.status !== 'connected' || !tab.stream) return;
			const { x, y } = mapCoords(ev);
			tab.stream.send(encodePointerEvent(tab.pointerMask, x, y));
		});

		canvas.addEventListener('mousedown', (ev) => {
			canvas.focus();
			if (tab.viewOnly || tab.status !== 'connected' || !tab.stream) return;
			ev.preventDefault();
			tab.pointerMask |= buttonBit(ev.button);
			const { x, y } = mapCoords(ev);
			tab.stream.send(encodePointerEvent(tab.pointerMask, x, y));
		});

		canvas.addEventListener('mouseup', (ev) => {
			if (tab.viewOnly || tab.status !== 'connected' || !tab.stream) return;
			ev.preventDefault();
			tab.pointerMask &= ~buttonBit(ev.button);
			const { x, y } = mapCoords(ev);
			tab.stream.send(encodePointerEvent(tab.pointerMask, x, y));
		});

		canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());

		canvas.addEventListener(
			'wheel',
			(ev) => {
				if (tab.viewOnly || tab.status !== 'connected' || !tab.stream) return;
				ev.preventDefault();
				const { x, y } = mapCoords(ev);
				const bit = ev.deltaY < 0 ? 8 : 16;
				tab.stream.send(encodePointerEvent(tab.pointerMask | bit, x, y));
				tab.stream.send(encodePointerEvent(tab.pointerMask, x, y));
			},
			{ passive: false }
		);

		canvas.addEventListener('keydown', (ev) => {
			if (tab.viewOnly || tab.status !== 'connected' || !tab.stream) return;
			const ks = domKeyToX11Keysym(ev.key, ev.code);
			if (ks == null) return;
			if (tab.grabKeyboard || ev.key === 'Tab' || ev.key === 'Backspace' || ev.key.startsWith('Arrow')) {
				ev.preventDefault();
			}
			tab.stream.send(encodeKeyEvent(true, ks));
		});

		canvas.addEventListener('keyup', (ev) => {
			if (tab.viewOnly || tab.status !== 'connected' || !tab.stream) return;
			const ks = domKeyToX11Keysym(ev.key, ev.code);
			if (ks == null) return;
			tab.stream.send(encodeKeyEvent(false, ks));
		});

		canvas.addEventListener('paste', (ev) => {
			if (tab.viewOnly || tab.profile.disableClipboard || tab.status !== 'connected' || !tab.stream) return;
			const text = ev.clipboardData?.getData('text/plain');
			if (text) {
				tab.stream.send(encodeClientCutText(text));
			}
		});
	}

	private async takeScreenshot(tab: SessionTabState): Promise<void> {
		if (!tab.canvas) {
			this.showToast('Screenshot is only available for graphical sessions');
			return;
		}
		const safeHost = (tab.target.host || tab.profile.name || 'remote')
			.replace(/[^a-zA-Z0-9._-]+/g, '_')
			.slice(0, 40);
		const fileName = `remmina_${safeHost}_${formatScreenshotTimestamp()}.png`;
		const fullPath = `${REMMINA_PICTURES_DIR}/${fileName}`;

		try {
			const blob = await new Promise<Blob | null>((resolve) =>
				tab.canvas!.toBlob((b) => resolve(b), 'image/png')
			);
			if (!blob) throw new Error('Failed to encode PNG');
			const bytes = new Uint8Array(await blob.arrayBuffer());
			try {
				const { getKernel } = await import('./kernel');
				const kernel = await getKernel();
				await kernel.fs.mkdir(REMMINA_PICTURES_DIR, { recursive: true });
				await kernel.fs.writeFileBytes(fullPath, bytes);
				this.showToast(`Screenshot saved to ${fullPath}`);
				return;
			} catch {
				// Fallback to browser download if VFS is not available
				const url = URL.createObjectURL(blob);
				const a = el('a');
				a.href = url;
				a.download = fileName;
				a.click();
				URL.revokeObjectURL(url);
				this.showToast(`Screenshot downloaded as ${fileName}`);
			}
		} catch (err) {
			this.showToast(`Screenshot failed: ${String(err)}`);
		}
	}
}

// ============================================================================
// Main Remmina Connection Manager Window
// ============================================================================

type SortColumn = 'name' | 'group' | 'protocol' | 'server' | 'lastUsed';

export const openRemminaWindow = (desktop: DesktopAPI, initialTarget?: string): DesktopWindow => {
	const store = new RemminaProfileStore(createBrowserStorageAdapter());
	let prefs = loadPreferences();
	let selectedId: string | null = null;
	let viewMode: 'list' | 'tree' = 'list';
	let filterOpen = false;
	let filterQuery = '';
	let sortCol: SortColumn = 'name';
	let sortAsc = true;
	const collapsedGroups = new Set<string>();

	let mainWin!: DesktopWindow;
	let rootEl!: HTMLElement;
	let tbodyEl!: HTMLElement;
	let emptyEl!: HTMLElement;
	let tableEl!: HTMLElement;
	let statusLeftEl!: HTMLElement;
	let statusRightEl!: HTMLElement;
	let filterBarEl!: HTMLElement;
	let filterInputEl!: HTMLInputElement;
	let filterToggleBtn!: HTMLButtonElement;
	let viewToggleBtn!: HTMLButtonElement;
	let qcProtoSelect!: HTMLSelectElement;
	let qcInput!: HTMLInputElement;
	let activeMenuEl: HTMLElement | null = null;
	let activeModalEl: HTMLElement | null = null;

	const sessionManager = new RemminaSessionManager(
		desktop,
		() => prefs,
		() => mainWin.focus()
	);

	const dismissMenu = (): void => {
		if (activeMenuEl) {
			activeMenuEl.remove();
			activeMenuEl = null;
		}
	};

	const closeModal = (): void => {
		if (activeModalEl) {
			activeModalEl.remove();
			activeModalEl = null;
		}
	};

	const connectProfile = (profile: RemminaProfile): void => {
		void store.touchLastUsed(profile.id).then(() => renderProfiles());
		sessionManager.openSession(profile);
	};

	const quickConnect = (rawInput: string, protoOverride?: RemminaProtocol): void => {
		const trimmed = rawInput.trim();
		if (!trimmed) return;
		const parsed = parseQuickConnect(trimmed, protoOverride ?? (qcProtoSelect.value as RemminaProtocol));
		const tempProfile = createDefaultProfile({
			id: 'quick-' + Date.now().toString(36),
			name: parsed.host || trimmed,
			protocol: parsed.protocol,
			server: parsed.wsUrl || parsed.rawUrl || parsed.server,
			username: parsed.username,
			password: parsed.password,
			domain: parsed.domain,
			resolutionWidth: prefs.defaultResolutionWidth,
			resolutionHeight: prefs.defaultResolutionHeight,
			scale: prefs.defaultScale,
		});
		sessionManager.openSession(tempProfile);
	};

	const sortProfiles = (list: RemminaProfile[]): RemminaProfile[] => {
		const dir = sortAsc ? 1 : -1;
		return [...list].sort((a, b) => {
			const av = String(a[sortCol] ?? '').toLowerCase();
			const bv = String(b[sortCol] ?? '').toLowerCase();
			return av.localeCompare(bv) * dir;
		});
	};

	const renderProfiles = (): void => {
		const all = store.list();
		const filtered = sortProfiles(store.filter(filterQuery));
		tbodyEl.innerHTML = '';

		if (filtered.length === 0) {
			tableEl.style.display = 'none';
			emptyEl.style.display = 'flex';
			emptyEl.innerHTML = '';
			emptyEl.append(
				el(
					'div',
					'vo-remmina-empty-title',
					all.length === 0 ? 'No saved connection profiles' : 'No profiles match your filter'
				),
				el(
					'div',
					'',
					all.length === 0
						? 'Use the Quick Connect bar above or click + to create a new connection profile.'
						: 'Try clearing the filter or creating a new profile.'
				)
			);
		} else {
			tableEl.style.display = '';
			emptyEl.style.display = 'none';

			const renderRow = (p: RemminaProfile, indented = false): void => {
				const tr = el('tr', 'vo-remmina-row' + (p.id === selectedId ? ' is-selected' : ''));
				tr.dataset.profileId = p.id;

				const tdName = el('td');
				const nameWrap = el('div', 'vo-remmina-name-cell');
				if (indented) nameWrap.style.paddingLeft = '16px';
				const nameSpan = el('span', 'vo-remmina-name-text', p.name || p.server);
				nameWrap.appendChild(nameSpan);
				tdName.appendChild(nameWrap);

				const tdGroup = el('td', 'vo-remmina-muted', p.group || '');
				const tdProto = el('td');
				tdProto.appendChild(
					el('span', `vo-remmina-proto-badge proto-${p.protocol.toLowerCase()}`, p.protocol)
				);
				const tdServer = el('td', 'vo-remmina-mono', p.server);
				const tdLast = el('td', 'vo-remmina-muted', formatLastUsed(p.lastUsed));

				tr.append(tdName, tdGroup, tdProto, tdServer, tdLast);

				tr.addEventListener('click', () => {
					selectedId = p.id;
					renderProfiles();
				});
				tr.addEventListener('dblclick', () => connectProfile(p));
				tr.addEventListener('contextmenu', (ev) => {
					ev.preventDefault();
					selectedId = p.id;
					renderProfiles();
					openRowContextMenu(ev, p);
				});

				tbodyEl.appendChild(tr);
			};

			if (viewMode === 'list') {
				for (const p of filtered) renderRow(p, false);
			} else {
				const groups = new Map<string, RemminaProfile[]>();
				for (const p of filtered) {
					const key = p.group.trim() || 'Ungrouped';
					const bucket = groups.get(key) ?? [];
					bucket.push(p);
					groups.set(key, bucket);
				}
				const sortedGroupNames = Array.from(groups.keys()).sort((a, b) => a.localeCompare(b));
				for (const gName of sortedGroupNames) {
					const items = groups.get(gName)!;
					const collapsed = collapsedGroups.has(gName);
					const gRow = el('tr', 'vo-remmina-group-row');
					const gTd = el('td');
					gTd.colSpan = 5;
					gTd.append(
						el('span', 'vo-remmina-group-caret', collapsed ? '>' : 'v'),
						document.createTextNode(gName),
						el('span', 'vo-remmina-group-count', `(${items.length})`)
					);
					gRow.addEventListener('click', () => {
						if (collapsedGroups.has(gName)) collapsedGroups.delete(gName);
						else collapsedGroups.add(gName);
						renderProfiles();
					});
					gRow.appendChild(gTd);
					tbodyEl.appendChild(gRow);

					if (!collapsed) {
						for (const p of items) renderRow(p, true);
					}
				}
			}
		}

		statusLeftEl.textContent =
			filterQuery.trim()
				? `Showing ${filtered.length} of ${all.length} items`
				: `Total ${all.length} ${all.length === 1 ? 'item' : 'items'}`;
		const relayHost = prefs.wispRelayUrl.replace(/^wss?:\/\//i, '').replace(/\/.*$/, '');
		statusRightEl.textContent = `Relay: ${relayHost || 'none'}`;
	};

	const openRowContextMenu = (ev: MouseEvent, profile: RemminaProfile): void => {
		dismissMenu();
		const menu = el('div', 'vo-remmina-menu');
		const rootRect = rootEl.getBoundingClientRect();
		menu.style.left = `${Math.max(4, Math.min(rootRect.width - 180, ev.clientX - rootRect.left))}px`;
		menu.style.top = `${Math.max(4, Math.min(rootRect.height - 140, ev.clientY - rootRect.top))}px`;

		const addItem = (label: string, onClick: () => void, danger = false): void => {
			const btn = el('button', 'vo-remmina-menu-item' + (danger ? ' is-danger' : ''), label);
			btn.type = 'button';
			btn.addEventListener('click', () => {
				dismissMenu();
				onClick();
			});
			menu.appendChild(btn);
		};

		addItem('Connect', () => connectProfile(profile));
		addItem('Edit', () => openProfileEditor(profile));
		addItem('Copy', () => {
			void store.duplicate(profile.id).then((copy) => {
				if (copy) selectedId = copy.id;
				renderProfiles();
			});
		});
		menu.appendChild(el('div', 'vo-remmina-menu-sep'));
		addItem(
			'Delete',
			() => {
				void store.remove(profile.id).then(() => {
					if (selectedId === profile.id) selectedId = null;
					renderProfiles();
				});
			},
			true
		);

		rootEl.appendChild(menu);
		activeMenuEl = menu;
	};

	const openHamburgerMenu = (anchor: HTMLElement): void => {
		if (activeMenuEl) {
			dismissMenu();
			return;
		}
		const menu = el('div', 'vo-remmina-menu');
		const anchorRect = anchor.getBoundingClientRect();
		const rootRect = rootEl.getBoundingClientRect();
		menu.style.right = `${Math.max(6, rootRect.right - anchorRect.right)}px`;
		menu.style.top = `${anchorRect.bottom - rootRect.top + 3}px`;

		const addItem = (label: string, onClick: () => void): void => {
			const btn = el('button', 'vo-remmina-menu-item', label);
			btn.type = 'button';
			btn.addEventListener('click', () => {
				dismissMenu();
				onClick();
			});
			menu.appendChild(btn);
		};

		addItem('Preferences', () => openPreferencesDialog());
		addItem('Import (.remmina / .rdp / .vv)', () => openImportDialog());
		addItem('Export Profiles', () => exportProfiles());
		menu.appendChild(el('div', 'vo-remmina-menu-sep'));
		addItem('About Remmina', () => openAboutDialog());
		addItem('Quit', () => mainWin.close());

		rootEl.appendChild(menu);
		activeMenuEl = menu;
	};

	// ---- Profile Editor Dialog (Remote Desktop Preference) ----
	const openProfileEditor = (existing?: RemminaProfile): void => {
		closeModal();
		const draft = existing
			? { ...existing }
			: createDefaultProfile({
					protocol: (qcProtoSelect.value as RemminaProtocol) || 'RDP',
					resolutionWidth: prefs.defaultResolutionWidth,
					resolutionHeight: prefs.defaultResolutionHeight,
					scale: prefs.defaultScale,
				});
		const isNew = !existing;

		const backdrop = el('div', 'vo-remmina-modal-backdrop');
		const dialog = el('div', 'vo-remmina-dialog');
		const header = el(
			'div',
			'vo-remmina-dialog-header',
			isNew ? 'Remote Desktop Preference (New Profile)' : `Remote Desktop Preference - ${draft.name}`
		);
		const body = el('div', 'vo-remmina-dialog-body');
		const footer = el('div', 'vo-remmina-dialog-footer');

		// Top profile metadata grid
		const topGrid = el('div', 'vo-remmina-form-grid');
		const makeInput = (value: string, placeholder = '', type = 'text'): HTMLInputElement => {
			const inp = el('input', 'vo-remmina-input');
			inp.type = type;
			inp.value = value;
			inp.placeholder = placeholder;
			return inp;
		};
		const makeSelect = (options: Array<[string, string]>, value: string): HTMLSelectElement => {
			const sel = el('select', 'vo-remmina-select');
			for (const [val, label] of options) {
				const opt = el('option', '', label);
				opt.value = val;
				if (val === value) opt.selected = true;
				sel.appendChild(opt);
			}
			return sel;
		};
		const addField = (grid: HTMLElement, label: string, control: HTMLElement): void => {
			grid.append(el('label', 'vo-remmina-label', label), control);
		};

		const nameInput = makeInput(draft.name, 'Connection name');
		const groupInput = makeInput(draft.group, 'Optional group');
		const protoSelect = makeSelect(
			[
				['RDP', 'RDP - Remote Desktop Protocol'],
				['VNC', 'VNC - Virtual Network Computing'],
				['SSH', 'SSH - Secure Shell'],
				['SPICE', 'SPICE - Simple Protocol for Independent Computing Environments'],
				['WWW', 'WWW - Web Browser'],
			],
			draft.protocol
		);
		const labelsInput = makeInput(draft.labels, 'Comma-separated labels');

		addField(topGrid, 'Name', nameInput);
		addField(topGrid, 'Group', groupInput);
		addField(topGrid, 'Protocol', protoSelect);
		addField(topGrid, 'Labels', labelsInput);
		body.appendChild(topGrid);

		// GTK3 Notebook: Basic / Advanced / SSH Tunnel
		const notebook = el('div', 'vo-remmina-notebook');
		const tabBar = el('div', 'vo-remmina-notebook-tabs');
		const pageBasic = el('div', 'vo-remmina-notebook-page');
		const pageAdv = el('div', 'vo-remmina-notebook-page');
		const pageSsh = el('div', 'vo-remmina-notebook-page');
		pageAdv.style.display = 'none';
		pageSsh.style.display = 'none';

		const tabsMeta: Array<{ label: string; page: HTMLElement }> = [
			{ label: 'Basic', page: pageBasic },
			{ label: 'Advanced', page: pageAdv },
			{ label: 'SSH Tunnel', page: pageSsh },
		];
		const tabButtons: HTMLButtonElement[] = [];
		tabsMeta.forEach((t, idx) => {
			const btn = el('button', 'vo-remmina-notebook-tab' + (idx === 0 ? ' is-active' : ''), t.label);
			btn.type = 'button';
			btn.addEventListener('click', () => {
				tabButtons.forEach((b, i) => b.classList.toggle('is-active', i === idx));
				tabsMeta.forEach((m, i) => {
					m.page.style.display = i === idx ? 'flex' : 'none';
				});
			});
			tabButtons.push(btn);
			tabBar.appendChild(btn);
		});

		// Basic tab
		const basicGrid = el('div', 'vo-remmina-form-grid');
		const serverInput = makeInput(draft.server, 'host[:port] or ws://...');
		const userInput = makeInput(draft.username, 'Username');
		const passInput = makeInput(draft.password, 'Password', 'password');
		const domainInput = makeInput(draft.domain, 'Optional domain');

		const resRow = el('div', 'vo-remmina-input-row');
		const resModeSelect = makeSelect(
			[
				['client', 'Use client resolution'],
				['custom', 'Custom'],
			],
			draft.resolutionMode
		);
		const resW = makeInput(String(draft.resolutionWidth), 'Width', 'number');
		resW.style.width = '76px';
		const resH = makeInput(String(draft.resolutionHeight), 'Height', 'number');
		resH.style.width = '76px';
		const syncResDisabled = (): void => {
			const isCustom = resModeSelect.value === 'custom';
			resW.disabled = !isCustom;
			resH.disabled = !isCustom;
		};
		resModeSelect.addEventListener('change', syncResDisabled);
		syncResDisabled();
		resRow.append(resModeSelect, resW, el('span', 'vo-remmina-muted', 'x'), resH);

		const depthSelect = makeSelect(
			[
				['32', 'True color (32 bpp)'],
				['24', 'True color (24 bpp)'],
				['16', 'High color (16 bpp)'],
				['8', '256 colors (8 bpp)'],
			],
			String(draft.colorDepth)
		);
		const qualitySelect = makeSelect(
			[
				['0', 'Poor (fastest)'],
				['1', 'Medium'],
				['2', 'Good'],
				['9', 'Best (slowest)'],
			],
			String(draft.quality)
		);
		const soundSelect = makeSelect(
			[
				['off', 'Off'],
				['local', 'Local'],
				['remote', 'Remote'],
			],
			draft.sound
		);

		addField(basicGrid, 'Server', serverInput);
		addField(basicGrid, 'Username', userInput);
		addField(basicGrid, 'User password', passInput);
		addField(basicGrid, 'Domain', domainInput);
		addField(basicGrid, 'Resolution', resRow);
		addField(basicGrid, 'Color depth', depthSelect);
		addField(basicGrid, 'Quality', qualitySelect);
		addField(basicGrid, 'Sound', soundSelect);
		pageBasic.appendChild(basicGrid);

		// Advanced tab
		const advGrid = el('div', 'vo-remmina-form-grid');
		const secSelect = makeSelect(
			[
				['negotiate', 'Negotiate'],
				['tls', 'TLS protocol security'],
				['nla', 'NLA protocol security'],
				['rdp', 'RDP protocol security'],
			],
			draft.security
		);
		const shareInput = makeInput(draft.shareFolder, '/home/user/Public');
		addField(advGrid, 'Security', secSelect);
		addField(advGrid, 'Share folder', shareInput);

		const makeCheckbox = (label: string, checked: boolean): { row: HTMLLabelElement; input: HTMLInputElement } => {
			const row = el('label', 'vo-remmina-check-row');
			const input = el('input');
			input.type = 'checkbox';
			input.checked = checked;
			row.append(input, document.createTextNode(label));
			return { row, input };
		};
		const clipCheck = makeCheckbox('Disable clipboard sync', draft.disableClipboard);
		const consoleCheck = makeCheckbox('Attach to console', draft.console);
		const viewOnlyCheck = makeCheckbox('View only', draft.viewOnly);
		const scaleCheck = makeCheckbox('Scale display to window', draft.scale);
		pageAdv.append(advGrid, clipCheck.row, consoleCheck.row, viewOnlyCheck.row, scaleCheck.row);

		// SSH Tunnel tab
		const sshEnableCheck = makeCheckbox('Enable SSH tunnel', draft.sshTunnelEnabled);
		const sshGrid = el('div', 'vo-remmina-form-grid');
		const sshTargetSelect = makeSelect(
			[
				['same', 'Same server at port 22'],
				['custom', 'Custom'],
			],
			draft.sshTunnelServer ? 'custom' : 'same'
		);
		const sshServerInput = makeInput(draft.sshTunnelServer, 'bastion.example.com:22');
		const sshUserInput = makeInput(draft.sshTunnelUsername, 'SSH username');
		const sshAuthSelect = makeSelect(
			[
				['password', 'Password'],
				['identity', 'SSH identity file'],
				['auto', 'Public key (automatic)'],
			],
			draft.sshTunnelAuth
		);
		const sshKeyInput = makeInput(draft.sshTunnelPrivateKey, '/home/user/.ssh/id_ed25519');
		const syncSshDisabled = (): void => {
			const en = sshEnableCheck.input.checked;
			sshTargetSelect.disabled = !en;
			sshServerInput.disabled = !en || sshTargetSelect.value === 'same';
			sshUserInput.disabled = !en;
			sshAuthSelect.disabled = !en;
			sshKeyInput.disabled = !en || sshAuthSelect.value !== 'identity';
		};
		sshEnableCheck.input.addEventListener('change', syncSshDisabled);
		sshTargetSelect.addEventListener('change', syncSshDisabled);
		sshAuthSelect.addEventListener('change', syncSshDisabled);
		syncSshDisabled();

		addField(sshGrid, 'Tunnel server', sshTargetSelect);
		addField(sshGrid, 'Custom host', sshServerInput);
		addField(sshGrid, 'SSH Username', sshUserInput);
		addField(sshGrid, 'Auth type', sshAuthSelect);
		addField(sshGrid, 'Identity file', sshKeyInput);
		pageSsh.append(sshEnableCheck.row, sshGrid);

		notebook.append(tabBar, pageBasic, pageAdv, pageSsh);
		body.appendChild(notebook);

		const collectPatch = (): Partial<RemminaProfile> => ({
			name: nameInput.value.trim() || serverInput.value.trim() || 'New Connection',
			group: groupInput.value.trim(),
			protocol: normalizeProtocol(protoSelect.value, 'RDP'),
			labels: labelsInput.value.trim(),
			server: serverInput.value.trim(),
			username: userInput.value.trim(),
			password: passInput.value,
			domain: domainInput.value.trim(),
			resolutionMode: resModeSelect.value === 'custom' ? 'custom' : 'client',
			resolutionWidth: parseIntClamped(resW.value, 1280, 320, 7680),
			resolutionHeight: parseIntClamped(resH.value, 720, 240, 4320),
			colorDepth: Number.parseInt(depthSelect.value, 10) as 8 | 16 | 24 | 32,
			quality: Number.parseInt(qualitySelect.value, 10) as 0 | 1 | 2 | 9,
			sound: soundSelect.value as RemminaSoundMode,
			security: secSelect.value as RemminaSecurityMode,
			shareFolder: shareInput.value.trim(),
			disableClipboard: clipCheck.input.checked,
			console: consoleCheck.input.checked,
			viewOnly: viewOnlyCheck.input.checked,
			scale: scaleCheck.input.checked,
			sshTunnelEnabled: sshEnableCheck.input.checked,
			sshTunnelServer: sshTargetSelect.value === 'custom' ? sshServerInput.value.trim() : '',
			sshTunnelUsername: sshUserInput.value.trim(),
			sshTunnelAuth: sshAuthSelect.value as RemminaSshAuthType,
			sshTunnelPrivateKey: sshKeyInput.value.trim(),
		});

		const saveAction = async (connectAfter: boolean): Promise<void> => {
			const patch = collectPatch();
			let saved: RemminaProfile | null;
			if (isNew) {
				saved = await store.create(patch);
			} else {
				saved = await store.update(draft.id, patch);
			}
			closeModal();
			if (saved) {
				selectedId = saved.id;
				renderProfiles();
				if (connectAfter) connectProfile(saved);
			}
		};

		const cancelBtn = el('button', 'vo-remmina-btn', 'Cancel');
		cancelBtn.type = 'button';
		cancelBtn.addEventListener('click', closeModal);

		const saveBtn = el('button', 'vo-remmina-btn', 'Save');
		saveBtn.type = 'button';
		saveBtn.addEventListener('click', () => void saveAction(false));

		const saveConnectBtn = el('button', 'vo-remmina-btn is-primary', 'Save and Connect');
		saveConnectBtn.type = 'button';
		saveConnectBtn.addEventListener('click', () => void saveAction(true));

		footer.append(cancelBtn, saveBtn, saveConnectBtn);
		dialog.append(header, body, footer);
		backdrop.appendChild(dialog);
		rootEl.appendChild(backdrop);
		activeModalEl = backdrop;
		nameInput.focus();
	};

	// ---- Preferences Dialog ----
	const openPreferencesDialog = (): void => {
		closeModal();
		const backdrop = el('div', 'vo-remmina-modal-backdrop');
		const dialog = el('div', 'vo-remmina-dialog');
		const header = el('div', 'vo-remmina-dialog-header', 'Remmina Preferences');
		const body = el('div', 'vo-remmina-dialog-body');
		const footer = el('div', 'vo-remmina-dialog-footer');

		const grid = el('div', 'vo-remmina-form-grid');
		const relayInput = el('input', 'vo-remmina-input');
		relayInput.value = prefs.wispRelayUrl;
		const defW = el('input', 'vo-remmina-input');
		defW.type = 'number';
		defW.value = String(prefs.defaultResolutionWidth);
		const defH = el('input', 'vo-remmina-input');
		defH.type = 'number';
		defH.value = String(prefs.defaultResolutionHeight);
		const resRow = el('div', 'vo-remmina-input-row');
		resRow.append(defW, el('span', 'vo-remmina-muted', 'x'), defH);

		grid.append(
			el('label', 'vo-remmina-label', 'Wisp Relay URL'),
			relayInput,
			el('label', 'vo-remmina-label', 'Default Resolution'),
			resRow
		);

		const grabRow = el('label', 'vo-remmina-check-row');
		const grabCheck = el('input');
		grabCheck.type = 'checkbox';
		grabCheck.checked = prefs.autoGrabKeyboard;
		grabRow.append(grabCheck, document.createTextNode('Automatically grab keyboard on connect'));

		const scaleRow = el('label', 'vo-remmina-check-row');
		const scaleCheck = el('input');
		scaleCheck.type = 'checkbox';
		scaleCheck.checked = prefs.defaultScale;
		scaleRow.append(scaleCheck, document.createTextNode('Scale remote display to fit window by default'));

		body.append(grid, grabRow, scaleRow);

		const cancelBtn = el('button', 'vo-remmina-btn', 'Cancel');
		cancelBtn.type = 'button';
		cancelBtn.addEventListener('click', closeModal);

		const okBtn = el('button', 'vo-remmina-btn is-primary', 'Save');
		okBtn.type = 'button';
		okBtn.addEventListener('click', () => {
			prefs = {
				wispRelayUrl: relayInput.value.trim() || DEFAULT_WISP_RELAY,
				defaultResolutionWidth: parseIntClamped(defW.value, 1280, 320, 7680),
				defaultResolutionHeight: parseIntClamped(defH.value, 720, 240, 4320),
				autoGrabKeyboard: grabCheck.checked,
				defaultScale: scaleCheck.checked,
			};
			savePreferences(prefs);
			closeModal();
			renderProfiles();
		});

		footer.append(cancelBtn, okBtn);
		dialog.append(header, body, footer);
		backdrop.appendChild(dialog);
		rootEl.appendChild(backdrop);
		activeModalEl = backdrop;
	};

	// ---- Import Dialog ----
	const openImportDialog = (): void => {
		closeModal();
		const backdrop = el('div', 'vo-remmina-modal-backdrop');
		const dialog = el('div', 'vo-remmina-dialog');
		const header = el('div', 'vo-remmina-dialog-header', 'Import Connection Profile');
		const body = el('div', 'vo-remmina-dialog-body');
		const footer = el('div', 'vo-remmina-dialog-footer');

		const fileInput = el('input');
		fileInput.type = 'file';
		fileInput.accept = '.remmina,.rdp,.vv,.ini';

		const textarea = el('textarea', 'vo-remmina-textarea');
		textarea.placeholder = 'Paste .remmina, .rdp, or .vv file contents here, or choose a file above...';
		let chosenName = '';

		fileInput.addEventListener('change', () => {
			const f = fileInput.files?.[0];
			if (!f) return;
			chosenName = f.name;
			void f.text().then((txt) => {
				textarea.value = txt;
			});
		});

		body.append(
			el('div', 'vo-remmina-muted', 'Select a .remmina, .rdp, or .vv file, or paste its contents:'),
			fileInput,
			textarea
		);

		const cancelBtn = el('button', 'vo-remmina-btn', 'Cancel');
		cancelBtn.type = 'button';
		cancelBtn.addEventListener('click', closeModal);

		const importBtn = el('button', 'vo-remmina-btn is-primary', 'Import');
		importBtn.type = 'button';
		importBtn.addEventListener('click', () => {
			const txt = textarea.value.trim();
			if (!txt) return;
			void store.importText(txt, chosenName).then((p) => {
				selectedId = p.id;
				closeModal();
				renderProfiles();
			});
		});

		footer.append(cancelBtn, importBtn);
		dialog.append(header, body, footer);
		backdrop.appendChild(dialog);
		rootEl.appendChild(backdrop);
		activeModalEl = backdrop;
	};

	const exportProfiles = (): void => {
		const selected = selectedId ? store.get(selectedId) : undefined;
		const content = selected ? serializeRemminaIni(selected) : store.exportAllIni();
		const filename = selected ? selected.filename : 'remmina-profiles.remmina';
		const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
		const url = URL.createObjectURL(blob);
		const a = el('a');
		a.href = url;
		a.download = filename;
		a.click();
		URL.revokeObjectURL(url);
	};

	// ---- About Dialog ----
	const openAboutDialog = (): void => {
		closeModal();
		const backdrop = el('div', 'vo-remmina-modal-backdrop');
		const dialog = el('div', 'vo-remmina-dialog');
		dialog.style.maxWidth = '400px';
		const header = el('div', 'vo-remmina-dialog-header', 'About Remmina');
		const body = el('div', 'vo-remmina-dialog-body');
		body.style.alignItems = 'center';
		body.style.textAlign = 'center';

		const img = el('img');
		img.src = REMMINA_ICON_DATA_URI;
		img.width = 56;
		img.height = 56;
		body.append(
			img,
			el('div', 'vo-remmina-empty-title', 'Remmina'),
			el('div', 'vo-remmina-muted', 'Version 1.4.35 (vibeOS GTK3 Arc-Dark)'),
			el(
				'div',
				'',
				'The GTK+ Remote Desktop Client supporting VNC (RFB 3.8), SSH, RDP, SPICE, and WWW.'
			),
			el('div', 'vo-remmina-muted', 'Licensed under GPL-2.0-or-later')
		);

		const footer = el('div', 'vo-remmina-dialog-footer');
		const okBtn = el('button', 'vo-remmina-btn is-primary', 'Close');
		okBtn.type = 'button';
		okBtn.addEventListener('click', closeModal);
		footer.appendChild(okBtn);

		dialog.append(header, body, footer);
		backdrop.appendChild(dialog);
		rootEl.appendChild(backdrop);
		activeModalEl = backdrop;
	};

	const handleInitialTarget = async (target: string): Promise<void> => {
		const trimmed = target.trim();
		if (!trimmed) return;
		if (/\.(remmina|rdp|vv)$/i.test(trimmed)) {
			try {
				const { getKernel } = await import('./kernel');
				const kernel = await getKernel();
				const text = await kernel.fs.readFile(trimmed);
				const name = trimmed.split('/').pop() ?? trimmed;
				const imported = await store.importText(text, name);
				selectedId = imported.id;
				renderProfiles();
				connectProfile(imported);
				return;
			} catch {
				// Fall through to quick-connect if path cannot be read.
			}
		}
		const parsed = parseQuickConnect(trimmed, 'RDP');
		qcProtoSelect.value = parsed.protocol;
		qcInput.value = trimmed;
		quickConnect(trimmed, parsed.protocol);
	};

	mainWin = desktop.openWindow({
		title: 'Remmina Remote Desktop Client',
		appId: 'remmina',
		icon: REMMINA_ICON_DATA_URI,
		width: 780,
		height: 500,
		minWidth: 560,
		minHeight: 360,
		position: 'center',
		render: (win) => {
			rootEl = el('div', 'vo-remmina-root');

			// 1. Top Action & Quick Connect Bar
			const toolbar = el('div', 'vo-remmina-toolbar');

			const newBtn = el('button', 'vo-remmina-icon-btn');
			newBtn.type = 'button';
			newBtn.title = 'Create a new connection profile (Ctrl+N)';
			newBtn.appendChild(svgIcon(ICONS.plus, 15));
			newBtn.addEventListener('click', () => openProfileEditor());

			const qcWrap = el('div', 'vo-remmina-quickconnect');
			qcProtoSelect = el('select', 'vo-remmina-qc-proto');
			for (const proto of ['RDP', 'VNC', 'SSH', 'SPICE', 'WWW'] as const) {
				const opt = el('option', '', proto);
				opt.value = proto;
				qcProtoSelect.appendChild(opt);
			}
			qcInput = el('input', 'vo-remmina-qc-input');
			qcInput.type = 'text';
			qcInput.placeholder = 'Server name or IP address';
			qcInput.addEventListener('keydown', (ev) => {
				if (ev.key === 'Enter') {
					ev.preventDefault();
					quickConnect(qcInput.value);
				}
			});
			const qcGoBtn = el('button', 'vo-remmina-qc-go');
			qcGoBtn.type = 'button';
			qcGoBtn.title = 'Quick Connect';
			qcGoBtn.appendChild(svgIcon(ICONS.play, 12));
			qcGoBtn.addEventListener('click', () => quickConnect(qcInput.value));
			qcWrap.append(qcProtoSelect, qcInput, qcGoBtn);

			filterToggleBtn = el('button', 'vo-remmina-icon-btn');
			filterToggleBtn.type = 'button';
			filterToggleBtn.title = 'Filter connection profiles (Ctrl+F)';
			filterToggleBtn.appendChild(svgIcon(ICONS.search, 14));
			filterToggleBtn.addEventListener('click', () => {
				filterOpen = !filterOpen;
				filterBarEl.classList.toggle('is-hidden', !filterOpen);
				filterToggleBtn.classList.toggle('is-active', filterOpen);
				if (filterOpen) {
					filterInputEl.focus();
				} else {
					filterQuery = '';
					filterInputEl.value = '';
					renderProfiles();
				}
			});

			viewToggleBtn = el('button', 'vo-remmina-icon-btn');
			viewToggleBtn.type = 'button';
			viewToggleBtn.title = 'Switch between List and Tree view';
			viewToggleBtn.appendChild(svgIcon(ICONS.list, 14));
			viewToggleBtn.addEventListener('click', () => {
				viewMode = viewMode === 'list' ? 'tree' : 'list';
				viewToggleBtn.innerHTML = '';
				viewToggleBtn.appendChild(svgIcon(viewMode === 'list' ? ICONS.list : ICONS.tree, 14));
				viewToggleBtn.classList.toggle('is-active', viewMode === 'tree');
				renderProfiles();
			});

			const menuBtn = el('button', 'vo-remmina-icon-btn');
			menuBtn.type = 'button';
			menuBtn.title = 'Main menu';
			menuBtn.appendChild(svgIcon(ICONS.menu, 14));
			menuBtn.addEventListener('click', () => openHamburgerMenu(menuBtn));

			toolbar.append(
				newBtn,
				el('div', 'vo-remmina-toolbar-sep'),
				qcWrap,
				el('div', 'vo-remmina-toolbar-sep'),
				filterToggleBtn,
				viewToggleBtn,
				menuBtn
			);

			// 2. Inline Filter Bar
			filterBarEl = el('div', 'vo-remmina-filterbar is-hidden');
			filterInputEl = el('input', 'vo-remmina-filter-input');
			filterInputEl.type = 'search';
			filterInputEl.placeholder = 'Filter by name, group, protocol, server, or label...';
			filterInputEl.addEventListener('input', () => {
				filterQuery = filterInputEl.value;
				renderProfiles();
			});
			filterBarEl.appendChild(filterInputEl);

			// 3. Profiles TreeView Table
			const treeWrap = el('div', 'vo-remmina-tree-wrap');
			tableEl = el('table', 'vo-remmina-table');
			const thead = el('thead');
			const headerRow = el('tr');
			const columns: Array<{ key: SortColumn; label: string; width: string }> = [
				{ key: 'name', label: 'Name', width: '26%' },
				{ key: 'group', label: 'Group', width: '16%' },
				{ key: 'protocol', label: 'Protocol', width: '12%' },
				{ key: 'server', label: 'Server', width: '26%' },
				{ key: 'lastUsed', label: 'Last Used', width: '20%' },
			];

			const thMap = new Map<SortColumn, HTMLTableCellElement>();
			const updateHeaderIndicators = (): void => {
				for (const col of columns) {
					const th = thMap.get(col.key)!;
					th.innerHTML = '';
					th.appendChild(document.createTextNode(col.label));
					if (sortCol === col.key) {
						th.appendChild(el('span', 'vo-remmina-sort-ind', sortAsc ? '^' : 'v'));
					}
				}
			};

			for (const col of columns) {
				const th = el('th');
				th.style.width = col.width;
				th.addEventListener('click', () => {
					if (sortCol === col.key) sortAsc = !sortAsc;
					else {
						sortCol = col.key;
						sortAsc = true;
					}
					updateHeaderIndicators();
					renderProfiles();
				});
				thMap.set(col.key, th);
				headerRow.appendChild(th);
			}
			updateHeaderIndicators();
			thead.appendChild(headerRow);

			tbodyEl = el('tbody');
			tableEl.append(thead, tbodyEl);

			emptyEl = el('div', 'vo-remmina-empty');
			emptyEl.style.display = 'none';
			treeWrap.append(tableEl, emptyEl);

			// 4. Status Bar
			const statusBar = el('div', 'vo-remmina-statusbar');
			statusLeftEl = el('span', '', 'Total 0 items');
			statusRightEl = el('span', '', '');
			statusBar.append(statusLeftEl, statusRightEl);

			rootEl.append(toolbar, filterBarEl, treeWrap, statusBar);
			win.content.appendChild(rootEl);

			const onDocPointerDown = (ev: PointerEvent): void => {
				if (activeMenuEl && !activeMenuEl.contains(ev.target as Node)) {
					dismissMenu();
				}
			};
			const onKeyDown = (ev: KeyboardEvent): void => {
				if (ev.ctrlKey && ev.key.toLowerCase() === 'n') {
					ev.preventDefault();
					openProfileEditor();
				} else if (ev.ctrlKey && ev.key.toLowerCase() === 'f') {
					ev.preventDefault();
					if (!filterOpen) filterToggleBtn.click();
					else filterInputEl.focus();
				} else if (ev.key === 'Escape') {
					dismissMenu();
					closeModal();
				} else if (
					ev.key === 'Enter' &&
					selectedId &&
					!activeModalEl &&
					document.activeElement !== qcInput &&
					document.activeElement !== filterInputEl
				) {
					const found = store.get(selectedId);
					if (found) connectProfile(found);
				}
			};

			document.addEventListener('pointerdown', onDocPointerDown, true);
			rootEl.addEventListener('keydown', onKeyDown);

			void store.load(true).then(() => {
				renderProfiles();
				if (initialTarget) {
					void handleInitialTarget(initialTarget);
				}
			});

			return () => {
				document.removeEventListener('pointerdown', onDocPointerDown, true);
				rootEl.removeEventListener('keydown', onKeyDown);
				dismissMenu();
				closeModal();
				sessionManager.disposeAll();
			};
		},
	});

	return mainWin;
};

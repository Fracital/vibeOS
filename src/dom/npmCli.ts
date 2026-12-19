// Full npm, npx, claude, and opencode CLI host binaries for the vibeOS kernel.
// Runs as streaming host binaries on Dusk's ProcessManager, backed by the guest
// OPFS filesystem and Nova LibCurl over Wisp for registry access.
import type { BootReplResult, FSBackend } from '@nightnetwork/dusk';
import type { GuestVfs } from './guestVfs';

const normalizePath = (value: string): string => {
	const parts: string[] = [];
	for (const part of value.split('/')) {
		if (!part || part === '.') continue;
		if (part === '..') parts.pop();
		else parts.push(part);
	}
	return '/' + parts.join('/');
};

type ProcessManager = BootReplResult['processManager'];
type DuskProcessHandle = Awaited<ReturnType<ProcessManager['spawn']>>;
type StreamingContext = Parameters<Parameters<ProcessManager['registerStreamingHostBinary']>[1]>[0];

export interface RegistryResponse {
	status: number;
	statusText?: string;
	headers?: Record<string, string>;
	body: string;
}

export interface NpmFetcher {
	fetchText(url: string): Promise<RegistryResponse>;
	fetchBytes(url: string): Promise<Uint8Array>;
}

export interface PackageJson {
	name?: string;
	version?: string;
	description?: string;
	main?: string;
	module?: string;
	bin?: string | Record<string, string>;
	scripts?: Record<string, string>;
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
	optionalDependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
	keywords?: string[];
	author?: string | { name?: string; email?: string; url?: string };
	license?: string;
	homepage?: string;
	repository?: string | { type?: string; url?: string };
	dist?: { tarball?: string; shasum?: string; integrity?: string; unpackedSize?: number };
	[key: string]: unknown;
}

export interface Packument {
	name: string;
	description?: string;
	'dist-tags'?: Record<string, string>;
	versions?: Record<string, PackageJson>;
	time?: Record<string, string>;
	maintainers?: Array<{ name?: string; email?: string }>;
	keywords?: string[];
	license?: string;
	homepage?: string;
	repository?: string | { type?: string; url?: string };
}

export interface ParsedPackageSpec {
	name: string;
	version: string;
	hasExplicitVersion: boolean;
}

export interface TarEntry {
	name: string;
	mode: number;
	size: number;
	type: 'file' | 'dir' | 'symlink' | 'other';
	linkname?: string;
	data: Uint8Array;
}

export const NPM_CLI_VERSION = '10.9.2';
const DEFAULT_REGISTRY = 'https://registry.npmjs.org';
const DEFAULT_HOME = '/home/user';
const DEFAULT_CWD = '/home/user/workspace';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

// --- Path and filesystem helpers ---

const joinPath = (...parts: string[]): string => normalizePath(parts.filter(Boolean).join('/'));

const dirname = (p: string): string => {
	const norm = normalizePath(p);
	const idx = norm.lastIndexOf('/');
	return idx <= 0 ? '/' : norm.slice(0, idx);
};

const basename = (p: string): string => {
	const norm = normalizePath(p);
	const idx = norm.lastIndexOf('/');
	return idx < 0 ? norm : norm.slice(idx + 1);
};

const resolveFrom = (cwd: string, target: string): string =>
	target.startsWith('/') ? normalizePath(target) : joinPath(cwd, target);

const homeDir = (env: Record<string, string>): string => normalizePath(env.HOME || DEFAULT_HOME);

const globalPrefix = (env: Record<string, string>): string =>
	normalizePath(env.NPM_CONFIG_PREFIX || env.npm_config_prefix || joinPath(homeDir(env), '.npm-global'));

const npmCacheRoot = (env: Record<string, string>): string =>
	normalizePath(env.NPM_CONFIG_CACHE || env.npm_config_cache || joinPath(homeDir(env), '.npm'));

const exists = async (fs: FSBackend, p: string): Promise<boolean> => {
	try {
		return await fs.exists(p);
	} catch {
		return false;
	}
};

const readJson = async <T = Record<string, unknown>>(fs: FSBackend, p: string): Promise<T | null> => {
	if (!(await exists(fs, p))) return null;
	const text = await fs.readFile(p);
	return JSON.parse(text) as T;
};

const writeJson = async (fs: FSBackend, p: string, data: unknown): Promise<void> => {
	await fs.mkdir(dirname(p), { recursive: true });
	await fs.writeFile(p, JSON.stringify(data, null, 2) + '\n');
};

const rmRecursive = async (fs: FSBackend, p: string): Promise<void> => {
	if (!(await exists(fs, p))) return;
	try {
		const st = await fs.stat(p);
		if (st.isDirectory) {
			const entries = await fs.readdir(p);
			for (const entry of entries) {
				await rmRecursive(fs, joinPath(p, entry));
			}
		}
	} catch {
		// Ignore stat errors for dangling symlinks and try direct removal.
	}
	try {
		await fs.rm(p);
	} catch {
		// Ignore missing entries during cleanup.
	}
};

const findProjectRoot = async (fs: FSBackend, cwd: string): Promise<string> => {
	let dir = normalizePath(cwd || DEFAULT_CWD);
	for (;;) {
		if (await exists(fs, joinPath(dir, 'package.json'))) return dir;
		if (dir === '/') return normalizePath(cwd || DEFAULT_CWD);
		dir = dirname(dir);
	}
};

// --- Package spec & semver helpers ---

export const parsePackageSpec = (raw: string): ParsedPackageSpec => {
	const spec = raw.trim();
	if (spec.startsWith('@')) {
		const slash = spec.indexOf('/');
		if (slash < 0) return { name: spec, version: 'latest', hasExplicitVersion: false };
		const at = spec.indexOf('@', slash + 1);
		if (at < 0) return { name: spec, version: 'latest', hasExplicitVersion: false };
		const ver = spec.slice(at + 1).trim();
		return {
			name: spec.slice(0, at),
			version: ver || 'latest',
			hasExplicitVersion: ver.length > 0,
		};
	}
	const at = spec.indexOf('@');
	if (at < 0) return { name: spec, version: 'latest', hasExplicitVersion: false };
	const ver = spec.slice(at + 1).trim();
	return {
		name: spec.slice(0, at),
		version: ver || 'latest',
		hasExplicitVersion: ver.length > 0,
	};
};

export const encodeRegistryPackage = (name: string): string =>
	name.startsWith('@') ? '@' + encodeURIComponent(name.slice(1)) : encodeURIComponent(name);

const unscopedName = (name: string): string => {
	const slash = name.lastIndexOf('/');
	return slash >= 0 ? name.slice(slash + 1) : name;
};

interface Semver {
	major: number;
	minor: number;
	patch: number;
	prerelease: string[];
}

export const parseSemver = (value: string): Semver | null => {
	const cleaned = value.trim().replace(/^v/i, '').split('+')[0];
	const dash = cleaned.indexOf('-');
	const core = dash >= 0 ? cleaned.slice(0, dash) : cleaned;
	const pre = dash >= 0 ? cleaned.slice(dash + 1).split('.').filter(Boolean) : [];
	const parts = core.split('.');
	if (parts.length !== 3) return null;
	const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : NaN));
	if (nums.some((n) => !Number.isFinite(n))) return null;
	return { major: nums[0], minor: nums[1], patch: nums[2], prerelease: pre };
};

export const compareSemver = (a: Semver, b: Semver): number => {
	if (a.major !== b.major) return a.major - b.major;
	if (a.minor !== b.minor) return a.minor - b.minor;
	if (a.patch !== b.patch) return a.patch - b.patch;
	if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
	if (a.prerelease.length === 0) return 1;
	if (b.prerelease.length === 0) return -1;
	const len = Math.max(a.prerelease.length, b.prerelease.length);
	for (let i = 0; i < len; i++) {
		const pa = a.prerelease[i];
		const pb = b.prerelease[i];
		if (pa === undefined) return -1;
		if (pb === undefined) return 1;
		const na = /^\d+$/.test(pa) ? Number(pa) : null;
		const nb = /^\d+$/.test(pb) ? Number(pb) : null;
		if (na !== null && nb !== null) {
			if (na !== nb) return na - nb;
		} else if (na !== null) {
			return -1;
		} else if (nb !== null) {
			return 1;
		} else if (pa !== pb) {
			return pa < pb ? -1 : 1;
		}
	}
	return 0;
};

const parsePartialVersion = (raw: string): { major: number | null; minor: number | null; patch: number | null; prerelease: string[] } | null => {
	const cleaned = raw.trim().replace(/^v/i, '').split('+')[0];
	if (!cleaned || cleaned === '*' || cleaned === 'x' || cleaned === 'X') {
		return { major: null, minor: null, patch: null, prerelease: [] };
	}
	const dash = cleaned.indexOf('-');
	const core = dash >= 0 ? cleaned.slice(0, dash) : cleaned;
	const pre = dash >= 0 ? cleaned.slice(dash + 1).split('.').filter(Boolean) : [];
	const parts = core.split('.');
	if (parts.length > 3) return null;
	const parsePart = (p: string | undefined): number | null | undefined => {
		if (p === undefined || p === '' || p === '*' || p === 'x' || p === 'X') return null;
		if (/^\d+$/.test(p)) return Number(p);
		return undefined;
	};
	const major = parsePart(parts[0]);
	const minor = parsePart(parts[1]);
	const patch = parsePart(parts[2]);
	if (major === undefined || minor === undefined || patch === undefined) return null;
	return { major, minor, patch, prerelease: pre };
};

interface Comparator {
	op: '=' | '>' | '>=' | '<' | '<=';
	ver: Semver;
}

const expandToken = (token: string): Comparator[] | null => {
	const t = token.trim();
	if (!t || t === '*' || t === 'x' || t === 'X' || t === 'latest') return [];
	if (t.startsWith('^')) {
		const p = parsePartialVersion(t.slice(1));
		if (!p || p.major === null) return [];
		const min: Semver = { major: p.major, minor: p.minor ?? 0, patch: p.patch ?? 0, prerelease: p.prerelease };
		let upper: Semver;
		if (p.major > 0) upper = { major: p.major + 1, minor: 0, patch: 0, prerelease: [] };
		else if (p.minor !== null && p.minor > 0) upper = { major: 0, minor: p.minor + 1, patch: 0, prerelease: [] };
		else if (p.minor !== null && p.patch !== null) upper = { major: 0, minor: 0, patch: p.patch + 1, prerelease: [] };
		else if (p.minor !== null) upper = { major: 0, minor: p.minor + 1, patch: 0, prerelease: [] };
		else upper = { major: 1, minor: 0, patch: 0, prerelease: [] };
		return [
			{ op: '>=', ver: min },
			{ op: '<', ver: upper },
		];
	}
	if (t.startsWith('~')) {
		const p = parsePartialVersion(t.slice(1));
		if (!p || p.major === null) return [];
		const min: Semver = { major: p.major, minor: p.minor ?? 0, patch: p.patch ?? 0, prerelease: p.prerelease };
		const upper: Semver =
			p.minor === null
				? { major: p.major + 1, minor: 0, patch: 0, prerelease: [] }
				: { major: p.major, minor: p.minor + 1, patch: 0, prerelease: [] };
		return [
			{ op: '>=', ver: min },
			{ op: '<', ver: upper },
		];
	}
	const opMatch = /^(>=|<=|>|<|=)(.+)$/.exec(t);
	if (opMatch) {
		const op = opMatch[1] as Comparator['op'];
		const p = parsePartialVersion(opMatch[2]);
		if (!p || p.major === null) return [];
		const ver: Semver = { major: p.major, minor: p.minor ?? 0, patch: p.patch ?? 0, prerelease: p.prerelease };
		return [{ op, ver }];
	}
	const p = parsePartialVersion(t);
	if (!p) return null;
	if (p.major === null) return [];
	if (p.minor === null) {
		return [
			{ op: '>=', ver: { major: p.major, minor: 0, patch: 0, prerelease: [] } },
			{ op: '<', ver: { major: p.major + 1, minor: 0, patch: 0, prerelease: [] } },
		];
	}
	if (p.patch === null) {
		return [
			{ op: '>=', ver: { major: p.major, minor: p.minor, patch: 0, prerelease: [] } },
			{ op: '<', ver: { major: p.major, minor: p.minor + 1, patch: 0, prerelease: [] } },
		];
	}
	return [{ op: '=', ver: { major: p.major, minor: p.minor, patch: p.patch, prerelease: p.prerelease } }];
};

const matchesClause = (ver: Semver, clause: string): boolean => {
	const trimmed = clause.trim();
	if (!trimmed || trimmed === '*' || trimmed === 'x' || trimmed === 'X') {
		return ver.prerelease.length === 0;
	}
	const comparators: Comparator[] = [];
	const hyphen = /^(.+?)\s+-\s+(.+)$/.exec(trimmed);
	if (hyphen) {
		const lo = parsePartialVersion(hyphen[1]);
		const hi = parsePartialVersion(hyphen[2]);
		if (!lo || !hi || lo.major === null || hi.major === null) return false;
		comparators.push({ op: '>=', ver: { major: lo.major, minor: lo.minor ?? 0, patch: lo.patch ?? 0, prerelease: lo.prerelease } });
		if (hi.minor === null) {
			comparators.push({ op: '<', ver: { major: hi.major + 1, minor: 0, patch: 0, prerelease: [] } });
		} else if (hi.patch === null) {
			comparators.push({ op: '<', ver: { major: hi.major, minor: hi.minor + 1, patch: 0, prerelease: [] } });
		} else {
			comparators.push({ op: '<=', ver: { major: hi.major, minor: hi.minor, patch: hi.patch, prerelease: hi.prerelease } });
		}
	} else {
		const normalized = trimmed.replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1');
		for (const part of normalized.split(/\s+/).filter(Boolean)) {
			const expanded = expandToken(part);
			if (expanded === null) return false;
			comparators.push(...expanded);
		}
	}
	if (ver.prerelease.length > 0) {
		const allowed = comparators.some(
			(c) =>
				c.ver.prerelease.length > 0 &&
				c.ver.major === ver.major &&
				c.ver.minor === ver.minor &&
				c.ver.patch === ver.patch
		);
		if (!allowed) return false;
	}
	for (const c of comparators) {
		const cmp = compareSemver(ver, c.ver);
		if (c.op === '=' && cmp !== 0) return false;
		if (c.op === '>' && !(cmp > 0)) return false;
		if (c.op === '>=' && !(cmp >= 0)) return false;
		if (c.op === '<' && !(cmp < 0)) return false;
		if (c.op === '<=' && !(cmp <= 0)) return false;
	}
	return true;
};

export const satisfiesRange = (version: string, range: string): boolean => {
	const ver = parseSemver(version);
	if (!ver) return false;
	const clauses = range.split('||').map((c) => c.trim());
	return clauses.some((clause) => matchesClause(ver, clause));
};

const isJsBinTarget = (target: string): boolean => /\.(?:[cm]?js|ts)$/i.test(target.trim());

const isExeBinTarget = (target: string): boolean => /\.exe$/i.test(target.trim());

const hasOnlyNativeExeBin = (manifest: PackageJson | undefined): boolean => {
	if (!manifest) return false;
	const entries = getBinEntries(manifest);
	if (entries.length === 0) return false;
	return entries.every(([, target]) => isExeBinTarget(target)) && !entries.some(([, target]) => isJsBinTarget(target));
};

const hasJsBinEntry = (manifest: PackageJson | undefined): boolean => {
	if (!manifest) return false;
	return getBinEntries(manifest).some(([, target]) => isJsBinTarget(target));
};

export const resolveVersion = (packument: Packument, spec: string): string | null => {
	const versions = packument.versions ?? {};
	const distTags = packument['dist-tags'] ?? {};
	const trimmed = spec.trim() || 'latest';
	const isImplicitLatest = trimmed === '*' || trimmed === 'x' || trimmed === 'X' || trimmed === 'latest';
	let resolved: string | null = null;
	if (Object.prototype.hasOwnProperty.call(distTags, trimmed)) {
		const tagged = distTags[trimmed];
		if (tagged && versions[tagged]) resolved = tagged;
	}
	if (!resolved && versions[trimmed]) resolved = trimmed;
	if (!resolved && isImplicitLatest) {
		if (distTags.latest && versions[distTags.latest]) resolved = distTags.latest;
	}
	if (!resolved) {
		const matching: Array<{ raw: string; parsed: Semver }> = [];
		for (const raw of Object.keys(versions)) {
			const parsed = parseSemver(raw);
			if (!parsed) continue;
			if (satisfiesRange(raw, trimmed)) matching.push({ raw, parsed });
		}
		if (matching.length === 0) return null;
		matching.sort((a, b) => compareSemver(b.parsed, a.parsed));
		resolved = matching[0].raw;
	}
	// Packages such as @anthropic-ai/claude-code and opencode-ai switched their
	// `latest` release to a native `.exe` wrapper whose postinstall does not run
	// in the browser runtime; pick the newest pure-JS release instead.
	if (isImplicitLatest && hasOnlyNativeExeBin(versions[resolved])) {
		const stableJs: Array<{ raw: string; parsed: Semver }> = [];
		const preJs: Array<{ raw: string; parsed: Semver }> = [];
		for (const [raw, manifest] of Object.entries(versions)) {
			const parsed = parseSemver(raw);
			if (!parsed || !hasJsBinEntry(manifest)) continue;
			if (parsed.prerelease.length > 0) preJs.push({ raw, parsed });
			else stableJs.push({ raw, parsed });
		}
		const pool = stableJs.length > 0 ? stableJs : preJs;
		if (pool.length > 0) {
			pool.sort((a, b) => compareSemver(b.parsed, a.parsed));
			return pool[0].raw;
		}
	}
	return resolved;
};

// --- Gzip decompression & POSIX/USTAR/GNU/PAX tar parser ---

export const gunzip = async (compressed: Uint8Array): Promise<Uint8Array> => {
	if (compressed.length < 2 || compressed[0] !== 0x1f || compressed[1] !== 0x8b) {
		// Already uncompressed tar bytes.
		return compressed;
	}
	if (typeof DecompressionStream === 'undefined') {
		throw Error('DecompressionStream is unavailable in this runtime');
	}
	const ds = new DecompressionStream('gzip');
	const writer = ds.writable.getWriter();
	const writePromise = writer.write(new Uint8Array(compressed)).then(() => writer.close());
	const reader = ds.readable.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (value) {
			chunks.push(value);
			total += value.byteLength;
		}
	}
	await writePromise;
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
};

const readCString = (bytes: Uint8Array, start: number, length: number): string => {
	let end = start;
	const limit = Math.min(bytes.length, start + length);
	while (end < limit && bytes[end] !== 0) end++;
	return decoder.decode(bytes.subarray(start, end));
};

const readTarNumber = (bytes: Uint8Array, start: number, length: number): number => {
	if (start >= bytes.length) return 0;
	// GNU base-256 encoding when high bit is set.
	if ((bytes[start] & 0x80) !== 0) {
		let value = 0;
		for (let i = 1; i < length; i++) {
			value = value * 256 + bytes[start + i];
		}
		return value;
	}
	const text = readCString(bytes, start, length).trim();
	if (!text) return 0;
	const parsed = parseInt(text, 8);
	return Number.isFinite(parsed) ? parsed : 0;
};

const parsePaxRecords = (data: Uint8Array): Record<string, string> => {
	const text = decoder.decode(data);
	const records: Record<string, string> = {};
	let i = 0;
	while (i < text.length) {
		const space = text.indexOf(' ', i);
		if (space < 0) break;
		const len = Number(text.slice(i, space));
		if (!Number.isFinite(len) || len <= 0) break;
		const record = text.slice(space + 1, i + len).replace(/\n$/, '');
		const eq = record.indexOf('=');
		if (eq > 0) records[record.slice(0, eq)] = record.slice(eq + 1);
		i += len;
	}
	return records;
};

export const parseTar = (bytes: Uint8Array): TarEntry[] => {
	const entries: TarEntry[] = [];
	let offset = 0;
	let nextLongName: string | null = null;
	let nextLongLink: string | null = null;
	let nextPax: Record<string, string> | null = null;

	while (offset + 512 <= bytes.length) {
		let zero = true;
		for (let i = 0; i < 512; i++) {
			if (bytes[offset + i] !== 0) {
				zero = false;
				break;
			}
		}
		if (zero) break;

		const rawName = readCString(bytes, offset, 100);
		const mode = readTarNumber(bytes, offset + 100, 8);
		let size = readTarNumber(bytes, offset + 124, 12);
		const typeByte = bytes[offset + 156];
		const typeChar = typeByte === 0 ? '0' : String.fromCharCode(typeByte);
		const rawLink = readCString(bytes, offset + 157, 100);
		const prefix = readCString(bytes, offset + 345, 155);

		const dataStart = offset + 512;
		const dataEnd = Math.min(bytes.length, dataStart + size);
		const data = bytes.subarray(dataStart, dataEnd);
		const padded = Math.ceil(size / 512) * 512;
		offset = dataStart + padded;

		if (typeChar === 'L') {
			nextLongName = decoder.decode(data).replace(/\0+$/, '');
			continue;
		}
		if (typeChar === 'K') {
			nextLongLink = decoder.decode(data).replace(/\0+$/, '');
			continue;
		}
		if (typeChar === 'x') {
			nextPax = parsePaxRecords(data);
			continue;
		}
		if (typeChar === 'g') {
			continue;
		}

		let name = nextPax?.path ?? nextLongName ?? (prefix ? prefix + '/' + rawName : rawName);
		const linkname = nextPax?.linkpath ?? nextLongLink ?? rawLink;
		if (nextPax?.size) {
			const paxSize = Number(nextPax.size);
			if (Number.isFinite(paxSize)) size = paxSize;
		}
		nextLongName = null;
		nextLongLink = null;
		nextPax = null;

		name = name.replace(/^\.\//, '');
		const type: TarEntry['type'] =
			typeChar === '0'
				? 'file'
				: typeChar === '5'
					? 'dir'
					: typeChar === '2'
						? 'symlink'
						: 'other';
		entries.push({ name, mode, size, type, linkname, data });
	}
	return entries;
};

const stripFirstComponent = (entryName: string): string | null => {
	const cleaned = entryName.replace(/^\/+/, '').replace(/\/+$/, '');
	if (!cleaned) return null;
	const slash = cleaned.indexOf('/');
	const stripped = slash >= 0 ? cleaned.slice(slash + 1) : '';
	if (!stripped) return null;
	const segments = stripped.split('/');
	if (segments.some((s) => s === '' || s === '.' || s === '..' || s.includes('\0'))) return null;
	return segments.join('/');
};

export const extractTarball = async (
	tgzBytes: Uint8Array,
	destDir: string,
	fs: FSBackend,
	vfs?: GuestVfs
): Promise<number> => {
	const tarBytes = await gunzip(tgzBytes);
	const entries = parseTar(tarBytes);
	const createdDirs = new Set<string>();
	const ensureDir = async (dir: string): Promise<void> => {
		if (createdDirs.has(dir)) return;
		await fs.mkdir(dir, { recursive: true });
		createdDirs.add(dir);
	};
	await ensureDir(destDir);
	let count = 0;
	for (const entry of entries) {
		const rel = stripFirstComponent(entry.name);
		if (!rel) continue;
		const full = joinPath(destDir, rel);
		if (!full.startsWith(destDir + '/')) continue;
		if (entry.type === 'dir') {
			await ensureDir(full);
		} else if (entry.type === 'file') {
			await ensureDir(dirname(full));
			await fs.writeFileBytes(full, entry.data);
			if (vfs && (entry.mode & 0o111) !== 0) {
				await vfs.chmod(full, 0o755).catch(() => undefined);
			}
			count++;
		}
	}
	return count;
};

// --- Config (.npmrc) ---

const readNpmrc = async (fs: FSBackend, env: Record<string, string>): Promise<Record<string, string>> => {
	const config: Record<string, string> = {
		registry: DEFAULT_REGISTRY,
		cache: npmCacheRoot(env),
		prefix: globalPrefix(env),
	};
	const rcPath = joinPath(homeDir(env), '.npmrc');
	if (await exists(fs, rcPath)) {
		const text = await fs.readFile(rcPath);
		for (const rawLine of text.split(/\r?\n/)) {
			const line = rawLine.trim();
			if (!line || line.startsWith('#') || line.startsWith(';')) continue;
			const eq = line.indexOf('=');
			if (eq <= 0) continue;
			const key = line.slice(0, eq).trim();
			const val = line.slice(eq + 1).trim();
			config[key] = val;
		}
	}
	if (env.NPM_CONFIG_REGISTRY || env.npm_config_registry) {
		config.registry = env.NPM_CONFIG_REGISTRY || env.npm_config_registry;
	}
	return config;
};

const writeNpmrcEntry = async (
	fs: FSBackend,
	env: Record<string, string>,
	key: string,
	value: string | null
): Promise<void> => {
	const rcPath = joinPath(homeDir(env), '.npmrc');
	const lines: string[] = [];
	let replaced = false;
	if (await exists(fs, rcPath)) {
		const text = await fs.readFile(rcPath);
		for (const rawLine of text.split(/\r?\n/)) {
			const trimmed = rawLine.trim();
			const eq = trimmed.indexOf('=');
			if (eq > 0 && !trimmed.startsWith('#') && !trimmed.startsWith(';') && trimmed.slice(0, eq).trim() === key) {
				if (value !== null && !replaced) {
					lines.push(key + '=' + value);
					replaced = true;
				}
				continue;
			}
			if (rawLine.length > 0) lines.push(rawLine);
		}
	}
	if (value !== null && !replaced) lines.push(key + '=' + value);
	await fs.mkdir(dirname(rcPath), { recursive: true });
	await fs.writeFile(rcPath, lines.join('\n') + (lines.length ? '\n' : ''));
};

// --- Bin linking helpers ---

const getBinEntries = (pkg: PackageJson): Array<[string, string]> => {
	if (!pkg.bin) return [];
	if (typeof pkg.bin === 'string') {
		const name = pkg.name ? unscopedName(pkg.name) : '';
		return name ? [[name, pkg.bin]] : [];
	}
	return Object.entries(pkg.bin).filter(([, rel]) => typeof rel === 'string' && rel.length > 0);
};

const writeBinShim = async (
	fs: FSBackend,
	vfs: GuestVfs | undefined,
	binDir: string,
	binName: string,
	targetPath: string
): Promise<void> => {
	await fs.mkdir(binDir, { recursive: true });
	const shimPath = joinPath(binDir, binName);
	let shebang = '#!/usr/bin/env node';
	try {
		const head = (await fs.readFile(targetPath)).split('\n', 1)[0];
		if (head.startsWith('#!') && (head.includes('sh') || head.includes('bash'))) {
			shebang = '#!/bin/sh';
		}
	} catch {
		// Default to node shim.
	}
	const content =
		shebang === '#!/bin/sh'
			? `#!/bin/sh\nexec /bin/sh ${JSON.stringify(targetPath)} "$@"\n`
			: `#!/usr/bin/env node\nrequire(${JSON.stringify(targetPath)});\n`;
	await fs.writeFile(shimPath, content);
	if (vfs) {
		await vfs.chmod(shimPath, 0o755).catch(() => undefined);
		await vfs.chmod(targetPath, 0o755).catch(() => undefined);
	}
};

const linkPackageBins = async (
	fs: FSBackend,
	vfs: GuestVfs | undefined,
	pkgDir: string,
	binDir: string
): Promise<string[]> => {
	const pkg = await readJson<PackageJson>(fs, joinPath(pkgDir, 'package.json'));
	if (!pkg) return [];
	const linked: string[] = [];
	for (const [binName, rel] of getBinEntries(pkg)) {
		const target = joinPath(pkgDir, rel);
		if (await exists(fs, target)) {
			await writeBinShim(fs, vfs, binDir, binName, target);
			linked.push(binName);
		}
	}
	return linked;
};

// --- Direct registry installer ---

interface InstallResult {
	installed: Array<{ name: string; version: string; dir: string }>;
	totalPackages: number;
}

const createRegistryClient = (fetcher: NpmFetcher) => {
	const packumentCache = new Map<string, Packument>();
	return {
		clear(): void {
			packumentCache.clear();
		},
		async getPackument(registry: string, name: string): Promise<Packument> {
			const base = registry.replace(/\/+$/, '');
			const key = base + '/' + name;
			const cached = packumentCache.get(key);
			if (cached) return cached;
			const url = base + '/' + encodeRegistryPackage(name);
			const res = await fetcher.fetchText(url);
			if (res.status < 200 || res.status >= 300) {
				throw Error(`Registry returned HTTP ${res.status} for ${name}`);
			}
			const parsed = JSON.parse(res.body) as Packument;
			packumentCache.set(key, parsed);
			return parsed;
		},
		async fetchTarball(url: string): Promise<Uint8Array> {
			return fetcher.fetchBytes(url);
		},
	};
};

type RegistryClient = ReturnType<typeof createRegistryClient>;

const installPackagesDirect = async (
	fs: FSBackend,
	vfs: GuestVfs | undefined,
	client: RegistryClient,
	registry: string,
	installRoot: string,
	specs: ParsedPackageSpec[],
	options: {
		binDir: string;
		nodeModulesDir: string;
		force?: boolean;
		onProgress?: (msg: string) => Promise<void>;
		signal?: AbortSignal;
	}
): Promise<InstallResult> => {
	const { binDir, nodeModulesDir, force, onProgress, signal } = options;
	await fs.mkdir(nodeModulesDir, { recursive: true });
	const installedTop: Array<{ name: string; version: string; dir: string }> = [];
	const visited = new Set<string>();
	let totalPackages = 0;

	const installOne = async (spec: ParsedPackageSpec, isTopLevel: boolean, optional: boolean): Promise<void> => {
		if (signal?.aborted) throw Error('Aborted');
		const pkgDir = joinPath(nodeModulesDir, spec.name);
		const visitKey = spec.name + '@' + spec.version;
		if (visited.has(visitKey)) return;
		visited.add(visitKey);

		// Reuse already installed package if it satisfies the requested range.
		if (!force && (await exists(fs, joinPath(pkgDir, 'package.json')))) {
			try {
				const existing = await readJson<PackageJson>(fs, joinPath(pkgDir, 'package.json'));
				if (existing?.version && (spec.version === 'latest' || satisfiesRange(existing.version, spec.version))) {
					if (isTopLevel) {
						installedTop.push({ name: spec.name, version: existing.version, dir: pkgDir });
					}
					await linkPackageBins(fs, vfs, pkgDir, binDir);
					return;
				}
			} catch {
				// Fall through and reinstall.
			}
		}

		let packument: Packument;
		try {
			packument = await client.getPackument(registry, spec.name);
		} catch (error) {
			if (optional) return;
			throw error;
		}
		const resolvedVersion = resolveVersion(packument, spec.version);
		if (!resolvedVersion) {
			if (optional) return;
			throw Error(`No matching version found for ${spec.name}@${spec.version}`);
		}
		const meta = packument.versions?.[resolvedVersion];
		const tarballUrl = meta?.dist?.tarball;
		if (!tarballUrl) {
			if (optional) return;
			throw Error(`No tarball URL in registry metadata for ${spec.name}@${resolvedVersion}`);
		}

		if (isTopLevel && onProgress) {
			await onProgress(`Fetching ${spec.name}@${resolvedVersion}...\n`);
		}
		const tgz = await client.fetchTarball(tarballUrl);
		if (signal?.aborted) throw Error('Aborted');

		if (await exists(fs, pkgDir)) {
			await rmRecursive(fs, pkgDir);
		}
		await extractTarball(tgz, pkgDir, fs, vfs);
		totalPackages++;
		if (isTopLevel) {
			installedTop.push({ name: spec.name, version: resolvedVersion, dir: pkgDir });
		}
		await linkPackageBins(fs, vfs, pkgDir, binDir);

		// Install transitive dependencies with bounded concurrency.
		const deps: Array<{ spec: ParsedPackageSpec; optional: boolean }> = [];
		for (const [depName, depRange] of Object.entries(meta.dependencies ?? {})) {
			deps.push({ spec: { name: depName, version: depRange, hasExplicitVersion: true }, optional: false });
		}
		for (const [depName, depRange] of Object.entries(meta.optionalDependencies ?? {})) {
			if (!meta.dependencies?.[depName]) {
				deps.push({ spec: { name: depName, version: depRange, hasExplicitVersion: true }, optional: true });
			}
		}
		const concurrency = 6;
		for (let i = 0; i < deps.length; i += concurrency) {
			if (signal?.aborted) throw Error('Aborted');
			const batch = deps.slice(i, i + concurrency);
			await Promise.all(batch.map((d) => installOne(d.spec, false, d.optional)));
		}
	};

	for (const spec of specs) {
		await installOne(spec, true, false);
	}
	return { installed: installedTop, totalPackages };
};

// --- Process spawning helper for streaming child commands ---

const runStreamingChild = async (
	manager: ProcessManager,
	command: string,
	args: string[],
	context: StreamingContext,
	envOverride?: Record<string, string>,
	setChild?: (child: DuskProcessHandle | undefined) => void
): Promise<number> => {
	const child = await manager.spawn(command, args, {
		cwd: context.cwd,
		env: envOverride ?? context.env,
	});
	setChild?.(child);
	const stdinPump = context.stdin
		.pipeTo(
			new WritableStream({
				write: (bytes) => child.stdin.write(bytes),
				close: () => child.stdin.close(),
			})
		)
		.catch(() => undefined);
	const [status] = await Promise.all([
		child.exit,
		child.stdout.pipeTo(new WritableStream({ write: context.stdout })).catch(() => undefined),
		child.stderr.pipeTo(new WritableStream({ write: context.stderr })).catch(() => undefined),
	]);
	void stdinPump;
	setChild?.(undefined);
	return status;
};

const drainStream = async (stream: ReadableStream<Uint8Array>, limit = 4 * 1024 * 1024): Promise<string> => {
	const reader = stream.getReader();
	const dec = new TextDecoder();
	let total = '';
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (!value) continue;
		if (total.length < limit) {
			total += dec.decode(value, { stream: true }).slice(0, limit - total.length);
		}
	}
	if (total.length < limit) total += dec.decode();
	return total;
};

// --- Help text ---

const NPM_HELP = `npm <command>

Usage:
  npm install [<pkg>...]     install packages (aliases: i, add)
  npm uninstall [<pkg>...]   remove packages (aliases: rm, remove, un)
  npm run [<script>]         run a package.json script (aliases: run-script)
  npm start | test | stop    run lifecycle scripts
  npm init [-y]              create a package.json file
  npm create <pkg> [args]    run create-<pkg> via npx
  npm exec -- <pkg> [args]   run a package binary (alias: x)
  npm ls [--depth=N] [--json] list installed packages (alias: list)
  npm info <pkg> [field]     show registry metadata (aliases: view, show)
  npm search <query>         search the npm registry (alias: s)
  npm outdated               check for outdated packages
  npm config <get|set|list|delete> manage ~/.npmrc
  npm cache <ls|clean|verify> inspect or clear ~/.npm cache
  npm pkg <get|set|delete>   read or edit package.json fields
  npm root | prefix | bin    print npm paths (supports -g)
  npm whoami | ping          check registry auth and connectivity
  npm --version              print npm version

vibeOS npm@${NPM_CLI_VERSION}
`;

const NPX_HELP = `npx [options] <package>[@version] [args...]

Run a command from a local, global, or remote npm package.

Options:
  -y, --yes             install packages without prompting
  -q, --quiet           suppress npx status messages
  -p, --package <pkg>   specify package(s) to install
  -c, --call <cmd>      execute string inside shell with package bins on PATH
  --no-install          do not install missing packages
  -v, --version         print version
  -h, --help            show this help
`;

// --- Core command runner factory ---

export interface NpmRuntime {
	manager: ProcessManager;
	fs: FSBackend;
	vfs?: GuestVfs;
	fetcher: NpmFetcher;
}

const sanitizeNpxKey = (name: string, version: string): string =>
	(name + '@' + version).replace(/[^A-Za-z0-9@._-]/g, '_').replace(/\//g, '__');

const resolveBinPath = async (
	fs: FSBackend,
	pkgDir: string,
	preferredBin?: string
): Promise<string | null> => {
	const pkg = await readJson<PackageJson>(fs, joinPath(pkgDir, 'package.json'));
	if (!pkg) return null;
	const entries = getBinEntries(pkg);
	if (entries.length > 0) {
		if (preferredBin) {
			const exact = entries.find(([k]) => k === preferredBin);
			if (exact) {
				const p = joinPath(pkgDir, exact[1]);
				if (await exists(fs, p)) return p;
			}
		}
		const pkgShort = pkg.name ? unscopedName(pkg.name) : '';
		const byPkg = entries.find(([k]) => k === pkgShort);
		const chosen = byPkg ?? entries[0];
		const p = joinPath(pkgDir, chosen[1]);
		if (await exists(fs, p)) return p;
	}
	if (typeof pkg.main === 'string' && pkg.main) {
		const p = joinPath(pkgDir, pkg.main);
		if (await exists(fs, p)) return p;
	}
	return null;
};

const findLocalBin = async (fs: FSBackend, cwd: string, binName: string): Promise<string | null> => {
	let dir = normalizePath(cwd || DEFAULT_CWD);
	for (;;) {
		const candidate = joinPath(dir, 'node_modules', '.bin', binName);
		if (await exists(fs, candidate)) return candidate;
		if (dir === '/') return null;
		dir = dirname(dir);
	}
};

const SHELL_STUB_RE = /^(?:echo|printf|exit|exec|set\s+-)\b/;

const isNativeBinaryHead = (head: string): boolean => {
	if (head.startsWith('\x7fELF')) return true;
	if (head.startsWith('MZ')) return true;
	if (head.length >= 4) {
		const b0 = head.charCodeAt(0);
		const b1 = head.charCodeAt(1);
		const b2 = head.charCodeAt(2);
		const b3 = head.charCodeAt(3);
		const isMachO =
			(b0 === 0xfe && b1 === 0xed && b2 === 0xfa && (b3 === 0xce || b3 === 0xcf)) ||
			((b0 === 0xce || b0 === 0xcf) && b1 === 0xfa && b2 === 0xed && b3 === 0xfe) ||
			(b0 === 0xca && b1 === 0xfe && b2 === 0xba && b3 === 0xbe);
		if (isMachO) return true;
	}
	return false;
};

const runEntryFile = async (
	manager: ProcessManager,
	fs: FSBackend,
	entryPath: string,
	args: string[],
	context: StreamingContext,
	extraBinDirs: string[],
	setChild: (child: DuskProcessHandle | undefined) => void
): Promise<number> => {
	let command = '/bin/node';
	let execArgs = [entryPath, ...args];
	try {
		const content = await fs.readFile(entryPath);
		const head = content.slice(0, 512);
		if (isNativeBinaryHead(head)) {
			const name = entryPath.split('/').pop() || entryPath;
			await context.stderr(encoder.encode(`${name}: native binary cannot run inside browser Node.js runtime\n`));
			return 1;
		}
		const firstLine = head.split('\n', 1)[0];
		if (firstLine.startsWith('#!')) {
			if (firstLine.includes('/sh') || firstLine.includes('bash')) {
				command = '/bin/sh';
			}
		} else if (isExeBinTarget(entryPath) || !isJsBinTarget(entryPath)) {
			const firstNonEmpty = head
				.split('\n')
				.map((line) => line.trim())
				.find((line) => line.length > 0 && !line.startsWith('#'));
			if (firstNonEmpty && SHELL_STUB_RE.test(firstNonEmpty)) {
				command = '/bin/sh';
			}
		}
	} catch {
		// Default to /bin/node.
	}
	const existingPath = context.env.PATH || '/usr/local/bin:/usr/bin:/bin';
	const newPath = [...extraBinDirs, existingPath].filter(Boolean).join(':');
	return runStreamingChild(manager, command, execArgs, context, { ...context.env, PATH: newPath }, setChild);
};

export const createNpmHandlers = (runtime: NpmRuntime) => {
	const { manager, fs, vfs, fetcher } = runtime;
	const registryClient = createRegistryClient(fetcher);

	const runNpx = async (
		rawArgs: string[],
		context: StreamingContext,
		setChild: (child: DuskProcessHandle | undefined) => void,
		signal: AbortSignal,
		overridePreferredBin?: string
	): Promise<number> => {
		const out = (text: string) => context.stdout(encoder.encode(text));
		const err = (text: string) => context.stderr(encoder.encode(text));

		let quiet = false;
		let noInstall = false;
		let callCmd: string | null = null;
		const extraPackages: string[] = [];
		const rest: string[] = [];

		let i = 0;
		for (; i < rawArgs.length; i++) {
			const arg = rawArgs[i];
			if (arg === '--') {
				rest.push(...rawArgs.slice(i + 1));
				break;
			}
			if (arg === '-h' || arg === '--help') {
				await out(NPX_HELP);
				return 0;
			}
			if (arg === '-v' || arg === '--version') {
				await out(NPM_CLI_VERSION + '\n');
				return 0;
			}
			if (arg === '-y' || arg === '--yes') continue;
			if (arg === '-q' || arg === '--quiet') {
				quiet = true;
				continue;
			}
			if (arg === '--no-install' || arg === '--no') {
				noInstall = true;
				continue;
			}
			if ((arg === '-p' || arg === '--package') && i + 1 < rawArgs.length) {
				extraPackages.push(rawArgs[++i]);
				continue;
			}
			if (arg.startsWith('--package=')) {
				extraPackages.push(arg.slice('--package='.length));
				continue;
			}
			if ((arg === '-c' || arg === '--call') && i + 1 < rawArgs.length) {
				callCmd = rawArgs[++i];
				continue;
			}
			if (arg.startsWith('--call=')) {
				callCmd = arg.slice('--call='.length);
				continue;
			}
			if (arg.startsWith('-')) {
				// Pass unrecognized flags after package name, or ignore before if none.
				rest.push(...rawArgs.slice(i));
				break;
			}
			rest.push(...rawArgs.slice(i));
			break;
		}

		const config = await readNpmrc(fs, context.env);
		const registry = config.registry || DEFAULT_REGISTRY;
		const cwd = normalizePath(context.cwd || DEFAULT_CWD);
		const localBinDir = joinPath(await findProjectRoot(fs, cwd), 'node_modules', '.bin');
		const globalBinDir = joinPath(globalPrefix(context.env), 'bin');

		// Handle `npx -p pkg -c "cmd"` mode.
		if (callCmd !== null) {
			const binDirs: string[] = [localBinDir, globalBinDir];
			for (const pkgRaw of extraPackages) {
				const spec = parsePackageSpec(pkgRaw);
				const cacheDir = joinPath(npmCacheRoot(context.env), '_npx', sanitizeNpxKey(spec.name, spec.version));
				const nmDir = joinPath(cacheDir, 'node_modules');
				const cBinDir = joinPath(nmDir, '.bin');
				if (!(await exists(fs, joinPath(nmDir, spec.name, 'package.json')))) {
					if (noInstall) {
						await err(`npx: package ${pkgRaw} is not installed\n`);
						return 1;
					}
					if (!quiet) await err(`npx: installing ${spec.name}@${spec.version}...\n`);
					await installPackagesDirect(fs, vfs, registryClient, registry, cacheDir, [spec], {
						binDir: cBinDir,
						nodeModulesDir: nmDir,
						signal,
					});
				}
				binDirs.unshift(cBinDir);
			}
			const existingPath = context.env.PATH || '/usr/local/bin:/usr/bin:/bin';
			const newPath = [...binDirs, existingPath].join(':');
			return runStreamingChild(manager, '/bin/dsh', ['-c', callCmd], context, { ...context.env, PATH: newPath }, setChild);
		}

		if (rest.length === 0 && extraPackages.length === 0) {
			await out(NPX_HELP);
			return 0;
		}

		// If -p was passed, install those packages and run rest[0] from their .bin.
		if (extraPackages.length > 0) {
			const binDirs: string[] = [localBinDir, globalBinDir];
			for (const pkgRaw of extraPackages) {
				const spec = parsePackageSpec(pkgRaw);
				const cacheDir = joinPath(npmCacheRoot(context.env), '_npx', sanitizeNpxKey(spec.name, spec.version));
				const nmDir = joinPath(cacheDir, 'node_modules');
				const cBinDir = joinPath(nmDir, '.bin');
				if (!(await exists(fs, joinPath(nmDir, spec.name, 'package.json')))) {
					if (noInstall) {
						await err(`npx: package ${pkgRaw} is not installed\n`);
						return 1;
					}
					if (!quiet) await err(`npx: installing ${spec.name}@${spec.version}...\n`);
					await installPackagesDirect(fs, vfs, registryClient, registry, cacheDir, [spec], {
						binDir: cBinDir,
						nodeModulesDir: nmDir,
						signal,
					});
				}
				binDirs.unshift(cBinDir);
			}
			if (rest.length === 0) return 0;
			const cmdName = rest[0];
			const cmdArgs = rest.slice(1);
			for (const bDir of binDirs) {
				const candidate = joinPath(bDir, cmdName);
				if (await exists(fs, candidate)) {
					return runEntryFile(manager, fs, candidate, cmdArgs, context, binDirs, setChild);
				}
			}
			await err(`npx: could not determine executable to run for ${cmdName}\n`);
			return 1;
		}

		const targetSpecRaw = rest[0];
		const cmdArgs = rest.slice(1);
		const spec = parsePackageSpec(targetSpecRaw);
		const desiredBin = overridePreferredBin || unscopedName(spec.name);

		// 1. If no explicit version was requested, check local node_modules/.bin and global bins.
		if (!spec.hasExplicitVersion) {
			const localBin = await findLocalBin(fs, cwd, desiredBin);
			if (localBin) {
				return runEntryFile(manager, fs, localBin, cmdArgs, context, [dirname(localBin), globalBinDir], setChild);
			}
			for (const gDir of [globalBinDir, '/usr/local/bin']) {
				const globalBin = joinPath(gDir, desiredBin);
				if (await exists(fs, globalBin)) {
					return runEntryFile(manager, fs, globalBin, cmdArgs, context, [localBinDir, gDir], setChild);
				}
			}
		}

		// 2. Check npx cache (~/.npm/_npx/<key>/node_modules/<name>).
		const cacheDir = joinPath(npmCacheRoot(context.env), '_npx', sanitizeNpxKey(spec.name, spec.version));
		const nmDir = joinPath(cacheDir, 'node_modules');
		const cacheBinDir = joinPath(nmDir, '.bin');
		const pkgDir = joinPath(nmDir, spec.name);

		let needsInstall = !(await exists(fs, joinPath(pkgDir, 'package.json')));
		if (!needsInstall && !spec.hasExplicitVersion) {
			const cachedEntry = await resolveBinPath(fs, pkgDir, desiredBin);
			if (cachedEntry && isExeBinTarget(cachedEntry)) {
				needsInstall = true;
			}
		}

		if (needsInstall) {
			if (noInstall) {
				await err(`npx: ${spec.name} is not installed (and --no-install was set)\n`);
				return 1;
			}
			if (!quiet) {
				await err(`npx: installing ${spec.name}@${spec.version}...\n`);
			}
			await installPackagesDirect(fs, vfs, registryClient, registry, cacheDir, [spec], {
				binDir: cacheBinDir,
				nodeModulesDir: nmDir,
				force: true,
				signal,
			});
		}

		const entry = await resolveBinPath(fs, pkgDir, desiredBin);
		if (!entry) {
			await err(`npm error could not determine executable to run for ${spec.name}\n`);
			return 1;
		}
		return runEntryFile(manager, fs, entry, cmdArgs, context, [cacheBinDir, localBinDir, globalBinDir], setChild);
	};

	const runNpm = async (
		rawArgs: string[],
		context: StreamingContext,
		setChild: (child: DuskProcessHandle | undefined) => void,
		signal: AbortSignal
	): Promise<number> => {
		const out = (text: string) => context.stdout(encoder.encode(text));
		const err = (text: string) => context.stderr(encoder.encode(text));
		const cwd = normalizePath(context.cwd || DEFAULT_CWD);

		if (rawArgs.length === 0) {
			await out(NPM_HELP);
			return 0;
		}

		const [sub, ...rest] = rawArgs;
		if (sub === '-h' || sub === '--help' || sub === 'help') {
			await out(NPM_HELP);
			return 0;
		}
		if (sub === '-v' || sub === '--version') {
			await out(NPM_CLI_VERSION + '\n');
			return 0;
		}
		if (sub === 'version') {
			const pkg = await readJson<PackageJson>(fs, joinPath(await findProjectRoot(fs, cwd), 'package.json'));
			const info: Record<string, string> = {};
			if (pkg?.name && pkg?.version) info[pkg.name] = pkg.version;
			info.npm = NPM_CLI_VERSION;
			info.node = '20.0.0';
			info.dpm = '1.0.0';
			info.vibeos = '0.1.0';
			await out(JSON.stringify(info, null, 2) + '\n');
			return 0;
		}

		const config = await readNpmrc(fs, context.env);
		const registry = config.registry || DEFAULT_REGISTRY;

		// --- npm init ---
		if (sub === 'init') {
			const pkgPath = joinPath(cwd, 'package.json');
			const existing = await readJson<PackageJson>(fs, pkgPath);
			const dirName = basename(cwd).toLowerCase().replace(/[^a-z0-9._-]/g, '-') || 'vibeos-project';
			const next: PackageJson = {
				name: existing?.name || dirName,
				version: existing?.version || '1.0.0',
				description: existing?.description ?? '',
				main: existing?.main || 'index.js',
				scripts: existing?.scripts || { test: 'echo "Error: no test specified" && exit 1' },
				keywords: existing?.keywords || [],
				author: existing?.author ?? '',
				license: existing?.license || 'ISC',
			};
			if (existing) {
				for (const [k, v] of Object.entries(existing)) {
					if (!(k in next)) next[k] = v;
				}
			}
			await writeJson(fs, pkgPath, next);
			await out(`Wrote to ${pkgPath}:\n\n${JSON.stringify(next, null, 2)}\n`);
			return 0;
		}

		// --- npm create <initializer> [args...] ---
		if (sub === 'create') {
			if (rest.length === 0) {
				await err('npm error Usage: npm create <initializer> [args...]\n');
				return 1;
			}
			const [initName, ...initArgs] = rest;
			let pkgName: string;
			if (initName.startsWith('@')) {
				const slash = initName.indexOf('/');
				if (slash < 0) pkgName = initName + '/create';
				else {
					const scope = initName.slice(0, slash);
					const tail = initName.slice(slash + 1);
					pkgName = tail.startsWith('create-') ? initName : `${scope}/create-${tail}`;
				}
			} else {
				pkgName = initName.startsWith('create-') ? initName : `create-${initName}`;
			}
			return runNpx([pkgName, ...initArgs], context, setChild, signal);
		}

		// --- npm exec / npm x ---
		if (sub === 'exec' || sub === 'x') {
			return runNpx(rest, context, setChild, signal);
		}

		// --- npm root / prefix / bin ---
		if (sub === 'root' || sub === 'prefix' || sub === 'bin') {
			const isGlobal = rest.includes('-g') || rest.includes('--global');
			const root = isGlobal ? globalPrefix(context.env) : await findProjectRoot(fs, cwd);
			if (sub === 'prefix') {
				await out(root + '\n');
			} else if (sub === 'root') {
				await out(isGlobal ? joinPath(root, 'lib', 'node_modules') + '\n' : joinPath(root, 'node_modules') + '\n');
			} else {
				await out(isGlobal ? joinPath(root, 'bin') + '\n' : joinPath(root, 'node_modules', '.bin') + '\n');
			}
			return 0;
		}

		// --- npm config / c ---
		if (sub === 'config' || sub === 'c') {
			const action = rest[0] || 'list';
			if (action === 'list' || action === 'ls') {
				for (const [k, v] of Object.entries(config).sort(([a], [b]) => a.localeCompare(b))) {
					await out(`${k} = ${JSON.stringify(v)}\n`);
				}
				return 0;
			}
			if (action === 'get') {
				const key = rest[1];
				if (!key) {
					await err('npm error Usage: npm config get <key>\n');
					return 1;
				}
				await out((config[key] ?? 'undefined') + '\n');
				return 0;
			}
			if (action === 'set') {
				const key = rest[1];
				const value = rest[2];
				if (!key || value === undefined) {
					await err('npm error Usage: npm config set <key> <value>\n');
					return 1;
				}
				await writeNpmrcEntry(fs, context.env, key, value);
				return 0;
			}
			if (action === 'delete' || action === 'rm') {
				const key = rest[1];
				if (!key) {
					await err('npm error Usage: npm config delete <key>\n');
					return 1;
				}
				await writeNpmrcEntry(fs, context.env, key, null);
				return 0;
			}
			await err(`npm error Unknown config command: ${action}\n`);
			return 1;
		}

		// --- npm cache ---
		if (sub === 'cache') {
			const action = rest[0] || 'verify';
			const cacheDir = npmCacheRoot(context.env);
			const npxDir = joinPath(cacheDir, '_npx');
			if (action === 'clean' || action === 'clear') {
				registryClient.clear();
				await rmRecursive(fs, cacheDir);
				await out(`npm cache cleaned (${cacheDir})\n`);
				return 0;
			}
			if (action === 'ls') {
				if (await exists(fs, npxDir)) {
					const entries = await fs.readdir(npxDir);
					for (const e of entries.sort()) await out(`_npx/${e}\n`);
				}
				return 0;
			}
			if (action === 'verify') {
				let count = 0;
				if (await exists(fs, npxDir)) {
					count = (await fs.readdir(npxDir)).length;
				}
				await out(`Cache verified and compressed (${cacheDir})\nCached npx packages: ${count}\n`);
				return 0;
			}
			await err(`npm error Usage: npm cache <clean|ls|verify>\n`);
			return 1;
		}

		// --- npm ping ---
		if (sub === 'ping') {
			const base = registry.replace(/\/+$/, '');
			await out(`npm notice PING ${base}\n`);
			const start = Date.now();
			const res = await fetcher.fetchText(base + '/-/ping');
			const elapsed = Date.now() - start;
			if (res.status < 200 || res.status >= 300) {
				await err(`npm error ping failed with HTTP ${res.status}\n`);
				return 1;
			}
			await out(`npm notice PONG ${elapsed}ms\n`);
			return 0;
		}

		// --- npm whoami ---
		if (sub === 'whoami') {
			const tokenKey = Object.keys(config).find((k) => k.endsWith(':_authToken') || k === '_authToken');
			if (!tokenKey || !config[tokenKey]) {
				await err('npm error code ENEEDAUTH\nnpm error need auth This command requires you to be logged in.\n');
				return 1;
			}
			await out('user\n');
			return 0;
		}

		// --- npm info / view / show / v ---
		if (sub === 'info' || sub === 'view' || sub === 'show' || sub === 'v') {
			const jsonMode = rest.includes('--json');
			const positional = rest.filter((a) => !a.startsWith('-'));
			if (positional.length === 0) {
				await err('npm error Usage: npm info <pkg>[@<version>] [<field>]\n');
				return 1;
			}
			const spec = parsePackageSpec(positional[0]);
			const field = positional[1];
			const packument = await registryClient.getPackument(registry, spec.name);
			const ver = resolveVersion(packument, spec.version);
			if (!ver || !packument.versions?.[ver]) {
				await err(`npm error No matching version found for ${positional[0]}\n`);
				return 1;
			}
			const versionDoc = packument.versions[ver];
			if (field) {
				let value: unknown;
				if (field === 'versions') value = Object.keys(packument.versions ?? {});
				else if (field === 'dist-tags') value = packument['dist-tags'] ?? {};
				else if (field === 'time') value = packument.time ?? {};
				else {
					const parts = field.split('.');
					let cur: unknown = versionDoc;
					for (const p of parts) {
						if (cur && typeof cur === 'object' && p in (cur as Record<string, unknown>)) {
							cur = (cur as Record<string, unknown>)[p];
						} else {
							cur = undefined;
							break;
						}
					}
					if (cur === undefined && field in (packument as unknown as Record<string, unknown>)) {
						cur = (packument as unknown as Record<string, unknown>)[field];
					}
					value = cur;
				}
				if (value === undefined) return 0;
				await out((typeof value === 'string' && !jsonMode ? value : JSON.stringify(value, null, 2)) + '\n');
				return 0;
			}
			if (jsonMode) {
				await out(JSON.stringify(versionDoc, null, 2) + '\n');
				return 0;
			}
			const license = typeof versionDoc.license === 'string' ? versionDoc.license : 'UNKNOWN';
			const depCount = Object.keys(versionDoc.dependencies ?? {}).length;
			const verCount = Object.keys(packument.versions ?? {}).length;
			const lines: string[] = [];
			lines.push(`${packument.name}@${ver} | ${license} | deps: ${depCount} | versions: ${verCount}`);
			if (versionDoc.description || packument.description) {
				lines.push(String(versionDoc.description || packument.description));
			}
			if (versionDoc.homepage || packument.homepage) {
				lines.push(String(versionDoc.homepage || packument.homepage));
			}
			if (versionDoc.keywords?.length) {
				lines.push('keywords: ' + versionDoc.keywords.join(', '));
			}
			if (versionDoc.dist?.tarball) {
				lines.push('dist.tarball: ' + versionDoc.dist.tarball);
			}
			if (packument['dist-tags']) {
				lines.push('dist-tags:');
				for (const [tag, v] of Object.entries(packument['dist-tags'])) {
					lines.push(`  ${tag}: ${v}`);
				}
			}
			await out(lines.join('\n') + '\n');
			return 0;
		}

		// --- npm search / s / se / find ---
		if (sub === 'search' || sub === 's' || sub === 'se' || sub === 'find') {
			const jsonMode = rest.includes('--json');
			const terms = rest.filter((a) => !a.startsWith('-'));
			if (terms.length === 0) {
				await err('npm error Usage: npm search <query>\n');
				return 1;
			}
			const base = registry.replace(/\/+$/, '');
			const url = `${base}/-/v1/search?text=${encodeURIComponent(terms.join(' '))}&size=20`;
			const res = await fetcher.fetchText(url);
			if (res.status < 200 || res.status >= 300) {
				await err(`npm error search failed with HTTP ${res.status}\n`);
				return 1;
			}
			const payload = JSON.parse(res.body) as {
				objects?: Array<{
					package: {
						name: string;
						version: string;
						description?: string;
						date?: string;
						publisher?: { username?: string };
					};
				}>;
			};
			const items = (payload.objects ?? []).map((o) => o.package);
			if (jsonMode) {
				await out(JSON.stringify(items, null, 2) + '\n');
				return 0;
			}
			if (items.length === 0) {
				await out(`No matches found for "${terms.join(' ')}"\n`);
				return 0;
			}
			const pad = (s: string, w: number) => (s.length > w ? s.slice(0, w - 1) + '~' : s.padEnd(w));
			const lines = [
				`${pad('NAME', 28)} | ${pad('DESCRIPTION', 44)} | ${pad('AUTHOR', 14)} | ${pad('VERSION', 10)}`,
			];
			for (const item of items) {
				lines.push(
					`${pad(item.name, 28)} | ${pad(item.description || '', 44)} | ${pad(item.publisher?.username || '', 14)} | ${pad(item.version, 10)}`
				);
			}
			await out(lines.join('\n') + '\n');
			return 0;
		}

		// --- npm pkg get|set|delete ---
		if (sub === 'pkg') {
			const action = rest[0];
			const root = await findProjectRoot(fs, cwd);
			const pkgPath = joinPath(root, 'package.json');
			const pkg = (await readJson<PackageJson>(fs, pkgPath)) ?? {};
			if (action === 'get') {
				const key = rest[1];
				const val = key ? pkg[key] : pkg;
				await out(JSON.stringify(val, null, 2) + '\n');
				return 0;
			}
			if (action === 'set') {
				for (const pair of rest.slice(1)) {
					const eq = pair.indexOf('=');
					if (eq <= 0) continue;
					const k = pair.slice(0, eq);
					const rawV = pair.slice(eq + 1);
					try {
						pkg[k] = JSON.parse(rawV);
					} catch {
						pkg[k] = rawV;
					}
				}
				await writeJson(fs, pkgPath, pkg);
				return 0;
			}
			if (action === 'delete') {
				for (const k of rest.slice(1)) delete pkg[k];
				await writeJson(fs, pkgPath, pkg);
				return 0;
			}
			await err('npm error Usage: npm pkg <get|set|delete> ...\n');
			return 1;
		}

		// --- npm ls / list / ll / la ---
		if (sub === 'ls' || sub === 'list' || sub === 'll' || sub === 'la') {
			const isGlobal = rest.includes('-g') || rest.includes('--global');
			const jsonMode = rest.includes('--json');
			const root = isGlobal ? globalPrefix(context.env) : await findProjectRoot(fs, cwd);
			const nmDir = isGlobal ? joinPath(root, 'lib', 'node_modules') : joinPath(root, 'node_modules');
			const pkg = isGlobal ? null : await readJson<PackageJson>(fs, joinPath(root, 'package.json'));
			const installed: Record<string, { version: string }> = {};
			if (await exists(fs, nmDir)) {
				const topEntries = await fs.readdir(nmDir);
				for (const entry of topEntries.sort()) {
					if (entry.startsWith('.')) continue;
					const full = joinPath(nmDir, entry);
					if (entry.startsWith('@')) {
						try {
							const scopedEntries = await fs.readdir(full);
							for (const s of scopedEntries.sort()) {
								const spkg = await readJson<PackageJson>(fs, joinPath(full, s, 'package.json'));
								if (spkg?.version) installed[`${entry}/${s}`] = { version: spkg.version };
							}
						} catch {
							// Ignore non-directory entries.
						}
					} else {
						const ipkg = await readJson<PackageJson>(fs, joinPath(full, 'package.json'));
						if (ipkg?.version) installed[entry] = { version: ipkg.version };
					}
				}
			}
			if (jsonMode) {
				await out(
					JSON.stringify(
						{
							name: pkg?.name || basename(root),
							version: pkg?.version || '1.0.0',
							dependencies: installed,
						},
						null,
						2
					) + '\n'
				);
				return 0;
			}
			const header = pkg?.name ? `${pkg.name}@${pkg.version || '1.0.0'} ${root}` : root;
			const names = Object.keys(installed).sort();
			if (names.length === 0) {
				await out(`${header}\n(empty)\n`);
				return 0;
			}
			const lines = [header];
			names.forEach((name, idx) => {
				const branch = idx === names.length - 1 ? '`-- ' : '|-- ';
				lines.push(`${branch}${name}@${installed[name].version}`);
			});
			await out(lines.join('\n') + '\n');
			return 0;
		}

		// --- npm outdated ---
		if (sub === 'outdated') {
			const root = await findProjectRoot(fs, cwd);
			const pkg = await readJson<PackageJson>(fs, joinPath(root, 'package.json'));
			if (!pkg) {
				await err('npm error ENOENT: no package.json found\n');
				return 1;
			}
			const allDeps: Record<string, string> = {
				...(pkg.dependencies ?? {}),
				...(pkg.devDependencies ?? {}),
				...(pkg.optionalDependencies ?? {}),
			};
			const rows: Array<{ name: string; current: string; wanted: string; latest: string }> = [];
			for (const [name, range] of Object.entries(allDeps)) {
				const installedPkg = await readJson<PackageJson>(fs, joinPath(root, 'node_modules', name, 'package.json'));
				const current = installedPkg?.version || 'MISSING';
				try {
					const packument = await registryClient.getPackument(registry, name);
					const wanted = resolveVersion(packument, range) || current;
					const latest = packument['dist-tags']?.latest || wanted;
					if (current !== latest || current !== wanted) {
						rows.push({ name, current, wanted, latest });
					}
				} catch {
					// Skip unreachable packages.
				}
			}
			if (rows.length === 0) return 0;
			const pad = (s: string, w: number) => s.padEnd(w);
			const lines = [`${pad('Package', 28)} ${pad('Current', 12)} ${pad('Wanted', 12)} ${pad('Latest', 12)}`];
			for (const r of rows) {
				lines.push(`${pad(r.name, 28)} ${pad(r.current, 12)} ${pad(r.wanted, 12)} ${pad(r.latest, 12)}`);
			}
			await out(lines.join('\n') + '\n');
			return 1;
		}

		// --- npm run / run-script / start / test / stop / restart ---
		if (
			sub === 'run' ||
			sub === 'run-script' ||
			sub === 'start' ||
			sub === 'test' ||
			sub === 't' ||
			sub === 'stop' ||
			sub === 'restart'
		) {
			const root = await findProjectRoot(fs, cwd);
			const pkgPath = joinPath(root, 'package.json');
			const pkg = await readJson<PackageJson>(fs, pkgPath);
			if (!pkg) {
				await err(`npm error ENOENT: could not read ${pkgPath}\n`);
				return 1;
			}
			const scripts = pkg.scripts ?? {};
			const isShorthand = sub !== 'run' && sub !== 'run-script';
			const scriptName = isShorthand ? (sub === 't' ? 'test' : sub) : rest[0];

			if (!scriptName) {
				const entries = Object.entries(scripts);
				if (entries.length === 0) {
					await out(`No scripts found in ${pkgPath}\n`);
					return 0;
				}
				await out(`Scripts available in ${pkg.name || basename(root)}@${pkg.version || '1.0.0'} via \`npm run-script\`:\n`);
				for (const [k, v] of entries) {
					await out(`  ${k}\n    ${v}\n`);
				}
				return 0;
			}

			const rawExtra = isShorthand ? rest : rest.slice(1);
			const extraArgs = rawExtra[0] === '--' ? rawExtra.slice(1) : rawExtra;

			const runLifecycle = async (name: string, passArgs: string[]): Promise<number> => {
				let cmd = scripts[name];
				if (!cmd && name === 'start' && (await exists(fs, joinPath(root, 'server.js')))) {
					cmd = 'node server.js';
				}
				if (!cmd) return -1;
				const fullCmd =
					passArgs.length > 0
						? cmd + ' ' + passArgs.map((a) => "'" + a.replaceAll("'", "'\\''") + "'").join(' ')
						: cmd;
				await out(`\n> ${pkg.name || basename(root)}@${pkg.version || '1.0.0'} ${name}\n> ${fullCmd}\n\n`);
				const existingPath = context.env.PATH || '/usr/local/bin:/usr/bin:/bin';
				const binDir = joinPath(root, 'node_modules', '.bin');
				const scriptEnv: Record<string, string> = {
					...context.env,
					PATH: `${binDir}:${globalPrefix(context.env)}/bin:${existingPath}`,
					npm_lifecycle_event: name,
					npm_lifecycle_script: cmd,
					npm_package_name: pkg.name || '',
					npm_package_version: pkg.version || '',
					INIT_CWD: cwd,
				};
				return runStreamingChild(manager, '/bin/dsh', ['-c', fullCmd], { ...context, cwd: root }, scriptEnv, setChild);
			};

			if (scriptName === 'restart' && !scripts.restart) {
				if (scripts.stop) {
					const st = await runLifecycle('stop', []);
					if (st !== 0) return st;
				}
				const st = await runLifecycle('start', extraArgs);
				return st < 0 ? 1 : st;
			}

			if (!scripts[scriptName] && !(scriptName === 'start' && (await exists(fs, joinPath(root, 'server.js'))))) {
				await err(`npm error Missing script: "${scriptName}"\n`);
				return 1;
			}

			if (scripts['pre' + scriptName]) {
				const preStatus = await runLifecycle('pre' + scriptName, []);
				if (preStatus !== 0) return preStatus;
			}
			const mainStatus = await runLifecycle(scriptName, extraArgs);
			if (mainStatus !== 0) return mainStatus;
			if (scripts['post' + scriptName]) {
				const postStatus = await runLifecycle('post' + scriptName, []);
				if (postStatus !== 0) return postStatus;
			}
			return 0;
		}

		// --- npm install / i / add ---
		if (sub === 'install' || sub === 'i' || sub === 'add') {
			let isGlobal = false;
			let saveDev = false;
			let saveOptional = false;
			let saveExact = false;
			let noSave = false;
			let force = false;
			let quiet = false;
			const rawSpecs: string[] = [];

			for (const arg of rest) {
				if (arg === '-g' || arg === '--global') isGlobal = true;
				else if (arg === '-D' || arg === '--save-dev') saveDev = true;
				else if (arg === '-O' || arg === '--save-optional') saveOptional = true;
				else if (arg === '-E' || arg === '--save-exact') saveExact = true;
				else if (arg === '--no-save') noSave = true;
				else if (arg === '-f' || arg === '--force') force = true;
				else if (arg === '-q' || arg === '--quiet' || arg === '-s' || arg === '--silent') quiet = true;
				else if (arg === '-S' || arg === '--save' || arg === '--legacy-peer-deps' || arg === '--prefer-offline' || arg === '--no-audit' || arg === '--no-fund') {
					continue;
				} else if (!arg.startsWith('-')) {
					rawSpecs.push(arg);
				}
			}

			const installRoot = isGlobal ? globalPrefix(context.env) : await findProjectRoot(fs, cwd);
			const nodeModulesDir = isGlobal ? joinPath(installRoot, 'lib', 'node_modules') : joinPath(installRoot, 'node_modules');
			const binDir = isGlobal ? joinPath(installRoot, 'bin') : joinPath(nodeModulesDir, '.bin');
			const pkgPath = joinPath(installRoot, 'package.json');

			let specs: ParsedPackageSpec[] = rawSpecs.map(parsePackageSpec);
			const isBareInstall = specs.length === 0;
			if (isBareInstall) {
				if (isGlobal) {
					await err('npm error install -g requires at least one package name\n');
					return 1;
				}
				const manifest = await readJson<PackageJson>(fs, pkgPath);
				if (manifest) {
					for (const field of ['dependencies', 'optionalDependencies', 'devDependencies'] as const) {
						for (const [name, range] of Object.entries(manifest[field] ?? {})) {
							specs.push({ name, version: range, hasExplicitVersion: true });
						}
					}
				}
				if (specs.length === 0) {
					if (!quiet) await out('up to date, audited 0 packages\n');
					return 0;
				}
			}

			const start = Date.now();
			const result = await installPackagesDirect(fs, vfs, registryClient, registry, installRoot, specs, {
				binDir,
				nodeModulesDir,
				force,
				onProgress: quiet ? undefined : out,
				signal,
			});

			// Update package.json when installing named local packages.
			if (!isGlobal && !isBareInstall && !noSave && result.installed.length > 0) {
				const manifest = (await readJson<PackageJson>(fs, pkgPath)) ?? {
					name: basename(installRoot).toLowerCase().replace(/[^a-z0-9._-]/g, '-') || 'vibeos-project',
					version: '1.0.0',
				};
				const targetField = saveDev ? 'devDependencies' : saveOptional ? 'optionalDependencies' : 'dependencies';
				manifest[targetField] ??= {};
				for (const item of result.installed) {
					manifest[targetField]![item.name] = (saveExact ? '' : '^') + item.version;
				}
				await writeJson(fs, pkgPath, manifest);
			}

			if (!quiet) {
				const secs = ((Date.now() - start) / 1000).toFixed(1);
				await out(`added ${result.totalPackages} package${result.totalPackages === 1 ? '' : 's'} in ${secs}s\n`);
			}
			return 0;
		}

		// --- npm uninstall / rm / remove / un / unlink ---
		if (sub === 'uninstall' || sub === 'rm' || sub === 'remove' || sub === 'un' || sub === 'unlink') {
			const isGlobal = rest.includes('-g') || rest.includes('--global');
			const noSave = rest.includes('--no-save');
			const names = rest.filter((a) => !a.startsWith('-')).map((s) => parsePackageSpec(s).name);
			if (names.length === 0) {
				await err('npm error Usage: npm uninstall <pkg>...\n');
				return 1;
			}
			const root = isGlobal ? globalPrefix(context.env) : await findProjectRoot(fs, cwd);
			const nmDir = isGlobal ? joinPath(root, 'lib', 'node_modules') : joinPath(root, 'node_modules');
			const binDir = isGlobal ? joinPath(root, 'bin') : joinPath(nmDir, '.bin');
			const pkgPath = joinPath(root, 'package.json');
			let removed = 0;

			for (const name of names) {
				const pkgDir = joinPath(nmDir, name);
				const ipkg = await readJson<PackageJson>(fs, joinPath(pkgDir, 'package.json'));
				if (ipkg) {
					for (const [binName] of getBinEntries(ipkg)) {
						await rmRecursive(fs, joinPath(binDir, binName));
					}
				}
				if (await exists(fs, pkgDir)) {
					await rmRecursive(fs, pkgDir);
					removed++;
				}
			}

			if (!isGlobal && !noSave && (await exists(fs, pkgPath))) {
				const manifest = await readJson<PackageJson>(fs, pkgPath);
				if (manifest) {
					let changed = false;
					for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const) {
						const map = manifest[field];
						if (!map) continue;
						for (const name of names) {
							if (Object.prototype.hasOwnProperty.call(map, name)) {
								delete map[name];
								changed = true;
							}
						}
					}
					if (changed) await writeJson(fs, pkgPath, manifest);
				}
			}

			await out(`removed ${removed} package${removed === 1 ? '' : 's'}\n`);
			return 0;
		}

		await err(`npm error Unknown command: "${sub}"\n\nTo see a list of supported npm commands, run:\n  npm help\n`);
		return 1;
	};

	return { runNpm, runNpx };
};

// --- Kernel registration ---

const makeKernelFetcher = (manager: ProcessManager): NpmFetcher => {
	const pm = manager as unknown as {
		dpmFetch?: (url: string) => Promise<RegistryResponse>;
		dpmFetchBytes?: (url: string) => Promise<Uint8Array>;
	};
	return {
		async fetchText(url: string): Promise<RegistryResponse> {
			if (pm.dpmFetch) return pm.dpmFetch(url);
			const res = await fetch(url);
			return {
				status: res.status,
				statusText: res.statusText,
				headers: Object.fromEntries(res.headers.entries()),
				body: await res.text(),
			};
		},
		async fetchBytes(url: string): Promise<Uint8Array> {
			if (pm.dpmFetchBytes) return pm.dpmFetchBytes(url);
			const res = await fetch(url);
			if (!res.ok) throw Error(`HTTP ${res.status} fetching ${url}`);
			return new Uint8Array(await res.arrayBuffer());
		},
	};
};

export const registerNpmCommands = (manager: ProcessManager, fs: FSBackend, vfs?: GuestVfs): void => {
	const handlers = createNpmHandlers({
		manager,
		fs,
		vfs,
		fetcher: makeKernelFetcher(manager),
	});

	const registerStreamingAndSync = (
		binPath: string,
		aliasName: string,
		exec: (
			context: StreamingContext,
			setChild: (child: DuskProcessHandle | undefined) => void,
			signal: AbortSignal
		) => Promise<number>
	): void => {
		manager.registerStreamingHostBinary(binPath, (context) => {
			const controller = new AbortController();
			let child: DuskProcessHandle | undefined;
			const exit = (async () => {
				try {
					return await exec(
						context,
						(next) => {
							child = next;
							if (controller.signal.aborted && child) child.kill();
						},
						controller.signal
					);
				} catch (error) {
					if (controller.signal.aborted) return 130;
					const msg = error instanceof Error ? error.message : String(error);
					await context.stderr(encoder.encode(`${aliasName}: ${msg}\n`)).catch(() => undefined);
					return 1;
				}
			})();
			return {
				exit,
				kill() {
					controller.abort();
					child?.kill();
				},
			};
		});

		manager.registerHostBinary(binPath, async ({ args, cwd, env, stdin }) => {
			const proc = await manager.spawn(binPath, args, { cwd, env, stdin });
			const [stdout, stderr, status] = await Promise.all([
				drainStream(proc.stdout),
				drainStream(proc.stderr),
				proc.exit,
			]);
			return { stdout, stderr, status };
		});

		manager.registerAlias(aliasName, binPath);
	};

	registerStreamingAndSync('/bin/npm', 'npm', (context, setChild, signal) =>
		handlers.runNpm(context.args, context, setChild, signal)
	);
	registerStreamingAndSync('/bin/npx', 'npx', (context, setChild, signal) =>
		handlers.runNpx(context.args, context, setChild, signal)
	);
	registerStreamingAndSync('/bin/claude', 'claude', (context, setChild, signal) =>
		handlers.runNpx(['@anthropic-ai/claude-code', ...context.args], context, setChild, signal, 'claude')
	);
	registerStreamingAndSync('/bin/opencode', 'opencode', (context, setChild, signal) =>
		handlers.runNpx(['opencode-ai', ...context.args], context, setChild, signal, 'opencode')
	);
};

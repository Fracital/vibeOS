import {
	decodeUtf8,
	decompressGzip,
	type DependencyClause,
	type DependencyRef,
	type PackageEntry,
	type ReleaseChecksum,
	type ReleaseInfo,
	type VersionOperator,
} from './types.ts';

const DEP_REF_RE = /^\s*([a-zA-Z0-9][a-zA-Z0-9+._-]*)(?::([a-zA-Z0-9_-]+))?(?:\s*\(\s*(<<|<=|=|>=|>>|<|>)\s*([^)]+?)\s*\))?\s*$/;

function stripPgpClearsign(text: string): string {
	const lines = text.split('\n');
	if (!lines[0]?.trim().startsWith('-----BEGIN PGP SIGNED MESSAGE-----')) {
		return text;
	}
	let i = 1;
	while (i < lines.length && lines[i].trim() !== '') {
		i++;
	}
	i++;
	const body: string[] = [];
	for (; i < lines.length; i++) {
		const line = lines[i];
		if (line.trim().startsWith('-----BEGIN PGP SIGNATURE-----')) {
			break;
		}
		if (line.startsWith('- ')) {
			body.push(line.slice(2));
		} else {
			body.push(line);
		}
	}
	return body.join('\n');
}

export function parseRfc822Stanzas(rawText: string): Record<string, string>[] {
	const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
	const text = stripPgpClearsign(normalized);
	const stanzas: Record<string, string>[] = [];
	let current: Record<string, string> | null = null;
	let lastKey: string | null = null;

	for (const line of text.split('\n')) {
		if (line.trim() === '') {
			if (current && Object.keys(current).length > 0) {
				stanzas.push(current);
			}
			current = null;
			lastKey = null;
			continue;
		}
		if (line[0] === ' ' || line[0] === '\t') {
			if (current && lastKey !== null) {
				current[lastKey] = current[lastKey] === ''
					? line.trimStart()
					: `${current[lastKey]}\n${line.trimStart()}`;
			}
			continue;
		}
		const colon = line.indexOf(':');
		if (colon <= 0) {
			continue;
		}
		const key = line.slice(0, colon).trim().toLowerCase();
		const value = line.slice(colon + 1).trim();
		if (!current) {
			current = {};
		}
		current[key] = value;
		lastKey = key;
	}

	if (current && Object.keys(current).length > 0) {
		stanzas.push(current);
	}
	return stanzas;
}

export function parseDebianRef(raw: string): DependencyRef | null {
	const trimmed = raw.trim();
	if (!trimmed) {
		return null;
	}
	const match = DEP_REF_RE.exec(trimmed);
	if (!match) {
		return null;
	}
	const ref: DependencyRef = {name: match[1]};
	if (match[2]) {
		ref.arch = match[2];
	}
	if (match[3] && match[4]) {
		ref.constraint = {
			op: match[3] as VersionOperator,
			version: match[4].trim(),
		};
	}
	return ref;
}

export function parseDebianDepList(raw: string | undefined): DependencyClause[] {
	if (!raw || !raw.trim()) {
		return [];
	}
	const clauses: DependencyClause[] = [];
	for (const part of raw.split(',')) {
		const alternatives: DependencyRef[] = [];
		for (const alt of part.split('|')) {
			const ref = parseDebianRef(alt);
			if (ref) {
				alternatives.push(ref);
			}
		}
		if (alternatives.length > 0) {
			clauses.push(alternatives);
		}
	}
	return clauses;
}

export function parseDebianRefList(raw: string | undefined): DependencyRef[] {
	if (!raw || !raw.trim()) {
		return [];
	}
	const refs: DependencyRef[] = [];
	for (const part of raw.split(',')) {
		const ref = parseDebianRef(part);
		if (ref) {
			refs.push(ref);
		}
	}
	return refs;
}

function parseOptionalInt(raw: string | undefined): number | undefined {
	if (!raw) {
		return undefined;
	}
	const n = Number.parseInt(raw, 10);
	return Number.isFinite(n) ? n : undefined;
}

function parseDescription(raw: string | undefined): {summary?: string; description?: string} {
	if (!raw) {
		return {};
	}
	const lines = raw.split('\n');
	const summary = lines[0]?.trim() || undefined;
	const rest = lines
		.slice(1)
		.map(line => (line === '.' ? '' : line))
		.join('\n')
		.trim();
	return {
		summary,
		description: rest || summary,
	};
}

export function parsePackagesText(text: string, repoName?: string): PackageEntry[] {
	const stanzas = parseRfc822Stanzas(text);
	const packages: PackageEntry[] = [];
	for (const stanza of stanzas) {
		const name = stanza.package;
		const version = stanza.version;
		const arch = stanza.architecture;
		const filename = stanza.filename;
		if (!name || !version || !arch || !filename) {
			continue;
		}
		const desc = parseDescription(stanza.description);
		const installedSizeKb = parseOptionalInt(stanza['installed-size']);
		packages.push({
			name,
			version,
			arch,
			format: 'deb',
			repo: repoName,
			filename,
			size: parseOptionalInt(stanza.size),
			installedSize: installedSizeKb !== undefined ? installedSizeKb * 1024 : undefined,
			sha256: stanza.sha256?.toLowerCase(),
			sha1: stanza.sha1?.toLowerCase(),
			md5: stanza.md5sum?.toLowerCase(),
			summary: desc.summary,
			description: desc.description,
			section: stanza.section,
			priority: stanza.priority,
			depends: parseDebianDepList(stanza.depends),
			preDepends: parseDebianDepList(stanza['pre-depends']),
			provides: parseDebianRefList(stanza.provides),
			conflicts: parseDebianRefList(stanza.conflicts),
			replaces: parseDebianRefList(stanza.replaces),
			breaks: parseDebianRefList(stanza.breaks),
		});
	}
	return packages;
}

export async function parsePackagesGz(bytes: Uint8Array, repoName?: string): Promise<PackageEntry[]> {
	const raw = await decompressGzip(bytes);
	return parsePackagesText(decodeUtf8(raw), repoName);
}

function parseChecksumBlock(raw: string | undefined): ReleaseChecksum[] {
	if (!raw) {
		return [];
	}
	const out: ReleaseChecksum[] = [];
	for (const line of raw.split('\n')) {
		const trimmed = line.trim();
		if (!trimmed) {
			continue;
		}
		const match = /^([0-9a-fA-F]+)\s+(\d+)\s+(.+)$/.exec(trimmed);
		if (!match) {
			continue;
		}
		out.push({
			hash: match[1].toLowerCase(),
			size: Number.parseInt(match[2], 10),
			path: match[3].trim(),
		});
	}
	return out;
}

export function parseReleaseText(text: string): ReleaseInfo {
	const stanzas = parseRfc822Stanzas(text);
	const fields = stanzas[0] ?? {};
	return {
		origin: fields.origin,
		label: fields.label,
		suite: fields.suite,
		codename: fields.codename,
		version: fields.version,
		date: fields.date,
		architectures: fields.architectures ? fields.architectures.split(/\s+/).filter(Boolean) : [],
		components: fields.components ? fields.components.split(/\s+/).filter(Boolean) : [],
		sha256: parseChecksumBlock(fields.sha256),
		sha1: parseChecksumBlock(fields.sha1),
		md5sum: parseChecksumBlock(fields.md5sum),
		rawFields: fields,
	};
}

export function findReleaseChecksum(release: ReleaseInfo, path: string): ReleaseChecksum | undefined {
	const normalized = path.replace(/^\/+/, '');
	return release.sha256.find(entry => entry.path === normalized);
}

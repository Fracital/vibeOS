import {
	decodeUtf8,
	decompressGzip,
	type DependencyClause,
	type DependencyRef,
	type PackageEntry,
	type RepomdDataEntry,
	type RepomdInfo,
	type VersionOperator,
} from './types.ts';

interface XmlNode {
	tag: string;
	attrs: Record<string, string>;
	children: XmlNode[];
	text: string;
}

function decodeXmlEntities(input: string): string {
	return input.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_m, entity: string) => {
		switch (entity) {
			case 'amp': return '&';
			case 'lt': return '<';
			case 'gt': return '>';
			case 'quot': return '"';
			case 'apos': return "'";
			default:
				if (entity.startsWith('#x')) {
					return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
				}
				if (entity.startsWith('#')) {
					return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
				}
				return `&${entity};`;
		}
	});
}

function parseAttributes(raw: string): Record<string, string> {
	const attrs: Record<string, string> = {};
	const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
	let match: RegExpExecArray | null;
	while ((match = re.exec(raw)) !== null) {
		const value = match[2] !== undefined ? match[2] : match[3] ?? '';
		attrs[match[1]] = decodeXmlEntities(value);
	}
	return attrs;
}

export function parseXml(source: string): XmlNode {
	const root: XmlNode = {tag: '#root', attrs: {}, children: [], text: ''};
	const stack: XmlNode[] = [root];
	const len = source.length;
	let i = 0;

	while (i < len) {
		const lt = source.indexOf('<', i);
		if (lt === -1) {
			const tail = source.slice(i);
			if (tail) {
				stack[stack.length - 1].text += decodeXmlEntities(tail);
			}
			break;
		}
		if (lt > i) {
			const chunk = source.slice(i, lt);
			stack[stack.length - 1].text += decodeXmlEntities(chunk);
		}
		if (source.startsWith('<!--', lt)) {
			const end = source.indexOf('-->', lt + 4);
			i = end === -1 ? len : end + 3;
			continue;
		}
		if (source.startsWith('<![CDATA[', lt)) {
			const end = source.indexOf(']]>', lt + 9);
			if (end === -1) {
				stack[stack.length - 1].text += source.slice(lt + 9);
				i = len;
			} else {
				stack[stack.length - 1].text += source.slice(lt + 9, end);
				i = end + 3;
			}
			continue;
		}
		if (source.startsWith('<?', lt)) {
			const end = source.indexOf('?>', lt + 2);
			i = end === -1 ? len : end + 2;
			continue;
		}
		if (source.startsWith('<!', lt)) {
			const end = source.indexOf('>', lt + 2);
			i = end === -1 ? len : end + 1;
			continue;
		}

		// Find closing '>' respecting quotes
		let gt = lt + 1;
		let quote: string | null = null;
		while (gt < len) {
			const ch = source[gt];
			if (quote) {
				if (ch === quote) {
					quote = null;
				}
			} else if (ch === '"' || ch === "'") {
				quote = ch;
			} else if (ch === '>') {
				break;
			}
			gt++;
		}
		if (gt >= len) {
			break;
		}
		const inside = source.slice(lt + 1, gt).trim();
		i = gt + 1;

		if (!inside) {
			continue;
		}
		if (inside.startsWith('/')) {
			const closeTag = inside.slice(1).trim();
			for (let s = stack.length - 1; s >= 1; s--) {
				if (stack[s].tag === closeTag) {
					stack.length = s;
					break;
				}
			}
			continue;
		}

		const selfClosing = inside.endsWith('/');
		const body = selfClosing ? inside.slice(0, -1).trim() : inside;
		const ws = body.search(/[\s/]/);
		const tag = ws === -1 ? body : body.slice(0, ws);
		const attrRaw = ws === -1 ? '' : body.slice(ws);
		const node: XmlNode = {
			tag,
			attrs: parseAttributes(attrRaw),
			children: [],
			text: '',
		};
		stack[stack.length - 1].children.push(node);
		if (!selfClosing) {
			stack.push(node);
		}
	}

	return root;
}

function localName(tag: string): string {
	const idx = tag.indexOf(':');
	return idx === -1 ? tag : tag.slice(idx + 1);
}

function findChild(node: XmlNode, name: string): XmlNode | undefined {
	return node.children.find(child => child.tag === name || localName(child.tag) === name);
}

function findChildren(node: XmlNode, name: string): XmlNode[] {
	return node.children.filter(child => child.tag === name || localName(child.tag) === name);
}

function parseOptionalInt(raw: string | undefined): number | undefined {
	if (!raw) {
		return undefined;
	}
	const n = Number.parseInt(raw, 10);
	return Number.isFinite(n) ? n : undefined;
}

function formatEvr(epoch: string | undefined, ver: string | undefined, rel: string | undefined): string {
	const v = ver ?? '';
	const prefix = epoch && epoch !== '0' ? `${epoch}:` : '';
	const suffix = rel ? `-${rel}` : '';
	return `${prefix}${v}${suffix}`;
}

function mapRpmFlag(flags: string | undefined): VersionOperator | undefined {
	switch (flags?.toUpperCase()) {
		case 'LT': return '<';
		case 'LE': return '<=';
		case 'EQ': return '=';
		case 'GE': return '>=';
		case 'GT': return '>';
		default: return undefined;
	}
}

function parseRpmEntry(node: XmlNode): DependencyRef | null {
	const name = node.attrs.name;
	if (!name) {
		return null;
	}
	const op = mapRpmFlag(node.attrs.flags);
	const ver = node.attrs.ver;
	const ref: DependencyRef = {name};
	if (op && ver) {
		ref.constraint = {
			op,
			version: formatEvr(node.attrs.epoch, ver, node.attrs.rel),
		};
	}
	return ref;
}

export function parseRepomdXml(xml: string): RepomdInfo {
	const doc = parseXml(xml);
	const repomd = findChild(doc, 'repomd');
	if (!repomd) {
		throw new Error('Invalid repomd.xml: missing <repomd> root element');
	}
	const revisionNode = findChild(repomd, 'revision');
	const data: Record<string, RepomdDataEntry> = {};
	for (const node of findChildren(repomd, 'data')) {
		const type = node.attrs.type;
		const locationNode = findChild(node, 'location');
		const location = locationNode?.attrs.href;
		if (!type || !location) {
			continue;
		}
		const checksumNode = findChild(node, 'checksum');
		const openChecksumNode = findChild(node, 'open-checksum');
		const sizeNode = findChild(node, 'size');
		const openSizeNode = findChild(node, 'open-size');
		const timestampNode = findChild(node, 'timestamp');
		data[type] = {
			type,
			location,
			checksumType: checksumNode?.attrs.type?.toLowerCase(),
			checksum: checksumNode?.text.trim().toLowerCase() || undefined,
			openChecksumType: openChecksumNode?.attrs.type?.toLowerCase(),
			openChecksum: openChecksumNode?.text.trim().toLowerCase() || undefined,
			size: parseOptionalInt(sizeNode?.text.trim()),
			openSize: parseOptionalInt(openSizeNode?.text.trim()),
			timestamp: parseOptionalInt(timestampNode?.text.trim()),
		};
	}
	return {
		revision: revisionNode?.text.trim() || undefined,
		data,
	};
}

export function parsePrimaryXml(xml: string, repoName?: string): PackageEntry[] {
	const doc = parseXml(xml);
	const metadata = findChild(doc, 'metadata');
	if (!metadata) {
		throw new Error('Invalid primary.xml: missing <metadata> root element');
	}
	const packages: PackageEntry[] = [];
	for (const pkg of findChildren(metadata, 'package')) {
		const name = findChild(pkg, 'name')?.text.trim();
		const arch = findChild(pkg, 'arch')?.text.trim();
		const versionNode = findChild(pkg, 'version');
		const location = findChild(pkg, 'location')?.attrs.href;
		if (!name || !arch || !versionNode?.attrs.ver || !location) {
			continue;
		}
		const version = formatEvr(versionNode.attrs.epoch, versionNode.attrs.ver, versionNode.attrs.rel);
		const checksumNode = findChild(pkg, 'checksum');
		const checksumType = checksumNode?.attrs.type?.toLowerCase();
		const checksumValue = checksumNode?.text.trim().toLowerCase() || undefined;
		const sizeNode = findChild(pkg, 'size');
		const summary = findChild(pkg, 'summary')?.text.trim() || undefined;
		const description = findChild(pkg, 'description')?.text.trim() || undefined;
		const formatNode = findChild(pkg, 'format');

		const depends: DependencyClause[] = [];
		const preDepends: DependencyClause[] = [];
		const provides: DependencyRef[] = [];
		const conflicts: DependencyRef[] = [];
		let section: string | undefined;

		if (formatNode) {
			section = findChild(formatNode, 'group')?.text.trim() || undefined;
			const reqNode = findChild(formatNode, 'requires');
			if (reqNode) {
				for (const entryNode of findChildren(reqNode, 'entry')) {
					const ref = parseRpmEntry(entryNode);
					if (!ref) {
						continue;
					}
					if (entryNode.attrs.pre === '1') {
						preDepends.push([ref]);
					} else {
						depends.push([ref]);
					}
				}
			}
			const provNode = findChild(formatNode, 'provides');
			if (provNode) {
				for (const entryNode of findChildren(provNode, 'entry')) {
					const ref = parseRpmEntry(entryNode);
					if (ref) {
						provides.push(ref);
					}
				}
			}
			const confNode = findChild(formatNode, 'conflicts');
			if (confNode) {
				for (const entryNode of findChildren(confNode, 'entry')) {
					const ref = parseRpmEntry(entryNode);
					if (ref) {
						conflicts.push(ref);
					}
				}
			}
		}

		packages.push({
			name,
			version,
			arch,
			format: 'rpm',
			repo: repoName,
			filename: location,
			size: parseOptionalInt(sizeNode?.attrs.package),
			installedSize: parseOptionalInt(sizeNode?.attrs.installed),
			sha256: checksumType === 'sha256' ? checksumValue : undefined,
			sha1: checksumType === 'sha1' || checksumType === 'sha' ? checksumValue : undefined,
			md5: checksumType === 'md5' ? checksumValue : undefined,
			summary,
			description,
			section,
			depends,
			preDepends,
			provides,
			conflicts,
			replaces: [],
			breaks: [],
		});
	}
	return packages;
}

export async function parsePrimaryXmlGz(bytes: Uint8Array, repoName?: string): Promise<PackageEntry[]> {
	const raw = await decompressGzip(bytes);
	return parsePrimaryXml(decodeUtf8(raw), repoName);
}

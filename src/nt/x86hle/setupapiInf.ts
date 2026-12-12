// INF file parser for the setupapi coverage pack (coverageSetupapi.ts).
//
// Follows the INF syntax setupapi accepts: [section] headers (case-insensitive,
// repeated sections merge), ';' comments outside quotes, a trailing '\' joining
// the next line, "key = field, field" lines and keyless "field, field" lines,
// double-quoted strings with "" for a literal quote, and %token% substitution
// from [Strings] (or a [Strings.<langid>] section) and from directory ids.
// Substitution happens when a field is read, so [Strings] may come after its
// first use, as it usually does.

import { hotSetupParseInf } from './vibeHotBridges';

const infTextEncoder = new TextEncoder();

export interface InfLine {
	// raw key and fields, quotes removed, %tokens% left in place
	key: string | null;
	fields: string[];
}

export interface InfSection {
	name: string;
	lines: InfLine[];
}

export const INF_STYLE_NONE = 0;
export const INF_STYLE_OLDNT = 1;
export const INF_STYLE_WIN4 = 2;

export class InfFile {
	readonly path: string;
	readonly sections: InfSection[] = [];
	private readonly byName = new Map<string, number>();
	private strings: Map<string, string> | null = null;
	dirids: (id: number) => string | null = () => null;

	constructor(path: string, text: string) {
		this.path = path;
		const hotSections = hotSetupParseInf(infTextEncoder.encode(text));
		if (hotSections) {
			for (const sec of hotSections) {
				const dst = this.addSection(sec.name);
				for (const line of sec.lines) {
					dst.lines.push(line);
				}
			}
		} else {
			parseInto(this, text);
		}
	}

	addSection(name: string): InfSection {
		const k = name.toLowerCase();
		const i = this.byName.get(k);
		if (i !== undefined) return this.sections[i];
		const s: InfSection = { name, lines: [] };
		this.byName.set(k, this.sections.length);
		this.sections.push(s);
		return s;
	}

	sectionIndex(name: string): number {
		return this.byName.get(name.toLowerCase()) ?? -1;
	}

	section(name: string): InfSection | null {
		const i = this.sectionIndex(name);
		return i < 0 ? null : this.sections[i];
	}

	// INF_STYLE_WIN4 when [Version] carries a known signature
	get style(): number {
		const sig = this.versionValue('Signature')?.toLowerCase();
		if (sig === '$chicago$' || sig === '$windows nt$' || sig === '$windows 95$') return INF_STYLE_WIN4;
		return INF_STYLE_OLDNT;
	}

	versionValue(key: string): string | null {
		const s = this.section('Version');
		if (!s) return null;
		const line = s.lines.find((l) => lineKey(l)?.toLowerCase() === key.toLowerCase());
		return line ? this.subst(line.fields[0] ?? '') : null;
	}

	private stringTable(): Map<string, string> {
		if (this.strings) return this.strings;
		const t = new Map<string, string>();
		// the plain [Strings] section first, then a localized one overriding it
		const names = this.sections.map((s) => s.name).filter((n) => /^strings(\.[0-9a-f]+)?$/i.test(n));
		names.sort((a, b) => a.length - b.length);
		for (const n of names) {
			for (const l of (this.section(n) as InfSection).lines) {
				if (l.key !== null) t.set(l.key.toLowerCase(), l.fields.join(','));
			}
		}
		this.strings = t;
		return t;
	}

	// %token% expansion: [Strings] entries, directory ids, %% for a percent sign
	subst(raw: string): string {
		if (!raw.includes('%')) return raw;
		const table = this.stringTable();
		return raw.replace(/%([^%]*)%/g, (whole, name: string) => {
			if (name === '') return '%';
			const s = table.get(name.toLowerCase());
			if (s !== undefined) return s;
			if (/^\d+$/.test(name)) {
				const d = this.dirids(Number(name));
				if (d !== null) return d;
			}
			return whole;
		});
	}

	// field 0 is the key; a keyless line with one field uses it as the key
	field(line: InfLine, index: number): string | null {
		if (index === 0) {
			const k = lineKey(line);
			return k === null ? null : this.subst(k);
		}
		const f = line.fields[index - 1];
		return f === undefined ? null : this.subst(f);
	}
}

export function lineKey(line: InfLine): string | null {
	if (line.key !== null) return line.key;
	return line.fields.length === 1 ? line.fields[0] : null;
}

// INF files are UTF-16LE with a BOM, UTF-8 with a BOM, or ANSI
export function decodeInf(bytes: Uint8Array): string {
	if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe)
		return new TextDecoder('utf-16le').decode(bytes.subarray(2));
	if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
		return new TextDecoder('utf-8').decode(bytes.subarray(3));
	return new TextDecoder('windows-1252').decode(bytes);
}

function parseInto(inf: InfFile, text: string): void {
	const physical = text.replace(/\r\n?/g, '\n').split('\n');
	let section: InfSection | null = null;
	let pending = '';
	for (let i = 0; i < physical.length; i++) {
		const { body, continued } = stripComment(pending + physical[i]);
		if (continued && i + 1 < physical.length) {
			pending = body;
			continue;
		}
		pending = '';
		const line = body.trim();
		if (line === '') continue;
		if (line.startsWith('[')) {
			const end = line.indexOf(']');
			const name = (end < 0 ? line.slice(1) : line.slice(1, end)).trim();
			section = inf.addSection(name);
			continue;
		}
		// lines before the first section header belong to no section
		if (section) section.lines.push(splitLine(line));
	}
}

// drops a ';' comment outside quotes and reports a trailing '\' continuation
function stripComment(s: string): { body: string; continued: boolean } {
	let inQuote = false;
	let end = s.length;
	for (let i = 0; i < s.length; i++) {
		const ch = s[i];
		if (ch === '"') inQuote = !inQuote;
		else if (ch === ';' && !inQuote) {
			end = i;
			break;
		}
	}
	const body = s.slice(0, end).replace(/\s+$/, '');
	if (!inQuote && body.endsWith('\\')) return { body: body.slice(0, -1), continued: true };
	return { body, continued: false };
}

function splitLine(line: string): InfLine {
	const fields: string[] = [];
	let key: string | null = null;
	let cur = '';
	let quoted = false;
	let inQuote = false;
	let pendingSpace = '';
	const push = (): void => {
		fields.push(quoted ? cur : cur.trim());
		cur = '';
		quoted = false;
		pendingSpace = '';
	};
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (inQuote) {
			if (ch === '"') {
				if (line[i + 1] === '"') {
					cur += '"';
					i++;
				} else inQuote = false;
			} else cur += ch;
			continue;
		}
		if (ch === '"') {
			// text around a quoted run keeps its inner spacing only
			if (!quoted && cur.trim() === '') cur = '';
			else cur += pendingSpace;
			pendingSpace = '';
			inQuote = true;
			quoted = true;
		} else if (ch === ',') {
			push();
		} else if (ch === '=' && key === null && fields.length === 0) {
			key = quoted ? cur : cur.trim();
			cur = '';
			quoted = false;
			pendingSpace = '';
		} else if (ch === ' ' || ch === '\t') {
			if (quoted) pendingSpace += ch;
			else cur += ch;
		} else {
			cur += pendingSpace + ch;
			pendingSpace = '';
		}
	}
	// "key =" with nothing after it has no fields; "a," ends with an empty one
	if (cur.trim() !== '' || quoted || fields.length > 0) push();
	return { key, fields };
}

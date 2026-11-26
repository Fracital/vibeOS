// xfdesktop src/xfdesktop-icon-position-configs.c, 37729c47.
// Copyright(c) 2024 Brian Tarricone.
// SPDX-License-Identifier: GPL-2.0-or-later
// Restricted YAML event translation for the upstream position file schema.
// Accepts block mappings, block sequences (including libyaml's indentless
// sequences), plain and quoted scalars, and empty flow maps/sequences.
// Aliases, tags, general flow collections and multiline scalars are rejected.
import { newPositionConfig, type PositionConfig, type PositionLevel, type Geometry } from './icon-positions.ts';

type Node = string | Map<string, Node> | Node[];
interface Line { indent: number; text: string; number: number }

function scalar(text: string): string {
	text = text.trim();
	if (text.startsWith('"')) {
		// YAML double-quoted scalars include additional escapes beyond JSON.
		const end = text.match(/^"(?:[^"\\]|\\.)*"/u)?.[0];
		if (!end || !/^\s*(?:#.*)?$/.test(text.slice(end.length))) throw Error('Invalid quoted scalar');
		return end.slice(1, -1).replace(/\\(?:[0abtnvfre"\\/ N_LP]|x[\da-fA-F]{2}|u[\da-fA-F]{4}|U[\da-fA-F]{8})/g, escape => {
			const table: Record<string, string> = { '0': '\0', a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b', '"': '"', '\\': '\\', '/': '/', ' ': ' ', N: '\u0085', _: '\u00a0', L: '\u2028', P: '\u2029' };
			if (escape[1] in table) return table[escape[1]];
			return String.fromCodePoint(parseInt(escape.slice(2), 16));
		});
	}
	if (text.startsWith("'")) {
		const end = text.match(/^'(?:[^']|'')*'/u)?.[0];
		if (!end || !/^\s*(?:#.*)?$/.test(text.slice(end.length))) throw Error('Invalid quoted scalar');
		return end.slice(1, -1).replace(/''/g, "'");
	}
	if (/^[&*!>|{\[]/.test(text)) throw Error('Unsupported YAML scalar or alias');
	return text.replace(/\s+#.*$/, '').trimEnd();
}

function splitMap(text: string): [string, string] {
	let quote = '';
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (quote === '"' && ch === '\\') { i++; continue; }
		if (quote) {
			if (ch === quote) {
				if (quote === "'" && text[i + 1] === "'") i++;
				else quote = '';
			}
		} else if (ch === '"' || ch === "'") quote = ch;
		else if (ch === ':' && (i === text.length - 1 || /\s/.test(text[i + 1]))) {
			return [scalar(text.slice(0, i)), text.slice(i + 1).trim()];
		}
	}
	throw Error('Expected mapping key');
}

function parseDocument(source: string): Node {
	const lines: Line[] = [];
	for (const [i, original] of source.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
		const indent = original.match(/^ */)![0].length;
		const text = original.slice(indent).trimEnd();
		if (!text || text.startsWith('#') || text === '---' || text === '...') continue;
		if (text.startsWith('\t')) throw Error('Tabs in YAML indentation');
		lines.push({ indent, text, number: i + 1 });
	}
	let i = 0;
	const isSequence = (line?: Line) => !!line && /^-(?:\s|$)/.test(line.text);
	const parseValue = (value: string, indent: number): Node => {
		if (value === '{}') return new Map();
		if (value === '[]') return [];
		if (value !== '') return scalar(value);
		const next = lines[i];
		if (next && (next.indent > indent || (next.indent === indent && isSequence(next)))) return block(next.indent);
		return '';
	};
	const addPair = (map: Map<string, Node>, text: string, indent: number) => {
		const [key, value] = splitMap(text);
		if (map.has(key)) throw Error('Duplicate YAML key ' + key);
		map.set(key, parseValue(value, indent));
	};
	const mapping = (indent: number, first?: string): Map<string, Node> => {
		const map = new Map<string, Node>();
		if (first !== undefined) addPair(map, first, indent);
		while (i < lines.length && lines[i].indent === indent && !isSequence(lines[i])) {
			const line = lines[i++];
			addPair(map, line.text, indent);
		}
		return map;
	};
	const block = (indent: number): Node => {
		if (!isSequence(lines[i])) return mapping(indent);
		const sequence: Node[] = [];
		while (i < lines.length && lines[i].indent === indent && isSequence(lines[i])) {
			const line = lines[i++];
			const first = line.text.slice(1).trimStart();
			if (!first) sequence.push(parseValue('', indent));
			else sequence.push(mapping(indent + line.text.length - first.length, first));
		}
		return sequence;
	};
	if (!lines.length) return new Map();
	const root = block(lines[0].indent);
	if (i !== lines.length) throw Error('Unexpected YAML at line ' + lines[i].number);
	return root;
}

function map(node: Node | undefined, allowed?: string[]): Map<string, Node> {
	if (!(node instanceof Map)) throw Error('Expected YAML mapping');
	if (allowed) for (const key of node.keys()) if (!allowed.includes(key)) throw Error('Unexpected YAML key ' + key);
	return node;
}
function seq(node: Node | undefined): Node[] {
	if (!Array.isArray(node)) throw Error('Expected YAML sequence');
	return node;
}
function str(node: Node | undefined): string {
	if (typeof node !== 'string' || node.length === 0) throw Error('Missing or empty scalar');
	return node;
}
function int(node: Node | undefined, min: bigint, max: bigint): bigint {
	const value = str(node);
	if (!/^[+-]?\d+$/.test(value)) throw Error('Invalid integer ' + value);
	const n = BigInt(value);
	if (n < min || n > max) throw Error('Integer out of bounds ' + value);
	return n;
}

export function loadIconPositions(source: string): PositionConfig[] {
	const root = map(parseDocument(source), ['configs']);
	const configs: PositionConfig[] = [];
	for (const rawConfig of seq(root.get('configs'))) {
		const config = map(rawConfig, ['level', 'monitors', 'icons']);
		const level = Number(int(config.get('level'), 0n, 2n)) as PositionLevel;
		const parsed = newPositionConfig(level);
		for (const rawMonitor of seq(config.get('monitors') ?? [])) {
			const monitor = map(rawMonitor, ['id', 'display_name', 'geometry']);
			const id = str(monitor.get('id'));
			const displayName = str(monitor.get('display_name'));
			const geometry = map(monitor.get('geometry'), ['x', 'y', 'width', 'height']);
			const bounds = {} as Geometry;
			for (const field of ['x', 'y', 'width', 'height'] as const) {
				bounds[field] = Number(int(geometry.get(field), -2147483647n, 2147483647n));
			}
			parsed.monitors.set(id, { displayName, geometry: bounds });
		}
		for (const [id, rawPosition] of map(config.get('icons') ?? new Map())) {
			const position = map(rawPosition, ['row', 'col', 'last_seen']);
			// The C file stores guint but lookup returns gint. In particular,
			// UINT_MAX is the serialized form of an unplaced coordinate (-1).
			const row = Number(BigInt.asIntN(32, int(position.get('row'), 0n, 4294967295n)));
			const col = Number(BigInt.asIntN(32, int(position.get('col'), 0n, 4294967295n)));
			if (row === 2147483647 || col === 2147483647) throw Error('Missing row or col in icon position');
			const lastSeen = position.has('last_seen') ? int(position.get('last_seen'), 0n, 18446744073709551615n) : 0n;
			parsed.iconPositions.set(id, { row, col, lastSeen });
		}
		configs.push(parsed);
	}
	return configs;
}

export function saveIconPositions(configs: readonly PositionConfig[]): string {
	const lines = ['#', '# DO NOT EDIT THIS FILE WHILE XFDESKTOP IS RUNNING', '#'];
	if (!configs.length) return lines.concat('configs: []', '').join('\n');
	lines.push('configs:');
	for (const config of configs) {
		lines.push('- level: ' + config.level);
		lines.push(config.monitors.size ? '  monitors:' : '  monitors: []');
		for (const [id, monitor] of config.monitors) {
			lines.push('  - id: ' + JSON.stringify(id), '    display_name: ' + JSON.stringify(monitor.displayName), '    geometry:');
			for (const field of ['x', 'y', 'width', 'height'] as const) lines.push('      ' + field + ': ' + monitor.geometry[field]);
		}
		lines.push(config.iconPositions.size ? '  icons:' : '  icons: {}');
		for (const [id, position] of config.iconPositions) {
			lines.push('    ' + JSON.stringify(id) + ':', '      row: ' + (position.row >>> 0), '      col: ' + (position.col >>> 0));
			if (position.lastSeen !== 0n) lines.push('      last_seen: ' + position.lastSeen);
		}
	}
	return lines.concat('').join('\n');
}

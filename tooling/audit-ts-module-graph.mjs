#!/usr/bin/env node
// Pure Node.js audit of the TypeScript module graph across src/dom/, src/electron/, and src/dos/.
// Checks circular imports, Vite acyclic chunk boundaries, and Rust/TS WASM C ABI export parity.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const SCAN_ROOTS = ['src/dom', 'src/electron', 'src/dos'];
const TS_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts']);
const RESOLVE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.mjs', '.js', '.cjs', '.json', '.css', '.d.ts', '.d.mts'];

const RUST_NATIVE_WIN_PATH = 'rust/crates/vibe-wasm/src/native_win.rs';
const TS_NATIVE_WIN_PATH = 'src/dom/vibebox/vibeNativeWinSession.ts';
const OUT_DIR = '/tmp/vibeos-tree-audit';
const OUT_JSON = path.join(OUT_DIR, 'ts-graph.json');

function toPosix(p) {
	return p.split(path.sep).join('/');
}

function relFromRoot(absPath) {
	return toPosix(path.relative(REPO_ROOT, absPath));
}

function walkTsFiles(dirAbs, out) {
	const entries = fs.readdirSync(dirAbs, { withFileTypes: true });
	entries.sort((a, b) => a.name.localeCompare(b.name));
	for (const entry of entries) {
		const full = path.join(dirAbs, entry.name);
		if (entry.isDirectory()) {
			walkTsFiles(full, out);
		} else if (entry.isFile()) {
			if (entry.name.endsWith('.d.ts') || entry.name.endsWith('.d.mts')) continue;
			const ext = path.extname(entry.name);
			if (TS_EXTENSIONS.has(ext)) {
				out.push(full);
			}
		}
	}
}

// Replaces comments with spaces while preserving newlines so line numbers stay intact.
// Keeps string and template literal contents intact so URLs like "http://..." are not treated as comments.
function stripCommentsPreserveLines(src) {
	const len = src.length;
	let out = '';
	let i = 0;
	let state = 'code'; // code | single | double | template | line_comment | block_comment

	while (i < len) {
		const ch = src[i];
		const next = i + 1 < len ? src[i + 1] : '';

		if (state === 'code') {
			if (ch === '/' && next === '/') {
				out += '  ';
				i += 2;
				state = 'line_comment';
				continue;
			}
			if (ch === '/' && next === '*') {
				out += '  ';
				i += 2;
				state = 'block_comment';
				continue;
			}
			if (ch === "'") {
				state = 'single';
			} else if (ch === '"') {
				state = 'double';
			} else if (ch === '`') {
				state = 'template';
			}
			out += ch;
			i += 1;
		} else if (state === 'line_comment') {
			if (ch === '\n') {
				out += '\n';
				state = 'code';
			} else {
				out += ' ';
			}
			i += 1;
		} else if (state === 'block_comment') {
			if (ch === '*' && next === '/') {
				out += '  ';
				i += 2;
				state = 'code';
			} else {
				out += ch === '\n' ? '\n' : ' ';
				i += 1;
			}
		} else if (state === 'single') {
			if (ch === '\\' && i + 1 < len) {
				out += ch + next;
				i += 2;
				continue;
			}
			if (ch === "'" || ch === '\n') {
				state = 'code';
			}
			out += ch;
			i += 1;
		} else if (state === 'double') {
			if (ch === '\\' && i + 1 < len) {
				out += ch + next;
				i += 2;
				continue;
			}
			if (ch === '"' || ch === '\n') {
				state = 'code';
			}
			out += ch;
			i += 1;
		} else if (state === 'template') {
			if (ch === '\\' && i + 1 < len) {
				out += ch + next;
				i += 2;
				continue;
			}
			if (ch === '`') {
				state = 'code';
			}
			out += ch;
			i += 1;
		}
	}

	return out;
}

function lineNumberAt(src, index) {
	let line = 1;
	for (let i = 0; i < index; i += 1) {
		if (src.charCodeAt(i) === 10) line += 1;
	}
	return line;
}

// Determines whether a named import/export clause contains only `type` specifiers.
function isAllTypeNamedClause(clause) {
	const trimmed = clause.trim();
	if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return false;
	const inner = trimmed.slice(1, -1).trim();
	if (!inner) return true;
	const parts = inner.split(',').map((s) => s.trim()).filter(Boolean);
	if (parts.length === 0) return true;
	return parts.every((p) => /^type\s+/.test(p));
}

function extractImports(src) {
	const clean = stripCommentsPreserveLines(src);
	const edges = [];

	// 1. Static import ... from 'spec'
	const importFromRe = /(?:^|[;\n])\s*import\s+(type\s+)?([\s\S]*?)\s+from\s+(['"])([^'"\n]+)\3/g;
	for (const match of clean.matchAll(importFromRe)) {
		const isTypeKw = Boolean(match[1]);
		const clause = match[2] || '';
		const specifier = match[4];
		const typeOnly = isTypeKw || isAllTypeNamedClause(clause);
		edges.push({
			kind: 'static',
			typeOnly,
			specifier,
			line: lineNumberAt(clean, match.index),
		});
	}

	// 2. Side-effect import 'spec'
	const sideEffectRe = /(?:^|[;\n])\s*import\s+(['"])([^'"\n]+)\1/g;
	for (const match of clean.matchAll(sideEffectRe)) {
		edges.push({
			kind: 'static',
			typeOnly: false,
			specifier: match[2],
			line: lineNumberAt(clean, match.index),
		});
	}

	// 3. Re-export: export ... from 'spec'
	const exportFromRe = /(?:^|[;\n])\s*export\s+(type\s+)?(\*(?:\s+as\s+[A-Za-z0-9_$]+)?|\{[\s\S]*?\})\s+from\s+(['"])([^'"\n]+)\3/g;
	for (const match of clean.matchAll(exportFromRe)) {
		const isTypeKw = Boolean(match[1]);
		const clause = match[2] || '';
		const specifier = match[4];
		const typeOnly = isTypeKw || isAllTypeNamedClause(clause);
		edges.push({
			kind: 'reexport',
			typeOnly,
			specifier,
			line: lineNumberAt(clean, match.index),
		});
	}

	// 4. Dynamic import('spec')
	const dynamicImportRe = /\bimport\s*\(\s*(['"])([^'"\n]+)\1\s*(?:,[\s\S]*?)?\)/g;
	for (const match of clean.matchAll(dynamicImportRe)) {
		edges.push({
			kind: 'dynamic',
			typeOnly: false,
			specifier: match[2],
			line: lineNumberAt(clean, match.index),
		});
	}

	// Deduplicate identical (kind, typeOnly, specifier, line)
	const seen = new Set();
	const deduped = [];
	for (const e of edges) {
		const key = `${e.kind}|${e.typeOnly}|${e.specifier}|${e.line}`;
		if (!seen.has(key)) {
			seen.add(key);
			deduped.push(e);
		}
	}
	deduped.sort((a, b) => a.line - b.line || a.specifier.localeCompare(b.specifier));
	return deduped;
}

function resolveImportTarget(fromAbs, rawSpecifier) {
	// Strip Vite query/hash suffixes (?worker, ?url, ?raw, etc.)
	const cleanSpec = rawSpecifier.split('?')[0].split('#')[0];
	if (!cleanSpec.startsWith('.') && !cleanSpec.startsWith('/')) {
		return { resolved: null, externalPackage: true, cleanSpec };
	}

	const baseAbs = cleanSpec.startsWith('/')
		? path.join(REPO_ROOT, cleanSpec.slice(1))
		: path.resolve(path.dirname(fromAbs), cleanSpec);

	const candidates = [];
	candidates.push(baseAbs);

	// TypeScript ESM convention: .js / .mjs specifier resolving to .ts / .mts
	if (baseAbs.endsWith('.js')) {
		const stem = baseAbs.slice(0, -3);
		candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.d.ts`);
	} else if (baseAbs.endsWith('.mjs')) {
		const stem = baseAbs.slice(0, -4);
		candidates.push(`${stem}.mts`, `${stem}.ts`, `${stem}.d.mts`);
	}

	for (const ext of RESOLVE_EXTENSIONS) {
		candidates.push(`${baseAbs}${ext}`);
	}
	for (const ext of ['.ts', '.tsx', '.mts', '.cts', '.mjs', '.js']) {
		candidates.push(path.join(baseAbs, `index${ext}`));
	}

	for (const cand of candidates) {
		try {
			const stat = fs.statSync(cand);
			if (stat.isFile()) {
				return { resolved: relFromRoot(cand), externalPackage: false, cleanSpec };
			}
		} catch {
			// Try next candidate.
		}
	}

	return { resolved: null, externalPackage: false, cleanSpec };
}

// Tarjan's strongly connected components algorithm.
function findSccs(nodes, adjMap) {
	let index = 0;
	const indices = new Map();
	const lowlink = new Map();
	const onStack = new Set();
	const stack = [];
	const sccs = [];

	function strongConnect(v) {
		indices.set(v, index);
		lowlink.set(v, index);
		index += 1;
		stack.push(v);
		onStack.add(v);

		const neighbors = adjMap.get(v) || [];
		for (const w of neighbors) {
			if (!indices.has(w)) {
				strongConnect(w);
				lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
			} else if (onStack.has(w)) {
				lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
			}
		}

		if (lowlink.get(v) === indices.get(v)) {
			const comp = [];
			while (true) {
				const w = stack.pop();
				onStack.delete(w);
				comp.push(w);
				if (w === v) break;
			}
			comp.sort();
			if (comp.length > 1) {
				sccs.push(comp);
			} else if (comp.length === 1) {
				const single = comp[0];
				if ((adjMap.get(single) || []).includes(single)) {
					sccs.push(comp);
				}
			}
		}
	}

	for (const n of nodes) {
		if (!indices.has(n)) {
			strongConnect(n);
		}
	}

	sccs.sort((a, b) => a[0].localeCompare(b[0]));
	return sccs;
}

// Finds a shortest representative cycle inside an SCC using BFS from the lexicographically smallest node.
function representativeCycleForScc(scc, adjMap) {
	const members = new Set(scc);
	const start = scc[0];
	if ((adjMap.get(start) || []).includes(start)) {
		return [start, start];
	}
	const queue = [[start]];
	const visited = new Set([start]);
	while (queue.length > 0) {
		const pathArr = queue.shift();
		const last = pathArr[pathArr.length - 1];
		const neighbors = (adjMap.get(last) || []).filter((n) => members.has(n)).sort();
		for (const next of neighbors) {
			if (next === start) {
				return [...pathArr, start];
			}
			if (!visited.has(next)) {
				visited.add(next);
				queue.push([...pathArr, next]);
			}
		}
	}
	return [...scc, scc[0]];
}

// Shortest path in adjMap from start to any node matching predicate.
function findShortestPathTo(start, adjMap, predicate) {
	const queue = [[start]];
	const visited = new Set([start]);
	while (queue.length > 0) {
		const p = queue.shift();
		const last = p[p.length - 1];
		const neighbors = adjMap.get(last) || [];
		for (const next of neighbors) {
			if (predicate(next)) {
				return [...p, next];
			}
			if (!visited.has(next)) {
				visited.add(next);
				queue.push([...p, next]);
			}
		}
	}
	return null;
}

function splitTopLevelParams(raw) {
	const trimmed = raw.trim();
	if (!trimmed) return [];
	const params = [];
	let cur = '';
	let depthAngle = 0;
	let depthParen = 0;
	let depthBracket = 0;
	let depthBrace = 0;

	for (let i = 0; i < trimmed.length; i += 1) {
		const ch = trimmed[i];
		if (ch === '<') depthAngle += 1;
		else if (ch === '>') depthAngle = Math.max(0, depthAngle - 1);
		else if (ch === '(') depthParen += 1;
		else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
		else if (ch === '[') depthBracket += 1;
		else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
		else if (ch === '{') depthBrace += 1;
		else if (ch === '}') depthBrace = Math.max(0, depthBrace - 1);

		if (ch === ',' && depthAngle === 0 && depthParen === 0 && depthBracket === 0 && depthBrace === 0) {
			const item = cur.trim();
			if (item) params.push(item);
			cur = '';
		} else {
			cur += ch;
		}
	}
	const tail = cur.trim();
	if (tail) params.push(tail);
	return params;
}

function parseRustNativeWinExports(rustRelPath) {
	const absPath = path.join(REPO_ROOT, rustRelPath);
	const src = fs.readFileSync(absPath, 'utf8');
	const exportsList = [];

	const fnRe = /pub\s+(?:unsafe\s+)?extern\s+"C"\s+fn\s+([A-Za-z0-9_]+)\s*\(([\s\S]*?)\)\s*(?:->\s*([^\{\n]+?))?\s*\{/g;
	for (const match of src.matchAll(fnRe)) {
		const name = match[1];
		const rawParams = match[2] || '';
		const rawRet = (match[3] || '').trim();
		const line = lineNumberAt(src, match.index);

		// Check whether #[no_mangle] or #[unsafe(no_mangle)] appears shortly above.
		const lookback = src.slice(Math.max(0, match.index - 200), match.index);
		const hasNoMangle = /#\[(?:unsafe\()?no_mangle\)?\]/.test(lookback);

		const params = splitTopLevelParams(rawParams).map((p) => {
			const colonIdx = p.indexOf(':');
			if (colonIdx === -1) return { name: p.trim(), type: '' };
			return {
				name: p.slice(0, colonIdx).trim(),
				type: p.slice(colonIdx + 1).replace(/\s+/g, ' ').trim(),
			};
		});

		const returnType = rawRet ? rawRet.replace(/\s+/g, ' ').trim() : 'void';
		exportsList.push({
			name,
			line,
			hasNoMangle,
			arity: params.length,
			params,
			returnType,
			returnsVoid: returnType === 'void' || returnType === '()',
		});
	}

	return exportsList;
}

function parseTsNativeWinExports(tsRelPath) {
	const absPath = path.join(REPO_ROOT, tsRelPath);
	const src = fs.readFileSync(absPath, 'utf8');
	const clean = stripCommentsPreserveLines(src);

	const ifaceMatch = /interface\s+NativeWinWasmExports\s*\{/.exec(clean);
	if (!ifaceMatch) {
		return { found: false, interfaceLine: null, methods: [], nonNativeWinFields: [] };
	}

	const startBrace = ifaceMatch.index + ifaceMatch[0].length - 1;
	let depth = 0;
	let endBrace = -1;
	for (let i = startBrace; i < clean.length; i += 1) {
		if (clean[i] === '{') depth += 1;
		else if (clean[i] === '}') {
			depth -= 1;
			if (depth === 0) {
				endBrace = i;
				break;
			}
		}
	}

	if (endBrace === -1) {
		return { found: false, interfaceLine: lineNumberAt(clean, ifaceMatch.index), methods: [], nonNativeWinFields: [] };
	}

	const body = clean.slice(startBrace + 1, endBrace);
	const bodyOffset = startBrace + 1;
	const methods = [];
	const nonNativeWinFields = [];

	const methodRe = /([A-Za-z0-9_]+)(\?)?\s*\(([\s\S]*?)\)\s*:\s*([^;]+);/g;
	for (const match of body.matchAll(methodRe)) {
		const name = match[1];
		const optional = Boolean(match[2]);
		const rawParams = match[3] || '';
		const returnType = match[4].replace(/\s+/g, ' ').trim();
		const line = lineNumberAt(clean, bodyOffset + match.index);

		const params = splitTopLevelParams(rawParams).map((p) => {
			const colonIdx = p.indexOf(':');
			if (colonIdx === -1) return { name: p.trim(), type: '' };
			return {
				name: p.slice(0, colonIdx).trim(),
				type: p.slice(colonIdx + 1).replace(/\s+/g, ' ').trim(),
			};
		});

		const entry = {
			name,
			optional,
			line,
			arity: params.length,
			params,
			returnType,
			returnsVoid: returnType === 'void',
		};

		if (name.startsWith('vibe_native_win_')) {
			methods.push(entry);
		} else {
			nonNativeWinFields.push(entry);
		}
	}

	return {
		found: true,
		interfaceLine: lineNumberAt(clean, ifaceMatch.index),
		methods,
		nonNativeWinFields,
	};
}

function compareWasmAbi(rustExports, tsParsed) {
	const rustByName = new Map(rustExports.map((e) => [e.name, e]));
	const tsByName = new Map(tsParsed.methods.map((m) => [m.name, m]));

	const matched = [];
	const missingInTs = [];
	const missingInRust = [];
	const signatureMismatches = [];
	const notes = [];

	for (const r of rustExports) {
		const t = tsByName.get(r.name);
		if (!t) {
			missingInTs.push({
				name: r.name,
				rustLine: r.line,
				rustArity: r.arity,
				rustReturn: r.returnType,
				hasNoMangle: r.hasNoMangle,
			});
			continue;
		}

		const issues = [];
		if (r.arity !== t.arity) {
			issues.push(`arity mismatch: rust has ${r.arity} params, ts has ${t.arity} params`);
		}
		if (r.returnsVoid !== t.returnsVoid) {
			issues.push(`void return mismatch: rust returns ${r.returnType}, ts returns ${t.returnType}`);
		}
		if (!r.hasNoMangle) {
			issues.push('rust export missing #[no_mangle] or #[unsafe(no_mangle)]');
		}

		if (issues.length > 0) {
			signatureMismatches.push({
				name: r.name,
				rustLine: r.line,
				tsLine: t.line,
				rustArity: r.arity,
				tsArity: t.arity,
				rustReturn: r.returnType,
				tsReturn: t.returnType,
				issues,
			});
		} else {
			matched.push({
				name: r.name,
				rustLine: r.line,
				tsLine: t.line,
				arity: r.arity,
				rustReturn: r.returnType,
				tsReturn: t.returnType,
				tsOptional: t.optional,
			});
			if (!r.returnsVoid && t.returnType !== 'number') {
				notes.push({
					name: r.name,
					rustLine: r.line,
					tsLine: t.line,
					detail: `ts return type "${t.returnType}" is wider than wasm numeric return "${r.returnType}"`,
				});
			}
		}
	}

	for (const t of tsParsed.methods) {
		if (!rustByName.has(t.name)) {
			missingInRust.push({
				name: t.name,
				tsLine: t.line,
				tsArity: t.arity,
				tsReturn: t.returnType,
				tsOptional: t.optional,
			});
		}
	}

	return {
		rustFile: RUST_NATIVE_WIN_PATH,
		tsFile: TS_NATIVE_WIN_PATH,
		tsInterfaceFound: tsParsed.found,
		tsInterfaceLine: tsParsed.interfaceLine,
		rustExportCount: rustExports.length,
		tsDeclarationCount: tsParsed.methods.length,
		matchedCount: matched.length,
		missingInTs,
		missingInRust,
		signatureMismatches,
		notes,
		matched,
	};
}

function main() {
	const t0 = performance.now();

	const absFiles = [];
	for (const root of SCAN_ROOTS) {
		const dirAbs = path.join(REPO_ROOT, root);
		if (fs.existsSync(dirAbs)) {
			walkTsFiles(dirAbs, absFiles);
		}
	}

	const nodeSet = new Set(absFiles.map(relFromRoot));
	const nodes = Array.from(nodeSet).sort();

	const domainCounts = {
		'src/dom': 0,
		'src/electron': 0,
		'src/dos': 0,
	};

	const runtimeStaticAdj = new Map();
	const allStaticAdj = new Map();
	const allEdgesAdj = new Map();
	for (const n of nodes) {
		runtimeStaticAdj.set(n, []);
		allStaticAdj.set(n, []);
		allEdgesAdj.set(n, []);
		if (n.startsWith('src/dom/')) domainCounts['src/dom'] += 1;
		else if (n.startsWith('src/electron/')) domainCounts['src/electron'] += 1;
		else if (n.startsWith('src/dos/')) domainCounts['src/dos'] += 1;
	}

	const nodeDetails = {};
	const unresolvedRelativeImports = [];
	const directVibeboxToElectron = [];
	const directElectronToVibebox = [];

	let totalEdges = 0;
	let staticRuntimeEdges = 0;
	let typeOnlyEdges = 0;
	let dynamicEdges = 0;
	let externalPackageEdges = 0;

	for (const absPath of absFiles) {
		const rel = relFromRoot(absPath);
		const src = fs.readFileSync(absPath, 'utf8');
		const rawEdges = extractImports(src);

		const resolvedEdges = [];
		const runtimeTargets = new Set();
		const allStaticTargets = new Set();
		const anyTargets = new Set();

		for (const edge of rawEdges) {
			totalEdges += 1;
			const { resolved, externalPackage, cleanSpec } = resolveImportTarget(absPath, edge.specifier);
			if (externalPackage) externalPackageEdges += 1;
			if (edge.typeOnly) typeOnlyEdges += 1;
			if (edge.kind === 'dynamic') dynamicEdges += 1;
			if (!edge.typeOnly && edge.kind !== 'dynamic') staticRuntimeEdges += 1;

			resolvedEdges.push({
				kind: edge.kind,
				typeOnly: edge.typeOnly,
				specifier: edge.specifier,
				resolved,
				externalPackage,
				line: edge.line,
			});

			if (!externalPackage && !resolved) {
				// Ignore public root-absolute runtime asset URLs if any, flag relative paths.
				if (cleanSpec.startsWith('.')) {
					unresolvedRelativeImports.push({
						from: rel,
						specifier: edge.specifier,
						line: edge.line,
						kind: edge.kind,
						typeOnly: edge.typeOnly,
					});
				}
			}

			if (resolved) {
				// Vite acyclic chunk boundary checks.
				if (rel.startsWith('src/dom/vibebox/') && resolved.startsWith('src/electron/')) {
					directVibeboxToElectron.push({
						from: rel,
						to: resolved,
						specifier: edge.specifier,
						line: edge.line,
						kind: edge.kind,
						typeOnly: edge.typeOnly,
					});
				}
				if (rel.startsWith('src/electron/') && resolved.startsWith('src/dom/vibebox/')) {
					directElectronToVibebox.push({
						from: rel,
						to: resolved,
						specifier: edge.specifier,
						line: edge.line,
						kind: edge.kind,
						typeOnly: edge.typeOnly,
					});
				}

				if (nodeSet.has(resolved)) {
					anyTargets.add(resolved);
					if (edge.kind !== 'dynamic') {
						allStaticTargets.add(resolved);
						if (!edge.typeOnly) {
							runtimeTargets.add(resolved);
						}
					}
				}
			}
		}

		runtimeStaticAdj.set(rel, Array.from(runtimeTargets).sort());
		allStaticAdj.set(rel, Array.from(allStaticTargets).sort());
		allEdgesAdj.set(rel, Array.from(anyTargets).sort());

		nodeDetails[rel] = {
			importCount: resolvedEdges.length,
			imports: resolvedEdges,
		};
	}

	// Detect cycles.
	const runtimeSccs = findSccs(nodes, runtimeStaticAdj);
	const allStaticSccs = findSccs(nodes, allStaticAdj);

	const runtimeSccKeys = new Set(runtimeSccs.map((c) => c.join('|')));
	const runtimeCycles = runtimeSccs.map((members) => ({
		size: members.length,
		members,
		representativeCycle: representativeCycleForScc(members, runtimeStaticAdj),
	}));

	const typeOnlyCycles = allStaticSccs
		.filter((members) => !runtimeSccKeys.has(members.join('|')))
		.map((members) => ({
			size: members.length,
			members,
			representativeCycle: representativeCycleForScc(members, allStaticAdj),
		}));

	// Transitive check: can any src/dom/vibebox/* file reach src/electron/* via runtime static imports?
	const transitiveVibeboxToElectron = [];
	for (const n of nodes) {
		if (!n.startsWith('src/dom/vibebox/')) continue;
		const chain = findShortestPathTo(n, runtimeStaticAdj, (target) => target.startsWith('src/electron/'));
		if (chain) {
			transitiveVibeboxToElectron.push({
				from: n,
				to: chain[chain.length - 1],
				path: chain,
			});
		}
	}

	// WASM C ABI parity check.
	const rustExports = parseRustNativeWinExports(RUST_NATIVE_WIN_PATH);
	const tsParsed = parseTsNativeWinExports(TS_NATIVE_WIN_PATH);
	const wasmAbi = compareWasmAbi(rustExports, tsParsed);

	const elapsedMs = Math.round(performance.now() - t0);

	const totalFindings =
		runtimeCycles.length +
		directVibeboxToElectron.length +
		transitiveVibeboxToElectron.length +
		unresolvedRelativeImports.length +
		wasmAbi.missingInTs.length +
		wasmAbi.missingInRust.length +
		wasmAbi.signatureMismatches.length;

	const report = {
		generatedAt: new Date().toISOString(),
		elapsedMs,
		roots: SCAN_ROOTS,
		summary: {
			nodesScanned: nodes.length,
			domainCounts,
			totalEdges,
			staticRuntimeEdges,
			typeOnlyEdges,
			dynamicEdges,
			externalPackageEdges,
			unresolvedRelativeImports: unresolvedRelativeImports.length,
			runtimeCircularSccs: runtimeCycles.length,
			typeOnlyCircularSccs: typeOnlyCycles.length,
			viteDirectVibeboxToElectronViolations: directVibeboxToElectron.length,
			viteTransitiveVibeboxToElectronPaths: transitiveVibeboxToElectron.length,
			electronToVibeboxEdges: directElectronToVibebox.length,
			wasmRustExports: wasmAbi.rustExportCount,
			wasmTsDeclarations: wasmAbi.tsDeclarationCount,
			wasmMatched: wasmAbi.matchedCount,
			wasmMissingInTs: wasmAbi.missingInTs.length,
			wasmMissingInRust: wasmAbi.missingInRust.length,
			wasmSignatureMismatches: wasmAbi.signatureMismatches.length,
			totalFindings,
		},
		circularImports: {
			runtime: runtimeCycles,
			typeOnly: typeOnlyCycles,
		},
		viteChunkBoundary: {
			rule: 'src/dom/vibebox/* must never import src/electron/*',
			directViolations: directVibeboxToElectron,
			transitiveStaticPaths: transitiveVibeboxToElectron,
			reverseEdgesElectronToVibebox: directElectronToVibebox,
		},
		unresolvedRelativeImports,
		wasmAbiParity: wasmAbi,
		graph: nodeDetails,
	};

	fs.mkdirSync(OUT_DIR, { recursive: true });
	fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2) + '\n', 'utf8');

	// Concise stdout summary.
	console.log(`TS module graph audit complete in ${elapsedMs} ms`);
	console.log(`Nodes scanned: ${nodes.length} (dom=${domainCounts['src/dom']}, electron=${domainCounts['src/electron']}, dos=${domainCounts['src/dos']})`);
	console.log(`Edges: ${totalEdges} total (static_runtime=${staticRuntimeEdges}, type_only=${typeOnlyEdges}, dynamic=${dynamicEdges}, external=${externalPackageEdges})`);
	console.log(`Unresolved relative imports: ${unresolvedRelativeImports.length}`);
	console.log(`Circular imports (runtime SCCs): ${runtimeCycles.length}`);
	for (const c of runtimeCycles) {
		console.log(`  - [size ${c.size}] ${c.representativeCycle.join(' -> ')}`);
	}
	console.log(`Circular imports (type-only SCCs): ${typeOnlyCycles.length}`);
	for (const c of typeOnlyCycles) {
		console.log(`  - [size ${c.size}] ${c.representativeCycle.join(' -> ')}`);
	}
	console.log(`Vite chunk violations (src/dom/vibebox/* -> src/electron/*): direct=${directVibeboxToElectron.length}, transitive_static=${transitiveVibeboxToElectron.length}`);
	for (const v of directVibeboxToElectron) {
		console.log(`  - ${v.from}:${v.line} -> ${v.to} (${v.specifier})`);
	}
	console.log(`WASM C ABI parity (${RUST_NATIVE_WIN_PATH} vs ${TS_NATIVE_WIN_PATH}):`);
	console.log(`  rust=${wasmAbi.rustExportCount}, ts=${wasmAbi.tsDeclarationCount}, matched=${wasmAbi.matchedCount}, missing_in_ts=${wasmAbi.missingInTs.length}, missing_in_rust=${wasmAbi.missingInRust.length}, sig_mismatches=${wasmAbi.signatureMismatches.length}`);
	if (wasmAbi.missingInTs.length > 0) {
		console.log(`  missing in TS: ${wasmAbi.missingInTs.map((x) => `${x.name} (rust:${x.rustLine})`).join(', ')}`);
	}
	if (wasmAbi.missingInRust.length > 0) {
		console.log(`  missing in Rust: ${wasmAbi.missingInRust.map((x) => `${x.name}${x.tsOptional ? '?' : ''} (ts:${x.tsLine})`).join(', ')}`);
	}
	if (wasmAbi.signatureMismatches.length > 0) {
		for (const m of wasmAbi.signatureMismatches) {
			console.log(`  signature mismatch: ${m.name} (${m.issues.join('; ')})`);
		}
	}
	console.log(`Total findings: ${totalFindings}`);
	console.log(`Report written: ${OUT_JSON}`);
}

main();

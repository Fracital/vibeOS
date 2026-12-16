// Real Electron ASAR CommonJS & ESM main.js / preload.js loader for vibeOS.
import { assetUrl, type DesktopAPI } from '../dom/types';
import { parseAsar, type AsarArchive } from './asar';
import { BrowserWindow } from './browserWindow';
import { createNodeShims, type NodeShimRegistry } from './nodeShims';
import { prewarmElectronRewriter } from './rewriter';
import { createElectronRuntime, type ElectronAppRuntime } from './runtime';
import { handlePuterApiFetch } from './puterAiBackend';
import { wispFetch } from './wispNet';

export interface LaunchAsarAppOptions {
	appId: string;
	name: string;
	icon?: string;
	fallbackUrl?: string;
	width?: number;
	height?: number;
	argv?: string[];
	env?: Record<string, string>;
	resolveSchemeToIframeUrl?: (url: string) => string | null;
}

export interface AsarPackageManifest {
	name?: string;
	productName?: string;
	version?: string;
	main?: string;
	type?: 'module' | 'commonjs' | string;
}

export interface BootedAsarSession {
	manifest: AsarPackageManifest;
	asar: AsarArchive;
	runtime: ElectronAppRuntime;
	shims: NodeShimRegistry;
	mainExports: unknown;
	bootError: unknown | null;
}

function normalizePosix(p: string): string {
	const cleaned = p.replace(/\\/g, '/');
	const isAbs = cleaned.startsWith('/');
	const parts: string[] = [];
	for (const seg of cleaned.split('/')) {
		if (!seg || seg === '.') continue;
		if (seg === '..') parts.pop();
		else parts.push(seg);
	}
	return (isAbs ? '/' : '') + parts.join('/');
}

function dirnamePosix(p: string): string {
	const norm = normalizePosix(p);
	const idx = norm.lastIndexOf('/');
	if (idx === -1) return '.';
	if (idx === 0) return '/';
	return norm.slice(0, idx);
}

function probeAsarFile(asar: AsarArchive, rawPath: string): string | null {
	const norm = normalizePosix(rawPath).replace(/^\/+/, '');
	if (!norm) return null;
	const probes = [
		norm,
		`${norm}.js`,
		`${norm}.cjs`,
		`${norm}.mjs`,
		`${norm}.json`,
		`${norm}/index.js`,
		`${norm}/index.cjs`,
		`${norm}/index.mjs`,
	];
	for (const probe of probes) {
		if (asar.exists(probe) && asar.stat(probe).isFile()) {
			return probe;
		}
	}
	return null;
}

function unwrapExportTarget(target: unknown): string | null {
	if (typeof target === 'string') return target;
	if (Array.isArray(target)) {
		for (const item of target) {
			const hit = unwrapExportTarget(item);
			if (hit) return hit;
		}
		return null;
	}
	if (target && typeof target === 'object') {
		const rec = target as Record<string, unknown>;
		for (const cond of ['require', 'node', 'default', 'import']) {
			if (Object.prototype.hasOwnProperty.call(rec, cond)) {
				const hit = unwrapExportTarget(rec[cond]);
				if (hit) return hit;
			}
		}
	}
	return null;
}

function resolvePackageExports(exportsField: unknown, subpath: string): string | null {
	if (typeof exportsField === 'string') {
		return subpath === '.' ? exportsField : null;
	}
	if (!exportsField || typeof exportsField !== 'object') return null;
	const rec = exportsField as Record<string, unknown>;
	// Shorthand condition object (no '.' keys)
	const keys = Object.keys(rec);
	if (keys.length > 0 && !keys[0].startsWith('.')) {
		return subpath === '.' ? unwrapExportTarget(rec) : null;
	}
	if (Object.prototype.hasOwnProperty.call(rec, subpath)) {
		return unwrapExportTarget(rec[subpath]);
	}
	for (const [pattern, target] of Object.entries(rec)) {
		const starIdx = pattern.indexOf('*');
		if (starIdx === -1) continue;
		const prefix = pattern.slice(0, starIdx);
		const suffix = pattern.slice(starIdx + 1);
		if (subpath.startsWith(prefix) && subpath.endsWith(suffix) && subpath.length >= prefix.length + suffix.length) {
			const matched = subpath.slice(prefix.length, subpath.length - suffix.length);
			const rawTarget = unwrapExportTarget(target);
			if (rawTarget) {
				return rawTarget.replace(/\*/g, matched);
			}
		}
	}
	return null;
}

function resolveAsarNodeModule(asar: AsarArchive, baseDirRel: string, request: string): string | null {
	let pkgName: string;
	let subpath: string;
	if (request.startsWith('@')) {
		const parts = request.split('/');
		if (parts.length < 2) return null;
		pkgName = `${parts[0]}/${parts[1]}`;
		subpath = parts.length > 2 ? `./${parts.slice(2).join('/')}` : '.';
	} else {
		const slash = request.indexOf('/');
		if (slash === -1) {
			pkgName = request;
			subpath = '.';
		} else {
			pkgName = request.slice(0, slash);
			subpath = `./${request.slice(slash + 1)}`;
		}
	}

	// Walk up directories from baseDirRel to root looking for node_modules/<pkgName>
	const dirs: string[] = [];
	let cur = baseDirRel ? normalizePosix(baseDirRel).replace(/^\/+/, '') : '';
	while (true) {
		dirs.push(cur);
		if (!cur || cur === '.') break;
		const parent = dirnamePosix(cur);
		if (parent === cur || parent === '.') {
			dirs.push('');
			break;
		}
		cur = parent;
	}

	for (const dir of dirs) {
		const pkgRoot = dir ? `${dir}/node_modules/${pkgName}` : `node_modules/${pkgName}`;
		const pkgJsonPath = `${pkgRoot}/package.json`;
		if (asar.exists(pkgJsonPath) && asar.stat(pkgJsonPath).isFile()) {
			try {
				const pkgJson = JSON.parse(asar.readText(pkgJsonPath)) as {
					main?: string;
					module?: string;
					exports?: unknown;
				};
				if (pkgJson.exports !== undefined) {
					const exportTarget = resolvePackageExports(pkgJson.exports, subpath);
					if (exportTarget) {
						const hit = probeAsarFile(asar, `${pkgRoot}/${exportTarget}`);
						if (hit) return hit;
					}
				}
				if (subpath === '.') {
					const mainRel = pkgJson.main || pkgJson.module || 'index.js';
					const hit = probeAsarFile(asar, `${pkgRoot}/${mainRel}`);
					if (hit) return hit;
				}
			} catch {
				// Ignore malformed package.json
			}
		}
		const directPath = subpath === '.' ? pkgRoot : `${pkgRoot}/${subpath.slice(2)}`;
		const hit = probeAsarFile(asar, directPath);
		if (hit) return hit;
	}
	return null;
}

function resolveAsarEntry(asar: AsarArchive, baseDirRel: string, request: string, appPath: string): string | null {
	let candidate = request.replace(/\\/g, '/');
	if (candidate.startsWith('file://')) {
		try {
			candidate = decodeURIComponent(new URL(candidate).pathname);
		} catch {
			return null;
		}
	}
	if (candidate.startsWith(`${appPath}/`)) {
		candidate = candidate.slice(appPath.length + 1);
	} else if (candidate.startsWith('./') || candidate.startsWith('../') || candidate === '.' || candidate === '..') {
		candidate = baseDirRel ? `${baseDirRel}/${candidate}` : candidate;
	} else if (candidate.startsWith('/')) {
		candidate = candidate.slice(1);
	} else {
		return resolveAsarNodeModule(asar, baseDirRel, candidate);
	}

	return probeAsarFile(asar, candidate);
}

const REGEX_PRECEDING_KEYWORDS = new Set([
	'return',
	'case',
	'throw',
	'typeof',
	'void',
	'delete',
	'in',
	'instanceof',
	'new',
	'of',
	'yield',
	'await',
	'else',
	'do',
	'export',
	'default',
]);

function isIdentStart(ch: string): boolean {
	const c = ch.charCodeAt(0);
	return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}

function isIdentPart(ch: string): boolean {
	const c = ch.charCodeAt(0);
	return isIdentStart(ch) || (c >= 48 && c <= 57);
}

function parseNamedBindings(raw: string): string {
	const items = raw
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
	return items
		.map((item) => {
			const asMatch = item.match(/^([\w$]+)\s+as\s+([\w$]+)$/);
			if (asMatch) {
				return `${asMatch[1]}:${asMatch[2]}`;
			}
			return item;
		})
		.join(',');
}

/**
 * Transforms ES module syntax (static import/export, dynamic import(), import.meta)
 * into sandbox-executable CommonJS using __esm_require, __esm_default, __dynamic_import,
 * and __import_meta helpers. Single-pass lexical scan safe for minified bundles.
 */
export function transformEsmToCjs(source: string): string {
	const len = source.length;
	const out: string[] = [];
	let i = 0;
	let braceDepth = 0;
	let lastTokenKind: 'value' | 'punct' | 'keyword' = 'punct';
	let lastPunct = '';
	let tempCounter = 0;

	const skipWsAndComments = (pos: number): number => {
		while (pos < len) {
			const c = source[pos];
			if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
				pos++;
			} else if (c === '/' && source[pos + 1] === '/') {
				pos += 2;
				while (pos < len && source[pos] !== '\n') pos++;
			} else if (c === '/' && source[pos + 1] === '*') {
				pos += 2;
				while (pos < len && !(source[pos] === '*' && source[pos + 1] === '/')) pos++;
				pos = Math.min(len, pos + 2);
			} else {
				break;
			}
		}
		return pos;
	};

	const readStringLiteral = (pos: number): { value: string; raw: string; end: number } | null => {
		const q = source[pos];
		if (q !== '"' && q !== "'") return null;
		let p = pos + 1;
		while (p < len) {
			const ch = source[p];
			if (ch === '\\') {
				p += 2;
			} else if (ch === q) {
				const raw = source.slice(pos, p + 1);
				return { value: source.slice(pos + 1, p), raw, end: p + 1 };
			} else {
				p++;
			}
		}
		return null;
	};

	const readIdent = (pos: number): { name: string; end: number } | null => {
		if (pos >= len || !isIdentStart(source[pos])) return null;
		let p = pos + 1;
		while (p < len && isIdentPart(source[p])) p++;
		return { name: source.slice(pos, p), end: p };
	};

	const canStartRegex = (): boolean => {
		if (lastTokenKind === 'keyword') return true;
		if (lastTokenKind === 'punct') {
			return lastPunct !== ')' && lastPunct !== ']' && lastPunct !== '++' && lastPunct !== '--';
		}
		return false;
	};

	// Track template literal brace nesting so `${...}` returns to template scanning.
	const templateBraceStack: number[] = [];

	while (i < len) {
		const ch = source[i];

		// Line comment
		if (ch === '/' && source[i + 1] === '/') {
			const start = i;
			i += 2;
			while (i < len && source[i] !== '\n') i++;
			out.push(source.slice(start, i));
			continue;
		}

		// Block comment
		if (ch === '/' && source[i + 1] === '*') {
			const start = i;
			i += 2;
			while (i < len && !(source[i] === '*' && source[i + 1] === '/')) i++;
			i = Math.min(len, i + 2);
			out.push(source.slice(start, i));
			continue;
		}

		// Single or double quoted string
		if (ch === '"' || ch === "'") {
			const start = i;
			i++;
			while (i < len) {
				if (source[i] === '\\') i += 2;
				else if (source[i] === ch) {
					i++;
					break;
				} else i++;
			}
			out.push(source.slice(start, i));
			lastTokenKind = 'value';
			continue;
		}

		// Template literal
		if (ch === '`') {
			const start = i;
			i++;
			while (i < len) {
				if (source[i] === '\\') {
					i += 2;
				} else if (source[i] === '$' && source[i + 1] === '{') {
					i += 2;
					out.push(source.slice(start, i));
					templateBraceStack.push(braceDepth);
					braceDepth++;
					lastTokenKind = 'punct';
					lastPunct = '{';
					break;
				} else if (source[i] === '`') {
					i++;
					out.push(source.slice(start, i));
					lastTokenKind = 'value';
					break;
				} else {
					i++;
				}
			}
			continue;
		}

		// Closing a template expression `${...}`
		if (ch === '}' && templateBraceStack.length > 0 && braceDepth - 1 === templateBraceStack[templateBraceStack.length - 1]) {
			templateBraceStack.pop();
			braceDepth--;
			const start = i;
			i++;
			while (i < len) {
				if (source[i] === '\\') {
					i += 2;
				} else if (source[i] === '$' && source[i + 1] === '{') {
					i += 2;
					out.push(source.slice(start, i));
					templateBraceStack.push(braceDepth);
					braceDepth++;
					lastTokenKind = 'punct';
					lastPunct = '{';
					break;
				} else if (source[i] === '`') {
					i++;
					out.push(source.slice(start, i));
					lastTokenKind = 'value';
					break;
				} else {
					i++;
				}
			}
			continue;
		}

		// Regex literal
		if (ch === '/' && canStartRegex()) {
			const start = i;
			i++;
			let inClass = false;
			while (i < len) {
				const rc = source[i];
				if (rc === '\\') {
					i += 2;
				} else if (rc === '[') {
					inClass = true;
					i++;
				} else if (rc === ']') {
					inClass = false;
					i++;
				} else if (rc === '/' && !inClass) {
					i++;
					while (i < len && isIdentPart(source[i])) i++;
					break;
				} else if (rc === '\n') {
					break;
				} else {
					i++;
				}
			}
			out.push(source.slice(start, i));
			lastTokenKind = 'value';
			continue;
		}

		// Identifiers & keywords
		if (isIdentStart(ch)) {
			const start = i;
			i++;
			while (i < len && isIdentPart(source[i])) i++;
			const word = source.slice(start, i);

			const isPropertyAccess = lastTokenKind === 'punct' && lastPunct === '.';

			if (!isPropertyAccess && word === 'import') {
				const nextPos = skipWsAndComments(i);
				// import.meta
				if (source[nextPos] === '.') {
					const metaPos = skipWsAndComments(nextPos + 1);
					const metaId = readIdent(metaPos);
					if (metaId && metaId.name === 'meta') {
						out.push('__import_meta');
						i = metaId.end;
						lastTokenKind = 'value';
						continue;
					}
				}
				// Dynamic import(...)
				if (source[nextPos] === '(') {
					out.push('__dynamic_import');
					i = nextPos;
					lastTokenKind = 'value';
					continue;
				}
				// Static import statement (only at top-level brace depth 0)
				if (braceDepth === 0) {
					let p = nextPos;
					// Case 1: import "spec"
					const bareStr = readStringLiteral(p);
					if (bareStr) {
						out.push(`__esm_require(${bareStr.raw})`);
						i = bareStr.end;
						lastTokenKind = 'value';
						continue;
					}
					// Case 2: import * as ns from "spec"
					if (source[p] === '*') {
						p = skipWsAndComments(p + 1);
						const asId = readIdent(p);
						if (asId && asId.name === 'as') {
							p = skipWsAndComments(asId.end);
							const nsId = readIdent(p);
							if (nsId) {
								p = skipWsAndComments(nsId.end);
								const fromId = readIdent(p);
								if (fromId && fromId.name === 'from') {
									p = skipWsAndComments(fromId.end);
									const spec = readStringLiteral(p);
									if (spec) {
										out.push(`var ${nsId.name}=__esm_require(${spec.raw})`);
										i = spec.end;
										lastTokenKind = 'value';
										continue;
									}
								}
							}
						}
					}
					// Case 3: import { a, b as c } from "spec"
					if (source[p] === '{') {
						const closeIdx = source.indexOf('}', p + 1);
						if (closeIdx !== -1) {
							const bindings = parseNamedBindings(source.slice(p + 1, closeIdx));
							let q = skipWsAndComments(closeIdx + 1);
							const fromId = readIdent(q);
							if (fromId && fromId.name === 'from') {
								q = skipWsAndComments(fromId.end);
								const spec = readStringLiteral(q);
								if (spec) {
									out.push(`var{${bindings}}=__esm_require(${spec.raw})`);
									i = spec.end;
									lastTokenKind = 'value';
									continue;
								}
							}
						}
					}
					// Case 4: import def [ , { ... } | , * as ns ] from "spec"
					const defId = readIdent(p);
					if (defId) {
						p = skipWsAndComments(defId.end);
						if (source[p] === ',') {
							p = skipWsAndComments(p + 1);
							if (source[p] === '*') {
								p = skipWsAndComments(p + 1);
								const asId = readIdent(p);
								if (asId && asId.name === 'as') {
									p = skipWsAndComments(asId.end);
									const nsId = readIdent(p);
									if (nsId) {
										p = skipWsAndComments(nsId.end);
										const fromId = readIdent(p);
										if (fromId && fromId.name === 'from') {
											p = skipWsAndComments(fromId.end);
											const spec = readStringLiteral(p);
											if (spec) {
												out.push(`var ${nsId.name}=__esm_require(${spec.raw}),${defId.name}=__esm_default(${nsId.name})`);
												i = spec.end;
												lastTokenKind = 'value';
												continue;
											}
										}
									}
								}
							} else if (source[p] === '{') {
								const closeIdx = source.indexOf('}', p + 1);
								if (closeIdx !== -1) {
									const bindings = parseNamedBindings(source.slice(p + 1, closeIdx));
									let q = skipWsAndComments(closeIdx + 1);
									const fromId = readIdent(q);
									if (fromId && fromId.name === 'from') {
										q = skipWsAndComments(fromId.end);
										const spec = readStringLiteral(q);
										if (spec) {
											const tmp = `__esm_m${++tempCounter}`;
											out.push(`var ${tmp}=__esm_require(${spec.raw}),${defId.name}=__esm_default(${tmp}),{${bindings}}=${tmp}`);
											i = spec.end;
											lastTokenKind = 'value';
											continue;
										}
									}
								}
							}
						} else {
							const fromId = readIdent(p);
							if (fromId && fromId.name === 'from') {
								p = skipWsAndComments(fromId.end);
								const spec = readStringLiteral(p);
								if (spec) {
									out.push(`var ${defId.name}=__esm_default(__esm_require(${spec.raw}))`);
									i = spec.end;
									lastTokenKind = 'value';
									continue;
								}
							}
						}
					}
				}
			}

			// Static export statement at top-level brace depth 0
			if (!isPropertyAccess && word === 'export' && braceDepth === 0) {
				let p = skipWsAndComments(i);
				// export default ...
				const nextId = readIdent(p);
				if (nextId && nextId.name === 'default') {
					out.push('exports.default=');
					i = nextId.end;
					lastTokenKind = 'punct';
					lastPunct = '=';
					continue;
				}
				// export * [as ns] from "spec"
				if (source[p] === '*') {
					p = skipWsAndComments(p + 1);
					const maybeAs = readIdent(p);
					if (maybeAs && maybeAs.name === 'as') {
						p = skipWsAndComments(maybeAs.end);
						const nsId = readIdent(p);
						if (nsId) {
							p = skipWsAndComments(nsId.end);
							const fromId = readIdent(p);
							if (fromId && fromId.name === 'from') {
								p = skipWsAndComments(fromId.end);
								const spec = readStringLiteral(p);
								if (spec) {
									out.push(`exports.${nsId.name}=__esm_require(${spec.raw})`);
									i = spec.end;
									lastTokenKind = 'value';
									continue;
								}
							}
						}
					} else if (maybeAs && maybeAs.name === 'from') {
						p = skipWsAndComments(maybeAs.end);
						const spec = readStringLiteral(p);
						if (spec) {
							out.push(`Object.assign(exports,__esm_require(${spec.raw}))`);
							i = spec.end;
							lastTokenKind = 'value';
							continue;
						}
					}
				}
				// export { a, b as c } [from "spec"]
				if (source[p] === '{') {
					const closeIdx = source.indexOf('}', p + 1);
					if (closeIdx !== -1) {
						const rawList = source.slice(p + 1, closeIdx);
						let q = skipWsAndComments(closeIdx + 1);
						const fromId = readIdent(q);
						const items = rawList
							.split(',')
							.map((s) => s.trim())
							.filter(Boolean);
						if (fromId && fromId.name === 'from') {
							q = skipWsAndComments(fromId.end);
							const spec = readStringLiteral(q);
							if (spec) {
								const tmp = `__esm_e${++tempCounter}`;
								const assigns = items.map((item) => {
									const asMatch = item.match(/^([\w$]+)\s+as\s+([\w$]+)$/);
									if (asMatch) return `exports.${asMatch[2]}=${tmp}.${asMatch[1]}`;
									return `exports.${item}=${tmp}.${item}`;
								});
								out.push(`var ${tmp}=__esm_require(${spec.raw});${assigns.join(';')}`);
								i = spec.end;
								lastTokenKind = 'value';
								continue;
							}
						} else {
							const assigns = items.map((item) => {
								const asMatch = item.match(/^([\w$]+)\s+as\s+([\w$]+)$/);
								if (asMatch) return `exports.${asMatch[2]}=${asMatch[1]}`;
								return `exports.${item}=${item}`;
							});
							out.push(assigns.join(';'));
							i = closeIdx + 1;
							lastTokenKind = 'value';
							continue;
						}
					}
				}
				// export [async] function/class/const/let/var name
				if (nextId && (nextId.name === 'const' || nextId.name === 'let' || nextId.name === 'var' || nextId.name === 'function' || nextId.name === 'class' || nextId.name === 'async')) {
					let declPos = nextId.end;
					let declKind = nextId.name;
					if (declKind === 'async') {
						declPos = skipWsAndComments(declPos);
						const fnId = readIdent(declPos);
						if (fnId && fnId.name === 'function') {
							declPos = fnId.end;
						}
					}
					declPos = skipWsAndComments(declPos);
					if (source[declPos] === '*') declPos = skipWsAndComments(declPos + 1);
					const sym = readIdent(declPos);
					if (sym && (declKind === 'function' || declKind === 'class' || declKind === 'async')) {
						// Strip `export` keyword and attach to exports via deferred assignment at end of file.
						out.push(`;exports.${sym.name}=`);
						// Actually for `export function foo(){}` / `export class Foo{}`, keep declaration and expose it.
						out.pop();
						out.push(source.slice(p, sym.end));
						// Emit an alias on module end via a small inline hook is tricky for hoisting;
						// instead keep the declaration and bind at module exit.
						out.pop();
						out.push(`;Object.defineProperty(exports,${JSON.stringify(sym.name)},{enumerable:true,get:function(){return ${sym.name}}});`);
						i = p;
						lastTokenKind = 'punct';
						lastPunct = ';';
						continue;
					} else if (sym) {
						out.push(`;Object.defineProperty(exports,${JSON.stringify(sym.name)},{enumerable:true,get:function(){return ${sym.name}}});`);
						i = p;
						lastTokenKind = 'punct';
						lastPunct = ';';
						continue;
					}
				}
			}

			out.push(word);
			lastTokenKind = REGEX_PRECEDING_KEYWORDS.has(word) ? 'keyword' : 'value';
			continue;
		}

		// Numbers
		if (ch >= '0' && ch <= '9') {
			const start = i;
			i++;
			while (i < len && (isIdentPart(source[i]) || source[i] === '.')) i++;
			out.push(source.slice(start, i));
			lastTokenKind = 'value';
			continue;
		}

		// Whitespace
		if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
			out.push(ch);
			i++;
			continue;
		}

		// Braces
		if (ch === '{') {
			braceDepth++;
			out.push(ch);
			lastTokenKind = 'punct';
			lastPunct = '{';
			i++;
			continue;
		}
		if (ch === '}') {
			braceDepth = Math.max(0, braceDepth - 1);
			out.push(ch);
			lastTokenKind = 'punct';
			lastPunct = '}';
			i++;
			continue;
		}

		// Two-char ++ / -- for regex disambiguation
		if ((ch === '+' && source[i + 1] === '+') || (ch === '-' && source[i + 1] === '-')) {
			const pair = ch + ch;
			out.push(pair);
			lastTokenKind = 'punct';
			lastPunct = pair;
			i += 2;
			continue;
		}

		out.push(ch);
		lastTokenKind = 'punct';
		lastPunct = ch;
		i++;
	}

	return out.join('');
}

export function bootAsarBytes(
	api: DesktopAPI,
	bytes: Uint8Array,
	options: LaunchAsarAppOptions
): BootedAsarSession {
	return bootAsarArchive(api, parseAsar(bytes), options);
}

export function bootAsarArchive(
	api: DesktopAPI,
	asar: AsarArchive,
	options: LaunchAsarAppOptions
): BootedAsarSession {
	const manifest: AsarPackageManifest = asar.exists('package.json')
		? (JSON.parse(asar.readText('package.json')) as AsarPackageManifest)
		: {};

	const appPath = `/opt/${options.appId}/resources/app.asar`;
	const resolvedName = options.name || manifest.productName || manifest.name || options.appId;
	const resolvedVersion = manifest.version ?? '1.0.0';
	const isPackageEsm = manifest.type === 'module';

	BrowserWindow.setDesktopAPI(api);
	void prewarmElectronRewriter();

	let runtimeRef: ElectronAppRuntime | null = null;
	let requireBridge: ((id: string, fromPath?: string) => unknown) | null = null;

	const shims = createNodeShims({
		appId: options.appId,
		appPath,
		asar,
		argv: options.argv,
		env: options.env,
		openExternal: (url: string) => runtimeRef?.shell.openExternal(url),
		requireResolver: (id: string, fromPath?: string) => {
			if (requireBridge) return requireBridge(id, fromPath);
			return shims.resolveBuiltin(id) ?? {};
		},
	});
	const runtime = createElectronRuntime(api, {
		appId: options.appId,
		name: resolvedName,
		version: resolvedVersion,
		appPath,
		icon: options.icon,
		asar,
		fs: shims.fs,
		deferReady: true,
		resolveSchemeToIframeUrl: options.resolveSchemeToIframeUrl,
	});
	runtimeRef = runtime;

	const mainRuntimeExport = {
		...runtime,
		ipcRenderer: undefined,
	};
	const electronModule = {
		...mainRuntimeExport,
		default: mainRuntimeExport,
	};

	const moduleCache: Record<
		string,
		{ exports: unknown; id: string; filename: string; loaded: boolean; readyPromise?: Promise<unknown> }
	> = {};
	const AsyncFunctionCtor = Object.getPrototypeOf(async function () {}).constructor as new (
		...args: string[]
	) => (...args: unknown[]) => Promise<unknown>;

	const wrapTimerHandle = (rawId: unknown) => {
		const rawObj = rawId && typeof rawId === 'object' ? (rawId as { ref?: () => void; unref?: () => void; refresh?: () => void; hasRef?: () => boolean }) : null;
		let reffed = true;
		const handle = {
			_id: rawId,
			ref() {
				reffed = true;
				rawObj?.ref?.();
				return handle;
			},
			unref() {
				reffed = false;
				rawObj?.unref?.();
				return handle;
			},
			refresh() {
				rawObj?.refresh?.();
				return handle;
			},
			hasRef() {
				return rawObj?.hasRef ? rawObj.hasRef() : reffed;
			},
			[Symbol.toPrimitive]() {
				return Number(rawId);
			},
		};
		return handle;
	};
	const unwrapTimerId = (handle: unknown): ReturnType<typeof globalThis.setTimeout> => {
		if (handle && typeof handle === 'object' && '_id' in (handle as Record<string, unknown>)) {
			return (handle as { _id: ReturnType<typeof globalThis.setTimeout> })._id;
		}
		return handle as ReturnType<typeof globalThis.setTimeout>;
	};
	const nodeSetTimeout = (cb: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) =>
		wrapTimerHandle(globalThis.setTimeout(() => cb(...args), delay));
	const nodeClearTimeout = (handle: unknown): void => {
		globalThis.clearTimeout(unwrapTimerId(handle));
	};
	const nodeSetInterval = (cb: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) =>
		wrapTimerHandle(globalThis.setInterval(() => cb(...args), delay));
	const nodeClearInterval = (handle: unknown): void => {
		globalThis.clearInterval(unwrapTimerId(handle));
	};
	const setImmediateShim = (cb: (...args: unknown[]) => void, ...args: unknown[]) =>
		wrapTimerHandle(globalThis.setTimeout(() => cb(...args), 0));
	const clearImmediateShim = (handle: unknown): void => {
		globalThis.clearTimeout(unwrapTimerId(handle));
	};

	const sandboxFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const urlStr =
			typeof input === 'string'
				? input
				: input instanceof URL
					? input.href
					: input && typeof input === 'object' && 'url' in input
						? String(input.url)
						: '';

		if (urlStr.startsWith('file://')) {
			try {
				const filePath = decodeURIComponent(new URL(urlStr).pathname);
				const norm = filePath.replace(/\\/g, '/');
				const rel = norm.startsWith(`${appPath}/`) ? norm.slice(appPath.length + 1) : norm.replace(/^\/+/, '');
				if (rel && asar.exists(rel) && asar.stat(rel).isFile()) {
					const bytes = asar.readFile(rel);
					return new Response(new Uint8Array(bytes), { status: 200 });
				}
				if (shims.fs.existsSync(filePath)) {
					const data = shims.fs.readFileSync(filePath);
					const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
					return new Response(bytes, { status: 200 });
				}
			} catch {
				// Fall through to 404 response.
			}
			return new Response(null, { status: 404 });
		}

		const schemeMatch = urlStr.match(/^([a-z][a-z0-9+.-]*):\/\//i);
		if (schemeMatch) {
			const scheme = schemeMatch[1].toLowerCase();
			if (scheme !== 'http' && scheme !== 'https' && runtime.protocol.isProtocolHandled(scheme)) {
				const hit = await runtime._resolveProtocolUrl(urlStr);
				if (hit) {
					return new Response(new Uint8Array(hit.bytes), {
						status: 200,
						headers: { 'Content-Type': hit.mimeType },
					});
				}
				return new Response(null, { status: 404 });
			}
		}

		if (urlStr) {
			const claudeShim = (globalThis as Record<string, unknown>).__vibeosClaudeDesktopShim as
				| { handleFetch?: (url: string, init?: RequestInit) => Promise<Response | null> }
				| undefined;
			if (claudeShim && typeof claudeShim.handleFetch === 'function') {
				const claudeRes = await claudeShim.handleFetch(urlStr, init);
				if (claudeRes) {
					return claudeRes;
				}
			}
			const puterResponse = await handlePuterApiFetch(urlStr, init);
			if (puterResponse) {
				return puterResponse;
			}
		}

		return wispFetch(input, init);
	};

	const electronRt = {
		spread: <T>(v: T): T => v,
		wrap: <T>(v: T): T => v,
		meta: (url: string) => ({ url }),
		access: (obj: unknown, key: PropertyKey) =>
			obj != null ? (obj as Record<PropertyKey, unknown>)[key] : undefined,
		eval: (code: unknown) => code,
	};
	(globalThis as Record<string, unknown>).__electron_rt = electronRt;

	const sandboxGlobal = new Proxy(globalThis as Record<string | symbol, unknown>, {
		get(target, prop, receiver) {
			if (prop === '__electron_rt') return electronRt;
			if (prop === 'fetch') return sandboxFetch;
			if (prop === 'process') return shims.process;
			if (prop === 'Buffer') return shims.Buffer;
			if (prop === 'setImmediate') return setImmediateShim;
			if (prop === 'clearImmediate') return clearImmediateShim;
			if (prop === 'setTimeout') return nodeSetTimeout;
			if (prop === 'clearTimeout') return nodeClearTimeout;
			if (prop === 'setInterval') return nodeSetInterval;
			if (prop === 'clearInterval') return nodeClearInterval;
			if (prop === 'global' || prop === 'globalThis') return receiver;
			const value = Reflect.get(target, prop, target);
			return typeof value === 'function' ? value.bind(target) : value;
		},
		has(target, prop) {
			if (
				prop === '__electron_rt' ||
				prop === 'fetch' ||
				prop === 'process' ||
				prop === 'Buffer' ||
				prop === 'global' ||
				prop === 'globalThis'
			) {
				return true;
			}
			return Reflect.has(target, prop);
		},
	});

	const esmDefault = (mod: unknown): unknown => {
		if (mod && typeof mod === 'object' && 'default' in (mod as Record<string, unknown>)) {
			return (mod as Record<string, unknown>).default;
		}
		return mod;
	};

	const wrapEsmNamespace = (mod: unknown): Record<string, unknown> => {
		if (mod && typeof mod === 'object') {
			const rec = mod as Record<string, unknown>;
			if ('default' in rec) return rec;
			return { ...rec, default: mod };
		}
		return { default: mod };
	};

	const resolveFromDir = (relDir: string, request: string, normRel: string): unknown => {
		if (
			request === 'electron' ||
			request === 'electron/main' ||
			request === 'electron/common' ||
			request === 'electron/renderer'
		) {
			return electronModule;
		}
		const builtin = shims.resolveBuiltin(request);
		if (builtin !== undefined) {
			return builtin;
		}
		if (request.endsWith('.node')) {
			const baseName = request.slice(request.lastIndexOf('/') + 1);
			const byBase = shims.resolveBuiltin(baseName);
			if (byBase !== undefined) return byBase;
			const stripped = baseName.replace(/\.node$/i, '').replace(/-(x64|arm64|ia32|linux|darwin|win32)$/i, '');
			const byStem = shims.resolveBuiltin(stripped);
			if (byStem !== undefined) return byStem;
		}
		const resolvedRel = resolveAsarEntry(asar, relDir === '.' ? '' : relDir, request, appPath);
		if (resolvedRel) {
			return loadModule(resolvedRel);
		}
		// Also try loading JSON/JS from the virtual overlay FS if it exists outside the ASAR.
		if (request.startsWith('/') || request.startsWith('file://')) {
			try {
				const fsPath = request.startsWith('file://') ? decodeURIComponent(new URL(request).pathname) : request;
				const candidates = [fsPath, `${fsPath}.js`, `${fsPath}.cjs`, `${fsPath}.json`, `${fsPath}/index.js`];
				const resolvedFsPath = candidates.find((p) => {
					try {
						return shims.fs.existsSync(p) && shims.fs.statSync(p).isFile();
					} catch {
						return false;
					}
				});
				if (resolvedFsPath) {
					if (resolvedFsPath.endsWith('.json')) {
						return JSON.parse(String(shims.fs.readFileSync(resolvedFsPath, 'utf8')));
					}
					if (resolvedFsPath.endsWith('.js') || resolvedFsPath.endsWith('.cjs') || resolvedFsPath.endsWith('.mjs')) {
						return loadExternalJsModule(resolvedFsPath);
					}
				}
			} catch (err) {
				console.warn(`[electron/loader] Failed loading external module '${request}':`, err);
				throw err;
			}
		}
		// Graceful empty stub for optional/native modules not bundled in the ASAR.
		console.warn(`[electron/loader] Stubbing unresolved module '${request}' requested by '${normRel}'`);
		return {};
	};

	const loadExternalJsModule = (fsPath: string): unknown => {
		const cacheKey = `fs:${fsPath}`;
		if (Object.prototype.hasOwnProperty.call(moduleCache, cacheKey)) {
			return moduleCache[cacheKey].exports;
		}
		const fullDirname = dirnamePosix(fsPath);
		const modRecord: {
			id: string;
			filename: string;
			exports: Record<string, unknown>;
			loaded: boolean;
		} = {
			id: fsPath,
			filename: fsPath,
			exports: {} as Record<string, unknown>,
			loaded: false,
		};
		moduleCache[cacheKey] = modRecord;

		const rawSource = String(shims.fs.readFileSync(fsPath, 'utf8'));
		const isEsm = fsPath.endsWith('.mjs');
		const source = isEsm ? transformEsmToCjs(rawSource) : rawSource;
		const body = `${source}\n//# sourceURL=${fsPath}`;

		const extRequire = Object.assign(
			(req: string): unknown => {
				if (req.startsWith('./') || req.startsWith('../')) {
					const absReq = normalizePosix(`${fullDirname}/${req}`);
					return resolveFromDir('.', absReq, fsPath);
				}
				return resolveFromDir('.', req, fsPath);
			},
			{
				resolve: (req: string): string => {
					if (req.startsWith('./') || req.startsWith('../')) {
						return normalizePosix(`${fullDirname}/${req}`);
					}
					return req;
				},
				cache: moduleCache,
				extensions: ((shims.modules.module as Record<string, unknown>)?._extensions ?? {
					'.js': () => undefined,
					'.json': () => undefined,
					'.node': () => undefined,
				}) as Record<string, unknown>,
			}
		);

		const wrapper = new Function(
			'exports',
			'require',
			'module',
			'__filename',
			'__dirname',
			'process',
			'Buffer',
			'global',
			'globalThis',
			'setImmediate',
			'clearImmediate',
			'setTimeout',
			'clearTimeout',
			'setInterval',
			'clearInterval',
			'fetch',
			body
		);
		wrapper(
			modRecord.exports,
			extRequire,
			modRecord,
			fsPath,
			fullDirname,
			shims.process,
			shims.Buffer,
			sandboxGlobal,
			sandboxGlobal,
			setImmediateShim,
			clearImmediateShim,
			nodeSetTimeout,
			nodeClearTimeout,
			nodeSetInterval,
			nodeClearInterval,
			sandboxFetch
		);
		modRecord.loaded = true;
		return modRecord.exports;
	};

	const loadModule = (relPath: string): unknown => {
		const normRel = normalizePosix(relPath).replace(/^\/+/, '');
		if (Object.prototype.hasOwnProperty.call(moduleCache, normRel)) {
			return moduleCache[normRel].exports;
		}

		const fullFilename = `${appPath}/${normRel}`;
		const fullDirname = dirnamePosix(fullFilename);
		const relDir = dirnamePosix(normRel);
		const modRecord: {
			id: string;
			filename: string;
			exports: Record<string, unknown>;
			loaded: boolean;
			readyPromise?: Promise<unknown>;
		} = {
			id: fullFilename,
			filename: fullFilename,
			exports: {} as Record<string, unknown>,
			loaded: false,
		};
		moduleCache[normRel] = modRecord;

		if (normRel.endsWith('.json')) {
			modRecord.exports = JSON.parse(asar.readText(normRel)) as Record<string, unknown>;
			modRecord.loaded = true;
			return modRecord.exports;
		}

		const rawSource = asar.readText(normRel);
		const isEsm =
			normRel.endsWith('.mjs') ||
			(!normRel.endsWith('.cjs') && isPackageEsm);
		const source = isEsm ? transformEsmToCjs(rawSource) : rawSource;

		const localRequire = Object.assign(
			(request: string): unknown => resolveFromDir(relDir, request, normRel),
			{
				resolve: (request: string): string => {
					const resolvedRel = resolveAsarEntry(asar, relDir === '.' ? '' : relDir, request, appPath);
					return resolvedRel ? `${appPath}/${resolvedRel}` : request;
				},
				cache: moduleCache,
				extensions: ((shims.modules.module as Record<string, unknown>)?._extensions ?? {
					'.js': () => undefined,
					'.json': () => undefined,
					'.node': () => undefined,
				}) as Record<string, unknown>,
			}
		);

		const importMeta = {
			url: `file://${encodeURI(fullFilename)}`,
			dirname: fullDirname,
			filename: fullFilename,
			resolve: (specifier: string): string => {
				const resolvedRel = resolveAsarEntry(asar, relDir === '.' ? '' : relDir, specifier, appPath);
				return resolvedRel ? `file://${encodeURI(`${appPath}/${resolvedRel}`)}` : specifier;
			},
		};

		const dynamicImport = async (specifier: string): Promise<Record<string, unknown>> => {
			const loaded = resolveFromDir(relDir, String(specifier), normRel);
			const resolvedRel = resolveAsarEntry(asar, relDir === '.' ? '' : relDir, String(specifier), appPath);
			if (resolvedRel && moduleCache[resolvedRel]?.readyPromise) {
				await moduleCache[resolvedRel].readyPromise;
				return wrapEsmNamespace(moduleCache[resolvedRel].exports);
			}
			return wrapEsmNamespace(loaded);
		};

		if (isEsm) {
			const paramNames = [
				'exports',
				'require',
				'module',
				'__filename',
				'__dirname',
				'process',
				'Buffer',
				'global',
				'globalThis',
				'setImmediate',
				'clearImmediate',
				'setTimeout',
				'clearTimeout',
				'setInterval',
				'clearInterval',
				'fetch',
				'__esm_require',
				'__esm_default',
				'__dynamic_import',
				'__import_meta',
			];
			const body = `${source}\n//# sourceURL=${fullFilename}`;
			const args = [
				modRecord.exports,
				localRequire,
				modRecord,
				fullFilename,
				fullDirname,
				shims.process,
				shims.Buffer,
				sandboxGlobal,
				sandboxGlobal,
				setImmediateShim,
				clearImmediateShim,
				nodeSetTimeout,
				nodeClearTimeout,
				nodeSetInterval,
				nodeClearInterval,
				sandboxFetch,
				localRequire,
				esmDefault,
				dynamicImport,
				importMeta,
			];

			let wrapper: (...a: unknown[]) => unknown;
			let isTopLevelAwait = false;
			try {
				wrapper = new Function(...paramNames, body) as (...a: unknown[]) => unknown;
			} catch (err) {
				if (err instanceof SyntaxError && /await/i.test(err.message)) {
					wrapper = new AsyncFunctionCtor(...paramNames, body);
					isTopLevelAwait = true;
				} else {
					throw err;
				}
			}

			if (isTopLevelAwait) {
				modRecord.readyPromise = (wrapper(...args) as Promise<unknown>).then(() => {
					modRecord.loaded = true;
					return modRecord.exports;
				});
				return modRecord.exports;
			}
			wrapper(...args);
		} else {
			const body = `${source}\n//# sourceURL=${fullFilename}`;
			const wrapper = new Function(
				'exports',
				'require',
				'module',
				'__filename',
				'__dirname',
				'process',
				'Buffer',
				'global',
				'globalThis',
				'setImmediate',
				'clearImmediate',
				'setTimeout',
				'clearTimeout',
				'setInterval',
				'clearInterval',
				'fetch',
				body
			);

			wrapper(
				modRecord.exports,
				localRequire,
				modRecord,
				fullFilename,
				fullDirname,
				shims.process,
				shims.Buffer,
				sandboxGlobal,
				sandboxGlobal,
				setImmediateShim,
				clearImmediateShim,
				nodeSetTimeout,
				nodeClearTimeout,
				nodeSetInterval,
				nodeClearInterval,
				sandboxFetch
			);
		}
		modRecord.loaded = true;
		return modRecord.exports;
	};

	requireBridge = (id: string, fromPath?: string): unknown => {
		let fromRelDir = '';
		if (fromPath) {
			const norm = normalizePosix(fromPath);
			const rel = norm.startsWith(`${appPath}/`) ? norm.slice(appPath.length + 1) : norm.replace(/^\/+/, '');
			fromRelDir = dirnamePosix(rel);
		}
		return resolveFromDir(fromRelDir, id, fromPath ?? '<createRequire>');
	};

	const mainEntry = (manifest.main ?? 'index.js').replace(/^\.\//, '');
	let mainExports: unknown = undefined;
	let bootError: unknown | null = null;

	try {
		console.info(
			`[electron/loader] Booting ${resolvedName} v${resolvedVersion} (${mainEntry}${isPackageEsm ? ', ESM' : ', CJS'}) from ${appPath}`
		);
		mainExports = loadModule(mainEntry);
		const normMain = normalizePosix(mainEntry).replace(/^\/+/, '');
		const pendingMain = moduleCache[normMain]?.readyPromise;
		if (pendingMain) {
			void pendingMain.then(
				() => runtime._triggerReady(),
				(err) => {
					bootError = err;
					console.warn(`[electron/loader] Async main.js failed for ${resolvedName}:`, err);
					runtime._triggerReady();
				}
			);
		} else {
			runtime._triggerReady();
		}
	} catch (err) {
		bootError = err;
		console.warn(`[electron/loader] Upstream main.js exited early for ${resolvedName}:`, err);
	}

	return {
		manifest,
		asar,
		runtime,
		shims,
		mainExports,
		bootError,
	};
}

const ASAR_CACHE_NAME = 'vibeos-electron-asar-v1';
const asarMemoryCache = new Map<string, AsarArchive>();

interface ChunkedAsarManifest {
	totalSize: number;
	chunks: string[];
}

async function fetchCachedBytes(url: string): Promise<Uint8Array> {
	if (typeof caches !== 'undefined') {
		try {
			const cache = await caches.open(ASAR_CACHE_NAME);
			const cached = await cache.match(url);
			if (cached && cached.ok) {
				return new Uint8Array(await cached.arrayBuffer());
			}
		} catch {
			// CacheStorage may be unavailable in opaque origins or restricted contexts.
		}
	}

	const response = await fetch(url);
	if (!response.ok) {
		throw new Error(`Failed to fetch ASAR chunk '${url}': HTTP ${response.status}`);
	}
	if (typeof caches !== 'undefined') {
		try {
			const cache = await caches.open(ASAR_CACHE_NAME);
			await cache.put(url, response.clone());
		} catch {
			// Ignore CacheStorage quota or security errors.
		}
	}
	return new Uint8Array(await response.arrayBuffer());
}

async function loadChunkedAsar(resolvedManifestUrl: string): Promise<AsarArchive> {
	const manifestRes = await fetch(resolvedManifestUrl);
	if (!manifestRes.ok) {
		throw new Error(
			`Failed to fetch ASAR manifest '${resolvedManifestUrl}': HTTP ${manifestRes.status}`
		);
	}
	const manifest = (await manifestRes.json()) as ChunkedAsarManifest;
	if (!manifest || !Array.isArray(manifest.chunks) || manifest.chunks.length === 0) {
		throw new Error(`Invalid ASAR manifest at '${resolvedManifestUrl}': missing chunks array`);
	}

	const baseUrl = new URL(
		resolvedManifestUrl,
		typeof location !== 'undefined' ? location.href : 'https://localhost/'
	);
	const chunkUrls = manifest.chunks.map((chunkPath) => new URL(chunkPath, baseUrl).href);
	const chunkBuffers = await Promise.all(chunkUrls.map((chunkUrl) => fetchCachedBytes(chunkUrl)));

	const actualTotal = chunkBuffers.reduce((sum, buf) => sum + buf.byteLength, 0);
	const totalSize =
		typeof manifest.totalSize === 'number' && manifest.totalSize > 0
			? Math.max(manifest.totalSize, actualTotal)
			: actualTotal;

	const combined = new Uint8Array(totalSize);
	let offset = 0;
	for (const buf of chunkBuffers) {
		combined.set(buf, offset);
		offset += buf.byteLength;
	}

	const finalBytes = offset === combined.byteLength ? combined : combined.subarray(0, offset);
	const archive = parseAsar(finalBytes);
	asarMemoryCache.set(resolvedManifestUrl, archive);
	return archive;
}

async function loadCachedAsar(resolvedUrl: string): Promise<AsarArchive> {
	const memHit = asarMemoryCache.get(resolvedUrl);
	if (memHit) {
		return memHit;
	}

	const pathWithoutQuery = resolvedUrl.split('?')[0].split('#')[0];
	if (pathWithoutQuery.endsWith('.json')) {
		return loadChunkedAsar(resolvedUrl);
	}

	if (typeof caches !== 'undefined') {
		try {
			const cache = await caches.open(ASAR_CACHE_NAME);
			const cached = await cache.match(resolvedUrl);
			if (cached && cached.ok) {
				const bytes = new Uint8Array(await cached.arrayBuffer());
				const archive = parseAsar(bytes);
				asarMemoryCache.set(resolvedUrl, archive);
				return archive;
			}
		} catch {
			// CacheStorage may be unavailable in opaque origins or restricted contexts.
		}
	}

	const response = await fetch(resolvedUrl);
	if (!response.ok) {
		throw new Error(`Failed to fetch ASAR archive '${resolvedUrl}': HTTP ${response.status}`);
	}
	if (typeof caches !== 'undefined') {
		try {
			const cache = await caches.open(ASAR_CACHE_NAME);
			await cache.put(resolvedUrl, response.clone());
		} catch {
			// Ignore CacheStorage quota or security errors.
		}
	}
	const bytes = new Uint8Array(await response.arrayBuffer());
	const archive = parseAsar(bytes);
	asarMemoryCache.set(resolvedUrl, archive);
	return archive;
}

export async function launchAsarApp(
	api: DesktopAPI,
	asarUrl: string,
	options: LaunchAsarAppOptions
): Promise<BootedAsarSession | null> {
	const resolvedUrl = asarUrl.startsWith('/') ? assetUrl(asarUrl) : asarUrl;
	let booted: BootedAsarSession | null = null;

	try {
		const [archive] = await Promise.all([loadCachedAsar(resolvedUrl), prewarmElectronRewriter()]);
		booted = bootAsarArchive(api, archive, options);
	} catch (err) {
		console.warn(`[electron/loader] Failed to load ASAR '${resolvedUrl}':`, err);
	}

	// Give async app.whenReady() callbacks a brief window to create a main BrowserWindow,
	// resolving immediately once a window appears instead of stalling the full timeout.
	if (booted && booted.runtime._ownedWindows.size === 0) {
		const deadline = Date.now() + 450;
		while (booted.runtime._ownedWindows.size === 0 && Date.now() < deadline) {
			await new Promise<void>((resolve) => {
				globalThis.setTimeout(resolve, 25);
			});
		}
	}

	const hasOpenWindow = Boolean(booted && booted.runtime._ownedWindows.size > 0);
	if (hasOpenWindow && booted) {
		// Ensure the primary opened window is focused cleanly.
		for (const win of booted.runtime._ownedWindows) {
			if (!win.isDestroyed()) {
				win.focus();
				break;
			}
		}
	} else if (!hasOpenWindow && options.fallbackUrl) {
		console.info(
			`[electron/loader] Opening fallback BrowserWindow for ${options.name} -> ${options.fallbackUrl}`
		);
		const runtime =
			booted?.runtime ??
			createElectronRuntime(api, {
				appId: options.appId,
				name: options.name,
				icon: options.icon,
			});
		if (!runtime.Menu.getApplicationMenu()) {
			const menu = runtime.Menu.buildFromTemplate([
				{
					label: 'File',
					submenu: [
						{ role: 'reload' },
						{ type: 'separator' },
						{ role: 'close' },
					],
				},
				{
					label: 'Edit',
					submenu: [
						{ role: 'undo' },
						{ role: 'redo' },
						{ type: 'separator' },
						{ role: 'cut' },
						{ role: 'copy' },
						{ role: 'paste' },
						{ role: 'selectAll' },
					],
				},
				{
					label: 'View',
					submenu: [
						{ role: 'reload' },
						{ role: 'resetZoom' },
						{ role: 'zoomIn' },
						{ role: 'zoomOut' },
					],
				},
			]);
			runtime.Menu.setApplicationMenu(menu);
		}
		const win = new runtime.BrowserWindow({
			title: options.name,
			appId: options.appId,
			icon: options.icon,
			width: options.width ?? 1080,
			height: options.height ?? 720,
			backgroundColor: '#313338',
		});
		await win.loadURL(options.fallbackUrl);
		if (!win.isDestroyed()) {
			if (!win.getTitle()) {
				win.setTitle(options.name);
			}
			win.show();
			win.focus();
		}
	}

	return booted;
}

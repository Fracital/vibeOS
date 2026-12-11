#!/usr/bin/env node
// Symbol compiler for the system analyzer (public/analyzer/index.html).
//
// Parses every .ts file under src/ with the TypeScript compiler API, one file at
// a time (syntax only: a full type-checked Program over 34 MB of source needs
// several GB and minutes), and resolves calls by name through each file's
// imports and exports:
//   - files: bytes, lines, static, type-only, dynamic and re-export import edges
//   - symbols: functions, classes, methods, interfaces, types, enums, consts,
//     with line, size, exported flag, parameters and declared return type
//   - calls: direct calls, this.method(), namespace and static member calls,
//     new X(), names bound by `await import()` destructuring, and (flagged as
//     guesses) obj.method() calls whose method name exists on one class only
//   - dispatch: every switch on an API name in the HLE (win32Hle.ts,
//     bulkApiCompat.ts, explorerDlls.ts, win16Hle.ts, ...) with the DLL its
//     router sends there, plus the def()/defConst() coverage packs
//
// Usage: node tooling/compile-symbols.mjs [--out public/analyzer/graph.json.br]
//   [--summary tooling/data/analyzer-summary.txt] [--json]
// tooling/build-analyzer.mjs imports compileSymbols() and adds the views.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');

export const SYMBOL_KINDS = [
	'module',
	'function',
	'class',
	'method',
	'interface',
	'type',
	'enum',
	'const',
	'let',
	'namespace',
	'getter',
	'setter',
	'constructor',
	'property',
];
const K = Object.fromEntries(SYMBOL_KINDS.map((k, i) => [k, i]));

// file kinds
export const FILE_TS = 0;
export const FILE_DTS = 1;
export const FILE_ASSET = 2;
export const FILE_EXTERNAL = 3;

// import edge flags
export const IMP_VALUE = 1;
export const IMP_TYPE = 2;
export const IMP_DYNAMIC = 4;
export const IMP_REEXPORT = 8;

// call edge flags
export const CALL_DIRECT = 1;
export const CALL_GUESS = 2;
export const CALL_NEW = 4;

// symbol flags
export const SYM_EXPORTED = 1;
export const SYM_ASYNC = 2;
export const SYM_STATIC = 4;
export const SYM_DEFAULT = 8;

// dispatch case status
export const API_IMPLEMENTED = 1;
export const API_STUB = 2;
export const API_FORWARD = 3;

// identifiers the HLE switches on when it picks the handler for an export name
const DISPATCH_VARS = new Set(['fn', 'name', 'funcName', 'fnName', 'api', 'apiName', 'exportName', 'func', 'procName', 'normFn', 'fname', 'functionName']);
const MODULE_VARS = new Set(['dll', 'mod', 'module', 'moduleName', 'dllName', 'lowerDll', 'lib', 'normDll', 'dllLower']);
const MODULE_FILE = /^[A-Za-z0-9_.-]+\.(dll|drv|ocx|cpl|exe|sys|acm|ax|tlb)$/i;
const MODULE_WIN16 = /^[A-Z][A-Z0-9]{1,11}$/;
const API_NAME = /^[A-Za-z_?@$][\w@?$#]*$/;
// helpers a stub case calls and nothing else
const STUB_CALL = /^(return|boundReturn|ret|setLastError|setError|warn|log|debug|trace|stubReturn|fail)\w*$/i;

// obj.method() names that are almost always builtins: never guess an edge for them
const BUILTIN_METHODS = new Set(
	(
		'push pop shift unshift splice slice concat join reverse sort indexOf lastIndexOf includes find findIndex findLast ' +
		'filter map forEach reduce reduceRight some every flat flatMap fill copyWithin keys values entries at ' +
		'get set has delete clear add size then catch finally resolve reject all allSettled race ' +
		'call apply bind toString valueOf toFixed toLowerCase toUpperCase trim trimStart trimEnd padStart padEnd ' +
		'split replace replaceAll match matchAll search startsWith endsWith charAt charCodeAt codePointAt substring substr ' +
		'repeat normalize localeCompare test exec subarray getUint8 getUint16 getUint32 getInt8 getInt16 getInt32 ' +
		'setUint8 setUint16 setUint32 setInt8 setInt16 setInt32 getFloat32 getFloat64 setFloat32 setFloat64 getBigUint64 ' +
		'setBigUint64 getBigInt64 setBigInt64 addEventListener removeEventListener dispatchEvent postMessage ' +
		'querySelector querySelectorAll getElementById createElement appendChild removeChild append prepend remove ' +
		'insertBefore replaceChildren replaceWith setAttribute getAttribute removeAttribute toggle contains focus blur ' +
		'click closest matches log warn error info debug assign freeze stringify parse now floor ceil round max min abs ' +
		'sqrt pow random trunc sign from of isArray isInteger isFinite isNaN fromCharCode fromCodePoint encode decode ' +
		'write read close open next return throw send emit on off once start stop update reset init run dispose destroy ' +
		'load save error preventDefault stopPropagation getContext drawImage fillRect putImageData getImageData ' +
		'setTimeout clearTimeout requestAnimationFrame cancelAnimationFrame terminate observe disconnect unobserve ' +
		'getBoundingClientRect scrollIntoView json text arrayBuffer blob formData clone abort signal'
	).split(' '),
);

function lineOf(sf, pos) {
	return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function hasModifier(node, kind) {
	const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
	return mods ? mods.some((m) => m.kind === kind) : false;
}

function clip(text, max) {
	const flat = text.replace(/\s+/g, ' ').trim();
	return flat.length > max ? flat.slice(0, max - 3) + '...' : flat;
}

function paramsText(sf, fnNode) {
	if (!fnNode || !fnNode.parameters) return '';
	const parts = [];
	for (const p of fnNode.parameters) {
		let s = p.dotDotDotToken ? '...' : '';
		s += ts.isIdentifier(p.name) ? p.name.text : clip(p.name.getText(sf), 24);
		if (p.questionToken) s += '?';
		if (p.type) s += ': ' + clip(p.type.getText(sf), 40);
		parts.push(s);
	}
	return clip(parts.join(', '), 180);
}

function returnText(sf, fnNode) {
	return fnNode && fnNode.type ? clip(fnNode.type.getText(sf), 80) : '';
}

function isFunctionInit(node) {
	return node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));
}

function memberName(sf, nameNode) {
	if (!nameNode) return '?';
	if (ts.isIdentifier(nameNode) || ts.isPrivateIdentifier(nameNode)) return nameNode.text;
	if (ts.isStringLiteral(nameNode) || ts.isNumericLiteral(nameNode)) return nameNode.text;
	return clip(nameNode.getText(sf), 40);
}

function stripParens(node) {
	while (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression?.(node) || ts.isSatisfiesExpression?.(node))) node = node.expression;
	return node;
}

// `await import('x')` or `import('x')`: the specifier, else null
function dynamicImportSpec(node) {
	node = stripParens(node);
	if (node && ts.isAwaitExpression(node)) node = stripParens(node.expression);
	if (node && ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
		const arg = node.arguments[0];
		if (arg && ts.isStringLiteralLike(arg)) return arg.text;
	}
	return null;
}

function stringList(node, constArrays) {
	node = stripParens(node);
	if (!node) return null;
	if (ts.isStringLiteralLike(node)) return [node.text];
	if (ts.isArrayLiteralExpression(node)) {
		const out = [];
		for (const el of node.elements) {
			if (ts.isStringLiteralLike(el)) out.push(el.text);
			else if (ts.isSpreadElement(el) && ts.isIdentifier(el.expression) && constArrays.has(el.expression.text)) out.push(...constArrays.get(el.expression.text));
			else return null;
		}
		return out;
	}
	if (ts.isIdentifier(node) && constArrays.has(node.text)) return constArrays.get(node.text);
	return null;
}

// module names a router condition compares against: `dll === 'user32.dll' || ...`
function conditionModules(expr) {
	const mods = [];
	const visit = (n) => {
		if (ts.isStringLiteralLike(n) && MODULE_FILE.test(n.text)) mods.push(n.text.toLowerCase());
		if (ts.isFunctionLike(n)) return;
		ts.forEachChild(n, visit);
	};
	visit(expr);
	return mods;
}

function calleeName(expr) {
	expr = stripParens(expr);
	if (ts.isIdentifier(expr)) return expr.text;
	if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
	return '';
}

// the class a type annotation names: `X`, `X | null`, `readonly X`
function typeRefName(node) {
	if (!node) return null;
	if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) return node.typeName.text;
	if (ts.isUnionTypeNode(node)) {
		for (const t of node.types) {
			const n = typeRefName(t);
			if (n) return n;
		}
	}
	if (ts.isTypeOperatorNode(node) || ts.isParenthesizedTypeNode(node)) return typeRefName(node.type);
	return null;
}

// the class an initializer constructs: `new X(...)`
function newExprName(node) {
	node = stripParens(node);
	if (node && ts.isNewExpression(node) && ts.isIdentifier(node.expression)) return node.expression.text;
	return null;
}

// the names a condition compares an API-name variable with: `fn === 'A' || fn === 'B'`
function conditionApis(expr) {
	const out = [];
	let ok = true;
	const visit = (n) => {
		if (!ok) return;
		n = stripParens(n);
		if (ts.isBinaryExpression(n)) {
			const op = n.operatorToken.kind;
			if (op === ts.SyntaxKind.BarBarToken) {
				visit(n.left);
				visit(n.right);
				return;
			}
			if (op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken) {
				const l = stripParens(n.left);
				const r = stripParens(n.right);
				if (ts.isIdentifier(l) && DISPATCH_VARS.has(l.text) && ts.isStringLiteralLike(r) && API_NAME.test(r.text)) {
					out.push(r.text);
					return;
				}
			}
		}
		ok = false;
	};
	visit(expr);
	return ok ? out : [];
}

// a switch clause body that only returns a constant (and maybe sets the last error)
function isStubBody(statements) {
	let body = statements;
	if (body.length === 1 && ts.isBlock(body[0])) body = body[0].statements;
	body = body.filter((s) => !ts.isBreakStatement(s) && !ts.isEmptyStatement(s));
	if (body.length === 0) return true;
	if (body.length > 3) return false;
	let stub = true;
	const visit = (n) => {
		if (!stub) return;
		if (ts.isIfStatement(n) || ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n) || ts.isWhileStatement(n) || ts.isDoStatement(n) || ts.isSwitchStatement(n) || ts.isFunctionLike(n)) {
			stub = false;
			return;
		}
		if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
			const name = calleeName(n.expression);
			if (!STUB_CALL.test(name)) {
				stub = false;
				return;
			}
		}
		if (ts.isAwaitExpression(n)) {
			stub = false;
			return;
		}
		ts.forEachChild(n, visit);
	};
	for (const s of body) visit(s);
	return stub;
}

function listSourceFiles(root, dirs) {
	const out = [];
	const walk = (dir) => {
		let entries;
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
		for (const e of entries) {
			const full = path.join(dir, e.name);
			if (e.isDirectory()) {
				if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
				walk(full);
			} else if (e.isFile() && /\.(ts|tsx|mts)$/.test(e.name)) {
				out.push(path.relative(root, full).split(path.sep).join('/'));
			}
		}
	};
	for (const d of dirs) walk(path.join(root, d));
	return out;
}

// pass 1: everything one file tells us without looking at another file
function parseFile(rel, text) {
	const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.ES2022, true, rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
	const rec = {
		path: rel,
		bytes: Buffer.byteLength(text),
		lines: text.length === 0 ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0),
		dts: rel.endsWith('.d.ts'),
		imports: [], // { spec, flags }
		bindings: new Map(), // local -> { spec, name }   (name '*' = namespace)
		exportsLocal: new Map(), // exported name -> local name
		exportsFrom: new Map(), // exported name -> { spec, name }
		starExports: [],
		symbols: [],
		topNames: new Map(), // local top-level name -> symbol index
	};
	const constArrays = new Map();
	// API dispatch tables only exist in the NT subsystems; elsewhere a switch on `name` is a GObject property
	const hle = rel.startsWith('src/nt/');
	const addSymbol = (s) => {
		s.calls = [];
		s.routes = [];
		s.dyn = [];
		s.dispatch = [];
		s.covers = [];
		s.dynBind = null;
		if (!s.types) s.types = null;
		rec.symbols.push(s);
		return rec.symbols.length - 1;
	};
	const moduleSym = addSymbol({ name: '<module>', kind: K.module, line: 1, end: rec.lines || 1, flags: 0, parent: -1, params: '', ret: '', cls: -1 });

	// walk a body and record calls into symbol `si`
	const collect = (root, si, clsIdx) => {
		const s = rec.symbols[si];
		const routeStack = [];
		const pushCall = (desc) => {
			s.calls.push(desc);
			if (routeStack.length) s.routes.push([routeStack[routeStack.length - 1], desc]);
		};
		const setType = (local, typeName) => {
			if (!typeName) return;
			if (!s.types) s.types = new Map();
			if (!s.types.has(local)) s.types.set(local, typeName);
		};
		const bindDyn = (local, spec, name) => {
			if (!s.dynBind) s.dynBind = new Map();
			s.dynBind.set(local, { spec, name });
		};
		const bindPattern = (pattern, spec) => {
			if (ts.isIdentifier(pattern)) {
				bindDyn(pattern.text, spec, '*');
				return;
			}
			if (!ts.isObjectBindingPattern(pattern)) return;
			for (const el of pattern.elements) {
				if (!ts.isIdentifier(el.name)) continue;
				const imported = el.propertyName ? memberName(sf, el.propertyName) : el.name.text;
				bindDyn(el.name.text, spec, imported);
			}
		};
		const visit = (n) => {
			if (ts.isCallExpression(n)) {
				const callee = stripParens(n.expression);
				if (callee.kind === ts.SyntaxKind.ImportKeyword) {
					const arg = n.arguments[0];
					if (arg && ts.isStringLiteralLike(arg)) {
						s.dyn.push(arg.text);
						rec.imports.push({ spec: arg.text, flags: IMP_DYNAMIC });
					}
				} else if (ts.isIdentifier(callee)) {
					pushCall(['i', callee.text]);
					if ((callee.text === 'def' || callee.text === 'defConst' || callee.text === 'defCdecl' || callee.text === 'defForward') && n.arguments.length >= 2) {
						const dlls = stringList(n.arguments[0], constArrays);
						const fns = stringList(n.arguments[1], constArrays);
						if (dlls && fns) {
							const status = callee.text === 'defConst' ? API_STUB : callee.text === 'defForward' ? API_FORWARD : API_IMPLEMENTED;
							for (const d of dlls) for (const f of fns) s.covers.push([d.toLowerCase(), f, status, lineOf(sf, n.getStart(sf))]);
						}
					}
				} else if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
					const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isStringLiteralLike(callee.argumentExpression) ? callee.argumentExpression.text : '';
					const obj = stripParens(callee.expression);
					if (name) {
						if (obj.kind === ts.SyntaxKind.ThisKeyword) pushCall(['t', name]);
						else if (ts.isPropertyAccessExpression(obj) && stripParens(obj.expression).kind === ts.SyntaxKind.ThisKeyword) pushCall(['f', obj.name.text, name]);
						else if (obj.kind === ts.SyntaxKind.SuperKeyword) pushCall(['s', name]);
						else if (ts.isIdentifier(obj)) pushCall(['p', obj.text, name]);
						else if (ts.isCallExpression(obj) && name === 'then' && dynamicImportSpec(obj)) {
							// import('./x').then(({ a }) => a()): bind the callback's destructured names
							const spec = dynamicImportSpec(obj);
							const cb = n.arguments[0];
							if (cb && (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)) && cb.parameters[0]) bindPattern(cb.parameters[0].name, spec);
						} else pushCall(['m', name]);
					}
				}
			} else if (ts.isNewExpression(n)) {
				const callee = stripParens(n.expression);
				if (ts.isIdentifier(callee)) pushCall(['n', callee.text]);
				else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) pushCall(['N', callee.expression.text, callee.name.text]);
			} else if (ts.isVariableDeclaration(n) && (n.initializer || n.type)) {
				const spec = n.initializer ? dynamicImportSpec(n.initializer) : null;
				if (spec) bindPattern(n.name, spec);
				else if (ts.isIdentifier(n.name)) setType(n.name.text, typeRefName(n.type) ?? newExprName(n.initializer));
			} else if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n)) && n.parameters) {
				for (const p of n.parameters) if (ts.isIdentifier(p.name)) setType(p.name.text, typeRefName(p.type));
			} else if (ts.isIfStatement(n)) {
				const mods = conditionModules(n.expression);
				if (hle) {
					const apis = conditionApis(n.expression);
					if (apis.length) {
						const status = isStubBody([n.thenStatement]) ? API_STUB : API_IMPLEMENTED;
						const line = lineOf(sf, n.getStart(sf));
						const enclosing = mods.length ? mods : routeStack.length ? routeStack[routeStack.length - 1] : null;
						for (const a of apis) s.dispatch.push([a, status, line, enclosing, true]);
					}
				}
				visit(n.expression);
				if (mods.length) {
					routeStack.push(mods);
					visit(n.thenStatement);
					routeStack.pop();
				} else visit(n.thenStatement);
				if (n.elseStatement) visit(n.elseStatement);
				return;
			} else if (ts.isSwitchStatement(n)) {
				visit(n.expression);
				const expr = stripParens(n.expression);
				const exprName = ts.isIdentifier(expr) ? expr.text : ts.isPropertyAccessExpression(expr) ? expr.name.text : '';
				const labels = n.caseBlock.clauses.filter((c) => ts.isCaseClause(c) && ts.isStringLiteralLike(c.expression)).map((c) => c.expression.text);
				const moduleSwitch = labels.length > 0 && labels.every((l) => MODULE_FILE.test(l) || (MODULE_VARS.has(exprName) && MODULE_WIN16.test(l)));
				const apiSwitch = hle && !moduleSwitch && DISPATCH_VARS.has(exprName) && labels.filter((l) => API_NAME.test(l)).length >= 2;
				let pending = [];
				for (const clause of n.caseBlock.clauses) {
					const label = ts.isCaseClause(clause) && ts.isStringLiteralLike(clause.expression) ? clause.expression.text : null;
					if (ts.isCaseClause(clause)) visit(clause.expression);
					if (moduleSwitch && label) pending.push(label.toLowerCase());
					else if (apiSwitch && label && API_NAME.test(label)) pending.push(label);
					if (clause.statements.length === 0) continue;
					if (moduleSwitch && pending.length) {
						routeStack.push(pending);
						for (const st of clause.statements) visit(st);
						routeStack.pop();
					} else {
						if (apiSwitch && pending.length) {
							const status = isStubBody(clause.statements) ? API_STUB : API_IMPLEMENTED;
							const line = lineOf(sf, clause.getStart(sf));
							const enclosing = routeStack.length ? routeStack[routeStack.length - 1] : null;
							for (const l of pending) s.dispatch.push([l, status, line, enclosing]);
						}
						for (const st of clause.statements) visit(st);
					}
					pending = [];
				}
				return;
			}
			ts.forEachChild(n, visit);
		};
		visit(root);
	};

	const paramTypes = (si, fnNode) => {
		if (!fnNode || !fnNode.parameters) return;
		const s = rec.symbols[si];
		for (const p of fnNode.parameters) {
			if (!ts.isIdentifier(p.name)) continue;
			const t = typeRefName(p.type);
			if (!t) continue;
			if (!s.types) s.types = new Map();
			s.types.set(p.name.text, t);
		}
	};
	const exportedTop = (node) => hasModifier(node, ts.SyntaxKind.ExportKeyword);
	const isDefault = (node) => hasModifier(node, ts.SyntaxKind.DefaultKeyword);
	const deferred = [];

	const addClass = (node, name, flags, parent) => {
		const ci = addSymbol({ name, kind: K.class, line: lineOf(sf, node.getStart(sf)), end: lineOf(sf, node.end), flags, parent, params: '', ret: '', cls: -1, ext: null });
		const cls = rec.symbols[ci];
		cls.cls = ci;
		cls.members = new Map();
		cls.fields = new Map();
		for (const m of node.members) {
			if (ts.isPropertyDeclaration(m) && m.name && ts.isIdentifier(m.name)) {
				const t = typeRefName(m.type) ?? newExprName(m.initializer);
				if (t) cls.fields.set(m.name.text, t);
			} else if (ts.isConstructorDeclaration(m)) {
				for (const p of m.parameters) {
					if (!ts.isIdentifier(p.name)) continue;
					const t = typeRefName(p.type);
					if (t && ts.canHaveModifiers(p) && (ts.getModifiers(p) ?? []).length) cls.fields.set(p.name.text, t);
				}
				// this.x = new X() in the constructor
				const visitCtor = (n) => {
					if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(n.left) && n.left.expression.kind === ts.SyntaxKind.ThisKeyword) {
						const t = newExprName(n.right);
						if (t && !cls.fields.has(n.left.name.text)) cls.fields.set(n.left.name.text, t);
					}
					if (!ts.isFunctionLike(n)) ts.forEachChild(n, visitCtor);
				};
				if (m.body) visitCtor(m.body);
			}
		}
		if (node.heritageClauses) {
			for (const h of node.heritageClauses) {
				if (h.token !== ts.SyntaxKind.ExtendsKeyword) continue;
				const t = h.types[0] && stripParens(h.types[0].expression);
				if (t && ts.isIdentifier(t)) cls.ext = t.text;
				else if (t && ts.isPropertyAccessExpression(t) && ts.isIdentifier(t.expression)) cls.ext = [t.expression.text, t.name.text];
			}
		}
		for (const m of node.members) {
			let kind = -1;
			let fnNode = null;
			let mname = memberName(sf, m.name);
			if (ts.isMethodDeclaration(m)) {
				kind = K.method;
				fnNode = m;
			} else if (ts.isConstructorDeclaration(m)) {
				kind = K.constructor;
				fnNode = m;
				mname = 'constructor';
			} else if (ts.isGetAccessorDeclaration(m)) {
				kind = K.getter;
				fnNode = m;
			} else if (ts.isSetAccessorDeclaration(m)) {
				kind = K.setter;
				fnNode = m;
			} else if (ts.isPropertyDeclaration(m) && isFunctionInit(m.initializer)) {
				kind = K.method;
				fnNode = m.initializer;
			}
			if (kind < 0) {
				// field initializers and static blocks run as part of the class
				deferred.push(() => collect(m, ci, ci));
				continue;
			}
			let mflags = 0;
			if (hasModifier(m, ts.SyntaxKind.StaticKeyword)) mflags |= SYM_STATIC;
			if (hasModifier(fnNode, ts.SyntaxKind.AsyncKeyword)) mflags |= SYM_ASYNC;
			if (flags & SYM_EXPORTED && !hasModifier(m, ts.SyntaxKind.PrivateKeyword) && !ts.isPrivateIdentifier(m.name ?? sf)) mflags |= SYM_EXPORTED;
			const mi = addSymbol({ name: mname, kind, line: lineOf(sf, m.getStart(sf)), end: lineOf(sf, m.end), flags: mflags, parent: ci, params: paramsText(sf, fnNode), ret: returnText(sf, fnNode), cls: ci });
			paramTypes(mi, fnNode);
			const key = (mflags & SYM_STATIC ? 'static:' : '') + (kind === K.setter ? 'set:' : '') + mname;
			if (!cls.members.has(key)) cls.members.set(key, mi);
			if (!(mflags & SYM_STATIC) && !cls.members.has(mname)) cls.members.set(mname, mi);
			if (mflags & SYM_STATIC && !cls.members.has('static:' + mname)) cls.members.set('static:' + mname, mi);
			deferred.push(() => collect(m, mi, ci));
		}
		if (node.heritageClauses) deferred.push(() => node.heritageClauses.forEach((h) => collect(h, ci, ci)));
		return ci;
	};

	const topLevel = (stmt, parent) => {
		const exported = exportedTop(stmt);
		let flags = exported ? SYM_EXPORTED : 0;
		if (exported && isDefault(stmt)) flags |= SYM_DEFAULT;
		const reg = (name, si) => {
			if (parent === -1 && !rec.topNames.has(name)) rec.topNames.set(name, si);
			if (exported && parent === -1) rec.exportsLocal.set(flags & SYM_DEFAULT ? 'default' : name, name);
		};
		if (ts.isFunctionDeclaration(stmt)) {
			const name = stmt.name ? stmt.name.text : 'default';
			if (!stmt.body && rec.topNames.has(name)) return; // overload signature
			if (hasModifier(stmt, ts.SyntaxKind.AsyncKeyword)) flags |= SYM_ASYNC;
			const si = addSymbol({ name, kind: K.function, line: lineOf(sf, stmt.getStart(sf)), end: lineOf(sf, stmt.end), flags, parent, params: paramsText(sf, stmt), ret: returnText(sf, stmt), cls: -1 });
			reg(name, si);
			paramTypes(si, stmt);
			if (flags & SYM_DEFAULT && stmt.name) rec.exportsLocal.set('default', name);
			if (stmt.body) deferred.push(() => collect(stmt.body, si, -1));
		} else if (ts.isClassDeclaration(stmt)) {
			const name = stmt.name ? stmt.name.text : 'default';
			const si = addClass(stmt, name, flags, parent);
			reg(name, si);
			if (flags & SYM_DEFAULT && stmt.name) rec.exportsLocal.set('default', name);
		} else if (ts.isInterfaceDeclaration(stmt)) {
			const si = addSymbol({ name: stmt.name.text, kind: K.interface, line: lineOf(sf, stmt.getStart(sf)), end: lineOf(sf, stmt.end), flags, parent, params: '', ret: '', cls: -1 });
			if (!rec.topNames.has(stmt.name.text)) reg(stmt.name.text, si);
		} else if (ts.isTypeAliasDeclaration(stmt)) {
			const si = addSymbol({ name: stmt.name.text, kind: K.type, line: lineOf(sf, stmt.getStart(sf)), end: lineOf(sf, stmt.end), flags, parent, params: '', ret: '', cls: -1 });
			reg(stmt.name.text, si);
		} else if (ts.isEnumDeclaration(stmt)) {
			const si = addSymbol({ name: stmt.name.text, kind: K.enum, line: lineOf(sf, stmt.getStart(sf)), end: lineOf(sf, stmt.end), flags, parent, params: '', ret: '', cls: -1 });
			reg(stmt.name.text, si);
			deferred.push(() => collect(stmt, si, -1));
		} else if (ts.isModuleDeclaration(stmt)) {
			const name = memberName(sf, stmt.name);
			const si = addSymbol({ name, kind: K.namespace, line: lineOf(sf, stmt.getStart(sf)), end: lineOf(sf, stmt.end), flags, parent, params: '', ret: '', cls: -1 });
			reg(name, si);
			if (stmt.body && ts.isModuleBlock(stmt.body)) for (const inner of stmt.body.statements) topLevel(inner, si);
		} else if (ts.isVariableStatement(stmt)) {
			const isConst = (stmt.declarationList.flags & ts.NodeFlags.Const) !== 0;
			for (const d of stmt.declarationList.declarations) {
				if (!ts.isIdentifier(d.name)) {
					deferred.push(() => collect(d, moduleSym, -1));
					continue;
				}
				const init = d.initializer ? stripParens(d.initializer) : null;
				const fn = isFunctionInit(init) ? init : null;
				let kind = fn ? K.function : isConst ? K.const : K.let;
				let vflags = flags;
				if (fn && hasModifier(fn, ts.SyntaxKind.AsyncKeyword)) vflags |= SYM_ASYNC;
				if (init && ts.isClassExpression(init)) {
					const si = addClass(init, d.name.text, vflags, parent);
					reg(d.name.text, si);
					continue;
				}
				const si = addSymbol({ name: d.name.text, kind, line: lineOf(sf, d.getStart(sf)), end: lineOf(sf, d.end), flags: vflags, parent, params: fn ? paramsText(sf, fn) : '', ret: fn ? returnText(sf, fn) : d.type ? clip(d.type.getText(sf), 80) : '', cls: -1 });
				reg(d.name.text, si);
				if (fn) paramTypes(si, fn);
				if (isConst && parent === -1 && init) {
					const list = stringList(init, constArrays);
					if (list && ts.isArrayLiteralExpression(init)) constArrays.set(d.name.text, list);
				}
				if (init) deferred.push(() => collect(init, si, -1));
			}
		} else if (ts.isImportDeclaration(stmt)) {
			if (!ts.isStringLiteralLike(stmt.moduleSpecifier)) return;
			const spec = stmt.moduleSpecifier.text;
			const clause = stmt.importClause;
			const typeOnly = clause ? clause.isTypeOnly : false;
			let allTypes = typeOnly;
			if (clause) {
				if (clause.name) rec.bindings.set(clause.name.text, { spec, name: 'default' });
				const nb = clause.namedBindings;
				if (nb && ts.isNamespaceImport(nb)) rec.bindings.set(nb.name.text, { spec, name: '*' });
				else if (nb && ts.isNamedImports(nb)) {
					if (!typeOnly && nb.elements.length > 0 && !clause.name) allTypes = nb.elements.every((e) => e.isTypeOnly);
					for (const e of nb.elements) rec.bindings.set(e.name.text, { spec, name: e.propertyName ? memberName(sf, e.propertyName) : e.name.text });
				}
			}
			rec.imports.push({ spec, flags: allTypes ? IMP_TYPE : IMP_VALUE });
		} else if (ts.isExportDeclaration(stmt)) {
			const spec = stmt.moduleSpecifier && ts.isStringLiteralLike(stmt.moduleSpecifier) ? stmt.moduleSpecifier.text : null;
			if (spec) rec.imports.push({ spec, flags: IMP_REEXPORT | (stmt.isTypeOnly ? IMP_TYPE : IMP_VALUE) });
			const ec = stmt.exportClause;
			if (!ec) {
				if (spec) rec.starExports.push(spec);
			} else if (ts.isNamespaceExport(ec)) {
				if (spec) rec.exportsFrom.set(ec.name.text, { spec, name: '*' });
			} else {
				for (const e of ec.elements) {
					const local = e.propertyName ? memberName(sf, e.propertyName) : e.name.text;
					if (spec) rec.exportsFrom.set(e.name.text, { spec, name: local });
					else rec.exportsLocal.set(e.name.text, local);
				}
			}
		} else if (ts.isExportAssignment(stmt)) {
			const expr = stripParens(stmt.expression);
			if (ts.isIdentifier(expr)) rec.exportsLocal.set('default', expr.text);
			else {
				const si = addSymbol({ name: 'default', kind: K.const, line: lineOf(sf, stmt.getStart(sf)), end: lineOf(sf, stmt.end), flags: SYM_EXPORTED | SYM_DEFAULT, parent: -1, params: '', ret: '', cls: -1 });
				rec.exportsLocal.set('default', 'default');
				rec.topNames.set('default', si);
				deferred.push(() => collect(stmt.expression, si, -1));
			}
		} else if (ts.isImportEqualsDeclaration(stmt)) {
			// import x = require('y') and import x = ns.y: rare in this tree
		} else {
			deferred.push(() => collect(stmt, parent === -1 ? moduleSym : parent, -1));
		}
	};
	for (const stmt of sf.statements) topLevel(stmt, -1);
	// names exported through `export { a, b }` lists
	for (const [, local] of rec.exportsLocal) {
		const si = rec.topNames.get(local);
		if (si !== undefined) rec.symbols[si].flags |= SYM_EXPORTED;
	}
	for (const run of deferred) run();
	return rec;
}

function resolveSpec(fromRel, spec, fileSet, root) {
	if (!spec.startsWith('.') && !spec.startsWith('/')) {
		const parts = spec.split('/');
		const pkg = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
		return { external: 'npm:' + pkg.replace(/^node:/, 'node:') };
	}
	const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
	const noJs = base.replace(/\.(m?js|jsx)$/, '');
	const candidates = [base, noJs + '.ts', noJs + '.tsx', noJs + '.mts', noJs + '.d.ts', base + '.ts', base + '.tsx', base + '/index.ts', base + '.d.ts'];
	for (const c of candidates) if (fileSet.has(c)) return { file: c };
	for (const c of [base, base + '.js', base + '.mjs']) {
		const full = path.join(root, c);
		try {
			if (fs.statSync(full).isFile()) return { asset: c };
		} catch {
			// not on disk
		}
	}
	return { external: 'missing:' + base };
}

function gitCommit(root) {
	try {
		return execFileSync('git', ['-C', root, 'rev-parse', '--short=9', 'HEAD'], { encoding: 'utf8' }).trim();
	} catch {
		return '';
	}
}

export function compileSymbols({ root = ROOT, dirs = ['src'], log = () => {} } = {}) {
	const t0 = Date.now();
	const rels = listSourceFiles(root, dirs);
	const fileSet = new Set(rels);
	const recs = [];
	for (const rel of rels) {
		const text = fs.readFileSync(path.join(root, rel), 'utf8');
		recs.push(parseFile(rel, text));
	}
	log(`parsed ${recs.length} files in ${Date.now() - t0} ms`);

	// file table: source files first, then assets and externals as they show up
	const files = { path: [], bytes: [], lines: [], kind: [] };
	const fileIndex = new Map();
	const addFile = (p, bytes, lines, kind) => {
		if (fileIndex.has(p)) return fileIndex.get(p);
		fileIndex.set(p, files.path.length);
		files.path.push(p);
		files.bytes.push(bytes);
		files.lines.push(lines);
		files.kind.push(kind);
		return files.path.length - 1;
	};
	for (const r of recs) addFile(r.path, r.bytes, r.lines, r.dts ? FILE_DTS : FILE_TS);

	// global symbol ids
	const symBase = [];
	let symCount = 0;
	for (const r of recs) {
		symBase.push(symCount);
		symCount += r.symbols.length;
	}
	const recByPath = new Map(recs.map((r, i) => [r.path, i]));

	// resolve import specifiers once per file
	const specCache = recs.map(() => new Map());
	const resolveFrom = (ri, spec) => {
		const cache = specCache[ri];
		if (cache.has(spec)) return cache.get(spec);
		const res = resolveSpec(recs[ri].path, spec, fileSet, root);
		let out;
		if (res.file) out = { ri: recByPath.get(res.file), fi: fileIndex.get(res.file) };
		else if (res.asset) {
			let bytes = 0;
			let lines = 0;
			try {
				const buf = fs.readFileSync(path.join(root, res.asset));
				bytes = buf.length;
				lines = /\.(m?js|css|json|html|svg|txt)$/.test(res.asset) ? buf.toString('utf8').split('\n').length : 0;
			} catch {
				// unreadable asset
			}
			out = { ri: -1, fi: addFile(res.asset, bytes, lines, FILE_ASSET) };
		} else out = { ri: -1, fi: addFile(res.external, 0, 0, FILE_EXTERNAL) };
		cache.set(spec, out);
		return out;
	};

	// exported name -> global symbol id (follows re-exports and export *)
	const exportCache = new Map();
	const resolveExport = (ri, name, depth = 0) => {
		if (ri < 0 || depth > 8) return -1;
		const key = ri + '\0' + name;
		if (exportCache.has(key)) return exportCache.get(key);
		exportCache.set(key, -1);
		const r = recs[ri];
		let out = -1;
		const local = r.exportsLocal.get(name);
		if (local !== undefined) {
			const si = r.topNames.get(local);
			if (si !== undefined) out = symBase[ri] + si;
			else {
				const b = r.bindings.get(local);
				if (b && b.name !== '*') out = resolveExport(resolveFrom(ri, b.spec).ri, b.name, depth + 1);
			}
		}
		if (out < 0 && r.exportsFrom.has(name)) {
			const f = r.exportsFrom.get(name);
			if (f.name !== '*') out = resolveExport(resolveFrom(ri, f.spec).ri, f.name, depth + 1);
		}
		if (out < 0) {
			for (const spec of r.starExports) {
				out = resolveExport(resolveFrom(ri, spec).ri, name, depth + 1);
				if (out >= 0) break;
			}
		}
		exportCache.set(key, out);
		return out;
	};
	// a namespace-like binding: file index of `import * as ns` or a re-exported namespace
	const namespaceTarget = (ri, b) => (b && b.name === '*' ? resolveFrom(ri, b.spec).ri : -1);

	// global class member lookup and the method-name index for guessed edges
	const symRef = (gid) => {
		let lo = 0;
		let hi = recs.length - 1;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if (symBase[mid] <= gid) lo = mid;
			else hi = mid - 1;
		}
		return [lo, gid - symBase[lo]];
	};
	const methodIndex = new Map();
	recs.forEach((r, ri) => {
		r.symbols.forEach((s, si) => {
			if (s.kind !== K.method) return;
			const list = methodIndex.get(s.name);
			if (list) list.push(symBase[ri] + si);
			else methodIndex.set(s.name, [symBase[ri] + si]);
		});
	});

	const resolveName = (ri, s, name) => {
		if (typeof name === 'object' && name) return name.gid;
		const r = recs[ri];
		if (s.dynBind && s.dynBind.has(name)) {
			const b = s.dynBind.get(name);
			if (b.name !== '*') return resolveExport(resolveFrom(ri, b.spec).ri, b.name);
			return -1;
		}
		const si = r.topNames.get(name);
		if (si !== undefined) return symBase[ri] + si;
		const b = r.bindings.get(name);
		if (b && b.name !== '*') return resolveExport(resolveFrom(ri, b.spec).ri, b.name);
		return -1;
	};
	const findMember = (gid, member, isStatic, depth = 0) => {
		if (gid < 0 || depth > 6) return -1;
		const [ri, si] = symRef(gid);
		const cls = recs[ri].symbols[si];
		if (cls.kind !== K.class || !cls.members) return -1;
		const hit = cls.members.get(isStatic ? 'static:' + member : member);
		if (hit !== undefined) return symBase[ri] + hit;
		if (!cls.ext) return -1;
		let base = -1;
		if (typeof cls.ext === 'string') base = resolveName(ri, cls, cls.ext);
		else {
			const nsRi = namespaceTarget(ri, recs[ri].bindings.get(cls.ext[0]));
			if (nsRi >= 0) base = resolveExport(nsRi, cls.ext[1]);
		}
		return findMember(base, member, isStatic, depth + 1);
	};

	// a field's class, looked up through the class and its bases
	const fieldType = (ri, clsLocal, field, depth = 0) => {
		const cls = recs[ri].symbols[clsLocal];
		if (!cls || !cls.fields || depth > 6) return null;
		if (cls.fields.has(field)) return cls.fields.get(field);
		if (typeof cls.ext !== 'string') return null;
		const base = resolveName(ri, cls, cls.ext);
		if (base < 0) return null;
		const [bri, bsi] = symRef(base);
		const t = fieldType(bri, bsi, field, depth + 1);
		// the type name is resolved in the file that declares the field
		if (t && bri !== ri) {
			const gid = resolveName(bri, recs[bri].symbols[bsi], t);
			if (gid >= 0) {
				const [tri, tsi] = symRef(gid);
				return recs[tri].symbols[tsi].kind === K.class ? { gid } : null;
			}
		}
		return t;
	};
	const calls = new Map(); // from -> Map(to -> flags)
	const addCall = (from, to, flags) => {
		if (to < 0 || to === from) return;
		let m = calls.get(from);
		if (!m) calls.set(from, (m = new Map()));
		m.set(to, (m.get(to) ?? 0) | flags);
	};
	let unresolved = 0;
	let guessed = 0;
	const resolveDesc = (ri, si, desc) => {
		const r = recs[ri];
		const s = r.symbols[si];
		switch (desc[0]) {
			case 'i':
				return [resolveName(ri, s, desc[1]), CALL_DIRECT];
			case 'n': {
				const c = resolveName(ri, s, desc[1]);
				const ctor = findMember(c, 'constructor', false);
				return [ctor >= 0 ? ctor : c, CALL_NEW];
			}
			case 't':
			case 's': {
				const clsLocal = s.cls >= 0 ? s.cls : -1;
				if (clsLocal < 0) return [-1, 0];
				const clsGid = symBase[ri] + clsLocal;
				const isStatic = (s.flags & SYM_STATIC) !== 0;
				if (desc[0] === 's') {
					const cls = r.symbols[clsLocal];
					if (!cls.ext) return [-1, 0];
					let base = -1;
					if (typeof cls.ext === 'string') base = resolveName(ri, cls, cls.ext);
					return [findMember(base, desc[1], isStatic), CALL_DIRECT];
				}
				return [findMember(clsGid, desc[1], isStatic), CALL_DIRECT];
			}
			case 'f': {
				// this.field.method(): the field's declared or constructed class
				if (s.cls < 0) return [-1, 0];
				const t = fieldType(ri, s.cls, desc[1]);
				if (t) {
					const c = resolveName(ri, r.symbols[s.cls], t);
					const m = findMember(c, desc[2], false);
					if (m >= 0) return [m, CALL_DIRECT];
				}
				return resolveGuess(desc[2]);
			}
			case 'p':
			case 'N': {
				const [, obj, name] = desc;
				if (desc[0] === 'p' && s.types && s.types.has(obj)) {
					const c = resolveName(ri, s, s.types.get(obj));
					const m = findMember(c, name, false);
					if (m >= 0) return [m, CALL_DIRECT];
				}
				let nsRi = -1;
				if (s.dynBind && s.dynBind.has(obj) && s.dynBind.get(obj).name === '*') nsRi = resolveFrom(ri, s.dynBind.get(obj).spec).ri;
				else if (!r.topNames.has(obj)) nsRi = namespaceTarget(ri, r.bindings.get(obj));
				if (nsRi >= 0) {
					const t = resolveExport(nsRi, name);
					if (desc[0] === 'N') {
						const ctor = findMember(t, 'constructor', false);
						return [ctor >= 0 ? ctor : t, CALL_NEW];
					}
					return [t, CALL_DIRECT];
				}
				if (desc[0] === 'N') return [-1, 0];
				const target = resolveName(ri, s, obj);
				if (target >= 0) {
					const [tri, tsi] = symRef(target);
					const ts2 = recs[tri].symbols[tsi];
					if (ts2.kind === K.class) return [findMember(target, name, true), CALL_DIRECT];
					if (ts2.kind === K.enum || ts2.kind === K.namespace) return [-1, 0];
				}
				return resolveGuess(name);
			}
			case 'm':
				return resolveGuess(desc[1]);
		}
		return [-1, 0];
	};
	const resolveGuess = (name) => {
		if (BUILTIN_METHODS.has(name)) return [-1, 0];
		const list = methodIndex.get(name);
		if (list && list.length === 1) return [list[0], CALL_GUESS];
		return [-1, 0];
	};

	recs.forEach((r, ri) => {
		r.symbols.forEach((s, si) => {
			const gid = symBase[ri] + si;
			for (const d of s.calls) {
				const [to, flags] = resolveDesc(ri, si, d);
				if (to >= 0) {
					addCall(gid, to, flags);
					if (flags & CALL_GUESS) guessed++;
				} else unresolved++;
			}
		});
	});
	log(`resolved calls in ${Date.now() - t0} ms`);

	// file import edges
	const importEdges = new Map();
	recs.forEach((r, ri) => {
		const from = fileIndex.get(r.path);
		for (const imp of r.imports) {
			const to = resolveFrom(ri, imp.spec).fi;
			if (to === from) continue;
			const key = from * 1048576 + to;
			importEdges.set(key, (importEdges.get(key) ?? 0) | imp.flags);
		}
	});

	// dynamic imports per symbol
	const dynamic = [];
	recs.forEach((r, ri) => {
		r.symbols.forEach((s, si) => {
			for (const spec of new Set(s.dyn)) dynamic.push(symBase[ri] + si, resolveFrom(ri, spec).fi);
		});
	});

	// HLE dispatch tables: which DLL each API switch serves
	const modulesOf = new Map(); // gid -> Set(module)
	const addModules = (gid, mods) => {
		let set = modulesOf.get(gid);
		if (!set) modulesOf.set(gid, (set = new Set()));
		for (const m of mods) set.add(m);
	};
	const dispatchers = [];
	recs.forEach((r, ri) => {
		r.symbols.forEach((s, si) => {
			if (s.dispatch.length) dispatchers.push(symBase[ri] + si);
			for (const [mods, desc] of s.routes) {
				const [to] = resolveDesc(ri, si, desc);
				if (to >= 0) addModules(to, mods);
			}
		});
	});
	// a dispatcher reached only through another attributed function inherits its modules
	const callersOf = new Map();
	for (const [from, m] of calls) for (const [to, f] of m) if (f & CALL_DIRECT) {
		const list = callersOf.get(to);
		if (list) list.push(from);
		else callersOf.set(to, [from]);
	}
	for (let round = 0; round < 4; round++) {
		let changed = false;
		for (const gid of dispatchers) {
			if (modulesOf.has(gid)) continue;
			const mods = new Set();
			for (const c of callersOf.get(gid) ?? []) {
				const [cri, csi] = symRef(c);
				const cs = recs[cri].symbols[csi];
				if (!/dispatch|route|handle|hle|call|invoke/i.test(cs.name) && !cs.dispatch.length) continue;
				for (const m of modulesOf.get(c) ?? []) mods.add(m);
			}
			if (mods.size && mods.size <= 12) {
				addModules(gid, mods);
				changed = true;
			}
		}
		if (!changed) break;
	}
	const guessModule = (name, filePath, className) => {
		const strip = (v) => v.replace(/^(try|sync)?(dispatch|handle|route)/i, '').replace(/^(sync)/i, '').replace(/(sync|compat|impl|async|exports?|calls?)$/i, '');
		let base = strip(name);
		if (!base && className) base = className.replace(/^win(32|16)/i, '').replace(/(engine|pack|runtime|manager|stdio|subsystem|hle|host|bridge)$/i, '');
		base = base.toLowerCase();
		if (!base) return null;
		if (filePath.includes('/win16/')) return base;
		return base + '.dll';
	};
	const dispatch = new Map(); // module -> Map(fn -> [status, gid, line])
	const putApi = (mod, fn, status, gid) => {
		let m = dispatch.get(mod);
		if (!m) dispatch.set(mod, (m = new Map()));
		const prev = m.get(fn);
		if (!prev || (prev[0] === API_STUB && status !== API_STUB)) m.set(fn, [status, gid]);
	};
	let unattributed = 0;
	const guessedModules = new Set();
	const routedModules = new Set();
	for (const gid of dispatchers) {
		const [ri, si] = symRef(gid);
		const s = recs[ri].symbols[si];
		let mods = modulesOf.get(gid);
		let guessed = false;
		const g = guessModule(s.name, recs[ri].path, s.parent >= 0 ? recs[ri].symbols[s.parent].name : '');
		// a router that sends several DLLs into one region: keep the one the function is named after
		if (mods && mods.size > 2 && g && mods.has(g)) mods = new Set([g]);
		if (!mods || mods.size === 0) {
			mods = new Set([g ?? '?' + s.name]);
			guessed = true;
		}
		const switches = s.dispatch.some((e) => !e[4]);
		const nameLooksHle = /dispatch|hle|api/i.test(s.name);
		let usedGuess = false;
		for (const [fn, status, , enclosing, fromIf] of s.dispatch) {
			// `if (name === 'x')` outside a DLL router only counts in a function that dispatches
			if (fromIf && !enclosing && !switches && !nameLooksHle) continue;
			if (!enclosing && guessed && (s.kind === K.module || !nameLooksHle)) continue;
			const target = enclosing ?? mods;
			if (!enclosing && guessed) usedGuess = true;
			for (const mod of target) putApi(mod, fn, status, gid);
			if (enclosing || !guessed) for (const mod of target) routedModules.add(mod);
		}
		if (usedGuess) {
			unattributed++;
			for (const m of mods) guessedModules.add(m);
		}
	}
	recs.forEach((r, ri) => {
		r.symbols.forEach((s, si) => {
			for (const [mod, fn, status] of s.covers) putApi(mod, fn, status, symBase[ri] + si);
		});
	});

	// flatten
	const sym = { file: [], name: [], kind: [], line: [], lines: [], flags: [], parent: [], params: [], ret: [] };
	recs.forEach((r, ri) => {
		const fi = fileIndex.get(r.path);
		for (const s of r.symbols) {
			sym.file.push(fi);
			sym.name.push(s.name);
			sym.kind.push(s.kind);
			sym.line.push(s.line);
			sym.lines.push(Math.max(1, s.end - s.line + 1));
			sym.flags.push(s.flags);
			sym.parent.push(s.parent >= 0 ? symBase[ri] + s.parent : -1);
			sym.params.push(s.params);
			sym.ret.push(s.ret);
		}
	});
	const callFlat = [];
	for (const [from, m] of calls) for (const [to, f] of m) callFlat.push(from, to, f);
	const importFlat = [];
	for (const [key, f] of importEdges) importFlat.push(Math.floor(key / 1048576), key % 1048576, f);
	const dispatchOut = {};
	for (const mod of [...dispatch.keys()].sort()) {
		const m = dispatch.get(mod);
		dispatchOut[mod] = [...m.keys()].sort().map((fn) => [fn, m.get(fn)[0], m.get(fn)[1]]);
	}

	const kindCounts = Object.create(null);
	for (const k of sym.kind) kindCounts[SYMBOL_KINDS[k]] = (kindCounts[SYMBOL_KINDS[k]] ?? 0) + 1;
	let exportedCount = 0;
	for (const f of sym.flags) if (f & SYM_EXPORTED) exportedCount++;
	let apiCount = 0;
	let stubCount = 0;
	for (const mod in dispatchOut) for (const e of dispatchOut[mod]) {
		apiCount++;
		if (e[1] === API_STUB) stubCount++;
	}
	const stats = {
		sourceFiles: recs.length,
		files: files.path.length,
		sourceBytes: recs.reduce((a, r) => a + r.bytes, 0),
		sourceLines: recs.reduce((a, r) => a + r.lines, 0),
		symbols: sym.name.length,
		exportedSymbols: exportedCount,
		kinds: kindCounts,
		callEdges: callFlat.length / 3,
		guessedCallEdges: callFlat.filter((v, i) => i % 3 === 2 && v & CALL_GUESS).length,
		unresolvedCallSites: unresolved,
		importEdges: importFlat.length / 3,
		dynamicImports: dynamic.length / 2,
		dispatchModules: Object.keys(dispatchOut).length,
		dispatchApis: apiCount,
		dispatchStubs: stubCount,
		dispatchFunctions: dispatchers.length,
		dispatchUnattributed: unattributed,
		compileMs: Date.now() - t0,
	};
	return {
		schema: 'vibeos-analyzer/1',
		generatedAt: new Date().toISOString(),
		commit: gitCommit(root),
		kinds: SYMBOL_KINDS,
		stats,
		files,
		imports: importFlat,
		symbols: sym,
		calls: callFlat,
		dynamic,
		dispatch: dispatchOut,
		// modules named only after the dispatch function (no router compares the DLL name)
		dispatchGuessed: [...guessedModules].filter((m) => m in dispatchOut && !routedModules.has(m)).sort(),
	};
}

// human-readable summary of a graph from compileSymbols()
export function summarize(g, extraLines = []) {
	const s = g.stats;
	const out = [];
	const n = (v) => v.toLocaleString('en-US');
	out.push(`vibeOS symbol graph, commit ${g.commit || '?'}, generated ${g.generatedAt}`);
	out.push('');
	out.push(`source files      ${n(s.sourceFiles)} (${n(s.sourceLines)} lines, ${n(s.sourceBytes)} bytes)`);
	out.push(`file nodes        ${n(s.files)} (sources, imported assets and packages)`);
	out.push(`symbols           ${n(s.symbols)} (${n(s.exportedSymbols)} exported)`);
	out.push('                  ' + Object.entries(s.kinds).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${n(v)}`).join(', '));
	out.push(`call edges        ${n(s.callEdges)} (${n(s.guessedCallEdges)} guessed from a unique method name), ${n(s.unresolvedCallSites)} call sites left unresolved (builtins, locals, untyped receivers)`);
	out.push(`import edges      ${n(s.importEdges)}, ${n(s.dynamicImports)} dynamic import sites`);
	out.push(`HLE dispatch      ${n(s.dispatchApis)} API names in ${n(s.dispatchModules)} modules (${n(s.dispatchStubs)} stubs), ${n(s.dispatchFunctions)} dispatch functions, ${n(s.dispatchUnattributed)} attributed by name only`);
	out.push('');
	const top = (label, arr, count = 15) => {
		out.push(label);
		for (const line of arr.slice(0, count)) out.push('  ' + line);
		out.push('');
	};
	const areaOf = (p) => p.split('/').slice(0, 2).join('/');
	const areas = new Map();
	g.files.path.forEach((p, i) => {
		if (g.files.kind[i] > FILE_DTS) return;
		const a = areaOf(p);
		const cur = areas.get(a) ?? [0, 0, 0];
		cur[0]++;
		cur[1] += g.files.lines[i];
		cur[2] += g.files.bytes[i];
		areas.set(a, cur);
	});
	top('areas (files, lines, bytes)', [...areas].sort((a, b) => b[1][2] - a[1][2]).map(([a, v]) => `${a.padEnd(18)} ${String(v[0]).padStart(6)} ${String(v[1]).padStart(9)} ${String(v[2]).padStart(11)}`), 40);
	const fileOrder = g.files.path.map((_, i) => i).filter((i) => g.files.kind[i] <= FILE_DTS);
	top('largest files (lines)', fileOrder.sort((a, b) => g.files.lines[b] - g.files.lines[a]).map((i) => `${String(g.files.lines[i]).padStart(7)}  ${g.files.path[i]}`));
	const importedBy = new Map();
	for (let i = 0; i < g.imports.length; i += 3) importedBy.set(g.imports[i + 1], (importedBy.get(g.imports[i + 1]) ?? 0) + 1);
	top('most imported files', [...importedBy].sort((a, b) => b[1] - a[1]).map(([f, c]) => `${String(c).padStart(5)}  ${g.files.path[f]}`));
	const callers = new Map();
	for (let i = 0; i < g.calls.length; i += 3) if (g.calls[i + 2] & CALL_DIRECT) callers.set(g.calls[i + 1], (callers.get(g.calls[i + 1]) ?? 0) + 1);
	const qual = (id) => {
		const p = g.symbols.parent[id];
		return (p >= 0 ? g.symbols.name[p] + '.' : '') + g.symbols.name[id];
	};
	top('most called symbols (distinct callers)', [...callers].sort((a, b) => b[1] - a[1]).map(([id, c]) => `${String(c).padStart(5)}  ${qual(id)}  (${g.files.path[g.symbols.file[id]]}:${g.symbols.line[id]})`), 20);
	const big = g.symbols.name.map((_, i) => i).filter((i) => g.symbols.kind[i] !== 0 && g.symbols.kind[i] !== 2).sort((a, b) => g.symbols.lines[b] - g.symbols.lines[a]);
	top('largest functions and methods (lines)', big.map((id) => `${String(g.symbols.lines[id]).padStart(6)}  ${qual(id)}  (${g.files.path[g.symbols.file[id]]}:${g.symbols.line[id]})`), 15);
	top('HLE modules by API count (implemented / stub)', Object.entries(g.dispatch).sort((a, b) => b[1].length - a[1].length).map(([m, list]) => `${m.padEnd(24)} ${String(list.filter((e) => e[1] !== API_STUB).length).padStart(5)} / ${list.filter((e) => e[1] === API_STUB).length}`), 40);
	out.push(...extraLines);
	return out.join('\n') + '\n';
}

// The graph is served from public/analyzer/, so every `canaries` and `watch`
// value of estrogen.canaries.json is masked in it: Brotli would otherwise hide
// them from tooling/leak-gate.mjs, which only scans plain and encoded text.
export function redactCanaries(g, root = ROOT) {
	let values = [];
	try {
		const j = JSON.parse(fs.readFileSync(path.join(root, 'estrogen.canaries.json'), 'utf8'));
		for (const list of [j.canaries ?? [], j.watch ?? []]) for (const e of list) if (typeof e.value === 'string' && e.value.replace(/\0/g, '').length >= 3) values.push(e.value.replace(/\0/g, ''));
	} catch {
		return 0;
	}
	values = [...new Set(values)].sort((a, b) => b.length - a.length);
	if (!values.length) return 0;
	const re = new RegExp(values.map((v) => v.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|'), 'gi');
	let hits = 0;
	const mask = (str) => {
		re.lastIndex = 0;
		if (!re.test(str)) return str;
		re.lastIndex = 0;
		return str.replace(re, (m) => {
			hits++;
			return '#'.repeat(m.length);
		});
	};
	const walk = (v) => {
		if (typeof v === 'string') return mask(v);
		if (Array.isArray(v)) {
			for (let i = 0; i < v.length; i++) {
				const x = v[i];
				if (typeof x === 'string') v[i] = mask(x);
				else if (x && typeof x === 'object') walk(x);
			}
			return v;
		}
		if (v && typeof v === 'object') {
			for (const k of Object.keys(v)) {
				const nk = mask(k);
				const nv = walk(v[k]);
				if (nk !== k) {
					delete v[k];
					v[nk] = nv;
				} else v[k] = nv;
			}
		}
		return v;
	};
	walk(g);
	return hits;
}

export function writeGraph(g, outPath) {
	const redacted = redactCanaries(g);
	const json = JSON.stringify(g);
	const br = zlib.brotliCompressSync(Buffer.from(json), {
		params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_LGWIN]: 24, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: json.length },
	});
	fs.mkdirSync(path.dirname(outPath), { recursive: true });
	fs.writeFileSync(outPath, br);
	return { raw: json.length, br: br.length, redacted };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const args = process.argv.slice(2);
	const opt = (name, def) => {
		const i = args.indexOf(name);
		return i >= 0 && args[i + 1] ? args[i + 1] : def;
	};
	const outPath = path.resolve(ROOT, opt('--out', 'public/analyzer/graph.json.br'));
	// the summary names files in full, so it stays out of the served public/ tree
	const summaryPath = path.resolve(ROOT, opt('--summary', 'tooling/data/analyzer-summary.txt'));
	const g = compileSymbols({ log: (m) => console.error('[compile-symbols] ' + m) });
	if (args.includes('--json')) {
		process.stdout.write(JSON.stringify(g));
	} else {
		const sizes = writeGraph(g, outPath);
		const text = summarize(g);
		fs.writeFileSync(summaryPath, text);
		process.stdout.write(text);
		console.error(`[compile-symbols] wrote ${path.relative(ROOT, outPath)}: ${sizes.raw} bytes JSON, ${sizes.br} bytes Brotli`);
	}
}

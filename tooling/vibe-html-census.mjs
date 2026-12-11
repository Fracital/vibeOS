#!/usr/bin/env node
// CSS feature census of the vibe-html pixel diff snapshots (tooling/vibe-html-snapshot.mjs)
// against the properties native/vibe-html knows (src/engine/css_props.h). For every
// property, value function, pseudo-class, pseudo-element and at-rule in each scene's
// style.css and inline style attributes it counts the uses, and lists what the engine's
// property table does not name. Selector and value features are listed with their counts
// for review: whether the engine handles them is decided by the pixel diff, not here.
//
// Usage: node tooling/vibe-html-census.mjs [--pages=~/.cache/vibenative-build/html/pages]
//   [--json=out.json] [--only=desktop,thunar]

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
	const hit = args.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
};
const pagesDir = resolve(arg('pages', '~/.cache/vibenative-build/html/pages').replace(/^~/, homedir()));
const only = arg('only', '') ? new Set(arg('only', '').split(',')) : null;
const jsonOut = arg('json', '');

const propsHeader = readFileSync(resolve(import.meta.dirname, '../native/vibe-html/src/engine/css_props.h'), 'utf8');
const known = new Set([...propsHeader.matchAll(/"(-?[a-z][a-z-]*)"/g)].map((m) => m[1]));

const bump = (map, key, n = 1) => map.set(key, (map.get(key) ?? 0) + n);

// declarations of one block body: name -> value (Chrome's cssText is normalized "a: b;")
const declarations = (body) => {
	const out = [];
	let depth = 0, start = 0, quote = '';
	for (let i = 0; i <= body.length; i++) {
		const ch = body[i];
		if (quote) {
			if (ch === quote && body[i - 1] !== '\\') quote = '';
			continue;
		}
		if (ch === '"' || ch === "'") quote = ch;
		else if (ch === '(') depth++;
		else if (ch === ')') depth--;
		else if ((ch === ';' && depth === 0) || i === body.length) {
			const decl = body.slice(start, i);
			start = i + 1;
			const colon = decl.indexOf(':');
			if (colon < 0) continue;
			const name = decl.slice(0, colon).trim().toLowerCase();
			if (/^-?[a-z][a-z0-9-]*$/.test(name)) out.push([name, decl.slice(colon + 1).trim()]);
		}
	}
	return out;
};

// style rules of a stylesheet: [selector, body], at-rule preludes counted on the side
const rules = (css, atRules) => {
	const out = [];
	const walk = (text) => {
		let i = 0;
		while (i < text.length) {
			const open = text.indexOf('{', i);
			if (open < 0) break;
			const prelude = text.slice(i, open).trim();
			let depth = 1, j = open + 1;
			while (j < text.length && depth) {
				if (text[j] === '{') depth++;
				else if (text[j] === '}') depth--;
				j++;
			}
			const body = text.slice(open + 1, j - 1);
			if (prelude.startsWith('@')) {
				const name = /^@[a-z-]+/i.exec(prelude)?.[0] ?? prelude;
				bump(atRules, name.toLowerCase());
				if (/^@(media|supports|container|layer|scope|document)/i.test(prelude)) walk(body);
				else if (/^@font-face|^@page|^@property|^@counter-style/i.test(prelude)) out.push([prelude, body]);
			} else if (body.includes('{')) {
				// CSS nesting
				out.push([prelude, body.replace(/[^;{}]*\{[^{}]*\}/g, '')]);
				walk(body);
			} else out.push([prelude, body]);
			i = j;
		}
	};
	walk(css.replace(/\/\*[\s\S]*?\*\//g, ''));
	return out;
};

const scenes = readdirSync(pagesDir).filter((d) => existsSync(join(pagesDir, d, 'index.html')) && (!only || only.has(d)));
const total = { props: new Map(), unknown: new Map(), funcs: new Map(), pseudo: new Map(), atRules: new Map(), inlineProps: new Map() };
const perScene = {};
for (const scene of scenes) {
	const css = readFileSync(join(pagesDir, scene, 'style.css'), 'utf8');
	const html = readFileSync(join(pagesDir, scene, 'index.html'), 'utf8');
	const s = { props: new Map(), unknown: new Map(), funcs: new Map(), pseudo: new Map(), atRules: new Map(), inlineProps: new Map() };
	const value = (name, v) => {
		bump(s.props, name);
		if (!name.startsWith('--') && !known.has(name)) bump(s.unknown, name);
		for (const m of v.matchAll(/([a-z-]+)\(/gi)) bump(s.funcs, m[1].toLowerCase() + '()');
	};
	for (const [selector, body] of rules(css, s.atRules)) {
		for (const m of selector.matchAll(/::?[a-z-]+(\()?/gi)) bump(s.pseudo, m[0].toLowerCase());
		for (const [name, v] of declarations(body)) value(name, v);
	}
	for (const m of html.matchAll(/\sstyle="([^"]*)"/g)) {
		const body = m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&');
		for (const [name, v] of declarations(body)) {
			value(name, v);
			bump(s.inlineProps, name);
		}
	}
	perScene[scene] = s;
	for (const k of Object.keys(total)) for (const [key, n] of s[k]) bump(total[k], key, n);
}

const top = (map, n = 1e9) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n);
const line = (rows) => rows.map(([k, n]) => `${k} ${n}`).join(', ');
console.log(`scenes: ${scenes.join(', ')}`);
console.log(`\nproperties the engine does not name (uses, with scenes):`);
for (const [name, n] of top(total.unknown)) {
	const where = scenes.filter((sc) => perScene[sc].unknown.has(name));
	console.log(`  ${name.padEnd(34)} ${String(n).padStart(6)}  inline ${String(total.inlineProps.get(name) ?? 0).padStart(5)}  ${where.join(',')}`);
}
console.log(`\nvalue functions: ${line(top(total.funcs))}`);
console.log(`\npseudo-classes and elements: ${line(top(total.pseudo))}`);
console.log(`\nat-rules: ${line(top(total.atRules))}`);
if (jsonOut) {
	const obj = (map) => Object.fromEntries(top(map));
	writeFileSync(jsonOut, JSON.stringify({ scenes, unknown: obj(total.unknown), props: obj(total.props), funcs: obj(total.funcs), pseudo: obj(total.pseudo), atRules: obj(total.atRules) }, null, '\t'));
}

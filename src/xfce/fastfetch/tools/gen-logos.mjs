// Emit logo/builtinData.ts from fastfetch 2.71.0 src/logo/ascii/*.inc and
// ascii/*/*.txt with fastfetch-2.71.0-vibeos.patch applied (the vibeOS entry
// before VincentOS in v.inc, ascii/v/vibeos.txt). Logo text stays UTF-8
// bytes, written as \x escapes so the module holds byte strings.
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
const [asciiDir, colorH, patchFile, out] = process.argv.slice(2);
const colors = {};
for (const m of readFileSync(colorH, 'utf8').matchAll(/#define (\w+) "(.*)"/g)) colors[m[1]] = m[2];
const patch = readFileSync(patchFile, 'utf8');
const hunk = name => {
	const start = patch.indexOf('+++ b/src/logo/ascii/' + name);
	const body = patch.slice(start).split('\n').slice(2);
	const lines = [];
	for (const l of body) {
		if (l.startsWith('diff ') || l.startsWith('--- ')) break;
		if (l.startsWith('\\ No newline')) { lines.noNewline = true; continue; }
		lines.push(l);
	}
	return lines;
};
const vibeTxt = hunk('v/vibeos.txt').filter(l => l.startsWith('+')).map(l => l.slice(1));
const vibeText = vibeTxt.join('\n');
const vibeInc = hunk('v.inc').filter(l => l.startsWith('+')).map(l => l.slice(1)).join('\n');
// fastfetch_load_text in CMakeLists.txt drops one trailing newline of each file
const txt = {};
for (const d of readdirSync(asciiDir)) {
	if (!/^[a-z_]$/.test(d)) continue;
	for (const f of readdirSync(asciiDir + '/' + d)) if (f.endsWith('.txt')) txt[f.slice(0, -4).toUpperCase()] = readFileSync(asciiDir + '/' + d + '/' + f, 'latin1').replace(/\n$/, '');
}
txt.VIBEOS = Buffer.from(vibeText, 'utf8').toString('latin1');
const cstr = expr => {
	// a C expression of macros and string literals
	let s = '';
	expr = expr.replace(/\/\/.*$/, '').replace(/,\s*$/, '');
	for (const tok of expr.match(/"(?:\\.|[^"\\])*"|\w+/g) ?? []) {
		if (tok.startsWith('"')) s += JSON.parse(tok.replace(/\\e/g, '\\u001b'));
		else if (tok in colors) s += colors[tok];
		else throw Error('unknown token ' + tok);
	}
	return s;
};
const letters = 'abcdefghijklmnopqrstuvwxyz'.split('');
const table = [];
for (const l of letters) {
	let src = readFileSync(asciiDir + '/' + l + '.inc', 'utf8');
	// a source tree the build already patched has the entry; add it only once
	if (l === 'v' && !src.includes('FASTFETCH_DATATEXT_LOGO_VIBEOS')) src = src.replace('    #ifdef FASTFETCH_DATATEXT_LOGO_VINCENTOS', vibeInc + '\n    #ifdef FASTFETCH_DATATEXT_LOGO_VINCENTOS');
	const logos = [];
	for (const m of src.matchAll(/#ifdef FASTFETCH_DATATEXT_LOGO_(\w+)\n([\s\S]*?)#endif/g)) {
		const [, macro, body] = m;
		if (!(macro in txt)) throw Error('no txt for ' + macro);
		const names = [...(/\.names = \{([^}]*)\}/.exec(body)[1].matchAll(/"((?:\\.|[^"\\])*)"/g))].map(x => Buffer.from(JSON.parse('"' + x[1] + '"'), 'utf8').toString('latin1'));
		const lines = /\.lines = (\w+)/.exec(body)[1];
		const linesKey = lines.replace('FASTFETCH_DATATEXT_LOGO_', '');
		if (!(linesKey in txt)) throw Error('lines macro ' + lines);
		const colorBlock = /\.colors = \{([\s\S]*?)\}/.exec(body);
		const cols = colorBlock ? colorBlock[1].split('\n').map(x => x.replace(/\/\/.*$/, '').trim().replace(/,$/, '')).filter(Boolean).map(cstr) : [];
		const ck = /\.colorKeys = ([^\n]*?),?\n/.exec(body);
		const ct = /\.colorTitle = ([^\n]*?),?\n/.exec(body);
		const ty = /\.type = ([^\n]*?),?\n/.exec(body);
		let type = 0;
		if (ty) for (const t of ty[1].split('|').map(x => x.trim())) type |= t === 'FF_LOGO_LINE_TYPE_SMALL_BIT' ? 1 : t === 'FF_LOGO_LINE_TYPE_ALTER_BIT' ? 2 : (() => { throw Error('type ' + t); })();
		logos.push({ names, lines: txt[linesKey], colors: cols, colorKeys: ck ? cstr(ck[1]) : null, colorTitle: ct ? cstr(ct[1]) : null, type });
	}
	const count = (src.match(/#ifdef FASTFETCH_DATATEXT_LOGO_/g) ?? []).length;
	if (count !== logos.length) throw Error(l + ': parsed ' + logos.length + ' of ' + count);
	table.push(logos);
}
const esc = s => "'" + s.replace(/[\\']/g, c => '\\' + c).replace(/[^\x20-\x7e]/g, c => '\\x' + c.charCodeAt(0).toString(16).padStart(2, '0')) + "'";
let ts = '// fastfetch 2.71.0 src/logo/builtin.c, ascii/*.inc and ascii/*/*.txt with\n// fastfetch-2.71.0-vibeos.patch (vibeOS). Generated data; byte strings.\n';
ts += 'export interface FFlogo { names: readonly string[]; lines: string; colors: readonly string[]; colorKeys: string | null; colorTitle: string | null; type: number }\n';
ts += 'export const ffLogoUnknown: FFlogo = { names: [\'unknown\'], lines: ' + esc(txt.UNKNOWN) + ', colors: [' + esc(colors.FF_COLOR_FG_DEFAULT) + '], colorKeys: null, colorTitle: null, type: 0 };\n';
ts += 'export const ffLogoBuiltins: readonly (readonly FFlogo[])[] = [\n';
for (const logos of table) {
	ts += '\t[\n';
	for (const g of logos) ts += '\t\t{ names: [' + g.names.map(esc).join(', ') + '], lines: ' + esc(g.lines) + ', colors: [' + g.colors.map(esc).join(', ') + '], colorKeys: ' + (g.colorKeys === null ? 'null' : esc(g.colorKeys)) + ', colorTitle: ' + (g.colorTitle === null ? 'null' : esc(g.colorTitle)) + ', type: ' + g.type + ' },\n';
	ts += '\t],\n';
}
ts += '];\n';
writeFileSync(out, ts);
console.log(table.map(t => t.length).reduce((a, b) => a + b), 'logos');

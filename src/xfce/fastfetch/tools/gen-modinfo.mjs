// Emit modules/moduleInfoData.ts: the static FFModuleBaseInfo fields of every
// fastfetch 2.71.0 module (src/modules/*/*.c) and the registry order of
// src/modules/modules.c, so each module file only translates functions.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
const [modDir, out] = process.argv.slice(2);
const reg = readFileSync(modDir + '/modules.c', 'utf8');
const order = {};
for (const m of reg.matchAll(/static FFModuleBaseInfo\* ([A-Z])\[\] = \{([\s\S]*?)nullptr,\n\};/g)) order[m[1]] = [...m[2].matchAll(/&ff(\w+)ModuleInfo/g)].map(x => x[1]);
const cstrs = s => [...s.matchAll(/"((?:\\.|[^"\\])*)"/g)].map(x => JSON.parse('"' + x[1] + '"')).join('');
const infos = {};
for (const d of readdirSync(modDir, { withFileTypes: true })) {
	if (!d.isDirectory()) continue;
	const src = readFileSync(modDir + '/' + d.name + '/' + d.name + '.c', 'utf8');
	for (const m of src.matchAll(/FFModuleBaseInfo ff(\w+)ModuleInfo = \{([\s\S]*?)\n\};/g)) {
		const [, id, body] = m;
		const get = k => { const r = new RegExp('\\.' + k + ' = ((?:"(?:\\\\.|[^"\\\\])*"\\s*)+),').exec(body); return r ? cstrs(r[1]) : null; };
		const dn = /\.displayName = \{([\s\S]*?)\n    \},/.exec(body);
		const displayName = {};
		if (dn) for (const x of dn[1].matchAll(/\.(\w+) = ((?:"(?:\\.|[^"\\])*"\s*)+),/g)) displayName[x[1]] = cstrs(x[2]);
		const fa = /\.formatArgs = FF_FORMAT_ARG_LIST\(\(\(FFModuleFormatArg\[\]\) ?\{([\s\S]*?)\}\)\),/.exec(body);
		// a wasm32 build is neither __i386__ nor __x86_64__ (cpu.c's code-name and technology)
		if (fa) fa[1] = fa[1].replace(/#if __i386__ \|\| __x86_64__\n[\s\S]*?#endif\n/g, '');
		const formatArgs = fa ? [...fa[1].matchAll(/\{\s*((?:"(?:\\.|[^"\\])*"\s*)+),\s*"((?:\\.|[^"\\])*)"\s*\}/g)].map(x => ({ desc: cstrs(x[1]), name: JSON.parse('"' + x[2] + '"') })) : [];
		const defaultOrder = Number((/\.defaultOrder = (\d+)/.exec(body) ?? [0, 0])[1]);
		const fns = {};
		for (const f of ['initOptions', 'destroyOptions', 'parseJsonObject', 'printModule', 'generateJsonResult', 'generateJsonConfig']) {
			const r = new RegExp('\\.' + f + ' = (?:\\(void\\*\\) )?(\\w+)').exec(body);
			fns[f] = r ? r[1] : null;
		}
		// the keyIcon passed to ffOptionInitModuleArg, on the __linux__ (not Android) branch
		let icon = null;
		const init = /ffOptionInitModuleArg\(&options->moduleArgs,\s*([\s\S]*?)\);/.exec(src);
		if (init) {
			const arg = init[1].trim();
			if (arg.startsWith('"')) icon = cstrs(arg);
			else if (arg === 'nullptr' || arg === 'NULL') icon = null;
			else {
				// #ifdef chain: take the branch a Linux (non-Android) build compiles
				const branches = [...arg.matchAll(/#(if|ifdef|elif|else)\s*([^\n]*)\n\s*((?:"(?:\\.|[^"\\])*"\s*)+)/g)];
				let chosen = null;
				for (const b of branches) {
					const cond = b[2].trim();
					if (b[1] === 'else') { if (chosen === null) chosen = cstrs(b[3]); break; }
					if (/__linux__/.test(cond) && !/^!/.test(cond)) { chosen = cstrs(b[3]); break; }
				}
				icon = chosen;
				if (icon === null) throw Error('icon chain ' + id + ': ' + arg);
			}
		}
		infos[id] = { name: get('name'), description: get('description'), displayName, formatArgs, defaultOrder, fns, dir: d.name, icon };
	}
}
let ts = '// fastfetch 2.71.0 src/modules/*/*.c: the static fields of each FFModuleBaseInfo\n// (name, description, displayName, formatArgs, defaultOrder) and the C\n// functions it points at. Generated data; display names are UTF-16 here and\n// become UTF-8 bytes in ffModuleDisplayName.\n';
ts += 'export interface FFModuleMeta { name: string; description: string; displayName: { en: string } & Record<string, string>; formatArgs: readonly { desc: string; name: string }[]; defaultOrder: number; dir: string; fns: Record<string, string | null>; icon: string | null }\n';
ts += 'export const ffModuleMeta: Record<string, FFModuleMeta> = ' + JSON.stringify(infos, null, '\t') + ';\n';
ts += 'export const ffModuleOrder: Record<string, readonly string[]> = ' + JSON.stringify(order) + ';\n';
writeFileSync(out, ts);
const n = Object.values(order).flat().length;
console.log(Object.keys(infos).length, 'infos', n, 'registered');
for (const [k, v] of Object.entries(infos)) if (!v.name || !v.description || !v.displayName.en) console.log('incomplete', k, v.name, !!v.description, v.displayName.en);

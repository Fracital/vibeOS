// Turns the JS kernel's filesystem sources (src/dom/guestFs.ts, guestVfs.ts,
// nativeFs.ts) into browser modules under build/conformance/dom, as they are,
// so the conformance page runs the code the desktop runs. Reads src/dom; never
// writes there.
//
//   node wasm/vibeos-kernel/conformance/build.mjs [path to typescript.js] [--native-fs PATH]
//
// --native-fs builds another nativeFs.ts in place of src/dom/nativeFs.ts, for
// example the one before its rename fix (git show a85d5e0:src/dom/nativeFs.ts),
// to see what the conformance run says about it.

import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
const out = join(here, '../build/conformance/dom');
const args = process.argv.slice(2);
const nativeAt = args.indexOf('--native-fs');
const nativeFs = nativeAt >= 0 ? resolve(args[nativeAt + 1]) : join(repo, 'src/dom/nativeFs.ts');
const free = args.filter((a, i) => !a.startsWith('--') && (nativeAt < 0 || i !== nativeAt + 1));
const tsPath = free[0] ?? join(repo, 'node_modules/typescript/lib/typescript.js');
const ts = createRequire(import.meta.url)(tsPath);

mkdirSync(out, { recursive: true });
for (const name of ['guestFs', 'guestVfs', 'nativeFs']) {
	const source = readFileSync(name === 'nativeFs' ? nativeFs : join(repo, 'src/dom', name + '.ts'), 'utf8');
	const { outputText } = ts.transpileModule(source, {
		compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: false },
		fileName: name + '.ts',
	});
	// relative imports get the extension a browser needs
	const text = outputText.replace(/from '(\.\/[A-Za-z]+)'/g, "from '$1.js'");
	writeFileSync(join(out, name + '.js'), text);
}
console.log('conformance: built ' + out + ' (nativeFs.ts from ' + nativeFs + ')');

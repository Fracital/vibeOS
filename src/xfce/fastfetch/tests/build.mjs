// Compiles the fastfetch port (strict TypeScript, CommonJS) into
// .parity/ffbuild for the Node tests: node src/xfce/fastfetch/tests/build.mjs
import { execFileSync } from 'node:child_process';
import { readdirSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
const root = new URL('../../../../', import.meta.url).pathname;
const src = join(root, 'src/xfce/fastfetch');
const out = join(root, '.parity/ffbuild');
const files = [];
const walk = d => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) { if (n !== 'tests' && n !== 'tools') walk(p); } else if (n.endsWith('.ts')) files.push(p); } };
walk(src);
// the wire endpoint and the registry the CLI test drives
files.push(join(root, 'src/vgtk/platform/cliWire.ts'), join(root, 'src/vgtk/platform/nativePorts.ts'));
rmSync(out, { recursive: true, force: true });
// tsc also checks the imported src/vgtk files, whose .ts import specifiers
// it rejects (TS5097) under these options; only errors in the port fail
let report = '';
try {
	execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '--target', 'ES2022', '--module', 'commonjs', '--moduleResolution', 'node', '--strict', '--skipLibCheck',
		'--lib', 'ES2022,DOM,DOM.Iterable', '--types', 'vite/client', '--rootDir', join(root, 'src'), '--outDir', out, ...files], { cwd: root, encoding: 'utf8' });
} catch (error) { report = String(error.stdout ?? ''); }
const own = report.split('\n').filter(line => line.includes('src/xfce/fastfetch/') && line.includes('error TS'));
if (own.length) { console.error(own.join('\n')); process.exit(1); }
writeFileSync(join(out, 'package.json'), '{"type":"commonjs"}\n');
console.log('built', files.length, 'files into', out);

// Emit ff/common/color.ts from color.h and textModifier.h.
import { readFileSync, writeFileSync } from 'node:fs';
const [src, out] = process.argv.slice(2);
let ts = '// fastfetch 2.71.0 src/common/color.h and src/common/textModifier.h\n';
for (const f of ['color.h', 'textModifier.h']) {
	for (const m of readFileSync(src + '/' + f, 'utf8').matchAll(/#define (\w+) "(.*)"/g)) ts += 'export const ' + m[1] + " = '" + m[2].replace(/\\e/g, '\\x1b') + "';\n";
}
writeFileSync(out, ts);

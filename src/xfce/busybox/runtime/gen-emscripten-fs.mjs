// one-off: extract Emscripten's FS libraries from the staged busybox.js glue
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const [src, out] = process.argv.slice(2);
const text = readFileSync(src, 'utf8');
const lines = text.split('\n');
const sha = createHash('sha256').update(text).digest('hex');
const slice = (a, b) => lines.slice(a - 1, b).filter((l) => !/^const [A-Z_0-9]+ = -?[0-9]+;$/.test(l)).join('\n');
const consts = [...new Set(lines.filter((l) => /^const [A-Z_0-9]+ = -?[0-9]+;$/.test(l)))];
const parts = [
	['PATH, PATH_FS', 1004, 1113],
	['UTF-8 encoders', 1148, 1215],
	['FS mode helpers', 1216, 1279],
	['MEMFS', 1293, 1595],
	['stdin fallback', 1649, 1668],
	['UTF-8 decoders', 1688, 1752],
	['TTY', 1754, 1878],
	['randomFill', 1880, 1883],
	['FS (without forceLoadFile and createLazyFile)', 1885, 3380],
	['FS end', 3560, 3560],
	['UTF8ToString cache', 3562, 3593],
];
let body = parts.map(([n, a, b]) => `// ${n}: busybox.js lines ${a}-${b}\n` + slice(a, b)).join('\n\n');
// Emscripten writes into its own heap; this process has none
body = body.replace(/\(growMemViews\(\), HEAP8\)\.buffer/g, 'null');
body = body.replace(/\(growMemViews\(\), HEAP8\)/g, 'null');
body = body.replace(/\(growMemViews\(\), HEAPU8\)/g, 'null');
// git diff --check rejects the glue's trailing blanks; they are not code
body = body.replace(/[ \t]+$/gm, '');
writeFileSync(out, `// Emscripten runtime file system (MIT; Copyright 2010 The Emscripten Authors),
// as the busybox.wasm glue contains it: extracted from
// native-a7fa4c5d session-www/busybox.js (sha256 ${sha})
// by line ranges, so the JS BusyBox port has the same nodes, inode numbers,
// directory order, errno values and tty defaults as busybox.wasm. Not edited
// except: heap views are null (this process has no wasm heap), the end
// exports. Excluded: FS.forceLoadFile and FS.createLazyFile (lines 3381 to
// 3559; no lazy files), sockets, PIPEFS and the pthread runtime.
/* eslint-disable */
let out = (s) => {};
let err = (s) => {};
export const setOutput = (o, e) => { out = o; err = e; };
const abort = (what) => { throw new Error('abort ' + what); };
const _fflush = () => {};
const _emscripten_builtin_memalign = () => 0;
const mmapAlloc = () => 0;
const growMemViews = () => {};
${consts.join('\n')}

${body}

export { PATH, PATH_FS, MEMFS, TTY, FS, UTF8ArrayToString, UTF8ToString, stringToUTF8Array, lengthBytesUTF8, FS_modeStringToFlags, FS_getMode };
`);
console.log(consts.length, 'consts', sha);

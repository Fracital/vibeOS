import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const nt51SdkInc = '/home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc';
const outDir = path.join(here, 'out', 'sdk_overlay');
fs.mkdirSync(outDir, { recursive: true });

let winnt = fs.readFileSync(path.join(nt51SdkInc, 'winnt.h'), 'utf8');
winnt = winnt.replace(/\r\n/g, '\n');

const replacements = [
	[
		/ULONGLONG\s+NTAPI\s+Int64ShllMod32\s*\([\s\S]*?static __inline ULONGLONG NTAPI Int64ShllMod32\s*\([\s\S]*?\n\}|ULONGLONG\s+NTAPI\s+Int64ShllMod32\s*\(\s*ULONGLONG\s+Value,\s*DWORD\s+ShiftCount\s*\);\s*LONGLONG\s+NTAPI\s+Int64ShraMod32\s*\(\s*LONGLONG\s+Value,\s*DWORD\s+ShiftCount\s*\);\s*ULONGLONG\s+NTAPI\s+Int64ShrlMod32\s*\(\s*ULONGLONG\s+Value,\s*DWORD\s+ShiftCount\s*\);/,
		'',
		'Int64 prototypes',
	],
	[
		/__inline\s+ULONGLONG\s+NTAPI\s+Int64ShllMod32\s*\(\s*ULONGLONG\s+Value,\s*DWORD\s+ShiftCount\s*\)\s*\{[\s\S]*?\n\}/,
		'#define Int64ShllMod32(a, b) ((ULONGLONG)(a) << ((b) & 31))',
		'Int64ShllMod32',
	],
	[
		/__inline\s+LONGLONG\s+NTAPI\s+Int64ShraMod32\s*\(\s*LONGLONG\s+Value,\s*DWORD\s+ShiftCount\s*\)\s*\{[\s\S]*?\n\}/,
		'#define Int64ShraMod32(a, b) ((LONGLONG)(a) >> ((b) & 31))',
		'Int64ShraMod32',
	],
	[
		/__inline\s+ULONGLONG\s+NTAPI\s+Int64ShrlMod32\s*\(\s*ULONGLONG\s+Value,\s*DWORD\s+ShiftCount\s*\)\s*\{[\s\S]*?\n\}/,
		'#define Int64ShrlMod32(a, b) ((ULONGLONG)(a) >> ((b) & 31))',
		'Int64ShrlMod32',
	],
	[
		/_inline\s+PVOID\s+GetFiberData\(\s*void\s*\)\s*\{\s*__asm\s*\{[\s\S]*?\}\s*\}/,
		'static __inline PVOID GetFiberData( void ) { return (PVOID)0; }',
		'GetFiberData',
	],
	[
		/_inline\s+PVOID\s+GetCurrentFiber\(\s*void\s*\)\s*\{\s*__asm\s+mov\s+eax,\s*fs:\[0x10\]\s*\}/,
		'static __inline PVOID GetCurrentFiber( void ) { return (PVOID)0; }',
		'GetCurrentFiber',
	],
];

for (const [re, rep, label] of replacements) {
	if (!re.test(winnt)) {
		throw new Error(`Failed to match ${label} in NT5.1 winnt.h`);
	}
	winnt = winnt.replace(re, rep);
}

const outPath = path.join(outDir, 'winnt.h');
fs.writeFileSync(outPath, winnt, 'utf8');
console.log(`[nt51-wasm] wrote ${outPath} (5 x86 __asm helpers replaced with portable C)`);

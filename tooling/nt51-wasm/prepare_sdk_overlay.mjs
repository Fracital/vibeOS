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
		/__inline\s+ULONGLONG\s+NTAPI\s+Int64ShllMod32\s*\(\s*ULONGLONG\s+Value,\s*DWORD\s+ShiftCount\s*\)\s*\{[\s\S]*?\n\}/,
		'#ifdef __cplusplus\nextern "C" ULONGLONG NTAPI Int64ShllMod32(ULONGLONG Value, DWORD ShiftCount);\n#else\nextern ULONGLONG NTAPI Int64ShllMod32(ULONGLONG Value, DWORD ShiftCount);\n#endif',
		'Int64ShllMod32',
	],
	[
		/__inline\s+LONGLONG\s+NTAPI\s+Int64ShraMod32\s*\(\s*LONGLONG\s+Value,\s*DWORD\s+ShiftCount\s*\)\s*\{[\s\S]*?\n\}/,
		'#ifdef __cplusplus\nextern "C" LONGLONG NTAPI Int64ShraMod32(LONGLONG Value, DWORD ShiftCount);\n#else\nextern LONGLONG NTAPI Int64ShraMod32(LONGLONG Value, DWORD ShiftCount);\n#endif',
		'Int64ShraMod32',
	],
	[
		/__inline\s+ULONGLONG\s+NTAPI\s+Int64ShrlMod32\s*\(\s*ULONGLONG\s+Value,\s*DWORD\s+ShiftCount\s*\)\s*\{[\s\S]*?\n\}/,
		'#ifdef __cplusplus\nextern "C" ULONGLONG NTAPI Int64ShrlMod32(ULONGLONG Value, DWORD ShiftCount);\n#else\nextern ULONGLONG NTAPI Int64ShrlMod32(ULONGLONG Value, DWORD ShiftCount);\n#endif',
		'Int64ShrlMod32',
	],
	[
		/_inline\s+PVOID\s+GetFiberData\(\s*void\s*\)\s*\{\s*__asm\s*\{[\s\S]*?\}\s*\}/,
		'#ifdef __cplusplus\nextern "C" PVOID GetFiberData( void );\n#else\nextern PVOID GetFiberData( void );\n#endif',
		'GetFiberData',
	],
	[
		/_inline\s+PVOID\s+GetCurrentFiber\(\s*void\s*\)\s*\{\s*__asm\s+mov\s+eax,\s*fs:\[0x10\]\s*\}/,
		'#ifdef __cplusplus\nextern "C" PVOID GetCurrentFiber( void );\n#else\nextern PVOID GetCurrentFiber( void );\n#endif',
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

// Also patch ntdef.h (kernel twin of winnt.h) -> extern declarations backed by nt51_wasm_asm.S.
let ntdef = fs.readFileSync(path.join(nt51SdkInc, 'ntdef.h'), 'utf8').replace(/\r\n/g, '\n');
ntdef = ntdef
	.replace(
		/ULONGLONG\s+NTAPI\s+Int64ShllMod32\s*\(\s*ULONGLONG\s+Value,\s*ULONG\s+ShiftCount\s*\)\s*;/g,
		'#ifdef __cplusplus\nextern "C" ULONGLONG NTAPI Int64ShllMod32(ULONGLONG Value, ULONG ShiftCount);\n#else\nextern ULONGLONG NTAPI Int64ShllMod32(ULONGLONG Value, ULONG ShiftCount);\n#endif'
	)
	.replace(
		/LONGLONG\s+NTAPI\s+Int64ShraMod32\s*\(\s*LONGLONG\s+Value,\s*ULONG\s+ShiftCount\s*\)\s*;/g,
		'#ifdef __cplusplus\nextern "C" LONGLONG NTAPI Int64ShraMod32(LONGLONG Value, ULONG ShiftCount);\n#else\nextern LONGLONG NTAPI Int64ShraMod32(LONGLONG Value, ULONG ShiftCount);\n#endif'
	)
	.replace(
		/ULONGLONG\s+NTAPI\s+Int64ShrlMod32\s*\(\s*ULONGLONG\s+Value,\s*ULONG\s+ShiftCount\s*\)\s*;/g,
		'#ifdef __cplusplus\nextern "C" ULONGLONG NTAPI Int64ShrlMod32(ULONGLONG Value, ULONG ShiftCount);\n#else\nextern ULONGLONG NTAPI Int64ShrlMod32(ULONGLONG Value, ULONG ShiftCount);\n#endif'
	)
	.replace(/__inline\s+ULONGLONG\s+NTAPI\s+Int64ShllMod32\s*\([\s\S]*?\n\}/, '#ifdef __cplusplus\nextern "C" ULONGLONG NTAPI Int64ShllMod32(ULONGLONG Value, ULONG ShiftCount);\n#else\nextern ULONGLONG NTAPI Int64ShllMod32(ULONGLONG Value, ULONG ShiftCount);\n#endif')
	.replace(/__inline\s+LONGLONG\s+NTAPI\s+Int64ShraMod32\s*\([\s\S]*?\n\}/, '#ifdef __cplusplus\nextern "C" LONGLONG NTAPI Int64ShraMod32(LONGLONG Value, ULONG ShiftCount);\n#else\nextern LONGLONG NTAPI Int64ShraMod32(LONGLONG Value, ULONG ShiftCount);\n#endif')
	.replace(/__inline\s+ULONGLONG\s+NTAPI\s+Int64ShrlMod32\s*\([\s\S]*?\n\}/, '#ifdef __cplusplus\nextern "C" ULONGLONG NTAPI Int64ShrlMod32(ULONGLONG Value, ULONG ShiftCount);\n#else\nextern ULONGLONG NTAPI Int64ShrlMod32(ULONGLONG Value, ULONG ShiftCount);\n#endif');
fs.writeFileSync(path.join(outDir, 'ntdef.h'), ntdef, 'utf8');
console.log(`[nt51-wasm] wrote ${path.join(outDir, 'ntdef.h')}`);

// Also patch nti386.h -> extern declarations backed by native wasm32 nt51_wasm_asm.S.
let nti386 = fs.readFileSync(path.join(nt51SdkInc, 'nti386.h'), 'utf8').replace(/\r\n/g, '\n');
nti386 = nti386
	.replace(
		/_inline\s+struct\s+_TEB\s*\*\s*NtCurrentTeb\(\s*void\s*\)\s*\{\s*__asm\s+mov\s+eax,\s*fs:\[PcTeb\]\s*\}/,
		'#ifdef __cplusplus\nextern "C" struct _TEB * NtCurrentTeb( void );\n#else\nextern struct _TEB * NtCurrentTeb( void );\n#endif'
	)
	.replace(
		/_inline\s+PVOID\s+GetFiberData\(\s*void\s*\)\s*\{\s*__asm\s*\{[\s\S]*?\}\s*\}/,
		'#ifdef __cplusplus\nextern "C" PVOID GetFiberData( void );\n#else\nextern PVOID GetFiberData( void );\n#endif'
	)
	.replace(
		/_inline\s+PVOID\s+GetCurrentFiber\(\s*void\s*\)\s*\{\s*__asm\s+mov\s+eax,\s*fs:\[0x10\]\s*\}/,
		'#ifdef __cplusplus\nextern "C" PVOID GetCurrentFiber( void );\n#else\nextern PVOID GetCurrentFiber( void );\n#endif'
	);
fs.writeFileSync(path.join(outDir, 'nti386.h'), nti386, 'utf8');
console.log(`[nt51-wasm] wrote ${path.join(outDir, 'nti386.h')}`);

// Also patch ntexapi.h -> extern declaration backed by native wasm32 nt51_wasm_asm.S.
let ntexapi = fs.readFileSync(path.join(nt51SdkInc, 'ntexapi.h'), 'utf8').replace(/\r\n/g, '\n');
ntexapi = ntexapi.replace(
	/__inline\s+ULONG\s+NTAPI\s+NtGetTickCount\s*\(\s*VOID\s*\)\s*\{[\s\S]*?\n\}/,
	'#ifdef __cplusplus\nextern "C" ULONG NTAPI NtGetTickCount(VOID);\n#else\nextern ULONG NTAPI NtGetTickCount(VOID);\n#endif'
);
fs.writeFileSync(path.join(outDir, 'ntexapi.h'), ntexapi, 'utf8');
console.log(`[nt51-wasm] wrote ${path.join(outDir, 'ntexapi.h')}`);

// Copy nt.h into sdk_overlay with angle-bracket includes so our wasm32 ntdef.h/nti386.h/ntexapi.h win.
let nt = fs.readFileSync(path.join(nt51SdkInc, 'nt.h'), 'utf8').replace(/\r\n/g, '\n');
nt = nt
	.replace('#include "ntdef.h"', '#include <ntdef.h>')
	.replace('#include "nti386.h"', '#include <nti386.h>')
	.replace('#include "ntexapi.h"', '#include <ntexapi.h>');
fs.writeFileSync(path.join(outDir, 'nt.h'), nt, 'utf8');
console.log(`[nt51-wasm] wrote ${path.join(outDir, 'nt.h')}`);

// Also patch ntrtl.h -> extern declarations backed by native wasm32 nt51_wasm_asm.S.
let ntrtl = fs.readFileSync(path.join(nt51SdkInc, 'ntrtl.h'), 'utf8').replace(/\r\n/g, '\n');
ntrtl = ntrtl
	.replace(
		/FORCEINLINE\s+VOID\s+RtlInterlockedSetBitsDiscardReturn\s*\(\s*IN\s+OUT\s+PULONG\s+Flags,\s*IN\s+ULONG\s+Flag\s*\)\s*\{[\s\S]*?\n\}/,
		'#ifdef __cplusplus\nextern "C" VOID RtlInterlockedSetBitsDiscardReturn(IN OUT PULONG Flags, IN ULONG Flag);\n#else\nextern VOID RtlInterlockedSetBitsDiscardReturn(IN OUT PULONG Flags, IN ULONG Flag);\n#endif'
	)
	.replace(
		/FORCEINLINE\s+VOID\s+RtlInterlockedAndBitsDiscardReturn\s*\(\s*IN\s+OUT\s+PULONG\s+Flags,\s*IN\s+ULONG\s+Flag\s*\)\s*\{[\s\S]*?\n\}/,
		'#ifdef __cplusplus\nextern "C" VOID RtlInterlockedAndBitsDiscardReturn(IN OUT PULONG Flags, IN ULONG Flag);\n#else\nextern VOID RtlInterlockedAndBitsDiscardReturn(IN OUT PULONG Flags, IN ULONG Flag);\n#endif'
	)
	.replace('#include "NtRtlStringAndBuffer.h"', '#include <ntrtlstringandbuffer.h>')
	.replace('#include "NtRtlPath.h"', '#include <ntrtlpath.h>');
fs.writeFileSync(path.join(outDir, 'ntrtl.h'), ntrtl, 'utf8');
console.log(`[nt51-wasm] wrote ${path.join(outDir, 'ntrtl.h')}`);

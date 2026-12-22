import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			if (specifier === '../crt' || specifier.endsWith('/crt')) {
				return next(specifier + '/index.ts', context);
			}
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { GuestMemory } = await import('../x86hle/memory.ts');
const { X86Cpu } = await import('../x86hle/cpu.ts');
const {
	UnifiedWindowsCrt,
	isCrtDll,
	CRT_STRING_FUNCTIONS,
	CRT_MATH_FUNCTIONS,
	CRT_TIME_LOCALE_FUNCTIONS,
	CRT_RUNTIME_FUNCTIONS,
	ALL_CRT_FUNCTIONS,
	EINVAL,
	ERANGE,
	STRUNCATE,
} = await import('./index.ts');

function createHarness() {
	const mem = new GuestMemory();
	const cpu = new X86Cpu(mem);
	const env = new Map([
		['PATH', 'C:\\Windows\\System32'],
		['TEMP', 'C:\\Temp'],
	]);
	let exitCode = null;
	const crt = new UnifiedWindowsCrt({
		mem,
		env,
		onExit: (code) => {
			exitCode = code;
		},
	});
	const stackBase = mem.virtualAlloc(0x0040_0000, 0x10000);
	const initialEsp = (stackBase + 0x8000) >>> 0;
	const retAddr = 0x0012_3456;

	function pushDwords(args) {
		cpu.esp = initialEsp;
		cpu.eip = 0;
		cpu.eax = 0xdead_beef;
		cpu.edx = 0xbaad_f00d;
		mem.writeU32(cpu.esp, retAddr);
		for (let i = 0; i < args.length; i++) {
			mem.writeU32((cpu.esp + 4 + i * 4) >>> 0, args[i] >>> 0);
		}
	}

	async function callCdecl(fn, args = [], dll = 'ucrtbase.dll') {
		pushDwords(args);
		const handled = await crt.dispatch(cpu, dll, fn);
		assert.equal(handled, true, `expected ${dll}!${fn} to be handled`);
		assert.equal(cpu.eip, retAddr, `${fn} should return to retAddr`);
		assert.equal(cpu.esp, (initialEsp + 4) >>> 0, `${fn} should follow cdecl stack cleanup`);
		return cpu.eax >>> 0;
	}

	async function callF64(fn, f64Args = [], extraU32Args = [], dll = 'ucrtbase.dll') {
		cpu.esp = initialEsp;
		cpu.eip = 0;
		mem.writeU32(cpu.esp, retAddr);
		let offset = 4;
		for (const v of f64Args) {
			mem.writeF64((cpu.esp + offset) >>> 0, v);
			offset += 8;
		}
		for (const u of extraU32Args) {
			mem.writeU32((cpu.esp + offset) >>> 0, u >>> 0);
			offset += 4;
		}
		const handled = await crt.dispatch(cpu, dll, fn);
		assert.equal(handled, true, `expected ${dll}!${fn} to be handled`);
		assert.equal(cpu.eip, retAddr);
		assert.equal(cpu.esp, (initialEsp + 4) >>> 0);
		return cpu.fpuPop();
	}

	async function callI64Stdcall(fn, a, b, dll = 'msvcrt.dll') {
		cpu.esp = initialEsp;
		cpu.eip = 0;
		mem.writeU32(cpu.esp, retAddr);
		const ua = BigInt.asUintN(64, a);
		const ub = BigInt.asUintN(64, b);
		mem.writeU32((cpu.esp + 4) >>> 0, Number(ua & 0xffff_ffffn));
		mem.writeU32((cpu.esp + 8) >>> 0, Number((ua >> 32n) & 0xffff_ffffn));
		mem.writeU32((cpu.esp + 12) >>> 0, Number(ub & 0xffff_ffffn));
		mem.writeU32((cpu.esp + 16) >>> 0, Number((ub >> 32n) & 0xffff_ffffn));
		const handled = await crt.dispatch(cpu, dll, fn);
		assert.equal(handled, true, `expected ${dll}!${fn} to be handled`);
		assert.equal(cpu.eip, retAddr);
		assert.equal(cpu.esp, (initialEsp + 20) >>> 0, `${fn} should pop 16-byte stdcall args`);
		return (BigInt(cpu.edx >>> 0) << 32n) | BigInt(cpu.eax >>> 0);
	}

	return { mem, cpu, crt, env, initialEsp, retAddr, callCdecl, callF64, callI64Stdcall, getExitCode: () => exitCode };
}

test('isCrtDll recognizes all Windows CRT generations and function counts are populated', () => {
	for (const dll of [
		'msvcrt.dll',
		'msvcr70.dll',
		'msvcr71.dll',
		'msvcr80.dll',
		'msvcr90.dll',
		'msvcr100.dll',
		'msvcr110.dll',
		'msvcr120.dll',
		'ucrtbase.dll',
		'ucrtbased.dll',
		'api-ms-win-crt-runtime-l1-1-0.dll',
		'api-ms-win-crt-math-l1-1-0.dll',
		'api-ms-win-crt-string-l1-1-0.dll',
		'vcruntime140.dll',
		'vcruntime140_1.dll',
		'msvcp60.dll',
		'msvcp140.dll',
	]) {
		assert.equal(isCrtDll(dll), true, `expected ${dll} to be recognized as CRT`);
	}
	assert.equal(isCrtDll('kernel32.dll'), false);
	assert.equal(isCrtDll('user32.dll'), false);
	assert.ok(CRT_STRING_FUNCTIONS.length >= 100);
	assert.ok(CRT_MATH_FUNCTIONS.length >= 100);
	assert.ok(CRT_TIME_LOCALE_FUNCTIONS.length >= 45);
	assert.ok(CRT_RUNTIME_FUNCTIONS.length >= 60);
	assert.equal(ALL_CRT_FUNCTIONS.length, UnifiedWindowsCrt.getSupportedFunctions().length);
});

test('crtString: memory, narrow strings, safe _s functions, strtok_s, conversions, ctype', async () => {
	const { mem, cpu, callCdecl, callF64 } = createHarness();

	// Overlapping memmove + memcpy_s overflow check
	const buf = mem.heapAlloc(64, true);
	mem.writeCString(buf, 'abcdefgh');
	await callCdecl('memmove', [buf + 2, buf, 6]);
	assert.equal(mem.readCString(buf), 'ababcdef');

	const dst = mem.heapAlloc(16, true);
	const err = await callCdecl('memcpy_s', [dst, 4, buf, 8]);
	assert.equal(err, ERANGE);
	assert.equal(await callCdecl('memcpy_s', [dst, 16, buf, 8]), 0);
	assert.equal(await callCdecl('memcmp', [dst, buf, 8]), 0);

	// strcpy_s, strcat_s, strncpy_s with _TRUNCATE
	const sbuf = mem.heapAlloc(32, true);
	const hello = mem.allocStaticStringA('Hello');
	const world = mem.allocStaticStringA(', World!');
	assert.equal(await callCdecl('strcpy_s', [sbuf, 32, hello]), 0);
	assert.equal(await callCdecl('strcat_s', [sbuf, 32, world]), 0);
	assert.equal(mem.readCString(sbuf), 'Hello, World!');
	assert.equal(await callCdecl('strlen', [sbuf]), 13);
	assert.equal(await callCdecl('strnlen', [sbuf, 5]), 5);

	const truncBuf = mem.heapAlloc(6, true);
	const truncRes = await callCdecl('strncpy_s', [truncBuf, 6, sbuf, 0xffff_ffff]);
	assert.equal(truncRes, STRUNCATE);
	assert.equal(mem.readCString(truncBuf), 'Hello');

	// Case-insensitive compare, strchr/strrchr/strstr/strpbrk/strspn/strcspn
	const upper = mem.allocStaticStringA('HELLO, WORLD!');
	assert.equal(await callCdecl('_stricmp', [sbuf, upper]), 0);
	assert.equal(await callCdecl('_strnicmp', [sbuf, upper, 5]), 0);
	assert.equal(await callCdecl('strchr', [sbuf, 'o'.charCodeAt(0)]), (sbuf + 4) >>> 0);
	assert.equal(await callCdecl('strrchr', [sbuf, 'o'.charCodeAt(0)]), (sbuf + 8) >>> 0);
	assert.equal(await callCdecl('strstr', [sbuf, mem.allocStaticStringA('World')]), (sbuf + 7) >>> 0);
	assert.equal(await callCdecl('strspn', [mem.allocStaticStringA('1234abc'), mem.allocStaticStringA('0123456789')]), 4);
	assert.equal(await callCdecl('strcspn', [mem.allocStaticStringA('abc123'), mem.allocStaticStringA('0123456789')]), 3);

	// strtok_s
	const tokStr = mem.heapAlloc(32, true);
	mem.writeCString(tokStr, 'one,two;three');
	const delim = mem.allocStaticStringA(',;');
	const ctxPtr = mem.heapAlloc(4, true);
	const t1 = await callCdecl('strtok_s', [tokStr, delim, ctxPtr]);
	const t2 = await callCdecl('strtok_s', [0, delim, ctxPtr]);
	const t3 = await callCdecl('strtok_s', [0, delim, ctxPtr]);
	const t4 = await callCdecl('strtok_s', [0, delim, ctxPtr]);
	assert.equal(mem.readCString(t1), 'one');
	assert.equal(mem.readCString(t2), 'two');
	assert.equal(mem.readCString(t3), 'three');
	assert.equal(t4, 0);

	// _strdup
	const dup = await callCdecl('_strdup', [hello]);
	assert.notEqual(dup, 0);
	assert.equal(mem.readCString(dup), 'Hello');

	// strtol / strtoul / strtoll / strtod / atoi / _itoa / _i64toa
	const endPtr = mem.heapAlloc(4, true);
	const hexStr = mem.allocStaticStringA('  -0x1aZZ');
	assert.equal((await callCdecl('strtol', [hexStr, endPtr, 0])) | 0, -26);
	assert.equal(mem.readCString(mem.readU32(endPtr)), 'ZZ');

	const bigStr = mem.allocStaticStringA('9000000000000');
	await callCdecl('strtoll', [bigStr, 0, 10]);
	const bigVal = (BigInt(cpu.edx >>> 0) << 32n) | BigInt(cpu.eax >>> 0);
	assert.equal(bigVal, 9000000000000n);

	const numStr = mem.allocStaticStringA('3.14159xyz');
	const parsedDouble = await callF64('strtod', [], [numStr, endPtr]);
	assert.ok(Math.abs(parsedDouble - 3.14159) < 1e-9);
	assert.equal(mem.readCString(mem.readU32(endPtr)), 'xyz');

	const itoaBuf = mem.heapAlloc(32, true);
	await callCdecl('_itoa', [-42 >>> 0, itoaBuf, 10]);
	assert.equal(mem.readCString(itoaBuf), '-42');
	await callCdecl('_ultoa', [255, itoaBuf, 16]);
	assert.equal(mem.readCString(itoaBuf), 'ff');

	// ctype
	assert.equal(await callCdecl('tolower', ['A'.charCodeAt(0)]), 'a'.charCodeAt(0));
	assert.equal(await callCdecl('toupper', ['z'.charCodeAt(0)]), 'Z'.charCodeAt(0));
	assert.equal(await callCdecl('isalpha', ['M'.charCodeAt(0)]), 1);
	assert.equal(await callCdecl('isdigit', ['7'.charCodeAt(0)]), 1);
	assert.equal(await callCdecl('isxdigit', ['f'.charCodeAt(0)]), 1);
	assert.equal(await callCdecl('isspace', ['\t'.charCodeAt(0)]), 1);
	assert.equal(await callCdecl('ispunct', ['!'.charCodeAt(0)]), 1);
});

test('crtString: wide strings, wcstok_s, wcstol, _itow, multibyte mbstowcs/wcstombs', async () => {
	const { mem, callCdecl } = createHarness();

	const wbuf = mem.heapAlloc(64, true);
	const wHello = mem.allocStaticStringW('Hello');
	const wWorld = mem.allocStaticStringW(' Wide');
	assert.equal(await callCdecl('wcscpy_s', [wbuf, 32, wHello]), 0);
	assert.equal(await callCdecl('wcscat_s', [wbuf, 32, wWorld]), 0);
	assert.equal(mem.readWString(wbuf), 'Hello Wide');
	assert.equal(await callCdecl('wcslen', [wbuf]), 10);
	assert.equal(await callCdecl('_wcsicmp', [wbuf, mem.allocStaticStringW('HELLO WIDE')]), 0);
	assert.equal(await callCdecl('wcsstr', [wbuf, mem.allocStaticStringW('Wide')]), (wbuf + 12) >>> 0);

	// wcstok_s
	const wtok = mem.heapAlloc(64, true);
	mem.writeWString(wtok, 'alpha/beta/gamma');
	const wdelim = mem.allocStaticStringW('/');
	const wctx = mem.heapAlloc(4, true);
	assert.equal(mem.readWString(await callCdecl('wcstok_s', [wtok, wdelim, wctx])), 'alpha');
	assert.equal(mem.readWString(await callCdecl('wcstok_s', [0, wdelim, wctx])), 'beta');
	assert.equal(mem.readWString(await callCdecl('wcstok_s', [0, wdelim, wctx])), 'gamma');
	assert.equal(await callCdecl('wcstok_s', [0, wdelim, wctx]), 0);

	// _wtoi / _itow
	assert.equal((await callCdecl('_wtoi', [mem.allocStaticStringW('  -1337')])) | 0, -1337);
	const witowBuf = mem.heapAlloc(32, true);
	await callCdecl('_itow', [4096, witowBuf, 16]);
	assert.equal(mem.readWString(witowBuf), '1000');

	// mbstowcs & wcstombs
	const mbSrc = mem.allocStaticStringA('vibeOS');
	const wcDst = mem.heapAlloc(32, true);
	assert.equal(await callCdecl('mbstowcs', [wcDst, mbSrc, 16]), 6);
	assert.equal(mem.readWString(wcDst), 'vibeOS');

	const mbDst = mem.heapAlloc(32, true);
	assert.equal(await callCdecl('wcstombs', [mbDst, wcDst, 16]), 6);
	assert.equal(mem.readCString(mbDst), 'vibeOS');

	// wide ctype
	assert.equal(await callCdecl('towupper', ['k'.charCodeAt(0)]), 'K'.charCodeAt(0));
	assert.equal(await callCdecl('iswdigit', ['9'.charCodeAt(0)]), 1);
	assert.equal(await callCdecl('iswalpha', ['9'.charCodeAt(0)]), 0);
});

test('crtMath: x87 ST(0) math, _ftol, 64-bit _allmul/_alldiv/_allshl, div, rand_s', async () => {
	const { mem, cpu, crt, initialEsp, retAddr, callCdecl, callF64, callI64Stdcall } = createHarness();

	assert.ok(Math.abs((await callF64('sin', [Math.PI / 2])) - 1) < 1e-12);
	assert.ok(Math.abs((await callF64('cos', [0])) - 1) < 1e-12);
	assert.ok(Math.abs((await callF64('atan2', [1, 1])) - Math.PI / 4) < 1e-12);
	assert.equal(await callF64('pow', [2, 10]), 1024);
	assert.equal(await callF64('sqrt', [144]), 12);
	assert.equal(await callF64('cbrt', [27]), 3);
	assert.equal(await callF64('hypot', [3, 4]), 5);
	assert.equal(await callF64('ceil', [2.1]), 3);
	assert.equal(await callF64('floor', [2.9]), 2);
	assert.equal(await callF64('trunc', [-3.9]), -3);
	assert.equal(await callF64('round', [2.5]), 3);
	assert.equal(await callF64('rint', [2.5]), 2); // ties to even
	assert.equal(await callF64('fabs', [-7.5]), 7.5);
	assert.equal(await callF64('fmod', [5.5, 2.0]), 1.5);
	assert.equal(await callF64('remainder', [5.5, 2.0]), -0.5);
	assert.equal(await callF64('copysign', [5.0, -1.0]), -5.0);
	assert.equal(await callF64('fmin', [3.0, 7.0]), 3.0);
	assert.equal(await callF64('fmax', [3.0, 7.0]), 7.0);
	assert.equal(await callF64('fma', [2.0, 3.0, 4.0]), 10.0);

	// modf & frexp & ldexp
	const iptr = mem.heapAlloc(8, true);
	const frac = await callF64('modf', [3.75], [iptr]);
	assert.equal(frac, 0.75);
	assert.equal(mem.readF64(iptr), 3.0);

	const expPtr = mem.heapAlloc(4, true);
	const mant = await callF64('frexp', [12.0], [expPtr]);
	assert.equal(mant, 0.75);
	assert.equal(mem.readU32(expPtr) | 0, 4);
	assert.equal(await callF64('ldexp', [0.75], [4]), 12.0);

	// _ftol2_sse: pop ST(0) -> signed 64-bit in EDX:EAX
	cpu.fpuPush(-123456.789);
	cpu.esp = initialEsp;
	mem.writeU32(cpu.esp, retAddr);
	assert.equal(await crt.dispatch(cpu, 'msvcrt.dll', '_ftol2_sse'), true);
	const ftolRes = BigInt.asIntN(64, (BigInt(cpu.edx >>> 0) << 32n) | BigInt(cpu.eax >>> 0));
	assert.equal(ftolRes, -123456n);

	// 64-bit MSVC compiler helpers
	assert.equal(
		BigInt.asIntN(64, await callI64Stdcall('_allmul', 1_000_000_000n, -3_000_000n)),
		-3_000_000_000_000_000n,
	);
	assert.equal(
		BigInt.asIntN(64, await callI64Stdcall('_alldiv', -100_000_000_007n, 10n)),
		-10_000_000_000n,
	);
	assert.equal(
		BigInt.asIntN(64, await callI64Stdcall('_allrem', -100_000_000_007n, 10n)),
		-7n,
	);
	assert.equal(
		await callI64Stdcall('_aulldiv', 0xffff_ffff_ffff_fff0n, 16n),
		0x0fff_ffff_ffff_ffffn,
	);
	assert.equal(
		await callI64Stdcall('_aullrem', 0xffff_ffff_ffff_fff7n, 16n),
		7n,
	);

	// _allshl / _allshr / _aullshr (register convention: EDX:EAX, CL)
	cpu.eax = 1;
	cpu.edx = 0;
	cpu.ecx = 40;
	cpu.esp = initialEsp;
	mem.writeU32(cpu.esp, retAddr);
	await crt.dispatch(cpu, 'msvcrt.dll', '_allshl');
	assert.equal((BigInt(cpu.edx >>> 0) << 32n) | BigInt(cpu.eax >>> 0), 1n << 40n);

	// div returns quot in EAX and rem in EDX
	await callCdecl('div', [-17 >>> 0, 5]);
	assert.equal(cpu.eax | 0, -3);
	assert.equal(cpu.edx | 0, -2);

	// srand / rand (exact MSVC sequence for seed=1: 41, 18467, 6334)
	await callCdecl('srand', [1]);
	assert.equal(await callCdecl('rand'), 41);
	assert.equal(await callCdecl('rand'), 18467);
	assert.equal(await callCdecl('rand'), 6334);

	// rand_s
	const rndOut = mem.heapAlloc(4, true);
	assert.equal(await callCdecl('rand_s', [rndOut]), 0);
	assert.equal(await callCdecl('rand_s', [0]), EINVAL);
});

test('crtMath: qsort, qsort_s, bsearch, bsearch_s with real x86-32 guest comparators', async () => {
	const { mem, callCdecl } = createHarness();

	// x86-32 cdecl int cmp(const int *a, const int *b) { return *a - *b; }
	// 8B 44 24 04  mov eax, [esp+4]
	// 8B 00        mov eax, [eax]
	// 8B 4C 24 08  mov ecx, [esp+8]
	// 2B 01        sub eax, [ecx]
	// C3           ret
	const cmpAddr = mem.virtualAlloc(0x0050_0000, 0x1000);
	mem.writeBytes(cmpAddr, new Uint8Array([
		0x8b, 0x44, 0x24, 0x04,
		0x8b, 0x00,
		0x8b, 0x4c, 0x24, 0x08,
		0x2b, 0x01,
		0xc3,
	]));

	const arr = mem.heapAlloc(20, true);
	const input = [42, -5, 19, 0, 7];
	for (let i = 0; i < input.length; i++) mem.writeU32(arr + i * 4, input[i] >>> 0);

	await callCdecl('qsort', [arr, input.length, 4, cmpAddr]);
	const sorted = [];
	for (let i = 0; i < input.length; i++) sorted.push(mem.readU32(arr + i * 4) | 0);
	assert.deepEqual(sorted, [-5, 0, 7, 19, 42]);

	// bsearch for 19 (index 3) and 99 (not found)
	const keyPtr = mem.heapAlloc(4, true);
	mem.writeU32(keyPtr, 19);
	assert.equal(await callCdecl('bsearch', [keyPtr, arr, input.length, 4, cmpAddr]), (arr + 12) >>> 0);
	mem.writeU32(keyPtr, 99);
	assert.equal(await callCdecl('bsearch', [keyPtr, arr, input.length, 4, cmpAddr]), 0);

	// qsort_s descending comparator: cmp_s(ctx, a, b) { return *b - *a; }
	// 8B 44 24 0C  mov eax, [esp+12] (b)
	// 8B 00        mov eax, [eax]
	// 8B 4C 24 08  mov ecx, [esp+8]  (a)
	// 2B 01        sub eax, [ecx]
	// C3           ret
	const cmpSAddr = (cmpAddr + 0x40) >>> 0;
	mem.writeBytes(cmpSAddr, new Uint8Array([
		0x8b, 0x44, 0x24, 0x0c,
		0x8b, 0x00,
		0x8b, 0x4c, 0x24, 0x08,
		0x2b, 0x01,
		0xc3,
	]));
	await callCdecl('qsort_s', [arr, input.length, 4, cmpSAddr, 0x1234]);
	const desc = [];
	for (let i = 0; i < input.length; i++) desc.push(mem.readU32(arr + i * 4) | 0);
	assert.deepEqual(desc, [42, 19, 7, 0, -5]);
});

test('crtTimeLocale: time, _gmtime64_s, strftime, wcsftime, asctime, _ftime64, localeconv, strcoll', async () => {
	const { mem, callCdecl } = createHarness();

	// _time64
	const t64Ptr = mem.heapAlloc(8, true);
	await callCdecl('_time64', [t64Ptr]);
	const nowLo = mem.readU32(t64Ptr);
	assert.ok(nowLo > 1_700_000_000);

	// _gmtime64_s for 2026-01-15 12:34:56 UTC (epoch 1768480496)
	const fixedEpoch = 1768480496;
	mem.writeU32(t64Ptr, fixedEpoch >>> 0);
	mem.writeU32(t64Ptr + 4, 0);
	const tmPtr = mem.heapAlloc(36, true);
	assert.equal(await callCdecl('_gmtime64_s', [tmPtr, t64Ptr]), 0);
	assert.equal(mem.readU32(tmPtr + 0), 56); // tm_sec
	assert.equal(mem.readU32(tmPtr + 4), 34); // tm_min
	assert.equal(mem.readU32(tmPtr + 8), 12); // tm_hour
	assert.equal(mem.readU32(tmPtr + 12), 15); // tm_mday
	assert.equal(mem.readU32(tmPtr + 16), 0); // tm_mon (Jan)
	assert.equal(mem.readU32(tmPtr + 20), 126); // tm_year (2026 - 1900)

	// strftime & wcsftime
	const strBuf = mem.heapAlloc(64, true);
	const n = await callCdecl('strftime', [strBuf, 64, mem.allocStaticStringA('%Y-%m-%d %H:%M:%S'), tmPtr]);
	assert.equal(n, 19);
	assert.equal(mem.readCString(strBuf), '2026-01-15 12:34:56');

	const wstrBuf = mem.heapAlloc(128, true);
	const wn = await callCdecl('wcsftime', [wstrBuf, 64, mem.allocStaticStringW('%a %b %d %Y'), tmPtr]);
	assert.equal(wn, 15);
	assert.equal(mem.readWString(wstrBuf), 'Thu Jan 15 2026');

	// asctime
	const ascPtr = await callCdecl('asctime', [tmPtr]);
	assert.equal(mem.readCString(ascPtr), 'Thu Jan 15 12:34:56 2026\n');

	// _ftime64
	const timebPtr = mem.heapAlloc(16, true);
	assert.equal(await callCdecl('_ftime64', [timebPtr]), 0);
	assert.ok(mem.readU32(timebPtr) > 1_700_000_000);

	// setlocale & localeconv & _create_locale / _free_locale
	const locPtr = await callCdecl('setlocale', [0, mem.allocStaticStringA('C')]);
	assert.equal(mem.readCString(locPtr), 'C');
	const lconvPtr = await callCdecl('localeconv');
	assert.equal(mem.readCString(mem.readU32(lconvPtr)), '.');
	const customLoc = await callCdecl('_create_locale', [0, mem.allocStaticStringA('C')]);
	assert.notEqual(customLoc, 0);
	await callCdecl('_free_locale', [customLoc]);
	assert.equal(await callCdecl('___lc_codepage_func'), 0);

	// strcoll & strxfrm
	assert.equal((await callCdecl('strcoll', [mem.allocStaticStringA('abc'), mem.allocStaticStringA('abd')])) | 0, -1);
	const xfrmDst = mem.heapAlloc(32, true);
	assert.equal(await callCdecl('strxfrm', [xfrmDst, mem.allocStaticStringA('hello'), 32]), 5);
	assert.equal(mem.readCString(xfrmDst), 'hello');
});

test('crtRuntime: heap, _aligned_malloc, _initterm, onexit tables, getenv/putenv, _o_ UCRT forwarding', async () => {
	const { mem, callCdecl } = createHarness();

	// malloc / calloc / realloc / _msize / free / _aligned_malloc / C++ operator new
	const p = await callCdecl('malloc', [128]);
	assert.notEqual(p, 0);
	assert.ok((await callCdecl('_msize', [p])) >= 128);
	mem.writeCString(p, 'persist');
	const p2 = await callCdecl('realloc', [p, 256]);
	assert.equal(mem.readCString(p2), 'persist');
	await callCdecl('free', [p2]);

	const aligned = await callCdecl('_aligned_malloc', [100, 64]);
	assert.notEqual(aligned, 0);
	assert.equal(aligned & 63, 0, 'pointer must be 64-byte aligned');
	// MSVC stores the raw malloc pointer at [aligned - 4] so callers can pass it to _msize.
	const rawBackPtr = mem.readU32((aligned - 4) >>> 0);
	assert.notEqual(rawBackPtr, 0, '[aligned - 4] must store the raw heap pointer');
	assert.ok((await callCdecl('_msize', [rawBackPtr])) >= 100 + 64 + 4);
	assert.equal(await callCdecl('_aligned_msize', [aligned, 64, 0]), 100);
	await callCdecl('_aligned_free', [aligned]);

	const cppPtr = await callCdecl('??2@YAPAXI@Z', [64], 'vcruntime140.dll');
	assert.notEqual(cppPtr, 0);
	await callCdecl('??3@YAXPAX@Z', [cppPtr], 'vcruntime140.dll');

	// _o_ OS-mode prefix forwarding (ucrtbase.dll!_o_strlen, _o_malloc, _o_free)
	const oLen = await callCdecl('_o_strlen', [mem.allocStaticStringA('ucrt-os-mode')], 'ucrtbase.dll');
	assert.equal(oLen, 12);

	// _initterm + _initialize_onexit_table / _register_onexit_function / _execute_onexit_table
	// Guest callback increments a counter dword at counterAddr:
	// FF 05 <counterAddr>  inc dword ptr [counterAddr]
	// 31 C0                xor eax, eax
	// C3                   ret
	const codeAddr = mem.virtualAlloc(0x0051_0000, 0x1000);
	const counterAddr = mem.heapAlloc(4, true);
	mem.writeU32(counterAddr, 0);
	mem.writeBytes(codeAddr, new Uint8Array([
		0xff, 0x05,
		counterAddr & 0xff,
		(counterAddr >>> 8) & 0xff,
		(counterAddr >>> 16) & 0xff,
		(counterAddr >>> 24) & 0xff,
		0x31, 0xc0,
		0xc3,
	]));

	const initTable = mem.heapAlloc(12, true);
	mem.writeU32(initTable + 0, codeAddr);
	mem.writeU32(initTable + 4, 0);
	mem.writeU32(initTable + 8, codeAddr);
	await callCdecl('_initterm', [initTable, (initTable + 12) >>> 0]);
	assert.equal(mem.readU32(counterAddr), 2);

	const onexitTable = mem.heapAlloc(12, true);
	assert.equal(await callCdecl('_initialize_onexit_table', [onexitTable]), 0);
	assert.equal(await callCdecl('_register_onexit_function', [onexitTable, codeAddr]), 0);
	assert.equal(await callCdecl('_execute_onexit_table', [onexitTable]), 0);
	assert.equal(mem.readU32(counterAddr), 3);

	// getenv / _putenv / getenv_s / _wgetenv
	const pathPtr = await callCdecl('getenv', [mem.allocStaticStringA('path')]);
	assert.equal(mem.readCString(pathPtr), 'C:\\Windows\\System32');
	assert.equal(await callCdecl('_putenv', [mem.allocStaticStringA('VIBE_KEY=42')]), 0);
	const reqSize = mem.heapAlloc(4, true);
	const envBuf = mem.heapAlloc(32, true);
	assert.equal(await callCdecl('getenv_s', [reqSize, envBuf, 32, mem.allocStaticStringA('VIBE_KEY')]), 0);
	assert.equal(mem.readCString(envBuf), '42');
	assert.equal(mem.readWString(await callCdecl('_wgetenv', [mem.allocStaticStringW('VIBE_KEY')])), '42');

	// _errno & strerror
	const errnoPtr = await callCdecl('_errno');
	mem.writeU32(errnoPtr, EINVAL);
	const errMsgPtr = await callCdecl('strerror', [EINVAL]);
	assert.equal(mem.readCString(errMsgPtr), 'Invalid argument');
});

// Regenerates tests/golden.tsv from the TypeScript originals in src/nt/crt/crtString.ts.
// Run from the repo root: node rust/crates/vibe-crt-num/gen-golden.mjs
import { registerHooks } from 'node:module';
import { writeFileSync } from 'node:fs';
registerHooks({
	resolve(spec, ctx, next) {
		if (spec.startsWith('.') && !/\.[a-z]+$/.test(spec)) return next(spec + '.ts', ctx);
		return next(spec, ctx);
	},
});
const { parseIntCoreTs, parseFloatCoreTs, formatIntRadix } = await import('../../../src/nt/crt/crtString.ts');
const hex = (s) => Buffer.from(s, 'latin1').toString('hex');
const gc = (s) => (i) => (i < s.length ? s.charCodeAt(i) : 0);
const ints = ['0', '42', '  -17', '+5x', '0x1F', '0X', '0xg', '0x', '010', '089', '2147483647', '2147483648', '-2147483648',
	'-2147483649', '4294967295', '4294967296', '-1', '9223372036854775807', '9223372036854775808', '-9223372036854775809',
	'18446744073709551615', '18446744073709551616', '99999999999999999999999999', 'zz', '', '   ', '-', '+', '\t\n 7', '1_000',
	'ff', 'FFFFFFFF', '0b101', '7fffffff', 'Zz9', '-0', '00012'];
const bases = [0, 10, 16, 8, 2, 36, 1, 37];
const lines = [];
for (const s of ints) for (const b of bases) {
	for (const [kind, signed, min, max] of [[0, true, -(2n ** 31n), 2n ** 31n - 1n], [1, false, -(2n ** 31n), 2n ** 32n - 1n],
		[2, true, -(2n ** 63n), 2n ** 63n - 1n], [3, false, -(2n ** 63n), 2n ** 64n - 1n]]) {
		const r = parseIntCoreTs(gc(s), b, signed, min, max);
		lines.push(['I', hex(s), b, kind, BigInt.asUintN(64, r.value), r.endIndex, r.overflow ? 1 : 0].join('\t'));
	}
}
const floats = ['0', '1', '-1.5', '  +2.25e3', '.5', '5.', '.', '-.', '1e', '1e+', '1e-3x', '1E5', '123456789012345678901234567890',
	'0.1', '0.30000000000000004', '1e308', '1e309', '-1e309', '4.9e-324', '1e-400', 'inf', '-INF', 'infinity', 'infinit', 'nan',
	'NaN(abc)', 'nan(abc', '-nan', 'abc', '', '3.14159abc', '1.7976931348623157e308', '2.2250738585072014e-308', '-0', '00.50', '1e0005'];
for (const s of floats) {
	const r = parseFloatCoreTs(gc(s));
	const bits = new DataView(new ArrayBuffer(8));
	bits.setFloat64(0, r.value);
	const isNaN_ = Number.isNaN(r.value) ? 'nan' : bits.getBigUint64(0).toString();
	lines.push(['F', hex(s), 0, 0, isNaN_, r.endIndex, r.overflow ? 1 : 0].join('\t'));
}
const vals = [0n, 1n, -1n, 255n, -255n, 123456789n, 2n ** 63n - 1n, -(2n ** 63n), 2n ** 64n - 1n, 35n, 36n];
for (const v of vals) for (const radix of [2, 8, 10, 16, 36, 1, 37]) for (const signed of [true, false]) {
	const val = signed ? BigInt.asIntN(64, v) : BigInt.asUintN(64, v);
	lines.push(['A', BigInt.asUintN(64, val).toString(), radix, signed ? 1 : 0, hex(formatIntRadix(val, radix, signed)), 0, 0].join('\t'));
}
writeFileSync(new URL('./tests/golden.tsv', import.meta.url), lines.join('\n') + '\n');
console.log(lines.length, 'cases');

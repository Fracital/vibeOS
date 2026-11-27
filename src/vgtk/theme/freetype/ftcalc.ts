// FreeType 2.13.3 src/base/ftcalc.c, signed 32-bit FT_Long on wasm32.
// BigInt keeps the intermediate product exact even at the 32-bit limits.
export function ftMulFix(a: number, b: number): number {
	const product = BigInt(a | 0) * BigInt(b | 0);
	const sign = product < 0n ? -1n : 1n;
	const absolute = product * sign;
	return Number(BigInt.asIntN(32, sign * ((absolute + 0x8000n) >> 16n)));
}

export function ftDivFix(a: number, b: number): number {
	const aa = BigInt(a | 0), bb = BigInt(b | 0);
	const sign = (aa < 0n) !== (bb < 0n) ? -1n : 1n;
	const x = aa < 0n ? -aa : aa, y = bb < 0n ? -bb : bb;
	const result = y === 0n ? 0x7fffffffn : ((x << 16n) + (y >> 1n)) / y;
	return Number(BigInt.asIntN(32, sign * result));
}

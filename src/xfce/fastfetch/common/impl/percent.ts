// fastfetch 2.71.0 src/common/impl/percent.c, default numeric display.
// Bars and configurable thresholds are not translated yet.
export function ffPercentAppendNum(n: number, pipe: boolean, light = false): string {
	const color = n <= 50 ? 32 : n <= 80 ? light ? 33 : 93 : light ? 31 : 91;
	const text = n.toFixed(0) + '%';
	return pipe ? text : '\x1b[' + color + 'm' + text + '\x1b[m';
}

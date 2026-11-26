// util-linux 2.41.5 lib/strutils.c, get_exp and size_to_human_string.
// Upstream public domain; authors Karel Zak and Davidlohr Bueso (2010).
// C locale, SIZE_SUFFIX_1LETTER case used by lsblk.
const get_exp = (n: bigint): number => {
	let shft = 10;
	for (; shft <= 60; shft += 10) if (n < (1n << BigInt(shft))) break;
	return shft - 10;
};

export const size_to_human_string = (bytes: number): string => {
	const n = BigInt(bytes);
	const exp = get_exp(n);
	const suffix = 'BKMGTPE'[exp / 10];
	const unit = 1n << BigInt(exp);
	let dec = n / unit;
	let frac = n % unit;
	if (frac) {
		frac = frac * 1000n / unit;
		frac = ((frac + 50n) / 100n) * 10n;
		if (frac === 100n) {
			dec++;
			frac = 0n;
		}
	}
	return String(dec) + (frac ? '.' + (frac / 10n) : '') + suffix;
};

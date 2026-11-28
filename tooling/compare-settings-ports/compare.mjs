// Deep structural comparison of two already-normalized values (reference vs
// candidate). Returns a flat list of differences, each with a dotted and
// bracketed path, the reference value and the candidate value. Objects
// compare over the union of their keys (a key present on one side only shows
// up as undefined on the other), arrays by index and length. A value present
// on both sides and strictly equal produces nothing.

function typeOf(v) {
	if (Array.isArray(v)) return 'array';
	if (v === null) return 'null';
	return typeof v;
}

export function compare(reference, candidate, path = '') {
	const diffs = [];
	const tr = typeOf(reference);
	const tc = typeOf(candidate);
	if (tr !== tc) {
		diffs.push({ path, reference, candidate });
		return diffs;
	}
	if (tr === 'array') {
		const length = Math.max(reference.length, candidate.length);
		for (let i = 0; i < length; i++) {
			diffs.push(...compare(reference[i], candidate[i], path + '[' + i + ']'));
		}
		return diffs;
	}
	if (tr === 'object') {
		const keys = [...new Set([...Object.keys(reference), ...Object.keys(candidate)])].sort();
		for (const key of keys) {
			const next = path ? path + '.' + key : key;
			diffs.push(...compare(reference[key], candidate[key], next));
		}
		return diffs;
	}
	if (reference !== candidate) diffs.push({ path, reference, candidate });
	return diffs;
}

export const equal = (a, b) => compare(a, b).length === 0;

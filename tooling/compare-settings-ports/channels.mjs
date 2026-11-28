// Pure helpers for xfconf channel dumps. The harness runs
// `xfconf-query -c <channel> -lv` in the guest (no I/O here) and hands the
// raw stdout to parseChannelDump; diffChannels turns a before and an after
// map into the writes a dialog made in reaction, so a reference run and a
// candidate run can be compared by the changes each produced rather than by
// a full channel dump that also differs in unrelated noise.
//
// `-lv` prints one property per line as "<path><whitespace><value>" for a
// scalar. For an array it prints the path on its own line, then a
// "Value is an array with N items:" header, a blank line, and one element per
// line. Each property's value is kept as an array of strings (a scalar is a
// one-element array) so arrays and scalars diff the same way.

export function parseChannelDump(text) {
	const props = Object.create(null);
	let current = null;
	for (const raw of String(text ?? '').split('\n')) {
		const line = raw.replace(/\s+$/, '');
		if (!line) continue;
		const scalar = /^(\/\S*)[ \t]+(.*)$/.exec(line);
		const bare = /^(\/\S*)$/.exec(line);
		if (scalar) {
			current = scalar[1];
			props[current] = [scalar[2]];
		} else if (bare) {
			current = bare[1];
			props[current] = [];
		} else if (current) {
			// A continuation line: an array element, or the array-size header
			// that carries no data and is dropped so the elements line up.
			if (/^Value is an array with \d+ items:?$/.test(line.trim())) continue;
			props[current].push(line.trim());
		}
	}
	return props;
}

const sameValue = (a, b) => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

// The writes between two dumps of one channel: added properties, changed
// values and removed properties, each sorted by path for a stable diff.
export function diffChannels(before, after) {
	const b = before ?? {};
	const a = after ?? {};
	const added = [];
	const changed = [];
	const removed = [];
	for (const path of Object.keys(a)) {
		if (!(path in b)) added.push({ path, value: a[path] });
		else if (!sameValue(a[path], b[path])) changed.push({ path, from: b[path], to: a[path] });
	}
	for (const path of Object.keys(b)) if (!(path in a)) removed.push({ path, value: b[path] });
	return { added: added.sort(byPath), changed: changed.sort(byPath), removed: removed.sort(byPath) };
}

// Convenience for a per-channel before and after map keyed by channel name,
// as the in-page driver records it: {channel: {code, stdout, stderr}}.
export function diffChannelMaps(before, after) {
	const channels = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])].sort();
	const out = {};
	for (const channel of channels) {
		const b = before?.[channel];
		const a = after?.[channel];
		out[channel] = {
			codeBefore: b?.code,
			codeAfter: a?.code,
			diff: diffChannels(parseChannelDump(b?.stdout ?? ''), parseChannelDump(a?.stdout ?? '')),
		};
	}
	return out;
}

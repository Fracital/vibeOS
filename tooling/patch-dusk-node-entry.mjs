// Patch Dusk 1.0.1's /bin/node entry chunk during staging, never node_modules.
// `node FILE` ran a CommonJS file through a function wrapper after stripping a
// hashbang only at byte 0, so a file that starts with a BOM and then a
// hashbang (Node strips the BOM first) failed with "'#' not followed by
// identifier" in Firefox. Unknown upstream chunks fail closed.
import { createHash } from 'node:crypto';
import { Script, runInNewContext } from 'node:vm';

export const NODE_ENTRY_PATCH_REVISION = 'node-entry-bom-hashbang-v1';
export const NODE_ENTRY_CHUNK = 'binary-entry-K12mMmz8.js';
const expectedSha256 = '264489473202ac7f010221de94b5ebf1dc978910f2bac69a6bc4614cf7936c56';
const patches = [
	[
		'let source=fs.readFile(path);if(source.startsWith("#!")){let nl=',
		'let source=fs.readFile(path);if(source.charCodeAt(0)===65279&&(source=source.slice(1)),source.startsWith("#!")){let nl=',
	],
];

const sha256 = (contents) => createHash('sha256').update(contents).digest('hex');

export const patchDuskNodeEntry = (source) => {
	if (sha256(source) !== expectedSha256)
		throw Error('Dusk node entry chunk fingerprint mismatch. Review upstream before patching its loader.');
	let patched = source;
	for (const [before, after] of patches) {
		const index = patched.indexOf(before);
		if (index < 0 || patched.indexOf(before, index + 1) !== -1)
			throw Error('Dusk node entry signature missing or duplicated. Refusing to patch.');
		// The chunk exports the entry as a single-quoted string literal.
		if (/['\\]/.test(after)) throw Error('Node entry patch text must not contain quotes or backslashes.');
		patched = patched.slice(0, index) + after + patched.slice(index + before.length);
	}
	const prefix = 'const binaryEntry = ';
	const trailer = ';\nexport {\n  binaryEntry as default\n};';
	if (!patched.startsWith(prefix) || !patched.includes(trailer)) throw Error('Unexpected Dusk node entry chunk wrapper.');
	const guestSource = runInNewContext(patched.slice(prefix.length, patched.indexOf(trailer)));
	if (typeof guestSource !== 'string') throw Error('Dusk node entry payload is not a string.');
	new Script(guestSource, { filename: 'dusk-node-entry.js' });
	return { patched, upstreamSha256: expectedSha256, patchedSha256: sha256(patched) };
};
